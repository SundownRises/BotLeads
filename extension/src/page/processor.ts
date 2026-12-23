import { classify, type Classification } from '../../../shared/classify';
import type { Candidate, ExtSettings, ExtState, NearMiss } from '../../../shared/types';

export interface WaMessage {
  id: string; chatId: string; chatName: string; isGroup: boolean;
  timestamp: number;            // epoch seconds
  type: string; body: string;   // body is the caption for media
  mentionedNumbers: string[]; quotedBody: string | null; editedAt: number | null;
}

/** The read-only view of WhatsApp Web the processor needs. The real one wraps wa-js. */
export interface WaAdapter {
  waitUntilReady(timeoutMs: number): Promise<void>;
  isAuthenticated(): boolean;
  getMyNumber(): string | null;
  listGroups(): Promise<{ id: string; name: string }[]>;
  getMessagesAfter(chatId: string, afterTs: number, limit: number): Promise<WaMessage[]>;   // timestamp >= afterTs, oldest first
  onNewMessage(cb: (m: WaMessage) => void): void;
  onEdit(cb: (m: WaMessage) => void): void;
  onRevoke(cb: (messageId: string) => void): void;
  onLogout(cb: () => void): void;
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
}

const READY_TIMEOUT_MS = 120_000;
const PAGE_SIZE = 50;
const NEAR_MISS_TEXT_MAX = 500;
// Message types that carry typed text. For media, the adapter puts the caption in body.
const TEXT_TYPES = new Set(['chat', 'image', 'video', 'document']);

type LiveEvent = { kind: 'message'; m: WaMessage; isEdit: boolean } | { kind: 'revoke'; messageId: string };

/**
 * Picks the possible leads out of the dedicated number's group messages.
 * - Nothing is read or sent unless WhatsApp Web is logged in to the dedicated number.
 * - On start, and whenever the account becomes valid again, it waits for WhatsApp Web, then catches
 *   up each group from its checkpoint, oldest first. Live events that arrive meanwhile wait and
 *   are handled after, once the account is checked again.
 * - Live events in any other non-ready state are dropped; the checkpoints don't move, so the
 *   next catch-up reads those messages.
 */
export function createProcessor(deps: ProcessorDeps): Processor {
  const { adapter } = deps;
  const checkpoints: Record<string, number> = { ...deps.checkpoints };
  let settings: ExtSettings = { dedicatedNumber: '', leadWords: [] };
  let state: ExtState = 'loading';
  let waiting: LiveEvent[] = [];   // live events held while a run is loading; kept when a newer run supersedes it
  let run = 0;                     // id of the newest run of connect()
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
    if (TEXT_TYPES.has(m.type) && m.body.trim() !== '') {
      const c = classify({ body: m.body, quotedBody: m.quotedBody, mentionedNumbers: m.mentionedNumbers, leadWords: settings.leadWords });
      if (c.kind === 'candidate') deps.sendCandidate(toCandidate(m, c, isEditEvent || m.editedAt !== null));
      else if (c.kind === 'near_miss' && c.nearMissReason !== null) {
        deps.saveNearMiss({ at: postedAt(m), group: m.chatName, text: c.text.slice(0, NEAR_MISS_TEXT_MAX), reason: c.nearMissReason });
      }
    }
    advanceCheckpoint(m.chatId, m.timestamp);
  }

  // Checkpoints only move forward, so an old message or an edit never rewinds one.
  function advanceCheckpoint(chatId: string, ts: number): void {
    const old = checkpoints[chatId];
    if (old !== undefined && ts <= old) return;
    checkpoints[chatId] = ts;
    deps.saveCheckpoint(chatId, ts);
  }

  // Stops with logged_out or wrong_account unless WhatsApp Web is logged in to the dedicated number.
  function accountOk(): boolean {
    const problem = accountProblem();
    if (problem !== null) stop(problem);
    return problem === null;
  }

  // One run: wait for WhatsApp Web, check the account, catch up, check the account again (the
  // settings may have changed meanwhile), then go live. A newer run supersedes this one.
  async function connect(): Promise<void> {
    const id = ++run;
    state = 'loading';
    const current = (): boolean => id === run && state === 'loading';   // false after a logout or a newer run
    const handled = new Set<string>();   // pages overlap, and live events may repeat what catch-up read
    try {
      await adapter.waitUntilReady(READY_TIMEOUT_MS);
      if (!current()) return;
      listen();
      if (!accountOk()) return;
      await catchUp(current, handled);
    } catch {
      if (current()) stop('error');   // checkpoints saved so far stay
      return;
    }
    if (!current() || !accountOk()) return;

    state = 'ready';
    for (const ev of waiting.splice(0)) {
      if (ev.kind === 'message' && !firstTime(handled, ev.m)) continue;
      apply(ev);
    }
  }

  // Reads each group from its checkpoint, or from the install time if it has none, oldest first.
  async function catchUp(current: () => boolean, handled: Set<string>): Promise<void> {
    for (const group of await adapter.listGroups()) {
      if (!current()) return;
      let afterTs = checkpoints[group.id] ?? deps.installedAt;
      for (;;) {
        const page = await adapter.getMessagesAfter(group.id, afterTs, PAGE_SIZE);
        if (!current()) return;
        for (const m of page) if (firstTime(handled, m)) processMessage(m, false);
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
      // While loading, the run in flight checks the account again before going ready. An error waits for the next start.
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
  };
}

function toCandidate(m: WaMessage, c: Classification, isEdit: boolean): Candidate {
  return {
    messageKey: messageKey(m), messageId: m.id, group: m.chatName, postedAt: postedAt(m),
    text: c.text, quotedText: c.quotedText, phones: c.phones, labelsFound: c.labelsFound, ruleFields: c.ruleFields,
    isEdit,
  };
}

// True the first time a message key is seen in this set, and records it.
function firstTime(handled: Set<string>, m: WaMessage): boolean {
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
