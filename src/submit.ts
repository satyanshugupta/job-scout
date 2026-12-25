/** Presses Submit on a finished form and works out honestly whether it went through. */
import type { Frame, Page } from 'playwright';

/** The only sites it may submit on by itself: plain application forms that need no account. */
const AUTO_SITES = /^((job-)?boards(\.eu)?\.greenhouse\.io|jobs(\.eu)?\.lever\.co|jobs\.ashbyhq\.com)$/;

export const isAutoSite = (url: string) => {
  try {
    return AUTO_SITES.test(new URL(url).hostname);
  } catch {
    return false;
  }
};

const DONE = /thank(?:s| you)[^.!?]{0,40}(?:appl|submi|interest)|application (?:has been |was |is )?(?:successfully )?(?:submitted|received|sent)|received your application/i;
const CODE = /(?:security|verification) code/i;

/** A check that asks for a person. It is never clicked, solved or worked around. */
export async function humanCheck(page: Page): Promise<boolean> {
  for (const frame of page.frames()) {
    const url = frame.url();
    const box = /hcaptcha\.com|recaptcha|challenges\.cloudflare\.com/i.test(url);
    if (!box || /size=invisible/i.test(url)) continue;
    const el = await frame.frameElement().catch(() => undefined);
    const size = await el?.boundingBox().catch(() => null);
    if (size && size.width > 60 && size.height > 40 && (await el!.isVisible())) return true;
  }
  return false;
}

async function submitButton(page: Page): Promise<{ frame: Frame; name: string } | undefined> {
  const found: { frame: Frame; name: string }[] = [];
  for (const frame of page.frames()) {
    for (const b of await frame.getByRole('button', { name: /^\s*(submit( application| my application)?|send application)\s*$/i }).all()) {
      if (await b.isVisible()) found.push({ frame, name: (await b.innerText()).trim() });
    }
  }
  return found.length === 1 ? found[0] : undefined;
}

export type Outcome = { ok: true } | { ok: false; pressed: boolean; why: string };

export async function submitForm(page: Page, wait = 25_000): Promise<Outcome> {
  if (await humanCheck(page)) return { ok: false, pressed: false, why: 'The site asks you to prove you are human' };
  const button = await submitButton(page);
  if (!button) return { ok: false, pressed: false, why: 'I could not find one clear Submit button' };
  const text = async () => (await Promise.all(page.frames().map((f) => f.locator('body').innerText({ timeout: 2000 }).catch(() => '')))).join('\n');
  if (DONE.test(await text())) return { ok: false, pressed: false, why: 'The page already shows a thank-you message, so I could not tell if mine went through' };

  await button.frame.getByRole('button', { name: button.name, exact: true }).click({ timeout: 5000 });
  const end = Date.now() + wait;
  while (Date.now() < end) {
    await page.waitForTimeout(700);
    const now = await text();
    if (DONE.test(now) || /\/(confirmation|thanks|thank-you)\b/i.test(page.url())) return { ok: true };
    if (await humanCheck(page)) return { ok: false, pressed: true, why: 'The site asked you to prove you are human after I pressed Submit' };
    if (CODE.test(now)) return { ok: false, pressed: true, why: 'The site emailed you a code to finish the application' };
  }
  return { ok: false, pressed: true, why: 'I pressed Submit but saw no confirmation' };
}
