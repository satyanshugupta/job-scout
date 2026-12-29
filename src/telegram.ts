import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { addLine, addressFor, contactIn, howToApply, isFreeMail, writeEmail, writeFollowUp, type Draft, type Sent } from './email.ts';
import type { Report } from './form.ts';
import { ADDRESS, type Mailer } from './gmail.ts';
import { findRecruiter } from './recruiter.ts';
import { formatLpa, toLpa } from './salary.ts';
import { normalise, yearsAsText, type Memory } from './answers.ts';
import type { Skills } from './skills.ts';
import type { Question, Row, Status, Store } from './store.ts';
import { reportText, tally, type Tally } from './report.ts';
import { escapeHtml as e } from './text.ts';
import { canAutoApply } from './submit.ts';
import { TECH_NAMES } from './tech.ts';
import type { Profile, Settings } from './types.ts';

interface Update {
  update_id: number;
  message?: { chat: { id: number }; text?: string; reply_to_message?: { message_id: number } };
  callback_query?: { id: string; data?: string; message?: { message_id: number; chat: { id: number } } };
}

/** What each button does. */
const TAPS: Record<string, { status: Status; vote?: 1 | -1; says?: string }> = {
  ok: { status: 'wanted', vote: 1, says: 'Good. If I can fill in its form, I will show it to you first' },
  go: { status: 'approved', vote: 1, says: 'Submitting it' },
  rt: { status: 'wanted', says: 'I will fill it in again and show you' },
  no: { status: 'skipped', vote: -1 },
  ap: { status: 'applied', vote: 1 },
  iv: { status: 'interview' },
  rj: { status: 'declined' },
  nr: { status: 'noreply' },
};

const SENT = new Set<Status>(['applied', 'interview', 'declined', 'noreply']);

/** More than this in a day reads like spam, to them and to Gmail. */
const EMAILS_A_DAY = 5;
const MOST_EMAILS = 10;
/** How long a plain message, without Telegram's reply, still counts as the answer to "type the address". */
const MAIL_WAIT = 15 * 60_000;
interface MailWait { key: string; what: 'to' | 'line' | 'text'; message: number; at: number }
const sentEmails = (store: Store) => store.values('emailed:').map((v) => JSON.parse(v) as Sent);

const button = (text: string, verb: string, key: string) => ({ text, callback_data: `${verb}:${key}` });
const results = (key: string) => [[button('📞 Interview', 'iv', key), button('👎 Rejected', 'rj', key), button('🤷 No reply', 'nr', key)]];

const HOW_LONG: [string, string][] = [['3 months', '3'], ['6 months', '6'], ['1 year', '12'], ['2 years', '24'], ['3 years', '36'], ['4+ years', '48'], ['Only learning it', 'l'], ['Never used it', '0']];
/** Only when there is somewhere to write. Hunting for an address by hand is not worth your time. */
const mailButton = (row: Row, s?: Settings) => (addressFor(row.job, s?.blockedCompanies) ? [button('✉️ Email them', 'em', row.key)] : []);

/** Longer lists are answered by typing. */
const MOST_BUTTONS = 30;

const COMMANDS = {
  search: 'Look for jobs now',
  email: 'Write an email about a recent job',
  questions: 'Show the question I am waiting for',
  report: 'My applications, replies and interviews',
  auto: 'Choose who presses Submit',
  help: 'What I can do',
};

export interface Learn { skills: Skills; open: (about: string) => string[]; settings?: Settings; profile?: Profile; mailer?: Mailer }

/** Finds your words in a list. Only a number or the exact words count as sure. */
export function matchOption(options: string[], reply: string): { sure: boolean; hits: string[] } {
  const n = normalise(reply);
  const exact = options.find((o) => o === reply || (n && normalise(o) === n));
  if (exact) return { sure: true, hits: [exact] };
  const picked = /^\d+$/.test(reply) ? options[Number(reply) - 1] : undefined;
  if (picked) return { sure: true, hits: [picked] };
  return { sure: false, hits: n.length < 2 ? [] : options.filter((o) => normalise(o).startsWith(n) || ` ${normalise(o)} `.includes(` ${n} `)) };
}

const pairs = <T>(xs: T[]) => xs.reduce<T[][]>((rows, x, i) => (i % 2 ? rows.at(-1)!.push(x) : rows.push([x]), rows), []);
/** `about` is the job the skills came from, or "-". */
const skillButtons = (names: string[], about: string) => pairs(names.slice(0, 12).map((n) => ({ text: n, callback_data: `s1:${n}:${about}` })));

const posted = (at?: string, now = Date.now()) => {
  const days = Math.floor((now - Date.parse(at ?? '')) / 86_400_000);
  return Number.isNaN(days) ? '' : days < 1 ? ' · new today' : ` · ${days} day${days === 1 ? '' : 's'} old`;
};

/** A short, true message you can send to someone at the company. A referral is worth many cold applications. */
export function referralText(row: Row, profile: Profile, years: number): string {
  const best = ['React', 'Node.js', 'TypeScript', 'Next.js', 'NestJS', 'JavaScript', 'PostgreSQL', 'AWS'].filter((t) => row.fit.matched.includes(t)).slice(0, 3);
  const title = row.job.title.length > 70 ? `${row.job.title.slice(0, 69)}…` : row.job.title;
  return `Hi, I am applying for the ${title} role at ${row.job.company}. I am a full stack developer with ${years}+ years of experience${best.length ? `, working with ${best.join(', ')}` : ''}. Could you refer me, or tell me who is hiring for it? I can send my resume. Thank you, ${profile.name.split(' ')[0]}`;
}
const people = (q: string) => `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(q)}`;

export function jobCaption(row: Row, s: Settings): string {
  const { job, verdict, fit } = row;
  const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
  const lines = [
    `<b>${e(cut(job.title, 120))}</b>`,
    `${e(cut(job.company, 80))} · ${row.score}/100 · ${e(job.site ?? job.source)}${posted(job.postedAt)}`,
    `Pay: ${formatLpa(toLpa(job.salary, s.fxToInr))}`,
    `Matches: ${e(fit.matched.slice(0, 10).join(', ') || 'none')}`,
  ];
  if (fit.missing.length) lines.push(`You lack: ${e(fit.missing.slice(0, 8).join(', '))}`);
  const to = addressFor(job, s.blockedCompanies);
  if (to) lines.push(`📧 ${to === job.contact ? 'I found an address' : 'The ad gives an address'}: ${e(to)}`);
  if (verdict.ai) lines.push(`AI check: ${e(verdict.ai.verdict)}. ${e(cut(verdict.ai.reason, 160))}`);
  if (verdict.flags.length) lines.push(`Check: ${e(cut(verdict.flags.join('; '), 250))}`);
  return lines.join('\n');
}

export class Telegram {
  #base: string;
  #chat: string;

  #pause: number;

  constructor(token: string, chat: string, pause = 2000) {
    this.#pause = pause;
    this.#base = `https://api.telegram.org/bot${token}`;
    this.#chat = chat;
  }

  /** A dropped connection is common on long waits, so it tries again before it gives up. */
  async #call<T>(method: string, body: object | FormData, timeout = 60_000): Promise<T> {
    const form = body instanceof FormData;
    for (let tries = 1; ; tries++) {
      let why: string;
      let wait = this.#pause * tries;
      let again = tries < 4;
      try {
        const res = await fetch(`${this.#base}/${method}`, {
          method: 'POST',
          headers: form ? undefined : { 'content-type': 'application/json' },
          body: form ? body : JSON.stringify(body),
          signal: AbortSignal.timeout(timeout),
        });
        const data = (await res.json().catch(() => ({ ok: false, error_code: res.status }))) as { ok: boolean; result: T; description?: string; error_code?: number; parameters?: { retry_after?: number } };
        if (data.ok) return data.result;
        why = data.description ?? `HTTP ${data.error_code}`;
        const slow = data.parameters?.retry_after;
        if (slow) wait = Math.min(slow, 60) * 1000;
        again &&= !!slow || (data.error_code ?? 0) >= 500;
      } catch (e) {
        why = (e as Error).name; // never echo the URL, it holds the token
        // After a timeout the message may have arrived, and a second copy would only confuse you.
        if (why === 'TimeoutError' && method !== 'getUpdates') again = false;
      }
      if (!again) throw new Error(`Telegram ${method} failed: ${why}`);
      await new Promise((done) => setTimeout(done, wait));
    }
  }

  botName = async () => (await this.#call<{ username: string }>('getMe', {})).username;

  /** Chats that have written to the bot recently, used once to find your chat ID. */
  recentChats = async () => {
    const updates = await this.#call<Update[]>('getUpdates', { timeout: 0 });
    return [...new Set(updates.flatMap((u) => (u.message ? [u.message.chat.id] : [])))];
  };

  send = (text: string) => this.#call('sendMessage', { chat_id: this.#chat, text });

  /** `gaps` are missing skills you may have forgotten to mention. */
  async sendJob(row: Row, s: Settings, why?: string, gaps: string[] = []): Promise<void> {
    const auto = canAutoApply(row.job);
    // An ad that prints an address wants an email, so that button comes first there.
    const asks = !auto && !!contactIn(row.job, s.blockedCompanies);
    const mail = mailButton(row, s);
    const form = new FormData();
    form.set('chat_id', this.#chat);
    form.set('parse_mode', 'HTML');
    form.set('caption', `${jobCaption(row, s)}${asks ? '\n\n✉️ This ad takes applications by email. Tap the first button to check one that is ready to send.' : why ? `\n\nApply yourself: ${e(why.slice(0, 200))}` : ''}`);
    form.set('reply_markup', JSON.stringify({
      inline_keyboard: [
        ...(asks ? [mail] : []),
        [{ text: auto || asks ? 'Open job' : '🌐 Apply on their page', url: row.job.applyUrl }],
        [button(auto ? '✅ Good, fill the form' : '✅ Good match', 'ok', row.key), button('❌ Skip', 'no', row.key)],
        ...(gaps.length ? [[button('➕ I know some of these skills', 'sk', row.key)]] : []),
        [button('📨 I applied', 'ap', row.key)],
        [...(asks ? [] : mail), button('🤝 Get a referral', 'rf', row.key)],
      ],
    }));
    form.set('document', new Blob([await readFile(row.resume!)], { type: 'application/pdf' }), basename(row.resume!));
    await this.#call('sendDocument', form);
  }

  /** Shows a filled form. Only your ✅ here lets it be submitted. */
  async showForm(row: Row, s: Settings, picture: Buffer, report: Report, doubt?: string): Promise<void> {
    const agree = report.consents.length ? `\n\n✅ also means you agree to: ${e(report.consents.join('; ').slice(0, 200))}` : '';
    const form = new FormData();
    form.set('chat_id', this.#chat);
    form.set('parse_mode', 'HTML');
    form.set('caption', `<b>Ready to apply</b>\n${jobCaption(row, s).slice(0, 700).replace(/&[^;\s]*$/, '')}${doubt ? `\n\n🔎 Look at this first: ${e(doubt.slice(0, 100))}` : ''}${agree}`);
    form.set('reply_markup', JSON.stringify({
      inline_keyboard: [[{ text: 'Open job', url: row.job.applyUrl }], [button('✅ Submit it', 'go', row.key), button('❌ Skip', 'no', row.key)]],
    }));
    // Sent as a file because Telegram shrinks tall photos until they cannot be read.
    form.set('document', new Blob([new Uint8Array(picture)], { type: 'image/jpeg' }), 'filled-form.jpg');
    await this.#call('sendDocument', form);
  }

  /** For a site that wants a person: the resume, the link, and every answer ready to copy. */
  async sendSheet(row: Row, s: Settings, report: Report): Promise<void> {
    const form = new FormData();
    form.set('chat_id', this.#chat);
    form.set('parse_mode', 'HTML');
    form.set('caption', `<b>✋ Ready, but this site wants a person to press Submit</b>\n${jobCaption(row, s).slice(0, 700).replace(/&[^;\s]*$/, '')}\n\nOpen the job, attach this resume, and copy the answers below. Then tap "I applied".`);
    form.set('reply_markup', JSON.stringify({ inline_keyboard: [[{ text: 'Open job', url: row.job.applyUrl }], [button('📨 I applied', 'ap', row.key), button('❌ Skip', 'no', row.key)], [...mailButton(row, s), button('🤝 Get a referral', 'rf', row.key)]] }));
    form.set('document', new Blob([await readFile(row.resume!)], { type: 'application/pdf' }), basename(row.resume!));
    await this.#call('sendDocument', form);
    // On a phone, one tap copies the text inside <code>.
    const lines = report.answers.map((a) => `${e(a.label)}\n<code>${e(a.value.slice(0, 3000))}</code>`);
    for (const c of report.consents) lines.push(`${e(c)}\n(read it and agree yourself)`);
    let text = '<b>Your answers. Tap one to copy it.</b>';
    for (const line of [...lines, '']) {
      if (!line || text.length + line.length > 3900) {
        await this.#call('sendMessage', { chat_id: this.#chat, parse_mode: 'HTML', text });
        text = line;
      } else text += `\n\n${line}`;
    }
  }

  /** The message to copy, and where to find people to send it to. You send it yourself. */
  sendReferral = (row: Row, profile: Profile, years: number, s?: Settings) => this.#call('sendMessage', {
    chat_id: this.#chat, parse_mode: 'HTML',
    text: `🤝 <b>${e(row.job.title.slice(0, 100))} | ${e(row.job.company.slice(0, 60))}</b>\nSend this to one or two people there. Tap it to copy:\n\n<code>${e(referralText(row, profile, years))}</code>`,
    reply_markup: { inline_keyboard: [[{ text: '👤 Engineers there', url: people(`${row.job.company} software engineer`) }, { text: '👤 Recruiters there', url: people(`${row.job.company} recruiter`) }], ...(mailButton(row, s).length ? [mailButton(row, s)] : [])] },
  });

  /**
   * An email to send yourself: the resume as a file you can share into Gmail, and the parts to copy.
   * Telegram cannot open an email app, and Gmail's own compose links only open the inbox on a phone.
   */
  async sendEmail(row: Row, profile: Profile, settings: Settings, store: Store): Promise<void> {
    const { subject, body } = writeEmail(row.job, row.fit.matched, profile, settings);
    const to = addressFor(row.job, settings.blockedCompanies);
    const before = sentEmails(store).find((x) => x.key === row.key || (to && x.to === to));
    const file = row.resume && existsSync(row.resume) ? row.resume : undefined;
    const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
    const caption = [
      `✉️ <b>${e(cut(row.job.title, 100))} | ${e(cut(row.job.company, 60))}</b>`,
      ...(before ? [`⚠️ You already wrote to them about "${e(cut(before.company, 60))}" on ${before.at.slice(0, 10)}. Think twice before you write again.`] : []),
      to ? `To: <code>${e(to)}</code>${isFreeMail(to) ? '\n⚠️ This is a personal address, not a company one. Check that the company is real, and never pay anyone for a job.' : ''}`
        : 'The ad gives no address. Find the recruiter or the engineering manager below, and use the address on their profile or the company site. If there is none, send the referral message on LinkedIn instead.',
      [file ? '1. Open the menu of this file, tap Share, then Gmail. That attaches the resume.' : '1. Attach your resume. The file for this job is gone from the server.',
        '2. Copy the address, the subject and the text below into it.', '3. Add one line of your own about why this company. It matters more than the rest.', '4. Send it, then tap "I sent it".'].join('\n'),
    ].join('\n\n');
    const reply_markup = { inline_keyboard: [
      [...(to ? [{ text: '📋 Copy address', copy_text: { text: to } }] : []), { text: '📋 Copy subject', copy_text: { text: subject } }],
      ...(to ? [] : [[{ text: '👤 Recruiters there', url: people(`${row.job.company} recruiter`) }, { text: '👤 Managers there', url: people(`${row.job.company} engineering manager`) }]]),
      [button('✅ I sent it', 'es', row.key)],
    ] };
    if (file) {
      const form = new FormData();
      form.set('chat_id', this.#chat);
      form.set('parse_mode', 'HTML');
      form.set('caption', caption);
      form.set('reply_markup', JSON.stringify(reply_markup));
      form.set('document', new Blob([await readFile(file)], { type: 'application/pdf' }), basename(file));
      await this.#call('sendDocument', form);
    } else await this.#call('sendMessage', { chat_id: this.#chat, parse_mode: 'HTML', text: caption, reply_markup });
    await this.#call('sendMessage', { chat_id: this.#chat, parse_mode: 'HTML', text: `Tap the text to copy it:\n\n<code>${e(body)}</code>` });
  }

  /** With your Gmail connected: the finished email to check, and one button that sends it with the resume. */
  async startDraft(row: Row, profile: Profile, settings: Settings, store: Store): Promise<void> {
    if (store.get(`emailed:${row.key}`)) return void (await this.send(`You already emailed ${row.job.company} about this job. I remind you once, five days after it.`));
    if (!row.resume || !existsSync(row.resume)) return void (await this.send(`The resume for ${row.job.title} | ${row.job.company} is no longer on the server, so I cannot attach it.`));
    let draft = JSON.parse(store.get(`maildraft:${row.key}`) ?? 'null') as Draft | null;
    draft ??= { ...writeEmail(row.job, row.fit.matched, profile, settings), rev: 0 };
    if (!draft.to) {
      const ad = contactIn(row.job, settings.blockedCompanies);
      if (ad) Object.assign(draft, { to: ad, from: 'ad' });
      else {
        await this.#call('sendMessage', { chat_id: this.#chat, text: `🔎 The ad gives no address. I am looking for one at ${row.job.company}. This can take a minute.` });
        Object.assign(draft, await findRecruiter(row.job, store, settings.blockedCompanies).catch(() => undefined));
      }
      draft.rev++;
    }
    const form = new FormData();
    form.set('chat_id', this.#chat);
    form.set('caption', '📎 This resume goes with the email below.');
    form.set('document', new Blob([await readFile(row.resume)], { type: 'application/pdf' }), basename(row.resume));
    await this.#call('sendDocument', form);
    await this.#showDraft(row, draft, store);
  }

  async #showDraft(row: Row, d: Draft, store: Store): Promise<void> {
    if (d.message) await this.#edit(d.message, '✏️ Replaced by the newer version below.');
    const before = sentEmails(store).find((x) => d.to && x.to === d.to);
    const from = { ad: 'the address in the job ad', other: 'from another job ad of this company', site: `from their website: ${d.where}. Check that it is the right company`, hunter: 'found on Hunter, not in the ad. Check that the name and company look right', you: 'typed by you' };
    const about = [
      '✉️ <b>Check this email</b>',
      d.to ? `<b>To:</b> ${d.who ? `${e(d.who.slice(0, 120))}\n` : ''}${e(d.to)}\n(${e(from[d.from ?? 'you'])})`
        : `<b>To:</b> nobody yet. I found no address in their ads or on their website. Try the links below, then type the address.`,
      `<b>Subject:</b> ${e(d.subject)}`,
      ...(before ? [`⚠️ You already wrote to this address on ${before.at.slice(0, 10)}, about ${e(before.company.slice(0, 60))}.`] : []),
      ...(d.from === 'ad' && d.to && howToApply(row.job, d.to) ? [`📝 <b>What the ad asks for:</b> ${e(howToApply(row.job, d.to)!)}\nIf it asks for something that is not below, add it.`] : []),
      ...(d.to && isFreeMail(d.to) ? ['⚠️ This is a personal address, not a company one. Check that the company is real, and never pay anyone for a job.'] : []),
    ].join('\n\n');
    const find = (what: string) => people(`${row.job.company} ${what}`);
    const sent = await this.#call<{ message_id: number }>('sendMessage', {
      chat_id: this.#chat, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, text: `${about}\n\n➖➖➖\n${e(d.body)}`,
      reply_markup: { inline_keyboard: [
        ...(d.to ? [[button('✅ Send it', 'sm', `${row.key}:${d.rev}`)]] : [[{ text: '👤 Recruiters there', url: find('recruiter') }, { text: '👤 Managers there', url: find('engineering manager') }], [{ text: '🔎 Search the web for it', url: `https://www.google.com/search?q=${encodeURIComponent(`"${row.job.company}" careers OR hr OR recruiter email`)}` }]]),
        [button('✏️ Add my own line', 'ml', row.key), button('📝 Change the text', 'mt', row.key)],
        [button(d.to ? '📮 Change address' : '📮 Type the address', 'ma', row.key), button('❌ Do not send', 'mx', row.key)],
      ] },
    });
    store.set(`maildraft:${row.key}`, JSON.stringify({ ...d, message: sent.message_id }));
  }

  /** Taps under a draft. Undefined means it was some other button. */
  async #draftTap(verb: string, key: string, rev: number, message: number, store: Store, say: (text?: string) => Promise<unknown>, learn?: Learn): Promise<boolean> {
    if (!/^(sm|sf|ml|mt|ma|mx)$/.test(verb)) return false;
    const done = async (p: Promise<unknown>) => { await p; return true; };
    const row = store.find(key);
    const d = JSON.parse(store.get(`maildraft:${key}`) ?? 'null') as Draft | null;
    if (verb === 'sf') {
      const first = sentEmails(store).find((x) => x.key === key);
      if (!row || !first?.to || !learn?.mailer || !learn.profile || store.get(`followed:${key}`)) return done(say('Already sent, or not possible any more'));
      await say('Sending...');
      const r = await learn.mailer.send({ id: `${key}:2`, to: first.to, subject: `Following up: ${row.job.title.replace(/\s+/g, ' ').slice(0, 120)}`, body: writeFollowUp(row.job, learn.profile), name: learn.profile.name });
      if (r.ok) store.set(`followed:${key}`, '1');
      await this.send(r.ok ? `✅ Reminder sent to ${first.to}. That was the last one for this job.` : `⚠️ ${r.unsure ? 'I got no clear answer, so look in your Gmail Sent folder' : 'The reminder was not sent'}: ${r.why}. You can tap the button again. It can never go out twice.`);
      return true;
    }
    if (!row || !d) return done(say('Tap "Email them" on the job again'));
    if (store.get(`emailed:${key}`)) return done(say('This email was already sent'));
    if (verb === 'mx') {
      store.set(`maildraft:${key}`, 'null');
      store.set('mail_wait', '');
      await this.#edit(message, `❌ Not sent: ${row.job.title} | ${row.job.company}`);
      await say('Not sent');
      return true;
    }
    if (verb !== 'sm') {
      const what = verb === 'ma' ? 'to' as const : verb === 'ml' ? 'line' as const : 'text' as const;
      const text = {
        to: `Type the email address for ${row.job.company}.`,
        line: `Why ${row.job.company}? Type one or two sentences in your own words, for example what you like about their product or which part of the ad fits your work.`,
        text: 'Copy the email text above, change it, and send me the whole new text.',
      }[what];
      const asked = await this.#call<{ message_id: number }>('sendMessage', { chat_id: this.#chat, text, reply_markup: { force_reply: true } });
      store.set('mail_wait', JSON.stringify({ key, what, message: asked.message_id, at: Date.now() } satisfies MailWait));
      await say();
      return true;
    }

    if (rev !== d.rev || !d.to) return done(say('That version is old. Use the newest one below'));
    if (!learn?.mailer || !learn.profile) return done(say('Your Gmail is not connected'));
    if (!row.resume || !existsSync(row.resume)) return done(say('The resume is no longer on the server'));
    const today = () => sentEmails(store).filter((x) => x.at.slice(0, 10) === new Date().toISOString().slice(0, 10)).length;
    if (today() >= MOST_EMAILS) return done(say(`${MOST_EMAILS} emails in one day is the limit. Send it tomorrow`));
    await say('Sending...');
    const r = await learn.mailer.send({ id: key, to: d.to, subject: d.subject, body: d.body, name: learn.profile.name, file: row.resume });
    if (!r.ok) {
      await this.send(`⚠️ ${r.unsure ? 'I got no clear answer from Google, so the email may have been sent. Look in your Gmail Sent folder' : 'The email was not sent'}: ${r.why}. You can tap "Send it" again. It can never go out twice.`);
      return true;
    }
    store.set(`emailed:${key}`, JSON.stringify({ key, at: new Date().toISOString(), to: d.to, company: row.job.company } satisfies Sent));
    store.vote(key, 1);
    if (d.from === 'ad' && row.status === 'sent') store.update(key, 'applied'); // the ad asked for exactly this
    await this.#edit(message, `✅ Sent to ${d.to}\n${row.job.title} | ${row.job.company}\n\n${d.body.slice(0, 3000)}`);
    const n = today();
    await this.send(`✅ Your email to ${row.job.company} is sent, with the resume. Replies come to your Gmail.${d.from === 'ad' ? '' : ' Apply on the site too, if you have not.'} I will remind you once, in five days.${n >= EMAILS_A_DAY ? ` That is ${n} emails today, which is enough. More can land you in spam folders.` : ''}`);
    return true;
  }

  /** What you typed for a draft: an address, a line of your own, or a new text. */
  async #draftText(wait: MailWait, text: string, store: Store): Promise<void> {
    const row = store.find(wait.key);
    const d = JSON.parse(store.get(`maildraft:${wait.key}`) ?? 'null') as Draft | null;
    if (!row || !d || store.get(`emailed:${wait.key}`)) {
      store.set('mail_wait', '');
      return void (await this.send('That email was already sent or closed.'));
    }
    if (wait.what === 'to') {
      const to = text.replace(/^mailto:/i, '').trim().toLowerCase();
      if (!ADDRESS.test(to)) return void (await this.send('That is not one email address. Type only the address, for example hr@company.com'));
      Object.assign(d, { to, who: undefined, where: undefined, from: 'you' });
    } else if (wait.what === 'line') d.body = addLine(d.body, text.slice(0, 600));
    else if (text.length < 40) return void (await this.send('That looks too short for a whole email. Send me the full text, or tap "Add my own line" instead.'));
    else d.body = text.slice(0, 3000);
    store.set('mail_wait', '');
    await this.#showDraft(row, { ...d, rev: d.rev + 1 }, store);
  }

  /** Recent jobs you can still write about. */
  async offerEmails(store: Store, intro = ''): Promise<void> {
    const wrote = new Set(sentEmails(store).map((x) => x.key));
    const rows = (['sent', 'applied'] as const).flatMap((x) => store.list(x))
      .filter((r) => !wrote.has(r.key) && !!addressFor(r.job) && Date.now() - Date.parse(r.changedAt ?? '') < 14 * 86_400_000)
      .sort((a, b) => (b.changedAt ?? '').localeCompare(a.changedAt ?? '')).slice(0, 8);
    const text = rows.length ? 'Which job do you want to write about?' : 'There is no recent job left with an address to write to. Apply to the others on their page. When a job has an address, it shows "✉️ Email them".';
    await this.#call('sendMessage', { chat_id: this.#chat, text: `${intro}${text}`, reply_markup: { inline_keyboard: rows.map((r) => [button(`${r.job.company} | ${r.job.title}`.slice(0, 60), 'em', r.key)]) } });
  }

  /** Once, five days after you wrote. */
  remindEmail = (row: Row, profile: Profile, to?: string, canSend = false) => this.#call('sendMessage', {
    chat_id: this.#chat, parse_mode: 'HTML',
    text: `✉️ You emailed ${e(row.job.company.slice(0, 60))} about ${e(row.job.title.slice(0, 100))} five days ago. If they have not answered, ${canSend && to ? `I can send ${e(to)} this one reminder` : `reply once inside the email you sent${to ? ` to ${e(to)}` : ''}. Tap to copy`}:\n\n<code>${e(writeFollowUp(row.job, profile))}</code>\n\nI will not remind you about this one again. If you have heard from them:`,
    reply_markup: { inline_keyboard: [...(canSend && to ? [[button('✅ Send this reminder', 'sf', row.key)]] : []), ...results(row.key)] },
  });

  applied = (row: Row, s?: Settings) => this.#call('sendMessage', {
    chat_id: this.#chat, text: `✅ Applied: ${row.job.title} | ${row.job.company}\nWhen you hear back, tap the result so I can learn.`,
    reply_markup: { inline_keyboard: [[...mailButton(row, s), button('🤝 Get a referral', 'rf', row.key)], ...results(row.key)] },
  });

  /** Only for a form that may already have reached the company. */
  async checkIt(row: Row, why: string, picture?: Buffer): Promise<void> {
    const text = `⚠️ Please check: ${row.job.title} | ${row.job.company}\n${why.slice(0, 500)}. It may have gone through, so look for an email from them first.\n${row.job.applyUrl}`;
    const reply_markup = { inline_keyboard: [[button('📨 It went through', 'ap', row.key), button('🔁 It did not, try again', 'rt', row.key)]] };
    if (!picture) return void (await this.#call('sendMessage', { chat_id: this.#chat, text, reply_markup }));
    const form = new FormData();
    form.set('chat_id', this.#chat);
    form.set('caption', text.slice(0, 1000));
    form.set('reply_markup', JSON.stringify(reply_markup));
    form.set('document', new Blob([new Uint8Array(picture)], { type: 'image/jpeg' }), 'what-i-saw.jpg');
    await this.#call('sendDocument', form);
  }

  askSkills = (names: string[], about: string, text: string) => this.#call('sendMessage', {
    chat_id: this.#chat, text, reply_markup: { inline_keyboard: [...skillButtons(names, about), [button('Done', 's4', about)]] },
  });

  #edit = (message_id: number, text: string, inline_keyboard: object[][] = []) =>
    this.#call('editMessageText', { chat_id: this.#chat, message_id, text, reply_markup: { inline_keyboard } }).catch(() => {});

  /**
   * One step of "I know this skill": which one, how long, still using it?
   * Returns true when you have finished and the jobs should be looked at again.
   */
  async #skillTap(verb: string, [a = '', b = '', c = '', d = '']: string[], message: number, store: Store, skills: Skills, open: (about: string) => string[]): Promise<boolean> {
    if (verb === 'sk') {
      const left = open(a);
      await (left.length ? this.askSkills(left, a, 'Which of these have you used? Tap one. Only say yes to what you can talk about in an interview.') : this.send('You have already told me about all of them.'));
      return false;
    }
    if (verb === 's4') {
      await this.#edit(message, 'Thanks, saved.');
      store.set('skills_done', b || a);
      return true;
    }
    if (!TECH_NAMES.includes(a)) return false;
    if (verb === 's1') {
      await this.#edit(message, `How long have you used ${a}?`, pairs(HOW_LONG.map(([text, m]) => ({ text, callback_data: `s2:${a}:${m}:${b}` }))));
      return false;
    }
    const about = verb === 's2' ? c : d;
    if (verb === 's2' && Number(b) > 0) {
      await this.#edit(message, `Do you still use ${a}? If yes, the time keeps growing by itself.`, [[{ text: 'Yes, still', callback_data: `s3:${a}:${b}:y:${about}` }, { text: 'No, in the past', callback_data: `s3:${a}:${b}:n:${about}` }]]);
      return false;
    }
    const told = skills.add(a, b === 'l' ? undefined : Number(b), verb === 's3' && c === 'y');
    if (told.level === 'professional' || told.level === 'exposure') {
      store.set('skills_new', JSON.stringify([...new Set([...(JSON.parse(store.get('skills_new') ?? '[]') as string[]), a])]));
    }
    const note = told.level === 'none' ? `OK, I will never claim ${a}.` : told.level === 'learning' ? `Saved: you are learning ${a}.` : `✅ Saved: ${a}, ${yearsAsText(Number(b) / 12)}${c === 'y' ? ', still using it' : ''}. It now counts on your resume and in forms.`;
    const left = open(about);
    await this.#edit(message, left.length ? `${note}\nAny others?` : note, [
      ...skillButtons(left, about),
      [{ text: `Change ${a}`, callback_data: `s1:${a}:${about}` }, button('Done', 's4', about)],
    ]);
    return false;
  }

  followUp = (row: Row) => this.#call('sendMessage', {
    chat_id: this.#chat, text: `Two weeks ago you applied to ${row.job.title} | ${row.job.company}. Any news?`,
    reply_markup: { inline_keyboard: results(row.key) },
  });

  /** The buttons and text for one question. Short lists become buttons, long ones are searched by what you type. */
  #question(q: Question, row: Row, store: Store): { text: string; keyboard: object[][] } {
    const { all, done } = store.progress(row.key);
    const draft = store.get(`draft:${q.id}`);
    const o = q.options ?? [];
    const short = o.every((x) => x.length <= 38);
    const list = o.length && o.length <= MOST_BUTTONS && !short ? `\n${o.map((x, i) => `${i + 1}. ${x}`).join('\n').slice(0, 2200)}\n` : '';
    const how = q.many && o.length <= MOST_BUTTONS ? 'Tap every one that is right, then tap Done.'
      : o.length > MOST_BUTTONS ? `The list has ${o.length} choices. Reply with ${q.many ? 'yours, separated by commas' : 'yours'}, for example: ${o[0]}`
        : o.length ? 'Tap your answer.'
          : draft ? `My draft:\n${draft}\n\nTap to use it, or reply with your own words.` : 'Reply to this message with your answer.';
    const ticked = new Set(this.#ticks(store, q.id));
    const face = (x: string, i: number) => `${q.many ? (ticked.has(i) ? '✅ ' : '⬜ ') : ''}${short ? x : `${i + 1}. ${x.slice(0, 32)}…`}`;
    const choices = o.length && o.length <= MOST_BUTTONS ? o.map((x, i) => ({ text: face(x, i), callback_data: `${q.many ? 't' : 'q'}:${q.id}:${i}` })) : [];
    const id = String(q.id);
    return {
      text: `❓ Question ${done + 1} of ${all} for ${row.job.title.slice(0, 80)} | ${row.job.company.slice(0, 60)}\n\n${q.label.slice(0, 900)}\n${list}${q.why && !/^(New question|Choose all that apply)$/.test(q.why) ? `\nNote: ${q.why.slice(0, 300)}\n` : ''}\n${how}`,
      keyboard: [
        ...(o.every((x) => x.length <= 14) ? pairs(choices) : choices.map((c) => [c])),
        ...(q.many && choices.length ? [[button('👍 Done', 'td', id)]] : []),
        ...(draft ? [[button('✅ Use this draft', 'dr', id)]] : []),
        [button('⏭ Later', 'ql', id), button('❌ Skip this job', 'qs', id)],
      ],
    };
  }

  #ticks = (store: Store, id: number) => JSON.parse(store.get(`ticks:${id}`) ?? '[]') as number[];

  /**
   * Asks the next open question, one at a time, so a plain reply can only mean one thing.
   * `again` repeats the current one. `not` is a question you just put off.
   */
  async askNext(store: Store, memory: Memory, again = false, not?: number): Promise<boolean> {
    const open = store.openQuestions().filter((q) => {
      // You may have answered the same question for another job in the meantime.
      const known = q.reusable ? memory.saved[normalise(q.label)] : undefined;
      if (known === undefined || (q.options && !known.split('\n').every((v) => q.options!.includes(v)))) return true;
      store.answer(q.id, known);
      return false;
    });
    const now = open.find((q) => q.message !== null);
    if (now && !again) return true;
    const q = now ?? open[0];
    if (!q || q.id === not) return false;
    const { text, keyboard } = this.#question(q, store.find(q.jobKey)!, store);
    const sent = await this.#call<{ message_id: number }>('sendMessage', { chat_id: this.#chat, text, reply_markup: { inline_keyboard: keyboard } });
    store.asked(q.id, sent.message_id);
    return true;
  }

  /** Saves an answer and says so. Returns false if that job is already on its way. */
  async #save(store: Store, memory: Memory, q: Question, text: string): Promise<boolean> {
    const row = store.find(q.jobKey);
    if (!row || (row.status !== 'waiting' && row.status !== 'sent')) return false;
    store.answer(q.id, text);
    if (q.reusable) memory.add(q.label, text);
    if (row.status === 'sent') store.update(row.key, 'waiting'); // the form you saw is out of date now
    const { all, done } = store.progress(row.key);
    const shown = `✅ ${q.label.slice(0, 300)}\n→ ${text.split('\n').join(', ').slice(0, 600)}`;
    const change = [[button('✏️ Change', 'ch', String(q.id))]];
    if (q.message) await this.#edit(q.message, shown, change);
    if (done === all) await this.send(`That was the last question for ${row.job.title} | ${row.job.company}. I am filling in its form now.`);
    return true;
  }

  /** What you typed, for one question. `sure` is false when you did not use Telegram's reply, so it checks with you first. */
  async #typed(store: Store, memory: Memory, q: Question, reply: string, sure: boolean): Promise<boolean> {
    if (q.options) {
      const parts = q.many ? reply.split(/[,\n]+|\s+(?=\d+\b)/).map((x) => x.trim()).filter(Boolean) : [reply];
      const found = parts.map((x) => matchOption(q.options!, x));
      if (found.length && found.every((f) => f.sure)) return this.#save(store, memory, q, [...new Set(found.map((f) => f.hits[0]!))].join('\n'));
      const near = [...new Set(found.flatMap((f) => f.hits))].slice(0, 12);
      await this.#call('sendMessage', near.length && !q.many
        ? { chat_id: this.#chat, text: 'Did you mean one of these?', reply_markup: { inline_keyboard: near.map((o) => [{ text: o.slice(0, 60), callback_data: `q:${q.id}:${q.options!.indexOf(o)}` }]) } }
        : { chat_id: this.#chat, text: near.length ? `Please write it exactly like in the list. Close ones: ${near.join('; ').slice(0, 800)}` : `"${reply.slice(0, 80)}" is not one of the choices. Tap a button above, or try another word.` });
      return false;
    }
    if (sure) return this.#save(store, memory, q, reply);
    store.set(`plain:${q.id}`, reply);
    const id = String(q.id);
    await this.#call('sendMessage', { chat_id: this.#chat, text: `Is this your answer to "${q.label.slice(0, 300)}"?\n\n${reply.slice(0, 2500)}`, reply_markup: { inline_keyboard: [[button('✅ Yes, use it', 'y', id), button('❌ No', 'n', id)]] } });
    return false;
  }

  /** Taps that belong to a question. Undefined means it was some other button. */
  async #questionTap(verb: string, id: number, n: number, message: number, store: Store, memory: Memory): Promise<{ ok: boolean; says: string } | undefined> {
    if (!/^(q|t|td|dr|ql|qs|y|n|ch)$/.test(verb)) return undefined;
    const q = store.question('id', id);
    const row = q && store.find(q.jobKey);
    if (!q || !row) return { ok: false, says: 'Not found' };
    const late = { ok: false, says: 'That application is already on its way or closed' };
    const save = async (text: string | undefined) => (text && (await this.#save(store, memory, q, text)) ? { ok: true, says: 'Saved' } : late);
    if (verb === 'q') {
      if (q.message !== message) await this.#edit(message, `✅ ${q.options?.[n] ?? ''}`);
      return save(q.options?.[n]);
    }
    if (verb === 'dr') return save(store.get(`draft:${id}`));
    if (verb === 'y' || verb === 'n') {
      await this.#edit(message, verb === 'y' ? '✅ Used.' : 'OK, not used. Type another answer.');
      return verb === 'y' ? save(store.get(`plain:${id}`)) : { ok: false, says: 'Not used' };
    }
    if (verb === 't') {
      const was = this.#ticks(store, id);
      store.set(`ticks:${id}`, JSON.stringify(was.includes(n) ? was.filter((x) => x !== n) : [...was, n]));
      const { text, keyboard } = this.#question(q, row, store);
      await this.#edit(message, text, keyboard);
      return { ok: false, says: was.includes(n) ? 'Removed' : 'Added' };
    }
    if (verb === 'td') {
      const picks = this.#ticks(store, id).sort((a, b) => a - b).map((i) => q.options![i]!);
      return picks.length ? save(picks.join('\n')) : { ok: false, says: 'Tap at least one choice first' };
    }
    if (row.status !== 'waiting' && row.status !== 'sent') return late;
    if (verb === 'ql') {
      store.later(id);
      await this.#edit(message, `⏭ Later: ${q.label.slice(0, 300)}`);
      if (!(await this.askNext(store, memory, false, id))) await this.send('No other questions now. I will ask this one again after the next search, or send /questions.');
      return { ok: false, says: 'I will ask again later' };
    }
    if (verb === 'qs') {
      store.update(row.key, 'skipped');
      await this.#edit(message, `❌ Skipped: ${row.job.title} | ${row.job.company}`);
      return { ok: true, says: 'Skipped' };
    }
    // Change an answer: forget it, and ask again first.
    store.reopen(id);
    if (q.reusable) memory.forget(q.label);
    store.update(row.key, 'waiting');
    await this.#edit(message, `✏️ Changing: ${q.label.slice(0, 300)}`);
    for (const other of store.openQuestions()) if (other.message !== null) store.later(other.id);
    return { ok: true, says: 'Asking again' };
  }

  /** Lets you choose who presses Submit. Nothing changes until you tap. */
  offerMode = (now: 'ask' | 'on', s: Settings, intro = '') => this.#call('sendMessage', {
    chat_id: this.#chat,
    text: `${intro}Who should press Submit?\n\n👀 You: I fill in every form and show it to you. Nothing is sent until you tap "Submit it".\n\n🚀 Me: I send an application myself only when the job scores ${s.auto.minScore} or more, nothing about it is unclear, and I know every answer. I also tick the required privacy and "my answers are true" boxes for you. At most ${s.auto.dailyMax} a day. For all other jobs I still show you the form.\n\nNow: ${now === 'on' ? '🚀 Me' : '👀 You'}. You can change it any time with /auto`,
    reply_markup: { inline_keyboard: [[button('👀 I press Submit', 'm', 'ask')], [button('🚀 Send strong matches yourself', 'm', 'on')]] },
  });

  /** The command list Telegram shows next to the text box. */
  showCommands = () => this.#call('setMyCommands', { commands: Object.entries(COMMANDS).map(([command, description]) => ({ command, description })) });

  async #command(text: string, store: Store, memory: Memory, settings?: Settings): Promise<number> {
    const name = text.slice(1).split(/[\s@]/)[0]!.toLowerCase();
    if (name === 'search') {
      store.set('run_now', '1');
      await this.send('🔎 Looking for jobs now. This takes a few minutes.');
      return 1;
    }
    if (name === 'questions') {
      if (!(await this.askNext(store, memory, true))) await this.send('I have no open questions for you.');
    } else if (name === 'email') await this.offerEmails(store);
    else if (name === 'report') await this.sendReport(store);
    else if (name === 'auto' && settings) await this.offerMode(store.get('auto_mode') === 'on' ? 'on' : settings.auto.mode === 'on' && !store.get('auto_mode') ? 'on' : 'ask', settings);
    else await this.send(Object.entries(COMMANDS).map(([c, d]) => `/${c}  ${d}`).join('\n'));
    return 0;
  }

  /** How it is going, in numbers, with a button for each application that has no result yet. */
  async sendReport(store: Store, intro = '', now = new Date()): Promise<void> {
    const t: Tally = tally(store, now);
    await this.#call('sendMessage', {
      chat_id: this.#chat, text: `${intro}${reportText(t)}`,
      reply_markup: { inline_keyboard: t.open.slice(0, 8).map((r) => [button(`${r.job.company} | ${r.job.title}`.slice(0, 60), 'rs', r.key)]) },
    });
  }

  /** Reads your taps and messages since the last run. Anything from another chat is ignored. */
  async readUpdates(store: Store, memory: Memory, wait = 0, received = () => {}, learn?: Learn): Promise<number> {
    const offset = Number(store.get('telegram_offset') ?? 0);
    const updates = await this.#call<Update[]>('getUpdates', { offset, timeout: wait, allowed_updates: ['callback_query', 'message'] }, (wait + 20) * 1000);
    received();
    let count = 0;
    for (const u of updates) {
      // One odd message must not block the ones after it.
      await this.#handle(u, store, memory, learn).then((n) => (count += n), (e: Error) => console.error(`One message was not handled: ${e.message}`));
      store.set('telegram_offset', String(u.update_id + 1));
    }
    if (count) await this.askNext(store, memory);
    return count;
  }

  async #handle(u: Update, store: Store, memory: Memory, learn?: Learn): Promise<number> {
    const m = u.message;
    if (m?.text && String(m.chat.id) === this.#chat) {
      const text = m.text.trim();
      if (text.startsWith('/')) return this.#command(text, store, memory, learn?.settings);
      const wait = JSON.parse(store.get('mail_wait') || 'null') as MailWait | null;
      if (wait && (m.reply_to_message ? m.reply_to_message.message_id === wait.message : Date.now() - wait.at < MAIL_WAIT)) {
        await this.#draftText(wait, text, store);
        return 0;
      }
      const to = m.reply_to_message && store.question('message', m.reply_to_message.message_id);
      const q = to || store.openQuestions().find((x) => x.message !== null);
      if (!q) {
        await this.send('I have no open question for that. Send /help to see what I can do.');
        return 0;
      }
      if (await this.#typed(store, memory, q, text, !!to)) return 1;
      if (to && !['waiting', 'sent'].includes(store.find(q.jobKey)?.status ?? '')) await this.send('That application is already on its way or closed, so I did not change it.');
      return 0;
    }

    const tap = u.callback_query;
    if (!tap?.message || String(tap.message.chat.id) !== this.#chat) return 0;
    const [verb = '', key = '', n] = (tap.data ?? '').split(':');
    // Telegram rejects answers to old taps. The tap itself is already saved.
    const say = (text?: string) => this.#call('answerCallbackQuery', { callback_query_id: tap.id, text }).catch(() => {});

    if (/^s[k1-4]$/.test(verb) && learn) {
      const done = await this.#skillTap(verb, tap.data!.split(':').slice(1), tap.message.message_id, store, learn.skills, learn.open);
      await say();
      return Number(done);
    }
    if (verb === 'm' && (key === 'on' || key === 'ask')) {
      store.set('auto_mode', key);
      await this.#edit(tap.message.message_id, key === 'on' ? '🚀 OK. I will send strong matches myself and tell you each time. Everything else still waits for your tap. Change it any time with /auto' : '👀 OK. Nothing is sent until you tap "Submit it". Change it any time with /auto');
      await say('Saved');
      return 0;
    }
    const about = await this.#questionTap(verb, Number(key), Number(n), tap.message.message_id, store, memory);
    if (about) {
      await say(about.says);
      return Number(about.ok);
    }

    if (verb === 'rf') {
      const about = store.find(key);
      if (about && learn?.profile) await this.sendReferral(about, learn.profile, learn.settings?.myYears ?? 0, learn.settings);
      await say(about ? undefined : 'Not found');
      return 0;
    }

    if (verb === 'rs') {
      const about = store.find(key);
      if (about) await this.#call('sendMessage', { chat_id: this.#chat, text: `What did you hear from ${about.job.company} about ${about.job.title}?`, reply_markup: { inline_keyboard: results(key) } });
      await say(about ? undefined : 'Not found');
      return 0;
    }

    if (await this.#draftTap(verb, key, Number(n), tap.message.message_id, store, say, learn)) return 0;
    if (verb === 'em' || verb === 'es') {
      const job = store.find(key);
      if (verb === 'em' && job && learn?.profile && learn.settings) await (learn.mailer ? this.startDraft : this.sendEmail).call(this, job, learn.profile, learn.settings, store);
      if (verb === 'es' && job && !store.get(`emailed:${key}`)) {
        const now: Sent = { key, at: new Date().toISOString(), to: contactIn(job.job, learn?.settings?.blockedCompanies), company: job.job.company };
        store.set(`emailed:${key}`, JSON.stringify(now));
        store.vote(key, 1);
        const n = sentEmails(store).filter((x) => x.at.slice(0, 10) === now.at.slice(0, 10)).length;
        await this.send(`✉️ Saved: you wrote to ${job.job.company}. I will remind you once, in five days.${n >= EMAILS_A_DAY ? ` That is ${n} emails today, which is enough. More can land you in spam folders.` : ''}`);
      }
      await say(job ? undefined : 'Not found');
      return 0;
    }

    const does = TAPS[verb];
    const row = does && store.find(key);
    let ok = false;
    if (does && row && !((/^(ok|go|rt)$/.test(verb) && SENT.has(row.status)) || (/^(ok|go)$/.test(verb) && row.status === 'check'))) { // never twice
      // Older messages used "no" for "it did not go through", which is not a vote against the job.
      const again = verb === 'no' && row.status === 'check';
      // A form you saw before you changed an answer is out of date, so it is shown again instead of sent.
      const stale = verb === 'go' && row.status === 'waiting';
      if (stale) await say('An answer changed since then, so I will show you the new form first');
      ok = !stale && store.update(key, again ? 'wanted' : does.status);
      if (does.vote && !again) store.vote(key, does.vote);
      // Right after applying is the best moment to ask for a referral.
      if (verb === 'ap' && row.status !== 'applied' && learn?.profile) await this.sendReferral(row, learn.profile, learn.settings?.myYears ?? 0, learn.settings);
      if (stale) return 1;
    }
    await say(ok ? does?.says ?? 'Saved' : row ? 'It has been sent, or may have been, so I will not send it twice' : 'Not found');
    return Number(ok);
  }
}
