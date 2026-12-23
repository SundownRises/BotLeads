import { describe, it, expect } from 'vitest';
import { due, enqueue, markFailed, markSent, type OutboxItem } from '../../extension/src/background/outbox';
import type { Candidate } from '../../shared/types';

// Every number, id and name here is invented.
const MIN = 60_000;
const candidate = (messageId: string, editedAt = 0): Candidate => ({
  messageKey: `${messageId}|${editedAt}`, messageId, group: 'Referrals A', postedAt: '2026-12-23T05:12:00.000Z',
  text: 'Patient name: Test Person\nContact: 9000000001', quotedText: null, phones: ['9000000001'],
  labelsFound: ['patient_name', 'patient_contact'],
  ruleFields: { patientName: 'Test Person', age: null, phone: '9000000001', remarks: null },
  isEdit: editedAt !== 0,
});
const cand = candidate('m1');

describe('outbox', () => {
  it('queues, backs off, and never drops an item', () => {   // Review Focus 3
    let q = enqueue([], { type: 'candidate', candidate: cand }, 0);
    q = enqueue(q, { type: 'candidate', candidate: cand }, 0);
    expect(q).toHaveLength(1);
    q = markFailed(q, cand.messageKey, 0);
    expect(q[0]).toMatchObject({ attempts: 1, nextAttemptAt: 60_000 });
    expect(due(q, 59_999)).toEqual([]);
    for (let i = 0; i < 20; i++) q = markFailed(q, cand.messageKey, 0);
    expect(q).toHaveLength(1);
    expect(q[0].nextAttemptAt).toBe(15 * 60_000);
    expect(JSON.parse(JSON.stringify(q))).toEqual(q);   // safe to persist in chrome.storage
    expect(markSent(q, cand.messageKey)).toEqual([]);
  });

  it('backs off 1, 2, 5, 10, 15 minutes, then 15 minutes forever', () => {
    let q = enqueue([], { type: 'candidate', candidate: cand }, 0);
    const delays: number[] = [];
    let now = 0;
    for (let i = 0; i < 8; i++) {
      q = markFailed(q, cand.messageKey, now);
      delays.push((q[0].nextAttemptAt - now) / MIN);
      now = q[0].nextAttemptAt;
    }
    expect(delays).toEqual([1, 2, 5, 10, 15, 15, 15, 15]);
    expect(q[0].attempts).toBe(8);
  });

  it('makes a new item due at once, with no attempts', () => {
    const q = enqueue([], { type: 'candidate', candidate: cand }, 5_000);
    expect(q).toEqual([{ id: 'm1|0', body: { type: 'candidate', candidate: cand }, attempts: 0, nextAttemptAt: 5_000 }]);
    expect(due(q, 4_999)).toEqual([]);
    expect(due(q, 5_000)).toEqual(q);
  });

  it("uses the message key for a candidate and 'revoke:' + messageId for a revoke", () => {
    let q = enqueue([], { type: 'candidate', candidate: cand }, 0);
    q = enqueue(q, { type: 'candidate', candidate: candidate('m1', 1798003100) }, 0);   // an edit is a new key
    q = enqueue(q, { type: 'revoke', messageId: 'm1' }, 0);
    q = enqueue(q, { type: 'revoke', messageId: 'm1' }, 0);                              // duplicate revoke
    q = enqueue(q, { type: 'candidate', candidate: cand }, 0);                           // duplicate candidate
    expect(q.map(i => i.id)).toEqual(['m1|0', 'm1|1798003100', 'revoke:m1']);
  });

  it('ignores a duplicate without touching the queued item', () => {
    let q = enqueue([], { type: 'candidate', candidate: cand }, 0);
    q = markFailed(q, cand.messageKey, 0);
    const again = enqueue(q, { type: 'candidate', candidate: cand }, 30_000);
    expect(again).toEqual(q);   // attempts and backoff are kept
  });

  it('returns due items oldest first, and a failed item keeps its place', () => {
    let q: OutboxItem[] = [];
    q = enqueue(q, { type: 'candidate', candidate: candidate('a') }, 0);
    q = enqueue(q, { type: 'candidate', candidate: candidate('b') }, 0);
    q = enqueue(q, { type: 'revoke', messageId: 'a' }, 0);
    q = markFailed(q, 'a|0', 0);   // a waits 1 min
    expect(due(q, 0).map(i => i.id)).toEqual(['b|0', 'revoke:a']);
    expect(due(q, MIN).map(i => i.id)).toEqual(['a|0', 'b|0', 'revoke:a']);
  });

  it('marks only the named item, and ignores an unknown id', () => {
    let q = enqueue([], { type: 'candidate', candidate: candidate('a') }, 0);
    q = enqueue(q, { type: 'candidate', candidate: candidate('b') }, 0);
    const failed = markFailed(q, 'b|0', 0);
    expect(failed[0]).toEqual(q[0]);
    expect(failed[1]).toMatchObject({ attempts: 1, nextAttemptAt: MIN });
    expect(markSent(q, 'a|0').map(i => i.id)).toEqual(['b|0']);
    expect(markSent(q, 'nope')).toEqual(q);
    expect(markFailed(q, 'nope', 0)).toEqual(q);
  });

  it('never changes the queue it is given, and returns a new array', () => {
    const q = enqueue([], { type: 'candidate', candidate: cand }, 0);
    const before = structuredClone(q);
    const results = [
      enqueue(q, { type: 'revoke', messageId: 'm1' }, 0),
      enqueue(q, { type: 'candidate', candidate: cand }, 0),
      due(q, 0),
      markSent(q, cand.messageKey),
      markFailed(q, cand.messageKey, 0),
    ];
    expect(q).toEqual(before);
    for (const r of results) expect(r).not.toBe(q);
  });

  it('keeps every lead through a day-long outage and sends them all when Apps Script is back', () => {   // Review Focus 3
    let q: OutboxItem[] = [];
    const ids = ['a', 'b', 'c', 'd', 'e'];
    ids.forEach((id, i) => { q = enqueue(q, { type: 'candidate', candidate: candidate(id) }, i * 7 * MIN); });
    for (let now = 0; now <= 24 * 60 * MIN; now += MIN) {   // the flush alarm, once a minute, every post failing
      for (const item of due(q, now)) q = markFailed(q, item.id, now);
    }
    expect(q.map(i => i.id)).toEqual(ids.map(id => `${id}|0`));
    expect(Math.max(...q.map(i => i.nextAttemptAt)) - 24 * 60 * MIN).toBeLessThanOrEqual(15 * MIN);
    const sent: string[] = [];
    for (let now = 24 * 60 * MIN; q.length > 0 && now <= 25 * 60 * MIN; now += MIN) {   // back online
      for (const item of due(q, now)) { sent.push(item.id); q = markSent(q, item.id); }
    }
    expect(sent.sort()).toEqual(ids.map(id => `${id}|0`));
    expect(q).toEqual([]);
  });

  it('cannot queue a heartbeat', () => {
    // A queued heartbeat sent late would show Working when it isn't, so the type leaves it out. Checked by `npm run typecheck`.
    const queueHeartbeat = () =>
      // @ts-expect-error heartbeats are sent live, never queued
      enqueue([], { type: 'heartbeat', state: 'ready', extensionVersion: '1.0.0', waJsVersion: '1.0.0' }, 0);
    expect(typeof queueHeartbeat).toBe('function');
  });
});
