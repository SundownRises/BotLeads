// The bridge: an isolated-world content script on WhatsApp Web. The chrome.* and window glue around bridge-core,
// which relays between the page script (window.postMessage) and the service worker (chrome.runtime messages).
import type { BridgeToPage, Envelope, PageToBridge, WorkerToBridge } from '../protocol';
import { createBridge } from './bridge-core';

function toPage(msg: BridgeToPage): void {
  window.postMessage({ botleads: 'bridge', msg } satisfies Envelope, window.location.origin);
}

const bridge = createBridge({
  sendToWorker: msg => chrome.runtime.sendMessage(msg),
  postToPage: toPage,
  wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
  newId: () => crypto.randomUUID(),
});

window.addEventListener('message', ev => {
  if (ev.source !== window) return;
  const data = ev.data as Partial<Envelope> | null;
  if (data?.botleads === 'page' && data.msg) bridge.fromPage(data.msg as PageToBridge);
});

// The worker asks for the page's state (answered with null after 10 seconds) or pushes new settings.
chrome.runtime.onMessage.addListener((msg: WorkerToBridge, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return;
  if (msg.kind === 'settings') {
    toPage(msg);
    return;
  }
  if (msg.kind !== 'get_state') return;
  void bridge.askState().then(sendResponse);
  return true;   // answers asynchronously
});
