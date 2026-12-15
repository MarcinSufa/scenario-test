# Step notes

After each run (red and verify), write the dashboard's step notes, so a person reads each step and failure in plain words and opens the code only when they click. List the steps, then pipe one object per test (or an array):

```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/describe.mjs" list --dashboard <dashboard>
node "${CLAUDE_PLUGIN_ROOT}/scripts/describe.mjs" write --dashboard <dashboard> <<'JSON'
{"test":"<exact test title>","steps":{"1":"Open the order's Schedules & Loads","2":"Type 25 into Travel Time on load 2"},"failure":"Load 2 kept its old Travel Time: 15 instead of 25."}
JSON
```

- `steps`: a note for every step, keyed by its number from `list`: what the person would see happen, in up to 12 words and the app's own labels, never a locator. Keep the step's values (25, the product name).
- `failure`: only for a test with a failed step whose `error` is present in `list`: one sentence on what went wrong for the user, with the expected and actual values. It replaces the sentence the dashboard builds from the error. When `list` omits `error` (an environment not marked `testDataOnly`), omit `failure` so the dashboard keeps its built-in sentence. When a test has several distinct failed steps, pass `failure` as a map keyed by step number (`{"2":"...","4":"..."}`).
- Add `project` when the same title runs in more than one project, or `id` from `list` when two tests in the same project share a title.
- Write only what the step code and its result show. The likely cause has its own tab.

Writing again replaces earlier notes. The command rejects an unknown test or step and unknown fields; fix the field it names and retry.

Done when every step of every test on the dashboard has a note, and every failed test with an `error` in `list` has a failure sentence.
