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

A full measurement is 6 tickets x 3 repeats = 18 paid model runs.

`scripts/evals-requirements.test.mjs` runs free in `npm test`: it checks the file shape and that the reference findings give exactly the expected disputes and drop nothing. It runs no model. `scripts/evals-requirements-run.test.mjs` tests the runner below with a fake `claude`.

## Results

2026-12-17, `claude-opus-5-5`, Claude Code 2.1.341, two measurements of 18 runs, all `ok`. Between them the agent got one more sentence: "When two requirements contradict each other, report both: one finding for each."

| Ticket | Missed before | Missed after |
| --- | --- | --- |
| `unresolved-contradiction` | 0 of 3 | 0 of 3 |
| `newer-comment-overrides` | nothing to find | nothing to find |
| `clash-between-requirements` | 1 of 6 | 0 of 6 |
| `vague-oracle` | 0 of 6 | 0 of 6 |
| `clean-control` | nothing to find | nothing to find |
| `opposite-of-existing-test` | 0 of 3 | 0 of 3 |
| Total | 1 of 18 | 0 of 18 |

Both times no dispute was invented and no quote was dropped. A run cost $0.02 to $0.05 and took 4 to 8 seconds; the two measurements cost $0.45 and $0.38.

The miss: two acceptance criteria contradict each other, and one run of three reported the contradiction for R2 only, so R1 would have been asserted. One miss before and none after is too few to prove that the sentence fixed it.

In each measurement 16 of 18 answers came inside a json code fence although the agent is told to return only the JSON. The runner removes the fence.

Three runs per short invented ticket show no more than that: they do not predict how often a long real ticket is judged correctly.

## Running it

```sh
node evals/requirements/run.mjs [--tickets a,b] [--repeats 3] [--model claude-opus-5-5] [--budget-usd 1] [--out <dir>] [--paid]
```

Without `--paid` it only prints the plan: the tickets, the repeats, how many runs are still to do (with `--out`, runs whose newest result there is `ok` or `invalid` are left out; `failed` ones count as still to do), the model and the cost ceiling, runs x `--budget-usd`. It starts nothing and writes nothing. `--paid` needs `--out`. `--model` takes the full model id, because each run checks that the session reports that model.

Each run gets a new git repository in the temporary folder holding the ticket's `files`, and starts `claude -p` with this plugin, `--agent scenario-test:requirements-challenger`, project and local settings only, no MCP servers and `--max-budget-usd`. The prompt is what step 3 below pastes: the sections as `<label>:` and text, the requirements as `R1: <text>`, and `testDir: tests`. The answer is checked by `check-disputes.mjs` in that repository. A `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.claude/CLAUDE.md` or `.claude/rules` in a folder above the real path of the temporary folder would be read by `claude` and change the result (a temporary folder under the home folder picks up `~/.claude/CLAUDE.md`), so the runner refuses to start; point `TEMP` (Windows) or `TMPDIR` elsewhere. Inherited `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE` are removed for git, `check-disputes.mjs` and `claude`.

Each run ends as `ok` (scored), `invalid` (the session finished but the answer is not JSON or `check-disputes.mjs` refused it; counted apart, never as missed) or `failed` (no result, an error result, an exit other than 0, another plugin, model or tool set than Read, Grep and Glob in the session, `referenceFindings` in the stream, which means the session read the expected answers, or 10 minutes passed; not scored, but a cost the stream reported is kept). `<out>/results.jsonl` gets one line per run as it ends, `<out>/<ticket>-<repeat>.jsonl` the raw stream, and `<out>/report.md` the table, also printed, with the number of attempts whose cost is not known. The runner refuses to start when `results.jsonl` cannot be written; a raw stream that cannot be written is only logged. Two failed runs in a row stop the batch. The exit code is 0 when every run is `ok` or `invalid`; bad scores are a result, not an error.

To resume, run the same command again: `ok` and `invalid` runs are kept, `failed` ones run again, and the newest line of a run counts. It refuses to resume when a stored line has another model, agent file or ticket file. Run one batch per `--out` folder at a time: two at once would both start the same runs.

The raw streams hold local paths: do not commit them.

The runner starts the agent as the session itself, with no main skill in between. It does not cover how the skill hands the ticket to the agent, nor the assumptions, which the skill records.

## One run by hand

This goes through a main session that hands the ticket to the agent, which the runner skips.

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
