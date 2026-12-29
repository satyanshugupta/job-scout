/** A short, true email about one job. You read it, add a line of your own and send it yourself. */
import { assertResumeIsSafe } from './guard.ts';
import { best, selectResume } from './tailor.ts';
import { findTech } from './tech.ts';
import { companyKey } from './text.ts';
import type { Job, Profile, Settings } from './types.ts';

/** Mailboxes that are not for applications. */
const WRONG_BOX = /^(no-?reply|do-?not-?reply|privacy|legal|support|help(desk)?|abuse|security|press|media|sales|billing|gdpr|dpo|compliance|grievance|accommodat\w*|accessib\w*|unsubscribe|webmaster|postmaster)\b/i;
/** Many ads print an address for something else, such as disability support or reporting fraud. */
const WRONG_REASON = /accommodat|disabilit|accessib|privacy|data protection|gdpr|fraud|scam|imperson|unsubscribe|suspicious/i;
const HIRING_BOX = /hr\b|career|job|talent|recruit|hiring|people|resume|\bcv\b|apply/i;
const JOB_SITES = /(^|\.)(example|naukri|foundit|indeed|linkedin|hirist|instahyre|shine|himalayas|freehire)\./i;
const FREE_MAIL = /@(gmail|yahoo|outlook|hotmail|rediffmail|proton|protonmail|icloud)\./i;

/** The address the ad itself gives for applications, if there is one. Addresses are never guessed or collected elsewhere. */
export function contactIn(job: Job, blocked: string[] = []): string | undefined {
  const text = job.description.replace(/\s*[[(]\s*at\s*[\])]\s*/gi, '@').replace(/\s*[[(]\s*dot\s*[\])]\s*/gi, '.')
    .replace(/\b(?!(?:apply|us|me|look|find|work|site|email|reach|contact|see|more)\b)([a-z0-9._+-]{2,40}) at ([a-z0-9-]{2,40}) dot ([a-z]{2,10})\b/gi, '$1@$2.$3');
  const never = blocked.map((b) => companyKey(b).split(' ')[0]!).filter((b) => b.length > 3);
  const found = [...text.matchAll(/[a-z0-9][a-z0-9._+-]{0,63}@(?:[a-z0-9-]+\.)+[a-z]{2,15}\b/gi)].filter((m) => {
    const [box = '', domain = ''] = m[0].toLowerCase().split('@');
    const sentence = `${text.slice(Math.max(0, m.index - 140), m.index).split(/\n|[.!?]\s/).at(-1)} ${text.slice(m.index + m[0].length, m.index + m[0].length + 80).split(/\n|[.!?]\s/)[0]}`;
    return !WRONG_BOX.test(box) && !JOB_SITES.test(domain) && !WRONG_REASON.test(sentence) && !never.some((b) => domain.includes(b));
  }).map((m) => m[0].toLowerCase());
  return found.find((a) => HIRING_BOX.test(a.split('@')[0]!)) ?? found[0];
}

/** The address to use for a job: the one in the ad, or one found elsewhere before. */
export const addressFor = (job: Job, blocked: string[] = []): string | undefined => contactIn(job, blocked) ?? job.contact;

/** The part of the ad that says how to apply by email, because many ask for something special. */
export function howToApply(job: Job, to: string): string | undefined {
  const box = to.split('@')[0]!;
  const lines = job.description.split('\n').map((l) => l.trim()).filter(Boolean);
  const at = lines.findIndex((l) => l.toLowerCase().includes(box) && /@|\bat\b/i.test(l));
  if (at < 0) return undefined;
  const text = lines[at]!.length < 60 ? [lines[at - 1], lines[at], lines[at + 1]].filter(Boolean).join(' ') : lines[at]!;
  const i = text.toLowerCase().indexOf(box);
  const start = Math.max(0, i - 200);
  return `${start ? '…' : ''}${oneLine(text.slice(start), 420)}`;
}

export const isFreeMail = (address: string) => FREE_MAIL.test(address);

const oneLine = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const MAIN = ['React', 'Node.js', 'TypeScript', 'Next.js', 'NestJS', 'JavaScript', 'Vue.js', 'PostgreSQL', 'AWS'];

export function writeEmail(job: Job, matched: string[], profile: Profile, settings: Settings): { subject: string; body: string } {
  const professional = new Set(profile.skills.filter((s) => s.level === 'professional').map((s) => s.name));
  const own = MAIN.filter((t) => professional.has(t));
  const fits = own.filter((t) => matched.includes(t));
  const tools = list((fits.length ? fits : own).slice(0, 3));
  const years = `${Math.floor(settings.myYears)}+ years`;
  const title = oneLine(job.title, 80);

  // The same project and lines that lead the resume made for this job.
  const top = selectResume(job, profile).projects[0];
  const project = top && profile.projects.find((p) => p.id === top.id);
  const lines = project ? best(project.bullets, findTech(`${job.title}\n${job.description}`), 2) : [];
  const about = [
    `I am a ${profile.headline} with ${years} of experience${tools ? `, and I work with ${tools}` : ''}.`,
    ...(project && lines.length ? [`My most relevant project is ${project.name} (${project.domain}):\n${lines.map((l) => `- ${l}`).join('\n')}`] : []),
    `I live in ${profile.contact.location} and am looking for a full-time remote role. My resume is attached.`,
  ];
  assertResumeIsSafe(about.join('\n'), profile.neverClaim); // no pay, no false claims

  const from = job.site ? ` on ${job.site}` : '';
  return {
    subject: oneLine(`${title}: ${years}${tools ? ` with ${tools}` : ''}`, 200),
    body: [
      'Hello,', `I saw your opening for ${title} at ${oneLine(job.company, 60)}${from}, and I would like to be considered.`, ...about,
      'Could we have a short call this week or next?', ['Thank you,', profile.name, profile.contact.phone, profile.contact.links[0]].filter(Boolean).join('\n'),
    ].join('\n\n'),
  };
}

export const writeFollowUp = (job: Job, profile: Profile): string =>
  `Hello,\n\nI wrote to you last week about the ${oneLine(job.title, 80)} role. Is it still open? I am still interested, and I am happy to send more details or join a short call.\n\nThank you,\n${profile.name}`;

/** An email waiting for your tap. `rev` goes up with every change, so an old "Send it" button cannot send an old text. */
export interface Draft { to?: string; who?: string; from?: 'ad' | 'other' | 'site' | 'hunter' | 'you'; /** The page it was found on. */ where?: string; subject: string; body: string; rev: number; message?: number }

/** Puts your own words right after the opening, where they are read. */
export function addLine(body: string, line: string): string {
  const parts = body.split('\n\n');
  parts.splice(Math.min(2, parts.length), 0, line.trim());
  return parts.join('\n\n');
}

/** What is remembered about an email you sent, so nobody is written to twice by accident. */
export interface Sent { key: string; at: string; to?: string; company: string; reminded?: boolean }

const REMIND_AFTER = 5 * 86_400_000;
/** One reminder, five days later, on a working day. */
export function dueForReminder(s: Sent, timeZone: string, now = new Date()): boolean {
  if (s.reminded || now.getTime() - Date.parse(s.at) < REMIND_AFTER) return false;
  return !/^(Sat|Sun)$/.test(new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short' }).format(now));
}
