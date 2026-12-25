import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { companyKey } from './text.ts';
import type { Job, Score, Verdict } from './types.ts';

export type Status = 'rejected' | 'matched' | 'ready' | 'sent' | 'approved' | 'skipped' | 'applied';

export interface Row {
  key: string;
  status: Status;
  score: number;
  job: Job;
  verdict: Verdict;
  fit: Score;
  resume: string | null;
}

/** The same role is often on two boards, so jobs are identified by company and title. */
export function jobKey(job: Job): string {
  const title = job.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return createHash('sha256').update(`${companyKey(job.company)}|${title}`).digest('hex').slice(0, 16);
}

export class Store {
  #db: DatabaseSync;

  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS jobs (
        key TEXT PRIMARY KEY, status TEXT NOT NULL, score INTEGER NOT NULL, job TEXT NOT NULL,
        verdict TEXT NOT NULL, fit TEXT NOT NULL, resume TEXT, seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) STRICT;
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL) STRICT;
    `);
  }

  has(job: Job): boolean {
    return !!this.#db.prepare('SELECT 1 FROM jobs WHERE key = ?').get(jobKey(job));
  }

  add(job: Job, verdict: Verdict, fit: Score, status: Status): void {
    this.#db
      .prepare('INSERT OR IGNORE INTO jobs (key, status, score, job, verdict, fit) VALUES (?, ?, ?, ?, ?, ?)')
      .run(jobKey(job), status, fit.total, JSON.stringify(job), JSON.stringify(verdict), JSON.stringify(fit));
  }

  update(key: string, status: Status, resume?: string): boolean {
    const r = this.#db.prepare('UPDATE jobs SET status = ?, resume = COALESCE(?, resume) WHERE key = ?').run(status, resume ?? null, key);
    return Number(r.changes) > 0;
  }

  list(status: Status, limit = 1000): Row[] {
    const rows = this.#db.prepare('SELECT * FROM jobs WHERE status = ? ORDER BY score DESC, seen_at LIMIT ?').all(status, limit);
    return rows.map((r) => ({
      key: String(r.key), status: r.status as Status, score: Number(r.score), resume: r.resume as string | null,
      job: JSON.parse(String(r.job)), verdict: JSON.parse(String(r.verdict)), fit: JSON.parse(String(r.fit)),
    }));
  }

  get(k: string): string | undefined {
    return this.#db.prepare('SELECT v FROM kv WHERE k = ?').get(k)?.v as string | undefined;
  }

  set(k: string, v: string): void {
    this.#db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v').run(k, v);
  }

  close(): void {
    this.#db.close();
  }
}
