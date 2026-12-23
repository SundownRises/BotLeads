// Builds dist/. Run with `npm run build`.
// - dist/apps-script: the Apps Script bundle (Code.js) and its manifest, which `clasp push` uploads.
// The extension targets are added in Task 11.

import { build } from 'esbuild';
import { copyFileSync } from 'node:fs';

// Apps Script only finds triggers and doPost as top-level functions, so these call into the bundle's global.
const APPS_SCRIPT_ENTRY_POINTS = [
  'function doPost(e){return BotLeads.doPost(e)}',
  'function onTimer(){return BotLeads.onTimer()}',
  'function setup(){return BotLeads.setup()}',
].join('\n');

await build({
  entryPoints: ['apps-script/src/main.ts'],
  outfile: 'dist/apps-script/Code.js',
  bundle: true,
  format: 'iife',
  globalName: 'BotLeads',
  target: 'es2019',
  footer: { js: APPS_SCRIPT_ENTRY_POINTS },
  logLevel: 'info',
});
copyFileSync('apps-script/appsscript.json', 'dist/apps-script/appsscript.json');
