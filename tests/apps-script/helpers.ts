// Test helpers shared by the Apps Script handler and retry tests. All names and numbers are invented.

import { vi, type Mock } from 'vitest';
import type { HandlerDeps } from '../../apps-script/src/handler';
import type { GeminiLead, GeminiOutcome, GeminiRequestInput } from '../../apps-script/src/gemini';
import type { Settings } from '../../apps-script/src/store';
import { classify } from '../../shared/classify';
import { DEFAULT_LEAD_WORDS, type Candidate } from '../../shared/types';
import { FORMATTED_LEAD, OFF_FORMAT_LEAD, OFF_FORMAT_MENTIONS } from '../fixtures/messages';
import { FakeStore } from './fake-store';

export const NOW = new Date('2026-12-23T05:13:00Z');
export const SETTINGS: Settings = { alertEmail: 'a@x', dedicatedNumber: '9000000010', offlineHours: '', geminiModel: 'gemini-3.5-flash-lite', leadWords: DEFAULT_LEAD_WORDS };

export const asha = (overrides: Partial<GeminiLead> = {}): GeminiLead =>
  ({ patientName: 'Asha Rao', age: 25, gender: 'Female', condition: 'sleep disturbance', city: null, patientPhoneRef: 'PHONE1', ...overrides });
export const leadsVerdict = (...leads: GeminiLead[]): GeminiOutcome => ({ ok: true, raw: '', verdict: { verdict: 'lead', reason: '', leads } });
export const leadVerdict = (overrides: Partial<GeminiLead>): GeminiOutcome => leadsVerdict(asha(overrides));

/** A candidate as the extension would send it for this message body, posted 2026-12-23T05:12Z in 'Referrals A'. */
export const candidateOf = (body: string, mentionedNumbers: string[], id: string): Candidate => {
  const c = classify({ body, quotedBody: null, mentionedNumbers, leadWords: DEFAULT_LEAD_WORDS });
  return {
    messageKey: `${id}|0`, messageId: id, group: 'Referrals A', postedAt: '2026-12-23T05:12:00.000Z',
    text: c.text, quotedText: c.quotedText, phones: c.phones, labelsFound: c.labelsFound, ruleFields: c.ruleFields, isEdit: false,
  };
};
export const formatted = candidateOf(FORMATTED_LEAD, [], 'm1');
export const offFormat = candidateOf(OFF_FORMAT_LEAD, OFF_FORMAT_MENTIONS, 'm3');
export const req = (c: Candidate) => ({ secret: 's', type: 'candidate', candidate: c });

export type GeminiSpy = Mock<(input: GeminiRequestInput) => GeminiOutcome>;

/** A Gemini spy that answers Asha Rao as a lead unless told otherwise. */
export const makeGemini = (): GeminiSpy => vi.fn((_input: GeminiRequestInput) => leadVerdict({}));

/** A fresh store, Gemini spy and deps (secret 's', clock fixed at NOW). Call once per test. */
export const makeDeps = (): { store: FakeStore; gemini: GeminiSpy; deps: HandlerDeps } => {
  const store = new FakeStore(SETTINGS);
  const gemini = makeGemini();
  return { store, gemini, deps: { store, askGemini: gemini, secret: 's', now: () => NOW } };
};
