# Likely cause

A likely cause is a hypothesis about why the app fails, written after the red run for each proved red test: `red-matches-ticket`, or `proved-red-person` after a confirmation. It lands in the evidence and as a "Likely cause" tab on that test's dashboard card. The tab labels it a hypothesis, and `verify.mjs` later reports whether the fix changed the files it names, so a vague or padded hypothesis shows up as a miss.

## When the app code is elsewhere

Skip `cause.mjs` when the current repository has no source code of the app, as in a separate E2E repository. Do not name spec files, page objects or helpers as the cause instead. Say in the report: "Likely cause not recorded: this repository does not contain the app's source code." `causesMissing` then keeps listing the tests, which is expected.

## Gather

Work from what the red run already gave you: the run JSON (failing step, its kind, and the message when the environment is `testDataOnly`), the spec, the requirement, and the app code in the current checkout. Trace from the failing step's UI action through the component, its state, and the request or handler that produces the wrong value, until you can name the line where the wrong value is made or passed on. The evidence folder stays closed, as [privacy.md](privacy.md) says.

## Write

Pipe one JSON object per proved red test:

```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/cause.mjs" --spec <spec-path> <<'JSON'
{"test":"<exact test title>","summary":"<what goes wrong and why, 1 to 3 sentences>","confidence":"medium","locations":[{"file":"src/orders/save.ts","line":42}],"basis":["<observation that supports it>"],"check":"<one action that confirms or refutes it>"}
JSON
```

- `locations`: 1 to 5 repository-relative files with the line to read first, most likely first. Name only lines you read.
- `basis`: 1 to 5 observations from the run or the code; each one a fact, never a guess restated.
- `confidence`: `high` when the code path from the failing step to the line is read end to end, `medium` when one link is inferred, `low` when the location is a best guess.
- Add `project` when the same title runs in more than one project.

Write every cause before any app code changes, committed or not. The command compares the app code with what the red run started from and prints `writtenAfterFix`. When it is `true`, the cause is kept, but the dashboard and `verify.mjs` call it `not independent`, because it may only describe the fix. A change to test code alone does not count.

Writing it again for the same test replaces the earlier one, so do not rewrite a cause after the app code has changed. The command rejects a test that is not proved red, a file outside the repository, and unknown fields; fix the field it names and retry.

Unless skipped because the app code is elsewhere, done when every title in `causesMissing`, from the red run and from each later `evidence.mjs confirm`, has a likely cause recorded. In the report, give each one in a sentence with its first location and confidence, called a hypothesis, and say so when it is not independent.
