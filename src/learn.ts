/**
 * Learns which jobs are worth your time from what you tap and what employers answer.
 *
 * It counts, it does not guess: every trait of a job (a technology, a word in the title, the
 * source) gets the average result of the jobs that had it, pulled towards zero until there is
 * enough evidence. It can move a score by at most 15 points. It can never switch off a hard rule.
 */
import type { Row } from './store.ts';

const MIN_EXAMPLES = 10;
const MAX_SHIFT = 15;
const CAUTION = 4;
const STOP = new Set(['the', 'and', 'for', 'with', 'remote', 'india', 'full', 'time']);

/** An interview is the goal, so it counts for much more than a tap. A rejection says little about fit. */
function result(row: Row): number | undefined {
  const outcome = { interview: 4, declined: -0.5, noreply: -0.25 }[row.status as string];
  if (outcome === undefined && !row.vote) return undefined;
  return (outcome ?? 0) + (row.vote ?? 0);
}

export function traits(row: Pick<Row, 'job' | 'fit'>): string[] {
  const words = row.job.title.toLowerCase().match(/[a-z][a-z.+#]{2,}/g) ?? [];
  return [...new Set([
    ...row.fit.matched.map((t) => `uses ${t}`),
    ...row.fit.missing.map((t) => `wants ${t}`),
    ...words.filter((w) => !STOP.has(w)).map((w) => `title says "${w}"`),
    `from ${row.job.source}`,
    row.job.salary ? 'pay is listed' : 'pay is not listed',
  ])];
}

export interface Lesson { trait: string; effect: number; examples: number }

export interface Model {
  examples: number;
  lessons: Map<string, Lesson>;
}

export function learn(rows: Row[]): Model {
  const seen = rows.flatMap((row) => {
    const r = result(row);
    return r === undefined ? [] : [{ row, r }];
  });
  const lessons = new Map<string, Lesson>();
  const average = seen.reduce((sum, x) => sum + x.r, 0) / (seen.length || 1);
  const sums = new Map<string, { sum: number; n: number }>();
  for (const { row, r } of seen) {
    for (const t of traits(row)) {
      const s = sums.get(t) ?? { sum: 0, n: 0 };
      s.sum += r - average;
      s.n++;
      sums.set(t, s);
    }
  }
  for (const [trait, { sum, n }] of sums) if (n >= 2) lessons.set(trait, { trait, effect: sum / (n + CAUTION), examples: n });
  return { examples: seen.length, lessons };
}

/** Points to add to a job's score, with the reasons. Zero until there are enough examples. */
export function adjust(row: Pick<Row, 'job' | 'fit'>, model: Model): { shift: number; why: string[] } {
  if (model.examples < MIN_EXAMPLES) return { shift: 0, why: [] };
  const hits = traits(row)
    .flatMap((t) => model.lessons.get(t) ?? [])
    .sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect))
    .slice(0, 5);
  const raw = hits.reduce((sum, h) => sum + h.effect, 0) * 6;
  const shift = Math.round(Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, raw)));
  return { shift, why: hits.filter((h) => Math.sign(h.effect) === Math.sign(shift)).slice(0, 2).map((h) => h.trait) };
}

export function summary(model: Model): string {
  if (model.examples < MIN_EXAMPLES) return `I have ${model.examples} of the ${MIN_EXAMPLES} examples I need before I start learning. Keep tapping ✅ or ❌.`;
  const all = [...model.lessons.values()].filter((l) => l.examples >= 3 && Math.abs(l.effect) >= 0.1).sort((a, b) => b.effect - a.effect);
  const line = (ls: Lesson[]) => ls.map((l) => `${l.trait} (${l.examples})`).join(', ') || 'nothing clear yet';
  return `Learned from ${model.examples} jobs.\nBetter for you: ${line(all.filter((l) => l.effect > 0).slice(0, 4))}\nWorse for you: ${line(all.filter((l) => l.effect < 0).reverse().slice(0, 4))}`;
}
