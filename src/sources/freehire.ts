/**
 * freehire.me: a free, open-source index of jobs from companies' own boards and from job sites.
 * Its API needs no key for a personal job search. Two questions are asked:
 *   1. jobs with a plain Greenhouse, Lever or Ashby form, which can be filled in for you
 *   2. every other remote job in your country that names your main skills. In India that is most of
 *      them (Naukri, Foundit, Hirist, LinkedIn...), and there you apply yourself with the resume made for it
 */
import { toPeriod } from '../salary.ts';
import { htmlToText } from '../text.ts';
import type { FormSite, Job, Settings } from '../types.ts';
import { pause, type GetJson } from './http.ts';

const API = 'https://freehire.me/api/v1/jobs';
const FORMS: FormSite[] = ['greenhouse', 'lever', 'ashby'];
const AGENT = 'https://freehire.me/api/v1/agent/jobs';
const SKILLS = 'react,nodejs,typescript,nextjs,nestjs,vue,express';
/** Sites that are read, but where only you can apply. The names are for your message. */
const SITES: Record<string, string> = {
  linkedin: 'LinkedIn', remoteok: 'Remote OK', smartrecruiters: 'SmartRecruiters', bamboohr: 'BambooHR', builtin: 'Built In', zohorecruit: 'Zoho Recruit', cutshort: 'CutShort',
  jobgether: 'Jobgether', hackernews: 'Hacker News', ibm: 'IBM', epam: 'EPAM', jazzhr: 'JazzHR', pyjamahr: 'PyjamaHR',
};
export const siteName = (s: string) => SITES[s] ?? s.charAt(0).toUpperCase() + s.slice(1);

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

function toJob(r: Raw, homeCode: string, full = false): Job {
  const pay = r.salary_currency ? r : r.enrichment;
  // A list of countries is a limit, even when the index also calls the job global.
  const open = (r.regions ?? []).includes('global') && (!r.countries?.length || r.countries.includes(homeCode.toLowerCase()));
  const extra = r.enrichment?.experience_years_min ? `\n${r.enrichment.experience_years_min}+ years of experience` : '';
  return {
    id: `freehire:${r.public_slug}`,
    source: 'freehire',
    form: FORMS.find((f) => f === r.source),
    site: siteName(r.source),
    ...(full && { full }),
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

export const parseFreehire = (data: unknown, homeCode: string, full = false): Job[] => ((data as { data?: Raw[] }).data ?? []).map((r) => toJob(r, homeCode, full));

export async function fetchFreehire(s: Settings, get: GetJson, wait = 700): Promise<Job[]> {
  const found = new Map<string, Job>();
  const home = s.homeCountry.code.toLowerCase();
  const newest = { work_mode: 'remote', category: CATEGORIES, sort: 'created_at', order: 'desc', limit: '100' };
  const read = async (base: string, filter: Record<string, string>, full: boolean) => {
    for (let offset = 0; offset < 500; offset += 100) {
      const page = parseFreehire(await get(`${base}/search?${new URLSearchParams({ ...newest, ...filter, offset: String(offset) })}`), s.homeCountry.code, full);
      for (const j of page) if (!found.has(j.id)) found.set(j.id, j);
      await pause(wait);
      if (page.length < 100) break;
    }
  };
  await read(API, { countries: home, regions: 'global', source: FORMS.join(','), open_within_days: String(s.maxAgeDays) }, false);
  // Old ads on job sites already have hundreds of applicants, so only recent ones are worth your time.
  await read(AGENT, {
    countries: home, regions: 'global', source_exclude: FORMS.join(','), skills: SKILLS, seniority_exclude: 'intern,junior,staff,principal,c_level',
    employment_type_exclude: 'contract,internship,part_time', open_within_days: '14', description_format: 'text',
  }, true);
  return [...found.values()];
}

/** Search results cut the ad short. This reads all of it, for jobs worth a closer look. */
export async function fullFreehire(job: Job, homeCode: string, get: GetJson): Promise<Job> {
  const slug = job.id.replace('freehire:', '');
  const raw = ((await get(`${API}/${encodeURIComponent(slug)}`)) as { data?: Raw & { closed_at?: string | null } }).data;
  if (!raw) return job;
  if (raw.closed_at) return { ...job, closed: true };
  return { ...toJob({ ...raw, apply_url: raw.apply_url || job.applyUrl }, homeCode), id: job.id };
}
