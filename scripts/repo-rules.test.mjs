import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

test('no tracked text file holds an em dash or an en dash', () => {
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter((f) => /\.(md|mjs|json|ts|yml)$/.test(f) && f !== 'package-lock.json');
  const hits = files.filter((f) => /[\u2013\u2014]/.test(readFileSync(f, 'utf8')));
  assert.deepEqual(hits, []);
});
