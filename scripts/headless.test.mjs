import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeArgs, promptFor } from './headless.mjs';

const pluginRoot = 'C:/plugins/scenario-test';

test('a Jira key, a Jira link or a sentence goes to the skill unchanged', () => {
  for (const source of ['PROJ-101', 'https://example.atlassian.net/browse/PROJ-101', 'add a product and the total shows 10']) {
    assert.equal(promptFor({ source }), `/scenario-test:scenario-test ${source}`);
  }
});

test('a pasted Slack post is marked as one, so the skill records it as a Slack source', () => {
  assert.equal(promptFor({ slackText: '  The total is wrong\nafter adding a product  ' }), '/scenario-test:scenario-test Slack post: The total is wrong\nafter adding a product');
});

test('a Slack link is refused, because nothing in a headless run can read the thread', () => {
  assert.throws(() => promptFor({ source: 'https://example.slack.com/archives/C01/p1700000000000100' }), /--slack-file/);
});

test('an empty source or an empty Slack post is refused', () => {
  assert.throws(() => promptFor({ source: '  ' }), /Usage/);
  assert.throws(() => promptFor({ slackText: '\n' }), /empty/);
});

test('claude runs headless with the plugin, says nobody answers, and cannot commit, push or move the checkout', () => {
  const args = claudeArgs('/scenario-test:scenario-test PROJ-1', pluginRoot);
  assert.deepEqual(args.slice(0, 3), ['-p', '--plugin-dir', pluginRoot]);
  assert.equal(args.at(-1), '/scenario-test:scenario-test PROJ-1');
  assert.match(args[args.indexOf('--append-system-prompt') + 1], /non-interactive/);
  const denied = args.slice(args.indexOf('--disallowedTools') + 1, args.indexOf('--output-format'));
  for (const command of ['commit', 'push', 'checkout', 'switch', 'reset', 'stash']) {
    assert.ok(denied.includes(`Bash(git ${command}:*)`), `git ${command} is not denied`);
  }
  assert.ok(!args.includes('--dangerously-skip-permissions'));
});

test('a failed fixture login is recorded from the real probe and blocks the headless result', async () => {
  const { runHeadless } = await import('./headless.mjs');
  const { copyFixture } = await import('./__fixtures__/copy-fixture.mjs');
  const { writeFileSync, readFileSync } = await import('node:fs');
  const { spawn } = await import('node:child_process');
  const { dirname, join } = await import('node:path');
  const fx = copyFixture();
  const fakeClaude = join(fx.dir, 'fake-claude.mjs');
  writeFileSync(fakeClaude, `import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
const pluginRoot = process.argv[2];
const child = spawnSync(process.execPath, [join(pluginRoot, 'scripts', 'probe.mjs')], { cwd: process.cwd(), env: process.env, encoding: 'utf8' });
process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', result: child.stdout }));
process.stderr.write(child.stderr);
process.exitCode = child.status || 0;
`);
  try {
    const outcome = await runHeadless({
      argv: ['DEMO-1'],
      cwd: fx.dir,
      env: { ...fx.env, FIXTURE_LOGIN: 'fail' },
      spawnClaude(args, { cwd, env }) {
        const pluginRoot = args[args.indexOf('--plugin-dir') + 1];
        return spawn(process.execPath, [fakeClaude, pluginRoot], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
      },
    });
    assert.equal(outcome.exitCode, 4);
    assert.equal(outcome.result.status, 'blocked');
    assert.equal(outcome.result.stage, 'probe');
    assert.equal(outcome.result.failure.project, 'setup');
    assert.ok(outcome.resultFile);
    assert.deepEqual(JSON.parse(readFileSync(outcome.resultFile, 'utf8')), outcome.result);
    const stage = JSON.parse(readFileSync(join(dirname(outcome.resultFile), 'stages.jsonl'), 'utf8').trim());
    assert.equal(stage.stage, 'probe');
    assert.equal(stage.result.kind, 'dependency-failed');
    assert.equal(stage.result.failure.project, 'setup');
  } finally {
    fx.cleanup();
  }
});

test('a missing profile writes a blocked result without starting Claude', async () => {
  const { runHeadless } = await import('./headless.mjs');
  const { copyFixture } = await import('./__fixtures__/copy-fixture.mjs');
  const { existsSync, readFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const fx = copyFixture();
  let started = false;
  try {
    rmSync(join(fx.dir, '.scenario-test', 'profile.json'));
    const outcome = await runHeadless({
      argv: ['DEMO-1'], cwd: fx.dir, env: fx.env,
      spawnClaude() { started = true; throw new Error('Claude must not start'); },
    });
    assert.equal(started, false);
    assert.equal(outcome.exitCode, 4);
    assert.equal(outcome.result.status, 'blocked');
    assert.equal(outcome.result.stage, 'profile');
    assert.equal(existsSync(outcome.resultFile), true);
    assert.deepEqual(JSON.parse(readFileSync(outcome.resultFile, 'utf8')), outcome.result);
  } finally {
    fx.cleanup();
  }
});

test('a session with no stage remains an error even when an earlier run left complete evidence', async () => {
  const { runHeadless } = await import('./headless.mjs');
  const { copyFixture } = await import('./__fixtures__/copy-fixture.mjs');
  const { mkdirSync, readFileSync, writeFileSync } = await import('node:fs');
  const { spawn } = await import('node:child_process');
  const { join } = await import('node:path');
  const fx = copyFixture();
  const oldRun = join(fx.home, 'evidence', 'earlier-run');
  const fakeClaude = join(fx.dir, 'fake-claude.mjs');
  mkdirSync(oldRun, { recursive: true });
  writeFileSync(join(oldRun, 'evidence.json'), JSON.stringify({ specFile: 'tests/demo-1-cart-total.spec.ts', verdict: 'defect-found', red: { tests: [] } }));
  writeFileSync(fakeClaude, "process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', result: 'finished without running a stage' }));\n");
  try {
    const outcome = await runHeadless({
      argv: ['DEMO-1'], cwd: fx.dir, env: fx.env,
      spawnClaude(_args, { cwd, env }) { return spawn(process.execPath, [fakeClaude], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] }); },
    });
    assert.equal(outcome.exitCode, 1);
    assert.equal(outcome.result.status, 'error');
    assert.equal(outcome.result.stage, null);
    assert.deepEqual(JSON.parse(readFileSync(outcome.resultFile, 'utf8')), outcome.result);
  } finally {
    fx.cleanup();
  }
});

async function headlessSession(fx, calls) {
  const { runHeadless } = await import('./headless.mjs');
  const { writeFileSync } = await import('node:fs');
  const { spawn } = await import('node:child_process');
  const { join } = await import('node:path');
  const fakeClaude = join(fx.dir, 'fake-claude.mjs');
  writeFileSync(fakeClaude, `import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
for (const { script, args = [], input } of ${JSON.stringify(calls)}) {
  spawnSync(process.execPath, [join(process.argv[2], 'scripts', script), ...args], { input, encoding: 'utf8' });
}
process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', result: 'all done, everything is proved' }) + '\\n');
`);
  return runHeadless({
    argv: ['DEMO-3'], cwd: fx.dir, env: fx.env,
    spawnClaude: (args, { cwd, env }) => spawn(process.execPath, [fakeClaude, args[args.indexOf('--plugin-dir') + 1]], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] }),
  });
}

async function fixtureWithOneRed() {
  const { copyFixture } = await import('./__fixtures__/copy-fixture.mjs');
  const { writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const fx = copyFixture();
  writeFileSync(join(fx.dir, 'tests', 'demo-3-total.spec.ts'), `import { expect, test } from '@playwright/test';
import { app } from './app';

test('R1 total', { annotation: [{ type: 'requirement', description: 'R1' }] }, async () => {
  await test.step('expected: total is 5', async () => {
    expect(app.total).toBe('5');
  });
});
`);
  return fx;
}

const demo3 = 'tests/demo-3-total.spec.ts';
const saveBrief = (brief) => ({ script: 'evidence.mjs', args: ['requirements', '--spec', demo3], input: JSON.stringify({ reference: 'DEMO-3', kind: 'bug', ...brief }) });
const redCalls = [{ script: 'probe.mjs' }, { script: 'run.mjs', args: ['--spec', demo3] }];

test('a proved red exits 0 and its evidence cannot make a later run look complete', async () => {
  const fx = await fixtureWithOneRed();
  try {
    const proved = await headlessSession(fx, [saveBrief({ requirements: [{ id: 'R1', text: 'total', actual: '10' }] }), ...redCalls]);
    assert.deepEqual([proved.exitCode, proved.result.status, proved.result.stage, proved.result.specFile], [0, 'complete', 'red', demo3]);
    assert.equal(proved.result.requirements[0].outcome, 'proved-red');

    const later = await headlessSession(fx, [{ script: 'probe.mjs' }]);
    assert.deepEqual([later.exitCode, later.result.status, later.result.stage, later.result.verdict], [1, 'error', 'probe', null]);
    assert.notEqual(later.resultFile, proved.resultFile);
  } finally {
    fx.cleanup();
  }
});

test('a session that only verifies finds the brief and evidence of its spec', async () => {
  const fx = await fixtureWithOneRed();
  try {
    await headlessSession(fx, [saveBrief({ requirements: [{ id: 'R1', text: 'total', actual: '10' }] }), ...redCalls]);
    const verifyCalls = [{ script: 'probe.mjs' }, { script: 'verify.mjs', args: ['--spec', 'demo-3'] }];

    const stillFailing = await headlessSession(fx, verifyCalls);
    assert.deepEqual([stillFailing.exitCode, stillFailing.result.status, stillFailing.result.stage, stillFailing.result.specFile], [3, 'needs-person', 'verify', demo3]);
    assert.equal(stillFailing.result.requirements[0].outcome, 'proved-red');

    fx.env.FIXTURE_FIXED = '1';
    const fixed = await headlessSession(fx, verifyCalls);
    assert.deepEqual([fixed.exitCode, fixed.result.status, fixed.result.stage, fixed.result.verdict], [0, 'complete', 'verify', 'red-first']);
    assert.equal(fixed.result.requirements[0].id, 'R1');
  } finally {
    fx.cleanup();
  }
});

test('an unconfirmed red exits 3 whatever the closing message says', async () => {
  const fx = await fixtureWithOneRed();
  try {
    const outcome = await headlessSession(fx, [saveBrief({ requirements: [{ id: 'R1', text: 'total' }] }), ...redCalls]);
    assert.deepEqual([outcome.exitCode, outcome.result.status, outcome.result.stage], [3, 'needs-person', 'red']);
  } finally {
    fx.cleanup();
  }
});

test('a brief saved before a blocked probe is in the result', async () => {
  const fx = await fixtureWithOneRed();
  try {
    fx.env.FIXTURE_LOGIN = 'fail';
    const outcome = await headlessSession(fx, [saveBrief({ requirements: [{ id: 'R1', text: 'total' }], assumptions: ['One saved cart'], questions: ['Include tax?'] }), { script: 'probe.mjs' }]);
    assert.deepEqual([outcome.exitCode, outcome.result.status], [4, 'blocked']);
    assert.deepEqual([outcome.result.specFile, outcome.result.assumptions, outcome.result.questions], [demo3, ['One saved cart'], ['Include tax?']]);
    assert.equal(outcome.result.requirements[0].id, 'R1');
  } finally {
    fx.cleanup();
  }
});

test('with an invalid profile the command prints the path of result.json last and exits 4', async () => {
  const { copyFixture } = await import('./__fixtures__/copy-fixture.mjs');
  const { spawnSync } = await import('node:child_process');
  const { readFileSync, writeFileSync } = await import('node:fs');
  const { isAbsolute, join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const fx = copyFixture();
  try {
    writeFileSync(join(fx.dir, '.scenario-test', 'profile.json'), '{ not json');
    const child = spawnSync(process.execPath, [fileURLToPath(new URL('./headless.mjs', import.meta.url)), 'DEMO-3'], { cwd: fx.dir, env: { ...fx.env, PATH: '', Path: '' }, encoding: 'utf8' });
    assert.equal(child.status, 4, child.stderr);
    const resultFile = child.stdout.trim().split(/\r?\n/).at(-1);
    assert.ok(isAbsolute(resultFile));
    assert.ok(resultFile.startsWith(fx.home));
    const result = JSON.parse(readFileSync(resultFile, 'utf8'));
    assert.deepEqual([result.status, result.stage], ['blocked', 'profile']);
  } finally {
    fx.cleanup();
  }
});
