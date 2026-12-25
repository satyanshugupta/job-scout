import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { formatLpa, toLpa } from './salary.ts';
import type { Row, Store } from './store.ts';
import { escapeHtml as e } from './text.ts';
import type { Settings } from './types.ts';

interface Update {
  update_id: number;
  message?: { chat: { id: number } };
  callback_query?: { id: string; data?: string; message?: { message_id: number; chat: { id: number } } };
}

export function jobCaption(row: Row, s: Settings): string {
  const { job, verdict, fit } = row;
  const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
  const lines = [
    `<b>${e(cut(job.title, 120))}</b>`,
    `${e(cut(job.company, 80))} · ${row.score}/100 · ${e(job.source)}`,
    `Pay: ${formatLpa(toLpa(job.salary, s.fxToInr))}`,
    `Matches: ${e(fit.matched.slice(0, 10).join(', ') || 'none')}`,
  ];
  if (fit.missing.length) lines.push(`You lack: ${e(fit.missing.slice(0, 8).join(', '))}`);
  if (verdict.flags.length) lines.push(`Check: ${e(cut(verdict.flags.join('; '), 250))}`);
  return lines.join('\n');
}

export class Telegram {
  #base: string;
  #chat: string;

  constructor(token: string, chat: string) {
    this.#base = `https://api.telegram.org/bot${token}`;
    this.#chat = chat;
  }

  async #call<T>(method: string, body: object | FormData): Promise<T> {
    const form = body instanceof FormData;
    const res = await fetch(`${this.#base}/${method}`, {
      method: 'POST',
      headers: form ? undefined : { 'content-type': 'application/json' },
      body: form ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    }).catch((err: Error) => {
      throw new Error(`Telegram ${method} failed: ${err.name}`); // never echo the URL, it holds the token
    });
    const data = (await res.json()) as { ok: boolean; result: T; description?: string };
    if (!data.ok) throw new Error(`Telegram ${method} failed: ${data.description}`);
    return data.result;
  }

  botName = async () => (await this.#call<{ username: string }>('getMe', {})).username;

  /** Chats that have written to the bot recently, used once to find your chat ID. */
  recentChats = async () => {
    const updates = await this.#call<Update[]>('getUpdates', { timeout: 0 });
    return [...new Set(updates.flatMap((u) => (u.message ? [u.message.chat.id] : [])))];
  };

  send = (text: string) => this.#call('sendMessage', { chat_id: this.#chat, text });

  async sendJob(row: Row, s: Settings): Promise<void> {
    const form = new FormData();
    form.set('chat_id', this.#chat);
    form.set('parse_mode', 'HTML');
    form.set('caption', jobCaption(row, s));
    form.set('reply_markup', JSON.stringify({
      inline_keyboard: [
        [{ text: 'Open job', url: row.job.applyUrl }],
        [{ text: '✅ Good match', callback_data: `ok:${row.key}` }, { text: '❌ Skip', callback_data: `no:${row.key}` }],
      ],
    }));
    form.set('document', new Blob([await readFile(row.resume!)], { type: 'application/pdf' }), basename(row.resume!));
    await this.#call('sendDocument', form);
  }

  /** Reads button taps since the last run. Taps from any other chat are ignored. */
  async readTaps(store: Store): Promise<number> {
    const offset = Number(store.get('telegram_offset') ?? 0);
    const updates = await this.#call<Update[]>('getUpdates', { offset, timeout: 0, allowed_updates: ['callback_query'] });
    let count = 0;
    for (const u of updates) {
      const tap = u.callback_query;
      const [verb, key] = (tap?.data ?? '').split(':');
      if (tap?.message && String(tap.message.chat.id) === this.#chat && key && (verb === 'ok' || verb === 'no')) {
        if (store.update(key, verb === 'ok' ? 'approved' : 'skipped')) count++;
        // Telegram rejects answers to old taps. The tap itself is already saved.
        await this.#call('answerCallbackQuery', { callback_query_id: tap.id, text: 'Saved' }).catch(() => {});
      }
      store.set('telegram_offset', String(u.update_id + 1));
    }
    return count;
  }
}
