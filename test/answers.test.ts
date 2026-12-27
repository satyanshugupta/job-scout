import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decide, isReusable, loadAnswers, skillYears, yearsAsText, yearsBetween, type Context, type Field } from '../src/answers.ts';
import { isHandsOff } from '../src/apply.ts';
import { loadConfig } from '../src/config.ts';

const dir = 'examples/private';
const c: Context = {
  profile: loadConfig(dir, new Date('2026-12-25')).profile, answers: loadAnswers(dir, new Date('2026-12-25')), learned: { 'what is your favourite editor': 'Vim' }, now: new Date('2026-12-25'),
  job: { id: 'j', source: 'Himalayas', company: 'C', title: 'T', url: 'u', applyUrl: 'u', description: '', locations: [], workplace: 'remote' },
};
const q = (label: string, more: Partial<Field> = {}) => {
  const d = decide({ kind: 'text', label, required: true, ...more }, c);
  return d.do === 'fill' ? d.value : d.do;
};

test('contact details', () => {
  assert.equal(q('First Name *'), 'Asha');
  assert.equal(q('Surname'), 'Example');
  assert.equal(q('Full name✱'), 'Asha Example');
  assert.equal(q('Name of a reference'), 'ask');
  assert.equal(q('Company name'), 'ask');
  assert.equal(q('E-mail address'), 'asha@example.com');
  assert.equal(q('Portfolio'), 'ask');
});

test('years never round up', () => {
  assert.equal(q('Years of experience with Docker', { kind: 'number' }), '1');
  assert.equal(q('How many years of experience with Docker?'), 'almost 2 years');
  assert.equal(q('Years of AWS Lambda experience'), '6 months');
  assert.equal(q('Years of experience with React and Node.js', { kind: 'number' }), '3');
  assert.equal(q('Years of NestJS experience'), 'ask');
  assert.equal(q('Years of Kotlin experience'), 'ask');
  assert.equal(q('Total years of experience', { kind: 'number' }), '5');
  assert.equal(q('Years of experience leading software teams'), 'ask');
  assert.equal(yearsAsText(1), '1 year');
});

test('experience grows by itself, but only for skills still in use', () => {
  const skills = { React: { since: '2023-12' }, 'Vue.js': { months: 12 }, Angular: { since: '2022-01', until: '2022-07' }, NestJS: null };
  const on = (d: string) => skillYears(skills, new Date(d));
  assert.deepEqual([on('2026-12-26').React, on('2026-12-26')['Vue.js'], on('2026-12-26').Angular, on('2026-12-26').NestJS], [3, 1, 0.5, null]);
  assert.equal(on('2027-12-26').React, 4);
  assert.equal(on('2027-12-26')['Vue.js'], 1);
  const total = (d: string) => Math.floor(yearsBetween('2022-03-03', new Date(d)));
  assert.equal(total('2027-03-02T12:00:00'), 4, 'not a day early');
  assert.equal(total('2027-03-03T12:00:00'), 5);
  assert.match(loadConfig(dir, new Date('2026-12-25')).profile.summary.base, /with 5\+ years/);
  assert.match(loadConfig(dir, new Date('2027-06-25')).profile.summary.base, /with 6\+ years/);
  assert.equal(loadConfig(dir, new Date('2027-06-25')).settings.myYears, 6);
});

test('year ranges: one clear match, or ask', () => {
  const options = ['Less than 1 year', '1-3 years', '3-5 years', 'More than 5 years'];
  assert.equal(q('Years of experience in React', { kind: 'select', options }), '3-5 years');
  assert.equal(q('Years of experience in Docker', { kind: 'select', options }), '1-3 years');
  assert.equal(q('Years of experience in Next.js', { kind: 'select', options: ['1-2 years', 'More than 2 years'] }), '1-2 years');
  assert.equal(q('Years of experience in Docker', { kind: 'select', options: ['0-2 years', '1-3 years'] }), 'ask');
});

test('pay: exact unit, or ask; optional current pay stays blank', () => {
  assert.equal(q('Expected CTC (in LPA)', { kind: 'number' }), '22');
  assert.equal(q('Expected annual salary in INR', { kind: 'number' }), '2200000');
  assert.equal(q('Expected salary'), '₹22 LPA');
  assert.equal(q('Expected salary', { kind: 'number' }), 'ask');
  assert.equal(q('Expected monthly salary in INR'), 'ask');
  assert.equal(q('Expected salary (USD)'), 'ask');
  assert.equal(q('Current CTC'), '₹15 LPA');
  assert.equal(q('Current CTC', { required: false }), 'leave');
  assert.equal(q('Current / expected CTC'), 'ask');
});

test('country questions are answered only when the country is named', () => {
  const options = ['Yes', 'No'];
  assert.equal(q('Are you authorized to work in India?', { kind: 'radio', options }), 'Yes');
  assert.equal(q('Are you authorized to work in the US?', { kind: 'radio', options }), 'ask');
  assert.equal(q('Do you require visa sponsorship?', { kind: 'radio', options }), 'ask');
  assert.equal(q('Are you willing to relocate?', { kind: 'radio', options }), 'ask');
});

test('secrets and legal consent are never asked for, personal questions only when required', () => {
  for (const l of ['Password', 'PAN number', 'Aadhaar', 'Date of birth', 'I agree to the terms']) assert.equal(q(l), 'leave', l);
  for (const l of ['Gender', 'Do you have a disability?']) assert.deepEqual([q(l), q(l, { required: false })], ['ask', 'leave'], l);
});

test('saved answers are reused, unknown questions are asked', () => {
  assert.equal(q('What is your favourite editor?'), 'Vim');
  assert.equal(q('Why us?', { kind: 'textarea' }), 'ask');
});

test('answers about work rights, pay or one company are not remembered', () => {
  const f = (label: string, kind: Field['kind'] = 'text') => isReusable({ kind, label, required: true });
  assert.ok(f('Which editor do you use?'));
  assert.ok(f('Do you need a visa to work in Germany?'), 'the country is named, so the answer stays true');
  assert.ok(!f('Do you require sponsorship?') && !f('Expected salary') && !f('Why us?', 'textarea'));
});

test('job boards that restrict bots are left alone', () => {
  for (const u of ['https://www.linkedin.com/jobs/1', 'https://in.indeed.com/x', 'https://www.naukri.com/', 'https://himalayas.app/x', 'about:blank']) assert.ok(isHandsOff(u), u);
  for (const u of ['https://jobs.lever.co/x', 'https://notlinkedin.com/']) assert.ok(!isHandsOff(u), u);
});

test('several saved choices are all ticked, and a box is ticked only after a yes', () => {
  const learned = { 'which of these fit you': 'A\nC', 'i live near the office': 'No', 'i can travel': 'Yes' };
  const d = (kind: Field['kind'], label: string, options?: string[]) => decide({ kind, label, options, required: true }, { ...c, learned });
  assert.deepEqual(d('checkboxes', 'Which of these fit you?', ['A', 'B', 'C']), { do: 'tick', values: ['A', 'C'] });
  assert.equal(d('checkbox', 'I live near the office').do, 'leave');
  assert.equal(d('checkbox', 'I can travel').do, 'fill');
  assert.equal(d('checkbox', 'I have a car').do, 'ask');
});

test('"by myself" ticks plain notices only', () => {
  const d = (label: string) => decide({ kind: 'checkbox', label, required: true }, { ...c, agree: 'notices' }).do;
  assert.equal(d('I agree to the Privacy Policy'), 'fill');
  assert.equal(d('I certify that my answers are true and accurate'), 'fill');
  for (const l of ['I agree to the terms and conditions', 'I accept binding arbitration and the privacy policy', 'I consent to a background check']) assert.equal(d(l), 'leave', l);
});
