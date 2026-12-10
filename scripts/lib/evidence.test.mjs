import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
