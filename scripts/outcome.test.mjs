import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('recordStage appends JSONL only when a run directory is set and ignores write failures', async () => {
  const { recordStage } = await import('./lib/outcome.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'scenario-outcome-'));
  try {
    recordStage('probe', { ok: true }, {});
    assert.equal(existsSync(join(dir, 'stages.jsonl')), false);
    recordStage('probe', { ok: true }, { SCENARIO_TEST_RUN_DIR: dir });
    recordStage('red', { problem: 'Repair budget spent' }, { SCENARIO_TEST_RUN_DIR: dir });
    const records = readFileSync(join(dir, 'stages.jsonl'), 'utf8').trim().split(/\r?\n/).map(JSON.parse);
    assert.deepEqual(records.map(({ stage, result }) => ({ stage, result })), [
      { stage: 'probe', result: { ok: true } },
      { stage: 'red', result: { problem: 'Repair budget spent' } },
    ]);
    for (const record of records) assert.ok(Number.isFinite(Date.parse(record.at)));
    assert.doesNotThrow(() => recordStage('verify', { result: 'green' }, { SCENARIO_TEST_RUN_DIR: join(dir, 'stages.jsonl') }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the preflight CLI records exactly the JSON result it prints', async () => {
  const { copyFixture } = await import('./__fixtures__/copy-fixture.mjs');
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const fx = copyFixture();
  const runDir = join(fx.home, 'headless-run');
  const script = fileURLToPath(new URL('./preflight.mjs', import.meta.url));
  mkdirSync(runDir);
  try {
    const child = spawnSync(process.execPath, [script], {
      cwd: fx.dir,
      env: { ...fx.env, SCENARIO_TEST_RUN_DIR: runDir },
      encoding: 'utf8',
    });
    assert.equal(child.status, 0, child.stderr);
    const printed = JSON.parse(child.stdout.trim().split(/\r?\n/).at(-1));
    const record = JSON.parse(readFileSync(join(runDir, 'stages.jsonl'), 'utf8').trim());
    assert.equal(record.stage, 'preflight');
    assert.ok(Number.isFinite(Date.parse(record.at)));
    assert.deepEqual(record.result, printed);
  } finally {
    fx.cleanup();
  }
});

test('outcomeOf applies status precedence, latest stage records, and carries brief and evidence fields', async () => {
  const outcome = await import('./lib/outcome.mjs');
  const { outcomeOf, exitCodeOf } = outcome;
  const blocked = outcomeOf({
    stages: [
      { stage: 'probe', result: { ok: false, kind: 'dependency-failed', failure: { project: 'login' } } },
      { stage: 'probe', result: { ok: true } },
    ],
  });
  assert.equal(blocked.status, 'error');

  const dependency = outcomeOf({ stages: [{ stage: 'probe', result: { ok: false, kind: 'dependency-failed', failure: { project: 'login' } } }] });
  assert.deepEqual([dependency.status, dependency.stage, dependency.failure.project, exitCodeOf(dependency.status)], ['blocked', 'probe', 'login', 4]);
  assert.match(dependency.next, /login/);

  const brief = { requirements: [{ id: 'R1', text: 'total' }], assumptions: ['One saved cart'], questions: [] };
  const unconfirmed = outcomeOf({
    brief,
    evidence: { specFile: 'tests/cart.spec.ts', verdict: 'partial', red: { tests: [] }, requirements: [{ id: 'R1', outcome: 'unconfirmed' }] },
    stages: [{ stage: 'red', result: { verdict: 'partial' } }],
  });
  assert.deepEqual([unconfirmed.status, unconfirmed.stage, exitCodeOf(unconfirmed.status)], ['needs-person', 'red', 3]);
  assert.deepEqual(unconfirmed.requirements, [{ id: 'R1', text: 'total', outcome: 'unconfirmed' }]);
  assert.deepEqual(unconfirmed.assumptions, ['One saved cart']);
  assert.deepEqual(unconfirmed.questions, []);
  assert.equal(unconfirmed.specFile, 'tests/cart.spec.ts');

  for (const verdict of ['red-first', 'defect-found', 'holds']) {
    const complete = outcomeOf({ evidence: { verdict, specFile: 'cart.spec.ts' }, stages: [{ stage: 'red', result: {} }] });
    assert.deepEqual([complete.status, complete.stage, exitCodeOf(complete.status)], ['complete', 'red', 0]);
  }
  assert.deepEqual([outcomeOf({ stages: [] }).status, exitCodeOf('error')], ['error', 1]);
  assert.equal(outcomeOf({ sessionOk: false, stages: [{ stage: 'red', result: {} }] }).status, 'error');
});

test('disputes add questions without deciding the stage or failure', async () => {
  const { outcomeOf } = await import('./lib/outcome.mjs');
  const base = { brief: { requirements: [{ id: 'R1', text: 'total', dispute: { question: '10 or 12?', sources: ['Description', 'tests/cart.spec.ts:2'] } }], questions: ['Include tax?'] }, evidence: { verdict: 'red-first', red: { tests: [] } }, stages: [{ stage: 'red', result: {} }, { stage: 'disputes', result: { ok: true, disputes: [] } }] };
  const result = outcomeOf(base);
  assert.deepEqual(result.questions, ['Include tax?', 'R1: 10 or 12? (Description; tests/cart.spec.ts:2)']);
  assert.equal(result.requirementsChecked, true);
  assert.equal(result.stage, 'red');
  assert.equal(result.failure, null);
  const failed = outcomeOf({ ...base, stages: [...base.stages, { stage: 'disputes', result: { problem: 'bad input' } }] });
  assert.equal(failed.requirementsChecked, false);
  assert.equal(failed.stage, 'red');
  assert.equal(failed.failure, null);
});

test('a disputes record is never the deciding stage, also when it is the only or the last record', async () => {
  const { outcomeOf } = await import('./lib/outcome.mjs');
  for (const result of [{ ok: true, disputes: [], dropped: [] }, { problem: 'bad input' }]) {
    const only = outcomeOf({ stages: [{ stage: 'disputes', result }] });
    assert.deepEqual([only.stage, only.failure], [null, null], JSON.stringify(result));
    const last = outcomeOf({ stages: [{ stage: 'requirements', result: { specFile: 'tests/a.spec.ts' } }, { stage: 'disputes', result }] });
    assert.deepEqual([last.stage, last.failure], ['requirements', null], JSON.stringify(result));
  }
});

test('a brief with only disputed requirements and no red run needs a person', async () => {
  const { outcomeOf } = await import('./lib/outcome.mjs');
  const result = outcomeOf({ brief: { requirements: [{ id: 'R1', text: 'total', dispute: { question: '10 or 12?', sources: ['Description'] } }] }, stages: [{ stage: 'probe', result: { ok: true } }, { stage: 'disputes', result: { ok: true } }] });
  assert.equal(result.status, 'needs-person');
  assert.equal(result.next, 'Answer the open questions, then run again.');
  assert.equal(result.stage, 'probe');
});

test('requirements are unchecked without a successful disputes stage and a dispute keeps green for a person', async () => {
  const { outcomeOf } = await import('./lib/outcome.mjs');
  const brief = { requirements: [{ id: 'R2', text: 'total', dispute: { question: '10 or 12?', sources: ['Description'] } }] };
  const noStage = outcomeOf({ brief, stages: [{ stage: 'probe', result: { ok: true } }] });
  assert.equal(noStage.requirementsChecked, false);

  const green = outcomeOf({ brief, evidence: { verdict: 'red-first' }, stages: [
    { stage: 'probe', result: { ok: true } },
    { stage: 'disputes', result: { ok: true } },
    { stage: 'verify', result: { result: 'green', problem: null } },
  ] });
  assert.equal(green.status, 'needs-person');
  assert.deepEqual(green.questions, ['R2: 10 or 12? (Description)']);
  assert.equal(green.next, 'Answer the open questions, then run again.');
  assert.equal(green.requirementsChecked, true);

  const probeOnly = { evidence: { verdict: 'red-first' }, stages: [{ stage: 'probe', result: { ok: true } }] };
  const failedDisputes = outcomeOf({ ...probeOnly, stages: [...probeOnly.stages, { stage: 'disputes', result: { problem: 'bad input' } }] });
  assert.notEqual(failedDisputes.status, 'blocked');
  assert.equal(failedDisputes.status, outcomeOf(probeOnly).status);
  assert.equal(failedDisputes.stage, 'probe');
  assert.equal(failedDisputes.failure, null);
  assert.equal(failedDisputes.requirementsChecked, false);
});

test('outcomeOf separates a blocked run from one that needs a person', async () => {
  const { outcomeOf } = await import('./lib/outcome.mjs');
  const red = (verdict, tests = []) => ({ verdict, specFile: 'tests/cart.spec.ts', red: { tests } });
  const at = (stage, result) => ({ stage, result });
  const cases = [
    ['red problem', 'blocked', 'red', { stages: [at('probe', { ok: true }), at('red', { problem: 'Playwright report could not be read' })] }],
    ['preflight problem', 'blocked', 'preflight', { stages: [at('preflight', { problem: 'no browser' })] }],
    ['verify problem', 'blocked', 'verify', { evidence: red('red-first'), stages: [at('red', { problem: null }), at('verify', { result: 'inconclusive', problem: 'port in use' })] }],
    ['suspect environment', 'blocked', 'red', { evidence: red('partial', [{ outcome: 'environment-suspect' }]), stages: [at('red', { problem: null, tests: [{ outcome: 'environment-suspect' }] })] }],
    ['spent budget', 'needs-person', 'red', { evidence: red('partial'), stages: [at('red', { problem: 'Repair budget spent: 3 runs of this spec; stop and report' })] }],
    ['open question', 'needs-person', 'red', { evidence: red('red-first'), brief: { requirements: [], questions: ['Include tax?'] }, stages: [at('red', { problem: null })] }],
    ['failed verify', 'needs-person', 'verify', { evidence: red('red-first'), stages: [at('red', { problem: null }), at('verify', { result: 'failed', problem: null })] }],
    ['verify to accept', 'needs-person', 'verify', { evidence: red('red-first'), stages: [at('verify', { result: 'needs-acceptance', problem: null })] }],
    ['confirm does not decide', 'complete', 'red', { evidence: red('red-first'), stages: [at('red', { problem: null }), at('confirm', { verdict: 'red-first' })] }],
    ['probe only', 'error', 'probe', { stages: [at('probe', { ok: true })] }],
  ];
  for (const [name, status, stage, input] of cases) {
    const outcome = outcomeOf(input);
    assert.deepEqual([outcome.status, outcome.stage], [status, stage], name);
    assert.ok(outcome.next.length > 0, name);
  }
  assert.deepEqual(outcomeOf(cases[0][3]).failure, { message: 'Playwright report could not be read' });
});

test('outcomeOf returns a complete confirmation command for each open derived red', async () => {
  const { outcomeOf } = await import('./lib/outcome.mjs');
  const title = "R1 seller's $10 `deal`";
  const fact = { title, project: 'chromium', requirement: 'R1', stepTitle: 'expected: total is 5', outcome: 'red-unconfirmed', derivedActual: { value: '10', reasoning: 'Fixture behavior.' } };
  const result = outcomeOf({
    brief: { specFile: 'tests/cart.spec.ts', requirements: [{ id: 'R1', text: 'cart total' }] },
    evidence: { specFile: 'tests/cart.spec.ts', verdict: 'partial', red: { tests: [fact] }, requirements: [{ id: 'R1', outcome: 'unconfirmed' }] },
    stages: [{ stage: 'red', result: { verdict: 'partial' } }],
  });
  assert.deepEqual(result.openConfirmations, [{
    requirement: 'R1', text: 'cart total', test: title, project: 'chromium', step: 'expected: total is 5',
    derivedActual: { value: '10', reasoning: 'Fixture behavior.' },
    commands: Object.fromEntries(['bug', 'test-wrong', 'unsure'].map((answer) => [answer, `node "${'${CLAUDE_PLUGIN_ROOT}'}/scripts/evidence.mjs" confirm --spec 'tests/cart.spec.ts' --test 'R1 seller'\\''s $10 \`deal\`' --project 'chromium' --answer ${answer}`])),
  }]);
  assert.equal(result.status, 'needs-person');
  assert.match(result.next, /answer the open confirmations/i);
  assert.equal(Object.hasOwn(result.openConfirmations[0], 'assertion'), false);
  assert.equal(Object.hasOwn(result.openConfirmations[0], 'message'), false);
  assert.deepEqual(outcomeOf({ stages: [] }).openConfirmations, []);
});

test('a green verify that decides the run completes it, even when a gap left the evidence partial', async () => {
  const { outcomeOf, exitCodeOf } = await import('./lib/outcome.mjs');
  const evidence = { verdict: 'partial', specFile: 'tests/cart.spec.ts', red: { tests: [{ outcome: 'gap' }] } };
  const stages = (result) => [{ stage: 'red', result: { problem: null } }, { stage: 'verify', result: { result, problem: null } }];
  for (const result of ['green', 'green-with-gaps', 'green-on-changed-test-code']) {
    const outcome = outcomeOf({ evidence, stages: stages(result) });
    assert.deepEqual([outcome.status, outcome.stage, exitCodeOf(outcome.status)], ['complete', 'verify', 0], result);
    assert.match(outcome.next, /verified spec/);
  }
  const asked = outcomeOf({ evidence, brief: { requirements: [], questions: ['Include tax?'] }, stages: stages('green') });
  assert.equal(asked.status, 'needs-person');
  const redAgain = outcomeOf({ evidence, stages: [...stages('green'), { stage: 'red', result: { problem: null } }] });
  assert.equal(redAgain.status, 'needs-person');
});
