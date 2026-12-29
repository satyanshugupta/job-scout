import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { contactIn } from '../src/email.ts';
import { checkJob } from '../src/filter.ts';
import { toLpa } from '../src/salary.ts';
import { greenhousePay, parseAshby, parseGreenhouse, parseLever } from '../src/sources/boards.ts';
import { fetchFreehire, fullFreehire, parseFreehire } from '../src/sources/freehire.ts';
import { fetchHackerNews, parseHit, readPay, remotePlace } from '../src/sources/hackernews.ts';
import { fetchHimalayas, parseHimalayas } from '../src/sources/himalayas.ts';
import { canAutoApply } from '../src/submit.ts';
import { htmlToText } from '../src/text.ts';

// Shapes follow each board's public documentation.
test('Himalayas', () => {
  const [job] = parseHimalayas({ jobs: [{
    guid: 'g1', title: 'UI  React Developer', companyName: 'Co', description: '<p>Build <b>React</b></p>', employmentType: 'Full Time',
    locationRestrictions: ['India'], minSalary: 30000, maxSalary: null, currency: 'USD', salaryPeriod: 'annual', pubDate: 1790807007, applicationLink: 'https://himalayas.app/x',
  }] });
  assert.equal(job!.title, 'UI React Developer');
  assert.equal(job!.description, 'Build React');
  assert.deepEqual(job!.salary, { min: 30000, max: undefined, currency: 'USD', period: 'annual' });
  assert.match(job!.postedAt!, /^2026-/);
});

test('Himalayas stops at an empty page and removes duplicates', async () => {
  const { settings } = loadConfig('examples/private', new Date('2026-12-25'));
  const urls: string[] = [];
  const jobs = await fetchHimalayas({ ...settings, searches: ['react', 'node'], searchPages: 5 }, async (url) => {
    urls.push(url);
    return url.endsWith('page=1') ? { jobs: [{ guid: 'same', title: 'T', companyName: 'C', applicationLink: 'u' }] } : { jobs: [] };
  }, 0);
  assert.equal(jobs.length, 1);
  assert.equal(urls.length, 4);
  assert.match(urls[0]!, /country=IN/);
});

test('Greenhouse unwraps escaped HTML and splits locations', () => {
  const [job] = parseGreenhouse('good-co', { jobs: [{
    id: 1, title: 'Engineer', absolute_url: 'https://x', location: { name: 'Home Based - APAC; Home based - EMEA' },
    content: '&lt;p&gt;React &amp;amp; Node&lt;/p&gt;', updated_at: '2026-12-01T00:00:00Z',
  }] });
  assert.equal(job!.description, 'React & Node');
  assert.equal(job!.company, 'Good Co');
  assert.deepEqual(job!.locations, ['Home Based - APAC', 'Home based - EMEA']);
});

test('Lever joins the description with its lists', () => {
  const [job] = parseLever('good-co', [{
    id: 'a', text: 'Dev', hostedUrl: 'h', applyUrl: 'h/apply', descriptionPlain: 'About', workplaceType: 'remote', createdAt: 1795004623857,
    categories: { location: 'India', allLocations: ['India', 'Pune'], commitment: 'Full-Time | Remote' },
    lists: [{ text: 'Requirements', content: '<li>React</li><li>Node</li>' }],
    salaryRange: { currency: 'INR', interval: 'per-month-salary', min: 200000, max: 250000 },
  }]);
  assert.match(job!.description, /Requirements\n- React\n- Node/);
  assert.equal(job!.salary!.period, 'monthly');
  assert.equal(job!.workplace, 'remote');
});

test('Ashby reads pay, skips unlisted jobs and falls back to isRemote', () => {
  const jobs = parseAshby('zap', { jobs: [
    { id: '1', title: 'Hidden', isListed: false, jobUrl: 'u' },
    { id: '2', title: 'Eng', jobUrl: 'u', location: 'India', secondaryLocations: [{ location: 'Remote, Global' }], isRemote: true, descriptionPlain: 'd',
      compensation: { summaryComponents: [{ compensationType: 'Salary', interval: '1 YEAR', currencyCode: 'USD', minValue: 60000, maxValue: 80000 }] } },
  ] });
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]!.workplace, 'remote');
  assert.deepEqual(jobs[0]!.locations, ['India', 'Remote, Global']);
  assert.equal(jobs[0]!.salary!.max, 80000);
});

// Shape taken from a live answer on 25 December 2026.
const raw = {
  public_slug: 'full-stack-engineer-good-1', source: 'lever', external_id: 'good:7ec3', url: '', apply_url: 'https://freehire.me/api/v1/go/full-stack-engineer-good-1?src=web',
  title: 'Full Stack Engineer', company: 'Good', location: 'India', description: '<div>Work across React, Next.js and</div>', countries: ['in'], regions: ['apac'], work_mode: 'remote',
  posted_at: '2026-12-24T10:35:44Z', created_at: '2026-12-16T12:05:25Z', employment_type: 'full_time',
  enrichment: { experience_years_min: 6, requirements: [{ text: 'Python', priority: 'required' }] }, reality: { class: 'likely-evergreen', age_days: 8 },
};

test('freehire: real age, hidden requirements, and a flag for always-open ads', () => {
  const [job] = parseFreehire({ data: [raw] }, 'IN');
  assert.equal(job!.form, 'lever');
  assert.equal(job!.postedAt, '2026-12-16T12:05:25Z', 'when it was first seen, not the refreshed date');
  assert.match(job!.description, /React, Next\.js[\s\S]*Python[\s\S]*6\+ years/);
  const { settings } = loadConfig('examples/private', new Date('2026-12-25'));
  const v = checkJob({ ...job!, description: 'React' }, settings, new Date('2026-12-25'));
  assert.ok(v.ok && v.flags.some((f) => f.includes('Always-open')));
  assert.ok(!checkJob({ ...job!, locations: ['Worldwide', 'United States'], workplace: 'hybrid' }, settings, new Date('2026-12-25')).ok);
});

test('freehire: reads pages until the end, and drops a job that has closed', async () => {
  const { settings } = loadConfig('examples/private', new Date('2026-12-25'));
  const urls: string[] = [];
  const jobs = await fetchFreehire(settings, async (u) => {
    urls.push(u);
    return { data: Array.from({ length: u.includes('offset=0') ? 100 : 3 }, (_, i) => ({ ...raw, public_slug: `${u.length}-${i}` })) };
  }, 0);
  assert.equal(jobs.length, 206);
  assert.match(urls[0]!, /work_mode=remote.*countries=in.*source=greenhouse%2Clever%2Cashby/);
  assert.match(urls[2]!, /agent\/jobs\/search.*source_exclude=greenhouse%2Clever%2Cashby.*skills=react/);
  const [other] = parseFreehire({ data: [{ ...raw, source: 'naukri', description: 'Remote role. React' }] }, 'IN', true);
  assert.deepEqual([other!.form, other!.site, other!.full], [undefined, 'Naukri', true]);
  assert.equal(canAutoApply(other!), false, 'only you may apply there');
  const vendor = checkJob({ ...other!, description: 'Share only your own bench candidates' }, settings, new Date('2026-12-25'));
  assert.match(vendor.reasons.join(), /staffing vendors/);
  const [job] = parseFreehire({ data: [raw] }, 'IN');
  const closed = await fullFreehire(job!, 'IN', async () => ({ data: { ...raw, closed_at: '2026-12-20T00:00:00Z' } }));
  assert.match(checkJob(closed, settings, new Date('2026-12-25')).reasons.join(), /No longer open/);
});

test('Greenhouse pay: full base range, ignoring total earnings and empty bands', () => {
  const band = (title: string, min: number, max: number) => ({ title, min_cents: min * 100, max_cents: max * 100, currency_type: 'USD' });
  assert.deepEqual(greenhousePay([band('Texas Pay Range', 143850, 174000), band('Newark, NJ Pay Range', 164850, 199500)]), { min: 143850, max: 199500, currency: 'USD', period: 'annual' });
  assert.equal(greenhousePay([band('Base pay range', 108120, 159000), band('Total on-target earnings', 180200, 265000)])!.max, 159000);
  assert.equal(greenhousePay([band('Pay', 1, 1)]), undefined);
});

test('an impossible salary means a wrong label, so it counts as unknown', () => {
  assert.equal(toLpa({ min: 200_000, max: 260_000, currency: 'USD', period: 'hourly' }, { USD: 92 }), undefined);
  assert.equal(toLpa({ min: 35, max: 58, currency: 'USD', period: 'annual' }, { USD: 92 }), undefined);
});

test('scripts and tags never reach the text', () => {
  assert.equal(htmlToText('<script>alert(1)</script><p>Hi&nbsp;there</p>'), 'Hi there');
});

// Invented ads in the shapes people really use in the thread.
const { settings: hn } = loadConfig('examples/private', new Date('2026-12-25'));
const hit = (comment_text: string, more = {}) => ({ objectID: '7', parent_id: 1, created_at: '2026-12-20T00:00:00Z', comment_text, ...more });
const ad = (text: string, more = {}) => parseHit(hit(text, more), 1, hn);

test('Hacker News: one line becomes a job, with the address and the link', () => {
  const j = ad('Good Desk (YC S20) | Software Engineer, Student Engineer (part-time) | REMOTE (US or anywhere) | Full-time and part-time | $76k-98k &#x2F; $22-27&#x2F;h | <a href="https:&#x2F;&#x2F;good.dev&#x2F;a-long-path" rel="nofollow">https:&#x2F;&#x2F;good.dev&#x2F;a-lo...</a><p>We use TypeScript, Node.js and React.<p>Email your CV to hiring [at] good [dot] dev')!;
  assert.deepEqual([j.company, j.title, j.locations, j.employmentType, j.url], ['Good Desk', 'Software Engineer', ['US or anywhere'], 'Full time', 'https://news.ycombinator.com/item?id=7']);
  assert.deepEqual(j.salary, { min: 76000, max: 98000, currency: 'USD', period: 'annual' });
  assert.match(j.description, /good\.dev\/a-long-path[\s\S]*\nWe use TypeScript/);
  assert.equal(contactIn(j), 'hiring@good.dev');
  const v = checkJob(j, hn, new Date('2026-12-25'));
  assert.ok(v.ok, v.reasons.join());
  assert.match(v.flags.join(), /check that the company is real/);
  assert.equal(contactIn({ ...j, description: 'Send 3 links to priya.k at gmail dot com. Look at good dot dev' }), 'priya.k@gmail.com');
});

test('Hacker News: replies, people looking for work, closed and office ads are left out', () => {
  assert.equal(ad('Co | React Developer | REMOTE | Full-time', { parent_id: 5 }), undefined);
  assert.equal(ad('SEEKING WORK | React Developer | Remote'), undefined);
  assert.equal(ad('Location: Pune<p>Remote: yes<p>React'), undefined);
  assert.equal(ad('APPLICATIONS CLOSED<p>Co | React Developer | REMOTE | Full-time'), undefined);
  assert.equal(ad('Co | React Developer | Berlin, ONSITE | Full-time'), undefined);
  assert.equal(ad('Co | Sales Lead | REMOTE | Full-time'), undefined);
});

test('Hacker News: where a remote person may live', () => {
  const cases: [string, string[]][] = [
    ['REMOTE', []], ['Remote (US, Canada)', ['US, Canada']], ['Remote, US only', ['US']], ['100% US Remote', ['US']], ['REMOTE (India/Japan)', ['India/Japan']],
    ['HYBRID (Berlin) or REMOTE (CET ±2h)', []], ['REMOTE (6+ hours overlap with CET)', []], ['Athens, Greece / REMOTE', []], ['NYC OR REMOTE', []],
    ['REMOTE (Worldwide: US / Canada / UK)', ['US / Canada / UK']], ['Remote-first within Los Angeles', ['within Los Angeles']], ['REMOTE worldwide', ['worldwide']],
  ];
  for (const [part, want] of cases) assert.deepEqual(remotePlace(part), want, part);
  const fits = (where: string) => checkJob(ad(`Co | React Developer | ${where} | Full-time<p>React`)!, hn, new Date('2026-12-25'));
  for (const ok of ['REMOTE', 'REMOTE (India)', 'REMOTE, ALMOST ANYWHERE', 'Remote (global; London hub preferred)']) assert.ok(fits(ok).ok, ok);
  for (const no of ['REMOTE (US)', 'Remote (EU/LatAm/US)', 'REMOTE (Worldwide: US / Canada)', 'Remote (anywhere in the US)', 'Remote, US only']) assert.equal(fits(no).ok, false, no);
  assert.equal(ad('Co | React Developer | REMOTE | Full-time (Contractor)<p>x')!.employmentType, 'Full-time (Contractor)');
});

test('Hacker News: pay in the ways people write it', () => {
  const cases: [string, object | undefined][] = [
    ['₹12–18 LPA', { min: 1_200_000, max: 1_800_000, currency: 'INR', period: 'annual' }],
    ['US: $20/hr + equity; India: USD 1,500/month', { min: 1500, max: undefined, currency: 'USD', period: 'monthly' }],
    ['€150K-€200K + Equity', { min: 150_000, max: 200_000, currency: 'EUR', period: 'annual' }],
    ['90k € to 105k €', { min: 90_000, max: 105_000, currency: 'EUR', period: 'annual' }],
    ['$170-200K + 15% Bonus', { min: 170_000, max: 200_000, currency: 'USD', period: 'annual' }],
    ['$100K–$120K CAD base', { min: 100_000, max: 120_000, currency: 'CAD', period: 'annual' }],
    ['$90,000 - $150,000 USD', { min: 90_000, max: 150_000, currency: 'USD', period: 'annual' }],
    ['$80k to $160k + equity', { min: 80_000, max: 160_000, currency: 'USD', period: 'annual' }],
    ['Raised $20M', undefined], ['Equity + R$ 30,000', undefined],
  ];
  for (const [text, want] of cases) assert.deepEqual(readPay(text, 'India'), want, text);
});

test('Hacker News: reads the newest threads, and uses a form link only when there is one', async () => {
  const urls: string[] = [];
  const story = (id: string, title: string, created_at: string) => ({ objectID: id, title, created_at });
  const form = 'https://jobs.ashbyhq.com/co/4c4e2ae8-fc8d-489e-831a-fce3a10dfdfe';
  const jobs = await fetchHackerNews(hn, async (u) => {
    urls.push(u);
    if (u.includes('author_whoishiring')) return { hits: [story('3', 'Ask HN: Who is hiring? (January 2027)', '2027-01-01T16:00:00Z'), story('2', 'Ask HN: Who wants to be hired? (December 2026)', '2026-12-01T16:00:00Z'), story('1', 'Ask HN: Who is hiring? (December 2026)', '2026-12-01T16:00:00Z'), story('0', 'Ask HN: Who is hiring? (November 2026)', '2026-11-02T16:00:00Z')] };
    return { hits: u.includes('story_3') ? [hit(`Co | React Developer | REMOTE | Full-time<p>${form}`, { parent_id: 3 })] : [hit(`B | React Developer | REMOTE | Full-time<p>${form} and ${form.replace('4c4e', '5c5e')}`)] };
  }, Date.parse('2027-01-02'), 0);
  assert.equal(urls.length, 3);
  assert.deepEqual(jobs.map((j) => [j.company, canAutoApply(j)]), [['Co', true], ['B', false]]);
});

test('a job for listed countries is not open to all, even when the index calls it global', () => {
  const [job] = parseFreehire({ data: [{ ...raw, countries: ['ph'], regions: ['apac', 'global'], location: '' }] }, 'IN');
  assert.deepEqual(job!.locations, []);
  assert.deepEqual(parseFreehire({ data: [{ ...raw, countries: [], regions: ['global'], location: '' }] }, 'IN')[0]!.locations, ['Worldwide']);
});
