---
name: scenario-test
description: Use when someone provides a Jira issue, Slack message, or written scenario and wants a Playwright spec with a recorded red run, or asks to initialize a repository profile.
argument-hint: "<Jira key or link | Slack link | scenario in a sentence> | init [--refresh] | verify <ref>"
---

# Scenario test

$ARGUMENTS

Create a Playwright spec from a Jira issue, Slack post, or typed scenario in a repository that already has Playwright. Work in the current checkout. The plugin creates no commit, branch, worktree, or post.

Read the reference for the branch you are handling: [profile.md](profile.md) for `init` or profile questions, [spec-shape.md](spec-shape.md) before writing a spec, [outcomes.md](outcomes.md) before classifying a red run, [cause.md](cause.md) once a test is proved red, and [privacy.md](privacy.md) for every run.

## Route the request

- `init`: follow [profile.md](profile.md). Inspect the Playwright config and test files, propose what they show, ask about details they do not establish, then save a profile in the home folder. Save in the repository only if the person asks. Keep an existing profile untouched unless `init --refresh` is requested; refresh it from the repository and retain edited fields only when they still validate.
- `verify <ref or spec>`: verify the recorded red run after the fix.
- Empty argument: ask for a source sentence or link. In a non-interactive run, stop and request one.
- To run without a person, from the repository: `node "${CLAUDE_PLUGIN_ROOT}/scripts/headless.mjs" <Jira key or link | sentence>` or `--slack-file <file with the pasted post>`. It starts a non-interactive session that cannot commit, push, or move the checkout.
- A Jira key or issue URL is Jira. A Slack message URL is Slack. Text starting with `Slack post:` is a pasted Slack post: source `slack`, reference null. Anything else is the scenario text.

## Prepare

Resolve the profile and red environment. Run these commands in order:

```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/preflight.mjs" --env <red-environment>
node "${CLAUDE_PLUGIN_ROOT}/scripts/probe.mjs" --env <red-environment>
```

A nonzero exit or JSON result with `ok: false` ends the run as inconclusive. This includes `kind: "inconclusive"` when Playwright exits unsuccessfully after producing a probe result. Report its error, missing variable names, paths not ignored, or base URL status as applicable, and generate or repair nothing. The probe reports `kind`, effective and expected base URLs, and evidence paths; with `--route` in a `testDataOnly` environment it also returns the accessibility tree in `snapshot`. `kind: "dependency-failed"`, from the probe, the red run, or verification, means a setup project (login, seed) failed: report the project, file, title, status, and location in `failure` as a setup problem and do not repair the spec. `failure.message` is present only in a `testDataOnly` environment.

The probe leaves out every setup project in the profile's `optionalSetup`; login still runs. When a `--route` page needs the data one of them creates, add `--with-setup <name>` (repeatable).

## Read the source and intent

For Jira, first run `node "${CLAUDE_PLUGIN_ROOT}/scripts/fetch-jira.mjs" --check`. If it says `configured`, fetch with `node "${CLAUDE_PLUGIN_ROOT}/scripts/fetch-jira.mjs" <key-or-URL>`. Otherwise use the session's Atlassian tools when available, then ask the person to paste the ticket. A person may name another route. For Slack, use a session tool that reads the message and its thread; otherwise ask for a paste, and in a non-interactive run end as inconclusive asking for the pasted post. State when a thread or attachment was not read.

Write a brief in your own words: reference, kind (`bug`, `feature`, or `scenario`), numbered requirements, and open questions. Each requirement is one independently checkable expected result with the steps that lead to it; include the ticket's actual result when stated. If the ticket plus the test's own input fix it instead, add `"actualSource":"derived"` and a one-line `actualReasoning`; a person must confirm the red. Example: the test types 15, then sets the header to 25; the ticket says the old value stays, so `actual` is 15. Split a partly automatable result into separate requirements.

Read the brief back with assumptions and unread attachments. Ask one question when two readings would produce different tests. For a typed scenario with no expected result, propose an expected result and label it as a proposal; only a person's confirmation may turn it into an assertion. In a non-interactive run, use the most literal reading as an assumption and make a requirement with no expected result a gap with reason `no expected result stated`. Resolve phrases such as "this product" using the repository's test data rules and name the selected record in the read back. Get confirmation before generating. Count corrections for feedback.

Write the confirmed brief to evidence:

```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/evidence.mjs" requirements --spec <spec-path> <<'JSON'
{"reference":"<reference-or-null>","kind":"bug","requirements":[{"id":"R1","text":"<one-line requirement>","actual":"<stated actual result>"}]}
JSON
```

Each requirement has `id`, one-line `text`, and optional literal product-value `actual`. Add `assumptions` and `questions` when there are any: arrays of one-sentence strings of at most 300 characters, without e-mail addresses. For a typed scenario set kind to `scenario`; omit `actual` when none is stated. The command prints the path to `requirements.json`; pass that path to `check-spec.mjs`. If requirements already have a red run, the command refuses to overwrite them. Use `requirements --replace --spec <spec-path>` only when starting the evidence over; this clears the prior red run, confirmations, and green run.

When the profile has `optionalSetup`, decide per spec which of its projects the spec needs and list them as `"needsSetup":["<name>"]` in the same JSON. A spec that reads a setup's data (see its `provides` and `dataFile`) needs it; a spec that creates its own records does not. The red run leaves out the rest, prints them in `skippedSetup`, and verification leaves out the same ones. If the written spec turns out to need another one, write the requirements again before the red run.

## Generate and check

Read the profile's rule files first and follow them. Reuse its page objects and helpers before writing new code. Read [spec-shape.md](spec-shape.md), then write one spec at the profile's `specPath`, filling `{summary}` with a short behaviour description. With no reference, drop `{ref}` and the separator joined to it from the path. Verify selectors live with the browser tool named by repository rules, or use `probe.mjs --env <name> --route <route>` only in a `testDataOnly` environment. List an unverified selector as an assumption.

Check the spec against the confirmed requirements:

```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/check-spec.mjs" <spec-path> --requirements <path-to-requirements.json>
```

The check prints JSON with `ok`, `violations`, and `warnings`. Fix violations and rerun it until `ok` is true. Warnings still need review.

## Run and report

Run the red test in the profile's red environment:

```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/run.mjs" --spec <spec-path> --env <red-environment>
```

Each Playwright invocation writes its artifacts into a unique folder beside that run's report and log, preserving the repository's configured output directory. If test code changes while Playwright is running, the run is inconclusive and records no evidence or snapshot ref. If expected assertion steps changed since the saved red run, the command refuses before writing evidence or moving the red snapshot; inspect the change and use `--replace-red` only when intentionally replacing that proof. The command also refuses a run that would lose any requirement already proved red unless `--replace-red` is supplied. Replacing a red run clears the green run and records the current expected steps.

The run prints JSON with the verdict, counts, requirement outcomes, test facts, expected step changes, and evidence and log paths. Give the person the printed `dashboard` path. If they want to send it as one file (a Slack or Jira attachment), run `node "${CLAUDE_PLUGIN_ROOT}/scripts/single-file.mjs" <dashboard folder>` and give them the printed path; the dashboard holds whatever the app showed, so say who will see it before they send it. Read [outcomes.md](outcomes.md) and use its confirmation and repair rules. After any test-bug repair, run the same command again. The command counts this spec's red runs in its evidence folder, except those stopped by a failed setup project before any test of the spec started; after the first run and two repair runs it refuses with a `Repair budget spent` problem. Then stop and report. Add `--over-budget` only when the person asks for another run; the evidence records `overBudget: true`. If a test is `environment-suspect`, stop, report the environment, and ask the person whether to continue; make no repairs. In a non-interactive run, stop and report.

For each proved red test, write its likely cause with `scripts/cause.mjs`, following [cause.md](cause.md). The run prints the titles still without one in `causesMissing`, and so does `evidence.mjs confirm`. Empty that list before any app code is changed: a cause written later is accepted but marked as not independent.

Start the report with counts and the verdict in words. For a typed scenario, describe `holds` as a regression guard and `defect-found` as a newly found defect, not as "red first". Then give the spec path, each requirement's outcome and deciding step, what was not covered, any optional setup left out (`skippedSetup`), and the command to rerun it. Name any simulated input (`simulated`), uncommitted setup files (`modifiedSetup`) and other uncommitted test files (`uncommittedTestFiles`) the run printed. Print the block from:

```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/evidence.mjs" block --spec <spec-path>
```

## Verify after a fix

Run preflight and probe for the profile's green environment:

```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/preflight.mjs" --env <green-environment>
node "${CLAUDE_PLUGIN_ROOT}/scripts/probe.mjs" --env <green-environment>
node "${CLAUDE_PLUGIN_ROOT}/scripts/verify.mjs" --spec <spec-path-or-reference>
```

Report the result and name any gaps. When `causeCheck` is present, say for each likely cause whether the fix changed a file it named, and quote its `against` field. When an item has `check: "not independent"`, say the cause was written after the app code had already changed, so a hit does not confirm it. When the fix is known (a commit, or `A..B` for several), pass `--fix <commit>` so only the fix is compared; without it every change since the red commit counts, and a hit there proves little. Give the person the printed `dashboard` path. For `needs-acceptance`, show changed files and the spec diff, call out any changed `expected:` steps, and ask whether to accept the changed test code. Rerun with `--accept` only after a yes; a non-interactive run never accepts. A change to what a test asserts cannot be proved harmless in this stage. For a failure, report its failing step as in the red run. Print the updated block with `evidence.mjs block`.

## Non-interactive run

`headless.mjs` builds its `result.json` and exit code from what the scripts recorded, not from the closing message. Besides the non-interactive rules above:

- On `dependency-failed`, report `failure` and stop. Retry once only when the failed project is listed in the profile's `optionalSetup` and the scenario does not need it, this time without it.
- Never edit setup files, shared fixtures, or the Playwright config to get past a failure.
- Never write debug specs to read what the scripts withhold.
- When the run is blocked but the scenario is clear, still read the source and save the brief with its `assumptions` and open `questions`, so the next run does not start from zero. Put a reading you settled on in `assumptions`; an entry in `questions` makes the run wait for a person.

## Feedback

Ask in one round whether the spec exactly matches the requested scenario (yes or no) and for a rating from 1 to 10. Record source, reference, spec path, exact match, rating, correction count, repair run count, and final verdict. Pipe one JSON object with fields `source` (`jira`, `slack`, or `prompt`), `reference` (string or null), `specFile`, `exactMatch` (boolean or null), `rating` (integer 1 to 10 or null), `corrections` (non-negative integer), `repairRuns` (the real count, which may exceed 2; the line then records `overBudget: true`), and `verdict` to `node "${CLAUDE_PLUGIN_ROOT}/scripts/append-feedback.mjs"` on stdin:

```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/append-feedback.mjs" <<'JSON'
{"source":"jira","reference":"<reference-or-null>","specFile":"<spec-path>","exactMatch":true,"rating":8,"corrections":0,"repairRuns":0,"verdict":"partial"}
JSON
```

The accepted verdicts are `red-first`, `partial`, `holds`, `defect-found`, and `inconclusive`. Use null for exact match and rating when the run is non-interactive. Fix a rejected field named by the script and retry.

## Hard rules

Follow [privacy.md](privacy.md). Never open the env file, storage state, or logs and reports in the evidence folder. Keep credentials and raw run output out of context. Put a ticket reference only where this flow requires it: in the test tag, as `{ref}` in the spec path, and in the evidence and feedback files. Do not copy any other identifier from the source into a file. If a credential appears in a ticket, say so in the read back, copy it nowhere, and advise rotating it.
