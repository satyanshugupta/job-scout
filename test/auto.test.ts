import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Browser } from 'playwright';
import { Memory } from '../src/answers.ts';
import { autoApply, holdReason } from '../src/auto.ts';
import { loadConfig } from '../src/config.ts';
import { openBrowser } from '../src/render.ts';
import { Store, type Row } from '../src/store.ts';
import { canAutoApply, isAutoSite, openForm } from '../src/submit.ts';
import { Telegram } from '../src/telegram.ts';
import type { Job } from '../src/types.ts';

const HTML = readFileSync(new URL('fixtures/auto.html', import.meta.url), 'utf8');
const RESUME = fileURLToPath(new URL('fixtures/jobs.json', import.meta.url));
const job: Job = {
  id: 'a', source: 'Himalayas', company: 'Good Co', title: 'Full Stack Engineer', url: 'u', applyUrl: 'https://jobs.ashbyhq.com/good/1/application',
  description: 'React', locations: ['India'], workplace: 'remote',
};
const fit = { total: 90, matched: ['React'], missing: [], coverage: 1 };
const verdict = { ok: true, reasons: [], flags: [] };

let real: Browser;
before(async () => { real = await openBrowser(); });
after(() => real.close());

/** A private folder, a store with one ready job, a fake Telegram and a fake employer site. */
function setup(mode: 'ask' | 'on', html = HTML) {
  const dir = mkdtempSync(join(tmpdir(), 'scout-'));
  cpSync('examples/private', dir, { recursive: true });
  const cfg = loadConfig(dir, new Date('2026-12-25'));
  cfg.settings.auto = { ...cfg.settings.auto, mode };
  const store = new Store(':memory:');
  store.add(job, verdict, fit, 'matched');
  const key = store.list('matched')[0]!.key;
  store.update(key, 'ready', RESUME);
  const submitted: Record<string, unknown>[] = [];
  const browser = {
    isConnected: () => true,
    newPage: async (o: object) => {
      const page = await real.newPage(o);
      await page.route('**/*', async (r) => {
        if (r.request().method() === 'POST') submitted.push(r.request().postDataJSON() as Record<string, unknown>);
        await r.fulfill({ contentType: 'text/html', body: html });
      });
      return page;
    },
  } as unknown as Browser;
  const sent: { method: string; body: Record<string, any> }[] = [];
  let updates: object[] = [];
  let id = 100;
  globalThis.fetch = (async (url: string, init: { body: string | FormData }) => {
    const method = String(url).split('/').pop()!;
    if (method === 'getUpdates') return Response.json({ ok: true, result: updates.splice(0) });
    const body = init.body instanceof FormData ? Object.fromEntries(init.body.entries()) : JSON.parse(init.body);
    if (method !== 'answerCallbackQuery') sent.push({ method, body });
    return Response.json({ ok: true, result: { message_id: ++id } });
  }) as typeof fetch;
  const bot = new Telegram('t', '42');
  return {
    cfg, store, key, submitted, sent, dir, browser,
    go: (b = browser) => autoApply(cfg, dir, store, bot, b),
    tap: async (data: string) => { updates = [{ update_id: ++id, callback_query: { id: 'q', data, message: { message_id: 1, chat: { id: 42 } } } }]; return bot.readUpdates(store, new Memory(dir)); },
    reply: async (to: number, text: string, chat = 42) => { updates = [{ update_id: ++id, message: { chat: { id: chat }, text, reply_to_message: { message_id: to } } }]; return bot.readUpdates(store, new Memory(dir)); },
  };
}

test('ask mode: questions first, then a picture, and it submits only after your tap', async () => {
  const s = setup('ask');
  assert.deepEqual(pick(await s.go()), { applied: 0, waiting: 1, shown: 0, manual: 0 });
  assert.equal(s.sent.length, 2, 'asks the two things it cannot know');
  assert.match(s.sent[0]!.body.text + s.sent[1]!.body.text, /code editor[\s\S]*platform team|platform team[\s\S]*code editor/);

  // Nothing changes while there is no answer, and it does not ask twice.
  await s.go();
  assert.equal(s.sent.length, 2);

  const editor = s.sent.findIndex((m) => m.body.text.includes('code editor'));
  assert.equal(await s.reply(101 + editor, 'Vim', 999), 0, 'a stranger cannot answer');
  assert.equal(await s.reply(101 + editor, 'VS Code'), 1);
  const yesNo = s.sent.find((m) => m.body.text.includes('platform team'))!;
  assert.equal(await s.tap(yesNo.body.reply_markup.inline_keyboard[1][0].callback_data), 1);

  assert.deepEqual(pick(await s.go()), { applied: 0, waiting: 0, shown: 1, manual: 0 });
  assert.equal(s.submitted.length, 0, 'nothing is sent before the tap');
  assert.match(s.sent.at(-1)!.body.caption, /also means you agree to: I agree to the Privacy Policy/);

  await s.tap(`ok:${s.key}`);
  assert.deepEqual(pick(await s.go()), { applied: 0, waiting: 0, shown: 1, manual: 0 });
  assert.equal(s.submitted.length, 0, '"good match" only shows the form');

  assert.equal(s.sent.at(-1)!.body.reply_markup.includes(`go:${s.key}`), true);
  await s.tap(`go:${s.key}`);
  assert.deepEqual(pick(await s.go()), { applied: 1, waiting: 0, shown: 0, manual: 0 });
  assert.deepEqual(s.submitted, [{
    name: 'Asha', email: 'asha@example.com', resume: 1, cover: 0, tool: 0, city: 'Pune, Maharashtra, India',
    ts: true, py: false, go: false, platform: 'No', editor: 'VS Code', privacy: true, gender: '',
  }]);
  assert.equal(s.store.find(s.key)!.status, 'applied');

  await s.go();
  await s.tap(`go:${s.key}`);
  await s.go();
  assert.equal(s.submitted.length, 1, 'never applies twice, even if you tap the old button again');
  await s.tap(`iv:${s.key}`);
  assert.equal(s.store.examples()[0]!.status, 'interview');
});

test('on mode: hands over when a notice needs your agreement', async () => {
  const s = setup('on');
  new Memory(s.dir).add('Which code editor do you use?', 'VS Code');
  new Memory(s.dir).add('Have you worked on a platform team?', 'No');
  const r = await s.go();
  assert.match(r.manual[0]!.why, /agree to/);
  assert.equal(s.submitted.length, 0);

  s.cfg.settings.auto.agreeToPrivacyNotice = true;
  assert.equal((await s.go()).applied, 1);
  assert.equal(s.submitted.length, 1);
});

test('on mode: no confirmation means "check it", and it is never tried again', async () => {
  const s = setup('on', HTML.replace("if (r.ok) $('form')", "if (false) $('form')"));
  s.cfg.settings.auto.agreeToPrivacyNotice = true;
  new Memory(s.dir).add('Which code editor do you use?', 'VS Code');
  new Memory(s.dir).add('Have you worked on a platform team?', 'No');
  await s.go();
  assert.equal(s.store.find(s.key)!.status, 'check');
  await s.go();
  assert.equal(s.submitted.length, 1);
});

test('guardrails: each one holds a job back on its own', () => {
  const { cfg, store, key } = setup('on');
  const row = store.find(key)!;
  const why = (change: Partial<Row>, yes = false) => holdReason({ ...row, ...change }, cfg.settings, store, yes) ?? 'go';
  assert.equal(why({}), 'go');
  assert.match(why({ score: 60 }), /below 75/);
  assert.match(why({ verdict: { ...verdict, ai: { verdict: 'weak', reason: 'needs Kafka' } } }), /needs Kafka/);
  assert.match(why({ verdict: { ...verdict, flags: ['Not clear if India is allowed'] } }), /Not clear/);
  assert.match(why({ verdict: { ...verdict, flags: ['Asks for 6+ years'] } }), /6\+ years/);
  assert.match(why({ job: { ...job, applyUrl: 'https://himalayas.app/x' } }), /account/);
  assert.match(why({ verdict: { ok: false, reasons: ['Blocked company'], flags: [] } }, true), /Blocked/);
  store.add({ ...job, title: 'Other role', company: 'Good Co Pvt Ltd' }, verdict, fit, 'matched');
  store.update(store.list('matched')[0]!.key, 'applied');
  assert.match(why({}, true), /recently/, 'even your tap does not apply twice to one company');
  cfg.settings.auto.mode = 'off';
  assert.match(why({}), /off/);
});

test('the daily limit is respected', async () => {
  const s = setup('on');
  s.store.set(`applied:${new Date().toISOString().slice(0, 10)}`, '5');
  assert.deepEqual(pick(await s.go()), { applied: 0, waiting: 0, shown: 0, manual: 0 });
  assert.equal(s.store.find(s.key)!.status, 'ready');
});

test('a human check is never touched', async () => {
  const s = setup('on', HTML.replace('<button type="submit"', '<iframe src="https://newassets.hcaptcha.com/captcha/v1/x#frame=checkbox" width="300" height="78"></iframe><button type="submit"'));
  s.cfg.settings.auto.agreeToPrivacyNotice = true;
  new Memory(s.dir).add('Which code editor do you use?', 'VS Code');
  new Memory(s.dir).add('Have you worked on a platform team?', 'No');
  assert.match((await s.go()).manual[0]?.why ?? '', /human/);
  assert.equal(s.submitted.length, 0);
});

test('follows a freehire link to the company form, and stops if it leads elsewhere', async () => {
  const s = setup('on');
  s.cfg.settings.auto.agreeToPrivacyNotice = true;
  new Memory(s.dir).add('Which code editor do you use?', 'VS Code');
  new Memory(s.dir).add('Have you worked on a platform team?', 'No');
  const visit = async (goesTo: string) => {
    const page = await real.newPage();
    await page.route('**/*', (r) => (r.request().url().startsWith('https://freehire.me/') ? r.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(goesTo)})</script>` }) : r.fulfill({ contentType: 'text/html', body: HTML })));
    const ok = await openForm(page, { ...job, applyUrl: 'https://freehire.me/api/v1/go/x', form: 'lever' }).catch(() => false);
    const url = page.url();
    await page.close();
    return { ok, url };
  };
  assert.ok(canAutoApply({ ...job, applyUrl: 'https://freehire.me/api/v1/go/x', form: 'lever' }));
  assert.ok(!canAutoApply({ ...job, applyUrl: 'https://freehire.me/api/v1/go/x' }), 'unknown form type');
  assert.equal((await visit('https://careers.example.com/job')).ok, false);
});

test('"you already applied" is not counted as success', async () => {
  const s = setup('on', HTML.replace('Thank you for applying!', 'You have already applied to this job'));
  s.cfg.settings.auto.agreeToPrivacyNotice = true;
  new Memory(s.dir).add('Which code editor do you use?', 'VS Code');
  new Memory(s.dir).add('Have you worked on a platform team?', 'No');
  assert.equal((await s.go()).applied, 0);
  assert.equal(s.store.find(s.key)!.status, 'check');
});

test('a crash while submitting is reported once and never tried again', async () => {
  const s = setup('on');
  s.cfg.settings.auto.agreeToPrivacyNotice = true;
  new Memory(s.dir).add('Which code editor do you use?', 'VS Code');
  new Memory(s.dir).add('Have you worked on a platform team?', 'No');
  const crash = { isConnected: () => true, newPage: async () => {
    const page = await s.browser.newPage({});
    return new Proxy(page, { get: (t, k) => (k === 'waitForTimeout' && s.store.find(s.key)!.status === 'check' ? () => { throw new Error('Page crashed'); } : typeof (t as any)[k] === 'function' ? (t as any)[k].bind(t) : (t as any)[k]) });
  } } as unknown as Browser;
  assert.equal((await s.go(crash)).applied, 0);
  assert.equal(s.store.find(s.key)!.status, 'check');
  assert.equal(s.sent.length, 1);
  await s.go();
  assert.equal(s.submitted.length <= 1, true);
});

const ready = (html: string) => {
  const s = setup('on', html);
  s.cfg.settings.auto.agreeToPrivacyNotice = true;
  new Memory(s.dir).add('Which code editor do you use?', 'VS Code');
  new Memory(s.dir).add('Have you worked on a platform team?', 'No');
  return s;
};

test('presses a button that is shown in capitals by styling, as on Lever', async () => {
  const s = ready(HTML.replace('<style>', '<style>button{text-transform:uppercase}'));
  assert.equal((await s.go()).applied, 1);
  assert.equal(s.submitted.length, 1);
});

test('a cookie notice over the button is refused, never accepted', async () => {
  const notice = (label: string) => `<div id="ck" style="position:fixed;inset:0;background:#fff;z-index:9"><button onclick="window.ok=1">Accept all</button><button onclick="document.getElementById('ck').remove()">${label}</button></div>`;
  assert.equal((await ready(HTML.replace('<main', `${notice('Reject all')}<main`)).go()).applied, 1);
});

test('when the button cannot be pressed it tries once more, says nothing was sent, and you can retry', async () => {
  const s = ready(HTML.replace('<button type="submit"', '<div style="position:relative;height:0"><div style="position:absolute;top:0;left:0;width:500px;height:80px;z-index:9"></div></div><button type="submit"'));
  const r = await s.go();
  assert.match(r.manual[0]!.why, /could not press[\s\S]*Nothing was sent/);
  assert.equal(r.manual.length, 1);
  assert.equal(s.submitted.length, 0);
});

test('a form that rejects an answer is reported in its own words', async () => {
  const s = ready(HTML.replace("$('go').onclick = () => {", "$('go').onclick = () => { $('form').insertAdjacentHTML('beforeend', '<p role=alert>Phone number is missing</p>'); return;"));
  assert.match((await s.go()).manual[0]!.why, /did not accept it: Phone number is missing\. Nothing was sent/);
});

test('"it did not go through" fills the form again, and is not a vote against the job', async () => {
  const s = ready(HTML.replace("if (r.ok) $('form')", "if (false) $('form')"));
  await s.go();
  assert.match(s.sent.at(-1)!.body.caption, /look for an email from them first/);
  await s.tap(`go:${s.key}`);
  assert.equal(s.store.find(s.key)!.status, 'check', 'an old Submit button does nothing');
  await s.tap(`no:${s.key}`);
  assert.deepEqual([s.store.find(s.key)!.status, s.store.find(s.key)!.vote], ['wanted', null]);
});

test('after three stops at one kind of site, it leaves that site to you', async () => {
  const s = ready('<p>Your request was blocked.</p>');
  for (let i = 0; i < 3; i++) assert.match((await s.go()).manual[0]!.why, /does not let my server in/);
  assert.match((await s.go()).manual[0]!.why, /keeps asking for a person/);
});

test('a page that fails to load is tried once more, then handed over', async () => {
  const s = setup('on', '<p>Service unavailable</p>');
  assert.deepEqual(pick(await s.go()), { applied: 0, waiting: 0, shown: 0, manual: 0 });
  assert.equal((await s.go()).manual.length, 1);
});

test('only plain company form sites are submitted to', () => {
  for (const u of ['https://job-boards.greenhouse.io/x/jobs/1', 'https://jobs.lever.co/x/1/apply', 'https://jobs.ashbyhq.com/x']) assert.ok(isAutoSite(u), u);
  for (const u of ['https://jobs.lever.co.evil.com/', 'https://www.linkedin.com/jobs', 'nope']) assert.ok(!isAutoSite(u), u);
});

function pick(r: { applied: number; waiting: number; shown: number; manual: unknown[] }) {
  return { applied: r.applied, waiting: r.waiting, shown: r.shown, manual: r.manual.length };
}
