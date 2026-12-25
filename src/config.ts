import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TECH_NAMES } from './tech.ts';
import type { Profile, Settings } from './types.ts';

function read<T>(dir: string, file: string): T {
  const path = join(dir, file);
  if (!existsSync(path)) throw new Error(`Missing ${path}. Copy examples/private to private and fill it in.`);
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch (e) {
    throw new Error(`${path} is not valid JSON: ${(e as Error).message}`);
  }
}

export interface Config { profile: Profile; settings: Settings }

export function loadConfig(dir: string): Config {
  const profile = read<Profile>(dir, 'profile.json');
  const settings = read<Settings>(dir, 'settings.json');
  for (const p of [...settings.titleInclude, ...settings.titleExclude]) new RegExp(p); // fail early on a typo
  return { profile, settings };
}

/** Tags the matcher does not know. They are harmless but never match anything. */
export function unknownTags(profile: Profile): string[] {
  const known = new Set(TECH_NAMES);
  const used = profile.projects.flatMap((p) => p.bullets.flatMap((b) => b.tags)).concat(profile.summary.focus.flatMap((f) => f.tags));
  return [...new Set(used.filter((t) => !known.has(t)))];
}
