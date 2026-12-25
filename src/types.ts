export type Workplace = 'remote' | 'hybrid' | 'onsite' | 'unknown';
export type Period = 'hourly' | 'weekly' | 'fortnightly' | 'monthly' | 'annual';

export interface Salary {
  min?: number;
  max?: number;
  currency: string;
  period: Period;
}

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
  titleExclude: string[];
  maxYearsRequired: number;
  myYears: number;
  maxAgeDays: number;
  minScore: number;
  dailyLimit: number;
  maxAiCallsPerDay: number;
  searches: string[];
  searchPages: number;
  boards: { greenhouse: string[]; lever: string[]; ashby: string[] };
}

export interface Verdict {
  ok: boolean;
  /** Why the job was dropped. */
  reasons: string[];
  /** Things a person should check before applying. */
  flags: string[];
}

export interface Score {
  total: number;
  matched: string[];
  missing: string[];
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
