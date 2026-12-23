import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { handleRequest, type HandlerDeps } from '../../apps-script/src/handler';
import { answerPost, runTimer, timedRun, type ScriptLock, type TimerDeps } from '../../apps-script/src/main';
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

const makeLock = () => ({ waitLock: vi.fn((_ms: number) => {}), releaseLock: vi.fn(() => {}) }) satisfies ScriptLock;
const lockTimeout = () => { throw new Error('Lock timeout: another process was holding the lock for too long.'); };

describe('apps-script/main answerPost (Ruling 3)', () => {
  it('answers inside the script lock, flushes the Sheet writes, then releases it', () => {
    const lock = makeLock();
    let stateAtFlush: string | null = null;
    const flush = vi.fn(() => { stateAtFlush = store.state.lastState; });
    expect(answerPost(heartbeatBody, 's', lock, flush, () => deps)).toEqual({ ok: true, settings: { dedicatedNumber: '9000000010', leadWords: DEFAULT_LEAD_WORDS } });
    expect(lock.waitLock).toHaveBeenCalledWith(30000);
    expect(stateAtFlush).toBe('ready');                    // flushed after the handler wrote
    expect(flush).toHaveBeenCalledTimes(1);
    expect(lock.releaseLock).toHaveBeenCalledTimes(1);
    expect(flush.mock.invocationCallOrder[0]).toBeLessThan(lock.releaseLock.mock.invocationCallOrder[0]);
  });
  it('answers server_error when the flush fails, and still releases the lock', () => {   // Fix round 1
    const lock = makeLock();
    const flush = vi.fn(() => { throw new Error('Service Spreadsheets timed out'); });
    expect(answerPost(heartbeatBody, 's', lock, flush, () => deps)).toEqual(SERVER_ERROR);
    expect(lock.releaseLock).toHaveBeenCalledTimes(1);
    expect(flush.mock.invocationCallOrder[0]).toBeLessThan(lock.releaseLock.mock.invocationCallOrder[0]);
    expect(consoleError).toHaveBeenCalled();
  });
  it.each([['not json'], [''], [undefined]])('answers bad_request to a body that is not JSON (%o), without the lock', body => {
    const lock = makeLock();
    const flush = vi.fn(() => {});
    expect(answerPost(body, 's', lock, flush, () => deps)).toEqual({ ok: false, error: 'bad_request' });
    expect(lock.waitLock).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });
  it.each<[string, string, string]>([
    ['a JSON body of the wrong shape', '{"secret":"s"}', 'bad_request'],
    ['a wrong secret', JSON.stringify({ ...JSON.parse(heartbeatBody), secret: 'nope' }), 'bad_secret'],
  ])('answers %s without waiting for the lock (Ruling 72)', (_name, body, error) => {
    const lock = makeLock();
    const makeDeps = vi.fn(() => deps);
    expect(answerPost(body, 's', lock, () => {}, makeDeps)).toEqual({ ok: false, error });
    expect(lock.waitLock).not.toHaveBeenCalled();
    expect(makeDeps).not.toHaveBeenCalled();
  });
  it('answers bad_secret without the lock when the server has no secret set', () => {
    const lock = makeLock();
    expect(answerPost(heartbeatBody, '', lock, () => {}, () => deps)).toEqual({ ok: false, error: 'bad_secret' });
    expect(lock.waitLock).not.toHaveBeenCalled();
  });
  it('answers server_error to a lock timeout and changes nothing', () => {
    const lock = makeLock();
    const flush = vi.fn(() => {});
    lock.waitLock.mockImplementation(lockTimeout);
    expect(answerPost(heartbeatBody, 's', lock, flush, () => deps)).toEqual(SERVER_ERROR);
    expect(store.state.lastHeartbeatAt).toBeNull();
    expect(flush).not.toHaveBeenCalled();
    expect(lock.releaseLock).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalled();
  });
  it('answers server_error when the Sheet can\'t be opened, and still releases the lock', () => {
    const lock = makeLock();
    expect(answerPost(heartbeatBody, 's', lock, () => {}, () => { throw new Error('Service Spreadsheets failed'); })).toEqual(SERVER_ERROR);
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
  it('shows the last check-in as — in the email when it is not a date', () => {
    store.state = { ...store.state, lastHeartbeatAt: 'garbage' };
    runTimer(timer);
    expect(sendEmail).toHaveBeenCalledWith('a@x', 'BotLeads needs attention: Stopped', 'BotLeads status: Stopped\nLast check-in: — (IST)\nSheet: https://sheet.example/x');
  });
  it('sends no Stopped email before the extension has ever checked in (Ruling 65)', () => {
    runTimer(timer);
    expect(store.status?.status).toBe('Stopped');
    expect(sendEmail).not.toHaveBeenCalled();
    expect(store.state.lastEmailedStatus).toBe('Working');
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
  it('records an error from the retry step, with its time', () => {
    vi.spyOn(store, 'logEntriesWithOutcome').mockImplementation(() => { throw new Error('Service timed out'); });
    checkedIn('ready');
    runTimer(timer);
    expect(store.state).toMatchObject({ lastError: 'Service timed out', lastErrorAt: '2026-12-23T05:13:00.000Z' });
    expect(store.status?.status).toBe('Working');
  });
  it('stops starting retries after about 60 seconds (Ruling 72)', () => {
    gemini.mockReturnValue({ ok: false, error: 'unavailable', raw: '' });
    for (let i = 0; i < 5; i++) handleRequest(req({ ...formatted3Labels, messageKey: `r${i}|0`, messageId: `r${i}` }), deps);
    let t = new Date('2026-12-23T05:13:00.000Z').getTime();
    gemini.mockClear();
    gemini.mockImplementation(() => { t += 25_000; return { ok: false, error: 'timeout', raw: '' }; });   // each Gemini call takes 25 s
    runTimer({ ...timer, now: () => new Date(t) });
    expect(gemini).toHaveBeenCalledTimes(3);   // started at 0 s, 25 s and 50 s; not at 75 s
  });
});

describe('apps-script/main timedRun (Rulings 3 and 4)', () => {
  let timer: TimerDeps;
  beforeEach(() => {
    timer = { ...deps, sendEmail: vi.fn((_to: string, _subject: string, _body: string) => {}), sheetUrl: () => 'https://sheet.example/x' };
  });

  it('runs inside the script lock, flushes the Sheet writes, then releases it', () => {   // Fix round 1
    const lock = makeLock();
    let statusAtFlush: unknown = null;
    const flush = vi.fn(() => { statusAtFlush = store.status?.status; });
    timedRun(lock, flush, () => timer);
    expect(lock.waitLock).toHaveBeenCalledWith(30000);
    expect(statusAtFlush).toBe('Stopped');                 // flushed after the run wrote the Status tab
    expect(flush).toHaveBeenCalledTimes(1);
    expect(lock.releaseLock).toHaveBeenCalledTimes(1);
    expect(flush.mock.invocationCallOrder[0]).toBeLessThan(lock.releaseLock.mock.invocationCallOrder[0]);
  });
  it('skips the run when the lock is busy', () => {
    const lock = makeLock();
    const flush = vi.fn(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    lock.waitLock.mockImplementation(lockTimeout);
    timedRun(lock, flush, () => timer);
    expect(store.status).toBeNull();
    expect(flush).not.toHaveBeenCalled();
    expect(lock.releaseLock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });
  it('still releases the lock when the flush fails', () => {   // Fix round 1
    const lock = makeLock();
    expect(() => timedRun(lock, () => { throw new Error('Service Spreadsheets timed out'); }, () => timer)).toThrow('Service Spreadsheets timed out');
    expect(lock.releaseLock).toHaveBeenCalledTimes(1);
  });
});
