// The options page: the Apps Script URL and secret, the last heartbeat, the outbox length and the near-miss list.
// It writes only `config`, which nothing else writes; the rest it only reads.
import type { Config, Stored } from '../background/worker-core';

const TEXT_SHOWN = 200;
const IST = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

const byId = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const urlInput = byId<HTMLInputElement>('url');
const secretInput = byId<HTMLInputElement>('secret');
const saved = byId<HTMLSpanElement>('saved');

function ist(ms: number): string {
  return Number.isFinite(ms) ? IST.format(ms) : '—';
}

async function load(): Promise<Partial<Stored>> {
  return chrome.storage.local.get<Partial<Stored>>(['config', 'lastHeartbeat', 'outbox', 'nearMisses']);
}

async function render(): Promise<void> {
  const { lastHeartbeat, outbox = [], nearMisses = [] } = await load();
  byId('heartbeat').textContent = lastHeartbeat === undefined ? 'none yet'
    : `${ist(lastHeartbeat.at)} IST, ${lastHeartbeat.ok ? 'OK' : `not OK: ${lastHeartbeat.error ?? 'unknown error'}`}`;
  byId('outbox').textContent = String(outbox.length);

  // Message text goes in with textContent only, never as HTML.
  const rows = [...nearMisses].reverse().map(n => {
    const tr = document.createElement('tr');
    for (const [text, cls] of [[ist(Date.parse(n.at)), ''], [n.group, ''], [n.text.slice(0, TEXT_SHOWN), 'text'], [n.reason, '']]) {
      const td = document.createElement('td');
      td.textContent = text;
      if (cls) td.className = cls;
      tr.append(td);
    }
    return tr;
  });
  byId('near-misses').replaceChildren(...rows);
}

byId<HTMLFormElement>('config').addEventListener('submit', async ev => {
  ev.preventDefault();
  const config: Config = { appsScriptUrl: urlInput.value.trim(), secret: secretInput.value.trim() };
  if (!config.appsScriptUrl.startsWith('https://script.google.com/')) {
    saved.textContent = 'The URL must start with https://script.google.com/';
    return;
  }
  await chrome.storage.local.set({ config } satisfies Partial<Stored>);
  saved.textContent = 'Saved. The extension checks in now.';
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.lastHeartbeat || changes.outbox || changes.nearMisses)) void render();
});

void load().then(({ config }) => {
  if (config) {
    urlInput.value = config.appsScriptUrl;
    secretInput.value = config.secret;
  }
});
void render();
