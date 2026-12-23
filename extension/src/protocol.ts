import type { Candidate, ExtSettings, ExtState, NearMiss } from '../../shared/types';

// Messages between the page script (MAIN world), the bridge (content script) and the service worker.

export type PageToBridge =
  | { kind: 'candidate'; candidate: Candidate } | { kind: 'revoke'; messageId: string }
  | { kind: 'near_miss'; nearMiss: NearMiss } | { kind: 'set_checkpoint'; chatId: string; ts: number }
  | { kind: 'get_init'; reqId: string } | { kind: 'state'; reqId: string; state: ExtState; waJsVersion: string };
export type BridgeToPage =
  | { kind: 'init'; reqId: string; settings: ExtSettings | null; checkpoints: Record<string, number>; installedAt: number /* epoch s */ }
  | { kind: 'settings'; settings: ExtSettings } | { kind: 'get_state'; reqId: string };
// window.postMessage envelope: { botleads: 'page' | 'bridge', msg }. Receivers check event.source === window and the tag.
export interface Envelope { botleads: 'page' | 'bridge'; msg: PageToBridge | BridgeToPage }

/** Bridge → worker (chrome.runtime.sendMessage): the page's messages, except its state replies. */
export type BridgeToWorker = Exclude<PageToBridge, { kind: 'state' }>;
/** The worker's answer to get_init. */
export interface InitData { settings: ExtSettings | null; checkpoints: Record<string, number>; installedAt: number }
/** The worker's answer to every bridge message: stored only once it is in storage; init only for get_init. */
export type WorkerAck = { stored: true; init?: InitData } | { stored: false };

/** Worker → bridge (chrome.tabs.sendMessage). */
export type WorkerToBridge = { kind: 'get_state' } | { kind: 'settings'; settings: ExtSettings };
/** The bridge's answer to get_state, or null when the page didn't answer within 10 seconds. */
export interface StateReply { state: ExtState; waJsVersion: string }
