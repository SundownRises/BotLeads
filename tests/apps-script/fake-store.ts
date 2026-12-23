// An in-memory SheetStore for tests. Rows are copied in and out, as the real Sheet would.

import type { LeadRow, LogEntry, ServiceState, Settings, SheetStore, StatusView, StoredLead, ToCheckRow } from '../../apps-script/src/store';

export const DEFAULT_STATE: ServiceState = {
  lastHeartbeatAt: null, lastState: null, lastReadyAt: null, loadingSince: null, lastEmailedStatus: 'Working', geminiState: 'OK', lastError: '', lastErrorAt: null,
};

// The date in IST, as YYYY-MM-DD.
const istDay = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

export class FakeStore implements SheetStore {
  leads: LeadRow[] = [];          // Leads row n is leads[n - 2]: row 1 holds the headers
  toCheck: ToCheckRow[] = [];
  log: LogEntry[] = [];
  state: ServiceState = { ...DEFAULT_STATE };
  status: StatusView | null = null;

  constructor(public settings: Settings) {}

  hasLogKey(messageKey: string): boolean {
    return this.log.some(e => e.messageKey === messageKey);
  }

  appendLog(e: LogEntry): void {
    this.log.push({ ...e, leadPhones: [...e.leadPhones] });
  }

  setLogOutcome(messageKey: string, outcome: string, geminiRaw: string, leadPhones: string[]): void {
    const entry = this.log.find(e => e.messageKey === messageKey);
    if (entry === undefined) throw new Error(`No Log entry ${messageKey}`);
    Object.assign(entry, { outcome, geminiRaw, leadPhones: [...leadPhones] });
  }

  logEntriesWithOutcome(outcome: string, limit: number): LogEntry[] {
    return this.log.filter(e => e.outcome === outcome).slice(0, limit).map(e => ({ ...e }));
  }

  leadsSince(since: Date): StoredLead[] {
    return this.stored().filter(l => l.postedAt.getTime() >= since.getTime());
  }

  // The leads whose phone and posted date match a lead phone of one of the message's Log entries.
  leadsForMessage(messageId: string): StoredLead[] {
    const added = this.log
      .filter(e => e.messageId === messageId)
      .flatMap(e => e.leadPhones.map(phone => ({ phone, at: e.postedAt.getTime() })));
    return this.stored().filter(l => added.some(a => a.phone === l.patientPhone && a.at === l.postedAt.getTime()));
  }

  appendLead(row: LeadRow): void {
    this.leads.push({ ...row });
  }

  updateLead(rowRef: number, row: LeadRow): void {
    if (this.leads[rowRef - 2] === undefined) throw new Error(`No Leads row ${rowRef}`);
    this.leads[rowRef - 2] = { ...row };
  }

  appendToCheck(row: ToCheckRow): void {
    this.toCheck.push({ ...row });
  }

  removeToCheck(ref: string): void {
    this.toCheck = this.toCheck.filter(r => r.ref !== ref);
  }

  replaceToCheck(ref: string, row: ToCheckRow): void {
    const i = this.toCheck.findIndex(r => r.ref === ref);
    if (i === -1) this.toCheck.push({ ...row });
    else this.toCheck[i] = { ...row };
  }

  readSettings(): Settings {
    return { ...this.settings, leadWords: [...this.settings.leadWords] };
  }

  readState(): ServiceState {
    return { ...this.state };
  }

  writeState(s: ServiceState): void {
    this.state = { ...s };
  }

  writeStatus(v: StatusView): void {
    this.status = { ...v };
  }

  countsToday(now: Date): { leads: number; toCheck: number } {
    const today = istDay(now);
    return {
      leads: this.leads.filter(l => istDay(l.postedAt) === today).length,
      toCheck: this.toCheck.filter(r => istDay(r.postedAt) === today).length,
    };
  }

  private stored(): StoredLead[] {
    return this.leads.map((row, i) => ({ ...row, rowRef: i + 2 }));
  }
}
