/** Presses Submit on a finished form and works out honestly whether it went through. */
import type { Locator, Page } from 'playwright';
import type { Job } from './types.ts';

/** The only sites it may submit on by itself: plain application forms that need no account. */
const AUTO_SITES = /^((job-)?boards(\.eu)?\.greenhouse\.io|jobs(\.eu)?\.lever\.co|jobs\.ashbyhq\.com)$/;

export const isAutoSite = (url: string) => {
  try {
    return AUTO_SITES.test(new URL(url).hostname);
  } catch {
    return false;
  }
};

/** One job's own page on such a site, not the company's list of jobs. */
export const isPosting = (url: string) => isAutoSite(url) && /\/jobs\/\d+|\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{20,}/i.test(url);

/** Reached through freehire's link, which leads to the company's own form. */
const viaFreehire = (job: Job) => !!job.form && /^https:\/\/freehire\.me\//.test(job.applyUrl);

export const canAutoApply = (job: Job) => isAutoSite(job.applyUrl) || viaFreehire(job);

/** Opens the application form itself. Returns false if the link led somewhere else. */
export async function openForm(page: Page, job: Job): Promise<boolean> {
  await page.goto(job.applyUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  const at = new URL(page.url());
  if (viaFreehire(job) && isAutoSite(at.href)) {
    const step = at.hostname.includes('lever.co') ? 'apply' : at.hostname.includes('ashbyhq.com') ? 'application' : '';
    const path = at.pathname.replace(/\/$/, '');
    if (step && !path.endsWith(`/${step}`)) await page.goto(`${at.origin}${path}/${step}`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  }
  if (isAutoSite(page.url())) return true;
  // Some companies show the Greenhouse form in a frame on their own page.
  await page.waitForTimeout(3000);
  return page.frames().some((f) => isAutoSite(f.url()));
}

const ALREADY = /already (?:applied|submitted an application)|previously applied/i;
const DONE = /thank(?:s| you)[^.!?]{0,40}(?:appl|submi|interest)|application (?:has been |was |is )?(?:successfully )?(?:submitted|received|sent)|received your application/i;
const CODE = /(?:security|verification) code/i;

const BLOCKED = /your request was blocked|access denied|unusual traffic|you have been blocked/i;
const FORM_HOST = /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com)$/;

/** A page that turns visitors like this one away. The job goes to you; it is never worked around. */
export async function turnedAway(page: Page): Promise<boolean> {
  const text = await page.locator('body').innerText({ timeout: 3000 }).catch(() => '');
  return text.length < 1500 && BLOCKED.test(text);
}

/** Cookie notices can cover the Submit button. It only ever refuses. */
export async function refuseCookies(page: Page): Promise<void> {
  const no = page.getByRole('button', { name: /^\s*(reject|decline|deny|refuse)( all)?( cookies)?\s*$|^\s*(use )?(only )?(strictly )?(necessary|essential)( cookies)?( only)?\s*$/i });
  if ((await no.count().catch(() => 0)) === 1) await no.click({ timeout: 2000 }).catch(() => {});
}

/** A check that asks for a person. It is never clicked, solved or worked around. */
export async function humanCheck(page: Page): Promise<boolean> {
  for (const frame of page.frames()) {
    const url = frame.url();
    const box = /hcaptcha\.com|recaptcha|challenges\.cloudflare\.com/i.test(url);
    if (!box || /size=invisible/i.test(url)) continue;
    // The frame can vanish while it is being looked at.
    const el = await frame.frameElement().catch(() => undefined);
    const size = await el?.boundingBox().catch(() => null);
    if (size && size.width > 60 && size.height > 40 && (await el!.isVisible().catch(() => false))) return true;
  }
  return false;
}

/** Keeps the button itself, not its text: styling can show "Submit application" in capitals. */
async function submitButton(page: Page): Promise<Locator | undefined> {
  const found: Locator[] = [];
  for (const frame of page.frames()) {
    const all = frame.getByRole('button', { name: /^\s*(submit( application| my application)?|send application)\s*$/i });
    for (const b of await all.all()) if (await b.isVisible()) found.push(b);
  }
  return found.length === 1 ? found[0] : undefined;
}

/** What the form itself complains about. */
async function complaints(page: Page): Promise<string[]> {
  const read = () => {
    const clean = (t: string | null | undefined) => (t ?? '').replace(/\s+/g, ' ').trim();
    const seen = (el: Element) => (el as HTMLElement).offsetParent !== null;
    const texts = [...document.querySelectorAll('[role=alert], [class*="error" i], [id*="error" i]')].filter(seen).map((e) => clean(e.textContent));
    const fields = [...document.querySelectorAll<HTMLInputElement>('input, select, textarea')].filter((e) => e.getAttribute('aria-invalid') === 'true' || (e.type !== 'hidden' && !e.disabled && !e.checkValidity()));
    return [...texts, ...fields.map((e) => clean(e.labels?.[0]?.textContent) || clean(e.getAttribute('aria-label')))].filter((t) => t.length > 2 && t.length < 160);
  };
  const all = await Promise.all(page.frames().map((f) => f.evaluate(read).catch(() => [])));
  return [...new Set(all.flat())].slice(0, 3);
}

export type Outcome =
  | { ok: true }
  | { ok: false; why: string; /** It may have reached the company, so it must never be sent again. */ maybeSent: boolean; /** Nothing left the page, and a fresh try could work. */ retry?: boolean; human?: boolean };

export async function submitForm(page: Page, wait = 25_000): Promise<Outcome> {
  const no = (why: string, more: { retry?: boolean; human?: boolean } = {}): Outcome => ({ ok: false, maybeSent: false, why, ...more });
  if (await humanCheck(page)) return no('The site asks you to prove you are human', { human: true });
  await refuseCookies(page);
  const button = await submitButton(page);
  if (!button) return no('I could not find one clear Submit button');
  const text = async () => (await Promise.all(page.frames().map((f) => f.locator('body').innerText({ timeout: 2000 }).catch(() => '')))).join('\n');
  const before = await text();
  if (ALREADY.test(before)) return no('The site says you already applied');
  if (DONE.test(before)) return no('The page already shows a thank-you message, so I could not tell if mine went through');

  // The one reliable sign that something was sent: the page posting to the form's own server.
  let posted = false;
  page.on('request', (r) => {
    if (r.method() !== 'GET' && FORM_HOST.test(new URL(r.url()).hostname)) posted = true;
  });
  const maybe = (why: string): Outcome => ({ ok: false, maybeSent: posted, why, retry: !posted });
  try {
    const problem = await button.click({ timeout: 8000 }).then(() => undefined, (e: Error) => e.message);
    if (problem) {
      await page.waitForTimeout(1500);
      if (!posted) {
        console.warn(`Submit was not pressed: ${problem.split('\n').slice(0, 4).join(' ')}`);
        return no('I could not press the Submit button', { retry: true });
      }
    }
    const start = Date.now();
    while (Date.now() - start < wait) {
      await page.waitForTimeout(700);
      const now = await text();
      // An old application, not proof that this one went through.
      if (ALREADY.test(now)) return { ok: false, maybeSent: true, why: 'The site says you already applied' };
      if (DONE.test(now) || /\/(confirmation|thanks|thank-you)\b/i.test(page.url())) return { ok: true };
      if (await humanCheck(page)) return { ok: false, maybeSent: posted, human: true, why: 'The site asked you to prove you are human after I pressed Submit' };
      if (CODE.test(now)) return { ok: false, maybeSent: true, why: 'The site emailed you a code to finish the application' };
      if (!posted && Date.now() - start > Math.min(6000, wait / 2)) {
        const said = await complaints(page);
        if (said.length) return no(`The form did not accept it: ${said.join('; ')}`);
      }
    }
    const said = await complaints(page);
    return maybe(posted ? `I pressed Submit but saw no confirmation${said.length ? `. The page says: ${said.join('; ')}` : ''}` : 'Pressing Submit did nothing');
  } catch (e) {
    console.warn(`Submitting stopped: ${(e as Error).message.split('\n')[0]}`);
    // The page went away before it could be asked, so assume the worst.
    return { ok: false, maybeSent: true, why: 'The page closed while I was submitting' };
  }
}
