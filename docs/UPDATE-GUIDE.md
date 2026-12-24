# BotLeads update guide

Run the commands in a terminal opened in the BotLeads folder, or ask Claude Code to run them. `docs/SETUP-GUIDE.md` explains how to open a terminal.

## When Status or an email says `Broken – needs update`

This means WhatsApp Web has changed, and wa-js (the library that reads it) needs updating. Messages posted while it's broken are caught up after the fix, as long as WhatsApp Web still has them.

1. **Update wa-js.** Run `npm run update-wajs`.
   This installs the newest wa-js, pins that exact version, rebuilds BotLeads, checks the code against the new wa-js types (`npm run typecheck`) and runs the tests. It ends with `Test Files … passed`, with nothing failed. If the typecheck fails, wa-js has renamed or changed something BotLeads uses: the errors name the file, often `tests/extension/wa-js-types.test.ts`.
2. **If the build, the typecheck or the tests fail,** open Claude Code in this folder and ask it: "npm run update-wajs failed. Fix the wa-js adapter against the new wa-js types, keep it read only, then run npm test, npm run typecheck and npm run build." Don't paste real messages into the chat.
3. **Deploy.** Run `npm run deploy:script`. If step 2 changed code the Apps Script also uses, this uploads that change too. If nothing changed there, it says `Script is already up to date.`, and that's fine.
4. **Reload the extension, then WhatsApp Web.** In Chrome, open `chrome://extensions` and click **Reload** (the circular arrow) on the BotLeads card. Then reload the WhatsApp Web tab (F5). An open tab only gets the new version after a reload. Never click **Remove**: that deletes the possible leads not sent yet and the checkpoints BotLeads catches up from.
5. **Check.** Allow up to 30 minutes. The extension checks in every 15 minutes, and the Status tab is updated every 15 minutes, so it can take two rounds. Then the Status tab should show `Working`, and you get a "BotLeads is working again" email. The options page's **Last heartbeat** should end in `OK`.
6. **Save the working version.** Ask Claude Code to commit the change (`package.json`, `package-lock.json`, and any fix it made) and push it to GitHub. Then a new laptop gets the version that works.

If it still says `Broken – needs update` after 45 minutes, ask Claude Code to look into it. Sometimes wa-js hasn't caught up with WhatsApp's change yet. Then run step 1 again in a day or two.

To check a lead gets through, post Message A from step 23 of `docs/SETUP-GUIDE.md` in BotLeads Test, with a new fake phone such as `9000000021`. Then delete the test row.

## What the other statuses mean

| Status or email | What it means | What to do |
|---|---|---|
| `Stopped` | No check-in for 60 minutes: the laptop is off or asleep, Chrome is closed, the WhatsApp Web tab is closed, or there's no internet. Or WhatsApp Web has been loading for over 30 minutes, for example a tab left on "WhatsApp is open in another window". | Turn the laptop on and open Chrome with the WhatsApp Web tab. If the tab says WhatsApp is open in another window, close the other one and click **Use here**. Missed messages are caught up. |
| `Logged out` | WhatsApp Web on the laptop has been logged out. Often the dedicated phone wasn't opened for 2 weeks. | On the dedicated phone, open WhatsApp, go to **Linked devices**, tap **Link a device**, and scan the QR code in the WhatsApp Web tab. |
| `Wrong WhatsApp account` | WhatsApp Web is logged in with a different number from the Dedicated number in the Settings tab. | Log out of WhatsApp Web and log in again with the dedicated phone. If the Dedicated number in Settings was typed wrong, fix it there instead. |
| Gemini: `Key error` | The Gemini key is missing, wrong or cancelled. | Create a new key in Google AI Studio. In the Apps Script editor, go to **Project Settings → Script Properties**, click **Edit script properties**, replace the value of `GEMINI_API_KEY`, and click **Save script properties**. Until then, formatted leads with a phone still go to Leads using the rules alone. Other possible leads wait in To check as `AI unavailable`, and they're retried every 15 minutes. |
| Gemini: `Limit reached - using rules only` | Gemini's free daily limit has been reached. | Nothing. Formatted leads with a phone still go to Leads, using the rules alone. Other possible leads go to To check as `AI unavailable`, and they're retried with Gemini every 15 minutes. |
| `Last error` mentions Gemini, for example `Gemini error (unavailable): HTTP 404: …` | Gemini didn't give a usable answer at the time shown (India time), even if the Gemini line says `OK`. `HTTP 404` usually means the model in the Settings tab's **Gemini model** has been retired or is misspelled. `HTTP 500` to `HTTP 503` mean Google's servers had trouble. `no readable verdict` means Gemini's reply couldn't be read. The line shows `—` again 24 hours after the last such error. | Look at the **Gemini answer** column of the Log tab: each failed post holds `Gemini error (…)` followed by Google's answer. For a 404, check the model names in Google AI Studio and put a current Flash or Flash-Lite model in **Gemini model**. For a server error, wait: the posts wait in To check as `AI unavailable` (or reach Leads by the rules) and are retried every 15 minutes. If it keeps happening, ask Claude Code, sharing the error text but no real messages. |

## After any code change

Whenever Claude Code changes any code, wherever it is, do all four steps. Much of the code, such as the rules that find leads and phone numbers, is used both by the extension and by the Apps Script. If only one of them gets the change, the Apps Script can miss a phone number and send it to Gemini without hiding it.

1. Run `npm test`. It should end with `Test Files … passed`, with nothing failed.
2. Run `npm run deploy:script`. This builds everything, uploads the Apps Script code, and updates the same web app using the ID in `.deployment-id`. The URL stays the same, so you don't need to change anything in the extension's options page. You should see `Pushed 2 files` (or `Script is already up to date.` if the Apps Script part didn't change), then `Redeployed AKfy… @<number>`, then `Done.`
3. In `chrome://extensions`, click **Reload** on the BotLeads card (never **Remove**). Then reload the WhatsApp Web tab (F5).
4. Once it works, ask Claude Code to commit the change and push it to GitHub, so a new laptop gets the same code.

- If it says there's no `.deployment-id`, see step 11 ("Save the deployment ID") in `docs/SETUP-GUIDE.md`.
- If the change added a permission to `apps-script/appsscript.json`, run `setup` once more in the Apps Script editor and allow the new permission. It's safe to run again: it keeps the shared secret and the Settings.
- Never run `npx clasp create-deployment` again. That makes a new web app with a new URL.

Editing the Settings tab (for example, the Lead words) isn't a code change. The extension picks it up within 15 minutes, with nothing to run.
