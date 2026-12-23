import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CELL_LIMIT, countOnIstDay, LEADS_HEADERS, leadToRow, LOG_HEADERS, logToRow, matchLeadsForMessage, outcomeCells, phoneFromCell,
  removeEmptyDefaultTab, rowsWith, rowToLead, rowToLog, settingsDefaultRows, settingsFromRows, stateFromJson, statusColour, statusRows, TO_CHECK_HEADERS, toCheckToRow,
} from '../../apps-script/src/gas-store';
import type { LeadRow, LogEntry, ServiceState, StoredLead } from '../../apps-script/src/store';
import { DEFAULT_LEAD_WORDS } from '../../shared/types';
import { formatted, NOW } from './helpers';

// Run with the machine in a zone far from IST, so "today" can't lean on the machine's zone. Review Focus 5.
let savedTz: string | undefined;
beforeAll(() => { savedTz = process.env.TZ; process.env.TZ = 'America/Los_Angeles'; });
afterAll(() => { if (savedTz === undefined) delete process.env.TZ; else process.env.TZ = savedTz; });

const AT = new Date('2026-12-23T05:12:00.000Z');
const LOGGED = new Date('2026-12-23T05:13:00.000Z');
const asha: LeadRow = { postedAt: AT, patientName: 'Asha Rao', patientPhone: '9000000001', age: 25, gender: 'Female', condition: 'sleep disturbance', city: '' };
const quoted = 'Patient Contact: 9000000001';
const entry: LogEntry = {
  messageKey: 'm1|0', messageId: 'm1', postedAt: AT, group: 'Referrals A', text: formatted.text, quotedText: quoted,
  ruleSummary: 'rule: formatted; labels: patient_name; words: patient', candidateJson: JSON.stringify({ ...formatted, quotedText: quoted }),
  geminiRaw: '{"status":"completed"}', outcome: 'lead_added', leadPhones: ['9000000001', '9000000002'],
};

describe('apps-script/gas-store headers', () => {
  it('uses the exact tab columns', () => {
    expect(LEADS_HEADERS).toEqual(['Posted date', 'Patient name', 'Patient phone', 'Age', 'Gender', 'Condition', 'City']);
    expect(TO_CHECK_HEADERS).toEqual(['Posted date', 'Group', "Why it's here", 'Original message', 'Ref']);
    expect(LOG_HEADERS).toEqual(['Logged at', 'Message key', 'Message ID', 'Posted date', 'Group', 'Original text', 'Rules found', 'Gemini answer', 'Outcome', 'Lead phones', 'Candidate']);
  });
});

describe('apps-script/gas-store phoneFromCell (Ruling 5)', () => {
  it.each([
    [9000000001, '9000000001'],          // Sheets returned the phone as a number
    ['9000000001', '9000000001'],
    ['+91 90000 00003', '9000000003'],
    ['090000-00004', '9000000004'],
    ['', ''],
    [null, ''],
    [undefined, ''],
  ])('%o -> %o', (cell, phone) => { expect(phoneFromCell(cell)).toBe(phone); });
});

describe('apps-script/gas-store Leads rows', () => {
  it('writes the 7 Leads columns in order, with blanks for an unknown age and gender', () => {
    const row = leadToRow({ ...asha, age: null, gender: null });
    expect(row).toEqual([AT, 'Asha Rao', '9000000001', '', '', 'sleep disturbance', '']);
    expect(row).toHaveLength(LEADS_HEADERS.length);
  });
  it('reads a row back as the lead it was written from', () => {
    expect(rowToLead(leadToRow(asha), 5)).toEqual({ ...asha, rowRef: 5 });
    expect(rowToLead(leadToRow({ ...asha, age: null, gender: null }), 2)).toEqual({ ...asha, age: null, gender: null, rowRef: 2 });
  });
  it('reads a phone and a name that Sheets returned as numbers as strings', () => {
    const lead = rowToLead([AT, 12345, 9000000001, 25, 'Male', 'anxiety', 'Pune'], 2);
    expect(lead).toEqual({ postedAt: AT, patientName: '12345', patientPhone: '9000000001', age: 25, gender: 'Male', condition: 'anxiety', city: 'Pune', rowRef: 2 });
  });
  it('reads blank, missing or unknown cells as empty', () => {
    expect(rowToLead([AT, null, '', '', 'unknown', null], 3)).toEqual({ postedAt: AT, patientName: '', patientPhone: '', age: null, gender: null, condition: '', city: '', rowRef: 3 });
  });
  it('reads an age typed as text', () => {
    expect(rowToLead([AT, 'Asha Rao', '9000000001', '25', 'Female', '', ''], 2).age).toBe(25);
    expect(rowToLead([AT, 'Asha Rao', '9000000001', 'twenty', 'Female', '', ''], 2).age).toBeNull();
  });
});

describe('apps-script/gas-store To check rows', () => {
  it('writes the 5 To check columns in order', () => {
    const row = toCheckToRow({ postedAt: AT, group: 'Referrals A', why: 'Gemini unsure', original: formatted.text, ref: 'm1|0' });
    expect(row).toEqual([AT, 'Referrals A', 'Gemini unsure', formatted.text, 'm1|0']);
    expect(row).toHaveLength(TO_CHECK_HEADERS.length);
  });
});

describe('apps-script/gas-store Log rows (Ruling 8)', () => {
  it('writes the Log columns in order, with the quoted text only inside the Candidate JSON', () => {
    const row = logToRow(entry, LOGGED);
    expect(row).toEqual([LOGGED, 'm1|0', 'm1', AT, 'Referrals A', formatted.text, entry.ruleSummary, entry.geminiRaw, 'lead_added', '9000000001, 9000000002', entry.candidateJson]);
    expect(row).toHaveLength(LOG_HEADERS.length);
    expect(row).not.toContain(quoted);
  });
  it('reads an entry back, rebuilding the quoted text from the Candidate JSON', () => {
    expect(rowToLog(logToRow(entry, LOGGED))).toEqual(entry);
  });
  it.each([
    ['blank, as a deletion logs it', ''],
    ['cut short', '{"quotedText": "Patient Contact: 9000000001"'],
    ['a message with no quote', JSON.stringify({ ...formatted, quotedText: null })],
  ])('reads the quoted text as empty when the Candidate JSON is %s', (_name, candidateJson) => {
    expect(rowToLog(logToRow({ ...entry, candidateJson }, LOGGED)).quotedText).toBe('');
  });
  it.each([
    [9000000001, ['9000000001']],          // one phone, returned as a number
    ['9000000001, 9000000002', ['9000000001', '9000000002']],
    ['', []],
    [null, []],
  ])('reads the lead phones cell %o as %o', (cell, phones) => {
    const row = logToRow(entry, LOGGED);
    row[9] = cell;
    expect(rowToLog(row).leadPhones).toEqual(phones);
  });
  it('updates an outcome with the same cells a new row has in Gemini answer, Outcome and Lead phones', () => {
    const updated = { ...entry, geminiRaw: 'Gemini error (limit)', outcome: 'to_check:ai_unavailable', leadPhones: [] };
    expect(outcomeCells('Gemini error (limit)', 'to_check:ai_unavailable', [])).toEqual(logToRow(updated, LOGGED).slice(7, 10));
    expect(LOG_HEADERS.slice(7, 10)).toEqual(['Gemini answer', 'Outcome', 'Lead phones']);
  });
  it('cuts text to what one Sheets cell holds', () => {
    const long = 'a'.repeat(CELL_LIMIT + 10);
    expect(CELL_LIMIT).toBe(50000);
    expect(logToRow({ ...entry, text: long, candidateJson: long }, LOGGED)[5]).toHaveLength(CELL_LIMIT);
    expect(logToRow({ ...entry, text: long, candidateJson: long }, LOGGED)[10]).toHaveLength(CELL_LIMIT);
    expect(toCheckToRow({ postedAt: AT, group: 'Referrals A', why: 'Gemini unsure', original: long, ref: 'm1|0' })[3]).toHaveLength(CELL_LIMIT);
  });
});

describe('apps-script/gas-store rowsWith', () => {
  it('gives the Sheet row numbers whose cell is the value; data starts in row 2', () => {
    expect(rowsWith(['m1|0', 'm2|0', 'm1|0'], 'm1|0')).toEqual([2, 4]);
    expect(rowsWith(['m1|0'], 'm9|0')).toEqual([]);
    expect(rowsWith([], 'm1|0')).toEqual([]);
  });
});

describe('apps-script/gas-store matchLeadsForMessage (Ruling 6)', () => {
  const other = new Date('2026-12-20T05:12:00.000Z');
  const leads: StoredLead[] = [
    { ...asha, rowRef: 2 },
    { ...asha, patientName: 'Ravi Kumar', patientPhone: '9000000002', rowRef: 3 },
    { ...asha, postedAt: other, rowRef: 4 },                                        // same phone, another message's date
    { ...asha, patientName: 'Meena Rao', patientPhone: '9000000003', rowRef: 5 },   // another message
  ];
  const log: LogEntry[] = [
    { ...entry, leadPhones: ['9000000002', '9000000001'] },
    { ...entry, messageKey: 'm1|1', leadPhones: ['9000000001'] },                    // an edit that updated row 2
    { ...entry, messageKey: 'm9|0', messageId: 'm9', leadPhones: ['9000000003'] },
  ];
  it('returns each matching Leads row once, in row order', () => {
    expect(matchLeadsForMessage(log, leads, 'm1').map(l => l.rowRef)).toEqual([2, 3]);
  });
  it('finds a row whose phone cell came back as a number', () => {
    const read = rowToLead([AT, 'Asha Rao', 9000000001, 25, 'Female', 'sleep disturbance', ''], 7);
    expect(matchLeadsForMessage(log, [read], 'm1').map(l => l.rowRef)).toEqual([7]);
  });
  it('returns nothing for a message without Log entries or lead phones', () => {
    expect(matchLeadsForMessage(log, leads, 'm7')).toEqual([]);
    expect(matchLeadsForMessage([{ ...entry, leadPhones: [] }], leads, 'm1')).toEqual([]);
  });
});

describe('apps-script/gas-store countOnIstDay (Ruling 7)', () => {
  it('runs with the machine outside IST', () => {
    expect(NOW.getDate()).toBe(22);   // 22 Dec in Los Angeles, 23 Dec in IST
  });
  // Each cell on its own, so a count by the machine's day can't match by chance. NOW is 23 Dec, 10:43 IST.
  it.each([
    ['counts 23 Dec 00:00 IST (22 Dec in Los Angeles)', new Date('2026-12-22T18:30:00.000Z'), 1],
    ['counts 23 Dec 23:59 IST (23 Dec in Los Angeles)', new Date('2026-12-23T18:29:00.000Z'), 1],
    ['skips 22 Dec 23:59 IST (22 Dec in Los Angeles, like NOW there)', new Date('2026-12-22T18:29:00.000Z'), 0],
    ['skips 24 Dec 00:00 IST', new Date('2026-12-23T18:30:00.000Z'), 0],
    ['skips an invalid date', new Date('not a date'), 0],
    ['skips a blank cell', '', 0],
    ['skips text', 'not a date', 0],
    ['skips an empty cell', null, 0],
  ])('%s', (_name, cell, n) => {
    expect(countOnIstDay([cell], NOW)).toBe(n);
  });
  it('adds up the cells on today\'s IST day', () => {
    const cells = [new Date('2026-12-22T18:30:00.000Z'), new Date('2026-12-23T18:29:00.000Z'), new Date('2026-12-22T18:29:00.000Z'), '', null];
    expect(countOnIstDay(cells, NOW)).toBe(2);
  });
});

describe('apps-script/gas-store Settings (Ruling 11)', () => {
  it('reads each value by its label', () => {
    const rows = [
      ['Lead words', 'patient, pt ,, age'],
      ['Alert email', ' owner@example.com '],
      ['Dedicated number', 9000000010],
      ['Expected offline hours', '22:00–08:00'],
      ['Gemini model', 'gemini-test-model'],
    ];
    expect(settingsFromRows(rows)).toEqual({
      alertEmail: 'owner@example.com', dedicatedNumber: '9000000010', offlineHours: '22:00–08:00', geminiModel: 'gemini-test-model', leadWords: ['patient', 'pt', 'age'],
    });
  });
  it('reads a dedicated number typed with +91 and spaces as 10 digits', () => {
    expect(settingsFromRows([['Dedicated number', '+91 90000 00010']]).dedicatedNumber).toBe('9000000010');
  });
  it('reads a blank model and blank lead words as the defaults', () => {
    const defaults = { alertEmail: '', dedicatedNumber: '', offlineHours: '', geminiModel: 'gemini-3.5-flash-lite', leadWords: DEFAULT_LEAD_WORDS };
    expect(settingsFromRows([['Gemini model', ''], ['Lead words', ' , ']])).toEqual(defaults);
    expect(settingsFromRows([])).toEqual(defaults);
  });
  it('fills the Settings tab with the defaults setup writes, which read back as the defaults', () => {
    const rows = settingsDefaultRows('owner@example.com');
    expect(rows).toEqual([
      ['Alert email', 'owner@example.com'],
      ['Dedicated number', ''],
      ['Expected offline hours', ''],
      ['Gemini model', 'gemini-3.5-flash-lite'],
      ['Lead words', DEFAULT_LEAD_WORDS.join(', ')],
    ]);
    expect(settingsFromRows(rows)).toEqual({ alertEmail: 'owner@example.com', dedicatedNumber: '', offlineHours: '', geminiModel: 'gemini-3.5-flash-lite', leadWords: DEFAULT_LEAD_WORDS });
  });
});

describe('apps-script/gas-store stateFromJson', () => {
  const defaults: ServiceState = {
    lastHeartbeatAt: null, lastState: null, lastReadyAt: null, loadingSince: null, lastEmailedStatus: 'Working', geminiState: 'OK', lastError: '', lastErrorAt: null,
  };
  it.each([[null], ['not json'], ['[1]'], ['"text"']])('starts from the defaults when STATE is %o', json => {
    expect(stateFromJson(json)).toEqual(defaults);
  });
  it('fills fields missing from STATE with the defaults', () => {
    expect(stateFromJson('{"lastState":"ready","lastHeartbeatAt":"2026-12-23T05:00:00.000Z"}'))
      .toEqual({ ...defaults, lastState: 'ready', lastHeartbeatAt: '2026-12-23T05:00:00.000Z' });
  });
  it('reads back the state it wrote', () => {
    const s: ServiceState = {
      lastHeartbeatAt: '2026-12-23T05:00:00.000Z', lastState: 'loading', lastReadyAt: null, loadingSince: '2026-12-23T04:45:00.000Z',
      lastEmailedStatus: 'Logged out', geminiState: 'limit', lastError: 'Sheet is busy', lastErrorAt: '2026-12-23T04:50:00.000Z',
    };
    expect(stateFromJson(JSON.stringify(s))).toEqual(s);
  });
  it('reads a STATE saved before loadingSince and lastErrorAt existed', () => {   // Rulings 60 and 64
    const old = '{"lastHeartbeatAt":"2026-12-23T05:00:00.000Z","lastState":"loading","lastReadyAt":null,"lastEmailedStatus":"Working","geminiState":"OK","lastError":"Sheet is busy"}';
    expect(stateFromJson(old)).toEqual({ ...defaults, lastHeartbeatAt: '2026-12-23T05:00:00.000Z', lastState: 'loading', lastError: 'Sheet is busy' });
  });
});

describe('apps-script/gas-store Status', () => {
  it('puts the labels in column A and the values in column B', () => {
    expect(statusRows({ status: 'Working', lastCheckIn: '23 Dec, 10:45', leadsToday: 7, toCheckToday: 2, gemini: 'OK', lastError: '—' })).toEqual([
      ['Extension', 'Working'],
      ['Last check-in', '23 Dec, 10:45'],
      ['Leads today', 7],
      ['To check today', 2],
      ['Gemini', 'OK'],
      ['Last error', '—'],
    ]);
  });
  it('colours Working green and every other status red', () => {
    expect(statusColour('Working')).toBe('#b7e1cd');
    for (const s of ['Stopped', 'Logged out', 'Broken – needs update', 'Wrong WhatsApp account'] as const) expect(statusColour(s)).toBe('#f4c7c3');
  });
});

describe('apps-script/gas-store removeEmptyDefaultTab (Ruling 72)', () => {
  // Just the parts of a Spreadsheet the function uses.
  const fakeSheet = (name: string, lastRow = 0, lastColumn = 0) => ({ getName: () => name, getLastRow: () => lastRow, getLastColumn: () => lastColumn });
  const fakeSpreadsheet = (sheets: ReturnType<typeof fakeSheet>[]) => {
    const ss = {
      sheets,
      getSheetByName: (name: string) => ss.sheets.find(t => t.getName() === name) ?? null,
      getSheets: () => ss.sheets,
      deleteSheet: vi.fn((t: ReturnType<typeof fakeSheet>) => { ss.sheets = ss.sheets.filter(x => x !== t); }),
    };
    return ss;
  };
  const run = (ss: ReturnType<typeof fakeSpreadsheet>) => removeEmptyDefaultTab(ss as unknown as GoogleAppsScript.Spreadsheet.Spreadsheet);

  it('deletes an empty Sheet1 once the BotLeads tabs exist', () => {
    const ss = fakeSpreadsheet([fakeSheet('Sheet1'), fakeSheet('Leads', 1, 7)]);
    run(ss);
    expect(ss.sheets.map(t => t.getName())).toEqual(['Leads']);
  });
  it.each([['with a value in it', fakeSheet('Sheet1', 1, 1)], ['with only a column used', fakeSheet('Sheet1', 0, 2)]])('keeps Sheet1 %s', (_name, sheet1) => {
    const ss = fakeSpreadsheet([sheet1, fakeSheet('Leads', 1, 7)]);
    run(ss);
    expect(ss.deleteSheet).not.toHaveBeenCalled();
  });
  it('keeps Sheet1 when it is the only tab, and does nothing without one', () => {
    const only = fakeSpreadsheet([fakeSheet('Sheet1')]);
    run(only);
    const none = fakeSpreadsheet([fakeSheet('Leads', 1, 7)]);
    run(none);
    expect(only.deleteSheet).not.toHaveBeenCalled();
    expect(none.deleteSheet).not.toHaveBeenCalled();
  });
});
