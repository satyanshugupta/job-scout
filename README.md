# job-scout

A job search assistant that runs on your own laptop. It finds remote jobs, drops the ones that do not fit, scores the rest, tailors a truthful resume for each and sends it to your phone on Telegram. For the jobs you approve, it fills in the application form and you press Submit.

It costs nothing to run. The only runtime dependency is Playwright, used to make PDFs and fill in forms.

```
job boards ──> filter ──> score ──> tailor ──> guard ──> Telegram ──> form ──> you
 public APIs   hard rules  0-100   rules + AI  no lies    ✅ / ❌     filled   Submit
```

## Why the guard matters

AI tools like to improve a resume by inventing things. Here the model may only reword sentences that are already in your profile. Code, not a prompt, then checks every line. A rewrite is thrown away and the original kept if it adds:

- a number or percentage
- a technology that was not in the original sentence
- a stronger claim, such as "led", "architected" or "mentored"
- pay, notice period, a link, or any phrase on your own "never claim" list

Your name, phone number, email and links are never sent to the model. The model also reads job ads, which are untrusted text, so nothing it returns can do more than replace a sentence that passes the guard.

## Try it in two minutes

You need Node.js 22.18 or newer.

```bash
git clone https://github.com/satyanshugupta/job-scout.git
cd job-scout
npm install
npx playwright install chromium
npm run demo
```

The demo is offline. It uses a made-up person and ten sample jobs, explains why it dropped seven, and writes three resumes to `out/demo`.

## Set it up for yourself

1. Copy the example files, then edit them:

   ```bash
   cp -r examples/private private
   cp .env.example .env
   ```

   - `private/profile.json`: your skills, projects and the sentences a resume may use
   - `private/answers.json`: years per skill, notice period and pay, used only on application forms
   - `private/settings.json`: minimum pay, blocked companies, job titles and company boards

2. On Telegram, message **@BotFather**, send `/newbot`, and put the token in `.env`.
3. Send your new bot any message, then run `npm run scout -- doctor`. It prints the chat ID to add to `.env`.
4. Optional: add a free Gemini key to `.env`. Without one, resumes are tailored by rules only. Google may use free-tier prompts to improve its products.
5. Run it:

   ```bash
   npm run scout -- run
   npm run scout -- list rejected
   ```

6. Tap ✅ on the jobs you like in Telegram, then:

   ```bash
   npm run scout -- apply
   ```

To run it at 9 every morning, add this with `crontab -e`, using your own path and the output of `which npm`:

```
0 9 * * * cd /home/you/job-scout && /path/to/npm run -s scout -- run >> out/run.log 2>&1
```

`private/`, `out/` and `.env` are ignored by Git, and CI fails if one of them is ever committed.

## Applying

`apply` opens each approved job in a browser window. Go to the application form, press Enter in the terminal, and it fills in what it knows and attaches the resume made for that job.

- **It never guesses.** An unknown required question is asked in the terminal. Short answers are remembered for next time.
- **It never rounds up.** 1.9 years becomes "almost 2 years", or 1 when a form wants a whole number. If two choices could fit, it asks.
- **It leaves some things to you:** passwords, ID numbers, personal questions such as gender or disability, legal consent, CAPTCHAs, and the Submit button.
- **It stays off job boards that restrict bots,** including LinkedIn, Naukri, Indeed and Himalayas. It works on the company's own form.

## Where jobs come from

| Source | How |
|---|---|
| [Himalayas](https://himalayas.app) | Public remote jobs API, filtered to your country |
| Greenhouse, Lever, Ashby | Each company's public job-board API. Add a company by putting its board name in `settings.json` |

It does not log in to LinkedIn, Naukri or Indeed, because their terms do not allow bots.

## How a job is judged

**Hard rules** drop a job if it is not remote, not open to your country, not full time, pays below your minimum, asks for too many years, is too old, or is from a blocked company. Anything unclear, such as unlisted pay, is kept and flagged for you.

**The score** gives 55 points for stack coverage, 20 for JavaScript focus, 10 for the title, 10 for experience and 5 for listed pay. Skills marked `learning` never count as a match.

## Code map

| Path | Job |
|---|---|
| `src/sources/` | One parser per board, all returning the same `Job` shape |
| `src/filter.ts`, `src/score.ts` | Rules and scoring |
| `src/tailor.ts` | Picks projects and sentences, then asks the model to reword |
| `src/guard.ts` | Rejects invented claims |
| `src/answers.ts` | Decides what goes in a form field, or that it must ask |
| `src/form.ts`, `src/apply.ts` | Reads and fills forms, and runs the apply session |
| `src/render.ts` | Resume to PDF |
| `src/store.ts` | SQLite history, so a job is never sent twice |
| `src/telegram.ts` | Messages and buttons |

There is no build step: Node runs the TypeScript files directly. `npm test` runs the tests and `npm run typecheck` checks the types.

## Status

Version 0.2 finds, scores, tailors, notifies and fills in forms. You always press Submit.
