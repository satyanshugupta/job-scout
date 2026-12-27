/** The always-on version: answers your taps straight away and looks for jobs at set times. */
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Store } from './store.ts';

/** The latest scheduled time that has passed, such as "2026-12-26 09:10". */
export function currentSlot(times: string[], timeZone: string, now = new Date()): string {
  const part = (d: Date) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  };
  const { day, time } = part(now);
  const sorted = [...times].sort();
  const passed = sorted.filter((t) => t <= time).at(-1);
  return passed ? `${day} ${passed}` : `${part(new Date(now.getTime() - 86_400_000)).day} ${sorted.at(-1)}`;
}

/** Deletes resume folders, named by date, that are older than `days`. */
export function removeOld(dir: string, days: number, now = new Date()): void {
  if (!existsSync(dir)) return;
  const oldest = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  for (const f of readdirSync(dir)) if (/^\d{4}-\d{2}-\d{2}$/.test(f) && f < oldest) rmSync(join(dir, f), { recursive: true });
}

export interface Serving {
  store: Store;
  times: string[];
  timeZone: string;
  /** Waits up to a minute for taps and replies. Returns how many arrived. */
  listen: () => Promise<number>;
  /** Acts on what you just approved or answered. */
  act: () => Promise<void>;
  /** A full search. */
  run: () => Promise<void>;
  report: (text: string) => Promise<unknown>;
  sleep: (ms: number) => Promise<void>;
  stopped: () => boolean;
  now?: () => Date;
}

const TRIES = 3;
const RETRY_MINUTES = 10;

export async function serve(s: Serving): Promise<void> {
  const now = () => s.now?.() ?? new Date();
  const act = async () => {
    try {
      await s.act();
    } catch (e) {
      console.error(`Applying failed: ${(e as Error).message}`);
      if (!s.stopped()) await s.report(`⚠️ Applying failed: ${(e as Error).message.slice(0, 200)}`).catch(() => {});
    }
  };
  /** A failed search is tried again soon, not hours later, and you hear about it only if every try fails. */
  const search = async (slot: string) => {
    const tries = Number(s.store.get('search_tries') ?? 0) + 1;
    s.store.set('last_slot', slot); // before the work, so a crash cannot cause an endless loop
    s.store.set('run_now', '');
    s.store.set('search_tries', String(tries));
    s.store.set('retry_at', tries < TRIES ? String(now().getTime() + RETRY_MINUTES * 60_000) : '');
    try {
      await s.run();
      s.store.set('retry_at', '');
      s.store.set('search_tries', '0');
      s.store.set('last_done', slot);
    } catch (e) {
      const why = (e as Error).message;
      console.error(`The job search failed (try ${tries} of ${TRIES}): ${why}`);
      if (tries < TRIES) return;
      s.store.set('search_tries', '0');
      if (!s.stopped()) await s.report(`⚠️ The job search failed ${TRIES} times: ${why.slice(0, 200)}. I will try again at the next search time, or send /search.`).catch(() => {});
    }
  };

  // A search that a restart or an older version cut short is made up for.
  if (s.store.get('last_slot') && s.store.get('last_done') !== s.store.get('last_slot') && !Number(s.store.get('search_tries') ?? 0)) s.store.set('run_now', '1');
  while (!s.stopped()) {
    const slot = currentSlot(s.times, s.timeZone, now());
    const due = s.store.get('last_slot') !== slot;
    const retry = Number(s.store.get('retry_at') || Infinity) <= now().getTime();
    if (due || s.store.get('run_now')) s.store.set('search_tries', '0');
    if (due || retry || s.store.get('run_now')) {
      await search(slot);
      await act(); // whatever you tapped or answered during the search
    }
    if (s.stopped()) break;
    try {
      if ((await s.listen()) > 0) await act();
    } catch (e) {
      // 409 means another copy is reading the same bot, usually on your laptop.
      console.error((e as Error).message);
      await s.sleep(/conflict/i.test((e as Error).message) ? 60_000 : 15_000);
    }
  }
}
