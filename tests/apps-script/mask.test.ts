import { describe, it, expect } from 'vitest';
import { maskPhones } from '../../apps-script/src/mask';

describe('apps-script/mask', () => {
  it('masks across texts with stable numbering, including the prefix', () => {
    const r = maskPhones(['Call 9000000001 or +91 90000 00003', 'again 9000000001']);
    expect(r.masked).toEqual(['Call [PHONE1] or [PHONE2]', 'again [PHONE1]']);
    expect(r.map).toEqual({ PHONE1: '9000000001', PHONE2: '9000000003' });
  });
  it('numbers by first appearance across texts and masks 0-prefixed and spaced forms', () => {
    const r = maskPhones(['Patient Contact: 090000-00004', 'Ref 9000 000 005, alt 9000000004']);
    expect(r.masked).toEqual(['Patient Contact: [PHONE1]', 'Ref [PHONE2], alt [PHONE1]']);
    expect(r.map).toEqual({ PHONE1: '9000000004', PHONE2: '9000000005' });
  });
  it('leaves texts without phones unchanged', () => {
    expect(maskPhones(['Fee 2000, order 123456789012', ''])).toEqual({ masked: ['Fee 2000, order 123456789012', ''], map: {} });
  });
});
