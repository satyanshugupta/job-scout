import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { loadConfig } from '../src/config.ts';
import { contactIn, dueForReminder, writeEmail } from '../src/email.ts';
import { gmailScript } from '../src/gmail.ts';
import { findRecruiter } from '../src/recruiter.ts';
import { Store } from '../src/store.ts';
import type { Job } from '../src/types.ts';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const cfg = loadConfig('examples/private', new Date('2026-12-25'));
const job = (description: string): Job => ({ id: 'a', source: 'x', company: 'Good Co', title: 'Full Stack Engineer', url: 'u', applyUrl: 'u', description, locations: ['India'], workplace: 'remote' });

test('it uses only an address the ad gives for applications', () => {
  const cases: [string, string | undefined][] = [
    ['Send your resume to Priya at priya.k@goodco.in.', 'priya.k@goodco.in'],
    ['Questions: hello@goodco.in. To apply, write to careers@goodco.in', 'careers@goodco.in'],
    ['Apply: jobs [at] goodco [dot] com', 'jobs@goodco.com'],
    ['If you need an accommodation because of a disability, contact hr@goodco.com', undefined],
    ['We never ask for money. Report fraud to talent@goodco.com', undefined],
    ['Contact privacy@goodco.com or noreply@goodco.com', undefined],
    ['See https://goodco.com/@team and react@18.2.0', undefined],
    ['Write to hr@thinkbig.com', undefined],
  ];
  for (const [ad, want] of cases) assert.equal(contactIn(job(ad), ['ThinkBig Software Pvt. Ltd.']), want, ad);
});

test('the email is short, true and never mentions pay', () => {
  const { subject, body } = writeEmail({ ...job('We use React, Node.js and MongoDB. Salary 20 LPA.'), site: 'Naukri' }, ['React', 'Node.js'], cfg.profile, cfg.settings);
  assert.match(subject, /^Full Stack Engineer: \d+\+ years with React and Node\.js$/);
  assert.match(body, /at Good Co on Naukri/);
  assert.ok(body.includes(cfg.profile.name) && body.includes(cfg.profile.contact.phone));
  assert.doesNotMatch(body, /MongoDB|LPA|CTC|salary|undefined/i);
  assert.ok(body.split(/\s+/).length < 170);
  const facts = cfg.profile.projects.flatMap((p) => p.bullets.map((b) => b.text));
  for (const line of body.split('\n').filter((l) => l.startsWith('- '))) assert.ok(facts.includes(line.slice(2)), line);
});

test('it reminds once, after five days, on a working day', () => {
  const sent = { key: 'k', at: '2026-12-29T05:00:00Z', company: 'Good Co' };
  const due = (day: string, more = {}) => dueForReminder({ ...sent, ...more }, 'Asia/Kolkata', new Date(day));
  assert.equal(due('2027-01-01T06:00:00Z'), false);
  assert.equal(due('2027-01-03T06:00:00Z'), false, 'Sunday');
  assert.equal(due('2027-01-04T06:00:00Z'), true, 'Monday');
  assert.equal(due('2027-01-04T06:00:00Z', { reminded: true }), false);
});

test('a recruiter is used only when Hunter clearly has the same company and a good address', async () => {
  const person = (value: string, position: string, status = 'valid', confidence = 95) => ({ value, first_name: 'Priya', last_name: 'Rao', position, confidence, verification: { status } });
  const ask = async (organization: string, emails: object[], store = new Store(':memory:')) => {
    let calls = 0;
    globalThis.fetch = (async (url: string, o: { headers: Record<string, string> }) => {
      calls++;
      assert.equal(o.headers['X-API-KEY'], 'secret');
      assert.ok(!String(url).includes('secret'), 'the key stays out of the address');
      return Response.json({ data: { organization, emails } });
    }) as unknown as typeof fetch;
    const found = await findRecruiter('Good Co Pvt. Ltd.', store, 'secret');
    await findRecruiter('Good Co Pvt. Ltd.', store, 'secret');
    assert.equal(calls, 1, 'one lookup, then remembered');
    return found;
  };
  assert.deepEqual(await ask('Good Co', [person('a@goodco.in', 'HR Head'), person('P@goodco.in', 'Talent Acquisition')]), { to: 'p@goodco.in', who: 'Priya Rao, Talent Acquisition' });
  assert.equal(await ask('Good Company of Texas', [person('a@x.com', 'Recruiter')]), undefined);
  assert.equal(await ask('Good Co', [person('a@goodco.in', 'Recruiter', 'invalid'), person('b@goodco.in', 'Recruiter', 'unknown', 40)]), undefined);
  assert.equal(await findRecruiter('Good Co', new Store(':memory:'), undefined), undefined, 'no key, no lookup');
});

const GMAIL = { GMAIL_SCRIPT_URL: 'https://script.google.com/macros/s/abc_-1/exec', GMAIL_SCRIPT_KEY: 'k' };

test('the key goes only to Google, and an unclear answer is reported as unsure', async () => {
  assert.equal(gmailScript({}), undefined);
  let calls = 0;
  const reply = (f: () => Response) => { calls = 0; globalThis.fetch = (async () => { calls++; return f(); }) as unknown as typeof fetch; };
  reply(() => Response.json({ ok: true }));
  assert.equal((await gmailScript({ ...GMAIL, GMAIL_SCRIPT_URL: 'https://evil.example/macros/s/abc/exec' })!.test()).ok, false);
  assert.equal(calls, 0);
  assert.deepEqual(await gmailScript(GMAIL)!.test(), { ok: true });
  reply(() => Response.json({ ok: false, error: 'wrong key' }));
  assert.deepEqual(await gmailScript(GMAIL, 1)!.test(), { ok: false, unsure: false, why: 'wrong key' });
  assert.equal(calls, 1);
  reply(() => new Response('<html>Sign in</html>'));
  const r = await gmailScript(GMAIL, 1)!.test();
  assert.ok(!r.ok && r.unsure && /Anyone/.test(r.why));
  assert.equal(calls, 2);
});

test('the Google script needs the key, takes one address, sends once and stops at the daily limit', () => {
  const sent: unknown[][] = [];
  const kept: Record<string, string> = {};
  let broken = false;
  const props = { getProperty: (k: string) => kept[k] ?? null, setProperty: (k: string, v: string) => { kept[k] = v; } };
  const google = {
    PropertiesService: { getScriptProperties: () => props }, LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    MailApp: { getRemainingDailyQuota: () => 100, sendEmail: (...a: unknown[]) => { if (broken) throw new Error('Service down'); sent.push(a); } },
    Utilities: { getUuid: () => 'a-b', base64Decode: (x: string) => Buffer.from(x, 'base64').toString(), newBlob: (...a: unknown[]) => a },
    ContentService: { MimeType: { JSON: 'j' }, createTextOutput: (t: string) => ({ setMimeType: () => t }) }, console: { log() {} },
  } as Record<string, unknown>;
  runInNewContext(readFileSync('google/send-mail.gs', 'utf8'), google);
  const post = (m: object) => JSON.parse((google.doPost as (e: object) => string)({ postData: { contents: JSON.stringify(m) } }));
  const mail = { key: 'abab', id: '1', to: 'hr@goodco.in', subject: 's', body: 'b', name: 'Asha', file: { name: 'cv.pdf', data: Buffer.from('pdf').toString('base64') } };
  assert.equal(post({ ...mail, key: undefined }).error, 'wrong key', 'also before setup');
  (google.setup as () => void)();
  assert.equal(post({ ...mail, key: 'x' }).error, 'wrong key');
  assert.deepEqual(post({ key: 'abab', test: true }), { ok: true, left: 100 });
  for (const to of ['a@b.in,c@d.in', 'a@b.in; c@d.in', 'A <a@b.in>', '']) assert.match(post({ ...mail, to }).error, /one plain/);
  broken = true;
  assert.match(post(mail).error, /Service down/);
  broken = false;
  assert.deepEqual(post(mail), { ok: true });
  assert.deepEqual(post(mail), { ok: true, already: true });
  assert.equal(sent.length, 1);
  assert.equal(JSON.stringify(sent[0]), JSON.stringify(['hr@goodco.in', 's', 'b', { name: 'Asha', attachments: [['pdf', 'application/pdf', 'cv.pdf']] }]));
  for (let i = 2; i <= 10; i++) assert.equal(post({ ...mail, id: String(i) }).ok, true);
  assert.match(post({ ...mail, id: '11' }).error, /limit/);
});
