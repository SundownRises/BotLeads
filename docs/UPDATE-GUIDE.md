# BotLeads update guide

Run the commands in a terminal opened in the BotLeads folder, or ask Claude Code to run them. `docs/SETUP-GUIDE.md` explains how to open a terminal.

## When Status or an email says `Broken – needs update`

This means WhatsApp Web has changed, and wa-js (the library that reads it) needs updating. Messages posted while it's broken are caught up after the fix, as long as WhatsApp Web still has them.

1. **Update wa-js.** Run `npm run update-wajs`.
   This installs the newest wa-js, pins that exact version, rebuilds BotLeads and runs the tests. It ends with `Test Files … passed`, with nothing failed.
2. **If the build or the tests fail,** open Claude Code in this folder and ask it: "npm run update-wajs failed. Fix the wa-js adapter against the new wa-js types, keep it read only, then run npm test, npm run typecheck and npm run build." Don't paste real messages into the chat.
3. **Reload the extension, then WhatsApp Web.** In Chrome, open `chrome://extensions` and click **Reload** (the circular arrow) on the BotLeads card. Then reload the WhatsApp Web tab (F5). An open tab only gets the new version after a reload.
4. **Check.** Within 15 minutes, the Status tab should show `Working`, and you get a "BotLeads is working again" email. The options page's **Last heartbeat** should end in `OK`.
5. **Save the working version.** Ask Claude Code to commit the change (`package.json`, `package-lock.json`, and any fix it made).

If it still says `Broken – needs update` after 30 minutes, ask Claude Code to look into it. Sometimes wa-js hasn't caught up with WhatsApp's change yet. Then run step 1 again in a day or two.

To check a lead gets through, post Message A from step 23 of `docs/SETUP-GUIDE.md` in BotLeads Test, with a new fake phone such as `9000000021`. Then delete the test row.

## What the other statuses mean

| Status or email | What it means | What to do |
|---|---|---|
| `Stopped` | No check-in for 60 minutes. The laptop is off or asleep, Chrome is closed, the WhatsApp Web tab is closed, or there's no internet. | Turn the laptop on and open Chrome with the WhatsApp Web tab. Missed messages are caught up. |
| `Logged out` | WhatsApp Web on the laptop has been logged out. Often the dedicated phone wasn't opened for 2 weeks. | On the dedicated phone, open WhatsApp, go to **Linked devices**, tap **Link a device**, and scan the QR code in the WhatsApp Web tab. |
| `Wrong WhatsApp account` | WhatsApp Web is logged in with a different number from the Dedicated number in the Settings tab. | Log out of WhatsApp Web and log in again with the dedicated phone. If the Dedicated number in Settings was typed wrong, fix it there instead. |
| Gemini: `Key error` | The Gemini key is missing, wrong or cancelled. | Create a new key in Google AI Studio. In the Apps Script editor, go to **Project Settings → Script Properties** and replace the value of `GEMINI_API_KEY`. Until then, formatted leads with a phone still go to Leads using the rules alone. Other possible leads wait in To check as `AI unavailable`, and they're retried every 15 minutes. |
| Gemini: `Limit reached - using rules only` | Gemini's free daily limit has been reached. | Nothing. Formatted leads with a phone still go to Leads, using the rules alone. Other possible leads go to To check as `AI unavailable`, and they're retried with Gemini every 15 minutes. |

## When the Apps Script code changes

When Claude Code changes anything in `apps-script/`, run `npm run deploy:script`.

It builds the code and uploads it, then updates the same web app using the ID in `.deployment-id`. The URL stays the same, so you don't need to change anything in the extension. You should see `Pushed 2 files` (or `Script is already up to date.` if nothing changed), then `Redeployed AKfy… @<number>`, then `Done.`

- If it says there's no `.deployment-id`, see step 11 ("Save the deployment ID") in `docs/SETUP-GUIDE.md`.
- If the change added a permission to `apps-script/appsscript.json`, run `setup` once more in the Apps Script editor and allow the new permission. It's safe to run again: it keeps the shared secret and the Settings.
- Never run `npx clasp create-deployment` again. That makes a new web app with a new URL.

## When other extension code changes

Run `npm test` and `npm run build`. Then do step 3 above: reload the extension, then the WhatsApp Web tab.
