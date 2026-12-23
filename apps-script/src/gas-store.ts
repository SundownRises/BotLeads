// The SheetStore over the bound spreadsheet's Leads, To check, Log, Status and Settings tabs, with
// ServiceState kept as JSON in Script Property STATE. The row <-> object conversions are small
// pure functions, tested on their own; GasStore only moves rows in and out of the Sheet.

import { DEFAULT_LEAD_WORDS } from '../../shared/types';
import type { LeadRow, LogEntry, ServiceState, Settings, SheetStore, StatusName, StatusView, StoredLead, ToCheckRow } from './store';

type Sheet = GoogleAppsScript.Spreadsheet.Sheet;
type Spreadsheet = GoogleAppsScript.Spreadsheet.Spreadsheet;

const TABS = { leads: 'Leads', toCheck: 'To check', log: 'Log', status: 'Status', settings: 'Settings' } as const;
const DEFAULT_TAB = 'Sheet1';
export const LEADS_HEADERS = ['Posted date', 'Patient name', 'Patient phone', 'Age', 'Gender', 'Condition', 'City'];
export const TO_CHECK_HEADERS = ['Posted date', 'Group', "Why it's here", 'Original message', 'Ref'];
export const LOG_HEADERS = ['Logged at', 'Message key', 'Message ID', 'Posted date', 'Group', 'Original text', 'Rules found', 'Gemini answer', 'Outcome', 'Lead phones', 'Candidate'];
const STATUS_LABELS = ['Extension', 'Last check-in', 'Leads today', 'To check today', 'Gemini', 'Last error'];
const SETTING = { alertEmail: 'Alert email', dedicatedNumber: 'Dedicated number', offlineHours: 'Expected offline hours', geminiModel: 'Gemini model', leadWords: 'Lead words' } as const;

const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
/** The most characters one Sheets cell holds. Longer text is cut, so an outsized message can't make every write fail. */
export const CELL_LIMIT = 50000;
const STATE_PROPERTY = 'STATE';
const DEFAULT_STATE: ServiceState = {
  lastHeartbeatAt: null, lastState: null, lastReadyAt: null, loadingSince: null, lastEmailedStatus: 'Working', geminiState: 'OK', lastError: '', lastErrorAt: null,
};

// Number formats. Text cells are plain text ('@'), so Sheets keeps leading digits, and doesn't
// read a message as a number, date or formula.
const DATE = 'dd mmm yyyy hh:mm';
const TEXT = '@';
const WHOLE = '0';
const LEADS_FORMATS = [DATE, TEXT, TEXT, WHOLE, TEXT, TEXT, TEXT];
const TO_CHECK_FORMATS = [DATE, TEXT, TEXT, TEXT, TEXT];
const LOG_FORMATS = [DATE, TEXT, TEXT, DATE, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT];
const OUTCOME_FORMATS = [TEXT, TEXT, TEXT];
const STATUS_FORMATS = [[TEXT], [TEXT], [WHOLE], [WHOLE], [TEXT], [TEXT]];

// The 1-based columns the store finds rows by or writes on their own.
const POSTED_COL = 1;
const LOG_KEY_COL = 2;
const LOG_GEMINI_COL = 8;   // Gemini answer, Outcome and Lead phones sit side by side from here
const LOG_OUTCOME_COL = 9;
const TO_CHECK_REF_COL = 5;

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;   // IST is UTC+05:30 all year
const DAY_MS = 24 * 60 * 60 * 1000;
const GREEN = '#b7e1cd';
const RED = '#f4c7c3';

export class GasStore implements SheetStore {
  constructor(private readonly ss: Spreadsheet, private readonly props: GoogleAppsScript.Properties.Properties) {}

  hasLogKey(messageKey: string): boolean {
    return rowsWith(this.column(TABS.log, LOG_KEY_COL), messageKey).length > 0;
  }

  appendLog(e: LogEntry): void {
    appendCells(this.sheet(TABS.log), logToRow(e, new Date()), LOG_FORMATS);
  }

  setLogOutcome(messageKey: string, outcome: string, geminiRaw: string, leadPhones: string[]): void {
    const [r] = rowsWith(this.column(TABS.log, LOG_KEY_COL), messageKey);
    if (r === undefined) throw new Error(`No Log entry ${messageKey}`);
    writeCells(this.sheet(TABS.log), r, LOG_GEMINI_COL, outcomeCells(geminiRaw, outcome, leadPhones), OUTCOME_FORMATS);
  }

  logEntriesWithOutcome(outcome: string, limit: number): LogEntry[] {
    const sheet = this.sheet(TABS.log);
    return rowsWith(this.column(TABS.log, LOG_OUTCOME_COL), outcome)
      .slice(0, limit)
      .map(r => rowToLog(sheet.getRange(r, 1, 1, LOG_HEADERS.length).getValues()[0]));
  }

  leadsSince(since: Date): StoredLead[] {
    return this.leads().filter(l => l.postedAt.getTime() >= since.getTime());
  }

  leadsForMessage(messageId: string): StoredLead[] {
    return matchLeadsForMessage(this.rows(TABS.log, LOG_HEADERS.length).map(rowToLog), this.leads(), messageId);
  }

  appendLead(row: LeadRow): void {
    appendCells(this.sheet(TABS.leads), leadToRow(row), LEADS_FORMATS);
  }

  updateLead(rowRef: number, row: LeadRow): void {
    const sheet = this.sheet(TABS.leads);
    if (rowRef < 2 || rowRef > sheet.getLastRow()) throw new Error(`No Leads row ${rowRef}`);
    writeCells(sheet, rowRef, 1, leadToRow(row), LEADS_FORMATS);
  }

  appendToCheck(row: ToCheckRow): void {
    appendCells(this.sheet(TABS.toCheck), toCheckToRow(row), TO_CHECK_FORMATS);
  }

  removeToCheck(ref: string): void {
    const sheet = this.sheet(TABS.toCheck);
    for (const r of rowsWith(this.column(TABS.toCheck, TO_CHECK_REF_COL), ref).reverse()) {
      // Sheets won't delete a tab's last row below the frozen header, so keep a spare one.
      if (sheet.getMaxRows() - sheet.getFrozenRows() <= 1) sheet.insertRowAfter(sheet.getMaxRows());
      sheet.deleteRow(r);
    }
  }

  // One range write, so a failure leaves the old row whole (Ruling 25).
  replaceToCheck(ref: string, row: ToCheckRow): void {
    const [r] = rowsWith(this.column(TABS.toCheck, TO_CHECK_REF_COL), ref);
    if (r === undefined) this.appendToCheck(row);
    else writeCells(this.sheet(TABS.toCheck), r, 1, toCheckToRow(row), TO_CHECK_FORMATS);
  }

  readSettings(): Settings {
    const sheet = this.sheet(TABS.settings);
    const last = sheet.getLastRow();
    return settingsFromRows(last === 0 ? [] : sheet.getRange(1, 1, last, 2).getValues());
  }

  readState(): ServiceState {
    return stateFromJson(this.props.getProperty(STATE_PROPERTY));
  }

  writeState(s: ServiceState): void {
    this.props.setProperty(STATE_PROPERTY, JSON.stringify(s));
  }

  writeStatus(v: StatusView): void {
    const sheet = this.sheet(TABS.status);
    sheet.getRange(1, 2, STATUS_LABELS.length, 1).setNumberFormats(STATUS_FORMATS);
    sheet.getRange(1, 1, STATUS_LABELS.length, 2).setValues(statusRows(v));
    sheet.getRange(1, 2).setBackground(statusColour(v.status));
  }

  countsToday(now: Date): { leads: number; toCheck: number } {
    return {
      leads: countOnIstDay(this.column(TABS.leads, POSTED_COL), now),
      toCheck: countOnIstDay(this.column(TABS.toCheck, POSTED_COL), now),
    };
  }

  private leads(): StoredLead[] {
    return this.rows(TABS.leads, LEADS_HEADERS.length).map((cells, i) => rowToLead(cells, i + 2));
  }

  private sheet(name: string): Sheet {
    const sheet = this.ss.getSheetByName(name);
    if (sheet === null) throw new Error(`The ${name} tab is missing; run setup`);
    return sheet;
  }

  // The data rows, from row 2, `width` cells each.
  private rows(name: string, width: number): unknown[][] {
    const sheet = this.sheet(name);
    const last = sheet.getLastRow();
    return last < 2 ? [] : sheet.getRange(2, 1, last - 1, width).getValues();
  }

  // One column of the data rows, from row 2.
  private column(name: string, col: number): unknown[] {
    const sheet = this.sheet(name);
    const last = sheet.getLastRow();
    return last < 2 ? [] : sheet.getRange(2, col, last - 1, 1).getValues().map(r => r[0]);
  }
}

/**
 * Creates any missing tab, writes the headers or labels on an empty one, and fills each blank
 * Settings value with its default. Never overwrites what is already there. Then removes the
 * new Sheet's empty default tab.
 */
export function setUpTabs(ss: Spreadsheet, alertEmail: string): void {
  const tables: [string, string[]][] = [[TABS.leads, LEADS_HEADERS], [TABS.toCheck, TO_CHECK_HEADERS], [TABS.log, LOG_HEADERS]];
  for (const [name, headers] of tables) {
    const sheet = ss.getSheetByName(name) ?? ss.insertSheet(name);
    if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
      sheet.setFrozenRows(1);
    }
  }

  const status = ss.getSheetByName(TABS.status) ?? ss.insertSheet(TABS.status);
  if (status.getLastRow() === 0) status.getRange(1, 1, STATUS_LABELS.length, 1).setValues(STATUS_LABELS.map(l => [l]));

  const settings = ss.getSheetByName(TABS.settings) ?? ss.insertSheet(TABS.settings);
  settings.getRange('B:B').setNumberFormat(TEXT);   // a typed number or time stays as typed
  for (const [label, value] of settingsDefaultRows(alertEmail)) {
    const last = settings.getLastRow();
    const labels = last === 0 ? [] : settings.getRange(1, 1, last, 1).getValues().map(r => textFromCell(r[0]).trim());
    const i = labels.indexOf(label);
    if (i === -1) settings.getRange(last + 1, 1, 1, 2).setValues([[label, value]]);
    else if (value !== '' && textFromCell(settings.getRange(i + 1, 2).getValue()).trim() === '') settings.getRange(i + 1, 2).setValue(value);
  }
  removeEmptyDefaultTab(ss);
}

/** Deletes the tab a new Sheet starts with, `Sheet1`, if it is empty and not the only tab. Anything typed into it keeps it. */
export function removeEmptyDefaultTab(ss: Spreadsheet): void {
  const sheet = ss.getSheetByName(DEFAULT_TAB);
  if (sheet !== null && sheet.getLastRow() === 0 && sheet.getLastColumn() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sheet);
}

// --- Rows <-> objects (pure) ---

/** A phone cell as 10 digits; Sheets may give it back as a number. A blank cell is ''. */
export function phoneFromCell(v: unknown): string {
  return textFromCell(v).replace(/\D/g, '').slice(-10);
}

/** The Leads columns for a lead. An unknown age or gender is a blank cell. */
export function leadToRow(row: LeadRow): unknown[] {
  return [row.postedAt, row.patientName, row.patientPhone, row.age ?? '', row.gender ?? '', row.condition, row.city].map(clip);
}

/** A Leads row as a lead, whatever types Sheets gave back: the name and phone are always strings. */
export function rowToLead(cells: unknown[], rowRef: number): StoredLead {
  return {
    postedAt: dateFromCell(cells[0]),
    patientName: textFromCell(cells[1]),
    patientPhone: phoneFromCell(cells[2]),
    age: ageFromCell(cells[3]),
    gender: cells[4] === 'Male' || cells[4] === 'Female' ? cells[4] : null,
    condition: textFromCell(cells[5]),
    city: textFromCell(cells[6]),
    rowRef,
  };
}

/** The To check columns for a row. */
export function toCheckToRow(row: ToCheckRow): unknown[] {
  return [row.postedAt, row.group, row.why, row.original, row.ref].map(clip);
}

/** The Log columns for an entry. The quoted text has no column of its own: it is in the Candidate JSON. */
export function logToRow(e: LogEntry, loggedAt: Date): unknown[] {
  return [loggedAt, e.messageKey, e.messageId, e.postedAt, e.group, e.text, e.ruleSummary, ...outcomeCells(e.geminiRaw, e.outcome, e.leadPhones), e.candidateJson].map(clip);
}

/** The Gemini answer, Outcome and Lead phones cells of a Log row. */
export function outcomeCells(geminiRaw: string, outcome: string, leadPhones: string[]): unknown[] {
  return [geminiRaw, outcome, leadPhones.join(', ')].map(clip);
}

/** A Log row as an entry. The quoted text comes from the Candidate JSON, or is '' if that can't be read. */
export function rowToLog(cells: unknown[]): LogEntry {
  const candidateJson = textFromCell(cells[10]);
  return {
    messageKey: textFromCell(cells[1]),
    messageId: textFromCell(cells[2]),
    postedAt: dateFromCell(cells[3]),
    group: textFromCell(cells[4]),
    text: textFromCell(cells[5]),
    quotedText: quotedTextOf(candidateJson),
    ruleSummary: textFromCell(cells[6]),
    candidateJson,
    geminiRaw: textFromCell(cells[7]),
    outcome: textFromCell(cells[8]),
    leadPhones: textFromCell(cells[9]).split(',').map(phoneFromCell).filter(p => p !== ''),
  };
}

/** The Sheet row numbers whose cell is `value`, for the cells of a column read from row 2. */
export function rowsWith(cells: unknown[], value: string): number[] {
  return cells.flatMap((c, i) => (textFromCell(c) === value ? [i + 2] : []));
}

/**
 * The Leads rows a message added or updated: those whose phone and posted date match a lead
 * phone of one of the message's Log entries. Each row once, in row order.
 */
export function matchLeadsForMessage(log: LogEntry[], leads: StoredLead[], messageId: string): StoredLead[] {
  const added = new Set(log.filter(e => e.messageId === messageId).flatMap(e => e.leadPhones.map(phone => `${phone}@${e.postedAt.getTime()}`)));
  return leads.filter(l => added.has(`${l.patientPhone}@${l.postedAt.getTime()}`));
}

/** How many of the posted-date cells fall on the IST calendar day of `now`. Blank or non-date cells don't count. */
export function countOnIstDay(cells: unknown[], now: Date): number {
  const today = istDay(now);
  return cells.filter(c => istDay(dateFromCell(c)) === today).length;
}

/** The Settings tab, read by its column A labels. A blank model or lead words list reads as the default. */
export function settingsFromRows(rows: unknown[][]): Settings {
  const byLabel = new Map<string, unknown>();
  for (const r of rows) {
    const label = textFromCell(r[0]).trim();
    if (!byLabel.has(label)) byLabel.set(label, r[1]);
  }
  const value = (label: string) => textFromCell(byLabel.get(label)).trim();
  const leadWords = value(SETTING.leadWords).split(',').map(w => w.trim()).filter(w => w !== '');
  return {
    alertEmail: value(SETTING.alertEmail),
    dedicatedNumber: phoneFromCell(byLabel.get(SETTING.dedicatedNumber)),
    offlineHours: value(SETTING.offlineHours),
    geminiModel: value(SETTING.geminiModel) || DEFAULT_MODEL,
    leadWords: leadWords.length > 0 ? leadWords : [...DEFAULT_LEAD_WORDS],
  };
}

/** The Settings rows setup fills in: labels in column A, defaults in column B. */
export function settingsDefaultRows(alertEmail: string): [string, string][] {
  return [
    [SETTING.alertEmail, alertEmail],
    [SETTING.dedicatedNumber, ''],
    [SETTING.offlineHours, ''],
    [SETTING.geminiModel, DEFAULT_MODEL],
    [SETTING.leadWords, DEFAULT_LEAD_WORDS.join(', ')],
  ];
}

/**
 * The state stored in STATE, over the defaults. Missing or unreadable JSON gives the defaults, and a
 * field the stored JSON lacks (say, one added in a later version) takes its default.
 */
export function stateFromJson(json: string | null): ServiceState {
  try {
    const v: unknown = json === null ? null : JSON.parse(json);
    if (typeof v === 'object' && v !== null && !Array.isArray(v)) return { ...DEFAULT_STATE, ...(v as Partial<ServiceState>) };
  } catch {
    // Unreadable: start again from the defaults.
  }
  return { ...DEFAULT_STATE };
}

/** The Status tab: labels in column A, values in column B. */
export function statusRows(v: StatusView): unknown[][] {
  const values = [v.status, v.lastCheckIn, v.leadsToday, v.toCheckToday, v.gemini, v.lastError].map(clip);
  return STATUS_LABELS.map((label, i) => [label, values[i]]);
}

/** B1's colour: green for Working, red for anything else. */
export function statusColour(s: StatusName): string {
  return s === 'Working' ? GREEN : RED;
}

// One row in one write, after its formats are set so the text stays text (Ruling 9). The grid
// grows by a row when the tab is full.
function appendCells(sheet: Sheet, values: unknown[], formats: string[]): void {
  const r = sheet.getLastRow() + 1;
  if (r > sheet.getMaxRows()) sheet.insertRowAfter(sheet.getMaxRows());
  writeCells(sheet, r, 1, values, formats);
}

function writeCells(sheet: Sheet, row: number, col: number, values: unknown[], formats: string[]): void {
  sheet.getRange(row, col, 1, values.length).setNumberFormats([formats]).setValues([values]);
}

function textFromCell(v: unknown): string {
  return String(v ?? '');
}

// A date cell as a Date; anything else is an invalid Date, which matches no day or time.
function dateFromCell(v: unknown): Date {
  if (Object.prototype.toString.call(v) === '[object Date]') return new Date((v as Date).getTime());
  return new Date(typeof v === 'string' && v !== '' ? v : NaN);
}

function ageFromCell(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

function quotedTextOf(candidateJson: string): string {
  try {
    const c: unknown = JSON.parse(candidateJson);
    const quoted = typeof c === 'object' && c !== null ? (c as Record<string, unknown>).quotedText : undefined;
    return typeof quoted === 'string' ? quoted : '';
  } catch {
    return '';
  }
}

// The IST calendar day as a day number; NaN for an invalid Date.
function istDay(d: Date): number {
  return Math.floor((d.getTime() + IST_OFFSET_MS) / DAY_MS);
}

function clip(v: unknown): unknown {
  return typeof v === 'string' && v.length > CELL_LIMIT ? v.slice(0, CELL_LIMIT) : v;
}
