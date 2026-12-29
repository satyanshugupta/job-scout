/**
 * The monthly "Who is hiring?" thread on Hacker News, through the free search API that Hacker News offers.
 * Founders and engineers post there themselves, and about half of them give an email address.
 * Most ads start with one line: Company | Role | REMOTE (where) | Full-time | Pay | link
 */
import { htmlToText } from '../text.ts';
import type { Job, Period, Salary, Settings } from '../types.ts';
import { isPosting } from '../submit.ts';
import { pause, type GetJson } from './http.ts';

const API = 'https://hn.algolia.com/api/v1/search_by_date';
const DAY = 86_400_000;

export interface Hit { objectID: string; parent_id?: number; title?: string; comment_text?: string; created_at: string }

const REMOTE = /\bremote(?:ly)?\b/i;
const KIND = /\b(full|part)[\s-]?time\b|\bcontract(?:or)?\b|\bfreelance\b|\bcommission\b|\bfractional\b/i;
const LINK = /https?:\/\/|\bwww\.|^[\w-]+(\.[\w-]+)*\.(com|io|ai|dev|co|org|net|app|in)\/?$/i;
const MONEY = /[$€£₹]|\bLPA\b|\b(?:USD|EUR|GBP|INR|CAD)\b/;
/** Words that say when you work, not where you must live. */
const HOURS = /[±~+]?\s*\d+\+?\s*(?:-\s*\d+\s*)?(?:hours?|hrs?|h)\b|\b(?:overlap|with|time ?zones?|flexible|hours?|preferred|CES?T|GMT|UTC|IST|working)\b|[±+-]\s*\d+/gi;

/** Where a remote person may live, in the ad's own words. Empty means it does not say. */
export function remotePlace(part: string): string[] {
  const inside = part.match(/\bremote[^()|]{0,20}\(([^)]*)\)/i)?.[1];
  let place = inside ?? part;
  // "Berlin or REMOTE": the city is the other choice, so it is no limit for remote people.
  if (inside === undefined && /(\/|\bor\b|,|\band\b|&)\s*(fully |100% )?remote\b[^a-z]*$/i.test(part)) return [];
  if (/\banywhere (in|within) (?!the world)/i.test(place)) place = place.replace(/\banywhere (in|within)\b/gi, '');
  if (/^\s*(worldwide|global(ly)?)\s*[:,-]\s*\S/i.test(place)) place = place.replace(/^\s*\w+\s*[:,-]/, '');
  place = place.replace(/\b(fully|100%|remote(ly)?|first|hybrid|on-?site|only|ok|friendly|work|from|home|roles?|all)\b|100%/gi, ' ').replace(HOURS, ' ').replace(/[()[\]\s]+/g, ' ').replace(/^[\s,;:/&-]+|[\s,;:/&-]+$/g, '').trim();
  return /[a-z]{2}/i.test(place) ? [place] : [];
}

const CURRENCY: Record<string, string> = { '$': 'USD', 'US$': 'USD', '€': 'EUR', '£': 'GBP', '₹': 'INR' };

/** Pay from one part of the first line. The part for people in `home` wins when the ad has one for each country. */
export function readPay(part: string, home: string): Salary | undefined {
  const own = part.match(new RegExp(`\\b${home}\\s*:\\s*([^;|]+)`, 'i'))?.[1];
  const text = (own ?? part).replace(/R\$\s*[\d.,]+k?/gi, ' ');
  const num = '(\\d[\\d,]*(?:\\.\\d+)?)\\s*(k)?(?!\\s*(?:m\\b|million|%|\\d))';
  const sign = '(US\\$|[$€£₹]|\\b(?:USD|EUR|GBP|INR|CAD)\\b)';
  const to = `(?:\\s*(?:[-–—]|to)\\s*${sign}?\\s*${num})?`;
  const before = text.match(new RegExp(`${sign}\\s*${num}\\s*(?:${sign})?${to}`, 'i'));
  const after = before ? undefined : text.match(new RegExp(`()${num}\\s*(?:${sign})?${to}\\s*(?=${sign}|LPA)`, 'i'));
  const m = before ?? after;
  if (!m) return undefined;
  const [, first, low, lowK, , , high, highK] = m;
  const value = (n: string, k: unknown) => Number(n.replaceAll(',', '')) * (k ? 1000 : 1);
  const rest = text.slice(m.index! + m[0].length, m.index! + m[0].length + 24);
  const lakhs = /^\s*LPA\b/i.test(rest);
  const named = /^\s*(CAD|AUD|SGD)\b/i.exec(rest)?.[1] ?? /\b(CAD|AUD|SGD)\b/.exec(m[0])?.[1];
  const currency = named?.toUpperCase() ?? (lakhs ? 'INR' : CURRENCY[(first || /^\s*(US\$|[$€£₹])/.exec(rest)?.[1] || '').toUpperCase()] ?? (first || /^\s*([A-Z]{3})\b/.exec(rest)?.[1])?.toUpperCase());
  if (!currency) return undefined;
  const scale = lakhs ? 100_000 : 1;
  const max = high ? value(high, highK) * scale : undefined;
  // "$170-200K": the K belongs to both.
  const min = value(low!, lowK || (highK && value(low!, false) < 1000)) * scale;
  const unit = /^\s*(?:USD|CAD|EUR|GBP|[€£])?\s*(?:\/|per |an? )\s*(h|hr|hour|mo|month|week)/i.exec(rest)?.[1]?.toLowerCase() ?? '';
  const period: Period = unit.startsWith('h') ? 'hourly' : unit.startsWith('mo') ? 'monthly' : unit === 'week' ? 'weekly' : 'annual';
  return { min, max, currency, period };
}

/** Splits "Engineer (part-time), Designer; PM" into roles, keeping what is in brackets together. */
const roles = (part: string) => part.split(/[,;](?![^(]*\))|\s\+\s(?![^(]*\))|\s&\s(?=Senior|Staff|Junior|Lead)/).map((r) => r.trim()).filter(Boolean);

/** Undefined when the comment is not an ad for a remote role this person could do. */
export function parseHit(hit: Hit, thread: number, s: Settings): Job | undefined {
  if (hit.parent_id !== thread || !hit.comment_text) return undefined; // a reply, not an ad
  const html = hit.comment_text.replace(/<a\s+href="([^"]*)"[^>]*>[\s\S]*?<\/a>/gi, ' $1 ').replace(/<p>/gi, '\n');
  const text = htmlToText(html);
  if (/(applications?|position|role|listing)s?( is| are)?( now)? (closed|filled)/i.test(text.slice(0, 300))) return undefined;
  const [top = '', ...more] = text.split('\n');
  const parts = top.split('|').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 3 || /^\W*seeking (work|freelancer)/i.test(top)) return undefined;

  const where = parts.slice(1).find((p) => REMOTE.test(p) && !/\b(no|not) remote\b/i.test(p));
  if (!where) return undefined;
  const wanted = (r: string) => s.titleInclude.some((p) => new RegExp(p, 'i').test(r));
  const wrong = (r: string) => /part[\s-]time|contract|freelance/i.test(r) || [...s.titleNever, ...s.titleExclude].some((p) => new RegExp(p, 'i').test(r));
  const offered = parts.slice(1).filter((p) => !REMOTE.test(p) && !LINK.test(p) && !MONEY.test(p)).flatMap(roles).filter((r) => wanted(r) || /\b(engineer|developer)\b/i.test(r));
  const title = offered.find((r) => wanted(r) && !wrong(r)) ?? offered.find((r) => !wrong(r)) ?? offered[0];
  if (!title) return undefined;

  const kind = parts.slice(1).find((p) => KIND.test(p) && !wanted(p)) ?? '';
  const pay = parts.slice(1).filter((p) => MONEY.test(p)).map((p) => readPay(p, s.homeCountry.name)).find(Boolean);
  const url = `https://news.ycombinator.com/item?id=${hit.objectID}`;
  const posting = [...new Set([...text.matchAll(/https?:\/\/[^\s"'<>)]+/g)].map((m) => m[0]))].filter(isPosting);
  const company = parts[0]!.replace(/\([^)]*\)|https?:\/\/\S+/g, ' ').replace(/\s+/g, ' ').replace(/[\s,-]+$/, '').trim();
  if (!company) return undefined;
  return {
    id: `hn:${hit.objectID}`, source: 'Hacker News', site: 'Hacker News', full: true, company, title, url,
    // One clear link to an application form is used. With several, it is not clear which role each is for.
    applyUrl: posting.length === 1 ? posting[0]! : url,
    description: [parts.join(' | '), ...more].join('\n'),
    locations: remotePlace(where), workplace: 'remote',
    employmentType: /^\W*(contract|freelance|commission|fractional|part)|\(contractor\)/i.test(kind) ? kind.slice(0, 40) : /full/i.test(kind) ? 'Full time' : undefined,
    salary: pay, postedAt: hit.created_at,
  };
}

export async function fetchHackerNews(s: Settings, get: GetJson, now = Date.now(), wait = 1000): Promise<Job[]> {
  const read = async (tags: string, n: number) => ((await get(`${API}?${new URLSearchParams({ tags, hitsPerPage: String(n) })}`)) as { hits?: Hit[] }).hits ?? [];
  // Early in a month last month's ads are still fresh, so both threads are read.
  const threads = (await read('story,author_whoishiring', 10)).filter((h) => /who is hiring/i.test(h.title ?? '') && now - Date.parse(h.created_at) < (s.maxAgeDays + 5) * DAY);
  const found: Job[] = [];
  for (const t of threads.slice(0, 2)) {
    await pause(wait);
    for (const hit of await read(`comment,story_${t.objectID}`, 1000)) {
      const job = parseHit(hit, Number(t.objectID), s);
      if (job) found.push(job);
    }
  }
  return found;
}
