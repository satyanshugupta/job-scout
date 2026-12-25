import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Memory } from '../src/answers.ts';
import { loadConfig } from '../src/config.ts';
import { assertResumeIsSafe, checkRewrite } from '../src/guard.ts';
import { openBrowser, resumeHtml, writePdf } from '../src/render.ts';
import { Store } from '../src/store.ts';
import { tailorResume, selectResume } from '../src/tailor.ts';
import { jobCaption, Telegram } from '../src/telegram.ts';
import type { Job } from '../src/types.ts';

const { profile, settings } = loadConfig('examples/private', new Date('2026-12-25'));
const job: Job = {
  id: 't', source: 'Test', company: 'A & <B>', title: 'Next.js Engineer', url: 'https://x', applyUrl: 'https://x',
  description: 'Next.js, AWS Lambda, OpenAI API, Docker and Python.', locations: [], workplace: 'remote',
};
const original = 'Built the appointment calendar in React and TypeScript.';
const problems = (rewrite: string) => checkRewrite(original, rewrite, [], profile.neverClaim).join('; ');

test('the guard lets honest rewording through', () => {
  assert.equal(problems('Developed the React and TypeScript appointment calendar.'), '');
});

test('the guard blocks invented facts', () => {
  assert.match(problems('Built the calendar in React, cutting load time by 30%.'), /new number "30%"/);
  assert.match(problems('Built the calendar in React for thousands of clinics.'), /new number "thousands"/);
  assert.match(problems('Built the calendar in React and GraphQL.'), /new technology "GraphQL"/);
  assert.match(problems('Led the React calendar build.'), /stronger claim "led"/);
  assert.match(problems('Mentored developers on the React calendar.'), /forbidden claim|stronger claim/);
  assert.match(problems('Built the calendar. Expected CTC 20 LPA.'), /pay or notice/);
});

test('tailoring moves the best project up and keeps every sentence from the profile', () => {
  const r = selectResume(job, profile);
  assert.equal(r.projects[0]!.id, 'invoices');
  const known = new Set(profile.projects.flatMap((p) => p.bullets.map((b) => b.text)));
  assert.ok(r.projects.every((p) => p.bullets.every((b) => known.has(b))));
});

test('Python is shown only as something being learned', () => {
  const r = selectResume(job, profile);
  assert.ok(!r.skillGroups.some((g) => g.skills.includes('Python')));
  assert.deepEqual(r.learning, ['Python']);
});

test('exposure skills appear only when the ad asks', () => {
  const has = (j: Job, s: string) => selectResume(j, profile).skillGroups.some((g) => g.skills.includes(s));
  assert.ok(has(job, 'Docker') && !has(job, 'Redis'));
});

test('bad model lines fall back to the original and contact details are never sent', async () => {
  let prompt = '';
  const { resume, reworded, rejected } = await tailorResume(job, profile, async (p) => {
    prompt = p;
    return { summary: 'World-class engineer with 12 years of experience.', bullets: [{ id: 'invoices.0', text: 'Developed a document upload flow in Next.js.' }, { id: 'invoices.1', text: 7 }] };
  });
  assert.equal(reworded, 1);
  assert.equal(rejected.length, 1);
  assert.match(resume.summary, /5\+ years/);
  assert.equal(resume.projects[0]!.bullets[0], 'Developed a document upload flow in Next.js.');
  assert.ok(!prompt.includes(profile.contact.email) && !prompt.includes(profile.contact.phone) && !prompt.includes(profile.name));
});

test('a model outage still gives a resume', async () => {
  const { resume, rejected } = await tailorResume(job, profile, async () => { throw new Error('HTTP 429'); });
  assert.equal(resume.projects.length, 2);
  assert.match(rejected[0]!, /AI step skipped/);
});

test('a resume with pay details is refused, and HTML is escaped', () => {
  assert.throws(() => assertResumeIsSafe('Expected 20 LPA', []), /blocked/);
  const html = resumeHtml({ ...selectResume(job, profile), summary: '<img src=x>' });
  assert.ok(html.includes('&lt;img') && !html.includes('<img'));
});

test('the store recognises the same role from two boards', () => {
  const store = new Store(':memory:');
  const verdict = { ok: true, reasons: [], flags: [] };
  store.add({ ...job, company: 'Good Co Pvt Ltd' }, verdict, { total: 80, matched: [], missing: [], coverage: 1 }, 'matched');
  assert.ok(store.has({ ...job, id: 'other', company: 'Good Co', title: 'NEXT.JS  engineer' }));
  assert.equal(store.list('matched').length, 1);
  store.close();
});

test('Telegram: caption is escaped, and only taps from your own chat count', async (t) => {
  const store = new Store(':memory:');
  store.add(job, { ok: true, reasons: [], flags: ['Salary not listed'] }, { total: 80, matched: ['Next.js'], missing: ['Python'], coverage: 0.5 }, 'sent');
  const row = store.list('sent')[0]!;
  assert.ok(jobCaption(row, settings).includes('A &amp; &lt;B&gt;'));
  assert.ok(jobCaption(row, settings).length < 1024);

  const tap = (update_id: number, chat: number, data: string) => ({ update_id, callback_query: { id: 'q', data, message: { message_id: 1, chat: { id: chat } } } });
  const updates = [tap(5, 999, `no:${row.key}`), tap(6, 42, `ok:${row.key}`)];
  t.mock.method(globalThis, 'fetch', async (url: string) => Response.json({ ok: true, result: url.endsWith('getUpdates') ? updates : true }));
  assert.equal(await new Telegram('token', '42').readUpdates(store, new Memory('.')), 1);
  assert.equal(store.list('wanted').length, 1);
  assert.equal(store.get('telegram_offset'), '7');
  store.close();
});

test('a resume that is too long is shortened to one page, last project first', async () => {
  const { profile } = loadConfig('examples/private', new Date('2026-12-25'));
  const r = selectResume(job, profile);
  r.projects = Array.from({ length: 4 }, (_, i) => ({ ...r.projects[0]!, id: `P${i}`, name: `Project ${i}`, bullets: Array.from({ length: 5 }, (_, k) => `Line ${i}${k} ${'about real work done here '.repeat(8)}`) }));
  const path = join(mkdtempSync(join(tmpdir(), 'pdf-')), 'r.pdf');
  const browser = await openBrowser();
  await writePdf(browser, r, path, []).finally(() => browser.close());
  assert.equal(readFileSync(path, 'latin1').match(/\/Type\s*\/Page\b/g)!.length, 1);
});
