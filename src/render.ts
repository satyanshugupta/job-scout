import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { assertResumeIsSafe } from './guard.ts';
import { escapeHtml as e, htmlToText } from './text.ts';
import type { Resume } from './types.ts';

const CSS = `
@page { size: A4; margin: 12mm 15mm; }
* { box-sizing: border-box; }
body { font: 10.5pt/1.3 Arial, "Liberation Sans", Helvetica, sans-serif; color: #1a1a1a; margin: 0; }
h1 { font-size: 20pt; line-height: 1.15; margin: 0; }
.headline { font-size: 11.5pt; margin: 2pt 0 4pt; }
.contact { font-size: 9.5pt; color: #333; }
h2 { font-size: 11.5pt; margin: 9pt 0 3pt; padding-bottom: 2pt; border-bottom: 1pt solid #888; break-after: avoid; }
h3 { font-size: 10.5pt; margin: 6pt 0 1pt; break-after: avoid; }
p { margin: 0 0 2pt; }
.row { display: flex; justify-content: space-between; gap: 12pt; }
.stack { color: #444; font-size: 9.5pt; break-after: avoid; }
ul { margin: 2pt 0 0; padding-left: 14pt; }
li { margin: 0 0 1pt; break-inside: avoid; }
a { color: inherit; text-decoration: none; }
`;

/** One column, real text and standard headings, so applicant tracking systems can read it. */
export function resumeHtml(r: Resume): string {
  const link = (u: string) => `<a href="${e(u)}">${e(u.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))}</a>`;
  const contact = [r.contact.location, r.contact.phone, r.contact.email].map(e).concat(r.contact.links.map(link));
  const list = (items: string[]) => `<ul>${items.map((b) => `<li>${e(b)}</li>`).join('')}</ul>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${e(r.name)} - Resume</title><style>${CSS}</style></head><body>
<h1>${e(r.name)}</h1><p class="headline">${e(r.headline)}</p><p class="contact">${contact.join(' | ')}</p>
<h2>Summary</h2><p>${e(r.summary)}</p>
<h2>Skills</h2>${r.skillGroups.map((g) => `<p><b>${e(g.group)}:</b> ${e(g.skills.join(', '))}</p>`).join('')}
${r.learning.length ? `<p><b>Currently learning:</b> ${e(r.learning.join(', '))}</p>` : ''}
<h2>Experience</h2><p class="row"><b>${e(r.employment.company)}</b><span>${e(r.employment.period)}</span></p>
${r.employment.titles.map((t) => `<p>${e(t)}</p>`).join('')}${r.employment.note ? `<p>${e(r.employment.note)}</p>` : ''}
${r.projects.map((p) => `<h3>${e(p.name)} (${e(p.domain)})</h3><p class="stack">${e(p.stack.join(', '))}</p>${list(p.bullets)}`).join('')}
<h2>Education</h2>${r.education.map((x) => `<p>${e(x)}</p>`).join('')}
${r.languages.length ? `<p><b>Spoken languages:</b> ${e(r.languages.join(', '))}</p>` : ''}
</body></html>`;
}

export async function openBrowser(): Promise<Browser> {
  return chromium.launch({
    executablePath: process.env.BROWSER_PATH || undefined,
    // Small servers have little shared memory. One page process is enough here.
    args: ['--disable-dev-shm-usage', '--renderer-process-limit=1', '--disable-gpu', '--disable-extensions'],
  });
}

/** One line fewer: from the last project that can spare one, since the best matches come first. */
function shorter(r: Resume): Resume | undefined {
  const at = r.projects.findLastIndex((p) => p.bullets.length > 1);
  if (at < 0) return undefined;
  return { ...r, projects: r.projects.map((p, i) => (i === at ? { ...p, bullets: p.bullets.slice(0, -1) } : p)) };
}

/** Writes the resume, shortened until it fits on one page. */
export async function writePdf(browser: Browser, resume: Resume, path: string, neverClaim: string[]): Promise<void> {
  assertResumeIsSafe(htmlToText(resumeHtml(resume)), neverClaim);
  await mkdir(dirname(path), { recursive: true });
  const page = await browser.newPage({ javaScriptEnabled: false });
  try {
    for (let r: Resume | undefined = resume; r; r = shorter(r)) {
      await page.setContent(resumeHtml(r));
      const pdf = await page.pdf({ preferCSSPageSize: true, tagged: true });
      await writeFile(path, pdf);
      if ((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length <= 1) return;
    }
  } finally {
    await page.close();
  }
}
