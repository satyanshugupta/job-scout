/**
 * Finds the company's own application form for a job seen on a job board.
 * It guesses the company's board name and accepts it only if the same job title is listed there.
 */
import { boardFetchers } from './sources/boards.ts';
import type { GetJson } from './sources/http.ts';
import type { Store } from './store.ts';
import { companyKey } from './text.ts';
import type { Job } from './types.ts';

const KINDS = ['greenhouse', 'lever', 'ashby'] as const;
type Kind = (typeof KINDS)[number];
const RECHECK_DAYS = 30;

const plain = (title: string) => title.toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

export function guesses(company: string): string[] {
  const words = companyKey(company).split(' ').filter(Boolean);
  return words.length ? [...new Set([words.join(''), words.join('-')])].filter((g) => g.length > 2) : [];
}

export async function findDirect(job: Job, store: Store, get: GetJson, now = Date.now()): Promise<Job | undefined> {
  const key = `board:${companyKey(job.company)}`;
  const saved = JSON.parse(store.get(key) ?? 'null') as { kind?: Kind; board?: string; at: number } | null;
  if (saved && !saved.kind && now - saved.at < RECHECK_DAYS * 86_400_000) return undefined;

  const tries: [Kind, string][] = saved?.kind && saved.board ? [[saved.kind, saved.board]] : guesses(job.company).flatMap((g) => KINDS.map((k): [Kind, string] => [k, g]));
  for (const [kind, board] of tries) {
    const jobs = await boardFetchers[kind](board, get).catch(() => []);
    const same = jobs.find((j) => plain(j.title) === plain(job.title));
    if (!same) continue;
    store.set(key, JSON.stringify({ kind, board, at: now }));
    return { ...job, applyUrl: same.applyUrl, description: job.description.length > same.description.length ? job.description : same.description };
  }
  if (!saved?.kind) store.set(key, JSON.stringify({ at: now }));
  return undefined;
}

/** Boards found this way, so later runs read all of their jobs too. */
export function learnedBoards(store: Store): Record<Kind, string[]> {
  const out: Record<Kind, string[]> = { greenhouse: [], lever: [], ashby: [] };
  for (const v of store.values('board:')) {
    const b = JSON.parse(v) as { kind?: Kind; board?: string };
    if (b.kind && b.board) out[b.kind].push(b.board);
  }
  return out;
}
