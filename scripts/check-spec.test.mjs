import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkSpec } from './check-spec.mjs';
import { copyFixture } from './__fixtures__/copy-fixture.mjs';

const VALID = readFileSync(fileURLToPath(new URL('./__fixtures__/project/tests/demo-1-cart-total.spec.ts', import.meta.url)), 'utf8');
const R = ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7'];
const rules = (source, extras = {}) => checkSpec(source, { requirements: R, secrets: {}, ...extras }).violations.map(({ rule }) => rule);
const insideR1 = (statement) => VALID.replace("    expect(app.page).toBe('cart');", `    expect(app.page).toBe('cart');\n    ${statement}`);
const without = (title) => VALID.replace(new RegExp(`  test\\('${title}[\\s\\S]*?\\n  \\}\\);\\n`), '');
const gapFor = (id) => `\ntest.fixme('${id} gap', { annotation: [{ type: 'requirement', description: '${id}' }, { type: 'gap', description: 'cannot automate' }] }, async () => {});\n`;
const gapWithoutGapAnnotation = VALID.replace(", { type: 'gap', description: 'needs a mailbox the tests cannot read' }", '');
const gapWithBody = (body) => VALID.replace('async () => {});', `async () => { ${body} });`);
const expectedBodyOfR4 = (body) => VALID.replace("expect(app.emptyMessage).toBe('Your cart is empty');", body);

test('the fixture spec passes', () => assert.deepEqual(rules(VALID), []));
test('the same spec with CRLF line endings passes', () => assert.deepEqual(rules(VALID.replace(/\n/g, '\r\n')), []));
test('each forbidden construction gives exactly its rule', () => {
  const cases = [
    [VALID.replace("test('R1", "test.only('R1"), 'only'],
    [VALID.replace("test('R1", "test.skip('R1"), 'skip'],
    [VALID + "\ntest.describe.only('x', () => {});\n", 'only'],
    [insideR1("test.skip(true, 'later');"), 'skip'],
    [insideR1('test.fixme();'), 'fixme-form'],
    ["test.fixme('whole file');\n" + VALID, 'fixme-form'],
    [gapWithoutGapAnnotation, 'fixme-form'],
    [gapWithBody('await page.goto("/");'), 'fixme-form'],
    [without('R4 empty cart message'), 'requirement-uncovered'],
    [VALID + gapFor('R1'), 'requirement-test-and-gap'],
    [VALID.replace("description: 'R7'", "description: 'R9'"), 'requirement-unknown'],
    [VALID.replace("{ type: 'requirement', description: 'R4' }", ''), 'test-without-requirement'],
    [VALID.replace("'expected: empty cart message'", "'check the message'"), 'no-expected-step'],
    [expectedBodyOfR4('// expect(app.emptyMessage).toBe("x")'), 'expected-step-without-expect'],
    [expectedBodyOfR4("const note = 'expect(1).toBe(1)';"), 'expected-step-without-expect'],
    [expectedBodyOfR4('await expect(page).toHaveScreenshot();'), 'snapshot-assertion'],
    [expectedBodyOfR4("expect(text).toMatchSnapshot('a.txt');"), 'snapshot-assertion'],
    [VALID + "\nexpect(page).toHaveScreenshot();\n", 'snapshot-assertion'],
  ];
  for (const [source, expectedRule] of cases) {
    const actual = rules(source);
    if (expectedRule === 'requirement-unknown') assert.deepEqual(actual.sort(), ['requirement-unknown', 'requirement-uncovered'].sort());
    else assert.deepEqual(actual, [expectedRule], `${expectedRule}: ${actual.join(', ')}`);
  }
});
test('a literal equal to a required variable is blocked by name, never by value', () => {
  const source = VALID.replace("console.log('FIXTURE-LEAK-TOKEN');", "console.log('hunter2-value');");
  const result = checkSpec(source, { requirements: R, secrets: { E2E_USER_PASSWORD: 'hunter2-value' } });
  const violation = result.violations.find(({ rule }) => rule === 'secret-literal');
  assert.ok(violation);
  assert.match(violation.message, /E2E_USER_PASSWORD/);
  assert.doesNotMatch(violation.message, /hunter2-value/);
});
test('an e-mail address is a warning, not a violation', () => {
  const result = checkSpec(VALID.replace('FIXTURE-LEAK-TOKEN', 'alice@example.com'), { requirements: R, secrets: {} });
  assert.deepEqual(result.violations, []);
  assert.ok(result.warnings.some(({ rule }) => rule === 'email'));
});
test('forbidden words inside a string or a comment are not code', () => {
  const source = `${VALID}\n// test.only is forbidden here\nconst note = 'test.skip and toHaveScreenshot';\n`;
  assert.deepEqual(rules(source), []);
});
test('describe blocks and hooks are not tests', () => {
  const source = `import { test } from '@playwright/test';\ntest.describe('outer', () => { test.beforeEach(async () => {});\n${VALID}\n});`;
  assert.deepEqual(rules(source), []);
});
test('expect.soft and expect.poll count as an expect', () => {
  const source = expectedBodyOfR4('await expect.soft(app.emptyMessage).toBeTruthy(); await expect.poll(() => true).toBe(true);');
  assert.deepEqual(rules(source), []);
});

test('a disputed requirement with a test must be a gap, including only and skip tests', () => {
  for (const source of [VALID, VALID.replace("test('R1", "test.only('R1"), VALID.replace("test('R1", "test.skip('R1")]) {
    const result = checkSpec(source, { requirements: R, disputed: ['R1'] });
    const violation = result.violations.find(({ rule }) => rule === 'requirement-disputed');
    assert.ok(violation);
    assert.equal(violation.message, 'Requirement R1 is disputed; make it a gap until its question is answered');
  }
  assert.deepEqual(rules(without('R1 total after removing a line') + gapFor('R1'), { disputed: ['R1'] }), []);
  assert.ok(rules(VALID + gapFor('R1'), { disputed: ['R1'] }).includes('requirement-disputed'));
  assert.deepEqual(rules(VALID, { disputed: [] }), []);
  const quoted = `test('badge', { annotation: { 'type': 'requirement', 'description': 'R2' } }, async () => {
  await test.step('expected: badge shows 3', async () => {
    expect(3).toBe(3);
  });
});
`;
  assert.ok(rules(without('R2 quantity badge') + quoted, { disputed: ['R2'] }).includes('requirement-disputed'));
});

test('simulated annotations require a non-empty description and route calls require the annotation', () => {
  const missingDescription = VALID.replace("{ type: 'requirement', description: 'R1' }", "{ type: 'requirement', description: 'R1' }, { type: 'simulated' }");
  assert.ok(checkSpec(missingDescription, { requirements: R }).violations.some(({ rule }) => rule === 'simulated-description'));
  const routeWithoutAnnotation = insideR1("await page.route('**/shipping', route => route.continue());");
  assert.ok(checkSpec(routeWithoutAnnotation, { requirements: R }).warnings.some(({ rule }) => rule === 'route-without-simulated'));
  const annotated = routeWithoutAnnotation.replace("{ type: 'requirement', description: 'R1' }", "{ type: 'requirement', description: 'R1' }, { type: 'simulated', description: 'change the shipping response' }");
  assert.ok(!checkSpec(annotated, { requirements: R }).warnings.some(({ rule }) => rule === 'route-without-simulated'));
});
test('the CLI names a secret variable and never prints its value', () => {
  const fx = copyFixture();
  try {
    const specPath = join(fx.dir, 'tests', 'secret.spec.ts');
    const requirementsPath = join(fx.dir, 'requirements.json');
    writeFileSync(specPath, VALID.replace('FIXTURE-LEAK-TOKEN', 'fixture-user-value'));
    writeFileSync(requirementsPath, JSON.stringify({ requirements: R.map((id) => ({ id })) }));
    const cli = fileURLToPath(new URL('./check-spec.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [cli, 'tests/secret.spec.ts', '--requirements', 'requirements.json'], { cwd: fx.dir, env: fx.env, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /FIXTURE_USER/);
    assert.doesNotMatch(result.stdout + result.stderr, /fixture-user-value/);
  } finally {
    fx.cleanup();
  }
});

test('the CLI loads disputed requirement ids from the requirements file', () => {
  const fx = copyFixture();
  try {
    const requirementsPath = join(fx.dir, 'requirements.json');
    writeFileSync(requirementsPath, JSON.stringify({ requirements: R.map((id) => ({ id, ...(id === 'R1' ? { dispute: { question: 'Should the total be 5 or 10?', sources: ['Description'] } } : {}) })) }));
    const cli = fileURLToPath(new URL('./check-spec.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [cli, 'tests/demo-1-cart-total.spec.ts', '--requirements', 'requirements.json'], { cwd: fx.dir, env: fx.env, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.ok(JSON.parse(result.stdout).violations.some(({ rule, message }) => rule === 'requirement-disputed' && message === 'Requirement R1 is disputed; make it a gap until its question is answered'));
  } finally { fx.cleanup(); }
});
