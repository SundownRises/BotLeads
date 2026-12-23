/*
 * The read-only WaAdapter over wa-js (@wppconnect/wa-js 4.8.6, pinned).
 *
 * What Step 1 found in the 4.8.6 type definitions and bundle, where it differs from the plan's names:
 * - Loader: `WPP.webpack` is now `WPP.loader` (onReady / onFullReady / onLoggedIn), with the flags `WPP.isReady` and
 *   `WPP.isFullReady`. The on* helpers only subscribe to a future event, so the flag is checked instead.
 *   `loader.full_ready` waits for `conn.main_ready`, which fires when the stream mode is MAIN or QR, so a logged-out
 *   (QR) page reaches it too.
 * - `WPP.conn.getMe` doesn't exist. `WPP.conn.getMyUserId(): Wid | undefined` is the phone-number id
 *   (`<digits>@c.us`; the LID is `getMyUserLid`). `isAuthenticated(): boolean` throws when wa-js can't find
 *   WhatsApp's login module. `getStreamData(): { mode }` gives QR / MAIN / SYNCING / OFFLINE / CONFLICT / ...
 * - `WPP.chat.list({ onlyGroups: true })` returns ChatModel[] (ChatStore filtered by id.isGroup()). Without
 *   `ignoreGroupMetadata: true` it also awaits a GroupMetadataStore.find per group; the name is on the chat anyway.
 * - `WPP.chat.getMessages(chatId, { count, direction: 'before' | 'after', id? })`. It is typed RawMessage[], but it
 *   returns MsgModel instances. Without `id` it anchors at the chat's newest received message and includes it; with
 *   `id` the anchor is left out. It loads through msgFindQuery / msgFindByDirection, which reads the store and
 *   doesn't open the chat, so it sends no read receipts. The order within a page isn't documented, so this sorts.
 * - Events: `chat.new_message` (MsgModel, new messages only); the edit event is `chat.msg_edited` with
 *   `{ chat, id, msg }`, fired on MsgStore `change:latestEditMsgKey`; the revoke event is `chat.msg_revoke` with
 *   `{ author?, from, id, refId, to, type }`, where refId is the revoked message's key; `conn.logout`.
 *   `conn.main_ready` fires once per page load, also on the QR screen, so reconnects use `conn.authenticated`
 *   (logged in after the QR code or a logout, without a reload) and `conn.online` (true when the network is back).
 * - Fields: `t` is epoch seconds; `type`; `body` is the text of a `chat` message, but for media WhatsApp keeps
 *   the thumbnail (base64) there and the text in `caption`; `mentionedJidList: Wid[]` (`.user` is the digits);
 *   `quotedMsg` holds the quoted message's props (type, body, caption); the group name is `msg.chat.name`
 *   (or `formattedTitle`, or `groupMetadata.subject`).
 * - Type names (MSG_TYPE): typed text is `chat`; captioned media is `image`, `video`, `document`.
 * - editedAt: an edited message carries `latestEditSenderTimestampMs` (milliseconds; wa-js's own editMessage writes
 *   seconds into it, so both are accepted). If an edit event has none, the time it arrived is used.
 * - `ciphertext` messages ("waiting for this message") exist. For a live one, wa-js emits `chat.new_message` again
 *   when its type changes (it decrypted). A message that catch-up read while still ciphertext gets no event, so
 *   getMessagesAfter watches it (`once('change:type')`) and passes it on as new. The watch lives only as long as
 *   the page; the processor's checkpoint hold covers a reload.
 * - Stream mode: `conn.stream_mode_changed` carries the new StreamMode (QR, MAIN, SYNCING, OFFLINE, CONFLICT,
 *   PROXYBLOCK, TOS_BLOCK, SMB_TOS_BLOCK, DEPRECATED_VERSION). A tab another tab took the session from ("Use here")
 *   is CONFLICT and receives nothing.
 * - Timeouts: the ready wait and every async wa-js call reject with TimeoutError when they run out of time, so the
 *   processor reads them as "still loading". A wa-js exception passes through as it is ("broken").
 * - wa-js sends Google Analytics by default; build.mjs prepends `WPPConfig.disableGoogleAnalytics = true`.
 * - Read only: this file calls only isFullReady, conn.isAuthenticated, conn.getMyUserId, conn.getStreamData,
 *   chat.list, chat.getMessages and on(). Nothing here writes to WhatsApp or changes its state.
 * - tests/extension/wa-js-types.test.ts ties WppLike and WaEvent to the wa-js type definitions, so a renamed
 *   function or event fails `npm run typecheck` after a wa-js update.
 */
import { TimeoutError, type WaAdapter, type WaMessage } from './processor';

export type RawWid = string | { _serialized?: string; user?: string };
export interface RawKey { _serialized?: string; remote?: RawWid }
export interface RawChat { id?: RawWid; name?: string; formattedTitle?: string; groupMetadata?: { subject?: string } }
interface RawQuoted { type?: string; body?: string; caption?: string }
/** A MsgModel as far as the adapter reads it. Every field is optional: WhatsApp Web changes. */
export interface RawMsg {
  id?: RawKey | string;
  t?: number;
  type?: string;
  body?: string;
  caption?: string;
  mentionedJidList?: RawWid[];
  quotedMsg?: RawQuoted | null;
  latestEditSenderTimestampMs?: number;
  chat?: RawChat;
  once?(event: 'change:type', cb: () => void): void;
}
/** The wa-js events the adapter subscribes to. */
export type WaEvent =
  | 'chat.new_message' | 'chat.msg_edited' | 'chat.msg_revoke'
  | 'conn.logout' | 'conn.authenticated' | 'conn.online' | 'conn.stream_mode_changed';

/** The read-only slice of wa-js the adapter uses. */
export interface WppLike {
  readonly isFullReady: boolean;
  conn: {
    isAuthenticated(): boolean;
    getMyUserId(): { user?: string } | undefined;
    getStreamData(): { mode?: string };
  };
  chat: {
    list(options: { onlyGroups: true; ignoreGroupMetadata: true }): Promise<RawChat[]>;
    getMessages(chatId: string, options: { count: number; direction: 'before'; id?: string }): Promise<RawMsg[]>;
  };
  on(event: WaEvent, listener: (payload: unknown) => void): void;
}

export interface WaJsAdapter extends WaAdapter {
  /** Logged in again without a reload, or the network is back. */
  onReconnect(cb: () => void): void;
}

const CALL_TIMEOUT_MS = 60_000;
const POLL_MS = 500;

export function createWaAdapter(wpp: WppLike): WaJsAdapter {
  const newCbs: ((m: WaMessage) => void)[] = [];
  const editCbs: ((m: WaMessage) => void)[] = [];
  const revokeCbs: ((messageId: string) => void)[] = [];
  const logoutCbs: (() => void)[] = [];
  const reconnectCbs: (() => void)[] = [];
  const streamCbs: ((mode: string) => void)[] = [];
  const watched = new WeakSet<RawMsg>();   // ciphertext messages already watched

  const emitNew = (r: RawMsg): void => {
    const m = toWaMessage(r);
    if (m) deliver(newCbs, m);
  };
  // Handlers run inside wa-js's emitter, within WhatsApp's own MsgStore updates: each whole body is guarded,
  // payload reading included, so nothing throws back into it.
  const on = (event: WaEvent, handler: (payload: unknown) => void): void => wpp.on(event, guarded(handler));
  on('chat.new_message', r => emitNew(r as RawMsg));
  on('chat.msg_edited', ev => {
    const m = toWaMessage((ev as { msg?: RawMsg }).msg ?? {});
    if (m) deliver(editCbs, m.editedAt === null ? { ...m, editedAt: Math.floor(Date.now() / 1000) } : m);
  });
  on('chat.msg_revoke', ev => {
    const { refId, from } = ev as { refId?: RawKey; from?: RawWid };
    const messageId = keyString(refId);
    const chatId = chatIdOfKey(refId) || widString(from);
    if (messageId !== '' && isGroupId(chatId)) deliver(revokeCbs, messageId);
  });
  on('conn.logout', () => deliver(logoutCbs, undefined));
  on('conn.authenticated', () => deliver(reconnectCbs, undefined));
  on('conn.online', online => { if (online === true) deliver(reconnectCbs, undefined); });
  on('conn.stream_mode_changed', mode => { if (typeof mode === 'string') deliver(streamCbs, mode); });

  // wa-js has loaded, and a logged-in page has finished syncing. A logged-out page doesn't wait for login.
  // isAuthenticated throws here (not in the adapter's own isAuthenticated) when wa-js can't reach WhatsApp Web.
  function ready(): boolean {
    if (!wpp.isFullReady) return false;
    if (!wpp.conn.isAuthenticated()) return true;
    return streamMode() !== 'SYNCING';
  }

  function streamMode(): string | undefined {
    try {
      return wpp.conn.getStreamData().mode;
    } catch {
      return undefined;   // an unknown mode doesn't block
    }
  }

  // A message that is still decrypting gets no event from wa-js when catch-up read it, so watch it here.
  function watchCiphertext(r: RawMsg): void {
    if (r.type !== 'ciphertext' || typeof r.once !== 'function' || watched.has(r)) return;
    watched.add(r);
    r.once('change:type', guarded(() => emitNew(r)));
  }

  return {
    waitUntilReady(timeoutMs) {
      return new Promise<void>((resolve, reject) => {
        let waited = 0;
        const check = (): void => {
          try {
            if (ready()) return resolve();
          } catch (e) {
            return reject(e);
          }
          if (waited >= timeoutMs) return reject(new TimeoutError(`wa-js not ready after ${timeoutMs / 1000} s`));
          waited += POLL_MS;
          setTimeout(check, POLL_MS);
        };
        check();
      });
    },

    isAuthenticated() {
      try {
        return wpp.conn.isAuthenticated() === true;
      } catch {
        return false;
      }
    },

    getMyNumber() {
      try {
        return wpp.conn.getMyUserId()?.user || null;
      } catch {
        return null;
      }
    },

    getStreamMode() {
      return streamMode() ?? null;
    },

    async listGroups() {
      const chats = await withTimeout(wpp.chat.list({ onlyGroups: true, ignoreGroupMetadata: true }), 'chat.list');
      return chats
        .map(c => ({ id: widString(c.id), chat: c }))
        .filter(({ id }) => isGroupId(id))
        .map(({ id, chat }) => ({ id, name: chatName(chat, id) }));
    },

    // Pages back from the newest message until a page reaches afterTs (or the history ends).
    async getMessagesAfter(chatId, afterTs, limit) {
      const found = new Map<string, WaMessage>();
      let anchor: string | undefined;
      for (;;) {
        const options = anchor === undefined ? { count: limit, direction: 'before' as const } : { count: limit, direction: 'before' as const, id: anchor };
        const page = await withTimeout(wpp.chat.getMessages(chatId, options), 'chat.getMessages');
        let oldest: WaMessage | null = null;
        let added = 0;
        for (const r of page) {
          watchCiphertext(r);
          const m = toWaMessage(r);
          if (!m) continue;
          if (!found.has(m.id)) {
            found.set(m.id, m);
            added++;
          }
          if (oldest === null || m.timestamp < oldest.timestamp) oldest = m;
        }
        if (added === 0 || oldest === null || oldest.timestamp < afterTs) break;
        anchor = oldest.id;
      }
      return [...found.values()]
        .filter(m => m.timestamp >= afterTs)
        .sort((a, b) => a.timestamp - b.timestamp)
        .slice(0, limit);
    },

    onNewMessage(cb) { newCbs.push(cb); },
    onEdit(cb) { editCbs.push(cb); },
    onRevoke(cb) { revokeCbs.push(cb); },
    onLogout(cb) { logoutCbs.push(cb); },
    onStreamMode(cb) { streamCbs.push(cb); },
    onReconnect(cb) { reconnectCbs.push(cb); },
  };
}

/** Maps a wa-js message to a WaMessage, or null if it has no id or time. Never throws. */
export function toWaMessage(r: RawMsg): WaMessage | null {
  const id = keyString(r.id);
  if (id === '' || typeof r.t !== 'number') return null;
  const chatId = chatIdOfKey(r.id);
  const type = r.type ?? '';
  return {
    id, chatId, chatName: chatName(r.chat, chatId), isGroup: isGroupId(chatId),
    timestamp: r.t, type, body: textOf(r),
    mentionedNumbers: (r.mentionedJidList ?? []).map(userOf).filter(u => u !== ''),
    quotedBody: r.quotedMsg ? textOf(r.quotedMsg) : null,
    editedAt: editedAtOf(r.latestEditSenderTimestampMs),
  };
}

// For media (and anything else that isn't typed text), WhatsApp keeps the thumbnail or other data in body; the
// typed text is the caption. A quoted message without a type is read as text.
function textOf(r: RawQuoted): string {
  return (r.type === 'chat' || r.type === undefined ? r.body : r.caption) ?? '';
}

function editedAtOf(ts: number | undefined): number | null {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return null;
  return Math.floor(ts > 1e11 ? ts / 1000 : ts);   // milliseconds, or seconds from wa-js's own edits
}

function keyString(k: RawKey | string | undefined): string {
  return typeof k === 'string' ? k : k?._serialized ?? '';
}

// A serialized key is `<fromMe>_<chat id>_<message id>[_<participant>]`.
function chatIdOfKey(k: RawKey | string | undefined): string {
  return typeof k === 'string' ? k.split('_')[1] ?? '' : widString(k?.remote);
}

function widString(w: RawWid | undefined): string {
  return typeof w === 'string' ? w : w?._serialized ?? '';
}

function userOf(w: RawWid): string {
  return typeof w === 'string' ? w.split('@')[0] : w.user ?? (w._serialized ?? '').split('@')[0];
}

function chatName(chat: RawChat | undefined, chatId: string): string {
  return chat?.name || chat?.formattedTitle || chat?.groupMetadata?.subject || chatId;
}

function isGroupId(chatId: string): boolean {
  return chatId.endsWith('@g.us');
}

function guarded<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void {
  return (...args) => {
    try {
      fn(...args);
    } catch (e) {
      console.error('BotLeads: could not read a WhatsApp Web event', e);
    }
  };
}

function deliver<T>(cbs: ((x: T) => void)[], x: T): void {
  for (const cb of cbs) {
    try {
      cb(x);
    } catch (e) {
      console.error('BotLeads:', e);   // never throw into wa-js's event emitter
    }
  }
}

function withTimeout<T>(p: Promise<T>, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError(`wa-js ${what} took longer than ${CALL_TIMEOUT_MS / 1000} s`)), CALL_TIMEOUT_MS);
    p.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });
}
