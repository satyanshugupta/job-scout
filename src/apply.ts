import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { isReusable, loadAnswers, Memory, type Context } from './answers.ts';
import type { Config } from './config.ts';
import { fillPage, type AskPerson } from './form.ts';
import type { Store } from './store.ts';

/** Job boards whose terms restrict bots. You fill in these pages yourself. */
const HANDS_OFF = /(^|\.)(linkedin|naukri|indeed|glassdoor|himalayas|ziprecruiter|wellfound)\.[a-z.]+$/i;

export const isHandsOff = (url: string) => {
  try {
    const { protocol, hostname } = new URL(url);
    return !protocol.startsWith('http') || HANDS_OFF.test(hostname);
  } catch {
    return true;
  }
};

/** The tab you are looking at. */
async function currentPage(context: BrowserContext): Promise<Page | undefined> {
  const pages = context.pages();
  for (const page of [...pages].reverse()) {
    if (await page.evaluate(() => document.visibilityState === 'visible').catch(() => false)) return page;
  }
  return pages.at(-1);
}

export async function apply(cfg: Config, dir: string, store: Store): Promise<void> {
  const rows = [...store.list('approved'), ...store.list('wanted')].filter((r) => r.resume && existsSync(r.resume));
  if (!rows.length) {
    console.log('No approved jobs yet. Tap "✅ Good match" on a job in Telegram, then run this again.');
    return;
  }
  const answers = loadAnswers(dir);
  const memory = new Memory(dir);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  // Kept in private/, so you stay signed in between runs.
  const context = await chromium.launchPersistentContext(join(dir, 'browser'), {
    headless: false, viewport: null, executablePath: process.env.BROWSER_PATH || undefined,
  });

  const askPerson: AskPerson = async (field, why) => {
    console.log(`\n  ? ${field.label}\n    ${why}`);
    if (field.kind === 'checkboxes') {
      console.log('    Tick the right boxes in the browser.');
      return undefined;
    }
    if (field.options) {
      field.options.forEach((o, i) => console.log(`    ${i + 1}. ${o}`));
      const n = Number(await rl.question('    Number (Enter to do it yourself): '));
      const choice = field.options[n - 1];
      if (choice && isReusable(field)) memory.add(field.label, choice);
      return choice;
    }
    const typed = (await rl.question('    Answer (Enter to do it yourself): ')).trim();
    if (typed && isReusable(field)) memory.add(field.label, typed);
    return typed || undefined;
  };

  let closed = false;
  context.on('close', () => {
    closed = true;
    rl.close();
  });

  try {
    for (const [i, row] of rows.entries()) {
      const { job } = row;
      const c: Context = { profile: cfg.profile, answers, job, learned: memory.saved };
      console.log(`\n${i + 1}/${rows.length}  ${job.title} | ${job.company}\nResume: ${row.resume}`);
      if (row.verdict.flags.length) console.log(`Check: ${row.verdict.flags.join('; ')}`);
      const page = await context.newPage();
      await page.goto(job.applyUrl, { waitUntil: 'domcontentloaded' }).catch(() => console.log('The page did not load. Try it in the browser.'));
      console.log('In the browser, go to the application form.');

      for (;;) {
        const reply = (await rl.question('\nEnter = fill in this page | d = I submitted it | s = skip job | q = quit: ')).trim().toLowerCase();
        if (reply === 'q') return;
        if (reply === 'd') store.update(row.key, 'applied');
        if (reply === 's') store.update(row.key, 'skipped');
        if (reply === 'd' || reply === 's') break;
        if (reply) continue;

        const now = await currentPage(context);
        if (!now || isHandsOff(now.url())) {
          console.log('This site restricts bots, so fill in this page yourself. If Apply leads to the company site, open that and press Enter.');
          continue;
        }
        const r = await fillPage(now, c, row.resume!, askPerson);
        if (!r.filled.length && !r.yours.length) console.log('No form found on this page.');
        for (const x of r.filled) console.log(`  Filled  ${x}`);
        for (const x of r.yours) console.log(`  Yours   ${x}`);
        if (r.filled.length || r.yours.length) console.log('Check everything in the browser, then press Submit there yourself.');
      }
    }
    console.log('\nThat was the last approved job.');
  } catch (e) {
    if (!closed) throw e;
    console.log('\nThe browser was closed, so I stopped. Run apply again to continue.');
  } finally {
    rl.close();
    await context.close().catch(() => {});
  }
}
