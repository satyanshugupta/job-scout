import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { parseAshby, parseGreenhouse, parseLever } from '../src/sources/boards.ts';
import { fetchHimalayas, parseHimalayas } from '../src/sources/himalayas.ts';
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
  const { settings } = loadConfig('examples/private');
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

test('scripts and tags never reach the text', () => {
  assert.equal(htmlToText('<script>alert(1)</script><p>Hi&nbsp;there</p>'), 'Hi there');
});
