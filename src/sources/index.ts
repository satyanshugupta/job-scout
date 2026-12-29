import type { Job, Settings } from '../types.ts';
import { boardFetchers } from './boards.ts';
import { fetchFreehire } from './freehire.ts';
import { fetchHackerNews } from './hackernews.ts';
import { fetchHimalayas } from './himalayas.ts';
import { getJson, pause, type GetJson } from './http.ts';

export interface FetchResult {
  jobs: Job[];
  counts: Record<string, number>;
  errors: string[];
}

/** One broken board must not stop the others, so every failure is reported instead of thrown. */
export async function fetchAll(s: Settings, get: GetJson = getJson): Promise<FetchResult> {
  const result: FetchResult = { jobs: [], counts: {}, errors: [] };
  const collect = async (name: string, load: () => Promise<Job[]>) => {
    try {
      const jobs = await load();
      result.jobs.push(...jobs);
      result.counts[name] = jobs.length;
    } catch (e) {
      result.errors.push(`${name}: ${(e as Error).message}`);
    }
  };

  await collect('freehire', () => fetchFreehire(s, get));
  await collect('Hacker News', () => fetchHackerNews(s, get));
  await collect('Himalayas', () => fetchHimalayas(s, get));
  for (const kind of ['greenhouse', 'lever', 'ashby'] as const) {
    for (const board of s.boards[kind]) {
      await collect(`${kind}/${board}`, () => boardFetchers[kind](board, get));
      await pause(1000);
    }
  }
  return result;
}
