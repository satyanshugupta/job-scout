/** Applies on company forms. Every guardrail must pass, and one failure hands the job to you. */
import { existsSync } from 'node:fs';
import type { Browser } from 'playwright';
import { loadAnswers, Memory, normalise, type Context } from './answers.ts';
import type { Config } from './config.ts';
import { emptyReport, fillPage } from './form.ts';
import type { Row, Store } from './store.ts';
import { humanCheck, isAutoSite, submitForm } from './submit.ts';
import type { Telegram } from './telegram.ts';
import { companyKey } from './text.ts';
import type { Settings } from './types.ts';

const HOLD = /fully remote|office or hybrid|Not clear if|location restriction|Employment type|Asks for \d/;
const today = () => new Date().toISOString().slice(0, 10);
export const appliedToday = (store: Store) => Number(store.get(`applied:${today()}`) ?? 0);

/** Why this job must not be applied to automatically, or undefined when it may be. */
export function holdReason(row: Row, s: Settings, store: Store, approved = false, now = Date.now()): string | undefined {
  if (s.auto.mode === 'off') return 'Automatic applying is off';
  if (!isAutoSite(row.job.applyUrl)) return 'This site needs an account or does not allow bots';
  if (!row.verdict.ok) return row.verdict.reasons[0] ?? 'Failed a hard rule';
  const recent = (['applied', 'check', 'interview', 'declined', 'noreply'] as const)
    .flatMap((st) => store.list(st))
    .find((r) => r.key !== row.key && companyKey(r.job.company) === companyKey(row.job.company) && now - Date.parse(r.changedAt ?? '') < s.auto.companyGapDays * 86_400_000);
  if (recent) return `You applied to ${row.job.company} recently`;
  if (approved) return undefined; // you looked at it and said yes
  if (row.score < s.auto.minScore) return `Score ${row.score} is below ${s.auto.minScore}`;
  if (row.verdict.ai && row.verdict.ai.verdict !== 'good') return `AI check: ${row.verdict.ai.reason}`;
  return row.verdict.flags.find((f) => HOLD.test(f));
}

export interface AutoResult { applied: number; waiting: number; shown: number; manual: { row: Row; why: string }[] }

export async function autoApply(cfg: Config, dir: string, store: Store, bot: Telegram, browser: Browser): Promise<AutoResult> {
  const out: AutoResult = { applied: 0, waiting: 0, shown: 0, manual: [] };
  const { auto } = cfg.settings;
  const answers = loadAnswers(dir);
  const memory = new Memory(dir);

  const approved = store.list('approved').filter((r) => isAutoSite(r.job.applyUrl));
  const queue = [
    ...approved.map((row) => ({ row, yes: true })),
    ...[...store.list('waiting'), ...store.list('ready')].map((row) => ({ row, yes: false })),
  ];

  for (const { row, yes } of queue) {
    const manual = (why: string) => out.manual.push({ row, why });
    const hold = holdReason(row, cfg.settings, store, yes);
    if (hold) {
      manual(hold);
      continue;
    }
    if (!row.resume || !existsSync(row.resume)) {
      manual('The resume file is missing');
      continue;
    }
    if (appliedToday(store) + out.shown >= auto.dailyMax) continue; // stays in the queue for tomorrow

    const c: Context = {
      profile: cfg.profile, answers, job: row.job,
      learned: { ...memory.saved, ...Object.fromEntries(store.answersFor(row.key).map((a) => [normalise(a.label), a.answer])) },
      agree: yes || (auto.mode === 'on' && auto.agreeToPrivacyNotice),
    };
    const page = await browser.newPage({ viewport: { width: 1100, height: 1000 } });
    try {
      await page.goto(row.job.applyUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      if (!isAutoSite(page.url())) {
        manual('The form moved to another site');
        continue;
      }
      await page.locator('input[type=file]').first().waitFor({ state: 'attached', timeout: 20_000 });
      await page.waitForTimeout(1500);
      const nobody = async () => undefined;
      const first = await fillPage(page, c, row.resume, nobody);
      await page.waitForTimeout(1500);
      // Some questions appear only after others are answered, so look twice.
      const second = await fillPage(page, c, row.resume, nobody);
      const report = { ...emptyReport(), ...second, filled: [...first.filled, ...second.filled] };

      if (!report.filled.some((f) => f.endsWith('your tailored resume'))) {
        manual('I could not attach the resume');
      } else if (report.blocked.length) {
        manual(`Only you can fill in: ${report.blocked.slice(0, 3).join('; ')}`);
      } else if (report.unknown.length) {
        for (const q of report.unknown) {
          const id = store.ask(row.key, q.label, q.options, q.reusable && q.kind !== 'checkboxes');
          if (id !== undefined) store.asked(id, await bot.ask(row, id, q));
        }
        store.update(row.key, 'waiting');
        out.waiting++;
      } else if (await humanCheck(page)) {
        manual('The site asks you to prove you are human');
      } else if (report.consents.length && auto.mode === 'on' && !yes) {
        manual(`You must agree to: ${report.consents[0]}`);
      } else if (auto.mode === 'ask' && !yes) {
        await bot.showForm(row, cfg.settings, await page.screenshot({ fullPage: true, type: 'jpeg', quality: 60 }), report);
        store.update(row.key, 'sent');
        out.shown++;
      } else {
        const result = await submitForm(page);
        if (result.ok) {
          store.set(`applied:${today()}`, String(appliedToday(store) + 1));
          store.update(row.key, 'applied');
          out.applied++;
          await bot.applied(row);
        } else if (result.pressed) {
          // It may have gone through, so it is never tried again.
          store.update(row.key, 'check');
          await bot.checkIt(row, result.why);
        } else manual(result.why);
      }
    } catch (e) {
      // A bad connection is common, so try once more on the next run before handing it over.
      const tries = Number(store.get(`tries:${row.key}`) ?? 0) + 1;
      store.set(`tries:${row.key}`, String(tries));
      if (tries >= 2) manual(`The form did not load properly (${(e as Error).message.split('\n')[0]!.slice(0, 80)})`);
    } finally {
      await page.close();
    }
  }
  return out;
}
