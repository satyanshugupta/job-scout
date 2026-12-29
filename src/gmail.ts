/** Sends through your own small Google script (google/send-mail.gs), because free servers block normal email. */
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { Store } from './store.ts';

export interface Mail { /** The same email always has the same id, so it can never go out twice. */ id: string; to: string; subject: string; body: string; name: string; file?: string }
/** `unsure`: no clear answer came back, so it may have been sent. Trying again is safe. */
export type MailResult = { ok: true } | { ok: false; unsure: boolean; why: string };
export type Mailer = { send: (m: Mail) => Promise<MailResult>; test: () => Promise<MailResult> };

export const ADDRESS = /^[a-z0-9][a-z0-9._%+'-]{0,63}@(?:[a-z0-9-]+\.)+[a-z]{2,15}$/i;

/** The key is made here once and kept with the bot's other data. The first `test` pairs it with the script. */
export function gmailScript(store: Store, url = process.env.GMAIL_SCRIPT_URL?.trim(), pause = 3000): Mailer | undefined {
  if (!url) return undefined;
  const key = store.get('gmail_key') ?? randomBytes(32).toString('hex');
  store.set('gmail_key', key);

  const post = async (body: object): Promise<MailResult> => {
    // The key must only ever go to Google.
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) return { ok: false, unsure: false, why: 'GMAIL_SCRIPT_URL must look like https://script.google.com/macros/s/.../exec' };
    let why = '';
    for (let tries = 0; tries < 2; tries++) {
      if (tries) await new Promise((done) => setTimeout(done, pause));
      try {
        const res = await fetch(url, { method: 'POST', body: JSON.stringify({ key, ...body }), signal: AbortSignal.timeout(60_000) });
        const text = await res.text();
        const a = JSON.parse(text) as { ok?: boolean; error?: string };
        if (a.ok) return { ok: true };
        if (a.error) return { ok: false, unsure: false, why: a.error };
        why = 'an unexpected answer';
      } catch (e) {
        // A web page instead of an answer means the script is not open to the bot. The address is not echoed.
        why = e instanceof SyntaxError ? 'Google showed a web page instead of an answer. Check that "Who has access" is "Anyone"' : (e as Error).name;
      }
    }
    return { ok: false, unsure: true, why };
  };

  return {
    test: () => post({ test: true }),
    send: async ({ file, ...m }) => post({ ...m, ...(file && { file: { name: basename(file), data: (await readFile(file)).toString('base64') } }) }),
  };
}
