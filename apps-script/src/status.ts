// The Status tab and the "stopped working" emails, worked out from what the script remembers.
// Pure: the timed run reads the state and writes the results. Every time shown is in IST,
// whatever zone the machine running this is in.

import type { ServiceState, StatusName, StatusView } from './store';

const STOPPED_AFTER_MS = 60 * 60 * 1000;
const LOADING_LIMIT_MS = 30 * 60 * 1000;
const ERROR_SHOWN_MS = 24 * 60 * 60 * 1000;
const GEMINI_TEXT: Record<ServiceState['geminiState'], string> = { OK: 'OK', limit: 'Limit reached - using rules only', key: 'Key error' };
const OFFLINE_RE = /^\s*(\d{1,2}):(\d{2})\s*[–-]\s*(\d{1,2}):(\d{2})\s*$/;

const IST = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

/** The time in IST as `DD Mon, HH:MM`, e.g. '23 Dec, 10:45'. The month is always 3 letters (en-GB says 'Sept'). */
export function formatIst(d: Date): string {
  const p = istParts(d);
  return `${p.day} ${p.month.slice(0, 3)}, ${p.hour}:${p.minute}`;
}

/**
 * Stopped when there's no check-in, or the last is more than 60 minutes old. Otherwise the
 * extension's state: `loading` (WhatsApp Web still syncing, say after a night off) counts as
 * Working until it has lasted 30 minutes without a break, then as Stopped (Ruling 60).
 */
export function computeStatus(s: ServiceState, now: Date): StatusName {
  if (!isWithin(s.lastHeartbeatAt, now, STOPPED_AFTER_MS)) return 'Stopped';
  switch (s.lastState) {
    case 'ready': return 'Working';
    case 'loading': return s.loadingSince === null || isWithin(s.loadingSince, now, LOADING_LIMIT_MS) ? 'Working' : 'Stopped';
    case 'logged_out': return 'Logged out';
    case 'error': return 'Broken – needs update';
    case 'wrong_account': return 'Wrong WhatsApp account';
    case null: return 'Stopped';
  }
}

/**
 * Whether the IST time of day is inside `spec`, like '22:00–08:00' or '09:00-17:00'. The start is
 * inside, the end isn't, and the window may cross midnight. A blank or unreadable spec is never.
 */
export function isInOfflineHours(now: Date, spec: string): boolean {
  const m = OFFLINE_RE.exec(spec);
  if (m === null) return false;
  const start = minuteOfDay(m[1], m[2]);
  const end = minuteOfDay(m[3], m[4]);
  if (start === null || end === null) return false;
  const p = istParts(now);
  const t = Number(p.hour) * 60 + Number(p.minute);
  return start <= end ? start <= t && t < end : t >= start || t < end;
}

/**
 * One email when the status turns red after the last email said Working, and one when it is
 * Working again. While it stays red, only a move from Stopped to Logged out, Broken or Wrong
 * account emails again, once, for the new status (Ruling 68): the Stopped advice doesn't fix
 * those. Other moves between red statuses send nothing, and a status is never emailed twice
 * in a row. No Stopped email goes out before the first check-in (Ruling 65). Inside the offline
 * hours no stop or back email goes out: turning Stopped, or Working again after Stopped, counts
 * as no change (the back email goes on the first run after them). The body holds no patient details.
 */
export function decideEmail(i: { next: StatusName; lastEmailed: StatusName; now: Date; offlineHours: string; lastCheckIn: string; sheetUrl: string; everCheckedIn: boolean }):
  { send: false } | { send: true; subject: string; body: string; emailedStatus: StatusName } {
  const red = i.next !== 'Working';
  const turnsRed = red && (i.lastEmailed === 'Working' || (i.lastEmailed === 'Stopped' && i.next !== 'Stopped'));
  const turnsWorking = i.lastEmailed !== 'Working' && !red;
  if (!turnsRed && !turnsWorking) return { send: false };
  if (turnsRed && i.next === 'Stopped' && !i.everCheckedIn) return { send: false };
  const stopOrBack = turnsRed ? i.next === 'Stopped' : i.lastEmailed === 'Stopped';
  if (stopOrBack && isInOfflineHours(i.now, i.offlineHours)) return { send: false };
  const subject = i.next === 'Working' ? 'BotLeads is working again' : `BotLeads needs attention: ${i.next}`;
  const body = `BotLeads status: ${i.next}\nLast check-in: ${i.lastCheckIn} (IST)\nSheet: ${i.sheetUrl}`;
  return { send: true, subject, body, emailedStatus: i.next };
}

/**
 * The Status tab's values. A missing check-in shows as '—'. The last error shows as
 * `DD Mon, HH:MM — <message>` in IST for 24 hours, then as '—'; so does one with no readable time.
 */
export function buildStatusView(s: ServiceState, now: Date, counts: { leads: number; toCheck: number }): StatusView {
  return {
    status: computeStatus(s, now),
    lastCheckIn: s.lastHeartbeatAt === null ? '—' : formatIst(new Date(s.lastHeartbeatAt)),
    leadsToday: counts.leads,
    toCheckToday: counts.toCheck,
    gemini: GEMINI_TEXT[s.geminiState],
    lastError: lastErrorText(s, now),
  };
}

function lastErrorText(s: ServiceState, now: Date): string {
  if (s.lastError === '' || s.lastErrorAt === null || !isWithin(s.lastErrorAt, now, ERROR_SHOWN_MS)) return '—';
  return `${formatIst(new Date(s.lastErrorAt))} — ${s.lastError}`;
}

function istParts(d: Date): Record<'day' | 'month' | 'hour' | 'minute', string> {
  const parts: Record<string, string> = {};
  for (const p of IST.formatToParts(d)) parts[p.type] = p.value;
  return { day: parts.day, month: parts.month, hour: parts.hour, minute: parts.minute };
}

// At most `ms` before `now`. Missing or unreadable times aren't.
function isWithin(iso: string | null, now: Date, ms: number): boolean {
  if (iso === null) return false;
  const age = now.getTime() - Date.parse(iso);
  return age <= ms;
}

function minuteOfDay(hh: string, mm: string): number | null {
  const h = Number(hh);
  const m = Number(mm);
  return h <= 23 && m <= 59 ? h * 60 + m : null;
}
