/**
 * Finds the right person to write to when the ad gives no address: one lookup on Hunter, for one job, when you ask for it.
 * Hunter lists public work addresses. The bot does not read LinkedIn or job sites for them, because their rules forbid it.
 */
import { ADDRESS } from './gmail.ts';
import type { Store } from './store.ts';
import { companyKey } from './text.ts';

export interface Contact { to: string; who?: string }
interface Found { value: string; first_name?: string | null; last_name?: string | null; position?: string | null; confidence?: number; verification?: { status?: string | null } | null }

const KEEP = 30 * 86_400_000;
const HIRES = /recruit|talent|hiring|sourc|acquisition/i;

/** Only a clear match, so you never write to a different company with a similar name. */
const same = (a: string, b: string) => {
  const [x, y] = [companyKey(a), companyKey(b)];
  return !!x && (x === y || x.replace(/ /g, '') === y.replace(/ /g, ''));
};

export async function findRecruiter(company: string, store: Store, key = process.env.HUNTER_API_KEY?.trim(), now = Date.now()): Promise<Contact | undefined> {
  const slot = `recruiter:${companyKey(company)}`;
  const saved = JSON.parse(store.get(slot) ?? 'null') as { at: number; found?: Contact } | null;
  if (saved && now - saved.at < KEEP) return saved.found;
  if (!key || !companyKey(company)) return undefined;

  const url = `https://api.hunter.io/v2/domain-search?${new URLSearchParams({ company, department: 'hr', limit: '5' })}`;
  const res = await fetch(url, { headers: { 'X-API-KEY': key, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) {
    if (res.status === 400 || res.status === 404) return undefined;
    throw new Error(res.status === 401 ? 'Hunter did not accept the key' : res.status === 429 ? 'the free Hunter lookups for this month are used up' : `Hunter answered ${res.status}`);
  }
  const { data } = (await res.json()) as { data?: { organization?: string | null; emails?: Found[] } };
  const good = data?.organization && same(data.organization, company)
    ? (data.emails ?? []).filter((x) => ADDRESS.test(x.value) && (x.verification?.status === 'valid' || (x.verification?.status !== 'invalid' && (x.confidence ?? 0) >= 85)))
    : [];
  const best = good.find((x) => HIRES.test(x.position ?? '')) ?? good[0];
  const found = best && { to: best.value.toLowerCase(), who: [[best.first_name, best.last_name].filter(Boolean).join(' '), best.position].filter(Boolean).join(', ') || undefined };
  store.set(slot, JSON.stringify({ at: now, found }));
  return found;
}
