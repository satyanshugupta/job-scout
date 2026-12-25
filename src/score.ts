import { yearsRequired } from './filter.ts';
import { toLpa } from './salary.ts';
import { findTech } from './tech.ts';
import type { Job, Profile, Score, Settings, SkillLevel } from './types.ts';

/** Learning-only skills never count as a match. */
const LEVEL_WEIGHT: Record<SkillLevel, number> = { professional: 1, exposure: 0.6, learning: 0 };
const CORE = ['JavaScript', 'TypeScript', 'React', 'Next.js', 'Node.js', 'NestJS', 'Express.js', 'Vue.js'];

/** 0-100: 55 stack coverage, 20 JavaScript focus, 10 title, 10 experience, 5 known salary. */
export function scoreJob(job: Job, profile: Profile, s: Settings): Score {
  const inTitle = findTech(job.title);
  const wanted = new Set([...inTitle, ...findTech(job.description)]);
  const level = new Map(profile.skills.map((k) => [k.name, k.level]));

  let have = 0;
  let all = 0;
  const matched: string[] = [];
  const missing: string[] = [];
  for (const tech of wanted) {
    const importance = inTitle.has(tech) ? 3 : 1;
    const l = level.get(tech);
    const weight = l ? LEVEL_WEIGHT[l] : 0;
    all += importance;
    have += importance * weight;
    (weight > 0 ? matched : missing).push(tech);
  }

  const core = CORE.filter((c) => wanted.has(c) && matched.includes(c)).length;
  const years = yearsRequired(job.description);
  const total =
    (all ? (have / all) * 55 : 0) +
    Math.min(core / 3, 1) * 20 +
    (/full[\s-]?stack/i.test(job.title) ? 10 : 6) +
    (years === undefined ? 7 : years <= s.myYears ? 10 : 3) +
    (toLpa(job.salary, s.fxToInr) ? 5 : 0);
  return { total: Math.round(total), matched, missing, coverage: all ? Math.round((have / all) * 100) / 100 : 0 };
}

/** Strong enough on technology alone to look past an unusual job title. */
export function fitsStack(fit: Score): boolean {
  return fit.coverage >= 0.75 && fit.matched.length >= 4 && fit.matched.filter((t) => CORE.includes(t)).length >= 2;
}
