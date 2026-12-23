# BotLeads: WhatsApp Lead Capture via Browser Extension — Design

Date: 23 December 2026
Status: Draft, awaiting approval
Background: `WhatsApp_Lead_Capture_Options_Assessment.docx` (this folder), Option 8.

All names and phone numbers in this document are fake.

---

## 1. Intent

The organisation receives patient leads (referrals for assessment and therapy) in many WhatsApp groups that are also used for everyday chat, case updates and team coordination. Today someone has to spot each lead and copy it into a spreadsheet by hand.

The goal is that **every lead appears in a Google Sheet within 10 minutes of being posted, with no manual copying**, while ordinary chat is left out.

The chosen route is a Chrome extension running on a laptop alongside WhatsApp Web. It uses simple rules to pick out messages that might be leads. Those messages go to a Google Apps Script, which asks Gemini (free tier) to confirm the lead and pull out its details, then writes it to the Sheet. Everything the team sees lives in Google Sheets.

## 2. Goals, non-goals, anti-goals

**Goals**
- Leads land in the Leads tab within 10 minutes of posting while the laptop is on.
- Both formatted leads (the "Patient Referral Details" template) and typed leads that don't follow the template are caught.
- Running cost stays at ₹0 for software. The only costs are laptop electricity (₹200–300/month) and the SIM for the dedicated number (~₹200/month).
- If capture stops, someone finds out the same day.

**Non-goals (v1)**
- Photos, PDFs and voice notes. The user confirmed all leads are typed text.
- Leads split across several messages, or shared as contact cards. The user confirmed this never happens: each lead is one complete message.
- Alerts for new leads. There is no Telegram and no notification per lead; the team watches the Leads tab.
- Capture while the laptop is off. Messages posted then are caught up when it comes back on.
- Leads posted before the extension is installed. Capture starts from installation (builder's default; see §10).
- Tracking lead follow-up (called, booked and so on). The Leads tab has exactly the seven columns below.

**Anti-goals: these count as failures even if everything else works**
- The dedicated number sends anything to WhatsApp. That raises the ban risk.
- Leads are silently lost, for example WhatsApp Web logs out and nobody notices for days.
- Made-up data in the Sheet: the AI guessing a city or gender the message doesn't support.
- Extra columns or clutter in the Leads tab.
- Ordinary chat (messages that aren't possible leads) leaving the laptop.

## 3. Constraints

- **Dedicated number.** A dedicated WhatsApp number, used only to feed this system, is a member of every lead group. It is linked to WhatsApp Web on the laptop. It never sends messages. The phone holding its SIM must be opened at least every ~14 days, or WhatsApp logs out linked devices.
- **Unofficial access.** WhatsApp's official API can't read groups the business didn't create, so the extension reads WhatsApp Web's internal message data with an open-source library (WPPConnect `wa-js`). This breaks WhatsApp's Terms of Service. The read-only, dedicated number keeps the risk low but not zero. WhatsApp Web updates can break `wa-js` until the library is updated.
- **Gemini free tier (user's decision).** Google's free-tier terms say submitted content is used to improve Google products, may be read by human reviewers, and that users should "not submit sensitive, confidential, or personal information". The user has accepted this. Mitigation: phone numbers are masked before anything is sent to Gemini (§6.3). Moving to the paid tier, where Google doesn't use prompts to improve its products, must need only a key change. Google publishes no fixed free-tier rate limits; they vary by account and appear in Google AI Studio.
- **Google Apps Script quotas** for a free Google account cover requests to outside services per day, emails per day, and script run time. Check the current figures; expected volume is far below them.
- **Patient data.** Messages contain names and health information. The Digital Personal Data Protection Act, 2023 may apply. Keep data in the Sheet and on the laptop; send Gemini only possible leads, with phones masked.
- **Laptop.** Windows, Chrome, may be switched off at times. The user accepts catch-up on restart.
- **Volume** (to be confirmed): roughly 2,000 messages a day across all groups; possible leads are expected to be tens a day.

## 4. Approaches considered

| # | Approach | Trade-off |
|---|---|---|
| **1 (chosen)** | Rules on the laptop pick out possible leads, Gemini reads every one of them, and rules alone take over if Gemini fails | Tens of Gemini calls a day, within free limits. Gemini fills Gender and Condition on every lead. Keeps working when Gemini doesn't. |
| 2 | Rules alone handle formatted leads; Gemini reads only off-format ones | Fewer Gemini calls, but Gender stays blank on formatted leads (the template has no gender line). |
| 3 | Gemini reads every message | ~2,000 calls a day, likely over the free limit, and sends all group chat to Google. Rejected. |

Rules-only with no AI was also discussed. The user chose to include AI from the start.

## 5. What the team sees (Google Sheet)

One Google Sheet with an Apps Script bound to it.

**Leads tab.** These columns only, in this order:

| Posted date | Patient name | Patient phone | Age | Gender | Condition | City |
|---|---|---|---|---|---|---|

- Posted date: date and time the WhatsApp message was posted, in IST.
- Patient phone: 10 digits, normalised with no +91 or spaces. This is the contact number given in the lead, which may belong to a relative.
- A blank cell means the message didn't say.

**To check tab.** Possible leads that need a person to look at them.

| Posted date | Group | Why it's here | Original message |
|---|---|---|---|

"Why it's here" values: `Gemini unsure`, `AI unavailable`, `Lead but no phone found`, `Same phone, different name`.

**Log tab.** One row per possible lead sent from the extension: WhatsApp message ID, posted date, group, original text, what the rules found, Gemini's raw answer (or the error), and where it went (Leads / To check / ignored / duplicate). Used to check mistakes and to avoid processing the same message twice.

**Status tab.** Updated every 15 minutes.

```
Extension:        ● Working        (red: Stopped / Logged out / Broken - needs update / Wrong WhatsApp account)
Last check-in:    23 Dec, 10:45
Leads today:      7      To check today: 2
Gemini:           OK               (or: Limit reached - using rules only / Key error)
Last error:       —
```

**Settings tab**
- Alert email (default: the Sheet owner's address)
- Dedicated number (the extension works only when this number is the one logged in to WhatsApp Web)
- Expected offline hours (blank by default; for example "22:00–08:00" if the laptop is switched off nightly). No stop or back emails are sent during these hours.
- Gemini model name
- Lead words (the list in §6.1, editable by the user)

The Gemini API key is **not** stored in the Sheet. It goes in the Apps Script's Script Properties.

## 6. How it works

### 6.1 Extension: choosing which messages leave the laptop

For each new group message (and for each message found during catch-up):

0. **Check the account.** If the number logged in to WhatsApp Web isn't the dedicated number in Settings, process nothing and report `wrong_account`. This stops the extension reading someone's personal chats if they log in on that Chrome.
1. **Skip** anything that isn't a typed text message: system messages, contact cards, media without a caption, and so on.
2. **Remove mentions.** Drop any `@` followed by digits, and ignore any number belonging to a user in the message's mention list. An @mention of an unsaved contact shows on screen as a phone number but is stored like this. **Confirm this on real messages before relying on it.**
3. **Normalise** a working copy: lowercase, collapse whitespace, strip `*`, `_` and `~`.
4. **Find phones.** Indian mobile numbers: optional `+91`, `91` or `0`, then 10 digits starting 6–9. Spaces or dashes may appear inside.
5. **Find template labels.** Patient Name, Patient Age, Patient Contact, Referred By (Doctor / Hospital), Price Per Session (₹), Remarks (if any). A label matches if a line starts with text about 85–90% similar to it (allows 1–2 letter typos). Match the full label: "Patient:" must **not** count as "Patient Name". Only known labels mark field boundaries, because values can contain colons, for example `Patient Name: Asha Rao (Mother : Meena Rao)`.
6. **It's a possible lead if:**
   - (a) the heading "Patient Referral Details" is present, or 3 or more labels match; **or**
   - (b) a real phone number remains after step 2 **and** at least 2 lead words appear.

   Default lead words: patient, pt, age, yrs, years, male, female, dr, doctor, hospital, clinic, refer, referral, referred, session, assessment, appointment, book, consult, contact, call, therapy, treatment, diagnosis, complaint. The list is editable in the Settings tab; the extension fetches it at startup and on every check-in.
7. Anything else is ignored and never leaves the laptop.

For each possible lead, the extension also pulls out the fields the rules can read (name, age, phone, remarks) and sends these with the message. They are the fallback if Gemini fails.

**Replies.** If a message replies to (quotes) an earlier message, the rules run on the new text and the quoted text together. Both are sent to Gemini, labelled as "message" and "quoted message".

**Edits and deletions.** The extension also listens for edited messages:
- An edited message is checked again as if it were new.
- If it is a lead now, it is added. If it was already a lead, its Leads row is updated, found through the Log.
- The Apps Script treats message ID + edit time as the unique key, so an edit isn't skipped as "already seen".

Deleted messages are noted in the Log only. Their Leads rows stay, and the team can delete them by hand.

**Language.** v1 assumes English and Hinglish typed in Latin script, which is all that has been seen so far. Leads typed in Devanagari or other scripts aren't supported.

**Near-miss list (laptop only).** For 14 days the extension keeps a list of messages that almost qualified: a phone but only 1 lead word, or 2 labels. The list stays on the laptop and is viewable on the extension's settings page. It is never sent anywhere. During the trial it lets the user spot leads the rules missed, so the rules can be widened.

**Optional tuning from a chat export.** If the user provides a WhatsApp "Export chat" file, a small script on the laptop runs these same rules over it and shows the possible leads, the near-misses and the counts. It is used to tune lead words and thresholds before the live trial, and nothing from the export leaves the laptop.

### 6.2 Extension → Apps Script

The extension POSTs each possible lead to the Apps Script web app with:
- a shared secret
- the WhatsApp message ID
- the group name and posted time
- the original text
- the phones found, the labels found, and the fields the rules pulled out

The Apps Script ignores any message ID already in the Log, so catch-up and retries can safely send a message again.

### 6.3 Apps Script: deciding and writing

1. **Mask phones.** Replace each phone in the text with `[PHONE1]`, `[PHONE2]` and so on, keeping the mapping in the script.
2. **Ask Gemini** for JSON output in this shape. A message can hold more than one patient, so Gemini returns a list:
   ```
   verdict: "lead" | "not_lead" | "unsure"
   reason: short text
   leads: [ { patient_name, age (number or null), gender ("Male" | "Female" | null),
              condition, city, patient_phone_ref ("PHONE1"... or null) } ]
   ```
   Each item in `leads` is routed separately in step 3.
   Instructions to Gemini:
   - Fill a field only from what the message says.
   - **Gender** only from explicit clues: Mr / Mrs / Ms / Miss, he / she, son / daughter (when describing the patient), male / female / M / F. **Never guess it from a name.**
   - **City** only if a place is named.
   - **Condition** from Remarks, diagnosis or complaint.
   - A case update about an existing patient is `not_lead`. A request to contact, book or assess someone is `lead`.
3. **Route the answer:**
   - `lead` with a phone not already in Leads → new Leads row.
   - Same phone and a similar patient name in Leads within the last 30 days → skipped as a repeat, for example the same lead posted in several groups (noted in the Log).
   - Same phone but a different patient name within 30 days → To check, `Same phone, different name`. This catches a second family member who shares the number.
   - Same phone, but the earlier row is more than 30 days old → new Leads row (a re-referral).
   - `lead` without a phone → To check, `Lead but no phone found`.
   - `unsure` → To check, `Gemini unsure`.
   - `not_lead` → Log only.
4. **If Gemini fails** (limit reached, server error, timeout, unreadable answer, key rejected):
   - Messages with 5–6 labels and a phone → Leads, using the fields the rules pulled out. Condition comes from Remarks; Gender and City stay blank.
   - Everything else → To check, `AI unavailable`.
   - The Status tab shows the Gemini state.
   - A 15-minute timed run retries `AI unavailable` items with Gemini and moves them if Gemini now answers.
5. Every possible lead gets a Log row.

### 6.4 Catch-up after downtime

- The extension saves a checkpoint per group (the last message it processed) in the extension's own storage.
- When WhatsApp Web is ready again (after a laptop restart, Chrome restart or reconnect), the extension goes through each group from its checkpoint, oldest first, then switches to live messages.
- On first install, the checkpoint is the install time.
- Limit: after a long gap, WhatsApp Web may not have every older message available. Best effort, and the Log shows what was processed.

### 6.5 Stopped-working detection

- **Every 15 minutes** the extension checks in with its state: `ready`, `logged_out`, `loading`, or `error`. Use `error` when `wa-js` can't reach WhatsApp Web's internals, which usually means a WhatsApp Web update broke it.
- **A 15-minute timed run** in the Apps Script sets the Status tab:
  - No check-in for 60 minutes → **Stopped**
  - `logged_out` → **Logged out**
  - `error` → **Broken – needs update**
  - `wrong_account` → **Wrong WhatsApp account**
  - Otherwise → **Working**
- **Email** (Gmail via Apps Script, to the Settings address): one email when Status turns red, one when it's back to Working. No repeat emails while it stays red. **Stopped** emails are not sent during the expected offline hours in Settings. **Logged out**, **Broken** and **Wrong WhatsApp account** emails are sent at any time.

## 7. Safety rules for the extension

- **Never call any `wa-js` function that sends, reacts, marks as read, or changes anything.** Read only. Avoid opening chats in a way that sends read receipts where possible.
- Bundle a pinned `wa-js` version inside the extension (Manifest V3 doesn't allow loading code remotely). Updating it means installing a new extension build.
- The extension's settings page holds only the Apps Script URL and the shared secret.

**Installing and updating (user confirmed: the user maintains it)**
- The extension is installed from a folder on the laptop using Chrome's "Load unpacked" (Developer mode).
- It is **not** published on the Chrome Web Store: review would delay every fix and might reject an extension that reads WhatsApp.
- When Status shows "Broken – needs update", the user fixes it with Claude Code's help: update `wa-js`, rebuild, test against the rule tests, then click "Reload" on the extension in Chrome.
- Provide a single update command that updates `wa-js`, rebuilds and runs the tests, plus a one-page update guide in the project folder.
- The alert email (all stop, logout, broken and wrong-account emails) goes to the user.

## 8. Laptop setup (one-time checklist)

- Chrome opens when Windows signs in, with WhatsApp Web as a pinned tab.
- Windows power settings: never sleep while plugged in. Set Windows Update active hours so restarts happen at night.
- Keep only one WhatsApp Web tab open (WhatsApp allows one active session per browser).
- Open the phone with the dedicated SIM at least every two weeks.

## 9. Testing and success

- **Rule tests** use fake messages shaped like the real examples the user shared:
  - a formatted lead missing "Referred By", with the name field holding "(Mother : …)"
  - an "*Update*" message with "*Patient*:" and "*Diagnosis:*" labels and no phone
  - an off-format lead with an @mention, a standalone phone number, and the words "contact / call / assessment"
  - a chat message with only a mention
- **Apps Script tests** send fake possible leads to a copy of the Sheet, covering each route in §6.3 and the Gemini-failure path.
- **First live check:** confirm on one real group how mentions are stored (§6.1 step 2) before relying on that rule.
- **Live trial:** two weeks on the real groups.

**Success:** during the trial, every lead the team sees in the groups is in Leads or To check, no chat rows reach Leads, and To check averages 5 or fewer items a day.

## 10. Calls made by the designer (not yet confirmed by the user)

- Watch every group the dedicated number is in.
- Repeats: same phone and similar name within 30 days are skipped; same phone with a different name goes to To check; same phone after 30 days is a new row (§6.3).
- Gemini's `lead` answers go straight into Leads (user confirmed); `unsure` goes to To check (user confirmed). `lead` without a phone goes to To check (designer).
- Capture starts at installation; no back-filling of older messages.
- A Log tab and a Settings tab, in addition to the user's Leads, To check and Status tabs.
- "Expected offline hours" setting so a laptop that's switched off nightly doesn't send stop and back emails every day.
- Account check: the extension works only when the dedicated number is logged in.
- Replies are read together with the quoted message; one message can produce several leads.
- Edited messages are re-checked and their rows updated; deleted messages leave their rows in place.
- English and Hinglish in Latin script only.
- A laptop-only near-miss list, and an optional laptop-only tuning run over a chat export.

## 11. Left to the builder

- Extension structure (content script, page-context injection, service worker) and how to reach the Apps Script.
- Fuzzy-matching method and exact threshold within the stated range.
- The exact Gemini prompt wording, and which free-tier Flash or Flash-Lite model to use, based on the account's limits in AI Studio.
- Retry and back-off timing within the 10-minute goal.
- Project layout, build tooling and test framework.
