import { classify } from '../shared/classify';
import { IST_OFFSET_MS, type ExportMessage } from './export-parser';

export interface TuningResult { total: number; candidates: ExportMessage[]; nearMisses: { msg: ExportMessage; reason: string }[] }

/** Runs the extension's rules over exported messages. An export has no quoted messages or mention lists. */
export function runTuning(msgs: ExportMessage[], leadWords: string[]): TuningResult {
  const r: TuningResult = { total: msgs.length, candidates: [], nearMisses: [] };
  for (const msg of msgs) {
    const c = classify({ body: msg.body, quotedBody: null, mentionedNumbers: [], leadWords });
    if (c.kind === 'candidate') r.candidates.push(msg);
    else if (c.kind === 'near_miss') r.nearMisses.push({ msg, reason: c.nearMissReason ?? '' });
  }
  return r;
}

/** The three counts, one per line. This is all the command prints: never message text. */
export function formatCounts(r: TuningResult): string {
  return countLines(r).join('\n');
}

/** A self-contained HTML page that opens with the three counts, then lists each possible lead and near miss. */
export function renderReport(r: TuningResult): string {
  const leads = table(['Posted (IST)', 'Sender', 'Message'], r.candidates.map(m => [istTime(m.postedAt), m.sender, m.body]));
  const misses = table(['Posted (IST)', 'Sender', 'Why', 'Message'], r.nearMisses.map(n => [istTime(n.msg.postedAt), n.msg.sender, n.reason, n.msg.body]));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>BotLeads tuning report</title>
<style>
body { font-family: system-ui, sans-serif; margin: 2rem; }
table { border-collapse: collapse; width: 100%; }
th, td { border: 1px solid #ccc; padding: 0.4rem; text-align: left; vertical-align: top; }
td:last-child { white-space: pre-wrap; }
</style>
</head>
<body>
<p>${countLines(r).join('<br>\n')}</p>
<h2>Possible leads</h2>
${leads}
<h2>Near misses</h2>
${misses}
</body>
</html>
`;
}

function countLines(r: TuningResult): string[] {
  return [`Messages: ${r.total}`, `Possible leads: ${r.candidates.length}`, `Near misses: ${r.nearMisses.length}`];
}

function table(headings: string[], rows: string[][]): string {
  if (rows.length === 0) return '<p>None.</p>';
  const tr = (cells: string[], tag: 'th' | 'td') => `<tr>${cells.map(c => `<${tag}>${escapeHtml(c)}</${tag}>`).join('')}</tr>`;
  return `<table>\n${[tr(headings, 'th'), ...rows.map(row => tr(row, 'td'))].join('\n')}\n</table>`;
}

// `2026-12-23 10:42` for an ISO UTC time, in IST by fixed arithmetic so the machine's zone doesn't matter.
function istTime(iso: string): string {
  return new Date(Date.parse(iso) + IST_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ');
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, ch => ENTITIES[ch]);
}
