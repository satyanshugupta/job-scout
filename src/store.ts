import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { companyKey } from './text.ts';
import type { Job, Score, Verdict } from './types.ts';

export type Status =
  /** wanted: you like it, so prepare the form. approved: you saw the filled form and said submit. */
  | 'rejected' | 'matched' | 'ready' | 'sent' | 'waiting' | 'wanted' | 'approved' | 'skipped'
  | 'applied' | 'check' | 'interview' | 'declined' | 'noreply';

export interface Question {
  id: number;
  jobKey: string;
  label: string;
  options: string[] | null;
  /** Safe to use again for other jobs. */
  reusable: boolean;
  answer: string | null;
  /** The Telegram message that asked it, or null while it waits its turn. */
  message: number | null;
  /** Several choices may be right. */
  many: boolean;
  /** What you should know before you answer. */
  why: string;
}

export interface Row {
  key: string;
  status: Status;
  score: number;
  job: Job;
  verdict: Verdict;
  fit: Score;
  resume: string | null;
  /** 1 for ✅, -1 for ❌ */
  vote: number | null;
  changedAt: string | null;
}

/** The same role is often on two boards, so jobs are identified by company and title. */
export function jobKey(job: Job): string {
  const title = job.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return createHash('sha256').update(`${companyKey(job.company)}|${title}`).digest('hex').slice(0, 16);
}

const toQuestion = (r: Record<string, unknown>): Question => ({
  id: Number(r.id), jobKey: String(r.job_key), label: String(r.label), reusable: r.reusable === 1, many: r.many === 1, why: String(r.why ?? ''),
  options: r.options ? (JSON.parse(String(r.options)) as string[]) : null, answer: r.answer as string | null, message: r.message as number | null,
});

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
      CREATE TABLE IF NOT EXISTS questions (
        id INTEGER PRIMARY KEY, job_key TEXT NOT NULL, label TEXT NOT NULL, options TEXT, reusable INTEGER NOT NULL,
        answer TEXT, message INTEGER
      ) STRICT;
    `);
    // Databases made by version 0.1 lack these columns.
    const have = new Set(this.#db.prepare('PRAGMA table_info(jobs)').all().map((c) => c.name));
    if (!have.has('vote')) this.#db.exec('ALTER TABLE jobs ADD COLUMN vote INTEGER');
    if (!have.has('changed_at')) this.#db.exec('ALTER TABLE jobs ADD COLUMN changed_at TEXT');
    const asks = new Set(this.#db.prepare('PRAGMA table_info(questions)').all().map((c) => c.name));
    if (!asks.has('many')) this.#db.exec("ALTER TABLE questions ADD COLUMN many INTEGER NOT NULL DEFAULT 0; ALTER TABLE questions ADD COLUMN why TEXT NOT NULL DEFAULT ''; ALTER TABLE questions ADD COLUMN turn INTEGER NOT NULL DEFAULT 0");
    // Before 0.5 a tap on "Good match" also meant "submit it". Those forms are shown to you first now.
    if (!this.get('wanted_split')) {
      this.#db.exec("UPDATE jobs SET status = 'wanted' WHERE status = 'approved'");
      this.set('wanted_split', '1');
    }
  }

  has(job: Job): boolean {
    return !!this.#db.prepare('SELECT 1 FROM jobs WHERE key = ?').get(jobKey(job));
  }

  add(job: Job, verdict: Verdict, fit: Score, status: Status): void {
    // The text of a dropped job is never needed again, and it is most of the size.
    if (status === 'rejected') job = { ...job, description: '' };
    this.#db
      .prepare('INSERT OR IGNORE INTO jobs (key, status, score, job, verdict, fit) VALUES (?, ?, ?, ?, ?, ?)')
      .run(jobKey(job), status, fit.total, JSON.stringify(job), JSON.stringify(verdict), JSON.stringify(fit));
  }

  update(key: string, status: Status, resume?: string): boolean {
    if (status === 'applied' && !this.get(`applied:${key}`)) this.set(`applied:${key}`, new Date().toISOString()); // the first time counts
    const r = this.#db.prepare('UPDATE jobs SET status = ?, resume = COALESCE(?, resume), changed_at = ? WHERE key = ?').run(status, resume ?? null, new Date().toISOString(), key);
    return Number(r.changes) > 0;
  }

  vote(key: string, vote: 1 | -1): void {
    this.#db.prepare('UPDATE jobs SET vote = ? WHERE key = ?').run(vote, key);
  }

  voteFor(job: Job, vote: 1 | -1): void {
    this.vote(jobKey(job), vote);
  }

  /** Treats a job as new again. */
  forget(key: string): void {
    this.#db.prepare('DELETE FROM jobs WHERE key = ?').run(key);
  }

  save(key: string, change: { job?: Job; verdict?: Verdict; fit?: Score }): void {
    if (change.job) this.#db.prepare('UPDATE jobs SET job = ? WHERE key = ?').run(JSON.stringify(change.job), key);
    if (change.verdict) this.#db.prepare('UPDATE jobs SET verdict = ? WHERE key = ?').run(JSON.stringify(change.verdict), key);
    if (change.fit) this.#db.prepare('UPDATE jobs SET fit = ?, score = ? WHERE key = ?').run(JSON.stringify(change.fit), change.fit.total, key);
  }

  list(status: Status, limit = 1000): Row[] {
    return this.#rows(this.#db.prepare('SELECT * FROM jobs WHERE status = ? ORDER BY score DESC, seen_at LIMIT ?').all(status, limit));
  }

  find(key: string): Row | undefined {
    return this.#rows(this.#db.prepare('SELECT * FROM jobs WHERE key = ?').all(key))[0];
  }

  /** Every job you or an employer reacted to. */
  examples(): Row[] {
    return this.#rows(this.#db.prepare("SELECT * FROM jobs WHERE vote IS NOT NULL OR status IN ('interview', 'declined', 'noreply')").all());
  }

  #rows(rows: Record<string, unknown>[]): Row[] {
    return rows.map((r) => ({
      key: String(r.key), status: r.status as Status, score: Number(r.score), resume: r.resume as string | null,
      vote: r.vote as number | null, changedAt: r.changed_at as string | null,
      job: JSON.parse(String(r.job)), verdict: JSON.parse(String(r.verdict)), fit: JSON.parse(String(r.fit)),
    }));
  }

  get(k: string): string | undefined {
    return this.#db.prepare('SELECT v FROM kv WHERE k = ?').get(k)?.v as string | undefined;
  }

  set(k: string, v: string): void {
    this.#db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v').run(k, v);
  }

  values(prefix: string): string[] {
    return this.#db.prepare('SELECT v FROM kv WHERE substr(k, 1, ?) = ?').all(prefix.length, prefix).map((r) => String(r.v));
  }

  /** Returns the new question's ID, or undefined if the same question is already open. */
  ask(jobKey: string, label: string, options: string[] | undefined, reusable: boolean, many = false, why = ''): number | undefined {
    const open = this.#db.prepare('SELECT 1 FROM questions WHERE answer IS NULL AND label = ? AND job_key = ?').get(label, jobKey);
    if (open) return undefined;
    return Number(this.#db.prepare('INSERT INTO questions (job_key, label, options, reusable, many, why) VALUES (?, ?, ?, ?, ?, ?)')
      .run(jobKey, label, options ? JSON.stringify(options) : null, Number(reusable), Number(many), why).lastInsertRowid);
  }

  /** Unanswered questions for jobs that still wait for them, in the order to ask. */
  openQuestions(): Question[] {
    return this.#db.prepare("SELECT q.* FROM questions q JOIN jobs j ON j.key = q.job_key WHERE q.answer IS NULL AND j.status = 'waiting' ORDER BY q.turn, q.id").all().map(toQuestion);
  }

  /** Puts a question at the end of the line. */
  later(id: number): void {
    this.#db.prepare('UPDATE questions SET message = NULL, turn = (SELECT max(turn) FROM questions) + 1 WHERE id = ?').run(id);
  }

  /** Takes an answer back and asks again first. */
  reopen(id: number): void {
    this.#db.prepare('UPDATE questions SET answer = NULL, message = NULL, turn = (SELECT min(turn) FROM questions) - 1 WHERE id = ?').run(id);
  }

  /** How many questions this job has had, and how many are answered. */
  progress(jobKey: string): { all: number; done: number } {
    const r = this.#db.prepare('SELECT count(*) AS n, count(answer) AS done FROM questions WHERE job_key = ?').get(jobKey)!;
    return { all: Number(r.n), done: Number(r.done) };
  }

  asked(id: number, message: number): void {
    this.#db.prepare('UPDATE questions SET message = ? WHERE id = ?').run(message, id);
  }

  question(by: 'id' | 'message', value: number): Question | undefined {
    const r = this.#db.prepare(`SELECT * FROM questions WHERE ${by} = ?`).get(value);
    return r && toQuestion(r);
  }

  answer(id: number, answer: string): void {
    this.#db.prepare('UPDATE questions SET answer = ? WHERE id = ?').run(answer, id);
  }

  hasOpenQuestion(jobKey: string): boolean {
    return !!this.#db.prepare('SELECT 1 FROM questions WHERE job_key = ? AND answer IS NULL').get(jobKey);
  }

  /** Answers given for one job, by question. */
  answersFor(jobKey: string): { label: string; answer: string }[] {
    return this.#db.prepare('SELECT label, answer FROM questions WHERE job_key = ? AND answer IS NOT NULL').all(jobKey)
      .map((r) => ({ label: String(r.label), answer: String(r.answer) }));
  }

  close(): void {
    this.#db.close();
  }
}
