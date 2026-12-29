/** Applies on company forms. Every guardrail must pass, and one failure hands the job to you. */
import { existsSync } from 'node:fs';
import type { Browser } from 'playwright';
import { isPersonal, loadAnswers, Memory, normalise, type Context } from './answers.ts';
import { draftAnswer, sameQuestion } from './assist.ts';
import type { Config } from './config.ts';
import { emptyReport, fillPage } from './form.ts';
import type { AskJson } from './gemini.ts';
import type { Row, Store } from './store.ts';
import { canAutoApply, humanCheck, openForm, refuseCookies, submitForm, turnedAway } from './submit.ts';
import type { Telegram } from './telegram.ts';
import { companyKey } from './text.ts';
import type { Settings } from './types.ts';

const HOLD = /fully remote|office or hybrid|Not clear if|location restriction|Asks for \d|Always-open/;
const today = () => new Date().toISOString().slice(0, 10);
export const appliedToday = (store: Store) => Number(store.get(`applied:${today()}`) ?? 0);

/** Why this form must not even be opened, or undefined when it may be. Your tap does not change these. */
export function holdReason(row: Row, s: Settings, store: Store, now = Date.now()): string | undefined {
  if (s.auto.mode === 'off') return 'Automatic applying is off';
  if (!canAutoApply(row.job)) return `${row.job.site ?? row.job.source} has no form I can fill in`;
  if (!row.verdict.ok) return row.verdict.reasons[0] ?? 'Failed a hard rule';
  if (s.auto.agencies.some((a) => companyKey(a) === companyKey(row.job.company))) return undefined;
  const recent = (['applied', 'check', 'interview', 'declined', 'noreply'] as const)
    .flatMap((st) => store.list(st))
    .find((r) => r.key !== row.key && companyKey(r.job.company) === companyKey(row.job.company) && now - Date.parse(r.changedAt ?? '') < s.auto.companyGapDays * 86_400_000);
  return recent && `You applied to ${row.job.company} recently`;
}

/** Why a person should look before this is sent. The form is still filled in, and shown to you. */
export function doubt(row: Row, s: Settings): string | undefined {
  if (row.score < s.auto.minScore) return `The score is ${row.score}, under ${s.auto.minScore}`;
  if (row.verdict.ai && row.verdict.ai.verdict !== 'good') return `AI check: ${row.verdict.ai.reason}`;
  return row.verdict.flags.find((f) => HOLD.test(f));
}

/** Forms opened for new matches in one search. The rest come in the next one. */
const MOST_FORMS = 12;

export interface AutoResult { applied: number; waiting: number; shown: number; manual: { row: Row; why: string; /** You have the message already. */ told?: boolean }[] }

/** Three stops in a row by the same kind of site, and its jobs come straight to you for two weeks. */
const siteOf = (row: Row) => row.job.form ?? new URL(row.job.applyUrl).hostname;
const STOPS = 3;
const REST_DAYS = 14;
function refuses(store: Store, row: Row, now = Date.now()): boolean {
  const s = JSON.parse(store.get(`away:${siteOf(row)}`) ?? '{"n":0,"at":0}') as { n: number; at: number };
  return s.n >= STOPS && now - s.at < REST_DAYS * 86_400_000;
}
function stopped(store: Store, row: Row, again: boolean): void {
  const n = again ? (JSON.parse(store.get(`away:${siteOf(row)}`) ?? '{"n":0}') as { n: number }).n + 1 : 0;
  store.set(`away:${siteOf(row)}`, JSON.stringify({ n, at: Date.now() }));
}

/** A site that lately asked for a person after Submit gets no Submit button from you. You get the answers to copy instead. */
const PERSON_DAYS = 3;
const wantsPerson = (store: Store, row: Row, now = Date.now()) => now - Number(store.get(`person:${siteOf(row)}`) ?? 0) < PERSON_DAYS * 86_400_000;

/** `quick` handles only what you just answered or approved, not new matches. */
export async function autoApply(cfg: Config, dir: string, store: Store, bot: Telegram, browser: Browser, quick = false, ask?: AskJson, between?: () => Promise<unknown>): Promise<AutoResult> {
  const out: AutoResult = { applied: 0, waiting: 0, shown: 0, manual: [] };
  const { auto } = cfg.settings;
  const answers = loadAnswers(dir);
  let memory = new Memory(dir);

  const mine = (s: 'approved' | 'wanted') => store.list(s).filter((r) => canAutoApply(r.job));
  const queue = [
    ...mine('approved').map((row) => ({ row, yes: true })),
    ...[...mine('wanted'), ...store.list('waiting').filter((r) => !store.hasOpenQuestion(r.key)), ...(quick ? [] : store.list('ready'))].map((row) => ({ row, yes: false })),
  ];

  let opened = 0;
  for (const { row, yes } of queue) {
    if (opened && between) {
      await between().catch((e: Error) => console.error(e.message)); // your taps are not left waiting for the whole search
      memory = new Memory(dir);
    }
    if (store.find(row.key)?.status !== row.status) continue; // you just changed it
    const manual = (why: string) => {
      console.log(`  For you: ${row.job.title} | ${row.job.company}: ${why}`);
      out.manual.push({ row, why });
    };
    const hold = holdReason(row, cfg.settings, store);
    if (hold) {
      manual(hold);
      continue;
    }
    if (!row.resume || !existsSync(row.resume)) {
      manual('The resume file is missing');
      continue;
    }
    if (!yes && refuses(store, row)) {
      manual(`${siteOf(row)} does not let my server in, so I made only the resume`);
      continue;
    }
    if (row.status === 'ready' && opened >= MOST_FORMS) continue; // stays in the queue for the next search
    opened++;
    // A job you asked for by tapping is always shown to you first, whatever the mode.
    if (row.status === 'wanted') store.set(`show:${row.key}`, '1');
    const look = doubt(row, cfg.settings);
    const alone = () => auto.mode === 'on' && !look && !store.get(`show:${row.key}`) && appliedToday(store) < auto.dailyMax;

    const c: Context = {
      profile: cfg.profile, answers, job: row.job,
      learned: { ...memory.saved, ...Object.fromEntries(store.answersFor(row.key).map((a) => [normalise(a.label), a.answer])) },
      agree: yes || (alone() && auto.agreeToPrivacyNotice && 'notices'),
    };

    /** One try on a fresh page. Returns true if nothing was sent and it is worth another try. */
    const attempt = async (last: boolean): Promise<boolean> => {
      let submitting = false;
      const page = await browser.newPage({ viewport: { width: 1100, height: 1000 } });
      const picture = () => page.screenshot({ fullPage: true, type: 'jpeg', quality: 60, timeout: 15_000 });
      try {
        // Pictures and fonts are not needed, and skipping them saves a lot of memory.
        await page.route(/\.(png|jpe?g|gif|webp|avif|svg|mp4|webm|woff2?|ttf)(\?|$)/i, (r) => r.abort());
        if (!(await openForm(page, row.job))) {
          manual('The form moved to another site');
          return false;
        }
        if (await turnedAway(page)) {
          stopped(store, row, true);
          manual('The site does not let my server in');
          return false;
        }
        const ready = page.frames().map((f) => f.locator('input[type=file]').first().waitFor({ state: 'attached', timeout: 20_000 }));
        await Promise.any(ready);
        await page.waitForTimeout(1500);
        await refuseCookies(page);
        const nobody = async () => undefined;
        const first = await fillPage(page, c, row.resume!, nobody);
        for (const q of ask ? first.unknown : []) {
          if (!q.reusable || q.kind === 'checkbox' || isPersonal(q.label)) continue;
          const known = await sameQuestion(q.label, memory.saved, ask!).catch(() => undefined);
          if (known === undefined || (q.options && !known.split('\n').every((v) => q.options!.includes(v)))) continue;
          c.learned[normalise(q.label)] = known;
          memory.add(q.label, known);
        }
        await page.waitForTimeout(1500);
        // Some questions appear only after others are answered, so look twice.
        const second = await fillPage(page, c, row.resume!, nobody);
        const report = { ...emptyReport(), ...second, filled: [...first.filled, ...second.filled], answers: [...first.answers, ...second.answers] };
        const sheet = async () => {
          if (!wantsPerson(store, row)) store.set(`person:${siteOf(row)}`, String(Date.now())); // not renewed, so it is tried again later
          await bot.sendSheet(row, cfg.settings, report);
          store.update(row.key, 'sent');
          out.manual.push({ row, why: '', told: true });
          console.log(`  Answers to copy sent to you: ${row.job.title} | ${row.job.company}`);
        };

        if (!report.filled.some((f) => f.endsWith('your tailored resume'))) {
          manual('I could not attach the resume');
        } else if (report.blocked.length) {
          manual(`Only you can fill in: ${report.blocked.slice(0, 3).join('; ')}`);
        } else if (report.unknown.length) {
          for (const q of report.unknown) {
            const id = store.ask(row.key, q.label, q.options, q.reusable, q.kind === 'checkboxes', q.why);
            if (id === undefined) continue;
            const draft = ask && q.kind === 'textarea' ? await draftAnswer(q.label, row.job, cfg.profile, ask).catch(() => undefined) : undefined;
            if (draft) store.set(`draft:${id}`, draft);
          }
          store.update(row.key, 'waiting');
          out.waiting++;
          console.log(`  Asking you ${report.unknown.length} questions: ${row.job.title} | ${row.job.company}`);
          await bot.askNext(store, memory);
        } else if (wantsPerson(store, row) || (await humanCheck(page))) {
          await sheet();
        } else if (!yes && (!alone() || report.consents.length)) {
          await bot.showForm(row, cfg.settings, await picture(), report, look);
          console.log(`  Form shown to you: ${row.job.title} | ${row.job.company}`);
          store.update(row.key, 'sent');
          out.shown++;
        } else {
          // Marked first, so a crash in the middle can never lead to a second application.
          store.update(row.key, 'check');
          submitting = true;
          const result = await submitForm(page);
          if (result.ok) {
            stopped(store, row, false);
            store.set(`applied:${today()}`, String(appliedToday(store) + 1));
            store.update(row.key, 'applied');
            out.applied++;
            await bot.applied(row, cfg.settings);
            return false;
          }
          console.warn(`Not submitted: ${row.job.title} | ${row.job.company}: ${result.why}`);
          if (result.maybeSent) await bot.checkIt(row, result.why, await picture().catch(() => undefined));
          else if (result.human) await sheet();
          else if (result.retry && !last) return true;
          else manual(`${result.why}. Nothing was sent`);
        }
        return false;
      } catch (e) {
        const why = (e as Error).message.split('\n')[0]!.slice(0, 100);
        console.warn(`Problem with ${row.job.title} | ${row.job.company}: ${why}`);
        if (submitting) {
          await bot.checkIt(row, 'Something broke after I started to submit').catch(() => {});
          return false;
        }
        if (!last && browser.isConnected()) return true;
        // A bad connection is common, so try once more on the next run before handing it over.
        const tries = Number(store.get(`tries:${row.key}`) ?? 0) + 1;
        store.set(`tries:${row.key}`, String(tries));
        if (tries >= 2) manual(`The form did not load properly (${why})`);
        return false;
      } finally {
        await page.close().catch(() => {});
      }
    };

    if (!browser.isConnected()) break; // it crashed, so the rest wait for the next run
    if ((await attempt(false)) && browser.isConnected()) await attempt(true);
  }
  return out;
}
