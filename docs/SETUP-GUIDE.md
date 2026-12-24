# BotLeads setup guide

This guide sets BotLeads up from scratch on the laptop that will run it. When you've finished, leads posted in your WhatsApp groups show up in a Google Sheet within a few minutes.

**Moving BotLeads to a new laptop?** To keep using the Sheet you already have, follow "Moving to a new laptop" at the end of this guide instead. It skips the steps that make a new Sheet.

You need:
- the Windows laptop that will stay on, with Google Chrome and VS Code
- the GitHub account that owns the private BotLeads repository (the code is downloaded from there)
- the Google account that should own the Sheet (alert emails go to it)
- the dedicated phone (the WhatsApp number used only for BotLeads), and your own phone
- about an hour

**How to run a command.** Open a terminal in the BotLeads folder (in VS Code: **Terminal → New Terminal**). Type the command exactly as shown and press Enter. You can also ask Claude Code to run a command for you, unless the step says to run it yourself. If PowerShell says "running scripts is disabled on this system", switch to **Command Prompt** (use the arrow next to the **+** in VS Code's terminal panel) and try again.

## Before you start: secrets and privacy

Two values are secret. Never paste either one into a chat (Claude Code included) or into any file in this folder.
- **The Gemini API key.** It goes in one place only: the script's Script Properties, as `GEMINI_API_KEY` (step 8). Never put it in the Sheet.
- **The shared secret.** `setup` creates it (step 7). It goes in one place only: the extension's options page (step 13).

The code lives in a private GitHub repository. Keep it private, and keep secrets and real data out of it. Git already ignores the files that tie BotLeads to your accounts (`.clasp.json`, `.deployment-id`) and the `exports` folder, so none of them reach GitHub. The Google login (step 4) is saved in your Windows user folder, outside BotLeads.

Privacy, in plain words:
- BotLeads uses Gemini's free tier. Google may use what it's sent to improve its products, and people at Google may read it. Phone numbers are hidden before anything is sent, but names and health details are not. That's why **every test uses fake data**: made-up names, and phone numbers like 9000000001.
- WhatsApp chat exports go only in the `exports` folder, which git ignores (step 22). If the BotLeads folder is inside OneDrive, OneDrive may still copy them to the cloud. Delete each export and its report when you've finished with them.
- Never ask Claude Code to open a real chat, a chat export, a tuning report or the near-miss list. Describe what you see using made-up text instead.

**If the BotLeads folder is inside OneDrive** (on the first laptop it is, under Documents): OneDrive can swap a file it has copied to the cloud for an online-only placeholder, and then the laptop can't read it while offline. Chrome loads the extension from `dist`, and the tune tool reads `exports`, so in File Explorer right-click each of the `dist` and `exports` folders and choose **Always keep on this device**. Or move the whole BotLeads folder out of OneDrive, for example to `C:\BotLeads`. Either way, the cloud-copy point above still applies to anything inside OneDrive.

## Part 1: The laptop tools

### 0. Get the BotLeads code

What it's for: it downloads BotLeads from its private GitHub repository onto this laptop. Skip it if the BotLeads folder is already on this laptop.

1. If VS Code isn't on this laptop, install it from https://code.visualstudio.com.
2. Install Git: go to https://git-scm.com/download/win, run the installer and accept the defaults.
3. Open a new terminal (Command Prompt from the Start menu is fine; it doesn't matter which folder it's in) and run:
   `git clone https://github.com/SundownRises/BotLeads.git C:\BotLeads`
4. Git asks you to sign in to GitHub. Sign in with the account that owns the repository, in the browser window it opens.
5. In VS Code, choose **File → Open Folder…** and open `C:\BotLeads`. From now on, run every command in a terminal opened there.

You should see `Cloning into 'C:\BotLeads'...` and then `done`. `C:\BotLeads` is outside OneDrive, so the OneDrive note above doesn't apply. The folder holds the code and these guides but no secrets and no account links: you make those in the steps below.

### 1. Install Node.js

What it's for: Node runs the build, the tests, and the tool that uploads the script to Google.

1. Go to https://nodejs.org and download the **LTS** installer for Windows.
2. Run the installer and accept the defaults.
3. Open a new terminal and run `node --version`.

You should see `v22.12.0` or higher (v24 and v26 are fine).

### 2. Install BotLeads' packages

What it's for: it downloads wa-js (the library that reads WhatsApp Web), clasp (Google's upload tool) and the build tools into `node_modules`.

1. In the BotLeads folder, run `npm install`.
2. Then run `npm test`.

You should see `added … packages` after the first command. After the second you should see `Test Files … passed`, with nothing failed.

If the first command also warns that `esbuild` has install scripts "not yet covered by allowScripts", that's fine. The build works without that script.

## Part 2: The Google side (Sheet and script)

Use the same Google account all through this part.

### 3. Turn on the Apps Script API

What it's for: it lets clasp create and update the script for you.

1. Go to https://script.google.com/home/usersettings.
2. Switch **Google Apps Script API** to **On**.

### 4. Log clasp in to Google

What it's for: it gives clasp permission to manage your Apps Script projects.

1. Run this one yourself in a terminal, because it opens your browser: `npx clasp login`
2. Choose the Google account, then click **Allow**.

You should see `You are logged in as …` in the terminal, with your email address. The login is saved in your Windows user folder, not in BotLeads.

### 5. Create the Sheet and its script

What it's for: it makes a new Google Sheet called BotLeads in your Drive, with an empty script attached.

1. Run this once only: `npx clasp create --type sheets --title "BotLeads" --rootDir dist/apps-script`

   You should see `Created new document: https://drive.google.com/open?id=…` (that link is your Sheet) and `Created new script: …`. A new file, `.clasp.json`, appears in the BotLeads folder.
2. Open `.clasp.json`. It should contain a `scriptId` and `"rootDir": "dist\\apps-script"` (or `"dist/apps-script"`; both mean the same folder).
3. Keep this file: clasp needs it to find your script. Git ignores it, so it stays on this laptop and never reaches GitHub. If you lose it, "Moving to a new laptop" (step 4 of that list) shows how to make it again.

If it says `Project file already exists`, the Sheet was created earlier. Skip this step.

### 6. Upload the code

What it's for: it builds BotLeads' Apps Script code and uploads it to the script.

1. Run `npm run push:script`.

You should see `Pushed 2 files`, listing `appsscript.json` and `Code.js` from `dist/apps-script`.

### 7. Run setup once

What it's for: it creates the Sheet's tabs and settings, sets the Sheet to India time, creates the shared secret, and starts the 15-minute timer.

1. Run `npx clasp open-script`. The Apps Script editor opens in your browser.
2. In the toolbar, choose **setup** in the function menu, then click **Run**.
3. The first time, Google asks for permission. Click **Review permissions** and choose your account. If you see "Google hasn't verified this app", click **Advanced**, then **Go to BotLeads (unsafe)**. This is your own script, so that warning is expected.
4. Google lists what the script may do. If there are tick boxes, tick **Select all**. Then click **Allow**. The script asks to:
   - see and edit the spreadsheet it's attached to (for the tabs)
   - connect to an external service (Gemini)
   - send email as you (the alerts)
   - run when you're not there (the 15-minute timer)
   - see your email address. This is what lets setup fill in the alert email for you.

If nothing seems to happen after you allow, click **Run** again.

You should see this in the Execution log: `BotLeads is set up. The shared secret for the extension's options page is: …`. The Sheet now has the tabs Leads, To check, Log, Status and Settings.

Don't copy the secret anywhere now. In step 13 you'll copy it straight into the options page. You can see it again at any time under **Project Settings → Script Properties → SHARED_SECRET**.

If the log says `Your email address could not be read`, type your email into the Settings tab, next to **Alert email**.

### 8. Add the Gemini key

What it's for: it lets the script ask Gemini to confirm each possible lead.

1. Go to Google AI Studio (https://aistudio.google.com) and sign in. Choose **Get API key**, then **Create API key**, and copy the key.
2. In the Apps Script editor, click **Project Settings** (the gear icon on the left).
3. Under **Script Properties**, click **Edit script properties**, then **Add script property**. For Property, type `GEMINI_API_KEY`. For Value, paste the key. Click **Save script properties**.

You should see `GEMINI_API_KEY` in the list, next to `SHARED_SECRET`. Leave the other properties alone.

The key goes here and nowhere else: not in the Sheet, not in a chat, and not in a file.

### 9. Fill in the Settings tab

What it's for: it tells BotLeads which WhatsApp number is the dedicated one, and when the laptop is switched off on purpose.

Do this before Part 3. Until the Sheet knows the dedicated number, the extension reports **Wrong WhatsApp account**, and that sends you an alert email.

1. Open the Sheet: run `npx clasp open-container`, or use the link from step 5.
2. Go to the **Settings** tab and fill in column B:

| Setting | What to put |
|---|---|
| Alert email | setup already filled in your email. Change it if alerts should go to someone else. |
| Dedicated number | The dedicated number's 10 digits, without +91 or spaces. |
| Expected offline hours | Leave it blank if the laptop stays on. If it's switched off every night, type the hours in 24-hour India time, like `22:00-08:00`. No Stopped or back emails are sent during these hours. |
| Gemini model | Leave it as `gemini-3.5-flash-lite`. |
| Lead words | Leave it as it is for now. You can edit the comma-separated list later. |

The extension picks up changes made here within 15 minutes.

### 10. Make the web app

What it's for: it gives the script a web address, and the extension sends possible leads to it.

1. Run this once only: `npx clasp create-deployment -d "BotLeads web app"`

You should see `Deployed AKfy… @1`. The long word after `Deployed` is the **deployment ID**. Your web app URL is:

`https://script.google.com/macros/s/<deployment ID>/exec`

Don't run `create-deployment` again later, because that makes a second web app with a new URL. After any code change, use `npm run deploy:script` instead (see "After any code change" in `docs/UPDATE-GUIDE.md`). It keeps this URL.

### 11. Save the deployment ID

What it's for: `npm run deploy:script` reads the ID from this file, so it updates this same web app.

1. Create a file called `.deployment-id` in the BotLeads folder. The name starts with a dot and doesn't end in `.txt`. In VS Code, right-click an empty space in the file list on the left, choose **New File…** and type `.deployment-id`. Or ask Claude Code to save the ID in `.deployment-id` for you.
2. Paste the deployment ID as the only line, and save.

Git ignores this file. Don't write the ID into these guides or into any other file in the repository.

If you lose the ID, run `npx clasp list-deployments` and use the ID that isn't marked `@HEAD`.

## Part 3: The Chrome side

### 12. Load the extension

What it's for: it installs BotLeads in Chrome from the folder the build made.

1. In Chrome, open `chrome://extensions`.
2. Switch on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `dist\extension` folder inside BotLeads.

You should see a **BotLeads** card for version 1.0.0, with no red **Errors** button.

Never click **Remove** on the BotLeads card. Removing the extension deletes the possible leads it hasn't sent yet and the checkpoints it catches up from. To load a new build, click **Reload** (the circular arrow) instead. That's the safe button.

### 13. Connect the extension to the web app

What it's for: it tells the extension where to send possible leads, and proves it's allowed to send them.

1. On the BotLeads card, click **Details**, then **Extension options**.
2. In **Web app URL**, paste your URL from step 10.
3. In **Shared secret**, paste the secret. Copy it from the Apps Script editor, under **Project Settings → Script Properties → SHARED_SECRET**.
4. Click **Save**.

You should see `Saved. The extension checks in now.` Until WhatsApp Web is open (next step), **Last heartbeat** says `not OK: No WhatsApp Web tab answered…`. That's expected.

### 14. Log WhatsApp Web in on the dedicated number

What it's for: the extension reads the groups through this tab.

1. In Chrome, open https://web.whatsapp.com. If it was already open, reload the tab (F5). A tab that was open before only gets the extension after a reload.
2. On the **dedicated phone**, open WhatsApp, go to **Linked devices**, tap **Link a device**, and scan the QR code on the laptop.
3. Wait until the chats have loaded.

Make sure the dedicated number is the one logged in, not your own.

### 15. Check what WhatsApp Web gives the extension

What it's for: it confirms, on real messages, how WhatsApp stores @mentions, replies and edits. The rules depend on this. The check prints only yes/no values and counts, never message text.

1. On the WhatsApp Web tab, press F12 and open the **Console** tab.
2. If Chrome warns you about pasting, type `allow pasting` and press Enter.
3. Paste this and press Enter:

   ```js
   const g = (await WPP.chat.list({ onlyGroups: true, ignoreGroupMetadata: true }))[0];
   const ms = await WPP.chat.getMessages(g.id, { count: 30 });
   console.table(ms.map(m => ({ type: m.type, hasBody: !!m.body, hasCaption: !!m.caption, atDigits: /@\d+/.test(m.body ?? ''),
     mentions: (m.mentionedJidList ?? []).length, mentionServer: m.mentionedJidList?.[0]?.server, quoted: !!m.quotedMsg,
     quotedHasText: !!(m.quotedMsg?.body || m.quotedMsg?.caption), edited: !!m.latestEditMsgKey, editTs: typeof m.latestEditSenderTimestampMs,
     idHasGroup: String(m.id?._serialized).includes('@g.us') })));
   console.log({ groupHasName: !!g.name, mode: WPP.conn.getStreamData().mode, meServer: WPP.conn.getMyUserId()?.server, full: WPP.isFullReady });
   ```

You should see a table, with one more line below it. The table covers the last 30 messages of the group that's first in WhatsApp's list, usually the one with the newest message. Check that:
- every row where `mentions` is above 0 has `atDigits` set to true
- on rows where `edited` is true, `editTs` is `number`
- on rows where `quoted` is true, `quotedHasText` is true
- `idHasGroup` is true on every row
- the last line shows `groupHasName: true`, `meServer: 'c.us'`, `mode: 'MAIN'` and `full: true`

Tell Claude Code what the table shows (it holds no message text), and also what `mentionServer` says (`c.us` or `lid`). If any check above fails, sort it out with Claude Code before going on. If no row has an @mention, an edit or a reply, run the snippet again after step 23, when the test group is the newest.

### 16. Check that Status says Working

Allow up to 30 minutes. The extension checks in every 15 minutes, and the Status tab is updated every 15 minutes, so it can take two rounds. Then you should see both of these:
- the options page shows **Last heartbeat** as a time, followed by `IST, OK`
- the Sheet's **Status** tab shows **Working** in green

If Status shows something else, see the table in `docs/UPDATE-GUIDE.md`.

## Part 4: Keep the laptop ready (one-time checklist)

What it's for: BotLeads only sees messages while the laptop is awake and Chrome and WhatsApp Web are running.

### 17. Chrome opens at sign-in, with WhatsApp Web pinned and always active

1. Right-click the WhatsApp Web tab and choose **Pin**.
2. In Chrome's **Settings → On startup**, choose **Continue where you left off**, so the pinned tab comes back.
3. Press **Windows key + R**, type `shell:startup` and press Enter. A folder opens. Put a Chrome shortcut in it: in the Start menu, right-click Chrome, choose **Open file location**, and copy the Chrome shortcut into the startup folder.
4. In Chrome's **Settings → Performance**, find **Always keep these sites active** and click **Add**. Type `web.whatsapp.com` and click **Add**. Otherwise Chrome's Memory Saver may put the WhatsApp Web tab to sleep when it's in the background, and a sleeping tab reads nothing.

Now Chrome starts when you sign in to Windows. After a restart, someone still has to sign in to Windows before Chrome starts. Until then, Status shows Stopped.

### 18. Never sleep while plugged in

1. Go to **Settings → System → Power & battery → Screen, sleep & hibernate timeouts**. Set "When plugged in, put my device to sleep after" to **Never**. The screen can still turn off.
2. If the lid will be closed, go to **Control Panel → Power Options → Choose what closing the lid does**. Set "When plugged in" to **Do nothing**.

### 19. Windows Update restarts at night

Go to **Settings → Windows Update → Advanced options → Active hours**. Set the hours to cover the day, for example 8:00 AM to 11:00 PM. Windows avoids restarting during active hours.

### 20. Keep only one WhatsApp Web tab

WhatsApp Web allows one active tab per browser. If you see "WhatsApp is open in another window", close the other tab or window and click **Use here** in the pinned tab. A tab left on that screen receives nothing. Status shows it as loading for 30 minutes, then as Stopped.

### 21. Open the dedicated phone every 2 weeks

WhatsApp logs out linked devices when the phone hasn't been used for about 14 days. Keep the phone charged and online, and open WhatsApp on it at least every 2 weeks (a calendar reminder helps).

Never send, reply or react from the dedicated number, on the phone or on the laptop.

## Part 5: Tune the rules with a chat export (optional)

### 22. Run the rules over a chat export

What it's for: it runs the rules over a real group's history, on the laptop, so you can spot leads they would miss. The tune tool sends nothing anywhere, but see the OneDrive note under "Before you start": OneDrive may still copy the export to the cloud.

1. On a phone that's in the group, open the group, tap **⋮**, then **More → Export chat → Without media**. On an iPhone, tap the group name, then **Export Chat → Without Media**.
2. Move the file to the laptop, into the `exports` folder inside BotLeads (create the folder if it isn't there). If you got a `.zip` file, unzip it and use the `.txt` file inside.
3. Rename the file to a short name without spaces, like `group1.txt`.
4. Run `npm run tune -- exports/group1.txt`.

You should see three counts in the terminal: `Messages`, `Possible leads` and `Near misses`. A report called `exports/group1.txt.report.html` appears next to the export. Open it in Chrome to see the possible leads and the near misses. This run uses the built-in lead words, not the list in your Settings tab.

The export and the report contain real messages. Keep them in `exports/`, which git ignores. Don't paste them into Claude Code or any other chat, and delete them when you've finished. To change the rules, describe what was missed to Claude Code using made-up names and numbers. The rules run both in the extension and in the Apps Script (which hides phone numbers before Gemini sees them), so both need the new code. After Claude Code has changed them, follow "After any code change" in `docs/UPDATE-GUIDE.md`: run `npm run deploy:script`, then reload the extension and the WhatsApp Web tab.

## Part 6: End-to-end check (fake data only)

### 23. Post test messages and check the Sheet

What it's for: it proves the whole path works, from a WhatsApp post to a row in the Sheet. Run it again after any big change.

**Fake-data rules**
- Post only the messages below, or ones you make up the same way: invented names, and phone numbers that start with 9000000, like 9000000001.
- Never post or forward a real lead, or any real patient's details, into the test groups.
- Post from your own phone, never from the dedicated number.
- Keep exactly two members in the test groups: your own number and the dedicated number.
- When you've finished, delete the test rows from Leads and To check. Leave the Log as it is.

**Get ready**
1. On your own phone, create a group called **BotLeads Test** and add the dedicated number. Then create a second group, **BotLeads Test 2**, with the same two members. Keep both groups for later checks.
2. Get the messages below onto your phone (for example, email them to yourself), so you can paste each one into a group.

**Message A: a formatted lead**
```
*Patient Referral Details*

Patient Name: Asha Rao (Mother : Meena Rao)
Patient Age:25
Patient Contact: 9000000001
Price Per Session (₹): 2000
Remarks (if any): sleep disturbance
```

**Message B: an off-format lead.** After pasting, delete `@919000000099`. In its place, type `@` and pick the dedicated number from the list, so it becomes a real mention.
```
Hi team ,
@919000000099
Pls contact Mr Ravi as he called me yesterday night to Book assessment for today.
Kindly call and arrange Assessment .

9000000002
Son of Mr Ravi, contact on this number pls.

@all FYI
```

**Message C: a case update**
```
Hi sir,

*Update*

*Patient*: Ravi Kumar
*Diagnosis:* Severe Depression with Mild Anxiety

*Baseline Assessment Date*: 22 Dec 2026
*Anxiety Score:* 21 (mild to moderate)
*Depression Score:* 21 (severe)

The patient has been thoroughly psychoeducated about EASE treatment.
```

**Message D: chat with only a mention.** Replace `@919000000098` with a real mention of the dedicated number, the same way as in B.
```
@919000000098 please check this and call me
```

**Message E: a near miss**
```
pls call 9000000006 when free
```

**Message F: a lead with no phone (3 labels)**
```
Patient Name: Neha Test
Patient Age: 30
Remarks (if any): back pain, wants an assessment
```

**The check.** Do the rows in order. Every post goes in BotLeads Test, unless the row says otherwise. After each post, check the Sheet within 2 minutes. The **Outcome** column of the Log tab shows what happened to each possible lead. Posted dates are shown in India time.

| # | Post this (from your own phone) | You should see |
|---|---|---|
| 1 | A, in BotLeads Test | A new Leads row. Patient name is `Asha Rao (Mother : Meena Rao)` or `Asha Rao`, phone `9000000001`, age `25`, condition `sleep disturbance`, City blank. Gender is blank, because the message gives no clue and Gemini must not guess from a name. The Log shows `lead_added`. |
| 2 | A again, in BotLeads Test 2 | No new Leads row. The Log shows `repeat_skipped`. |
| 3 | B with its real mention, in BotLeads Test | Either a Leads row with phone `9000000002`, or a To check row marked `Gemini unsure`. The dedicated number never appears as a phone. |
| 4 | C, then D with its real mention | Nothing in Leads or To check, and no Log row. D isn't in the options page's near-miss table either. If it is, mentions aren't being removed: tell Claude Code. |
| 5 | E | Nothing in the Sheet. It appears in the options page's **Near misses** table, with reason `phone + 1 lead word`. |
| 6 | Turn off the laptop's Wi-Fi. Post A with the phone changed to `9000000011`. Then turn the Wi-Fi back on. | The row arrives within about 2 minutes of the laptop reconnecting. |
| 7 | Close Chrome (every window). Post A with the phone changed to `9000000012`. Then reopen Chrome and WhatsApp Web. | The row arrives after catch-up, a few minutes after WhatsApp Web has loaded. |
| 8 | Within 15 minutes of the row 7 post, edit that message on your phone (press and hold it, then **Edit**). Change `Patient Age:25` to `Patient Age:26`. | The Age in the `9000000012` row changes to 26. The Log shows `lead_updated`. |
| 9 | Nothing to post. In the Log tab, look at the **Gemini answer** cell of the row 1 post (A). | It holds `"status":"completed"`, so Gemini really read the message. If it starts `Gemini error (`, the row came from the rules alone: see the paragraph below the table. |
| 10 | In the Apps Script editor, go to **Project Settings → Script Properties**, click **Edit script properties**, rename `GEMINI_API_KEY` to `GEMINI_API_KEY_OFF` and click **Save script properties**. Post B. Then post A with the phone changed to `9000000013`. | B goes to To check marked `AI unavailable`. A's new row reaches Leads through the rules alone: name `Asha Rao (Mother : Meena Rao)`, Gender and City blank. Within 15 minutes the Status tab shows Gemini `Key error`, and **Last error** starts with the time, then `Gemini error (key): GEMINI_API_KEY not set`. |
| 11 | Rename `GEMINI_API_KEY_OFF` back to `GEMINI_API_KEY` the same way, and save. | Within 30 minutes B's `AI unavailable` row in To check is gone or shows a new reason, B's Log row shows a new Outcome, and the Status tab shows Gemini `OK` again. |
| 12 | A with the name changed to `Kiran Rao`, the phone left as `9000000001` | No new Leads row. A To check row marked `Same phone, different name`. |
| 13 | F | A To check row marked `Lead but no phone found` (or `Gemini unsure`, if Gemini couldn't decide). Nothing in Leads. |
| 14 | A with the phone changed to `9000000014`. Once its Leads row is there, delete the message for everyone on your phone (press and hold it, then **Delete → Delete for everyone**). | The Log gains a row whose Outcome is `deleted`. The `9000000014` Leads row stays: deleted messages are noted in the Log only. |
| 15 | On your phone, reply to the row 1 post (A): press and hold it, choose **Reply**, and type `ok noted`. | No new Leads row. The Log's row for the reply shows `quotedText` in its **Candidate** cell, holding A's text. |

If row 3 lands in To check marked `AI unavailable`, Gemini isn't answering. Look at the **Gemini** and **Last error** lines in the Status tab, and at the post's **Gemini answer** cell in the Log tab, which holds Gemini's reply or the error. If any row doesn't match, tell Claude Code the row number and what you saw. The test messages are fake, so they're fine to share.

When everything matches, delete the test rows from Leads and To check.

## Moving to a new laptop

What it's for: it sets BotLeads up on a new laptop and keeps everything you already have in your Google account: the Sheet and its data, the script, the web app URL, the Gemini key, the shared secret and the 15-minute timer. None of these live on the old laptop. If you want a brand-new Sheet instead, follow steps 0–23 from the start.

**Before you start**
- **Run BotLeads on one laptop at a time.** If the old laptop still works, open the BotLeads options page there and wait until **Waiting to send** shows `0`. Then, on the dedicated phone, go to **Linked devices** and log out the old laptop. On the old laptop, remove the BotLeads extension in `chrome://extensions`. Here **Remove** is right, because that laptop is being retired.
- **Messages posted during the move aren't caught up.** The new extension starts reading from the moment it's installed, so it can't catch up on anything posted between the old laptop stopping and the new one starting. Check the groups by hand for leads posted in that gap.
- While no laptop is running BotLeads, Status shows **Stopped** and you get a Stopped email. That's expected. A "working again" email follows once the new laptop checks in.

**On the new laptop**
1. Do steps 0, 1 and 2: get the code, install Node.js and install the packages.
2. Step 3: check that the Apps Script API is still **On**.
3. Step 4: log clasp in, with the Google account that owns the Sheet.
4. Instead of step 5, connect to the script you already have:
   1. Open the Sheet from Google Drive, then choose **Extensions → Apps Script**.
   2. Click **Project Settings** (the gear icon on the left). Under **IDs**, copy the **Script ID**.
   3. Run `npx clasp clone <Script ID> --rootDir dist/apps-script`, putting your Script ID in place of `<Script ID>`.

   You should see clasp list the files it downloaded, and a new `.clasp.json` file appears in the BotLeads folder. Git ignores it.
5. Skip steps 6 to 9. The script, its tabs, the Gemini key and the Settings tab are already in your Google account.
6. Instead of steps 10 and 11, find the web app you already have:
   1. Run `npx clasp list-deployments`.
   2. Copy the ID that isn't marked `@HEAD`, and save it in `.deployment-id` the way step 11 describes.
   3. Run `npm run deploy:script`. This builds BotLeads and makes sure the web app runs the code you just downloaded. The URL stays the same.
7. Do steps 12 to 16 as written. The web app URL is `https://script.google.com/macros/s/<deployment ID>/exec`, and the shared secret is in Script Properties, as before.
8. Do steps 17 to 21 to get the new laptop ready.
9. Run the end-to-end check in step 23. You can reuse the test groups if you kept them.

**If the old laptop was lost or stolen**, its extension still holds the shared secret, so make a new one:
1. In the Apps Script editor, go to **Project Settings → Script Properties** and click **Edit script properties**. Delete `SHARED_SECRET`, leave everything else alone, and click **Save script properties**.
2. Run **setup** again (step 7). It's safe to run again: it keeps the tabs, their data and the Settings, and it makes a new shared secret.
3. Paste the new secret into the new laptop's options page (step 13).

Then cut the old laptop off from your accounts:
- On the dedicated phone, log the old laptop out under **Linked devices**.
- In your Google Account, under **Security**, remove the old laptop's access: sign it out, and remove clasp from the third-party apps that can reach your account. The old clasp login can still change your Apps Script projects. Run `npx clasp login` again on the new laptop afterwards if clasp stops working there.
- On GitHub, sign the old laptop out and revoke its access to the repository.
