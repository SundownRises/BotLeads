// What the Apps Script keeps in the Sheet, and the interface it reads and writes it through.

import type { ExtState } from '../../shared/types';

/** One Leads tab row: Posted date | Patient name | Patient phone | Age | Gender | Condition | City. Unknown text is ''. */
export interface LeadRow { postedAt: Date; patientName: string; patientPhone: string; age: number | null; gender: 'Male' | 'Female' | null; condition: string; city: string }
/** A Leads row already in the Sheet; `rowRef` says where it is. */
export interface StoredLead extends LeadRow { rowRef: number }
/** The To check tab's "Why it's here" values. */
export type WhyText = 'Gemini unsure' | 'AI unavailable' | 'Lead but no phone found' | 'Same phone, different name';
/** The Status tab's extension status. */
export type StatusName = 'Working' | 'Stopped' | 'Logged out' | 'Broken – needs update' | 'Wrong WhatsApp account';

/** One To check tab row: Posted date | Group | Why it's here | Original message | Ref. `ref` is the message key. */
export interface ToCheckRow { postedAt: Date; group: string; why: WhyText; original: string; ref: string }
/** One Log tab row: a possible lead or a deletion, and where it went. `leadPhones` are the phones it added or updated in Leads. */
export interface LogEntry { messageKey: string; messageId: string; postedAt: Date; group: string; text: string; quotedText: string; ruleSummary: string; candidateJson: string; geminiRaw: string; outcome: string; leadPhones: string[] }
/** The Settings tab. */
export interface Settings { alertEmail: string; dedicatedNumber: string; offlineHours: string; geminiModel: string; leadWords: string[] }
/**
 * What the script remembers between runs. Times are ISO 8601 UTC.
 * - loadingSince: when the current unbroken run of `loading` check-ins began; null in any other state.
 * - lastErrorAt: when lastError happened.
 */
export interface ServiceState {
  lastHeartbeatAt: string | null; lastState: ExtState | null; lastReadyAt: string | null; loadingSince: string | null;
  lastEmailedStatus: StatusName; geminiState: 'OK' | 'limit' | 'key'; lastError: string; lastErrorAt: string | null;
}
/** The Status tab's values. */
export interface StatusView { status: StatusName; lastCheckIn: string; leadsToday: number; toCheckToday: number; gemini: string; lastError: string }

export interface SheetStore {
  hasLogKey(messageKey: string): boolean;
  appendLog(e: LogEntry): void;
  setLogOutcome(messageKey: string, outcome: string, geminiRaw: string, leadPhones: string[]): void;
  logEntriesWithOutcome(outcome: string, limit: number): LogEntry[];
  leadsSince(since: Date): StoredLead[];
  /** The Leads rows this message added or updated, found through its Log entries; each row once, in row order. */
  leadsForMessage(messageId: string): StoredLead[];
  appendLead(row: LeadRow): void;
  updateLead(rowRef: number, row: LeadRow): void;
  appendToCheck(row: ToCheckRow): void;
  /** Removes the To check row whose Ref is `ref`. */
  removeToCheck(ref: string): void;
  /** Overwrites the To check row whose Ref is `ref` in place, or appends `row` if there is none. */
  replaceToCheck(ref: string, row: ToCheckRow): void;
  readSettings(): Settings;
  readState(): ServiceState;
  writeState(s: ServiceState): void;
  writeStatus(v: StatusView): void;
  countsToday(now: Date): { leads: number; toCheck: number };
}
