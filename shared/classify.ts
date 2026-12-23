import type { LabelKey, RuleFields } from './types';
import { findPhones, normaliseText, stripMentions } from './text';
import { extractRuleFields, matchLabels } from './labels';

export interface ClassifyInput { body: string; quotedBody: string | null; mentionedNumbers: string[]; leadWords: string[] }
export interface Classification {
  kind: 'candidate' | 'near_miss' | 'ignore';
  rule: 'format' | 'phone_words' | null;
  text: string; quotedText: string | null;          // mentions removed
  phones: string[]; labelsFound: LabelKey[]; leadWordsFound: string[];
  ruleFields: RuleFields;
  nearMissReason: 'phone + 1 lead word' | '2 template labels' | null;
}

/**
 * Decides whether a message may be a lead. The rules read the message and its quoted
 * message together, with @-mentions and mentioned users' numbers taken out.
 * - candidate (format): the template heading, or 3+ distinct template labels
 * - candidate (phone_words): a phone and 2+ distinct lead words
 * - near_miss: a phone and exactly 1 lead word, or exactly 2 distinct labels
 * - ignore: anything else
 */
export function classify(input: ClassifyInput): Classification {
  const text = stripMentions(input.body);
  const quotedText = input.quotedBody === null ? null : stripMentions(input.quotedBody);
  const combined = quotedText === null ? text : text + '\n' + quotedText;

  const mentioned = new Set(input.mentionedNumbers.map(n => n.replace(/\D/g, '').slice(-10)));
  const phones = unique(findPhones(combined).map(p => p.digits).filter(d => !mentioned.has(d)));
  const { heading, labels } = matchLabels(combined);
  const labelsFound = unique(labels.map(l => l.key));
  const leadWordsFound = findLeadWords(normaliseText(combined), input.leadWords);

  const ruleFields = extractRuleFields(combined);
  if (ruleFields.phone === null || !phones.includes(ruleFields.phone)) ruleFields.phone = phones[0] ?? null;

  const base = { text, quotedText, phones, labelsFound, leadWordsFound, ruleFields };
  if (heading || labelsFound.length >= 3) {
    return { ...base, kind: 'candidate', rule: 'format', nearMissReason: null };
  }
  if (phones.length >= 1 && leadWordsFound.length >= 2) {
    return { ...base, kind: 'candidate', rule: 'phone_words', nearMissReason: null };
  }
  if (phones.length >= 1 && leadWordsFound.length === 1) {
    return { ...base, kind: 'near_miss', rule: null, nearMissReason: 'phone + 1 lead word' };
  }
  if (labelsFound.length === 2) {
    return { ...base, kind: 'near_miss', rule: null, nearMissReason: '2 template labels' };
  }
  return { ...base, kind: 'ignore', rule: null, nearMissReason: null };
}

// The distinct lead words (lowercased, blanks skipped) that appear as whole words, in list order.
function findLeadWords(normalised: string, leadWords: string[]): string[] {
  const words = unique(leadWords.map(w => w.trim().toLowerCase()).filter(w => w !== ''));
  return words.filter(w => new RegExp(`\\b${escapeRegExp(w)}\\b`).test(normalised));
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}
