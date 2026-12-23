// Asking Gemini through UrlFetchApp. Building the body and reading the reply are gemini.ts's job.

import { buildGeminiRequest, parseGeminiHttp, type GeminiOutcome, type GeminiRequestInput } from './gemini';

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const API_REVISION = '2026-05-20';
const KEY_PROPERTY = 'GEMINI_API_KEY';

/** Gemini's answer for one masked message. Never throws: no key set is `key`, and a fetch that throws is `unavailable`. */
export function askGemini(input: GeminiRequestInput): GeminiOutcome {
  try {
    const key = PropertiesService.getScriptProperties().getProperty(KEY_PROPERTY)?.trim() ?? '';
    if (key === '') return { ok: false, error: 'key', raw: `${KEY_PROPERTY} not set` };
    const res = UrlFetchApp.fetch(GEMINI_URL, {
      method: 'post',
      contentType: 'application/json',
      headers: { 'x-goog-api-key': key, 'Api-Revision': API_REVISION },
      payload: JSON.stringify(buildGeminiRequest(input)),
      muteHttpExceptions: true,
    });
    return parseGeminiHttp(res.getResponseCode(), res.getContentText());
  } catch (e) {
    return { ok: false, error: 'unavailable', raw: e instanceof Error ? e.message : String(e) };
  }
}
