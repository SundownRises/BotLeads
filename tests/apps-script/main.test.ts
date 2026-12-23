import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { handleRequest, type HandlerDeps } from '../../apps-script/src/handler';
import { answerPost, runTimer, type PostLock, type TimerDeps } from '../../apps-script/src/main';
import { DEFAULT_LEAD_WORDS } from '../../shared/types';
import type { FakeStore } from './fake-store';
import { candidateOf, makeDeps, req, type GeminiSpy } from './helpers';

// The cores of doPost and onTimer, run against the in-memory store. All data is fake.
const SERVER_ERROR = { ok: false, error: 'server_error' };
const heartbeatBody = JSON.stringify({ secret: 's', type: 'heartbeat', state: 'ready', extensionVersion: '1', waJsVersion: '1' });
// 3 labels, below the 5 the rules-only fallback needs, so a Gemini failure leaves it AI unavailable.
const formatted3Labels = candidateOf('Patient Name: Asha Rao\nPatient Age: 25\nPatient Contact: 9000000001', [], 'm5');

let store: FakeStore;
let gemini: GeminiSpy;
let deps: HandlerDeps;
let consoleError: Mock;

beforeEach(() => {
  ({ store, gemini, deps } = makeDeps());
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {}) as unknown as Mock;
});
afterEach(() => { vi.restoreAllMocks(); });

describe('apps-script/main answerPost (Ruling 3)', () => {
  const makeLock = () => ({ waitLock: vi.fn((_ms: number) => {}), releaseLock: vi.fn(() => {}) }) satisfies PostLock;

  it('answers inside the script lock and releases it', () => {
    const lock = makeLock();
    expect(answerPost(heartbeatBody, lock, () => deps)).toEqual({ ok: true, settings: { dedicatedNumber: '9000000010', leadWords: DEFAULT_LEAD_WORDS } });
    expect(lock.waitLock).toHaveBeenCalledWith(30000);
    expect(lock.releaseLock).toHaveBeenCalledTimes(1);
    expect(store.state.lastState).toBe('ready');
  });
  it.each([['not json'], [''], [undefined]])('answers bad_request to a body that is not JSON (%o), without the lock', body => {
    const lock = makeLock();
    expect(answerPost(body, lock, () => deps)).toEqual({ ok: false, error: 'bad_request' });
    expect(lock.waitLock).not.toHaveBeenCalled();
  });
  it('passes a JSON body of the wrong shape to the handler, which answers bad_request', () => {
    expect(answerPost('{"secret":"s"}', makeLock(), () => deps)).toEqual({ ok: false, error: 'bad_request' });
  });
  it('answers server_error to a lock timeout and changes nothing', () => {
    const lock = makeLock();
    lock.waitLock.mockImplementation(() => { throw new Error('Lock timeout: another process was holding the lock for too long.'); });
    expect(answerPost(heartbeatBody, lock, () => deps)).toEqual(SERVER_ERROR);
    expect(store.state.lastHeartbeatAt).toBeNull();
    expect(lock.releaseLock).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalled();
  });
  it('answers server_error when the Sheet can\'t be opened, and still releases the lock', () => {
    const lock = makeLock();
    expect(answerPost(heartbeatBody, lock, () => { throw new Error('Service Spreadsheets failed'); })).toEqual(SERVER_ERROR);
    expect(lock.releaseLock).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalled();
  });
});

describe('apps-script/main runTimer (Ruling 4)', () => {
  let sendEmail: Mock<(to: string, subject: string, body: string) => void>;
  let timer: TimerDeps;
  beforeEach(() => {
    sendEmail = vi.fn((_to: string, _subject: string, _body: string) => {});
    timer = { ...deps, sendEmail, sheetUrl: () => 'https://sheet.example/x' };
  });
  const checkedIn = (lastState: 'ready' | 'logged_out') => {
    store.state = { ...store.state, lastHeartbeatAt: '2026-12-23T05:00:00.000Z', lastState };   // 13 minutes before NOW
  };
  const waitingForGemini = () => {
    gemini.mockReturnValueOnce({ ok: false, error: 'unavailable', raw: '' });
    handleRequest(req(formatted3Labels), deps);
    expect(store.toCheck.map(r => r.why)).toEqual(['AI unavailable']);
  };

  it('writes the Status view and sends nothing while it stays Working', () => {
    checkedIn('ready');
    store.leads.push({ postedAt: new Date('2026-12-23T04:00:00.000Z'), patientName: 'Asha Rao', patientPhone: '9000000001', age: 25, gender: 'Female', condition: '', city: '' });
    runTimer(timer);
    expect(store.status).toEqual({ status: 'Working', lastCheckIn: '23 Dec, 10:30', leadsToday: 1, toCheckToday: 0, gemini: 'OK', lastError: '—' });
    expect(sendEmail).not.toHaveBeenCalled();
  });
  it('emails the alert address when it turns red, then remembers what it emailed', () => {
    checkedIn('logged_out');
    runTimer(timer);
    expect(sendEmail).toHaveBeenCalledWith('a@x', 'BotLeads needs attention: Logged out', 'BotLeads status: Logged out\nLast check-in: 23 Dec, 10:30 (IST)\nSheet: https://sheet.example/x');
    expect(store.state.lastEmailedStatus).toBe('Logged out');
    runTimer(timer);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });
  it('keeps the last emailed status when the send fails, so the next run sends it', () => {
    checkedIn('logged_out');
    sendEmail.mockImplementationOnce(() => { throw new Error('Invalid email: a@x'); });
    runTimer(timer);
    expect(store.state.lastEmailedStatus).toBe('Working');
    expect(store.state.lastError).toBe('Invalid email: a@x');
    runTimer(timer);
    expect(sendEmail).toHaveBeenCalledTimes(2);
    expect(store.state.lastEmailedStatus).toBe('Logged out');
  });
  it.each([[null], ['garbage']])('shows the last check-in as — in the email when it is %o', lastHeartbeatAt => {
    store.state = { ...store.state, lastHeartbeatAt };
    runTimer(timer);
    expect(sendEmail).toHaveBeenCalledWith('a@x', 'BotLeads needs attention: Stopped', 'BotLeads status: Stopped\nLast check-in: — (IST)\nSheet: https://sheet.example/x');
  });
  it('retries up to 10 AI-unavailable items', () => {
    waitingForGemini();
    const picked = vi.spyOn(store, 'logEntriesWithOutcome');
    runTimer(timer);
    expect(picked).toHaveBeenCalledWith('to_check:ai_unavailable', 10);
    expect(store.leads.map(l => l.patientName)).toEqual(['Asha Rao']);
    expect(store.toCheck).toEqual([]);
  });
  it('still emails and retries when writing the Status tab fails', () => {
    checkedIn('logged_out');
    waitingForGemini();
    vi.spyOn(store, 'writeStatus').mockImplementation(() => { throw new Error('The Status tab is missing; run setup'); });
    runTimer(timer);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(store.leads).toHaveLength(1);
    expect(store.state.lastError).toBe('The Status tab is missing; run setup');
  });
  it('still retries when the email step fails', () => {
    checkedIn('logged_out');
    waitingForGemini();
    vi.spyOn(store, 'readSettings').mockImplementationOnce(() => { throw new Error('The Settings tab is missing; run setup'); });
    runTimer(timer);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(store.leads).toHaveLength(1);
    expect(store.state.lastError).toBe('The Settings tab is missing; run setup');
  });
  it('records an error from the retry step', () => {
    vi.spyOn(store, 'logEntriesWithOutcome').mockImplementation(() => { throw new Error('Service timed out'); });
    checkedIn('ready');
    runTimer(timer);
    expect(store.state.lastError).toBe('Service timed out');
    expect(store.status?.status).toBe('Working');
  });
});
