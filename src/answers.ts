/**
 * Decides what to put in one form field. Pure logic, no browser.
 * The rule that matters most: when it is not sure, it asks. It never guesses.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Skills } from './skills.ts';
import { findTech } from './tech.ts';
import type { Job, Profile } from './types.ts';

export interface Answers {
  experienceSince: string;
  noticeDays: number;
  currentCtcLpa: number | null;
  expectedCtcLpa: number | null;
  workCountry: string;
  authorisedInWorkCountry: boolean | null;
  openToRelocate: boolean | null;
  anyTimeZone: boolean | null;
  /** Years per technology today. 0.5 is six months, 2.9 is "almost 3". null means ask me. */
  skillYears: Record<string, number | null>;
}

/**
 * How answers.json stores one skill:
 *   { "since": "2023-12" }                      still using it, so it grows by itself
 *   { "since": "2022-07", "until": "2023-07" }  used in the past
 *   { "months": 6 }                             used in the past, exact dates not kept
 *   null                                        ask me
 */
export type SkillTime = { since: string; until?: string } | { months: number } | null;

/** Whole months between two dates, in years. Whole months, so it never runs ahead of the truth. */
export function yearsBetween(since: string, until: Date): number {
  const from = new Date(since);
  if (Number.isNaN(from.getTime())) throw new Error(`"${since}" is not a date like 2023-12`);
  const months = (until.getFullYear() - from.getUTCFullYear()) * 12 + until.getMonth() - from.getUTCMonth() - (until.getDate() < from.getUTCDate() ? 1 : 0);
  return Math.max(0, months) / 12;
}

export function skillYears(skills: Record<string, SkillTime>, now = new Date()): Record<string, number | null> {
  return Object.fromEntries(Object.entries(skills).map(([name, t]) => {
    if (t === null) return [name, null];
    if ('months' in t) return [name, t.months / 12];
    return [name, yearsBetween(t.since, t.until ? new Date(t.until) : now)];
  }));
}

export type Kind = 'text' | 'number' | 'textarea' | 'select' | 'radio' | 'checkbox' | 'checkboxes' | 'buttons' | 'combobox' | 'file';

export interface Field {
  kind: Kind;
  label: string;
  required: boolean;
  options?: string[];
}

export type Decision =
  | { do: 'fill'; value: string }
  /** Several choices from a "select all that apply" list. */
  | { do: 'tick'; values: string[] }
  | { do: 'ask'; why: string }
  /** For you alone: secrets, personal details and legal consent. Never asked for or stored. */
  | { do: 'leave'; why: string; consent?: boolean };

export interface Context {
  profile: Profile;
  answers: Answers;
  job: Job;
  learned: Record<string, string>;
  /** true: you saw this form and tapped ✅. 'notices': tick only plain privacy and "my answers are true" boxes. */
  agree?: boolean | 'notices';
  now?: Date;
}

const SECRET = /password|passcode|\botp\b|one[\s-]time|verification code|captcha|aadhaa?r|\bpan\b|passport|social security|\bssn\b|national id|\bbank|account number|card number|\bcvv\b|\bdob\b|\bbirth/i;
const PERSONAL = /\bgender|\bsex\b|\brace\b|ethnic|hispanic|latin[oax]\b|veteran|disabilit|pronoun|religio|\bcaste|sexual|orientation|marital|\bage\b|\bmedical|\bhealth condition/i;
const CONSENT = /\bi (?:agree|consent|accept|certify|confirm|acknowledge|understand|declare)|terms (?:of|and|&)|privacy (?:policy|notice)|\bgdpr\b|your (?:understanding and )?agreement|personal data/i;

const NOTICE = /privacy|\bgdpr\b|personal data|data protection|(?:true|accurate|correct|truthful)/i;
const HEAVY = /arbitrat|non-?compete|background check|drug|terms (?:of|and|&)|waive|marketing|newsletter|sms|text message/i;

export const isPersonal = (label: string) => PERSONAL.test(label);

export const normalise = (label: string) => label.toLowerCase().replace(/[^a-z0-9+#]+/g, ' ').trim();

export function yearsAsText(n: number): string {
  if (n > 0 && n < 1) return `${Math.round(n * 12)} months`;
  const whole = Math.floor(n);
  if (n - whole >= 0.75) return `almost ${whole + 1} years`;
  return `${whole} year${whole === 1 ? '' : 's'}`;
}

/** Does "3-5 years", "5+", "More than 2 years" or "Less than 1 year" describe n truthfully? */
function describes(option: string, n: number): boolean {
  const s = option.toLowerCase();
  const [low, high] = (s.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  if (/^\s*(none|no experience)\b/.test(s)) return n === 0;
  if (low === undefined) return false;
  if (high !== undefined) return n >= low && n <= high;
  if (/up to/.test(s)) return n <= low;
  if (/less than|under|below|</.test(s)) return n < low;
  if (/more than|over|above|>/.test(s)) return n > low;
  if (/\+|or more|at least/.test(s)) return n >= low;
  return n >= low && n < low + 1;
}

const ask = (why: string): Decision => ({ do: 'ask', why });
const fill = (value: string): Decision => ({ do: 'fill', value });

function pick(options: string[], test: (o: string) => boolean, why: string): Decision {
  const hits = options.filter(test);
  return hits.length === 1 ? fill(hits[0]!) : ask(why);
}

function yesNo(f: Field, value: boolean | null, why: string): Decision {
  if (value === null) return ask(why);
  if (!f.options) return f.kind === 'text' ? fill(value ? 'Yes' : 'No') : ask(why);
  return pick(f.options, (o) => (value ? /^\s*yes\b/i : /^\s*no\b/i).test(o), why);
}

function years(f: Field, n: number | null | undefined, what: string): Decision {
  if (n == null) return ask(`Years of ${what} are not in answers.json`);
  if (f.options) {
    return pick(f.options, (o) => describes(o, n), `Several choices could fit ${yearsAsText(n)} of ${what}`);
  }
  return fill(f.kind === 'number' ? String(Math.floor(n)) : yearsAsText(n));
}

function salary(f: Field, lpa: number | null): Decision {
  if (lpa === null) return ask('This pay figure is not in answers.json');
  if (/month|hour|week|\busd\b|\$|dollar|\beur\b|€|\bgbp\b|£/i.test(f.label)) return ask(`The form uses a different pay unit. Yours is ₹${lpa} LPA`);
  if (f.options) return pick(f.options, (o) => o.replace(/[^\d.]/g, '') === String(lpa), `Choose the option for ₹${lpa} LPA`);
  if (/\blpa\b|lakh|lac\b/i.test(f.label)) return fill(String(lpa));
  if (/\binr\b|₹|rupee/i.test(f.label)) return fill(String(lpa * 100_000));
  return f.kind === 'number' ? ask(`The unit is not clear. Yours is ₹${lpa} LPA`) : fill(`₹${lpa} LPA`);
}

function text(f: Field, value: string | undefined, why: string): Decision {
  if (!value) return ask(why);
  if (!f.options) return fill(value);
  return pick(f.options, (o) => normalise(o) === normalise(value) || normalise(o).startsWith(`${normalise(value)} `), why);
}

export function decide(f: Field, c: Context): Decision {
  const l = f.label;
  const { profile: p, answers: a } = c;
  if (SECRET.test(l)) return { do: 'leave', why: 'Private detail' };
  const saved = c.learned[normalise(l)];
  if (PERSONAL.test(l)) {
    if (!f.required) return { do: 'leave', why: 'Personal question, your choice' };
    return saved === undefined ? ask('A personal question the form insists on. Pick "prefer not to say" if it is there and you like that better.') : text(f, saved, `Your saved answer "${saved}" is not one of the choices`);
  }
  if (CONSENT.test(l)) {
    const agree = c.agree === true || (c.agree === 'notices' && NOTICE.test(l) && !HEAVY.test(l));
    if (agree && f.required && f.kind === 'checkbox') return fill('agree');
    if (agree && f.required && f.options) return pick(f.options, (o) => /^\s*(yes\b|i (agree|consent|accept|acknowledge)|agree|accept)/i.test(o), 'Read it and agree yourself');
    return { do: 'leave', why: 'Read it and agree yourself', consent: f.kind === 'checkbox' || !!f.options };
  }
  if (f.kind === 'checkbox') {
    if (f.required && saved === undefined) return ask('The form wants this box ticked. Say yes only if it is true.');
    return f.required && /^y/i.test(saved!) ? fill('yes') : { do: 'leave', why: 'Tick it yourself if it applies' };
  }

  if (f.kind === 'file') {
    if (/auto-?\s?fill|parse|import/i.test(l)) return { do: 'leave', why: 'Autofill tool, not the resume box' };
    return /resume|curriculum|\bcv\b/i.test(l) ? fill('resume') : { do: 'leave', why: 'Not the resume' };
  }

  if (saved !== undefined && f.kind !== 'checkboxes') return text(f, saved, `Your saved answer "${saved}" is not one of the choices`);

  if (f.kind === 'checkboxes') {
    const told = c.learned[normalise(l)]?.split('\n').filter((v) => f.options?.includes(v));
    if (told?.length) return { do: 'tick', values: told };
    const known = (o: string) => {
      const tech = [...findTech(o)];
      return tech.length > 0 && tech.every((t) => (a.skillYears[t] ?? 0) > 0);
    };
    const unsure = (f.options ?? []).filter((o) => [...findTech(o)].some((t) => a.skillYears[t] === null));
    if (!/language|technolog|framework|tool|skill|stack|database|cloud/i.test(l) || unsure.length) return ask('Choose all that apply');
    const values = (f.options ?? []).filter(known);
    return values.length ? { do: 'tick', values } : ask('Choose all that apply');
  }

  const [first = '', ...rest] = p.name.split(' ');
  const link = (host: string) => p.contact.links.find((u) => u.includes(host));

  if (/e-?mail/i.test(l)) return text(f, p.contact.email, 'Email');
  if (/phone|mobile|contact number|whatsapp/i.test(l)) return f.options ? ask('Choose the country code') : fill(p.contact.phone);
  if (/linked\s?in/i.test(l)) return text(f, link('linkedin.com'), 'No LinkedIn link in your profile');
  if (/git\s?hub/i.test(l)) return text(f, link('github.com'), 'No GitHub link in your profile');
  if (/portfolio|website|personal site/i.test(l)) return ask('No portfolio link in your profile');
  if (/\b(first|given)\s+name|name you(?:'|’)?d prefer/i.test(l)) return fill(first);
  if (/\b(last|family)\s+name|surname/i.test(l)) return fill(rest.join(' '));
  if (/^(?:your\s+)?(?:full\s+|legal\s+|candidate\s+)*name\b(?!.*\b(?:company|employer|reference|referr))/i.test(l.trim())) return fill(p.name);
  if (/current\s+(?:company|employer|organi[sz]ation)/i.test(l)) return text(f, p.employment.company, 'Current company');
  if (/current\s+(?:job\s+)?(?:title|role|designation|position)/i.test(l)) return text(f, p.headline, 'Current title');

  if (/notice\s+period|how soon|when can you (?:start|join)|earliest.*(?:start|join)/i.test(l)) {
    if (f.options) return pick(f.options, (o) => new RegExp(`(^|\\D)${a.noticeDays}\\s*days?`, 'i').test(o) && !/more|over|\+|>|\d\s*(?:-|–|to)\s*\d/i.test(o), `Your notice period is ${a.noticeDays} days`);
    return fill(f.kind === 'number' ? String(a.noticeDays) : `${a.noticeDays} days`);
  }
  if (/salary|\bctc\b|compensation|\bpay\b|remuneration/i.test(l)) {
    const current = /current|present|existing|last drawn/i.test(l);
    const expected = /expect|desired|target|require|looking for/i.test(l);
    if (current === expected) return ask('Not clear if this means current or expected pay');
    if (current && !f.required) return { do: 'leave', why: 'Current pay is optional here, so it stays blank' };
    return salary(f, current ? a.currentCtcLpa : a.expectedCtcLpa);
  }

  if (/years?\b/i.test(l) && /experience|how many|using|worked/i.test(l)) {
    // "AWS Lambda" also contains "AWS", so keep only the more specific name.
    const all = [...findTech(l)];
    const tech = all.filter((t) => t !== 'AWS' || !all.some((o) => /^(AWS|Amazon) \w/.test(o)));
    if (tech.length) {
      const missing = tech.filter((t) => a.skillYears[t] == null);
      if (missing.length) return years(f, null, missing.join(' and '));
      // Several technologies in one question: the smallest number is true for all of them.
      return years(f, Math.min(...tech.map((t) => a.skillYears[t]!)), tech.join(' and '));
    }
    if (/\b(total|overall|professional|software|full[\s-]?stack|web)\b/i.test(l) && !/lead|manag|mentor|mobile|data|devops|cloud|\bai\b/i.test(l)) {
      return years(f, yearsBetween(a.experienceSince, c.now ?? new Date()), 'experience');
    }
    return ask('Years for this area are not in answers.json');
  }

  const home = new RegExp(`\\b${a.workCountry}\\b`, 'i');
  // "Sponsorship to stay where you live now" is about your own country.
  if (/sponsor/i.test(l) && (home.test(l) || /current (?:location|country)|where you (?:live|reside)|remain in/i.test(l))) {
    return yesNo(f, a.authorisedInWorkCountry === null ? null : !a.authorisedInWorkCountry, 'Sponsorship');
  }
  if (/sponsor/i.test(l)) return ask('Sponsorship depends on the country, so check the wording');
  if (/authori[sz]ed|legally|right to work|eligible to work|work permit/i.test(l)) {
    return home.test(l) ? yesNo(f, a.authorisedInWorkCountry, 'Work authorisation') : ask(`It does not say ${a.workCountry}, so check the country`);
  }
  if (/relocat/i.test(l)) return yesNo(f, a.openToRelocate, 'Relocation is not in answers.json');
  if (/time\s?zone|overlap|shift|working hours/i.test(l)) return yesNo(f, a.anyTimeZone, 'Check the hours it asks for');
  if (/^(?:current\s+)?country(?: of residence)?\W*$|country of residence|(?:which|what) country (?:do|are|will) you/i.test(l.trim())) return text(f, a.workCountry, 'Country');
  if (/^(?:your\s+)?(?:current\s+)?(?:city|location)\b|what city|where (?:are you|do you) (?:based|located|live|reside)/i.test(l.trim())) return text(f, p.contact.location, `You are in ${p.contact.location}`);
  if (/how(?:'|’)?d(?:id)? you (?:hear|find)|where did you (?:hear|find)/i.test(l)) {
    if (f.options) return pick(f.options, (o) => normalise(o) === normalise(c.job.source) || /\bjob (?:board|site)\b/i.test(o), 'Choose where you found it');
    return fill(`${c.job.source} job board`);
  }

  return ask('New question');
}

export function loadAnswers(dir: string, now = new Date()): Answers {
  const path = join(dir, 'answers.json');
  if (!existsSync(path)) throw new Error(`Missing ${path}. Copy it from examples/private and fill it in.`);
  const a = JSON.parse(readFileSync(path, 'utf8')) as Partial<Answers> & { skills?: Record<string, SkillTime> };
  const told = Object.fromEntries(Object.entries(new Skills(dir).told).map(([name, t]) => [name, t.time]));
  if (a.skills) a.skillYears = skillYears({ ...a.skills, ...told }, now);
  if (!a.skillYears || !a.noticeDays || !a.workCountry || Number.isNaN(Date.parse(a.experienceSince ?? ''))) {
    throw new Error(`${path} is an old version or incomplete. Compare it with examples/private/answers.json.`);
  }
  return a as Answers;
}

const NAMED = /\b(India|US|U\.S\.|USA|United States|UK|United Kingdom|Canada|EU|European Union|Europe|Australia|Germany|Singapore|Ireland|Netherlands)\b/;

/**
 * Long answers are about one company, and pay depends on the job, so those are asked every time.
 * Work rights are remembered only when the question itself names the country.
 */
export const isReusable = (f: Field) =>
  f.kind !== 'textarea' && !/salary|\bctc\b|compensation|\bpay\b/i.test(f.label) &&
  (!/sponsor|visa|authori[sz]ed|legally|right to work|eligible to work/i.test(f.label) || NAMED.test(f.label));

/** Short answers you typed before, reused when the same question comes up. */
export class Memory {
  readonly saved: Record<string, string>;
  #path: string;
  constructor(dir: string) {
    this.#path = join(dir, 'learned.json');
    this.saved = existsSync(this.#path) ? (JSON.parse(readFileSync(this.#path, 'utf8')) as Record<string, string>) : {};
  }
  add(label: string, value: string): void {
    this.saved[normalise(label)] = value;
    this.#write();
  }
  forget(label: string): void {
    delete this.saved[normalise(label)];
    this.#write();
  }
  #write(): void {
    writeFileSync(this.#path, `${JSON.stringify(this.saved, null, 2)}\n`, { mode: 0o600 });
  }
}
