import { describe, it, expect, vi, afterEach } from 'vitest';
import { runPage, type PageDeps } from '../../extension/src/page/main';
import type { Processor, ProcessorDeps } from '../../extension/src/page/processor';
import type { WaJsAdapter } from '../../extension/src/page/wa-adapter';
import type { BridgeToPage, PageToBridge } from '../../extension/src/protocol';
import type { Candidate, ExtSettings, ExtState } from '../../shared/types';

// Every number and id here is invented.
const SETTINGS: ExtSettings = { dedicatedNumber: '9000000010', leadWords: ['pt'] };
const NEWER: ExtSettings = { dedicatedNumber: '9000000010', leadWords: ['pt', 'age'] };
const INIT = { kind: 'init', reqId: 'init-1', checkpoints: { 'g1@g.us': 1798002720 }, installedAt: 1798000000 } as const;

function setup() {
  const log: string[] = [];
  const posted: PageToBridge[] = [];
  let toPage: (msg: BridgeToPage) => void = () => {};
  let reconnect: () => void = () => {};
  const processor = {
    state: 'loading' as ExtState,
    restart: false as boolean,
    start: vi.fn(async (_s: ExtSettings) => { log.push('start'); }),
    updateSettings: vi.fn(async (_s: ExtSettings) => {}),
    handle: vi.fn(),
    getState(): ExtState { return processor.state; },
    needsRestart(): boolean { return processor.restart; },
  } satisfies Processor & { state: ExtState; restart: boolean };
  let processorDeps: ProcessorDeps | null = null;
  const adapter = { onReconnect: (cb: () => void) => { reconnect = cb; } } as unknown as WaJsAdapter;
  const deps = {
    adapter,
    waJsVersion: '4.8.6',
    post: (msg: PageToBridge) => { posted.push(msg); log.push(`post ${msg.kind}`); },
    listen: (cb: (msg: BridgeToPage) => void) => { toPage = cb; },
    makeProcessor: vi.fn((d: ProcessorDeps) => { processorDeps = d; return processor; }),
  } satisfies PageDeps;
  runPage(deps);
  return {
    deps, processor, posted, log,
    send: (msg: BridgeToPage) => toPage(msg),
    reconnect: () => reconnect(),
    processorDeps: () => processorDeps!,
  };
}

afterEach(() => { vi.useRealTimers(); });

describe('runPage', () => {
  it('asks for init until it arrives, then builds the processor once with the checkpoints and install time', () => {
    vi.useFakeTimers();
    const s = setup();
    expect(s.posted).toEqual([{ kind: 'get_init', reqId: 'init-1' }]);
    vi.advanceTimersByTime(10_000);
    expect(s.posted.map(m => m.kind)).toEqual(['get_init', 'get_init']);
    s.send({ ...INIT, settings: null });
    s.send({ ...INIT, settings: SETTINGS });   // a late answer to the retry
    vi.advanceTimersByTime(30_000);
    expect(s.posted).toHaveLength(2);
    expect(s.deps.makeProcessor).toHaveBeenCalledTimes(1);
    expect(s.processorDeps()).toMatchObject({ adapter: s.deps.adapter, checkpoints: INIT.checkpoints, installedAt: 1798000000 });
    expect(s.processor.start).not.toHaveBeenCalled();
  });

  it('starts at once when init carries settings', () => {
    const s = setup();
    s.send({ ...INIT, settings: SETTINGS });
    expect(s.processor.start).toHaveBeenCalledExactlyOnceWith(SETTINGS);
  });

  it('reports loading until settings arrive, starts on the first, and updates on later ones', () => {
    const s = setup();
    s.send({ kind: 'get_state', reqId: 'q1' });
    s.send({ ...INIT, settings: null });
    s.send({ kind: 'get_state', reqId: 'q2' });
    expect(s.posted.filter(m => m.kind === 'state')).toEqual([
      { kind: 'state', reqId: 'q1', state: 'loading', waJsVersion: '4.8.6' },
      { kind: 'state', reqId: 'q2', state: 'loading', waJsVersion: '4.8.6' },
    ]);
    s.send({ kind: 'settings', settings: SETTINGS });
    s.send({ kind: 'settings', settings: NEWER });
    expect(s.processor.start).toHaveBeenCalledExactlyOnceWith(SETTINGS);
    expect(s.processor.updateSettings).toHaveBeenCalledExactlyOnceWith(NEWER);
  });

  it('uses settings pushed before init, which are newer than the stored ones', () => {
    const s = setup();
    s.send({ kind: 'settings', settings: NEWER });
    s.send({ ...INIT, settings: SETTINGS });
    expect(s.processor.start).toHaveBeenCalledExactlyOnceWith(NEWER);
  });

  it('answers get_state first, then starts again while in error', () => {
    const s = setup();
    s.send({ ...INIT, settings: SETTINGS });
    s.processor.state = 'error';
    s.log.length = 0;
    s.send({ kind: 'get_state', reqId: 'q1' });
    expect(s.log).toEqual(['post state', 'start']);
    expect(s.posted.at(-1)).toEqual({ kind: 'state', reqId: 'q1', state: 'error', waJsVersion: '4.8.6' });
    s.processor.state = 'ready';
    s.send({ kind: 'get_state', reqId: 'q2' });
    expect(s.processor.start).toHaveBeenCalledTimes(2);
  });

  it('starts again every 2 minutes while the processor needs a restart (Ruling 59)', () => {
    vi.useFakeTimers();
    const s = setup();
    s.send({ ...INIT, settings: SETTINGS });
    s.processor.restart = true;   // e.g. the ready wait timed out while WhatsApp Web was still syncing
    vi.advanceTimersByTime(119_000);
    expect(s.processor.start).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(s.processor.start).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(120_000);
    expect(s.processor.start).toHaveBeenCalledTimes(3);
    s.processor.restart = false;
    vi.advanceTimersByTime(600_000);
    expect(s.processor.start).toHaveBeenCalledTimes(3);
    expect(s.processor.start).toHaveBeenLastCalledWith(SETTINGS);
  });

  it('does not restart before the settings arrive', () => {
    vi.useFakeTimers();
    const s = setup();
    s.send({ ...INIT, settings: null });
    s.processor.restart = true;
    vi.advanceTimersByTime(600_000);
    expect(s.processor.start).not.toHaveBeenCalled();
  });

  it('starts again on a reconnect, once it has started', () => {
    const s = setup();
    s.reconnect();
    s.send({ ...INIT, settings: null });
    s.reconnect();
    expect(s.processor.start).not.toHaveBeenCalled();
    s.send({ kind: 'settings', settings: SETTINGS });
    s.reconnect();
    expect(s.processor.start).toHaveBeenCalledTimes(2);
  });

  it('posts what the processor finds to the bridge', () => {
    const s = setup();
    s.send({ ...INIT, settings: SETTINGS });
    const d = s.processorDeps();
    const candidate = { messageId: 'm1' } as Candidate;
    const nearMiss = { at: '2026-12-23T05:12:00.000Z', group: 'Referrals A', text: 'call 9000000003', reason: 'phone and 1 lead word' };
    d.sendCandidate(candidate);
    d.saveCheckpoint('g1@g.us', 1798002720);
    d.sendRevoke('m1');
    d.saveNearMiss(nearMiss);
    expect(s.posted.slice(1)).toEqual([
      { kind: 'candidate', candidate },
      { kind: 'set_checkpoint', chatId: 'g1@g.us', ts: 1798002720 },
      { kind: 'revoke', messageId: 'm1' },
      { kind: 'near_miss', nearMiss },
    ]);
  });
});
