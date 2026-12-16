import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertEvidenceSpec, expectedStepChanges, prBlock, readEvidence, validateBrief, writeRequirements } from './evidence.mjs';

test('validateBrief names each problem', () => {
  assert.ok(validateBrief({ reference: null, kind: 'chore', requirements: [] }).some((item) => item.includes('kind')));
  assert.ok(validateBrief({ reference: 'X', kind: 'bug', requirements: [{ id: 'R1', text: 'a' }, { id: 'R1', text: 'b' }] }).some((item) => item.includes('unique')));
  assert.ok(validateBrief({ reference: 'X', kind: 'bug', requirements: [{ id: 'r1', text: 'a' }] }).some((item) => item.includes('id')));
  assert.ok(validateBrief({ reference: 'X', kind: 'bug', requirements: [{ id: 'R1', text: 'one\ntwo' }] }).some((item) => item.includes('one line')));
  assert.ok(validateBrief({ reference: 'X', kind: 'bug', requirements: [{ id: 'R1', text: 'mail jan.kowalski@example.com gets a receipt' }] }).some((item) => item.includes('e-mail')));
  assert.ok(validateBrief({ reference: 'X', kind: 'bug', requirements: [{ id: 'R1', text: 'valid', actual: 'a@b.pl' }] }).some((item) => item.includes('e-mail')));
  assert.deepEqual(validateBrief({ reference: null, kind: 'scenario', requirements: [] }), []);
});

test('derived actuals require a source, a string value, and one safe reasoning line', () => {
  const brief = (requirement) => ({ reference: null, kind: 'scenario', requirements: [{ id: 'R1', text: 'result', ...requirement }] });
  assert.deepEqual(validateBrief(brief({ actual: '10' })), []);
  assert.deepEqual(validateBrief(brief({ actual: '10', actualSource: 'ticket' })), []);
  assert.deepEqual(validateBrief(brief({ actual: '10', actualSource: 'derived', actualReasoning: 'The saved fixture establishes this result.' })), []);
  for (const requirement of [
    { actualSource: 'guessed', actual: '10', actualReasoning: 'reason' },
    { actualSource: 'derived', actual: 10, actualReasoning: 'reason' },
    { actualSource: 'derived', actual: '10' },
    { actualSource: 'derived', actual: '10', actualReasoning: '' },
    { actualSource: 'derived', actual: '10', actualReasoning: '   ' },
    { actualSource: 'derived', actual: '10', actualReasoning: 'first\nsecond' },
    { actualSource: 'derived', actual: '10', actualReasoning: 'x'.repeat(301) },
    { actualSource: 'derived', actual: '10', actualReasoning: 'from user@example.com' },
    { actual: '10', actualReasoning: 'reason' },
    { actualSource: 'ticket', actual: '10', actualReasoning: 'reason' },
  ]) assert.ok(validateBrief(brief(requirement)).length, JSON.stringify(requirement));
});

test('validateBrief accepts needsSetup and rejects malformed or duplicate names', () => {
  assert.deepEqual(validateBrief({ reference: null, kind: 'scenario', requirements: [], needsSetup: ['seed', 'catalog'] }), []);
  for (const needsSetup of [null, 'seed', [''], ['seed', 2], ['seed', 'seed']]) {
    assert.ok(validateBrief({ reference: null, kind: 'scenario', requirements: [], needsSetup }).some((item) => item.includes('needsSetup')), `Expected needsSetup problem for ${JSON.stringify(needsSetup)}`);
  }
});

test('requirements rejects a needsSetup name absent from the profile without writing evidence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scenario-test-optional-requirements-'));
  const profile = { optionalSetup: { catalog: { provides: 'catalog' } } };
  try {
    assert.throws(() => writeRequirements(dir, { reference: null, kind: 'scenario', requirements: [], needsSetup: ['seed'] }, { profile }), /Unknown optional setup seed/);
    assert.equal(existsSync(join(dir, 'requirements.json')), false);
    assert.equal(existsSync(join(dir, 'evidence.json')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validateBrief accepts optional assumptions and questions and rejects invalid entries', () => {
  const valid = { reference: null, kind: 'scenario', requirements: [], assumptions: ['The saved cart is empty'], questions: ['Should tax be included?'] };
  assert.deepEqual(validateBrief(valid), []);
  for (const field of ['assumptions', 'questions']) {
    assert.ok(validateBrief({ ...valid, [field]: [''] }).some((item) => item.includes(field)));
    assert.ok(validateBrief({ ...valid, [field]: ['x'.repeat(301)] }).some((item) => item.includes(field)));
    assert.ok(validateBrief({ ...valid, [field]: ['contact user@example.com'] }).some((item) => item.includes(field)));
    assert.ok(validateBrief({ ...valid, [field]: 'not an array' }).some((item) => item.includes(field)));
  }
  assert.deepEqual(validateBrief({ reference: null, kind: 'scenario', requirements: [] }), []);
});

test('validateBrief accepts a dispute with actual and validates its question and sources', () => {
  const valid = { reference: null, kind: 'scenario', requirements: [{ id: 'R1', text: 'saved total', actual: '10', dispute: { question: 'Should it show 10 or 12?', sources: ['Description, line 2', 'tests/cart.spec.ts:8'] } }] };
  const withDispute = (dispute) => ({ ...valid, requirements: [{ ...valid.requirements[0], dispute }] });
  assert.deepEqual(validateBrief(valid), []);
  assert.deepEqual(validateBrief(withDispute({ question: 'Should it show 10 or 12?', sources: ['Description', 'Comment 1 (2026-01-05)', 'Summary', 'x'.repeat(200)] })), []);
  const question = 'Should it show 10 or 12?';
  for (const dispute of [
    null, {}, 'Should it show 10 or 12?',
    { sources: ['Description'] }, { question: '', sources: ['Description'] }, { question: 'Two\nlines?', sources: ['Description'] }, { question: 'Ask user@example.com?', sources: ['Description'] },
    { question }, { question, sources: 'Description' }, { question, sources: [] }, { question, sources: Array(5).fill('Description') },
    { question, sources: ['two\nlines'] }, { question, sources: ['x'.repeat(201)] }, { question, sources: ['user@example.com'] }, { question, sources: [''] }, { question, sources: [3] },
  ]) {
    const errors = validateBrief(withDispute(dispute));
    assert.ok(errors.length > 0 && errors.every((item) => item.startsWith('requirements[0] dispute')), JSON.stringify(dispute));
  }
});

test('evidence rejects a case-only spec path collision and names both paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scenario-test-identity-'));
  try {
    writeFileSync(join(dir, 'requirements.json'), JSON.stringify({ specFile: 'e2e/Cart.spec.ts' }));
    assert.throws(() => assertEvidenceSpec(dir, 'e2e/cart.spec.ts'), /e2e\/Cart\.spec\.ts.*e2e\/cart\.spec\.ts/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('expectedStepChanges lists a changed and a removed step and ignores an added one', () => {
  const before = [{ test: 'one', title: 'expected: a', hash: '1' }, { test: 'two', title: 'expected: b', hash: '2' }];
  const after = [{ test: 'one', title: 'expected: a', hash: '3' }, { test: 'three', title: 'expected: c', hash: '4' }];
  assert.deepEqual(expectedStepChanges(before, after), ['one > expected: a', 'two > expected: b']);
});

test('the pull request block uses the deciding fact and matches the plan example without test data', () => {
  const block = prBlock({ reference: 'DEMO-1', specFile: 'tests/demo-1-cart-total.spec.ts', red: { date: '2026-12-01T00:00:00Z', environment: 'local', commit: 'abc1234567890', tests: [{ title: 'R1 total already holds', requirement: 'R1', outcome: 'already-holds', stepTitle: 'expected: total already holds' }, { title: 'R1 total', requirement: 'R1', outcome: 'red-matches-ticket', stepTitle: 'expected: total is 5', message: 'Expected: "5"\nReceived: "10"' }, { title: 'R2 badge', requirement: 'R2', outcome: 'red-unconfirmed', stepTitle: 'expected: badge shows 3' }, { title: 'R4 empty cart', requirement: 'R4', outcome: 'already-holds' }, { title: 'R5 e-mail receipt', requirement: 'R5', outcome: 'gap', gapReason: 'needs a mailbox the tests cannot read' }, { title: 'R6 export', requirement: 'R6', outcome: 'red-unconfirmed', stepTitle: 'new: click Export' }] }, requirements: [{ id: 'R1', outcome: 'proved-red', confirmedBy: 'ticket' }, { id: 'R2', outcome: 'proved-red', confirmedBy: 'person' }, { id: 'R4', outcome: 'already-holds', confirmedBy: null }, { id: 'R5', outcome: 'gap', confirmedBy: null }, { id: 'R6', outcome: 'unconfirmed', confirmedBy: null }], green: null });
  assert.equal(block, `### Test first evidence (scenario-test)
Reference: DEMO-1
Spec: tests/demo-1-cart-total.spec.ts
Red run: 2026-12-01, environment local, commit abc1234
- R1 proved red at "expected: total is 5" (matches the ticket's actual result)
- R2 proved red at "expected: badge shows 3" (confirmed by a person)
- R4 already holds
- R5 not covered: needs a mailbox the tests cannot read
- R6 unconfirmed at "new: click Export"
Green run: not yet`);
  assert.equal(block.includes('Received'), false);
  assert.equal(block.includes('"10"'), false);
});

test('scenario evidence names its stated actual result', () => {
  const block = prBlock({ kind: 'scenario', reference: null, specFile: 'tests/cart-total.spec.ts', red: { date: '2026-12-01T00:00:00Z', environment: 'local', commit: null, tests: [{ requirement: 'R1', outcome: 'red-matches-ticket', stepTitle: 'expected: total is 5' }] }, requirements: [{ id: 'R1', outcome: 'proved-red', confirmedBy: 'ticket' }], green: null });
  assert.match(block, /^- R1 proved red at "expected: total is 5" \(matches the stated actual result\)$/m);
});

test('derived actual reasoning is printed for an open red and remains person-confirmed after confirmation', () => {
  const fact = { requirement: 'R1', outcome: 'red-unconfirmed', stepTitle: 'expected: total is 5', derivedActual: { value: '10', reasoning: 'The fixture has a 10 total after removal.' } };
  const base = { kind: 'bug', reference: 'X', specFile: 'tests/cart.spec.ts', red: { date: '2026-12-01T00:00:00Z', environment: 'local', commit: null, tests: [fact] }, requirements: [{ id: 'R1', outcome: 'unconfirmed' }], green: null };
  const open = prBlock(base);
  assert.match(open, /R1 unconfirmed.*derived actual "10"/);
  assert.match(open, /The fixture has a 10 total after removal\./);
  const confirmed = prBlock({ ...base, red: { ...base.red, tests: [{ ...fact, outcome: 'proved-red-person' }] }, requirements: [{ id: 'R1', outcome: 'proved-red', confirmedBy: 'person' }] });
  assert.match(confirmed, /confirmed by a person/);
  assert.match(confirmed, /derived actual "10"/);
  assert.match(confirmed, /The fixture has a 10 total after removal\./);
  assert.doesNotMatch(confirmed, /matches the ticket/);
});

test('the pull request block names optional setups left out immediately after Red run', () => {
  const evidence = { reference: 'X', specFile: 'tests/cart.spec.ts', red: { date: '2026-12-01T00:00:00Z', environment: 'local', commit: null, skippedSetup: ['seed', 'catalog'], tests: [] }, requirements: [], green: null };
  const block = prBlock(evidence);
  assert.match(block, /Red run: [^\n]+\nOptional setup left out: seed, catalog\nGreen run:/);
  assert.doesNotMatch(prBlock({ ...evidence, red: { ...evidence.red, skippedSetup: [] } }), /Optional setup left out:/);
  assert.doesNotMatch(prBlock({ ...evidence, red: { date: evidence.red.date, environment: 'local', commit: null, tests: [] } }), /Optional setup left out:/);
});

test('prBlock places non-empty provenance after requirements and before Green run', () => {
  const block = prBlock({ reference: null, specFile: 'tests/cart.spec.ts', red: { date: '2026-12-01T00:00:00Z', environment: 'local', commit: null, modifiedSetup: ['tests/auth setup.ts'], uncommittedTestFiles: ['tests/cart page.ts'], tests: [{ title: 'R1 total', requirement: 'R1', outcome: 'red-unconfirmed', simulated: ['patched shipping response'] }] }, requirements: [{ id: 'R1', outcome: 'unconfirmed' }], green: { date: '2026-12-02T00:00:00Z', environment: 'local', commit: null, result: 'green', modifiedSetup: ['tests/auth setup.ts'], uncommittedTestFiles: [] } });
  const setup = block.indexOf('Uncommitted setup files in the red run: tests/auth setup.ts');
  const page = block.indexOf('Other uncommitted test files in the red run: tests/cart page.ts');
  const simulated = block.indexOf('Simulated input in R1: patched shipping response');
  const green = block.indexOf('Green run:');
  assert.ok(setup >= 0 && setup < page && page < simulated && simulated < green);
  assert.ok(block.includes('Uncommitted setup files in the green run: tests/auth setup.ts'));
  assert.ok(!block.includes('Other uncommitted test files in the green run:'));
});

test('prBlock names the likely cause after the requirements, as a hypothesis', () => {
  const cause = { test: 'R1 total', project: 'chromium', summary: 'The check is strict,\nso 50 pays.', confidence: 'high', locations: [{ file: 'src/pricing.js', line: 5 }, { file: 'src/cart.js', line: 9 }], basis: ['b'], check: 'c' };
  const evidence = { reference: null, specFile: 'tests/cart.spec.ts', red: { date: '2026-12-01T00:00:00Z', environment: 'local', commit: null, tests: [{ title: 'R1 total', project: 'chromium', requirement: 'R1', outcome: 'red-matches-ticket', stepTitle: 'expected: total is 5' }], causes: [cause, { ...cause, test: 'renamed test', confidence: 'low', writtenAfterFix: true }] }, requirements: [{ id: 'R1', outcome: 'proved-red', confirmedBy: 'ticket' }], green: null };
  assert.deepEqual(prBlock(evidence).split('\n').slice(-3), [
    'Likely cause of R1 (hypothesis, high confidence): The check is strict, so 50 pays. See src/pricing.js:5, src/cart.js:9',
    'Likely cause of renamed test (hypothesis, low confidence, not independent): The check is strict, so 50 pays. See src/pricing.js:5, src/cart.js:9',
    'Green run: not yet',
  ]);
});

test('prBlock omits provenance lines for old evidence and empty arrays', () => {
  const block = prBlock({ reference: null, specFile: 'tests/cart.spec.ts', red: { date: '2026-12-01T00:00:00Z', environment: 'local', commit: null, modifiedSetup: [], uncommittedTestFiles: [], tests: [] }, requirements: [], green: { date: '2026-12-02T00:00:00Z', environment: 'local', commit: null, result: 'green', modifiedSetup: [], uncommittedTestFiles: [] } });
  assert.doesNotMatch(block, /Uncommitted setup files|Other uncommitted test files|Simulated input/);
});

test('a proved-red requirement names the red fact when an already-holds fact comes first', () => {
  const block = prBlock({ reference: 'X', specFile: 'spec.mjs', red: { date: '2026-12-01T00:00:00Z', environment: 'local', commit: null, tests: [{ requirement: 'R1', outcome: 'already-holds', stepTitle: 'step that held' }, { requirement: 'R1', outcome: 'red-matches-ticket', stepTitle: 'step that is red' }] }, requirements: [{ id: 'R1', outcome: 'proved-red', confirmedBy: 'ticket' }], green: null });
  assert.match(block, /R1 proved red at "step that is red"/);
});

test('requirements cannot be rewritten after a red run unless replaced', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scenario-test-evidence-'));
  try {
    const path = join(dir, 'evidence.json');
    const previous = { version: 1, red: { tests: [] }, confirmations: [{ title: 'old', answer: 'bug' }], green: { result: 'green' } };
    writeFileSync(path, JSON.stringify(previous));
    const brief = { reference: 'NEW-1', kind: 'bug', requirements: [{ id: 'R1', text: 'new requirement' }] };
    assert.throws(() => writeRequirements(dir, brief), /red run.*--replace/i);
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), previous);
    writeRequirements(dir, brief, { replace: true });
    assert.deepEqual(readEvidence(dir), { ...previous, red: null, confirmations: [], green: null, reference: 'NEW-1', kind: 'bug', requirements: [], counts: { provedRed: 0, alreadyHolds: 0, gaps: 0, unconfirmed: 0, testBugs: 0 }, verdict: 'partial' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
