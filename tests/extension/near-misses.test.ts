import { describe, it, expect } from 'vitest';
import { addNearMiss } from '../../extension/src/background/near-misses';
import type { NearMiss } from '../../shared/types';

// Every name and text here is invented.
const DAY = 24 * 60 * 60_000;

describe('addNearMiss', () => {
  it('prunes near misses older than 14 days and caps at 500', () => {
    const now = Date.parse('2026-12-23T05:00:00Z');
    const old = { at: '2026-12-08T05:00:00Z', group: 'g', text: 't', reason: 'r' };
    expect(addNearMiss([old], { ...old, at: '2026-12-23T04:00:00Z' }, now)).toHaveLength(1);
    const many = Array.from({ length: 505 }, (_, i) => ({ ...old, at: new Date(now - i * 1000).toISOString() }));
    expect(addNearMiss(many.slice(1), many[0], now)).toHaveLength(500);
  });

  it('keeps the newest 500 by time, whatever order they are stored in, oldest first', () => {
    const now = Date.parse('2026-12-23T05:00:00Z');
    const many = Array.from({ length: 505 }, (_, i) => ({ at: new Date(now - i * 1000).toISOString(), group: 'g', text: `t${i}`, reason: 'r' }));
    const shuffled = [...many.slice(250), ...many.slice(1, 250)];   // stored out of time order
    const kept = addNearMiss(shuffled, many[0], now);
    expect(kept).toEqual(many.slice(0, 500).reverse());
  });

  it('keeps an entry exactly 14 days old and prunes one a moment older', () => {
    const now = Date.parse('2026-12-23T05:00:00Z');
    const at = (ms: number) => new Date(ms).toISOString();
    const edge: NearMiss = { at: at(now - 14 * DAY), group: 'g', text: 'edge', reason: 'r' };
    const past: NearMiss = { at: at(now - 14 * DAY - 1), group: 'g', text: 'past', reason: 'r' };
    const fresh: NearMiss = { at: at(now), group: 'g', text: 'fresh', reason: 'r' };
    expect(addNearMiss([past, edge], fresh, now).map(n => n.text)).toEqual(['edge', 'fresh']);
  });

  it('drops an exact duplicate (same time, group and text), as a catch-up after reload re-reads one second', () => {
    const now = Date.parse('2026-12-23T05:00:00Z');
    const n: NearMiss = { at: '2026-12-23T04:59:00.000Z', group: 'Referrals A', text: 'call me at 5', reason: 'no labels' };
    expect(addNearMiss([n], { ...n }, now)).toEqual([n]);
    expect(addNearMiss([n], { ...n, reason: 'other reason' }, now)).toEqual([n]);
    expect(addNearMiss([n], { ...n, text: 'call me at 6' }, now)).toHaveLength(2);
    expect(addNearMiss([n], { ...n, group: 'Referrals B' }, now)).toHaveLength(2);
    expect(addNearMiss([n], { ...n, at: '2026-12-23T04:59:01.000Z' }, now)).toHaveLength(2);
  });

  it('never changes the list it is given, and returns a new array', () => {
    const now = Date.parse('2026-12-23T05:00:00Z');
    const n: NearMiss = { at: '2026-12-23T04:59:00.000Z', group: 'g', text: 't', reason: 'r' };
    const list: NearMiss[] = [{ ...n, at: '2026-12-01T00:00:00.000Z' }, n];
    const before = structuredClone(list);
    const added = addNearMiss(list, { ...n, text: 'u' }, now);
    const dup = addNearMiss(list, { ...n }, now);
    expect(list).toEqual(before);
    expect(added).not.toBe(list);
    expect(dup).not.toBe(list);
  });
});
