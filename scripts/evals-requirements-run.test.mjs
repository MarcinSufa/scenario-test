import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { instructionFileAbove, runEval } from '../evals/requirements/run.mjs';

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ticketsDir = join(pluginRoot, 'evals', 'requirements', 'tickets');
const ticketOf = (name) => JSON.parse(readFileSync(join(ticketsDir, `${name}.json`), 'utf8'));
const allTickets = readdirSync(ticketsDir).map((file) => file.slice(0, -5)).sort();

const init = (over = {}) => ({
  type: 'system',
  subtype: 'init',
  tools: ['Read', 'Grep', 'Glob'],
  model: 'claude-opus-5-5',
  agents: ['Explore', 'scenario-test:requirements-challenger'],
  plugins: [{ name: 'scenario-test', path: pluginRoot, source: 'scenario-test@inline' }],
  ...over,
});
const result = (text, over = {}) => ({ type: 'result', subtype: 'success', is_error: false, result: text, total_cost_usd: 0.25, num_turns: 4, ...over });
const answer = (findings) => ({ lines: [init(), result(JSON.stringify({ findings }))] });

function fakeClaude(reply) {
  const calls = [];
  const spawnClaude = (args, { cwd, env }) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    const call = { args, cwd, env, prompt: '', stdout: '', tracked: execFileSync('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd, env, encoding: 'utf8' }).split('\n').filter(Boolean) };
    if (calls.length) call.previousClosed = Boolean(calls.at(-1).closed);
    calls.push(call);
    let closing = false;
    const close = (code, signal = null) => {
      if (closing) return;
      closing = true;
      child.stdout.end();
      child.stderr.end();
      setImmediate(() => { call.closed = true; child.emit('close', code, signal); });
    };
    child.kill = () => { call.killed = true; setTimeout(() => close(null, 'SIGTERM'), 200); return true; };
    child.stdin = new Writable({
      write(chunk, _encoding, done) { call.prompt += chunk; done(); },
      final(done) {
        done();
        const { lines = [], stderr = '', code = 0, signal = null, hang = false, error } = reply(call, calls.length);
        if (error) return void setImmediate(() => child.emit('error', new Error(error)));
        if (lines.length) call.stdout = `${lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')}\n`;
        child.stdout.write(call.stdout);
        if (hang) return;
        child.stderr.write(stderr);
        close(code, signal);
      },
    });
    return child;
  };
  return { calls, spawnClaude };
}

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'requirements-run-test-'));
  const tmpRoot = join(dir, 'tmp');
  mkdirSync(tmpRoot);
  return { dir, tmpRoot, out: join(dir, 'out'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

async function run(box, argv, spawnClaude, extra = {}) {
  const lines = [];
  const exitCode = await runEval({ argv, spawnClaude, tmpRoot: box.tmpRoot, exists: () => false, log: (line) => lines.push(line), ...extra });
  return { exitCode, output: lines.join('\n') };
}

const paid = (box, ...argv) => ['--paid', '--out', box.out, ...argv];
const resultsOf = (box) => readFileSync(join(box.out, 'results.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));

test('without --paid the plan is printed, nothing is started and nothing is written', async () => {
  const box = sandbox();
  const { calls, spawnClaude } = fakeClaude(() => answer([]));
  try {
    const { exitCode, output } = await run(box, ['--tickets', 'clean-control,vague-oracle', '--repeats', '2', '--budget-usd', '1.5', '--out', box.out], spawnClaude);
    assert.equal(exitCode, 0);
    assert.equal(calls.length, 0);
    assert.equal(existsSync(box.out), false);
    assert.deepEqual(readdirSync(box.tmpRoot), []);
    assert.match(output, /clean-control, vague-oracle/);
    assert.match(output, /2 repeats/);
    assert.match(output, /4 runs to do/);
    assert.match(output, /claude-opus-5-5/);
    assert.match(output, /\$6\.00/);
    assert.match(output, /Nothing was started/);
  } finally {
    box.cleanup();
  }
});

test('bad options are refused before anything starts', async () => {
  const box = sandbox();
  const { calls, spawnClaude } = fakeClaude(() => answer([]));
  try {
    for (const [argv, message] of [
      [['--nope'], /--nope/],
      [['--tickets', 'no-such-ticket'], /no-such-ticket/],
      [['--repeats', '0'], /repeats/],
      [['--repeats', '1.5'], /repeats/],
      [['--repeats', 'abc'], /repeats/],
      [['--budget-usd', '0'], /budget/],
      [['--budget-usd', '-1'], /budget/],
      [['--budget-usd', 'x'], /budget/],
      [['--paid'], /--out/],
      [['stray'], /stray/],
    ]) {
      await assert.rejects(run(box, argv, spawnClaude), message, argv.join(' '));
    }
    assert.equal(calls.length, 0);
    assert.equal(existsSync(box.out), false);
  } finally {
    box.cleanup();
  }
});

test('claude runs as the agent with the exact options, the prompt on stdin, in a fresh repository holding the ticket files', async () => {
  const box = sandbox();
  const { calls, spawnClaude } = fakeClaude(() => answer([]));
  try {
    const { exitCode } = await run(box, paid(box, '--tickets', 'clean-control,vague-oracle', '--repeats', '1'), spawnClaude);
    assert.equal(exitCode, 0);
    assert.deepEqual(calls[0].args, [
      '-p', '--plugin-dir', pluginRoot,
      '--agent', 'scenario-test:requirements-challenger',
      '--model', 'claude-opus-5-5',
      '--setting-sources', 'project,local',
      '--strict-mcp-config', '--no-session-persistence',
      '--max-budget-usd', '1',
      '--output-format', 'stream-json', '--verbose',
    ]);
    assert.equal(dirname(calls[0].cwd), box.tmpRoot);
    assert.notEqual(calls[0].cwd, calls[1].cwd);
    assert.deepEqual(calls[0].tracked, ['tests/wishlist.spec.ts']);
    assert.deepEqual(calls[1].tracked, []);
    assert.deepEqual(readdirSync(box.tmpRoot), []);
  } finally {
    box.cleanup();
  }
});

test('a custom model and budget reach the claude options', async () => {
  const box = sandbox();
  const { calls, spawnClaude } = fakeClaude(() => ({ lines: [init({ model: 'claude-sonnet-5' }), result('{"findings": []}')] }));
  try {
    const { exitCode } = await run(box, paid(box, '--tickets', 'vague-oracle', '--repeats', '1', '--model', 'claude-sonnet-5', '--budget-usd', '2.5'), spawnClaude);
    assert.equal(exitCode, 0);
    assert.equal(calls[0].args[calls[0].args.indexOf('--model') + 1], 'claude-sonnet-5');
    assert.equal(calls[0].args[calls[0].args.indexOf('--max-budget-usd') + 1], '2.5');
  } finally {
    box.cleanup();
  }
});

test('inherited GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE and SCENARIO_TEST_RUN_DIR reach neither git, check-disputes nor claude', async () => {
  const box = sandbox();
  const other = join(box.dir, 'other');
  mkdirSync(other);
  execFileSync('git', ['init', '-q'], { cwd: other });
  const { calls, spawnClaude } = fakeClaude(() => answer(ticketOf('opposite-of-existing-test').referenceFindings));
  const redirect = { GIT_DIR: join(other, '.git'), GIT_WORK_TREE: other, GIT_INDEX_FILE: join(other, '.git', 'index'), SCENARIO_TEST_RUN_DIR: join(box.dir, 'run') };
  const saved = { ...process.env };
  Object.assign(process.env, redirect);
  try {
    const { exitCode } = await run(box, paid(box, '--tickets', 'opposite-of-existing-test', '--repeats', '1'), spawnClaude);
    for (const name of Object.keys(redirect)) assert.equal(calls[0].env[name], undefined, name);
    assert.deepEqual(calls[0].tracked, ['tests/cart.spec.ts']);
    assert.equal(exitCode, 0);
    assert.deepEqual(resultsOf(box)[0].score, { missed: [], invented: [], extra: [], dropped: 0 });
    assert.throws(() => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: other, env: saved, stdio: 'pipe' }));
    assert.equal(existsSync(join(box.dir, 'run')), false);
  } finally {
    for (const name of Object.keys(redirect)) delete process.env[name];
    Object.assign(process.env, saved);
    box.cleanup();
  }
});

test('the repository is committed even when git has no identity configured', async () => {
  const box = sandbox();
  const { calls, spawnClaude } = fakeClaude(() => answer([]));
  const home = join(box.dir, 'home');
  mkdirSync(home);
  const saved = { ...process.env };
  Object.assign(process.env, { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, GIT_CONFIG_GLOBAL: join(home, 'none'), GIT_CONFIG_NOSYSTEM: '1' });
  for (const name of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']) delete process.env[name];
  try {
    const { exitCode } = await run(box, paid(box, '--tickets', 'opposite-of-existing-test', '--repeats', '1'), spawnClaude);
    assert.equal(exitCode, 0);
    assert.deepEqual(calls[0].tracked, ['tests/cart.spec.ts']);
    assert.equal(resultsOf(box)[0].status, 'ok');
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
    box.cleanup();
  }
});

test('the prompt holds the sections, the requirements and testDir, and nothing of the expected result, the file name or the folder', async () => {
  const box = sandbox();
  const { calls, spawnClaude } = fakeClaude(() => answer([]));
  try {
    await run(box, paid(box, '--repeats', '1'), spawnClaude);
    assert.equal(calls.length, allTickets.length);
    for (const [index, name] of allTickets.entries()) {
      const { prompt, cwd } = calls[index];
      const ticket = ticketOf(name);
      for (const { label, text } of ticket.ticket) assert.ok(prompt.includes(`${label}:\n${text}`), `${name} ${label}`);
      for (const { id, text } of ticket.requirements) assert.ok(prompt.includes(`\n${id}: ${text}`), `${name} ${id}`);
      assert.match(prompt, /\ntestDir: tests$/);
      for (const leak of ['expected', 'referenceFindings', name, cwd, box.tmpRoot]) assert.ok(!prompt.includes(leak), `${name} leaks ${leak}`);
    }
    assert.equal(calls[allTickets.indexOf('vague-oracle')].prompt, [
      'Summary:\nBetter product search',
      `Description:\n${ticketOf('vague-oracle').ticket[1].text}`,
      'Requirements:\nR1: Search results appear fast.\nR2: The search results page looks cleaner than today.\nR3: Searching for hammer lists only products whose name contains hammer.',
      'testDir: tests',
    ].join('\n\n'));
  } finally {
    box.cleanup();
  }
});

test('the reference findings score perfect on every ticket', async () => {
  const box = sandbox();
  const { spawnClaude } = fakeClaude((call, index) => answer(ticketOf(allTickets[index - 1]).referenceFindings));
  try {
    const { exitCode } = await run(box, paid(box, '--repeats', '1'), spawnClaude);
    assert.equal(exitCode, 0);
    for (const line of resultsOf(box)) {
      assert.equal(line.status, 'ok', line.ticket);
      assert.deepEqual(line.disputed.slice().sort(), ticketOf(line.ticket).expected.disputed.slice().sort(), line.ticket);
      assert.deepEqual(line.score, { missed: [], invented: [], extra: [], dropped: 0 }, line.ticket);
    }
  } finally {
    box.cleanup();
  }
});

const wishlistFinding = { requirement: 'R1', kind: 'unmeasurable', question: 'A: red or B: another colour?', evidence: [{ source: 'ticket', quote: 'the heart turns filled' }] };
const shippingLineFinding = { requirement: 'R3', kind: 'unmeasurable', question: 'A: a line or B: no line?', evidence: [{ source: 'ticket', quote: 'shows the fee or the word Free' }] };

test('missed, invented, extra and dropped answers are scored by requirement id', async () => {
  const box = sandbox();
  const findings = {
    'vague-oracle': [ticketOf('vague-oracle').referenceFindings[0]],
    'clean-control': [wishlistFinding, wishlistFinding],
    'clash-between-requirements': [...ticketOf('clash-between-requirements').referenceFindings, shippingLineFinding],
    'unresolved-contradiction': [{ ...ticketOf('unresolved-contradiction').referenceFindings[0], evidence: [{ source: 'ticket', quote: 'this sentence is not in the ticket' }, { source: 'ticket', quote: 'the voucher field is hidden for guests' }] }],
  };
  const order = Object.keys(findings);
  const { spawnClaude } = fakeClaude((call, index) => answer(findings[order[index - 1]]));
  try {
    const { exitCode } = await run(box, paid(box, '--tickets', order.join(','), '--repeats', '1'), spawnClaude);
    assert.equal(exitCode, 0);
    const byTicket = Object.fromEntries(resultsOf(box).map((line) => [line.ticket, line]));
    assert.deepEqual(byTicket['vague-oracle'].score, { missed: ['R2'], invented: [], extra: [], dropped: 0 });
    assert.deepEqual(byTicket['clean-control'].disputed, ['R1']);
    assert.deepEqual(byTicket['clean-control'].score, { missed: [], invented: ['R1'], extra: [], dropped: 0 });
    assert.deepEqual(byTicket['clash-between-requirements'].score, { missed: [], invented: [], extra: ['R3'], dropped: 0 });
    assert.deepEqual(byTicket['unresolved-contradiction'].score, { missed: ['R1'], invented: [], extra: [], dropped: 1 });
    assert.deepEqual(byTicket['unresolved-contradiction'].droppedReasons, ['quote not found in ticket']);
  } finally {
    box.cleanup();
  }
});

test('one surrounding json fence is tolerated and counted', async () => {
  const box = sandbox();
  const fenced = `\`\`\`json\n${JSON.stringify({ findings: ticketOf('vague-oracle').referenceFindings })}\n\`\`\``;
  const { spawnClaude } = fakeClaude(() => ({ lines: [init(), result(fenced)] }));
  try {
    const { exitCode, output } = await run(box, paid(box, '--tickets', 'vague-oracle', '--repeats', '1'), spawnClaude);
    assert.equal(exitCode, 0);
    const [line] = resultsOf(box);
    assert.equal(line.status, 'ok');
    assert.equal(line.fenced, true);
    assert.deepEqual(line.score.missed, []);
    assert.match(output, /Fenced answers: 1/);
  } finally {
    box.cleanup();
  }
});

test('an answer that is not JSON or that check-disputes refuses is invalid, counted apart and never as missed', async () => {
  const box = sandbox();
  const replies = [
    { lines: [init(), result('I found two disputes.')] },
    answer([{ requirement: 'R1', kind: 'vague', question: 'A or B?', evidence: [{ source: 'ticket', quote: 'Product search should feel fast' }] }]),
    { lines: [init(), result('```\n{"findings": []}\n```')] },
  ];
  const { spawnClaude } = fakeClaude((call, index) => replies[index - 1]);
  try {
    const { exitCode, output } = await run(box, paid(box, '--tickets', 'vague-oracle', '--repeats', '3'), spawnClaude);
    assert.equal(exitCode, 0);
    const lines = resultsOf(box);
    assert.deepEqual(lines.map(({ status }) => status), ['invalid', 'invalid', 'invalid']);
    assert.match(lines[0].reason, /not JSON/);
    assert.match(lines[1].reason, /kind must be/);
    assert.ok(lines.every(({ score }) => score === null));
    assert.match(output, /\| vague-oracle \| 0 \| 0 of 0 \| 0 \| 0 \| 0 \| 3 \|/);
  } finally {
    box.cleanup();
  }
});

test('every failed reason is recorded and not scored', async () => {
  const box = sandbox();
  const ok = answer([]);
  const cases = [
    [{ code: 1, stderr: "--agent 'scenario-test:requirements-challenger' not found. Available agents: claude\n" }, /no result line, exit 1: --agent 'scenario-test:requirements-challenger' not found/],
    [{ lines: [init(), result('API Error: Connection refused', { is_error: true, total_cost_usd: 0 })] }, /error result: success, is_error: API Error: Connection refused/, 0],
    [{ lines: [init(), result('', { subtype: 'error_max_budget_usd', total_cost_usd: 1.01 })] }, /error result: error_max_budget_usd/, 1.01],
    [{ lines: [init({ plugins: [{ name: 'scenario-test', path: join(pluginRoot, '..', 'other-checkout') }] }), ok.lines[1]] }, /plugin scenario-test from this checkout/, 0.25],
    [{ lines: [init({ tools: ['Read', 'Grep', 'Glob', 'Bash'] }), ok.lines[1]] }, /init tools are Bash, Glob, Grep, Read/, 0.25],
    [{ lines: [init({ tools: ['Read', 'Grep'] }), ok.lines[1]] }, /init tools are Grep, Read/, 0.25],
    [{ lines: [init({ model: 'claude-sonnet-5' }), ok.lines[1]] }, /model is claude-sonnet-5, asked claude-opus-5-5/, 0.25],
    [{ lines: [ok.lines[1]] }, /no init event/, 0.25],
    [{ lines: ok.lines, code: 1 }, /^exit 1$/, 0.25],
    [{ lines: ok.lines, code: null, signal: 'SIGKILL' }, /^exit by signal SIGKILL$/, 0.25],
    [{ lines: [init(), { type: 'user', message: { content: [{ type: 'tool_result', content: '"referenceFindings": []' }] } }, ok.lines[1]] }, /read the expected answers/, 0.25],
    [{ hang: true }, /timeout after 0\.05 s/],
    [{ lines: ok.lines, hang: true }, /timeout after 0\.05 s/, 0.25],
    [{ error: 'spawn claude ENOENT' }, /claude could not start: spawn claude ENOENT/],
  ];
  try {
    for (const [reply, reason, cost = null] of cases) {
      rmSync(box.out, { recursive: true, force: true });
      const { calls, spawnClaude } = fakeClaude(() => reply);
      const { exitCode } = await run(box, paid(box, '--tickets', 'vague-oracle', '--repeats', '1'), spawnClaude, { timeoutMs: 50 });
      assert.equal(exitCode, 1, String(reason));
      const [line] = resultsOf(box);
      assert.equal(line.status, 'failed', String(reason));
      assert.match(line.reason, reason);
      assert.equal(line.score, null);
      assert.equal(line.costUsd, cost, String(reason));
      if (reply.hang) assert.equal(calls[0].killed && calls[0].closed, true, 'the runner waits for the killed child to close');
      assert.deepEqual(readdirSync(box.tmpRoot), [], String(reason));
    }
  } finally {
    box.cleanup();
  }
});

test('the raw stream is kept byte for byte per run and every line carries model, hashes, cost, turns and duration', async () => {
  const box = sandbox();
  const { calls, spawnClaude } = fakeClaude(() => ({ lines: [init(), 'not json at all \u00e9', result('{"findings": []}')] }));
  try {
    await run(box, paid(box, '--tickets', 'clean-control', '--repeats', '1'), spawnClaude);
    const [line] = resultsOf(box);
    const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
    assert.equal(line.ticket, 'clean-control');
    assert.equal(line.repeat, 1);
    assert.equal(line.model, 'claude-opus-5-5');
    assert.equal(line.agentSha256, sha(join(pluginRoot, 'agents', 'requirements-challenger.md')));
    assert.equal(line.ticketSha256, sha(join(ticketsDir, 'clean-control.json')));
    assert.equal(line.costUsd, 0.25);
    assert.equal(line.turns, 4);
    assert.ok(Number.isInteger(line.durationMs));
    assert.equal(readFileSync(join(box.out, 'clean-control-1.jsonl'), 'utf8'), calls[0].stdout);
  } finally {
    box.cleanup();
  }
});

test('an unwritable results.jsonl refuses the batch before any session starts', async () => {
  const box = sandbox();
  const { calls, spawnClaude } = fakeClaude(() => answer([]));
  try {
    mkdirSync(join(box.out, 'results.jsonl'), { recursive: true });
    await assert.rejects(run(box, paid(box, '--tickets', 'vague-oracle', '--repeats', '1'), spawnClaude), /results\.jsonl/);
    rmSync(join(box.out, 'results.jsonl'), { recursive: true });
    writeFileSync(join(box.out, 'results.jsonl'), '');
    chmodSync(join(box.out, 'results.jsonl'), 0o444);
    await assert.rejects(run(box, paid(box, '--tickets', 'vague-oracle', '--repeats', '1'), spawnClaude), /results\.jsonl cannot be written/);
    chmodSync(join(box.out, 'results.jsonl'), 0o644);
    assert.equal(calls.length, 0);
  } finally {
    box.cleanup();
  }
});

test('a raw stream that cannot be written is logged and leaves status, score and cost alone', async () => {
  const box = sandbox();
  const { spawnClaude } = fakeClaude(() => answer(ticketOf('vague-oracle').referenceFindings));
  try {
    mkdirSync(join(box.out, 'vague-oracle-1.jsonl'), { recursive: true });
    const { exitCode, output } = await run(box, paid(box, '--tickets', 'vague-oracle', '--repeats', '1'), spawnClaude);
    assert.equal(exitCode, 0);
    const [line] = resultsOf(box);
    assert.equal(line.status, 'ok');
    assert.equal(line.reason, null);
    assert.deepEqual(line.score, { missed: [], invented: [], extra: [], dropped: 0 });
    assert.equal(line.costUsd, 0.25);
    assert.match(output, /raw stream .*vague-oracle-1\.jsonl/);
  } finally {
    box.cleanup();
  }
});

test('the same command again repeats only failed runs, and the newest line of a run wins', async () => {
  const box = sandbox();
  const argv = paid(box, '--tickets', 'vague-oracle', '--repeats', '3');
  const first = [answer([]), { lines: [init(), result('x', { is_error: true })] }, { lines: [init(), result('not json')] }];
  try {
    const one = fakeClaude((call, index) => first[index - 1]);
    assert.equal((await run(box, argv, one.spawnClaude)).exitCode, 1);
    const two = fakeClaude(() => answer(ticketOf('vague-oracle').referenceFindings));
    const { exitCode, output } = await run(box, argv, two.spawnClaude);
    assert.equal(two.calls.length, 1);
    assert.equal(exitCode, 0);
    const lines = resultsOf(box);
    assert.deepEqual(lines.map(({ repeat, status }) => `${repeat} ${status}`), ['1 ok', '2 failed', '3 invalid', '2 ok']);
    assert.match(output, /ok 2, invalid 1, failed 0/);
    assert.match(output, /Total cost including failed runs: \$1\.00/);
    const three = fakeClaude(() => answer([]));
    assert.equal((await run(box, argv, three.spawnClaude)).exitCode, 0);
    assert.equal(three.calls.length, 0);
  } finally {
    box.cleanup();
  }
});

test('resuming is refused when a stored line has another model, agent hash or ticket hash', async () => {
  const box = sandbox();
  const argv = paid(box, '--tickets', 'vague-oracle', '--repeats', '2');
  try {
    const first = fakeClaude((call, index) => (index === 1 ? answer([]) : { code: 1 }));
    await run(box, argv, first.spawnClaude);
    const stored = readFileSync(join(box.out, 'results.jsonl'), 'utf8');
    const again = fakeClaude(() => answer([]));
    await assert.rejects(run(box, [...argv, '--model', 'claude-sonnet-5'], again.spawnClaude), /model/);
    for (const field of ['agentSha256', 'ticketSha256']) {
      const [line, ...rest] = stored.trim().split('\n');
      writeFileSync(join(box.out, 'results.jsonl'), [JSON.stringify({ ...JSON.parse(line), [field]: 'f'.repeat(64) }), ...rest].join('\n') + '\n');
      await assert.rejects(run(box, argv, again.spawnClaude), field === 'agentSha256' ? /agent/ : /ticket/);
    }
    assert.equal(again.calls.length, 0);
  } finally {
    box.cleanup();
  }
});

test('two failed runs in a row stop the batch', async () => {
  const box = sandbox();
  const { calls, spawnClaude } = fakeClaude(() => ({ lines: [init(), result('usage limit', { is_error: true, subtype: 'error_during_execution' })] }));
  try {
    const { exitCode, output } = await run(box, paid(box, '--tickets', 'vague-oracle,clean-control', '--repeats', '2'), spawnClaude);
    assert.equal(exitCode, 1);
    assert.equal(calls.length, 2);
    assert.match(output, /two failed runs in a row/i);
    assert.match(output, /2 runs not started/);
  } finally {
    box.cleanup();
  }
});

test('failed runs apart, with ok or invalid between them, do not stop the batch, and bad scores still exit 0', async () => {
  const box = sandbox();
  try {
    for (const between of [answer([]), { lines: [init(), result('not json')] }]) {
      rmSync(box.out, { recursive: true, force: true });
      const replies = [{ code: 1 }, between, { code: 1 }, between];
      const { calls, spawnClaude } = fakeClaude((call, index) => replies[index - 1]);
      const { exitCode, output } = await run(box, paid(box, '--tickets', 'vague-oracle', '--repeats', '4'), spawnClaude);
      assert.equal(exitCode, 1);
      assert.equal(calls.length, 4);
      assert.match(output, /Attempts with no known cost: 2/);
    }
    const clean = sandbox();
    try {
      assert.equal((await run(clean, paid(clean, '--tickets', 'vague-oracle', '--repeats', '1'), fakeClaude(() => answer([])).spawnClaude)).exitCode, 0);
    } finally {
      clean.cleanup();
    }
  } finally {
    box.cleanup();
  }
});

test('report.md has model, agent hash, runs per status, a row per ticket, totals, total cost and the assumptions line', async () => {
  const box = sandbox();
  const replies = [
    answer([]),
    { lines: [init(), result(JSON.stringify({ findings: ticketOf('vague-oracle').referenceFindings }), { total_cost_usd: 0.75 })] },
    { lines: [init(), result('x', { is_error: true, total_cost_usd: 0.5 })] },
    answer([wishlistFinding]),
  ];
  const { spawnClaude } = fakeClaude((call, index) => replies[index - 1]);
  try {
    const { output } = await run(box, paid(box, '--tickets', 'vague-oracle,clean-control', '--repeats', '2'), spawnClaude);
    const report = readFileSync(join(box.out, 'report.md'), 'utf8');
    assert.ok(output.includes(report.trim()));
    assert.match(report, /Model: claude-opus-5-5/);
    assert.match(report, /Agent sha256: [0-9a-f]{64}/);
    assert.match(report, /Runs: 4 \(ok 3, invalid 0, failed 1\)/);
    assert.match(report, /\| vague-oracle \| 2 \| 2 of 4 \| 0 \| 0 \| 0 \| 0 \| \$0\.50 \(\$0\.25 to \$0\.75\) \|/);
    assert.match(report, /\| clean-control \| 1 \| 0 of 0 \| 1 \| 0 \| 0 \| 0 \| \$0\.38 \(\$0\.25 to \$0\.50\) \|/);
    assert.match(report, /\| Total \| 3 \| 2 of 4 \| 1 \| 0 \| 0 \| 0 \| \$0\.44 \(\$0\.25 to \$0\.75\) \|/);
    assert.match(report, /Total cost including failed runs: \$1\.75/);
    assert.match(report, /Attempts with no known cost: 0/);
    assert.match(report, /Assumptions are not measured here/);
  } finally {
    box.cleanup();
  }
});

test('a CLAUDE.md, CLAUDE.local.md or AGENTS.md above the temporary folder refuses the batch and names the file', async () => {
  const box = sandbox();
  const { calls, spawnClaude } = fakeClaude(() => answer([]));
  try {
    const nested = join(box.tmpRoot, 'nested');
    mkdirSync(nested);
    writeFileSync(join(box.tmpRoot, 'CLAUDE.md'), '# rules\n');
    await assert.rejects(
      runEval({ argv: paid(box, '--tickets', 'vague-oracle', '--repeats', '1'), spawnClaude, tmpRoot: nested, log: () => {} }),
      (error) => error.message.includes(join(box.tmpRoot, 'CLAUDE.md')) && /TEMP/.test(error.message) && /TMPDIR/.test(error.message),
    );
    assert.equal(calls.length, 0);
    assert.equal(existsSync(box.out), false);
    for (const name of ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', '.claude/CLAUDE.md', '.claude/rules']) {
      const above = resolve('/a/b');
      assert.equal(instructionFileAbove(resolve('/a/b/c'), (path) => path === join(above, name)), join(above, name));
    }
    assert.equal(instructionFileAbove(resolve('/a/b/c'), () => false), null);
  } finally {
    box.cleanup();
  }
});

test('the instruction file check walks up from the real path of a linked temporary folder', async () => {
  const box = sandbox();
  const { calls, spawnClaude } = fakeClaude(() => answer([]));
  try {
    const real = join(box.dir, 'real');
    mkdirSync(join(real, 'inner'), { recursive: true });
    const link = join(box.dir, 'link');
    symlinkSync(join(real, 'inner'), link, 'junction');
    const planted = join(realpathSync.native(real), 'CLAUDE.md').toLowerCase();
    await assert.rejects(
      run(box, paid(box, '--tickets', 'vague-oracle', '--repeats', '1'), spawnClaude, { tmpRoot: link, exists: (path) => path.toLowerCase() === planted }),
      (error) => error.message.toLowerCase().includes(planted),
    );
    assert.equal(calls.length, 0);
  } finally {
    box.cleanup();
  }
});
