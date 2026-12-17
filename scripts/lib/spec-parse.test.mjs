import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { expectedSteps, maskCode, simulatedAnnotations, stepsOf, testCalls } from './spec-parse.mjs';

const VALID = readFileSync(fileURLToPath(new URL('../__fixtures__/project/tests/demo-1-cart-total.spec.ts', import.meta.url)), 'utf8');

test('maskCode preserves source length and code in template expressions', () => {
  const source = 'const s = "test.only"; // test.skip\nconst t = `literal ${expect(1)} and ${`nested ${"test.only"}`}`;';
  const masked = maskCode(source);
  assert.equal(masked.length, source.length);
  assert.match(masked, /expect\(1\)/);
  assert.doesNotMatch(masked, /test\.only/);
  assert.doesNotMatch(masked, /test\.skip/);
});

test('testCalls reads tests and annotations, including modifier forms', () => {
  const calls = testCalls(VALID);
  assert.equal(calls.length, 7);
  assert.deepEqual(calls.map((call) => call.requirement), ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7']);
  assert.equal(calls[4].form, 'fixme');
  assert.equal(calls[4].gapReason, 'needs a mailbox the tests cannot read');
  const modifiers = testCalls("test.skip(true, 'later');\ntest.fixme();\ntest.only('x', () => {});");
  assert.deepEqual(modifiers.map(({ form, title }) => [form, title]), [['skip', null], ['fixme', null], ['only', 'x']]);
});

test('testCalls ignores method calls named test', () => {
  const source = `test('orders', async ({ request }) => {
    await test.step('expected: order URL matches', async () => {
      expect(/\\/api\\/orders\\/\\?$/.test(new URL(request.url()).pathname)).toBe(true);
      expect(pattern.test(value)).toBe(true);
    });
  });`;
  const calls = testCalls(source);
  assert.equal(calls.length, 1);
  assert.equal(stepsOf(calls[0].body).length, 1);
  assert.equal(stepsOf(calls[0].body)[0].title, 'expected: order URL matches');
});

test('testCalls and stepsOf handle trailing commas', () => {
  const source = `test(
    'R1 creates a new order',
    { annotation: [{ type: 'requirement', description: 'R1' }] },
    async ({ page }) => {
      await test.step('expected: a new order is created', async () => {
        expect(1).toBe(1);
      });
    },
  );`;
  const [call] = testCalls(source);
  assert.equal(testCalls(source).length, 1);
  assert.equal(call.title, 'R1 creates a new order');
  assert.equal(call.requirement, 'R1');
  assert.equal(call.bodyIsEmpty, false);
  const [step] = stepsOf(call.body);
  assert.equal(step.title, 'expected: a new order is created');
  assert.match(step.body, /expect\(1\)/);

  const stepWithComma = stepsOf(`await test.step(
    'expected: with trailing comma',
    async () => { expect(2).toBe(2); },
  );`);
  assert.equal(stepWithComma.length, 1);
  assert.match(stepWithComma[0].body, /expect\(2\)/);
});

test('stepsOf finds nested steps and classifies their title', () => {
  const steps = stepsOf("await test.step('open', async () => { await test.step('expected: total', async () => { expect(x).toBe(1); }); }); await test.step('new: click', async () => {});");
  assert.deepEqual(steps.map(({ title, kind }) => [title, kind]), [['open', 'other'], ['expected: total', 'expected'], ['new: click', 'new']]);
  assert.match(steps[1].body, /expect\(x\)/);
});

test('expectedSteps hashes LF and trimmed step lines', () => {
  const changed = VALID.replace("expect(app.total).toBe('5');", "expect(app.total).toBe( '5' );");
  const lf = expectedSteps(VALID);
  const crlf = expectedSteps(VALID.replace(/\n/g, '\r\n'));
  const edited = expectedSteps(changed);
  assert.equal(lf.length, 6);
  assert.deepEqual(crlf, lf);
  assert.notEqual(edited[0].hash, lf[0].hash);
});

test('expectedSteps hash is unchanged by a trailing comma', () => {
  const withoutComma = `test('orders', async () => {
    await test.step(
      'expected: an order is created',
      async () => { expect(1).toBe(1); }
    );
  });`;
  const withComma = `test('orders', async () => {
    await test.step(
      'expected: an order is created',
      async () => { expect(1).toBe(1); },
    );
  });`;
  assert.deepEqual(expectedSteps(withComma), expectedSteps(withoutComma));
});

test('a classic function is a test or step body, also when the body contains arrow functions', () => {
  const source = `test('R1 total', { tag: '@x' }, async function ({ page }, testInfo) {
    await test.step('expected: total', function () { expect([1].map((n) => { return n; })).toEqual([1]); });
  });
  test('named', async function named({ page } = {}): Promise<void> { expect(2).toBe(2); });
  test('empty', async function () {});`;
  const [total, named, empty] = testCalls(source);
  assert.equal(total.bodyIsEmpty, false);
  const [step] = stepsOf(total.body);
  assert.equal(step.title, 'expected: total');
  assert.match(step.body, /^ expect\(\[1\][\s\S]*toEqual\(\[1\]\); $/);
  assert.equal(named.body, ' expect(2).toBe(2); ');
  assert.equal(empty.bodyIsEmpty, true);
});

test('an arrow body that contains a classic function is read whole', () => {
  const [call] = testCalls("test('x', async () => { const f = function () { return 1; }; expect(f()).toBe(1); });");
  assert.match(call.body, /^ const f[\s\S]*toBe\(1\); $/);
});

test('annotation fields are read in either order', () => {
  const read = (annotation) => testCalls(`test('x', { annotation: ${annotation} }, async () => {});`)[0];
  assert.equal(read("{ type: 'requirement', description: 'R1' }").requirement, 'R1');
  assert.equal(read("{ description: 'R1', type: 'requirement' }").requirement, 'R1');
  const both = read("[\n  { description: 'no mailbox, yet', type: 'gap' },\n  { description: \"R2\", type: \"requirement\", },\n]");
  assert.equal(both.requirement, 'R2');
  assert.equal(both.gapReason, 'no mailbox, yet');
});

test('annotation fields are not mixed between objects or read from inside a string', () => {
  const read = (annotation) => testCalls(`test('x', { annotation: ${annotation} }, async () => {});`)[0];
  assert.equal(read("[{ type: 'requirement' }, { type: 'gap', description: 'later' }]").requirement, null);
  assert.equal(read("{ type: 'issue', description: \"type: 'requirement', description: 'R9'\" }").requirement, null);
  assert.equal(read("{ description: 'can\\'t read {mail}', type: 'gap' }").gapReason, "can't read {mail}");
});

test('annotation fields are read with quoted keys and plain template values', () => {
  const read = (annotation) => testCalls(`test('x', { annotation: ${annotation} }, async () => {});`)[0];
  assert.equal(read("{ 'type': 'requirement', 'description': 'R2' }").requirement, 'R2');
  assert.equal(read('{ "description": "R2", "type": "requirement" }').requirement, 'R2');
  assert.equal(read('{ type: `requirement`, description: `R2` }').requirement, 'R2');
  assert.equal(read("{ type: 'requirement', description: `R${n}` }").requirement, null);
  assert.equal(read("{ type: 'issue', description: \"'type': 'requirement', 'description': 'R9'\" }").requirement, null);
});

test('simulated annotations are found with quoted keys and keep their description check', () => {
  const found = (annotation) => simulatedAnnotations(`test('x', { annotation: ${annotation} }, async () => {});`).map(({ described }) => described);
  assert.deepEqual(found("{ 'type': 'simulated', 'description': 'patched' }"), [true]);
  assert.deepEqual(found("{ type: `simulated`, description: 'patched' }"), [true]);
  assert.deepEqual(found("{ type: 'simulated' }"), [false]);
  assert.deepEqual(found("{ type: 'simulated', description: ' ' }"), [false]);
  assert.deepEqual(found("{ type: 'simulated', description: note }"), [true]);
  assert.deepEqual(found("{ type: 'issue', description: \"type: 'simulated'\" }"), []);
});
