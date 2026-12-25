/** Skills you added by tapping in Telegram. They count from the next message on. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SkillTime } from './answers.ts';
import type { Row, Store } from './store.ts';
import { findTech, groupOf } from './tech.ts';
import type { Profile, SkillLevel } from './types.ts';

/** 'none' means you said you do not have it, so it is never asked again. */
export interface Told { level: SkillLevel | 'none'; time: SkillTime }

export class Skills {
  readonly told: Record<string, Told>;
  #path: string;
  constructor(dir: string) {
    this.#path = join(dir, 'skills.json');
    this.told = existsSync(this.#path) ? (JSON.parse(readFileSync(this.#path, 'utf8')) as Record<string, Told>) : {};
  }

  /** `months` is 0 for "never used it", or undefined for "only learning it". */
  add(name: string, months: number | undefined, stillUsing: boolean, now = new Date()): Told {
    let told: Told;
    if (!months) told = { level: months === 0 ? 'none' : 'learning', time: { months: 0 } };
    else {
      const start = new Date(Date.UTC(now.getFullYear(), now.getMonth() - months, 1));
      // Under a year is shown as exposure: on a resume only when the ad asks for it.
      told = { level: months >= 12 ? 'professional' : 'exposure', time: stillUsing ? { since: start.toISOString().slice(0, 7) } : { months } };
    }
    this.told[name] = told;
    writeFileSync(this.#path, `${JSON.stringify(this.told, null, 2)}\n`, { mode: 0o600 });
    return told;
  }
}

export function withSkills(profile: Profile, told: Record<string, Told>): Profile {
  const names = Object.keys(told).filter((n) => told[n]!.level !== 'none');
  const added = names.map((name) => ({
    name, level: told[name]!.level as SkillLevel, group: profile.skills.find((s) => s.name === name)?.group ?? groupOf(name),
  }));
  return {
    ...profile,
    skills: [...profile.skills.filter((s) => !told[s.name]), ...added],
    // What you say now replaces an older "never claim".
    neverClaim: profile.neverClaim.filter((p) => !names.some((n) => findTech(p).has(n))),
  };
}

/**
 * Missing skills worth asking about. `answered` holds what you told it before, including "never used".
 * A skill that is only on the "never claim" list is still asked about, because you may have forgotten it.
 */
export function askable(missing: string[], profile: Profile, answered: Set<string>): string[] {
  return missing.filter((m) => !answered.has(m) && !profile.skills.some((s) => findTech(s.name).has(m)));
}

export const onlyScore = (row: Row) => row.verdict.reasons.length > 0 && row.verdict.reasons.every((r) => /^Score \d/.test(r));

/** The skills that hold back the most jobs which are fine in every other way. */
export function gaps(store: Store, profile: Profile, answered: Set<string>, most = 6): { name: string; jobs: number }[] {
  const rows = [...(['matched', 'ready', 'sent', 'waiting', 'wanted'] as const).flatMap((s) => store.list(s)), ...store.list('rejected', 5000).filter(onlyScore)];
  const count = new Map<string, number>();
  for (const r of rows) for (const m of askable(r.fit.missing, profile, answered)) count.set(m, (count.get(m) ?? 0) + 1);
  return [...count].map(([name, jobs]) => ({ name, jobs })).filter((g) => g.jobs >= 3).sort((a, b) => b.jobs - a.jobs).slice(0, most);
}
