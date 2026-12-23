import type { NearMiss } from '../../../shared/types';

const KEEP_MS = 14 * 24 * 60 * 60_000;
const MAX = 500;

/**
 * Adds a near miss to the laptop-only list, kept oldest first.
 * - An exact duplicate (same `at`, group and text) is dropped: a catch-up after a reload re-reads one second.
 * - Entries posted more than 14 days before `now` are pruned, and only the newest 500 are kept.
 */
export function addNearMiss(list: NearMiss[], n: NearMiss, now: number): NearMiss[] {
  const isDuplicate = list.some(x => x.at === n.at && x.group === n.group && x.text === n.text);
  return (isDuplicate ? list : [...list, n])
    .filter(x => now - Date.parse(x.at) <= KEEP_MS)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .slice(-MAX);
}
