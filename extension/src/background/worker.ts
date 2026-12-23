// The service worker: the chrome.* glue around worker-core.
import type { BridgeToWorker, StateReply, WorkerToBridge } from '../protocol';
import { createWorkerCore, ensureAlarms, type KeyValueStore, type Stored } from './worker-core';

const WHATSAPP_TABS = 'https://web.whatsapp.com/*';

const storage: KeyValueStore = {
  get: <K extends keyof Stored>(keys: K[]) => chrome.storage.local.get<Partial<Pick<Stored, K>>>(keys),
  set: items => chrome.storage.local.set(items),
};

// Sends to the first WhatsApp Web tab (keep only one open). Null if there's none, or its bridge didn't answer.
async function toTab(msg: WorkerToBridge): Promise<StateReply | null> {
  try {
    const [tab] = await chrome.tabs.query({ url: WHATSAPP_TABS });
    if (tab?.id === undefined) return null;
    return (await chrome.tabs.sendMessage<WorkerToBridge, StateReply | null>(tab.id, msg)) ?? null;
  } catch {
    return null;   // no bridge in the tab yet (still loading, or opened before the extension was loaded)
  }
}

const core = createWorkerCore({
  storage,
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now(),
  extensionVersion: chrome.runtime.getManifest().version,
  askTabState: () => toTab({ kind: 'get_state' }),
  sendSettingsToTab: async settings => { await toTab({ kind: 'settings', settings }); },
});

// Every wake, not only onInstalled / onStartup: a re-enabled extension or cleared alarms would otherwise leave
// queued leads unsent.
void ensureAlarms({ get: name => chrome.alarms.get(name), create: (name, info) => chrome.alarms.create(name, info) });

chrome.runtime.onInstalled.addListener(() => {
  void core.ensureInstalledAt();
  void core.heartbeat();
});
chrome.runtime.onStartup.addListener(() => { void core.heartbeat(); });

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === 'heartbeat') void core.heartbeat();
  else if (alarm.name === 'flush') void core.flush();
});

// From the bridge: ack {stored:true} only once the message is stored, {stored:false} if storing failed.
chrome.runtime.onMessage.addListener((msg: BridgeToWorker, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || sender.tab === undefined) return;
  void core.receive(msg).then(sendResponse);
  return true;
});

// A new URL or secret from the options page: check in at once, and send what is waiting.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || changes.config === undefined) return;
  void core.heartbeat();
  void core.flush();
});
