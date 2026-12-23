import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildStatusView, computeStatus, decideEmail, formatIst, isInOfflineHours } from '../../apps-script/src/status';
import type { ServiceState } from '../../apps-script/src/store';

// Run every test here with the machine in a zone far from IST, so code that leans on the
// machine's zone gets the wrong day and hour. Review Focus 5.
let savedTz: string | undefined;
beforeAll(() => { savedTz = process.env.TZ; process.env.TZ = 'America/Los_Angeles'; });
afterAll(() => { if (savedTz === undefined) delete process.env.TZ; else process.env.TZ = savedTz; });

const base: ServiceState = { lastHeartbeatAt: null, lastState: null, lastReadyAt: null, lastEmailedStatus: 'Working', geminiState: 'OK', lastError: '' };
const now = new Date('2026-12-23T05:00:00Z');
const ago = (m: number) => new Date(now.getTime() - m * 60000).toISOString();

describe('apps-script/status formatIst', () => {
  it('runs with the machine outside IST', () => {
    expect(new Date('2026-12-23T05:15:00Z').getHours()).toBe(21);   // 22 Dec, 21:15 in Los Angeles
  });
  it('formats in IST whatever the machine zone is', () => {   // Review Focus 5
    expect(formatIst(new Date('2026-12-23T05:15:00Z'))).toBe('23 Dec, 10:45');
  });
  it('shows IST midnight as 00:00 of the next day', () => {
    expect(formatIst(new Date('2026-12-23T18:30:00Z'))).toBe('24 Dec, 00:00');
  });
  it('writes every month in three letters, September too', () => {   // Ruling 22
    expect(formatIst(new Date('2026-09-10T05:15:00Z'))).toBe('10 Sep, 10:45');
  });
});

describe('apps-script/status computeStatus', () => {
  it.each([
    [{ lastHeartbeatAt: ago(10), lastState: 'ready' }, 'Working'],
    [{ lastHeartbeatAt: ago(61), lastState: 'ready' }, 'Stopped'],
    [{ lastHeartbeatAt: null }, 'Stopped'],
    [{ lastHeartbeatAt: ago(5), lastState: 'logged_out' }, 'Logged out'],
    [{ lastHeartbeatAt: ago(5), lastState: 'error' }, 'Broken – needs update'],
    [{ lastHeartbeatAt: ago(5), lastState: 'wrong_account' }, 'Wrong WhatsApp account'],
    [{ lastHeartbeatAt: ago(5), lastState: 'loading', lastReadyAt: ago(30) }, 'Working'],
    [{ lastHeartbeatAt: ago(5), lastState: 'loading', lastReadyAt: ago(90) }, 'Stopped'],
  ])('status %o -> %s', (p, s) => { expect(computeStatus({ ...base, ...p } as ServiceState, now)).toBe(s); });
  it.each([
    ['a check-in exactly 60 minutes old', { lastHeartbeatAt: ago(60), lastState: 'ready' }, 'Working'],
    ['loading, ready exactly 60 minutes ago', { lastHeartbeatAt: ago(5), lastState: 'loading', lastReadyAt: ago(60) }, 'Working'],
    ['loading, never ready', { lastHeartbeatAt: ago(5), lastState: 'loading', lastReadyAt: null }, 'Stopped'],
    ['an old check-in that said logged out', { lastHeartbeatAt: ago(61), lastState: 'logged_out' }, 'Stopped'],
    ['a check-in time that is not a date', { lastHeartbeatAt: 'garbage', lastState: 'ready' }, 'Stopped'],
  ])('%s', (_name, p, s) => { expect(computeStatus({ ...base, ...p } as ServiceState, now)).toBe(s); });
});

describe('apps-script/status isInOfflineHours', () => {
  it.each([
    ['2026-12-23T18:00:00Z', '22:00–08:00', true],   // 23:30 IST
    ['2026-12-23T03:00:00Z', '22:00–08:00', false],  // 08:30 IST
    ['2026-12-23T06:30:00Z', '09:00-17:00', true],   // 12:00 IST
    ['2026-12-23T06:30:00Z', '', false],
    ['2026-12-23T06:30:00Z', 'abc', false],
    ['2026-12-23T00:00:00Z', '22:00–08:00', true],   // 05:30 IST, after midnight
    ['2026-12-23T16:30:00Z', '22:00–08:00', true],   // 22:00 IST, the window opens
    ['2026-12-23T02:30:00Z', '22:00–08:00', false],  // 08:00 IST, the window has closed
    ['2026-12-23T18:00:00Z', ' 22:00 – 08:00 ', true],
    ['2026-12-23T03:30:00Z', '9:00-17:00', true],    // 09:00 IST
    ['2026-12-23T18:00:00Z', '25:00–08:00', false],
    ['2026-12-23T18:00:00Z', '22:00–08:60', false],
    ['2026-12-23T18:00:00Z', '22:00', false],
  ])('offline hours at %s with %s', (t, spec, want) => { expect(isInOfflineHours(new Date(t), spec)).toBe(want); });
});

describe('apps-script/status decideEmail', () => {
  const common = { now: new Date('2026-12-23T18:00:00Z'), lastCheckIn: '23 Dec, 22:30', sheetUrl: 'https://x' };
  it('emails once when it turns red, not during offline hours for Stopped, and once when it recovers', () => {
    expect(decideEmail({ ...common, next: 'Stopped', lastEmailed: 'Working', offlineHours: '22:00–08:00' })).toEqual({ send: false });
    expect(decideEmail({ ...common, next: 'Logged out', lastEmailed: 'Working', offlineHours: '22:00–08:00' })).toMatchObject({ send: true, subject: 'BotLeads needs attention: Logged out', emailedStatus: 'Logged out' });
    expect(decideEmail({ ...common, next: 'Stopped', lastEmailed: 'Stopped', offlineHours: '' })).toEqual({ send: false });
    expect(decideEmail({ ...common, next: 'Working', lastEmailed: 'Stopped', offlineHours: '' })).toMatchObject({ send: true, subject: 'BotLeads is working again', emailedStatus: 'Working' });
    expect(decideEmail({ ...common, next: 'Working', lastEmailed: 'Working', offlineHours: '' })).toEqual({ send: false });
  });
  it('emails Stopped outside the offline hours', () => {
    expect(decideEmail({ ...common, next: 'Stopped', lastEmailed: 'Working', offlineHours: '09:00-17:00' })).toMatchObject({ send: true, subject: 'BotLeads needs attention: Stopped', emailedStatus: 'Stopped' });
  });
  it('emails Broken and Wrong WhatsApp account during the offline hours', () => {
    expect(decideEmail({ ...common, next: 'Broken – needs update', lastEmailed: 'Working', offlineHours: '22:00–08:00' })).toMatchObject({ send: true, subject: 'BotLeads needs attention: Broken – needs update' });
    expect(decideEmail({ ...common, next: 'Wrong WhatsApp account', lastEmailed: 'Working', offlineHours: '22:00–08:00' })).toMatchObject({ send: true, subject: 'BotLeads needs attention: Wrong WhatsApp account' });
  });
  describe('back to Working (Ruling 21)', () => {   // common.now is 23:30 IST
    it('waits until the offline hours end when it was Stopped', () => {
      expect(decideEmail({ ...common, next: 'Working', lastEmailed: 'Stopped', offlineHours: '22:00–08:00' })).toEqual({ send: false });
    });
    it('emails at once when it was Stopped and the offline hours are over', () => {
      expect(decideEmail({ ...common, next: 'Working', lastEmailed: 'Stopped', offlineHours: '09:00-17:00' })).toMatchObject({ send: true, subject: 'BotLeads is working again', emailedStatus: 'Working' });
    });
    it('emails during the offline hours when it was Logged out', () => {
      expect(decideEmail({ ...common, next: 'Working', lastEmailed: 'Logged out', offlineHours: '22:00–08:00' })).toMatchObject({ send: true, subject: 'BotLeads is working again', emailedStatus: 'Working' });
    });
  });
  describe('staying red (Ruling 24: no repeat emails while it stays red)', () => {
    it('sends nothing going from Stopped to Logged out', () => {
      expect(decideEmail({ ...common, next: 'Logged out', lastEmailed: 'Stopped', offlineHours: '' })).toEqual({ send: false });
    });
    it('sends nothing going from Logged out to Stopped', () => {
      expect(decideEmail({ ...common, next: 'Stopped', lastEmailed: 'Logged out', offlineHours: '' })).toEqual({ send: false });
    });
  });
  it('writes the status, the IST check-in and the Sheet link in the body', () => {
    const e = decideEmail({ ...common, next: 'Logged out', lastEmailed: 'Working', offlineHours: '' });
    expect(e).toEqual({
      send: true, subject: 'BotLeads needs attention: Logged out', emailedStatus: 'Logged out',
      body: 'BotLeads status: Logged out\nLast check-in: 23 Dec, 22:30 (IST)\nSheet: https://x',
    });
  });
});

describe('apps-script/status buildStatusView', () => {
  const counts = { leads: 7, toCheck: 2 };
  it('shows the status, the IST check-in, the counts, the Gemini state and the last error', () => {
    const s: ServiceState = { ...base, lastHeartbeatAt: '2026-12-23T04:45:00.000Z', lastState: 'ready', lastReadyAt: '2026-12-23T04:45:00.000Z', lastError: 'Sheet is busy' };
    expect(buildStatusView(s, now, counts)).toEqual({ status: 'Working', lastCheckIn: '23 Dec, 10:15', leadsToday: 7, toCheckToday: 2, gemini: 'OK', lastError: 'Sheet is busy' });
  });
  it('shows a dash when there has been no check-in or error', () => {
    expect(buildStatusView(base, now, counts)).toMatchObject({ status: 'Stopped', lastCheckIn: '—', lastError: '—' });
  });
  it.each([
    ['OK', 'OK'],
    ['limit', 'Limit reached - using rules only'],
    ['key', 'Key error'],
  ] as const)('shows Gemini state %s as %s', (geminiState, text) => {
    expect(buildStatusView({ ...base, geminiState }, now, counts).gemini).toBe(text);
  });
});
