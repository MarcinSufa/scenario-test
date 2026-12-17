import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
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

test('a Slack post file has known credentials and profile secret values masked before the session starts', async () => {
  const prompt = promptFor({
    slackText: 'Total is 10, password: hunter2secret\nReply: use xoxb-1234567890-abcdef123456',
  });
  assert.match(prompt, /^\/scenario-test:scenario-test Slack post: Total is 10, password: \[masked\]\nReply: use \[masked\]\n\nmasked: 2$/);
  assert.doesNotMatch(prompt, /hunter2secret|xoxb-/);

  const { runHeadless } = await import('./headless.mjs');
  const { copyFixture } = await import('./__fixtures__/copy-fixture.mjs');
  const { spawn } = await import('node:child_process');
  const fx = copyFixture();
  let seenPrompt = '';
  try {
    writeFileSync(join(fx.dir, 'post.txt'), 'Export fails for fixture-user-value with token=slacksecret123456789\n');
    await runHeadless({
      argv: ['--slack-file', 'post.txt'],
      cwd: fx.dir,
      env: fx.env,
      spawnClaude(args) {
        seenPrompt = args.at(-1);
        return spawn(process.execPath, ['-e', 'process.stdout.write(JSON.stringify({type:"result",subtype:"success",result:"ok"}))'], { stdio: ['ignore', 'pipe', 'pipe'] });
      },
    });
    assert.match(seenPrompt, /^\/scenario-test:scenario-test Slack post: Export fails for \[masked\] with token=\[masked\]\n\nmasked: 2$/);
    assert.doesNotMatch(seenPrompt, /fixture-user-value|slacksecret123456789/);
  } finally {
    fx.cleanup();
  }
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
  assert.ok(args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--disallowedTools')).includes('Agent'));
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

async function headlessSession(fx, calls, { argv = ['DEMO-3'], after = '' } = {}) {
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
${after}
process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', num_turns: 7, total_cost_usd: 0.42, result: 'all done, everything is proved' }) + '\\n');
`);
  return runHeadless({
    argv, cwd: fx.dir, env: fx.env,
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

const summaryArgv = ['DEMO-3', '--summary-file', 'out/summary.json'];
const readSummary = (fx) => JSON.parse(readFileSync(join(fx.dir, 'out', 'summary.json'), 'utf8'));

test('--summary-file adds the session, the changed specs and the evidence of the spec', async () => {
  const fx = await fixtureWithOneRed();
  try {
    rmSync(join(fx.dir, 'tests', 'demo-2-clean.spec.ts'));
    const outcome = await headlessSession(fx, [saveBrief({ requirements: [{ id: 'R1', text: 'total', actual: '10' }], assumptions: ['One saved cart'] }), ...redCalls], { argv: summaryArgv });
    const summary = readSummary(fx);
    const { logFile, evidenceDir, dashboardDir, prBlock, ...rest } = summary;
    assert.deepEqual(rest, {
      ok: true, exitCode: 0, status: 'complete', subtype: 'success', numTurns: 7, totalCostUsd: 0.42,
      changedSpecs: [demo3], specFile: demo3, reference: 'DEMO-3', verdict: 'red-first',
      counts: { provedRed: 1, alreadyHolds: 0, gaps: 0, unconfirmed: 0, testBugs: 0 },
      testDataOnly: true, testCodeMatchesRed: true, openConfirmations: [], failure: null, next: outcome.result.next,
      assumptions: ['One saved cart'], questions: [],
    });
    assert.ok(existsSync(logFile));
    assert.equal(JSON.parse(readFileSync(join(evidenceDir, 'evidence.json'), 'utf8')).reference, 'DEMO-3');
    assert.ok(existsSync(join(dashboardDir, 'index.html')));
    assert.match(prBlock, /^### Test first evidence[\s\S]*R1 proved red/);
  } finally {
    fx.cleanup();
  }
});

test('the summary includes questions and sources for disputed requirements in the saved brief', async () => {
  const fx = await fixtureWithOneRed();
  try {
    appendFileSync(join(fx.dir, demo3), `test.fixme('R2 badge', { annotation: [{ type: 'requirement', description: 'R2' }, { type: 'gap', description: 'disputed: Show 10 or 12?' }] }, async () => {});\n`);
    await headlessSession(fx, [saveBrief({ requirements: [{ id: 'R1', text: 'total', actual: '10' }, { id: 'R2', text: 'badge', dispute: { question: 'Show fixture-user-value 10 or 12?', sources: ['Description', 'tests/cart.spec.ts:8'] } }], questions: ['Include tax?'] }), ...redCalls], { argv: summaryArgv });
    const summary = readSummary(fx);
    assert.deepEqual(summary.questions, ['Include tax?', 'R2: Show [masked] 10 or 12? (Description; tests/cart.spec.ts:8)']);
  } finally { fx.cleanup(); }
});

test('the summary names an unconfirmed red and says when the spec was edited after its red run', async () => {
  const fx = await fixtureWithOneRed();
  try {
    const outcome = await headlessSession(fx, [saveBrief({ requirements: [{ id: 'R1', text: 'total' }] }), ...redCalls], {
      argv: summaryArgv, after: `(await import('node:fs')).appendFileSync('${demo3}', '// edited after the run\\n');`,
    });
    const summary = readSummary(fx);
    assert.deepEqual([summary.ok, summary.exitCode, summary.status, summary.verdict, summary.testCodeMatchesRed], [false, 3, 'needs-person', 'partial', false]);
    assert.deepEqual(summary.openConfirmations, outcome.result.openConfirmations);
    assert.equal(summary.openConfirmations[0].requirement, 'R1');
    assert.match(summary.prBlock, /R1 unconfirmed/);
  } finally {
    fx.cleanup();
  }
});

test('the summary masks the values of the variables the profile requires', async () => {
  const fx = await fixtureWithOneRed();
  try {
    await headlessSession(fx, [saveBrief({ requirements: [{ id: 'R1', text: 'total for fixture-user-value' }] }), ...redCalls], { argv: summaryArgv });
    const summary = readSummary(fx);
    assert.equal(summary.openConfirmations[0].requirement, 'R1');
    assert.doesNotMatch(JSON.stringify(summary), /fixture-user-value/);
    assert.match(JSON.stringify(summary.openConfirmations), /\[masked\]/);
  } finally {
    fx.cleanup();
  }
});

test('testDataOnly follows the profile as it was before the session', async () => {
  const fx = await fixtureWithOneRed();
  try {
    const profileFile = join(fx.dir, '.scenario-test', 'profile.json');
    const profile = JSON.parse(readFileSync(profileFile, 'utf8'));
    profile.environments.local.testDataOnly = false;
    writeFileSync(profileFile, JSON.stringify(profile));
    await headlessSession(fx, [saveBrief({ requirements: [{ id: 'R1', text: 'total', actual: '10' }] }), ...redCalls], {
      argv: summaryArgv, after: `(await import('node:fs')).writeFileSync('.scenario-test/profile.json', ${JSON.stringify(JSON.stringify({ ...profile, environments: { ...profile.environments, local: { ...profile.environments.local, testDataOnly: true } } }))});`,
    });
    assert.equal(readSummary(fx).testDataOnly, false);
  } finally {
    fx.cleanup();
  }
});

test('a run without a red run, a crashed session and an invalid profile all write an inconclusive summary', async () => {
  const { runHeadless } = await import('./headless.mjs');
  const fx = await fixtureWithOneRed();
  try {
    fx.env.FIXTURE_LOGIN = 'fail';
    await headlessSession(fx, [saveBrief({ requirements: [{ id: 'R1', text: 'total' }] }), { script: 'probe.mjs' }], { argv: summaryArgv });
    const blocked = readSummary(fx);
    assert.deepEqual([blocked.ok, blocked.exitCode, blocked.verdict, blocked.specFile, blocked.reference, blocked.prBlock, blocked.dashboardDir], [false, 4, 'inconclusive', demo3, 'DEMO-3', null, null]);
    assert.equal(blocked.failure.project, 'setup');

    const crash = { argv: summaryArgv, cwd: fx.dir, env: fx.env, spawnClaude: () => { throw new Error('claude is not installed'); } };
    await runHeadless(crash);
    const crashed = readSummary(fx);
    assert.deepEqual([crashed.ok, crashed.exitCode, crashed.verdict, crashed.subtype, crashed.numTurns, crashed.totalCostUsd, crashed.specFile], [false, 1, 'inconclusive', null, null, null, null]);

    writeFileSync(join(fx.dir, '.scenario-test', 'profile.json'), '{ not json');
    await runHeadless(crash);
    const invalid = readSummary(fx);
    assert.deepEqual([invalid.ok, invalid.exitCode, invalid.verdict, invalid.logFile, invalid.changedSpecs, invalid.testDataOnly], [false, 4, 'inconclusive', null, [], false]);
    assert.match(invalid.failure.message, /Invalid profile/);
  } finally {
    fx.cleanup();
  }
});

test('a summary that cannot be written makes the run an error', async () => {
  const fx = await fixtureWithOneRed();
  try {
    const outcome = await headlessSession(fx, [saveBrief({ requirements: [{ id: 'R1', text: 'total', actual: '10' }] }), ...redCalls], { argv: ['DEMO-3', '--summary-file', 'tests'] });
    assert.deepEqual([outcome.exitCode, outcome.result.status], [1, 'complete']);
  } finally {
    fx.cleanup();
  }
});

test('a summary is still written when git cannot read the checkout after the session', async () => {
  const fx = await fixtureWithOneRed();
  try {
    const outcome = await headlessSession(fx, [saveBrief({ requirements: [{ id: 'R1', text: 'total', actual: '10' }] }), ...redCalls], {
      argv: summaryArgv, after: `const fs = await import('node:fs'); fs.rmSync('.git', { recursive: true, force: true }); fs.writeFileSync('.git', 'gitdir: missing-git-dir\\n');`,
    });
    assert.deepEqual([outcome.exitCode, outcome.result.status], [0, 'complete']);
    const summary = readSummary(fx);
    assert.deepEqual([summary.ok, summary.verdict, summary.changedSpecs, summary.testCodeMatchesRed], [true, 'red-first', [], null]);
  } finally {
    fx.cleanup();
  }
});

test('an option without its value is refused', async () => {
  const { runHeadless } = await import('./headless.mjs');
  for (const argv of [['DEMO-3', '--summary-file'], ['--slack-file', '--summary-file', 'x'], ['--github-issue-file']]) {
    await assert.rejects(runHeadless({ argv, spawnClaude: () => assert.fail('must not start') }), /Usage/);
  }
});

test('a GitHub issue dump becomes a GH reference with its credentials masked', () => {
  const issue = { number: 123, title: 'Total is wrong', body: 'Shows 10, password: hunter2secret', comments: [{ author: { login: 'octo' }, body: 'Use ghp_abcdefghijklmnopqrstuvwxyz' }] };
  const prompt = promptFor({ githubIssue: JSON.stringify(issue) });
  assert.match(prompt, /^\/scenario-test:scenario-test GitHub issue GH-123: Total is wrong\n/);
  assert.match(prompt, /octo: Use \[masked\]/);
  assert.match(prompt, /masked: 2$/);
  assert.doesNotMatch(prompt, /hunter2secret|ghp_/);
  assert.match(promptFor({ githubIssue: 'Total is wrong\nShows 10', issueNumber: '#45' }), /GitHub issue GH-45: Total is wrong\nShows 10/);
  assert.match(promptFor({ githubIssue: '{"title":"No number","body":null}', issueNumber: '45' }), /GitHub issue GH-45: No number/);
});

test('GitHub issue comments retain their dates and the full comment list', () => {
  const comments = Array.from({ length: 7 }, (_, index) => ({ author: { login: `user${index + 1}` }, createdAt: `2026-01-0${index + 1}T00:00:00Z`, body: `Body ${index + 1}` }));
  const prompt = promptFor({ githubIssue: JSON.stringify({ number: 2, title: 'Total', body: 'Ticket body', comments }) });
  assert.match(prompt, /Comments \(7, oldest first\):/);
  assert.match(prompt, /Comment 7 \(2026-01-07\), user7: Body 7/);
  assert.match(prompt, /Comment 1 \(2026-01-01\), user1: Body 1/);
});

test('a GitHub issue from the REST API, where comments is a count, keeps its title and text', () => {
  const prompt = promptFor({ githubIssue: JSON.stringify({ number: 7, title: 'Total is wrong', body: 'Shows 10', comments: 3 }) });
  assert.match(prompt, /GitHub issue GH-7: Total is wrong\n\nShows 10\n/);
  assert.doesNotMatch(prompt, /Comments/);
});

test('a GitHub issue without a number or a text is refused', () => {
  assert.throws(() => promptFor({ githubIssue: 'Total is wrong' }), /--github-issue-number/);
  assert.throws(() => promptFor({ githubIssue: '{"number":"1; rm","title":"x"}' }), /--github-issue-number/);
  assert.throws(() => promptFor({ githubIssue: '  ', issueNumber: '1' }), /empty/);
  assert.throws(() => promptFor({ githubIssue: '{"number":1,"title":"","body":""}' }), /empty/);
});

test('a GH reference passes the brief, the spec check, the red run, the block and verify', async () => {
  const fx = await fixtureWithOneRed();
  try {
    const spec = 'tests/GH-123-total.spec.ts';
    renameSync(join(fx.dir, demo3), join(fx.dir, spec));
    writeFileSync(join(fx.dir, 'issue.json'), JSON.stringify({ number: 123, title: 'Total', body: 'Shows 10' }));
    const brief = { reference: 'GH-123', kind: 'bug', requirements: [{ id: 'R1', text: 'total', actual: '10' }] };
    await headlessSession(fx, [
      { script: 'evidence.mjs', args: ['requirements', '--spec', spec], input: JSON.stringify(brief) }, { script: 'probe.mjs' }, { script: 'run.mjs', args: ['--spec', spec] },
    ], { argv: ['--github-issue-file', 'issue.json', '--summary-file', 'out/summary.json'] });
    const summary = readSummary(fx);
    assert.deepEqual([summary.reference, summary.specFile, summary.verdict], ['GH-123', spec, 'red-first']);
    assert.match(summary.prBlock, /^Reference: GH-123$/m);
    const script = (name, args, env = fx.env) => spawnSync(process.execPath, [fileURLToPath(new URL(`./${name}`, import.meta.url)), ...args], { cwd: fx.dir, env, encoding: 'utf8' });
    assert.equal(script('check-spec.mjs', [spec, '--requirements', join(summary.evidenceDir, 'requirements.json')]).status, 0);
    const verified = script('verify.mjs', ['--spec', 'gh-123'], { ...fx.env, FIXTURE_FIXED: '1' });
    assert.equal(JSON.parse(verified.stdout).result, 'green');
  } finally {
    fx.cleanup();
  }
});
