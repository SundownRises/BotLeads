import { describe, it, expect, vi } from 'vitest';
import { createWorkerCore, ensureAlarms, type KeyValueStore, type Stored, type WorkerDeps } from '../../extension/src/background/worker-core';
import type { StateReply } from '../../extension/src/protocol';
import type { Candidate, ExtResponse, ExtSettings } from '../../shared/types';

// Every number, id, URL and secret here is invented.
const NOW = 1798003000_000;   // 2026-12-23T05:16:40Z, in ms
const CONFIG = { appsScriptUrl: 'https://script.example/exec', secret: 'fake-secret' };
const SETTINGS: ExtSettings = { dedicatedNumber: '9000000010', leadWords: ['pt'] };

/** Like chrome.storage.local: async (a macrotask between get and set) and copies values in and out. */
class MemoryStore implements KeyValueStore {
  data: Partial<Stored> = {};
  writes: (keyof Stored)[][] = [];
  async get<K extends keyof Stored>(keys: K[]): Promise<Partial<Pick<Stored, K>>> {
    await new Promise(r => setTimeout(r, 0));
    const out: Partial<Pick<Stored, K>> = {};
    for (const k of keys) if (this.data[k] !== undefined) out[k] = structuredClone(this.data[k]);
    return out;
  }
  async set(items: Partial<Stored>): Promise<void> {
    await new Promise(r => setTimeout(r, 0));
    this.writes.push(Object.keys(items) as (keyof Stored)[]);
    Object.assign(this.data, structuredClone(items));
  }
}

const cand = (messageId: string): Candidate => ({
  messageKey: `${messageId}|0`, messageId, group: 'Referrals A', postedAt: '2026-12-23T05:12:00.000Z',
  text: 'Patient Name: Asha Rao\nPatient Contact: 9000000001', quotedText: null, phones: ['9000000001'],
  labelsFound: ['patient_name', 'patient_contact'], ruleFields: { patientName: 'Asha Rao', age: null, phone: '9000000001', remarks: null },
  isEdit: false,
});
const answer = (body: ExtResponse) => new Response(JSON.stringify(body));

function setup(data: Partial<Stored> = {}) {
  const storage = new MemoryStore();
  storage.data = structuredClone(data);
  let now = NOW;
  const deps = {
    storage,
    fetch: vi.fn<typeof fetch>(async () => answer({ ok: true })),
    now: () => now,
    extensionVersion: '1.0.0',
    askTabState: vi.fn(async (): Promise<StateReply | null> => ({ state: 'ready', waJsVersion: '4.8.6' })),
    sendSettingsToTab: vi.fn(async (_s: ExtSettings) => {}),
  } satisfies WorkerDeps;
  const core = createWorkerCore(deps);
  return { storage, deps, core, advance: (ms: number) => { now += ms; } };
}
const sentBody = (deps: { fetch: { mock: { calls: Parameters<typeof fetch>[] } } }, i: number) =>
  JSON.parse(String(deps.fetch.mock.calls[i][1]?.body));

describe('page messages', () => {
  it('queues a candidate and remembers its message id', async () => {
    const { storage, core } = setup();
    await core.handle({ kind: 'candidate', candidate: cand('m1') });
    expect(storage.data.outbox).toEqual([{ id: 'm1|0', body: { type: 'candidate', candidate: cand('m1') }, attempts: 0, nextAttemptAt: NOW }]);
    expect(storage.data.sentIds).toEqual([{ messageId: 'm1', at: NOW }]);
  });

  it('forwards a revoke only for a message sent as a candidate', async () => {
    const { storage, core } = setup();
    await core.handle({ kind: 'candidate', candidate: cand('m1') });
    await core.handle({ kind: 'revoke', messageId: 'chat-not-sent' });
    await core.handle({ kind: 'revoke', messageId: 'm1' });
    expect(storage.data.outbox?.map(i => i.body)).toEqual([
      { type: 'candidate', candidate: cand('m1') },
      { type: 'revoke', messageId: 'm1' },
    ]);
  });

  it('keeps near misses and only moves a checkpoint forward', async () => {
    const { storage, core } = setup();
    const nearMiss = { at: '2026-12-23T05:12:00.000Z', group: 'Referrals A', text: 'call 9000000003', reason: 'phone and 1 lead word' };
    await core.handle({ kind: 'near_miss', nearMiss });
    await core.handle({ kind: 'set_checkpoint', chatId: 'g1@g.us', ts: 1798002720 });
    await core.handle({ kind: 'set_checkpoint', chatId: 'g1@g.us', ts: 1798002000 });
    expect(storage.data.nearMisses).toEqual([nearMiss]);
    expect(storage.data.checkpoints).toEqual({ 'g1@g.us': 1798002720 });
  });

  it('loses no update when messages arrive together, and stores a candidate before the checkpoint after it', async () => {
    const { storage, core } = setup();
    const all: Promise<unknown>[] = [];
    for (let i = 1; i <= 5; i++) {
      all.push(core.handle({ kind: 'candidate', candidate: cand(`m${i}`) }));
      all.push(core.handle({ kind: 'set_checkpoint', chatId: `g${i}@g.us`, ts: 1798002700 + i }));
    }
    await Promise.all(all);
    expect(storage.data.outbox?.map(i => i.id)).toEqual(['m1|0', 'm2|0', 'm3|0', 'm4|0', 'm5|0']);
    expect(storage.data.sentIds?.map(s => s.messageId)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);
    expect(Object.keys(storage.data.checkpoints ?? {})).toHaveLength(5);
    expect(storage.writes.slice(0, 2)).toEqual([['outbox', 'sentIds'], ['checkpoints']]);
  });

  it('get_init returns the settings, checkpoints and install time, which is set once', async () => {
    const { storage, core, advance } = setup({ settings: SETTINGS, checkpoints: { 'g1@g.us': 1798002720 } });
    const first = core.handle({ kind: 'get_init', reqId: 'r1' });
    const second = core.handle({ kind: 'get_init', reqId: 'r2' });
    expect(await first).toEqual({ settings: SETTINGS, checkpoints: { 'g1@g.us': 1798002720 }, installedAt: 1798003000 });
    expect(await second).toMatchObject({ installedAt: 1798003000 });
    advance(3_600_000);
    expect(await core.ensureInstalledAt()).toBe(1798003000);
    expect(storage.data.installedAt).toBe(1798003000);
  });

  it('get_init before any settings sends a heartbeat at once, so the page gets them', async () => {
    const { storage, deps, core } = setup({ config: CONFIG });
    deps.fetch.mockResolvedValue(answer({ ok: true, settings: SETTINGS }));
    expect(await core.handle({ kind: 'get_init', reqId: 'r1' })).toEqual({ settings: null, checkpoints: {}, installedAt: 1798003000 });
    await vi.waitFor(() => expect(deps.sendSettingsToTab).toHaveBeenCalledWith(SETTINGS));
    expect(storage.data).toMatchObject({ settings: SETTINGS, lastHeartbeat: { at: NOW, ok: true, error: null } });

    const withSettings = setup({ config: CONFIG, settings: SETTINGS });
    await withSettings.core.handle({ kind: 'get_init', reqId: 'r1' });
    expect(withSettings.deps.askTabState).not.toHaveBeenCalled();
  });
});

describe('flush', () => {
  it('removes an item only on {ok:true}; any other answer or a throw keeps it, backed off', async () => {
    const { storage, deps, core } = setup({ config: CONFIG });
    for (const id of ['m1', 'm2', 'm3', 'm4', 'm5']) await core.handle({ kind: 'candidate', candidate: cand(id) });
    deps.fetch
      .mockResolvedValueOnce(answer({ ok: true }))
      .mockResolvedValueOnce(answer({ ok: false, error: 'server_error' }))
      .mockResolvedValueOnce(answer({ ok: false, error: 'bad_secret' }))
      .mockResolvedValueOnce(answer({ ok: false, error: 'bad_request' }))
      .mockRejectedValueOnce(new TypeError('offline'));
    await core.flush();
    expect(deps.fetch).toHaveBeenCalledTimes(5);
    expect(sentBody(deps, 0)).toEqual({ secret: 'fake-secret', type: 'candidate', candidate: cand('m1') });
    expect(deps.fetch.mock.calls[0][0]).toBe(CONFIG.appsScriptUrl);
    expect(storage.data.outbox?.map(i => [i.id, i.attempts, i.nextAttemptAt])).toEqual([
      ['m2|0', 1, NOW + 60_000], ['m3|0', 1, NOW + 60_000], ['m4|0', 1, NOW + 60_000], ['m5|0', 1, NOW + 60_000],
    ]);
  });

  it('sends at most 10 items per run, oldest first; the rest go on the next run (Ruling 70)', async () => {
    const { storage, deps, core } = setup({ config: CONFIG });
    const ids = Array.from({ length: 12 }, (_, i) => `m${i + 1}`);
    for (const id of ids) await core.handle({ kind: 'candidate', candidate: cand(id) });
    await core.flush();
    expect(deps.fetch).toHaveBeenCalledTimes(10);
    expect(storage.data.outbox?.map(i => i.id)).toEqual(['m11|0', 'm12|0']);
    await core.flush();
    expect(deps.fetch).toHaveBeenCalledTimes(12);
    expect(storage.data.outbox).toEqual([]);
  });

  it('sends only due items', async () => {
    const { deps, core, advance } = setup({ config: CONFIG });
    await core.handle({ kind: 'candidate', candidate: cand('m1') });
    deps.fetch.mockRejectedValueOnce(new TypeError('offline'));
    await core.flush();
    await core.flush();   // backed off for a minute
    expect(deps.fetch).toHaveBeenCalledTimes(1);
    advance(60_000);
    await core.flush();
    expect(deps.fetch).toHaveBeenCalledTimes(2);
  });

  it('re-reads the outbox after a send, so a candidate queued meanwhile is kept', async () => {
    const { storage, deps, core } = setup({ config: CONFIG });
    await core.handle({ kind: 'candidate', candidate: cand('m1') });
    let release!: (r: Response) => void;
    deps.fetch.mockReturnValueOnce(new Promise<Response>(r => { release = r; }));
    const flushing = core.flush();
    await vi.waitFor(() => expect(deps.fetch).toHaveBeenCalledTimes(1));
    await core.handle({ kind: 'candidate', candidate: cand('m2') });
    release(answer({ ok: true }));
    await flushing;
    expect(storage.data.outbox?.map(i => i.id)).toEqual(['m2|0']);
  });

  it('skips while a flush is already running', async () => {
    const { deps, core } = setup({ config: CONFIG });
    await core.handle({ kind: 'candidate', candidate: cand('m1') });
    let release!: (r: Response) => void;
    deps.fetch.mockReturnValueOnce(new Promise<Response>(r => { release = r; }));
    const first = core.flush();
    await vi.waitFor(() => expect(deps.fetch).toHaveBeenCalledTimes(1));
    await core.flush();
    expect(deps.fetch).toHaveBeenCalledTimes(1);
    release(answer({ ok: true }));
    await first;
  });

  it('does nothing without a config', async () => {
    const { storage, deps, core } = setup();
    await core.handle({ kind: 'candidate', candidate: cand('m1') });
    await core.flush();
    await core.heartbeat();
    expect(deps.fetch).not.toHaveBeenCalled();
    expect(deps.askTabState).not.toHaveBeenCalled();
    expect(storage.data.outbox).toHaveLength(1);
    expect(storage.data.lastHeartbeat).toBeUndefined();
  });
});

describe('heartbeat', () => {
  it('posts the tab state directly, stores and pushes the returned settings, and records the result', async () => {
    const { storage, deps, core } = setup({ config: CONFIG });
    deps.askTabState.mockResolvedValue({ state: 'logged_out', waJsVersion: '4.8.6' });
    deps.fetch.mockResolvedValue(answer({ ok: true, settings: SETTINGS }));
    await core.heartbeat();
    expect(sentBody(deps, 0)).toEqual({ secret: 'fake-secret', type: 'heartbeat', state: 'logged_out', extensionVersion: '1.0.0', waJsVersion: '4.8.6' });
    expect(storage.data.settings).toEqual(SETTINGS);
    expect(deps.sendSettingsToTab).toHaveBeenCalledWith(SETTINGS);
    expect(storage.data.lastHeartbeat).toEqual({ at: NOW, ok: true, error: null });
    expect(storage.data.outbox).toBeUndefined();   // never queued
  });

  it('is never queued, even when it fails', async () => {
    const { storage, deps, core } = setup({ config: CONFIG });
    deps.fetch.mockResolvedValueOnce(answer({ ok: false, error: 'bad_secret' }));
    await core.heartbeat();
    expect(storage.data.lastHeartbeat).toEqual({ at: NOW, ok: false, error: 'bad_secret' });
    deps.fetch.mockRejectedValueOnce(new TypeError('offline'));
    await core.heartbeat();
    expect(storage.data.lastHeartbeat).toEqual({ at: NOW, ok: false, error: 'offline' });
    await core.flush();
    expect(deps.fetch).toHaveBeenCalledTimes(2);   // the flush found nothing to resend
    expect(storage.data.outbox).toBeUndefined();
  });

  it('sends nothing when no WhatsApp Web tab answers', async () => {
    const { storage, deps, core } = setup({ config: CONFIG });
    deps.askTabState.mockResolvedValue(null);
    await core.heartbeat();
    expect(deps.fetch).not.toHaveBeenCalled();
    expect(storage.data.lastHeartbeat).toMatchObject({ at: NOW, ok: false, error: expect.stringMatching(/no WhatsApp Web tab/i) });
  });
});

describe('receive (the ack the bridge waits for)', () => {
  it('acks stored once the message is stored, with the init data for get_init', async () => {
    const { storage, core } = setup({ settings: SETTINGS });
    expect(await core.receive({ kind: 'candidate', candidate: cand('m1') })).toEqual({ stored: true });
    expect(storage.data.outbox).toHaveLength(1);
    expect(await core.receive({ kind: 'get_init', reqId: 'r1' }))
      .toEqual({ stored: true, init: { settings: SETTINGS, checkpoints: {}, installedAt: 1798003000 } });
  });

  it('acks not stored when storing fails, and the queue carries on', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { storage, core } = setup();
    vi.spyOn(storage, 'set').mockRejectedValueOnce(new Error('storage unavailable'));
    expect(await core.receive({ kind: 'candidate', candidate: cand('m1') })).toEqual({ stored: false });
    expect(await core.receive({ kind: 'candidate', candidate: cand('m1') })).toEqual({ stored: true });   // the bridge's retry
    expect(storage.data.outbox?.map(i => i.id)).toEqual(['m1|0']);
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});

describe('ensureAlarms', () => {
  it('creates only a missing or changed alarm, so a wake does not reset the schedule', async () => {
    const alarms = new Map<string, { periodInMinutes?: number }>([['heartbeat', { periodInMinutes: 15 }]]);
    const api = {
      get: vi.fn(async (name: string) => alarms.get(name)),
      create: vi.fn(async (name: string, info: { periodInMinutes: number }) => { alarms.set(name, info); }),
    };
    await ensureAlarms(api);
    expect(api.create).toHaveBeenCalledExactlyOnceWith('flush', { periodInMinutes: 1 });
    await ensureAlarms(api);   // the next wake
    expect(api.create).toHaveBeenCalledTimes(1);
    alarms.set('heartbeat', { periodInMinutes: 30 });   // an older build's period
    await ensureAlarms(api);
    expect(api.create).toHaveBeenLastCalledWith('heartbeat', { periodInMinutes: 15 });
    expect(api.create).toHaveBeenCalledTimes(2);
  });
});
