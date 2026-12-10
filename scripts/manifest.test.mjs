import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const version = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')).version;

test('package.json and its lock carry the plugin version', () => {
  const plugin = version('../.claude-plugin/plugin.json');
  assert.equal(version('../package.json'), plugin);
  assert.equal(version('../package-lock.json'), plugin);
});
