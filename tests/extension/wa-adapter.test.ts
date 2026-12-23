import { describe, it, expect, vi, afterEach } from 'vitest';
import { createWaAdapter, toWaMessage, type RawChat, type RawMsg, type WppLike } from '../../extension/src/page/wa-adapter';
import { TimeoutError, type WaMessage } from '../../extension/src/page/processor';

// A fake of the read-only slice of wa-js the adapter uses. Every id, number and name here is invented.
const GROUP = 'g1@g.us';
const DM = '919000000102@c.us';
const groupChat: RawChat = { id: { _serialized: GROUP }, name: 'Referrals A' };

let seq = 0;
function raw(o: Partial<RawMsg> & { chatId?: string; key?: string } = {}): RawMsg {
  const { chatId = GROUP, key = `false_${chatId}_MSG${++seq}_919000000101@c.us`, ...rest } = o;
  return {
    id: { _serialized: key, remote: { _serialized: chatId } },
    t: 1798002720, type: 'chat', body: 'hello', chat: chatId === GROUP ? groupChat : { id: { _serialized: chatId } },
    ...rest,
  };
}
const keyOf = (m: RawMsg): string => (m.id as { _serialized: string })._serialized;

class FakeWpp implements WppLike {
  isFullReady = true;
  version = '4.8.6';
  authenticated = true;
  authThrows = false;
  streamMode = 'MAIN';
  streamThrows = false;
  me: { user: string } | undefined = { user: '919000000010' };
  chats: RawChat[] = [];
  history: Record<string, RawMsg[]> = {};   // per chat, oldest first
  private listeners = new Map<string, ((payload: unknown) => void)[]>();

  conn = {
    isAuthenticated: (): boolean => {
      if (this.authThrows) throw new Error('login module not found');
      return this.authenticated;
    },
    getMyUserId: () => {
      if (this.authThrows) throw new Error('UserPrefs not found');
      return this.me;
    },
    getStreamData: () => {
      if (this.streamThrows) throw new Error('Stream not found');
      return { mode: this.streamMode };
    },
  };
  chat = {
    list: vi.fn(async (_o: { onlyGroups: true; ignoreGroupMetadata: true }): Promise<RawChat[]> => this.chats),
    // Like wa-js: `count` messages before the anchor (the newest when there is no id). Pages come newest first here,
    // so the adapter's own sorting is tested.
    getMessages: vi.fn(async (chatId: string, o: { count: number; direction: 'before'; id?: string }): Promise<RawMsg[]> => {
      const all = this.history[chatId] ?? [];
      const end = o.id === undefined ? all.length : all.findIndex(m => keyOf(m) === o.id);
      return all.slice(Math.max(0, end - o.count), end).reverse();
    }),
  };
  on(event: string, listener: (payload: unknown) => void): void {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
  }
  emit(event: string, payload?: unknown): void {
    for (const l of this.listeners.get(event) ?? []) l(payload);
  }
}

afterEach(() => { vi.useRealTimers(); });

describe('toWaMessage', () => {
  it('maps a typed group message', () => {
    const r = raw({ key: 'false_g1@g.us_MSG1_919000000101@c.us', body: 'Patient Name: Asha', t: 1798002720 });
    expect(toWaMessage(r)).toEqual<WaMessage>({
      id: 'false_g1@g.us_MSG1_919000000101@c.us', chatId: GROUP, chatName: 'Referrals A', isGroup: true,
      timestamp: 1798002720, type: 'chat', body: 'Patient Name: Asha', mentionedNumbers: [], quotedBody: null, editedAt: null,
    });
  });

  it('takes the caption for media, never the body (WhatsApp keeps the thumbnail there)', () => {
    expect(toWaMessage(raw({ type: 'image', body: '/9j/4AAQSkZJRgABAQ9000000001', caption: 'Pt contact 9000000001' }))?.body)
      .toBe('Pt contact 9000000001');
    expect(toWaMessage(raw({ type: 'video', body: 'AAAAGGZ0eXBtcDQy', caption: 'see video' }))?.body).toBe('see video');
    expect(toWaMessage(raw({ type: 'document', caption: 'referral letter' }))?.body).toBe('referral letter');
    expect(toWaMessage(raw({ type: 'image', body: '/9j/4AAQSkZJRgABAQ' }))?.body).toBe('');
  });

  it('turns mentions into the user part of each id', () => {
    const r = raw({ mentionedJidList: [{ _serialized: '919000000101@c.us', user: '919000000101' }, '919000000103@c.us'] });
    expect(toWaMessage(r)?.mentionedNumbers).toEqual(['919000000101', '919000000103']);
  });

  it('reads the quoted message body, or its caption for media', () => {
    expect(toWaMessage(raw({ quotedMsg: { type: 'chat', body: 'Pt Ravi 9000000002' } }))?.quotedBody).toBe('Pt Ravi 9000000002');
    expect(toWaMessage(raw({ quotedMsg: { type: 'image', body: '/9j/thumb', caption: 'referral' } }))?.quotedBody).toBe('referral');
    expect(toWaMessage(raw())?.quotedBody).toBeNull();
  });

  it('sets editedAt in seconds from the edit timestamp, otherwise null', () => {
    expect(toWaMessage(raw({ latestEditSenderTimestampMs: 1798002900123 }))?.editedAt).toBe(1798002900);
    expect(toWaMessage(raw({ latestEditSenderTimestampMs: 1798002900 }))?.editedAt).toBe(1798002900);   // wa-js's own edits store seconds
    expect(toWaMessage(raw())?.editedAt).toBeNull();
  });

  it('marks a personal chat as not a group, and drops a message without an id', () => {
    expect(toWaMessage(raw({ chatId: DM }))).toMatchObject({ chatId: DM, isGroup: false, chatName: DM });
    expect(toWaMessage({ type: 'chat', body: 'x' })).toBeNull();
  });
});

describe('getMessagesAfter', () => {
  function withHistory(ts: number[]) {
    const wpp = new FakeWpp();
    wpp.history[GROUP] = ts.map(t => raw({ t }));
    return { wpp, adapter: createWaAdapter(wpp) };
  }

  it('pages back from the newest until it reaches afterTs, and returns t >= afterTs oldest first, capped at limit', async () => {
    const { wpp, adapter } = withHistory([990, 1000, 1001, 1002, 1003, 1004]);
    const got = await adapter.getMessagesAfter(GROUP, 1000, 3);
    expect(got.map(m => m.timestamp)).toEqual([1000, 1001, 1002]);
    expect(wpp.chat.getMessages).toHaveBeenCalledTimes(2);   // the second page reached 990 < afterTs, so no third
    expect(wpp.chat.getMessages.mock.calls[0]).toEqual([GROUP, { count: 3, direction: 'before' }]);
    expect(wpp.chat.getMessages.mock.calls[1]).toEqual([GROUP, { count: 3, direction: 'before', id: keyOf(wpp.history[GROUP][3]) }]);
  });

  it('includes a message exactly at afterTs and stops at the start of the history', async () => {
    const { wpp, adapter } = withHistory([1000, 1001]);
    expect((await adapter.getMessagesAfter(GROUP, 1000, 50)).map(m => m.timestamp)).toEqual([1000, 1001]);
    expect(wpp.chat.getMessages).toHaveBeenCalledTimes(2);   // the second page is empty
  });

  it('returns nothing when every message is older than afterTs', async () => {
    const { adapter } = withHistory([900, 950]);
    expect(await adapter.getMessagesAfter(GROUP, 1000, 50)).toEqual([]);
  });

  it('rejects with a TimeoutError when a wa-js call takes longer than 60 seconds', async () => {   // Ruling 59
    vi.useFakeTimers();
    const wpp = new FakeWpp();
    wpp.chat.getMessages.mockReturnValue(new Promise<RawMsg[]>(() => {}));
    wpp.chat.list.mockReturnValue(new Promise<RawChat[]>(() => {}));
    const adapter = createWaAdapter(wpp);
    const page = expect(adapter.getMessagesAfter(GROUP, 1000, 50)).rejects.toThrow(TimeoutError);
    const groups = expect(adapter.listGroups()).rejects.toThrow(/60 s/);
    await vi.advanceTimersByTimeAsync(60_000);
    await page;
    await groups;
  });

  it('passes on a wa-js call that fails as it is, not as a timeout', async () => {
    const wpp = new FakeWpp();
    wpp.chat.list.mockRejectedValue(new Error('ChatStore not found'));
    const failed = await createWaAdapter(wpp).listGroups().catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(Error);
    expect(failed).not.toBeInstanceOf(TimeoutError);
  });

  it('re-emits a still-decrypting message as new once it decrypts', async () => {
    const { wpp, adapter } = withHistory([]);
    const watchers: (() => void)[] = [];
    const cipher = raw({ t: 1000, type: 'ciphertext', body: '' });
    cipher.once = (_event: 'change:type', cb: () => void) => { watchers.push(cb); };
    wpp.history[GROUP] = [cipher];
    const seen: WaMessage[] = [];
    adapter.onNewMessage(m => seen.push(m));

    expect((await adapter.getMessagesAfter(GROUP, 1000, 50)).map(m => m.type)).toEqual(['ciphertext']);
    await adapter.getMessagesAfter(GROUP, 1000, 50);   // read again: still one watch
    Object.assign(cipher, { type: 'chat', body: 'Patient Name: Asha' });
    watchers.forEach(cb => cb());
    expect(seen.map(m => [m.type, m.body])).toEqual([['chat', 'Patient Name: Asha']]);
  });
});

describe('createWaAdapter', () => {
  it('lists only group chats, with their names', async () => {
    const wpp = new FakeWpp();
    wpp.chats = [groupChat, { id: { _serialized: DM }, name: 'Someone' }, { id: 'g2@g.us', formattedTitle: 'Referrals B' }];
    expect(await createWaAdapter(wpp).listGroups()).toEqual([{ id: GROUP, name: 'Referrals A' }, { id: 'g2@g.us', name: 'Referrals B' }]);
    expect(wpp.chat.list).toHaveBeenCalledWith({ onlyGroups: true, ignoreGroupMetadata: true });
  });

  it('isAuthenticated and getMyNumber never throw', () => {
    const wpp = new FakeWpp();
    const adapter = createWaAdapter(wpp);
    expect([adapter.isAuthenticated(), adapter.getMyNumber()]).toEqual([true, '919000000010']);
    wpp.me = undefined;
    expect(adapter.getMyNumber()).toBeNull();
    wpp.authThrows = true;
    expect([adapter.isAuthenticated(), adapter.getMyNumber()]).toEqual([false, null]);
  });

  it('forwards a revoke only for a group chat', () => {
    const wpp = new FakeWpp();
    const revoked: string[] = [];
    createWaAdapter(wpp).onRevoke(id => revoked.push(id));
    const ev = (chatId: string, key: string) => ({ from: { _serialized: chatId }, refId: { _serialized: key, remote: { _serialized: chatId } } });
    wpp.emit('chat.msg_revoke', ev(GROUP, 'false_g1@g.us_MSG7_919000000101@c.us'));
    wpp.emit('chat.msg_revoke', ev(DM, 'false_919000000102@c.us_MSG8'));
    expect(revoked).toEqual(['false_g1@g.us_MSG7_919000000101@c.us']);
  });

  it('maps new and edited messages; an edit without a timestamp gets the time it arrived', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1798003000_000);
    const wpp = new FakeWpp();
    const adapter = createWaAdapter(wpp);
    const fresh: WaMessage[] = [];
    const edits: WaMessage[] = [];
    adapter.onNewMessage(m => fresh.push(m));
    adapter.onEdit(m => edits.push(m));

    wpp.emit('chat.new_message', raw({ body: 'new one' }));
    wpp.emit('chat.msg_edited', { chat: {}, id: 'x', msg: raw({ body: 'edited', latestEditSenderTimestampMs: 1798002900000 }) });
    wpp.emit('chat.msg_edited', { chat: {}, id: 'y', msg: raw({ body: 'edited again' }) });
    wpp.emit('chat.new_message', { type: 'chat' });   // no id: dropped, and nothing throws into wa-js

    expect(fresh.map(m => m.body)).toEqual(['new one']);
    expect(edits.map(m => [m.body, m.editedAt])).toEqual([['edited', 1798002900], ['edited again', 1798003000]]);
  });

  it('never throws back into wa-js, whatever the event payload', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const wpp = new FakeWpp();
    const adapter = createWaAdapter(wpp);
    const seen: unknown[] = [];
    adapter.onNewMessage(m => seen.push(m));
    adapter.onEdit(m => seen.push(m));
    adapter.onRevoke(id => seen.push(id));
    const torn = { get id(): never { throw new Error('model torn down'); }, get _serialized(): never { throw new Error('key torn down'); } };
    adapter.onStreamMode(mode => seen.push(mode));
    for (const event of ['chat.new_message', 'chat.msg_edited', 'chat.msg_revoke', 'conn.logout', 'conn.authenticated', 'conn.online', 'conn.stream_mode_changed']) {
      for (const payload of [null, undefined, 42, 'x', torn, { msg: torn }, { msg: null }, { refId: torn }, { refId: null, from: torn }]) {
        expect(() => wpp.emit(event, payload)).not.toThrow();
      }
    }
    expect(seen).toEqual(['x']);   // a string is a stream mode; the processor ignores one it doesn't know
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('reports stream mode changes, and reads the current mode', () => {   // Ruling 61
    const wpp = new FakeWpp();
    const adapter = createWaAdapter(wpp);
    const modes: string[] = [];
    adapter.onStreamMode(mode => modes.push(mode));
    wpp.emit('conn.stream_mode_changed', 'CONFLICT');
    wpp.emit('conn.stream_mode_changed', 'MAIN');
    expect(modes).toEqual(['CONFLICT', 'MAIN']);
    wpp.streamMode = 'OFFLINE';
    expect(adapter.getStreamMode()).toBe('OFFLINE');
    wpp.streamThrows = true;
    expect(adapter.getStreamMode()).toBeNull();
  });

  it('reports logout and reconnects (login without reload, network back)', () => {
    const wpp = new FakeWpp();
    const adapter = createWaAdapter(wpp);
    const calls: string[] = [];
    adapter.onLogout(() => calls.push('logout'));
    adapter.onReconnect(() => calls.push('reconnect'));
    wpp.emit('conn.logout');
    wpp.emit('conn.authenticated');
    wpp.emit('conn.online', false);
    wpp.emit('conn.online', true);
    expect(calls).toEqual(['logout', 'reconnect', 'reconnect']);
  });
});

describe('waitUntilReady', () => {
  it('resolves on a logged-out page once wa-js has loaded, without waiting for login', async () => {
    const wpp = new FakeWpp();
    wpp.authenticated = false;
    wpp.streamMode = 'QR';
    await expect(createWaAdapter(wpp).waitUntilReady(120_000)).resolves.toBeUndefined();
  });

  it('waits for wa-js to load and for a logged-in page to finish syncing', async () => {
    vi.useFakeTimers();
    const wpp = new FakeWpp();
    wpp.isFullReady = false;
    wpp.streamMode = 'SYNCING';
    let done = false;
    void createWaAdapter(wpp).waitUntilReady(120_000).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(5_000);
    wpp.isFullReady = true;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(done).toBe(false);
    wpp.streamMode = 'MAIN';
    await vi.advanceTimersByTimeAsync(1_000);
    expect(done).toBe(true);
  });

  it('rejects with a TimeoutError when wa-js never loads in time, or a logged-in page is still syncing', async () => {   // Ruling 59
    vi.useFakeTimers();
    const wpp = new FakeWpp();
    wpp.isFullReady = false;
    const slow = expect(createWaAdapter(wpp).waitUntilReady(120_000)).rejects.toThrow(TimeoutError);
    const syncing = new FakeWpp();
    syncing.streamMode = 'SYNCING';
    const stillSyncing = expect(createWaAdapter(syncing).waitUntilReady(120_000)).rejects.toThrow(/not ready/);
    await vi.advanceTimersByTimeAsync(120_000);
    await slow;
    await stillSyncing;
  });

  it('rejects with the wa-js error, not a timeout, when it cannot reach WhatsApp Web', async () => {
    const broken = new FakeWpp();
    broken.authThrows = true;
    const failed = await createWaAdapter(broken).waitUntilReady(120_000).catch((e: unknown) => e);
    expect(failed).toMatchObject({ message: 'login module not found' });
    expect(failed).not.toBeInstanceOf(TimeoutError);
  });
});
