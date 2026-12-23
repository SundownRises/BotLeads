import { classify, type Classification } from '../../../shared/classify';
import type { Candidate, ExtSettings, ExtState, NearMiss } from '../../../shared/types';

export interface WaMessage {
  id: string; chatId: string; chatName: string; isGroup: boolean;
  timestamp: number;            // epoch seconds
  type: string; body: string;   // body is the caption for media
  mentionedNumbers: string[]; quotedBody: string | null; editedAt: number | null;
}

/** What a WaAdapter call rejects with when WhatsApp Web is too slow: it is still loading, not broken. */
export class TimeoutError extends Error {
  override name = 'TimeoutError';
}

/**
 * The read-only view of WhatsApp Web the processor needs. The real one wraps wa-js. A wait or call
 * that runs out of time rejects with TimeoutError; any other rejection means wa-js is broken.
 */
export interface WaAdapter {
  waitUntilReady(timeoutMs: number): Promise<void>;
  isAuthenticated(): boolean;
  getMyNumber(): string | null;
  /** WhatsApp Web's stream mode (MAIN, SYNCING, CONFLICT, ...), or null if it can't be read. */
  getStreamMode(): string | null;
  listGroups(): Promise<{ id: string; name: string }[]>;
  getMessagesAfter(chatId: string, afterTs: number, limit: number): Promise<WaMessage[]>;   // timestamp >= afterTs, oldest first
  onNewMessage(cb: (m: WaMessage) => void): void;
  onEdit(cb: (m: WaMessage) => void): void;
  onRevoke(cb: (messageId: string) => void): void;
  onLogout(cb: () => void): void;
  onStreamMode(cb: (mode: string) => void): void;
}

export interface ProcessorDeps {
  adapter: WaAdapter;
  checkpoints: Record<string, number>;   // per group: the newest message timestamp handled
  installedAt: number;                   // epoch seconds; a group without a checkpoint is read from here
  saveCheckpoint(chatId: string, ts: number): void;
  sendCandidate(c: Candidate): void;
  sendRevoke(messageId: string): void;
  saveNearMiss(n: NearMiss): void;
  nowSeconds(): number;
}

export interface Processor {
  start(settings: ExtSettings): Promise<void>;          // ready wait, account check, catch-up, then live; supersedes a run in flight
  updateSettings(s: ExtSettings): Promise<void>;        // re-checks the account; catches up if it just became valid
  handle(m: WaMessage): void;                           // a live new message
  getState(): ExtState;
  /** No run is in flight and the last one ended in error or still loading (a timeout, a stream problem): start it again. */
  needsRestart(): boolean;
}

const READY_TIMEOUT_MS = 120_000;
const PAGE_SIZE = 50;
const NEAR_MISS_TEXT_MAX = 500;
const HOLD_MAX_S = 24 * 60 * 60;
// Message types that carry typed text. For media, the adapter puts the caption in body.
const TEXT_TYPES = new Set(['chat', 'image', 'video', 'document']);
// "Waiting for this message": still decrypting. It holds its group's checkpoint (Ruling 62).
const CIPHERTEXT = 'ciphertext';
// What WhatsApp Web's stream modes mean for capture (Ruling 61). MAIN is working; SYNCING and QR change nothing.
const STREAM_PROBLEMS: Record<string, ExtState> = {
  CONFLICT: 'loading',      // another tab took the session ("Use here")
  OFFLINE: 'loading',
  PROXYBLOCK: 'loading',
  TOS_BLOCK: 'logged_out',
  SMB_TOS_BLOCK: 'logged_out',
  DEPRECATED_VERSION: 'error',
};

type LiveEvent = { kind: 'message'; m: WaMessage; isEdit: boolean } | { kind: 'revoke'; messageId: string };

/**
 * Picks the possible leads out of the dedicated number's group messages.
 * - Nothing is read or sent unless WhatsApp Web is logged in to the dedicated number.
 * - On start, and whenever the account becomes valid again, it waits for WhatsApp Web, then catches
 *   up each group from its checkpoint, oldest first. Live events that arrive meanwhile wait and
 *   are handled after, once the account is checked again.
 * - A wait or wa-js call that times out leaves it loading; any other failure is error. Either way
 *   it wants a restart (needsRestart), which the page does every 2 minutes.
 * - A stream mode problem (another tab took the session, offline, blocked) stops it in the state
 *   STREAM_PROBLEMS gives; a return to MAIN catches up again.
 * - A message still decrypting holds its group's checkpoint at its timestamp until it decrypts,
 *   for at most 24 hours, so a reload reads it again.
 * - Live events in any other non-ready state are dropped; the checkpoints don't move, so the
 *   next catch-up reads those messages.
 */
export function createProcessor(deps: ProcessorDeps): Processor {
  const { adapter } = deps;
  const checkpoints: Record<string, number> = { ...deps.checkpoints };
  const newest: Record<string, number> = {};                // per group: the newest message timestamp handled, past any hold
  const holds = new Map<string, Map<string, number>>();     // per group: still-decrypting message id -> timestamp
  let settings: ExtSettings = { dedicatedNumber: '', leadWords: [] };
  let state: ExtState = 'loading';
  let waiting: LiveEvent[] = [];   // live events held while a run is loading; kept when a newer run supersedes it
  let run = 0;                     // id of the newest run of connect()
  let running = 0;                 // id of the run in flight, or 0
  let streamStopped = false;       // stopped by a stream mode problem; a return to MAIN starts again
  let listening = false;

  function stop(s: ExtState): void {
    state = s;
    waiting = [];
  }

  // Logged-in check first: a logged-out page has no number and would otherwise read as wrong_account.
  function accountProblem(): ExtState | null {
    if (!adapter.isAuthenticated()) return 'logged_out';
    const mine = lastTenDigits(adapter.getMyNumber() ?? '');
    return mine !== '' && mine === lastTenDigits(settings.dedicatedNumber) ? null : 'wrong_account';
  }

  function listen(): void {
    if (listening) return;
    listening = true;
    adapter.onNewMessage(m => onLive({ kind: 'message', m, isEdit: false }));
    adapter.onEdit(m => onLive({ kind: 'message', m, isEdit: true }));
    adapter.onRevoke(messageId => onLive({ kind: 'revoke', messageId }));
    adapter.onLogout(() => stop('logged_out'));
    adapter.onStreamMode(onStreamMode);
  }

  function onStreamMode(mode: string): void {
    const problem = STREAM_PROBLEMS[mode];
    if (problem !== undefined) {
      streamStopped = true;
      run++;   // a run in flight stops at its next step
      stop(problem);
    } else if (mode === 'MAIN' && streamStopped) {
      void connect();
    }
  }

  function onLive(ev: LiveEvent): void {
    if (state === 'ready') apply(ev);
    else if (state === 'loading') waiting.push(ev);
  }

  function apply(ev: LiveEvent): void {
    if (ev.kind === 'revoke') deps.sendRevoke(ev.messageId);
    else processMessage(ev.m, ev.isEdit);
  }

  function processMessage(m: WaMessage, isEditEvent: boolean): void {
    if (!m.isGroup) return;
    if (m.type === CIPHERTEXT) hold(m);
    else holds.get(m.chatId)?.delete(m.id);   // it decrypted, if it was held
    if (TEXT_TYPES.has(m.type) && m.body.trim() !== '') {
      const c = classify({ body: m.body, quotedBody: m.quotedBody, mentionedNumbers: m.mentionedNumbers, leadWords: settings.leadWords });
      if (c.kind === 'candidate') deps.sendCandidate(toCandidate(m, c, isEditEvent || m.editedAt !== null));
      else if (c.kind === 'near_miss' && c.nearMissReason !== null) {
        deps.saveNearMiss({ at: postedAt(m), group: m.chatName, text: c.text.slice(0, NEAR_MISS_TEXT_MAX), reason: c.nearMissReason });
      }
    }
    advanceCheckpoint(m.chatId, m.timestamp);
  }

  // A message posted less than 24 hours ago that is still decrypting.
  function hold(m: WaMessage): void {
    if (deps.nowSeconds() - m.timestamp >= HOLD_MAX_S) return;
    const group = holds.get(m.chatId) ?? new Map<string, number>();
    holds.set(m.chatId, group.set(m.id, m.timestamp));
  }

  // The oldest hold in the group, once holds over 24 hours old are dropped; Infinity if none.
  function heldAt(chatId: string): number {
    const group = holds.get(chatId);
    if (group === undefined) return Infinity;
    for (const [id, ts] of group) if (deps.nowSeconds() - ts >= HOLD_MAX_S) group.delete(id);
    return Math.min(Infinity, ...group.values());
  }

  // The checkpoint follows the newest message handled, but stops at the oldest hold. It only moves
  // forward, so an old message, an edit or a late hold never rewinds it.
  function advanceCheckpoint(chatId: string, ts: number): void {
    newest[chatId] = Math.max(newest[chatId] ?? ts, ts);
    const target = Math.min(newest[chatId], heldAt(chatId));
    const old = checkpoints[chatId];
    if (old !== undefined && target <= old) return;
    checkpoints[chatId] = target;
    deps.saveCheckpoint(chatId, target);
  }

  // Stops with logged_out or wrong_account unless WhatsApp Web is logged in to the dedicated number.
  function accountOk(): boolean {
    const problem = accountProblem();
    if (problem !== null) stop(problem);
    return problem === null;
  }

  // Stops with the stream mode's problem state, if it has one.
  function streamOk(): boolean {
    const problem = STREAM_PROBLEMS[adapter.getStreamMode() ?? ''];
    streamStopped = problem !== undefined;
    if (problem !== undefined) stop(problem);
    return problem === undefined;
  }

  // One run: wait for WhatsApp Web, check the stream mode and the account, catch up, check the
  // account again (the settings may have changed meanwhile), then go live. A newer run supersedes this one.
  async function connect(): Promise<void> {
    const id = ++run;
    running = id;
    state = 'loading';
    const current = (): boolean => id === run && state === 'loading';   // false after a logout, a stream problem or a newer run
    const handled = new Set<string>();   // pages overlap, and live events may repeat what catch-up read
    try {
      await adapter.waitUntilReady(READY_TIMEOUT_MS);
      if (!current()) return;
      listen();
      if (!streamOk() || !accountOk()) return;
      await catchUp(current, handled);
    } catch (e) {
      // Checkpoints saved so far stay. A timeout means WhatsApp Web is slow, not broken (Ruling 59).
      const timedOut = e instanceof TimeoutError;
      console.error(`[BotLeads] catch-up stopped${timedOut ? ' (still loading)' : ''}; it starts again within 2 minutes`, e);
      if (current()) stop(timedOut ? 'loading' : 'error');
      return;
    } finally {
      if (running === id) running = 0;
    }
    if (!current() || !accountOk()) return;

    state = 'ready';
    for (const ev of waiting.splice(0)) {
      if (ev.kind === 'message' && !firstTime(handled, ev.m)) continue;
      apply(ev);
    }
  }

  // Reads each group from its checkpoint, or from the install time if it has none, oldest first.
  // A message whose own chat name is only the chat id takes the group list's name.
  async function catchUp(current: () => boolean, handled: Set<string>): Promise<void> {
    for (const group of await adapter.listGroups()) {
      if (!current()) return;
      let afterTs = checkpoints[group.id] ?? deps.installedAt;
      for (;;) {
        const page = await adapter.getMessagesAfter(group.id, afterTs, PAGE_SIZE);
        if (!current()) return;
        for (const m of page) {
          const named = m.chatName === '' || m.chatName === m.chatId ? { ...m, chatName: group.name } : m;
          if (firstTime(handled, named)) processMessage(named, false);
        }
        if (page.length < PAGE_SIZE) break;
        // Pages include afterTs. A full page all in one second would repeat forever, so step past it.
        const newest = Math.max(...page.map(m => m.timestamp));
        afterTs = newest > afterTs ? newest : afterTs + 1;
      }
    }
  }

  return {
    async start(s) {
      settings = s;
      await connect();
    },

    async updateSettings(s) {
      settings = s;
      // While loading, the run in flight (or the next restart) checks the account again before going ready.
      // An error waits for the next start.
      if (state === 'loading' || state === 'error') return;
      const problem = accountProblem();
      if (problem !== null) stop(problem);
      else if (state !== 'ready') await connect();   // just became valid
    },

    handle(m) {
      onLive({ kind: 'message', m, isEdit: false });
    },

    getState() {
      return state;
    },

    needsRestart() {
      return running === 0 && (state === 'loading' || state === 'error');
    },
  };
}

function toCandidate(m: WaMessage, c: Classification, isEdit: boolean): Candidate {
  return {
    messageKey: messageKey(m), messageId: m.id, group: m.chatName, postedAt: postedAt(m),
    text: c.text, quotedText: c.quotedText, phones: c.phones, labelsFound: c.labelsFound, ruleFields: c.ruleFields,
    isEdit,
  };
}

// True the first time a message key is seen in this set, and records it. A still-decrypting
// message isn't recorded, so its decrypted copy, which has the same key, is still handled.
function firstTime(handled: Set<string>, m: WaMessage): boolean {
  if (m.type === CIPHERTEXT) return true;
  const key = messageKey(m);
  if (handled.has(key)) return false;
  handled.add(key);
  return true;
}

function messageKey(m: WaMessage): string {
  return `${m.id}|${m.editedAt ?? 0}`;
}

function postedAt(m: WaMessage): string {
  return new Date(m.timestamp * 1000).toISOString();
}

function lastTenDigits(s: string): string {
  return s.replace(/\D/g, '').slice(-10);
}
