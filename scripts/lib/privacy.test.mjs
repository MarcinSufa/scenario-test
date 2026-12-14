import assert from 'node:assert/strict';
import { test } from 'node:test';
import { maskCredentials, maskDeep } from './privacy.mjs';

test('a known secret value is masked even without a recognisable label', () => {
  const { text, masked } = maskCredentials('Expected: "x"\nReceived: "hunter2-value"', { E2E_USER_PASSWORD: 'hunter2-value' });
  assert.equal(text, 'Expected: "x"\nReceived: "[masked]"');
  assert.equal(masked, 1);
});

test('a quoted secret with a space is masked whole', () => {
  assert.equal(maskCredentials('password: "two words"').text, 'password: [masked]');
  assert.doesNotMatch(maskCredentials('login failed for two words', { P: 'two words' }).text, /words/);
});

test('masking structured data keeps it valid JSON and leaves media links alone', () => {
  const card = { errors: ['Error: token: abc123'], source: ['const a = "s3cret-value";'], videoHrefs: ['media/t1/video-1.webm'], nested: [{ message: 's3cret-value' }], line: 4 };
  const masked = maskDeep(card, { P: 's3cret-value' });
  assert.deepEqual(JSON.parse(JSON.stringify(masked)), masked);
  assert.deepEqual(masked.errors, ['Error: token: [masked]']);
  assert.deepEqual(masked.source, ['const a = "[masked]";']);
  assert.deepEqual(masked.nested, [{ message: '[masked]' }]);
  assert.deepEqual(masked.videoHrefs, ['media/t1/video-1.webm']);
  assert.equal(masked.line, 4);
});

test('a value glued to an already masked one is masked, and source code after it is kept', () => {
  for (const tail of ['")superSecretValue', '`)superSecretValue']) {
    assert.doesNotMatch(maskCredentials(`token=KNOWNSECRET${tail}`, { key: 'KNOWNSECRET' }).text, /superSecretValue/, tail);
  }
  const code = (token) => `expect(page.getByText('token: ${token}')).toHaveText('password: ${token}', { timeout: 5 });`;
  assert.equal(maskCredentials(code('KNOWNSECRET'), { key: 'KNOWNSECRET' }).text, code('[masked]'));
});
