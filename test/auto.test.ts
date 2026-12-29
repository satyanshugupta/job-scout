import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Browser } from 'playwright';
import { Memory } from '../src/answers.ts';
import { autoApply, doubt, holdReason } from '../src/auto.ts';
import { loadConfig, withMode } from '../src/config.ts';
import type { Mail, MailResult } from '../src/gmail.ts';
import { openBrowser } from '../src/render.ts';
import { reportText, tally } from '../src/report.ts';
import { Skills } from '../src/skills.ts';
import { Store, type Row } from '../src/store.ts';
import { canAutoApply, isAutoSite, openForm } from '../src/submit.ts';
import { Telegram, type Learn } from '../src/telegram.ts';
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
  const sent: { method: string; body: Record<string, any>; id: number }[] = [];
  let updates: object[] = [];
  let id = 100;
  globalThis.fetch = (async (url: string, init: { body: string | FormData }) => {
    const method = String(url).split('/').pop()!;
    if (method === 'getUpdates') return Response.json({ ok: true, result: updates.splice(0) });
    const body = init.body instanceof FormData ? Object.fromEntries(init.body.entries()) : JSON.parse(init.body);
    if (method !== 'answerCallbackQuery') sent.push({ method, body, id: id + 1 });
    return Response.json({ ok: true, result: { message_id: ++id } });
  }) as typeof fetch;
  const bot = new Telegram('t', '42');
  return {
    cfg, store, key, submitted, sent, dir, browser,
    go: (b = browser) => autoApply(cfg, dir, store, bot, b),
    tap: async (data: string) => { updates = [{ update_id: ++id, callback_query: { id: 'q', data, message: { message_id: 1, chat: { id: 42 } } } }]; return bot.readUpdates(store, new Memory(dir)); },
    /** A message without Telegram's "reply". */
    say: async (text: string) => { updates = [{ update_id: ++id, message: { chat: { id: 42 }, text } }]; return bot.readUpdates(store, new Memory(dir), 0, undefined, { skills: new Skills(dir), open: () => [], settings: cfg.settings }); },
    bot,
    tapWith: async (data: string, learn: Learn) => { updates = [{ update_id: ++id, callback_query: { id: 'q', data, message: { message_id: 1, chat: { id: 42 } } } }]; return bot.readUpdates(store, new Memory(dir), 0, undefined, learn); },
    reply: async (to: number, text: string, chat = 42) => { updates = [{ update_id: ++id, message: { chat: { id: chat }, text, reply_to_message: { message_id: to } } }]; return bot.readUpdates(store, new Memory(dir)); },
  };
}

test('ask mode: one question at a time, then a picture, and it submits only after your tap', async () => {
  const s = setup('ask');
  assert.deepEqual(pick(await s.go()), { applied: 0, waiting: 1, shown: 0, manual: 0 });
  assert.equal(s.sent.length, 1, 'only the first of two questions');
  assert.match(s.sent[0]!.body.text, /Question 1 of 2 for Full Stack Engineer \| Good Co[\s\S]*(code editor|platform team)/);

  // Nothing changes while there is no answer, and it does not ask twice.
  await s.go();
  assert.equal(s.sent.length, 1);

  for (let i = 0; i < 2; i++) {
    const now = s.sent.filter((m) => m.method === 'sendMessage' && m.body.text.startsWith('❓')).at(-1)!;
    if (now.body.text.includes('code editor')) {
      assert.equal(await s.reply(now.id, 'Vim', 999), 0, 'a stranger cannot answer');
      assert.equal(await s.reply(now.id, 'VS Code'), 1);
    } else assert.equal(await s.tap(now.body.reply_markup.inline_keyboard[0].find((b: any) => b.text === 'No').callback_data), 1);
  }
  assert.match(s.sent.at(-1)!.body.text, /last question/);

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

test('on mode: a notice that needs your agreement is shown to you, unless you allowed plain notices', async () => {
  const s = setup('on');
  new Memory(s.dir).add('Which code editor do you use?', 'VS Code');
  new Memory(s.dir).add('Have you worked on a platform team?', 'No');
  assert.deepEqual(pick(await s.go()), { applied: 0, waiting: 0, shown: 1, manual: 0 });
  assert.equal(s.submitted.length, 0);

  s.store.update(s.key, 'ready');
  s.cfg.settings.auto.agreeToPrivacyNotice = true;
  assert.equal((await s.go()).applied, 1);
  assert.equal(s.submitted.length, 1);
});

test('on mode: a doubtful job is filled in and shown, not sent and not handed back', async () => {
  for (const change of [{ score: 62 }, { flags: ['Not clear if India is allowed'] }, { tap: true }]) {
    const s = ready(HTML);
    if (change.score) s.cfg.settings.auto.minScore = 95;
    if (change.flags) s.store.save(s.key, { verdict: { ...verdict, flags: change.flags } });
    if (change.tap) await s.tap(`ok:${s.key}`);
    assert.deepEqual(pick(await s.go()), { applied: 0, waiting: 0, shown: 1, manual: 0 }, JSON.stringify(change));
    assert.equal(s.submitted.length, 0);
    await s.tap(`go:${s.key}`);
    assert.equal((await s.go()).applied, 1);
  }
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

test('guardrails: hard ones keep the form closed, doubts only stop it from being sent alone', () => {
  const { cfg, store, key } = setup('on');
  const row = store.find(key)!;
  const why = (change: Partial<Row>) => holdReason({ ...row, ...change }, cfg.settings, store) ?? 'go';
  const look = (change: Partial<Row>) => doubt({ ...row, ...change }, cfg.settings) ?? 'none';
  assert.deepEqual([why({}), look({})], ['go', 'none']);
  assert.match(look({ score: 60 }), /under 75/);
  assert.match(look({ verdict: { ...verdict, ai: { verdict: 'weak', reason: 'needs Kafka' } } }), /needs Kafka/);
  assert.match(look({ verdict: { ...verdict, flags: ['Asks for 6+ years'] } }), /6\+ years/);
  assert.match(why({ job: { ...job, applyUrl: 'https://himalayas.app/x' } }), /no form I can fill in/);
  assert.match(why({ verdict: { ok: false, reasons: ['Blocked company'], flags: [] } }), /Blocked/);
  store.add({ ...job, title: 'Other role', company: 'Good Co Pvt Ltd' }, verdict, fit, 'matched');
  store.update(store.list('matched')[0]!.key, 'applied');
  assert.match(why({}), /recently/, 'even your tap does not apply twice to one company');
  cfg.settings.auto.agencies = ['Good Co'];
  assert.equal(why({}), 'go', 'a recruiter posts for many employers');
  cfg.settings.auto.mode = 'off';
  assert.match(why({}), /off/);
});

test('past the daily limit it shows the form instead of sending it', async () => {
  const s = ready(HTML);
  s.store.set(`applied:${new Date().toISOString().slice(0, 10)}`, '5');
  assert.deepEqual(pick(await s.go()), { applied: 0, waiting: 0, shown: 1, manual: 0 });
});

test('a human check is never touched', async () => {
  const s = setup('on', HTML.replace('<button type="submit"', '<iframe src="https://newassets.hcaptcha.com/captcha/v1/x#frame=checkbox" width="300" height="78"></iframe><button type="submit"'));
  s.cfg.settings.auto.agreeToPrivacyNotice = true;
  new Memory(s.dir).add('Which code editor do you use?', 'VS Code');
  new Memory(s.dir).add('Have you worked on a platform team?', 'No');
  assert.equal((await s.go()).manual[0]?.told, true);
  assert.equal(s.submitted.length, 0);
  assert.match(s.sent.at(-2)!.body.caption, /wants a person/);
  assert.match(s.sent.at(-1)!.body.text, /code editor[^\n]*\n<code>VS Code<\/code>/, 'every answer is ready to copy');
});

test('a check that appears after Submit gives you the answers, and the next form of that site skips the dead end', async () => {
  const box = '<iframe src="https://newassets.hcaptcha.com/captcha/v1/x#frame=challenge" width="300" height="300"></iframe>';
  const s = ready(HTML.replace("$('go').onclick = () => {", `$('go').onclick = () => { document.body.insertAdjacentHTML('beforeend', '${box}'); return;`));
  assert.equal((await s.go()).manual[0]?.told, true);
  assert.equal(s.store.find(s.key)!.status, 'sent');
  assert.equal(s.submitted.length, 0);
  s.store.add({ ...job, company: 'Second Co' }, verdict, fit, 'matched');
  const second = s.store.list('matched')[0]!.key;
  s.store.update(second, 'ready', RESUME);
  s.cfg.settings.auto.mode = 'ask';
  assert.deepEqual(pick(await s.go()), { applied: 0, waiting: 0, shown: 0, manual: 1 });
  assert.match(s.sent.at(-2)!.body.caption, /Second Co[\s\S]*copy the answers/);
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
  assert.match((await s.go()).manual[0]!.why, /so I made only the resume/);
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

const FIELDS = `
  <fieldset><legend class="star">Which of these have you done?</legend><div><input type="checkbox" id="m1"><label for="m1">Led a release</label></div><div><input type="checkbox" id="m2"><label for="m2">Mentored people</label></div><div><input type="checkbox" id="m3"><label for="m3">Written docs</label></div></fieldset>
  <div><label class="star" for="uni">University country</label><select id="uni"><option value="">Select</option>${Array.from({ length: 60 }, (_, i) => `<option>Land ${i}</option>`).join('')}<option>India</option><option>Indonesia</option></select></div>
  <div><label class="star" for="why">Why do you want this job?</label><textarea id="why"></textarea></div>
  <div><input type="checkbox" id="trip" required><label for="trip">I can travel once a year</label></div>
  <div><label class="star" for="sex">Gender</label><select id="sex"><option value="">Select</option><option>Man</option><option>Woman</option><option>Prefer not to say</option></select></div>`;

test('every kind of question can be answered on Telegram: several choices, long lists, own words, yes or no, personal', async () => {
  const s = ready(HTML.replace('<button type="submit"', `${FIELDS}<button type="submit"`));
  assert.deepEqual(pick(await s.go()), { applied: 0, waiting: 1, shown: 0, manual: 0 });
  const last = () => s.sent.at(-1)!;
  const tapOn = (re: RegExp, m = last()) => s.tap(m.body.reply_markup.inline_keyboard.flat().find((b: any) => re.test(b.text)).callback_data);
  const all = JSON.stringify(s.sent.map((m) => m.body.text));
  assert.match(all, /Question 1 of 5/);

  assert.match(last().body.text, /Which of these have you done/);
  await tapOn(/Led a release/);
  await tapOn(/Written docs/);
  await tapOn(/Led a release/);
  assert.deepEqual(last().body.reply_markup.inline_keyboard.flat().slice(0, 3).map((b: any) => b.text.slice(0, 1)), ['⬜', '⬜', '✅']);
  await tapOn(/Done/);

  assert.match(last().body.text, /University country[\s\S]*62 choices/);
  assert.equal(await s.say('ind'), 0);
  assert.deepEqual(last().body.reply_markup.inline_keyboard.flat().map((b: any) => b.text), ['India', 'Indonesia']);
  await tapOn(/^India$/);

  assert.match(last().body.text, /Why do you want this job/);
  assert.equal(await s.say('I like building tools people use every day.'), 0, 'typed without "reply", so it checks first');
  assert.match(last().body.text, /Is this your answer/);
  await tapOn(/Yes/);

  assert.match(last().body.text, /travel once a year/);
  await tapOn(/^Yes/);
  assert.match(last().body.text, /Gender[\s\S]*personal question/);
  await tapOn(/Prefer not/);
  assert.match(last().body.text, /last question/);

  s.cfg.settings.auto.mode = 'ask';
  assert.deepEqual(pick(await s.go()), { applied: 0, waiting: 0, shown: 1, manual: 0 });
  const saved = new Memory(s.dir).saved;
  assert.equal(saved['which of these have you done'], 'Written docs');
  assert.equal(saved['why do you want this job'], undefined, 'a long answer belongs to one company');
});

test('later, skip and change', async () => {
  const s = setup('ask');
  await s.go();
  const first = s.sent.at(-1)!;
  const code = (m: typeof first, re: RegExp) => m.body.reply_markup.inline_keyboard.flat().find((b: any) => re.test(b.text)).callback_data;
  await s.tap(code(first, /Later/));
  const second = s.sent.at(-1)!;
  assert.notEqual(second.body.text, first.body.text);
  assert.match(second.body.text, /^❓/);

  await s.reply(second.id, second.body.reply_markup.inline_keyboard.length > 1 && /platform/.test(second.body.text) ? 'yes' : 'Emacs');
  const changed = s.sent.findLast((m) => m.method === 'editMessageText')!;
  await s.tap(code(changed, /Change/));
  assert.equal(s.store.openQuestions().length, 2);
  assert.equal(s.sent.at(-1)!.body.text, second.body.text, 'asks the same one again first');

  await s.tap(code(s.sent.at(-1)!, /Skip this job/));
  assert.equal(s.store.find(s.key)!.status, 'skipped');
  assert.equal(s.store.openQuestions().length, 0);
});

test('one answer serves every job that asks the same', async () => {
  const s = setup('ask');
  s.store.add({ ...job, company: 'Second Co' }, verdict, fit, 'matched');
  s.store.update(s.store.list('matched')[0]!.key, 'ready', RESUME);
  assert.equal((await s.go()).waiting, 2);
  for (let i = 0; i < 2; i++) {
    const m = s.sent.at(-1)!;
    await s.reply(m.id, /platform/.test(m.body.text) ? 'No' : 'Vim');
  }
  assert.equal(s.store.openQuestions().length, 0, 'the second job got the same answers');
  assert.equal((await s.go()).shown, 2);
});

test('you choose who presses Submit, on Telegram', async () => {
  const s = setup('ask');
  await s.say('/auto');
  assert.match(s.sent.at(-1)!.body.text, /Now: 👀 You/);
  assert.equal(withMode(s.cfg, s.store.get('auto_mode')).settings.auto.mode, 'ask');
  await s.tap('m:on');
  const { auto } = withMode(s.cfg, s.store.get('auto_mode')).settings;
  assert.deepEqual([auto.mode, auto.agreeToPrivacyNotice], ['on', true]);
  await s.say('/search');
  assert.equal(s.store.get('run_now'), '1');
});

test('a dropped connection to Telegram is tried again', async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    if (++calls < 3) throw new TypeError('fetch failed');
    return Response.json({ ok: true, result: { message_id: 1 } });
  }) as typeof fetch;
  await new Telegram('t', '42', 1).send('hi');
  assert.equal(calls, 3);
  globalThis.fetch = (async () => { calls++; return Response.json({ ok: false, error_code: 400, description: 'Bad Request' }); }) as typeof fetch;
  calls = 0;
  await assert.rejects(new Telegram('t', '42', 1).send('hi'), /Bad Request/);
  assert.equal(calls, 1, 'a real mistake is not repeated');
});

test('after you applied yourself, it gives you a true referral message to send', async () => {
  const s = setup('ask');
  s.store.update(s.key, 'sent');
  const learn = { skills: new Skills(s.dir), open: () => [], settings: s.cfg.settings, profile: s.cfg.profile };
  await s.tapWith(`ap:${s.key}`, learn);
  const { text, reply_markup } = s.sent.at(-1)!.body;
  assert.match(text, /applying for the Full Stack Engineer role at Good Co[\s\S]*5\+ years[\s\S]*React[\s\S]*Asha<\/code>/);
  assert.match(reply_markup.inline_keyboard[0][1].url, /^https:\/\/www\.linkedin\.com\/search\/results\/people\/\?keywords=Good%20Co%20recruiter$/);
  const n = s.sent.length;
  await s.tapWith(`ap:${s.key}`, learn);
  assert.equal(s.sent.length, n, 'only once');
});

test('an email is prepared for you to send, and saved only when you say you sent it', async () => {
  const s = setup('ask');
  s.store.save(s.key, { job: { ...job, description: 'React. Send your resume to hr@goodco.in' } });
  s.store.update(s.key, 'sent');
  const learn = { skills: new Skills(s.dir), open: () => [], settings: s.cfg.settings, profile: s.cfg.profile };
  await s.tapWith(`em:${s.key}`, learn);
  const [file, text] = s.sent.slice(-2).map((m) => m.body);
  assert.ok(file!.document && file!.caption.length < 1024);
  assert.match(file!.caption, /To: <code>hr@goodco\.in<\/code>/);
  assert.equal(JSON.parse(file!.reply_markup).inline_keyboard[0][0].copy_text.text, 'hr@goodco.in');
  assert.match(text!.text, /<code>Hello,[\s\S]*Good Co[\s\S]*<\/code>$/);
  assert.equal(s.store.values('emailed:').length, 0);

  await s.tapWith(`es:${s.key}`, learn);
  await s.tapWith(`es:${s.key}`, learn);
  assert.equal(s.store.values('emailed:').length, 1);
  await s.tapWith(`em:${s.key}`, learn);
  assert.match(s.sent.at(-2)!.body.caption, /already wrote to them/);
  await s.say('/email');
  assert.match(s.sent.at(-1)!.body.text, /no recent job/);
});

test('without an address in the ad it shows where to look, and never guesses one', async () => {
  const s = setup('ask');
  s.store.update(s.key, 'sent', '/gone.pdf');
  await s.say('/email');
  assert.match(s.sent.at(-1)!.body.text, /no recent job left/, 'you are never sent to hunt for an address');
  await s.tapWith(`em:${s.key}`, { // a button on an older message
    skills: new Skills(s.dir), open: () => [], settings: s.cfg.settings, profile: s.cfg.profile });
  const { text, reply_markup } = s.sent.at(-2)!.body;
  assert.match(text, /gives no address[\s\S]*Attach your resume/);
  assert.match(JSON.stringify(reply_markup), /engineering%20manager/);
  assert.doesNotMatch(JSON.stringify(reply_markup), /Copy address/);
});

test('with Gmail connected, it shows the finished email and sends it once, only after your tap', async () => {
  const s = setup('ask');
  s.store.save(s.key, { job: { ...job, description: 'React. Send your resume to hr@goodco.in' } });
  s.store.update(s.key, 'sent');
  const mails: Mail[] = [];
  let answer: MailResult = { ok: false, unsure: true, why: 'TimeoutError' };
  const learn = { skills: new Skills(s.dir), open: () => [], settings: s.cfg.settings, profile: s.cfg.profile, mailer: { test: async () => answer, send: async (m: Mail) => { mails.push(m); return answer; } } };
  const shown = () => s.sent.filter((m) => m.body.text?.includes('Check this email')).at(-1)!;
  const tapOf = (label: RegExp) => shown().body.reply_markup.inline_keyboard.flat().find((b: { text: string }) => label.test(b.text))?.callback_data as string;
  await s.tapWith(`em:${s.key}`, learn);
  assert.match(shown().body.text, /hr@goodco\.in[\s\S]*address in the job ad[\s\S]*Hello,/);
  assert.equal(mails.length, 0, 'nothing goes out before the tap');
  const old = tapOf(/Send it/);

  await s.tapWith(tapOf(/my own line/), learn);
  assert.equal(s.sent.at(-1)!.body.reply_markup.force_reply, true);
  await s.say('I use your app every day & <love> it.');
  assert.match(shown().body.text, /I use your app every day &amp; &lt;love&gt; it\./);
  await s.tapWith(old, learn);
  assert.equal(mails.length, 0, 'an old button cannot send');

  await s.tapWith(tapOf(/address/i), learn);
  await s.say('Priya, HR');
  assert.match(s.sent.at(-1)!.body.text, /not one email address/);
  await s.say('Priya@GoodCo.in');

  await s.tapWith(tapOf(/Send it/), learn);
  assert.match(s.sent.at(-1)!.body.text, /may have been sent/);
  assert.equal(s.store.values('emailed:').length, 0);
  answer = { ok: true };
  const send = tapOf(/Send it/);
  await s.tapWith(send, learn);
  await s.tapWith(send, learn);
  assert.equal(mails.length, 2);
  assert.equal(mails[0]!.id, mails[1]!.id, 'the script knows it is the same email');
  assert.deepEqual([mails[1]!.to, mails[1]!.file], ['priya@goodco.in', RESUME]);
  assert.match(mails[1]!.body, /every day & <love> it\./);

  await s.bot.remindEmail(s.store.find(s.key)!, s.cfg.profile, 'priya@goodco.in', true);
  await s.tapWith(`sf:${s.key}`, learn);
  await s.tapWith(`sf:${s.key}`, learn);
  assert.equal(mails.length, 3, 'one reminder');
  assert.equal(mails[2]!.id, `${s.key}:2`);
});

test('the email button is there only when there is an address, and first when the ad gives it', async () => {
  const s = setup('ask');
  const show = async (more: Partial<Job>) => {
    s.store.save(s.key, { job: { ...job, applyUrl: 'https://good.co/jobs', ...more } });
    await s.bot.sendJob(s.store.find(s.key)!, s.cfg.settings);
    const { caption, reply_markup } = s.sent.at(-1)!.body;
    return { caption, labels: JSON.parse(reply_markup).inline_keyboard.flat().map((b: { text: string }) => b.text) as string[] };
  };
  const none = await show({});
  assert.ok(none.labels[0] === '🌐 Apply on their page' && !none.labels.includes('✉️ Email them'));
  const ad = await show({ description: 'React. Write to hr@goodco.in' });
  assert.equal(ad.labels[0], '✉️ Email them');
  const site = await show({ contact: 'careers@goodco.in' });
  assert.match(site.caption, /I found an address: careers@goodco\.in/);
  assert.ok(site.labels[0] === '🌐 Apply on their page' && site.labels.includes('✉️ Email them'));
  await s.bot.applied(s.store.find(s.key)!, s.cfg.settings);
  assert.match(JSON.stringify(s.sent.at(-1)!.body.reply_markup), /Email them/);
});

test('the report counts each company once, and a result can be given from it', async () => {
  const s = setup('ask');
  assert.match(reportText(tally(s.store)), /reached: 0 this week, 0 in total[\s\S]*Nothing was sent this week/);
  s.store.update(s.key, 'applied');
  s.store.set(`emailed:${s.key}`, JSON.stringify({ key: s.key, at: new Date().toISOString(), company: 'Good Co' }));
  for (let i = 0; i < 30; i++) {
    s.store.add({ ...job, company: `C${i}` }, verdict, fit, 'matched');
    const { key } = s.store.list('matched')[0]!;
    s.store.update(key, 'applied');
    s.store.set(`applied:${key}`, '2026-01-01T00:00:00Z');
    s.store.update(key, 'noreply');
  }
  const t = tally(s.store);
  assert.deepEqual([t.reached, t.emails.all, t.forms.all, t.waiting], [{ all: 31, week: 1 }, 1, 30, 1]);
  assert.match(reportText(t), /31 applications and no interview yet[\s\S]*change the resume/);

  await s.say('/report');
  const [[choice]] = s.sent.at(-1)!.body.reply_markup.inline_keyboard;
  await s.tap(choice.callback_data);
  assert.match(s.sent.at(-1)!.body.text, /What did you hear from Good Co/);
  await s.tap(`iv:${s.key}`);
  assert.match(reportText(tally(s.store)), /Interviews: 1 this week, 1 in total[\s\S]*You are getting interviews/);
});

function pick(r: { applied: number; waiting: number; shown: number; manual: unknown[] }) {
  return { applied: r.applied, waiting: r.waiting, shown: r.shown, manual: r.manual.length };
}
