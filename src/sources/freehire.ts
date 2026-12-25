/**
 * freehire.me: a free, open-source index of jobs read from companies' own boards.
 * Its API needs no key for a personal job search. Asking only for Greenhouse, Lever and Ashby
 * means nearly every result has a plain application form.
 */
import { toPeriod } from '../salary.ts';
import { htmlToText } from '../text.ts';
import type { FormSite, Job, Settings } from '../types.ts';
import { pause, type GetJson } from './http.ts';

const API = 'https://freehire.me/api/v1/jobs';
const FORMS: FormSite[] = ['greenhouse', 'lever', 'ashby'];
const CATEGORIES = 'fullstack,frontend,backend,software_engineering,ai_engineering,solutions_engineering';

interface Raw {
  public_slug: string;
  source: string;
  title: string;
  company: string;
  location?: string;
  description?: string;
  countries?: string[];
  regions?: string[];
  work_mode?: string;
  employment_type?: string;
  apply_url?: string;
  url?: string;
  created_at?: string;
  salary_min?: number | null;
  salary_max?: number | null;
  salary_currency?: string | null;
  salary_period?: string | null;
  reality?: { class?: string };
  enrichment?: {
    requirements?: { text: string; priority: string }[];
    experience_years_min?: number;
    salary_min?: number | null; salary_max?: number | null; salary_currency?: string | null; salary_period?: string | null;
  };
}

function toJob(r: Raw, homeCode: string): Job {
  const pay = r.salary_currency ? r : r.enrichment;
  const open = (r.regions ?? []).includes('global');
  const extra = r.enrichment?.experience_years_min ? `\n${r.enrichment.experience_years_min}+ years of experience` : '';
  return {
    id: `freehire:${r.public_slug}`,
    source: 'freehire',
    form: FORMS.find((f) => f === r.source),
    company: r.company,
    title: r.title.replace(/\s+/g, ' ').trim(),
    url: `https://freehire.me/jobs/${r.public_slug}`,
    applyUrl: r.apply_url || r.url || `https://freehire.me/jobs/${r.public_slug}`,
    description: [htmlToText(r.description ?? ''), ...(r.enrichment?.requirements ?? []).map((q) => `- ${q.text}`)].join('\n') + extra,
    locations: [...((r.countries ?? []).includes(homeCode.toLowerCase()) ? [homeCode] : []), ...(open ? ['Worldwide'] : []), ...(r.location ? [r.location] : [])],
    workplace: r.work_mode === 'remote' || r.work_mode === 'hybrid' || r.work_mode === 'onsite' ? r.work_mode : 'unknown',
    employmentType: r.employment_type?.replace('_', ' '),
    salary: pay?.salary_currency && (pay.salary_min || pay.salary_max)
      ? { min: pay.salary_min ?? undefined, max: pay.salary_max ?? undefined, currency: pay.salary_currency, period: toPeriod(pay.salary_period) }
      : undefined,
    // When freehire first saw it. Companies often refresh their own date to look new.
    postedAt: r.created_at,
    evergreen: r.reality?.class === 'likely-evergreen',
  };
}

export const parseFreehire = (data: unknown, homeCode: string): Job[] => ((data as { data?: Raw[] }).data ?? []).map((r) => toJob(r, homeCode));

export async function fetchFreehire(s: Settings, get: GetJson, wait = 700): Promise<Job[]> {
  const found: Job[] = [];
  for (let offset = 0; offset < 500; offset += 100) {
    const params = new URLSearchParams({
      countries: s.homeCountry.code.toLowerCase(), regions: 'global', work_mode: 'remote', source: FORMS.join(','), category: CATEGORIES,
      open_within_days: String(s.maxAgeDays), sort: 'created_at', order: 'desc', limit: '100', offset: String(offset),
    });
    const page = parseFreehire(await get(`${API}/search?${params}`), s.homeCountry.code);
    found.push(...page);
    if (page.length < 100) break;
    await pause(wait);
  }
  return found;
}

/** Search results cut the ad short. This reads all of it, for jobs worth a closer look. */
export async function fullFreehire(job: Job, homeCode: string, get: GetJson): Promise<Job> {
  const slug = job.id.replace('freehire:', '');
  const raw = ((await get(`${API}/${encodeURIComponent(slug)}`)) as { data?: Raw & { closed_at?: string | null } }).data;
  if (!raw) return job;
  if (raw.closed_at) return { ...job, closed: true };
  return { ...toJob({ ...raw, apply_url: raw.apply_url || job.applyUrl }, homeCode), id: job.id };
}
