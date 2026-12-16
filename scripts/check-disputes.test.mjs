import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { copyFixture } from './__fixtures__/copy-fixture.mjs';
import { checkDisputes } from './check-disputes.mjs';

const script = fileURLToPath(new URL('./check-disputes.mjs', import.meta.url));
const quote = 'The checkout should show the saved total';
const badgeLine = "expect(app.badge).toBe('3');";
const finding = (evidence, extra = {}) => ({ requirement: 'R1', kind: 'opposite', question: 'Should checkout show the saved total or the new total?', evidence, ...extra });
const vague = (requirement, evidence) => ({ requirement, kind: 'unmeasurable', question: 'What result can a test measure?', evidence });
const ticket = [{ label: 'Description', text: `${quote}.` }];

function cli(cwd, args, input, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (part) => { stdout += part; });
    child.stderr.setEncoding('utf8').on('data', (part) => { stderr += part; });
    child.once('error', reject);
    child.once('close', (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(input);
  });
}

async function jiraStub(respond) {
  const server = createServer(respond);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

const byRequirement = (dropped) => Object.fromEntries(dropped.map(({ requirement, reason }) => [requirement, reason]));

test('invented quotes drop the finding without echoing the quote', () => {
  const invented = 'This quote does not appear anywhere in the source';
  const result = checkDisputes({ findings: [finding([{ source: 'ticket', quote: invented }, { source: 'tests/cart.spec.ts', quote }])], ticket, readFile: () => quote });
  assert.deepEqual(result.disputes, []);
  assert.deepEqual(result.dropped, [{ requirement: 'R1', reason: 'quote not found in ticket' }]);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(invented));
});

test('opposite evidence can be in separate sections or non-overlapping in one section', () => {
  const result = checkDisputes({ findings: [
    finding([{ source: 'ticket', quote: 'Cart keeps the saved total' }, { source: 'ticket', quote: 'Cart shows the new total' }]),
    finding([{ source: 'ticket', quote: 'Checkout keeps the saved total' }, { source: 'ticket', quote: 'Saved total remains visible' }]),
  ], ticket: [
    { label: 'Description', text: 'Cart keeps the saved total.' },
    { label: 'Comment 1', text: 'Cart shows the new total.' },
    { label: 'Summary', text: 'Checkout keeps the saved total; Saved total remains visible.' },
  ], readFile: () => '' });
  assert.deepEqual(result.dropped, []);
  assert.equal(result.disputes.length, 2);
  assert.deepEqual(result.disputes[0].sources, ['Description', 'Comment 1']);
  assert.deepEqual(result.disputes[1].sources, ['Summary']);
});

test('overlapping quotes, one quote given twice for one occurrence, and a single quote are the same place', () => {
  const result = checkDisputes({ findings: [
    finding([{ source: 'ticket', quote: 'checkout should show the' }, { source: 'ticket', quote: 'should show the saved total' }]),
    finding([{ source: 'ticket', quote: 'checkout should show the' }, { source: 'ticket', quote: 'checkout should show the' }]),
    finding([{ source: 'ticket', quote: 'checkout should show the' }]),
  ], ticket, readFile: () => '' });
  assert.deepEqual(result.disputes, []);
  assert.deepEqual(result.dropped, Array(3).fill({ requirement: 'R1', reason: 'both quotes are the same place' }));
});

test('a quote that occurs twice can stand for two places', () => {
  const result = checkDisputes({ findings: [
    finding([{ source: 'ticket', quote: 'Cart keeps the total' }, { source: 'ticket', quote: 'Cart keeps the total' }]),
    finding([{ source: 'ticket', quote: 'checkout should show the' }, { source: 'ticket', quote: 'should show the saved total' }], { requirement: 'R2' }),
  ], ticket: [
    { label: 'Description', text: 'Cart keeps the total. Later the Cart keeps the total.' },
    { label: 'Comment 1', text: `${quote}, and again: ${quote}.` },
  ], readFile: () => '' });
  assert.deepEqual(result.dropped, []);
  assert.deepEqual(result.disputes, [
    { requirement: 'R1', question: finding([]).question, sources: ['Description'] },
    { requirement: 'R2', question: finding([]).question, sources: ['Comment 1'] },
  ]);
});

test('whitespace and curly quotes are normalised and the original start line is kept, also with CRLF', () => {
  const result = checkDisputes({ findings: [finding([
    { source: 'ticket', quote: 'checkout\tshould "show" the  shopper\'s total' },
    { source: 'tests/cart.spec.ts', quote: 'Checkout should \u201cshow\u201d the shopper\u2019s total' },
  ])], ticket: [{ label: 'Description', lines: true, text: 'skip\ncheckout should \u201cshow\u201d the shopper\u2019s total' }], readFile: () => 'skip\r\nCheckout\r\n   should "show"\r\nthe shopper\'s total' });
  assert.deepEqual(result.dropped, []);
  assert.deepEqual(result.disputes[0].sources, ['Description, line 2', 'tests/cart.spec.ts:2']);
});

test('one valid unmeasurable quote is a dispute and a quote too short drops its finding', () => {
  const result = checkDisputes({ findings: [
    vague('R2', [{ source: 'ticket', quote }]),
    finding([{ source: 'ticket', quote: 'saved' }, { source: 'ticket', quote }]),
  ], ticket, readFile: () => quote });
  assert.deepEqual(result.disputes, [{ requirement: 'R2', question: 'What result can a test measure?', sources: ['Description'] }]);
  assert.deepEqual(result.dropped, [{ requirement: 'R1', reason: 'quote too short' }]);
});

test('quotes shorter than eight characters after normalising drop and eight characters are kept', () => {
  const result = checkDisputes({ findings: [
    vague('R1', [{ source: 'ticket', quote: '1234567' }]),
    vague('R2', [{ source: 'ticket', quote: '12345678' }]),
    vague('R3', [{ source: 'ticket', quote: '  12  3   45  ' }]),
  ], ticket: [{ label: 'Description', text: '1234567 12345678 12 3 45' }], readFile: () => '' });
  assert.deepEqual(result.dropped, [{ requirement: 'R1', reason: 'quote too short' }, { requirement: 'R3', reason: 'quote too short' }]);
  assert.deepEqual(result.disputes.map(({ requirement }) => requirement), ['R2']);
});

test('case differences do not match and each missing quote names its source', () => {
  const result = checkDisputes({ findings: [
    vague('R1', [{ source: 'ticket', quote: 'checkout shows total' }]),
    vague('R2', [{ source: 'tests/cart.spec.ts', quote: 'expect(total).toBe(5)' }]),
  ], ticket: [{ label: 'Description', text: 'Checkout shows total' }], readFile: () => 'expect(total).toBe(6)' });
  assert.deepEqual(result.disputes, []);
  assert.deepEqual(result.dropped, [
    { requirement: 'R1', reason: 'quote not found in ticket' },
    { requirement: 'R2', reason: 'quote not found in tests/cart.spec.ts' },
  ]);
});

test('duplicate sources are listed once and two findings for one requirement stay two', () => {
  const result = checkDisputes({ findings: [
    vague('R1', [{ source: 'ticket', quote }, { source: 'ticket', quote }]),
    { requirement: 'R1', kind: 'unmeasurable', question: 'What is measurable?', evidence: [{ source: 'ticket', quote }] },
  ], ticket, readFile: () => '' });
  assert.deepEqual(result.disputes, [
    { requirement: 'R1', question: 'What result can a test measure?', sources: ['Description'] },
    { requirement: 'R1', question: 'What is measurable?', sources: ['Description'] },
  ]);
});

test('file locators give the line and two files with the same text are two places', () => {
  const result = checkDisputes({ findings: [finding([
    { source: 'tests/a.spec.ts', quote: 'The cart saves the total' },
    { source: 'tests/b.spec.ts', quote: 'The cart saves the total' },
  ])], ticket: [], readFile: () => 'first\nThe cart saves the total' });
  assert.deepEqual(result.dropped, []);
  assert.deepEqual(result.disputes[0].sources, ['tests/a.spec.ts:2', 'tests/b.spec.ts:2']);
});

test('two spellings of one file are one place, and sources and readFile get the normalised path', () => {
  const read = [];
  const readFile = (path) => { read.push(path); return 'first\nThe cart saves the total'; };
  const result = checkDisputes({ findings: [
    finding([{ source: 'tests/a.spec.ts', quote: 'The cart saves the total' }, { source: './tests/a.spec.ts', quote: 'The cart saves the total' }]),
    vague('R2', [{ source: './tests/a.spec.ts', quote: 'The cart saves the total' }]),
  ], ticket: [], readFile });
  assert.deepEqual(result, { disputes: [{ requirement: 'R2', question: 'What result can a test measure?', sources: ['tests/a.spec.ts:2'] }], dropped: [{ requirement: 'R1', reason: 'both quotes are the same place' }] });
  assert.deepEqual(read, ['tests/a.spec.ts']);
});

test('an error thrown by readFile becomes the dropped reason without the quote', () => {
  const result = checkDisputes({ findings: [vague('R1', [{ source: 'tests/cart.spec.ts', quote }])], ticket: [], readFile: () => { throw new Error('read denied'); } });
  assert.deepEqual(result, { disputes: [], dropped: [{ requirement: 'R1', reason: 'read denied' }] });
});

test('CLI refuses each input defect with otherwise valid evidence', async () => {
  const fx = copyFixture();
  const { server, url } = await jiraStub((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ fields: { summary: 'Total', description: quote, issuetype: { name: 'Bug' }, comment: { comments: [], total: 0 } }, names: {} }));
  });
  const jiraEnv = { ...fx.env, JIRA_BASE_URL: url, JIRA_EMAIL: 'agent@example.invalid', JIRA_API_TOKEN: 'private-jira-input-token' };
  try {
    const valid = finding([{ source: 'ticket', quote }, { source: 'tests/demo-1-cart-total.spec.ts', quote: badgeLine }]);
    const cases = [
      ['not JSON', '{'],
      ['findings is not an array', JSON.stringify({ text: quote, findings: null })],
      ['findings missing', JSON.stringify({ text: quote })],
      ['requirement R0', JSON.stringify({ text: quote, findings: [{ ...valid, requirement: 'R0' }] })],
      ['requirement without R', JSON.stringify({ text: quote, findings: [{ ...valid, requirement: '1' }] })],
      ['unknown kind', JSON.stringify({ text: quote, findings: [{ ...valid, kind: 'guess' }] })],
      ['question on two lines', JSON.stringify({ text: quote, findings: [{ ...valid, question: 'Should the total be saved?\nOr recalculated?' }] })],
      ['question with an e-mail', JSON.stringify({ text: quote, findings: [{ ...valid, question: 'Should it ask user@example.com?' }] })],
      ['evidence item without source', JSON.stringify({ text: quote, findings: [{ ...valid, evidence: [{ quote }, valid.evidence[1]] }] })],
      ['evidence is empty', JSON.stringify({ text: quote, findings: [{ ...valid, evidence: [] }] })],
      ['evidence quote is not text', JSON.stringify({ text: quote, findings: [{ ...valid, evidence: [{ source: 'ticket', quote: 4 }, valid.evidence[1]] }] })],
      ['neither text nor Jira', JSON.stringify({ findings: [valid] })],
      ['both text and Jira', JSON.stringify({ text: quote, findings: [valid] }), ['--jira', 'PROJ-1']],
    ];
    const accepted = await cli(fx.dir, [], JSON.stringify({ text: quote, findings: [valid] }), jiraEnv);
    assert.equal(accepted.status, 0, accepted.stderr);
    const acceptedJira = await cli(fx.dir, ['--jira', 'PROJ-1'], JSON.stringify({ findings: [valid] }), jiraEnv);
    assert.equal(acceptedJira.status, 0, acceptedJira.stderr);
    for (const [name, input, args = []] of cases) {
      const failed = await cli(fx.dir, args, input, jiraEnv);
      assert.equal(failed.status, 1, name);
      assert.equal(failed.stdout, '', name);
      const problem = JSON.parse(failed.stderr.trim());
      assert.deepEqual(Object.keys(problem), ['problem'], name);
      assert.equal(typeof problem.problem, 'string', name);
    }
  } finally { server.close(); fx.cleanup(); }
});

test('CLI locates pasted text and repository files by line, drops invented quotes unseen and records the stage', async () => {
  const fx = copyFixture();
  const runDir = join(fx.home, 'run');
  mkdirSync(runDir);
  try {
    const invented = 'Nobody ever wrote this sentence in the ticket';
    const text = `heading\n${quote}`;
    const findings = [
      finding([{ source: 'ticket', quote }, { source: 'tests/demo-1-cart-total.spec.ts', quote: badgeLine }]),
      vague('R2', [{ source: 'ticket', quote: invented }]),
    ];
    const result = await cli(fx.dir, [], JSON.stringify({ text, findings }), { ...fx.env, SCENARIO_TEST_RUN_DIR: runDir });
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(result.stdout.trim().split('\n').length, 1);
    assert.equal(output.ok, true);
    assert.deepEqual(output.disputes, [{ requirement: 'R1', question: findings[0].question, sources: ['ticket text, line 2', 'tests/demo-1-cart-total.spec.ts:15'] }]);
    assert.deepEqual(output.dropped, [{ requirement: 'R2', reason: 'quote not found in ticket' }]);
    assert.ok(!(result.stdout + result.stderr).includes(invented));
    assert.ok(!(result.stdout + result.stderr).includes(badgeLine));
    const stage = JSON.parse(readFileSync(join(runDir, 'stages.jsonl'), 'utf8').trim());
    assert.equal(stage.stage, 'disputes');
    assert.deepEqual(stage.result, output);
  } finally { fx.cleanup(); }
});

test('CLI records empty findings as success and malformed input as a failed stage', async () => {
  const fx = copyFixture();
  const runDir = join(fx.home, 'run');
  mkdirSync(runDir);
  try {
    const empty = await cli(fx.dir, [], JSON.stringify({ text: 'The cart shows the saved total.', findings: [] }), { ...fx.env, SCENARIO_TEST_RUN_DIR: runDir });
    assert.equal(empty.status, 0, empty.stderr);
    assert.deepEqual(JSON.parse(empty.stdout), { ok: true, disputes: [], dropped: [] });
    const successStage = JSON.parse(readFileSync(join(runDir, 'stages.jsonl'), 'utf8').trim());
    assert.equal(successStage.stage, 'disputes');
    assert.deepEqual(successStage.result, { ok: true, disputes: [], dropped: [] });
    const failed = await cli(fx.dir, [], '{', { ...fx.env, SCENARIO_TEST_RUN_DIR: runDir });
    assert.equal(failed.status, 1);
    assert.equal(failed.stdout, '');
    const failureStage = JSON.parse(readFileSync(join(runDir, 'stages.jsonl'), 'utf8').trim().split(/\r?\n/).at(-1));
    assert.equal(failureStage.stage, 'disputes');
    assert.deepEqual(failureStage.result, JSON.parse(failed.stderr.trim()));
  } finally { fx.cleanup(); }
});

test('CLI refuses untracked, outside, linked and env files without failing the run, and reads a backslash path', async () => {
  const fx = copyFixture();
  const outside = mkdtempSync(join(tmpdir(), 'outside-dispute-'));
  try {
    const git = (...args) => execFileSync('git', args, { cwd: fx.dir, stdio: 'pipe' });
    writeFileSync(join(fx.dir, '.env.fixture'), `FIXTURE_USER=${quote}\n`);
    mkdirSync(join(fx.dir, 'tests', 'linked'));
    writeFileSync(join(fx.dir, 'tests', 'linked', 'secret.ts'), 'export {};\n');
    git('add', '-f', '.env.fixture', 'tests/linked/secret.ts');
    git('commit', '-qm', 'track env and linked');
    rmSync(join(fx.dir, 'tests', 'linked'), { recursive: true });
    writeFileSync(join(outside, 'secret.ts'), `${quote}\n`);
    symlinkSync(outside, join(fx.dir, 'tests', 'linked'), 'junction');
    writeFileSync(join(fx.dir, 'tests', 'untracked.ts'), `${quote}\n`);
    const outsideFile = join(outside, 'secret.ts');
    const sources = {
      R1: 'tests/untracked.ts',
      R2: '.env.fixture',
      R3: outsideFile,
      R4: relative(fx.dir, outsideFile).replace(/\\/g, '/'),
      R5: 'tests/linked/secret.ts',
    };
    const findings = Object.entries(sources).map(([requirement, source]) => finding([{ source, quote }, { source: 'ticket', quote }], { requirement }));
    const result = await cli(fx.dir, [], JSON.stringify({ text: quote, findings }), fx.env);
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.deepEqual(output.disputes, []);
    const reasons = byRequirement(output.dropped);
    assert.deepEqual(Object.keys(reasons).sort(), Object.keys(sources));
    assert.equal(reasons.R1, 'tests/untracked.ts is not a tracked file of this repository');
    assert.ok(reasons.R2.includes('.env.fixture'), reasons.R2);
    assert.ok(!(result.stdout + result.stderr).includes(quote));
    const backslash = await cli(fx.dir, [], JSON.stringify({ text: quote, findings: [finding([{ source: 'ticket', quote }, { source: 'tests\\demo-1-cart-total.spec.ts', quote: badgeLine }])] }), fx.env);
    assert.equal(backslash.status, 0, backslash.stderr);
    assert.deepEqual(JSON.parse(backslash.stdout).disputes[0].sources, ['ticket text, line 1', 'tests/demo-1-cart-total.spec.ts:15']);
  } finally { fx.cleanup(); rmSync(outside, { recursive: true, force: true }); }
});

test('CLI refuses absolute paths in drive-letter, slash and backslash forms before normalising them', async () => {
  const fx = copyFixture();
  try {
    const sources = ['C:/../tests/demo-1-cart-total.spec.ts', 'C:\\..\\tests\\demo-1-cart-total.spec.ts', 'c:tests/demo-1-cart-total.spec.ts', '/../tests/demo-1-cart-total.spec.ts', '\\..\\tests\\demo-1-cart-total.spec.ts'];
    const findings = sources.map((source, index) => finding([{ source, quote: badgeLine }, { source: 'ticket', quote }], { requirement: `R${index + 1}` }));
    const result = await cli(fx.dir, [], JSON.stringify({ text: quote, findings }), fx.env);
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.deepEqual(output.disputes, []);
    assert.deepEqual(output.dropped, sources.map((source, index) => ({ requirement: `R${index + 1}`, reason: `${source} is not a tracked file of this repository` })));
  } finally { fx.cleanup(); }
});

test('CLI keeps the line of a file locator whose path looks like a credential and masks a secret inside the path', async () => {
  const fx = copyFixture();
  const value = 'QZW-7781';
  try {
    const git = (...args) => execFileSync('git', args, { cwd: fx.dir, stdio: 'pipe' });
    writeFileSync(join(fx.dir, 'tests', 'token'), `${quote}\n`);
    writeFileSync(join(fx.dir, 'tests', `${value}.ts`), `first\n${quote}\n`);
    git('add', 'tests/token', `tests/${value}.ts`);
    git('commit', '-qm', 'track token and secret paths');
    const findings = [vague('R1', [{ source: 'tests/token', quote }]), vague('R2', [{ source: `tests/${value}.ts`, quote }])];
    const result = await cli(fx.dir, [], JSON.stringify({ text: quote, findings }), { ...fx.env, FIXTURE_USER: value });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).disputes.map(({ sources }) => sources), [['tests/token:1'], ['tests/[masked].ts:2']]);
    assert.ok(!result.stdout.includes(value));
  } finally { fx.cleanup(); }
});

test('CLI refuses a tracked link that resolves to an untracked file inside the repository', async (t) => {
  const fx = copyFixture();
  try {
    const git = (...args) => execFileSync('git', args, { cwd: fx.dir, stdio: 'pipe' });
    mkdirSync(join(fx.dir, 'tests', 'inlink'));
    writeFileSync(join(fx.dir, 'tests', 'inlink', 'notes.ts'), 'export {};\n');
    git('add', 'tests/inlink/notes.ts');
    git('commit', '-qm', 'track inlink');
    rmSync(join(fx.dir, 'tests', 'inlink'), { recursive: true });
    mkdirSync(join(fx.dir, 'scratch'));
    writeFileSync(join(fx.dir, 'scratch', 'notes.ts'), `${quote}\n`);
    try { symlinkSync(join(fx.dir, 'scratch'), join(fx.dir, 'tests', 'inlink'), 'junction'); } catch { t.skip('this platform cannot create a link'); return; }
    const result = await cli(fx.dir, [], JSON.stringify({ text: quote, findings: [finding([{ source: 'tests/inlink/notes.ts', quote }, { source: 'ticket', quote }])] }), fx.env);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { ok: true, disputes: [], dropped: [{ requirement: 'R1', reason: 'tests/inlink/notes.ts is not a tracked file of this repository' }] });
  } finally { fx.cleanup(); }
});

test('CLI masks a required profile value in stdout, stderr and the stage records', async () => {
  const fx = copyFixture();
  const runDir = join(fx.home, 'run');
  mkdirSync(runDir);
  const value = 'QZW-7781';
  const { server, url } = await jiraStub((_request, response) => response.writeHead(404).end());
  try {
    const env = { ...fx.env, FIXTURE_USER: value, SCENARIO_TEST_RUN_DIR: runDir };
    const findings = [
      vague('R1', [{ source: 'ticket', quote }]),
      vague('R2', [{ source: `tests/${value}.ts`, quote }]),
    ];
    findings[0].question = `Should ${value} see the saved total?`;
    const printed = await cli(fx.dir, [], JSON.stringify({ text: quote, findings }), env);
    assert.equal(printed.status, 0, printed.stderr);
    assert.deepEqual(JSON.parse(printed.stdout), { ok: true, disputes: [{ requirement: 'R1', question: 'Should [masked] see the saved total?', sources: ['ticket text, line 1'] }], dropped: [{ requirement: 'R2', reason: 'tests/[masked].ts is not a tracked file of this repository' }] });
    const failed = await cli(fx.dir, ['--jira', value], JSON.stringify({ findings: [] }), { ...env, JIRA_BASE_URL: url, JIRA_EMAIL: 'agent@example.invalid', JIRA_API_TOKEN: 'private-jira-mask-token' });
    assert.equal(failed.status, 1);
    assert.deepEqual(JSON.parse(failed.stderr), { problem: 'ticket [masked] not found or not visible to this account' });
    const stages = readFileSync(join(runDir, 'stages.jsonl'), 'utf8');
    assert.equal(stages.trim().split(/\r?\n/).length, 2);
    assert.match(stages, /\[masked\]/);
    assert.ok(!(printed.stdout + printed.stderr + failed.stdout + failed.stderr + stages).includes(value));
  } finally { server.close(); fx.cleanup(); }
});

test('--jira masks credentials and the token in the ticket, drops quotes of them and never prints them', async () => {
  const fx = copyFixture();
  const token = 'private-jira-dispute-token';
  const { server, url } = await jiraStub((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ fields: { summary: `Login uses ${token} today`, description: `${quote}.\npassword: SecretPass99`, issuetype: { name: 'Bug' }, comment: { comments: [], total: 0 } }, names: {} }));
  });
  try {
    const findings = [
      vague('R1', [{ source: 'ticket', quote: `uses ${token} today` }]),
      vague('R2', [{ source: 'ticket', quote: 'password: SecretPass99' }]),
      vague('R3', [{ source: 'ticket', quote }]),
    ];
    findings[2].question = `Does ${token} change the total?`;
    const result = await cli(fx.dir, ['--jira', 'PROJ-1'], JSON.stringify({ findings }), { ...fx.env, JIRA_BASE_URL: url, JIRA_EMAIL: 'agent@example.invalid', JIRA_API_TOKEN: token });
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.deepEqual(output.dropped, [{ requirement: 'R1', reason: 'quote not found in ticket' }, { requirement: 'R2', reason: 'quote not found in ticket' }]);
    assert.deepEqual(output.disputes, [{ requirement: 'R3', question: 'Does [masked] change the total?', sources: ['Description'] }]);
    assert.ok(!(result.stdout + result.stderr).includes(token));
    assert.ok(!(result.stdout + result.stderr).includes('SecretPass99'));
  } finally { server.close(); fx.cleanup(); }
});

test('--jira failure reports the problem, records it and never prints the token', async () => {
  const fx = copyFixture();
  const runDir = join(fx.home, 'run');
  mkdirSync(runDir);
  const token = 'private-jira-failure-token';
  const { server, url } = await jiraStub((_request, response) => response.writeHead(401).end());
  try {
    const result = await cli(fx.dir, ['--jira', 'PROJ-1'], JSON.stringify({ findings: [] }), { ...fx.env, SCENARIO_TEST_RUN_DIR: runDir, JIRA_BASE_URL: url, JIRA_EMAIL: 'agent@example.invalid', JIRA_API_TOKEN: token });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.deepEqual(JSON.parse(result.stderr.trim()), { problem: 'Jira refused the credentials' });
    assert.ok(!result.stderr.includes(token));
    const stage = JSON.parse(readFileSync(join(runDir, 'stages.jsonl'), 'utf8').trim());
    assert.deepEqual([stage.stage, stage.result], ['disputes', { problem: 'Jira refused the credentials' }]);
  } finally { server.close(); fx.cleanup(); }
});
