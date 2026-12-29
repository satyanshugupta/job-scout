import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadAnswers, yearsBetween } from './answers.ts';
import { Skills, withSkills } from './skills.ts';
import { TECH_NAMES } from './tech.ts';
import type { AutoSettings, Profile, Settings } from './types.ts';

const NEVER = ['\\bintern', 'trainee', 'fresher', '\\bjunior\\b', '\\btrainer\\b', '\\bmanager\\b', '\\bdirector\\b', '\\bhead of\\b', '\\bvp\\b', '\\bprincipal\\b', '\\bstaff\\b', '\\bsales\\b', 'recruiter'];
const AUTO: AutoSettings = { mode: 'ask', minScore: 75, dailyMax: 5, companyGapDays: 60, agencies: ['Jobgether'], agreeToPrivacyNotice: false };
const SCHEDULE = { times: ['09:10', '14:10', '20:10'], timeZone: 'Asia/Kolkata' };

function read<T>(dir: string, file: string): T {
  const path = join(dir, file);
  if (!existsSync(path)) throw new Error(`Missing ${path}. Copy examples/private to private and fill it in.`);
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch (e) {
    throw new Error(`${path} is not valid JSON: ${(e as Error).message}`);
  }
}

/** What you chose on Telegram replaces the file. "By myself" includes the plain notices, as the message says. */
export function withMode(cfg: Config, chosen: string | undefined): Config {
  if (chosen !== 'on' && chosen !== 'ask') return cfg;
  const auto = { ...cfg.settings.auto, mode: chosen, agreeToPrivacyNotice: chosen === 'on' || cfg.settings.auto.agreeToPrivacyNotice } as AutoSettings;
  return { ...cfg, settings: { ...cfg.settings, auto } };
}

export interface Config { profile: Profile; settings: Settings }

/** Total years are worked out on the day, so the resume and the filters never go out of date. */
export function loadConfig(dir: string, now = new Date()): Config {
  const years = existsSync(join(dir, 'answers.json')) ? Math.floor(yearsBetween(loadAnswers(dir, now).experienceSince, now)) : undefined;
  const profile = withSkills(read<Profile>(dir, 'profile.json'), new Skills(dir).told);
  if (profile.summary.base.includes('{years}')) {
    if (years === undefined) throw new Error('profile.json uses {years}, so answers.json is needed too');
    profile.summary.base = profile.summary.base.replaceAll('{years}', String(years));
  }
  const saved = read<Settings>(dir, 'settings.json');
  const settings: Settings = {
    ...saved, manualPerRun: saved.manualPerRun ?? 6,
    // Files made before 0.7 have a limit that was too small for all job sites.
    maxAiCallsPerDay: saved.manualPerRun === undefined ? Math.max(saved.maxAiCallsPerDay, 40) : saved.maxAiCallsPerDay,
    titleNever: saved.titleNever ?? NEVER, auto: { ...AUTO, ...saved.auto }, schedule: { ...SCHEDULE, ...saved.schedule }, myYears: years ?? saved.myYears,
  };
  if (!['off', 'ask', 'on'].includes(settings.auto.mode)) throw new Error('settings.json: auto.mode must be "off", "ask" or "on"');
  for (const p of [...settings.titleInclude, ...settings.titleExclude, ...settings.titleNever]) new RegExp(p); // fail early on a typo
  return { profile, settings };
}

/** Tags the matcher does not know. They are harmless but never match anything. */
export function unknownTags(profile: Profile): string[] {
  const known = new Set(TECH_NAMES);
  const used = profile.projects.flatMap((p) => p.bullets.flatMap((b) => b.tags)).concat(profile.summary.focus.flatMap((f) => f.tags));
  return [...new Set(used.filter((t) => !known.has(t)))];
}
