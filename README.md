# BotLeads

BotLeads copies patient leads from WhatsApp groups into a Google Sheet. A Chrome extension reads WhatsApp Web on a laptop and uses simple rules to pick out possible leads. It sends them to an Apps Script attached to the Sheet, which asks Gemini to confirm each lead and fill in its details.

## Start here

- [How it works](docs/how-it-works.md): the whole path in plain language.
- [Setup guide](docs/SETUP-GUIDE.md): setting it up from scratch, or moving it to a new laptop.
- [Update guide](docs/UPDATE-GUIDE.md): what to do when Status turns red, and after any code change.
- [Follow-ups](docs/FOLLOW-UPS.md): checks for the first live session, and known limitations.
- [Design](docs/2026-12-23-botleads-browser-extension-design.md): the full design and the reasons behind it.

## Keep this repository private and clean

- No secrets go in here. The Gemini key and the shared secret live only in the script's Script Properties and the extension's options page.
- Git ignores the files that tie a laptop to your accounts (`.clasp.json`, `.deployment-id`), plus `exports/`, `dist/` and `node_modules/`.
- No real messages or patient details go in here. Tests use fake data only: made-up names, and phone numbers that start with 9000000.

## Commands

| Command | What it does |
|---|---|
| `npm install` | Downloads wa-js, clasp and the build tools. |
| `npm test` | Runs the tests. |
| `npm run build` | Builds the extension and the Apps Script into `dist/`. |
| `npm run deploy:script` | Builds, uploads the Apps Script and updates the web app, keeping its URL. |
| `npm run update-wajs` | Updates wa-js, rebuilds and runs the tests. |
| `npm run tune -- exports/<file>.txt` | Runs the rules over a WhatsApp chat export, on the laptop only. |
