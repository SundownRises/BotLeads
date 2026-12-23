import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleRequest, type HandlerDeps } from '../../apps-script/src/handler';
import { retryUnavailable } from '../../apps-script/src/retry';
import type { FakeStore } from './fake-store';
import { candidateOf, leadVerdict, makeDeps, req, type GeminiSpy } from './helpers';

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
  describe('an item that throws (Ruling 20)', () => {
    beforeEach(() => {
      gemini.mockReturnValue({ ok: false, error: 'limit', raw: '' });
      handleRequest(req(formatted3Labels), deps);
      handleRequest(req({ ...formatted3Labels, messageKey: 'm6|0', messageId: 'm6' }), deps);
      gemini.mockReturnValue(leadVerdict({}));
    });
    const expectFirstLeftAndSecondResolved = () => {
      expect(store.log.map(e => [e.messageKey, e.outcome])).toEqual([['m5|0', 'to_check:ai_unavailable'], ['m6|0', 'lead_added']]);
      expect(store.toCheck.map(r => [r.ref, r.why])).toEqual([['m5|0', 'AI unavailable']]);
      expect(store.leads).toHaveLength(1);
    };
    it('records a Sheet error, leaves that item and retries the next', () => {
      vi.spyOn(store, 'leadsSince').mockImplementationOnce(() => { throw new Error('Sheet is busy'); });
      expect(retryUnavailable(deps, 10)).toBe(1);
      expect(store.state.lastError).toBe('Sheet is busy');
      expectFirstLeftAndSecondResolved();
    });
    it('keeps the To check row when writing the lead fails', () => {   // Fix round 1, finding 1
      vi.spyOn(store, 'appendLead').mockImplementationOnce(() => { throw new Error('Service timed out'); });
      expect(retryUnavailable(deps, 10)).toBe(1);
      expect(store.state.lastError).toBe('Service timed out');
      expectFirstLeftAndSecondResolved();
    });
    it('keeps the AI unavailable row when swapping it for a new To check row fails', () => {   // Fix round 2, Ruling 25
      gemini.mockReturnValue({ ok: true, raw: '', verdict: { verdict: 'unsure', reason: '', leads: [] } });
      vi.spyOn(store, 'replaceToCheck').mockImplementationOnce(() => { throw new Error('Service timed out'); });
      expect(retryUnavailable(deps, 10)).toBe(1);
      expect(store.state.lastError).toBe('Service timed out');
      expect(store.log.map(e => [e.messageKey, e.outcome])).toEqual([['m5|0', 'to_check:ai_unavailable'], ['m6|0', 'to_check:gemini_unsure']]);
      expect(store.toCheck.map(r => [r.ref, r.why])).toEqual([['m5|0', 'AI unavailable'], ['m6|0', 'Gemini unsure']]);
      expect(store.leads).toHaveLength(0);
    });
    it('records an unreadable candidate, leaves that item and retries the next', () => {
      store.log[0].candidateJson = '{"messageKey": "m5|0"';   // cut short
      expect(retryUnavailable(deps, 10)).toBe(1);
      expect(store.state.lastError).toMatch(/JSON/);
      expectFirstLeftAndSecondResolved();
    });
  });
  it('starts no new item once the time budget is spent, counting from its first call to now()', () => {   // Ruling 72
    gemini.mockReturnValue({ ok: false, error: 'limit', raw: '' });
    for (const id of ['m6', 'm7', 'm8']) handleRequest(req({ ...formatted3Labels, messageKey: `${id}|0`, messageId: id }), deps);
    let t = 0;
    gemini.mockClear();
    gemini.mockImplementation(() => { t += 30_000; return leadVerdict({}); });
    expect(retryUnavailable({ ...deps, now: () => new Date(t) }, 10, 60_000)).toBe(2);   // started at 0 s and 30 s; at 60 s the budget is spent
    expect(store.log.map(e => e.outcome)).toEqual(['lead_added', 'repeat_skipped', 'to_check:ai_unavailable']);
  });
  it('does nothing when no item is waiting', () => {
    expect(retryUnavailable(deps, 10)).toBe(0);
    expect(gemini).not.toHaveBeenCalled();
  });
});
