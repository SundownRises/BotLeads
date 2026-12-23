import { describe, it, expect } from 'vitest';
import { routeCandidate, outcomeOf, type Action, type RouteInput } from '../../apps-script/src/route';
import type { LeadRow, StoredLead } from '../../apps-script/src/store';
import type { GeminiLead, GeminiOutcome, GeminiVerdict } from '../../apps-script/src/gemini';
import { classify, type Classification } from '../../shared/classify';
import { DEFAULT_LEAD_WORDS, type Candidate } from '../../shared/types';
import { FORMATTED_LEAD, OFF_FORMAT_LEAD, OFF_FORMAT_MENTIONS } from '../fixtures/messages';

const POSTED_AT = '2026-12-23T05:12:00.000Z';
const now = new Date('2026-12-23T05:13:00Z');
const map = { PHONE1: '9000000001' };

const candidateOf = (c: Classification): Candidate => ({
  messageKey: 'msg-1|0', messageId: 'msg-1', group: 'Referrals', postedAt: POSTED_AT,
  text: c.text, quotedText: c.quotedText, phones: c.phones, labelsFound: c.labelsFound,
  ruleFields: c.ruleFields, isEdit: false,
});
const candidate = candidateOf(classify({ body: FORMATTED_LEAD, quotedBody: null, mentionedNumbers: [], leadWords: DEFAULT_LEAD_WORDS }));
const offFormat = candidateOf(classify({ body: OFF_FORMAT_LEAD, quotedBody: null, mentionedNumbers: OFF_FORMAT_MENTIONS, leadWords: DEFAULT_LEAD_WORDS }));

const asha: GeminiLead = { patientName: 'Asha Rao', age: 25, gender: 'Female', condition: 'sleep disturbance', city: null, patientPhoneRef: 'PHONE1' };
const kiranDas: GeminiLead = { patientName: 'Kiran Das', age: 40, gender: 'Male', condition: 'back pain', city: 'Nagpur', patientPhoneRef: 'PHONE2' };

const answer = (verdict: GeminiVerdict['verdict'], leads: GeminiLead[]): GeminiOutcome => ({ ok: true, verdict: { verdict, reason: 'r', leads }, raw: '' });
const lead = (...leads: GeminiLead[]) => answer('lead', leads);
const failed: GeminiOutcome = { ok: false, error: 'limit', raw: '' };

const daysAgo = (d: number) => new Date(now.getTime() - d * 24 * 60 * 60 * 1000);
const stored = (over: Partial<StoredLead> = {}): StoredLead => ({
  rowRef: 2, postedAt: daysAgo(2), patientName: 'Asha Rao (Mother : Meena Rao)', patientPhone: '9000000001',
  age: 25, gender: 'Female', condition: 'sleep disturbance', city: '', ...over,
});

const ashaRow: LeadRow = { postedAt: new Date(POSTED_AT), patientName: 'Asha Rao', patientPhone: '9000000001', age: 25, gender: 'Female', condition: 'sleep disturbance', city: '' };
const kiranDasRow: LeadRow = { postedAt: new Date(POSTED_AT), patientName: 'Kiran Das', patientPhone: '9000000002', age: 40, gender: 'Male', condition: 'back pain', city: 'Nagpur' };

const route = (over: Partial<RouteInput> = {}): Action[] =>
  routeCandidate({ candidate, gemini: lead(asha), phoneMap: map, recentLeads: [], previousLeads: [], now, ...over });

describe('apps-script/route', () => {
  it('adds a lead whose phone is new', () => {
    expect(route()).toEqual([{ kind: 'append_lead', row: ashaRow }]);
  });
  it('skips the same phone and a similar name within 30 days as a repeat', () => {
    expect(route({ recentLeads: [stored()] })).toEqual([{ kind: 'skip_repeat', phone: '9000000001' }]);
  });
  it('sends the same phone with a different name within 30 days to To check', () => {
    expect(route({ recentLeads: [stored({ patientName: 'Kiran Rao' })] })).toEqual([{ kind: 'to_check', why: 'Same phone, different name' }]);
  });
  it('compares names without the part in brackets', () => {
    const sibling = lead({ ...asha, patientName: 'Kiran Rao (Mother : Meena Rao)' });
    expect(route({ gemini: sibling, recentLeads: [stored()] })).toEqual([{ kind: 'to_check', why: 'Same phone, different name' }]);
  });
  it('sends two different non-Latin names on the same phone to To check', () => {
    const actions = route({ gemini: lead({ ...asha, patientName: 'किरण राव' }), recentLeads: [stored({ patientName: 'आशा राव' })] });
    expect(actions).toEqual([{ kind: 'to_check', why: 'Same phone, different name' }]);
  });
  it('skips the same non-Latin name on the same phone as a repeat', () => {
    const actions = route({ gemini: lead({ ...asha, patientName: 'आशा राव' }), recentLeads: [stored({ patientName: 'आशा राव' })] });
    expect(actions).toEqual([{ kind: 'skip_repeat', phone: '9000000001' }]);
  });
  it('sends a nameless lead on the phone of a named one to To check', () => {
    const actions = route({ gemini: lead({ ...asha, patientName: null }), recentLeads: [stored({ patientName: 'Asha Rao' })] });
    expect(actions).toEqual([{ kind: 'to_check', why: 'Same phone, different name' }]);
  });
  it('skips two nameless leads on the same phone as a repeat', () => {
    const actions = route({ gemini: lead({ ...asha, patientName: null }), recentLeads: [stored({ patientName: '' })] });
    expect(actions).toEqual([{ kind: 'skip_repeat', phone: '9000000001' }]);
  });
  it('adds the same phone again once the earlier row is over 30 days old', () => {
    expect(route({ recentLeads: [stored({ postedAt: daysAgo(31) })] })).toEqual([{ kind: 'append_lead', row: ashaRow }]);
  });
  it('uses the message\'s only phone when Gemini gives no phone ref', () => {
    expect(route({ gemini: lead({ ...asha, patientPhoneRef: null }), phoneMap: {} })).toEqual([{ kind: 'append_lead', row: ashaRow }]);
  });
  it('sends a lead with no phone to To check', () => {
    const actions = route({ candidate: { ...candidate, phones: [] }, gemini: lead({ ...asha, patientPhoneRef: null }) });
    expect(actions).toEqual([{ kind: 'to_check', why: 'Lead but no phone found' }]);
  });
  it('sends unsure to To check and logs not_lead only', () => {
    expect(route({ gemini: answer('unsure', [asha]) })).toEqual([{ kind: 'to_check', why: 'Gemini unsure' }]);
    expect(route({ gemini: answer('not_lead', []) })).toEqual([{ kind: 'not_lead' }]);
  });
  it('adds the rule fields when Gemini fails and the message has 5 labels and a phone', () => {
    expect(candidate.labelsFound).toHaveLength(5);
    expect(route({ gemini: failed })).toEqual([{
      kind: 'append_lead',
      row: { postedAt: new Date(POSTED_AT), patientName: 'Asha Rao (Mother : Meena Rao)', patientPhone: '9000000001', age: 25, gender: null, condition: 'sleep disturbance', city: '' },
    }]);
  });
  it('sends an off-format message to To check when Gemini fails', () => {
    expect(route({ candidate: offFormat, gemini: failed })).toEqual([{ kind: 'to_check', why: 'AI unavailable' }]);
  });
  it('adds two leads with different phones in one message', () => {
    const withKiran = { ...candidate, text: `${candidate.text}\nAlso Kiran Das from Nagpur` };
    const actions = route({ candidate: withKiran, gemini: lead(asha, kiranDas), phoneMap: { PHONE1: '9000000001', PHONE2: '9000000002' } });
    expect(actions).toEqual([{ kind: 'append_lead', row: ashaRow }, { kind: 'append_lead', row: kiranDasRow }]);
  });
  it('skips the second of two leads with the same phone and name in one message', () => {
    expect(route({ gemini: lead(asha, asha) })).toEqual([{ kind: 'append_lead', row: ashaRow }, { kind: 'skip_repeat', phone: '9000000001' }]);
  });
  it('updates the earlier row of an edited message, without a repeat check against itself', () => {
    const own = stored({ rowRef: 7 });
    expect(route({ recentLeads: [own], previousLeads: [own] })).toEqual([{ kind: 'update_lead', rowRef: 7, row: ashaRow }]);
  });

  it('sends a lead verdict with no leads to To check', () => {   // Ruling 10
    expect(route({ gemini: lead() })).toEqual([{ kind: 'to_check', why: 'Gemini unsure' }]);
  });
  it('treats a phone ref missing from the map as no phone', () => {   // Ruling 11
    const invented = lead({ ...asha, patientPhoneRef: 'PHONE9' });
    expect(route({ gemini: invented })).toEqual([{ kind: 'append_lead', row: ashaRow }]);
    const twoPhones = { ...candidate, phones: ['9000000001', '9000000002'] };
    expect(route({ candidate: twoPhones, gemini: invented })).toEqual([{ kind: 'to_check', why: 'Lead but no phone found' }]);
  });

  it('applies the repeat check to the rule fields when Gemini fails', () => {   // Review Focus 2
    expect(route({ gemini: failed, recentLeads: [stored()] })).toEqual([{ kind: 'skip_repeat', phone: '9000000001' }]);
  });
  it('routes extra leads of an edit the normal way, against the updated row', () => {
    // Row 7 held Kiran Rao; the edit makes it Asha Rao and adds Kiran Rao on the same phone.
    // Leads now holds Asha on that phone, so Kiran is a different name, not a repeat of the old row.
    const old = stored({ rowRef: 7, patientName: 'Kiran Rao' });
    const actions = route({ gemini: lead(asha, { ...asha, patientName: 'Kiran Rao' }), recentLeads: [old], previousLeads: [old] });
    expect(actions).toEqual([{ kind: 'update_lead', rowRef: 7, row: ashaRow }, { kind: 'to_check', why: 'Same phone, different name' }]);
  });
  it('leaves the earlier row of an edit alone when the lead has no phone', () => {
    const actions = route({ candidate: { ...candidate, phones: [] }, gemini: lead({ ...asha, patientPhoneRef: null }), previousLeads: [stored({ rowRef: 7 })] });
    expect(actions).toEqual([{ kind: 'to_check', why: 'Lead but no phone found' }]);
  });
});

describe('apps-script/route Gemini failure with several patients (Ruling 63)', () => {
  const twoPatients = candidateOf(classify({
    body: '*Patient Referral Details*\nPatient Name: Asha Rao\nPatient Age: 25\nPatient Contact: 9000000001\nPatient Name: Kiran Das\nPatient Age: 40\nPatient Contact: 9000000002\nReferred By: Dr Test\nPrice Per Session (₹): 2000\nRemarks (if any): siblings',
    quotedBody: null, mentionedNumbers: [], leadWords: DEFAULT_LEAD_WORDS,
  }));
  it('sends a template with two patient names to To check as AI unavailable', () => {
    expect(twoPatients.labelsFound).toHaveLength(6);
    expect(route({ candidate: twoPatients, gemini: failed })).toEqual([{ kind: 'to_check', why: 'AI unavailable' }]);
  });
  it('counts the quoted message too, and two contact labels for one name', () => {
    const quoted = { ...candidate, quotedText: 'Patient Contact: 9000000002' };
    expect(route({ candidate: quoted, gemini: failed })).toEqual([{ kind: 'to_check', why: 'AI unavailable' }]);
  });
  it('still adds a single-patient template from the rules', () => {
    expect(route({ gemini: failed })).toMatchObject([{ kind: 'append_lead' }]);
  });
});

describe('apps-script/route Gemini city (Ruling 71)', () => {
  const inPune = lead({ ...asha, city: 'Pune' });
  it('blanks a city the message does not name', () => {
    expect(route({ gemini: inPune })).toEqual([{ kind: 'append_lead', row: ashaRow }]);
  });
  it('keeps a city the message names, in any case', () => {
    const named = { ...candidate, text: `${candidate.text}\nLives in PUNE` };
    expect(route({ candidate: named, gemini: inPune })).toEqual([{ kind: 'append_lead', row: { ...ashaRow, city: 'Pune' } }]);
  });
  it('keeps a city only the quoted message names', () => {
    const quoted = { ...candidate, quotedText: 'She is from pune' };
    expect(route({ candidate: quoted, gemini: inPune })).toEqual([{ kind: 'append_lead', row: { ...ashaRow, city: 'Pune' } }]);
  });
});

describe('apps-script/route rules-only edit (Ruling 72)', () => {
  const own = stored({ rowRef: 7, patientName: 'Asha Rao', age: 26, gender: 'Female', condition: 'insomnia', city: 'Pune' });
  const edit = { ...candidate, messageKey: 'msg-1|1798002900', isEdit: true };
  it('keeps the earlier row\'s values for the fields the rules leave blank', () => {
    const blankRemarks = { ...edit, ruleFields: { ...edit.ruleFields, remarks: null, age: null } };
    expect(route({ candidate: blankRemarks, gemini: failed, recentLeads: [own], previousLeads: [own] })).toEqual([{
      kind: 'update_lead', rowRef: 7,
      row: { postedAt: new Date(POSTED_AT), patientName: 'Asha Rao (Mother : Meena Rao)', patientPhone: '9000000001', age: 26, gender: 'Female', condition: 'insomnia', city: 'Pune' },
    }]);
  });
  it('lets the rules\' own values replace the earlier ones', () => {
    expect(route({ candidate: edit, gemini: failed, recentLeads: [own], previousLeads: [own] })).toEqual([{
      kind: 'update_lead', rowRef: 7,
      row: { postedAt: new Date(POSTED_AT), patientName: 'Asha Rao (Mother : Meena Rao)', patientPhone: '9000000001', age: 25, gender: 'Female', condition: 'sleep disturbance', city: 'Pune' },
    }]);
  });
  it('takes Gemini\'s answer as it is for an edit Gemini read', () => {
    expect(route({ candidate: edit, gemini: lead({ ...asha, gender: null }), recentLeads: [own], previousLeads: [own] }))
      .toEqual([{ kind: 'update_lead', rowRef: 7, row: { ...ashaRow, gender: null } }]);
  });
});

describe('apps-script/route outcomeOf', () => {
  it.each<[string, Action]>([
    ['lead_added', { kind: 'append_lead', row: ashaRow }],
    ['lead_updated', { kind: 'update_lead', rowRef: 7, row: ashaRow }],
    ['repeat_skipped', { kind: 'skip_repeat', phone: '9000000001' }],
    ['to_check:gemini_unsure', { kind: 'to_check', why: 'Gemini unsure' }],
    ['to_check:ai_unavailable', { kind: 'to_check', why: 'AI unavailable' }],
    ['to_check:no_phone', { kind: 'to_check', why: 'Lead but no phone found' }],
    ['to_check:same_phone_different_name', { kind: 'to_check', why: 'Same phone, different name' }],
    ['not_lead', { kind: 'not_lead' }],
  ])('gives %s', (outcome, action) => {
    expect(outcomeOf([action])).toBe(outcome);
  });
  it('joins several outcomes with commas', () => {
    expect(outcomeOf([{ kind: 'append_lead', row: ashaRow }, { kind: 'skip_repeat', phone: '9000000001' }])).toBe('lead_added,repeat_skipped');
  });
});
