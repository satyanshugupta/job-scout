import type { Period, Salary } from './types.ts';

const PER_YEAR: Record<Period, number> = { hourly: 2080, weekly: 52, fortnightly: 26, monthly: 12, annual: 1 };

/** Boards write "1 YEAR", "per-month-salary", "annual"... */
export function toPeriod(raw: string | undefined | null): Period {
  const s = (raw ?? '').toLowerCase();
  if (s.includes('hour')) return 'hourly';
  if (s.includes('fortnight') || s.includes('2 week')) return 'fortnightly';
  if (s.includes('week')) return 'weekly';
  if (s.includes('month')) return 'monthly';
  return 'annual';
}

export interface Lpa { min?: number; max?: number }

/** Yearly pay in lakh rupees, or undefined when it cannot be worked out. */
export function toLpa(salary: Salary | undefined, fx: Record<string, number>): Lpa | undefined {
  if (!salary || (salary.min == null && salary.max == null)) return undefined;
  const rate = salary.currency.toUpperCase() === 'INR' ? 1 : fx[salary.currency.toUpperCase()];
  if (!rate) return undefined;
  const convert = (n: number | undefined) =>
    n == null ? undefined : Math.round(((n * PER_YEAR[salary.period] * rate) / 100_000) * 10) / 10;
  const lpa = { min: convert(salary.min), max: convert(salary.max) };
  // Companies mislabel hourly, monthly and yearly pay. An impossible result means a wrong label.
  const top = lpa.max ?? lpa.min!;
  return top < 1 || top > 1000 ? undefined : lpa;
}

export function formatLpa(lpa: Lpa | undefined): string {
  if (!lpa) return 'not listed';
  if (lpa.min != null && lpa.max != null && lpa.min !== lpa.max) return `₹${lpa.min}–${lpa.max} LPA`;
  return `₹${lpa.max ?? lpa.min} LPA`;
}
