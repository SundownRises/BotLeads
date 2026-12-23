import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GeminiOutcome } from '../../apps-script/src/gemini';
import { handleRequest, processCandidate, type HandlerDeps } from '../../apps-script/src/handler';
import { DEFAULT_LEAD_WORDS } from '../../shared/types';
import type { FakeStore } from './fake-store';
import { asha, candidateOf, formatted, leadsVerdict, leadVerdict, makeDeps, NOW, offFormat, req, type GeminiSpy } from './helpers';

const heartbeat = (state: string) => ({ secret: 's', type: 'heartbeat', state, extensionVersion: '1', waJsVersion: '1' });

let store: FakeStore;
let gemini: GeminiSpy;
let deps: HandlerDeps;

beforeEach(() => {
  ({ store, gemini, deps } = makeDeps());
});

describe('apps-script/handler', () => {
  it('rejects a wrong secret without touching the store', () => {
    expect(handleRequest({ secret: 'nope', type: 'heartbeat', state: 'ready', extensionVersion: '1', waJsVersion: '1' }, deps)).toEqual({ ok: false, error: 'bad_secret' });
    expect(store.log).toHaveLength(0);
  });
  it('rejects a malformed body', () => { expect(handleRequest({ secret: 's' }, deps)).toEqual({ ok: false, error: 'bad_request' }); });
  it('adds a lead, logs it, and never sends raw phones to Gemini', () => {
    expect(handleRequest({ secret: 's', type: 'candidate', candidate: formatted }, deps)).toEqual({ ok: true, outcome: 'lead_added' });
    expect(store.leads).toHaveLength(1);
    expect(store.log[0]).toMatchObject({ messageKey: 'm1|0', outcome: 'lead_added', leadPhones: ['9000000001'] });
    expect(JSON.stringify(gemini.mock.calls[0][0])).not.toContain('9000000001');
  });
  it('skips a message key it has already seen without calling Gemini', () => {
    handleRequest(req(formatted), deps); handleRequest(req(formatted), deps);
    expect(gemini).toHaveBeenCalledTimes(1);
  });
  it('keeps one row when the same lead is cross-posted in two groups', () => {   // Review Focus 2
    handleRequest(req(formatted), deps);
    const r = handleRequest(req({ ...formatted, messageKey: 'm2|0', messageId: 'm2', group: 'Referrals B' }), deps);
    expect(r).toEqual({ ok: true, outcome: 'repeat_skipped' });
    expect(store.leads).toHaveLength(1);
  });
  it('writes To check rows with the why text and the ref', () => {
    gemini.mockReturnValue({ ok: true, raw: '', verdict: { verdict: 'unsure', reason: '', leads: [] } });
    handleRequest(req(offFormat), deps);
    expect(store.toCheck[0]).toMatchObject({ group: 'Referrals A', why: 'Gemini unsure', original: offFormat.text, ref: offFormat.messageKey });
  });
  it('records the Gemini state', () => {
    gemini.mockReturnValue({ ok: false, error: 'limit', raw: '' });
    handleRequest(req(offFormat), deps);
    expect(store.state.geminiState).toBe('limit');
  });
  it('heartbeat saves state and returns settings', () => {
    const r = handleRequest({ secret: 's', type: 'heartbeat', state: 'ready', extensionVersion: '1', waJsVersion: '1' }, deps);
    expect(r).toEqual({ ok: true, settings: { dedicatedNumber: '9000000010', leadWords: DEFAULT_LEAD_WORDS } });
    expect(store.state).toMatchObject({ lastState: 'ready', lastHeartbeatAt: NOW.toISOString(), lastReadyAt: NOW.toISOString() });
  });
  it('revoke logs a deleted entry and leaves Leads alone', () => {
    handleRequest(req(formatted), deps);
    handleRequest({ secret: 's', type: 'revoke', messageId: 'm1' }, deps);
    expect(store.leads).toHaveLength(1);
    expect(store.log.at(-1)).toMatchObject({ messageId: 'm1', outcome: 'deleted' });
  });
  it('an edit updates the earlier row', () => {
    handleRequest(req(formatted), deps);
    gemini.mockReturnValue(leadVerdict({ age: 26 }));
    handleRequest(req({ ...formatted, messageKey: 'm1|1798002900', isEdit: true }), deps);
    expect(store.leads).toHaveLength(1);
    expect(store.leads[0].age).toBe(26);
  });
});

describe('apps-script/handler candidates', () => {
  it('writes the lead and a full Log entry', () => {
    handleRequest(req(formatted), deps);
    expect(store.leads).toEqual([{ postedAt: new Date('2026-12-23T05:12:00.000Z'), patientName: 'Asha Rao', patientPhone: '9000000001', age: 25, gender: 'Female', condition: 'sleep disturbance', city: '' }]);
    expect(store.log).toEqual([{
      messageKey: 'm1|0', messageId: 'm1', postedAt: new Date('2026-12-23T05:12:00.000Z'), group: 'Referrals A',
      text: formatted.text, quotedText: '',
      ruleSummary: 'rule: format; labels: patient_name, patient_age, patient_contact, price_per_session, remarks; words: patient, age, referral, session, contact',
      candidateJson: JSON.stringify(formatted), geminiRaw: '', outcome: 'lead_added', leadPhones: ['9000000001'],
    }]);
  });
  it('sends Gemini the settings model and the masked message and quoted message', () => {
    handleRequest(req({ ...offFormat, quotedText: 'Patient Contact: 9000000005' }), deps);
    handleRequest(req(formatted), deps);
    const [withQuote, noQuote] = gemini.mock.calls.map(c => c[0]);
    expect(withQuote).toMatchObject({ model: 'gemini-3.5-flash-lite', quoted: 'Patient Contact: [PHONE2]' });
    expect(withQuote.message).toContain('contact on this number pls');
    expect(withQuote.message).toContain('[PHONE1]');
    expect(JSON.stringify(withQuote)).not.toMatch(/\d{10}/);
    expect(noQuote.quoted).toBeNull();
  });
  it('answers a message key it has already seen with already_seen, and logs it once', () => {
    handleRequest(req(formatted), deps);
    expect(handleRequest(req(formatted), deps)).toEqual({ ok: true, outcome: 'already_seen' });
    expect(store.log).toHaveLength(1);
  });
  it('writes one To check row per message, with the first reason', () => {   // Ruling 13
    handleRequest(req(formatted), deps);   // Asha Rao on 9000000001
    const twoPhones = candidateOf('Pls call Ravi on 9000000003 or Kiran Das on 9000000001 to book an assessment', [], 'm4');
    gemini.mockReturnValue(leadsVerdict(
      asha({ patientName: 'Ravi', patientPhoneRef: null }),          // which of the two phones? -> no phone
      asha({ patientName: 'Kiran Das', patientPhoneRef: 'PHONE2' }), // Asha's phone, another name
    ));
    expect(handleRequest(req(twoPhones), deps)).toEqual({ ok: true, outcome: 'to_check:no_phone,to_check:same_phone_different_name' });
    expect(store.toCheck).toHaveLength(1);
    expect(store.toCheck[0]).toMatchObject({ why: 'Lead but no phone found', ref: 'm4|0' });
  });
  it('a second edit that adds a lead updates each earlier row once and adds the new one', () => {
    const kiran = asha({ patientName: 'Kiran Das', age: 40, gender: 'Male', condition: 'back pain', patientPhoneRef: 'PHONE2' });
    const two = candidateOf('Pls call Asha Rao on 9000000001 and Kiran Das on 9000000002 to book an assessment', [], 'm5');
    const three = candidateOf('Pls call Asha Rao on 9000000001, Kiran Das on 9000000002 and Ravi on 9000000003 to book an assessment', [], 'm5');
    gemini.mockReturnValue(leadsVerdict(asha(), kiran));
    handleRequest(req(two), deps);
    handleRequest(req({ ...two, messageKey: 'm5|1798002900', isEdit: true }), deps);
    gemini.mockReturnValue(leadsVerdict(asha(), kiran, asha({ patientName: 'Ravi', age: null, gender: null, condition: null, patientPhoneRef: 'PHONE3' })));

    expect(handleRequest(req({ ...three, messageKey: 'm5|1798003000', isEdit: true }), deps)).toEqual({ ok: true, outcome: 'lead_updated,lead_updated,lead_added' });
    expect(store.leads.map(l => [l.patientName, l.patientPhone])).toEqual([['Asha Rao', '9000000001'], ['Kiran Das', '9000000002'], ['Ravi', '9000000003']]);
  });
  it('logs a Gemini failure with its error, and falls back to the rule fields', () => {
    gemini.mockReturnValue({ ok: false, error: 'limit', raw: 'quota' });
    expect(handleRequest(req(formatted), deps)).toEqual({ ok: true, outcome: 'lead_added' });
    expect(store.log[0].geminiRaw).toBe('Gemini error (limit): quota');
    expect(store.leads[0]).toMatchObject({ patientName: 'Asha Rao (Mother : Meena Rao)', patientPhone: '9000000001', gender: null });
  });
  it('sets the Gemini state back to OK when it answers, and leaves it alone on an outage', () => {
    gemini.mockReturnValueOnce({ ok: false, error: 'key', raw: '' }).mockReturnValueOnce({ ok: false, error: 'unavailable', raw: '' });
    handleRequest(req(offFormat), deps);
    expect(store.state.geminiState).toBe('key');
    handleRequest(req({ ...offFormat, messageKey: 'm3|1798002900', isEdit: true }), deps);
    expect(store.state.geminiState).toBe('key');
    handleRequest(req(formatted), deps);
    expect(store.state.geminiState).toBe('OK');
  });
  it('returns server_error and records the error, with its time, when the Sheet fails', () => {
    vi.spyOn(store, 'appendLead').mockImplementation(() => { throw new Error('Sheet is busy'); });
    expect(handleRequest(req(formatted), deps)).toEqual({ ok: false, error: 'server_error' });
    expect(store.state).toMatchObject({ lastError: 'Sheet is busy', lastErrorAt: NOW.toISOString() });
  });
  it('puts the quoted text after the reply in the To check row (Ruling 72)', () => {
    gemini.mockReturnValue({ ok: true, raw: '', verdict: { verdict: 'unsure', reason: '', leads: [] } });
    handleRequest(req({ ...offFormat, quotedText: 'Patient Contact: 9000000005' }), deps);
    expect(store.toCheck[0].original).toBe(`${offFormat.text}\n\n[Quoted]\nPatient Contact: 9000000005`);
  });
});

describe('apps-script/handler Gemini failures in Status (Ruling 64)', () => {
  it.each<[string, GeminiOutcome, string]>([
    ['a retired model', { ok: false, error: 'unavailable', raw: '{"error":{"code":404}}', detail: 'HTTP 404: models/gemini-x is not found' }, 'Gemini error (unavailable): HTTP 404: models/gemini-x is not found'],
    ['an answer without a verdict', { ok: false, error: 'unavailable', raw: 'x', detail: 'no readable verdict (HTTP 200)' }, 'Gemini error (unavailable): no readable verdict (HTTP 200)'],
    ['the limit', { ok: false, error: 'limit', raw: 'quota', detail: 'HTTP 429' }, 'Gemini error (limit): HTTP 429'],
    ['a key error without a detail', { ok: false, error: 'key', raw: 'denied' }, 'Gemini error (key): denied'],
  ])('writes a dated Last error for %s', (_name, outcome, text) => {
    gemini.mockReturnValue(outcome);
    handleRequest(req(offFormat), deps);
    expect(store.state).toMatchObject({ lastError: text, lastErrorAt: NOW.toISOString() });
  });
  it('keeps the Gemini state OK for an outage, so the spec texts stay as they are', () => {
    gemini.mockReturnValue({ ok: false, error: 'unavailable', raw: '', detail: 'HTTP 503' });
    handleRequest(req(offFormat), deps);
    expect(store.state.geminiState).toBe('OK');
  });
  it('writes nothing for a plain timeout', () => {
    gemini.mockReturnValue({ ok: false, error: 'timeout', raw: 'Timeout: https://generativelanguage.googleapis.com', detail: 'Timeout: https://generativelanguage.googleapis.com' });
    expect(handleRequest(req(offFormat), deps)).toEqual({ ok: true, outcome: 'to_check:ai_unavailable' });
    expect(store.state).toMatchObject({ geminiState: 'OK', lastError: '', lastErrorAt: null });
    expect(store.log[0].geminiRaw).toBe('Gemini error (timeout): Timeout: https://generativelanguage.googleapis.com');
  });
  it('leaves the last error alone when Gemini answers', () => {
    store.state = { ...store.state, lastError: 'Gemini error (limit): HTTP 429', lastErrorAt: '2026-12-23T04:00:00.000Z' };
    handleRequest(req(formatted), deps);
    expect(store.state).toMatchObject({ geminiState: 'OK', lastError: 'Gemini error (limit): HTTP 429', lastErrorAt: '2026-12-23T04:00:00.000Z' });
  });
});

describe('apps-script/handler retries', () => {
  it('a retry Gemini answers replaces the To check row and updates the Log entry', () => {
    gemini.mockReturnValueOnce({ ok: false, error: 'limit', raw: '' });
    handleRequest(req(offFormat), deps);
    expect(store.toCheck).toMatchObject([{ why: 'AI unavailable', ref: 'm3|0' }]);
    gemini.mockReturnValue(leadVerdict({ patientName: 'Mr Ravi', age: null, gender: 'Male', condition: null }));

    expect(processCandidate(offFormat, deps, { isRetry: true })).toBe('lead_added');
    expect(store.toCheck).toHaveLength(0);
    expect(store.leads).toMatchObject([{ patientName: 'Mr Ravi', patientPhone: '9000000002' }]);
    expect(store.log).toHaveLength(1);
    expect(store.log[0]).toMatchObject({ outcome: 'lead_added', leadPhones: ['9000000002'] });
    expect(store.state.geminiState).toBe('OK');
  });
  it('a retry that lands in To check again leaves one row, with the new reason in its place', () => {
    gemini.mockReturnValue({ ok: false, error: 'limit', raw: '' });
    handleRequest(req(offFormat), deps);
    handleRequest(req({ ...offFormat, messageKey: 'm4|0', messageId: 'm4' }), deps);
    gemini.mockReturnValue({ ok: true, raw: '', verdict: { verdict: 'unsure', reason: '', leads: [] } });

    expect(processCandidate(offFormat, deps, { isRetry: true })).toBe('to_check:gemini_unsure');
    expect(store.toCheck.map(r => [r.ref, r.why])).toEqual([['m3|0', 'Gemini unsure'], ['m4|0', 'AI unavailable']]);
    expect(store.toCheck[0]).toMatchObject({ group: 'Referrals A', original: offFormat.text });
    expect(store.log[0].outcome).toBe('to_check:gemini_unsure');
  });
  it('a retry Gemini still fails leaves the Log and To check alone, and records the Gemini state and error', () => {   // Ruling 64
    gemini.mockReturnValueOnce({ ok: false, error: 'limit', raw: '' });
    handleRequest(req(offFormat), deps);
    const before = { log: structuredClone(store.log), toCheck: structuredClone(store.toCheck) };
    const later = new Date(NOW.getTime() + 15 * 60_000);
    gemini.mockReturnValue({ ok: false, error: 'key', raw: 'denied', detail: 'HTTP 403' });

    expect(processCandidate(offFormat, { ...deps, now: () => later }, { isRetry: true })).toBe('to_check:ai_unavailable');
    expect({ log: store.log, toCheck: store.toCheck }).toEqual(before);
    expect(store.state).toMatchObject({ geminiState: 'key', lastError: 'Gemini error (key): HTTP 403', lastErrorAt: later.toISOString() });
  });
});

describe('apps-script/handler requests', () => {
  it.each<[string, unknown]>([
    ['null', null],
    ['a string', 'hello'],
    ['a secret that is not a string', { ...heartbeat('ready'), secret: 1 }],
    ['an unknown type', { secret: 's', type: 'ping' }],
    ['an unknown state', heartbeat('sleeping')],
    ['a heartbeat without versions', { secret: 's', type: 'heartbeat', state: 'ready' }],
    ['a revoke without a message ID', { secret: 's', type: 'revoke' }],
    ['a candidate without a body', { secret: 's', type: 'candidate' }],
    ['a phone that is not 10 digits', req({ ...formatted, phones: ['12345'] })],
    ['a rule phone that is not 10 digits', req({ ...formatted, ruleFields: { ...formatted.ruleFields, phone: '+91 90000 00001' } })],
    ['a posted time that is not a date', req({ ...formatted, postedAt: 'yesterday' })],
    ['an unknown label', { ...req(formatted), candidate: { ...formatted, labelsFound: ['patient_shoe_size'] } }],
    ['a missing edit flag', { ...req(formatted), candidate: { ...formatted, isEdit: undefined } }],
  ])('rejects %s as bad_request', (_name, body) => {
    expect(handleRequest(body, deps)).toEqual({ ok: false, error: 'bad_request' });
    expect(gemini).not.toHaveBeenCalled();
    expect(store.log).toHaveLength(0);
  });
  it('rejects every request when the server has no secret set', () => {
    expect(handleRequest({ ...heartbeat('ready'), secret: '' }, { ...deps, secret: '' })).toEqual({ ok: false, error: 'bad_secret' });
    expect(store.state.lastHeartbeatAt).toBeNull();
  });
  it('heartbeat keeps the last ready time when the state is not ready', () => {
    store.state.lastReadyAt = '2026-12-23T04:00:00.000Z';
    handleRequest(heartbeat('logged_out'), deps);
    expect(store.state).toMatchObject({ lastState: 'logged_out', lastHeartbeatAt: NOW.toISOString(), lastReadyAt: '2026-12-23T04:00:00.000Z' });
  });
  it('heartbeat notes when an unbroken run of loading check-ins began, and clears it on any other state (Ruling 60)', () => {
    let t = NOW;
    const clocked = { ...deps, now: () => t };
    const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
    handleRequest(heartbeat('loading'), clocked);
    expect(store.state.loadingSince).toBe(NOW.toISOString());
    t = at(15);
    handleRequest(heartbeat('loading'), clocked);
    expect(store.state.loadingSince).toBe(NOW.toISOString());
    t = at(30);
    handleRequest(heartbeat('ready'), clocked);
    expect(store.state.loadingSince).toBeNull();
    t = at(45);
    handleRequest(heartbeat('loading'), clocked);
    expect(store.state.loadingSince).toBe(at(45).toISOString());
    for (const other of ['logged_out', 'error', 'wrong_account']) {
      store.state.loadingSince = NOW.toISOString();
      handleRequest(heartbeat(other), clocked);
      expect(store.state.loadingSince).toBeNull();
    }
  });
  it('a repeated revoke is logged once', () => {
    expect(handleRequest({ secret: 's', type: 'revoke', messageId: 'm1' }, deps)).toEqual({ ok: true, outcome: 'deleted' });
    expect(handleRequest({ secret: 's', type: 'revoke', messageId: 'm1' }, deps)).toEqual({ ok: true, outcome: 'already_seen' });
    expect(store.log).toHaveLength(1);
  });
  it('keeps only the known candidate fields', () => {
    handleRequest({ ...req(formatted), candidate: { ...formatted, extra: 'x' } }, deps);
    expect(JSON.parse(store.log[0].candidateJson)).toEqual(formatted);
  });
});
