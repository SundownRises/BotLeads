import { describe, it, expect } from 'vitest';
import { classify } from '../../shared/classify';
import { DEFAULT_LEAD_WORDS } from '../../shared/types';
import {
  FORMATTED_LEAD, UPDATE_MSG, OFF_FORMAT_LEAD, OFF_FORMAT_MENTIONS,
  MENTION_ONLY_CHAT, MENTION_ONLY_MENTIONS, NEAR_MISS_CHAT,
} from '../fixtures/messages';

const W = DEFAULT_LEAD_WORDS;

describe('shared/classify', () => {
  it('formatted lead is a candidate by format', () => {
    const c = classify({ body: FORMATTED_LEAD, quotedBody: null, mentionedNumbers: [], leadWords: W });
    expect([c.kind, c.rule, c.phones, c.labelsFound.length]).toEqual(['candidate', 'format', ['9000000001'], 5]);
  });
  it('update message is ignored', () => {
    expect(classify({ body: UPDATE_MSG, quotedBody: null, mentionedNumbers: [], leadWords: W }).kind).toBe('ignore');
  });
  it('off-format lead is a candidate by phone and words, mention stripped', () => {
    const c = classify({ body: OFF_FORMAT_LEAD, quotedBody: null, mentionedNumbers: OFF_FORMAT_MENTIONS, leadWords: W });
    expect([c.kind, c.rule, c.phones]).toEqual(['candidate', 'phone_words', ['9000000002']]);
    expect(c.leadWordsFound).toEqual(expect.arrayContaining(['contact', 'book', 'assessment', 'call']));
    expect(c.text).not.toContain('919000000099');
  });
  it('mention-only chat is ignored', () => {
    expect(classify({ body: MENTION_ONLY_CHAT, quotedBody: null, mentionedNumbers: MENTION_ONLY_MENTIONS, leadWords: W }).kind).toBe('ignore');
  });
  it('a mentioned number typed without @ is not a phone', () => {
    const c = classify({ body: 'patient call 9000000099', quotedBody: null, mentionedNumbers: ['919000000099'], leadWords: W });
    expect(c.phones).toEqual([]);
  });
  it('phone with one lead word is a near miss', () => {
    const c = classify({ body: NEAR_MISS_CHAT, quotedBody: null, mentionedNumbers: [], leadWords: W });
    expect([c.kind, c.nearMissReason]).toEqual(['near_miss', 'phone + 1 lead word']);
  });
  it('two labels is a near miss', () => {
    expect(classify({ body: 'Patient Name: X\nPatient Age: 4', quotedBody: null, mentionedNumbers: [], leadWords: W }).nearMissReason).toBe('2 template labels');
  });
  it('reads the quoted message together with the reply', () => {
    const c = classify({ body: 'pls see', quotedBody: 'Patient Name: Y\nPatient Age: 40\nPatient Contact: 9000000008', mentionedNumbers: [], leadWords: W });
    expect([c.kind, c.phones, c.quotedText]).toEqual(['candidate', ['9000000008'], 'Patient Name: Y\nPatient Age: 40\nPatient Contact: 9000000008']);
  });

  it('counts a repeated label once', () => {
    const three = classify({ body: 'Patient Name: A\nPatient Name: B\nPatient Name: C', quotedBody: null, mentionedNumbers: [], leadWords: W });
    expect([three.kind, three.labelsFound]).toEqual(['ignore', ['patient_name']]);
    const two = classify({ body: 'Patient Name: A\nPatient Name: B\nPatient Age: 4', quotedBody: null, mentionedNumbers: [], leadWords: W });
    expect([two.kind, two.nearMissReason, two.labelsFound]).toEqual(['near_miss', '2 template labels', ['patient_name', 'patient_age']]);
  });
  it('never takes the rule phone from a mentioned number', () => {
    const only = classify({
      body: 'Patient Name: Asha Rao\nPatient Age: 25\nPatient Contact: 9000000099',
      quotedBody: null, mentionedNumbers: ['919000000099'], leadWords: W,
    });
    expect([only.kind, only.phones, only.ruleFields.phone]).toEqual(['candidate', [], null]);
    const other = classify({
      body: 'Patient Name: Asha Rao\nPatient Contact: 9000000099\nRemarks: son on 9000000007',
      quotedBody: null, mentionedNumbers: ['919000000099'], leadWords: W,
    });
    expect([other.phones, other.ruleFields.phone]).toEqual([['9000000007'], '9000000007']);
  });
  it('finds no phone split across the reply and its quoted message (Ruling 67)', () => {
    const c = classify({ body: 'pls call patient on 90000', quotedBody: '00001 for the assessment', mentionedNumbers: [], leadWords: W });
    expect(c.phones).toEqual([]);
  });
  it('lists each phone once, in order found', () => {
    const c = classify({ body: 'call 9000000003 or +91 90000 00004, again 9000000003', quotedBody: null, mentionedNumbers: [], leadWords: W });
    expect(c.phones).toEqual(['9000000003', '9000000004']);
  });
});
