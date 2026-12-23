import type { ExtBody, ExtResponse } from '../../../shared/types';

const TIMEOUT_MS = 90_000;

/**
 * POSTs one request to the Apps Script web app and returns its answer.
 * Throws on a network error or timeout, a non-2xx status, or an answer that isn't ExtResponse JSON.
 * An `{ok:false}` answer is returned, not thrown.
 */
export async function postJson(fetchFn: typeof fetch, url: string, secret: string, body: ExtBody): Promise<ExtResponse> {
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ secret, ...body }),
    redirect: 'follow',
    signal: AbortSignal.timeout(TIMEOUT_MS),   // a hung request can't stall the outbox
  });
  if (!res.ok) throw new Error(`Apps Script answered HTTP ${res.status}`);
  const text = await res.text();   // a timeout while reading throws as itself
  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch {
    throw new Error('Apps Script answered with something other than JSON');
  }
  if (typeof answer !== 'object' || answer === null || typeof (answer as { ok?: unknown }).ok !== 'boolean') {
    throw new Error('Apps Script answered JSON without a boolean ok');
  }
  return answer as ExtResponse;
}
