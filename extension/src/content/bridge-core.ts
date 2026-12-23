import type { BridgeToPage, BridgeToWorker, PageToBridge, StateReply, WorkerAck } from '../protocol';

export interface BridgeDeps {
  /** chrome.runtime.sendMessage. It may reject, or resolve without an ack (the port closed, the worker restarted). */
  sendToWorker(msg: BridgeToWorker): Promise<unknown>;
  postToPage(msg: BridgeToPage): void;
  wait(ms: number): Promise<void>;
  newId(): string;
}

export interface Bridge {
  /** A message the page posted. */
  fromPage(msg: PageToBridge): void;
  /** Asks the page for its state: its reply, or null after 10 seconds. Not held up by page messages. */
  askState(): Promise<StateReply | null>;
}

const STATE_TIMEOUT_MS = 10_000;
const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000];   // then 30 s, forever
const FORWARDED = new Set<string>(['candidate', 'revoke', 'near_miss', 'set_checkpoint', 'get_init'] satisfies BridgeToWorker['kind'][]);

/**
 * Relays between the page script and the service worker.
 * Page messages go to the worker strictly in order, one at a time. Each is sent again (1, 2, 5, 10, then every
 * 30 seconds) until the worker acks it stored, and the next waits until then. So a checkpoint never reaches storage
 * ahead of a candidate that failed: if the extension's context is gone for good, everything simply waits, the
 * checkpoint never moves, and the next page load's catch-up reads the message again.
 */
export function createBridge(deps: BridgeDeps): Bridge {
  const waitingForState = new Map<string, (reply: StateReply | null) => void>();
  let chain: Promise<void> = Promise.resolve();

  async function deliver(msg: BridgeToWorker): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      let ack: unknown;
      try {
        ack = await deps.sendToWorker(msg);
      } catch {
        ack = null;
      }
      if (isStored(ack)) {
        if (msg.kind === 'get_init' && ack.init) deps.postToPage({ kind: 'init', reqId: msg.reqId, ...ack.init });
        return;
      }
      await deps.wait(RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]);
    }
  }

  return {
    fromPage(msg) {
      if (msg.kind === 'state') {
        waitingForState.get(msg.reqId)?.({ state: msg.state, waJsVersion: msg.waJsVersion });
        return;
      }
      if (!FORWARDED.has(msg.kind)) return;
      chain = chain.then(() => deliver(msg));
    },

    askState() {
      const reqId = deps.newId();
      return new Promise(resolve => {
        const answer = (reply: StateReply | null): void => {
          if (waitingForState.delete(reqId)) resolve(reply);
        };
        waitingForState.set(reqId, answer);
        void deps.wait(STATE_TIMEOUT_MS).then(() => answer(null));
        deps.postToPage({ kind: 'get_state', reqId });
      });
    },
  };
}

function isStored(ack: unknown): ack is Extract<WorkerAck, { stored: true }> {
  return typeof ack === 'object' && ack !== null && (ack as { stored?: unknown }).stored === true;
}
