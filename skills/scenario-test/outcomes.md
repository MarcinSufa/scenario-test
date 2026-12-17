# Red run outcomes

The classifier reports facts per test: status, project, innermost failing step title and kind, and, only for a `testDataOnly` environment, the selected failure message. A failure belongs to an `expected:` or `new:` step only when that step or a descendant carries the error that failed the test (same source location); an error the test caught and survived is ignored. A result-level error without a failing step is never borrowed by a completed expected step. It automatically calls a failure `red-matches-ticket` only when the selected error belongs to an `expected:` step and the complete received value equals the stated actual result after trimming whitespace and surrounding quotes. A missing or ambiguous received value is never a match.

| Outcome | Meaning | Action |
| --- | --- | --- |
| `red-matches-ticket` | Failed inside an expected step and received value matches the ticket's stated actual result. | Counts as proof without a question. |
| `red-unconfirmed` | Failed or timed out inside an `expected:` or `new:` step, but the automatic rule did not settle it. A match with a derived `actual` stays here and carries `derivedActual`. | Ask the person the confirmation question below. |
| `environment-suspect` | Outside every `expected:` and `new:` step, a page load or backend wait failed (`page.goto`, `waitForURL`, `waitForResponse`, `net::ERR_`, connection refused), or only Playwright's generic test timeout is reported. A locator or element wait that times out is a `test-bug`, not this. | Stop, report the environment problem, and ask the person whether to continue. Do not repair. |
| `test-bug` | Failed outside those steps, had no step error, or otherwise could not prove the product behaviour. | Repair the test only, up to two repair runs. |
| `already-holds` | Passed. | Leave it passing; do not force a red. |
| `gap` | A skipped gap test. | Report it as not covered and give its reason. For a `disputed:` gap, give the question and its places from the brief. |
| `inconclusive` | Preflight or probe failed, run did not start, report is missing or has a run-level error, or a non-gap test lacks a conclusive result. | Report the environment or login problem. Repair nothing. With `kind: "dependency-failed"`, report the setup step named in `failure`; the spec is not at fault. When it is a shared data setup the spec needs, also suggest the repository-side fix: create expensive records only in the specs that use them. |

A requirement with any `environment-suspect` test stays incomplete and cannot make the run `red-first`. Verification reports ordinary failed tests as `failed`; a nonzero Playwright exit alone is inconclusive only when the requested tests passed and the report has no run-level error.

## Confirm an unconfirmed red

For each `red-unconfirmed`, show the confirmed requirement, the assertion line from the spec (`assertion`), the deciding message, and the value and reasoning in `derivedActual` when present. Show a fresh page snapshot only when the failure says an element was not found and the environment is `testDataOnly`; obtain it with `node "${CLAUDE_PLUGIN_ROOT}/scripts/probe.mjs" --env <name> --route <route>`. Ask: "Is this the ticket's bug or missing feature, is the test wrong, or are you not sure?" Record the answer:

```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/evidence.mjs" confirm --spec <spec-path> --test "<exact test title>" [--project <project-name>] --answer bug|test-wrong|unsure
```

Use `--project` when the same title appears in multiple projects; without it the command lists the matching projects and refuses to record a confirmation. Confirmations apply only to the same title, project, failing step, and raw error hash, even when the displayed message is masked. Use `bug` when the person confirms the product defect, `test-wrong` when the spec is wrong, and `unsure` otherwise. In a non-interactive run leave it unconfirmed (a headless run refuses `confirm`): `openConfirmations` in `result.json` holds the command for each answer. A person can run it later, also in another clone after `evidence.mjs export` and `import`.

## Repair

Repair only a `test-bug`, and make no more than two repair runs per spec; `run.mjs` enforces this budget. A page load or backend wait failure outside the expected/new steps is `environment-suspect`: stop, report the environment, ask the person whether to continue, and make no repairs. Never change an assertion inside an `expected:` step. After a repair, run `node "${CLAUDE_PLUGIN_ROOT}/scripts/run.mjs" --spec <spec-path> --env <red-environment>` again. If the result reports `expectedStepsChanged`, undo the assertion change and stop repairing. A failing feature action inside a `new:` step is not permission to change expected behaviour.

Proof is counted per requirement. It is proved red only when at least one test is an automatic match with the stated actual result (from the ticket or the typed scenario) or person-confirmed red, and none of its tests is unconfirmed or a test bug. A requirement whose tests all hold or are gaps, with at least one gap, counts as a gap. A requirement already holding is not proof. Report counts for proved red, already holding, gaps, and unconfirmed (include test bugs among incomplete requirements). A ticket run is `red-first` only when every requirement is proved red or already holds and at least one is proved red; otherwise it is `partial` and name the requirements keeping it partial.

For a typed scenario, a passing run means `holds`, a regression guard. A red that matches the stated actual result automatically, or a person-confirmed red, means `defect-found`. With no stated actual result, no red can match automatically.
