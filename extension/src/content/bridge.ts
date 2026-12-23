// The bridge: an isolated-world content script on WhatsApp Web. It relays between the page script
// (window.postMessage) and the service worker (chrome.runtime messages).
import type { BridgeToPage, BridgeToWorker, Envelope, InitData, PageToBridge, StateReply, WorkerToBridge } from '../protocol';

const STATE_TIMEOUT_MS = 10_000;
const FORWARDED = new Set<string>(['candidate', 'revoke', 'near_miss', 'set_checkpoint', 'get_init'] satisfies BridgeToWorker['kind'][]);
const waitingForState = new Map<string, (reply: StateReply) => void>();
// One message at a time, in order: the worker answers once it has stored one, so a candidate is stored before the
// checkpoint that follows it is even sent.
let toWorker: Promise<void> = Promise.resolve();

function toPage(msg: BridgeToPage): void {
  window.postMessage({ botleads: 'bridge', msg } satisfies Envelope, window.location.origin);
}

window.addEventListener('message', ev => {
  if (ev.source !== window) return;
  const data = ev.data as Partial<Envelope> | null;
  if (data?.botleads !== 'page' || !data.msg) return;
  const msg = data.msg as PageToBridge;
  if (msg.kind === 'state') {
    waitingForState.get(msg.reqId)?.({ state: msg.state, waJsVersion: msg.waJsVersion });
    return;
  }
  if (!FORWARDED.has(msg.kind)) return;
  toWorker = toWorker
    .then(async () => {
      const reply = await chrome.runtime.sendMessage<BridgeToWorker, InitData | null>(msg);
      if (msg.kind === 'get_init' && reply) toPage({ kind: 'init', reqId: msg.reqId, ...reply });
    })
    .catch(e => console.warn('BotLeads: the service worker did not take a message', e));
});

// The worker asks for the page's state (answered with null after 10 seconds) or pushes new settings.
chrome.runtime.onMessage.addListener((msg: WorkerToBridge, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return;
  if (msg.kind === 'settings') {
    toPage(msg);
    return;
  }
  if (msg.kind !== 'get_state') return;
  const reqId = crypto.randomUUID();
  const timer = setTimeout(() => {
    waitingForState.delete(reqId);
    sendResponse(null);
  }, STATE_TIMEOUT_MS);
  waitingForState.set(reqId, reply => {
    clearTimeout(timer);
    waitingForState.delete(reqId);
    sendResponse(reply);
  });
  toPage({ kind: 'get_state', reqId });
  return true;   // answers asynchronously
});
