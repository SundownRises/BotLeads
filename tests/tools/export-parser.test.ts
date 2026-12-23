import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseExport } from '../../tools/export-parser';

// Run every test here with the machine in a zone far from IST, so a parser that leans on the
// machine's zone gets the wrong time. Export times are IST. Every name and number is invented.
let savedTz: string | undefined;
beforeAll(() => { savedTz = process.env.TZ; process.env.TZ = 'America/Los_Angeles'; });
afterAll(() => { if (savedTz === undefined) delete process.env.TZ; else process.env.TZ = savedTz; });

const ANDROID = '23/12/26, 10:42 am - Sahil Test: Patient Name: A\nPatient Age: 30\nPatient Contact: 9000000001\n23/12/26, 10:43 am - Neha Test: ok\n23/12/26, 10:44 am - Neha Test: <Media omitted>';
const IOS = '[23/12/26, 10:42:13 AM] Sahil Test: pls call 9000000006\n[23/12/26, 10:43:00 AM] Neha Test: fine';

const one = (line: string) => {
  const m = parseExport(line);
  expect(m).toHaveLength(1);
  return m[0];
};

describe('tools/export-parser', () => {
  it('runs with the machine outside IST', () => {
    expect(new Date('2026-12-23T05:15:00Z').getHours()).toBe(21);   // 22 Dec, 21:15 in Los Angeles
  });

  it('parses Android exports with continuation lines', () => {
    const m = parseExport(ANDROID);
    expect(m).toHaveLength(3);
    expect(m[0]).toEqual({ postedAt: '2026-12-23T05:12:00.000Z', sender: 'Sahil Test', body: 'Patient Name: A\nPatient Age: 30\nPatient Contact: 9000000001' });
    expect(m.map(x => x.body).slice(1)).toEqual(['ok', '<Media omitted>']);
  });

  it('parses iOS exports', () => {
    expect(parseExport(IOS).map(x => x.sender)).toEqual(['Sahil Test', 'Neha Test']);
  });

  it('converts IST to UTC whatever the machine zone is', () => {
    expect(parseExport(IOS).map(x => x.postedAt)).toEqual(['2026-12-23T05:12:00.000Z', '2026-12-23T05:13:00.000Z']);
  });

  it('reads dates as day/month and a 2-digit year as 20YY', () => {   // Ruling 48
    expect(one('1/2/27, 9:05 am - Sahil Test: hi').postedAt).toBe('2027-02-01T03:35:00.000Z');
    expect(one('23/12/2026, 10:42 am - Sahil Test: hi').postedAt).toBe('2026-12-23T05:12:00.000Z');
  });

  it('reads 12 am as hour 0 and 12 pm as hour 12', () => {   // Ruling 48
    expect(one('23/12/26, 12:05 am - Sahil Test: hi').postedAt).toBe('2026-12-22T18:35:00.000Z');
    expect(one('23/12/26, 12:05 pm - Sahil Test: hi').postedAt).toBe('2026-12-23T06:35:00.000Z');
    expect(one('[23/12/26, 12:05:00 AM] Sahil Test: hi').postedAt).toBe('2026-12-22T18:35:00.000Z');
    expect(one('[23/12/26, 1:05:00 PM] Sahil Test: hi').postedAt).toBe('2026-12-23T07:35:00.000Z');
  });

  it('reads a time with no am/pm as 24-hour', () => {   // Ruling 48
    expect(one('23/12/26, 22:42 - Sahil Test: hi')).toEqual({ postedAt: '2026-12-23T17:12:00.000Z', sender: 'Sahil Test', body: 'hi' });
    expect(one('[23/12/26, 00:05:13] Neha Test: hi')).toEqual({ postedAt: '2026-12-22T18:35:00.000Z', sender: 'Neha Test', body: 'hi' });
  });

  it('takes a narrow no-break space before am/pm', () => {   // Ruling 48
    expect(/\s/.test('\u202f')).toBe(true);   // the header's \s? relies on this
    expect(one('23/12/26, 10:42\u202fpm - Sahil Test: hi')).toEqual({ postedAt: '2026-12-23T17:12:00.000Z', sender: 'Sahil Test', body: 'hi' });
  });

  it('strips \\r from \\r\\n line ends, and the final line end adds no blank line', () => {   // Ruling 48
    const m = parseExport('23/12/26, 10:42 am - Sahil Test: line one\r\n\r\nline three\r\n23/12/26, 10:43 am - Neha Test: ok\r\n');
    expect(m.map(x => [x.sender, x.body])).toEqual([['Sahil Test', 'line one\n\nline three'], ['Neha Test', 'ok']]);
  });

  it('strips leading direction marks before matching a header', () => {   // Ruling 48
    const m = parseExport('\u200e[23/12/26, 10:42:13 AM] Sahil Test: hi\n\u200f[23/12/26, 10:43:00 AM] Neha Test: fine');
    expect(m.map(x => [x.postedAt, x.sender, x.body])).toEqual([
      ['2026-12-23T05:12:00.000Z', 'Sahil Test', 'hi'],
      ['2026-12-23T05:13:00.000Z', 'Neha Test', 'fine'],
    ]);
  });

  it('skips lines before the first header', () => {   // Ruling 48
    expect(parseExport('Exported chat\nwith Sahil Test\n23/12/26, 10:42 am - Sahil Test: hi')).toEqual([
      { postedAt: '2026-12-23T05:12:00.000Z', sender: 'Sahil Test', body: 'hi' },
    ]);
    expect(parseExport('no header here\nat all')).toEqual([]);
    expect(parseExport('')).toEqual([]);
  });
});
