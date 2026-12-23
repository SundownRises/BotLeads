# BotLeads: follow-ups

This file covers what is left after the first build (branch `botleads-v1`):
1. the checks that need your Google account and a real WhatsApp Web session;
2. known limitations that were accepted for now, each with a suggested fix.

Use fake data for every check. Phone numbers look like `9000000xxx`, and names are obviously made up.

## 1. Live session checklist

First do SETUP-GUIDE.md steps 1–23. Its step-23 table already covers the end-to-end path, plus checks A–E below. The rest of this section is extra.

### Google side (Apps Script and the Sheet)

- [ ] **Text stays text.** Post fake messages that start with `=1+1`, `+91 90000 00001`, `- Patient Name:` and `12/3`. Each one must appear as literal text in Log and To check, never as a formula or a date.
- [ ] **To check row handling.** Create a To check row, have a retry replace it, then remove the only data row. The tab must stay tidy, with no blank or shifted rows.
- [ ] **Gemini really answered.** The Log's "Gemini answer" cell contains the word `completed`. Google may print it as `"status": "completed"`, with a space.
- [ ] **Gemini failure and retry.**
  1. Rename `GEMINI_API_KEY`. Status should show `Key error`, and Last error should be dated.
  2. Post message B. It should land in To check as `AI unavailable`.
  3. Post message A with a new phone. It should reach Leads through the rules.
  4. Restore the key. Within 30 minutes B's To check row should resolve, and its Log outcome should update.
- [ ] **Same phone, different name** goes to To check. A three-label lead with no phone goes to To check as "Lead but no phone found".
- [ ] **Delete for everyone** on a test lead. The Log gets a `deleted` row, and the Leads row stays.
- [ ] **A reply quoting message A** ("ok noted") adds no new Leads row. The Log's Candidate JSON shows `quotedText`.
- [ ] **Posted date** matches the WhatsApp time, in IST.
- [ ] **deploy:script.** Run `npm run deploy:script` once with a real `.deployment-id`. It should update the same web app URL.
- [ ] **Click paths.** Check that Script Properties is reached with **Edit script properties**, then **Add script property**. Check that Chrome's Memory Saver "Always keep these sites active" path matches the guide.
- [ ] **Consent screen.** The first `setup` run asks for consent, including the email permission.
- [ ] **Lock under load.** Watch for a few days: while the 15-minute timer is retrying Gemini calls, new posts may get `server_error` for a short while. They must still arrive later, because the outbox retries.

### WhatsApp Web side (extension and wa-js 4.8.6)

- [ ] **No traffic out.** DevTools → Network on the WhatsApp tab shows no `analytics.google.com` or `g/collect` requests, and no read receipts are sent.
- [ ] **Unread badges** are unchanged after a catch-up.
- [ ] **Edits.** Edit a test lead. The Leads row updates. This also confirms the edit timestamp units.
- [ ] **Catch-up details.** On messages read during catch-up, check that quoted text and group names come through.
- [ ] **Delete IDs.** The delete's ID matches the original message ID. Check this for both LID and `c.us` style IDs.
- [ ] **Own account.** `getMyUserId().server` is `c.us`.
- [ ] **Mentions.** Run the mention snippet from SETUP-GUIDE step 15. A mentioned, unsaved number is not treated as the patient's phone.
- [ ] **Decrypting messages.** In the same snippet, look for rows that are still decrypting. They must be read once they decrypt.
- [ ] **Long sync.** After a long time offline, watch how long WhatsApp Web shows "syncing". Status should stay green for up to 30 minutes, and there should be no "Broken" email.
- [ ] **Second tab.** Open WhatsApp Web in a second tab and leave the pinned tab on "Use here". Status should go red within about 45 minutes, then green again once you click "Use here".
- [ ] **Morning start after offline hours.**
  - Count the emails that arrive.
  - Check that the clock is right.
  - Check that the night's messages are caught up.
- [ ] **Setup emails.** Count the emails sent between setup and the first "Working". At most one "Stopped" and one "working again" are expected.
- [ ] **Reloading the extension.**
  - After an extension **Reload**, the options page still shows the outbox count and the last heartbeat.
  - Reload the WhatsApp tab after reloading the extension.
- [ ] **Alarms** survive disabling and re-enabling the extension.

## 2. Known limitations (accepted for now)

### Fix soon

- **SETUP-GUIDE.md around line 257** says Status "shows it as loading for 30 minutes". It actually shows **Working**, in green, during that time. This is one line of wording.
- **Phone masking before Gemini.** A number split by a line break or a thin space (U+202F, U+2009) is no longer hidden from Gemini. Typed leads rarely split numbers like this. Fix: give the masking its own, wider pattern (`shared/text.ts`, `apps-script/src/mask.ts`).
- **A false "working again" email while wa-js is broken.** The 2-minute restart can overlap a heartbeat. Fix: keep reporting `error` while a restart that started from an error is still running (`extension/src/page/main.ts`, `processor.ts`).

### Rare, no lead lost

- **A stale decrypting message can hold a group's checkpoint for up to 24 h.** This can happen when a buffered, still-decrypting event is replayed after its decrypted copy was already handled. Fix: skip `hold()` for keys already handled (`processor.ts`).
- **A false Stopped email on some mornings.** If the last check-in before shutdown said `loading`, the first morning check-in can read as Stopped straight away. Fix: start a new loading period when the previous heartbeat is more than 30 minutes old (`apps-script/src/handler.ts`).
- **Throttled tabs.** The 120 s ready wait counts poll steps, not real time, so a throttled tab restarts later. Fix: measure with `Date.now()` (`wa-adapter.ts`).
- **Edits made while offline** to messages posted before the checkpoint are not re-checked. Fix: start catch-up from the checkpoint minus 15 minutes.
- **The 30-day repeat window is measured from now**, not from the message's posted date. This matters only for a very long catch-up.
- **Partial writes.** If Apps Script fails between writing a lead and writing its Log row, a later edit may not find the Leads row, or a stale "AI unavailable" row may sit beside the written lead. The next retry settles it.
- **Long messages.** Cells are cut at 50,000 characters. A cut Candidate JSON can't be retried and keeps a retry slot.
- **More than 50 messages in one second** in a single group: messages past the 50th in that second are skipped.
- **A replaced catch-up run** can send one duplicate. The server removes it.
- **After a re-login without a page reload**, the account can read as wrong until the next settings push.
- **A backward clock jump** on the laptop can delay queued items, or drop a remembered sent ID, which loses only a Log note.

### Visibility and housekeeping

- Flush failures (`timedRun`) and errors inside `recordError` and the retry loop aren't shown in Status. Add `console.error` and a Status note.
- The options page doesn't show why the last flush failed.
- Some `void` promises (`heartbeat`, `flush`, `ensureAlarms`) have no `.catch`.
- The bridge stalls silently if posting to the page ever throws.
- Near-miss text leaves out the quoted text.
- Some Sheet reads are wider than needed (all Log columns on each edit; the whole Message key column per message). This is fine at the current volume.
- Catch-up paging re-scans each chat, so its cost grows quadratically. This is fine at the current volume.
- Code tidy-ups:
  - The `AI_UNAVAILABLE` constant is duplicated.
  - Envelope parsing is duplicated in `bridge.ts` and `main.ts`.
  - `ProcessorDeps.nowSeconds` may be unused.
  - The IST offset and test fixtures are copied in several places; move them to `shared/`.
- Name cleaning is sensitive to Unicode normalisation. It fails safe to To check. Fix: `.normalize('NFC')` first.
- The tune tool doesn't strip a BOM or reject impossible dates, and its command-line output has no test.
- Guide polish:
  - Some steps lack a "what for" or an expected result.
  - In Windows 11, "Open file location" is under **More**.
  - A second `npm install` prints "up to date".
  - Step 15 and step 23 should point to UPDATE-GUIDE "After any code change".
- Missing tests:
  - exactly 30 days apart
  - future-dated rows
  - five or more labels with no phone
  - one message with the same phone and different names
  - a test asserting `repeat_skipped` on cross-posts
  - the onTimer lock-skip path
  - the doPost JSON wrapper
  - an iOS export line with "am"
