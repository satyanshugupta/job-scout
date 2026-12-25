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

export async function serve(s: Serving): Promise<void> {
  const attempt = async (what: string, job: () => Promise<void>) => {
    try {
      await job();
    } catch (e) {
      console.error(`${what} failed: ${(e as Error).message}`);
      if (!s.stopped()) await s.report(`⚠️ ${what} failed: ${(e as Error).message.slice(0, 200)}`).catch(() => {});
    }
  };
  while (!s.stopped()) {
    const slot = currentSlot(s.times, s.timeZone, s.now?.());
    if (s.store.get('last_slot') !== slot) {
      s.store.set('last_slot', slot); // before the work, so a crash cannot cause an endless loop
      await attempt('The job search', s.run);
    }
    try {
      if ((await s.listen()) > 0) await attempt('Applying', s.act);
    } catch (e) {
      // 409 means another copy is reading the same bot, usually on your laptop.
      console.error((e as Error).message);
      await s.sleep(/conflict/i.test((e as Error).message) ? 60_000 : 15_000);
    }
  }
}
