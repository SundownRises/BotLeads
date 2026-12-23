// The page script. It runs in WhatsApp Web's MAIN world, after wppconnect-wa.js, and talks to the bridge
// (the isolated-world content script) through window.postMessage.
import type { ExtSettings } from '../../../shared/types';
import type { BridgeToPage, Envelope, PageToBridge } from '../protocol';
import { createProcessor, type Processor, type ProcessorDeps } from './processor';
import { createWaAdapter, type WaJsAdapter, type WppLike } from './wa-adapter';

export interface PageDeps {
  adapter: WaJsAdapter;
  waJsVersion: string;
  post(msg: PageToBridge): void;
  listen(cb: (msg: BridgeToPage) => void): void;
  makeProcessor(deps: ProcessorDeps): Processor;
}

const INIT_RETRY_MS = 10_000;
const RESTART_MS = 120_000;

/**
 * Builds the processor once init arrives and starts it when the settings first become available (from init or the
 * first settings message); later settings update it. Every 2 minutes it starts again if the processor needs it (in
 * error, or still loading after a timeout or a stream problem, with no run in flight). A get_state answered while in
 * error starts it again too, and so does a reconnect. Until the settings arrive, the state is loading.
 */
export function runPage(deps: PageDeps): void {
  let processor: Processor | null = null;
  let settings: ExtSettings | null = null;
  let started = false;
  let requests = 0;

  function start(): void {
    if (processor === null || settings === null) return;
    started = true;
    void processor.start(settings);   // a new start supersedes a run in flight
  }

  const askInit = (): void => deps.post({ kind: 'get_init', reqId: `init-${++requests}` });
  askInit();
  const retry = setInterval(askInit, INIT_RETRY_MS);   // the worker may not have answered

  deps.adapter.onReconnect(() => { if (started) start(); });
  setInterval(() => { if (processor?.needsRestart()) start(); }, RESTART_MS);   // start() waits for the settings

  deps.listen(msg => {
    switch (msg.kind) {
      case 'init':
        if (processor !== null) return;
        clearInterval(retry);
        processor = deps.makeProcessor({
          adapter: deps.adapter,
          checkpoints: msg.checkpoints,
          installedAt: msg.installedAt,
          saveCheckpoint: (chatId, ts) => deps.post({ kind: 'set_checkpoint', chatId, ts }),
          sendCandidate: candidate => deps.post({ kind: 'candidate', candidate }),
          sendRevoke: messageId => deps.post({ kind: 'revoke', messageId }),
          saveNearMiss: nearMiss => deps.post({ kind: 'near_miss', nearMiss }),
          nowSeconds: () => Math.floor(Date.now() / 1000),
        });
        settings ??= msg.settings;   // settings pushed before init are newer than the stored ones
        start();
        return;
      case 'settings':
        settings = msg.settings;
        if (processor === null) return;
        if (started) void processor.updateSettings(settings);
        else start();
        return;
      case 'get_state': {
        const state = processor?.getState() ?? 'loading';
        deps.post({ kind: 'state', reqId: msg.reqId, state, waJsVersion: deps.waJsVersion });
        if (state === 'error') start();   // retry: a slow load or a failed catch-up
        return;
      }
    }
  });
}

if (typeof window !== 'undefined') {
  const post = (msg: PageToBridge): void => window.postMessage({ botleads: 'page', msg } satisfies Envelope, window.location.origin);
  const listen = (cb: (msg: BridgeToPage) => void): void => {
    window.addEventListener('message', ev => {
      if (ev.source !== window) return;
      const data = ev.data as Partial<Envelope> | null;
      if (data?.botleads === 'bridge' && data.msg) cb(data.msg as BridgeToPage);
    });
  };
  const wpp = (window as unknown as { WPP?: WppLike & { version?: string } }).WPP;
  if (wpp) {
    runPage({ adapter: createWaAdapter(wpp), waJsVersion: wpp.version ?? 'unknown', post, listen, makeProcessor: createProcessor });
  } else {
    // wa-js didn't load: report error, so Status shows Broken rather than Stopped.
    listen(msg => { if (msg.kind === 'get_state') post({ kind: 'state', reqId: msg.reqId, state: 'error', waJsVersion: 'unknown' }); });
  }
}
