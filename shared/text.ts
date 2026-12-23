export interface PhoneMatch {
  start: number;   // index of the whole match, including any +91 / 91 / 0 prefix
  end: number;     // index just past the match
  digits: string;  // the 10-digit number, no spaces or dashes
}

// An Indian mobile number: optional +91 / 91 / 0 prefix, then 10 digits starting 6-9,
// with optional single spaces or dashes between digits. Not part of a longer number.
const PHONE_RE = /(?<![\d+])(?:\+?91[\s-]?|0)?([6-9](?:[\s-]?\d){9})(?!\d)/g;

const MENTION_RE = /@\d+/g;

/** Lowercases, removes WhatsApp markup (* _ ~), collapses spaces and tabs, trims each line. Keeps blank lines. */
export function normaliseText(s: string): string {
  return s
    .replace(/\r\n/g, '\n')
    .toLowerCase()
    .replace(/[*_~]/g, '')
    .replace(/[ \t]+/g, ' ')
    .split('\n')
    .map(line => line.trim())
    .join('\n');
}

/** Every phone number in `s`, in order found. Repeats are kept. */
export function findPhones(s: string): PhoneMatch[] {
  const matches: PhoneMatch[] = [];
  for (const m of s.matchAll(PHONE_RE)) {
    matches.push({
      start: m.index,
      end: m.index + m[0].length,
      digits: m[1].replace(/[\s-]/g, ''),
    });
  }
  return matches;
}

/** Removes @-mentions written as digits (e.g. `@919000000099`). Leaves `@all` and other text alone. */
export function stripMentions(s: string): string {
  return s.replace(MENTION_RE, '');
}

/** 1 minus the optimal-string-alignment distance over the longer length. 1 for two empty strings. */
export function similarity(a: string, b: string): number {
  const longest = Math.max(a.length, b.length);
  if (longest === 0) return 1;
  return 1 - osaDistance(a, b) / longest;
}

// Optimal string alignment (restricted Damerau-Levenshtein): insert, delete, substitute,
// or swap two adjacent characters, each costing 1; no substring is edited twice.
function osaDistance(a: string, b: string): number {
  // d[i][j] = distance between the first i chars of a and the first j chars of b
  const d: number[][] = [];
  for (let i = 0; i <= a.length; i++) {
    d.push(new Array<number>(b.length + 1).fill(0));
    d[i][0] = i;
  }
  for (let j = 0; j <= b.length; j++) d[0][j] = j;

  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(
        d[i - 1][j] + 1,         // delete
        d[i][j - 1] + 1,         // insert
        d[i - 1][j - 1] + cost,  // substitute
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);  // transpose
      }
    }
  }
  return d[a.length][b.length];
}
