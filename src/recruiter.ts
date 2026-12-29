/**
 * Finds where to write when the ad gives no address. It runs for one company, when you ask for it, and needs no account:
 *   1. the company's other open ads, which often name the recruiter
 *   2. the company's own website: its careers and contact pages
 *   3. Hunter, only if you have a key (it needs a work email to sign up)
 * From websites it takes only shared mailboxes such as careers@ or hr@, never a person's own address.
 * It does not read LinkedIn or job sites, because their rules forbid it, and it obeys robots.txt.
 */
import { contactIn } from './email.ts';
import { ADDRESS } from './gmail.ts';
import type { Store } from './store.ts';
import { companyKey, htmlToText } from './text.ts';
import type { Job } from './types.ts';

export interface Contact { to: string; who?: string; from: 'other' | 'site' | 'hunter'; where?: string }
interface Found { value: string; first_name?: string | null; last_name?: string | null; position?: string | null; confidence?: number; verification?: { status?: string | null } | null }

const KEEP = 30 * 86_400_000;
const HIRES = /recruit|talent|hiring|sourc|acquisition/i;
const HIRING_BOX = /^(hr|hrd|hr[._-]?\w{0,8}|careers?|jobs?|talent|recruit\w*|hiring|people|resumes?|cv|apply|joinus|join|work)([._-]?(in|india|team|desk))?$/i;
const GENERAL_BOX = /^(hello|hi|contact|contactus|info|office|team)$/i;
/** Pages that belong to someone else, so an address there says nothing about the company. */
const NOT_THEIRS = /(^|\.)(linkedin|facebook|instagram|twitter|x|youtube|github|google|goo|bit|t|whatsapp|wa|medium|glassdoor|ambitionbox|naukri|foundit|indeed|hirist|instahyre|shine|cutshort|wellfound|internshala|iimjobs|jobgether|himalayas|freehire|lever|greenhouse|ashbyhq|workable|smartrecruiters|bamboohr|zohorecruit|keka|darwinbox|dover|manatal|careers-page|myworkdayjobs|notion|typeform|calendly|crunchbase|wikipedia|apple|microsoft)\.[a-z.]+$/i;
const AGENT = 'satyanshugupta/job-scout/0.10 (+https://github.com/satyanshugupta/job-scout; personal job search)';
const MOST_PAGES = 4;

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
/** Only a clear match, so you never write to a different company with a similar name. */
const same = (a: string, b: string) => !!companyKey(a) && squash(companyKey(a)) === squash(companyKey(b));

/** "Jetking Technologies Pvt. Ltd." -> jetkingtechnologies, jetking. A short single word says too little, so it is left out. */
const names = (company: string) => {
  const full = squash(company.replace(/\([^)]*\)/g, ' ').replace(/\b(private|pvt|limited|ltd|inc|llc|llp|gmbh|corp|corporation)\b/gi, ' '));
  const short = squash(companyKey(company));
  return [...new Set([full, ...(short.length >= 6 ? [short] : [])])].filter((n) => n.length >= 4);
};

/** "www.careers.good.co.in" -> "good.co.in" */
export function mainDomain(host: string): string {
  const parts = host.toLowerCase().split('.');
  return parts.slice(/^(co|com|org|net|ac|gov|edu)$/.test(parts.at(-2) ?? '') && parts.at(-1)!.length === 2 ? -3 : -2).join('.');
}

/** Only a normal public website, so text in an ad can never point the server at something private. */
function publicUrl(raw: string, base?: string): URL | undefined {
  const url = URL.parse(raw, base);
  if (!url || !/^https?:$/.test(url.protocol) || url.port || url.username) return undefined;
  if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,15}$/i.test(url.hostname) || /\.(internal|local|localhost|lan|home|test|arpa)$/i.test(url.hostname)) return undefined;
  url.protocol = 'https:';
  url.hash = '';
  return url;
}

async function read(url: URL): Promise<{ url: URL; text: string } | undefined> {
  let at: URL | undefined = url;
  for (let hops = 0; at && hops < 4; hops++) {
    const res: Response = await fetch(at, { headers: { 'user-agent': AGENT, accept: 'text/html,text/plain' }, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    const next = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && next) {
      at = publicUrl(next, at.href);
      continue;
    }
    if (!res.ok || !/text\/(html|plain)/.test(res.headers.get('content-type') ?? '')) return undefined;
    return { url: at, text: (await res.text()).slice(0, 1_500_000) };
  }
  return undefined;
}

/** The paths a site asks every robot to stay away from. */
export function closedPaths(robots: string): string[] {
  const out: string[] = [];
  let all = false;
  let naming = false;
  for (const line of robots.split(/\r?\n/)) {
    const [, name = '', value = ''] = line.replace(/#.*/, '').match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/) ?? [];
    if (/^user-agent$/i.test(name)) {
      all = (naming && all) || value === '*';
      naming = true;
    } else if (name) {
      naming = false;
      if (all && /^disallow$/i.test(name) && value) out.push(value.replace(/[*$].*/, ''));
    }
  }
  return out;
}

const titleOf = (html: string) => [html.match(/<title[^>]*>([^<]{1,300})/i)?.[1], html.match(/<meta[^>]+og:site_name[^>]+content=["']([^"']{1,200})/i)?.[1]].filter(Boolean).join(' ');

/** Reads up to four pages of one website. Undefined when it is not this company's site or shows no address. */
async function fromSite(start: URL, company: string, sure: boolean): Promise<Contact | undefined> {
  const robots = await read(new URL('/robots.txt', start)).catch(() => undefined);
  const closed = robots ? closedPaths(robots.text) : [];
  const open = (u: URL) => !closed.some((p) => u.pathname.startsWith(p));
  if (!open(start)) return undefined;
  const home = await read(start);
  if (!home) return undefined;
  const site = mainDomain(home.url.hostname);
  if (NOT_THEIRS.test(site)) return undefined;
  if (!sure) {
    // A plain name is often a page that sells the name, or another company. The name must be in the address and on the page.
    const ours = names(company).filter((n) => squash(site).startsWith(n));
    if (!ours.length || /domain (is |name )?(may be )?for sale|buy this domain|hugedomains|sedoparking|godaddy\.com\/domainsearch/i.test(home.text)) return undefined;
    const title = squash(titleOf(home.text));
    const words = squash(htmlToText(home.text));
    if (!ours.some((n) => title.includes(n) || words.split(n).length > 3)) return undefined;
  }

  const rank = (u: URL) => (/career|job|hiring|join|work-?with|life-at/i.test(u.pathname) ? 0 : /contact/i.test(u.pathname) ? 1 : 9);
  const links = [...home.text.matchAll(/href\s*=\s*["']([^"'#]+)/gi)].map((m) => publicUrl(m[1]!, home.url.href))
    .filter((u): u is URL => !!u && mainDomain(u.hostname) === site && rank(u) < 9 && open(u));
  const more = [...new Map([...links.sort((a, b) => rank(a) - rank(b)), new URL('/careers', home.url), new URL('/contact', home.url)].map((u) => [u.origin + u.pathname.replace(/\/$/, ''), u])).values()].filter(open);

  let general: string | undefined;
  const pages = [home, ...more.slice(0, MOST_PAGES - 1)];
  for (const p of pages) {
    const page = 'text' in p ? p : await read(p).catch(() => undefined);
    if (!page || mainDomain(page.url.hostname) !== site) continue;
    const mailto = [...page.text.matchAll(/mailto:([^"'?>\s]+@[^"'?>\s]+)/gi)].map((m) => decodeURIComponent(m[1]!.replace(/%(?![0-9a-f]{2})/gi, '%25')));
    const words = `${htmlToText(page.text)}\n${mailto.join('\n')}`;
    const boxes = [...words.matchAll(/[a-z0-9][a-z0-9._+-]{0,63}@(?:[a-z0-9-]+\.)+[a-z]{2,15}\b/gi)].map((m) => m[0].toLowerCase()).filter((a) => mainDomain(a.split('@')[1]!) === site);
    const hiring = boxes.find((a) => HIRING_BOX.test(a.split('@')[0]!));
    if (hiring) return { to: hiring, from: 'site', where: page.url.hostname + page.url.pathname.replace(/\/$/, '') };
    general ??= boxes.find((a) => GENERAL_BOX.test(a.split('@')[0]!));
  }
  return general ? { to: general, who: 'General mailbox, not the hiring team', from: 'site', where: site } : undefined;
}

/** Websites to try: what the index has on record, links in the ad, then the plain name. */
function sites(job: Job, recorded: string | undefined): { url: URL; sure: boolean }[] {
  const known = names(job.company);
  const inAd = [...job.description.matchAll(/(?:https?:\/\/|www\.)[^\s"'<>)\]]+/gi)].map((m) => publicUrl(m[0].startsWith('www') ? `https://${m[0]}` : m[0]));
  const guess = known.flatMap((n) => ['com', 'in', 'io', 'ai', 'co'].map((end) => publicUrl(`https://${n}.${end}/`)));
  const all = [
    ...(recorded ? [{ url: publicUrl(/^https?:/.test(recorded) ? recorded : `https://${recorded}`), sure: true }] : []),
    ...inAd.map((url) => ({ url: url && new URL('/', url), sure: !!url && known.some((n) => squash(mainDomain(url.hostname)).startsWith(n)) })),
    ...guess.map((url) => ({ url, sure: false })),
  ].filter((x): x is { url: URL; sure: boolean } => !!x.url && !NOT_THEIRS.test(mainDomain(x.url.hostname)));
  return [...new Map(all.reverse().map((x) => [mainDomain(x.url.hostname), x])).values()].reverse().slice(0, 8);
}

interface CompanyPage { company?: { name?: string; company_info?: { website?: string; homepage?: string } }; jobs?: { description?: string }[] }

async function indexed(job: Job, blocked: string[]): Promise<{ contact?: Contact; website?: string }> {
  const slug = job.company.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!slug) return {};
  const res = await fetch(`https://freehire.me/api/v1/companies/${slug}`, { headers: { 'user-agent': AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) return {};
  const body = (await res.json()) as CompanyPage & { data?: CompanyPage };
  const { company, jobs } = body.data ?? body;
  if (!company?.name || !same(company.name, job.company)) return {};
  const to = (jobs ?? []).map((j) => contactIn({ ...job, description: htmlToText(j.description ?? '') }, blocked)).find(Boolean);
  return { contact: to ? { to, from: 'other' } : undefined, website: company.company_info?.website || company.company_info?.homepage };
}

async function hunter(company: string, key: string): Promise<Contact | undefined> {
  const url = `https://api.hunter.io/v2/domain-search?${new URLSearchParams({ company, department: 'hr', limit: '5' })}`;
  const res = await fetch(url, { headers: { 'X-API-KEY': key, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) return undefined;
  const { data } = (await res.json()) as { data?: { organization?: string | null; emails?: Found[] } };
  const good = data?.organization && same(data.organization, company)
    ? (data.emails ?? []).filter((x) => ADDRESS.test(x.value) && (x.verification?.status === 'valid' || (x.verification?.status !== 'invalid' && (x.confidence ?? 0) >= 85)))
    : [];
  const best = good.find((x) => HIRES.test(x.position ?? '')) ?? good[0];
  return best && { to: best.value.toLowerCase(), who: [[best.first_name, best.last_name].filter(Boolean).join(' '), best.position].filter(Boolean).join(', ') || undefined, from: 'hunter' };
}

export async function findRecruiter(job: Job, store: Store, blocked: string[] = [], key = process.env.HUNTER_API_KEY?.trim(), now = Date.now()): Promise<Contact | undefined> {
  if (!companyKey(job.company)) return undefined;
  const slot = `contact:${companyKey(job.company)}`;
  const saved = JSON.parse(store.get(slot) ?? 'null') as { at: number; found?: Contact } | null;
  if (saved && now - saved.at < (saved.found ? KEEP : KEEP / 10)) return saved.found;

  // One source that does not answer must not stop the others.
  const quiet = async <T>(p: Promise<T>) => p.catch(() => undefined);
  const known = (await quiet(indexed(job, blocked))) ?? {};
  let found = known.contact;
  let general: Contact | undefined;
  for (const { url, sure } of found ? [] : sites(job, known.website)) {
    const got = await quiet(fromSite(url, job.company, sure));
    if (got && !got.who) found = got;
    general ??= got;
    if (got) break; // this is their site, so the other guesses are not
  }
  if (!found && key) found = await quiet(hunter(job.company, key));
  found ??= general;
  store.set(slot, JSON.stringify({ at: now, found }));
  return found;
}
