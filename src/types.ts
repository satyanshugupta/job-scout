export type Workplace = 'remote' | 'hybrid' | 'onsite' | 'unknown';
export type Period = 'hourly' | 'weekly' | 'fortnightly' | 'monthly' | 'annual';

export interface Salary {
  min?: number;
  max?: number;
  currency: string;
  period: Period;
}

export type FormSite = 'greenhouse' | 'lever' | 'ashby';

/** One job, in the same shape whichever board it came from. */
export interface Job {
  id: string;
  source: string;
  company: string;
  title: string;
  url: string;
  applyUrl: string;
  description: string;
  /** Places the candidate may be. Empty means the board gave none. */
  locations: string[];
  /** True when the board itself says an empty location list means "anywhere". */
  emptyMeansWorldwide?: boolean;
  workplace: Workplace;
  employmentType?: string;
  salary?: Salary;
  postedAt?: string;
  /** The site the ad is on, when it was found through an index. */
  site?: string;
  /** The whole ad was read, not a preview. */
  full?: boolean;
  /** The application form behind applyUrl, when the source says which system it is. */
  form?: FormSite;
  /** An address found outside the ad: in another ad of the company or on its website. */
  contact?: string;
  /** Always open, so often not a real vacancy. */
  evergreen?: boolean;
  closed?: boolean;
}

export type SkillLevel = 'professional' | 'exposure' | 'learning';

export interface Skill {
  name: string;
  group: string;
  level: SkillLevel;
}

export interface Bullet {
  text: string;
  tags: string[];
}

export interface Project {
  id: string;
  name: string;
  domain: string;
  stack: string[];
  /** Higher wins when two projects match a job equally well. */
  priority: number;
  bullets: Bullet[];
}

export interface Profile {
  name: string;
  headline: string;
  contact: { email: string; phone: string; location: string; links: string[] };
  summary: { base: string; focus: Bullet[] };
  employment: { company: string; period: string; titles: string[]; note?: string };
  skills: Skill[];
  projects: Project[];
  education: string[];
  languages: string[];
  /** Phrases that must never appear in a generated resume. */
  neverClaim: string[];
}

export interface Settings {
  minSalaryLpa: number;
  fxToInr: Record<string, number>;
  homeCountry: { name: string; code: string; cities: string[] };
  blockedCompanies: string[];
  titleInclude: string[];
  /** Not the preferred role. Still allowed when the stack matches and the listed pay is high enough. */
  titleExclude: string[];
  /** Never allowed, whatever the stack or pay. */
  titleNever: string[];
  maxYearsRequired: number;
  /** Worked out from answers.json when it is there. */
  myYears: number;
  maxAgeDays: number;
  minScore: number;
  dailyLimit: number;
  maxAiCallsPerDay: number;
  /** Jobs per search that only you can apply to. A short list you finish beats a long one you do not. */
  manualPerRun: number;
  searches: string[];
  searchPages: number;
  boards: { greenhouse: string[]; lever: string[]; ashby: string[] };
  auto: AutoSettings;
  /** When the always-on version looks for jobs. */
  schedule: { times: string[]; timeZone: string };
}

export interface AutoSettings {
  /** off: never touch forms. ask: fill in, show you, submit after your tap. on: submit by itself. */
  mode: 'off' | 'ask' | 'on';
  minScore: number;
  dailyMax: number;
  /** Days to wait before applying to the same company again. */
  companyGapDays: number;
  /** Recruiters that post for many employers, so the gap does not apply to them. */
  agencies: string[];
  /** In "on" mode, may it tick a required privacy notice for you? */
  agreeToPrivacyNotice: boolean;
}

/** The model's second opinion. It can only hold a job back, never push one through. */
export interface Fit {
  verdict: 'good' | 'weak' | 'no';
  reason: string;
}

export interface Verdict {
  ok: boolean;
  /** Why the job was dropped. */
  reasons: string[];
  /** Things a person should check before applying. */
  flags: string[];
  ai?: Fit;
}

export interface Score {
  total: number;
  matched: string[];
  missing: string[];
  /** Share of the ad's technologies you know, 0 to 1. */
  coverage: number;
}

export interface Resume {
  name: string;
  headline: string;
  contact: Profile['contact'];
  summary: string;
  skillGroups: { group: string; skills: string[] }[];
  learning: string[];
  employment: Profile['employment'];
  projects: { id: string; name: string; domain: string; stack: string[]; bullets: string[] }[];
  education: string[];
  languages: string[];
}
