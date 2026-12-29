import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { contactIn, dueForReminder, writeEmail } from '../src/email.ts';
import type { Job } from '../src/types.ts';

const cfg = loadConfig('examples/private', new Date('2026-12-25'));
const job = (description: string): Job => ({ id: 'a', source: 'x', company: 'Good Co', title: 'Full Stack Engineer', url: 'u', applyUrl: 'u', description, locations: ['India'], workplace: 'remote' });

test('it uses only an address the ad gives for applications', () => {
  const cases: [string, string | undefined][] = [
    ['Send your resume to Priya at priya.k@goodco.in.', 'priya.k@goodco.in'],
    ['Questions: hello@goodco.in. To apply, write to careers@goodco.in', 'careers@goodco.in'],
    ['Apply: jobs [at] goodco [dot] com', 'jobs@goodco.com'],
    ['If you need an accommodation because of a disability, contact hr@goodco.com', undefined],
    ['We never ask for money. Report fraud to talent@goodco.com', undefined],
    ['Contact privacy@goodco.com or noreply@goodco.com', undefined],
    ['See https://goodco.com/@team and react@18.2.0', undefined],
    ['Write to hr@thinkbig.com', undefined],
  ];
  for (const [ad, want] of cases) assert.equal(contactIn(job(ad), ['ThinkBig Software Pvt. Ltd.']), want, ad);
});

test('the email is short, true and never mentions pay', () => {
  const { subject, body } = writeEmail({ ...job('We use React, Node.js and MongoDB. Salary 20 LPA.'), site: 'Naukri' }, ['React', 'Node.js'], cfg.profile, cfg.settings);
  assert.match(subject, /^Full Stack Engineer: \d+\+ years with React and Node\.js$/);
  assert.match(body, /at Good Co on Naukri/);
  assert.ok(body.includes(cfg.profile.name) && body.includes(cfg.profile.contact.phone));
  assert.doesNotMatch(body, /MongoDB|LPA|CTC|salary|undefined/i);
  assert.ok(body.split(/\s+/).length < 170);
  const facts = cfg.profile.projects.flatMap((p) => p.bullets.map((b) => b.text));
  for (const line of body.split('\n').filter((l) => l.startsWith('- '))) assert.ok(facts.includes(line.slice(2)), line);
});

test('it reminds once, after five days, on a working day', () => {
  const sent = { key: 'k', at: '2026-12-29T05:00:00Z', company: 'Good Co' };
  const due = (day: string, more = {}) => dueForReminder({ ...sent, ...more }, 'Asia/Kolkata', new Date(day));
  assert.equal(due('2027-01-01T06:00:00Z'), false);
  assert.equal(due('2027-01-03T06:00:00Z'), false, 'Sunday');
  assert.equal(due('2027-01-04T06:00:00Z'), true, 'Monday');
  assert.equal(due('2027-01-04T06:00:00Z', { reminded: true }), false);
});
