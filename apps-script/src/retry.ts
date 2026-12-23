// Sending "AI unavailable" items back to Gemini, from the timed run.

import { processCandidate, recordError, type HandlerDeps } from './handler';
import { outcomeOf } from './route';

const AI_UNAVAILABLE = outcomeOf([{ kind: 'to_check', why: 'AI unavailable' }]);

const BUDGET_MS = 60_000;

/**
 * Re-runs up to `limit` Log entries still `AI unavailable` through Gemini. Returns how many
 * Gemini answered; the rest stay as they are for the next run. An item that throws goes to
 * `state.lastError` and the next item is still tried. No new item starts once `budgetMs` has
 * passed on deps' clock, so a slow Gemini can't push the timed run past Apps Script's time limit.
 */
export function retryUnavailable(deps: HandlerDeps, limit: number, budgetMs = BUDGET_MS): number {
  let resolved = 0;
  const started = deps.now().getTime();
  for (const entry of deps.store.logEntriesWithOutcome(AI_UNAVAILABLE, limit)) {
    if (deps.now().getTime() - started >= budgetMs) break;
    try {
      if (processCandidate(JSON.parse(entry.candidateJson), deps, { isRetry: true }) !== AI_UNAVAILABLE) resolved++;
    } catch (e) {
      recordError(e, deps.store, deps.now());
    }
  }
  return resolved;
}
