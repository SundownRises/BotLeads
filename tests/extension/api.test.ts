import { describe, it, expect, vi, afterEach } from 'vitest';
import { postJson } from '../../extension/src/background/api';

// The URL and secret are invented.
afterEach(() => { vi.restoreAllMocks(); });

describe('postJson', () => {
  it('posts JSON with the secret and throws on failure', async () => {
    const f = vi.fn().mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    await expect(postJson(f, 'https://u', 's', { type: 'revoke', messageId: 'm1' })).resolves.toEqual({ ok: true });
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ secret: 's', type: 'revoke', messageId: 'm1' });
    f.mockResolvedValue(new Response('<html>', { status: 200 }));
    await expect(postJson(f, 'https://u', 's', { type: 'revoke', messageId: 'm1' })).rejects.toThrow();
    f.mockRejectedValue(new TypeError('offline'));
    await expect(postJson(f, 'https://u', 's', { type: 'revoke', messageId: 'm1' })).rejects.toThrow();
  });

  it('sends a plain-text POST that follows the Apps Script redirect', async () => {
    const f = vi.fn().mockResolvedValue(new Response('{"ok":true,"settings":{"dedicatedNumber":"9000000010","leadWords":["pt"]}}'));
    const body = { type: 'heartbeat', state: 'ready', extensionVersion: '1.0.0', waJsVersion: '3.0.0' } as const;
    await expect(postJson(f, 'https://script.example/exec', 'fake-secret', body)).resolves.toEqual(
      { ok: true, settings: { dedicatedNumber: '9000000010', leadWords: ['pt'] } });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('https://script.example/exec');
    expect(init).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow' });
    expect(JSON.parse(init.body)).toEqual({ secret: 'fake-secret', ...body });
  });

  it('gives every request a 90-second timeout signal', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const f = vi.fn().mockResolvedValue(new Response('{"ok":true}'));
    await postJson(f, 'https://u', 's', { type: 'revoke', messageId: 'm1' });
    expect(timeout).toHaveBeenCalledWith(90_000);
    expect(f.mock.calls[0][1].signal).toBe(timeout.mock.results[0].value);
  });

  it('throws when the request times out', async () => {
    const f = vi.fn().mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError'));
    await expect(postJson(f, 'https://u', 's', { type: 'revoke', messageId: 'm1' })).rejects.toThrow();
  });

  it('throws on a non-2xx answer, even one with a JSON body', async () => {
    const f = vi.fn().mockResolvedValue(new Response('{"ok":true}', { status: 500 }));
    await expect(postJson(f, 'https://u', 's', { type: 'revoke', messageId: 'm1' })).rejects.toThrow(/500/);
  });

  it('throws on JSON that is not an Apps Script answer', async () => {
    for (const text of ['null', '"ok"', '[]', '{}', '{"ok":"true"}']) {
      const f = vi.fn().mockResolvedValue(new Response(text));
      await expect(postJson(f, 'https://u', 's', { type: 'revoke', messageId: 'm1' }), text).rejects.toThrow();
    }
  });

  it('returns an ok:false answer for the caller to retry', async () => {
    const f = vi.fn().mockResolvedValue(new Response('{"ok":false,"error":"server_error"}'));
    await expect(postJson(f, 'https://u', 's', { type: 'revoke', messageId: 'm1' })).resolves.toEqual({ ok: false, error: 'server_error' });
  });
});
