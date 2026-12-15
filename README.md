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

[What it is](#what-it-is) · [What you can feed it](#what-you-can-feed-it) · [Install](#install) · [Try it](#try-it) · [How it works](#how-it-works) · [Outcomes](#what-each-outcome-means) · [The dashboard](#the-dashboard) · [Privacy](#privacy) · [Requirements](#requirements) · [Development](#development)

| Red run | Green run | You |
| --- | --- | --- |
| Proves each requirement fails today, on the ticket's own numbers | Passes on the same test code after the fix | Fix the bug, commit, decide. The plugin never commits, pushes or posts |

## What it is

A test written after a fix often passes for the wrong reason: it was never seen failing. scenario-test writes the test first and keeps the proof. Each requirement in the ticket becomes one test, and each test gets a recorded outcome: failed on the ticket's actual value, failed and confirmed by you, already passing, or not testable (a gap, with the reason).

The plugin works in a repository that already has Playwright. It reuses your page objects, helpers and test rules instead of inventing its own, and it works in your current checkout without creating branches or worktrees.

The repo contains the `/scenario-test` skill, the scripts it calls, a Playwright reporter that builds the dashboard, and their tests.

## What you can feed it

Any of these starts the same flow. The skill works out which one it got from the argument.

| Source | How you pass it | How the skill reads it |
| --- | --- | --- |
| **Jira ticket** | `/scenario-test PROJ-123` or the issue URL | `fetch-jira.mjs` with an API token (credentials masked), else the session's Atlassian tools, else it asks you to paste the ticket |
| **Slack message** | `/scenario-test <message link>` | A Slack tool in the session reads the message and its thread; without one it asks for a paste |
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
node "<plugin root>/scripts/headless.mjs" PROJ-123
node "<plugin root>/scripts/headless.mjs" --slack-file post.txt
node "<plugin root>/scripts/headless.mjs" --github-issue-file issue.json
```

Add `--summary-file <path>` to get one JSON file with the result, the cost, the spec and the pull request block. [From a ticket to a draft pull request](docs/cloud-draft-pr.md) has a GitHub Actions workflow built on it.

It starts a non-interactive session that cannot commit, push or move the checkout. Questions it would have asked become recorded assumptions or gaps.

The run needs a profile and cannot ask for one, so for cloud use commit it as `.scenario-test/profile.json`. Without a valid profile the command exits 4 before it starts a paid session.

The last line of the output is the path of `result.json`, and the exit code says what happened. Both come from what the scripts recorded, not from the agent's closing message:

| Exit | `status` | Meaning |
| --- | --- | --- |
| 0 | `complete` | The verdict is `red-first`, `defect-found` or `holds`, with no open question |
| 1 | `error` | The session crashed, ended without a verdict, or `result.json` could not be written |
| 2 | none | Wrong arguments; nothing ran and there is no `result.json` |
| 3 | `needs-person` | A requirement is not proved, a question is open, the repair budget is spent, or verification failed or needs acceptance |
| 4 | `blocked` | The profile, environment, login or another setup step failed, or a script could not finish its run |

`result.json` holds `status`, `verdict`, `stage` (where it was decided), `failure`, `specFile`, `requirements` with their outcomes, `assumptions`, `questions`, `openConfirmations` (each unconfirmed red test with what a person needs to judge it and one command per answer) and `next`, one sentence saying what to do. The records it was built from are beside it in `stages.jsonl`. Both are in the `headless` folder under `~/.scenario-test`, or under `SCENARIO_TEST_HOME` when that is set.

If the red run happened in a container that will be deleted, export its evidence first and import it in another clone of the same repository:

```sh
node "<plugin root>/scripts/evidence.mjs" export --spec <spec-path> --out <dir>
node "<plugin root>/scripts/evidence.mjs" import <dir>
```

There you can confirm a red test, write a likely cause and verify the fix without repeating the red run. The other clone needs the same profile. Import refuses a folder that does not check out, and a spec that already has a red run in that clone unless you add `--replace`. If the red commit is not in that clone, name the fix with `--fix <commit>`; otherwise the cause check says `red commit not available`.

## How it works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/how-it-works-dark.png">
    <img src="docs/assets/how-it-works-light.png" width="880" alt="How scenario-test handles one ticket, in eight cards over two rows. Top row, left to right: 01 Read, a brief of numbered requirements read back to you before any code. 02 Check the app, a preflight of env vars, secret files and base URL plus a probe test; a down app stops the run. 03 Write, one test per requirement from your page objects and helpers. 04 Run before the fix, each test classified, with up to two repair runs for a broken test; a dashed red arrow labelled test bug: repair loops back to the Write card. A red arrow labelled proved red leads down to the bottom row, right to left: 05 Explain, a likely-cause hypothesis per proved red with file and line, basis and one check. 06 You, fix the bug; the plugin makes no commit, branch, push or post. 07 Run after the fix, the same tests in the green environment, where changed test code needs your yes. 08 Show, a dashboard with video, steps, failure screen, likely cause and a fix prompt per test.">
  </picture>
</p>

1. **Read.** The agent turns the source into a brief: kind (bug, feature or scenario), numbered requirements, each with its expected result and the ticket's actual result when stated. It reads the brief back with its assumptions and asks one question when two readings would give different tests. Nothing is generated before you confirm.
2. **Check the app.** `preflight.mjs` checks the profile, the required env variable names, that the env file and login state are git-ignored, and the base URL; `probe.mjs` runs a tiny test through your Playwright config to prove it starts and reaches the expected base URL. If the app is down the run ends as inconclusive, so a broken environment is never reported as a bug.
3. **Write.** One spec, one test per requirement. The ticket's expected results go inside `expected:` steps. `check-spec.mjs` checks the spec against the confirmed requirements before it runs.
4. **Run before the fix.** `run.mjs` runs Playwright, reads the report and classifies each test (see [Outcomes](#what-each-outcome-means)). A broken test gets at most two repair runs, and a repair may never change an assertion inside an `expected:` step.
5. **Explain.** For each requirement proved red, the agent traces the failing step into the app code and records a likely cause: the files and lines to read first, what supports it, its confidence and one check that would confirm or refute it.
6. **You fix the bug.** In your code, with your commit.
7. **Run after the fix.** `verify.mjs` runs the same tests in the green environment. If the test code changed since the red run, it shows the diff and asks before accepting it. With `--fix <commit>` it also reports whether the fix touched the files each likely cause named.
8. **Show.** Every run writes a dashboard; `single-file.mjs` packs it into one HTML file you can attach to a ticket.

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

The page has a light and a dark mode. To show your team's name, logo and colours, add `dashboard` to the profile with `brandName`, `logo` and `themeCss`, a CSS file that overrides variables such as `--link`, `--sel`, `--pane` and `--radius`, and the fonts in `--sans` and `--mono`. Font files from the repository are embedded in the page. [profile.md](skills/scenario-test/profile.md#the-dashboard) lists them all.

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
- For Jira, either `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN` in the environment (or a JSON file named by `JIRA_CREDENTIALS_FILE`) for `fetch-jira.mjs`, or an Atlassian tool in the session, or a pasted ticket.
- For Slack, a session tool that reads the message and its thread, or a pasted post.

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

## License

MIT, see [LICENSE](LICENSE).
