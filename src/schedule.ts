/** Runs job-scout in the background on Linux with a systemd user timer. No root, no open terminal. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const quote = (s: string) => `"${s.replace(/%/g, '%%').replace(/(["\\])/g, '\\$1').replace(/\$/g, '$$$$')}"`;

export function unitFiles(root: string, node: string): { service: string; timer: string } {
  return {
    service: `[Unit]\nDescription=job-scout: find jobs and apply\n\n[Service]\nType=oneshot\nWorkingDirectory=${root.replace(/%/g, '%%')}\nExecStart=${quote(node)} --disable-warning=ExperimentalWarning ${quote(join(root, 'src/cli.ts'))} run\nTimeoutStartSec=45min\n`,
    // Persistent: a run missed while the laptop was off happens soon after it starts.
    timer: `[Unit]\nDescription=job-scout, three times a day\n\n[Timer]\nOnCalendar=*-*-* 09,14,20:10\nPersistent=true\nRandomizedDelaySec=10min\n\n[Install]\nWantedBy=timers.target\n`,
  };
}

export function schedule(root: string, on: boolean): string {
  const dir = join(homedir(), '.config/systemd/user');
  const ctl = (...args: string[]) => execFileSync('systemctl', ['--user', ...args], { stdio: 'pipe' });
  if (!on) {
    ctl('disable', '--now', 'job-scout.timer');
    rmSync(join(dir, 'job-scout.timer'), { force: true });
    rmSync(join(dir, 'job-scout.service'), { force: true });
    ctl('daemon-reload');
    return 'Background runs are off.';
  }
  const { service, timer } = unitFiles(root.replace(/\/$/, ''), process.execPath);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'job-scout.service'), service);
  writeFileSync(join(dir, 'job-scout.timer'), timer);
  ctl('daemon-reload');
  ctl('enable', '--now', 'job-scout.timer');
  return 'Background runs are on: about 9:10, 14:10 and 20:10 whenever this laptop is on. Missed runs happen after it starts.\nSee what happened: journalctl --user -u job-scout';
}
