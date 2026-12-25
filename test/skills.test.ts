import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadAnswers, Memory } from '../src/answers.ts';
import { draftAnswer, sameQuestion } from '../src/assist.ts';
import { loadConfig } from '../src/config.ts';
import { scoreJob } from '../src/score.ts';
import { askable, gaps, Skills } from '../src/skills.ts';
import { Store } from '../src/store.ts';
import { Telegram } from '../src/telegram.ts';
import { TECH_NAMES, groupOf } from '../src/tech.ts';
import type { Job } from '../src/types.ts';

const NOW = new Date('2026-12-26T12:00:00');
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'skills-'));
  cpSync('examples/private', dir, { recursive: true });
  return dir;
};
const job = (company: string, description: string): Job => ({ id: company, source: 'x', company, title: 'Full Stack Engineer', url: 'u', applyUrl: 'https://jobs.lever.co/a/1', description, locations: [], workplace: 'remote' });

test('a skill you add counts in scores, resumes and forms, and keeps growing', () => {
  const dir = folder();
  const ad = job('A', 'React, TypeScript, GraphQL and Kubernetes');
  const before = loadConfig(dir, NOW);
  const old = scoreJob(ad, before.profile, before.settings);
  assert.ok(old.missing.includes('Kubernetes'));

  new Skills(dir).add('Kubernetes', 24, true, NOW);
  new Skills(dir).add('GraphQL', 6, false, NOW);
  const cfg = loadConfig(dir, NOW);
  const fit = scoreJob(ad, cfg.profile, cfg.settings);
  assert.ok(fit.total > old.total && fit.matched.includes('Kubernetes'));
  assert.deepEqual(cfg.profile.skills.filter((s) => /Kub|Graph/.test(s.name)).map((s) => s.level), ['professional', 'exposure']);
  const later = new Date('2027-12-26T12:00:00');
  assert.deepEqual([loadAnswers(dir, NOW).skillYears.Kubernetes, loadAnswers(dir, later).skillYears.Kubernetes, loadAnswers(dir, later).skillYears.GraphQL], [2, 3, 0.5]);
});

test('your word replaces an old "never claim", and "never used" is remembered', () => {
  const dir = folder();
  const path = join(dir, 'profile.json');
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...raw, neverClaim: [...raw.neverClaim, 'Terraform'] }));
  const { profile } = loadConfig(dir, NOW);
  const skills = new Skills(dir);
  skills.add('Kafka', 0, false, NOW);
  assert.deepEqual(askable(['Kafka', 'Terraform'], profile, new Set(Object.keys(skills.told))), ['Terraform']);
  assert.ok(profile.neverClaim.includes('Terraform'));
  skills.add('Terraform', 12, true, NOW);
  assert.ok(!loadConfig(dir, NOW).profile.neverClaim.includes('Terraform'));
  assert.ok(!loadConfig(dir, NOW).profile.skills.some((s) => s.name === 'Kafka'));
  assert.equal(loadAnswers(dir, NOW).skillYears.Kafka, 0);
});

test('gaps counts only jobs that failed on score alone', () => {
  const store = new Store(':memory:');
  const { profile } = loadConfig(folder(), NOW);
  const fit = { total: 50, matched: [], missing: ['Kafka'], coverage: 0 };
  for (let i = 0; i < 4; i++) store.add(job(`C${i}`, ''), { ok: false, reasons: ['Score 50 is below 60'], flags: [] }, fit, 'rejected');
  for (let i = 0; i < 9; i++) store.add(job(`D${i}`, ''), { ok: false, reasons: ['Not remote'], flags: [] }, { ...fit, missing: ['Terraform'] }, 'rejected');
  assert.deepEqual(gaps(store, profile, new Set()), [{ name: 'Kafka', jobs: 4 }]);
});

test('the Telegram buttons: pick a skill, say how long, still using it, done', async () => {
  const dir = folder();
  const store = new Store(':memory:');
  const j = job('A', 'x');
  store.add(j, { ok: true, reasons: [], flags: [] }, { total: 70, matched: [], missing: ['Kafka', 'Terraform'], coverage: 0 }, 'sent');
  const key = store.list('sent')[0]!.key;
  const skills = new Skills(dir);
  const { profile } = loadConfig(dir, NOW);
  const learn = { skills, open: (k: string) => askable(store.find(k)?.fit.missing ?? [], profile, new Set(Object.keys(skills.told))) };
  const calls: { method: string; body: any }[] = [];
  let updates: object[] = [];
  let id = 0;
  globalThis.fetch = (async (url: string, init: { body: string }) => {
    const method = String(url).split('/').pop()!;
    if (method === 'getUpdates') return Response.json({ ok: true, result: updates.splice(0) });
    calls.push({ method, body: JSON.parse(init.body) });
    return Response.json({ ok: true, result: { message_id: 7 } });
  }) as typeof fetch;
  const bot = new Telegram('t', '42');
  const tap = (data: string, chat = 42) => {
    updates = [{ update_id: ++id, callback_query: { id: 'q', data, message: { message_id: 7, chat: { id: chat } } } }];
    return bot.readUpdates(store, new Memory(dir), 0, undefined, learn);
  };
  const buttons = () => calls.filter((c) => c.method !== 'answerCallbackQuery').at(-1)!.body.reply_markup.inline_keyboard.flat() as { text: string; callback_data: string }[];
  const press = (text: RegExp) => tap(buttons().find((b) => text.test(b.text))!.callback_data);

  await tap(`s2:Kafka:48:${key}`, 999);
  assert.deepEqual(skills.told, {}, 'a stranger changes nothing');
  await tap(`sk:${key}`);
  assert.deepEqual(buttons().map((b) => b.text), ['Kafka', 'Terraform', 'Done']);
  await press(/Kafka/);
  await press(/2 years/);
  assert.deepEqual(skills.told, {}, 'nothing is saved half way');
  await press(/Yes, still/);
  assert.ok('since' in skills.told.Kafka!.time!);
  assert.deepEqual(buttons().map((b) => b.text), ['Terraform', 'Change Kafka', 'Done']);
  await press(/Terraform/);
  await press(/Never used/);
  assert.equal(skills.told.Terraform!.level, 'none');
  assert.equal(await press(/Done/), 1);
  assert.equal(store.get('skills_done'), key);
  assert.deepEqual(JSON.parse(store.get('skills_new')!), ['Kafka']);

  // Telegram allows 64 bytes per button.
  for (const n of TECH_NAMES) assert.ok(Buffer.byteLength(`s3:${n}:48:y:${key}`) <= 64, n);
  for (const n of TECH_NAMES) assert.ok(groupOf(n));
});

test('the same question in other words is recognised, but never a different one', async () => {
  const saved = { 'how many years of angular do you have': '1', 'do you have your own laptop': 'Yes', 'can you work until 9 pm': 'Yes' };
  let asked = '';
  const ask = (n: number) => async (p: string) => { asked = p; return { number: n }; };
  assert.equal(await sameQuestion('Do you own a laptop?', saved, ask(1)), 'Yes');
  assert.ok(!asked.includes('angular') && !asked.includes('9 pm') && !/"Yes"|: Yes/.test(asked), 'other technologies and numbers are not even offered, and answers are not sent');
  assert.equal(await sameQuestion('Do you own a laptop?', saved, ask(0)), undefined);
  assert.equal(await sameQuestion('Do you own a laptop?', saved, ask(99)), undefined);
  assert.equal(await sameQuestion('How many years of React do you have?', saved, ask(1)), undefined);
  assert.equal(await sameQuestion('Do you not have your own laptop?', saved, ask(1)), undefined);
});

test('a draft that claims anything new is thrown away', async () => {
  const { profile } = loadConfig(folder(), NOW);
  const say = (answer: string) => draftAnswer('Why you?', job('A', 'Kafka'), profile, async () => ({ answer }));
  const good = `${profile.projects[0]!.bullets[0]!.text} I would like to do similar work here.`;
  assert.equal(await say(good), good);
  assert.equal(await say(`${good} I also have 12 years with Kafka.`), undefined);
  assert.equal(await say(`${good} I led the team.`), undefined);
  assert.equal(await say(''), undefined);
});
