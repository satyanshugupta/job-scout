import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { exportForCloud, importFiles, importSeen } from '../src/cloud.ts';
import { currentSlot, removeOld, serve } from '../src/serve.ts';
import { Store } from '../src/store.ts';
import type { Job } from '../src/types.ts';

const TIMES = ['09:10', '14:10', '20:10'];
const at = (iso: string) => currentSlot(TIMES, 'Asia/Kolkata', new Date(iso));

test('the schedule follows Indian time', () => {
  assert.equal(at('2026-12-26T03:39:00Z'), '2026-12-25 20:10'); // 09:09
  assert.equal(at('2026-12-26T03:40:00Z'), '2026-12-26 09:10'); // 09:10
  assert.equal(at('2026-12-26T19:00:00Z'), '2026-12-26 20:10'); // 00:30 next day
});

test('searches once per slot, reacts to taps, and survives errors', async () => {
  const store = new Store(':memory:');
  const log: string[] = [];
  const clock = ['2026-12-26T03:41:00Z', '2026-12-26T03:42:00Z', '2026-12-26T03:43:00Z', '2026-12-26T08:41:00Z'];
  let i = 0;
  const taps = [1, 'conflict', 0, 0];
  await serve({
    store, times: TIMES, timeZone: 'Asia/Kolkata', now: () => new Date(clock[i]!), stopped: () => i >= clock.length,
    listen: async () => {
      const t = taps[i++];
      if (typeof t === 'string') throw new Error(t);
      return t!;
    },
    act: async () => { log.push('act'); },
    run: async () => { log.push('run'); throw new Error('network'); },
    report: async (t) => { log.push(t); },
    sleep: async (ms) => { log.push(`sleep ${ms}`); },
  });
  assert.deepEqual(log, ['run', '⚠️ The job search failed: network', 'act', 'sleep 60000', 'run', '⚠️ The job search failed: network']);
});

test('moving to a server keeps your files, answers and history, and never overwrites what it learned', () => {
  const laptop = mkdtempSync(join(tmpdir(), 'lap-'));
  cpSync('examples/private', laptop, { recursive: true });
  writeFileSync(join(laptop, 'learned.json'), '{"a":"1"}');
  const store = new Store(':memory:');
  const job: Job = { id: '1', source: 'x', company: 'Good Co', title: 'Engineer', url: '', applyUrl: '', description: 'long text', locations: [], workplace: 'remote' };
  store.add(job, { ok: true, reasons: [], flags: [] }, { total: 90, matched: ['React'], missing: [], coverage: 1 }, 'applied');
  store.voteFor(job, 1);
  assert.throws(() => exportForCloud(laptop, store, {}), /TELEGRAM_BOT_TOKEN/);
  const path = exportForCloud(laptop, store, { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1' });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const packed = readFileSync(path, 'utf8').match(/^JOB_SCOUT_FILES=(.+)$/m)![1]!;

  const server = join(mkdtempSync(join(tmpdir(), 'srv-')), 'data');
  const there = new Store(':memory:');
  importSeen(there, importFiles(server, packed));
  assert.ok(existsSync(join(server, 'profile.json')) && existsSync(join(server, 'answers.json')));
  assert.ok(there.has({ ...job, id: 'other' }), 'it will not apply there again');
  assert.equal(there.examples().length, 1);
  writeFileSync(join(server, 'learned.json'), '{"b":"2"}');
  importFiles(server, packed);
  assert.equal(readFileSync(join(server, 'learned.json'), 'utf8'), '{"b":"2"}');
});

test('old resumes are cleared, and nothing else', () => {
  const out = mkdtempSync(join(tmpdir(), 'out-'));
  for (const d of ['2026-10-01', '2026-12-01', 'keep']) mkdirSync(join(out, d));
  removeOld(out, 60, new Date('2026-12-26'));
  assert.deepEqual(readdirSync(out).sort(), ['2026-12-01', 'keep']);
});
