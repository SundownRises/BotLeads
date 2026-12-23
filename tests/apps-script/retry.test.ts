import { beforeEach, describe, expect, it } from 'vitest';
import { handleRequest, type HandlerDeps } from '../../apps-script/src/handler';
import { retryUnavailable } from '../../apps-script/src/retry';
import type { FakeStore } from './fake-store';
import { candidateOf, makeDeps, req, type GeminiSpy } from './helpers';

// 3 labels: below the 5 the rules-only fallback needs, so a Gemini failure sends it to To check as AI unavailable.
const formatted3Labels = candidateOf('Patient Name: Asha Rao\nPatient Age: 25\nPatient Contact: 9000000001', [], 'm5');

let store: FakeStore;
let gemini: GeminiSpy;
let deps: HandlerDeps;

beforeEach(() => {
  ({ store, gemini, deps } = makeDeps());
});

describe('apps-script/retry', () => {
  it('resolves AI-unavailable items once Gemini answers', () => {
    gemini.mockReturnValueOnce({ ok: false, error: 'limit', raw: '' });
    handleRequest(req(formatted3Labels), deps);           // 3 labels, below the 5 needed for the rules-only fallback -> To check, AI unavailable
    expect(store.toCheck).toHaveLength(1);
    expect(retryUnavailable(deps, 10)).toBe(1);
    expect(store.toCheck).toHaveLength(0);
    expect(store.leads).toHaveLength(1);
    expect(store.log[0].outcome).toBe('lead_added');
  });
  it('leaves items alone while Gemini still fails', () => {
    gemini.mockReturnValue({ ok: false, error: 'limit', raw: '' });
    handleRequest(req(formatted3Labels), deps);
    expect(retryUnavailable(deps, 10)).toBe(0);
    expect(store.toCheck).toHaveLength(1);
  });
  it('retries at most `limit` items per run', () => {
    gemini.mockReturnValue({ ok: false, error: 'limit', raw: '' });
    handleRequest(req(formatted3Labels), deps);
    handleRequest(req({ ...formatted3Labels, messageKey: 'm6|0', messageId: 'm6' }), deps);
    gemini.mockClear();
    gemini.mockReturnValue({ ok: true, raw: '', verdict: { verdict: 'not_lead', reason: '', leads: [] } });

    expect(retryUnavailable(deps, 1)).toBe(1);
    expect(gemini).toHaveBeenCalledTimes(1);
    expect(store.log.map(e => [e.messageKey, e.outcome])).toEqual([['m5|0', 'not_lead'], ['m6|0', 'to_check:ai_unavailable']]);
    expect(store.toCheck.map(r => r.ref)).toEqual(['m6|0']);
  });
  it('does nothing when no item is waiting', () => {
    expect(retryUnavailable(deps, 10)).toBe(0);
    expect(gemini).not.toHaveBeenCalled();
  });
});
