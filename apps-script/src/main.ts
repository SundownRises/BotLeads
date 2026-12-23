// The Apps Script entry points: doPost answers the extension, onTimer runs every 15 minutes, and
// setup is run once by hand from the editor. answerPost and runTimer hold the decisions and take
// their services as deps, so they are tested without Apps Script; the rest is thin glue.

import type { ExtResponse } from '../../shared/types';
import { askGemini } from './gas-gemini';
import { GasStore, setUpTabs } from './gas-store';
import { checkRequest, handleRequest, recordError, type HandlerDeps } from './handler';
import { retryUnavailable } from './retry';
import { buildStatusView, computeStatus, decideEmail, formatIst } from './status';

const LOCK_WAIT_MS = 30000;
const RETRY_LIMIT = 10;
const TIMER_MINUTES = 15;
const SECRET_PROPERTY = 'SHARED_SECRET';
const TIME_ZONE = 'Asia/Kolkata';
const SERVER_ERROR: ExtResponse = { ok: false, error: 'server_error' };

export interface ScriptLock { waitLock(timeoutInMillis: number): void; releaseLock(): void }
export interface TimerDeps extends HandlerDeps { sendEmail(to: string, subject: string, body: string): void; sheetUrl(): string }

/** The web app's POST handler. It always answers JSON: an HTML error page would break the extension's outbox. */
export function doPost(e: GoogleAppsScript.Events.DoPost): GoogleAppsScript.Content.TextOutput {
  let res = SERVER_ERROR;
  try {
    res = answerPost(e?.postData?.contents, sharedSecret(), LockService.getScriptLock(), flushSheet, () => liveDeps(SpreadsheetApp.getActiveSpreadsheet()));
  } catch (err) {
    console.error(err);
  }
  return ContentService.createTextOutput(JSON.stringify(res)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * The answer to one POST body. Never throws.
 * - A body that isn't JSON, or isn't a request, is `bad_request`; a wrong secret, or none set
 *   (`secret` is ''), is `bad_secret`. These are answered without waiting for the lock or opening the Sheet.
 * - The request runs inside the script lock, which the timed run takes too, so writes never
 *   overlap. Its Sheet writes are flushed before the lock is released, so the next request sees
 *   them. A lock timeout, a failed flush, or any other error is `server_error`, which the
 *   extension retries.
 */
export function answerPost(contents: unknown, secret: string, lock: ScriptLock, flush: () => void, makeDeps: () => HandlerDeps): ExtResponse {
  let body: unknown;
  try {
    body = JSON.parse(typeof contents === 'string' ? contents : '');
  } catch {
    return { ok: false, error: 'bad_request' };
  }
  const checked = checkRequest(body, secret);
  if (!checked.ok) return checked;
  try {
    lock.waitLock(LOCK_WAIT_MS);
  } catch (e) {
    console.error(e);
    return SERVER_ERROR;
  }
  try {
    const res = handleRequest(body, makeDeps());
    flush();
    return res;
  } catch (e) {
    console.error(e);
    return SERVER_ERROR;
  } finally {
    lock.releaseLock();
  }
}

/** The timed run, every 15 minutes. */
export function onTimer(): void {
  timedRun(LockService.getScriptLock(), flushSheet, () => {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    return { ...liveDeps(ss), sendEmail: (to, subject, body) => MailApp.sendEmail(to, subject, body), sheetUrl: () => ss.getUrl() };
  });
}

/**
 * runTimer inside the script lock, with its Sheet writes flushed before the lock is released.
 * If a request holds the lock for 30 seconds, this run is skipped; the next is 15 minutes later.
 * A failed flush throws, after the lock is released, so the execution shows as failed.
 */
export function timedRun(lock: ScriptLock, flush: () => void, makeDeps: () => TimerDeps): void {
  try {
    lock.waitLock(LOCK_WAIT_MS);
  } catch {
    console.warn('BotLeads timed run skipped: the script lock is busy.');
    return;
  }
  try {
    runTimer(makeDeps());
    flush();
  } finally {
    lock.releaseLock();
  }
}

/**
 * One timed run, in three steps. A step that fails goes to `state.lastError` and the next step
 * still runs.
 * 1. Writes the Status tab.
 * 2. Sends the alert email if one is due. What it emailed is remembered only once the send has
 *    worked, so a failed send is tried again on the next run.
 * 3. Retries up to 10 AI-unavailable items.
 */
export function runTimer(deps: TimerDeps): void {
  const step = (run: () => void): void => {
    try {
      run();
    } catch (e) {
      console.error(e);
      recordError(e, deps.store, deps.now());
    }
  };
  const { store } = deps;
  const now = deps.now();
  step(() => {
    store.writeStatus(buildStatusView(store.readState(), now, store.countsToday(now)));
  });
  step(() => {
    const s = store.readState();
    const settings = store.readSettings();
    const email = decideEmail({
      next: computeStatus(s, now), lastEmailed: s.lastEmailedStatus, now, offlineHours: settings.offlineHours,
      lastCheckIn: checkInText(s.lastHeartbeatAt), sheetUrl: deps.sheetUrl(), everCheckedIn: s.lastHeartbeatAt !== null,
    });
    if (!email.send) return;
    deps.sendEmail(settings.alertEmail, email.subject, email.body);
    store.writeState({ ...store.readState(), lastEmailedStatus: email.emailedStatus });
  });
  step(() => {
    retryUnavailable(deps, RETRY_LIMIT);   // stops starting items after about 60 seconds
  });
}

/**
 * Run once by hand from the editor; safe to run again. It creates the tabs and Settings defaults
 * (and removes the empty Sheet1 a new Sheet starts with), sets the Sheet's time zone to IST, creates the shared secret if there is none, replaces the
 * timed-run trigger, and logs the secret for the extension's options page.
 */
export function setup(): void {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const email = ownEmail();
  setUpTabs(ss, email);
  ss.setSpreadsheetTimeZone(TIME_ZONE);

  const props = PropertiesService.getScriptProperties();
  let secret = props.getProperty(SECRET_PROPERTY) ?? '';
  if (secret === '') {
    secret = Utilities.getUuid();
    props.setProperty(SECRET_PROPERTY, secret);
  }

  for (const t of ScriptApp.getProjectTriggers()) {
    if (t.getHandlerFunction() === 'onTimer') ScriptApp.deleteTrigger(t);
  }
  ScriptApp.newTrigger('onTimer').timeBased().everyMinutes(TIMER_MINUTES).create();

  if (email === '') Logger.log('Your email address could not be read. Type the alert email into the Settings tab.');
  Logger.log(`BotLeads is set up. The shared secret for the extension's options page is: ${secret}`);
}

// Apps Script batches Sheet writes; this commits them. Google's Lock docs say to do it before releaseLock.
function flushSheet(): void {
  SpreadsheetApp.flush();
}

// The handler's deps over the live Sheet, Gemini and clock. No secret set means every request is bad_secret.
function liveDeps(ss: GoogleAppsScript.Spreadsheet.Spreadsheet): HandlerDeps {
  return { store: new GasStore(ss, PropertiesService.getScriptProperties()), askGemini, secret: sharedSecret(), now: () => new Date() };
}

// The shared secret from Script Properties, or '' if there is none.
function sharedSecret(): string {
  return PropertiesService.getScriptProperties().getProperty(SECRET_PROPERTY) ?? '';
}

// The last check-in for the email, in IST, or '—' if there is none or it can't be read.
function checkInText(iso: string | null): string {
  const t = iso === null ? NaN : Date.parse(iso);
  return Number.isNaN(t) ? '—' : formatIst(new Date(t));
}

// The address of the account running setup, or '' if Apps Script won't give it.
function ownEmail(): string {
  try {
    return Session.getEffectiveUser().getEmail();
  } catch (e) {
    console.warn(e);
    return '';
  }
}
