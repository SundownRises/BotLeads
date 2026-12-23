import { afterEach, describe, expect, it, vi } from 'vitest';
import { askGemini } from '../../apps-script/src/gas-gemini';
import { buildGeminiRequest, type GeminiRequestInput } from '../../apps-script/src/gemini';

// Only the two Apps Script services askGemini touches are stubbed. The key is fake.
interface FakeResponse { getResponseCode(): number; getContentText(): string }

const input: GeminiRequestInput = { model: 'gemini-3.5-flash-lite', message: 'Patient Contact: [PHONE1]', quoted: null };
const answer = { verdict: 'not_lead', reason: 'team chat', leads: [] };
const completed = JSON.stringify({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: JSON.stringify(answer) }] }] });
const reply = (code: number, body: string): FakeResponse => ({ getResponseCode: () => code, getContentText: () => body });

const stubApps = (key: string | null, fetch: () => FakeResponse) => {
  vi.stubGlobal('PropertiesService', { getScriptProperties: () => ({ getProperty: (k: string) => (k === 'GEMINI_API_KEY' ? key : null) }) });
  const spy = vi.fn((_url: string, _options: object) => fetch());
  vi.stubGlobal('UrlFetchApp', { fetch: spy });
  return spy;
};

afterEach(() => { vi.unstubAllGlobals(); });

describe('apps-script/gas-gemini askGemini', () => {
  it('posts the request with the key and API revision, then parses the reply', () => {
    const fetch = stubApps('fake-key-1', () => reply(200, completed));
    expect(askGemini(input)).toEqual({ ok: true, verdict: answer, raw: completed });
    expect(fetch).toHaveBeenCalledWith('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'post',
      contentType: 'application/json',
      headers: { 'x-goog-api-key': 'fake-key-1', 'Api-Revision': '2026-05-20' },
      payload: JSON.stringify(buildGeminiRequest(input)),
      muteHttpExceptions: true,
    });
  });
  it('passes an error status to the parser: 429 is limit', () => {
    stubApps('fake-key-1', () => reply(429, 'quota'));
    expect(askGemini(input)).toEqual({ ok: false, error: 'limit', raw: 'quota', detail: 'HTTP 429' });
  });
  it.each([[null], ['']])('is a key error, without calling Gemini, when GEMINI_API_KEY is %o', key => {
    const fetch = stubApps(key, () => reply(200, completed));
    expect(askGemini(input)).toEqual({ ok: false, error: 'key', raw: 'GEMINI_API_KEY not set', detail: 'GEMINI_API_KEY not set' });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('is unavailable when the fetch throws', () => {
    stubApps('fake-key-1', () => { throw new Error('Address unavailable: generativelanguage.googleapis.com'); });
    expect(askGemini(input)).toEqual({
      ok: false, error: 'unavailable', raw: 'Address unavailable: generativelanguage.googleapis.com', detail: 'Address unavailable: generativelanguage.googleapis.com',
    });
  });
  it.each([['Timeout: https://generativelanguage.googleapis.com/v1beta/interactions'], ['Request timed out']])('is a timeout when the fetch throws %o', message => {
    stubApps('fake-key-1', () => { throw new Error(message); });
    expect(askGemini(input)).toEqual({ ok: false, error: 'timeout', raw: message, detail: message });
  });
});
