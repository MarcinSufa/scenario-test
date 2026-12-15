import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainFailure } from '../../reporter/evidence.ts';

test('a value check that failed names both values', () => {
  const error = `Error: expect(locator).toHaveValue(expected) failed

Locator:  getByRole('dialog').getByTestId('load-time-to-job').getByRole('textbox')
Expected: "25"
Received: "15"
Timeout:  10000ms`;
  assert.equal(plainFailure(error), 'The app showed "15", the test expected "25".');
});

test('an element that never showed up says so, with the wait', () => {
  const error = `Error: expect(locator).toBeVisible() failed

Locator: getByRole('button', { name: 'Save' })
Expected: visible
Received: <element(s) not found>
Timeout: 5000ms`;
  assert.equal(plainFailure(error), 'Nothing on the page matched the element this step looks for within 5 s.');
});

test('an action that timed out names the action', () => {
  const error = `TimeoutError: locator.click: Timeout 10000ms exceeded.
Call log:
  - waiting for getByRole('button', { name: 'Save' })`;
  assert.equal(plainFailure(error), 'The click could not happen within 10 s: the element was missing or not ready.');
});

test('a test that ran out of time says so', () => {
  assert.equal(plainFailure('Test timeout of 30000ms exceeded.'), 'The test ran out of time after 30 s.');
});

test('any other error keeps its first line without the error class', () => {
  assert.equal(plainFailure('\nError: order 12 was not saved\n    at helper.ts:4'), 'order 12 was not saved');
});
