# Generated spec shape

Import Playwright's `test` function using the name `test`. Keep the spec an ordinary test in the repository's conventions, with these rules:

1. Put the source reference in a test tag when there is one, such as `PROJ-1234`. Never put source text in a tag.
2. Give every test an annotation naming the requirement it covers: `{ type: 'requirement', description: 'R2' }`.
3. Put every assertion for a ticket's expected result in a literal `expect` inside `test.step('expected: <one line>', ...)`. Do not hide the assertion in a helper.
4. Before an `expected:` step, assert outside it that the test is on the right page and looking at the record it created or selected. If the record's presence or absence is itself required, assert it inside the `expected:` step.
5. For a feature, put each UI action that does not exist yet inside `test.step('new: <one line>', ...)`.
6. Make a requirement that cannot be automated its own skipped test with a requirement annotation and a gap annotation. The gap test covers that requirement only. A requirement with a `dispute` in the brief is always such a gap, with gap description `disputed: <question>`, until a person answers the question; see the second example below.
7. Write a role and name locator only after reading that page's accessibility tree (the probe's `snapshot` or the browser tool's tree), and copy the role and name from the tree. A dialog with no name in the tree is found by its text: `page.getByRole('dialog').filter({ hasText: '<text the dialog shows>' })`.

A complete example:

```ts
import { test, expect } from '@playwright/test';

test('cart total after removing a line', { tag: '@PROJ-1234', annotation: [{ type: 'requirement', description: 'R1' }] }, async ({ page }) => {
  await page.goto('/cart');
  await expect(page.getByRole('heading', { name: 'Shopping cart' })).toBeVisible();
  await test.step('expected: total is 5', async () => {
    await expect(page.getByTestId('cart-total')).toHaveText('5');
  });
});

test.fixme('R2: receipt arrives by email', { annotation: [{ type: 'requirement', description: 'R2' }, { type: 'gap', description: 'mailbox is not available to the test' }] }, async () => {});
```

A disputed requirement, written as a gap until its question is answered:

```ts
test.fixme('R3: voucher field for guests', { annotation: [{ type: 'requirement', description: 'R3' }, { type: 'gap', description: 'disputed: A: hidden for guests or B: shown but disabled?' }] }, async () => {});
```

## Arranging a state

Use the first of these that can produce the state the test needs:

1. The product's API.
2. An existing helper or page object.
3. `page.route`, patching the smallest possible part of a real response, for input state only.
4. Otherwise make the requirement a gap.

For step 3, never patch the value under test or the response that computes it. Add `{ type: 'simulated', description: '<what and why>' }` to the test's annotations. Fetch the real response and change one field:

```ts
test('sold out product cannot be added', { annotation: [{ type: 'requirement', description: 'R3' }, { type: 'simulated', description: 'stock set to 0 in the product response, the API cannot sell a product out' }] }, async ({ page }) => {
  await page.route('**/api/products/7', async (route) => {
    const response = await route.fetch();
    const product = await response.json();
    await route.fulfill({ response, json: { ...product, stock: 0 } });
  });
  await page.goto('/products/7');
  await expect(page.getByRole('heading', { name: 'Blue mug' })).toBeVisible();
  await test.step('expected: the add button is disabled', async () => {
    await expect(page.getByRole('button', { name: 'Add to cart' })).toBeDisabled();
  });
});
```

## What check-spec enforces

`node "${CLAUDE_PLUGIN_ROOT}/scripts/check-spec.mjs" <spec-path> --requirements <requirements.json>` checks structure. It blocks `test.only`, `test.skip`, `test.fixme` except for the empty annotated gap form above, uncovered or doubly covered requirements, a test on a disputed requirement (`requirement-disputed`; the ids come from the `dispute` fields in the requirements file), unknown requirement IDs, tests without an `expected:` step, expected steps without an `expect`, snapshot assertions, a `simulated` annotation without a description, and a literal matching a value of a required environment variable. It warns about e-mail addresses and about a test that calls `page.route` or `context.route` without a `simulated` annotation. Review warnings as well as violations. A structurally valid assertion can still test nothing meaningful, so inspect each assertion line.
