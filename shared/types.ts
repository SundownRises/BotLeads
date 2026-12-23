export type LabelKey = 'patient_name' | 'patient_age' | 'patient_contact' | 'referred_by' | 'price_per_session' | 'remarks';
export interface RuleFields { patientName: string | null; age: number | null; phone: string | null; remarks: string | null }
export interface Candidate {
  messageKey: string;      // `${messageId}|${editedAt ?? 0}`
  messageId: string;
  group: string;
  postedAt: string;        // ISO 8601 UTC
  text: string;            // body with mentions removed
  quotedText: string | null;
  phones: string[];        // 10-digit, unique, in order found
  labelsFound: LabelKey[];
  ruleFields: RuleFields;
  isEdit: boolean;
}
export type ExtState = 'ready' | 'logged_out' | 'loading' | 'error' | 'wrong_account';
export interface ExtSettings { dedicatedNumber: string; leadWords: string[] }
export interface NearMiss { at: string; group: string; text: string; reason: string }
export type ExtRequest =
  | { secret: string; type: 'heartbeat'; state: ExtState; extensionVersion: string; waJsVersion: string }
  | { secret: string; type: 'candidate'; candidate: Candidate }
  | { secret: string; type: 'revoke'; messageId: string };
type WithoutSecret<T> = T extends unknown ? Omit<T, 'secret'> : never;   // distributes over the union
export type ExtBody = WithoutSecret<ExtRequest>;
export type ExtResponse =
  | { ok: true; outcome?: string; settings?: ExtSettings }
  | { ok: false; error: 'bad_secret' | 'bad_request' | 'server_error' };
export const DEFAULT_LEAD_WORDS: string[] = [
  'patient', 'pt', 'age', 'yrs', 'years', 'male', 'female', 'dr', 'doctor', 'hospital',
  'clinic', 'refer', 'referral', 'referred', 'session', 'assessment', 'appointment', 'book', 'consult', 'contact',
  'call', 'therapy', 'treatment', 'diagnosis', 'complaint',
];
