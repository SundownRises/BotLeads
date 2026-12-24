# How BotLeads works

BotLeads copies patient leads from WhatsApp groups into a Google Sheet, so nobody has to copy them by hand. A Chrome extension on a laptop watches WhatsApp Web and picks out messages that look like leads. It sends those messages to a script attached to the Google Sheet. The script asks Gemini to check each one and pull out the patient's details, then writes the lead into the Sheet.

## The parts

```
 WhatsApp groups
      │  (the dedicated number is a member of every group)
      ▼
 Laptop: Chrome + WhatsApp Web + BotLeads extension   ← reads only, never sends
      │  (only possible leads leave the laptop)
      ▼
 Google Apps Script (attached to the Sheet)  ──►  Gemini (checks the lead, fills in details)
      │
      ▼
 Google Sheet: Leads · To check · Log · Status · Settings
```

- **The dedicated WhatsApp number.** A separate number, used only for BotLeads, that is a member of every lead group. It never sends anything. Open the phone that holds its SIM at least every two weeks, or WhatsApp logs out WhatsApp Web.
- **The laptop.** Chrome stays open with WhatsApp Web logged in to the dedicated number, and the BotLeads extension runs alongside it.
- **The Apps Script.** A small program attached to the Google Sheet. It runs on Google's servers, not on the laptop. It decides what each possible lead is and writes it into the Sheet.
- **Gemini.** Google's AI. The script asks it whether a message is a lead and what the patient's details are.
- **The Google Sheet.** Everything the team sees.

## The Sheet's tabs

| Tab | What it holds |
|---|---|
| **Leads** | One row per lead: posted date, patient name, patient phone, age, gender, condition, city. A blank cell means the message didn't say. |
| **To check** | Possible leads a person should look at, with the reason and the original message. |
| **Log** | Every possible lead the extension sent, with Gemini's answer and where it went. Use it to trace mistakes. |
| **Status** | Whether the extension is working, when it last checked in, and today's counts. |
| **Settings** | The alert email, the dedicated number, expected offline hours, the Gemini model and the lead words. |

## What happens to one message

**1. Someone posts in a group.** The dedicated number is in that group, so the message shows up in WhatsApp Web on the laptop.

**2. The extension reads it.** It doesn't read the screen. It reads WhatsApp Web's own message data, using an open-source library called wa-js.

**3. Simple rules decide whether it could be a lead.** A message is a "possible lead" if either:
- it has the heading **"Patient Referral Details"**, or at least 3 of the template labels (Patient Name, Patient Age, Patient Contact, Referred By, Price Per Session, Remarks). Small typos are allowed.
- or it has a real 10-digit mobile number **and** at least 2 lead words, such as *patient, doctor, referral, assessment* or *call*. The full list is in the Settings tab, and you can edit it there.

@mentions are removed first, so a mentioned contact's number isn't mistaken for a patient's phone. **Everything else is ignored and never leaves the laptop.**

**4. The extension sends it to Google.** The possible lead first goes into a queue on the laptop, called the outbox. From there it is sent to the Apps Script, at most 10 a minute. If the internet or Google is down, it stays in the outbox and is tried again after 1, 2, 5, 10 and 15 minutes, then every 15 minutes until it gets through. Nothing is lost.

**5. The Apps Script hides the phone numbers.** Each number is replaced with a tag like `[PHONE1]`, so Gemini never sees the real numbers. The script keeps track of which tag stands for which number.

**6. Gemini reads the message.** It answers **lead**, **not lead** or **unsure**, and fills in the name, age, gender, condition and city. It is told to use only what the message actually says. For example, it never guesses gender from a name, and it fills in a city only if the message names a place.

**7. The script files the result:**

| Result | Where it goes |
|---|---|
| A lead with a phone that isn't already in Leads | **Leads** tab |
| The same phone and a similar name within 30 days (for example, the same lead posted in several groups) | Skipped as a repeat, noted in the Log |
| The same phone but a different name within 30 days | **To check** ("Same phone, different name") |
| The same phone, but the earlier lead is more than 30 days old | **Leads** tab, as a new referral |
| A lead with no phone | **To check** ("Lead but no phone found") |
| Gemini is unsure | **To check** ("Gemini unsure") |
| Not a lead | **Log** only |

Every possible lead also gets a row in the **Log** tab.

## Other kinds of message

- **One message, several patients.** Each patient is filed separately.
- **Replies.** A reply is read together with the message it quotes.
- **Edits.** An edited message is checked again. If it is a lead now, it is added. If it was already a lead, its Leads row is updated.
- **Deletes.** A deleted message is noted in the Log. Its Leads row stays, and you can delete that row by hand.
- **Near misses.** Some messages almost qualify, for example a phone with only one lead word. They are kept for 14 days on the laptop only, and you can see them on the extension's options page. Use them to spot leads the rules missed, so the lead words can be widened.

## When something goes wrong

- **The laptop is off.** The extension remembers the last message it handled in each group. When the laptop is back on, it catches up from there, oldest first. After a very long gap, WhatsApp Web may no longer have every older message.
- **Gemini is down or over its free limit.** A message that follows the template well (5 or 6 labels, a phone and one patient) still goes into Leads, using the details the rules read. Gender and city stay blank. Everything else goes to To check as "AI unavailable", and the script tries Gemini again every 15 minutes. When Gemini answers, the row moves to where it belongs.
- **WhatsApp Web logs out, or a WhatsApp update breaks wa-js.** The extension checks in every 15 minutes, and the Status tab is updated every 15 minutes. The Status tab turns red:

  | Status | Meaning |
  |---|---|
  | Stopped | No check-in for 60 minutes: the laptop, Chrome or the WhatsApp tab is off. |
  | Logged out | WhatsApp Web needs the QR code scanned again. |
  | Broken – needs update | WhatsApp Web has changed. Follow [UPDATE-GUIDE.md](UPDATE-GUIDE.md). |
  | Wrong WhatsApp account | A number other than the dedicated one is logged in. The extension reads nothing until that's fixed. |

  An email goes to the alert address when it turns red, and another when it's working again. It doesn't repeat while it stays red. "Stopped" and "working again" emails aren't sent during the expected offline hours set in Settings.

## What stays private, and the risks

- Only possible leads leave the laptop. Ordinary chat never does.
- Phone numbers are hidden before Gemini sees a message. **Names and health details are not hidden.** BotLeads uses Gemini's free tier, where Google may use what it's sent to improve its products and people at Google may read it.
- The extension only reads. It never sends a message, reacts, or marks anything as read. That keeps the risk of the number being banned low, but not zero: reading WhatsApp Web this way is against WhatsApp's terms.

## What it doesn't do

- Read photos, PDFs or voice notes. It reads typed text only.
- Read leads typed in Devanagari or other non-Latin scripts. English and Hinglish typed in Latin letters work.
- Send an alert for each new lead. The team watches the Leads tab.
- Capture anything while the laptop is off. Those messages are caught up when it comes back on.
- Pick up leads posted before the extension was installed.

## Where to find it in the code

| Part | Files |
|---|---|
| Reading WhatsApp Web | [extension/src/page/wa-adapter.ts](../extension/src/page/wa-adapter.ts), [extension/src/page/processor.ts](../extension/src/page/processor.ts) |
| The rules (possible lead or not) | [shared/classify.ts](../shared/classify.ts), [shared/labels.ts](../shared/labels.ts), [shared/text.ts](../shared/text.ts) |
| The outbox and sending to Google | [extension/src/background/worker-core.ts](../extension/src/background/worker-core.ts), [extension/src/background/outbox.ts](../extension/src/background/outbox.ts) |
| Hiding phone numbers | [apps-script/src/mask.ts](../apps-script/src/mask.ts) |
| Asking Gemini | [apps-script/src/gemini.ts](../apps-script/src/gemini.ts) |
| Filing the result | [apps-script/src/route.ts](../apps-script/src/route.ts), [apps-script/src/handler.ts](../apps-script/src/handler.ts) |
| Status tab and emails | [apps-script/src/status.ts](../apps-script/src/status.ts) |

## Related guides

- [SETUP-GUIDE.md](SETUP-GUIDE.md): setting BotLeads up from scratch.
- [UPDATE-GUIDE.md](UPDATE-GUIDE.md): fixing it when Status says "Broken – needs update".
- [FOLLOW-UPS.md](FOLLOW-UPS.md): checks for the first live session, and known limitations.
- [2026-12-23-botleads-browser-extension-design.md](2026-12-23-botleads-browser-extension-design.md): the full design and the reasons behind it.
