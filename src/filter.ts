import { formatLpa, toLpa } from './salary.ts';
import { companyKey } from './text.ts';
import type { Job, Settings, Verdict } from './types.ts';

type Fit = 'yes' | 'no' | 'unclear';

const OPEN_TO_ALL = /\b(worldwide|global(?:ly)?|anywhere|apac|asia(?:[\s-]pacific)?)\b/i;
const FILLER = /\b(remote|fully|100|home|based|work|from|wfh|first|only|distributed|flexible|multiple|locations?)\b|[^a-z]/gi;

export function locationFit(job: Job, home: Settings['homeCountry']): Fit {
  if (job.locations.length === 0) return job.emptyMeansWorldwide ? 'yes' : 'unclear';
  const local = new RegExp(`\\b(${[home.name, ...home.cities].join('|')})\\b`, 'i');
  const fits = job.locations.map((place): Fit => {
    if (place.trim() === home.code || local.test(place) || OPEN_TO_ALL.test(place)) return 'yes';
    return place.replace(FILLER, '') === '' ? 'unclear' : 'no';
  });
  return fits.includes('yes') ? 'yes' : fits.includes('unclear') ? 'unclear' : 'no';
}

const ELSEWHERE = '(?:the\\s+)?(?:US|U\\.S\\.|USA|United States|UK|United Kingdom|Canada|EU|European Union|Europe|Australia)\\b';
const RESTRICTED = new RegExp(
  [
    `(?:based|located|resid(?:e|ing)|live|living)\\s+(?:in|within)\\s+${ELSEWHERE}`,
    `(?:authori[sz]ed|eligible|right|authori[sz]ation)\\s+to\\s+work\\s+in\\s+${ELSEWHERE}`,
    '(?:US|U\\.S\\.)\\s+(?:citizens?|persons?)\\b',
    '\\b(?:US|USA|UK|EU)[\\s-](?:only|based)\\b',
    '\\b(?:US|U\\.S\\.)\\s+work\\s+authori[sz]ation\\b',
    '\\bW-?2\\s+(?:role|position|employee|only)',
  ].join('|'),
);

/** The largest "N+ years" the ad ties to experience. */
export function yearsRequired(text: string): number | undefined {
  let most: number | undefined;
  const pattern = /(\d{1,2})\s*(?:\+|(?:-|–|to)\s*\d{1,2}\+?)?\s*(?:years?|yrs?)\b(?=[^.\n]{0,60}\b(?:experience|building|developing|working|hands-on)\b)/gi;
  for (const m of text.matchAll(pattern)) {
    const n = Number(m[1]);
    if (n <= 15 && (most === undefined || n > most)) most = n;
  }
  return most;
}

/** `stackFits` lets an unusual job title through when the technology and the listed pay are right. */
export function checkJob(job: Job, s: Settings, now = new Date(), stackFits = false): Verdict {
  const reasons: string[] = [];
  const flags: string[] = [];
  const matches = (patterns: string[]) => patterns.some((p) => new RegExp(p, 'i').test(job.title));

  const key = companyKey(job.company);
  if (s.blockedCompanies.some((c) => ` ${key} `.includes(` ${companyKey(c)} `))) reasons.push('Blocked company');

  const lpa = toLpa(job.salary, s.fxToInr);
  const top = lpa?.max ?? lpa?.min;
  if (matches(s.titleNever)) reasons.push('Level or type of role does not fit');
  else if (matches(s.titleExclude) || !matches(s.titleInclude)) {
    if (stackFits && top !== undefined && top >= s.minSalaryLpa) flags.push('Different job title, but your stack and pay match');
    else reasons.push('Role does not match');
  }

  if (/part|contract|temp|intern|freelance|volunteer/i.test(`${job.employmentType ?? ''}`)) {
    reasons.push(`Not full time (${job.employmentType})`);
  } else if (/\b(contract(?:or|ual)?|freelance|part[\s-]time)\b/i.test(job.title)) {
    reasons.push('Not full time (from the title)');
  } else if (!job.employmentType) {
    flags.push('Employment type not stated');
  }

  const where = `${job.title} ${job.locations.join(' ')}`;
  const officeWords = /\b(hybrid|on-?site|work from office|WFO|in-office)\b/i;
  if (job.workplace === 'hybrid' || job.workplace === 'onsite' || officeWords.test(where)) {
    reasons.push('Not remote');
  } else if (job.workplace === 'unknown' && !/\b(remote|home[\s-]based|worldwide)\b/i.test(where)) {
    if (/\b(remote|work from home)\b/i.test(job.description)) flags.push('Confirm it is fully remote');
    else reasons.push('Not stated as remote');
  }
  if (officeWords.test(job.description) && !reasons.includes('Not remote')) flags.push('Ad mentions office or hybrid work');

  const fit = locationFit(job, s.homeCountry);
  if (fit === 'no') reasons.push(`Not open to ${s.homeCountry.name} (${job.locations.slice(0, 3).join('; ')})`);
  if (fit === 'unclear') flags.push(`Not clear if ${s.homeCountry.name} is allowed`);
  if (fit !== 'no' && RESTRICTED.test(job.description)) {
    const saysHome = job.locations.some((l) => l.trim() === s.homeCountry.code || new RegExp(s.homeCountry.name, 'i').test(l));
    if (saysHome) flags.push('Ad also mentions a location restriction');
    else reasons.push('Ad limits the role to another country');
  }

  if (top === undefined) flags.push('Salary not listed');
  else if (top < s.minSalaryLpa) reasons.push(`Pays ${formatLpa(lpa)}`);

  const years = yearsRequired(job.description);
  if (years !== undefined && years > s.maxYearsRequired) reasons.push(`Asks for ${years}+ years`);
  else if (years !== undefined && years > s.myYears) flags.push(`Asks for ${years}+ years`);

  if (/bench (?:candidates?|resources?|profiles?)|(?:submit|shar)(?:ting|ing) (?:any|each|the) (?:candidate'?s? )?(?:profiles?|resumes?)|vendors? only|corp[\s-]to[\s-]corp/i.test(job.description)) reasons.push('For staffing vendors, not for applicants');

  if (job.closed) reasons.push('No longer open');
  if (job.source === 'Hacker News') flags.push('Anyone can post there, so check that the company is real');
  if (job.evergreen) flags.push('Always-open ad, may not be a real vacancy');

  if (job.postedAt) {
    const age = (now.getTime() - Date.parse(job.postedAt)) / 86_400_000;
    if (age > s.maxAgeDays) reasons.push(`Posted ${Math.round(age)} days ago`);
  }
  return { ok: reasons.length === 0, reasons, flags };
}
