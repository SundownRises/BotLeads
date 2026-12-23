import { describe, it, expect } from 'vitest';
import { matchLabels, extractRuleFields } from '../../shared/labels';
import { FORMATTED_LEAD, UPDATE_MSG } from '../fixtures/messages';

describe('shared/labels', () => {
  it('finds 5 labels in the formatted lead and keeps colons inside values', () => {
    const r = matchLabels(FORMATTED_LEAD);
    expect(r.heading).toBe(true);
    expect(r.labels.map(l => l.key)).toEqual(['patient_name', 'patient_age', 'patient_contact', 'price_per_session', 'remarks']);
    expect(r.labels[0].value).toBe('Asha Rao (Mother : Meena Rao)');
  });
  it('does not count "Patient:" or "Diagnosis:" as labels', () => {
    const r = matchLabels(UPDATE_MSG);
    expect(r.heading).toBe(false);
    expect(r.labels).toEqual([]);
  });
  it('tolerates small typos', () => {
    const r = matchLabels('Pateint Name: X\nPatient Agee: 30\nRefered by: Dr Y');
    expect(r.labels.map(l => l.key)).toEqual(['patient_name', 'patient_age', 'referred_by']);
  });
  it('lets a value run onto following lines until the next label', () => {
    const r = matchLabels('Patient Contact: Meena Rao\n9000000001\nRemarks: none');
    expect(r.labels[0].value).toBe('Meena Rao\n9000000001');
  });
  it('keeps a colon line that is not a known label inside the value', () => {
    const r = matchLabels('Patient Name: Asha Rao\nMother: Meena Rao\nPatient Age: 25');
    expect(r.labels).toEqual([
      { key: 'patient_name', value: 'Asha Rao\nMother: Meena Rao' },
      { key: 'patient_age', value: '25' },
    ]);
  });
  describe('the last label (Ruling 66)', () => {
    it('ends at the first blank line, so a sign-off is not part of it', () => {
      const signedOff = `${FORMATTED_LEAD}\n\nThanks / Dr Mehta Test, 9000000055`;
      expect(matchLabels(signedOff).labels.at(-1)).toEqual({ key: 'remarks', value: 'sleep disturbance' });
      expect(extractRuleFields(signedOff)).toMatchObject({ remarks: 'sleep disturbance', phone: '9000000001' });
    });
    it('may start on the line after the label, past blank lines, and run over several lines', () => {
      expect(matchLabels('Patient Name: Asha\nRemarks:\n\nsleep disturbance\nsince May\n\nThanks').labels.at(-1))
        .toEqual({ key: 'remarks', value: 'sleep disturbance\nsince May' });
    });
    it('leaves earlier values ending at the next label, blank lines and all', () => {
      expect(matchLabels('Patient Name: Asha\n\nRao\nPatient Age: 25\n\nThanks').labels).toEqual([
        { key: 'patient_name', value: 'Asha\n\nRao' },
        { key: 'patient_age', value: '25' },
      ]);
    });
  });
  it('extracts rule fields', () => {
    expect(extractRuleFields(FORMATTED_LEAD)).toEqual({ patientName: 'Asha Rao (Mother : Meena Rao)', age: 25, phone: '9000000001', remarks: 'sleep disturbance' });
  });
  it('prefers the contact phone, else the first phone in the text, and takes the first age from 0 to 120', () => {
    expect(extractRuleFields('Ref 9000000009\nPatient Contact: 9000000007').phone).toBe('9000000007');
    expect(extractRuleFields('Call 9000000009\nPatient Age: born 1990, 34 yrs\nPatient Contact: ask son')).toEqual({ patientName: null, age: 34, phone: '9000000009', remarks: null });
  });
  it('returns null for fields that are missing or left blank', () => {
    expect(extractRuleFields('Patient Name:\nPatient Age: not given\nRemarks: ')).toEqual({ patientName: null, age: null, phone: null, remarks: null });
  });
});
