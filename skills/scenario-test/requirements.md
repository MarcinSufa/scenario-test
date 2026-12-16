# Requirements and disputes

Read this after the source is read and before anything is generated. It turns the source into checked requirements in this order: list the claims, write the requirements, let an independent agent look for the opposite of each, check its quotes with a script, read the brief back, save it. A summary written first hides a contradiction, so do not summarise the source before the claims are listed.

## 1. List the claims

Go through the source section by section (summary, description, acceptance criteria, each comment) and list every single claim with its place and date. A claim is one expected result under one condition. Split a sentence that holds two.

```text
Description: removing the last line shows the empty cart message
Comment 2 (2026-01-07): removing the last line goes back to the shop page
Comment 3 (2026-01-08): the badge should update faster
```

Keep claims that disagree as two lines; never merge them into one. The list is working notes: do not save it or copy it into a file.

## 2. Write the requirements

Write each requirement in your own words from the claims. Each one is one independently checkable expected result with the steps that lead to it; include the ticket's actual result when stated. Split a partly automatable result into separate requirements.

If the ticket plus the test's own input fix the actual result instead, add `"actualSource":"derived"` and a one-line `actualReasoning`; a person must confirm the red. Example: the test types 15, then sets the header to 25; the ticket says the old value stays, so `actual` is 15.

For a typed scenario with no expected result, propose an expected result and label it as a proposal; only a person's confirmation may turn it into an assertion. In a non-interactive run, make a requirement with no expected result a gap with reason `no expected result stated`. This is not a dispute: there is nothing to measure because nothing was asked, not because two places disagree.

Resolve phrases such as "this product" using the repository's test data rules and name the selected record in the read back.

### Definitions

- **Opposite**: same conditions, same element, different expected result. "Removing the last line shows the empty cart message" and "removing the last line goes back to the shop page" are opposite. "An empty form shows an error" and "a valid form is saved" are not: the conditions differ. "The badge shows 0" and "the total shows 0" are not: the elements differ.
- **Unmeasurable**: an expected result nobody can observe, or one with no threshold. "The badge should update faster" and "the cart looks better" are unmeasurable. "The badge updates within 2 seconds" is measurable.
- **Two readings** of one sentence are not a dispute. Take the most literal reading and record it in `assumptions`. In an interactive run, when the two readings would produce different tests, also ask one question about it in the read back.
- **A later comment** wins without a question only when it clearly changes the decision, for example "Update: we decided to go back to the shop page instead". Write the requirement from the comment and record an assumption naming both places. A later comment that only disagrees, asks or suggests ("maybe the shop page is nicer?") changes nothing on its own: that is still an opposite.
- **An existing test asserts the opposite**: when the ticket says the behaviour is changing on purpose ("from now on the total includes tax"), record an assumption naming the test that will need an update. The challenger does not report such a test, so find it yourself: look in `testDir`, at most five files of the same area, for the test that pins the old behaviour, and name it in the assumption. When the ticket calls the current behaviour a bug, or does not mention it, it is a dispute.

## 3. Let the challenger look for the opposite

Call the agent `scenario-test:requirements-challenger` with the Agent tool. It did not write the requirements and only reads. Give it exactly this, and no opinion of yours (no assumptions, no reading you prefer, no hint where to look):

- the source text verbatim, as it was printed or pasted, with its section labels;
- the requirements, one per line as `R1: <text>`;
- the profile's `testDir`, `envFile` and `storageState`.

It returns only JSON: `{"findings":[...]}`, each finding with `requirement`, `kind` (`opposite` or `unmeasurable`), a one-line `question`, and `evidence` quotes whose `source` is `ticket` or a repository file path.

Without an agent tool (for example the session has no Agent tool), do the pass yourself with the same rules as [the agent](../../agents/requirements-challenger.md) and say in the read back that nobody independent checked the requirements.

## 4. Check the quotes

Pipe the findings to the script, always, also when there are none, so the run records that the requirements were checked:

```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/check-disputes.mjs" --jira <key or URL> <<'JSON'
{"findings":[]}
JSON
```

Use `--jira` when the ticket came from `fetch-jira.mjs`. For any other source (a session tool, a paste, a Slack post, a GitHub issue), leave out `--jira` and add the source text verbatim as `"text"` next to `"findings"`.

It prints one JSON line `{"ok":true,"disputes":[...],"dropped":[...]}`. Each dispute has `requirement`, `question` and `sources`, the places of the quotes (`Description`, `Comment 2 (2026-01-07)`, `ticket text, line 4`, `tests/cart.spec.ts:12`). Each dropped finding has `requirement` and `reason`; the script found no evidence for it, so it is not a dispute. On bad input it exits 1 with `{"problem":"..."}` on stderr: fix the named field and run it again.

When a finding is dropped with `quote not found in ...` or `quote too short`, copy its quotes again from the source, character for character and at least 8 characters long, and run the script once more with all findings. If it is dropped again, leave the finding out. Any other reason (`both quotes are the same place`, a file that is not tracked) is final.

## 5. Read the brief back

Read the brief back with the requirements, the assumptions, each dispute, and what was not read: attachments, and comments not read when the comments heading says `not read`.

- **Interactive**: ask each dispute's question as a choice, "A: ... or B: ...?". A requirement stays disputed until every one of its questions is answered; then rewrite it to the chosen side and save it without `dispute`. An answer to an unmeasurable requirement removes its dispute only when it names something a test can observe (a value, a message, a limit such as "within 2 seconds"); "faster" or "another limit" does not. A question left unanswered keeps its dispute. Get confirmation before generating, and count corrections for feedback.
- **Non-interactive**: nobody answers. Keep every dispute and take the most literal reading for everything else, as an assumption.

## 6. Save the brief

Save it with `evidence.mjs requirements` as SKILL.md shows. A disputed requirement carries `dispute` with the script's `question` and `sources`, copied as printed (at most four sources; keep the first four). Two disputes for one requirement: keep the first, and put the other's question in `questions`. When one of the two is answered, the remaining one becomes the `dispute`, with its own `question` and `sources`.

```json
{
  "reference": "SHOP-12",
  "kind": "bug",
  "requirements": [
    { "id": "R1", "text": "Cart total after removing one line is the sum of the remaining lines", "actual": "12.50" },
    { "id": "R2", "text": "Removing the last line shows the empty cart message", "dispute": { "question": "A: show the empty cart message, or B: go back to the shop page?", "sources": ["Description", "Comment 2 (2026-01-07)"] } }
  ],
  "assumptions": ["The cart in question is the one of a signed-in shopper"]
}
```

In the spec a disputed requirement is a gap with description `disputed: <question>` ([spec-shape.md](spec-shape.md)); SKILL.md says what happens when every requirement is disputed.
