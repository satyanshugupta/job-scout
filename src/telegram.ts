import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { Memory } from './answers.ts';
import type { Report } from './form.ts';
import { formatLpa, toLpa } from './salary.ts';
import type { Row, Status, Store } from './store.ts';
import { escapeHtml as e } from './text.ts';
import type { Settings } from './types.ts';

interface Update {
  update_id: number;
  message?: { chat: { id: number }; text?: string; reply_to_message?: { message_id: number } };
  callback_query?: { id: string; data?: string; message?: { message_id: number; chat: { id: number } } };
}

/** What each button does. */
const TAPS: Record<string, { status: Status; vote?: 1 | -1 }> = {
  ok: { status: 'approved', vote: 1 },
  no: { status: 'skipped', vote: -1 },
  ap: { status: 'applied', vote: 1 },
  iv: { status: 'interview' },
  rj: { status: 'declined' },
  nr: { status: 'noreply' },
};

const button = (text: string, verb: string, key: string) => ({ text, callback_data: `${verb}:${key}` });
const results = (key: string) => [[button('📞 Interview', 'iv', key), button('👎 Rejected', 'rj', key), button('🤷 No reply', 'nr', key)]];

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
  if (verdict.ai) lines.push(`AI check: ${e(verdict.ai.verdict)}. ${e(cut(verdict.ai.reason, 160))}`);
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

  async #call<T>(method: string, body: object | FormData, timeout = 60_000): Promise<T> {
    const form = body instanceof FormData;
    const res = await fetch(`${this.#base}/${method}`, {
      method: 'POST',
      headers: form ? undefined : { 'content-type': 'application/json' },
      body: form ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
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

  async sendJob(row: Row, s: Settings, why?: string): Promise<void> {
    const form = new FormData();
    form.set('chat_id', this.#chat);
    form.set('parse_mode', 'HTML');
    form.set('caption', `${jobCaption(row, s)}${why ? `\n\nApply yourself: ${e(why.slice(0, 200))}` : ''}`);
    form.set('reply_markup', JSON.stringify({
      inline_keyboard: [
        [{ text: 'Open job', url: row.job.applyUrl }],
        [{ text: '✅ Good match', callback_data: `ok:${row.key}` }, { text: '❌ Skip', callback_data: `no:${row.key}` }],
        [button('📨 I applied', 'ap', row.key)],
      ],
    }));
    form.set('document', new Blob([await readFile(row.resume!)], { type: 'application/pdf' }), basename(row.resume!));
    await this.#call('sendDocument', form);
  }

  /** Shows a filled form. Your ✅ lets the next run submit it. */
  async showForm(row: Row, s: Settings, picture: Buffer, report: Report): Promise<void> {
    const agree = report.consents.length ? `\n\n✅ also means you agree to: ${e(report.consents.join('; ').slice(0, 200))}` : '';
    const form = new FormData();
    form.set('chat_id', this.#chat);
    form.set('parse_mode', 'HTML');
    form.set('caption', `<b>Ready to apply</b>\n${jobCaption(row, s).slice(0, 750)}${agree}`);
    form.set('reply_markup', JSON.stringify({
      inline_keyboard: [[{ text: 'Open job', url: row.job.applyUrl }], [button('✅ Submit it', 'ok', row.key), button('❌ Skip', 'no', row.key)]],
    }));
    // Sent as a file because Telegram shrinks tall photos until they cannot be read.
    form.set('document', new Blob([new Uint8Array(picture)], { type: 'image/jpeg' }), 'filled-form.jpg');
    await this.#call('sendDocument', form);
  }

  applied = (row: Row) => this.#call('sendMessage', {
    chat_id: this.#chat, text: `✅ Applied: ${row.job.title} | ${row.job.company}\nWhen you hear back, tap the result so I can learn.`,
    reply_markup: { inline_keyboard: results(row.key) },
  });

  checkIt = (row: Row, why: string) => this.#call('sendMessage', {
    chat_id: this.#chat, text: `⚠️ Please check: ${row.job.title} | ${row.job.company}\n${why}. I will not try this one again.\n${row.job.applyUrl}`,
    reply_markup: { inline_keyboard: [[button('📨 It went through', 'ap', row.key), button('❌ It did not', 'no', row.key)]] },
  });

  followUp = (row: Row) => this.#call('sendMessage', {
    chat_id: this.#chat, text: `Two weeks ago you applied to ${row.job.title} | ${row.job.company}. Any news?`,
    reply_markup: { inline_keyboard: results(row.key) },
  });

  /** Asks you a question from a form. Returns the message ID, so your reply can be matched to it. */
  async ask(row: Row, id: number, q: { label: string; options?: string[]; kind?: string; why: string }): Promise<number> {
    const many = q.kind === 'checkboxes';
    const list = q.options?.map((o, i) => `${i + 1}. ${o}`).join('\n');
    const how = many ? 'Reply to this message with the numbers, such as 1, 3.' : q.options ? 'Tap one, or reply to this message with the number.' : 'Reply to this message with your answer.';
    const buttons = q.options && !many && q.options.length <= 8;
    const sent = await this.#call<{ message_id: number }>('sendMessage', {
      chat_id: this.#chat,
      text: `❓ ${row.job.company} asks:\n${q.label.slice(0, 700)}\n${list ? `\n${list.slice(0, 2000)}\n` : ''}\n${how}`,
      reply_markup: buttons
        ? { inline_keyboard: q.options!.map((o, i) => [{ text: o.slice(0, 60), callback_data: `q:${id}:${i}` }]) }
        : { force_reply: true, input_field_placeholder: 'Your answer' },
    });
    return sent.message_id;
  }

  /** Reads your taps and replies since the last run. Anything from another chat is ignored. */
  async readUpdates(store: Store, memory: Memory, wait = 0, received = () => {}): Promise<number> {
    const offset = Number(store.get('telegram_offset') ?? 0);
    const updates = await this.#call<Update[]>('getUpdates', { offset, timeout: wait, allowed_updates: ['callback_query', 'message'] }, (wait + 20) * 1000);
    received();
    let count = 0;
    const answer = (by: 'id' | 'message', value: number, reply: string): boolean => {
      const q = store.question(by, value);
      if (!q || !reply) return false;
      let text = reply;
      if (q.options) {
        const picks = reply.split(/[,\s]+/).map((n) => q.options![Number(n) - 1]);
        if (picks.every((p) => p !== undefined)) text = picks.join('\n');
        else if (!q.options.includes(reply)) return false;
      }
      store.answer(q.id, text);
      if (q.reusable) memory.add(q.label, text);
      return true;
    };

    for (const u of updates) {
      const tap = u.callback_query;
      const [verb = '', key = '', n] = (tap?.data ?? '').split(':');
      if (tap?.message && String(tap.message.chat.id) === this.#chat) {
        const does = TAPS[verb];
        let ok = false;
        if (verb === 'q') ok = answer('id', Number(key), String(Number(n) + 1));
        else if (does && store.find(key)) {
          ok = store.update(key, does.status);
          if (does.vote) store.vote(key, does.vote);
        }
        if (ok) count++;
        // Telegram rejects answers to old taps. The tap itself is already saved.
        await this.#call('answerCallbackQuery', { callback_query_id: tap.id, text: ok ? 'Saved' : 'Not found' }).catch(() => {});
      }
      const m = u.message;
      if (m?.text && m.reply_to_message && String(m.chat.id) === this.#chat && answer('message', m.reply_to_message.message_id, m.text.trim())) count++;
      store.set('telegram_offset', String(u.update_id + 1));
    }
    return count;
  }
}
