import { describe, it, expect } from 'vitest';
import { rememberSent, wasSent, type SentId } from '../../extension/src/background/sent-ids';

// Every id here is invented.
const DAY = 24 * 60 * 60_000;
const NOW = Date.parse('2026-12-23T05:00:00Z');

describe('sent ids', () => {
  it('adds a message id, and wasSent finds it', () => {
    const list = rememberSent([], 'm1', NOW);
    expect(list).toEqual([{ messageId: 'm1', at: NOW }]);
    expect(wasSent(list, 'm1')).toBe(true);
    expect(wasSent(list, 'm2')).toBe(false);
    expect(wasSent([], 'm1')).toBe(false);
  });

  it('refreshes the time of an id already there instead of adding it twice', () => {
    let list = rememberSent([], 'm1', NOW);
    list = rememberSent(list, 'm2', NOW + 1_000);
    list = rememberSent(list, 'm1', NOW + 2_000);
    expect(list).toEqual([{ messageId: 'm2', at: NOW + 1_000 }, { messageId: 'm1', at: NOW + 2_000 }]);
  });

  it('prunes ids older than 30 days and keeps one exactly 30 days old', () => {
    const list: SentId[] = [
      { messageId: 'past', at: NOW - 30 * DAY - 1 },
      { messageId: 'edge', at: NOW - 30 * DAY },
    ];
    const next = rememberSent(list, 'new', NOW);
    expect(next.map(e => e.messageId)).toEqual(['edge', 'new']);
    expect(wasSent(next, 'past')).toBe(false);
  });

  it('caps at the newest 5000', () => {
    const list: SentId[] = Array.from({ length: 5003 }, (_, i) => ({ messageId: `m${i}`, at: NOW - (5003 - i) * 1000 }));
    const shuffled = [...list.slice(2500), ...list.slice(0, 2500)];
    const next = rememberSent(shuffled, 'newest', NOW);
    expect(next).toHaveLength(5000);
    expect(next).toEqual([...list.slice(4), { messageId: 'newest', at: NOW }]);
    expect(wasSent(next, 'm3')).toBe(false);
    expect(wasSent(next, 'm4')).toBe(true);
    expect(wasSent(next, 'newest')).toBe(true);
  });

  it('survives a JSON round trip, as chrome.storage stores it', () => {
    let list = rememberSent([], 'false_120363000000000001@g.us_3EB0FAKE0001_919000000001@c.us', NOW);
    list = rememberSent(list, 'm2', NOW + 1);
    const stored = JSON.parse(JSON.stringify(list)) as SentId[];
    expect(stored).toEqual(list);
    expect(wasSent(stored, 'm2')).toBe(true);
  });

  it('never changes the list it is given, and returns a new array', () => {
    const list: SentId[] = [{ messageId: 'old', at: NOW - 31 * DAY }, { messageId: 'm1', at: NOW - DAY }];
    const before = structuredClone(list);
    const added = rememberSent(list, 'm2', NOW);
    const refreshed = rememberSent(list, 'm1', NOW);
    expect(list).toEqual(before);
    expect(added).not.toBe(list);
    expect(refreshed).not.toBe(list);
  });
});
