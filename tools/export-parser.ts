export interface ExportMessage { postedAt: string; sender: string; body: string }   // postedAt: ISO 8601 UTC

// Android: `23/12/26, 10:42 am - Sahil: hi`. iOS: `[23/12/26, 10:42:13 AM] Sahil: hi`. Seconds are dropped.
const HEADER = /^\[?(\d{1,2})\/(\d{1,2})\/(\d{2,4}), (\d{1,2}):(\d{2})(?::\d{2})?\s?([ap]m)?\]?\s?-?\s?([^:]+): (.*)$/i;
export const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;   // IST is UTC+05:30 all year

/**
 * Splits a WhatsApp chat export into messages. A line that isn't a message header continues the
 * previous message's body; lines before the first header are skipped. Each line loses its `\r`
 * and any leading direction marks (U+200E, U+200F) first. Dates are DD/MM/YY or DD/MM/YYYY;
 * a time without am/pm is 24-hour. Export times are IST, converted with fixed arithmetic so the
 * machine's zone doesn't matter.
 */
export function parseExport(text: string): ExportMessage[] {
  const messages: ExportMessage[] = [];
  for (const raw of text.replace(/\r?\n$/, '').split('\n')) {
    const line = raw.replace(/\r/g, '').replace(/^[\u200e\u200f]+/, '');
    const m = HEADER.exec(line);
    if (m) {
      const [, day, month, year, hour, minute, meridiem, sender, body] = m;
      messages.push({ postedAt: istToUtcIso(day, month, year, hour, minute, meridiem), sender, body });
    } else if (messages.length > 0) {
      messages[messages.length - 1].body += '\n' + line;
    }
  }
  return messages;
}

function istToUtcIso(day: string, month: string, year: string, hour: string, minute: string, meridiem: string | undefined): string {
  const y = year.length === 2 ? 2000 + Number(year) : Number(year);
  let h = Number(hour);
  if (meridiem !== undefined) h = (h % 12) + (meridiem.toLowerCase() === 'pm' ? 12 : 0);   // 12 am is 0, 12 pm is 12
  return new Date(Date.UTC(y, Number(month) - 1, Number(day), h, Number(minute)) - IST_OFFSET_MS).toISOString();
}
