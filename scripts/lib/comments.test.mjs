import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commentSections, formatComments } from './comments.mjs';

test('comments sort oldest first, are numbered in that order and keep the date as written', () => {
  const comments = [
    { author: 'B', created: '2026-01-05T23:30:00-08:00', body: 'second' },
    { author: 'A', created: '2026-01-04T23:30:00-08:00', body: 'first' },
    { author: 'C', created: '2026-01-06T12:00:00Z', body: 'third' },
  ];
  assert.deepEqual(commentSections(comments), {
    heading: 'Comments (3, oldest first):',
    sections: [
      { label: 'Comment 1 (2026-01-04)', author: 'A', text: 'first' },
      { label: 'Comment 2 (2026-01-05)', author: 'B', text: 'second' },
      { label: 'Comment 3 (2026-01-06)', author: 'C', text: 'third' },
    ],
  });
});

test('comments sort by their moments when timezone offsets reverse string order', () => {
  const result = commentSections([
    { author: 'Later', created: '2026-01-04T20:00:00-08:00', body: 'later moment' },
    { author: 'Earlier', created: '2026-01-05T00:00:00+14:00', body: 'earlier moment' },
  ]);
  assert.deepEqual(result.sections.map(({ label, text }) => [label, text]), [
    ['Comment 1 (2026-01-05)', 'earlier moment'],
    ['Comment 2 (2026-01-04)', 'later moment'],
  ]);
});

test('an invalid or missing date keeps the input order and labels without a date', () => {
  const result = commentSections([
    { author: 'Z', created: '2026-01-09T00:00:00Z', body: 'newest first in input' },
    { author: 'Y', created: 'not-a-date', body: 'plain' },
    { author: 'X', created: '2026-01-02T00:00:00Z', body: 'oldest last in input' },
  ]);
  assert.equal(result.heading, 'Comments (3, oldest first):');
  assert.deepEqual(result.sections.map(({ label, text }) => [label, text]), [
    ['Comment 1 (2026-01-09)', 'newest first in input'],
    ['Comment 2', 'plain'],
    ['Comment 3 (2026-01-02)', 'oldest last in input'],
  ]);
  assert.deepEqual(commentSections([{ body: 'b' }, { created: '2026-01-01T00:00:00Z', body: 'a' }]).sections.map(({ label }) => label), ['Comment 1', 'Comment 2 (2026-01-01)']);
  assert.deepEqual(commentSections([
    { created: '2026-01-09T00:00:00Z', body: 'newer' },
    { created: '2026-01-02T00:00:00Z', body: 'older' },
    { created: '', body: 'undated' },
  ]).sections.map(({ text }) => text), ['newer', 'older', 'undated']);
});

test('formatComments joins the heading and one block per comment with blank lines', () => {
  assert.equal(formatComments([
    { author: 'B', created: '2026-01-06T00:00:00Z', body: 'Use the new total.' },
    { author: 'A', created: '2026-01-05T00:00:00Z', body: 'Keep the saved total.' },
  ]), 'Comments (2, oldest first):\n\nComment 1 (2026-01-05), A: Keep the saved total.\n\nComment 2 (2026-01-06), B: Use the new total.');
  assert.equal(formatComments([{ author: '', body: '' }]), 'Comments (1, oldest first):\n\nComment 1: ');
  assert.equal(formatComments([{ created: '2026-01-05T00:00:00Z', body: 'No author.' }]), 'Comments (1, oldest first):\n\nComment 1 (2026-01-05): No author.');
  assert.equal(formatComments([], 0), '');
  assert.equal(formatComments([]), '');
});

test('heading reports a server total larger than the received comments', () => {
  const comments = Array.from({ length: 3 }, (_, index) => ({ author: `User ${index + 1}`, created: '', body: `Body ${index + 1}` }));
  const result = commentSections(comments, 8);
  assert.equal(result.heading, 'Comments (last 3 of 8, oldest first, 5 not read):');
  assert.deepEqual(result.sections.map(({ label }) => label), ['Comment 1', 'Comment 2', 'Comment 3']);
  assert.equal(commentSections(comments, 2).heading, 'Comments (3, oldest first):');
});

test('comments keep the last thirty, numbered among all received', () => {
  const comments = Array.from({ length: 31 }, (_, index) => ({ author: `User ${index + 1}`, created: `2026-01-01T00:${String(index).padStart(2, '0')}:00Z`, body: `Body ${index + 1}` }));
  const result = commentSections(comments, 41);
  assert.equal(result.heading, 'Comments (last 30 of 41, oldest first, 11 not read):');
  assert.equal(result.sections.length, 30);
  assert.deepEqual(result.sections[0], { label: 'Comment 2 (2026-01-01)', author: 'User 2', text: 'Body 2' });
  assert.deepEqual(result.sections.at(-1), { label: 'Comment 31 (2026-01-01)', author: 'User 31', text: 'Body 31' });
  assert.equal(commentSections(comments).heading, 'Comments (last 30 of 31, oldest first, 1 not read):');
  assert.equal(commentSections(comments.slice(0, 30)).heading, 'Comments (30, oldest first):');
});
