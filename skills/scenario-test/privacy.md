# Privacy rules

## Kept away from the model, committed files, and the pull request block

- Application passwords and tokens stay in the repository env file and storage state. Scripts and Playwright read them.
- The Jira token is read only by `fetch-jira.mjs`, and by `check-disputes.mjs --jira` through `fetch-jira.mjs`.
- Credentials pasted into a ticket are masked by `fetch-jira.mjs` on the token route before text is printed. In a file given with `--slack-file` or `--github-issue-file`, `headless.mjs` masks credentials and required profile secret values before the session starts.
- Raw run output includes Playwright terminal output, report stdout and stderr, and report attachments. It may contain logged data or tokens. Run and probe scripts save it in the evidence folder and print none of it.
- Every run records a video of each tested project (login and other setup projects excluded) and keeps failure screenshots. The dashboard embeds both, and they show whatever the app showed, including real data in a shared environment. Tell the person this, and have them watch the dashboard before sharing it outside the team.

Scripts give the model outcomes, step titles, file paths, and the failing source line of the spec with credentials masked. They give an assertion message and page snapshot only for an environment marked `testDataOnly`. For any other environment, the run names the failing step and log path for the person to open. The `failure` of a `dependency-failed` result follows the same rule: its `message`, only the first line and masked, is there only for `testDataOnly`. Raw output remains unsafe in every environment.

## Exported evidence

`evidence.mjs export --spec <spec-path> --out <dir>` writes a folder that `evidence.mjs import <dir> [--replace]` reads in another clone.

- It holds `manifest.json`, `requirements.json`, `evidence.json`, the last probe record of each environment, and `red.bundle`, a git bundle of the red snapshot under a generic author and date.
- `evidence.json` keeps the assertion messages of a `testDataOnly` environment. Paths of local files are removed, and the home folder path is replaced with `~`.
- Raw logs, reports, videos, page snapshots and the dashboard are never exported.
- The bundle contains the repository's test code. Share the folder only with people who may read the repository.
- Import checks the format, the spec path, the environment names and the snapshot. It cannot check that the recorded outcomes are true, so import only a folder whose origin you know.

## Limits

- Ticket or post text reaches the model. MCP and paste routes do not filter it first, so a credential in a ticket is seen. Say so in the read back, copy it nowhere, and advise rotating it.
- The skill's access rule is an instruction only; no mechanical control enforces it.

## Written data

- Write requirements, specs, and file names in your own words. Do not copy customer names, e-mail addresses, phone numbers, order numbers, or other identifiers from the source. Follow repository rules for test data. A filename summary describes behaviour, never a source value.
- Quotes from the requirements check go only to `check-disputes.mjs` on stdin. The brief, spec, report and pull request keep only the places (`sources`) and the question, never a quote. A headless run's session log (in the `headless` folder under `~/.scenario-test`, or under `SCENARIO_TEST_HOME` when that is set) holds the whole session, including the source text and these quotes; it stays on the machine like the evidence folder.
- The `scenario-test:requirements-challenger` agent never opens the profile's env file, the storage state, or the evidence folder and its logs.
- Record an actual result literally only when it is a product value, such as a number, label, or status, and not personal or customer data.
- Do not read traces or videos yourself, and do not publish them anywhere; they stay in the local evidence folder. Text in the dashboard is masked for known credential values and common credential patterns; images and videos are not masked.
