import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright';
import { loadAnswers, type Context } from '../src/answers.ts';
import { loadConfig } from '../src/config.ts';
import { fillPage, type Report } from '../src/form.ts';
import { openBrowser } from '../src/render.ts';

const dir = 'examples/private';
let browser: Browser;
let page: Page;
let report: Report;
const asked: string[] = [];

before(async () => {
  browser = await openBrowser();
  page = await browser.newPage();
  await page.goto(new URL('fixtures/forms.html', import.meta.url).href);
  const c: Context = {
    profile: loadConfig(dir, new Date('2026-12-25')).profile, answers: loadAnswers(dir, new Date('2026-12-25')), learned: {},
    job: { id: 'j', source: 'Test', company: 'C', title: 'T', url: 'u', applyUrl: 'u', description: '', locations: [], workplace: 'remote' },
  };
  report = await fillPage(page, c, fileURLToPath(new URL('fixtures/jobs.json', import.meta.url)), async (f) => {
    asked.push(f.label);
    return f.options ? 'No' : undefined;
  });
});
after(() => browser.close());

const value = (sel: string) => page.locator(sel).inputValue();

test('Greenhouse style: text, resume and custom dropdown', async () => {
  assert.equal(await value('#first_name'), 'Asha');
  assert.equal(await value('#last_name'), 'Example');
  assert.equal(await page.locator('#cv').evaluate((e: HTMLInputElement) => e.files!.length), 1);
  assert.equal(await page.locator('#cl').evaluate((e: HTMLInputElement) => e.files!.length), 0);
  assert.equal(await page.locator('#auth-value').textContent(), 'Yes');
});

test('Lever style: wrapped labels, styled radios, lists and pay', async () => {
  assert.equal(await value('[name=name]'), 'Asha Example');
  assert.match(await value('[name="urls[LinkedIn]"]'), /linkedin\.com/);
  assert.equal(await page.locator('[name=q2]').inputValue(), '15');
  assert.equal(await value('[name=q3]'), '2200000');
  // Next.js is exactly 2 years, so "More than 2 years" would be a lie.
  assert.ok(await page.locator('[name=q1][value=b]').isChecked());
});

test('Ashby style: notice period, and a question it had to ask', async () => {
  assert.equal(await value('#a1'), '30 days');
  assert.ok(await page.locator('[name=s][value=n]').isChecked());
  assert.equal(await value('#a2'), '');
  assert.equal(await value('#a3'), '+91 11111 11111', 'never overwrites what is already there');
});

test('traps, captchas, personal questions and consent are untouched', async () => {
  assert.equal(await value('#trap'), '');
  assert.equal(await value('[name=g-recaptcha-response]'), '');
  assert.equal(await value('#gender'), '');
  assert.ok(!(await page.locator('[name=ok]').isChecked()));
  assert.ok(report.yours.some((y) => y.includes('Privacy Policy')));
});

test('nothing is ever submitted', async () => {
  assert.equal(await page.evaluate(() => (window as { submitted?: boolean }).submitted), undefined);
});
