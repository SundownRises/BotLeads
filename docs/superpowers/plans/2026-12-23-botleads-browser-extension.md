# BotLeads Browser Extension Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Chrome extension on WhatsApp Web picks out possible patient leads with local rules. A Google Apps Script confirms each one with Gemini, extracts the details, and writes it to a Google Sheet that has Leads, To check, Log, Status and Settings tabs.

**Architecture:** Pure TypeScript logic is unit-tested in Node and lives in three places:
- `shared/`: text rules, used by the extension and the export tool.
- `apps-script/src/`: masking, Gemini and routing logic.
- `extension/src/`: the processor and the outbox.

Thin glue files touch the platforms: WhatsApp Web through `wa-js`, Chrome APIs, and SpreadsheetApp, UrlFetchApp and MailApp. They are checked live. esbuild bundles each target into `dist/`.

**Tech Stack:** TypeScript 5, Node 26, Vitest, esbuild, tsx, `@wppconnect/wa-js`, Chrome Manifest V3 (Chrome 159), Google Apps Script V8 with `@google/clasp`, and the Gemini Interactions API.

**Spec:** `docs/2026-12-23-botleads-browser-extension-design.md`. Read it before starting any task.

## Global Constraints

- **Test data:** all test data is fake. Use only `9000000xxx`-style numbers and invented names. **Never read real WhatsApp messages, chat exports, near-miss lists or tune reports into the agent's context.** Live checks print structure only, or the user reads the result.
- **wa-js is read only:** never call any function that sends, reacts, marks as read, archives, or otherwise changes WhatsApp state.
- **Leads tab columns, exactly:** `Posted date | Patient name | Patient phone | Age | Gender | Condition | City`.
- **To check tab columns:** `Posted date | Group | Why it's here | Original message | Ref`. `Ref` holds the message key; it is a plan addition, needed for retries.
- **"Why it's here" values, exactly:** `Gemini unsure`, `AI unavailable`, `Lead but no phone found`, `Same phone, different name`.
- **Status values, exactly:** `Working`, `Stopped`, `Logged out`, `Broken – needs update` (with an en dash), `Wrong WhatsApp account`.
- **Gemini state text:** `OK`, `Limit reached - using rules only`, `Key error`.
- **Time zone:** `Asia/Kolkata` for every date written or shown. Store phones as exactly 10 digits.
- **Thresholds:**
  - label similarity ≥ 0.85, using optimal-string-alignment distance
  - heading similarity ≥ 0.85
  - repeat window 30 days
  - name similarity ≥ 0.8
  - check-in every 15 min; Stopped after 60 min without one
  - near-miss list kept 14 days, capped at 500 entries
  - retry up to 10 AI-unavailable items per timed run
  - catch-up page size 50
- **Default lead words (verbatim):** patient, pt, age, yrs, years, male, female, dr, doctor, hospital, clinic, refer, referral, referred, session, assessment, appointment, book, consult, contact, call, therapy, treatment, diagnosis, complaint.
- **Gemini:**
  - `POST https://generativelanguage.googleapis.com/v1beta/interactions`
  - headers `x-goog-api-key`, `Content-Type: application/json`, `Api-Revision: 2026-05-20`
  - body `store: false`
  - default model `gemini-3.5-flash-lite`
  - the key lives in Script Property `GEMINI_API_KEY`; the shared secret in Script Property `SHARED_SECRET`
- **Distribution:** no Chrome Web Store. Install with "Load unpacked" from `dist/extension`.
- **Git:** the repo is local only; never push. Commit messages end at the last line of the body, with no co-author line or attribution trailer.

## Review Focus

1. **Phone numbers written in varied forms:** `+91 90000 00003`, `090000-00004`, `9000 000 005`, or next to other long numbers. Each real phone should be found once as 10 digits, and non-phones ignored. Test in Task 1.
2. **The same lead cross-posted in several groups within a minute:** exactly one Leads row, and later copies logged as `repeat_skipped`. Test in Task 6.
3. **Internet down or Apps Script unreachable when a lead is found:** the possible lead stays queued on the laptop and is sent later, never dropped, even after many failures. Test in Task 10.
4. **Gemini returns loosely typed or broken JSON:** `"25 yrs"`, `"F"`, missing fields, an unknown verdict, or not JSON at all. Fields are normalised, or the item takes the AI-unavailable path. Never a crash, and never a junk row. Test in Task 4.
5. **The laptop's clock or time zone isn't IST:** posted dates and Status and email times still show in IST. Test in Task 7.

---

## File Structure

```
package.json, tsconfig.json, vitest.config.ts, build.mjs, .gitignore, .clasp.json
shared/
  types.ts            cross-cutting types and DEFAULT_LEAD_WORDS
  text.ts             normaliseText, findPhones, stripMentions, similarity
  labels.ts           template label matching and rule-field extraction
  classify.ts         candidate / near_miss / ignore decision
apps-script/
  appsscript.json     manifest (time zone, web app, scopes)
  src/mask.ts         phone masking
  src/gemini.ts       Gemini request builder and response parser (pure)
  src/route.ts        Gemini verdict to sheet actions (pure)
  src/store.ts        SheetStore interface and row types
  src/handler.ts      handleRequest and processCandidate (pure, depends on SheetStore)
  src/status.ts       computeStatus, isInOfflineHours, decideEmail, formatIst (pure)
  src/retry.ts        retryUnavailable (pure, depends on SheetStore)
  src/gas-store.ts    SheetStore over SpreadsheetApp (glue)
  src/gas-gemini.ts   UrlFetchApp call (glue)
  src/main.ts         doPost, onTimer, setup (glue)
extension/
  manifest.json, options.html
  src/protocol.ts     page and bridge message types
  src/page/processor.ts   message processing, catch-up, account check (pure, depends on WaAdapter)
  src/page/wa-adapter.ts  WaAdapter over WPP (glue)
  src/page/main.ts        MAIN-world bootstrap (glue)
  src/content/bridge.ts   isolated-world relay (glue)
  src/background/outbox.ts      outbox queue (pure)
  src/background/near-misses.ts near-miss pruning (pure)
  src/background/api.ts         postJson (pure, takes an injected fetch)
  src/background/worker.ts      service worker: alarms, storage, flush, heartbeat (glue)
  src/options/options.ts        options page (glue)
tools/
  export-parser.ts    WhatsApp export parsing (pure)
  tune.ts             runTuning and renderReport (pure)
  tune-export.ts      command-line entry (glue)
tests/  (mirrors the source folders)  fixtures/messages.ts, apps-script/fake-store.ts
docs/SETUP-GUIDE.md, docs/UPDATE-GUIDE.md
```

---

### Task 1: Project setup, text cleanup and phone detection

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `shared/types.ts`, `shared/text.ts`, `tests/fixtures/messages.ts`
- Test: `tests/shared/text.test.ts`

**Interfaces:**
- Produces: everything in `shared/types.ts` (below), plus these functions in `shared/text.ts`:
  - `normaliseText(s: string): string`
  - `findPhones(s: string): PhoneMatch[]`, where `PhoneMatch = { start: number; end: number; digits: string }`
  - `stripMentions(s: string): string`
  - `similarity(a: string, b: string): number`
- Fixtures: `FORMATTED_LEAD`, `UPDATE_MSG`, `OFF_FORMAT_LEAD`, `OFF_FORMAT_MENTIONS`, `MENTION_ONLY_CHAT`, `MENTION_ONLY_MENTIONS`, `NEAR_MISS_CHAT`

- [ ] **Step 1: Initialise the project**

Run `git init`. Create `package.json`:
- `"type": "module"`
- dependency `@wppconnect/wa-js`
- dev dependencies: `typescript`, `vitest`, `esbuild`, `tsx`, `@google/clasp`, `@types/chrome`, `@types/google-apps-script`
- scripts: `test` = `vitest run`, `typecheck` = `tsc --noEmit`

Create `tsconfig.json`: strict, target ES2022, module ESNext, moduleResolution Bundler, lib ES2022 and DOM, types chrome and google-apps-script, noEmit.

Create `.gitignore`: `node_modules/`, `dist/`, `exports/`, `*.report.html`.

Run `npm install`. Expected: it exits 0.

- [ ] **Step 2: Write `shared/types.ts` exactly**

```ts
export type LabelKey = 'patient_name' | 'patient_age' | 'patient_contact' | 'referred_by' | 'price_per_session' | 'remarks';
export interface RuleFields { patientName: string | null; age: number | null; phone: string | null; remarks: string | null }
export interface Candidate {
  messageKey: string;      // `${messageId}|${editedAt ?? 0}`
  messageId: string;
  group: string;
  postedAt: string;        // ISO 8601 UTC
  text: string;            // body with mentions removed
  quotedText: string | null;
  phones: string[];        // 10-digit, unique, in order found
  labelsFound: LabelKey[];
  ruleFields: RuleFields;
  isEdit: boolean;
}
export type ExtState = 'ready' | 'logged_out' | 'loading' | 'error' | 'wrong_account';
export interface ExtSettings { dedicatedNumber: string; leadWords: string[] }
export interface NearMiss { at: string; group: string; text: string; reason: string }
export type ExtRequest =
  | { secret: string; type: 'heartbeat'; state: ExtState; extensionVersion: string; waJsVersion: string }
  | { secret: string; type: 'candidate'; candidate: Candidate }
  | { secret: string; type: 'revoke'; messageId: string };
type WithoutSecret<T> = T extends unknown ? Omit<T, 'secret'> : never;   // distributes over the union
export type ExtBody = WithoutSecret<ExtRequest>;
export type ExtResponse =
  | { ok: true; outcome?: string; settings?: ExtSettings }
  | { ok: false; error: 'bad_secret' | 'bad_request' | 'server_error' };
export const DEFAULT_LEAD_WORDS: string[] = [ /* the 25 words from Global Constraints, in that order */ ];
```

- [ ] **Step 3: Write the fixtures in `tests/fixtures/messages.ts`**

These are fake copies of the shapes in the spec's §9.

- `FORMATTED_LEAD`:
  ```
  *Patient Referral Details*

  Patient Name: Asha Rao (Mother : Meena Rao)
  Patient Age:25
  Patient Contact: 9000000001
  Price Per Session (₹): 2000
  Remarks (if any): sleep disturbance
  ```
- `UPDATE_MSG`:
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
- `OFF_FORMAT_LEAD`:
  ```
  Hi team ,
  @919000000099
  Pls contact Mr Ravi as he called me yesterday night to Book assessment for today.
  Kindly call and arrange Assessment .

  9000000002
  Son of Mr Ravi, contact on this number pls.

  @all FYI
  ```
- `OFF_FORMAT_MENTIONS = ['919000000099']`
- `MENTION_ONLY_CHAT = '@919000000098 please check this and call me'`
- `MENTION_ONLY_MENTIONS = ['919000000098']`
- `NEAR_MISS_CHAT = 'pls call 9000000006 when free'`

- [ ] **Step 4: Write the failing tests in `tests/shared/text.test.ts`**

```ts
it('normalises case, markup, CRLF and spaces', () => {
  expect(normaliseText('*Patient  Age:*25\r\n_Remarks_ ₹ 😀')).toBe('patient age:25\nremarks ₹ 😀');
});
it('finds phones in varied forms once each as 10 digits', () => {   // Review Focus 1
  const s = 'Call +91 90000 00003 or 090000-00004, alt 9000 000 005, again 9000000003. Order 123456789012, date 22/12/2026, fee 2000';
  expect(findPhones(s).map(p => p.digits)).toEqual(['9000000003', '9000000004', '9000000005', '9000000003']);
});
it('rejects numbers not starting 6-9 and digits inside longer numbers', () => {
  expect(findPhones('1234567890 and 99990000000000').map(p => p.digits)).toEqual([]);
});
it('removes @digit mentions', () => {
  expect(stripMentions('@919000000099 please @all see')).toBe(' please @all see');
});
it('similarity counts a transposition as one edit', () => {
  expect(similarity('pateint name', 'patient name')).toBeCloseTo(1 - 1 / 12, 5);
  expect(similarity('patient', 'patient name')).toBeLessThan(0.85);
});
```

- [ ] **Step 5: Run the tests to confirm they fail**

Run: `npx vitest run tests/shared/text.test.ts`. Expected: FAIL, because the module isn't found.

- [ ] **Step 6: Implement `shared/text.ts`**

- **`normaliseText`:** convert CRLF to LF; lowercase; remove `*`, `_` and `~`; collapse runs of spaces and tabs to one; trim each line. Keep blank lines.
- **`findPhones`:** use this regex, then strip spaces and dashes from group 1:
  ```
  /(?<![\d+])(?:\+?91[\s-]?|0)?([6-9](?:[\s-]?\d){9})(?!\d)/g
  ```
  Return the start and end of the whole match, so masking can replace the prefix as well.
- **`stripMentions`:** replace `/@\d+/g` with an empty string.
- **`similarity`:** `1 - osa(a, b) / Math.max(a.length, b.length)`, using optimal-string-alignment (restricted Damerau–Levenshtein) distance. Return 1 for two empty strings.

- [ ] **Step 7: Run the tests to confirm they pass**

Run: `npx vitest run tests/shared/text.test.ts`. Expected: PASS. Also run `npm run typecheck` and expect it to exit 0.

- [ ] **Step 8: Commit**

`git add -A && git commit -m "feat: project setup, text cleanup and phone detection"`

---

### Task 2: Template label matching

**Files:**
- Create: `shared/labels.ts`
- Test: `tests/shared/labels.test.ts`

**Interfaces:**
- Consumes: `similarity`, `findPhones` (Task 1); `LabelKey` and `RuleFields` (types)
- Produces:
  - `matchLabels(text: string): { heading: boolean; labels: { key: LabelKey; value: string }[] }`
  - `extractRuleFields(text: string): RuleFields`

- [ ] **Step 1: Write the failing tests**

```ts
it('finds 5 labels in the formatted lead and keeps colons inside values', () => {
  const r = matchLabels(FORMATTED_LEAD);
  expect(r.heading).toBe(true);
  expect(r.labels.map(l => l.key)).toEqual(['patient_name', 'patient_age', 'patient_contact', 'price_per_session', 'remarks']);
  expect(r.labels[0].value).toBe('Asha Rao (Mother : Meena Rao)');
});
it('does not count "Patient:" or "Diagnosis:" as labels', () => {
  const r = matchLabels(UPDATE_MSG);
  expect(r.heading).toBe(false);
  expect(r.labels).toEqual([]);
});
it('tolerates small typos', () => {
  const r = matchLabels('Pateint Name: X\nPatient Agee: 30\nRefered by: Dr Y');
  expect(r.labels.map(l => l.key)).toEqual(['patient_name', 'patient_age', 'referred_by']);
});
it('lets a value run onto following lines until the next label', () => {
  const r = matchLabels('Patient Contact: Meena Rao\n9000000001\nRemarks: none');
  expect(r.labels[0].value).toBe('Meena Rao\n9000000001');
});
it('extracts rule fields', () => {
  expect(extractRuleFields(FORMATTED_LEAD)).toEqual({ patientName: 'Asha Rao (Mother : Meena Rao)', age: 25, phone: '9000000001', remarks: 'sleep disturbance' });
});
```

- [ ] **Step 2: Run the tests to confirm they fail**

Run: `npx vitest run tests/shared/labels.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement `shared/labels.ts`**

**Label cores:** `patient name`, `patient age`, `patient contact`, `referred by`, `price per session`, `remarks`.

**Matching**, on the original-case lines with `*`, `_` and `~` removed:
1. A line is a label line if it contains `:`.
2. Take the text before the first `:` as the key. Clean it: lowercase, remove `\([^)]*\)` groups, keep only letters and spaces, then collapse and trim the spaces.
3. The line matches the label core with the best similarity, if that similarity is ≥ 0.85.
4. The value is the text after the first `:`, plus the following lines up to the next label line, joined with `\n` and trimmed.

**Heading:** any line whose letters-and-spaces form has similarity ≥ 0.85 to `patient referral details`.

**`extractRuleFields`:**
- `patientName`: the `patient_name` value.
- `age`: the first integer from 0 to 120 in the `patient_age` value.
- `phone`: the first phone in the `patient_contact` value, otherwise the first phone in the text.
- `remarks`: the `remarks` value.
- Any field not found is `null`.

- [ ] **Step 4: Run the tests to confirm they pass**

Run: `npx vitest run tests/shared/labels.test.ts`. Expected: PASS.

- [ ] **Step 5: Commit**

`git add -A && git commit -m "feat: template label matching and rule fields"`

---

### Task 3: Message classifier

**Files:**
- Create: `shared/classify.ts`
- Test: `tests/shared/classify.test.ts`

**Interfaces:**
- Consumes: Tasks 1 and 2
- Produces: `classify(input: ClassifyInput): Classification`, with:
  ```ts
  interface ClassifyInput { body: string; quotedBody: string | null; mentionedNumbers: string[]; leadWords: string[] }
  interface Classification {
    kind: 'candidate' | 'near_miss' | 'ignore';
    rule: 'format' | 'phone_words' | null;
    text: string; quotedText: string | null;          // mentions removed
    phones: string[]; labelsFound: LabelKey[]; leadWordsFound: string[];
    ruleFields: RuleFields;
    nearMissReason: 'phone + 1 lead word' | '2 template labels' | null;
  }
  ```

- [ ] **Step 1: Write the failing tests**

```ts
const W = DEFAULT_LEAD_WORDS;
it('formatted lead is a candidate by format', () => {
  const c = classify({ body: FORMATTED_LEAD, quotedBody: null, mentionedNumbers: [], leadWords: W });
  expect([c.kind, c.rule, c.phones, c.labelsFound.length]).toEqual(['candidate', 'format', ['9000000001'], 5]);
});
it('update message is ignored', () => {
  expect(classify({ body: UPDATE_MSG, quotedBody: null, mentionedNumbers: [], leadWords: W }).kind).toBe('ignore');
});
it('off-format lead is a candidate by phone and words, mention stripped', () => {
  const c = classify({ body: OFF_FORMAT_LEAD, quotedBody: null, mentionedNumbers: OFF_FORMAT_MENTIONS, leadWords: W });
  expect([c.kind, c.rule, c.phones]).toEqual(['candidate', 'phone_words', ['9000000002']]);
  expect(c.leadWordsFound).toEqual(expect.arrayContaining(['contact', 'book', 'assessment', 'call']));
  expect(c.text).not.toContain('919000000099');
});
it('mention-only chat is ignored', () => {
  expect(classify({ body: MENTION_ONLY_CHAT, quotedBody: null, mentionedNumbers: MENTION_ONLY_MENTIONS, leadWords: W }).kind).toBe('ignore');
});
it('a mentioned number typed without @ is not a phone', () => {
  const c = classify({ body: 'patient call 9000000099', quotedBody: null, mentionedNumbers: ['919000000099'], leadWords: W });
  expect(c.phones).toEqual([]);
});
it('phone with one lead word is a near miss', () => {
  const c = classify({ body: NEAR_MISS_CHAT, quotedBody: null, mentionedNumbers: [], leadWords: W });
  expect([c.kind, c.nearMissReason]).toEqual(['near_miss', 'phone + 1 lead word']);
});
it('two labels is a near miss', () => {
  expect(classify({ body: 'Patient Name: X\nPatient Age: 4', quotedBody: null, mentionedNumbers: [], leadWords: W }).nearMissReason).toBe('2 template labels');
});
it('reads the quoted message together with the reply', () => {
  const c = classify({ body: 'pls see', quotedBody: 'Patient Name: Y\nPatient Age: 40\nPatient Contact: 9000000008', mentionedNumbers: [], leadWords: W });
  expect([c.kind, c.phones, c.quotedText]).toEqual(['candidate', ['9000000008'], 'Patient Name: Y\nPatient Age: 40\nPatient Contact: 9000000008']);
});
```

- [ ] **Step 2: Run the tests to confirm they fail**

Run: `npx vitest run tests/shared/classify.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement `shared/classify.ts`**

1. Strip mentions from `body` and from `quotedBody`.
2. Join them as `text + '\n' + quotedText`. All rules run on this combined text.
3. Phones: `findPhones`, minus any phone equal to the last 10 digits of a mentioned number, de-duplicated in order.
4. Lead words: count distinct whole-word matches (`\b…\b`) of the lowercased words in `normaliseText(combined)`.
5. Decide:
   - **candidate (format):** heading, or 3 or more labels
   - otherwise **candidate (phone_words):** at least 1 phone and at least 2 lead words
   - otherwise **near_miss:** 1 or more phones and exactly 1 lead word, or exactly 2 labels
   - otherwise **ignore**
6. `ruleFields` is `extractRuleFields(combined)`.

- [ ] **Step 4: Run the tests to confirm they pass**

Run: `npx vitest run tests/shared`. Expected: PASS.

- [ ] **Step 5: Commit**

`git add -A && git commit -m "feat: message classifier"`

---

### Task 4: Phone masking and the Gemini request and response

**Files:**
- Create: `apps-script/src/mask.ts`, `apps-script/src/gemini.ts`
- Test: `tests/apps-script/mask.test.ts`, `tests/apps-script/gemini.test.ts`

**Interfaces:**
- Consumes: `findPhones` (Task 1)
- Produces:
  ```ts
  // mask.ts
  function maskPhones(texts: string[]): { masked: string[]; map: Record<string, string> } // 'PHONE1' -> '9000000001'
  // gemini.ts
  interface GeminiLead { patientName: string | null; age: number | null; gender: 'Male' | 'Female' | null; condition: string | null; city: string | null; patientPhoneRef: string | null }
  interface GeminiVerdict { verdict: 'lead' | 'not_lead' | 'unsure'; reason: string; leads: GeminiLead[] }
  type GeminiOutcome = { ok: true; verdict: GeminiVerdict; raw: string } | { ok: false; error: 'limit' | 'key' | 'unavailable'; raw: string };
  interface GeminiRequestInput { model: string; message: string; quoted: string | null }
  function buildGeminiRequest(input: GeminiRequestInput): object
  function parseGeminiHttp(status: number, bodyText: string): GeminiOutcome
  ```

- [ ] **Step 1: Write the failing tests**

```ts
// mask.test.ts
it('masks across texts with stable numbering, including the prefix', () => {
  const r = maskPhones(['Call 9000000001 or +91 90000 00003', 'again 9000000001']);
  expect(r.masked).toEqual(['Call [PHONE1] or [PHONE2]', 'again [PHONE1]']);
  expect(r.map).toEqual({ PHONE1: '9000000001', PHONE2: '9000000003' });
});
// gemini.test.ts
const ok = (obj: unknown) => JSON.stringify({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: JSON.stringify(obj) }] }] });
it('builds an Interactions request', () => {
  const b: any = buildGeminiRequest({ model: 'gemini-3.5-flash-lite', message: 'hi [PHONE1]', quoted: 'q' });
  expect(b.model).toBe('gemini-3.5-flash-lite');
  expect(b.store).toBe(false);
  expect(b.response_format.mime_type).toBe('application/json');
  expect(b.response_format.schema.properties.verdict.enum).toEqual(['lead', 'not_lead', 'unsure']);
  expect(b.input).toContain('hi [PHONE1]');
  expect(b.input).toContain('Quoted message:');
  expect(typeof b.system_instruction).toBe('string');
});
it('parses and normalises loosely typed fields', () => {   // Review Focus 4
  const r = parseGeminiHttp(200, ok({ verdict: 'lead', reason: 'r', leads: [{ patient_name: 'Asha Rao', age: '25 yrs', gender: 'F', condition: 'sleep disturbance', city: '', patient_phone_ref: 'PHONE1' }] }));
  expect(r.ok && r.verdict.leads[0]).toEqual({ patientName: 'Asha Rao', age: 25, gender: 'Female', condition: 'sleep disturbance', city: null, patientPhoneRef: 'PHONE1' });
});
it.each([
  [429, 'x', 'limit'], [403, 'x', 'key'], [400, '{"error":{"message":"API key not valid"}}', 'key'],
  [500, 'x', 'unavailable'], [200, 'not json', 'unavailable'],
  [200, ok({ verdict: 'maybe', reason: '', leads: [] }), 'unavailable'],
  [200, JSON.stringify({ status: 'failed', steps: [] }), 'unavailable'],
])('maps %i to an error', (s, body, e) => { expect(parseGeminiHttp(s, body)).toMatchObject({ ok: false, error: e }); });
it('drops impossible values', () => {
  const r = parseGeminiHttp(200, ok({ verdict: 'lead', reason: '', leads: [{ patient_name: '', age: '150', gender: 'X', condition: '', city: 'Pune', patient_phone_ref: '' }] }));
  expect(r.ok && r.verdict.leads[0]).toEqual({ patientName: null, age: null, gender: null, condition: null, city: 'Pune', patientPhoneRef: null });
});
```

- [ ] **Step 2: Run the tests to confirm they fail**

Run: `npx vitest run tests/apps-script`. Expected: FAIL.

- [ ] **Step 3: Implement `mask.ts` and `gemini.ts`**

**Masking:** replace each `findPhones` match span from right to left, so earlier positions stay valid. Number placeholders in order of first appearance across all the texts.

**Request:**
- `input`: `Message:\n<message>`, plus `\n\nQuoted message:\n<quoted>` when there is one.
- `response_format`: `{ type: 'text', mime_type: 'application/json', schema }`.
- The schema has `verdict` (string enum), `reason` (string), and `leads` (an array of objects). Each lead has the string fields `patient_name`, `age`, `gender`, `condition`, `city` and `patient_phone_ref`, all required. An empty string means the message didn't say.
- `system_instruction` states the spec's §6.3 rules:
  - fill fields only from the message
  - gender only from explicit clues, never from a name
  - city only if a place is named
  - condition comes from Remarks, diagnosis or complaint
  - a case update about an existing patient is `not_lead`
  - a request to contact, book or assess someone is `lead`
  - phones appear as `[PHONEn]`, and `patient_phone_ref` names the patient's contact placeholder without brackets

**Parsing:**
- The text is in the first `steps[]` item with `type` `model_output`, in its first `content[]` item with `type` `text`.
- Treat anything other than `status: "completed"` as `unavailable`.
- `age`: the first integer from 0 to 120, otherwise null.
- `gender`: `m`/`male` gives `Male`, `f`/`female` gives `Female`, case-insensitive; anything else is null.
- Empty strings become null.
- `raw` holds `bodyText`, truncated to 5,000 characters.

- [ ] **Step 4: Run the tests to confirm they pass**

Run: `npx vitest run tests/apps-script`. Expected: PASS.

- [ ] **Step 5: Commit**

`git add -A && git commit -m "feat: phone masking and Gemini request/response"`

---

### Task 5: Lead routing

**Files:**
- Create: `apps-script/src/store.ts` (types only, in this task), `apps-script/src/route.ts`
- Test: `tests/apps-script/route.test.ts`

**Interfaces:**
- Consumes: `Candidate` (types); `GeminiOutcome` (Task 4); `similarity` (Task 1)
- Produces:
  ```ts
  // store.ts
  interface LeadRow { postedAt: Date; patientName: string; patientPhone: string; age: number | null; gender: 'Male' | 'Female' | null; condition: string; city: string }
  interface StoredLead extends LeadRow { rowRef: number }
  type WhyText = 'Gemini unsure' | 'AI unavailable' | 'Lead but no phone found' | 'Same phone, different name';
  // route.ts
  type Action =
    | { kind: 'append_lead'; row: LeadRow } | { kind: 'update_lead'; rowRef: number; row: LeadRow }
    | { kind: 'to_check'; why: WhyText } | { kind: 'skip_repeat'; phone: string } | { kind: 'not_lead' };
  interface RouteInput { candidate: Candidate; gemini: GeminiOutcome; phoneMap: Record<string, string>; recentLeads: StoredLead[]; previousLeads: StoredLead[]; now: Date }
  function routeCandidate(input: RouteInput): Action[]
  function outcomeOf(actions: Action[]): string
  ```

- [ ] **Step 1: Write the failing tests**

Use a candidate built from `classify(FORMATTED_LEAD)` with `postedAt: '2026-12-23T05:12:00.000Z'`, plus `now = new Date('2026-12-23T05:13:00Z')` and `map = { PHONE1: '9000000001' }`. Write one `it` for each line below:

| Situation | Expected actions |
|---|---|
| `lead` with ref `PHONE1`, no recent leads | `[{kind:'append_lead', row:{postedAt: Date(05:12Z), patientName:'Asha Rao', patientPhone:'9000000001', age:25, gender:'Female', condition:'sleep disturbance', city:''}}]` |
| A recent lead with phone `9000000001` and name `Asha Rao (Mother : Meena Rao)`, 2 days old | `[{kind:'skip_repeat', phone:'9000000001'}]` |
| A recent lead with the same phone and name `Kiran Rao`, 2 days old | `[{kind:'to_check', why:'Same phone, different name'}]` |
| The same-phone lead is 31 days old | `append_lead` |
| `patientPhoneRef` null and the candidate has exactly one phone | `append_lead` using that phone |
| `patientPhoneRef` null and the candidate has no phones | `[{kind:'to_check', why:'Lead but no phone found'}]` |
| verdict `unsure` / `not_lead` | `[{kind:'to_check', why:'Gemini unsure'}]` / `[{kind:'not_lead'}]` |
| `gemini.ok === false` and 5 labels plus a rule phone | `append_lead` with `patientName:'Asha Rao (Mother : Meena Rao)'`, `age:25`, `gender:null`, `condition:'sleep disturbance'`, `city:''` |
| `gemini.ok === false` with the off-format candidate | `[{kind:'to_check', why:'AI unavailable'}]` |
| Two leads with different phones in one message | two `append_lead` |
| Two leads with the same phone and name in one message | `append_lead`, `skip_repeat` |
| `previousLeads` = `[{rowRef: 7, …}]` (an edit) | `[{kind:'update_lead', rowRef:7, row:…}]`, with no repeat check against itself |

`outcomeOf` mapping:
- `append_lead` → `lead_added`
- `update_lead` → `lead_updated`
- `skip_repeat` → `repeat_skipped`
- `to_check` → `to_check:gemini_unsure`, `to_check:ai_unavailable`, `to_check:no_phone` or `to_check:same_phone_different_name`
- `not_lead` → `not_lead`

Several actions are joined with `,`.

- [ ] **Step 2: Run the tests to confirm they fail**

Run: `npx vitest run tests/apps-script/route.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement `routeCandidate` and `outcomeOf`**

- **Name similarity:** take each name, cut it at the first `(`, lowercase it, and keep only letters and spaces. Two names are "similar" if `similarity` ≥ 0.8, or if one cleaned name contains the other.
- **Repeat window:** `recentLeads` (and leads appended earlier in the same call) with `postedAt` within the 30 days before `now`.
- **Null fields** in a `LeadRow`: `patientName`, `condition` and `city` become `''`.
- **Edits:** with a non-empty `previousLeads`, match the Gemini leads to the previous rows in order. The first N leads become `update_lead`; any extra leads go through the normal path.

- [ ] **Step 4: Run the tests to confirm they pass**

Run: `npx vitest run tests/apps-script/route.test.ts`. Expected: PASS.

- [ ] **Step 5: Commit**

`git add -A && git commit -m "feat: lead routing with repeat rules and fallback"`

---

### Task 6: Request handler

**Files:**
- Modify: `apps-script/src/store.ts` (add the interface and remaining row types)
- Create: `apps-script/src/handler.ts`, `tests/apps-script/fake-store.ts`
- Test: `tests/apps-script/handler.test.ts`

**Interfaces:**
- Consumes: Tasks 4 and 5; `ExtRequest`, `ExtResponse` and `ExtSettings` (types)
- Produces:
  ```ts
  // store.ts additions
  type StatusName = 'Working' | 'Stopped' | 'Logged out' | 'Broken – needs update' | 'Wrong WhatsApp account';
  interface ToCheckRow { postedAt: Date; group: string; why: WhyText; original: string; ref: string }
  interface LogEntry { messageKey: string; messageId: string; postedAt: Date; group: string; text: string; quotedText: string; ruleSummary: string; candidateJson: string; geminiRaw: string; outcome: string; leadPhones: string[] }
  interface Settings { alertEmail: string; dedicatedNumber: string; offlineHours: string; geminiModel: string; leadWords: string[] }
  interface ServiceState { lastHeartbeatAt: string | null; lastState: ExtState | null; lastReadyAt: string | null; lastEmailedStatus: StatusName; geminiState: 'OK' | 'limit' | 'key'; lastError: string }
  interface StatusView { status: StatusName; lastCheckIn: string; leadsToday: number; toCheckToday: number; gemini: string; lastError: string }
  interface SheetStore {
    hasLogKey(messageKey: string): boolean;
    appendLog(e: LogEntry): void;
    setLogOutcome(messageKey: string, outcome: string, geminiRaw: string, leadPhones: string[]): void;
    logEntriesWithOutcome(outcome: string, limit: number): LogEntry[];
    leadsSince(since: Date): StoredLead[];
    leadsForMessage(messageId: string): StoredLead[];
    appendLead(row: LeadRow): void;
    updateLead(rowRef: number, row: LeadRow): void;
    appendToCheck(row: ToCheckRow): void;
    removeToCheck(ref: string): void;
    readSettings(): Settings;
    readState(): ServiceState;
    writeState(s: ServiceState): void;
    writeStatus(v: StatusView): void;
    countsToday(now: Date): { leads: number; toCheck: number };
  }
  // handler.ts
  interface HandlerDeps { store: SheetStore; askGemini(input: GeminiRequestInput): GeminiOutcome; secret: string; now(): Date }
  function handleRequest(body: unknown, deps: HandlerDeps): ExtResponse
  function processCandidate(c: Candidate, deps: HandlerDeps, opts: { isRetry: boolean }): string  // returns the outcome
  ```

- [ ] **Step 1: Write `FakeStore` in `tests/apps-script/fake-store.ts`**

An in-memory class implementing `SheetStore`: arrays for leads (`rowRef` = index + 2), toCheck and log, plus `settings` and `state` fields. `leadsForMessage` returns the leads whose phone and `postedAt` match the Log entries for that `messageId` that have `leadPhones`.

- [ ] **Step 2: Write the failing tests**

Test helpers:
- `NOW = new Date('2026-12-23T05:13:00Z')`
- `store`: a `FakeStore` with settings `{ alertEmail: 'a@x', dedicatedNumber: '9000000010', offlineHours: '', geminiModel: 'gemini-3.5-flash-lite', leadWords: DEFAULT_LEAD_WORDS }`
- `leadVerdict(overrides)`: returns `{ ok: true, raw: '', verdict: { verdict: 'lead', reason: '', leads: [{ patientName: 'Asha Rao', age: 25, gender: 'Female', condition: 'sleep disturbance', city: null, patientPhoneRef: 'PHONE1', ...overrides }] } }`
- `gemini = vi.fn(() => leadVerdict({}))`
- `deps = { store, askGemini: gemini, secret: 's', now: () => NOW }`
- `formatted`: a `Candidate` built from `classify(FORMATTED_LEAD)`, with `messageKey 'm1|0'`, `messageId 'm1'`, `group 'Referrals A'`, `postedAt '2026-12-23T05:12:00.000Z'`, `isEdit false`
- `offFormat`: the same, built from `OFF_FORMAT_LEAD` with `OFF_FORMAT_MENTIONS`, `messageKey 'm3|0'`, `messageId 'm3'`
- `req(c) = { secret: 's', type: 'candidate', candidate: c }`

```ts
it('rejects a wrong secret without touching the store', () => {
  expect(handleRequest({ secret: 'nope', type: 'heartbeat', state: 'ready', extensionVersion: '1', waJsVersion: '1' }, deps)).toEqual({ ok: false, error: 'bad_secret' });
  expect(store.log).toHaveLength(0);
});
it('rejects a malformed body', () => { expect(handleRequest({ secret: 's' }, deps)).toEqual({ ok: false, error: 'bad_request' }); });
it('adds a lead, logs it, and never sends raw phones to Gemini', () => {
  expect(handleRequest({ secret: 's', type: 'candidate', candidate: formatted }, deps)).toEqual({ ok: true, outcome: 'lead_added' });
  expect(store.leads).toHaveLength(1);
  expect(store.log[0]).toMatchObject({ messageKey: 'm1|0', outcome: 'lead_added', leadPhones: ['9000000001'] });
  expect(JSON.stringify(gemini.mock.calls[0][0])).not.toContain('9000000001');
});
it('skips a message key it has already seen without calling Gemini', () => {
  handleRequest(req(formatted), deps); handleRequest(req(formatted), deps);
  expect(gemini).toHaveBeenCalledTimes(1);
});
it('keeps one row when the same lead is cross-posted in two groups', () => {   // Review Focus 2
  handleRequest(req(formatted), deps);
  const r = handleRequest(req({ ...formatted, messageKey: 'm2|0', messageId: 'm2', group: 'Referrals B' }), deps);
  expect(r).toEqual({ ok: true, outcome: 'repeat_skipped' });
  expect(store.leads).toHaveLength(1);
});
it('writes To check rows with the why text and the ref', () => {
  gemini.mockReturnValue({ ok: true, raw: '', verdict: { verdict: 'unsure', reason: '', leads: [] } });
  handleRequest(req(offFormat), deps);
  expect(store.toCheck[0]).toMatchObject({ group: 'Referrals A', why: 'Gemini unsure', original: offFormat.text, ref: offFormat.messageKey });
});
it('records the Gemini state', () => {
  gemini.mockReturnValue({ ok: false, error: 'limit', raw: '' });
  handleRequest(req(offFormat), deps);
  expect(store.state.geminiState).toBe('limit');
});
it('heartbeat saves state and returns settings', () => {
  const r = handleRequest({ secret: 's', type: 'heartbeat', state: 'ready', extensionVersion: '1', waJsVersion: '1' }, deps);
  expect(r).toEqual({ ok: true, settings: { dedicatedNumber: '9000000010', leadWords: DEFAULT_LEAD_WORDS } });
  expect(store.state).toMatchObject({ lastState: 'ready', lastHeartbeatAt: NOW.toISOString(), lastReadyAt: NOW.toISOString() });
});
it('revoke logs a deleted entry and leaves Leads alone', () => {
  handleRequest(req(formatted), deps);
  handleRequest({ secret: 's', type: 'revoke', messageId: 'm1' }, deps);
  expect(store.leads).toHaveLength(1);
  expect(store.log.at(-1)).toMatchObject({ messageId: 'm1', outcome: 'deleted' });
});
it('an edit updates the earlier row', () => {
  handleRequest(req(formatted), deps);
  gemini.mockReturnValue(leadVerdict({ age: 26 }));
  handleRequest(req({ ...formatted, messageKey: 'm1|1798002900', isEdit: true }), deps);
  expect(store.leads).toHaveLength(1);
  expect(store.leads[0].age).toBe(26);
});
```

- [ ] **Step 3: Run the tests to confirm they fail**

Run: `npx vitest run tests/apps-script/handler.test.ts`. Expected: FAIL.

- [ ] **Step 4: Implement `handleRequest` and `processCandidate`**

**`processCandidate`** runs these steps in order:
1. `maskPhones([text, quotedText ?? ''])`
2. `askGemini` with `settings.geminiModel`. If `isRetry` and Gemini failed, return `'to_check:ai_unavailable'` immediately, without applying actions or writing the Log.
3. Update `state.geminiState`: `OK` on success, otherwise `limit` or `key`. Leave it unchanged on `unavailable`.
4. Get `recentLeads` from `leadsSince(now - 30 days)`, and `previousLeads` from `leadsForMessage` only if `isEdit`.
5. `routeCandidate`
6. If `isRetry` and Gemini succeeded, `removeToCheck(messageKey)`.
7. Apply the actions. `to_check` uses `ToCheckRow { postedAt, group, why, original: text, ref: messageKey }`.
8. Write the Log: `appendLog`, or `setLogOutcome` on a retry. `leadPhones` are the phones of `append_lead` and `update_lead` rows. `ruleSummary` is the rule name, the labels and the lead words.

**`handleRequest`:**
- Validate `type` and the required fields, otherwise return `bad_request`. Compare the secret, otherwise return `bad_secret`.
- A heartbeat writes the state: `lastReadyAt` only when the state is `ready`. It returns `{ dedicatedNumber, leadWords }` from the settings.
- A candidate whose `hasLogKey` is true returns `already_seen`.
- Wrap processing in try/catch. On an error, return `{ ok: false, error: 'server_error' }` and set `state.lastError`.

- [ ] **Step 5: Run the tests to confirm they pass**

Run: `npx vitest run tests/apps-script`. Expected: PASS.

- [ ] **Step 6: Commit**

`git add -A && git commit -m "feat: Apps Script request handler"`

---

### Task 7: Status, stopped-working emails and retries

**Files:**
- Create: `apps-script/src/status.ts`, `apps-script/src/retry.ts`
- Test: `tests/apps-script/status.test.ts`, `tests/apps-script/retry.test.ts`

**Interfaces:**
- Consumes: Task 6 (`SheetStore`, `processCandidate`, `StatusName`, `ServiceState`)
- Produces:
  ```ts
  function formatIst(d: Date): string                                   // '23 Dec, 10:45'
  function computeStatus(s: ServiceState, now: Date): StatusName
  function isInOfflineHours(now: Date, spec: string): boolean          // spec like '22:00–08:00' or '22:00-08:00'
  function decideEmail(i: { next: StatusName; lastEmailed: StatusName; now: Date; offlineHours: string; lastCheckIn: string; sheetUrl: string }): { send: false } | { send: true; subject: string; body: string; emailedStatus: StatusName }
  function buildStatusView(s: ServiceState, now: Date, counts: { leads: number; toCheck: number }): StatusView
  function retryUnavailable(deps: HandlerDeps, limit: number): number   // returns how many were resolved
  ```

- [ ] **Step 1: Write the failing tests**

```ts
it('formats in IST whatever the machine zone is', () => {   // Review Focus 5
  expect(formatIst(new Date('2026-12-23T05:15:00Z'))).toBe('23 Dec, 10:45');
});
const base: ServiceState = { lastHeartbeatAt: null, lastState: null, lastReadyAt: null, lastEmailedStatus: 'Working', geminiState: 'OK', lastError: '' };
const now = new Date('2026-12-23T05:00:00Z');
const ago = (m: number) => new Date(now.getTime() - m * 60000).toISOString();
it.each([
  [{ lastHeartbeatAt: ago(10), lastState: 'ready' }, 'Working'],
  [{ lastHeartbeatAt: ago(61), lastState: 'ready' }, 'Stopped'],
  [{ lastHeartbeatAt: null }, 'Stopped'],
  [{ lastHeartbeatAt: ago(5), lastState: 'logged_out' }, 'Logged out'],
  [{ lastHeartbeatAt: ago(5), lastState: 'error' }, 'Broken – needs update'],
  [{ lastHeartbeatAt: ago(5), lastState: 'wrong_account' }, 'Wrong WhatsApp account'],
  [{ lastHeartbeatAt: ago(5), lastState: 'loading', lastReadyAt: ago(30) }, 'Working'],
  [{ lastHeartbeatAt: ago(5), lastState: 'loading', lastReadyAt: ago(90) }, 'Stopped'],
])('status %o -> %s', (p, s) => { expect(computeStatus({ ...base, ...p } as ServiceState, now)).toBe(s); });
it.each([
  ['2026-12-23T18:00:00Z', '22:00–08:00', true],   // 23:30 IST
  ['2026-12-23T03:00:00Z', '22:00–08:00', false],  // 08:30 IST
  ['2026-12-23T06:30:00Z', '09:00-17:00', true],   // 12:00 IST
  ['2026-12-23T06:30:00Z', '', false],
  ['2026-12-23T06:30:00Z', 'abc', false],
])('offline hours at %s with %s', (t, spec, want) => { expect(isInOfflineHours(new Date(t), spec)).toBe(want); });
it('emails once when it turns red, not during offline hours for Stopped, and once when it recovers', () => {
  const common = { now: new Date('2026-12-23T18:00:00Z'), lastCheckIn: '23 Dec, 22:30', sheetUrl: 'https://x' };
  expect(decideEmail({ ...common, next: 'Stopped', lastEmailed: 'Working', offlineHours: '22:00–08:00' })).toEqual({ send: false });
  expect(decideEmail({ ...common, next: 'Logged out', lastEmailed: 'Working', offlineHours: '22:00–08:00' })).toMatchObject({ send: true, subject: 'BotLeads needs attention: Logged out', emailedStatus: 'Logged out' });
  expect(decideEmail({ ...common, next: 'Stopped', lastEmailed: 'Stopped', offlineHours: '' })).toEqual({ send: false });
  expect(decideEmail({ ...common, next: 'Working', lastEmailed: 'Stopped', offlineHours: '' })).toMatchObject({ send: true, subject: 'BotLeads is working again', emailedStatus: 'Working' });
  expect(decideEmail({ ...common, next: 'Working', lastEmailed: 'Working', offlineHours: '' })).toEqual({ send: false });
});
// retry.test.ts (uses FakeStore and the Task 6 helpers)
// formatted3Labels: a Candidate from classify('Patient Name: Asha Rao\nPatient Age: 25\nPatient Contact: 9000000001'), messageKey 'm5|0'
it('resolves AI-unavailable items once Gemini answers', () => {
  gemini.mockReturnValueOnce({ ok: false, error: 'limit', raw: '' });
  handleRequest(req(formatted3Labels), deps);           // 3 labels, below the 5 needed for the rules-only fallback -> To check, AI unavailable
  expect(store.toCheck).toHaveLength(1);
  expect(retryUnavailable(deps, 10)).toBe(1);
  expect(store.toCheck).toHaveLength(0);
  expect(store.leads).toHaveLength(1);
  expect(store.log[0].outcome).toBe('lead_added');
});
it('leaves items alone while Gemini still fails', () => {
  gemini.mockReturnValue({ ok: false, error: 'limit', raw: '' });
  handleRequest(req(formatted3Labels), deps);
  expect(retryUnavailable(deps, 10)).toBe(0);
  expect(store.toCheck).toHaveLength(1);
});
```

- [ ] **Step 2: Run the tests to confirm they fail**

Run: `npx vitest run tests/apps-script/status.test.ts tests/apps-script/retry.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement `status.ts` and `retry.ts`**

**`formatIst`:** `Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })`, assembled from its parts as `DD Mon, HH:MM`.

**`computeStatus`:**
- Stopped if there's no heartbeat, or the last one is more than 60 minutes old.
- Otherwise map the state: `ready` → Working; `loading` → Working only if `lastReadyAt` is within 60 minutes, else Stopped; `logged_out`, `error` and `wrong_account` → their status names.

**`isInOfflineHours`:** parse `HH:MM`, a separator (`–` or `-`), then `HH:MM`. Compare against the IST minute of the day. The window may cross midnight. A parse failure returns false.

**`decideEmail`:**
- If `next` is `Stopped` and we're inside offline hours, treat it as no change.
- Otherwise send only when `next !== lastEmailed`.
- Subjects: `BotLeads needs attention: <status>` when red, `BotLeads is working again` when back to Working.
- The body states the status, `Last check-in: <lastCheckIn> (IST)` and the Sheet URL. Include no patient details.

**`buildStatusView`:**
- `lastCheckIn` is `formatIst(lastHeartbeatAt)`, or `—` if there isn't one.
- `gemini` is the Gemini state text from Global Constraints.

**`retryUnavailable`:** for up to `limit` Log entries with outcome `to_check:ai_unavailable`, run `processCandidate(JSON.parse(candidateJson), deps, { isRetry: true })`. Count the ones whose returned outcome isn't `to_check:ai_unavailable`.

- [ ] **Step 4: Run the tests to confirm they pass**

Run: `npx vitest run tests/apps-script`. Expected: PASS.

- [ ] **Step 5: Commit**

`git add -A && git commit -m "feat: status, stopped-working email and AI retry"`

---

### Task 8: Apps Script on Google (glue, build and live check)

**Files:**
- Create: `apps-script/appsscript.json`, `apps-script/src/gas-store.ts`, `apps-script/src/gas-gemini.ts`, `apps-script/src/main.ts`, `build.mjs`, `.clasp.json`
- Modify: `package.json` (scripts `build` = `node build.mjs`, `push:script` = `npm run build && clasp push`)

**Interfaces:**
- Consumes: Tasks 4–7
- Produces: global Apps Script functions `doPost(e)`, `onTimer()` and `setup()`, and the deployed web app URL that the extension uses (Task 11)

- [ ] **Step 1: Write `apps-script/appsscript.json`**

`{"timeZone":"Asia/Kolkata","runtimeVersion":"V8","exceptionLogging":"STACKDRIVER","webapp":{"executeAs":"USER_DEPLOYING","access":"ANYONE_ANONYMOUS"},"oauthScopes":["https://www.googleapis.com/auth/spreadsheets.currentonly","https://www.googleapis.com/auth/script.external_request","https://www.googleapis.com/auth/script.send_mail","https://www.googleapis.com/auth/script.scriptapp"]}`

- [ ] **Step 2: Implement `gas-store.ts`, the `SheetStore` over the active spreadsheet**

Tab names and header rows (row 1):
- **Leads:** the 7 columns from Global Constraints
- **To check:** the 5 columns
- **Log:** `Logged at | Message key | Message ID | Posted date | Group | Original text | Rules found | Gemini answer | Outcome | Lead phones | Candidate`
- **Status:** a two-column layout. Labels in column A are `Extension`, `Last check-in`, `Leads today`, `To check today`, `Gemini`, `Last error`; values go in column B. Colour B1 green for `Working`, red otherwise.
- **Settings:** column A labels `Alert email`, `Dedicated number`, `Expected offline hours`, `Gemini model`, `Lead words` (comma-separated); values in column B.

Other details:
- Write dates as `Date` values with number format `dd mmm yyyy hh:mm`.
- Write phones as plain-text (`@`) format so leading digits survive.
- Keep `ServiceState` as JSON in Script Property `STATE`. The default is `lastEmailedStatus: 'Working'` and `geminiState: 'OK'`.
- `leadsForMessage`: Log rows for the `messageId` → their lead phones and posted date → Leads rows with that phone and posted date.
- `removeToCheck`: delete the To check row whose `Ref` equals the key.

- [ ] **Step 3: Implement `gas-gemini.ts`**

`askGemini(input)`: `UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', headers: { 'x-goog-api-key': key, 'Api-Revision': '2026-05-20' }, payload: JSON.stringify(buildGeminiRequest(input)), muteHttpExceptions: true })`, then `parseGeminiHttp(code, text)`. A missing `GEMINI_API_KEY` returns `{ ok: false, error: 'key', raw: 'GEMINI_API_KEY not set' }`. A thrown exception returns `unavailable`.

- [ ] **Step 4: Implement `main.ts`**

- **`doPost(e)`:** take `LockService.getScriptLock().waitLock(30000)`, run `handleRequest(JSON.parse(e.postData.contents), deps)`, and return `ContentService` JSON. A parse error returns `bad_request`.
- **`onTimer()`:**
  1. Compute the status and write the Status view.
  2. Call `decideEmail`. If it says send, `MailApp.sendEmail(alertEmail, subject, body)` and persist `lastEmailedStatus`.
  3. `retryUnavailable(deps, 10)`.
- **`setup()`:**
  1. Create any missing tabs and headers. Fill the Settings defaults: alert email = `Session.getEffectiveUser().getEmail()`, model `gemini-3.5-flash-lite`, `DEFAULT_LEAD_WORDS`.
  2. Set the spreadsheet time zone to `Asia/Kolkata`.
  3. Create `SHARED_SECRET` with `Utilities.getUuid()` if it's missing.
  4. Replace any existing `onTimer` triggers with one `everyMinutes(15)` trigger.
  5. `Logger.log` the secret and say so.

- [ ] **Step 5: Write `build.mjs` (Apps Script target)**

esbuild bundles `apps-script/src/main.ts` to `dist/apps-script/Code.js` with format `iife`, `globalName: 'BotLeads'` and target `es2019`. Add a footer:

```js
function doPost(e){return BotLeads.doPost(e)}
function onTimer(){return BotLeads.onTimer()}
function setup(){return BotLeads.setup()}
```

`main.ts` exports these three functions. Copy `appsscript.json` into `dist/apps-script/`. The extension targets are added in Task 11.

- [ ] **Step 6: Verify the build**

Run: `npm run build && grep -c "^function \(doPost\|onTimer\|setup\)(" dist/apps-script/Code.js`. Expected: `3`. Also run `npm test` and `npm run typecheck`, and expect both to pass.

- [ ] **Step 7: Live deploy (with the user, using fake data only)**

The user does these steps:
1. Enable the Apps Script API at `https://script.google.com/home/usersettings`.
2. Run `npx clasp login`.
3. Run `npx clasp create --type sheets --title "BotLeads" --rootDir dist/apps-script`. In clasp 3, the commands may be named `create-script`; run `npx clasp --help` to confirm.
4. Make sure `.clasp.json` sits in the project root with `"rootDir": "dist/apps-script"`.
5. Run `npm run push:script`.
6. In the editor (`npx clasp open-script`, or `open`), run `setup` and authorise it. Copy the logged secret.
7. Create an API key in Google AI Studio and put it in Project Settings → Script Properties as `GEMINI_API_KEY`.
8. Deploy: `npx clasp create-deployment` (or `deploy`). The URL is `https://script.google.com/macros/s/<deploymentId>/exec`.

Then check it:
- Run `curl -sL -X POST "$URL" -H 'Content-Type: text/plain' --data '{"secret":"<secret>","type":"heartbeat","state":"ready","extensionVersion":"test","waJsVersion":"test"}'`. Expected: `{"ok":true,"settings":{...}}`, and the Status tab shows `Working`.
- Post the `FORMATTED_LEAD` fixture as a candidate (build the JSON with `postedAt` set to now). Expected: `"outcome":"lead_added"`, and a Leads row reading Asha Rao / 9000000001 / 25 / Female / sleep disturbance.

Record the deployment ID in `docs/SETUP-GUIDE.md` (Task 13), not in git-tracked config.

- [ ] **Step 8: Commit**

`git add -A && git commit -m "feat: Apps Script glue, build and deployment"`

---

### Task 9: Extension message processor

**Files:**
- Create: `extension/src/page/processor.ts`
- Test: `tests/extension/processor.test.ts`

**Interfaces:**
- Consumes: `classify` (Task 3); `Candidate`, `ExtState`, `ExtSettings` and `NearMiss` (types)
- Produces:
  ```ts
  interface WaMessage { id: string; chatId: string; chatName: string; isGroup: boolean; timestamp: number /* epoch s */; type: string; body: string; mentionedNumbers: string[]; quotedBody: string | null; editedAt: number | null }
  interface WaAdapter {
    waitUntilReady(timeoutMs: number): Promise<void>;
    isAuthenticated(): boolean;
    getMyNumber(): string | null;
    listGroups(): Promise<{ id: string; name: string }[]>;
    getMessagesAfter(chatId: string, afterTs: number, limit: number): Promise<WaMessage[]>; // inclusive, oldest first
    onNewMessage(cb: (m: WaMessage) => void): void;
    onEdit(cb: (m: WaMessage) => void): void;
    onRevoke(cb: (messageId: string) => void): void;
    onLogout(cb: () => void): void;
  }
  interface ProcessorDeps {
    adapter: WaAdapter; checkpoints: Record<string, number>;
    saveCheckpoint(chatId: string, ts: number): void;
    sendCandidate(c: Candidate): void; sendRevoke(messageId: string): void; saveNearMiss(n: NearMiss): void;
    nowSeconds(): number;
  }
  function createProcessor(deps: ProcessorDeps): {
    start(settings: ExtSettings): Promise<void>;   // ready wait, account check, catch-up, then live
    updateSettings(s: ExtSettings): Promise<void>;  // re-checks the account; catches up if it just became valid
    handle(m: WaMessage): void;
    getState(): ExtState;
  }
  ```

- [ ] **Step 1: Write the failing tests**

Use a `FakeAdapter` (in the test file) with controllable `myNumber`, groups, stored messages and emit helpers. The settings are `{ dedicatedNumber: '9000000010', leadWords: DEFAULT_LEAD_WORDS }` and the adapter's number is `'919000000010'`.

| Test | Expected |
|---|---|
| The adapter number is `919000000011` | `getState()` is `'wrong_account'`, and nothing is sent for a formatted message |
| `dedicatedNumber` is `''` | `'wrong_account'` |
| `updateSettings` fixes the number | state becomes `'ready'` and catch-up runs |
| A group message with `FORMATTED_LEAD`, id `m1`, `chatName` `Referrals A`, timestamp `1798002720` | `sendCandidate` is called with `{messageKey:'m1|0', messageId:'m1', group:'Referrals A', postedAt:'2026-12-23T05:12:00.000Z', phones:['9000000001'], isEdit:false}` (via `toMatchObject`) |
| `UPDATE_MSG` | nothing is sent, and no near-miss is saved |
| `NEAR_MISS_CHAT` | `saveNearMiss` is called with `{group:'Referrals A', reason:'phone + 1 lead word'}`, text capped at 500 characters |
| `isGroup: false`, or `type: 'vcard'` | ignored |
| `type: 'image'` with a body (caption) of `FORMATTED_LEAD` | candidate |
| An edit event, `editedAt` `1798002900` | `messageKey` `'m1|1798002900'`, `isEdit: true` |
| A revoke event `m1` | `sendRevoke('m1')` |
| No checkpoint for a group | `saveCheckpoint(chat, nowSeconds())`, and `getMessagesAfter` isn't called for it |
| Checkpoint `100` with 120 stored messages | `getMessagesAfter(chat, 100, 50)` is called repeatedly until a page has fewer than 50 messages; messages are handled oldest first; the checkpoint ends at the newest timestamp |
| A live message older than the checkpoint | the checkpoint doesn't move backwards |
| The logout callback fires | `'logged_out'` |
| `waitUntilReady` rejects | `'error'` |

- [ ] **Step 2: Run the tests to confirm they fail**

Run: `npx vitest run tests/extension/processor.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement `createProcessor`**

**Start:**
- The state starts as `loading`.
- `start` waits for `waitUntilReady(120000)`; if it fails, the state becomes `error`.
- Account check: compare the last 10 digits of `getMyNumber()` with `dedicatedNumber`. A blank or mismatched number gives `wrong_account`. If `!isAuthenticated()`, the state is `logged_out`.
- Register the event handlers once.
- Run catch-up across `listGroups()` before setting `ready`.

**Handling messages:**
- `handle` drops everything unless the state is `ready`, or the call comes from catch-up.
- `postedAt` is `new Date(timestamp * 1000).toISOString()`.
- A candidate takes `text` and `quotedText` from the classification.
- `saveCheckpoint(chatId, Math.max(old, m.timestamp))` runs after each group message is handled.

- [ ] **Step 4: Run the tests to confirm they pass**

Run: `npx vitest run tests/extension/processor.test.ts`. Expected: PASS.

- [ ] **Step 5: Commit**

`git add -A && git commit -m "feat: extension message processor with catch-up"`

---

### Task 10: Extension background (outbox, near-miss list, Apps Script client)

**Files:**
- Create: `extension/src/background/outbox.ts`, `extension/src/background/near-misses.ts`, `extension/src/background/api.ts`
- Test: `tests/extension/outbox.test.ts`, `tests/extension/near-misses.test.ts`, `tests/extension/api.test.ts`

**Interfaces:**
- Consumes: `ExtBody`, `ExtResponse` and `NearMiss` (types)
- Produces:
  ```ts
  // outbox.ts
  interface OutboxItem { id: string; body: ExtBody; attempts: number; nextAttemptAt: number /* ms */ }
  function enqueue(q: OutboxItem[], body: OutboxItem['body'], now: number): OutboxItem[]   // id = messageKey, or 'revoke:'+messageId; duplicates by id are ignored
  function due(q: OutboxItem[], now: number): OutboxItem[]
  function markSent(q: OutboxItem[], id: string): OutboxItem[]
  function markFailed(q: OutboxItem[], id: string, now: number): OutboxItem[]   // backoff 1, 2, 5, 10, 15 min, then 15 min forever; never drops
  // near-misses.ts
  function addNearMiss(list: NearMiss[], n: NearMiss, now: number): NearMiss[]   // prunes >14 days, caps at the newest 500
  // api.ts
  function postJson(fetchFn: typeof fetch, url: string, secret: string, body: ExtBody): Promise<ExtResponse>  // throws on network error, non-2xx, or non-JSON
  ```

- [ ] **Step 1: Write the failing tests**

```ts
it('queues, backs off, and never drops an item', () => {   // Review Focus 3
  let q = enqueue([], { type: 'candidate', candidate: cand }, 0);
  q = enqueue(q, { type: 'candidate', candidate: cand }, 0);
  expect(q).toHaveLength(1);
  q = markFailed(q, cand.messageKey, 0);
  expect(q[0]).toMatchObject({ attempts: 1, nextAttemptAt: 60_000 });
  expect(due(q, 59_999)).toEqual([]);
  for (let i = 0; i < 20; i++) q = markFailed(q, cand.messageKey, 0);
  expect(q).toHaveLength(1);
  expect(q[0].nextAttemptAt).toBe(15 * 60_000);
  expect(JSON.parse(JSON.stringify(q))).toEqual(q);   // safe to persist in chrome.storage
  expect(markSent(q, cand.messageKey)).toEqual([]);
});
it('prunes near misses older than 14 days and caps at 500', () => {
  const now = Date.parse('2026-12-23T05:00:00Z');
  const old = { at: '2026-12-08T05:00:00Z', group: 'g', text: 't', reason: 'r' };
  expect(addNearMiss([old], { ...old, at: '2026-12-23T04:00:00Z' }, now)).toHaveLength(1);
  const many = Array.from({ length: 505 }, (_, i) => ({ ...old, at: new Date(now - i * 1000).toISOString() }));
  expect(addNearMiss(many.slice(1), many[0], now)).toHaveLength(500);
});
it('posts JSON with the secret and throws on failure', async () => {
  const f = vi.fn().mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
  await expect(postJson(f, 'https://u', 's', { type: 'revoke', messageId: 'm1' })).resolves.toEqual({ ok: true });
  expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ secret: 's', type: 'revoke', messageId: 'm1' });
  f.mockResolvedValue(new Response('<html>', { status: 200 }));
  await expect(postJson(f, 'https://u', 's', { type: 'revoke', messageId: 'm1' })).rejects.toThrow();
  f.mockRejectedValue(new TypeError('offline'));
  await expect(postJson(f, 'https://u', 's', { type: 'revoke', messageId: 'm1' })).rejects.toThrow();
});
```

- [ ] **Step 2: Run the tests to confirm they fail**

Run: `npx vitest run tests/extension`. Expected: FAIL, because the new modules aren't found.

- [ ] **Step 3: Implement `outbox.ts`, `near-misses.ts` and `api.ts`**

`postJson` uses `method: 'POST'`, `headers: { 'Content-Type': 'text/plain;charset=utf-8' }` and `redirect: 'follow'`. It throws if `!res.ok`, or if the body doesn't parse as JSON.

- [ ] **Step 4: Run the tests to confirm they pass**

Run: `npx vitest run tests/extension`. Expected: PASS.

- [ ] **Step 5: Commit**

`git add -A && git commit -m "feat: extension outbox, near-miss list and API client"`

---

### Task 11: WhatsApp Web wiring, manifest, options page and live check

**Files:**
- Create: `extension/manifest.json`, `extension/options.html`, `extension/src/protocol.ts`, `extension/src/page/wa-adapter.ts`, `extension/src/page/main.ts`, `extension/src/content/bridge.ts`, `extension/src/background/worker.ts`, `extension/src/options/options.ts`
- Modify: `build.mjs` (extension targets)

**Interfaces:**
- Consumes: Task 9 (`createProcessor`, `WaAdapter`, `WaMessage`); Task 10; the web app URL and secret from Task 8
- Produces: `dist/extension/`, which loads unpacked in Chrome
- `protocol.ts`, exactly:
  ```ts
  type PageToBridge =
    | { kind: 'candidate'; candidate: Candidate } | { kind: 'revoke'; messageId: string }
    | { kind: 'near_miss'; nearMiss: NearMiss } | { kind: 'set_checkpoint'; chatId: string; ts: number }
    | { kind: 'get_init'; reqId: string } | { kind: 'state'; reqId: string; state: ExtState; waJsVersion: string };
  type BridgeToPage =
    | { kind: 'init'; reqId: string; settings: ExtSettings | null; checkpoints: Record<string, number> }
    | { kind: 'settings'; settings: ExtSettings } | { kind: 'get_state'; reqId: string };
  // window.postMessage envelope: { botleads: 'page' | 'bridge', msg }. Receivers check event.source === window and the tag.
  ```

- [ ] **Step 1: Confirm the wa-js API before writing the adapter**

After `npm install`, read the type definitions under `node_modules/@wppconnect/wa-js/dist/` and note the exact signatures for:
- `WPP.webpack.onReady` (or `onFullReady`)
- `WPP.conn.isAuthenticated`, `WPP.conn.getMe`
- `WPP.chat.list` (or `getList`) with a groups-only option
- `WPP.chat.getMessages` and its `count`, `direction` and `id` options
- the events `chat.new_message`, `chat.message_edit`, `chat.message_revoke`, `conn.logout`
- the message fields for body or caption, `t`, `type`, `mentionedJidList`, quoted message, and group name

Write down anything that differs from the names above in a comment at the top of `wa-adapter.ts`.

- [ ] **Step 2: Implement `wa-adapter.ts`**

`createWaAdapter(WPP): WaAdapter` maps the raw messages:
- `id`: the serialized id
- `body`: the text body, or the caption for media
- `mentionedNumbers`: the user part of each mentioned id
- `quotedBody`: the quoted message's body, if any
- `editedAt`: the edit timestamp in seconds, otherwise null

`getMessagesAfter` pages backwards from the newest message with `getMessages` until it reaches `afterTs`. It returns messages with `t >= afterTs`, oldest first, capped at `limit`. It uses no send or read-marking calls.

- [ ] **Step 3: Implement `main.ts`, `bridge.ts` and `worker.ts`**

**`main.ts` (MAIN world):**
1. Post `get_init`. The bridge replies with the settings and checkpoints.
2. If the settings are null, report state `loading` until a `settings` message arrives.
3. Build the processor with deps that post `candidate`, `revoke`, `near_miss` and `set_checkpoint`.
4. Answer `get_state` with `processor.getState()` and `WPP.version ?? 'unknown'`.
5. On `settings`, call `processor.updateSettings`.

**`bridge.ts` (isolated world):** relays between the page and `chrome.runtime.sendMessage`, and answers the worker's `get_state` by asking the page. If there's no reply within 10 seconds, it returns nothing.

**`worker.ts` (service worker):**
- **Storage keys:** `config` `{appsScriptUrl, secret}`, `settings`, `checkpoints`, `outbox`, `nearMisses`, `lastHeartbeat` `{at, ok, error}`.
- **Alarms:** `heartbeat` every 15 min and `flush` every 1 min. Create them on `onInstalled` and `onStartup`, and also send a heartbeat immediately.
- **Flush:** for each item in `due()`, `postJson`, then `markSent` or `markFailed`, and persist after each.
- **Heartbeat:**
  1. Find a `https://web.whatsapp.com/*` tab and ask it for its state through the bridge.
  2. If there's no tab or no reply, send nothing, so Apps Script reports Stopped after 60 minutes.
  3. Otherwise post the heartbeat, store the returned settings, and send `{kind:'settings'}` to the tab.
- **`get_init`:** reply with the stored settings and checkpoints.

- [ ] **Step 4: Write `manifest.json` and the options page**

**`manifest.json`:**
- MV3, name `BotLeads`, version `1.0.0`
- `permissions: ["storage","alarms"]`
- `host_permissions` for `https://web.whatsapp.com/*`, `https://script.google.com/*` and `https://script.googleusercontent.com/*`
- background `{ "service_worker": "worker.js", "type": "module" }`
- content scripts:
  - `wppconnect-wa.js` and `page.js` with `"world": "MAIN"` and `"run_at": "document_end"`
  - `bridge.js` with `"run_at": "document_start"`
- `options_page: "options.html"`

**Options page:**
- Apps Script URL and secret inputs, with a Save button
- the last heartbeat result
- the outbox length
- a near-miss table (date, group, first 200 characters, reason), read from storage

- [ ] **Step 5: Extend `build.mjs` and verify the build**

Add esbuild targets with target `chrome120`:
- `page/main.ts` → `dist/extension/page.js` (iife)
- `content/bridge.ts` → `bridge.js` (iife)
- `background/worker.ts` → `worker.js` (esm)
- `options/options.ts` → `options.js` (iife)

Copy `manifest.json`, `options.html` and `node_modules/@wppconnect/wa-js/dist/wppconnect-wa.js` into `dist/extension/`.

Run: `npm run build && ls dist/extension`. Expected: `bridge.js manifest.json options.html options.js page.js worker.js wppconnect-wa.js`. Also run `npm test` and `npm run typecheck` and expect both to pass. Run `grep -rnE "sendTextMessage|sendMessage\(|markIsRead|sendSeen|react" extension/src/page`. Expected: no matches.

- [ ] **Step 6: Live check (the user, on the laptop, with WhatsApp Web logged in on the dedicated number)**

1. Open `chrome://extensions`, turn on Developer mode, choose Load unpacked, and select `dist/extension`.
2. In the options page, enter the web app URL and the secret.
3. Open `web.whatsapp.com` and wait for the chats to load.
4. In DevTools on that tab, paste this snippet. It prints structure only, no message content:
   ```js
   const g = (await WPP.chat.list({ onlyGroups: true }))[0];
   const ms = await WPP.chat.getMessages(g.id, { count: 30 });
   console.table(ms.map(m => ({ type: m.type, hasBody: !!m.body, atDigits: /@\d+/.test(m.body ?? ''), mentions: (m.mentionedJidList ?? []).length, quoted: !!m.quotedMsg })));
   ```
   For any row where `mentions > 0`, `atDigits` should be `true`. That confirms spec §6.1 step 2.

   If it's `false`, mentions are stored another way. The user reports this, and `stripMentions` and `classify` gain the handling (with a test) before going further.
5. Within 15 minutes, the Status tab shows `Working`.

- [ ] **Step 7: Commit**

`git add -A && git commit -m "feat: WhatsApp Web wiring, service worker and options page"`

---

### Task 12: Export tuning tool

**Files:**
- Create: `tools/export-parser.ts`, `tools/tune.ts`, `tools/tune-export.ts`
- Modify: `package.json` (script `tune` = `tsx tools/tune-export.ts`)
- Test: `tests/tools/export-parser.test.ts`, `tests/tools/tune.test.ts`

**Interfaces:**
- Consumes: `classify` and `DEFAULT_LEAD_WORDS`
- Produces:
  ```ts
  interface ExportMessage { postedAt: string; sender: string; body: string }
  function parseExport(text: string): ExportMessage[]
  function runTuning(msgs: ExportMessage[], leadWords: string[]): { total: number; candidates: ExportMessage[]; nearMisses: { msg: ExportMessage; reason: string }[] }
  function renderReport(r: ReturnType<typeof runTuning>): string   // self-contained HTML
  ```
- Command: `npm run tune -- <path-to-export.txt>` writes `<path>.report.html` next to the export and prints only the three counts.

- [ ] **Step 1: Write the failing tests**

```ts
const ANDROID = '23/12/26, 10:42 am - Sahil Test: Patient Name: A\nPatient Age: 30\nPatient Contact: 9000000001\n23/12/26, 10:43 am - Neha Test: ok\n23/12/26, 10:44 am - Neha Test: <Media omitted>';
const IOS = '[23/12/26, 10:42:13 AM] Sahil Test: pls call 9000000006\n[23/12/26, 10:43:00 AM] Neha Test: fine';
it('parses Android exports with continuation lines', () => {
  const m = parseExport(ANDROID);
  expect(m).toHaveLength(3);
  expect(m[0]).toEqual({ postedAt: '2026-12-23T05:12:00.000Z', sender: 'Sahil Test', body: 'Patient Name: A\nPatient Age: 30\nPatient Contact: 9000000001' });
});
it('parses iOS exports', () => { expect(parseExport(IOS).map(x => x.sender)).toEqual(['Sahil Test', 'Neha Test']); });
it('counts candidates and near misses', () => {
  const r = runTuning([...parseExport(ANDROID), ...parseExport(IOS)], DEFAULT_LEAD_WORDS);
  expect([r.total, r.candidates.length, r.nearMisses.length]).toEqual([5, 1, 1]);
  expect(renderReport(r)).toContain('Possible leads: 1');
});
```

- [ ] **Step 2: Run the tests to confirm they fail**

Run: `npx vitest run tests/tools`. Expected: FAIL.

- [ ] **Step 3: Implement**

- Export times are IST, and dates are DD/MM/YY. Convert to UTC ISO.
- A header line matches `^\[?(\d{1,2})/(\d{1,2})/(\d{2,4}), (\d{1,2}):(\d{2})(?::\d{2})?\s?([ap]m)?\]?\s?-?\s?([^:]+): (.*)$`, case-insensitive. Any other line continues the previous message's body.
- `runTuning` calls `classify` with an empty mention list and `quotedBody: null`.
- `renderReport` escapes HTML, and opens with `Messages: N`, `Possible leads: N` and `Near misses: N`.

- [ ] **Step 4: Run the tests to confirm they pass**

Run: `npx vitest run tests/tools`. Expected: PASS.

- [ ] **Step 5: Commit**

`git add -A && git commit -m "feat: chat export tuning tool"`

---

### Task 13: Guides, update command and end-to-end check

**Files:**
- Create: `docs/SETUP-GUIDE.md`, `docs/UPDATE-GUIDE.md`
- Modify: `package.json` (script `update-wajs` = `npm install @wppconnect/wa-js@latest && npm run build && npm test`; script `deploy:script` = `npm run push:script && clasp create-deployment -i <deploymentId>`, or `deploy -i`, keeping the same URL)

**Interfaces:**
- Consumes: everything above

- [ ] **Step 1: Write `docs/SETUP-GUIDE.md`**

Write numbered steps for the user, in this order:
1. Install Node.
2. Run `npm install`.
3. Do Task 8 Step 7 (Google side: API toggle, clasp login, create, push, run `setup`, add the Gemini key, deploy, record the deployment ID).
4. Do Task 11 Step 6 (Load unpacked, options page).
5. Fill the Settings tab: the dedicated number, and expected offline hours if the laptop is switched off nightly.
6. Laptop checklist from the spec's §8: Chrome opens at sign-in with WhatsApp Web pinned; never sleep while plugged in; Windows Update active hours; one WhatsApp Web tab only; open the dedicated phone every 2 weeks.
7. Exports go in `exports/`, which git ignores. Use `npm run tune -- exports/<file>.txt`.

- [ ] **Step 2: Write `docs/UPDATE-GUIDE.md`**

Steps for when the Status tab or an email says `Broken – needs update`:
1. Run `npm run update-wajs`.
2. If the tests fail, open Claude Code in this folder and ask it to fix the adapter against the new wa-js types.
3. Click Reload on BotLeads in `chrome://extensions` and refresh the WhatsApp Web tab.
4. Within 15 minutes, Status should show `Working`.

For Apps Script changes, run `npm run deploy:script`.

- [ ] **Step 3: End-to-end check in a test group (the user, fake data only)**

The user creates a WhatsApp group "BotLeads Test" containing the dedicated number and their own number, then posts each fixture from their own phone and checks the Sheet within 2 minutes:

| Post | Expected in the Sheet |
|---|---|
| `FORMATTED_LEAD` | a Leads row: Asha Rao (Mother : Meena Rao) or Asha Rao / 9000000001 / 25 / Female / sleep disturbance |
| The same text again in a second test group | no new row; Log shows `repeat_skipped` |
| `OFF_FORMAT_LEAD`, with a real @mention of a saved test contact in place of `@919000000099` | a Leads row with phone 9000000002, or a To check row `Gemini unsure` |
| `UPDATE_MSG`, then `MENTION_ONLY_CHAT` (with a real @mention) | nothing in Leads or To check |
| `NEAR_MISS_CHAT` | nothing in the Sheet; it appears in the options page near-miss table |
| Turn off the laptop's Wi-Fi, post `FORMATTED_LEAD` with the phone changed to 9000000011, then turn Wi-Fi back on | the row arrives within about 2 minutes of reconnecting |
| Close Chrome, post `FORMATTED_LEAD` with phone 9000000012, then reopen Chrome and WhatsApp Web | the row arrives after catch-up |
| Edit the last test lead's age within 15 minutes | its row's Age updates |

- [ ] **Step 4: Final verification**

Run `npm test && npm run typecheck && npm run build`. Expected: everything passes, and `dist/extension` and `dist/apps-script/Code.js` exist.

- [ ] **Step 5: Commit**

`git add -A && git commit -m "docs: setup and update guides"`
