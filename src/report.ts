/** Counts what matters: how many companies you reached, and how many answered. */
import type { Sent } from './email.ts';
import type { Row, Store } from './store.ts';

/** With this many applications and no interview, the plan is wrong, not your luck. */
export const ENOUGH = 30;
const WEEK = 7 * 86_400_000;

interface Count { all: number; week: number }
export interface Tally { reached: Count; forms: Count; emails: Count; interviews: Count; rejected: number; waiting: number; /** Reached, no result yet. */ open: Row[]; /** Good jobs you have not acted on. */ todo: number }

export function tally(store: Store, now = new Date()): Tally {
  const done = (['applied', 'interview', 'declined', 'noreply'] as const).flatMap((s) => store.list(s));
  const emails = store.values('emailed:').map((v) => JSON.parse(v) as Sent);
  const recent = (at?: string | null) => !!at && now.getTime() - Date.parse(at) < WEEK;
  const appliedAt = (r: Row) => store.get(`applied:${r.key}`) ?? r.changedAt;
  const mailedAt = new Map(emails.map((x) => [x.key, x.at]));
  const mailedOnly = emails.filter((x) => !done.some((r) => r.key === x.key));
  const count = <T>(xs: T[], at: (x: T) => string | undefined | null): Count => ({ all: xs.length, week: xs.filter((x) => recent(at(x))).length });

  // An email to an address in the ad is also the application, so a company is counted once.
  const reached = count([...done.map((r) => mailedAt.get(r.key) ?? appliedAt(r)), ...mailedOnly.map((x) => x.at)], (x) => x);
  const interviews = count(store.list('interview'), (r) => r.changedAt);
  const open = [...store.list('applied'), ...mailedOnly.flatMap((x) => store.find(x.key) ?? [])].filter((r) => r.status !== 'skipped');
  return {
    reached, emails: count(emails, (x) => x.at), forms: count(done.filter((r) => !mailedAt.has(r.key)), appliedAt), interviews,
    rejected: store.list('declined').length, waiting: open.length, open,
    todo: store.list('sent').filter((r) => !mailedAt.has(r.key) && recent(r.changedAt)).length,
  };
}

export function reportText(t: Tally): string {
  const line = (name: string, c: Count) => `${name}: ${c.week} this week, ${c.all} in total`;
  const next = t.interviews.all > 0 ? 'You are getting interviews, so keep the same kind of jobs.'
    : t.reached.all >= ENOUGH ? `${t.reached.all} applications and no interview yet. More of the same will not help: it is time to change the resume or the kind of jobs.`
      : t.reached.week === 0 ? `Nothing was sent this week, so no one can call you.${t.todo ? ` ${t.todo} good jobs from this week wait in this chat. Pick three and apply today.` : ''}`
        : `${ENOUGH - t.reached.all} more applications will show whether your resume works.`;
  return [
    '📊 How it is going', '',
    line('📨 Companies reached', t.reached), `     ${t.forms.all} on their page, ${t.emails.all} by email`,
    line('📞 Interviews', t.interviews), `👎 Rejected: ${t.rejected}`, `⏳ No result yet: ${t.waiting}`, '', next,
    ...(t.open.length ? ['', 'Did any of these answer? Tap it.'] : []),
  ].join('\n');
}
