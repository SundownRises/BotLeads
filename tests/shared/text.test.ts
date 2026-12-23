import { describe, it, expect } from 'vitest';
import { normaliseText, findPhones, stripMentions, similarity } from '../../shared/text';

describe('shared/text', () => {
  it('normalises case, markup, CRLF and spaces', () => {
    expect(normaliseText('*Patient  Age:*25\r\n_Remarks_ ₹ 😀')).toBe('patient age:25\nremarks ₹ 😀');
  });
  it('finds phones in varied forms once each as 10 digits', () => {   // Review Focus 1
    const s = 'Call +91 90000 00003 or 090000-00004, alt 9000 000 005, again 9000000003. Order 123456789012, date 22/12/2026, fee 2000';
    expect(findPhones(s).map(p => p.digits)).toEqual(['9000000003', '9000000004', '9000000005', '9000000003']);
  });
  it('spans the whole match, prefix included, so masking can replace it', () => {
    expect(findPhones('Call +91 90000 00003.')).toEqual([{ start: 5, end: 20, digits: '9000000003' }]);
  });
  describe('separators between digits (Ruling 67)', () => {
    it.each([
      ['two spaces', '90000  00001'],
      ['a tab', '90000\t00001'],
      ['a no-break space', '90000\u00a000001'],
      ['a space and a dash', '90000 -00001'],
      ['a prefix and two spaces', '+91  9000000001'],
    ])('finds a phone with %s', (_name, s) => {
      expect(findPhones(s).map(p => p.digits)).toEqual(['9000000001']);
    });
    it.each([
      ['a newline', 'Age 7\n900000001'],
      ['a newline inside the number', '90000\n00001'],
      ['three spaces', '90000   00001'],
      ['a newline after a prefix and a 9-digit number', '+91\n900000001'],
    ])('finds no phone across %s', (_name, s) => {
      expect(findPhones(s)).toEqual([]);
    });
  });
  it('rejects numbers not starting 6-9 and digits inside longer numbers', () => {
    expect(findPhones('1234567890 and 99990000000000').map(p => p.digits)).toEqual([]);
  });
  it('removes @digit mentions', () => {
    expect(stripMentions('@919000000099 please @all see')).toBe(' please @all see');
  });
  it('similarity counts a transposition as one edit', () => {
    expect(similarity('pateint name', 'patient name')).toBeCloseTo(1 - 1 / 12, 5);
    expect(similarity('patient', 'patient name')).toBeLessThan(0.85);
  });
});
