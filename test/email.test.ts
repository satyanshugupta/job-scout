import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { loadConfig } from '../src/config.ts';
import { contactIn, dueForReminder, howToApply, writeEmail } from '../src/email.ts';
import { gmailScript } from '../src/gmail.ts';
import { closedPaths, findRecruiter, mainDomain } from '../src/recruiter.ts';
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

test('it shows what the ad asks you to send', () => {
  assert.equal(howToApply(job('We build things.\nEmail your CV and a few lines about something you built to hiring [at] good [dot] dev.'), 'hiring@good.dev'), 'Email your CV and a few lines about something you built to hiring [at] good [dot] dev.');
  assert.match(howToApply(job('About us\nSend a link to your work.\njobs@good.dev\nBye'), 'jobs@good.dev')!, /Send a link to your work\. jobs@good\.dev/);
  assert.equal(howToApply(job('React'), 'jobs@good.dev'), undefined);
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

/** A small fake internet: address to page. Anything else is not found. */
function web(pages: Record<string, string | object | Response>): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (u: string | URL, o: { headers: Record<string, string> }) => {
    const url = String(u);
    asked.push(url);
    if (url.includes('hunter')) {
      assert.equal(o.headers['X-API-KEY'], 'secret');
      assert.ok(!url.includes('secret'), 'the key stays out of the address');
    }
    const hit = Object.entries(pages).find(([k]) => url === k || (k.endsWith('*') && url.startsWith(k.slice(0, -1))))?.[1];
    if (hit === undefined) return new Response('', { status: 404 });
    if (hit instanceof Response) return hit.clone();
    return typeof hit === 'string' ? new Response(hit, { headers: { 'content-type': 'text/html; charset=utf-8' } }) : Response.json(hit);
  }) as typeof fetch;
  return asked;
}
const INDEX = 'https://freehire.me/api/v1/companies/good-co';
const find = (ad = 'React', key?: string, store = new Store(':memory:')) => findRecruiter(job(ad), store, [], key);

test('it looks in the other ads of the same company first, and remembers the result', async () => {
  const store = new Store(':memory:');
  const asked = web({ [INDEX]: { data: { company: { name: 'Good Co' }, jobs: [{ description: '<p>Java</p>' }, { description: '<p>Send your CV to priya@goodco.in</p>' }] } } });
  assert.deepEqual(await find('React', undefined, store), { to: 'priya@goodco.in', from: 'other' });
  await find('React', undefined, store);
  assert.equal(asked.length, 1);
  web({ [INDEX]: { data: { company: { name: 'Good Company of Texas' }, jobs: [{ description: 'cv to a@texas.com' }] } } });
  assert.equal(await find(), undefined, 'another company');
});

test('then it reads the careers page of their own website, and takes only shared mailboxes', async () => {
  const home = '<title>Good Co | Software</title><a href="/about">About</a><a href="/work/careers">Careers</a> hello@goodco.com ravi@goodco.com';
  const asked = web({ 'https://goodco.com/': home, 'https://goodco.com/work/careers': 'Write to <a href="mailto:Careers@goodco.com?subject=x">us</a> or boss@goodco.com, jobs@other.com' });
  assert.deepEqual(await find(), { to: 'careers@goodco.com', from: 'site', where: 'goodco.com/work/careers' });
  assert.ok(asked.length < 8);

  web({ 'https://goodco.com/': home });
  assert.equal((await find())!.to, 'hello@goodco.com');
  assert.match((await find())!.who!, /General mailbox/);
  web({ 'https://goodco.com/': '<title>Domain for sale</title> hr@goodco.com' });
  assert.equal(await find(), undefined, 'a guessed address must show the company name');
  web({ 'https://goodco.com/': new Response(null, { status: 302, headers: { location: 'https://www.hugedomains.com/?d=goodco.com' } }), 'https://www.hugedomains.com/?d=goodco.com': '<title>GoodCo.com is for sale</title> info@hugedomains.com' });
  assert.equal(await find(), undefined, 'a page that sells the name is not the company');
  web({ 'https://goodco.com/': '<title>Ship faster</title> GoodCo helps. Why GoodCo? © GoodCo hr@goodco.com' });
  assert.equal((await find())!.to, 'hr@goodco.com', 'the name on the page is enough');
  web({ 'https://goodco.com/robots.txt': 'User-agent: *\nDisallow: /', 'https://goodco.com/': `${home} hr@goodco.com` });
  assert.equal(await find(), undefined, 'robots.txt is obeyed');
});

test('a link in the ad is used, but never a job site or a private address', async () => {
  web({ 'https://goodco-labs.dev/': '<title>Good Co</title> jobs@goodco-labs.dev' });
  assert.equal((await find('More at https://goodco-labs.dev/about and www.linkedin.com/company/good'))!.to, 'jobs@goodco-labs.dev');
  const asked = web({ 'https://goodco.com/': new Response(null, { status: 302, headers: { location: 'http://10.0.0.1/admin' } }) });
  await find('See http://127.0.0.1/x https://db.railway.internal/ https://goodco.com:8080/ http://169.254.169.254/latest https://www.linkedin.com/in/x');
  assert.ok(!asked.some((u) => /127\.0|internal|8080|169\.254|10\.0\.0|linkedin/.test(u)), asked.join(' '));
});

test('robots.txt rules for every robot are read, others are not', () => {
  assert.deepEqual(closedPaths('User-agent: BadBot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin # private\nDisallow:\nDisallow: /tmp*'), ['/admin', '/tmp']);
  assert.equal(mainDomain('www.careers.good.co.in'), 'good.co.in');
});

test('Hunter is used only with a key, for the same company and a good address', async () => {
  const person = (value: string, position: string, status = 'valid', confidence = 95) => ({ value, first_name: 'Priya', last_name: 'Rao', position, confidence, verification: { status } });
  const ask = (organization: string, emails: object[]) => { web({ 'https://api.hunter.io/*': { data: { organization, emails } } }); return find('React', 'secret'); };
  assert.deepEqual(await ask('Good Co', [person('a@goodco.in', 'HR Head'), person('P@goodco.in', 'Talent Acquisition')]), { to: 'p@goodco.in', who: 'Priya Rao, Talent Acquisition', from: 'hunter' });
  assert.equal(await ask('Good Company of Texas', [person('a@x.com', 'Recruiter')]), undefined);
  assert.equal(await ask('Good Co', [person('a@goodco.in', 'Recruiter', 'invalid'), person('b@goodco.in', 'Recruiter', 'unknown', 40)]), undefined);
  const asked = web({});
  await find();
  assert.ok(!asked.some((u) => u.includes('hunter')));
});

const SCRIPT = 'https://script.google.com/macros/s/abc_-1/exec';

test('the key is made once, goes only to Google, and an unclear answer is reported as unsure', async () => {
  const store = new Store(':memory:');
  assert.equal(gmailScript(store, undefined), undefined);
  const keys: string[] = [];
  const reply = (f: () => Response) => { keys.length = 0; globalThis.fetch = (async (_: string, o: { body: string }) => { keys.push(JSON.parse(o.body).key); return f(); }) as unknown as typeof fetch; };
  reply(() => Response.json({ ok: true }));
  assert.equal((await gmailScript(store, 'https://evil.example/macros/s/abc/exec')!.test()).ok, false);
  assert.equal(keys.length, 0);
  assert.deepEqual(await gmailScript(store, SCRIPT)!.test(), { ok: true });
  await gmailScript(store, SCRIPT)!.test();
  assert.match(keys[0]!, /^[0-9a-f]{64}$/);
  assert.equal(keys[0], keys[1]);
  reply(() => Response.json({ ok: false, error: 'wrong key' }));
  assert.deepEqual(await gmailScript(store, SCRIPT, 1)!.test(), { ok: false, unsure: false, why: 'wrong key' });
  assert.equal(keys.length, 1);
  reply(() => new Response('<html>Sign in</html>'));
  const r = await gmailScript(store, SCRIPT, 1)!.test();
  assert.ok(!r.ok && r.unsure && /Anyone/.test(r.why));
  assert.equal(keys.length, 2);
});

test('the Google script needs the key, takes one address, sends once and stops at the daily limit', () => {
  const sent: unknown[][] = [];
  const kept: Record<string, string> = {};
  let broken = false;
  const props = { getProperty: (k: string) => kept[k] ?? null, setProperty: (k: string, v: string) => { kept[k] = v; }, deleteProperty: (k: string) => { delete kept[k]; } };
  const google = {
    PropertiesService: { getScriptProperties: () => props }, LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    MailApp: { getRemainingDailyQuota: () => 100, sendEmail: (...a: unknown[]) => { if (broken) throw new Error('Service down'); sent.push(a); } },
    Utilities: { getUuid: () => 'a-b', base64Decode: (x: string) => Buffer.from(x, 'base64').toString(), newBlob: (...a: unknown[]) => a },
    ContentService: { MimeType: { JSON: 'j' }, createTextOutput: (t: string) => ({ setMimeType: () => t }) }, console: { log() {} },
  } as Record<string, unknown>;
  runInNewContext(readFileSync('google/send-mail.gs', 'utf8'), google);
  const post = (m: object) => JSON.parse((google.doPost as (e: object) => string)({ postData: { contents: JSON.stringify(m) } }));
  const key = 'k'.repeat(64);
  const mail = { key, id: '1', to: 'hr@goodco.in', subject: 's', body: 'b', name: 'Asha', file: { name: 'cv.pdf', data: Buffer.from('pdf').toString('base64') } };
  assert.equal(post(mail).error, 'wrong key', 'nothing is sent before pairing');
  assert.equal(post({ key: 'short', test: true }).error, 'wrong key');
  assert.deepEqual(post({ key, test: true }), { ok: true, left: 100 });
  assert.equal(post({ key: 'z'.repeat(64), test: true }).error, 'wrong key', 'a second bot cannot take over');
  assert.equal(post({ ...mail, key: 'x' }).error, 'wrong key');
  assert.deepEqual(post({ key, test: true }), { ok: true, left: 100 });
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
  (google.setup as () => void)();
  assert.equal(post({ key: 'z'.repeat(64), test: true }).ok, true, 'after setup a new bot can pair');
});
