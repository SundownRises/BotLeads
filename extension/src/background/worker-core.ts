import type { ExtSettings, NearMiss } from '../../../shared/types';
import type { BridgeToWorker, InitData, StateReply, WorkerAck } from '../protocol';
import { postJson } from './api';
import { addNearMiss } from './near-misses';
import { due, enqueue, markFailed, markSent, type OutboxItem } from './outbox';
import { rememberSent, wasSent, type SentId } from './sent-ids';

export interface Config { appsScriptUrl: string; secret: string }
export interface LastHeartbeat { at: number /* ms */; ok: boolean; error: string | null }

/** Everything the extension keeps in chrome.storage.local, by key. */
export interface Stored {
  config: Config;
  settings: ExtSettings;
  checkpoints: Record<string, number>;
  outbox: OutboxItem[];
  nearMisses: NearMiss[];
  sentIds: SentId[];
  lastHeartbeat: LastHeartbeat;
  installedAt: number;   // epoch s
}

export interface KeyValueStore {
  get<K extends keyof Stored>(keys: K[]): Promise<Partial<Pick<Stored, K>>>;
  set(items: Partial<Stored>): Promise<void>;
}

export interface WorkerDeps {
  storage: KeyValueStore;
  fetch: typeof fetch;
  now(): number;   // epoch ms
  extensionVersion: string;
  /** Asks the WhatsApp Web tab for its state; null if there's no tab or it didn't answer. */
  askTabState(): Promise<StateReply | null>;
  sendSettingsToTab(settings: ExtSettings): Promise<void>;
}

export interface WorkerCore {
  /** Stores a page message; resolves once it is stored. get_init resolves to the init data, the rest to null. */
  handle(msg: BridgeToWorker): Promise<InitData | null>;
  /** handle, as the ack the bridge waits for: stored only once it resolved. Never rejects. */
  receive(msg: BridgeToWorker): Promise<WorkerAck>;
  ensureInstalledAt(): Promise<number>;
  /** Sends up to 10 due outbox items, oldest first. Skips if a flush is already running. */
  flush(): Promise<void>;
  /** Asks the tab for its state and posts it straight to Apps Script. Never queued. */
  heartbeat(): Promise<void>;
}

const NO_TAB = 'No WhatsApp Web tab answered, so nothing was sent';
// One flush a minute, so at most 10 Gemini calls a minute: a catch-up burst stays inside Gemini's
// per-minute free limit instead of pushing formatted leads onto the rules-only path (Ruling 70).
const FLUSH_MAX = 10;

/**
 * The service worker's logic, without chrome.*.
 * chrome.storage get and set aren't atomic, so every read-modify-write runs in ONE serial queue: two fast
 * candidates can't overwrite each other, and a candidate is stored before the checkpoint message that follows it.
 * Network calls run outside the queue. A queued step must never wait on another queued step.
 */
export function createWorkerCore(deps: WorkerDeps): WorkerCore {
  const { storage } = deps;
  let tail: Promise<unknown> = Promise.resolve();
  let flushing = false;

  function serial<T>(step: () => Promise<T>): Promise<T> {
    const result = tail.then(step);
    tail = result.catch(() => undefined);
    return result;
  }

  // Runs inside a queued step.
  async function installedAt(): Promise<number> {
    const stored = (await storage.get(['installedAt'])).installedAt;
    if (typeof stored === 'number') return stored;
    const at = Math.floor(deps.now() / 1000);
    await storage.set({ installedAt: at });
    return at;
  }

  async function heartbeat(): Promise<void> {
    const { config } = await serial(() => storage.get(['config']));
    if (!config) return;
    const reply = await deps.askTabState();
    let result: Omit<LastHeartbeat, 'at'> = { ok: false, error: NO_TAB };   // Apps Script shows Stopped after 60 minutes without one
    let settings: ExtSettings | undefined;
    if (reply !== null) {
      try {
        const res = await postJson(deps.fetch, config.appsScriptUrl, config.secret, {
          type: 'heartbeat', state: reply.state, extensionVersion: deps.extensionVersion, waJsVersion: reply.waJsVersion,
        });
        result = res.ok ? { ok: true, error: null } : { ok: false, error: res.error };
        if (res.ok) settings = res.settings;
      } catch (e) {
        result = { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    }
    const lastHeartbeat = { at: deps.now(), ...result };
    await serial(() => storage.set(settings ? { lastHeartbeat, settings } : { lastHeartbeat }));
    if (settings) await deps.sendSettingsToTab(settings);
  }

  const core: WorkerCore = {
    async handle(msg) {
      switch (msg.kind) {
        case 'candidate':
          await serial(async () => {
            const { outbox = [], sentIds = [] } = await storage.get(['outbox', 'sentIds']);
            const now = deps.now();
            await storage.set({
              outbox: enqueue(outbox, { type: 'candidate', candidate: msg.candidate }, now),
              sentIds: rememberSent(sentIds, msg.candidate.messageId, now),
            });
          });
          return null;
        case 'revoke':
          // Message ids embed phone numbers: only a revoke of a message sent as a candidate leaves the laptop.
          await serial(async () => {
            const { outbox = [], sentIds = [] } = await storage.get(['outbox', 'sentIds']);
            if (!wasSent(sentIds, msg.messageId)) return;
            await storage.set({ outbox: enqueue(outbox, { type: 'revoke', messageId: msg.messageId }, deps.now()) });
          });
          return null;
        case 'near_miss':
          await serial(async () => {
            const { nearMisses = [] } = await storage.get(['nearMisses']);
            await storage.set({ nearMisses: addNearMiss(nearMisses, msg.nearMiss, deps.now()) });
          });
          return null;
        case 'set_checkpoint':
          await serial(async () => {
            const { checkpoints = {} } = await storage.get(['checkpoints']);
            if ((checkpoints[msg.chatId] ?? -Infinity) >= msg.ts) return;   // only forward
            await storage.set({ checkpoints: { ...checkpoints, [msg.chatId]: msg.ts } });
          });
          return null;
        case 'get_init': {
          const init = await serial(async (): Promise<InitData> => {
            const at = await installedAt();
            const { settings = null, checkpoints = {} } = await storage.get(['settings', 'checkpoints']);
            return { settings, checkpoints, installedAt: at };
          });
          if (init.settings === null) void heartbeat();   // the answer carries the settings the page waits for
          return init;
        }
        default:
          return null;
      }
    },

    async receive(msg) {
      try {
        const init = await core.handle(msg);
        return init === null ? { stored: true } : { stored: true, init };
      } catch (e) {
        console.error('BotLeads: could not store a page message; the bridge sends it again', e);
        return { stored: false };
      }
    },

    ensureInstalledAt() {
      return serial(installedAt);
    },

    async flush() {
      if (flushing) return;
      flushing = true;
      try {
        const { config, outbox = [] } = await serial(() => storage.get(['config', 'outbox']));
        if (!config) return;
        for (const item of due(outbox, deps.now()).slice(0, FLUSH_MAX)) {
          const sent = await postJson(deps.fetch, config.appsScriptUrl, config.secret, item.body).then(r => r.ok === true, () => false);
          // Re-read: candidates may have been queued during the send.
          await serial(async () => {
            const { outbox: latest = [] } = await storage.get(['outbox']);
            await storage.set({ outbox: sent ? markSent(latest, item.id) : markFailed(latest, item.id, deps.now()) });
          });
        }
      } finally {
        flushing = false;
      }
    },

    heartbeat,
  };
  return core;
}

/** The repeating alarms, by name, with their period in minutes. */
export const ALARMS = { heartbeat: 15, flush: 1 } as const;

export interface AlarmApi {
  get(name: string): Promise<{ periodInMinutes?: number } | undefined>;
  create(name: string, info: { periodInMinutes: number }): Promise<void>;
}

/**
 * Creates each alarm that is missing or has another period. Run on every wake: onInstalled and onStartup miss a
 * re-enabled extension or cleared alarms, and without the flush alarm queued leads never leave. An alarm that is
 * already right is left alone, since create would restart its period.
 */
export async function ensureAlarms(alarms: AlarmApi): Promise<void> {
  for (const [name, periodInMinutes] of Object.entries(ALARMS)) {
    if ((await alarms.get(name))?.periodInMinutes !== periodInMinutes) await alarms.create(name, { periodInMinutes });
  }
}
