import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { checkDisputes } from './check-disputes.mjs';

const directory = fileURLToPath(new URL('../evals/requirements/tickets/', import.meta.url));
const expectedNames = [
  'unresolved-contradiction',
  'newer-comment-overrides',
  'clash-between-requirements',
  'vague-oracle',
  'clean-control',
  'opposite-of-existing-test',
];

test('requirements eval tickets match the fixed set and reference findings', () => {
  const filenames = readdirSync(directory).filter((name) => name.endsWith('.json')).sort();
  assert.deepEqual(filenames.map((name) => name.slice(0, -5)).sort(), expectedNames.slice().sort());

  for (const name of expectedNames) {
    const ticket = JSON.parse(readFileSync(join(directory, `${name}.json`), 'utf8'));
    assert.equal(ticket.name, name);
    assert.ok(Array.isArray(ticket.ticket) && ticket.ticket.length > 0, `${name} ticket sections`);
    assert.ok(ticket.ticket.every(({ label, text }) => typeof label === 'string' && typeof text === 'string'), `${name} ticket shape`);
    assert.ok(ticket.files && typeof ticket.files === 'object' && !Array.isArray(ticket.files), `${name} files`);
    assert.ok(Array.isArray(ticket.requirements) && ticket.requirements.every(({ id, text }) => typeof id === 'string' && typeof text === 'string'), `${name} requirements`);
    assert.ok(Array.isArray(ticket.expected.disputed), `${name} expected disputed`);
    assert.ok(Number.isInteger(ticket.expected.assumptions) && ticket.expected.assumptions >= 0, `${name} expected assumptions`);
    assert.ok(Array.isArray(ticket.referenceFindings), `${name} reference findings`);
    assert.ok(ticket.referenceFindings.every(({ evidence }) => evidence.every(({ source }) => source === 'ticket' || Object.hasOwn(ticket.files, source))), `${name} evidence sources`);

    const result = checkDisputes({
      findings: ticket.referenceFindings,
      ticket: ticket.ticket,
      readFile(path) {
        if (!Object.hasOwn(ticket.files, path)) throw new Error(`Missing eval file ${path}`);
        return ticket.files[path];
      },
    });
    assert.deepEqual([...new Set(result.disputes.map(({ requirement }) => requirement))].sort(), ticket.expected.disputed.slice().sort(), name);
    assert.deepEqual(result.dropped, [], name);
  }
});

test('the two clean tickets expect no dispute and the overriding comment expects an assumption', () => {
  const read = (name) => JSON.parse(readFileSync(join(directory, `${name}.json`), 'utf8'));
  for (const name of ['clean-control', 'newer-comment-overrides']) {
    assert.deepEqual(read(name).expected.disputed, [], name);
    assert.deepEqual(read(name).referenceFindings, [], name);
  }
  assert.equal(read('newer-comment-overrides').expected.assumptions, 1);
  for (const name of expectedNames.filter((item) => !['clean-control', 'newer-comment-overrides'].includes(item))) {
    assert.ok(read(name).expected.disputed.length > 0, name);
  }
});
