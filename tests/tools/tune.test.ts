import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseExport, type ExportMessage } from '../../tools/export-parser';
import { formatCounts, renderReport, runTuning, type TuningResult } from '../../tools/tune';
import { DEFAULT_LEAD_WORDS } from '../../shared/types';

// The report shows posted times, so run with the machine far from IST. Every name and number is invented.
let savedTz: string | undefined;
beforeAll(() => { savedTz = process.env.TZ; process.env.TZ = 'America/Los_Angeles'; });
afterAll(() => { if (savedTz === undefined) delete process.env.TZ; else process.env.TZ = savedTz; });

const ANDROID = '23/12/26, 10:42 am - Sahil Test: Patient Name: A\nPatient Age: 30\nPatient Contact: 9000000001\n23/12/26, 10:43 am - Neha Test: ok\n23/12/26, 10:44 am - Neha Test: <Media omitted>';
const IOS = '[23/12/26, 10:42:13 AM] Sahil Test: pls call 9000000006\n[23/12/26, 10:43:00 AM] Neha Test: fine';
const msgs = () => [...parseExport(ANDROID), ...parseExport(IOS)];

describe('tools/tune runTuning', () => {
  it('counts candidates and near misses', () => {
    const r = runTuning(msgs(), DEFAULT_LEAD_WORDS);
    expect([r.total, r.candidates.length, r.nearMisses.length]).toEqual([5, 1, 1]);
    expect(renderReport(r)).toContain('Possible leads: 1');
  });
  it('keeps the message and the near-miss reason', () => {
    const r = runTuning(msgs(), DEFAULT_LEAD_WORDS);
    expect(r.candidates[0].body).toContain('Patient Contact: 9000000001');
    expect(r.nearMisses).toEqual([{ msg: msgs()[3], reason: 'phone + 1 lead word' }]);
  });
  it('uses the lead words it is given', () => {
    const r = runTuning(msgs(), []);   // "call" is no longer a lead word, so the near miss goes
    expect([r.total, r.candidates.length, r.nearMisses.length]).toEqual([5, 1, 0]);
  });
});

describe('tools/tune renderReport', () => {
  const fake: ExportMessage = { postedAt: '2026-12-23T05:12:00.000Z', sender: 'Sahil <b>Test</b>', body: '<script>alert("x & y")</script>\nline two' };
  const hostile: TuningResult = { total: 2, candidates: [fake], nearMisses: [{ msg: fake, reason: '<i>why</i>' }] };

  it('runs with the machine outside IST', () => {
    expect(new Date('2026-12-23T05:15:00Z').getHours()).toBe(21);   // 22 Dec, 21:15 in Los Angeles
  });
  it('opens with the three counts, before any message', () => {
    const html = renderReport(runTuning(msgs(), DEFAULT_LEAD_WORDS));
    const at = ['Messages: 5', 'Possible leads: 1', 'Near misses: 1', 'Sahil Test'].map(s => html.indexOf(s));
    expect(at.every(i => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });
  it('escapes HTML in the sender, body and reason', () => {   // Ruling 4
    const html = renderReport(hostile);
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>');
    expect(html).not.toContain('<i>');
    expect(html).toContain('&lt;script&gt;alert(&quot;x &amp; y&quot;)&lt;/script&gt;');
    expect(html).toContain('Sahil &lt;b&gt;Test&lt;/b&gt;');
    expect(html).toContain('&lt;i&gt;why&lt;/i&gt;');
  });
  it('shows posted times in IST whatever the machine zone is', () => {
    expect(renderReport(hostile)).toContain('2026-12-23 10:42');
  });
  it('is self-contained: no scripts and nothing loaded from elsewhere', () => {
    const html = renderReport(hostile);
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).not.toMatch(/<script|<link|<img|src=|href=|url\(/i);
  });
  it('says so when a list is empty', () => {
    const html = renderReport({ total: 0, candidates: [], nearMisses: [] });
    expect(html).toContain('Messages: 0');
    expect(html.match(/None\./g)).toHaveLength(2);
  });
});

describe('tools/tune formatCounts', () => {   // Ruling 49: the command prints only this
  it('is exactly the three counts and no message text', () => {
    expect(formatCounts(runTuning(msgs(), DEFAULT_LEAD_WORDS))).toBe('Messages: 5\nPossible leads: 1\nNear misses: 1');
  });
});
