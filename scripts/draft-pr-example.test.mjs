import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const workflow = readFileSync(fileURLToPath(new URL('../docs/examples/scenario-test-draft-pr.yml', import.meta.url)), 'utf8');
const [agentJob, draftJob] = workflow.split(/^ {2}draft-pr:$/m);
const specChecks = workflow.match(/^ {2}SPEC_CHECKS: \|\n((?: {4}.*\n|\n)+)/m)?.[1].replace(/^ {4}/gm, '') ?? '';
const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

// A bare "bash" on Windows can be the WSL one, which sees neither these paths nor this git.
const bash = process.platform === 'win32' ? resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../../bin/bash.exe') : 'bash';
const skip = spawnSync('jq', ['--version']).status === 0 ? false : 'jq is not installed';

function runBodies(job) {
  return [...job.matchAll(/^( *)(?:- )?run: (?:\|\n((?:\1 {2,}.*\n|\n)+)|(.*)\n)/gm)].map(([, , block, line]) => line ?? block.replace(/^ {10}/gm, ''));
}

function bodyOf(job, name) {
  const step = job.split(/^ {6}- /m).find((part) => part.startsWith(`name: ${name}\n`));
  assert.ok(step, `no step "${name}"`);
  return runBodies(step)[0];
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function write(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function runner() {
  const root = mkdtempSync(join(tmpdir(), 'draft pr example '));
  roots.push(root);
  const repo = join(root, 'repo');
  const temp = join(root, 'temp');
  const remote = join(root, 'remote.git');
  mkdirSync(temp);
  git(root, 'init', '--quiet', '--bare', '--initial-branch=main', remote);
  git(root, 'init', '--quiet', '--initial-branch=main', repo);
  git(repo, 'remote', 'add', 'origin', remote);
  write(join(repo, '.scenario-test', 'profile.json'), '{"testDir":"tests"}');
  write(join(repo, 'tests', 'app.ts'), 'export {};\n');
  git(repo, 'add', '.');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--quiet', '-m', 'start');
  git(repo, 'push', '--quiet', 'origin', 'main');
  write(join(root, 'bin', 'gh'), '#!/usr/bin/env bash\nprintf "%s\\n" "$@" > "$GH_CALL"\nwhile [ $# -gt 0 ]; do if [ "$1" = --body-file ]; then cp "$2" "$GH_BODY"; fi; shift; done\n[ -z "${GH_FAIL:-}" ] || exit 1\necho https://github.example/pull/1\n');
  chmodSync(join(root, 'bin', 'gh'), 0o755);
  const read = (path) => existsSync(path) ? readFileSync(path, 'utf8') : '';
  const env = {
    ...process.env, PATH: `${join(root, 'bin')}${delimiter}${process.env.PATH}`, RUNNER_TEMP: temp, GITHUB_STEP_SUMMARY: join(root, 'step-summary.md'),
    SPEC_CHECKS: specChecks, GITHUB_RUN_ID: '77', GITHUB_RUN_ATTEMPT: '1', GH_CALL: join(root, 'gh-call'), GH_BODY: join(root, 'gh-body'),
    BASE: 'main', RUN_URL: 'https://github.example/runs/77', DASHBOARD_URL: 'https://github.example/runs/77/artifacts/5',
  };
  return {
    repo, temp, remote, env,
    run: (body, extra = {}) => spawnSync(bash, ['-e', '-c', body], { cwd: repo, env: { ...env, ...extra }, encoding: 'utf8' }),
    branches: () => git(remote, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split(/\r?\n/).filter((name) => name !== 'main'),
    stepSummary: () => read(env.GITHUB_STEP_SUMMARY),
    ghCall: () => read(env.GH_CALL).split('\n'),
    prBody: () => read(env.GH_BODY),
  };
}

const proved = {
  ok: true, exitCode: 0, status: 'complete', verdict: 'red-first', specFile: 'tests/cart/PROJ-1-total.spec.ts', reference: 'PROJ-1',
  changedSpecs: ['tests/cart/PROJ-1-total.spec.ts'], prBlock: '### Test first evidence (scenario-test)\n- R1 proved red', testDataOnly: true,
  testCodeMatchesRed: true, openConfirmations: [], failure: null, next: 'Fix the bug, then verify it with the same spec.',
};
const unconfirmed = {
  ...proved, status: 'needs-person', verdict: 'partial', testCodeMatchesRed: false, changedSpecs: [...proved.changedSpecs, 'tests/debug.spec.ts'],
  openConfirmations: [{ requirement: 'R2', text: 'badge', test: 'R2 badge', project: 'chromium', step: 'expected: badge shows 3', assertion: { line: 4, text: "expect(badge).toBe('3')" }, message: 'Closes #1 @someone\r\n```\n# heading' }],
};

function openPr(summary, { spec = '// spec\n', env = {}, prepare = () => {} } = {}) {
  const box = runner();
  write(join(box.temp, 'handoff', 'summary.json'), JSON.stringify(summary));
  if (spec !== null) write(join(box.temp, 'handoff', 'spec'), spec);
  prepare(box);
  return { ...box, result: box.run(bodyOf(draftJob, 'Open the draft pull request'), env) };
}

test('the example keeps untrusted values out of shell text and write rights out of the agent job', () => {
  const bodies = [...runBodies(agentJob), ...runBodies(draftJob)];
  assert.equal(bodies.length, workflow.match(/\brun: /g).length);
  for (const body of bodies) assert.doesNotMatch(body, /\$\{\{/);
  assert.match(workflow, /^permissions: \{\}$/m);
  assert.doesNotMatch(agentJob, /: write|GH_TOKEN|GITHUB_TOKEN/);
  assert.equal(agentJob.match(/actions\/checkout@/g).length, agentJob.match(/persist-credentials: false/g).length);
  assert.doesNotMatch(draftJob, /\b(?:npm|npx|node) /);
});

test('the spec path rules are written once and both jobs load them', () => {
  assert.equal(workflow.match(/segment='/g).length, 1);
  for (const [job, step] of [[agentJob, 'Read the profile before the agent runs'], [agentJob, 'Collect the results'], [draftJob, 'Open the draft pull request']]) {
    assert.match(bodyOf(job, step), /^eval "\$SPEC_CHECKS"$/m, step);
  }
});

test('a proved red becomes a branch with only the spec and a draft pull request', { skip }, () => {
  const pr = openPr(proved, { prepare: ({ repo }) => writeFileSync(join(repo, 'stray.txt'), 'x') });
  assert.equal(pr.result.status, 0, pr.result.stderr);
  assert.deepEqual(pr.branches(), ['scenario-test/PROJ-1']);
  assert.equal(git(pr.remote, 'diff', '--name-only', 'main', 'scenario-test/PROJ-1'), proved.specFile);
  const call = pr.ghCall();
  assert.deepEqual(call.slice(0, 9), ['pr', 'create', '--draft', '--base', 'main', '--head', 'scenario-test/PROJ-1', '--title', 'Add scenario test for PROJ-1']);
  const body = pr.prBody();
  assert.match(body, /\*\*Verdict: red-first\*\*/);
  assert.match(body, /^ {4}- R1 proved red$/m);
  assert.match(body, /\(https:\/\/github\.example\/runs\/77\)/);
  assert.match(body, /\(https:\/\/github\.example\/runs\/77\/artifacts\/5\)/);
  assert.doesNotMatch(body, /For the reviewer|Warning|also changed/);
  assert.match(pr.stepSummary(), /https:\/\/github\.example\/pull\/1/);
});

test('assumptions and questions appear before the verdict and in the no pull request summary', { skip }, () => {
  const summary = { ...proved, assumptions: ['@someone <img src=x>'], questions: ['Should tax be included?'] };
  const pr = openPr(summary);
  const body = pr.prBody();
  const opening = 'An agent wrote this spec from the text of a ticket. Read the spec before you run it.';
  assert.ok(body.indexOf(opening) < body.indexOf('### Assumptions'));
  assert.ok(body.indexOf(opening) < body.indexOf('### Questions for a person'));
  assert.ok(body.indexOf('### Assumptions') < body.indexOf('**Verdict:'));
  assert.ok(body.indexOf('### Questions for a person') < body.indexOf('**Verdict:'));
  assert.match(body, /^ {4}@someone <img src=x>$/m);
  assert.match(body, /^ {4}Should tax be included\?$/m);
  assert.doesNotMatch(body, /^@someone <img src=x>$/m);
  const noPr = openPr({ ...summary, specFile: null, status: 'needs-person', verdict: 'inconclusive' }, { spec: null });
  assert.equal(noPr.result.status, 0, noPr.result.stderr);
  const stepSummary = noPr.stepSummary();
  assert.ok(stepSummary.indexOf('### Assumptions') >= 0 && stepSummary.indexOf('### Questions for a person') >= 0);
  assert.match(stepSummary, /^ {4}@someone <img src=x>$/m);
  assert.match(stepSummary, /^ {4}Should tax be included\?$/m);
  assert.doesNotMatch(stepSummary, /^@someone <img src=x>$/m);
});

test('older summaries without assumptions and questions still open a draft', { skip }, () => {
  const pr = openPr(proved);
  assert.equal(pr.result.status, 0, pr.result.stderr);
  const body = pr.prBody();
  assert.match(body, /\*\*Verdict: red-first\*\*/);
  assert.doesNotMatch(body, /### Assumptions|### Questions for a person/);
  const empty = openPr({ ...proved, assumptions: [], questions: [] });
  assert.equal(empty.result.status, 0, empty.result.stderr);
  assert.doesNotMatch(empty.prBody(), /### Assumptions|### Questions for a person/);
  const noPr = openPr({ ...proved, specFile: null, status: 'needs-person', verdict: 'inconclusive' }, { spec: null });
  assert.equal(noPr.result.status, 0, noPr.result.stderr);
  assert.doesNotMatch(noPr.stepSummary(), /### Assumptions|### Questions for a person/);
});

test('unconfirmed failures get a reviewer section that keeps artifact text inert', { skip }, () => {
  const pr = openPr(unconfirmed, { env: { DASHBOARD_URL: 'https://evil.example/x' } });
  assert.equal(pr.result.status, 0, pr.result.stderr);
  const body = pr.prBody();
  assert.match(body, /### For the reviewer/);
  assert.match(body, /^ {4}R2: badge$/m);
  assert.match(body, /^ {6}assertion: expect\(badge\)\.toBe\('3'\)$/m);
  assert.match(body, /^ {6}message: Closes #1 @someone/m);
  assert.match(body, /^ {4}```$/m);
  assert.match(body, /^ {4}# heading$/m);
  assert.match(body, /\*\*Warning:\*\* the test code changed/);
  assert.match(body, /^ {4}tests\/debug\.spec\.ts$/m);
  assert.match(body, /No dashboard/);
});

test('no list stands before an indented block, because Markdown would then read the block as live text', { skip }, () => {
  for (const text of [openPr(unconfirmed).prBody(), openPr({ ...proved, verdict: 'inconclusive' }).stepSummary()]) {
    assert.match(text, /^ {4}\S/m);
    assert.doesNotMatch(text, /^[-*+] .*\n(?:\s*\n)* {4}/m);
  }
});

test('an inconclusive run and a run without a spec open no pull request and say why', { skip }, () => {
  const none = { ...proved, specFile: null, prBlock: null, reference: null };
  for (const summary of [{ ...proved, verdict: 'inconclusive', status: 'blocked', failure: { message: 'login failed' } }, { ...none, verdict: 'inconclusive' }, none]) {
    const pr = openPr(summary, { spec: null });
    assert.equal(pr.result.status, 0, pr.result.stderr);
    assert.deepEqual(pr.branches(), []);
    assert.equal(pr.prBody(), '');
    assert.match(pr.stepSummary(), /## No pull request/);
    assert.match(pr.stepSummary(), summary.failure ? /login failed/ : /Next: Fix the bug/);
  }
});

test('a blocked or crashed run opens no pull request, even with a verdict left from earlier evidence', { skip }, () => {
  for (const status of ['blocked', 'error']) {
    const pr = openPr({ ...proved, status });
    assert.equal(pr.result.status, 0, pr.result.stderr);
    assert.deepEqual(pr.branches(), [], status);
    assert.match(pr.stepSummary(), /## No pull request/);
  }
});

test('a spec path that is not a spec inside the test directory is refused', { skip }, () => {
  for (const specFile of ['../evil.spec.ts', 'tests/../../evil.spec.ts', 'tests/../.github/workflows/x.spec.ts', '/etc/evil.spec.ts', 'C:/evil.spec.ts', '.github/workflows/ci.yml', 'tests/ci.yml', 'other/a.spec.ts', 'tests/$(touch pwned).spec.ts', '--force.spec.ts', 'tests/a.spec.ts\ntests/b.spec.ts', 'tests2/a.spec.ts']) {
    const pr = openPr({ ...proved, specFile });
    assert.equal(pr.result.status, 1, specFile);
    assert.deepEqual(pr.branches(), [], specFile);
    assert.equal(git(pr.repo, 'status', '--porcelain'), '', specFile);
    assert.match(pr.stepSummary(), /was refused/);
  }
});

test('a profile whose test directory is the repository root accepts a spec anywhere but in a hidden or outside path', { skip }, () => {
  for (const testDir of ['.', './']) {
    const prepare = ({ repo }) => write(join(repo, '.scenario-test', 'profile.json'), JSON.stringify({ testDir }));
    for (const specFile of ['cart.spec.ts', 'e2e/cart.spec.ts']) {
      const pr = openPr({ ...proved, specFile }, { prepare });
      assert.equal(pr.result.status, 0, `${testDir} ${specFile}: ${pr.stepSummary()}`);
      assert.equal(git(pr.remote, 'diff', '--name-only', 'main', 'scenario-test/PROJ-1'), specFile);
    }
    for (const specFile of ['../evil.spec.ts', '/etc/evil.spec.ts', '.github/workflows/x.spec.ts', 'e2e/../../evil.spec.ts', 'ci.yml']) {
      const pr = openPr({ ...proved, specFile }, { prepare });
      assert.equal(pr.result.status, 1, `${testDir} ${specFile}`);
      assert.deepEqual(pr.branches(), [], `${testDir} ${specFile}`);
    }
  }
});

test('a spec whose directory in the checkout is a link is refused, so the copy cannot land outside the checkout', { skip }, () => {
  for (const link of ['tests/cart', 'tests']) {
    let outside;
    const prepare = ({ repo }) => {
      outside = mkdtempSync(join(tmpdir(), 'draft pr outside '));
      roots.push(outside);
      rmSync(join(repo, link), { recursive: true, force: true });
      mkdirSync(dirname(join(repo, link)), { recursive: true });
      symlinkSync(outside, join(repo, link), 'junction');
    };
    const pr = openPr(proved, { prepare });
    assert.equal(pr.result.status, 1, link);
    assert.deepEqual(readdirSync(outside), [], link);
    assert.deepEqual(pr.branches(), [], link);
    assert.match(pr.stepSummary(), /was refused/, link);
  }
});

test('a spec file that was not handed over is refused', { skip }, () => {
  const pr = openPr(proved, { spec: null });
  assert.equal(pr.result.status, 1);
  assert.deepEqual(pr.branches(), []);
});

test('an existing branch is never overwritten, and a hostile reference stays a plain branch name', { skip }, () => {
  const again = openPr(proved, { prepare: ({ repo }) => git(repo, 'push', '--quiet', 'origin', 'main:refs/heads/scenario-test/PROJ-1') });
  assert.equal(again.result.status, 0, again.result.stderr);
  assert.deepEqual(again.branches(), ['scenario-test/PROJ-1', 'scenario-test/PROJ-1-77-1']);
  const hostile = openPr({ ...proved, reference: '../$(touch x); --delete\nmain' });
  assert.deepEqual(hostile.branches(), ['scenario-test/touch-x-delete']);
  assert.deepEqual(openPr({ ...proved, reference: null }).branches(), ['scenario-test/PROJ-1-total']);
  const long = `_${'b'.repeat(59)}_x`;
  assert.deepEqual(openPr({ ...proved, reference: '--', specFile: `tests/${long}.spec.ts` }).branches(), [`scenario-test/${'b'.repeat(59)}`]);
  assert.deepEqual(openPr({ ...proved, reference: '--', specFile: 'tests/_.spec.ts' }).branches(), ['scenario-test/run-77']);
});

test('a spec that is already there opens nothing, and a refused pull request fails the job with the reason', { skip }, () => {
  const same = openPr(proved, { prepare: ({ repo }) => {
    write(join(repo, proved.specFile), '// spec\n');
    git(repo, 'add', '.');
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--quiet', '-m', 'spec');
  } });
  assert.equal(same.result.status, 0, same.result.stderr);
  assert.deepEqual(same.branches(), []);
  const refused = openPr(proved, { env: { GH_FAIL: '1' } });
  assert.equal(refused.result.status, 1);
  assert.match(refused.stepSummary(), /allows GitHub Actions to create pull requests/);
});

const testDataProfile = { testDir: 'tests', environments: { dev: { testDataOnly: true } } };

function agentRun(summary, env = {}, event = {}, profile = testDataProfile) {
  const box = runner();
  const scripts = join(box.temp, 'scenario-test-plugin', 'scripts');
  write(join(box.temp, 'event.json'), JSON.stringify(event));
  write(join(scripts, 'headless.mjs'), `import { writeFileSync } from 'node:fs';
const argv = process.argv.slice(2);
writeFileSync('../argv.json', JSON.stringify(argv));
writeFileSync(argv[argv.indexOf('--summary-file') + 1], ${JSON.stringify(JSON.stringify(summary))});
process.exit(3);`);
  for (const name of ['evidence.mjs', 'single-file.mjs']) write(join(scripts, name), `import { writeFileSync } from 'node:fs'; writeFileSync(process.argv[process.argv.indexOf('--out') + 1], 'x');`);
  write(join(box.repo, proved.specFile), '// new spec\n');
  write(join(box.repo, '..', 'outside.spec.ts'), 'secret\n');
  write(join(box.repo, '.env.e2e'), 'E2E_USER_PASSWORD=secret\n');
  write(join(box.repo, 'other', 'a.spec.ts'), 'secret\n');
  symlinkSync(join(box.repo, 'other'), join(box.repo, 'tests', 'linked'), 'junction');
  if (profile) write(join(box.repo, '.scenario-test', 'profile.json'), JSON.stringify(profile));
  const output = join(box.temp, 'github-output');
  write(output, '');
  const read = box.run(bodyOf(agentJob, 'Read the profile before the agent runs'), { GITHUB_OUTPUT: output });
  assert.equal(read.status, 0, read.stderr);
  const outputOf = (key) => readFileSync(output, 'utf8').match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1] ?? '';
  for (const name of ['Run the scenario', 'Collect the results']) {
    const result = box.run(bodyOf(agentJob, name), { GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_EVENT_PATH: join(box.temp, 'event.json'), TEST_DATA_ONLY: outputOf('test-data-only'), TEST_DIR: outputOf('test-dir'), ...env });
    assert.equal(result.status, 0, result.stderr);
  }
  return { ...box, argv: JSON.parse(readFileSync(join(box.repo, '..', 'argv.json'), 'utf8')), made: (name) => existsSync(join(box.temp, name)) };
}

test('the agent job passes the source as one argument and hands over the spec, and the dashboard only for test data', { skip }, () => {
  const source = 'Total is "wrong"; $(touch pwned) `id`';
  const run = agentRun({ ...proved, dashboardDir: 'somewhere' }, { SOURCE: source });
  assert.equal(run.argv[0], source);
  assert.equal(readFileSync(join(run.temp, 'handoff', 'spec'), 'utf8'), '// new spec\n');
  assert.deepEqual(['handoff/summary.json', 'dashboard.html', 'evidence'].map(run.made), [true, true, true]);
  const real = agentRun({ ...proved, dashboardDir: 'somewhere', testDataOnly: false }, { SOURCE: source });
  assert.equal(real.made('dashboard.html'), false);
});

test('the dashboard leaves the runner only when the profile read before the agent ran says every environment holds test data', { skip }, () => {
  const lying = { ...proved, dashboardDir: 'somewhere', testDataOnly: true };
  for (const profile of [{ testDir: 'tests', environments: { dev: { testDataOnly: true }, prod: { testDataOnly: false } } }, { testDir: 'tests', environments: {} }, { testDir: 'tests' }]) {
    assert.equal(agentRun(lying, {}, {}, profile).made('dashboard.html'), false, JSON.stringify(profile));
  }
});

test('the agent job hands over no file whose path leaves the checkout', { skip }, () => {
  const outside = join(tmpdir(), `outside-${process.pid}.spec.ts`);
  writeFileSync(outside, 'secret\n');
  try {
    for (const specFile of [outside, '../outside.spec.ts', 'tests/../../outside.spec.ts']) {
      const run = agentRun({ ...proved, specFile });
      assert.equal(run.made('handoff/spec'), false, specFile);
      assert.equal(run.made('evidence'), false, specFile);
    }
  } finally {
    rmSync(outside, { force: true });
  }
});

test('the agent job hands over no repository file outside the test directory or behind a link', { skip }, () => {
  for (const specFile of ['.env.e2e', 'package.json', '.scenario-test/profile.json', 'other/a.spec.ts', 'tests/linked/a.spec.ts', 'tests/../.env.e2e']) {
    const run = agentRun({ ...proved, specFile });
    assert.equal(run.made('handoff/spec'), false, specFile);
    assert.equal(run.made('evidence'), false, specFile);
  }
  for (const testDir of ['.', './']) {
    const run = agentRun(proved, {}, {}, { ...testDataProfile, testDir });
    assert.equal(run.made('handoff/spec'), true, testDir);
  }
});

test('a labelled issue reaches the agent as a file with its number, title and text', { skip }, () => {
  const issue = { number: 12, title: 'Total', body: 'Shows $(id)', user: { login: 'someone' } };
  const run = agentRun({ ...proved, specFile: null }, { GITHUB_EVENT_NAME: 'issues', SOURCE: '' }, { issue });
  assert.equal(run.argv[0], '--github-issue-file');
  assert.deepEqual(JSON.parse(readFileSync(join(run.temp, 'issue.json'), 'utf8')), { number: 12, title: 'Total', body: 'Shows $(id)' });
  assert.equal(run.made('handoff/spec'), false);
});
