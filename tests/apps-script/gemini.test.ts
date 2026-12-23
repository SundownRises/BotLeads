import { describe, it, expect } from 'vitest';
import { buildGeminiRequest, parseGeminiHttp } from '../../apps-script/src/gemini';

const ok = (obj: unknown) => JSON.stringify({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: JSON.stringify(obj) }] }] });
const fullLead = { patient_name: 'Kiran Das', age: '40', gender: 'Male', condition: 'back pain', city: 'Nagpur', patient_phone_ref: 'PHONE2' };

describe('apps-script/gemini request', () => {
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
  it('lays out the input and leaves out the quoted part when there is none', () => {
    const withQuote: any = buildGeminiRequest({ model: 'm', message: 'hi [PHONE1]', quoted: 'q' });
    expect(withQuote.input).toBe('Message:\nhi [PHONE1]\n\nQuoted message:\nq');
    const noQuote: any = buildGeminiRequest({ model: 'm', message: 'hi', quoted: null });
    expect(noQuote.input).toBe('Message:\nhi');
    const emptyQuote: any = buildGeminiRequest({ model: 'm', message: 'hi', quoted: '' });
    expect(emptyQuote.input).toBe('Message:\nhi');
  });
  it('asks for a text JSON response whose leads carry six required string fields', () => {
    const b: any = buildGeminiRequest({ model: 'm', message: 'hi', quoted: null });
    expect(b.response_format.type).toBe('text');
    const s = b.response_format.schema;
    expect(s.required).toEqual(['verdict', 'reason', 'leads']);
    expect(s.properties.reason.type).toBe('string');
    expect(s.properties.leads.type).toBe('array');
    const fields = ['patient_name', 'age', 'gender', 'condition', 'city', 'patient_phone_ref'];
    expect(s.properties.leads.items.required).toEqual(fields);
    for (const f of fields) expect(s.properties.leads.items.properties[f].type).toBe('string');
  });
  it('states the extraction rules in the system instruction', () => {
    const b: any = buildGeminiRequest({ model: 'm', message: 'hi', quoted: null });
    const si: string = b.system_instruction;
    expect(si).toMatch(/only from what the message says/i);
    expect(si).toMatch(/never guess (it|gender) from a name/i);
    expect(si).toMatch(/only if a place is named/i);
    expect(si).toMatch(/remarks, diagnosis or complaint/i);
    expect(si).toMatch(/case update about an existing patient.*not_lead/i);
    expect(si).toMatch(/contact, book or assess.*lead/i);
    expect(si).toContain('[PHONE1]');
  });
});

describe('apps-script/gemini response', () => {   // Review Focus 4
  it('parses and normalises loosely typed fields', () => {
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

  it('returns the whole verdict and keeps the body as raw', () => {
    const body = ok({ verdict: 'lead', reason: 'asks to book an assessment', leads: [fullLead] });
    expect(parseGeminiHttp(200, body)).toEqual({
      ok: true,
      raw: body,
      verdict: {
        verdict: 'lead', reason: 'asks to book an assessment',
        leads: [{ patientName: 'Kiran Das', age: 40, gender: 'Male', condition: 'back pain', city: 'Nagpur', patientPhoneRef: 'PHONE2' }],
      },
    });
  });
  it('accepts not_lead and unsure with no leads', () => {
    for (const v of ['not_lead', 'unsure'] as const) {
      expect(parseGeminiHttp(200, ok({ verdict: v, reason: 'r', leads: [] }))).toMatchObject({ ok: true, verdict: { verdict: v, leads: [] } });
    }
  });
  it('turns missing, null and non-string fields into null', () => {
    const r = parseGeminiHttp(200, ok({ verdict: 'lead', leads: [{ patient_name: null, gender: 1, city: '  ' }] }));
    expect(r.ok && r.verdict).toEqual({
      verdict: 'lead', reason: '',
      leads: [{ patientName: null, age: null, gender: null, condition: null, city: null, patientPhoneRef: null }],
    });
  });
  it.each([
    [25, 25], ['0', 0], ['120', 120], ['121', null], ['age 7 (turning 8)', 7], ['twenty', null], ['', null],
  ])('normalises age %j to %j', (age, want) => {
    const r = parseGeminiHttp(200, ok({ verdict: 'lead', reason: '', leads: [{ ...fullLead, age }] }));
    expect(r.ok && r.verdict.leads[0].age).toBe(want);
  });
  it.each([
    ['m', 'Male'], ['MALE', 'Male'], [' Female ', 'Female'], ['f', 'Female'], ['Mr', null], ['unknown', null],
  ])('normalises gender %j to %j', (gender, want) => {
    const r = parseGeminiHttp(200, ok({ verdict: 'lead', reason: '', leads: [{ ...fullLead, gender }] }));
    expect(r.ok && r.verdict.leads[0].gender).toBe(want);
  });
  it.each([
    ['[PHONE3]', 'PHONE3'], [' phone1 ', 'PHONE1'], ['null', null], ['9000000001', null],
  ])('normalises patient_phone_ref %j to %j', (ref, want) => {
    const r = parseGeminiHttp(200, ok({ verdict: 'lead', reason: '', leads: [{ ...fullLead, patient_phone_ref: ref }] }));
    expect(r.ok && r.verdict.leads[0].patientPhoneRef).toBe(want);
  });
  it('trims text fields', () => {
    const r = parseGeminiHttp(200, ok({ verdict: 'lead', reason: ' r ', leads: [{ ...fullLead, patient_name: ' Kiran Das ', city: ' Nagpur\n' }] }));
    expect(r.ok && [r.verdict.reason, r.verdict.leads[0].patientName, r.verdict.leads[0].city]).toEqual(['r', 'Kiran Das', 'Nagpur']);
  });
  it('reads the first model_output step and its first text item', () => {
    const body = JSON.stringify({
      status: 'completed',
      steps: [
        { type: 'thought', content: [{ type: 'text', text: 'thinking' }] },
        { type: 'model_output', content: [{ type: 'image' }, { type: 'text', text: JSON.stringify({ verdict: 'unsure', reason: 'first', leads: [] }) }, { type: 'text', text: 'second' }] },
        { type: 'model_output', content: [{ type: 'text', text: JSON.stringify({ verdict: 'lead', reason: 'later', leads: [] }) }] },
      ],
    });
    expect(parseGeminiHttp(200, body)).toMatchObject({ ok: true, verdict: { verdict: 'unsure', reason: 'first' } });
  });

  it.each([
    ['401', 401, 'x', 'key'],
    ['400 with API_KEY_INVALID', 400, '{"error":{"code":400,"status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}', 'key'],
    ['400 for another reason', 400, '{"error":{"message":"Invalid JSON payload"}}', 'unavailable'],
    ['503', 503, 'x', 'unavailable'],
    ['in_progress', 200, JSON.stringify({ status: 'in_progress', steps: [] }), 'unavailable'],
    ['no status', 200, JSON.stringify({ steps: [] }), 'unavailable'],
    ['a JSON array body', 200, '[]', 'unavailable'],
    ['a JSON null body', 200, 'null', 'unavailable'],
    ['steps not an array', 200, JSON.stringify({ status: 'completed', steps: {} }), 'unavailable'],
    ['no model_output step', 200, JSON.stringify({ status: 'completed', steps: [{ type: 'thought', content: [] }] }), 'unavailable'],
    ['no text item', 200, JSON.stringify({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'image' }] }] }), 'unavailable'],
    ['text not a string', 200, JSON.stringify({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: 5 }] }] }), 'unavailable'],
    ['model text not JSON', 200, JSON.stringify({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Sure! {"verdict":' }] }] }), 'unavailable'],
    ['model JSON a string', 200, ok('lead'), 'unavailable'],
    ['verdict missing', 200, ok({ reason: '', leads: [] }), 'unavailable'],
    ['leads missing', 200, ok({ verdict: 'lead', reason: '' }), 'unavailable'],
    ['leads not an array', 200, ok({ verdict: 'lead', reason: '', leads: 'Asha' }), 'unavailable'],
    ['a lead that is not an object', 200, ok({ verdict: 'lead', reason: '', leads: [fullLead, 'Asha'] }), 'unavailable'],
  ])('maps %s to an error', (_name, s, body, e) => { expect(parseGeminiHttp(s, body)).toMatchObject({ ok: false, error: e }); });

  it('says why in a short detail, for the Status tab (Ruling 64)', () => {
    const retired = '{"error":{"code":404,"message":"models/gemini-x is not found for API version v1beta","status":"NOT_FOUND"}}';
    expect(parseGeminiHttp(404, retired)).toMatchObject({ ok: false, error: 'unavailable', detail: 'HTTP 404: models/gemini-x is not found for API version v1beta' });
    expect(parseGeminiHttp(503, '<html>busy</html>')).toMatchObject({ error: 'unavailable', detail: 'HTTP 503' });
    expect(parseGeminiHttp(429, '{"error":{"message":"Resource has been exhausted"}}')).toMatchObject({ error: 'limit', detail: 'HTTP 429: Resource has been exhausted' });
    expect(parseGeminiHttp(403, 'x')).toMatchObject({ error: 'key', detail: 'HTTP 403' });
    expect(parseGeminiHttp(200, JSON.stringify({ status: 'failed', steps: [] }))).toMatchObject({ error: 'unavailable', detail: 'no readable verdict (HTTP 200)' });
    expect(parseGeminiHttp(400, `{"error":{"message":"${'y'.repeat(400)}"}}`)).toMatchObject({ detail: `HTTP 400: ${'y'.repeat(200)}` });
  });
  it('keeps raw on errors, cut to 5,000 characters', () => {
    expect(parseGeminiHttp(500, 'boom')).toEqual({ ok: false, error: 'unavailable', raw: 'boom', detail: 'HTTP 500' });
    const long = 'x'.repeat(6000);
    expect(parseGeminiHttp(500, long).raw).toBe('x'.repeat(5000));
    const longOk = ok({ verdict: 'not_lead', reason: 'y'.repeat(6000), leads: [] });
    const r = parseGeminiHttp(200, longOk);
    expect(r.ok).toBe(true);
    expect(r.raw).toBe(longOk.slice(0, 5000));
  });
});
