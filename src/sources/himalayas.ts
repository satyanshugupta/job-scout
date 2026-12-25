import { toPeriod } from '../salary.ts';
import { htmlToText } from '../text.ts';
import type { Job, Settings } from '../types.ts';
import { pause, type GetJson } from './http.ts';

interface Raw {
  guid: string;
  title: string;
  companyName: string;
  description?: string;
  excerpt?: string;
  employmentType?: string;
  locationRestrictions?: string[] | null;
  minSalary?: number | null;
  maxSalary?: number | null;
  salaryPeriod?: string | null;
  currency?: string | null;
  pubDate?: number;
  applicationLink: string;
}

export function parseHimalayas(data: unknown): Job[] {
  const jobs = (data as { jobs?: Raw[] }).jobs ?? [];
  return jobs.map((r) => ({
    id: `himalayas:${r.guid}`,
    source: 'Himalayas',
    company: r.companyName,
    title: r.title.replace(/\s+/g, ' ').trim(),
    url: r.applicationLink,
    applyUrl: r.applicationLink,
    description: htmlToText(r.description ?? r.excerpt ?? ''),
    locations: r.locationRestrictions ?? [],
    emptyMeansWorldwide: true,
    workplace: 'remote',
    employmentType: r.employmentType,
    salary:
      r.currency && (r.minSalary || r.maxSalary)
        ? { min: r.minSalary ?? undefined, max: r.maxSalary ?? undefined, currency: r.currency, period: toPeriod(r.salaryPeriod) }
        : undefined,
    postedAt: r.pubDate ? new Date(r.pubDate * 1000).toISOString() : undefined,
  }));
}

export async function fetchHimalayas(s: Settings, get: GetJson, wait = 1500): Promise<Job[]> {
  const found = new Map<string, Job>();
  for (const q of s.searches) {
    for (let page = 1; page <= s.searchPages; page++) {
      const params = new URLSearchParams({
        q, country: s.homeCountry.code, employment_type: 'Full Time', sort: 'recent', ai_training: 'hide', page: String(page),
      });
      const jobs = parseHimalayas(await get(`https://himalayas.app/jobs/api/search?${params}`));
      for (const job of jobs) found.set(job.id, job);
      await pause(wait);
      if (jobs.length === 0) break;
    }
  }
  return [...found.values()];
}
