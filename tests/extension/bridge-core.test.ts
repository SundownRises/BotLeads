import { describe, it, expect, vi, afterEach } from 'vitest';
import { createBridge } from '../../extension/src/content/bridge-core';
import type { BridgeToPage, BridgeToWorker, InitData, PageToBridge } from '../../extension/src/protocol';
import type { Candidate } from '../../shared/types';

// Every number and id here is invented.
const candidate: PageToBridge = { kind: 'candidate', candidate: { messageKey: 'm1|0', messageId: 'm1' } as Candidate };
const checkpoint: PageToBridge = { kind: 'set_checkpoint', chatId: 'g1@g.us', ts: 1798002720 };
const INIT: InitData = { settings: null, checkpoints: { 'g1@g.us': 1798002720 }, installedAt: 1798000000 };

function setup(send: (msg: BridgeToWorker) => Promise<unknown>) {
  const posted: BridgeToPage[] = [];
  const waits: number[] = [];
  let ids = 0;
  const sendToWorker = vi.fn(send);
  const bridge = createBridge({
    sendToWorker,
    postToPage: msg => { posted.push(msg); },
    wait: ms => { waits.push(ms); return new Promise<void>(r => setTimeout(r, ms)); },
    newId: () => `s${++ids}`,
  });
  const sent = () => sendToWorker.mock.calls.map(([m]) => (m.kind === 'set_checkpoint' ? `checkpoint ${m.ts}` : m.kind));
  return { bridge, posted, waits, sendToWorker, sent };
}

afterEach(() => { vi.useRealTimers(); });

describe('forwarding page messages', () => {
  it('sends one at a time, in order, and posts init from the ack', async () => {
    vi.useFakeTimers();
    const acks: ((ack: unknown) => void)[] = [];
    const s = setup(() => new Promise(r => { acks.push(r); }));
    s.bridge.fromPage({ kind: 'get_init', reqId: 'init-1' });
    s.bridge.fromPage(candidate);
    s.bridge.fromPage({ kind: 'bogus' } as unknown as PageToBridge);   // not a page message kind: dropped
    await vi.advanceTimersByTimeAsync(0);
    expect(s.sent()).toEqual(['get_init']);   // the candidate waits for the init ack

    acks[0]({ stored: true, init: INIT });
    await vi.advanceTimersByTimeAsync(0);
    expect(s.posted).toEqual([{ kind: 'init', reqId: 'init-1', ...INIT }]);
    expect(s.sendToWorker.mock.calls[1][0]).toEqual(candidate);
    acks[1]({ stored: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.sent()).toEqual(['get_init', 'candidate']);
  });

  it('holds back the next checkpoint until a failed or rejected candidate is stored', async () => {
    vi.useFakeTimers();
    const answers: (() => Promise<unknown>)[] = [
      () => Promise.reject(new Error('The message port closed before a response was received.')),   // worker restarted
      async () => ({ stored: false }),   // the worker could not store it
      async () => undefined,             // nothing answered
      async () => ({ stored: true }),
      async () => ({ stored: true }),
    ];
    const s = setup(() => answers.shift()!());
    s.bridge.fromPage(candidate);
    s.bridge.fromPage(checkpoint);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.sent()).toEqual(['candidate']);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(s.sent()).toEqual(['candidate', 'candidate']);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(s.sent()).toEqual(['candidate', 'candidate', 'candidate']);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(s.sent()).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.sent()).toEqual(['candidate', 'candidate', 'candidate', 'candidate', 'checkpoint 1798002720']);
    expect(s.waits).toEqual([1_000, 2_000, 5_000]);
  });

  it('keeps the order across retries, backing off 1, 2, 5, 10, then 30 seconds', async () => {
    vi.useFakeTimers();
    let failures = 7;
    const s = setup(async () => (failures-- > 0 ? { stored: false } : { stored: true }));
    s.bridge.fromPage(candidate);
    s.bridge.fromPage({ kind: 'revoke', messageId: 'm1' });
    s.bridge.fromPage(checkpoint);
    await vi.advanceTimersByTimeAsync(200_000);
    expect(s.waits).toEqual([1_000, 2_000, 5_000, 10_000, 30_000, 30_000, 30_000]);
    expect(s.sent()).toEqual([...Array(8).fill('candidate'), 'revoke', 'checkpoint 1798002720']);
  });
});

describe('askState', () => {
  it('answers with the page reply, even while page messages are stuck', async () => {
    const s = setup(() => new Promise(() => {}));   // the worker never answers
    s.bridge.fromPage(candidate);
    const answered = s.bridge.askState();
    expect(s.posted).toEqual([{ kind: 'get_state', reqId: 's1' }]);
    s.bridge.fromPage({ kind: 'state', reqId: 's1', state: 'ready', waJsVersion: '4.8.6' });
    await expect(answered).resolves.toEqual({ state: 'ready', waJsVersion: '4.8.6' });
    expect(s.sent()).toEqual(['candidate']);   // a state reply is never forwarded
  });

  it('answers null when the page is silent for 10 seconds, and ignores a late reply', async () => {
    vi.useFakeTimers();
    const s = setup(async () => ({ stored: true }));
    let result: unknown = 'pending';
    void s.bridge.askState().then(r => { result = r; });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(result).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toBeNull();
    expect(() => s.bridge.fromPage({ kind: 'state', reqId: 's1', state: 'ready', waJsVersion: '4.8.6' })).not.toThrow();
    expect(result).toBeNull();
  });
});
