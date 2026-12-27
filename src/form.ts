import type { Frame, Page } from 'playwright';
import { decide, isReusable, normalise, type Context, type Field } from './answers.ts';

interface Found extends Field { index: number; filled: boolean }

/** Runs inside the page. Tags each usable field and works out the question it asks. */
function scan(): Found[] {
  const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  const byIds = (ids: string | null) => clean((ids ?? '').split(/\s+/).map((id) => (id ? document.getElementById(id)?.textContent : '')).join(' '));
  const shown = (el: Element | null | undefined) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && r.right > 0 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
  };
  /** Nearest text above the control that is not one of its own choices. */
  const around = (els: Element[], drop: string[]) => {
    let box = els[0]!.parentElement;
    while (box && !els.every((e) => box!.contains(e))) box = box.parentElement;
    for (let i = 0; box && i < 6; i++, box = box.parentElement) {
      const others = [...box.querySelectorAll('input:not([type=hidden]), select, textarea')].filter((e) => !els.includes(e));
      if (others.length) break;
      const copy = box.cloneNode(true) as Element;
      copy.querySelectorAll('select, option, script, style, button, [role=listbox]').forEach((e) => e.remove());
      let text = clean(copy.textContent);
      for (const d of drop) text = clean(text.replace(d, ''));
      if (/[a-z]/i.test(text)) return text.slice(0, 300);
    }
    return '';
  };
  /** Some forms draw the star with CSS, so it is not in the text. */
  const starred = (el: Element, label: string) => {
    if (/[*✱]/.test(label)) return true;
    const near = [...((el as HTMLInputElement).labels ?? []), ...(el.closest('fieldset, [role=group], [role=radiogroup]')?.querySelectorAll('legend, label') ?? [])];
    const own = el.parentElement?.closest('div:has(> label), fieldset')?.querySelector(':scope > label, :scope > legend');
    return [...near.slice(0, 2), ...(own ? [own] : [])].some((x) => /[*✱]/.test(getComputedStyle(x, '::after').content) || /(^|[_-])required/i.test(x.className));
  };
  const labelText = (el: Element) => {
    const labels = [...((el as HTMLInputElement).labels ?? [])].map((x) => {
      const copy = x.cloneNode(true) as Element;
      copy.querySelectorAll('select, textarea, script, style').forEach((e) => e.remove());
      return clean(copy.textContent);
    });
    return labels.join(' ').trim();
  };

  const out: Found[] = [];
  const groups = new Set<string>();
  const boxes = new Set<Element>();
  let index = 0;
  document.querySelectorAll('[data-scout]').forEach((e) => e.removeAttribute('data-scout'));

  for (const el of document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')) {
    const type = el instanceof HTMLInputElement ? el.type : '';
    if (['hidden', 'submit', 'button', 'reset', 'image', 'search', 'range', 'color'].includes(type)) continue;
    if (el.disabled || (el as HTMLInputElement).readOnly || /captcha/i.test(`${el.name} ${el.id}`)) continue;
    const choice = type === 'radio' || type === 'checkbox';
    // Hidden text boxes are usually traps for bots, so they are left empty.
    if (type !== 'file' && !shown(el) && !(choice && shown(el.labels?.[0]))) continue;

    if (type === 'checkbox') {
      const set = el.closest('fieldset, [role=group]');
      const all = set ? [...set.querySelectorAll<HTMLInputElement>('input[type=checkbox]')] : [];
      if (set && all.length > 1) {
        if (boxes.has(set)) continue;
        boxes.add(set);
        const options = all.map((b) => labelText(b) || clean(b.getAttribute('aria-label')) || b.value);
        const label = clean(set.querySelector('legend')?.textContent) || byIds(set.getAttribute('aria-labelledby')) || around(all, options);
        all.forEach((b, k) => b.setAttribute('data-scout', `${index}.${k}`));
        out.push({ index: index++, kind: 'checkboxes', label, options, required: set.getAttribute('aria-required') === 'true' || starred(set, label), filled: all.some((b) => b.checked) });
        continue;
      }
    }
    if (type === 'radio') {
      const key = `${el.form ? [...document.forms].indexOf(el.form) : ''}:${el.name || index}`;
      if (groups.has(key)) continue;
      groups.add(key);
      const all = [...document.querySelectorAll<HTMLInputElement>('input[type=radio]')].filter((r) => r === el || (r.name === el.name && r.form === el.form));
      const options = all.map((r) => labelText(r) || clean(r.getAttribute('aria-label')) || r.value);
      const set = el.closest('fieldset, [role=radiogroup]');
      const label = byIds(set?.getAttribute('aria-labelledby') ?? null) || clean(set?.querySelector('legend')?.textContent) || clean(set?.getAttribute('aria-label')) || around(all, options);
      all.forEach((r, k) => r.setAttribute('data-scout', `${index}.${k}`));
      out.push({ index: index++, kind: 'radio', label, options, required: all.some((r) => r.required) || set?.getAttribute('aria-required') === 'true' || starred(el, label), filled: all.some((r) => r.checked) });
      continue;
    }

    const combo = el.getAttribute('role') === 'combobox';
    const kind = type === 'file' ? 'file' : type === 'checkbox' ? 'checkbox' : el instanceof HTMLSelectElement ? 'select' : combo ? 'combobox' : el instanceof HTMLTextAreaElement ? 'textarea' : type === 'number' ? 'number' : 'text';
    const group = type === 'file' ? el.closest('[role=group], fieldset') : null;
    const fileName = type === 'file' ? `${byIds(group?.getAttribute('aria-labelledby') ?? null) || around([el], [])} ${el.id.replace(/[_-]+/g, ' ')}` : '';
    const label = clean(fileName) || byIds(el.getAttribute('aria-labelledby')) || labelText(el) || clean(el.getAttribute('aria-label')) || around([el], []) || clean((el as HTMLInputElement).placeholder) || el.name;
    el.setAttribute('data-scout', String(index));
    const field: Found = {
      index: index++, kind, label,
      required: el.required || el.getAttribute('aria-required') === 'true' || starred(el, label),
      filled: kind === 'file' ? !!(el as HTMLInputElement).files?.length : kind === 'checkbox' ? (el as HTMLInputElement).checked : kind === 'combobox' ? !!el.value || !!clean(el.closest('[class*="control"]')?.querySelector('[class*="single-value"]')?.textContent) : !!el.value,
    };
    if (el instanceof HTMLSelectElement) {
      field.options = [...el.options].filter((o) => o.value && !o.disabled).map((o) => clean(o.textContent));
      field.filled = !!el.value && el.selectedIndex > 0;
    }
    out.push(field);
  }

  // Yes/No questions built from two buttons.
  for (const yes of document.querySelectorAll('button')) {
    const no = yes.nextElementSibling;
    if (clean(yes.textContent) !== 'Yes' || no?.tagName !== 'BUTTON' || clean(no.textContent) !== 'No' || !shown(yes)) continue;
    const parent = yes.parentElement!;
    const label = around([yes, no, ...parent.querySelectorAll('input')], []);
    yes.setAttribute('data-scout', `${index}.0`);
    no.setAttribute('data-scout', `${index}.1`);
    out.push({ index: index++, kind: 'buttons', label, options: ['Yes', 'No'], required: starred(parent, label), filled: parent.hasAttribute('data-scout-done') });
  }
  return out;
}

export interface Report {
  filled: string[];
  /** The same, complete, so you can copy the answers when only a person may submit. */
  answers: { label: string; value: string }[];
  /** Everything left for you. */
  yours: string[];
  /** Required questions it had no answer for. */
  unknown: (Field & { why: string; reusable: boolean })[];
  /** Notices that must be agreed to. */
  consents: string[];
  /** Other required fields only you can fill in. */
  blocked: string[];
}

export const emptyReport = (): Report => ({ filled: [], answers: [], yours: [], unknown: [], consents: [], blocked: [] });

/** Gets a missing answer from the person. Return undefined to leave the field empty. */
export type AskPerson = (field: Field, why: string) => Promise<string | undefined>;

const short = (label: string) => (label.length > 90 ? `${label.slice(0, 89)}…` : label);

/** The open list of a custom dropdown. Ordinary <select> options elsewhere on the page do not count. */
const choices = (frame: Frame) => frame.locator('[role=option]:visible');

async function put(frame: Frame, f: Found, value: string, resume: string): Promise<void> {
  const at = frame.locator(`[data-scout="${f.index}"]`);
  if (f.kind === 'file') return at.setInputFiles(resume);
  if (f.kind === 'select') return void (await at.selectOption({ label: value }));
  if (f.kind === 'checkbox') return at.check({ timeout: 2000 }).catch(() => at.evaluate((e) => (e as HTMLInputElement).labels?.[0]?.click()));
  if (f.kind === 'buttons') {
    const one = frame.locator(`[data-scout="${f.index}.${f.options!.indexOf(value)}"]`);
    await one.click({ timeout: 3000 });
    return one.evaluate((e) => e.parentElement!.setAttribute('data-scout-done', ''));
  }
  if (f.kind === 'radio' || f.kind === 'checkboxes') {
    const one = frame.locator(`[data-scout="${f.index}.${f.options!.indexOf(value)}"]`);
    return one.check({ timeout: 2000 }).catch(() => one.evaluate((e) => (e as HTMLInputElement).labels?.[0]?.click()));
  }
  if (f.kind === 'combobox') {
    const all = await choices(frame).allInnerTexts();
    const at = all.findIndex((t) => t.replace(/\s+/g, ' ').trim() === value);
    if (at < 0) throw new Error('choice not found');
    return choices(frame).nth(at).click({ timeout: 3000 });
  }
  await at.fill(value, { timeout: 5000 });
}

/** Opens a custom dropdown to see its choices. Leaves it open when there are some. */
async function openChoices(frame: Frame, f: Found, c: Context): Promise<string[]> {
  const at = frame.locator(`[data-scout="${f.index}"]`);
  await at.click({ timeout: 3000 });
  await choices(frame).first().waitFor({ timeout: 1500 }).catch(() => {});
  const read = async () => (await choices(frame).allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
  const names = await read();
  if (names.length) return names;
  // An empty list usually means "type to search", as in city boxes.
  const guess = decide({ ...f, options: undefined }, c);
  if (guess.do === 'fill') {
    const [city = '', country = ''] = guess.value.split(',').map((s) => s.trim());
    await at.pressSequentially(city, { delay: 40 });
    await choices(frame).first().waitFor({ timeout: 6000 }).catch(() => {});
    const hit = (await read()).find((n) => n.toLowerCase().startsWith(city.toLowerCase()) && n.toLowerCase().includes(country.toLowerCase()));
    if (hit) return [hit];
    await at.fill('');
  }
  await at.press('Escape');
  return [];
}

/** Fills what it knows and reports the rest. It never presses Submit. */
export async function fillFrame(frame: Frame, c: Context, resume: string, askPerson: AskPerson): Promise<Report> {
  const report = emptyReport();
  for (const f of await frame.evaluate(scan)) {
    if (f.filled || (!f.label && f.kind !== 'file')) continue;
    const name = short(f.label || 'File upload');
    try {
      if (f.kind === 'combobox') f.options = await openChoices(frame, f, c);
      if (f.kind === 'combobox' && !f.options?.length) {
        report.yours.push(`${name} (pick from the list)${f.required ? ' REQUIRED' : ''}`);
        // Ask how it should read. If your own answer is not in the list either, only you can finish it.
        const open = decide({ ...f, options: undefined }, c);
        if (f.required && open.do !== 'leave' && c.learned[normalise(f.label)] === undefined) {
          report.unknown.push({ kind: 'text', label: f.label, required: true, why: `This is a search box, and ${open.do === 'fill' ? `"${short(open.value)}" found nothing` : 'I need the word to search for'}. Type it the way the list would show it.`, reusable: isReusable({ ...f, kind: 'text' }) });
        } else if (f.required) report.blocked.push(name);
        continue;
      }
      let d = f.kind === 'combobox' && f.options!.length === 1 && /city|location/i.test(f.label) ? { do: 'fill' as const, value: f.options![0]! } : decide(f, c);
      if (d.do === 'ask') {
        if (f.kind === 'checkbox') f.options = ['Yes', 'No'];
        const typed = f.required ? await askPerson(f, d.why) : undefined;
        if (f.required && !typed) report.unknown.push({ kind: f.kind, label: f.label, required: true, options: f.options, why: d.why, reusable: isReusable(f) });
        d = typed && !(f.kind === 'checkbox' && typed === 'No') ? { do: 'fill', value: typed } : { do: 'leave', why: d.why };
      } else if (d.do === 'leave' && f.required) {
        (d.consent ? report.consents : report.blocked).push(name);
      }
      if (d.do === 'tick') {
        for (const v of d.values) await put(frame, f, v, resume);
        report.filled.push(`${name}: ${d.values.join(', ')}`);
        report.answers.push({ label: name, value: d.values.join(', ') });
      } else if (d.do === 'fill') {
        await put(frame, f, d.value, resume);
        report.filled.push(`${name}: ${f.kind === 'file' ? 'your tailored resume' : short(d.value)}`);
        if (f.kind !== 'file') report.answers.push({ label: name, value: f.kind === 'checkbox' ? 'tick it' : d.value });
      } else {
        if (f.kind === 'combobox') await frame.locator(`[data-scout="${f.index}"]`).press('Escape');
        report.yours.push(`${name} (${d.why})${f.required ? ' REQUIRED' : ''}`);
      }
    } catch {
      report.yours.push(`${name} (could not fill it)${f.required ? ' REQUIRED' : ''}`);
      if (f.required) report.blocked.push(name);
    }
  }
  return report;
}

/** Many companies embed the form in a frame, so every frame is checked. */
export async function fillPage(page: Page, c: Context, resume: string, askPerson: AskPerson): Promise<Report> {
  const total = emptyReport();
  for (const frame of page.frames()) {
    if (/recaptcha|hcaptcha|turnstile|challenges\.cloudflare/i.test(frame.url())) continue;
    const r = await fillFrame(frame, c, resume, askPerson).catch(() => undefined); // a frame can vanish while loading
    if (r) for (const k of ['filled', 'answers', 'yours', 'unknown', 'consents', 'blocked'] as const) (total[k] as unknown[]).push(...r[k]);
  }
  return total;
}
