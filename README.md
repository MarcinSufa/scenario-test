<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.png">
    <img src="docs/assets/hero-light.png" width="880" alt="scenario-test, a Claude Code plugin for any repo with Playwright, run as /scenario-test PROJ-123. Headline: A ticket in. Red before the fix, green after it. Four cards run left to right. 01 Source: what you hand it, a Jira key, a Slack link or a sentence, shown as a bug report saying a CSV export drops the last row. 02 Spec: a test per requirement, with a Playwright snippet that exports a CSV and expects 25 rows. 03 Red, before fix: requirement R1 is red-matches-ticket, R2 is red and confirmed, R3 is a gap, with a likely cause pointing at a source file and line. 04 Green, after fix: R1 and R2 pass on unchanged test code, R3 stays a gap, and a cause check says the fix commit changed the file the likely cause named.">
  </picture>
</p>

<p align="center">
  <img alt="Claude Code plugin" src="https://img.shields.io/badge/Claude_Code-plugin-6f42c1.svg">
  <img alt="Playwright 1.65" src="https://img.shields.io/badge/Playwright-1.65-2ead33.svg">
  <img alt="Status: early" src="https://img.shields.io/badge/status-early-orange.svg">
</p>

**A bug report in, a Playwright test out, proved red before the fix and green after it.**

Run `/scenario-test` in any repository that already has Playwright and hand it a Jira ticket, a Slack post or one sentence. It writes a Playwright test in your repository, runs it against the app as it is today, and proves the test fails for the reason the ticket gives. Once the bug is fixed, it runs the same test code again and checks that it passes. Scripts, not the model, decide every verdict: from the Playwright report, plus your answer when a failure needs confirming.

[What it is](#what-it-is) · [What you can feed it](#what-you-can-feed-it) · [Install](#install) · [Try it](#try-it) · [Guides](#guides) · [How it works](#how-it-works) · [Outcomes](#what-each-outcome-means) · [The dashboard](#the-dashboard) · [Privacy](#privacy) · [Requirements](#requirements) · [Development](#development)

| Red run | Green run | You |
| --- | --- | --- |
| Proves each requirement fails today, on the ticket's own numbers | Passes on the same test code after the fix | Fix the bug, commit, decide. The plugin never commits, pushes or posts |

<p align="center">
  <img src="docs/assets/dashboard-demo.gif" width="880" alt="A walkthrough of the dashboard for a failed test of an invoice app whose CSV export drops the last row. The steps are listed in plain words and the failure in one sentence: the CSV has 24 invoice rows instead of 25. A click on the failed step shows its Playwright code, Show details opens the full error with expected 25 and received 24, the Likely cause tab names app/export.js line 10 with the basis and one check, and the Dark mode button switches the page to dark.">
</p>
<p align="center"><sub>The dashboard of a real red run on a small demo app, with step notes, a one-sentence failure, a likely cause and a team theme. See <a href="#the-dashboard">The dashboard</a>.</sub></p>

## What it is

A test written after a fix often passes for the wrong reason: it was never seen failing. scenario-test writes the test first and keeps the proof. Each requirement in the ticket becomes one test, and each test gets a recorded outcome: failed on the ticket's actual value, failed and confirmed by you, already passing, or not testable (a gap, with the reason).

The plugin works in a repository that already has Playwright. It reuses your page objects, helpers and test rules instead of inventing its own, and it works in your current checkout without creating branches or worktrees.

The repo contains the `/scenario-test` skill, the scripts it calls, a Playwright reporter that builds the dashboard, and their tests.

## What you can feed it

Any of these starts the same flow. The skill works out which one it got from the argument.

| Source | How you pass it | How the skill reads it |
| --- | --- | --- |
| **Jira ticket** ([setup](docs/jira.md)) | `/scenario-test PROJ-123` or the issue URL | `fetch-jira.mjs` with an API token (credentials masked), else the session's Atlassian tools, else it asks you to paste the ticket |
| **Slack message** ([setup](docs/slack.md)) | `/scenario-test <message link>` | A Slack tool in the session reads the message and its thread; without one it asks for a paste |
| **Pasted Slack post** | Text starting with `Slack post:` | Read as a Slack source with no link, handy when the bot or the session has no Slack access |
| **A sentence** | `/scenario-test The CSV export should contain all 25 rows of the report` | Becomes a typed scenario. With no expected result stated, the skill proposes one and asserts it only after you confirm |
| **No person at all** | `node scripts/headless.mjs <Jira key, issue URL or sentence>` or `--slack-file <post.txt>` | Same flow in a non-interactive session (CI, a chat bot): questions become recorded assumptions or gaps, nothing is committed or pushed |

Whatever the source, the skill first writes a brief of numbered requirements in its own words and reads it back, so a vague Slack thread and a precise Jira ticket end up in the same shape. It also says which parts it could not read, such as an attachment or the rest of a thread.

## Install

In Claude Code, add this repository as a plugin marketplace and install the plugin:

```text
/plugin marketplace add MarcinSufa/scenario-test
/plugin install scenario-test@scenario-test
```

The scripts have no runtime dependencies of their own. They use the Playwright already installed in the repository under test.

## Try it

In the repository you want to test, write a profile once. The skill reads your Playwright config, test folders and rules, proposes what they show and asks about the rest (environment URLs, and whether an environment holds test data only):

```text
/scenario-test init
```

Then hand it a source:

```text
/scenario-test PROJ-123
/scenario-test https://example.slack.com/archives/C0123/p1700000000000000
/scenario-test The CSV export should contain all 25 rows of the report, today it has 24
```

After the bug is fixed, verify the same test, naming the fix commit:

```text
/scenario-test verify PROJ-123 --fix <commit>
```

To run without a person (a CI job or a chat bot), call the headless entry point from the repository:

```sh
node "<plugin root>/scripts/headless.mjs" PROJ-123 --summary-file summary.json
```

It starts a non-interactive session that cannot commit, push or move the checkout, and questions it would have asked become recorded assumptions or gaps. It needs a committed `.scenario-test/profile.json`, and its exit code says what happened: 0 complete, 1 error, 2 wrong arguments, 3 needs a person, 4 blocked. [Running in CI pipelines](docs/ci-pipelines.md) covers the secrets, the exit codes, the summary file and taking the evidence off a runner.

## Guides

| Guide | Covers |
| --- | --- |
| [Connecting Jira](docs/jira.md) | API token or credentials file for `fetch-jira.mjs`, `--check`, masking, the Atlassian tool and paste routes |
| [Connecting Slack](docs/slack.md) | Message links with a Slack tool, `Slack post:` pastes, `--slack-file` for bots |
| [From a ticket to a draft pull request](docs/cloud-draft-pr.md) | A ready GitHub Actions workflow that opens a draft pull request with the spec |
| [The report on a pull request](docs/pr-artifacts.md) | `pr-artifact.mjs`: the report and the dashboard on a pull request's Artifacts tab, from your machine or GitHub Actions |
| [Running in CI pipelines](docs/ci-pipelines.md) | `headless.mjs` in GitLab CI and other runners, exit codes, packing the dashboard, moving evidence |
| [Branding the dashboard](docs/branding.md) | Team name, logo, a starter theme, all CSS variables, fonts and the security rules |

## How it works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/how-it-works-dark.png">
    <img src="docs/assets/how-it-works-light.png" width="880" alt="How scenario-test handles one ticket, in eight cards over two rows. Top row, left to right: 01 Read, a brief of numbered requirements read back to you before any code. 02 Check the app, a preflight of env vars, secret files and base URL plus a probe test; a down app stops the run. 03 Write, one test per requirement from your page objects and helpers. 04 Run before the fix, each test classified, with up to two repair runs for a broken test; a dashed red arrow labelled test bug: repair loops back to the Write card. A red arrow labelled proved red leads down to the bottom row, right to left: 05 Explain, a likely-cause hypothesis per proved red with file and line, basis and one check. 06 You, fix the bug; the plugin makes no commit, branch, push or post. 07 Run after the fix, the same tests in the green environment, where changed test code needs your yes. 08 Show, a dashboard with video, steps, failure screen, likely cause and a fix prompt per test.">
  </picture>
</p>

1. **Read.** The agent lists the source's claims with their place and date, then turns them into a brief: kind (bug, feature or scenario), numbered requirements, each with its expected result and the ticket's actual result when stated. A separate read-only agent that did not write them looks for evidence of the opposite of each requirement and for results nobody can measure; `check-disputes.mjs` drops every finding whose quote is not really in the ticket or a tracked file. A disputed requirement gets a question and becomes a gap, never an assertion; the others proceed. The agent reads the brief back with its assumptions, disputes and what it did not read, and asks one question when two readings would give different tests. Nothing is generated before you confirm.
2. **Check the app.** `preflight.mjs` checks the profile, the required env variable names, that the env file and login state are git-ignored, and the base URL; `probe.mjs` runs a tiny test through your Playwright config to prove it starts and reaches the expected base URL. If the app is down the run ends as inconclusive, so a broken environment is never reported as a bug.
3. **Write.** One spec, one test per requirement. The ticket's expected results go inside `expected:` steps. `check-spec.mjs` checks the spec against the confirmed requirements before it runs.
4. **Run before the fix.** `run.mjs` runs Playwright, reads the report and classifies each test (see [Outcomes](#what-each-outcome-means)). A broken test gets at most two repair runs, and a repair may never change an assertion inside an `expected:` step.
5. **Explain.** For each requirement proved red, the agent traces the failing step into the app code and records a likely cause: the files and lines to read first, what supports it, its confidence and one check that would confirm or refute it.
6. **You fix the bug.** In your code, with your commit.
7. **Run after the fix.** `verify.mjs` runs the same tests in the green environment. If the test code changed since the red run, it shows the diff and asks before accepting it. With `--fix <commit>` it also reports whether the fix touched the files each likely cause named.
8. **Show.** Every run writes a dashboard; `single-file.mjs` packs it into one HTML file you can attach to a ticket. `pr-artifact.mjs` puts it on a pull request's Artifacts tab, with the video playing in place ([how](docs/pr-artifacts.md)).

The evidence (requirements, red run, confirmations, green run) records a hash of every `expected:` step and the commit it ran on, so a test whose assertions changed after the red run cannot quietly inherit its proof.

## What each outcome means

| Outcome | Meaning | What happens |
| --- | --- | --- |
| `red-matches-ticket` | Failed inside an `expected:` step, and the value the app showed equals the ticket's actual result | Counts as proof, no question asked |
| `red-unconfirmed` | Failed inside an expected step, but the value does not settle it | You are asked: the ticket's bug, a wrong test, or not sure? |
| `environment-suspect` | A page load or backend call failed outside the tested steps | Stops and asks; no repairs |
| `test-bug` | Failed somewhere that proves nothing about the product | Repaired, at most two runs |
| `already-holds` | Passed | Left passing, never forced red |
| `gap` | Not automatable, or no expected result stated | Reported with its reason |
| `inconclusive` | Preflight failed, the run did not start, or the report is incomplete | Reported, nothing repaired |

A ticket run is **red-first** when every requirement is proved red or already holds and at least one is proved red. Otherwise it is **partial**, and the report names the requirements that keep it partial. A typed scenario that passes is a regression guard (**holds**); one that fails on the stated value is a **defect found**.

## The dashboard

Each run writes a dashboard with one card per test: the requirement, its outcome, the steps with timings, the video, failure screenshots and the test code. After the run, the agent gives each step a short note in plain words and each failure one sentence on what happened; a click on a step shows its Playwright code, and a click on the sentence shows the full error. A proved red test also gets a **Likely cause** tab, labelled as a hypothesis, and a **Fix with a coding agent** tab with a ready prompt for your coding agent. After `verify --fix`, the card says whether the fix changed the files the likely cause named.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dashboard-dark.png">
    <img src="docs/assets/dashboard-light.png" width="880" alt="The dashboard of a failed test, branded Acme QA. The header counts one failed, one passed and one skipped test. The card shows expected 25, received 24 at step 3 of 3, the three steps in plain words with the failed one marked, the sentence: the CSV has 24 invoice rows instead of 25, the last invoice is missing, and beside it the video of the run with a step timeline. Below are the tabs Test code, Fix with a coding agent and Likely cause.">
  </picture>
</p>

On GitHub, `pr-artifact.mjs` publishes the dashboard and a Markdown report on the pull request's **Artifacts** tab, where reviewers watch the video without downloading anything: see [The report on a pull request](docs/pr-artifacts.md).

The page has a light and a dark mode, and can carry your team's name, logo, colours and fonts: see [Branding the dashboard](docs/branding.md).

## Privacy

- App passwords and tokens stay in the repository env file and storage state, read by Playwright and the scripts. The Jira token (environment variables or a credentials file) is read only by `fetch-jira.mjs`. The model sees none of them.
- Raw Playwright output may hold logged data, so the scripts keep it in the local evidence folder and give the model only outcomes, step titles and file paths. Failure messages and page snapshots reach the model only for an environment the profile marks as test data only.
- Credentials pasted into a Jira ticket are masked on the token route. Text pasted into the chat is not, so the agent flags any credential it sees and advises rotating it.
- Every run records video and keeps any failure screenshots, and they show whatever the app showed. Dashboard text is masked for known credential values, images and video are not. Watch the dashboard before sharing it outside the team.
- An exported evidence folder holds the requirements, the evidence, the last probe records and a git bundle of the red snapshot. Values of the variables the profile requires are masked in its text, as in the headless summary. Raw logs, reports, videos, page snapshots and the dashboard stay out. The bundle contains the repository's test code, so share the folder only with people who may read the repository.
- The plugin writes requirements and file names in its own words and copies no customer names, e-mails or order numbers from the source.

## Requirements

- Claude Code with plugin support.
- Node.js. CI runs Node 24.
- A Git repository with JavaScript or TypeScript tests on `@playwright/test` 1.42 or newer and a working config (`.ts`, `.mts`, `.js`, `.mjs` or `.cjs`). Reading a page with `probe.mjs --route` needs 1.49 or newer. CI runs Playwright 1.65.
- A web app served over HTTP or HTTPS, with its address in Playwright's `baseURL`. The app's source code may be in another repository; the likely cause is then left out.
- For Jira, either `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN` in the environment (or a JSON file named by `JIRA_CREDENTIALS_FILE`) for `fetch-jira.mjs`, or an Atlassian tool in the session, or a pasted ticket. See [Connecting Jira](docs/jira.md).
- For Slack, a session tool that reads the message and its thread, or a pasted post. See [Connecting Slack](docs/slack.md).

## Development

```sh
npm install
npx playwright install chromium
npm test
```

The tests use fixture Playwright reports and a small fixture project in `scripts/__fixtures__/`. Some of them render the dashboard and its media in Chromium, so install it once as above. Set `SCENARIO_TEST_BROWSER=1` to also run the probe against a real Chromium.

The images in `docs/assets/` are rendered from HTML in `docs/assets/src/`, in light and dark versions:

```sh
node docs/assets/src/render.mjs docs/assets/src/hero.html docs/assets/hero
node docs/assets/src/render.mjs docs/assets/src/how-it-works.html docs/assets/how-it-works
```

The dashboard demo is a real red run: `dashboard-demo.mjs` copies the small invoice app in `docs/assets/src/dashboard-demo/` to a scratch folder, runs its spec through `run.mjs` and the dashboard reporter, adds step notes with `describe.mjs` and a likely cause with `cause.mjs`, then films the dashboard. It needs `ffmpeg` on the `PATH` and writes `dashboard-light.png`, `dashboard-dark.png` and `dashboard-demo.gif`, plus an MP4 in the ignored `docs/assets/src/.demo/` for release notes:

```sh
node docs/assets/src/dashboard-demo.mjs
```

## License

MIT, see [LICENSE](LICENSE).
