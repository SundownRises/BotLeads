import type { LabelKey, RuleFields } from './types';
import { findPhones, similarity } from './text';

export interface LabelMatch { key: LabelKey; value: string }
export interface LabelResult { heading: boolean; labels: LabelMatch[] }

const LABEL_CORES: { key: LabelKey; core: string }[] = [
  { key: 'patient_name', core: 'patient name' },
  { key: 'patient_age', core: 'patient age' },
  { key: 'patient_contact', core: 'patient contact' },
  { key: 'referred_by', core: 'referred by' },
  { key: 'price_per_session', core: 'price per session' },
  { key: 'remarks', core: 'remarks' },
];
const LABEL_SIMILARITY = 0.85;

const HEADING = 'patient referral details';
const HEADING_SIMILARITY = 0.85;

/**
 * Finds template labels such as "Patient Name:" (small typos allowed) and the heading
 * "Patient Referral Details". A value runs from the first `:` of its label line up to the
 * next line that matches a label, so values may contain colons and span several lines.
 * The last label's value has no next label, so it ends at its first blank line instead
 * (Ruling 66): a sign-off such as "Thanks / Dr X, <phone>" is not part of the Remarks.
 */
export function matchLabels(text: string): LabelResult {
  const lines = text.split(/\r?\n/).map(line => line.replace(/[*_~]/g, ''));
  let heading = false;
  const labels: LabelMatch[] = [];
  let open: { key: LabelKey; lines: string[] } | null = null;
  const closeOpen = (last: boolean) => {
    if (open) labels.push({ key: open.key, value: (last ? toFirstBlankLine(open.lines) : open.lines).join('\n').trim() });
  };

  for (const line of lines) {
    if (similarity(lettersAndSpaces(line), HEADING) >= HEADING_SIMILARITY) heading = true;
    const key = labelKeyOf(line);
    if (key) {
      closeOpen(false);
      open = { key, lines: [line.slice(line.indexOf(':') + 1)] };
    } else {
      open?.lines.push(line);
    }
  }
  closeOpen(true);
  return { heading, labels };
}

// The value's lines up to its first blank line. Blank lines before the value starts don't count.
function toFirstBlankLine(lines: string[]): string[] {
  const kept: string[] = [];
  for (const line of lines) {
    const blank = line.trim() === '';
    if (blank && kept.some(l => l.trim() !== '')) break;
    kept.push(line);
  }
  return kept;
}

/** The fields the rules can pull out of a template. Missing or blank fields are null. */
export function extractRuleFields(text: string): RuleFields {
  const { labels } = matchLabels(text);
  const valueOf = (key: LabelKey): string | null => labels.find(l => l.key === key)?.value || null;
  return {
    patientName: valueOf('patient_name'),
    age: firstAge(valueOf('patient_age')),
    phone: firstPhone(valueOf('patient_contact')) ?? firstPhone(text),
    remarks: valueOf('remarks'),
  };
}

// The label a line starts with, judged on the text before its first `:`.
function labelKeyOf(line: string): LabelKey | null {
  const colon = line.indexOf(':');
  if (colon === -1) return null;
  const cleaned = lettersAndSpaces(line.slice(0, colon).replace(/\([^)]*\)/g, ''));
  let best: { key: LabelKey; score: number } | null = null;
  for (const { key, core } of LABEL_CORES) {
    const score = similarity(cleaned, core);
    if (!best || score > best.score) best = { key, score };
  }
  return best && best.score >= LABEL_SIMILARITY ? best.key : null;
}

// Lowercase, only letters and spaces, spaces collapsed and trimmed.
function lettersAndSpaces(s: string): string {
  return s.toLowerCase().replace(/[^a-z\s]/g, '').replace(/\s+/g, ' ').trim();
}

function firstAge(value: string | null): number | null {
  for (const m of (value ?? '').matchAll(/\d+/g)) {
    const n = Number(m[0]);
    if (n <= 120) return n;
  }
  return null;
}

function firstPhone(s: string | null): string | null {
  return s === null ? null : findPhones(s)[0]?.digits ?? null;
}
