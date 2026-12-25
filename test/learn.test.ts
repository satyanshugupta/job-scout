import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { findDirect, guesses, learnedBoards } from '../src/direct.ts';
import { checkJob } from '../src/filter.ts';
import { adjust, learn, summary } from '../src/learn.ts';
import { unitFiles } from '../src/schedule.ts';
import { fitsStack, scoreJob } from '../src/score.ts';
import { Store, type Row } from '../src/store.ts';
import type { Job } from '../src/types.ts';

const { profile, settings } = loadConfig('examples/private', new Date('2026-12-25'));
const base: Job = { id: 't', source: 'Himalayas', company: 'Good Co', title: 'Full Stack Engineer', url: 'u', applyUrl: 'u', description: '', locations: ['India'], workplace: 'remote', employmentType: 'Full Time' };
const row = (title: string, matched: string[], change: Partial<Row>): Row => ({
  key: title, status: 'sent', score: 80, resume: null, vote: null, changedAt: null, verdict: { ok: true, reasons: [], flags: [] },
  job: { ...base, title }, fit: { total: 80, matched, missing: [], coverage: 1 }, ...change,
});

test('an unusual title passes only with the right stack and listed pay', () => {
  const pay = { min: 2_500_000, max: 3_000_000, currency: 'INR', period: 'annual' as const };
  const odd: Job = { ...base, title: 'Solutions Consultant', description: 'TypeScript, React, Node.js, NestJS and PostgreSQL.' };
  const check = (j: Job) => checkJob(j, settings, new Date(), fitsStack(scoreJob(j, profile, settings)));
  assert.ok(check({ ...odd, salary: pay }).ok);
  assert.match(check({ ...odd, salary: pay }).flags.join(), /Different job title/);
  assert.ok(!check(odd).ok, 'pay not listed');
  assert.ok(!check({ ...odd, salary: { ...pay, max: 1_500_000 } }).ok, 'pay too low');
  assert.ok(!check({ ...odd, salary: pay, description: 'Java, Spring, Kafka and React.' }).ok, 'wrong stack');
  assert.ok(!check({ ...odd, salary: pay, title: 'Engineering Manager' }).ok, 'wrong level');
});

test('it waits for enough examples, then learns, within limits', () => {
  const liked = Array.from({ length: 6 }, (_, i) => row(`Fullstack Engineer ${i}`, ['React', 'NestJS'], { vote: 1 }));
  const disliked = Array.from({ length: 6 }, (_, i) => row(`Frontend Designer ${i}`, ['CSS'], { vote: -1 }));
  assert.equal(adjust(liked[0]!, learn(liked)).shift, 0, 'six examples are not enough');
  const model = learn([...liked, ...disliked]);
  assert.ok(adjust(row('Fullstack Engineer', ['NestJS'], {}), model).shift > 3);
  assert.ok(adjust(row('Frontend Designer', ['CSS'], {}), model).shift < -3);
  assert.match(summary(model), /Better for you: .*(NestJS|fullstack)/);
  const huge = learn([...Array.from({ length: 30 }, () => row('Dream Job', ['React'], { vote: 1, status: 'interview' })), ...Array.from({ length: 30 }, () => row('Bad Job', ['CSS'], { vote: -1 }))]);
  assert.ok(Math.abs(adjust(row('Dream Job', ['React'], {}), huge).shift) <= 15);
});

test('an interview teaches more than a tap', () => {
  const others = Array.from({ length: 12 }, (_, i) => row(`Other ${i}`, ['CSS'], { vote: i % 2 ? 1 : -1 }));
  const effect = (r: Partial<Row>) => learn([...others, row('X', ['NestJS'], r), row('Y', ['NestJS'], r)]).lessons.get('uses NestJS')!.effect;
  assert.ok(effect({ vote: 1, status: 'interview' }) > effect({ vote: 1 }) * 2);
});

test('the company form is accepted only when the same job is listed there', async () => {
  const store = new Store(':memory:');
  const urls: string[] = [];
  const get = async (url: string) => {
    urls.push(url);
    if (!url.includes('ashbyhq.com/posting-api/job-board/goodco')) throw new Error('404');
    return { jobs: [{ id: '1', title: 'Full-Stack Engineer', jobUrl: 'https://jobs.ashbyhq.com/goodco/1', applyUrl: 'https://jobs.ashbyhq.com/goodco/1/application' }] };
  };
  assert.deepEqual(guesses('Good Hub Pvt. Ltd.'), ['goodhub', 'good-hub']);
  assert.equal(await findDirect({ ...base, company: 'GoodCo', title: 'Data Scientist' }, new Store(':memory:'), get), undefined);
  const hit = await findDirect({ ...base, company: 'GoodCo', title: 'Full Stack Engineer (Remote)' }, store, get);
  assert.equal(hit?.applyUrl, 'https://jobs.ashbyhq.com/goodco/1/application');
  assert.deepEqual(learnedBoards(store).ashby, ['goodco']);

  const miss = new Store(':memory:');
  await findDirect({ ...base, company: 'Nowhere' }, miss, get);
  const before = urls.length;
  await findDirect({ ...base, company: 'Nowhere' }, miss, get);
  assert.equal(urls.length, before, 'a miss is remembered');
});

test('background schedule survives spaces in the folder name', () => {
  const { service, timer } = unitFiles('/home/me/New Project/job-scout', '/usr/bin/node');
  assert.match(service, /WorkingDirectory=\/home\/me\/New Project\/job-scout\n/);
  assert.match(service, /"\/home\/me\/New Project\/job-scout\/src\/cli\.ts" run/);
  assert.match(timer, /Persistent=true/);
});
