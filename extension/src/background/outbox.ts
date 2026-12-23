import type { ExtBody } from '../../../shared/types';

/** Only candidates and revokes are queued. A heartbeat is sent live: one sent late would show Working when it isn't. */
export type OutboxBody = Exclude<ExtBody, { type: 'heartbeat' }>;

/** A request kept on the laptop until Apps Script confirms it. JSON-safe, for chrome.storage. */
export interface OutboxItem { id: string; body: OutboxBody; attempts: number; nextAttemptAt: number /* ms */ }

const MINUTE = 60_000;
const BACKOFF = [1, 2, 5, 10, 15].map(m => m * MINUTE);   // after failure 1–5; then the last, forever

function idOf(body: OutboxBody): string {
  return body.type === 'candidate' ? body.candidate.messageKey : `revoke:${body.messageId}`;
}

/** Adds the body at the end, due now. A body already queued (same id) is ignored. */
export function enqueue(q: OutboxItem[], body: OutboxBody, now: number): OutboxItem[] {
  const id = idOf(body);
  if (q.some(item => item.id === id)) return [...q];
  return [...q, { id, body, attempts: 0, nextAttemptAt: now }];
}

/** The items to send now, oldest first. */
export function due(q: OutboxItem[], now: number): OutboxItem[] {
  return q.filter(item => item.nextAttemptAt <= now);
}

/** Removes the item Apps Script confirmed. This is the only way an item leaves the queue. */
export function markSent(q: OutboxItem[], id: string): OutboxItem[] {
  return q.filter(item => item.id !== id);
}

/** Keeps the item and backs it off: 1, 2, 5, 10, 15 minutes, then 15 minutes forever. */
export function markFailed(q: OutboxItem[], id: string, now: number): OutboxItem[] {
  return q.map(item => {
    if (item.id !== id) return item;
    const attempts = item.attempts + 1;
    return { ...item, attempts, nextAttemptAt: now + BACKOFF[Math.min(attempts, BACKOFF.length) - 1] };
  });
}
