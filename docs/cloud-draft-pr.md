# From a ticket to a draft pull request in GitHub Actions

[scenario-test-draft-pr.yml](examples/scenario-test-draft-pr.yml) runs the scenario without a person, then opens a draft pull request that holds one file: the generated spec. The plugin itself still never commits or pushes; the workflow does.

| Job | Rights | What it does |
| --- | --- | --- |
| `agent` | Read the repository | Runs `headless.mjs`, packs the dashboard, hands over the spec and `summary.json` |
| `draft-pr` | Write contents and pull requests | Checks the spec path, commits only that file to `scenario-test/<reference>`, opens the draft |

An inconclusive run, a blocked or crashed one, or one without a spec opens nothing and writes the reason to the run's summary page.

## Set it up

1. Commit a profile as `.scenario-test/profile.json` ([fields](../skills/scenario-test/profile.md)). The red environment must be reachable from the runner, or be started by your Playwright config.
2. Copy the workflow to `.github/workflows/` on the default branch, at the root of a repository that has `package-lock.json`.
3. Set `SCENARIO_TEST_REF` to a release tag or commit that has `--summary-file`. The README gives no version for installing the plugin, and `v0.2.1` is too old; until you set it, the checkout of the plugin fails.
4. Give Claude a way to sign in: either the secret `ANTHROPIC_API_KEY`, or a subscription token. For the token, run `claude setup-token` on your machine, save the result as the secret `CLAUDE_CODE_OAUTH_TOKEN`, and swap the two lines in the workflow. Keep only one of them, because the key wins when both are set.
5. For Jira add `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN`. Add the variables your profile lists in `requires`. While the plugin repository is private, add `SCENARIO_TEST_TOKEN`, a token that can only read it.
6. Turn on **Settings > Actions > General > Allow GitHub Actions to create and approve pull requests**. Without it the branch is pushed, but the pull request is refused and the job fails with that reason.

Start it from the Actions tab with a Jira key, a link or a sentence. Each run is a Claude session: with an API key it is billed, with a subscription token it counts against the limits of the person who made the token. `totalCostUsd` in `summary.json` is the cost at API prices in both cases.

## Start from a GitHub issue

Uncomment the `issues` trigger. The run starts only on the label `scenario-test`, and only people with triage rights can set labels. Read the issue before you label it: its title and text go to the agent. Comments are not passed.

## What to know before you use it

- **The ticket text is untrusted.** It steers an agent that has a shell. The agent job therefore holds no token that can write to the repository, but it does hold the API key or the subscription token, the Jira token and the test account. Use keys with a spending limit and accounts with few rights. A subscription token is valid for a year and has no spending limit of its own, so use it only where you trust everyone who can start a run.
- **The spec is code written by that agent.** Read it before you run it or mark the draft as ready. A manipulated session can also write a false summary, so the evidence in the pull request helps a review and does not replace it.
- **The dashboard shows whatever the app showed.** Videos and screenshots are not masked. It is uploaded only when every environment in the committed profile has `"testDataOnly": true`; the workflow reads that before the agent starts, because the agent can rewrite the profile and the summary. Set that only when the account sees test data and nothing else. Anyone who can read the repository can download artifacts, and in a public repository that is everyone signed in to GitHub. They are deleted after 14 days.
- **Other workflows do not start.** A pull request created with the default `GITHUB_TOKEN` does not trigger `push` or `pull_request` workflows, so your checks do not run on it by themselves. Push a commit to the branch, or close and reopen the pull request as a person.
- **Only plain spec paths are accepted.** Folder and file names may use letters, digits, `_`, `.` and `-`, must not start with `.` or `-`, and must be inside `testDir`. Anything else fails the job.

## After the draft is open

Download the `scenario-test-evidence` artifact and import it into a clone of the branch:

```sh
node "<plugin root>/scripts/evidence.mjs" import <folder>
```

There you can confirm the failures listed for the reviewer and verify the fix without repeating the red run.

`verify.mjs` compares the test code with the red snapshot, which Git keeps under `refs/scenario-test/<spec>/red`. A new runner does not have that ref when only `evidence.json` and `requirements.json` were restored through `SCENARIO_TEST_HOME`. Then:

| Test code since the red run | Result |
| --- | --- |
| Unchanged | Verified as usual; the recorded hash proves it is the same |
| Changed, and the red snapshot can be rebuilt exactly from the red commit and the current spec | Verified as usual; the changes are shown and need acceptance |
| Changed, and it cannot be rebuilt | `inconclusive` before anything runs, naming the ref and the export and import commands. `--accept` does not skip this |

Use `fetch-depth: 0` in that checkout, so the red commit is there.

## The summary file

`headless.mjs ... --summary-file <path>` writes it after every run, also when the session failed or the profile is not valid. Only wrong arguments (exit 2) leave no file. It comes from the same data as `result.json`.

| Field | Meaning |
| --- | --- |
| `ok`, `exitCode`, `status` | `ok` is true only for exit 0; the codes are in the [README](../README.md) |
| `subtype`, `numTurns`, `totalCostUsd`, `logFile` | How the Claude session ended |
| `changedSpecs` | New and changed files in `testDir`, from `git status` |
| `specFile`, `reference`, `verdict`, `counts`, `prBlock` | The spec and its evidence; `verdict` is `inconclusive` when there is none |
| `evidenceDir`, `dashboardDir` | Folders on the machine that ran it |
| `testDataOnly` | Whether the red environment was marked so before the session started |
| `testCodeMatchesRed` | `false` when the test code was edited after its red run |
| `openConfirmations`, `failure`, `next` | The same as in `result.json` |

For an issue outside this workflow, save it and pass the file. Known credential patterns in it are masked:

```sh
gh issue view 123 --json number,title,body,comments > issue.json
node "<plugin root>/scripts/headless.mjs" --github-issue-file issue.json --summary-file summary.json
```

A plain text file works too; give its number with `--github-issue-number 123`. The reference becomes `GH-123`.
