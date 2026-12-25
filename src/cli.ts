import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadAnswers } from './answers.ts';
import { apply } from './apply.ts';
import { loadConfig, unknownTags, type Config } from './config.ts';
import { checkJob } from './filter.ts';
import { geminiClient, type AskJson } from './gemini.ts';
import { openBrowser, writePdf } from './render.ts';
import { formatLpa, toLpa } from './salary.ts';
import { scoreJob } from './score.ts';
import { fetchAll } from './sources/index.ts';
import { Store, type Status } from './store.ts';
import { tailorResume } from './tailor.ts';
import { Telegram } from './telegram.ts';
import { safeFileName } from './text.ts';
import type { Job } from './types.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HELP = `Usage: npm run scout -- <command>

  doctor            check your setup
  run               find jobs, tailor resumes and send them to Telegram
  apply             open approved jobs and fill in their forms (you press Submit)
  list [status]     show jobs: matched, ready, sent, approved, applied, skipped, rejected
  demo              try it with a made-up person and sample jobs (offline)

Options: --no-ai  --limit <n>  --private <folder>`;

const today = () => new Date().toLocaleDateString('en-CA');

/** Save every new job with its verdict and score. Returns how many are worth a resume. */
function intake(jobs: Job[], { profile, settings }: Config, store: Store): { fresh: number; good: number } {
  let fresh = 0;
  let good = 0;
  for (const job of jobs) {
    if (store.has(job)) continue;
    fresh++;
    const verdict = checkJob(job, settings);
    const fit = scoreJob(job, profile, settings);
    if (verdict.ok && fit.total < settings.minScore) {
      verdict.ok = false;
      verdict.reasons.push(`Score ${fit.total} is below ${settings.minScore}`);
    }
    if (verdict.ok) good++;
    store.add(job, verdict, fit, verdict.ok ? 'matched' : 'rejected');
  }
  return { fresh, good };
}

/** Counts calls per day so a run can never burn through the free quota. */
function limited(ask: AskJson, store: Store, max: number): AskJson {
  return async (prompt, schema) => {
    const key = `ai_calls:${today()}`;
    const used = Number(store.get(key) ?? 0);
    if (used >= max) throw new Error('daily AI limit reached');
    store.set(key, String(used + 1));
    return ask(prompt, schema);
  };
}

async function makeResumes(cfg: Config, store: Store, outDir: string, limit: number, ask?: AskJson): Promise<void> {
  const rows = store.list('matched', limit);
  if (!rows.length) return;
  const browser = await openBrowser();
  try {
    for (const row of rows) {
      const { resume, reworded, rejected } = await tailorResume(row.job, cfg.profile, ask);
      const file = [cfg.profile.name, row.job.company, row.job.title].map(safeFileName).join('_').slice(0, 120);
      const path = join(outDir, today(), `${file}_${row.key.slice(0, 4)}.pdf`);
      await writePdf(browser, resume, path, cfg.profile.neverClaim);
      store.update(row.key, 'ready', path);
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

async function readTaps(store: Store): Promise<Telegram | undefined> {
  const bot = telegram();
  const taps = bot ? await bot.readTaps(store) : 0;
  if (taps) console.log(`Saved ${taps} answers from Telegram.`);
  return bot;
}

async function run(cfg: Config, store: Store, limit: number, useAi: boolean): Promise<void> {
  const bot = await readTaps(store);

  console.log('Looking for jobs...');
  const found = await fetchAll(cfg.settings);
  for (const [name, n] of Object.entries(found.counts)) console.log(`  ${name}: ${n}`);
  for (const err of found.errors) console.warn(`  Problem with ${err}`);
  const { fresh, good } = intake(found.jobs, cfg, store);
  console.log(`${fresh} new jobs, ${good} worth a look.`);

  const key = process.env.GEMINI_API_KEY;
  const ask = useAi && key
    ? limited(geminiClient(key, process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite'), store, cfg.settings.maxAiCallsPerDay)
    : undefined;
  await makeResumes(cfg, store, join(ROOT, 'out'), limit, ask);

  const ready = store.list('ready');
  if (!bot) {
    console.log(`${ready.length} resumes are in the out folder. Set up Telegram to get them on your phone.`);
  } else {
    for (const row of ready) {
      await bot.sendJob(row, cfg.settings);
      store.update(row.key, 'sent');
    }
    const problems = found.errors.length ? ` ${found.errors.length} job sources failed.` : '';
    console.log(`Sent ${ready.length} to Telegram. ${store.list('matched').length} more good matches are waiting for the next run.`);
    await bot.send(`Checked ${found.jobs.length} jobs, ${fresh} new. Sent ${ready.length} matches.${problems}`);
  }
  if (found.errors.length && !found.jobs.length) process.exitCode = 1;
}

async function demo(): Promise<void> {
  const cfg = loadConfig(join(ROOT, 'examples/private'));
  const jobs = JSON.parse(readFileSync(join(ROOT, 'test/fixtures/jobs.json'), 'utf8')) as Job[];
  const store = new Store(':memory:');
  const { fresh, good } = intake(jobs, cfg, store);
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
    return `${profile.name}, ${profile.projects.length} projects, minimum ₹${settings.minSalaryLpa} LPA${odd.length ? `. Unknown tags: ${odd.join(', ')}` : ''}`;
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
  if (command === 'doctor') return doctor(dir);
  if (command !== 'run' && command !== 'list' && command !== 'apply') return console.log(HELP);

  const cfg = loadConfig(dir);
  const limit = values.limit === undefined ? cfg.settings.dailyLimit : Number(values.limit);
  if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a whole number above 0');
  const store = new Store(join(dir, 'scout.db'));
  try {
    if (command === 'run') await run(cfg, store, limit, values.ai);
    else if (command === 'apply') {
      await readTaps(store);
      await apply(cfg, dir, store);
    } else list(store, cfg, (arg as Status) ?? 'sent');
  } finally {
    store.close();
  }
}

main().catch((e: Error) => {
  console.error(e.message);
  process.exitCode = 1;
});
