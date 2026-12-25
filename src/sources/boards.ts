/** Public job-board APIs that companies on Greenhouse, Lever and Ashby expose. No key, no login. */
import { toPeriod } from '../salary.ts';
import { htmlToText } from '../text.ts';
import type { Job, Salary, Workplace } from '../types.ts';
import type { GetJson } from './http.ts';

const title = (s: string) => s.replace(/\s+/g, ' ').trim();
const pretty = (slug: string) => slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

function workplace(raw: string | null | undefined): Workplace {
  const s = (raw ?? '').toLowerCase().replace(/[^a-z]/g, '');
  return s === 'remote' || s === 'hybrid' || s === 'onsite' ? s : 'unknown';
}

interface Greenhouse {
  id: number;
  title: string;
  company_name?: string;
  absolute_url: string;
  location?: { name?: string };
  content?: string;
  updated_at?: string;
  first_published?: string;
  pay_input_ranges?: { min_cents?: number; max_cents?: number; currency_type?: string; title?: string; blurb?: string }[];
}

/**
 * One ad can carry several pay bands: per city, per level, or base pay next to total earnings.
 * Uses the full spread of the base-pay bands. Rules from gubidonius/ats-job-boards-reference (MIT).
 */
export function greenhousePay(ranges: Greenhouse['pay_input_ranges']): Salary | undefined {
  const real = (ranges ?? []).filter((r) => r.currency_type && (r.max_cents ?? 0) > 200);
  const base = real.filter((r) => !/on.target|\bOTE\b|total (?:cash|earning|comp)/i.test(r.title ?? ''));
  const use = base.length ? base : real;
  const currency = use[0]?.currency_type;
  const same = use.filter((r) => r.currency_type === currency);
  if (!currency || !same.length) return undefined;
  return {
    min: Math.min(...same.map((r) => r.min_cents ?? r.max_cents!)) / 100,
    max: Math.max(...same.map((r) => r.max_cents!)) / 100,
    currency,
    period: toPeriod(same[0]!.title),
  };
}

export function parseGreenhouse(board: string, data: unknown): Job[] {
  return ((data as { jobs?: Greenhouse[] }).jobs ?? []).map((r) => ({
    id: `greenhouse:${board}:${r.id}`,
    source: 'Greenhouse',
    company: r.company_name ?? pretty(board),
    title: title(r.title),
    url: r.absolute_url,
    // The company may show its own page at absolute_url. This address is always the plain form.
    applyUrl: `https://job-boards.greenhouse.io/${board}/jobs/${r.id}`,
    description: htmlToText(r.content ?? ''),
    locations: (r.location?.name ?? '').split(';').map((l) => l.trim()).filter(Boolean),
    workplace: 'unknown',
    salary: greenhousePay(r.pay_input_ranges),
    postedAt: r.first_published ?? r.updated_at,
  }));
}

interface Lever {
  id: string;
  text: string;
  categories?: { location?: string; commitment?: string; allLocations?: string[] };
  country?: string | null;
  descriptionPlain?: string;
  additionalPlain?: string;
  lists?: { text: string; content: string }[];
  hostedUrl: string;
  applyUrl: string;
  workplaceType?: string;
  salaryRange?: { currency: string; interval?: string; min?: number; max?: number };
  createdAt?: number;
}

export function parseLever(site: string, data: unknown): Job[] {
  return ((Array.isArray(data) ? data : []) as Lever[]).map((r) => ({
    id: `lever:${site}:${r.id}`,
    source: 'Lever',
    company: pretty(site),
    title: title(r.text),
    url: r.hostedUrl,
    applyUrl: r.applyUrl,
    description: [
      r.descriptionPlain ?? '',
      ...(r.lists ?? []).map((l) => `${l.text}\n${htmlToText(l.content)}`),
      r.additionalPlain ?? '',
    ].join('\n\n').trim(),
    locations: r.categories?.allLocations?.length ? r.categories.allLocations : [r.categories?.location ?? ''].filter(Boolean),
    workplace: workplace(r.workplaceType),
    employmentType: r.categories?.commitment,
    // Some companies switch the pay field on and leave it at zero.
    salary: r.salaryRange?.max
      ? { min: r.salaryRange.min, max: r.salaryRange.max, currency: r.salaryRange.currency, period: toPeriod(r.salaryRange.interval) }
      : undefined,
    postedAt: r.createdAt ? new Date(r.createdAt).toISOString() : undefined,
  }));
}

interface Ashby {
  id?: string;
  title: string;
  location?: string;
  secondaryLocations?: { location?: string }[];
  employmentType?: string;
  isListed?: boolean;
  isRemote?: boolean | null;
  workplaceType?: string | null;
  descriptionPlain?: string;
  descriptionHtml?: string;
  publishedAt?: string;
  jobUrl: string;
  applyUrl?: string;
  compensation?: {
    summaryComponents?: { compensationType?: string; interval?: string; currencyCode?: string | null; minValue?: number | null; maxValue?: number | null }[];
  };
}

function ashbySalary(job: Ashby): Salary | undefined {
  const pay = job.compensation?.summaryComponents?.find((c) => c.compensationType === 'Salary' && c.currencyCode);
  if (!pay?.currencyCode || (pay.minValue == null && pay.maxValue == null)) return undefined;
  return { min: pay.minValue ?? undefined, max: pay.maxValue ?? undefined, currency: pay.currencyCode, period: toPeriod(pay.interval) };
}

export function parseAshby(board: string, data: unknown): Job[] {
  return ((data as { jobs?: Ashby[] }).jobs ?? [])
    .filter((r) => r.isListed !== false)
    .map((r) => {
      const declared = workplace(r.workplaceType);
      return {
        id: `ashby:${board}:${r.id ?? r.jobUrl}`,
        source: 'Ashby',
        company: pretty(board),
        title: title(r.title),
        url: r.jobUrl,
        applyUrl: r.applyUrl ?? r.jobUrl,
        description: r.descriptionPlain ?? htmlToText(r.descriptionHtml ?? ''),
        locations: [r.location, ...(r.secondaryLocations ?? []).map((l) => l.location)].filter((l): l is string => !!l),
        workplace: declared === 'unknown' && r.isRemote ? 'remote' : declared,
        employmentType: r.employmentType,
        salary: ashbySalary(r),
        postedAt: r.publishedAt,
      };
    });
}

export const boardFetchers = {
  greenhouse: async (b: string, get: GetJson) =>
    parseGreenhouse(b, await get(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(b)}/jobs?content=true&pay_transparency=true`)),
  lever: async (b: string, get: GetJson) =>
    parseLever(b, await get(`https://api.lever.co/v0/postings/${encodeURIComponent(b)}?mode=json`)),
  ashby: async (b: string, get: GetJson) =>
    parseAshby(b, await get(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(b)}?includeCompensation=true`)),
};
