// Deciding what one possible lead does to the Sheet. Pure: the Sheet itself is written elsewhere.

import { matchLabels } from '../../shared/labels';
import type { Candidate, LabelKey } from '../../shared/types';
import { similarity } from '../../shared/text';
import type { GeminiLead, GeminiOutcome } from './gemini';
import type { LeadRow, StoredLead, WhyText } from './store';

export type Action =
  | { kind: 'append_lead'; row: LeadRow }
  | { kind: 'update_lead'; rowRef: number; row: LeadRow }
  | { kind: 'to_check'; why: WhyText }
  | { kind: 'skip_repeat'; phone: string }
  | { kind: 'not_lead' };

export interface RouteInput {
  candidate: Candidate;
  gemini: GeminiOutcome;
  phoneMap: Record<string, string>;   // placeholder ('PHONE1') -> 10 digits
  recentLeads: StoredLead[];          // Leads rows to check repeats against
  previousLeads: StoredLead[];        // rows this message added before it was edited, in order
  now: Date;
}

const REPEAT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const NAME_SIMILARITY = 0.8;
const FALLBACK_MIN_LABELS = 5;

const WHY_OUTCOME: Record<WhyText, string> = {
  'Gemini unsure': 'to_check:gemini_unsure',
  'AI unavailable': 'to_check:ai_unavailable',
  'Lead but no phone found': 'to_check:no_phone',
  'Same phone, different name': 'to_check:same_phone_different_name',
};

// A lead's row before we know it has a phone.
type Proposed = Omit<LeadRow, 'patientPhone'> & { patientPhone: string | null };

/**
 * Decides the Sheet actions for one possible lead.
 * - Gemini failed: a message with 5+ labels, a rule phone and one patient becomes a lead from the
 *   rule fields; anything else goes to To check as `AI unavailable`, to be retried.
 * - `not_lead` is logged only; `unsure`, or `lead` with no leads, goes to To check.
 * - Each lead takes the phone its ref points to, or else the message's only phone; without
 *   one it goes to To check. Gemini's city is kept only if the message or quoted text names it.
 * - For an edit, the first leads update the earlier rows in order. A rules-only update keeps
 *   the earlier row's values for the fields the rules leave blank, such as Gender and City.
 * - Any other lead is a repeat if a lead with the same phone and a similar name was posted in
 *   the 30 days before `now` (counting leads added earlier in this call); the same phone with a
 *   different name goes to To check; otherwise it is added.
 */
export function routeCandidate(input: RouteInput): Action[] {
  const { candidate, gemini } = input;
  if (!gemini.ok) {
    const lead = ruleLead(candidate);
    return lead === null ? [{ kind: 'to_check', why: 'AI unavailable' }] : routeLeads([lead], input, { fromRules: true });
  }
  const { verdict, leads } = gemini.verdict;
  if (verdict === 'not_lead') return [{ kind: 'not_lead' }];
  if (verdict === 'unsure' || leads.length === 0) return [{ kind: 'to_check', why: 'Gemini unsure' }];
  return routeLeads(leads.map(l => geminiLead(l, input)), input, { fromRules: false });
}

/** The Log's outcome text for the actions, joined with ','. */
export function outcomeOf(actions: Action[]): string {
  return actions.map(actionOutcome).join(',');
}

function actionOutcome(a: Action): string {
  switch (a.kind) {
    case 'append_lead': return 'lead_added';
    case 'update_lead': return 'lead_updated';
    case 'skip_repeat': return 'repeat_skipped';
    case 'to_check': return WHY_OUTCOME[a.why];
    case 'not_lead': return 'not_lead';
  }
}

function routeLeads(leads: Proposed[], input: RouteInput, opts: { fromRules: boolean }): Action[] {
  // What Leads holds as we go: an updated row replaces its old version, so later leads are
  // checked against the new data and an edit is never a repeat of itself.
  let stored = input.recentLeads;
  const added: LeadRow[] = [];

  return leads.map((lead, i): Action => {
    if (lead.patientPhone === null) return { kind: 'to_check', why: 'Lead but no phone found' };
    const previous = input.previousLeads[i];
    const proposed: LeadRow = { ...lead, patientPhone: lead.patientPhone };
    const row = opts.fromRules && previous !== undefined ? keepFilled(proposed, previous) : proposed;

    if (previous !== undefined) {
      stored = stored.filter(s => s.rowRef !== previous.rowRef).concat({ ...row, rowRef: previous.rowRef });
      return { kind: 'update_lead', rowRef: previous.rowRef, row };
    }

    const samePhone = [...stored, ...added].filter(k =>
      k.patientPhone === row.patientPhone && input.now.getTime() - k.postedAt.getTime() <= REPEAT_WINDOW_MS);
    if (samePhone.some(k => similarNames(k.patientName, row.patientName))) return { kind: 'skip_repeat', phone: row.patientPhone };
    if (samePhone.length > 0) return { kind: 'to_check', why: 'Same phone, different name' };
    added.push(row);
    return { kind: 'append_lead', row };
  });
}

// The lead the rules read, if the message has enough labels, a phone, and only one patient: the
// rule fields hold the first value of each label, so a second patient would be lost. The rules
// read the reply and its quoted message together. Gender and City stay blank.
function ruleLead(c: Candidate): LeadRow | null {
  const f = c.ruleFields;
  if (c.labelsFound.length < FALLBACK_MIN_LABELS || f.phone === null) return null;
  const { labels } = matchLabels(c.quotedText === null ? c.text : `${c.text}\n${c.quotedText}`);
  const count = (key: LabelKey) => labels.filter(l => l.key === key).length;
  if (count('patient_name') > 1 || count('patient_contact') > 1) return null;
  return { postedAt: new Date(c.postedAt), patientName: f.patientName ?? '', patientPhone: f.phone, age: f.age, gender: null, condition: f.remarks ?? '', city: '' };
}

// A rules-only update keeps what the earlier row knew for each field the rules left blank.
function keepFilled(row: LeadRow, earlier: LeadRow): LeadRow {
  return {
    ...row,
    patientName: row.patientName || earlier.patientName,
    age: row.age ?? earlier.age,
    gender: row.gender ?? earlier.gender,
    condition: row.condition || earlier.condition,
    city: row.city || earlier.city,
  };
}

function geminiLead(l: GeminiLead, input: RouteInput): Proposed {
  return {
    postedAt: new Date(input.candidate.postedAt),
    patientName: l.patientName ?? '',
    patientPhone: leadPhone(l.patientPhoneRef, input),
    age: l.age,
    gender: l.gender,
    condition: l.condition ?? '',
    city: namedCity(l.city, input.candidate),
  };
}

// Gemini's city if the message or its quoted text names it (any case, any run of spaces), else ''.
function namedCity(city: string | null, c: Candidate): string {
  if (city === null) return '';
  const squash = (s: string) => s.toLowerCase().replace(/\s+/g, ' ');
  return squash(`${c.text}\n${c.quotedText ?? ''}`).includes(squash(city)) ? city : '';
}

// The phone the ref points to; a missing or unknown ref falls back to the message's only phone.
function leadPhone(ref: string | null, input: RouteInput): string | null {
  const mapped = ref === null ? undefined : input.phoneMap[ref];
  if (mapped !== undefined) return mapped;
  return input.candidate.phones.length === 1 ? input.candidate.phones[0] : null;
}

// Similar if OSA similarity is at least 0.8, or one cleaned name contains the other.
// A missing name is similar only to another missing name: '' would be contained in every name.
function similarNames(a: string, b: string): boolean {
  const x = cleanName(a);
  const y = cleanName(b);
  if (x === '' || y === '') return x === y;
  return similarity(x, y) >= NAME_SIMILARITY || x.includes(y) || y.includes(x);
}

// Cut at the first '(', lowercase, keep only letters (any script, with their combining marks)
// and spaces, collapse and trim spaces.
function cleanName(name: string): string {
  return name.split('(')[0].toLowerCase().replace(/[^\p{L}\p{M} ]/gu, '').replace(/ +/g, ' ').trim();
}
