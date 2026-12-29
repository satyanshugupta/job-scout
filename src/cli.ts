import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadAnswers, Memory } from './answers.ts';
import { apply } from './apply.ts';
import { autoApply, type AutoResult } from './auto.ts';
import { addressFor, dueForReminder, type Sent } from './email.ts';
import { exportForCloud, importFiles, importSeen } from './cloud.ts';
import { loadConfig, unknownTags, withMode, type Config } from './config.ts';
import { askable, gaps, onlyScore, Skills } from './skills.ts';
import { findDirect, learnedBoards } from './direct.ts';
import { checkJob } from './filter.ts';
import { geminiClient, type AskJson } from './gemini.ts';
import { gmailScript } from './gmail.ts';
import { adjust, learn, summary } from './learn.ts';
import { findRecruiter } from './recruiter.ts';
import { openBrowser, writePdf } from './render.ts';
import { formatLpa, toLpa } from './salary.ts';
import { schedule } from './schedule.ts';
import { removeOld, serve } from './serve.ts';
import { fitsStack, scoreJob } from './score.ts';
import { getJson, pause, type GetJson } from './sources/http.ts';
import { fullFreehire } from './sources/freehire.ts';
import { canAutoApply } from './submit.ts';
import { fetchAll } from './sources/index.ts';
import { Store, type Row, type Status } from './store.ts';
import { tailorResume } from './tailor.ts';
import { Telegram } from './telegram.ts';
import { safeFileName } from './text.ts';
import type { Job } from './types.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HELP = `Usage: npm run scout -- <command>

  doctor            check your setup
  run               find jobs, tailor resumes, apply where allowed, and report on Telegram
  apply             open the other approved jobs and fill in their forms (you press Submit)
  schedule on|off   run by itself three times a day on this Linux computer
  cloud             prepare your settings for an always-on server
  serve             the always-on version (this is what the server runs)
  learned           show what it has learned from your taps and results
  list [status]     show jobs: matched, ready, sent, waiting, wanted, approved, applied, check,
                    interview, declined, noreply, skipped, rejected
  demo              try it with a made-up person and sample jobs (offline)

Options: --no-ai  --limit <n>  --private <folder>`;

/** Full ads read from freehire in one run, to be a light guest. */
const MAX_FULL_READS = 150;

const today = () => new Date().toLocaleDateString('en-CA');

/** Save every new job with its verdict and score. Returns how many are worth a resume. */
async function intake(jobs: Job[], { profile, settings }: Config, store: Store, get?: GetJson): Promise<{ fresh: number; good: number; dropped: [string, number][] }> {
  const why = new Map<string, number>();
  let fresh = 0;
  let good = 0;
  const model = learn(store.examples());
  let looked = 0;
  for (let job of jobs) {
    if (store.has(job)) continue;
    fresh++;
    let fit = scoreJob(job, profile, settings);
    let verdict = checkJob(job, settings, new Date(), fitsStack(fit));
    if (get && verdict.ok && job.source === 'freehire' && !job.full) {
      if (++looked > MAX_FULL_READS) {
        fresh--;
        continue; // still new next time
      }
      job = await fullFreehire(job, settings.homeCountry.code, get).catch(() => job);
      fit = scoreJob(job, profile, settings);
      verdict = checkJob(job, settings, new Date(), fitsStack(fit));
      await pause(300);
    }
    const { shift, why: lesson } = adjust({ job, fit }, model);
    if (shift) {
      fit.total = Math.max(0, Math.min(100, fit.total + shift));
      if (lesson.length) verdict.flags.push(`Learned ${shift > 0 ? '+' : ''}${shift}: ${lesson.join(', ')}`);
    }
    if (verdict.ok && fit.total < settings.minScore) {
      verdict.ok = false;
      verdict.reasons.push(`Score ${fit.total} is below ${settings.minScore}`);
    }
    if (verdict.ok) good++;
    else {
      const first = verdict.reasons[0]!.replace(/\(.*|₹.*|\d+/g, '').replace(/\s+/g, ' ').trim();
      why.set(first, (why.get(first) ?? 0) + 1);
    }
    store.add(job, verdict, fit, verdict.ok ? 'matched' : 'rejected');
  }
  return { fresh, good, dropped: [...why].sort((a, b) => b[1] - a[1]) };
}

/**
 * Good and new beats good and old: early applicants are read first.
 * An address in the ad beats both, because the email goes straight to someone who is hiring.
 */
const rank = (r: Row, blocked: string[], now = Date.now()) => {
  const days = (now - Date.parse(r.job.postedAt ?? '')) / 86_400_000;
  return r.score + (addressFor(r.job, blocked) ? 40 : 0) + (days <= 2 ? 12 : days <= 5 ? 7 : days <= 10 ? 3 : 0);
};

/** Matches that waited too long are dropped, and the rest are put in the order worth your time. */
function queueOf(store: Store, settings: Config['settings'], now = Date.now()): Row[] {
  const rows = store.list('matched');
  const old = rows.filter((r) => now - Date.parse(r.job.postedAt ?? '') > settings.maxAgeDays * 86_400_000);
  for (const r of old) {
    store.save(r.key, { verdict: { ...r.verdict, ok: false, reasons: ['Too old now'] } });
    store.update(r.key, 'rejected');
  }
  return rows.filter((r) => !old.includes(r)).sort((a, b) => rank(b, settings.blockedCompanies, now) - rank(a, settings.blockedCompanies, now));
}

/** Counts calls per day so a run can never burn through the free quota. */
function limited(ask: AskJson, store: Store, max: number, name = 'ai_calls'): AskJson {
  return async (prompt, schema) => {
    const key = `${name}:${today()}`;
    const used = Number(store.get(key) ?? 0);
    if (used >= max) throw new Error('daily AI limit reached');
    store.set(key, String(used + 1));
    return ask(prompt, schema);
  };
}

async function makeResumes(cfg: Config, store: Store, outDir: string, limit: number, ask?: AskJson, get?: GetJson, only?: Row): Promise<void> {
  const rows = only ? [only] : queueOf(store, cfg.settings);
  if (!rows.length) return;
  const room = { form: limit, you: only ? 1 : cfg.settings.manualPerRun };
  let tries = (room.form + room.you) * 2;
  const browser = await openBrowser();
  try {
    for (const row of rows) {
      if (tries <= 0 || (!room.form && !room.you)) break;
      const kind = () => (canAutoApply(row.job) ? 'form' : 'you');
      if (!only && !room[kind()]) continue;
      tries--;
      if (get && !canAutoApply(row.job)) {
        const direct = await findDirect(row.job, store, get);
        if (direct) {
          row.job = direct;
          store.save(row.key, { job: direct });
        }
      }
      if (get && row.job.id.startsWith('freehire:') && (await fullFreehire(row.job, cfg.settings.homeCountry.code, get).catch(() => row.job)).closed) {
        store.update(row.key, 'rejected');
        console.log(`  closed   ${row.job.title} | ${row.job.company}`);
        continue;
      }
      const { resume, reworded, rejected, fit } = await tailorResume(row.job, cfg.profile, ask);
      if (fit) {
        row.verdict.ai = fit;
        if (fit.verdict === 'no') {
          row.verdict.ok = false;
          row.verdict.reasons.push(`AI check: ${fit.reason}`);
        }
        store.save(row.key, { verdict: row.verdict });
        if (fit.verdict === 'no') {
          store.update(row.key, 'rejected');
          console.log(`  dropped  ${row.job.title} | ${row.job.company}: ${fit.reason}`);
          continue;
        }
      }
      const file = [cfg.profile.name, row.job.company, row.job.title].map(safeFileName).join('_').slice(0, 120);
      const path = join(outDir, today(), `${file}_${row.key.slice(0, 4)}.pdf`);
      await writePdf(browser, resume, path, cfg.profile.neverClaim);
      if (get && !addressFor(row.job, cfg.settings.blockedCompanies)) {
        // Looked up now, so the email button appears only on jobs where it leads somewhere.
        const found = await findRecruiter(row.job, store, cfg.settings.blockedCompanies).catch(() => undefined);
        if (found) store.save(row.key, { job: { ...row.job, contact: found.to } });
      }
      store.update(row.key, 'ready', path);
      room[kind()]--;
      console.log(`  ${row.score}  ${row.job.title} | ${row.job.company}${ask ? ` (${reworded} lines reworded, ${rejected.length} blocked)` : ''}`);
      for (const r of rejected) console.log(`      ${r}`);
    }
  } finally {
    await browser.close();
  }
}

function telegram(): Telegram | undefined {
  const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: chat } = process.env;
  return token && chat ? new Telegram(token, chat) : undefined;
}

/** Skills you have already answered about, in Telegram or as 0 in answers.json. */
const answered = (dir: string) => new Set([...Object.keys(new Skills(dir).told), ...Object.entries(loadAnswers(dir).skillYears).filter(([, y]) => y === 0).map(([k]) => k)]);

/** What the skill buttons need: where to save, and which skills are still unanswered. */
function skillLearner(store: Store, dir: string) {
  const skills = new Skills(dir);
  const { profile, settings } = loadConfig(dir);
  const open = (about: string) => askable(store.find(about)?.fit.missing ?? gaps(store, profile, answered(dir)).map((g) => g.name), profile, answered(dir));
  return { skills, open, settings, profile, mailer: gmailScript(store) };
}

/** The model for resumes, and a separate small allowance for form answers. Each has its own daily limit. */
function models(cfg: Config, store: Store): { resumes?: AskJson; forms?: AskJson } {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return {};
  const ask = geminiClient(key, process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite');
  return { resumes: limited(ask, store, cfg.settings.maxAiCallsPerDay), forms: limited(ask, store, 20, 'ai_forms') };
}

/** After you add skills: score the open jobs again, and send the one you were looking at with a new resume. */
async function useNewSkills(cfg: Config, dir: string, store: Store, bot: Telegram, outDir: string, finished = store.get('skills_done')): Promise<void> {
  const about = finished || store.get('skills_done');
  const names = JSON.parse(store.get('skills_new') ?? '[]') as string[];
  if (!about) return;
  store.set('skills_done', '');
  if (!names.length) return;
  store.set('skills_new', '[]');
  const helps = (r: Row) => r.fit.missing.some((m) => names.includes(m));
  let better = 0;
  for (const row of (['matched', 'ready', 'sent'] as const).flatMap((s) => store.list(s)).filter(helps)) {
    row.verdict.ai = undefined; // the old opinion did not know about these skills
    store.save(row.key, { fit: scoreJob(row.job, cfg.profile, cfg.settings), verdict: row.verdict });
    store.update(row.key, 'matched');
    if (row.key !== about) better++;
  }
  const second = store.list('rejected', 5000).filter((r) => onlyScore(r) && helps(r));
  for (const row of second) store.forget(row.key);

  const row = store.find(about);
  if (row?.status === 'matched') {
    await makeResumes(cfg, store, outDir, 1, models(cfg, store).resumes, undefined, row);
    const now = store.find(about)!;
    if (now.status === 'ready') {
      await bot.sendJob(now, cfg.settings, undefined, askable(now.fit.missing, cfg.profile, answered(dir)));
      store.update(about, 'sent');
    } else await bot.send(`I looked at ${now.job.title} | ${now.job.company} again. ${now.verdict.reasons.at(-1) ?? 'It still does not fit.'}`);
  }
  if (better || second.length) await bot.send(`Thanks. ${better} open jobs were scored again and get a new resume, and ${second.length} jobs I had dropped get a second look, all at the next search.`);
}

/** Once a week, asks about the skills that hold back the most jobs. */
async function askGaps(cfg: Config, dir: string, store: Store, bot: Telegram, now = Date.now()): Promise<void> {
  if (now - Number(store.get('gaps_at') ?? 0) < 7 * 86_400_000) return;
  const found = gaps(store, cfg.profile, answered(dir));
  if (!found.length) return;
  await bot.askSkills(found.map((g) => g.name), '-', `These skills hold back the most jobs for you:\n${found.map((g) => `${g.name}: ${g.jobs} jobs`).join('\n')}\n\nHave you used any of them? Tap it, and I will use it from now on. Only say yes to what you can talk about in an interview.`);
  store.set('gaps_at', String(now));
}

async function readTaps(store: Store, dir: string): Promise<Telegram | undefined> {
  const bot = telegram();
  // The search goes on without your latest taps if Telegram cannot be reached. They are read later.
  const taps = await bot?.readUpdates(store, new Memory(dir), 0, undefined, skillLearner(store, dir)).catch((e: Error) => console.error(e.message));
  if (taps) console.log(`Saved ${taps} answers from Telegram.`);
  return bot;
}

/** Applies where allowed, and sends you the rest. `quick` leaves new matches for the next search. */
async function applyAndReport(cfg: Config, dir: string, store: Store, bot: Telegram, quick = false): Promise<AutoResult> {
  cfg = withMode(cfg, store.get('auto_mode'));
  let result: AutoResult = { applied: 0, waiting: 0, shown: 0, manual: quick ? [] : store.list('ready').map((row) => ({ row, why: '' })) };
  const idle = quick && ![...store.list('approved'), ...store.list('wanted')].some((r) => canAutoApply(r.job)) && !store.list('waiting').some((r) => !store.hasOpenQuestion(r.key));
  if (cfg.settings.auto.mode !== 'off' && !idle) {
    const browser = await openBrowser();
    try {
      result = await autoApply(cfg, dir, store, bot, browser, quick, models(cfg, store).forms, () => bot.readUpdates(store, new Memory(dir), 0, undefined, skillLearner(store, dir)));
    } finally {
      await browser.close();
    }
  }
  for (const { row, why, told } of result.manual) {
    if (told) continue;
    try {
      await bot.sendJob(row, cfg.settings, why, askable(row.fit.missing, cfg.profile, answered(dir)));
      store.update(row.key, 'sent');
    } catch (e) {
      console.error(`${row.job.title} | ${row.job.company} was not sent to you: ${(e as Error).message}`); // the next run tries again
    }
  }
  return result;
}

async function run(cfg: Config, dir: string, store: Store, limit: number, useAi: boolean, outDir = join(ROOT, 'out')): Promise<void> {
  const bot = await readTaps(store, dir);
  cfg = loadConfig(dir); // you may have just added a skill
  if (bot) await useNewSkills(cfg, dir, store, bot, outDir, '-'); // even if you never tapped Done

  console.log('Looking for jobs...');
  const extra = learnedBoards(store);
  const { boards } = cfg.settings;
  const merge = (k: keyof typeof boards) => [...new Set([...boards[k], ...extra[k]])];
  const found = await fetchAll({ ...cfg.settings, boards: { greenhouse: merge('greenhouse'), lever: merge('lever'), ashby: merge('ashby') } });
  for (const [name, n] of Object.entries(found.counts)) console.log(`  ${name}: ${n}`);
  for (const err of found.errors) console.warn(`  Problem with ${err}`);
  if (found.errors.length && !found.jobs.length) throw new Error('no job site answered');
  const { fresh, good, dropped } = await intake(found.jobs, cfg, store, getJson);
  console.log(`${fresh} new jobs, ${good} worth a look.${dropped.length ? ` Dropped: ${dropped.slice(0, 8).map(([w, n]) => `${w} ${n}`).join(', ')}` : ''}`);

  const ask = useAi ? models(cfg, store).resumes : undefined;
  await makeResumes(cfg, store, outDir, limit, ask, getJson);

  const ready = store.list('ready');
  if (!bot) {
    console.log(`${ready.length} resumes are in the out folder. Set up Telegram to get them on your phone.`);
  } else {
    const result = await applyAndReport(cfg, dir, store, bot);
    await followUp(store, bot, cfg);
    await askGaps(cfg, dir, store, bot);
    const problems = found.errors.length ? ` ${found.errors.length} job sources failed.` : '';
    const left = store.list('matched').length + store.list('ready').length;
    const did = [
      `✅ Applied by myself: ${result.applied}`, `👀 Forms waiting for your "Submit it": ${result.shown}`,
      `❓ Jobs waiting for your answers: ${store.list('waiting').length}`, `✋ Only you can apply: ${result.manual.length}`,
      ...(left ? [`⏳ Left for the next search: ${left}`] : []),
    ];
    console.log(did.join(' | '));
    await bot.send(`Checked ${found.jobs.length} jobs, ${fresh} new, ${good} good.${problems}\n\n${did.join('\n')}`);
    await bot.askNext(store, new Memory(dir), true); // last, so the question is at the bottom of the chat
  }
}

/** Asks once about old applications and emails, and once a week counts the results and says what it has learned. */
async function followUp(store: Store, bot: Telegram, cfg: Config, now = Date.now()): Promise<void> {
  const DAY = 86_400_000;
  for (const row of store.list('applied')) {
    if (now - Date.parse(row.changedAt ?? '') < 14 * DAY || store.get(`followup:${row.key}`)) continue;
    await bot.followUp(row);
    store.set(`followup:${row.key}`, '1');
  }
  for (const sent of store.values('emailed:').map((v) => JSON.parse(v) as Sent)) {
    if (!dueForReminder(sent, cfg.settings.schedule.timeZone, new Date(now))) continue;
    const row = store.find(sent.key);
    if (row && !['interview', 'declined', 'noreply', 'skipped'].includes(row.status)) await bot.remindEmail(row, cfg.profile, sent.to, !!gmailScript(store));
    store.set(`emailed:${sent.key}`, JSON.stringify({ ...sent, reminded: true }));
  }
  if (now - Number(store.get('lesson_at') ?? 0) > 7 * DAY) {
    await bot.sendReport(store, '', new Date(now));
    await bot.send(summary(learn(store.examples())));
    store.set('lesson_at', String(now));
  }
}

/**
 * Once, after moving to version 0.6: jobs that older versions handed back without opening the form get another go.
 * They count as asked for by you, so each form is shown to you first.
 */
async function whatIsNew(cfg: Config, store: Store, bot: Telegram): Promise<void> {
  if (!store.get('new_070')) {
    store.set('new_070', '1');
    store.set('run_now', '1');
    await bot.send(`🔧 I was updated. Until now I read only jobs whose form I can fill in, which is a small part of the market. Now I read the other job sites too (Naukri, Foundit, Hirist, LinkedIn and more). There you apply yourself: I send up to ${cfg.settings.manualPerRun} of the best new ones per search, each with a resume made for it.\n\nEvery job also has "🤝 Get a referral": a message to copy, and links to people at that company.\n\nI am searching now.`);
  }
  if (!store.get('new_080')) {
    store.set('new_080', '1');
    await bot.offerEmails(store, '🔧 I was updated. Every job now has "✉️ Email them": a short email written for that job, with the resume to attach. You read it, add a line of your own and send it from your Gmail. Five days later I remind you once. Three to five good emails a day are enough. Send /email to see this list again.\n\n');
  }
  if (!store.get('new_110')) {
    store.set('new_110', '1');
    store.set('run_now', '1');
    await bot.send('🔧 I was updated.\n\n• I now read the monthly "Who is hiring?" thread on Hacker News, where founders post jobs themselves, often with their email. Jobs with an address come first.\n• I include more jobs that are open to any country.\n• "✉️ Email them" appears only when I have an address. For all other jobs, apply on their page. Please do not search for addresses by hand.\n• Once a week I count your applications, replies and interviews. Send /report to see it any time.\n\nI am searching now.');
  }
  if (store.get('new_060')) return;
  const back = store.list('sent').filter((r) => r.vote === null && r.verdict.ok && r.resume && existsSync(r.resume) && canAutoApply(r.job) && Date.now() - Date.parse(r.changedAt ?? '') < 5 * 86_400_000);
  for (const r of back) {
    store.set(`show:${r.key}`, '1');
    store.update(r.key, 'ready');
  }
  store.set('new_060', '1');
  const again = back.length ? ` I will also fill in the forms of ${back.length} jobs I had only sent you as links.` : '';
  await bot.offerMode(cfg.settings.auto.mode === 'on' ? 'on' : 'ask', cfg.settings, `🔧 I was updated. I now open the form of every good match, and when it asks something I do not know, I ask you here, one question at a time. Tap a choice or type your answer.${again}\n\n`);
}

/** Says once that your Gmail is connected, or what to fix. */
async function checkGmail(store: Store, bot: Telegram): Promise<void> {
  const mailer = gmailScript(store);
  if (!mailer || store.get('gmail_ok')) return;
  const r = await mailer.test();
  console.log(`Gmail: ${r.ok ? 'connected' : r.why}`);
  if (!r.ok) return void (await bot.send(`⚠️ I cannot reach your Gmail script yet: ${r.why}.${r.why === 'wrong key' ? ' Open it on script.google.com, run "setup" once, then restart me.' : ''}`));
  store.set('gmail_ok', '1');
  await bot.offerEmails(store, `✅ Your Gmail is connected. Tap "✉️ Email them" on a job that has it: I show you the finished email with the resume, and it goes out only when you tap "✅ Send it".\n\n`);
}

/** Runs until the server stops it. */
async function serveForever(): Promise<void> {
  const volume = process.env.RAILWAY_VOLUME_MOUNT_PATH;
  if (process.env.RAILWAY_ENVIRONMENT && !volume) {
    throw new Error('Add a volume to this service first (mount path /data). Without it, the bot would forget where it has applied.');
  }
  const dir = process.env.JOB_SCOUT_DIR || volume || join(ROOT, 'private');
  const pack = process.env.JOB_SCOUT_FILES ? importFiles(dir, process.env.JOB_SCOUT_FILES) : undefined;
  loadConfig(dir); // stop now if a file is wrong
  const bot = telegram();
  if (!bot) throw new Error('Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID');
  const store = new Store(join(dir, 'scout.db'));
  if (pack) importSeen(store, pack);
  if (!store.get('hello')) {
    await bot.send('👋 I am running on the server now. I look for jobs three times a day and react to your taps within a minute.');
    store.set('hello', '1');
    store.set('new_060', '1');
    store.set('new_070', '1');
    store.set('new_080', '1');
    store.set('new_110', '1');
    const { settings } = loadConfig(dir);
    await bot.offerMode(settings.auto.mode === 'on' ? 'on' : 'ask', settings);
  } else await askGaps(loadConfig(dir), dir, store, bot).catch((e: Error) => console.error(e.message));
  await bot.showCommands().catch((e: Error) => console.error(e.message));
  await whatIsNew(loadConfig(dir), store, bot).catch((e: Error) => console.error(e.message));
  await checkGmail(store, bot).catch((e: Error) => console.error(e.message));
  let stop = false;
  let idle = false;
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      stop = true;
      if (idle) process.exit(0); // only waiting for a message, so there is nothing to finish
    });
  }
  const { times, timeZone } = loadConfig(dir).settings.schedule;
  console.log(`Running. Searches at ${times.join(', ')} (${timeZone}).`);
  await serve({
    store, times, timeZone,
    // The configuration is read again each time, so experience keeps growing without a restart.
    run: () => {
      const cfg = loadConfig(dir);
      const out = join(dir, 'out');
      removeOld(out, 60); // the free volume is small
      return run(cfg, dir, store, cfg.settings.dailyLimit, true, out);
    },
    act: async () => {
      await useNewSkills(loadConfig(dir), dir, store, bot, join(dir, 'out'));
      const r = await applyAndReport(loadConfig(dir), dir, store, bot, true);
      console.log(`After your message: applied ${r.applied}, waiting ${r.waiting}, shown ${r.shown}, for you ${r.manual.length}`);
    },
    listen: async () => {
      idle = true;
      try {
        return await bot.readUpdates(store, new Memory(dir), 50, () => (idle = false), skillLearner(store, dir));
      } finally {
        idle = false;
      }
    },
    report: (text) => bot.send(text),
    sleep: pause,
    stopped: () => stop,
  });
  store.close();
}

async function demo(): Promise<void> {
  const cfg = loadConfig(join(ROOT, 'examples/private'));
  const jobs = JSON.parse(readFileSync(join(ROOT, 'test/fixtures/jobs.json'), 'utf8')) as Job[];
  const store = new Store(':memory:');
  const { fresh, good } = await intake(jobs, cfg, store);
  console.log(`${fresh} sample jobs, ${good} worth a look.\n\nDropped:`);
  for (const r of store.list('rejected')) console.log(`  ${r.job.title} | ${r.job.company}: ${r.verdict.reasons.join('; ')}`);
  console.log('\nResumes written to out/demo:');
  await makeResumes(cfg, store, join(ROOT, 'out/demo'), cfg.settings.dailyLimit);
  store.close();
}

async function doctor(dir: string): Promise<void> {
  let bad = 0;
  const check = async (name: string, test: () => unknown) => {
    try {
      const note = await test();
      console.log(`OK    ${name}${typeof note === 'string' ? `: ${note}` : ''}`);
    } catch (e) {
      bad++;
      console.log(`FIX   ${name}: ${(e as Error).message}`);
    }
  };
  await check('Private files', () => {
    const { profile, settings } = loadConfig(dir);
    const odd = unknownTags(profile);
    return `${profile.name}, ${profile.projects.length} projects, minimum ₹${settings.minSalaryLpa} LPA, automatic applying: ${settings.auto.mode}${odd.length ? `. Unknown tags: ${odd.join(', ')}` : ''}`;
  });
  await check('Form answers', () => {
    const gaps = Object.entries(loadAnswers(dir).skillYears).filter(([, y]) => y === null).map(([k]) => k);
    return gaps.length ? `it will ask you about ${gaps.join(', ')}` : 'complete';
  });
  await check('Browser for PDFs', async () => (await openBrowser()).close());
  await check('Telegram', async () => {
    const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: chat } = process.env;
    if (!token) throw new Error('add TELEGRAM_BOT_TOKEN to .env');
    const bot = new Telegram(token, chat ?? '');
    const name = await bot.botName();
    if (chat) return `@${name}`;
    const chats = await bot.recentChats();
    throw new Error(chats.length ? `set TELEGRAM_CHAT_ID=${chats[0]} in .env` : `send any message to @${name}, then run this again`);
  });
  await check('Gemini (optional)', async () => {
    const key = process.env.GEMINI_API_KEY;
    if (!key) return 'no key, resumes will be tailored by rules only';
    const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
    await geminiClient(key, model)('Reply with {"ok": true}', { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } });
    return model;
  });
  if (bad) process.exitCode = 1;
}

function list(store: Store, cfg: Config, status: Status): void {
  const rows = store.list(status, 50);
  if (!rows.length) console.log(`No jobs with status "${status}".`);
  for (const r of rows) {
    console.log(`${r.score}  ${r.job.title} | ${r.job.company} | ${formatLpa(toLpa(r.job.salary, cfg.settings.fxToInr))}`);
    console.log(`    ${r.job.applyUrl}`);
    const notes = r.verdict.ok ? r.verdict.flags : r.verdict.reasons;
    if (notes.length) console.log(`    ${notes.join('; ')}`);
  }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    allowNegative: true,
    options: { ai: { type: 'boolean', default: true }, limit: { type: 'string' }, private: { type: 'string' } },
  });
  const [command, arg] = positionals;
  const env = join(ROOT, '.env');
  if (existsSync(env)) process.loadEnvFile(env);
  const dir = values.private ? resolve(values.private) : join(ROOT, 'private');

  if (command === 'demo') return demo();
  if (command === 'serve') return serveForever();
  if (command === 'doctor') return doctor(dir);
  if (command === 'schedule') {
    if (arg !== 'on' && arg !== 'off') throw new Error('Use: schedule on, or schedule off');
    if (arg === 'on') loadConfig(dir);
    return console.log(schedule(ROOT, arg === 'on'));
  }
  if (!command || !['run', 'list', 'apply', 'learned', 'cloud'].includes(command)) return console.log(HELP);

  const cfg = loadConfig(dir);
  const limit = values.limit === undefined ? cfg.settings.dailyLimit : Number(values.limit);
  if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a whole number above 0');
  const store = new Store(join(dir, 'scout.db'));
  try {
    if (command === 'run') await run(cfg, dir, store, limit, values.ai);
    else if (command === 'cloud') {
      console.log(`Saved to ${exportForCloud(dir, store, process.env)}\nIt holds your keys, salary and phone number. Paste it only into your server's variables, then delete it.`);
    } else if (command === 'learned') console.log(summary(learn(store.examples())));
    else if (command === 'apply') {
      await readTaps(store, dir);
      await apply(cfg, dir, store);
    } else list(store, cfg, (arg as Status) ?? 'sent');
  } finally {
    store.close();
  }
}

main().catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
