import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { copyFixture } from '../__fixtures__/copy-fixture.mjs';
import { runPlaywright } from './playwright-run.mjs';
import { classifyReport, confirmationErrorHash, confirmationStep, matchesActual, receivedValueOf, setupFailure, summarise } from './classify.mjs';

const LOCATOR_TEXT_MESSAGE = 'Error: \u001b[2mexpect(\u001b[22m\u001b[31mlocator\u001b[39m\u001b[2m).\u001b[22mtoHaveText\u001b[2m(\u001b[22m\u001b[32mexpected\u001b[39m\u001b[2m)\u001b[22m failed\n\nLocator:  locator(\'#t\')\nExpected: \u001b[32m"5"\u001b[39m\nReceived: \u001b[31m"10"\u001b[39m\nTimeout:  500ms\n\nCall log:\n\u001b[2m  - Expect "toHaveText" locator(\'#t\') with timeout 500ms\u001b[22m\n\u001b[2m  - waiting for locator(\'#t\')\u001b[22m\n\u001b[2m    6 \u00d7 locator resolved to <p id="t">10</p>\u001b[22m\n\u001b[2m      - unexpected value "10"\u001b[22m\n';
const LOCATOR_MISSING_MESSAGE = 'Error: \u001b[2mexpect(\u001b[22m\u001b[31mlocator\u001b[39m\u001b[2m).\u001b[22mtoHaveText\u001b[2m(\u001b[22m\u001b[32mexpected\u001b[39m\u001b[2m)\u001b[22m failed\n\nLocator: locator(\'#missing\')\nExpected: \u001b[32m"5"\u001b[39m\nTimeout: 500ms\nError: element(s) not found\n\nCall log:\n\u001b[2m  - Expect "toHaveText" locator(\'#missing\') with timeout 500ms\u001b[22m\n\u001b[2m  - waiting for locator(\'#missing\')\u001b[22m\n';

const fx = copyFixture();
after(() => fx.cleanup());
const profile = JSON.parse(readFileSync(join(fx.dir, '.scenario-test', 'profile.json'), 'utf8'));
const outDir = join(fx.dir, 'artifacts');
let report;
let loginFailureReport;

before(async () => {
  const run = await runPlaywright({ cwd: fx.dir, profile, environment: 'local', spec: 'tests/demo-1-cart-total.spec.ts', outDir, label: 'classifier', env: fx.env });
  assert.equal(run.problem, null);
  report = JSON.parse(readFileSync(run.reportFile, 'utf8'));
  const login = await runPlaywright({ cwd: fx.dir, profile, environment: 'local', spec: 'tests/demo-1-cart-total.spec.ts', outDir, label: 'classifier-login-fail', extraEnv: { FIXTURE_LOGIN: 'fail' }, env: fx.env });
  assert.equal(login.problem, null);
  loginFailureReport = JSON.parse(readFileSync(login.reportFile, 'utf8'));
});

const requirements = [
  { id: 'R1', text: 'total after removing a line', actual: '10' },
  { id: 'R2', text: 'quantity badge', actual: '0' },
  { id: 'R3', text: 'discount line' },
  { id: 'R4', text: 'empty cart message' },
  { id: 'R5', text: 'e-mail receipt arrives' },
  { id: 'R6', text: 'export button' },
  { id: 'R7', text: 'passes only on a retry' },
];

function confirmationFor(fact, answer) {
  return { title: fact.title, project: fact.project, step: confirmationStep(fact), errorHash: fact.errorHash ?? confirmationErrorHash(fact), answer };
}

test('receivedValueOf reads a one line received value and nothing else', () => {
  assert.equal(receivedValueOf('Error: expect(received).toBe(expected) // Object.is equality\n\nExpected: "5"\nReceived: "10"'), '10');
  assert.equal(receivedValueOf('\u001b[2mexpect(\u001b[22m\u001b[31mreceived\u001b[39m\u001b[2m).toBe(\u001b[22m\n\nExpected: \u001b[32m5\u001b[39m\nReceived: \u001b[31m10\u001b[39m'), '10');
  assert.equal(receivedValueOf(LOCATOR_TEXT_MESSAGE), '10');
  assert.equal(receivedValueOf(LOCATOR_MISSING_MESSAGE), null);
  assert.equal(receivedValueOf('Error: expect(received).toEqual(expected)\n\n- Expected  - 1\n+ Received  + 1\n\n  Object {\n-   "a": 1,\n+   "a": 2,\n  }'), null);
  assert.equal(receivedValueOf('Test timeout of 90000ms exceeded.'), null);
});

test('matchesActual compares whole values only', () => {
  assert.equal(matchesActual('10', '0'), false);
  assert.equal(matchesActual('Total: 0.00 USD', '0.00'), false);
  assert.equal(matchesActual(' 0 ', '"0"'), true);
  assert.equal(matchesActual(null, '0'), false);
  assert.equal(matchesActual('0', undefined), false);
});

test('the fixture run gives each test its outcome', () => {
  const expected = {
    'R1 total after removing a line': ['R1', 'red-matches-ticket', 'expected: total is 5', 'expected'],
    'R2 quantity badge': ['R2', 'red-unconfirmed', 'expected: badge shows 3', 'expected'],
    'R3 discount line': ['R3', 'test-bug', null, null],
    'R4 empty cart message': ['R4', 'already-holds', null, null],
    'R5 e-mail receipt arrives': ['R5', 'gap', null, null],
    'R6 export button': ['R6', 'red-unconfirmed', 'new: click Export', 'new'],
    'R7 passes only on a retry': ['R7', 'red-unconfirmed', 'expected: first attempt', 'expected'],
  };
  const result = classifyReport(report, { cwd: fx.dir, specFile: 'tests/demo-1-cart-total.spec.ts', requirements });
  assert.equal(result.problem, null);
  assert.ok(result.tests.length, `no report specs matched ${JSON.stringify(report.suites.map((suite) => suite.file))}`);
  for (const [title, [requirement, outcome, stepTitle, stepKind]] of Object.entries(expected)) {
    const fact = result.tests.find((item) => item.title === title);
    assert.ok(fact, `missing ${title}`);
    assert.equal(fact.project, 'main');
    assert.equal(fact.requirement, requirement);
    assert.deepEqual([fact.outcome, fact.stepTitle, fact.stepKind], [outcome, stepTitle, stepKind]);
  }
});

test('a plain step nested inside an expected step still counts as expected', () => {
  const result = classifyReport({ suites: [{ specs: [{ title: 'nested', file: 'tests/demo.spec.ts', tests: [{ projectName: 'main', annotations: [{ type: 'requirement', description: 'R1' }], results: [{ status: 'failed', error: { message: 'Received: 10' }, steps: [{ title: 'expected: total is 5', error: { message: 'Received: 10' }, steps: [{ title: 'read the total', error: { message: 'Received: 10' } }] }] }] }] }] }] }, { specFile: 'tests/demo.spec.ts', requirements: [{ id: 'R1', text: 'total', actual: '10' }] });
  assert.equal(result.problem, null);
  assert.deepEqual([result.tests[0].outcome, result.tests[0].stepTitle, result.tests[0].stepKind], ['red-matches-ticket', 'read the total', 'expected']);
});

test('a caught error does not hide the expected step that failed the test', () => {
  const result = classifyReport({ suites: [{ specs: [{ title: 'nested', file: 'tests/demo.spec.ts', tests: [{ projectName: 'main', annotations: [{ type: 'requirement', description: 'R1' }], results: [{ status: 'failed', error: { message: 'Received: 10' }, steps: [
    { title: 'try/catch', steps: [{ title: 'caught inner failure', error: { message: 'caught' } }] },
    { title: 'expected: total is 5', error: { message: 'Received: 10' } },
  ] }] }] }] }] }, { specFile: 'tests/demo.spec.ts', requirements: [{ id: 'R1', text: 'total', actual: '10' }] });
  assert.equal(result.problem, null);
  assert.deepEqual([result.tests[0].stepTitle, result.tests[0].stepKind, result.tests[0].outcome], ['expected: total is 5', 'expected', 'red-matches-ticket']);
});

test('the received value comes from the expected step failure itself', () => {
  const result = classifyReport({ suites: [{ specs: [{ title: 'nested', file: 'tests/demo.spec.ts', tests: [{ projectName: 'main', annotations: [{ type: 'requirement', description: 'R1' }], results: [{ status: 'failed', error: { message: 'Received: 9\n\n  at demo.spec.ts:3:5' }, steps: [
    { title: 'expected: total is 5', error: { message: 'Received: 9' } },
  ] }] }] }] }] }, { specFile: 'tests/demo.spec.ts', requirements: [{ id: 'R1', text: 'total', actual: '10' }] });
  assert.equal(result.tests[0].outcome, 'red-unconfirmed');
  assert.equal(result.tests[0].message, 'Received: 9');
});

test('a result error without a failing step is not treated as an expected failure', () => {
  const result = classifyReport({ suites: [{ specs: [{ title: 'nested', file: 'tests/demo.spec.ts', tests: [{ projectName: 'main', annotations: [{ type: 'requirement', description: 'R1' }], results: [{ status: 'failed', error: { message: 'Received: 10' }, errors: [{ message: 'Received: 10' }, { message: 'guard failed' }], steps: [
    { title: 'expected: total is 5' },
  ] }] }] }] }] }, { specFile: 'tests/demo.spec.ts', requirements: [{ id: 'R1', text: 'total', actual: '10' }] });
  assert.notEqual(result.tests[0].outcome, 'red-matches-ticket');
  assert.equal(result.tests[0].stepTitle, null);
  assert.equal(result.tests[0].stepKind, null);
  assert.equal(result.tests[0].message, null);
});

test('same titled failures in different projects require distinct confirmations', () => {
  const tests = [
    { title: 'same', project: 'chromium', requirement: 'R1', outcome: 'red-unconfirmed', stepTitle: 'expected: value', message: 'Received: 10' },
    { title: 'same', project: 'firefox', requirement: 'R1', outcome: 'red-unconfirmed', stepTitle: 'expected: value', message: 'Received: 9' },
  ];
  const confirmation = { title: 'same', project: 'chromium', step: 'expected: value', errorHash: confirmationErrorHash(tests[0]), answer: 'bug' };
  const result = summarise({ tests, requirements: [{ id: 'R1', text: 'total' }], kind: 'bug', confirmations: [confirmation] });
  assert.equal(result.requirements[0].outcome, 'unconfirmed');
  const onlyChromium = summarise({ tests: [tests[0]], requirements: [{ id: 'R1', text: 'total' }], kind: 'bug', confirmations: [confirmation] });
  assert.equal(onlyChromium.requirements[0].outcome, 'proved-red');
  const changedError = summarise({ tests: [{ ...tests[0], message: 'Received: 8' }], requirements: [{ id: 'R1', text: 'total' }], kind: 'bug', confirmations: [confirmation] });
  assert.equal(changedError.requirements[0].outcome, 'unconfirmed');
});

test('the requested spec must match exactly and other report specs are rejected', () => {
  const result = classifyReport({ config: { rootDir: 'C:/repo' }, suites: [{ specs: [
    { title: 'cart', file: 'tests/cart.spec.ts', tests: [{ projectName: 'main', results: [{ status: 'passed' }] }] },
    { title: 'archived cart', file: 'archive/tests/cart.spec.ts', tests: [{ projectName: 'main', results: [{ status: 'passed' }] }] },
  ] }] }, { cwd: 'C:/repo', specFile: 'tests/cart.spec.ts', requirements: [] });
  assert.match(result.problem, /Playwright ran other spec files: archive\/tests\/cart\.spec\.ts/);
  assert.equal(result.tests.length, 1);
});

test('a teardown project is ignored when checking other report files', () => {
  const result = classifyReport({ config: { rootDir: 'C:/repo', projects: [{ name: 'main', teardown: 'cleanup' }, { name: 'cleanup' }] }, suites: [{ specs: [
    { title: 'cart', file: 'tests/cart.spec.ts', tests: [{ projectName: 'main', results: [{ status: 'passed' }] }] },
    { title: 'cleanup', file: 'tests/cleanup.spec.ts', tests: [{ projectName: 'cleanup', results: [{ status: 'passed' }] }] },
  ] }] }, { cwd: 'C:/repo', specFile: 'tests/cart.spec.ts', requirements: [] });
  assert.equal(result.problem, null);
});

test('a report with setup and teardown projects accepts setup and teardown specs', () => {
  const report = JSON.parse(readFileSync(new URL('../__fixtures__/app-red.report.json', import.meta.url), 'utf8'));
  const specs = [];
  const collect = (suites) => suites.forEach((suite) => { specs.push(...(suite.specs || [])); collect(suite.suites || []); });
  collect(report.suites);
  const selected = specs.find((spec) => spec.file.includes('PROJ-101'));
  const result = classifyReport(report, { cwd: report.config.rootDir, specFile: selected.file, requirements: [] });
  assert.equal(result.problem, null);
});

test('only an exact absolute spec path is classified', () => {
  const root = resolve('/repo').replaceAll('\\', '/');
  const report = { config: { rootDir: `${root}/tests` }, suites: [{ specs: [
    { title: 'requested', file: `${root}/tests/cart.spec.ts`, tests: [{ projectName: 'main', results: [{ status: 'passed' }] }] },
    { title: 'nested lookalike', file: `${root}/tests/tests/cart.spec.ts`, tests: [{ projectName: 'main', results: [{ status: 'passed' }] }] },
  ] }] };
  const result = classifyReport(report, { cwd: root, specFile: 'tests/cart.spec.ts', requirements: [] });
  assert.equal(result.problem, `Playwright ran other spec files: ${root}/tests/tests/cart.spec.ts`);
  assert.equal(result.tests.length, 1);
  assert.equal(result.tests[0].title, 'requested');
});

test('an unrelated sole error cannot be attributed to an expected step', () => {
  const result = classifyReport({ suites: [{ specs: [{ title: 'unrelated', file: 'C:/repo/demo.spec.ts', tests: [{ projectName: 'main', annotations: [{ type: 'requirement', description: 'R1' }], results: [{ status: 'failed', error: { message: 'Received: 10' }, steps: [{ title: 'expected: total is 5' }] }] }] }] }] }, { cwd: 'C:/repo', specFile: 'demo.spec.ts', requirements: [{ id: 'R1', text: 'total', actual: '10' }] });
  assert.notEqual(result.tests[0].outcome, 'red-matches-ticket');
});

test('a no-step navigation timeout is environment-suspect and blocks red-first', () => {
  const facts = classifyReport({ suites: [{ specs: [{ title: 'navigation', file: 'C:/repo/demo.spec.ts', tests: [{ projectName: 'main', annotations: [{ type: 'requirement', description: 'R1' }], results: [{ status: 'timedOut', error: { message: 'page.goto: Timeout 30000ms exceeded' }, steps: [] }] }] }] }] }, { cwd: 'C:/repo', specFile: 'demo.spec.ts', requirements: [{ id: 'R1', text: 'total' }] }).tests;
  assert.equal(facts[0].outcome, 'environment-suspect');
  assert.equal(summarise({ tests: [{ requirement: 'R1', outcome: 'environment-suspect' }, { requirement: 'R1', outcome: 'red-matches-ticket' }], requirements: [{ id: 'R1', text: 'total' }], kind: 'bug', confirmations: [] }).verdict, 'partial');
});

test('a timed out expected step remains unconfirmed when its received value matches', () => {
  const result = classifyReport({ suites: [{ specs: [{ title: 'timeout', file: 'tests/demo.spec.ts', tests: [{ projectName: 'main', annotations: [{ type: 'requirement', description: 'R1' }], results: [{ status: 'timedOut', error: { message: 'Received: 10' }, steps: [{ title: 'expected: total is 5', error: { message: 'Received: 10' } }] }] }] }] }] }, { specFile: 'tests/demo.spec.ts', requirements: [{ id: 'R1', text: 'total', actual: '10' }] });
  assert.equal(result.problem, null);
  assert.equal(result.tests[0].outcome, 'red-unconfirmed');
});

test('a navigation timeout before the first expected step is environment-suspect', () => {
  const result = classifyReport({ suites: [{ specs: [{ title: 'navigation', file: 'tests/demo.spec.ts', tests: [{ projectName: 'main', annotations: [{ type: 'requirement', description: 'R1' }], results: [{ status: 'timedOut', error: { message: 'page.goto: Timeout 30000ms exceeded' }, steps: [{ title: 'page.goto' , error: { message: 'page.goto: Timeout 30000ms exceeded' } }] }] }] }] }] }, { specFile: 'tests/demo.spec.ts', requirements: [{ id: 'R1', text: 'total' }] });
  assert.equal(result.tests[0].outcome, 'environment-suspect');
});

test('a coloured assertion message is stored clean and matches the stated actual result', () => {
  const message = 'Error: expect(received).toBe(expected) failed\n\nExpected: \u001b[32m"5"\u001b[39m\nReceived: \u001b[31m"10"\u001b[39m';
  const result = classifyReport({ suites: [{ specs: [{ title: 'scenario', file: 'tests/demo.spec.ts', tests: [{ projectName: 'main', annotations: [{ type: 'requirement', description: 'R1' }], results: [{ status: 'failed', error: { message }, steps: [{ title: 'expected: total is 5', error: { message } }] }] }] }] }] }, { specFile: 'tests/demo.spec.ts', requirements: [{ id: 'R1', text: 'total', actual: '10' }] });
  assert.equal(result.tests[0].outcome, 'red-matches-ticket');
  assert.equal(result.tests[0].message.includes('\u001b'), false);
});

test('a run whose login project failed names the setup dependency', () => {
  const result = classifyReport(loginFailureReport, { cwd: fx.dir, specFile: 'tests/demo-1-cart-total.spec.ts', requirements });
  assert.equal(result.kind, 'dependency-failed');
  assert.match(result.problem, /Setup project "setup" failed at "authenticate"/);
  assert.equal(result.failure.project, 'setup');
  assert.equal(result.failure.file, 'tests/auth.setup.ts');
  assert.equal(result.failure.title, 'authenticate');
  assert.equal(result.failure.status, 'failed');
  assert.match(result.failure.location, /^tests\/auth\.setup\.ts:\d+$/);
});

test('setup failures report their location and expose only a masked first message line in test data environments', () => {
  const secret = 'fixture-secret-value';
  const report = {
    config: { rootDir: join(fx.dir, 'tests'), projects: [{ name: 'setup' }, { name: 'main' }] },
    suites: [{ specs: [
      { title: 'cart scenario', file: 'demo-1-cart-total.spec.ts', tests: [{ projectName: 'main', results: [] }] },
      { title: `authenticate ${secret}`, file: 'auth.setup.ts', tests: [{ projectName: 'setup', results: [{ status: 'failed', error: { message: `\u001b[31mlogin failed for ${secret}\u001b[0m\nCall log:\n  typed ${secret}`, location: { file: join(fx.dir, 'tests', 'auth.setup.ts'), line: 4 } } }] }] },
    ] }] };
  const failure = setupFailure(report, { cwd: fx.dir, specFile: 'tests/demo-1-cart-total.spec.ts', testDataOnly: true, secrets: { FIXTURE_USER: secret } });
  assert.deepEqual(failure, { project: 'setup', file: 'tests/auth.setup.ts', title: 'authenticate [masked]', status: 'failed', location: 'tests/auth.setup.ts:4', message: 'login failed for [masked]' });
  assert.doesNotMatch(JSON.stringify(failure), new RegExp(secret));
});

test('a timing out setup dependency is classified and its message is omitted outside test data environments', () => {
  const report = {
    config: { rootDir: join(fx.dir, 'tests'), projects: [{ name: 'setup' }, { name: 'main' }] },
    suites: [{ specs: [
      { title: 'cart scenario', file: 'demo-1-cart-total.spec.ts', tests: [{ projectName: 'main', results: [] }] },
      { title: 'authenticate', file: 'auth.setup.ts', tests: [{ projectName: 'setup', results: [{ status: 'timedOut', error: { message: 'login timed out\u001b[31m\nCall log:\n  typed hidden-value', location: { file: join(fx.dir, 'tests', 'auth.setup.ts'), line: 8 } } }] }] },
    ] }] };
  const failure = setupFailure(report, { cwd: fx.dir, specFile: 'tests/demo-1-cart-total.spec.ts', testDataOnly: false, secrets: { FIXTURE_USER: 'hidden-value' } });
  assert.deepEqual(failure, { project: 'setup', file: 'tests/auth.setup.ts', title: 'authenticate', status: 'timedOut', location: 'tests/auth.setup.ts:8' });
  const testDataFailure = setupFailure(report, { cwd: fx.dir, specFile: 'tests/demo-1-cart-total.spec.ts', testDataOnly: true, secrets: { FIXTURE_USER: 'hidden-value' } });
  assert.equal(testDataFailure.message, 'login timed out');
  assert.doesNotMatch(JSON.stringify(testDataFailure), /hidden-value/);
  const outside = setupFailure(JSON.parse(JSON.stringify(report).replace('"line":8', '"line":8,"column":1').replace(/"file":"[^"]*auth\.setup\.ts","line"/, '"file":"C:/elsewhere/auth.setup.ts","line"')), { cwd: fx.dir, specFile: 'tests/demo-1-cart-total.spec.ts' });
  assert.equal(outside.location, null);
  const classified = classifyReport(report, { cwd: fx.dir, specFile: 'tests/demo-1-cart-total.spec.ts', requirements, testDataOnly: false, secrets: { FIXTURE_USER: 'hidden-value' } });
  assert.equal(classified.kind, 'dependency-failed');
  assert.deepEqual(classified.failure, failure);
  assert.equal(classified.problem, 'Setup project "setup" failed at "authenticate"');
});

test('a failed seed project is reported when the requested scenario did not start', () => {
  const result = classifyReport({
    config: { rootDir: 'C:/repo/tests', projects: [{ name: 'seed' }, { name: 'scenario' }] },
    suites: [{ specs: [
      { title: 'scenario', file: 'cart.spec.ts', tests: [{ projectName: 'scenario', results: [] }] },
      { title: 'seed workspace', file: 'seed.setup.ts', tests: [{ projectName: 'seed', results: [{ status: 'failed' }] }] },
    ] }] },
  { cwd: 'C:/repo', specFile: 'tests/cart.spec.ts', requirements: [] });
  assert.equal(result.kind, 'dependency-failed');
  assert.equal(result.failure.project, 'seed');
  assert.equal(result.failure.title, 'seed workspace');
  assert.equal(result.problem, 'Setup project "seed" failed at "seed workspace"');
});

test('setup failure selection uses the last result and skips projects used by the requested spec', () => {
  const report = {
    config: { rootDir: 'C:/repo/tests' },
    suites: [{ specs: [
      { title: 'scenario', file: 'cart.spec.ts', tests: [{ projectName: 'main', results: [] }] },
      { title: 'same project failure', file: 'shared.setup.ts', tests: [{ projectName: 'main', results: [{ status: 'failed' }] }] },
      { title: 'recovered setup', file: 'auth.setup.ts', tests: [{ projectName: 'setup', results: [{ status: 'failed' }, { status: 'passed' }] }] },
      { title: 'seed workspace', file: 'seed.setup.ts', tests: [{ projectName: 'seed', results: [{ status: 'timedOut' }] }] },
    ] }] };
  const failure = setupFailure(report, { cwd: 'C:/repo', specFile: 'tests/cart.spec.ts' });
  assert.equal(failure.project, 'seed');
  assert.equal(failure.title, 'seed workspace');
  assert.equal(failure.status, 'timedOut');
});

test('a setup failure does not replace a conclusive scenario result or a higher priority report problem', () => {
  const report = {
    config: { rootDir: join(fx.dir, 'tests'), projects: [{ name: 'setup' }, { name: 'main' }] },
    suites: [{ specs: [
      { title: 'cart scenario', file: 'demo-1-cart-total.spec.ts', tests: [{ projectName: 'main', results: [{ status: 'passed' }] }] },
      { title: 'authenticate', file: 'auth.setup.ts', tests: [{ projectName: 'setup', results: [{ status: 'failed' }] }] },
    ] }] };
  const options = { cwd: fx.dir, specFile: 'tests/demo-1-cart-total.spec.ts', requirements };
  assert.equal(classifyReport(report, options).kind, null);
  assert.equal(classifyReport({ ...report, errors: [{ message: 'run broke' }] }, options).problem, 'Run level error: run broke');
});

test('a run level error is inconclusive', () => {
  const result = classifyReport({ ...report, errors: [{ message: 'boom' }] }, { cwd: fx.dir, specFile: 'tests/demo-1-cart-total.spec.ts', requirements });
  assert.match(result.problem, /boom/);
  assert.equal(result.kind, null);
  assert.equal(result.failure, null);
});

test('summarise counts per requirement', () => {
  const facts = classifyReport(report, { cwd: fx.dir, specFile: 'tests/demo-1-cart-total.spec.ts', requirements }).tests;
  const result = summarise({ tests: facts, requirements, kind: 'bug', confirmations: [] });
  assert.deepEqual(result.counts, { provedRed: 1, alreadyHolds: 1, gaps: 1, unconfirmed: 3, testBugs: 1 });
  assert.equal(result.verdict, 'partial');
  assert.deepEqual(result.requirements.find((item) => item.id === 'R1'), { id: 'R1', outcome: 'proved-red', confirmedBy: 'ticket' });
  for (const [answer, outcome, confirmedBy] of [['bug', 'proved-red', 'person'], ['test-wrong', 'test-bug', null], ['unsure', 'unconfirmed', null]]) {
    const confirmed = summarise({ tests: facts, requirements, kind: 'bug', confirmations: [confirmationFor(facts.find((fact) => fact.title === 'R2 quantity badge'), answer)] });
    assert.deepEqual(confirmed.requirements.find((item) => item.id === 'R2'), { id: 'R2', outcome, confirmedBy });
  }
});

test('a confirmation applies only to its failing step', () => {
  const tests = [{ title: 'R1 test', project: 'main', requirement: 'R1', outcome: 'red-unconfirmed', stepTitle: 'expected: old value', message: 'failure' }];
  const requirements = [{ id: 'R1', text: 'one requirement' }];
  const stale = summarise({ tests, requirements, kind: 'bug', confirmations: [{ ...confirmationFor(tests[0], 'bug'), step: 'expected: another value' }] });
  const legacy = summarise({ tests, requirements, kind: 'bug', confirmations: [{ title: 'R1 test', answer: 'bug' }] });
  assert.equal(stale.requirements[0].outcome, 'unconfirmed');
  assert.equal(legacy.requirements[0].outcome, 'unconfirmed');
});

test('a requirement with an already-holds fact and a gap fact is a gap', () => {
  const result = summarise({ tests: [
    { title: 'covered', requirement: 'R1', outcome: 'already-holds' },
    { title: 'uncovered', requirement: 'R1', outcome: 'gap' },
  ], requirements: [{ id: 'R1', text: 'one requirement' }], kind: 'bug', confirmations: [] });
  assert.deepEqual(result.requirements, [{ id: 'R1', outcome: 'gap', confirmedBy: null }]);
  assert.equal(result.counts.gaps, 1);
});

test('one unconfirmed test keeps its requirement unconfirmed beside a confirmed one', () => {
  const result = summarise({ tests: [
    { title: 'confirmed', project: 'main', requirement: 'R1', outcome: 'red-unconfirmed' },
    { title: 'still open', project: 'main', requirement: 'R1', outcome: 'red-unconfirmed' },
  ], requirements: [{ id: 'R1', text: 'one requirement' }], kind: 'bug', confirmations: [confirmationFor({ title: 'confirmed', project: 'main', message: null }, 'bug')] });
  assert.deepEqual(result.requirements, [{ id: 'R1', outcome: 'unconfirmed', confirmedBy: null }]);
});

test('verdicts', () => {
  const requirement = (id, outcome) => ({ title: id, requirement: id, outcome: outcome === 'proved-red' ? 'red-matches-ticket' : outcome });
  const summariseOutcomes = (kind, outcomes) => summarise({ tests: outcomes.map(([id, outcome]) => requirement(id, outcome)), requirements: outcomes.map(([id]) => ({ id, text: id })), kind, confirmations: [] }).verdict;
  assert.equal(summariseOutcomes('bug', [['R1', 'proved-red'], ['R2', 'already-holds']]), 'red-first');
  assert.equal(summariseOutcomes('bug', [['R1', 'proved-red'], ['R2', 'gap']]), 'partial');
  assert.equal(summariseOutcomes('bug', [['R1', 'already-holds'], ['R2', 'already-holds']]), 'partial');
  assert.equal(summarise({ tests: [requirement('R1', 'already-holds')], requirements: [{ id: 'R1', text: 'R1' }], kind: 'scenario', confirmations: [] }).verdict, 'holds');
  const confirmedScenario = summarise({ tests: [
    { title: 'R1', project: 'main', requirement: 'R1', outcome: 'red-unconfirmed' },
    requirement('R2', 'already-holds'),
  ], requirements: [{ id: 'R1', text: 'R1' }, { id: 'R2', text: 'R2' }], kind: 'scenario', confirmations: [confirmationFor({ title: 'R1', project: 'main', message: null }, 'bug')] });
  assert.equal(confirmedScenario.verdict, 'defect-found');
  assert.deepEqual(confirmedScenario.requirements[0], { id: 'R1', outcome: 'proved-red', confirmedBy: 'person' });
  assert.equal(summariseOutcomes('scenario', [['R1', 'unconfirmed']]), 'partial');
});

const oneTest = (result, requirement = { id: 'R1', text: 'total', actual: '10' }) => classifyReport({ suites: [{ specs: [{ title: 't', file: 'tests/demo.spec.ts', tests: [{ projectName: 'main', annotations: [{ type: 'requirement', description: 'R1' }], results: [result] }] }] }] }, { specFile: 'tests/demo.spec.ts', requirements: [requirement] }).tests[0];

test('a locator timeout in a setup step is a test bug, not the environment', () => {
  const message = "locator.click: Timeout 30000ms exceeded.\nCall log:\n  - waiting for getByRole('button', { name: 'Save' })";
  const fact = oneTest({ status: 'failed', errors: [{ message }], steps: [{ title: 'given: an open order', error: { message } }] });
  assert.equal(fact.outcome, 'test-bug');
});

test('a backend response timeout in a setup step is environment-suspect', () => {
  const message = 'page.waitForResponse: Timeout 10000ms exceeded while waiting for event "response"';
  const fact = oneTest({ status: 'failed', errors: [{ message }], steps: [{ title: 'given: a product', error: { message } }] });
  assert.equal(fact.outcome, 'environment-suspect');
});

test('a timed out test is judged by its specific error, not by how many errors Playwright attached', () => {
  const locator = "locator.click: Target page, context or browser has been closed\nCall log:\n  - waiting for getByRole('button')";
  const twoErrors = oneTest({ status: 'timedOut', errors: [{ message: 'Test timeout of 30000ms exceeded.' }, { message: locator }], steps: [] });
  const oneError = oneTest({ status: 'timedOut', errors: [{ message: locator }], steps: [] });
  assert.equal(twoErrors.outcome, oneError.outcome);
  assert.equal(twoErrors.outcome, 'test-bug');
  assert.equal(oneTest({ status: 'timedOut', errors: [{ message: 'Test timeout of 30000ms exceeded.' }], steps: [] }).outcome, 'environment-suspect');
});

test('a caught expected-step error is not proof when another error failed the test', () => {
  const caught = { message: 'Expected: 5\nReceived: 10', location: { file: 'demo.spec.ts', line: 10, column: 5 } };
  const helper = { message: "locator.fill: Timeout 5000ms exceeded.\n  - waiting for getByLabel('Qty')", location: { file: 'demo.spec.ts', line: 20, column: 5 } };
  const fact = oneTest({ status: 'failed', errors: [helper], steps: [{ title: 'expected: total is 5', error: caught }, { title: 'then: change qty', error: helper }] });
  assert.notEqual(fact.outcome, 'red-matches-ticket');
  assert.equal(fact.stepTitle, 'then: change qty');
});

test('an expected-step error that failed the test still proves the ticket', () => {
  const error = { message: 'Expected: 5\nReceived: 10', location: { file: 'demo.spec.ts', line: 10, column: 5 } };
  const fact = oneTest({ status: 'failed', errors: [{ message: `${error.message}\n\n  at demo.spec.ts:10:5`, location: error.location }], steps: [{ title: 'expected: total is 5', error }] });
  assert.equal(fact.outcome, 'red-matches-ticket');
});

test('a derived actual never self-confirms a matching red and is carried only when it matches', () => {
  const error = (received) => ({ status: 'failed', errors: [{ message: `Expected: 5\nReceived: ${received}` }], steps: [{ title: 'expected: total is 5', error: { message: `Expected: 5\nReceived: ${received}` } }] });
  const requirement = { id: 'R1', text: 'total', actual: '10', actualSource: 'derived', actualReasoning: 'The fixture sets the initial cart total.' };
  const matching = oneTest(error('10'), requirement);
  assert.equal(matching.outcome, 'red-unconfirmed');
  assert.deepEqual(matching.derivedActual, { value: '10', reasoning: 'The fixture sets the initial cart total.' });
  const different = oneTest(error('12'), requirement);
  assert.equal(different.outcome, 'red-unconfirmed');
  assert.equal(Object.hasOwn(different, 'derivedActual'), false);
  assert.equal(oneTest(error('10'), { ...requirement, actualSource: 'ticket' }).outcome, 'red-matches-ticket');
});

test('a locator that fails outside any step is a test bug even when the code next to it waits for a response', async () => {
  const spec = 'tests/locator-near-wait.spec.ts';
  writeFileSync(join(fx.dir, spec), `import { test, expect } from '@playwright/test';

test('a dialog looked up by a name it does not have', { annotation: { type: 'requirement', description: 'R1' } }, async ({ page }) => {
  await page.setContent('<div role="dialog"><h2>Edit item</h2><button>Save</button></div>');
  await expect(page.getByRole('dialog', { name: 'Edit item' })).toBeVisible({ timeout: 500 });
  const saved = page.waitForResponse((response) => response.url().endsWith('/items'));
  await page.getByRole('button', { name: 'Save' }).click();
  await saved;
});
`);
  try {
    const run = await runPlaywright({ cwd: fx.dir, profile, environment: 'local', spec, outDir, label: 'locator-near-wait', env: fx.env });
    assert.equal(run.problem, null);
    const result = classifyReport(JSON.parse(readFileSync(run.reportFile, 'utf8')), { cwd: fx.dir, specFile: spec, requirements });
    assert.equal(result.problem, null);
    assert.equal(result.tests[0].stepTitle, null);
    assert.equal(result.tests[0].outcome, 'test-bug');
  } finally {
    rmSync(join(fx.dir, spec), { force: true });
  }
});

test('simulated annotations add their description to the test fact only', () => {
  const report = {
    config: { rootDir: fx.dir },
    suites: [{ file: 'tests/demo-1-cart-total.spec.ts', specs: [{ title: 'R1 simulated total', file: 'tests/demo-1-cart-total.spec.ts', tests: [{ projectName: 'main', annotations: [{ type: 'requirement', description: 'R1' }, { type: 'simulated', description: 'patched the shipping response' }], results: [{ status: 'passed' }] }] }] }],
  };
  const { tests } = classifyReport(report, { cwd: fx.dir, specFile: 'tests/demo-1-cart-total.spec.ts', requirements });
  assert.deepEqual(tests[0].simulated, ['patched the shipping response']);
  const plain = classifyReport({ ...report, suites: [{ ...report.suites[0], specs: [{ ...report.suites[0].specs[0], tests: [{ ...report.suites[0].specs[0].tests[0], annotations: [{ type: 'requirement', description: 'R1' }] }] }] }] }, { cwd: fx.dir, specFile: 'tests/demo-1-cart-total.spec.ts', requirements }).tests[0];
  assert.equal(Object.hasOwn(plain, 'simulated'), false);
});
