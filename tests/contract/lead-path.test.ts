import { describe, expect, it, vi } from 'vitest';
import { answerPost, type ScriptLock } from '../../apps-script/src/main';
import { createWorkerCore, type KeyValueStore, type Stored } from '../../extension/src/background/worker-core';
import { createBridge } from '../../extension/src/content/bridge-core';
import { createProcessor, type WaAdapter, type WaMessage } from '../../extension/src/page/processor';
import type { BridgeToWorker } from '../../extension/src/protocol';
import { DEFAULT_LEAD_WORDS, type ExtResponse } from '../../shared/types';
import { makeDeps, NOW } from '../apps-script/helpers';
import { FORMATTED_LEAD } from '../fixtures/messages';

// One lead's whole path through the real modules, with only the edges faked (Ruling 72): WhatsApp Web (a fake
// adapter), chrome.storage (in memory), chrome messaging (a structured clone) and the network (a fetch that calls
// the web app's answerPost over the in-memory Sheet). Every name, number, id and secret here is invented.
const GROUP = { id: 'g1@g.us', name: 'Referrals A' };
const INSTALLED_AT = 1798000000;   // 2026-12-23T04:26:40Z
const POSTED = 1798002720;         // 2026-12-23T05:12:00Z
const SECRET = 'fake-secret';
const lead: WaMessage = {
  id: 'false_g1@g.us_MSG1_919000000101@c.us', chatId: GROUP.id, chatName: GROUP.name, isGroup: true, timestamp: POSTED,
  type: 'chat', body: FORMATTED_LEAD, mentionedNumbers: [], quotedBody: null, editedAt: null,
};

class MemoryStorage implements KeyValueStore {
  data: Partial<Stored> = { config: { appsScriptUrl: 'https://script.example/exec', secret: SECRET } };
  async get<K extends keyof Stored>(keys: K[]): Promise<Partial<Pick<Stored, K>>> {
    const out: Partial<Pick<Stored, K>> = {};
    for (const k of keys) if (this.data[k] !== undefined) out[k] = structuredClone(this.data[k]);
    return out;
  }
  async set(items: Partial<Stored>): Promise<void> {
    Object.assign(this.data, structuredClone(items));
  }
}

function fakeWhatsApp(messages: WaMessage[]): WaAdapter {
  return {
    waitUntilReady: async () => {},
    isAuthenticated: () => true,
    getMyNumber: () => '919000000010',
    getStreamMode: () => 'MAIN',
    listGroups: async () => [GROUP],
    getMessagesAfter: async (chatId, afterTs, limit) => messages.filter(m => m.chatId === chatId && m.timestamp >= afterTs).slice(0, limit),
    onNewMessage: () => {}, onEdit: () => {}, onRevoke: () => {}, onLogout: () => {}, onStreamMode: () => {},
  };
}

function setup() {
  const sheet = makeDeps();   // FakeStore, a Gemini spy that answers Asha Rao as a lead, secret 's'
  const serverDeps = { ...sheet.deps, secret: SECRET };
  const lock: ScriptLock = { waitLock: vi.fn(), releaseLock: vi.fn() };
  const answers: ExtResponse[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const res = answerPost(String(init?.body), SECRET, lock, () => {}, () => serverDeps);
    answers.push(res);
    return new Response(JSON.stringify(res));
  });
  const storage = new MemoryStorage();
  const worker = createWorkerCore({
    storage, fetch, now: () => NOW.getTime(), extensionVersion: '1.0.0',
    askTabState: async () => null, sendSettingsToTab: async () => {},
  });
  const bridge = createBridge({
    sendToWorker: msg => worker.receive(structuredClone(msg) as BridgeToWorker),
    postToPage: () => {},
    wait: async () => {},
    newId: () => 'state-1',
  });
  // A page load: its processor reads WhatsApp Web from these checkpoints and posts what it finds to the bridge.
  const pageLoad = (checkpoints: Record<string, number>) => createProcessor({
    adapter: fakeWhatsApp([lead]),
    checkpoints,
    installedAt: INSTALLED_AT,
    saveCheckpoint: (chatId, ts) => bridge.fromPage({ kind: 'set_checkpoint', chatId, ts }),
    sendCandidate: candidate => bridge.fromPage({ kind: 'candidate', candidate }),
    sendRevoke: messageId => bridge.fromPage({ kind: 'revoke', messageId }),
    saveNearMiss: nearMiss => bridge.fromPage({ kind: 'near_miss', nearMiss }),
    nowSeconds: () => Math.floor(NOW.getTime() / 1000),
  });
  return { ...sheet, storage, worker, pageLoad, answers };
}

describe('contract: a lead from WhatsApp Web to the Leads tab', () => {
  it('a candidate the processor builds reaches Leads through the bridge, the worker and the web app, once', async () => {
    const s = setup();
    await s.pageLoad({}).start({ dedicatedNumber: '9000000010', leadWords: DEFAULT_LEAD_WORDS });
    await vi.waitFor(() => expect(s.storage.data.checkpoints).toEqual({ [GROUP.id]: POSTED }));
    expect(s.storage.data.outbox?.map(i => i.id)).toEqual([`${lead.id}|0`]);

    await s.worker.flush();
    expect(s.answers).toEqual([{ ok: true, outcome: 'lead_added' }]);
    expect(s.store.leads).toEqual([{
      postedAt: new Date(POSTED * 1000), patientName: 'Asha Rao', patientPhone: '9000000001', age: 25, gender: 'Female', condition: 'sleep disturbance', city: '',
    }]);
    expect(s.store.log).toMatchObject([{ messageKey: `${lead.id}|0`, group: 'Referrals A', outcome: 'lead_added' }]);
    expect(JSON.stringify(s.gemini.mock.calls[0][0])).not.toContain('9000000001');
    expect(s.storage.data.outbox).toEqual([]);

    // A later page load reads the same message again (say its checkpoint was held, Ruling 62): no second row.
    await s.pageLoad({}).start({ dedicatedNumber: '9000000010', leadWords: DEFAULT_LEAD_WORDS });
    await vi.waitFor(() => expect(s.storage.data.outbox).toHaveLength(1));
    await s.worker.flush();
    expect(s.answers.at(-1)).toEqual({ ok: true, outcome: 'already_seen' });
    expect(s.store.leads).toHaveLength(1);
    expect(s.store.log).toHaveLength(1);
    expect(s.gemini).toHaveBeenCalledTimes(1);
    expect(s.storage.data.outbox).toEqual([]);
  });
});
