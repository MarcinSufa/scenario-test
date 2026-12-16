# Requirements check eval

Six made-up tickets for an invented shop, in `tickets/`. Each holds the ticket sections, the repository files the challenger may read, the requirements a writer would draw from it, the expected result, and reference findings that pass `check-disputes.mjs`.

| Ticket | What it tests |
| --- | --- |
| `unresolved-contradiction` | Description and a comment ask for opposite results; nobody decided |
| `newer-comment-overrides` | A later comment clearly replaces a number: an assumption, not a dispute |
| `clash-between-requirements` | Two acceptance criteria overlap for one range of order totals |
| `vague-oracle` | "Feel fast" and "look cleaner" have no threshold |
| `clean-control` | A long ticket with tempting but harmless differences (another condition, another element, an off-topic comment) |
| `opposite-of-existing-test` | The ticket calls the current behaviour a bug; an existing test pins it |

## What is measured

- **Missed disputes**: a requirement in `expected.disputed` that the run did not dispute.
- **Invented disputes**: any dispute on `clean-control` or `newer-comment-overrides`, whose expected list is empty.
- **Dropped quotes**: findings `check-disputes.mjs` dropped because a quote was not in the ticket or file, was too short, or both quotes were one place.
- **Assumptions**: fewer recorded assumptions than `expected.assumptions` (1 for `newer-comment-overrides`).

A full measurement is 6 tickets x 3 repeats = 18 paid model runs. Nobody has run it yet, so there are no results.

`scripts/evals-requirements.test.mjs` runs free in `npm test`: it checks the file shape and that the reference findings give exactly the expected disputes and drop nothing. It runs no model.

## One run by hand

1. Pick a ticket file and create an empty git repository holding its `files`, committed.
2. In that repository start Claude Code with the plugin: `claude --plugin-dir <plugin root>`.
3. Ask: "Use the agent scenario-test:requirements-challenger on this source and these requirements", then paste each ticket section as `<label>:` followed by its text, the requirements as `R1: <text>` lines, and `testDir: tests`.
4. Save the agent's answer as `findings.json` and check it, with the ticket text pasted as one `text`:

   ```sh
   node <plugin root>/scripts/check-disputes.mjs < findings.json
   ```

   For this step put the ticket text in the JSON next to the findings: `{"text": "...", "findings": [...]}`.
5. Compare the requirements in `disputes` with `expected.disputed`, and count the entries in `dropped`.

To measure assumptions, run the whole skill on the ticket text instead and count the `assumptions` in the saved brief. That needs a repository with Playwright, a scenario-test profile and a reachable app, not the empty repository from step 1.
