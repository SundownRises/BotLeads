// Builds dist/. Run with `npm run build`.
// - dist/apps-script: the Apps Script bundle (Code.js) and its manifest, which `clasp push` uploads.
// - dist/extension: the Chrome extension, loaded with "Load unpacked" in chrome://extensions.

import { build } from 'esbuild';
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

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

const EXTENSION = 'dist/extension';
rmSync(EXTENSION, { recursive: true, force: true });   // no stale files in the unpacked extension
const EXTENSION_TARGETS = [
  ['extension/src/page/main.ts', 'page.js', 'iife'],
  ['extension/src/content/bridge.ts', 'bridge.js', 'iife'],
  ['extension/src/background/worker.ts', 'worker.js', 'esm'],
  ['extension/src/options/options.ts', 'options.js', 'iife'],
];
for (const [entry, out, format] of EXTENSION_TARGETS) {
  await build({ entryPoints: [entry], outfile: `${EXTENSION}/${out}`, bundle: true, format, target: 'chrome120', logLevel: 'info' });
}
copyFileSync('extension/manifest.json', `${EXTENSION}/manifest.json`);
copyFileSync('extension/options.html', `${EXTENSION}/options.html`);
// wa-js reads window.WPPConfig once, as it loads, and sends Google Analytics events unless told not to.
const WA_JS_CONFIG = 'self.WPPConfig=Object.assign({},self.WPPConfig,{disableGoogleAnalytics:true});\n';
writeFileSync(`${EXTENSION}/wppconnect-wa.js`, WA_JS_CONFIG + readFileSync('node_modules/@wppconnect/wa-js/dist/wppconnect-wa.js', 'utf8'));
