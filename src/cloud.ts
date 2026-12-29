/** Moves your private files to a server through one variable, and brings the bot up there. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Status, Store } from './store.ts';
import type { Job } from './types.ts';

const FILES = ['profile.json', 'settings.json', 'answers.json'];
const KEEP: Status[] = ['sent', 'waiting', 'wanted', 'approved', 'skipped', 'applied', 'check', 'interview', 'declined', 'noreply'];

interface Pack {
  files: Record<string, string>;
  learned?: string;
  /** Jobs you have already seen, so the server does not send them again. */
  seen: { company: string; title: string; status: Status; vote: number | null; matched: string[] }[];
}

/** Writes the variables to a file. They are secrets, so they are never printed. */
export function exportForCloud(dir: string, store: Store, env: NodeJS.ProcessEnv): string {
  for (const k of ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID']) if (!env[k]) throw new Error(`Add ${k} to .env first`);
  const read = (f: string) => readFileSync(join(dir, f), 'utf8');
  const pack: Pack = {
    files: Object.fromEntries(FILES.map((f) => [f, read(f)])),
    learned: existsSync(join(dir, 'learned.json')) ? read('learned.json') : undefined,
    seen: KEEP.flatMap((s) => store.list(s)).map((r) => ({ company: r.job.company, title: r.job.title, status: r.status, vote: r.vote, matched: r.fit.matched })),
  };
  const lines = ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'GEMINI_API_KEY', 'GEMINI_MODEL', 'GMAIL_SCRIPT_URL', 'GMAIL_SCRIPT_KEY', 'HUNTER_API_KEY'].filter((k) => env[k]).map((k) => `${k}=${env[k]}`);
  lines.push(`JOB_SCOUT_FILES=${gzipSync(JSON.stringify(pack), { level: 9 }).toString('base64')}`);
  const path = join(dir, 'railway-variables.txt');
  writeFileSync(path, `${lines.join('\n')}\n`, { mode: 0o600 });
  return path;
}

/** On the server: your three files always follow the variable, while everything learned there is kept. */
export function importFiles(dir: string, packed: string): Pack {
  const pack = JSON.parse(gunzipSync(Buffer.from(packed, 'base64')).toString('utf8')) as Pack;
  mkdirSync(dir, { recursive: true });
  for (const f of FILES) if (pack.files[f]) writeFileSync(join(dir, f), pack.files[f], { mode: 0o600 });
  if (pack.learned && !existsSync(join(dir, 'learned.json'))) writeFileSync(join(dir, 'learned.json'), pack.learned, { mode: 0o600 });
  return pack;
}

export function importSeen(store: Store, pack: Pack): void {
  if (store.get('seen_imported')) return;
  for (const s of pack.seen) {
    const job: Job = { id: 'imported', source: 'laptop', company: s.company, title: s.title, url: '', applyUrl: '', description: '', locations: [], workplace: 'remote' };
    if (store.has(job)) continue;
    store.add(job, { ok: true, reasons: [], flags: [] }, { total: 0, matched: s.matched, missing: [], coverage: 0 }, s.status);
    if (s.vote) store.voteFor(job, s.vote > 0 ? 1 : -1);
  }
  store.set('seen_imported', '1');
}
