// Sending "AI unavailable" items back to Gemini, from the timed run.

import { processCandidate, recordError, type HandlerDeps } from './handler';
import { outcomeOf } from './route';

const AI_UNAVAILABLE = outcomeOf([{ kind: 'to_check', why: 'AI unavailable' }]);

/**
 * Re-runs up to `limit` Log entries still `AI unavailable` through Gemini. Returns how many
 * Gemini answered; the rest stay as they are for the next run. An item that throws goes to
 * `state.lastError` and the next item is still tried.
 */
export function retryUnavailable(deps: HandlerDeps, limit: number): number {
  let resolved = 0;
  for (const entry of deps.store.logEntriesWithOutcome(AI_UNAVAILABLE, limit)) {
    try {
      if (processCandidate(JSON.parse(entry.candidateJson), deps, { isRetry: true }) !== AI_UNAVAILABLE) resolved++;
    } catch (e) {
      recordError(e, deps.store);
    }
  }
  return resolved;
}
