// The Gemini Interactions API request body, and turning its HTTP response into an outcome.
// Pure functions: the UrlFetchApp call that sits between them lives elsewhere.

export interface GeminiLead { patientName: string | null; age: number | null; gender: 'Male' | 'Female' | null; condition: string | null; city: string | null; patientPhoneRef: string | null }
export interface GeminiVerdict { verdict: 'lead' | 'not_lead' | 'unsure'; reason: string; leads: GeminiLead[] }
/**
 * Gemini's answer, or why there is none. A failure's `detail` is a short reason for the Status
 * tab's Last error, such as 'HTTP 404: models/x is not found'. A `timeout` is the request itself
 * timing out, which the Status tab doesn't report.
 */
export type GeminiOutcome =
  | { ok: true; verdict: GeminiVerdict; raw: string }
  | { ok: false; error: GeminiError; raw: string; detail?: string };
export interface GeminiRequestInput { model: string; message: string; quoted: string | null }

export type GeminiError = 'limit' | 'key' | 'unavailable' | 'timeout';

const RAW_LIMIT = 5000;
const DETAIL_MESSAGE_MAX = 200;
const VERDICTS: readonly GeminiVerdict['verdict'][] = ['lead', 'not_lead', 'unsure'];
const KEY_INVALID_RE = /API key not valid|API_KEY_INVALID/;

const SYSTEM_INSTRUCTION = `You read one message from a WhatsApp group used by a therapy and assessment team, plus the message it quotes if there is one. Decide whether it is a new patient lead, and pull out each patient's details.

verdict:
- "lead": a request to contact, book or assess someone is a lead.
- "not_lead": a case update about an existing patient is not_lead, and so is ordinary chat or team coordination.
- "unsure": you cannot tell.
reason: one short sentence saying why.
leads: one item for each patient the message asks to contact, book or assess, or an empty list if there is none.

Lead fields:
- Fill a field only from what the message says. Never guess or invent a value. Use an empty string when the message does not say.
- patient_name: the patient's name as written.
- age: the patient's age in whole years, as digits, for example "25".
- gender: "Male" or "Female", only from explicit clues: Mr / Mrs / Ms / Miss, he / she, son / daughter (when describing the patient), male / female / M / F. Never guess it from a name.
- condition: from the Remarks, diagnosis or complaint.
- city: only if a place is named.
- patient_phone_ref: phone numbers in the message are replaced by placeholders such as [PHONE1] and [PHONE2]. Give the placeholder of the patient's contact number without the brackets, for example PHONE1.`;

// Every lead field is a required string; an empty string means the message didn't say.
// parseGeminiHttp turns them into typed values.
const LEAD_FIELDS = ['patient_name', 'age', 'gender', 'condition', 'city', 'patient_phone_ref'];

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: [...VERDICTS] },
    reason: { type: 'string' },
    leads: {
      type: 'array',
      items: {
        type: 'object',
        properties: Object.fromEntries(LEAD_FIELDS.map(f => [f, { type: 'string' }])),
        required: LEAD_FIELDS,
      },
    },
  },
  required: ['verdict', 'reason', 'leads'],
};

/** The JSON body for `POST .../v1beta/interactions`. `message` and `quoted` must already be masked. */
export function buildGeminiRequest(input: GeminiRequestInput): object {
  const quoted = input.quoted ? `\n\nQuoted message:\n${input.quoted}` : '';
  return {
    model: input.model,
    input: `Message:\n${input.message}${quoted}`,
    system_instruction: SYSTEM_INSTRUCTION,
    response_format: { type: 'text', mime_type: 'application/json', schema: RESPONSE_SCHEMA },
    store: false,
  };
}

/**
 * Turns Gemini's HTTP status and body into an outcome. Never throws.
 * - 429 is `limit`; 401, 403, and a 400 saying the API key is not valid are `key`.
 * - Anything else that isn't a completed interaction carrying a well-formed verdict is `unavailable`.
 * Lead fields are normalised: blank or missing becomes null, age is the first integer if 0-120,
 * gender is m/male or f/female, and the phone ref must look like PHONEn.
 * `raw` is the body, cut to 5,000 characters. A failure's detail is the HTTP status and the API's
 * error message, cut to 200 characters, or says a 2xx answer had no readable verdict.
 */
export function parseGeminiHttp(status: number, bodyText: string): GeminiOutcome {
  const raw = bodyText.slice(0, RAW_LIMIT);
  const body = parseJson(bodyText);
  const httpFail = (error: GeminiError): GeminiOutcome => {
    const message = apiErrorMessage(body);
    return { ok: false, error, raw, detail: `HTTP ${status}${message === null ? '' : `: ${message.slice(0, DETAIL_MESSAGE_MAX)}`}` };
  };

  if (status === 429) return httpFail('limit');
  if (status === 401 || status === 403) return httpFail('key');
  if (status === 400 && KEY_INVALID_RE.test(bodyText)) return httpFail('key');
  if (status < 200 || status >= 300) return httpFail('unavailable');

  const text = modelText(body);
  const verdict = text === null ? null : readVerdict(parseJson(text));
  return verdict === null ? { ok: false, error: 'unavailable', raw, detail: `no readable verdict (HTTP ${status})` } : { ok: true, verdict, raw };
}

// The message of a Google API error body, `{"error":{"message":"..."}}`, or null.
function apiErrorMessage(body: unknown): string | null {
  const error = isRecord(body) ? body.error : undefined;
  const message = isRecord(error) ? error.message : undefined;
  return typeof message === 'string' && message.trim() !== '' ? message.trim() : null;
}

// The text of the first `model_output` step's first `text` item, if the interaction completed.
function modelText(body: unknown): string | null {
  if (!isRecord(body) || body.status !== 'completed' || !Array.isArray(body.steps)) return null;
  const step = body.steps.find(s => isRecord(s) && s.type === 'model_output');
  if (!isRecord(step) || !Array.isArray(step.content)) return null;
  const item = step.content.find(c => isRecord(c) && c.type === 'text');
  return isRecord(item) && typeof item.text === 'string' ? item.text : null;
}

// null unless the shape is right: a known verdict and a list of lead objects.
function readVerdict(v: unknown): GeminiVerdict | null {
  if (!isRecord(v) || !isVerdict(v.verdict) || !Array.isArray(v.leads) || !v.leads.every(isRecord)) return null;
  return {
    verdict: v.verdict,
    reason: typeof v.reason === 'string' ? v.reason.trim() : '',
    leads: v.leads.map(readLead),
  };
}

function readLead(l: Record<string, unknown>): GeminiLead {
  return {
    patientName: readText(l.patient_name),
    age: readAge(l.age),
    gender: readGender(l.gender),
    condition: readText(l.condition),
    city: readText(l.city),
    patientPhoneRef: readPhoneRef(l.patient_phone_ref),
  };
}

function readText(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

// The first integer in the value ("25 yrs" -> 25), if it is from 0 to 120.
function readAge(v: unknown): number | null {
  const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v : '';
  const m = /\d+/.exec(s);
  if (m === null) return null;
  const n = Number(m[0]);
  return n <= 120 ? n : null;
}

function readGender(v: unknown): GeminiLead['gender'] {
  const g = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (g === 'm' || g === 'male') return 'Male';
  if (g === 'f' || g === 'female') return 'Female';
  return null;
}

// "PHONE1", tolerating brackets and case ("[phone1]"); anything else is null.
function readPhoneRef(v: unknown): string | null {
  const m = typeof v === 'string' ? /^\[?(phone\d+)\]?$/i.exec(v.trim()) : null;
  return m === null ? null : m[1].toUpperCase();
}

function isVerdict(v: unknown): v is GeminiVerdict['verdict'] {
  return typeof v === 'string' && (VERDICTS as readonly string[]).includes(v);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}
