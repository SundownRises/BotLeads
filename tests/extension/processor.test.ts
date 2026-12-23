import { afterEach, beforeEach, describe, it, expect, vi, type Mock } from 'vitest';
import { createProcessor, TimeoutError, type ProcessorDeps, type WaAdapter, type WaMessage } from '../../extension/src/page/processor';
import { DEFAULT_LEAD_WORDS, type Candidate, type ExtSettings, type NearMiss } from '../../shared/types';
import { FORMATTED_LEAD, NEAR_MISS_CHAT, OFF_FORMAT_LEAD, OFF_FORMAT_MENTIONS, UPDATE_MSG } from '../fixtures/messages';

// Every number, id and name here is invented.
const SETTINGS: ExtSettings = { dedicatedNumber: '9000000010', leadWords: DEFAULT_LEAD_WORDS };
const NOW_S = 1798003000;    // 2026-12-23T05:16:40Z
const INSTALLED_AT = 1798000000;   // 2026-12-23T04:26:40Z
const POSTED = 1798002720;   // 2026-12-23T05:12:00Z
const GROUP = { id: 'g1@g.us', name: 'Referrals A' };
const OTHER = { id: 'g2@g.us', name: 'Referrals B' };

const msg = (o: Partial<WaMessage> = {}): WaMessage => ({
  id: 'm1', chatId: GROUP.id, chatName: GROUP.name, isGroup: true, timestamp: POSTED, type: 'chat',
  body: FORMATTED_LEAD, mentionedNumbers: [], quotedBody: null, editedAt: null, ...o,
});

class FakeAdapter implements WaAdapter {
  myNumber: string | null = '919000000010';
  authenticated = true;
  readyFails = false;
  readyTimesOut = false;
  listGroupsFails = false;
  failMessagesFor: string | null = null;
  timeOutMessagesFor: string | null = null;
  streamMode: string | null = 'MAIN';
  groups: { id: string; name: string }[] = [];
  messages: WaMessage[] = [];
  /** Runs inside getMessagesAfter before the page is read, e.g. to emit live events mid catch-up. */
  beforePage: ((chatId: string, afterTs: number) => void) | null = null;
  private newCbs: ((m: WaMessage) => void)[] = [];
  private editCbs: ((m: WaMessage) => void)[] = [];
  private revokeCbs: ((id: string) => void)[] = [];
  private logoutCbs: (() => void)[] = [];
  private streamCbs: ((mode: string) => void)[] = [];

  readonly waitUntilReady = vi.fn(async (_timeoutMs: number): Promise<void> => {
    if (this.readyFails) throw new Error('wa-js not ready');
    if (this.readyTimesOut) throw new TimeoutError('wa-js not ready after 120 s');
  });
  readonly listGroups = vi.fn(async (): Promise<{ id: string; name: string }[]> => {
    if (this.listGroupsFails) throw new Error('listGroups failed');
    return this.groups;
  });
  readonly getMessagesAfter = vi.fn(async (chatId: string, afterTs: number, limit: number): Promise<WaMessage[]> => {
    if (this.getMessagesAfter.mock.calls.length > 100) throw new Error('catch-up did not end');
    if (chatId === this.failMessagesFor) throw new Error('getMessagesAfter failed');
    if (chatId === this.timeOutMessagesFor) throw new TimeoutError('wa-js chat.getMessages took longer than 60 s');
    this.beforePage?.(chatId, afterTs);
    return this.messages
      .filter(m => m.chatId === chatId && m.timestamp >= afterTs)
      .sort((a, b) => a.timestamp - b.timestamp)
      .slice(0, limit);
  });
  isAuthenticated(): boolean { return this.authenticated; }
  getMyNumber(): string | null { return this.myNumber; }
  onNewMessage(cb: (m: WaMessage) => void): void { this.newCbs.push(cb); }
  onEdit(cb: (m: WaMessage) => void): void { this.editCbs.push(cb); }
  onRevoke(cb: (messageId: string) => void): void { this.revokeCbs.push(cb); }
  onLogout(cb: () => void): void { this.logoutCbs.push(cb); }
  onStreamMode(cb: (mode: string) => void): void { this.streamCbs.push(cb); }
  getStreamMode(): string | null { return this.streamMode; }

  emitStreamMode(mode: string): void {
    this.streamMode = mode;
    this.streamCbs.forEach(cb => cb(mode));
  }
  emitNew(m: WaMessage): void { this.newCbs.forEach(cb => cb(m)); }
  emitEdit(m: WaMessage): void { this.editCbs.forEach(cb => cb(m)); }
  emitRevoke(id: string): void { this.revokeCbs.forEach(cb => cb(id)); }
  emitLogout(): void { this.logoutCbs.forEach(cb => cb()); }
}

function setup(checkpoints: Record<string, number> = {}) {
  const adapter = new FakeAdapter();
  const clock = { now: NOW_S };
  const deps = {
    adapter,
    checkpoints,
    installedAt: INSTALLED_AT,
    saveCheckpoint: vi.fn<(chatId: string, ts: number) => void>(),
    sendCandidate: vi.fn<(c: Candidate) => void>(),
    sendRevoke: vi.fn<(messageId: string) => void>(),
    saveNearMiss: vi.fn<(n: NearMiss) => void>(),
    nowSeconds: () => clock.now,
  } satisfies ProcessorDeps;
  return { adapter, deps, clock, processor: createProcessor(deps) };
}

let consoleError: Mock;
beforeEach(() => { consoleError = vi.spyOn(console, 'error').mockImplementation(() => {}) as unknown as Mock; });
afterEach(() => { vi.restoreAllMocks(); });

/** A processor started with no groups, so it is ready for live messages at once. */
async function started() {
  const s = setup();
  await s.processor.start(SETTINGS);
  expect(s.processor.getState()).toBe('ready');
  return s;
}

const sentKeys = (deps: ReturnType<typeof setup>['deps']): string[] => deps.sendCandidate.mock.calls.map(([c]) => c.messageKey);
const nothingSent = (deps: ReturnType<typeof setup>['deps']): void => {
  expect(deps.sendCandidate).not.toHaveBeenCalled();
  expect(deps.saveNearMiss).not.toHaveBeenCalled();
};

describe('extension/processor: account check', () => {
  it('a different WhatsApp number is wrong_account; nothing is read or sent', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100 });
    adapter.myNumber = '919000000011';
    adapter.groups = [GROUP];
    adapter.messages = [msg()];
    await processor.start(SETTINGS);
    expect(processor.getState()).toBe('wrong_account');
    processor.handle(msg({ id: 'm2' }));
    adapter.emitNew(msg({ id: 'm3' }));
    adapter.emitEdit(msg({ id: 'm1', editedAt: 1798002900 }));
    adapter.emitRevoke('m1');
    nothingSent(deps);
    expect(deps.sendRevoke).not.toHaveBeenCalled();
    expect(deps.saveCheckpoint).not.toHaveBeenCalled();
    expect(adapter.listGroups).not.toHaveBeenCalled();
    expect(adapter.getMessagesAfter).not.toHaveBeenCalled();
  });

  it('a blank dedicated number is wrong_account', async () => {
    const { processor } = setup();
    await processor.start({ ...SETTINGS, dedicatedNumber: '' });
    expect(processor.getState()).toBe('wrong_account');
  });

  it('no number from WhatsApp is wrong_account', async () => {
    const { adapter, processor } = setup();
    adapter.myNumber = null;
    await processor.start(SETTINGS);
    expect(processor.getState()).toBe('wrong_account');
  });

  it('matches the last 10 digits of a dedicated number typed with +91 and spaces', async () => {
    const { processor } = setup();
    await processor.start({ ...SETTINGS, dedicatedNumber: '+91 90000 00010' });
    expect(processor.getState()).toBe('ready');
  });

  it('checks login before the account: logged out is logged_out, not wrong_account', async () => {
    const { adapter, processor } = setup();
    adapter.authenticated = false;
    adapter.myNumber = null;
    await processor.start(SETTINGS);
    expect(processor.getState()).toBe('logged_out');
    expect(adapter.listGroups).not.toHaveBeenCalled();
  });

  it('updateSettings fixing the number makes it ready and catches up, including messages dropped meanwhile', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP];
    adapter.messages = [msg({ id: 'm1' })];
    await processor.start({ ...SETTINGS, dedicatedNumber: '9000000099' });
    expect(processor.getState()).toBe('wrong_account');

    const dropped = msg({ id: 'm2', timestamp: POSTED + 60 });
    adapter.messages.push(dropped);
    adapter.emitNew(dropped);
    nothingSent(deps);
    expect(deps.saveCheckpoint).not.toHaveBeenCalled();

    await processor.updateSettings(SETTINGS);
    expect(processor.getState()).toBe('ready');
    expect(adapter.waitUntilReady.mock.calls).toEqual([[120000], [120000]]);   // waits for WhatsApp Web again first
    expect(adapter.getMessagesAfter).toHaveBeenCalledWith(GROUP.id, 100, 50);
    expect(sentKeys(deps)).toEqual(['m1|0', 'm2|0']);

    adapter.emitNew(msg({ id: 'm3', timestamp: POSTED + 120 }));   // handlers were registered once only
    expect(sentKeys(deps)).toEqual(['m1|0', 'm2|0', 'm3|0']);
  });

  it('a catch-up started by updateSettings whose ready wait fails is error', async () => {
    const { adapter, processor } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP];
    await processor.start({ ...SETTINGS, dedicatedNumber: '9000000099' });
    adapter.readyFails = true;
    await processor.updateSettings(SETTINGS);
    expect(processor.getState()).toBe('error');
    expect(adapter.listGroups).not.toHaveBeenCalled();
  });

  it('updateSettings re-checks the account: a valid number keeps ready without a new catch-up; a changed one stops processing', async () => {
    const { adapter, deps, processor } = await started();
    await processor.updateSettings(SETTINGS);
    expect(processor.getState()).toBe('ready');
    expect(adapter.listGroups).toHaveBeenCalledTimes(1);

    await processor.updateSettings({ ...SETTINGS, dedicatedNumber: '9000000099' });
    expect(processor.getState()).toBe('wrong_account');
    adapter.emitNew(msg());
    nothingSent(deps);
  });

  it('a dedicated number changed during catch-up is wrong_account when it ends; waiting events are not sent', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP];
    let changing: Promise<void> | null = null;
    adapter.beforePage = () => {
      adapter.emitNew(msg({ id: 'live', chatId: OTHER.id, chatName: OTHER.name }));
      adapter.emitRevoke('m0');
      changing = processor.updateSettings({ ...SETTINGS, dedicatedNumber: '9000000099' });
    };
    await processor.start(SETTINGS);
    await changing;
    expect(processor.getState()).toBe('wrong_account');
    expect(sentKeys(deps)).not.toContain('live|0');
    expect(deps.sendRevoke).not.toHaveBeenCalled();
    adapter.emitNew(msg({ id: 'later', timestamp: POSTED + 60 }));
    expect(sentKeys(deps)).not.toContain('later|0');
  });

  it('updateSettings during catch-up does not start a second catch-up', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP];
    adapter.messages = [msg()];
    let updating: Promise<void> | null = null;
    adapter.beforePage = () => { updating ??= processor.updateSettings(SETTINGS); };
    await processor.start(SETTINGS);
    await updating;
    expect(processor.getState()).toBe('ready');
    expect(adapter.listGroups).toHaveBeenCalledTimes(1);
    expect(sentKeys(deps)).toEqual(['m1|0']);
  });

  it('updateSettings in error stays error until start is called again', async () => {
    const { adapter, processor } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP];
    adapter.failMessagesFor = GROUP.id;
    await processor.start(SETTINGS);
    expect(processor.getState()).toBe('error');
    adapter.failMessagesFor = null;
    await processor.updateSettings(SETTINGS);
    expect(processor.getState()).toBe('error');
    expect(adapter.listGroups).toHaveBeenCalledTimes(1);
  });
});

describe('extension/processor: handling messages', () => {
  it('a formatted group lead is sent as a candidate', async () => {
    const { adapter, deps } = await started();
    adapter.emitNew(msg());
    expect(deps.sendCandidate).toHaveBeenCalledTimes(1);
    expect(deps.sendCandidate.mock.calls[0][0]).toMatchObject({
      messageKey: 'm1|0', messageId: 'm1', group: 'Referrals A', postedAt: '2026-12-23T05:12:00.000Z',
      phones: ['9000000001'], isEdit: false,
    });
    expect(deps.sendCandidate.mock.calls[0][0].labelsFound).toHaveLength(5);
    expect(deps.sendCandidate.mock.calls[0][0].ruleFields).toMatchObject({ patientName: 'Asha Rao (Mother : Meena Rao)', age: 25, phone: '9000000001' });
  });

  it('a second start does not register the event handlers again', async () => {
    const { adapter, deps, processor } = await started();
    await processor.start(SETTINGS);
    adapter.emitNew(msg());
    expect(sentKeys(deps)).toEqual(['m1|0']);
  });

  it('handle() takes the same path as a new-message event', async () => {
    const { deps, processor } = await started();
    processor.handle(msg());
    expect(sentKeys(deps)).toEqual(['m1|0']);
  });

  it('a candidate carries the reply text and quoted text with mentions removed', async () => {
    const { adapter, deps } = await started();
    adapter.emitNew(msg({ body: 'pls see @919000000099', mentionedNumbers: OFF_FORMAT_MENTIONS, quotedBody: OFF_FORMAT_LEAD }));
    const c = deps.sendCandidate.mock.calls[0][0];
    expect(c.text).toContain('pls see');
    expect(c.text).not.toContain('919000000099');
    expect(c.quotedText).toContain('Pls contact Mr Ravi');
    expect(c.quotedText).not.toContain('919000000099');
    expect(c.phones).toEqual(['9000000002']);
  });

  it('a case update is not sent and is not a near miss', async () => {
    const { adapter, deps } = await started();
    adapter.emitNew(msg({ body: UPDATE_MSG }));
    nothingSent(deps);
  });

  it('a near miss is saved on the laptop, its text capped at 500 characters', async () => {
    const { adapter, deps } = await started();
    adapter.emitNew(msg({ body: NEAR_MISS_CHAT }));
    expect(deps.sendCandidate).not.toHaveBeenCalled();
    expect(deps.saveNearMiss).toHaveBeenCalledTimes(1);
    expect(deps.saveNearMiss.mock.calls[0][0]).toEqual({
      at: '2026-12-23T05:12:00.000Z', group: 'Referrals A', text: NEAR_MISS_CHAT, reason: 'phone + 1 lead word',
    });

    adapter.emitNew(msg({ id: 'm2', body: NEAR_MISS_CHAT + ' ' + 'x'.repeat(1000) }));
    const long = deps.saveNearMiss.mock.calls[1][0];
    expect(long).toMatchObject({ group: 'Referrals A', reason: 'phone + 1 lead word' });
    expect(long.text).toHaveLength(500);
    expect(long.text.startsWith(NEAR_MISS_CHAT)).toBe(true);
  });

  it('ignores a personal chat, without touching checkpoints', async () => {
    const { adapter, deps } = await started();
    adapter.emitNew(msg({ isGroup: false, chatId: '919000000020@c.us', chatName: 'Someone' }));
    nothingSent(deps);
    expect(deps.saveCheckpoint).not.toHaveBeenCalled();
  });

  it('ignores a contact card even if it looks like a lead, but moves past it', async () => {
    const { adapter, deps } = await started();
    adapter.emitNew(msg({ type: 'vcard' }));
    nothingSent(deps);
    expect(deps.saveCheckpoint).toHaveBeenCalledWith(GROUP.id, POSTED);
  });

  it('reads an image caption; media without a caption is ignored', async () => {
    const { adapter, deps } = await started();
    adapter.emitNew(msg({ id: 'm1', type: 'image', body: FORMATTED_LEAD }));
    adapter.emitNew(msg({ id: 'm2', type: 'image', body: '', quotedBody: FORMATTED_LEAD }));
    expect(sentKeys(deps)).toEqual(['m1|0']);
  });

  it('an edit is checked again with the edit time in its key', async () => {
    const { adapter, deps } = await started();
    adapter.emitEdit(msg({ editedAt: 1798002900 }));
    expect(deps.sendCandidate.mock.calls[0][0]).toMatchObject({ messageKey: 'm1|1798002900', messageId: 'm1', isEdit: true });
  });

  it('a revoke is passed on', async () => {
    const { adapter, deps } = await started();
    adapter.emitRevoke('m1');
    expect(deps.sendRevoke).toHaveBeenCalledWith('m1');
  });
});

describe('extension/processor: checkpoints and catch-up', () => {
  it('a group without a checkpoint is read from the install time, skipping everything before it', async () => {
    const { adapter, deps, processor } = setup();
    adapter.groups = [GROUP];
    adapter.messages = [
      msg({ id: 'before', timestamp: INSTALLED_AT - 60 }),
      msg({ id: 'near', body: NEAR_MISS_CHAT, timestamp: INSTALLED_AT + 60 }),
      msg({ id: 'card', type: 'vcard', timestamp: INSTALLED_AT + 120 }),
    ];
    await processor.start(SETTINGS);
    expect(processor.getState()).toBe('ready');
    expect(adapter.getMessagesAfter.mock.calls).toEqual([[GROUP.id, INSTALLED_AT, 50]]);
    expect(deps.sendCandidate).not.toHaveBeenCalled();
    expect(deps.saveNearMiss).toHaveBeenCalledTimes(1);
    expect(deps.saveCheckpoint.mock.lastCall).toEqual([GROUP.id, INSTALLED_AT + 120]);
  });

  it('a lead posted after install in a group without a checkpoint is a candidate', async () => {
    const { adapter, deps, processor } = setup();
    adapter.groups = [GROUP];
    adapter.messages = [msg()];
    await processor.start(SETTINGS);
    expect(deps.sendCandidate.mock.calls[0][0]).toMatchObject({ messageKey: 'm1|0', group: 'Referrals A', postedAt: '2026-12-23T05:12:00.000Z' });
  });

  it('pages through 120 messages oldest first, sends each once despite overlapping pages, and ends at the newest', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP];
    adapter.messages = Array.from({ length: 120 }, (_, i) => msg({ id: `m${101 + i}`, timestamp: 101 + i }));
    const starting = processor.start(SETTINGS);
    expect(processor.getState()).toBe('loading');
    await starting;

    expect(adapter.getMessagesAfter.mock.calls).toEqual([[GROUP.id, 100, 50], [GROUP.id, 150, 50], [GROUP.id, 199, 50]]);
    expect(sentKeys(deps)).toEqual(Array.from({ length: 120 }, (_, i) => `m${101 + i}|0`));
    expect(deps.saveCheckpoint.mock.lastCall).toEqual([GROUP.id, 220]);
    expect(processor.getState()).toBe('ready');
  });

  it('ends when more than a full page of messages share one second', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP];
    adapter.messages = Array.from({ length: 60 }, (_, i) => msg({ id: `s${i}`, timestamp: 500 }));
    await processor.start(SETTINGS);

    expect(processor.getState()).toBe('ready');
    expect(adapter.getMessagesAfter.mock.calls.map(c => c[1])).toEqual([100, 500, 501]);
    const keys = sentKeys(deps);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toHaveLength(50);   // Ruling 28's accepted cost: those past the 50th in one second are skipped
  });

  it('catches up every group', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100, [OTHER.id]: 100 });
    adapter.groups = [GROUP, OTHER];
    adapter.messages = [msg({ id: 'a1' }), msg({ id: 'b1', chatId: OTHER.id, chatName: OTHER.name })];
    await processor.start(SETTINGS);
    expect(deps.sendCandidate.mock.calls.map(([c]) => [c.messageId, c.group])).toEqual([['a1', 'Referrals A'], ['b1', 'Referrals B']]);
    expect(deps.saveCheckpoint).toHaveBeenCalledWith(OTHER.id, POSTED);
  });

  it('a message edited while offline is caught up with its edit key', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP];
    adapter.messages = [msg({ editedAt: 1798002900 })];
    await processor.start(SETTINGS);
    expect(deps.sendCandidate.mock.calls[0][0]).toMatchObject({ messageKey: 'm1|1798002900', isEdit: true });
  });

  it('a live message or edit older than the checkpoint does not move it backwards', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: POSTED });
    adapter.groups = [GROUP];
    await processor.start(SETTINGS);
    adapter.emitNew(msg({ id: 'old', timestamp: POSTED - 600 }));
    adapter.emitEdit(msg({ id: 'older', timestamp: POSTED - 900, editedAt: POSTED + 30 }));
    expect(sentKeys(deps)).toEqual(['old|0', `older|${POSTED + 30}`]);
    expect(deps.saveCheckpoint).not.toHaveBeenCalled();

    adapter.emitNew(msg({ id: 'new', timestamp: POSTED + 60 }));
    expect(deps.saveCheckpoint.mock.calls).toEqual([[GROUP.id, POSTED + 60]]);
  });

  it('live events during catch-up wait until it ends, then are handled once', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100, [OTHER.id]: 100 });
    adapter.groups = [GROUP, OTHER];
    adapter.messages = [msg({ id: 'a1' })];
    const inOther = msg({ id: 'b1', chatId: OTHER.id, chatName: OTHER.name, timestamp: POSTED + 60 });
    const lateInGroup = msg({ id: 'a2', timestamp: POSTED + 90 });
    adapter.beforePage = chatId => {
      const arrived = chatId === GROUP.id ? inOther : lateInGroup;   // b1 arrives before OTHER is read; a2 after GROUP was read
      if (adapter.messages.includes(arrived)) return;
      adapter.messages.push(arrived);
      adapter.emitNew(arrived);
      if (chatId === OTHER.id) adapter.emitRevoke('a0');
      expect(processor.getState()).toBe('loading');
      expect(sentKeys(deps)).not.toContain(`${arrived.id}|0`);
      expect(deps.sendRevoke).not.toHaveBeenCalled();
    };
    await processor.start(SETTINGS);

    expect(processor.getState()).toBe('ready');
    expect(sentKeys(deps)).toEqual(['a1|0', 'b1|0', 'a2|0']);
    expect(deps.sendRevoke.mock.calls).toEqual([['a0']]);
    expect(deps.saveCheckpoint).toHaveBeenLastCalledWith(GROUP.id, POSTED + 90);
  });

  it('a failing group list is error', async () => {
    const { adapter, processor } = setup();
    adapter.listGroupsFails = true;
    await processor.start(SETTINGS);
    expect(processor.getState()).toBe('error');
  });

  it('a failing message read is error; checkpoints already saved stay, and live events are dropped', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100, [OTHER.id]: 100 });
    adapter.groups = [GROUP, OTHER];
    adapter.messages = [msg({ id: 'a1' })];
    adapter.failMessagesFor = OTHER.id;
    await processor.start(SETTINGS);

    expect(processor.getState()).toBe('error');
    expect(deps.saveCheckpoint.mock.calls).toEqual([[GROUP.id, POSTED]]);
    adapter.emitNew(msg({ id: 'a2', timestamp: POSTED + 60 }));
    expect(sentKeys(deps)).toEqual(['a1|0']);
    expect(deps.saveCheckpoint).toHaveBeenCalledTimes(1);
  });

  it('the logout event is logged_out, and later messages are dropped', async () => {
    const { adapter, deps, processor } = await started();
    adapter.emitLogout();
    expect(processor.getState()).toBe('logged_out');
    adapter.emitNew(msg());
    nothingSent(deps);
    expect(deps.saveCheckpoint).not.toHaveBeenCalled();
  });

  it('a logout during catch-up stops it and drops the waiting events', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100, [OTHER.id]: 100 });
    adapter.groups = [GROUP, OTHER];
    adapter.messages = [msg({ id: 'a1' })];
    adapter.beforePage = () => {
      adapter.emitNew(msg({ id: 'live', chatId: OTHER.id, chatName: OTHER.name }));
      adapter.emitLogout();
    };
    await processor.start(SETTINGS);
    expect(processor.getState()).toBe('logged_out');
    nothingSent(deps);
    expect(adapter.getMessagesAfter).toHaveBeenCalledTimes(1);
  });

  it('a read that fails because of a logout stays logged_out, not error', async () => {
    const { adapter, processor } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP];
    adapter.beforePage = () => {
      adapter.emitLogout();
      throw new Error('getMessagesAfter failed');
    };
    await processor.start(SETTINGS);
    expect(processor.getState()).toBe('logged_out');
  });

  it('a logout while the groups are listed reads no messages', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP, OTHER];   // OTHER has no checkpoint yet
    adapter.listGroups.mockImplementationOnce(async () => {
      adapter.emitLogout();
      return adapter.groups;
    });
    await processor.start(SETTINGS);
    expect(processor.getState()).toBe('logged_out');
    expect(adapter.getMessagesAfter).not.toHaveBeenCalled();
    expect(deps.saveCheckpoint).not.toHaveBeenCalled();
  });

  it('after logging back in, updateSettings catches up again', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP];
    await processor.start(SETTINGS);
    adapter.authenticated = false;
    adapter.emitLogout();
    adapter.messages = [msg()];
    await processor.updateSettings(SETTINGS);
    expect(processor.getState()).toBe('logged_out');
    expect(deps.sendCandidate).not.toHaveBeenCalled();

    adapter.authenticated = true;
    await processor.updateSettings(SETTINGS);
    expect(processor.getState()).toBe('ready');
    expect(sentKeys(deps)).toEqual(['m1|0']);
  });

  it('a failed ready wait is error', async () => {
    const { adapter, processor } = setup();
    adapter.readyFails = true;
    await processor.start(SETTINGS);
    expect(adapter.waitUntilReady).toHaveBeenCalledWith(120000);
    expect(processor.getState()).toBe('error');
    expect(adapter.listGroups).not.toHaveBeenCalled();
  });

  it('a second start after error reaches ready and catches up', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP];
    adapter.messages = [msg()];
    adapter.readyFails = true;
    await processor.start(SETTINGS);
    expect(processor.getState()).toBe('error');

    adapter.readyFails = false;
    await processor.start(SETTINGS);
    expect(processor.getState()).toBe('ready');
    expect(sentKeys(deps)).toEqual(['m1|0']);
    adapter.emitNew(msg({ id: 'm2', timestamp: POSTED + 60 }));
    expect(sentKeys(deps)).toEqual(['m1|0', 'm2|0']);
  });

  it('a start during the ready wait supersedes it before anything is read', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP];
    adapter.messages = [msg()];
    await Promise.all([processor.start(SETTINGS), processor.start(SETTINGS)]);
    expect(processor.getState()).toBe('ready');
    expect(adapter.listGroups).toHaveBeenCalledTimes(1);
    expect(sentKeys(deps)).toEqual(['m1|0']);
  });

  it('a start during a catch-up supersedes it: each message is handled once and waiting events survive', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP];
    adapter.messages = [msg({ id: 'a1' })];
    let restart: Promise<void> | null = null;
    adapter.beforePage = () => {
      if (restart !== null) return;
      adapter.emitRevoke('a0');
      adapter.waitUntilReady.mockImplementationOnce(() => new Promise(resolve => setTimeout(resolve, 0)));
      restart = processor.start(SETTINGS);   // e.g. a reconnect, whose ready wait takes a moment
    };
    await processor.start(SETTINGS);
    await restart;
    expect(processor.getState()).toBe('ready');
    expect(adapter.getMessagesAfter).toHaveBeenCalledTimes(2);
    expect(sentKeys(deps)).toEqual(['a1|0']);
    expect(deps.sendRevoke.mock.calls).toEqual([['a0']]);
  });
});

describe('extension/processor: timeouts (Ruling 59)', () => {
  it('a ready wait that times out is loading, not error, and wants a restart', async () => {
    const { adapter, processor } = setup();
    adapter.readyTimesOut = true;
    await processor.start(SETTINGS);
    expect(processor.getState()).toBe('loading');
    expect(processor.needsRestart()).toBe(true);
    expect(adapter.listGroups).not.toHaveBeenCalled();
  });

  it('a wa-js call that times out during catch-up is loading; checkpoints already saved stay', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100, [OTHER.id]: 100 });
    adapter.groups = [GROUP, OTHER];
    adapter.messages = [msg({ id: 'a1' })];
    adapter.timeOutMessagesFor = OTHER.id;
    await processor.start(SETTINGS);
    expect(processor.getState()).toBe('loading');
    expect(processor.needsRestart()).toBe(true);
    expect(deps.saveCheckpoint.mock.calls).toEqual([[GROUP.id, POSTED]]);
  });

  it('a start after a timeout catches up and goes ready', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP];
    adapter.messages = [msg()];
    adapter.readyTimesOut = true;
    await processor.start(SETTINGS);
    adapter.readyTimesOut = false;
    await processor.start(SETTINGS);
    expect(processor.getState()).toBe('ready');
    expect(processor.needsRestart()).toBe(false);
    expect(sentKeys(deps)).toEqual(['m1|0']);
  });

  it('wants a restart in error, but not while a run is in flight, nor when ready, logged out or on the wrong account', async () => {
    const { adapter, processor } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP];
    let inFlight: boolean | null = null;
    adapter.beforePage = () => { inFlight = processor.needsRestart(); };
    await processor.start(SETTINGS);
    expect(inFlight).toBe(false);
    expect([processor.getState(), processor.needsRestart()]).toEqual(['ready', false]);

    adapter.failMessagesFor = GROUP.id;
    await processor.start(SETTINGS);
    expect([processor.getState(), processor.needsRestart()]).toEqual(['error', true]);

    adapter.failMessagesFor = null;
    await processor.start({ ...SETTINGS, dedicatedNumber: '9000000099' });
    expect([processor.getState(), processor.needsRestart()]).toEqual(['wrong_account', false]);
    adapter.authenticated = false;
    await processor.start(SETTINGS);
    expect([processor.getState(), processor.needsRestart()]).toEqual(['logged_out', false]);
  });

  it('logs why a run stopped (L172)', async () => {
    const { adapter, processor } = setup();
    adapter.listGroupsFails = true;
    await processor.start(SETTINGS);
    expect(consoleError).toHaveBeenCalledWith(expect.stringMatching(/^\[BotLeads\]/), expect.objectContaining({ message: 'listGroups failed' }));
  });
});

describe('extension/processor: stream mode (Ruling 61)', () => {
  it.each([['CONFLICT', 'loading'], ['OFFLINE', 'loading'], ['PROXYBLOCK', 'loading'], ['TOS_BLOCK', 'logged_out'], ['SMB_TOS_BLOCK', 'logged_out'], ['DEPRECATED_VERSION', 'error']])(
    '%s makes it %s, and nothing is sent while it lasts', async (mode, state) => {
      const { adapter, deps, processor } = await started();
      adapter.emitStreamMode(mode);
      expect(processor.getState()).toBe(state);
      adapter.emitNew(msg());
      nothingSent(deps);
      expect(deps.saveCheckpoint).not.toHaveBeenCalled();
    });

  it('a return to MAIN catches up what was posted meanwhile, then goes live', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP];
    await processor.start(SETTINGS);
    adapter.emitStreamMode('CONFLICT');   // another tab took the session ("Use here")
    adapter.messages = [msg()];
    adapter.emitStreamMode('SYNCING');
    expect(processor.getState()).toBe('loading');
    adapter.emitStreamMode('MAIN');
    await vi.waitFor(() => expect(processor.getState()).toBe('ready'));
    expect(sentKeys(deps)).toEqual(['m1|0']);
    adapter.emitNew(msg({ id: 'm2', timestamp: POSTED + 60 }));
    expect(sentKeys(deps)).toEqual(['m1|0', 'm2|0']);
  });

  it('a stream problem during catch-up stops it', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100, [OTHER.id]: 100 });
    adapter.groups = [GROUP, OTHER];
    adapter.messages = [msg({ id: 'a1' }), msg({ id: 'b1', chatId: OTHER.id, chatName: OTHER.name })];
    adapter.beforePage = chatId => { if (chatId === GROUP.id && adapter.streamMode === 'MAIN') adapter.emitStreamMode('OFFLINE'); };
    await processor.start(SETTINGS);
    expect(processor.getState()).toBe('loading');
    expect(sentKeys(deps)).toEqual([]);
    expect(adapter.getMessagesAfter).toHaveBeenCalledTimes(1);
  });

  it('a start while the stream mode is a problem goes no further than the ready wait', async () => {
    const { adapter, processor } = setup();
    adapter.streamMode = 'CONFLICT';
    await processor.start(SETTINGS);
    expect(processor.getState()).toBe('loading');
    expect(adapter.listGroups).not.toHaveBeenCalled();
    adapter.streamMode = 'DEPRECATED_VERSION';
    await processor.start(SETTINGS);
    expect(processor.getState()).toBe('error');
  });

  it('MAIN while ready, SYNCING and QR start nothing', async () => {
    const { adapter, processor } = await started();
    adapter.emitStreamMode('MAIN');
    adapter.emitStreamMode('SYNCING');
    adapter.emitStreamMode('QR');
    expect(adapter.waitUntilReady).toHaveBeenCalledTimes(1);
    expect(processor.getState()).toBe('ready');
  });
});

describe('extension/processor: still-decrypting messages (Ruling 62)', () => {
  const cipher = (o: Partial<WaMessage> = {}) => msg({ type: 'ciphertext', body: '', ...o });

  it('holds the group checkpoint at the message until it decrypts, then handles it and moves on', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP];
    adapter.messages = [cipher(), msg({ id: 'm2', timestamp: POSTED + 60, body: 'ok thanks' })];
    await processor.start(SETTINGS);
    expect(deps.saveCheckpoint.mock.calls).toEqual([[GROUP.id, POSTED]]);
    nothingSent(deps);

    adapter.emitNew(msg());   // wa-js emits it again once it has decrypted
    expect(sentKeys(deps)).toEqual(['m1|0']);
    expect(deps.saveCheckpoint).toHaveBeenLastCalledWith(GROUP.id, POSTED + 60);
  });

  it('a catch-up after a reload reads from the held point again', async () => {
    const first = setup({ [GROUP.id]: 100 });
    first.adapter.groups = [GROUP];
    first.adapter.messages = [cipher(), msg({ id: 'm2', timestamp: POSTED + 60, body: 'ok thanks' })];
    await first.processor.start(SETTINGS);
    const saved = Object.fromEntries(first.deps.saveCheckpoint.mock.calls);

    const second = setup(saved);   // the page reloaded before it decrypted; now it has
    second.adapter.groups = [GROUP];
    second.adapter.messages = [msg(), msg({ id: 'm2', timestamp: POSTED + 60, body: 'ok thanks' })];
    await second.processor.start(SETTINGS);
    expect(second.adapter.getMessagesAfter).toHaveBeenCalledWith(GROUP.id, POSTED, 50);
    expect(sentKeys(second.deps)).toEqual(['m1|0']);
    expect(second.deps.saveCheckpoint).toHaveBeenLastCalledWith(GROUP.id, POSTED + 60);
  });

  it('is not skipped when it decrypts during the catch-up that read it', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100, [OTHER.id]: 100 });
    adapter.groups = [GROUP, OTHER];
    adapter.messages = [cipher()];
    adapter.beforePage = chatId => { if (chatId === OTHER.id) adapter.emitNew(msg()); };
    await processor.start(SETTINGS);
    expect(sentKeys(deps)).toEqual(['m1|0']);
  });

  it('holds at the oldest of several, and releases each as it decrypts', async () => {
    const { adapter, deps } = await started();
    const saved = () => deps.saveCheckpoint.mock.calls.map(([, ts]) => ts - POSTED);
    adapter.emitNew(cipher({ id: 'c1', timestamp: POSTED }));
    adapter.emitNew(cipher({ id: 'c2', timestamp: POSTED + 30 }));
    adapter.emitNew(msg({ id: 'm3', timestamp: POSTED + 60, body: 'ok' }));
    expect(saved()).toEqual([0]);
    adapter.emitNew(msg({ id: 'c1', timestamp: POSTED, body: 'ok' }));
    expect(saved()).toEqual([0, 30]);
    adapter.emitNew(msg({ id: 'c2', timestamp: POSTED + 30, body: 'ok' }));
    expect(saved()).toEqual([0, 30, 60]);
  });

  it('lets the checkpoint past a message still decrypting 24 hours after it was posted', async () => {
    const { adapter, deps, clock } = await started();
    adapter.emitNew(cipher());
    adapter.emitNew(msg({ id: 'm2', timestamp: POSTED + 60, body: 'ok' }));
    expect(deps.saveCheckpoint).toHaveBeenLastCalledWith(GROUP.id, POSTED);
    clock.now = POSTED + 24 * 60 * 60;
    adapter.emitNew(msg({ id: 'm3', timestamp: POSTED + 90, body: 'ok' }));
    expect(deps.saveCheckpoint).toHaveBeenLastCalledWith(GROUP.id, POSTED + 90);
  });

  it('places no hold for a message already 24 hours old', async () => {
    const { adapter, deps, clock } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP];
    adapter.messages = [cipher(), msg({ id: 'm2', timestamp: POSTED + 60, body: 'ok' })];
    clock.now = POSTED + 24 * 60 * 60;
    await createProcessor(deps).start(SETTINGS);
    expect(deps.saveCheckpoint).toHaveBeenLastCalledWith(GROUP.id, POSTED + 60);
  });

  it('never moves a checkpoint back for a hold', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: POSTED + 120 });
    adapter.groups = [GROUP];
    await processor.start(SETTINGS);
    adapter.emitNew(cipher());
    adapter.emitNew(msg({ id: 'm2', timestamp: POSTED + 180, body: 'ok' }));
    expect(deps.saveCheckpoint).not.toHaveBeenCalled();
  });
});

describe('extension/processor: catch-up group names (Ruling 72)', () => {
  it('labels a caught-up message with the group list name when the message only has the chat id', async () => {
    const { adapter, deps, processor } = setup({ [GROUP.id]: 100 });
    adapter.groups = [GROUP];
    adapter.messages = [msg({ chatName: GROUP.id })];
    await processor.start(SETTINGS);
    expect(deps.sendCandidate.mock.calls[0][0].group).toBe('Referrals A');
  });
});
