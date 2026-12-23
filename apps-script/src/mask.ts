import { findPhones } from '../../shared/text';

/**
 * Replaces every phone in `texts` with `[PHONE1]`, `[PHONE2]` and so on, so no number
 * reaches Gemini. Placeholders are numbered by first appearance across all the texts, and
 * the same number gets the same placeholder everywhere. The whole match is replaced,
 * prefix included. `map` takes a placeholder name (no brackets) back to its 10 digits.
 */
export function maskPhones(texts: string[]): { masked: string[]; map: Record<string, string> } {
  const refByDigits = new Map<string, string>();
  const map: Record<string, string> = {};

  const masked = texts.map(text => {
    const matches = findPhones(text);
    const refs = matches.map(m => {
      let ref = refByDigits.get(m.digits);
      if (ref === undefined) {
        ref = `PHONE${refByDigits.size + 1}`;
        refByDigits.set(m.digits, ref);
        map[ref] = m.digits;
      }
      return ref;
    });

    // Right to left, so the positions of earlier matches stay valid.
    let out = text;
    for (let i = matches.length - 1; i >= 0; i--) {
      out = out.slice(0, matches[i].start) + `[${refs[i]}]` + out.slice(matches[i].end);
    }
    return out;
  });

  return { masked, map };
}
