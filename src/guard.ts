/**
 * The safety net around the model.
 *
 * A model may reword what is already true. It may not add a number, a technology, a
 * responsibility or a private detail. Anything that fails here is thrown away and the
 * original sentence is used instead.
 */
import { findTech } from './tech.ts';

const PRIVATE = /₹|\bLPA\b|\bCTC\b|\blakhs?\b|\bsalary\b|\bnotice period\b/i;
/** Words that raise someone's seniority or impact. Allowed only if the source already says so. */
const ESCALATION = [
  'led', 'lead', 'leading', 'architected', 'spearheaded', 'headed', 'managed', 'mentored', 'owned', 'pioneered', 'founded',
  'designed', 'launched', 'scaled', 'optimized', 'optimised', 'expert', 'extensive', 'proven', 'world-class', 'award',
  'single-handedly', 'production-grade', 'compliant', 'compliance', 'certified', 'significantly', 'drastically', 'dramatically',
];
const NUMBER_WORDS = /\b(two|three|four|five|six|seven|eight|nine|ten|dozens?|hundreds?|thousands?|millions?|double[ds]?|triple[ds]?|half|percent)\b/gi;

const words = (s: string, re: RegExp) => new Set((s.match(re) ?? []).map((w) => w.toLowerCase()));

/** Returns the problems found. An empty list means the rewrite is safe to use. */
export function checkRewrite(original: string, rewrite: string, allowedTech: Iterable<string>, neverClaim: string[]): string[] {
  const problems: string[] = [];
  if (!rewrite.trim()) return ['empty'];
  if (rewrite.length > original.length * 1.5 + 40) problems.push('too long');
  if (/https?:|www\.|[<>{}]/i.test(rewrite)) problems.push('contains a link or markup');
  if (PRIVATE.test(rewrite)) problems.push('contains pay or notice details');

  for (const re of [/\d[\d,.]*%?/g, NUMBER_WORDS]) {
    const known = words(original, re);
    for (const n of words(rewrite, re)) if (!known.has(n)) problems.push(`new number "${n}"`);
  }

  const allowed = new Set([...allowedTech, ...findTech(original)]);
  for (const tech of findTech(rewrite)) if (!allowed.has(tech)) problems.push(`new technology "${tech}"`);

  for (const word of ESCALATION) {
    const re = new RegExp(`\\b${word}\\b`, 'i');
    if (re.test(rewrite) && !re.test(original)) problems.push(`stronger claim "${word}"`);
  }
  for (const phrase of neverClaim) {
    if (rewrite.toLowerCase().includes(phrase.toLowerCase())) problems.push(`forbidden claim "${phrase}"`);
  }
  return problems;
}

/** Last check before a PDF is written. Throws, because a bad resume must never be saved. */
export function assertResumeIsSafe(text: string, neverClaim: string[]): void {
  const hit = text.match(PRIVATE)?.[0] ?? neverClaim.find((p) => text.toLowerCase().includes(p.toLowerCase()));
  if (hit) throw new Error(`Resume blocked: it contains "${hit}"`);
}
