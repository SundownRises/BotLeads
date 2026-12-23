// npm run deploy:script
// Sends the Apps Script code to Google and updates the existing web app deployment to it, so the
// web app URL in the extension's options page stays the same.
// 1. Reads the deployment ID from .deployment-id in the project root (git ignores that file). If the
//    file is missing, empty or doesn't hold an ID, it stops before running anything.
// 2. Runs `npm run push:script` (build, then clasp push).
// 3. Runs `clasp update-deployment <id>`, which makes a new version and points that deployment at it.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ID_FILE = join(ROOT, '.deployment-id');
const ID_PATTERN = /^[A-Za-z0-9_-]+$/;   // also keeps the ID safe to put in a shell command
const DESCRIPTION = 'BotLeads web app';
const HOW_TO = 'See step 11, "Save the deployment ID", in docs/SETUP-GUIDE.md.';

const id = readDeploymentId();

console.log('Step 1 of 2: building and pushing the Apps Script code...');
if (run('npm run push:script') !== 0) {
  stop(['The push failed, so the deployment was not updated. The web app still runs the previous version.']);
}

console.log('Step 2 of 2: updating the web app deployment (the URL stays the same)...');
if (run(`npx clasp update-deployment ${id} -d "${DESCRIPTION}"`) !== 0) {
  stop([
    'The code was pushed, but the deployment was not updated. The web app still runs the previous version.',
    'Check that .deployment-id holds the ID of the web app deployment (not the @HEAD one): run `npx clasp list-deployments`.',
  ]);
}
console.log('Done. The web app now runs the new code, at the same URL.');

/** The ID in .deployment-id, trimmed. Stops with a clear message if the file is missing, empty or wrong. */
function readDeploymentId() {
  if (!existsSync(ID_FILE)) {
    const lines = ['There is no .deployment-id file in the BotLeads folder, so nothing was pushed or deployed.'];
    if (existsSync(`${ID_FILE}.txt`)) lines.push('There is a .deployment-id.txt: rename it to .deployment-id, with no .txt at the end.');
    else lines.push('Create it with the web app\'s deployment ID as its only line.');
    stop([...lines, HOW_TO]);
  }
  const id = decode(readFileSync(ID_FILE)).trim();
  if (id === '') stop(['.deployment-id is empty, so nothing was pushed or deployed.', 'Paste the web app\'s deployment ID into it as its only line.', HOW_TO]);
  if (!ID_PATTERN.test(id)) {
    stop([
      '.deployment-id doesn\'t hold a deployment ID, so nothing was pushed or deployed.',
      'It should be one long word of letters, digits, - and _ (it usually starts with AKfy).',
      'If you pasted the whole web app URL, keep only the part between /s/ and /exec.',
      HOW_TO,
    ]);
  }
  return id;
}

// Notepad and PowerShell may save the file as UTF-16 or with a byte-order mark; read either.
function decode(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  return buf.toString('utf8').replace(/^\uFEFF/, '');
}

// Runs one fixed command line in the project root, showing its output. A shell is needed on
// Windows to start npm and npx; the only variable part is the ID, checked against ID_PATTERN.
function run(command) {
  const r = spawnSync(command, { cwd: ROOT, stdio: 'inherit', shell: true });
  if (r.error) console.error(r.error.message);
  return r.status ?? 1;
}

function stop(lines) {
  console.error(['', 'deploy:script stopped.', ...lines, ''].join('\n'));
  process.exit(1);
}
