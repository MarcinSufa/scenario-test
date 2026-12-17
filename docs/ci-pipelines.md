# Running in CI pipelines

`scripts/headless.mjs` runs the whole flow with no person: it reads the source, writes the spec, runs it red and records the outcome. Questions it would have asked become recorded assumptions or gaps. It starts a non-interactive Claude Code session that cannot commit, push or move the checkout, so any runner that can run Node, Playwright and the `claude` CLI can host it.

- **GitHub Actions:** use the ready workflow in [From a ticket to a draft pull request](cloud-draft-pr.md) ([scenario-test-draft-pr.yml](examples/scenario-test-draft-pr.yml)). It runs on `workflow_dispatch` with a Jira key, a link or a sentence, or, once you uncomment its `issues` trigger, on an issue labelled `scenario-test`, and opens a draft pull request holding only the spec. It splits the read-only agent job from the job that writes, which is the setup to copy elsewhere too.
- **GitLab CI, Azure Pipelines, Jenkins or your own runner:** follow the recipe below.

## What the runner needs

1. **A committed profile** at `.scenario-test/profile.json` ([fields](../skills/scenario-test/profile.md)). A headless run cannot ask for one. Without a valid profile it exits 4 before it starts a paid session. The red environment must be reachable from the runner, or be started by your Playwright config.
2. **Node.js** (the plugin's CI runs Node 24), the repository's dependencies (`npm ci`), Chromium for Playwright (`npx playwright install chromium --with-deps`) and the Claude Code CLI (`npm install --global @anthropic-ai/claude-code@2.1.346`, the version the example workflow pins).
3. **The plugin**, checked out at a release tag outside the repository under test, for example `git clone --depth 1 --branch v0.3.0 https://github.com/MarcinSufa/scenario-test.git /tmp/scenario-test-plugin`. `v0.3.0` is the first release with `--summary-file`.
4. **Secrets** as masked pipeline variables:

| Variable | For |
| --- | --- |
| `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` | Claude sign-in. Set only one; the key wins when both are set. Make the token with `claude setup-token` |
| `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN` | Reading Jira tickets, see [jira.md](jira.md) |
| Each name in `requires` of the profile's environment | The app's test account and other settings. Use a test account only |

The source text steers an agent that has a shell, and that agent can read every variable in the job. Give the job no token that can write to the repository, use API keys with a spending limit, and accounts with few rights.

## Run it

```sh
node "$PLUGIN/scripts/headless.mjs" "$SOURCE" --summary-file out/summary.json
```

`$SOURCE` is a Jira key or link, or a scenario sentence. For a Slack thread, write it to a file and pass `--slack-file post.txt` ([slack.md](slack.md)); for a GitHub issue, `--github-issue-file issue.json`. A raw Slack link is refused.

The last line of the output is the path of `result.json`. It and `stages.jsonl`, the records it was built from, are in the `headless` folder under `~/.scenario-test`, or under `SCENARIO_TEST_HOME` when that is set. `--summary-file` writes one JSON file with the result, the cost, the spec and the pull request block, also when the session failed or the profile is not valid; its fields are listed in [cloud-draft-pr.md](cloud-draft-pr.md#the-summary-file).

## Exit codes

The exit code and `status` come from what the scripts recorded, not from the agent's closing message:

| Exit | `status` | Meaning | What the pipeline should do |
| --- | --- | --- | --- |
| 0 | `complete` | The verdict is `red-first`, `defect-found` or `holds`, with no open question | Hand the spec on for review |
| 1 | `error` | The session crashed, ended without a verdict, or `result.json` could not be written | Fail; read the session log in `logFile` |
| 2 | none | Wrong arguments; nothing ran and there is no `result.json` or summary | Fail; fix the job |
| 3 | `needs-person` | A requirement is not proved, a question is open, the repair budget is spent, or verification failed or needs acceptance | Pass the spec and `next` to a person |
| 4 | `blocked` | The profile, environment, login or another setup step failed, or a script could not finish its run | Fail; `next` names the step to fix |

`result.json` holds `status`, `verdict`, `stage` (where it was decided), `failure`, `specFile`, `requirements` with their outcomes, `assumptions`, `questions`, `requirementsChecked`, `openConfirmations` and `next`. `questions` also holds one entry per disputed requirement, `R2: <question> (<places>)`, and any entry in it makes the run wait for a person. `requirementsChecked` is true when the last quote check by `check-disputes.mjs` succeeded. `next` is one sentence saying what to do; `openConfirmations` lists each red test nobody has confirmed, with what a person needs to judge it and one `evidence.mjs confirm` command per answer. The summary file carries the same `failure`, `assumptions`, `questions`, `openConfirmations` and `next`.

## Keep the dashboard and the evidence

The runner is usually deleted after the job, together with the evidence under `~/.scenario-test`. Two scripts take what matters off it:

- **The dashboard.** `single-file.mjs` packs the dashboard folder into one HTML file with its videos and screenshots inside:

  ```sh
  node "$PLUGIN/scripts/single-file.mjs" "<dashboardDir from the summary>" --out out/dashboard.html
  ```

  Videos and screenshots are not masked: they show whatever the app showed. Upload the file only when every environment in the profile has `"testDataOnly": true`, and read that from the profile **before** the agent runs, because the agent can rewrite the profile and the summary.

- **The evidence.** `evidence.mjs export` writes the requirements, the evidence, the last probe records and a git bundle of the red snapshot to a folder. Raw logs, videos and the dashboard stay out, and values of the variables the profile requires are masked:

  ```sh
  node "$PLUGIN/scripts/evidence.mjs" export --spec "<specFile from the summary>" --out out/evidence
  ```

  Later, in another clone of the same repository with the same profile:

  ```sh
  node "<plugin root>/scripts/evidence.mjs" import out/evidence
  ```

  There a person can confirm a red test, write a likely cause and run `/scenario-test verify <reference> --fix <commit>` without repeating the red run. Import refuses a folder that does not check out, and a spec that already has a red run in that clone unless you add `--replace`. If the red commit is not in that clone, name the fix with `--fix <commit>`; otherwise the cause check says `red commit not available`. The bundle holds the repository's test code, so share the folder only with people who may read the repository.

## GitLab CI example

Start it from **Build > Pipelines > Run pipeline** with the variable `SCENARIO_SOURCE` set to a Jira key, a link or a sentence. Add the secrets above as masked CI/CD variables.

```yaml
scenario-test:
  image: node:24-bookworm
  rules:
    - if: $CI_PIPELINE_SOURCE == "web" && $SCENARIO_SOURCE
  variables:
    SCENARIO_TEST_REF: v0.6.0
    PLUGIN: /tmp/scenario-test-plugin
  timeout: 1h
  allow_failure:
    exit_codes: [3]
  script:
    - npm ci
    - npx playwright install chromium --with-deps
    - npm install --global @anthropic-ai/claude-code@2.1.346
    - git clone --depth 1 --branch "$SCENARIO_TEST_REF" https://github.com/MarcinSufa/scenario-test.git "$PLUGIN"
    # Read before the agent runs: the agent can rewrite the profile.
    - test_data_only=$(node -p "const e = Object.values(require('./.scenario-test/profile.json').environments || {}); e.length > 0 && e.every((x) => x.testDataOnly === true)")
    - code=0; node "$PLUGIN/scripts/headless.mjs" "$SCENARIO_SOURCE" --summary-file out/summary.json || code=$?
    - spec=$(node -p "require('./out/summary.json').specFile || ''" || true)
    - if [ -n "$spec" ] && [ -f "$spec" ]; then node "$PLUGIN/scripts/evidence.mjs" export --spec "$spec" --out out/evidence || true; cp -- "$spec" out/; fi
    - dashboard=$(node -p "const s = require('./out/summary.json'); (s.testDataOnly === true && s.dashboardDir) || ''" || true)
    - if [ "$test_data_only" = true ] && [ -n "$dashboard" ]; then node "$PLUGIN/scripts/single-file.mjs" "$dashboard" --out out/dashboard.html || true; fi
    - node -p "const s = require('./out/summary.json'); s.verdict + ': ' + s.next" || true
    - exit $code
  artifacts:
    when: always
    paths: [out/]
    expire_in: 14 days
```

Exit 3 marks the job as passed with a warning, so a test that needs a person does not look like a broken pipeline. Everyone who can read the project can download the artifacts.

The job only reads. To open a merge request from the spec, add a second job with write rights that takes `out/` as input, runs no code from it, and checks the spec path before it commits, as the `draft-pr` job in [the GitHub workflow](examples/scenario-test-draft-pr.yml) does. The summary is written by a session the source text could steer, so treat its fields as untrusted text.

## Other runners

Azure Pipelines, Jenkins and custom runners use the same steps: install, clone the plugin, read `testDataOnly` from the profile, run `headless.mjs` with `--summary-file`, then export the evidence, pack the dashboard when allowed, publish the output folder and end with the exit code. For example, in Azure Pipelines put the script lines in a `bash` step, publish `out/` with `PublishPipelineArtifact@1` under `condition: always()`, and map each secret into the step with `env:`, because Azure does not expose secret variables to scripts by itself.
