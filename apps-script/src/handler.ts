// The Apps Script's answer to one request from the extension: check it, ask Gemini, route the
// answer and write the result through a SheetStore. No Apps Script globals: the store, Gemini
// and the clock come in as deps.

import { classify } from '../../shared/classify';
import type { Candidate, ExtRequest, ExtResponse, ExtState, LabelKey, RuleFields } from '../../shared/types';
import type { GeminiOutcome, GeminiRequestInput } from './gemini';
import { maskPhones } from './mask';
import { outcomeOf, routeCandidate, type Action } from './route';
import type { SheetStore, ToCheckRow } from './store';

export interface HandlerDeps { store: SheetStore; askGemini(input: GeminiRequestInput): GeminiOutcome; secret: string; now(): Date }

const REPEAT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const AI_UNAVAILABLE = outcomeOf([{ kind: 'to_check', why: 'AI unavailable' }]);
const EXT_STATES: readonly ExtState[] = ['ready', 'logged_out', 'loading', 'error', 'wrong_account'];
const LABEL_KEYS: readonly LabelKey[] = ['patient_name', 'patient_age', 'patient_contact', 'referred_by', 'price_per_session', 'remarks'];
const PHONE_RE = /^\d{10}$/;
const ERROR_DETAIL_MAX = 300;

/**
 * The request in a body, if it is well formed and carries the secret: a body of the wrong shape
 * is `bad_request`; then a wrong secret, or none set on the server (''), is `bad_secret`. Touches
 * nothing, so doPost runs it before waiting for the script lock.
 */
export function checkRequest(body: unknown, secret: string): { ok: true; req: ExtRequest } | Extract<ExtResponse, { ok: false }> {
  const req = readRequest(body);
  if (req === null) return { ok: false, error: 'bad_request' };
  if (secret === '' || req.secret !== secret) return { ok: false, error: 'bad_secret' };
  return { ok: true, req };
}

/**
 * Answers one request body. Never throws.
 * - The body is checked first (checkRequest).
 * - heartbeat: saves the extension's state and returns the dedicated number and lead words.
 * - candidate: a message key already in the Log is `already_seen`; anything else is processed.
 * - revoke: logs the deletion once and leaves Leads alone.
 * - A failure while handling it is `server_error`, and its message goes to `state.lastError`.
 */
export function handleRequest(body: unknown, deps: HandlerDeps): ExtResponse {
  const checked = checkRequest(body, deps.secret);
  if (!checked.ok) return checked;
  const { req } = checked;

  try {
    switch (req.type) {
      case 'heartbeat': return heartbeat(req.state, deps);
      case 'candidate':
        if (deps.store.hasLogKey(req.candidate.messageKey)) return { ok: true, outcome: 'already_seen' };
        return { ok: true, outcome: processCandidate(req.candidate, deps, { isRetry: false }) };
      case 'revoke': return revoke(req.messageId, deps);
    }
  } catch (e) {
    recordError(e, deps.store, deps.now());
    return { ok: false, error: 'server_error' };
  }
}

/**
 * Masks the phones, asks Gemini, routes the answer, writes it to the Sheet and logs it. Returns the outcome.
 * Gemini's answer or failure goes to the state first (saveGemini), retries included.
 * A retry (of an `AI unavailable` item) that Gemini still fails returns `to_check:ai_unavailable` and
 * leaves the Sheet alone. A retry Gemini answers replaces the item's To check row and updates its Log entry.
 */
export function processCandidate(c: Candidate, deps: HandlerDeps, opts: { isRetry: boolean }): string {
  const { store } = deps;
  const now = deps.now();
  const settings = store.readSettings();

  const { masked, map } = maskPhones([c.text, c.quotedText ?? '']);
  const gemini = deps.askGemini({ model: settings.geminiModel, message: masked[0], quoted: c.quotedText === null ? null : masked[1] });
  saveGemini(gemini, store, now);
  if (opts.isRetry && !gemini.ok) return AI_UNAVAILABLE;

  const recentLeads = store.leadsSince(new Date(now.getTime() - REPEAT_WINDOW_MS));
  const previousLeads = c.isEdit ? store.leadsForMessage(c.messageId) : [];
  const actions = routeCandidate({ candidate: c, gemini, phoneMap: map, recentLeads, previousLeads, now });

  // A retry writes its leads first, then overwrites its old To check row in place, or removes it
  // if nothing goes to To check. Until the To check step succeeds, the old row stays as it was.
  // Until the Log is updated, the item is still AI unavailable, so a later run retries it.
  writeLeads(actions, store);
  const check = toCheckRow(actions, c);
  if (opts.isRetry) {
    if (check === null) store.removeToCheck(c.messageKey);
    else store.replaceToCheck(c.messageKey, check);
  } else if (check !== null) {
    store.appendToCheck(check);
  }

  const outcome = outcomeOf(actions);
  const geminiRaw = gemini.ok ? gemini.raw : `Gemini error (${gemini.error})${gemini.raw === '' ? '' : `: ${gemini.raw}`}`;
  const leadPhones = actions.flatMap(a => (a.kind === 'append_lead' || a.kind === 'update_lead' ? [a.row.patientPhone] : []));
  if (opts.isRetry) {
    store.setLogOutcome(c.messageKey, outcome, geminiRaw, leadPhones);
  } else {
    store.appendLog({
      messageKey: c.messageKey, messageId: c.messageId, postedAt: new Date(c.postedAt), group: c.group,
      text: c.text, quotedText: c.quotedText ?? '', ruleSummary: ruleSummary(c, settings.leadWords),
      candidateJson: JSON.stringify(c), geminiRaw, outcome, leadPhones,
    });
  }
  return outcome;
}

// loadingSince is set by the first loading check-in after any other state, and cleared by any other state.
function heartbeat(state: ExtState, deps: HandlerDeps): ExtResponse {
  const at = deps.now().toISOString();
  const s = deps.store.readState();
  const stillLoading = state === 'loading' && s.lastState === 'loading' && s.loadingSince !== null;
  deps.store.writeState({
    ...s, lastHeartbeatAt: at, lastState: state, lastReadyAt: state === 'ready' ? at : s.lastReadyAt,
    loadingSince: state !== 'loading' ? null : stillLoading ? s.loadingSince : at,
  });
  const { dedicatedNumber, leadWords } = deps.store.readSettings();
  return { ok: true, settings: { dedicatedNumber, leadWords } };
}

// The extension sends only the ID, so the entry's posted date is when the deletion arrived.
// Its own key makes a resent revoke `already_seen`.
function revoke(messageId: string, deps: HandlerDeps): ExtResponse {
  const messageKey = `${messageId}|deleted`;
  if (deps.store.hasLogKey(messageKey)) return { ok: true, outcome: 'already_seen' };
  deps.store.appendLog({
    messageKey, messageId, postedAt: deps.now(), group: '', text: '', quotedText: '',
    ruleSummary: '', candidateJson: '', geminiRaw: '', outcome: 'deleted', leadPhones: [],
  });
  return { ok: true, outcome: 'deleted' };
}

/**
 * What Gemini's answer says about it, in the state. The Gemini state is OK when it answered, and
 * `limit` or `key` when it said so; an outage or a timeout says nothing about either. Every failure
 * except a plain timeout is also the dated Last error (Ruling 64), so a retired model or a server
 * error shows in Status even while the Gemini state reads OK.
 */
function saveGemini(gemini: GeminiOutcome, store: SheetStore, now: Date): void {
  const s = store.readState();
  const next = { ...s };
  if (gemini.ok) next.geminiState = 'OK';
  else {
    if (gemini.error === 'limit' || gemini.error === 'key') next.geminiState = gemini.error;
    if (gemini.error !== 'timeout') Object.assign(next, { lastError: geminiErrorText(gemini), lastErrorAt: now.toISOString() });
  }
  if (next.geminiState !== s.geminiState || next.lastError !== s.lastError || next.lastErrorAt !== s.lastErrorAt) store.writeState(next);
}

// 'Gemini error (<kind>): <detail>', like the Log's Gemini answer. Without a detail, the start of the raw answer.
function geminiErrorText(g: Extract<GeminiOutcome, { ok: false }>): string {
  const detail = (g.detail ?? g.raw).slice(0, ERROR_DETAIL_MAX);
  return `Gemini error (${g.error})${detail === '' ? '' : `: ${detail}`}`;
}

// The Leads rows, in order.
function writeLeads(actions: Action[], store: SheetStore): void {
  for (const a of actions) {
    if (a.kind === 'append_lead') store.appendLead(a.row);
    if (a.kind === 'update_lead') store.updateLead(a.rowRef, a.row);
  }
}

// The message's To check row, or null if nothing goes there. At most one: rows are keyed by Ref
// (the message key), so a message's first reason is the one shown. A reply's quoted text follows
// it, so the person checking sees what it answered.
function toCheckRow(actions: Action[], c: Candidate): ToCheckRow | null {
  const check = actions.find((a): a is Extract<Action, { kind: 'to_check' }> => a.kind === 'to_check');
  if (check === undefined) return null;
  const original = c.quotedText ? `${c.text}\n\n[Quoted]\n${c.quotedText}` : c.text;
  return { postedAt: new Date(c.postedAt), group: c.group, why: check.why, original, ref: c.messageKey };
}

// What the rules found, for the Log. The candidate doesn't carry the rule or the lead words,
// so they are found again from its text with the Settings lead words.
function ruleSummary(c: Candidate, leadWords: string[]): string {
  const r = classify({ body: c.text, quotedBody: c.quotedText, mentionedNumbers: [], leadWords });
  const list = (items: string[]) => (items.length === 0 ? 'none' : items.join(', '));
  return `rule: ${r.rule ?? 'none'}; labels: ${list(c.labelsFound)}; words: ${list(r.leadWordsFound)}`;
}

/** Puts the error's message in `state.lastError`, and `now` in `state.lastErrorAt`. Never throws. */
export function recordError(e: unknown, store: SheetStore, now: Date): void {
  try {
    store.writeState({ ...store.readState(), lastError: e instanceof Error ? e.message : String(e), lastErrorAt: now.toISOString() });
  } catch {
    // The store itself is failing; the response still says server_error.
  }
}

// The request, rebuilt from known fields only, or null if any is missing or of the wrong type.
function readRequest(body: unknown): ExtRequest | null {
  if (!isRecord(body) || typeof body.secret !== 'string') return null;
  const { secret } = body;
  switch (body.type) {
    case 'heartbeat': {
      const { state, extensionVersion, waJsVersion } = body;
      if (!isExtState(state) || typeof extensionVersion !== 'string' || typeof waJsVersion !== 'string') return null;
      return { secret, type: 'heartbeat', state, extensionVersion, waJsVersion };
    }
    case 'candidate': {
      const candidate = readCandidate(body.candidate);
      return candidate === null ? null : { secret, type: 'candidate', candidate };
    }
    case 'revoke':
      return isFilled(body.messageId) ? { secret, type: 'revoke', messageId: body.messageId } : null;
    default:
      return null;
  }
}

function readCandidate(v: unknown): Candidate | null {
  if (!isRecord(v)) return null;
  const { messageKey, messageId, group, postedAt, text, quotedText, phones, labelsFound, isEdit } = v;
  const ruleFields = readRuleFields(v.ruleFields);
  if (!isFilled(messageKey) || !isFilled(messageId) || typeof group !== 'string') return null;
  if (typeof postedAt !== 'string' || Number.isNaN(Date.parse(postedAt))) return null;
  if (typeof text !== 'string' || !(quotedText === null || typeof quotedText === 'string')) return null;
  if (!isListOf(phones, isPhone) || !isListOf(labelsFound, isLabelKey) || ruleFields === null || typeof isEdit !== 'boolean') return null;
  return { messageKey, messageId, group, postedAt, text, quotedText, phones, labelsFound, ruleFields, isEdit };
}

function readRuleFields(v: unknown): RuleFields | null {
  if (!isRecord(v)) return null;
  const { patientName, age, phone, remarks } = v;
  const ok = isNullOr(patientName, isString) && isNullOr(age, isFiniteNumber) && isNullOr(phone, isPhone) && isNullOr(remarks, isString);
  return ok ? { patientName, age, phone, remarks } : null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isString(v: unknown): v is string { return typeof v === 'string'; }
function isFilled(v: unknown): v is string { return typeof v === 'string' && v !== ''; }
function isFiniteNumber(v: unknown): v is number { return typeof v === 'number' && Number.isFinite(v); }
function isPhone(v: unknown): v is string { return typeof v === 'string' && PHONE_RE.test(v); }
function isExtState(v: unknown): v is ExtState { return typeof v === 'string' && (EXT_STATES as readonly string[]).includes(v); }
function isLabelKey(v: unknown): v is LabelKey { return typeof v === 'string' && (LABEL_KEYS as readonly string[]).includes(v); }
function isNullOr<T>(v: unknown, is: (x: unknown) => x is T): v is T | null { return v === null || is(v); }
function isListOf<T>(v: unknown, is: (x: unknown) => x is T): v is T[] { return Array.isArray(v) && v.every(is); }
