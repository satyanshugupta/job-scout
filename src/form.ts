import type { Frame, Page } from 'playwright';
import { decide, type Context, type Field } from './answers.ts';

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
  let index = 0;
  document.querySelectorAll('[data-scout]').forEach((e) => e.removeAttribute('data-scout'));

  for (const el of document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')) {
    const type = el instanceof HTMLInputElement ? el.type : '';
    if (['hidden', 'submit', 'button', 'reset', 'image', 'search', 'range', 'color'].includes(type)) continue;
    if (el.disabled || (el as HTMLInputElement).readOnly || /captcha/i.test(`${el.name} ${el.id}`)) continue;
    const choice = type === 'radio' || type === 'checkbox';
    // Hidden text boxes are usually traps for bots, so they are left empty.
    if (type !== 'file' && !shown(el) && !(choice && shown(el.labels?.[0]))) continue;

    if (type === 'radio') {
      const key = `${el.form ? [...document.forms].indexOf(el.form) : ''}:${el.name || index}`;
      if (groups.has(key)) continue;
      groups.add(key);
      const all = [...document.querySelectorAll<HTMLInputElement>('input[type=radio]')].filter((r) => r === el || (r.name === el.name && r.form === el.form));
      const options = all.map((r) => labelText(r) || clean(r.getAttribute('aria-label')) || r.value);
      const set = el.closest('fieldset, [role=radiogroup]');
      const label = byIds(set?.getAttribute('aria-labelledby') ?? null) || clean(set?.querySelector('legend')?.textContent) || clean(set?.getAttribute('aria-label')) || around(all, options);
      all.forEach((r, k) => r.setAttribute('data-scout', `${index}.${k}`));
      out.push({ index: index++, kind: 'radio', label, options, required: all.some((r) => r.required) || set?.getAttribute('aria-required') === 'true' || /[*✱]/.test(label), filled: all.some((r) => r.checked) });
      continue;
    }

    const combo = el.getAttribute('role') === 'combobox';
    const kind = type === 'file' ? 'file' : type === 'checkbox' ? 'checkbox' : el instanceof HTMLSelectElement ? 'select' : combo ? 'combobox' : el instanceof HTMLTextAreaElement ? 'textarea' : type === 'number' ? 'number' : 'text';
    const label = byIds(el.getAttribute('aria-labelledby')) || labelText(el) || clean(el.getAttribute('aria-label')) || around([el], []) || clean((el as HTMLInputElement).placeholder) || el.name;
    el.setAttribute('data-scout', String(index));
    const field: Found = {
      index: index++, kind, label,
      required: el.required || el.getAttribute('aria-required') === 'true' || /[*✱]/.test(label),
      filled: kind === 'file' ? !!(el as HTMLInputElement).files?.length : kind === 'checkbox' ? (el as HTMLInputElement).checked : kind === 'combobox' ? !!el.value || !!clean(el.closest('[class*="control"]')?.querySelector('[class*="single-value"]')?.textContent) : !!el.value,
    };
    if (el instanceof HTMLSelectElement) {
      field.options = [...el.options].filter((o) => o.value && !o.disabled).map((o) => clean(o.textContent));
      field.filled = !!el.value && el.selectedIndex > 0;
    }
    out.push(field);
  }
  return out;
}

export interface Report { filled: string[]; yours: string[] }

/** Gets a missing answer from the person. Return undefined to leave the field empty. */
export type AskPerson = (field: Field, why: string) => Promise<string | undefined>;

const short = (label: string) => (label.length > 90 ? `${label.slice(0, 89)}…` : label);

async function put(frame: Frame, f: Found, value: string, resume: string): Promise<void> {
  const at = frame.locator(`[data-scout="${f.index}"]`);
  if (f.kind === 'file') return at.setInputFiles(resume);
  if (f.kind === 'select') return void (await at.selectOption({ label: value }));
  if (f.kind === 'radio') {
    const one = frame.locator(`[data-scout="${f.index}.${f.options!.indexOf(value)}"]`);
    return one.check({ timeout: 2000 }).catch(() => one.evaluate((e) => (e as HTMLInputElement).labels?.[0]?.click()));
  }
  if (f.kind === 'combobox') {
    const option = frame.getByRole('option', { name: value, exact: true }).first();
    return option.click({ timeout: 3000 });
  }
  await at.fill(value, { timeout: 5000 });
}

/** Opens a custom dropdown to see its choices. Leaves it open when there are some. */
async function openChoices(frame: Frame, f: Found): Promise<string[]> {
  const at = frame.locator(`[data-scout="${f.index}"]`);
  await at.click({ timeout: 3000 });
  await frame.getByRole('option').first().waitFor({ timeout: 1500 }).catch(() => {});
  const names = (await frame.getByRole('option').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
  if (!names.length) await at.press('Escape');
  return names;
}

/** Fills what it knows and reports the rest. It never presses Submit. */
export async function fillFrame(frame: Frame, c: Context, resume: string, askPerson: AskPerson): Promise<Report> {
  const report: Report = { filled: [], yours: [] };
  for (const f of await frame.evaluate(scan)) {
    if (f.filled || (!f.label && f.kind !== 'file')) continue;
    const name = short(f.label || 'File upload');
    try {
      if (f.kind === 'combobox') f.options = await openChoices(frame, f);
      if (f.kind === 'combobox' && !f.options?.length) {
        report.yours.push(`${name} (pick from the list)`);
        continue;
      }
      let d = decide(f, c);
      if (d.do === 'ask') {
        const typed = f.required ? await askPerson(f, d.why) : undefined;
        d = typed ? { do: 'fill', value: typed } : { do: 'leave', why: d.why };
      }
      if (d.do === 'fill') {
        await put(frame, f, d.value, resume);
        report.filled.push(`${name}: ${f.kind === 'file' ? 'your tailored resume' : short(d.value)}`);
      } else {
        if (f.kind === 'combobox') await frame.locator(`[data-scout="${f.index}"]`).press('Escape');
        report.yours.push(`${name} (${d.why})${f.required ? ' REQUIRED' : ''}`);
      }
    } catch {
      report.yours.push(`${name} (could not fill it)${f.required ? ' REQUIRED' : ''}`);
    }
  }
  return report;
}

/** Many companies embed the form in a frame, so every frame is checked. */
export async function fillPage(page: Page, c: Context, resume: string, askPerson: AskPerson): Promise<Report> {
  const total: Report = { filled: [], yours: [] };
  for (const frame of page.frames()) {
    if (/recaptcha|hcaptcha|turnstile|challenges\.cloudflare/i.test(frame.url())) continue;
    const r = await fillFrame(frame, c, resume, askPerson).catch(() => undefined); // a frame can vanish while loading
    total.filled.push(...(r?.filled ?? []));
    total.yours.push(...(r?.yours ?? []));
  }
  return total;
}
