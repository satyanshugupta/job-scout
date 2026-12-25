import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadConfig, unknownTags } from '../src/config.ts';
import { checkJob, locationFit, yearsRequired } from '../src/filter.ts';
import { toLpa } from '../src/salary.ts';
import { scoreJob } from '../src/score.ts';
import { findTech } from '../src/tech.ts';
import type { Job } from '../src/types.ts';

const { profile, settings } = loadConfig('examples/private', new Date('2026-12-25'));
const base: Job = {
  id: 't', source: 'Test', company: 'Good Co', title: 'Full Stack Engineer', url: 'u', applyUrl: 'u',
  description: 'React, Node.js and TypeScript.', locations: ['India'], workplace: 'remote', employmentType: 'FullTime',
};
const check = (change: Partial<Job>) => checkJob({ ...base, ...change }, settings, new Date('2026-12-25'));

test('a plain remote India job passes and flags the missing salary', () => {
  assert.deepEqual(check({}), { ok: true, reasons: [], flags: ['Salary not listed'] });
});

test('real location strings from the boards', () => {
  const fit = (...locations: string[]) => locationFit({ ...base, locations }, settings.homeCountry);
  assert.equal(fit('Remote, Global'), 'yes');
  assert.equal(fit('Home based - Worldwide'), 'yes');
  assert.equal(fit('Home Based - APAC', 'Home based - EMEA'), 'yes');
  assert.equal(fit('Bangalore, India'), 'yes');
  assert.equal(fit('IN'), 'yes');
  assert.equal(fit('Remote'), 'unclear');
  assert.equal(fit('Remote, United States'), 'no');
  assert.equal(fit('Indiana'), 'no');
  assert.equal(fit('Remote - Berlin'), 'no');
});

test('drops jobs that break a hard rule', () => {
  assert.match(check({ company: 'Current Employer Private Limited' }).reasons.join(), /Blocked/);
  assert.match(check({ workplace: 'hybrid' }).reasons.join(), /Not remote/);
  assert.match(check({ workplace: 'unknown' }).reasons.join(), /Not stated as remote/);
  assert.match(check({ employmentType: 'Contractor' }).reasons.join(), /Not full time/);
  assert.match(check({ title: 'React Developer (Contract)' }).reasons.join(), /Not full time/);
  assert.match(check({ title: 'React Native Developer' }).reasons.join(), /Role/);
  assert.match(check({ description: '8+ years of experience in React' }).reasons.join(), /8\+ years/);
  assert.match(check({ postedAt: '2026-10-01T00:00:00Z' }).reasons.join(), /days ago/);
  assert.match(check({ locations: ['Remote'], description: 'You must be located in the US.' }).reasons.join(), /another country/);
});

test('a company that only shares a word with a blocked one is not blocked', () => {
  assert.ok(check({ company: 'Current Labs' }).ok);
});

test('salary is compared by its top end, in lakh per year', () => {
  assert.deepEqual(toLpa({ min: 50_000, max: 60_000, currency: 'USD', period: 'annual' }, { USD: 90 }), { min: 45, max: 54 });
  assert.deepEqual(toLpa({ min: 150_000, currency: 'INR', period: 'monthly' }, {}), { min: 18, max: undefined });
  assert.equal(toLpa({ min: 1, currency: 'XYZ', period: 'annual' }, {}), undefined);
  assert.ok(check({ salary: { min: 1_500_000, max: 2_500_000, currency: 'INR', period: 'annual' } }).ok);
  assert.ok(!check({ salary: { min: 800_000, max: 1_900_000, currency: 'INR', period: 'annual' } }).ok);
});

test('years are read only when tied to experience', () => {
  assert.equal(yearsRequired('4-6 years of professional experience'), 4);
  assert.equal(yearsRequired('3+ yrs building APIs. 5+ years experience with JS.'), 5);
  assert.equal(yearsRequired('Founded 12 years ago.'), undefined);
});

test('technology names are not confused with each other', () => {
  assert.deepEqual([...findTech('JavaScript, React Native')], ['JavaScript', 'React Native']);
  assert.ok(!findTech('We go above and beyond, express yourself').has('Go'));
  assert.ok(!findTech('We go above and beyond, express yourself').has('Express.js'));
});

test('learning-only skills count as missing', () => {
  const s = scoreJob({ ...base, description: 'React and Python' }, profile, settings);
  assert.ok(s.missing.includes('Python') && s.matched.includes('React'));
});

test('the sample set keeps exactly the three good jobs', () => {
  const jobs = JSON.parse(readFileSync('test/fixtures/jobs.json', 'utf8')) as Job[];
  const kept = jobs.filter((j) => checkJob(j, settings).ok && scoreJob(j, profile, settings).total >= settings.minScore);
  assert.deepEqual(kept.map((j) => j.id), ['s1', 's2', 's3']);
});

test('example profile only uses tags the matcher knows', () => assert.deepEqual(unknownTags(profile), []));
