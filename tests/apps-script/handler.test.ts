import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { handleRequest, processCandidate, type HandlerDeps } from '../../apps-script/src/handler';
import type { GeminiLead, GeminiOutcome, GeminiRequestInput } from '../../apps-script/src/gemini';
import type { Settings } from '../../apps-script/src/store';
import { classify } from '../../shared/classify';
import { DEFAULT_LEAD_WORDS, type Candidate } from '../../shared/types';
import { FORMATTED_LEAD, OFF_FORMAT_LEAD, OFF_FORMAT_MENTIONS } from '../fixtures/messages';
import { FakeStore } from './fake-store';

const NOW = new Date('2026-12-23T05:13:00Z');
const SETTINGS: Settings = { alertEmail: 'a@x', dedicatedNumber: '9000000010', offlineHours: '', geminiModel: 'gemini-3.5-flash-lite', leadWords: DEFAULT_LEAD_WORDS };

const asha = (overrides: Partial<GeminiLead> = {}): GeminiLead =>
  ({ patientName: 'Asha Rao', age: 25, gender: 'Female', condition: 'sleep disturbance', city: null, patientPhoneRef: 'PHONE1', ...overrides });
const leadsVerdict = (...leads: GeminiLead[]): GeminiOutcome => ({ ok: true, raw: '', verdict: { verdict: 'lead', reason: '', leads } });
const leadVerdict = (overrides: Partial<GeminiLead>): GeminiOutcome => leadsVerdict(asha(overrides));

const candidateOf = (body: string, mentionedNumbers: string[], id: string): Candidate => {
  const c = classify({ body, quotedBody: null, mentionedNumbers, leadWords: DEFAULT_LEAD_WORDS });
  return {
    messageKey: `${id}|0`, messageId: id, group: 'Referrals A', postedAt: '2026-12-23T05:12:00.000Z',
    text: c.text, quotedText: c.quotedText, phones: c.phones, labelsFound: c.labelsFound, ruleFields: c.ruleFields, isEdit: false,
  };
};
const formatted = candidateOf(FORMATTED_LEAD, [], 'm1');
const offFormat = candidateOf(OFF_FORMAT_LEAD, OFF_FORMAT_MENTIONS, 'm3');
const req = (c: Candidate) => ({ secret: 's', type: 'candidate', candidate: c });
const heartbeat = (state: string) => ({ secret: 's', type: 'heartbeat', state, extensionVersion: '1', waJsVersion: '1' });

let store: FakeStore;
let gemini: Mock<(input: GeminiRequestInput) => GeminiOutcome>;
let deps: HandlerDeps;

beforeEach(() => {
  store = new FakeStore(SETTINGS);
  gemini = vi.fn((_input: GeminiRequestInput) => leadVerdict({}));
  deps = { store, askGemini: gemini, secret: 's', now: () => NOW };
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
  it('returns server_error and records the error when the Sheet fails', () => {
    vi.spyOn(store, 'appendLead').mockImplementation(() => { throw new Error('Sheet is busy'); });
    expect(handleRequest(req(formatted), deps)).toEqual({ ok: false, error: 'server_error' });
    expect(store.state.lastError).toBe('Sheet is busy');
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
  it('a retry Gemini still fails changes nothing', () => {
    gemini.mockReturnValueOnce({ ok: false, error: 'limit', raw: '' });
    handleRequest(req(offFormat), deps);
    const before = { log: structuredClone(store.log), toCheck: structuredClone(store.toCheck), state: { ...store.state } };
    gemini.mockReturnValue({ ok: false, error: 'key', raw: 'denied' });

    expect(processCandidate(offFormat, deps, { isRetry: true })).toBe('to_check:ai_unavailable');
    expect({ log: store.log, toCheck: store.toCheck, state: store.state }).toEqual(before);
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
