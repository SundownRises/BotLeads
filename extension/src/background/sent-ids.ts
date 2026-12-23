/**
 * The message ids sent to Apps Script as candidates. A revoke is forwarded only for one of these:
 * message ids embed phone numbers, and ordinary chat never leaves the laptop.
 */
export interface SentId { messageId: string; at: number /* ms */ }

const KEEP_MS = 30 * 24 * 60 * 60_000;
const MAX = 5000;

/** Records the id at `now` (refreshing it if already there), prunes ids older than 30 days, keeps the newest 5000, oldest first. */
export function rememberSent(list: SentId[], messageId: string, now: number): SentId[] {
  return [...list.filter(e => e.messageId !== messageId), { messageId, at: now }]
    .filter(e => now - e.at <= KEEP_MS)
    .sort((a, b) => a.at - b.at)
    .slice(-MAX);
}

export function wasSent(list: SentId[], messageId: string): boolean {
  return list.some(e => e.messageId === messageId);
}
