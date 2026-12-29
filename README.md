# job-scout

A job search assistant that runs on your laptop or a small free server. It finds remote jobs, drops the ones that do not fit, scores the rest, tailors a truthful resume for each and sends it to your phone on Telegram. It then applies on company forms, asks you on Telegram when it does not know an answer, and learns from your taps and interviews.

It costs nothing to run. The only runtime dependency is Playwright, used to make PDFs and fill in forms.

```
job boards ──> filter ──> score ──> tailor ──> guard ──> form ──> your ✅ ──> submit
 public APIs   hard rules  0-100   rules + AI  no lies   filled    Telegram      │
                             ^                                                  v
                             └────────── learns from taps and interviews ───────┘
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
   - `private/answers.json`: when you started each skill, notice period and pay, used only on application forms
   - `private/settings.json`: minimum pay, blocked companies, job titles and company boards

2. On Telegram, message **@BotFather**, send `/newbot`, and put the token in `.env`.
3. Send your new bot any message, then run `npm run scout -- doctor`. It prints the chat ID to add to `.env`.
4. Optional: add a free Gemini key to `.env`. Without one, resumes are tailored by rules only. Google may use free-tier prompts to improve its products.
5. Run it:

   ```bash
   npm run scout -- run
   npm run scout -- list rejected
   ```

6. Let it run by itself on Linux, three times a day whenever the computer is on:

   ```bash
   npm run scout -- schedule on
   ```

### Experience that grows by itself

`answers.json` holds dates, not years, so nothing goes out of date:

| You write | Meaning |
|---|---|
| `{ "since": "2023-12" }` | Still using it, so it grows every month |
| `{ "since": "2021-01", "until": "2022-01" }` | Used in the past |
| `{ "months": 6 }` | A fixed amount |
| `null` | Ask me |

`experienceSince` works the same way for your total, and `{years}` in the profile summary is replaced with it. It always rounds down.

## Run it without your laptop

`npm run scout -- serve` stays on: it searches at the times in `settings.json` and reacts to your taps within a minute. The `Dockerfile` runs it on any small server. CI builds that image and runs the demo in it with 512 MB of memory.

On [Railway](https://railway.com):

1. On your laptop, run `npm run scout -- cloud`. It writes `private/railway-variables.txt`, with your keys, your three private files and the jobs you have already seen.
2. In Railway, create a project from this GitHub repository.
3. Paste the file into **Variables > Raw Editor**, then delete it from your laptop.
4. Add a volume to the service with the mount path `/data`. The bot refuses to start without one, because it would forget where it has applied.
5. Deploy. It says hello on Telegram.
6. On your laptop, run `npm run scout -- schedule off`. Only one copy may read the Telegram bot.

After you change a private file, repeat steps 1 and 3. What the server has learned is kept.

`private/`, `out/` and `.env` are ignored by Git, and CI fails if one of them is ever committed.

## Applying

For each good match it looks for the company's own form on Greenhouse, Lever or Ashby, fills it in and attaches the resume made for that job. `auto.mode` in `settings.json`, or `/auto` on Telegram, decides what happens next:

| Mode | What it does |
|---|---|
| `ask` (default) | Sends you a picture of the filled form. It submits only after you tap **Submit it** under that picture |
| `on` | Submits by itself when every guardrail passes, and shows you the form when one does not |
| `off` | Never touches forms |

For every other job it sends you the link and the resume. `npm run scout -- apply` opens those in a browser window and helps you fill them in, and you press Submit.

### Guardrails

The form is filled in, but shown to you instead of being sent, if any one of these is true:

- the score is below `auto.minScore`, or the AI check is not "good"
- the location, remote status or job type is unclear, or it asks for more years than you have
- a notice needs your agreement, `auto.dailyMax` is reached, or you asked for the job yourself by tapping

You get only the link and the resume if you applied to the same company within `auto.companyGapDays` (recruiters in `auto.agencies` are exempt, as they post for many employers), if the form wants something only you may enter, or if the site turns the server away. A CAPTCHA is never solved or worked around: you get the resume, the link and every answer ready to copy, and press Submit yourself.

### When something goes wrong

A dropped connection is tried again, and a failed search runs again ten minutes later instead of waiting for the next set time. You hear about it only after three failures. `/search` starts one at once.

It watches whether the page really sent anything. If nothing left the page, it tries once more on a fresh page, and then tells you what the form complained about. If something may have been sent, it never sends it again by itself: you get a picture of the page and can answer "it went through" or "try again". When one kind of site blocks the server three times in a row, it leaves that site's jobs to you for two weeks.

### Answers

- **It never guesses.** An unknown required question is asked on Telegram, one at a time. Tap a choice, tick several, type a word to search a long list, or write your own answer. You can also put it off, change it later or skip the job. Short answers are remembered, so the same question is asked once for all jobs.
- **It never rounds up.** 1.9 years becomes "almost 2 years", or 1 when a form wants a whole number. If two choices could fit, it asks.
- **It recognises the same question in other words,** with the optional AI. Technologies and numbers must match exactly, and only the questions are sent, not your answers.
- **It drafts long answers** from your own profile, through the same guard as the resume. You tap to use the draft or reply with your own words.
- **It leaves some things to you:** passwords, ID numbers and your date of birth are never asked for. Personal questions such as gender stay blank unless the form insists, and then it asks you.
- **It stays off job boards that restrict bots,** including LinkedIn, Naukri, Indeed and Himalayas. It works on the company's own form.

## Referrals

In [Ashby's hiring data](https://www.ashbyhq.com/talent-trends-report/reports/referrals), about 3% of cold applications led to an interview, and about 40% of referrals did. So every job has a **Get a referral** button: a short, true message to copy and links to find people at the company. You choose whom to ask and send it yourself.

## Emails

A job shows an **Email them** button only when there is an address to write to. For all others, apply on their page: hunting for addresses by hand is not worth your time. `/email` lists recent jobs you can still write to.

**With your Gmail connected,** you see the finished email and the resume that goes with it. You can add a line of your own, change the text or the address, and then tap **Send it**. Nothing is sent without that tap, and the same email can never go out twice. Five days later you can send one reminder the same way.

**Without it,** you get the resume as a file to share into Gmail, and the address, the subject and the text to copy.

To connect Gmail, follow the three steps at the top of [`google/send-mail.gs`](google/send-mail.gs). It is a small script in your own Google account with permission to send mail and nothing else: it cannot read your inbox. It pairs with your bot through a secret key that nobody has to copy, takes one address at a time and stops at ten emails a day.

- **The text is true.** It uses only sentences from your profile, passes the same guard as the resume, and never mentions pay.
- **The address** comes from the ad. If there is none, the bot looks in the company's other open ads, then on its own website (careers and contact pages, at most four, obeying `robots.txt`). From websites it takes only shared mailboxes such as `careers@` or `hr@`, never a person's own address. No account or key is needed. A [Hunter](https://hunter.io) key is used too if you have one, but signing up there needs a work email. If nothing is found, there is no email button. When the ad says what to send, that part is shown above the email. Addresses are never guessed, and LinkedIn and job sites are not read for them. Addresses for privacy, disability support or reporting fraud are ignored.
- **It warns you** about personal addresses, about writing to the same address again, and when five emails in a day are enough.

## How it learns

Every ✅, ❌, interview and rejection is an example. After ten, each trait of a job (a technology, a word in the title, the source) gets its average result, pulled towards zero until there is enough evidence. An interview counts four times as much as a tap. Learning can move a score by at most 15 points and can never switch off a hard rule. `npm run scout -- learned` shows what it knows.

It also learns your skills. When a job wants something your profile does not mention, tap **I know some of these skills**, choose how long you have used it, and it counts from then on: in scores, on resumes and in forms. Open jobs are scored again, and jobs dropped only for their score get a second look. Once a week it asks about the skills that hold back the most jobs. "Never used it" is remembered too, so it does not ask twice.

## Where jobs come from

| Source | How |
|---|---|
| [freehire](https://freehire.me) | Free API over company boards and job sites. Jobs with a Greenhouse, Lever or Ashby form can be filled in for you. Recent jobs from every other site that name your main skills are sent with a tailored resume, and you apply |
| [Hacker News](https://news.ycombinator.com/submitted?id=whoishiring) | The monthly "Who is hiring?" thread, read through its [public search API](https://hn.algolia.com/api). Founders post there themselves, and about half give an email address. Ads for remote roles are kept, with the country limits and pay they state. Anyone can post, so check the company |
| [Himalayas](https://himalayas.app) | Public remote jobs API, filtered to your country |
| Greenhouse, Lever, Ashby | Each company's public job-board API. Add a company by putting its board name in `settings.json` |

It does not log in to LinkedIn, Naukri or Indeed, because their terms do not allow bots.

## How a job is judged

**Hard rules** drop a job if it is not remote, not open to your country, not full time, pays below your minimum, asks for too many years, is too old, or is from a blocked company. Anything unclear, such as unlisted pay, is kept and flagged for you. An unusual job title is allowed only if at least 75% of the technologies match and the listed pay reaches your minimum.

**The score** gives 55 points for stack coverage, 20 for JavaScript focus, 10 for the title, 10 for experience and 5 for listed pay. Skills marked `learning` never count as a match.

## Code map

| Path | Job |
|---|---|
| `src/report.ts` | Counts applications, replies and interviews. Sent once a week, or with `/report` |
| `src/sources/` | One parser per board, all returning the same `Job` shape |
| `src/filter.ts`, `src/score.ts` | Rules and scoring |
| `src/tailor.ts` | Picks projects and sentences, then asks the model to reword |
| `src/guard.ts` | Rejects invented claims |
| `src/answers.ts` | Decides what goes in a form field, or that it must ask |
| `src/form.ts` | Reads and fills forms |
| `src/auto.ts`, `src/submit.ts` | Guardrails, automatic applying and honest success checks |
| `src/apply.ts` | The hands-on apply session |
| `src/email.ts` | Writes the email and finds the address in the ad |
| `src/gmail.ts`, `google/send-mail.gs` | Send an email from your own Gmail |
| `src/recruiter.ts` | Finds where to write when the ad gives no address |
| `src/direct.ts` | Finds the company's own form for a job seen on a board |
| `src/learn.ts` | Learns from taps and results |
| `src/skills.ts` | Skills you add from Telegram |
| `src/assist.ts` | Same question in other words, and drafts for long answers |
| `src/schedule.ts` | Background runs on Linux |
| `src/serve.ts`, `src/cloud.ts` | The always-on version, and moving your settings to a server |
| `src/render.ts` | Resume to PDF |
| `src/store.ts` | SQLite history, so a job is never sent twice |
| `src/telegram.ts` | Messages and buttons |

There is no build step: Node runs the TypeScript files directly. `npm test` runs the tests and `npm run typecheck` checks the types.

## Credits

These projects shaped parts of this one:

- [freehire](https://github.com/strelov1/freehire) (MIT): the main job source, and flagging adverts that never close
- [ats-job-boards-reference](https://github.com/gubidonius/ats-job-boards-reference) (MIT): how to read pay ranges on Greenhouse
- [job-application-agent](https://github.com/vaibhavarora14/job-application-agent) (MIT): telling "you already applied" apart from success

## Status

Version 0.7 finds, scores, tailors, applies, learns and runs without a laptop.

Please do not run the job search itself on GitHub's hosted Actions runners. GitHub's terms allow those only for building, testing and publishing a project. The workflow here only runs the tests.
