import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import fs, { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path, { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { copyFixture } from '../__fixtures__/copy-fixture.mjs';
import { markdownReport } from '../pr-artifact.mjs';
import { singleFile } from '../single-file.mjs';
import { resolveBrand } from './branding.mjs';
import { playwrightProblem, targetProjectsToRecord, runPlaywright, specFilterPattern } from './playwright-run.mjs';

const fx = copyFixture();
after(() => fx.cleanup());

const profile = JSON.parse(readFileSync(join(fx.dir, '.scenario-test', 'profile.json'), 'utf8'));
const outDir = join(fx.dir, 'artifacts');
mkdirSync(outDir, { recursive: true });

function allTests(report) {
  const tests = [];
  function visit(suites) {
    for (const suite of suites || []) {
      for (const spec of suite.specs || []) tests.push({ ...spec, tests: spec.tests || [] });
      visit(suite.suites);
    }
  }
  visit(report.suites);
  return tests;
}

function byTitle(tests, title) {
  const spec = tests.find((item) => item.title === title);
  assert.ok(spec, `missing test ${title}`);
  return spec;
}

test('the Playwright spec filter matches only the exact relative or absolute path', () => {
  const pattern = new RegExp(specFilterPattern(fx.dir, 'tests/cart.spec.ts'));
  assert.equal(pattern.test('tests/cart.spec.ts'), true);
  assert.equal(pattern.test(join(fx.dir, 'tests', 'cart.spec.ts')), true);
  assert.equal(pattern.test(join(fx.dir, 'tests', 'tests', 'cart.spec.ts')), false);
});

test('a run writes a new report and a log, with no retry', async () => {
  const protectedResult = join(fx.dir, 'test-results', 'error-context.md');
  mkdirSync(join(fx.dir, 'test-results'), { recursive: true });
  writeFileSync(protectedResult, 'saved failure context');
  const r = await runPlaywright({ cwd: fx.dir, profile, environment: 'local', spec: 'tests/demo-1-cart-total.spec.ts', outDir, label: 'red', env: fx.env });
  assert.equal(r.problem, null);
  assert.equal(r.exitCode, 1);
  const tests = allTests(JSON.parse(readFileSync(r.reportFile, 'utf8')));
  assert.equal(tests.filter((spec) => spec.tests.some((item) => item.projectName === 'main')).length, 7);
  assert.equal(byTitle(tests, 'R7 passes only on a retry').tests[0].results.length, 1);
  assert.match(readFileSync(r.logFile, 'utf8'), /R1 total after removing a line/);
  assert.ok(existsSync(join(outDir, r.reportFile.split(/[\\/]/).at(-1).replace('.report.json', '') + '-artifacts')));
  assert.equal(readFileSync(protectedResult, 'utf8'), 'saved failure context');
});

test('a failing run writes a private dashboard with generic evidence and no trace', async () => {
  const spec = 'tests/dashboard-failure.spec.ts';
  writeFileSync(join(fx.dir, spec), `import { test, expect } from '@playwright/test';\n\ntest('account api_key=credentialvalue123456', async ({}, testInfo) => {\n  await test.step('submit token=stepsecret123456789', async () => {\n    await testInfo.attach('failure-screen', { body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jqWQAAAAASUVORK5CYII=', 'base64'), contentType: 'image/png' });\n    await testInfo.attach('private-data', { body: Buffer.from('private attachment bytes'), contentType: 'text/plain' });\n    await testInfo.attach('trace', { body: Buffer.from('private trace bytes'), contentType: 'application/zip' });\n    expect('actual').toBe('expected token=errorsecret123456789');\n  });\n});\n`);
  const r = await runPlaywright({ cwd: fx.dir, profile, environment: 'local', spec, outDir, label: 'dashboard-failure', env: fx.env });
  assert.equal(r.problem, null);
  assert.equal(r.exitCode, 1);
  const expectedDashboard = join(r.reportFile.replace(/\.report\.json$/, '-dashboard'), 'index.html');
  assert.equal(r.dashboardFile, expectedDashboard);
  assert.ok(existsSync(expectedDashboard));
  const html = readFileSync(expectedDashboard, 'utf8');
  assert.match(html, /account api_key=\[masked\]/);
  assert.match(html, /submit token=\[masked\]/);
  assert.match(html, /token=\[masked\]/);
  assert.match(html, /Failing step/);
  assert.doesNotMatch(html, /credentialvalue123456|stepsecret123456789|errorsecret123456789/);
  const visiblePage = html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, '');
  assert.doesNotMatch(visiblePage, /cart|shopper|empty cart|missing.*checkpoint/i);
  const files = [];
  function collect(dir) {
    for (const item of readdirSync(dir)) {
      const path = join(dir, item);
      if (statSync(path).isDirectory()) collect(path);
      else files.push(path);
    }
  }
  collect(expectedDashboard.replace(/[\\/]index\.html$/, ''));
  assert.ok(files.some((file) => file.endsWith('image-1.png')));
  assert.equal(files.some((file) => file.includes('private-data')), false);
  assert.equal(files.some((file) => file.endsWith('.zip') || file.includes('trace')), false);
});

test('the dashboard masks a required variable by its value and keeps its embedded data parseable', async () => {
  const spec = 'tests/dashboard-secret.spec.ts';
  writeFileSync(join(fx.dir, spec), `import { test, expect } from '@playwright/test';\n\ntest('login as the fixture user', async () => {\n  await test.step('expected: the user name is shown', async () => {\n    expect('fixture-user-value', 'token: abc123').toBe('someone else');\n  });\n});\n`);
  const r = await runPlaywright({ cwd: fx.dir, profile, environment: 'local', spec, outDir, label: 'dashboard-secret', env: fx.env });
  assert.equal(r.problem, null);
  const html = readFileSync(r.dashboardFile, 'utf8');
  assert.doesNotMatch(html, /fixture-user-value/);
  const blocks = [...html.matchAll(/<script type="application\/json" class="scn-data">([\s\S]*?)<\/script>/g)];
  assert.ok(blocks.length > 0);
  for (const [, json] of blocks) assert.doesNotThrow(() => JSON.parse(json));
});

test('the dashboard header ignores shop variables left in the environment by another tool', async () => {
  const spec = 'tests/dashboard-foreign-env.spec.ts';
  writeFileSync(join(fx.dir, spec), `import { test, expect } from '@playwright/test';\n\ntest('a plain failure', async () => {\n  expect(1).toBe(2);\n});\n`);
  const env = { ...fx.env, TOOLSHOP_URL: 'http://foreign-ui.example', TOOLSHOP_API_URL: 'http://foreign-api.example' };
  const r = await runPlaywright({ cwd: fx.dir, profile, environment: 'local', spec, outDir, label: 'dashboard-foreign-env', env });
  assert.equal(r.problem, null);
  assert.doesNotMatch(readFileSync(r.dashboardFile, 'utf8'), /foreign-ui\.example|foreign-api\.example/);
});

test('a run records video for the tested project even when the repo config does not, and leaves no file behind', async () => {
  const spec = 'tests/dashboard-video.spec.ts';
  writeFileSync(join(fx.dir, spec), `import { test, expect } from '@playwright/test';\n\ntest('page shows a heading', async ({ page }) => {\n  await page.setContent('<h1>hello</h1>');\n  await expect(page.locator('h1')).toHaveText('goodbye', { timeout: 500 });\n});\n`);
  const before = readdirSync(fx.dir).sort();
  const r = await runPlaywright({ cwd: fx.dir, profile, environment: 'local', spec, outDir, label: 'dashboard-video', env: fx.env });
  assert.equal(r.problem, null);
  assert.equal(r.exitCode, 1);
  const dashboardDir = r.dashboardFile.replace(/[\\/]index\.html$/, '');
  const media = readdirSync(join(dashboardDir, 'media'), { recursive: true }).map(String);
  const videoFile = media.find((file) => file.endsWith('.webm'));
  assert.ok(videoFile, `no video in ${media.join(', ')}`);
  if (spawnSync('ffprobe', ['-version']).status === 0) {
    const rate = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate', '-of', 'csv=p=0', join(dashboardDir, 'media', videoFile)]).stdout.toString().trim();
    assert.equal(rate, '10/1', 'the dashboard video was not re-encoded at 10 fps');
  }
  const html = readFileSync(r.dashboardFile, 'utf8');
  assert.match(html, /<video/);
  assert.doesNotMatch(html, /could not be read/);
  assert.match(html, /setContent/);
  assert.deepEqual(readdirSync(fx.dir).sort(), before);
});

test('a failing ordinary test gets the same card as a cart test: steps, video chapters, the requirement from the evidence folder, figures and fix prompt', async () => {
  const spec = 'tests/dashboard-steps.spec.ts';
  writeFileSync(join(fx.dir, spec), [
    "import { test, expect } from '@playwright/test';",
    '',
    "test('saving keeps the heading', { tag: '@PROJ-1', annotation: [{ type: 'requirement', description: 'R1' }] }, async ({ page }) => {",
    "  await test.step('open the page', async () => {",
    "    await page.setContent('<h1>hello</h1>');",
    "    await test.info().attach('screenshot', { body: await page.screenshot(), contentType: 'image/png' });",
    '  });',
    "  await test.step('expected: the heading says goodbye', async () => {",
    "    expect(await page.locator('h1').textContent()).toBe('goodbye');",
    '  });',
    "  await test.step('close the page', async () => {",
    '    await page.close();',
    '  });',
    '});',
    '',
  ].join('\n'));
  mkdirSync(outDir, { recursive: true });
  const requirementsFile = join(outDir, 'requirements.json');
  writeFileSync(requirementsFile, JSON.stringify({ reference: 'PROJ-1', kind: 'bug', requirements: [{ id: 'R1', text: 'After saving, the heading says goodbye' }] }));
  const r = await runPlaywright({ cwd: fx.dir, profile, environment: 'local', spec, outDir, label: 'dashboard-steps', env: fx.env });
  assert.equal(r.problem, null);
  const html = readFileSync(r.dashboardFile, 'utf8');
  const article = html.slice(html.indexOf('<article'), html.lastIndexOf('</article>'));
  assert.equal((html.match(/<article/g) || []).length, 1, 'the passed setup test gets no card');
  assert.match(article, /After saving, the heading says goodbye/);
  assert.match(article, /R1/);
  assert.match(article, /class="cps"/);
  assert.match(article, /open the page[\s\S]*expected: the heading says goodbye[\s\S]*close the page/);
  assert.match(article, /Not reached/);
  assert.match(article, /class="mark /);
  assert.doesNotMatch(article, /class="chapters"/, 'the step table already lists every step with its video time');
  assert.match(article, /class="vid vid--steps"/);
  assert.match(html, /\.vid--steps \.mark\.c-passed\{[^}]*width:[2-6]px/, 'a passed step is a thin tick so steps a second apart do not pile up');
  assert.match(html, /\.vid--steps \.mark\.c-passed svg\{display:none\}/);
  assert.match(article, /class="mark c-passed"[^>]*title="Step 1, passed, \d+:\d\d: open the page"/, 'hovering a tick names its step');
  assert.match(article, /<figure class="vid__fail">[\s\S]*Screen when step 2 failed[\s\S]*data-seek="[\d.]+"/, 'the failure screen sits under the video with a jump to that moment');
  assert.match(article, /<figure class="vid__fail">[\s\S]*Step 2: expected: the heading says goodbye[\s\S]*<\/figure>/, 'the failure screen names the step it belongs to');
  assert.match(article, /<div class="vid__now"[^>]*>[\s\S]*class="vid__now-t">Step 1 of 3: open the page</, 'before playing, the panel already names the first step');
  assert.match(article, /class="vid__now-next">Next: step 2, expected: the heading says goodbye/);
  assert.match(article, /data-nav="prev"[\s\S]*data-nav="next"/, 'the panel steps through the video one step at a time');
  assert.match(html, /\.vid__now-n/);
  assert.equal((article.match(/Screen when step/g) || []).length, 1, 'the failure screen is shown once');
  assert.match(article, /fig__label">Expected[\s\S]*goodbye/);
  assert.match(article, /fig__label">Received[\s\S]*hello/);
  assert.match(article, /data-goto="t\d+-fix"/);
  assert.match(article, /<div class="scroll"><table class="cps">/, 'a long step list scrolls inside its own box');
  assert.match(html, /\.scroll\{[^}]*max-height:[^}]*overflow-y:auto/);
  assert.match(html, /\.chapters\{[^}]*max-height:[^}]*overflow-y:auto/, 'a long chapter list scrolls inside its own box');
  assert.match(html, /\.ran\{[^}]*max-height:[^}]*overflow-y:auto/, 'a long What ran list scrolls inside its own box');
  assert.match(html, /\.ran li\{[^}]*min-height:30px/, 'a wrapped What ran line grows instead of overlapping the next');
  assert.match(article, /Copy bug report/);
  assert.match(article, /class="scn-data"/);
  assert.match(article, /data-line="8"/);
  assert.doesNotMatch(article, /cart|shopper|checkpoint/i);

  const md = markdownReport(html);
  assert.match(md, /## Failed: saving keeps the heading \(project main\)\n\n`tests\/dashboard-steps\.spec\.ts:3`/);
  assert.match(md, /\*\*Requirement R1:\*\* After saving, the heading says goodbye/);
  assert.match(md, /\*\*Expected:\*\* "goodbye"\s+\*\*Received:\*\* "hello"/);
  assert.match(md, /\| 1 \| open the page \| Passed \|\n\| 2 \| expected: the heading says goodbye \| \*\*Failed\*\* \|\n\| 3 \| close the page \| Not reached \|/);
  assert.match(md, /\*\*What happened:\*\* \S/);
  const refs = [...md.matchAll(/\]\((media\/[^)]+)\)/g)].map((m) => m[1]);
  assert.ok(refs.some((ref) => ref.endsWith('.webm')) && refs.some((ref) => ref.endsWith('.png')), md);
  for (const ref of refs) assert.ok(existsSync(join(dirname(r.dashboardFile), ref)), ref);
  assert.match(md, /!\[Screen when step 2 failed\]/);
});

test('a test that fails outside any test.step still gets the error, figures, the failing line and a fix prompt', async () => {
  const spec = 'tests/dashboard-no-steps.spec.ts';
  writeFileSync(join(fx.dir, spec), [
    "import { test, expect } from '@playwright/test';",
    '',
    "test('heading without steps', async ({ page }) => {",
    "  await page.setContent('<h1>hello</h1>');",
    "  expect(await page.locator('h1').textContent()).toBe('goodbye');",
    '});',
    '',
  ].join('\n'));
  const r = await runPlaywright({ cwd: fx.dir, profile, environment: 'local', spec, outDir, label: 'dashboard-no-steps', env: fx.env });
  assert.equal(r.problem, null);
  const html = readFileSync(r.dashboardFile, 'utf8');
  const article = html.slice(html.indexOf('<article'), html.lastIndexOf('</article>'));
  assert.match(article, /fig__label">Expected[\s\S]*goodbye/);
  assert.match(article, /fig__label">Received[\s\S]*hello/);
  assert.match(article, /class="cps"/);
  assert.match(article, /ln--failed" id="t\d+-L5"/);
  assert.match(article, /class="mark /);
  assert.match(article, /data-goto="t\d+-fix"/);
});

test('actions outside any test.step each get a steps row and a video mark; waits, repeats and caught errors stay out', async () => {
  const spec = 'tests/dashboard-actions.spec.ts';
  writeFileSync(join(fx.dir, spec), [
    "import { test, expect } from '@playwright/test';",
    '',
    'async function enterOrder(page) {',
    "  await page.fill('#po', 'PO-1');",
    "  await page.click('button');",
    "  await page.click('button');",
    "  await page.waitForTimeout(10);",
    "  await page.locator('#missing').waitFor({ timeout: 100 }).catch(() => {});",
    '}',
    '',
    "test('saving sends a request', async ({ page }) => {",
    "  await page.setContent('<input id=\"po\"><button id=\"save\">Save</button>');",
    '  await enterOrder(page);',
    "  const saved = page.waitForRequest(/never/, { timeout: 500 });",
    "  await page.click('#save');",
    '  await saved;',
    "  await test.step('expected: the save is sent', async () => {",
    '    expect(true).toBe(true);',
    '  });',
    '});',
    '',
  ].join('\n'));
  const r = await runPlaywright({ cwd: fx.dir, profile, environment: 'local', spec, outDir, label: 'dashboard-actions', env: fx.env });
  assert.equal(r.problem, null);
  const html = readFileSync(r.dashboardFile, 'utf8');
  const article = html.slice(html.indexOf('<article'), html.lastIndexOf('</article>'));
  const table = article.slice(article.indexOf('class="cps"'), article.indexOf('</table>'));
  assert.match(table, /Fill[\s\S]*#po[\s\S]*Click[\s\S]*button[\s\S]*Wait for[\s\S]*expected: the save is sent/);
  assert.doesNotMatch(table, /PO-1/, 'typed values stay out of row titles');
  assert.doesNotMatch(table, /Test body/);
  assert.match(table, /line 4[\s\S]*line 5[\s\S]*#save[\s\S]*line 15[\s\S]*Wait for[\s\S]*line 14/, 'a wait that times out sits after the click it waited for');
  assert.match(table, /the run stopped at step 4\b/);
  assert.doesNotMatch(table, /Wait for timeout|#missing/);
  assert.equal((table.match(/Click locator\(&#39;button&#39;\)/g) || []).length, 1, 'a repeated action is one row');
  assert.equal((table.match(/>Failed</g) || []).length, 1, 'only the error that ended the test is a failed row');
  assert.match(table, /Not reached/);
  assert.ok((article.match(/class="mark /g) || []).length === 4, "one video mark per reached row");
});

test('a report file that is already there makes the run inconclusive and starts nothing', async () => {
  const now = new Date('2026-01-02T03:04:05.000Z');
  const args = { cwd: fx.dir, profile, environment: 'local', spec: 'tests/demo-2-clean.spec.ts', outDir, label: 'existing', env: fx.env, now };
  const first = await runPlaywright(args);
  assert.equal(first.started, true);
  assert.ok(existsSync(first.reportFile));
  const second = await runPlaywright(args);
  assert.equal(second.started, false);
  assert.match(second.problem, /already exists/);
});

test('a command that leaves no report is inconclusive', async () => {
  const r = await runPlaywright({
    cwd: fx.dir,
    profile: { ...profile, runCommand: 'node -e "process.exit(0)" {spec}' },
    environment: 'local',
    spec: 'tests/demo-2-clean.spec.ts',
    outDir,
    label: 'missing',
    env: fx.env,
  });
  assert.equal(r.started, true);
  assert.match(r.problem, /no report/);
});

test('a spec path a shell would read as more than a path is refused before anything starts', async () => {
  await assert.rejects(() => runPlaywright({ cwd: fx.dir, profile, environment: 'local', spec: 'a.spec.ts; echo x', outDir, label: 'unsafe', env: fx.env }));
});

test('Jira credentials are not passed to the Playwright child', async () => {
  const credentials = { JIRA_BASE_URL: 'https://jira.example', JIRA_EMAIL: 'me@example.com', JIRA_API_TOKEN: 'jira-token', JIRA_CREDENTIALS_FILE: 'private.json', jira_api_token: 'lowercase-token' };
  const r = await runPlaywright({ cwd: fx.dir, profile: { ...profile, baseUrlVar: 'JIRA_API_TOKEN', runCommand: 'node -e "require(\'fs\').writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify({ env: process.env }))" {spec}' }, environment: 'local', spec: 'tests/demo-2-clean.spec.ts', outDir, label: 'credentials', env: { ...fx.env, ...credentials } });
  const childEnv = JSON.parse(readFileSync(r.reportFile, 'utf8')).env;
  for (const name of Object.keys(credentials)) assert.equal(childEnv[name], undefined, name);
  assert.equal(childEnv.JIRA_API_TOKEN, undefined);
  assert.equal(childEnv.PLAYWRIGHT_JSON_OUTPUT_NAME, r.reportFile, 'Playwright before 1.45 reads only this name');
});

test('a report cannot turn a nonzero Playwright exit into green', () => {
  assert.equal(playwrightProblem({ started: true, exitCode: 1, reportFile: 'report.json' }, { errors: [] }, { problem: null, tests: [{ status: 'passed' }] }), 'Playwright exited with code 1');
  assert.equal(playwrightProblem({ started: true, exitCode: 1, reportFile: 'report.json' }, { errors: [] }, { problem: null, tests: [{ status: 'failed' }] }, { allowNonZero: true }), null);
});

test('a failed login project leaves no test of the spec with a passed or failed result', async () => {
  const r = await runPlaywright({ cwd: fx.dir, profile, environment: 'local', spec: 'tests/demo-2-clean.spec.ts', outDir, label: 'login-fail', extraEnv: { FIXTURE_LOGIN: 'fail' }, env: fx.env });
  assert.equal(r.problem, null);
  const specs = allTests(JSON.parse(readFileSync(r.reportFile, 'utf8')));
  const specResults = specs.flatMap((spec) => spec.tests.filter((item) => item.projectName === 'main').flatMap((item) => item.results.map((result) => result.status)));
  assert.equal(specResults.some((status) => status === 'passed' || status === 'failed'), false);
});

test('skipSetup bypasses a failing optional seed while the login setup runs in a real Playwright report', async () => {
  const optionalFx = copyFixture();
  try {
    const config = `import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests', reporter: 'list',
  projects: [
    { name: 'setup', testMatch: /login\\.setup\\.ts/ },
    { name: 'seed', testMatch: /seed\\.setup\\.ts/, dependencies: ['setup'] },
    { name: 'main', testMatch: /optional-main\\.spec\\.ts/, dependencies: ['seed'] },
  ],
});
`;
    writeFileSync(join(optionalFx.dir, 'playwright.config.ts'), config);
    const markerEnv = 'OPTIONAL_SETUP_MARKERS';
    const setupProfile = {
      ...JSON.parse(readFileSync(join(optionalFx.dir, '.scenario-test', 'profile.json'), 'utf8')),
      configFiles: ['playwright.config.ts'],
      optionalSetup: { seed: { provides: 'fixture records', dataFile: 'tests/seed-data.json' } },
    };
    writeFileSync(join(optionalFx.dir, '.scenario-test', 'profile.json'), JSON.stringify(setupProfile));
    writeFileSync(join(optionalFx.dir, 'tests', 'login.setup.ts'), `import { test } from '@playwright/test';\nimport { appendFileSync } from 'node:fs';\ntest('login setup', async () => appendFileSync(process.env.${markerEnv}, 'login\\n'));\n`);
    writeFileSync(join(optionalFx.dir, 'tests', 'seed.setup.ts'), `import { test, expect } from '@playwright/test';\nimport { appendFileSync } from 'node:fs';\ntest('optional seed fails if run', async () => { appendFileSync(process.env.${markerEnv}, 'seed\\n'); expect('seed ran').toBe('seed skipped'); });\n`);
    writeFileSync(join(optionalFx.dir, 'tests', 'optional-main.spec.ts'), `import { test, expect } from '@playwright/test';\ntest('self contained scenario passes', async () => expect(2 + 2).toBe(4));\n`);
    const markerFile = join(optionalFx.dir, 'setup-markers.txt');
    const outDir = join(optionalFx.dir, 'optional-artifacts');
    mkdirSync(outDir, { recursive: true });
    const result = await runPlaywright({
      cwd: optionalFx.dir,
      profile: setupProfile,
      environment: 'local',
      spec: 'tests/optional-main.spec.ts',
      outDir,
      label: 'optional-seed-skipped',
      extraEnv: { [markerEnv]: markerFile },
      skipSetup: ['seed'],
      env: optionalFx.env,
    });
    assert.equal(result.problem, null);
    assert.equal(result.exitCode, 0);
    const report = JSON.parse(readFileSync(result.reportFile, 'utf8'));
    const specs = allTests(report);
    assert.ok(specs.some((spec) => spec.tests.some((item) => item.projectName === 'setup')));
    assert.ok(specs.some((spec) => spec.tests.some((item) => item.projectName === 'main')));
    assert.equal(specs.some((spec) => spec.tests.some((item) => item.projectName === 'seed')), false);
    const setupResults = specs.flatMap((spec) => spec.tests.filter((item) => item.projectName === 'setup').flatMap((item) => item.results));
    assert.ok(setupResults.length > 0);
    assert.equal(setupResults.some((result) => (result.attachments || []).some((attachment) => attachment.name === 'video')), false);
    assert.equal(readFileSync(markerFile, 'utf8'), 'login\n');
  } finally {
    optionalFx.cleanup();
  }
});

test('skipSetup recursively replaces a dependency with its own prerequisites and has no duplicates', async () => {
  const optionalFx = copyFixture();
  try {
    writeFileSync(join(optionalFx.dir, 'playwright.config.ts'), `import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests', projects: [\n  { name: 'setup', testMatch: /login\\.setup\\.ts/ },\n  { name: 'seed', testMatch: /seed\\.setup\\.ts/, dependencies: ['setup'] },\n  { name: 'catalog', testMatch: /catalog\\.setup\\.ts/, dependencies: ['setup'] },\n  { name: 'main', testMatch: /optional-main\\.spec\\.ts/, dependencies: ['seed', 'catalog'] },\n] });\n`);
    const setupProfile = { ...JSON.parse(readFileSync(join(optionalFx.dir, '.scenario-test', 'profile.json'), 'utf8')), configFiles: ['playwright.config.ts'] };
    for (const [file, name] of [['login.setup.ts', 'setup'], ['seed.setup.ts', 'seed'], ['catalog.setup.ts', 'catalog']]) writeFileSync(join(optionalFx.dir, 'tests', file), `import { test } from '@playwright/test';\ntest('${name}', async () => {});\n`);
    writeFileSync(join(optionalFx.dir, 'tests', 'optional-main.spec.ts'), `import { test } from '@playwright/test';\ntest('main', async () => {});\n`);
    const outDir = join(optionalFx.dir, 'optional-artifacts');
    mkdirSync(outDir, { recursive: true });
    const result = await runPlaywright({ cwd: optionalFx.dir, profile: setupProfile, environment: 'local', spec: 'tests/optional-main.spec.ts', outDir, label: 'optional-recursive', skipSetup: ['seed'], env: optionalFx.env });
    assert.equal(result.problem, null);
    assert.equal(result.exitCode, 0);
    const projects = [...new Set(allTests(JSON.parse(readFileSync(result.reportFile, 'utf8'))).flatMap((spec) => spec.tests.map((item) => item.projectName)))];
    assert.deepEqual(projects.sort(), ['catalog', 'main', 'setup']);
  } finally {
    optionalFx.cleanup();
  }
});

test('a setup project that still runs loses its skipped dependency too', async () => {
  const optionalFx = copyFixture();
  try {
    writeFileSync(join(optionalFx.dir, 'playwright.config.ts'), `import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests', projects: [
  { name: 'setup', testMatch: /login\\.setup\\.ts/ },
  { name: 'seed', testMatch: /seed\\.setup\\.ts/, dependencies: ['setup'] },
  { name: 'middle', testMatch: /middle\\.setup\\.ts/, dependencies: ['seed'] },
  { name: 'main', testMatch: /optional-main\\.spec\\.ts/, dependencies: ['middle'] },
] });\n`);
    const setupProfile = { ...JSON.parse(readFileSync(join(optionalFx.dir, '.scenario-test', 'profile.json'), 'utf8')), configFiles: ['playwright.config.ts'] };
    for (const [file, name] of [['login.setup.ts', 'setup'], ['seed.setup.ts', 'seed'], ['middle.setup.ts', 'middle']]) writeFileSync(join(optionalFx.dir, 'tests', file), `import { test } from '@playwright/test';\ntest('${name}', async () => {});\n`);
    writeFileSync(join(optionalFx.dir, 'tests', 'optional-main.spec.ts'), `import { test } from '@playwright/test';\ntest('main', async () => {});\n`);
    const outDir = join(optionalFx.dir, 'optional-artifacts');
    mkdirSync(outDir, { recursive: true });
    const result = await runPlaywright({ cwd: optionalFx.dir, profile: setupProfile, environment: 'local', spec: 'tests/optional-main.spec.ts', outDir, label: 'optional-transitive-dependency', skipSetup: ['seed'], env: optionalFx.env });
    assert.equal(result.problem, null);
    const projects = allTests(JSON.parse(readFileSync(result.reportFile, 'utf8'))).flatMap((spec) => spec.tests.filter((item) => item.results.length).map((item) => item.projectName));
    assert.deepEqual([...new Set(projects)].sort(), ['main', 'middle', 'setup']);
  } finally {
    optionalFx.cleanup();
  }
});

test('skipped setup projects that depend on each other do not loop', async () => {
  const optionalFx = copyFixture();
  try {
    writeFileSync(join(optionalFx.dir, 'playwright.config.ts'), `import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests', projects: [
  { name: 'setup', testMatch: /login\\.setup\\.ts/ },
  { name: 'seed', testMatch: /seed\\.setup\\.ts/, dependencies: ['catalog'] },
  { name: 'catalog', testMatch: /catalog\\.setup\\.ts/, dependencies: ['seed', 'setup'] },
  { name: 'main', testMatch: /optional-main\\.spec\\.ts/, dependencies: ['seed'] },
] });\n`);
    const setupProfile = { ...JSON.parse(readFileSync(join(optionalFx.dir, '.scenario-test', 'profile.json'), 'utf8')), configFiles: ['playwright.config.ts'] };
    for (const [file, name] of [['login.setup.ts', 'setup'], ['seed.setup.ts', 'seed'], ['catalog.setup.ts', 'catalog']]) writeFileSync(join(optionalFx.dir, 'tests', file), `import { test } from '@playwright/test';\ntest('${name}', async () => {});\n`);
    writeFileSync(join(optionalFx.dir, 'tests', 'optional-main.spec.ts'), `import { test } from '@playwright/test';\ntest('main', async () => {});\n`);
    const outDir = join(optionalFx.dir, 'optional-artifacts');
    mkdirSync(outDir, { recursive: true });
    const result = await runPlaywright({ cwd: optionalFx.dir, profile: setupProfile, environment: 'local', spec: 'tests/optional-main.spec.ts', outDir, label: 'optional-cycle', skipSetup: ['seed', 'catalog'], env: optionalFx.env });
    assert.equal(result.problem, null, readFileSync(result.logFile, 'utf8'));
    assert.equal(result.exitCode, 0);
    const projects = allTests(JSON.parse(readFileSync(result.reportFile, 'utf8'))).flatMap((spec) => spec.tests.filter((item) => item.results.length).map((item) => item.projectName));
    assert.deepEqual([...new Set(projects)].sort(), ['main', 'setup']);
  } finally {
    optionalFx.cleanup();
  }
});

test('a skipSetup name absent from the config changes nothing', async () => {
  const optionalFx = copyFixture();
  try {
    writeFileSync(join(optionalFx.dir, 'playwright.config.ts'), `import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests', projects: [
  { name: 'setup', testMatch: /login\\.setup\\.ts/ },
  { name: 'seed', testMatch: /seed\\.setup\\.ts/, dependencies: ['setup'] },
  { name: 'main', testMatch: /optional-main\\.spec\\.ts/, dependencies: ['seed'] },
] });\n`);
    const setupProfile = { ...JSON.parse(readFileSync(join(optionalFx.dir, '.scenario-test', 'profile.json'), 'utf8')), configFiles: ['playwright.config.ts'] };
    for (const [file, name] of [['login.setup.ts', 'setup'], ['seed.setup.ts', 'seed']]) writeFileSync(join(optionalFx.dir, 'tests', file), `import { test } from '@playwright/test';\ntest('${name}', async () => {});\n`);
    writeFileSync(join(optionalFx.dir, 'tests', 'optional-main.spec.ts'), `import { test } from '@playwright/test';\ntest('main', async () => {});\n`);
    const outDir = join(optionalFx.dir, 'optional-artifacts');
    mkdirSync(outDir, { recursive: true });
    const result = await runPlaywright({ cwd: optionalFx.dir, profile: setupProfile, environment: 'local', spec: 'tests/optional-main.spec.ts', outDir, label: 'optional-unknown-skip', skipSetup: ['not-in-config'], env: optionalFx.env });
    assert.equal(result.problem, null);
    const projects = allTests(JSON.parse(readFileSync(result.reportFile, 'utf8'))).flatMap((spec) => spec.tests.filter((item) => item.results.length).map((item) => item.projectName));
    assert.deepEqual([...new Set(projects)].sort(), ['main', 'seed', 'setup']);
  } finally {
    optionalFx.cleanup();
  }
});

test('a setup project has no video when it runs after its last dependency is removed', async () => {
  const optionalFx = copyFixture();
  try {
    writeFileSync(join(optionalFx.dir, 'playwright.config.ts'), `import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests', projects: [
  { name: 'setup', testMatch: /login\\.setup\\.ts/ },
  { name: 'main', testMatch: /optional-main\\.spec\\.ts/, dependencies: ['setup'] },
] });\n`);
    const setupProfile = { ...JSON.parse(readFileSync(join(optionalFx.dir, '.scenario-test', 'profile.json'), 'utf8')), configFiles: ['playwright.config.ts'], runCommand: 'npx playwright test {spec}' };
    writeFileSync(join(optionalFx.dir, 'tests', 'login.setup.ts'), `import { test } from '@playwright/test';\ntest('login setup', async () => {});\n`);
    writeFileSync(join(optionalFx.dir, 'tests', 'optional-main.spec.ts'), `import { test } from '@playwright/test';\ntest('main', async () => {});\n`);
    const outDir = join(optionalFx.dir, 'optional-artifacts');
    mkdirSync(outDir, { recursive: true });
    const result = await runPlaywright({ cwd: optionalFx.dir, profile: setupProfile, environment: 'local', spec: 'tests/login.setup.ts', outDir, label: 'optional-unreferenced-setup', skipSetup: ['setup'], env: optionalFx.env });
    assert.equal(result.problem, null);
    const setupResults = allTests(JSON.parse(readFileSync(result.reportFile, 'utf8'))).flatMap((spec) => spec.tests.filter((item) => item.projectName === 'setup').flatMap((item) => item.results));
    assert.ok(setupResults.length > 0);
    assert.equal(setupResults.some((result) => (result.attachments || []).some((attachment) => attachment.name === 'video')), false);
  } finally {
    optionalFx.cleanup();
  }
});

const PAGE_SPEC = "import { test, expect } from '@playwright/test';\n\ntest('page shows a heading', async ({ page }) => {\n  await page.setContent('<h1>hello</h1>');\n  await expect(page.locator('h1')).toHaveText('goodbye', { timeout: 500 });\n});\n";
const PROJECTS = "projects: [{ name: 'setup', testMatch: /auth\\.setup\\.ts/ }, { name: 'main', testIgnore: /auth\\.setup\\.ts/, dependencies: ['setup'] }]";
const ESM_CONFIG = `import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests', ${PROJECTS} });\n`;
const CJS_CONFIG = `const { defineConfig } = require('@playwright/test');\nmodule.exports = defineConfig({ testDir: './tests', ${PROJECTS} });\n`;

async function runWithConfig({ configFile, config, packageJson = { name: 'fixture' }, runCommand = profile.runCommand }) {
  const repo = copyFixture();
  try {
    rmSync(join(repo.dir, 'playwright.config.ts'));
    writeFileSync(join(repo.dir, 'package.json'), JSON.stringify(packageJson));
    writeFileSync(join(repo.dir, configFile), config);
    writeFileSync(join(repo.dir, 'tests', 'page.spec.ts'), PAGE_SPEC);
    const runDir = join(repo.home, 'run');
    const before = readdirSync(repo.dir).sort();
    const run = await runPlaywright({ cwd: repo.dir, profile: { ...profile, runCommand, configFiles: [configFile] }, environment: 'local', spec: 'tests/page.spec.ts', outDir: runDir, label: 'config', env: repo.env });
    const log = readFileSync(run.logFile, 'utf8');
    assert.equal(run.problem, null, log);
    assert.equal(run.exitCode, 1, log);
    assert.deepEqual(readdirSync(repo.dir).sort(), before, 'the generated config is removed');
    const tests = allTests(JSON.parse(readFileSync(run.reportFile, 'utf8')));
    const videosOf = (title) => byTitle(tests, title).tests[0].results.flatMap((result) => result.attachments).filter((attachment) => attachment.name === 'video').length;
    assert.equal(videosOf('page shows a heading'), 1, log);
    assert.match(readFileSync(run.dashboardFile, 'utf8'), /page shows a heading/);
    return { tests, videosOf };
  } finally {
    repo.cleanup();
  }
}

for (const [name, projects] of [['without projects', ''], ['with an empty projects list', 'projects: [], ']]) {
  test(`a config ${name} still runs the spec, keeps its own use options and records video`, async () => {
    const { tests } = await runWithConfig({
      configFile: 'playwright.config.ts',
      config: `import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests', ${projects}use: { viewport: { width: 640, height: 480 } } });\n`,
      runCommand: 'npx playwright test {spec}',
    });
    assert.equal(tests.length, 1);
  });
}

for (const [name, options] of [
  ['a CommonJS .js config in a repository with no tsconfig', { configFile: 'playwright.config.js', config: CJS_CONFIG }],
  ['a .js config in import syntax in a package that is not a module', { configFile: 'playwright.config.js', config: ESM_CONFIG }],
  ['a .js config in a module package', { configFile: 'playwright.config.js', config: ESM_CONFIG, packageJson: { name: 'fixture', type: 'module' } }],
  ['a .cjs config in a module package', { configFile: 'playwright.config.cjs', config: CJS_CONFIG, packageJson: { name: 'fixture', type: 'module' } }],
  ['an .mjs config', { configFile: 'playwright.config.mjs', config: ESM_CONFIG }],
  ['an .mts config', { configFile: 'playwright.config.mts', config: ESM_CONFIG }],
  ['a .ts config in a module package', { configFile: 'playwright.config.ts', config: ESM_CONFIG, packageJson: { name: 'fixture', type: 'module' } }],
]) {
  test(`${name} runs with the dashboard, video for the tested project and none for setup`, async () => {
    const { videosOf } = await runWithConfig(options);
    assert.equal(videosOf('authenticate'), 0);
  });
}

test('the dashboard is written when results carry no annotations, as before Playwright 1.52', () => {
  const reporter = fileURLToPath(new URL('../../reporter/dashboard-reporter.ts', import.meta.url)).replaceAll('\\', '/');
  writeFileSync(join(fx.dir, 'old-results-reporter.ts'), `import DashboardReporter from '${reporter}';
export default class extends DashboardReporter {
  onTestEnd(test, result) { super.onTestEnd(test, { ...result, annotations: undefined }); }
}
`);
  writeFileSync(join(fx.dir, 'tests', 'old-results.spec.ts'), "import { test, expect } from '@playwright/test';\ntest('old result', { annotation: { type: 'scenario', description: 'read from the test itself' } }, async () => expect(1).toBe(2));\n");
  const dashboardDir = join(outDir, 'old-results-dashboard');
  const { stderr } = spawnSync('npx playwright test old-results --project=main --reporter=./old-results-reporter.ts', { cwd: fx.dir, shell: true, encoding: 'utf8', env: { ...fx.env, SCENARIO_TEST_DASHBOARD_DIR: dashboardDir } });
  assert.doesNotMatch(stderr, /could not write/);
  assert.match(readFileSync(join(dashboardDir, 'index.html'), 'utf8'), /read from the test itself/);
});

test('the dashboard has a light and a dark palette, and every screen colour is one of their variables', async () => {
  const r = await runPlaywright({ cwd: fx.dir, profile, environment: 'local', spec: 'tests/demo-2-clean.spec.ts', outDir, label: 'palette', env: fx.env });
  assert.equal(r.problem, null);
  const css = readFileSync(r.dashboardFile, 'utf8').match(/<style>([\s\S]*?)<\/style>/)[1];
  const namesIn = (selector) => {
    const at = css.indexOf(`${selector}{`);
    assert.ok(at >= 0, `no ${selector} palette`);
    return new Set([...css.slice(at).split('}')[0].matchAll(/(--[\w-]+):/g)].map(([, name]) => name));
  };
  const light = namesIn(':root');
  for (const name of ['--link', '--sel-ink', '--hover', '--radius', ...namesIn(':root.dark')]) assert.ok(light.has(name), `${name} has no light value`);
  const rules = css.replace(/:root(?:\.dark)?\{[^}]*\}/g, '').replace(/@media print\{(?:[^{}]*\{[^}]*\})*\s*\}/g, '');
  assert.doesNotMatch(rules, /#[0-9a-f]{3,8}\b|rgba?\(/i);
});

test('the Dark mode button is a sun or moon icon that switches the page, ?theme forces a mode, and html.js survives both', async () => {
  const { chromium } = await import('@playwright/test');
  const r = await runPlaywright({ cwd: fx.dir, profile, environment: 'local', spec: 'tests/demo-2-clean.spec.ts', outDir, label: 'modes', env: fx.env });
  const url = pathToFileURL(r.dashboardFile).href;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ colorScheme: 'light' });
    const look = () => page.evaluate(() => [document.documentElement.classList.contains('js'), document.documentElement.classList.contains('dark'), getComputedStyle(document.body).backgroundColor]);
    const button = page.getByRole('button', { name: 'Dark mode' });
    const shown = async () => [await button.innerText(), await button.locator('svg.mode-toggle__sun').isVisible(), await button.locator('svg.mode-toggle__moon').isVisible()];
    await page.goto(url);
    assert.deepEqual(await look(), [true, false, 'rgb(255, 255, 255)']);
    assert.deepEqual(await shown(), ['', true, false]);
    await button.click({ timeout: 2000 });
    assert.deepEqual(await look(), [true, true, 'rgb(22, 23, 26)']);
    assert.deepEqual(await shown(), ['', false, true]);
    assert.equal(await button.getAttribute('aria-pressed'), 'true');
    await page.reload();
    assert.equal((await look())[1], true, 'the choice is remembered');
    await page.goto(`${url}?theme=light`);
    assert.equal((await look())[1], false);
  } finally {
    await browser.close();
  }
});

test('between 861 and 1100 px wide the cart video stays in its column, clear of the timeline beside it', async () => {
  const { chromium } = await import('@playwright/test');
  const r = await runPlaywright({ cwd: fx.dir, profile, environment: 'local', spec: 'tests/demo-1-cart-total.spec.ts', outDir, label: 'narrow', env: fx.env });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1055, height: 900 } });
    await page.goto(pathToFileURL(r.dashboardFile).href);
    // The fixture specs open no page, so no video: add the recording aside the renderer writes for a cart card.
    await page.locator('.scn.is-active .split').evaluate((split) => split.insertAdjacentHTML('beforeend', '<aside class="vid"><div class="vid__frame"><video controls></video></div><div class="axis"><div class="axis__line"></div></div><div class="axis__times"><span>0:00</span><span>0:06</span></div><ol class="chapters"><li><button>1. Add Pliers</button></li></ol><ul class="vid__links"><li><a href="#">Open video file</a></li></ul><p class="sub">Other screenshots</p><ul class="thumbs"><li><img alt="" width="80" height="50"></li></ul></aside>'));
    const vid = page.locator('.scn.is-active .vid');
    const frame = await vid.locator('.vid__frame').boundingBox();
    const axis = await vid.locator('.axis').boundingBox();
    assert.ok(frame && axis, 'the cart card shows a video and its timeline');
    assert.ok(frame.x + frame.width <= axis.x || frame.y + frame.height <= axis.y, `video ${JSON.stringify(frame)} covers the timeline ${JSON.stringify(axis)}`);
  } finally {
    await browser.close();
  }
});

const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><script>parent.hacked = true</script><rect width="40" height="20" fill="#7a1fa2"/></svg>';

async function brandedRun(t, label, dashboard, files = {}) {
  const warn = t.mock.method(console, 'warn', () => {});
  for (const [name, content] of Object.entries(files)) writeFileSync(join(fx.dir, '.scenario-test', name), content);
  const r = await runPlaywright({ cwd: fx.dir, profile: { ...profile, dashboard }, environment: 'local', spec: 'tests/demo-2-clean.spec.ts', outDir, label, env: fx.env });
  assert.equal(r.problem, null);
  return { file: r.dashboardFile, html: readFileSync(r.dashboardFile, 'utf8'), warnings: warn.mock.calls.map((call) => call.arguments.join(' ')) };
}

async function inBrowser(html, label, look) {
  const { chromium } = await import('@playwright/test');
  const file = join(outDir, `${label}.html`);
  writeFileSync(file, html);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ colorScheme: 'light' });
    await page.goto(pathToFileURL(file).href);
    return await look(page);
  } finally {
    await browser.close();
  }
}

const NO_BRAND = /class="strip__brand"|id="scenario-test-theme"|Content-Security-Policy/;

test('a profile with no dashboard field gives the default page and no warning', async (t) => {
  const { html, warnings } = await brandedRun(t, 'no-brand', undefined);
  assert.doesNotMatch(html, NO_BRAND);
  assert.match(html, /<title>Test run: failed/);
  assert.deepEqual(warnings, []);
});

test('brandName, logo and themeCss reach the page escaped, and the single file keeps them', async (t) => {
  const { file, html, warnings } = await brandedRun(t, 'brand', { brandName: 'Acme "QA" <b>&', logo: '.scenario-test/logo.svg', themeCss: '.scenario-test/theme.css' }, {
    'logo.svg': LOGO,
    'theme.css': '\uFEFF:root{--link:rgb(1, 2, 3)}\n.x::after{content:"</STYLE><script>window.hacked = true</script></style >"}\n:root{--radius:13px}\n',
  });
  assert.deepEqual(warnings, []);
  assert.match(html, /<title>Acme &quot;QA&quot; &lt;b&gt;&amp; - Test run: failed/);
  const single = singleFile(dirname(file));
  for (const [name, page] of [['page', html], ['single', single]]) {
    assert.ok(page.includes(`<img class="strip__logo" src="data:image/svg+xml;base64,${Buffer.from(LOGO).toString('base64')}" alt="Acme &quot;QA&quot; &lt;b&gt;&amp;">`), name);
    assert.ok(page.indexOf('<style id="scenario-test-theme">') > page.indexOf('</style>'), 'the theme comes after the default styles');
    const seen = await inBrowser(page, `brand-${name}`, (tab) => tab.evaluate(async () => {
      const logo = document.querySelector('.strip > .strip__brand:first-child img');
      await logo.decode();
      const root = getComputedStyle(document.documentElement);
      return { width: logo.naturalWidth, name: document.querySelector('.strip__name').textContent, link: root.getPropertyValue('--link'), radius: getComputedStyle(document.querySelector('.count')).borderRadius, hacked: window.hacked, title: document.title.slice(0, 16) };
    }));
    assert.deepEqual(seen, { width: 40, name: 'Acme "QA" <b>&', link: 'rgb(1, 2, 3)', radius: '13px', hacked: undefined, title: 'Acme "QA" <b>& -' }, name);
  }
});

test('a name alone or a logo alone is enough for the brand, and a raster logo keeps its own type', async (t) => {
  const named = await brandedRun(t, 'name-only', { brandName: 'Acme QA' });
  assert.match(named.html, /<div class="strip__brand"><span class="strip__name">Acme QA<\/span><\/div>/);
  const pictured = await brandedRun(t, 'logo-only', { logo: '.scenario-test/logo.JPG' }, { 'logo.JPG': 'jpeg bytes' });
  assert.match(pictured.html, /<div class="strip__brand"><img class="strip__logo" src="data:image\/jpeg;base64,[^"]+" alt="Logo"><\/div>/);
  assert.match(pictured.html, /<title>Test run: /);
});

test('a missing logo or theme warns and leaves the default style, and the run goes on', async (t) => {
  mkdirSync(join(fx.dir, '.scenario-test', 'folder.css'), { recursive: true });
  const missing = await brandedRun(t, 'brand-missing', { logo: '.scenario-test/none.svg', themeCss: '.scenario-test/folder.css' });
  assert.doesNotMatch(missing.html, NO_BRAND);
  assert.equal(missing.warnings.length, 2);
  assert.match(missing.warnings[0], /dashboard logo .*none\.svg.*default/);
  assert.match(missing.warnings[1], /dashboard themeCss .*folder\.css.*default/);
});

test('a brand path that links out of the repository is not read', async (t) => {
  const outside = mkdtempSync(join(tmpdir(), 'brand-outside-'));
  try {
    writeFileSync(join(outside, 'logo.svg'), '<svg>outside</svg>');
    writeFileSync(join(outside, 'theme.css'), ':root{--link:red}');
    symlinkSync(outside, join(fx.dir, '.scenario-test', 'linked'), 'junction');
    const { html, warnings } = await brandedRun(t, 'brand-linked', { brandName: 'Acme QA', logo: '.scenario-test/linked/logo.svg', themeCss: '.scenario-test/linked/theme.css' });
    assert.doesNotMatch(html, /class="strip__logo"|id="scenario-test-theme"/);
    assert.match(html, /class="strip__name">Acme QA</);
    assert.equal(warnings.filter((warning) => /outside the repository/.test(warning)).length, 2);
  } finally {
    rmSync(join(fx.dir, '.scenario-test', 'linked'), { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('a logo that links to another kind of file is not read', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  try {
    symlinkSync(join(fx.dir, '.env.fixture'), join(fx.dir, '.scenario-test', 'env.svg'));
  } catch (error) {
    if (error.code === 'EPERM') return t.skip('this account may not create file links');
    throw error;
  }
  assert.equal(resolveBrand(fx.dir, { logo: '.scenario-test/env.svg' }).logo, undefined);
  assert.match(warn.mock.calls[0].arguments[0], /links to a file that is not \.svg/);
});

test('checking the brand files reads only the theme text, not the logo or the font bytes', (t) => {
  mkdirSync(join(fx.dir, '.scenario-test', 'read-check'), { recursive: true });
  writeFileSync(join(fx.dir, '.scenario-test', 'read-check', 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe]));
  writeFileSync(join(fx.dir, '.scenario-test', 'read-check', 'team.woff2'), 'font bytes');
  writeFileSync(join(fx.dir, '.scenario-test', 'read-check', 'theme.css'), '@font-face{font-family:Team;src:url(team.woff2)}\n');
  const warn = t.mock.method(console, 'warn', () => {});
  const read = t.mock.method(fs, 'readFileSync');
  syncBuiltinESMExports();
  let brand;
  try {
    brand = resolveBrand(fx.dir, { logo: '.scenario-test/read-check/logo.png', themeCss: '.scenario-test/read-check/theme.css' });
  } finally {
    read.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual([brand.logo, brand.themeCss].map((file) => file?.endsWith(join('read-check', 'logo.png')) || file?.endsWith(join('read-check', 'theme.css'))), [true, true]);
  assert.deepEqual(read.mock.calls.map((call) => String(call.arguments[0]).split(/[\\/]/).at(-1)), ['theme.css']);
  assert.equal(warn.mock.callCount(), 0);
});

test('a theme brings its own fonts from the repository, and the single file keeps them', async (t) => {
  const fonts = join(fx.dir, 'node_modules', 'team-font');
  mkdirSync(fonts, { recursive: true });
  const bundled = fileURLToPath(new URL('../../node_modules/playwright-core/lib/vite/traceViewer/', import.meta.url));
  copyFileSync(join(bundled, readdirSync(bundled).find((name) => name.endsWith('.ttf'))), join(fonts, 'team font.ttf'));
  const outside = mkdtempSync(join(tmpdir(), 'font-outside-'));
  try {
    writeFileSync(join(outside, 'secret.woff2'), 'outside bytes');
    symlinkSync(outside, join(fx.dir, '.scenario-test', 'linked-fonts'), 'junction');
    const { file, html, warnings } = await brandedRun(t, 'brand-font', { themeCss: '.scenario-test/fonts.css' }, {
      'fonts.css': `@font-face{font-family:Team;src:url("../node_modules/team-font/team%20font.ttf?v=1#x") format("truetype")}
@font-face{font-family:Gone;src:url(./gone.woff2)}
@font-face{font-family:Linked;src:url('linked-fonts/secret.woff2')}
:root{--sans:Team,sans-serif;--mono:Team,monospace}\n`,
    });
    assert.equal(warnings.length, 2, warnings.join('\n'));
    assert.match(warnings[0], /dashboard font \.\/gone\.woff2 is left out/);
    assert.match(warnings[1], /dashboard font linked-fonts\/secret\.woff2 is left out.*outside the repository/);
    assert.ok(!html.includes(Buffer.from('outside bytes').toString('base64')));
    for (const [name, page] of [['page', html], ['single', singleFile(dirname(file))]]) {
      const seen = await inBrowser(page, `brand-font-${name}`, (tab) => tab.evaluate(async () => {
        const [face] = await document.fonts.load('13px Team');
        return [face?.status, getComputedStyle(document.body).fontFamily, getComputedStyle(document.querySelector('code, .mono')).fontFamily];
      }));
      assert.deepEqual(seen, ['loaded', 'Team, sans-serif', 'Team, monospace'], name);
    }
  } finally {
    rmSync(join(fx.dir, '.scenario-test', 'linked-fonts'), { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('a theme that names an outside address warns, and the page never contacts it', async (t) => {
  const asked = [];
  const server = createServer((request, response) => { asked.push(request.url); response.end(); }).listen(0, '127.0.0.1');
  await new Promise((ready) => server.once('listening', ready));
  const host = `127.0.0.1:${server.address().port}`;
  try {
    const { file, warnings } = await brandedRun(t, 'brand-remote', { themeCss: '.scenario-test/remote.css' }, {
      'remote.css': `@import "http://${host}/import.css";\n@font-face{font-family:Remote;src:url(http://${host}/font.woff2)}\nbody{font-family:Remote;background:\\75rl("http://${host}/escaped.png")}\n:root{--link:rgb(1, 2, 3)}\n`,
    });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /dashboard themeCss .*outside address/);
    const link = await inBrowser(singleFile(dirname(file)), 'brand-remote', async (tab) => {
      await tab.waitForTimeout(500);
      return tab.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--link'));
    });
    assert.equal(link, 'rgb(1, 2, 3)', 'the rest of the theme still applies');
    assert.deepEqual(asked, []);
  } finally {
    server.close();
  }
});

test('with a theme the page still shows its own media from disk', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const spec = 'tests/brand-media.spec.ts';
  writeFileSync(join(fx.dir, spec), `import { test } from '@playwright/test';\n\ntest('media', async ({ page }, testInfo) => {\n  await page.setContent('<h1>hi</h1>');\n  await testInfo.attach('screen', { body: await page.screenshot(), contentType: 'image/png' });\n});\n`);
  writeFileSync(join(fx.dir, '.scenario-test', 'plain.css'), ':root{--link:teal}');
  const r = await runPlaywright({ cwd: fx.dir, profile: { ...profile, dashboard: { themeCss: '.scenario-test/plain.css' } }, environment: 'local', spec, outDir, label: 'brand-media', env: fx.env });
  assert.equal(r.problem, null);
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  try {
    writeFileSync(join(dirname(r.dashboardFile), 'report.html'), singleFile(dirname(r.dashboardFile)));
    for (const name of ['index.html', 'report.html']) {
      const page = await browser.newPage();
      await page.goto(pathToFileURL(join(dirname(r.dashboardFile), name)).href);
      const seen = await page.evaluate(async () => {
        const video = document.querySelector('video');
        const image = new Image();
        image.src = document.querySelector('a[href*="image-1"], a[data-embedded-href*="image-1"]').href;
        await image.decode();
        video.src = video.dataset.src || video.src;
        await new Promise((done, fail) => { video.onloadedmetadata = done; video.onerror = () => fail(new Error('the video was blocked')); video.load(); });
        return image.naturalWidth > 0;
      });
      assert.equal(seen, true, name);
    }
  } finally {
    await browser.close();
  }
});

test('the reporter writes its page without the plugin variables, and an unreadable brand only warns', () => {
  const reporter = fileURLToPath(new URL('../../reporter/dashboard-reporter.ts', import.meta.url));
  const dashboardDir = join(outDir, 'standalone');
  const env = { ...fx.env, SCENARIO_TEST_DASHBOARD_DIR: dashboardDir, FIXTURE_BASE_URL: 'http://127.0.0.1:9/' };
  for (const [brand, warning] of [[undefined, /^(?!.*dashboard logo)/s], ['{not json', /default style/], [JSON.stringify({ logo: join(fx.dir, 'gone.svg') }), /dashboard logo .*default/]]) {
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('../../node_modules/@playwright/test/cli.js', import.meta.url)), 'test', 'demo-2-clean', '--project=main', `--reporter=${reporter}`], { cwd: fx.dir, encoding: 'utf8', env: brand === undefined ? env : { ...env, SCENARIO_TEST_DASHBOARD_BRAND: brand } });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, warning);
    assert.doesNotMatch(readFileSync(join(dashboardDir, 'index.html'), 'utf8'), NO_BRAND);
  }
});

test('workDir runs Playwright from a subfolder so subfolder-relative files and per-project testDir work', async () => {
  const repo = copyFixture();
  try {
    const sub = join(repo.dir, 'ui', 'web-e2e');
    mkdirSync(join(sub, 'tests', 'read'), { recursive: true });
    writeFileSync(join(sub, '.env.local'), 'SUBFOLDER_FLAG=from-workdir\n');
    writeFileSync(join(sub, 'playwright.config.ts'), `import { existsSync, readFileSync } from 'node:fs';
import { defineConfig } from '@playwright/test';
if (existsSync('.env.local')) {
  for (const line of readFileSync('.env.local', 'utf8').split(/\\r?\\n/)) {
    const [k, v] = line.split('=');
    if (k && v) process.env[k] = v;
  }
}
export default defineConfig({
  projects: [
    { name: 'read', testDir: 'tests/read' },
    { name: 'write', testDir: 'tests/write', dependencies: ['read'] },
  ],
});
`);
    writeFileSync(join(sub, 'tests', 'read', 'sub-page.spec.ts'), `import { expect, test } from '@playwright/test';
test('reads subfolder env and keeps video and dashboard card despite write depending on read', async ({ page }) => {
  await page.setContent('<h1>' + process.env.SUBFOLDER_FLAG + '</h1>');
  await expect(page.locator('h1')).toHaveText('from-workdir');
});
`);
    const subProfile = {
      ...JSON.parse(readFileSync(join(repo.dir, '.scenario-test', 'profile.json'), 'utf8')),
      workDir: 'ui/web-e2e',
      testDir: 'ui/web-e2e/tests',
      configFiles: ['ui/web-e2e/playwright.config.ts'],
      runCommand: 'npx playwright test {spec} --project=read',
    };
    const subOut = join(repo.home, 'workdir-run');
    const result = await runPlaywright({ cwd: repo.dir, profile: subProfile, environment: 'local', spec: 'ui/web-e2e/tests/read/sub-page.spec.ts', outDir: subOut, label: 'workdir', env: repo.env });
    assert.equal(result.problem, null);
    assert.equal(result.exitCode, 0);
    const tests = allTests(JSON.parse(readFileSync(result.reportFile, 'utf8')));
    const readResults = tests.flatMap((s) => s.tests.filter((item) => item.projectName === 'read').flatMap((item) => item.results));
    assert.equal(readResults.length, 1);
    assert.equal(readResults[0].attachments.some((a) => a.name === 'video'), true, 'target spec in read project must record video');
    const dashboardHtml = readFileSync(result.dashboardFile, 'utf8');
    assert.match(dashboardHtml, /reads subfolder env and keeps video and dashboard card/);
    assert.doesNotMatch(dashboardHtml, /No test ran\./);
  } finally {
    repo.cleanup();
  }
});

test('a missing workDir returns a clear problem before starting Playwright', async () => {
  const repo = copyFixture();
  try {
    const badProfile = { ...profile, workDir: 'no-such-dir' };
    const result = await runPlaywright({ cwd: repo.dir, profile: badProfile, environment: 'local', spec: 'tests/demo-2-clean.spec.ts', outDir: join(repo.home, 'missing-workdir'), label: 'missing-wd', env: repo.env });
    assert.equal(result.started, false);
    assert.match(result.problem, /workDir no-such-dir is not a directory/);
  } finally {
    repo.cleanup();
  }
});

test('a dependency test project records video and shows on the dashboard for its own spec, while setup projects stay silent and unrecorded', async () => {
  const repo = copyFixture();
  try {
    mkdirSync(join(repo.dir, 'tests', 'read'), { recursive: true });
    mkdirSync(join(repo.dir, 'tests', 'write'), { recursive: true });
    writeFileSync(join(repo.dir, 'playwright.config.ts'), `import { defineConfig } from '@playwright/test';
export default defineConfig({
  projects: [
    { name: 'setup', testDir: './tests', testMatch: /auth\\.setup\\.ts/ },
    { name: 'read', testDir: './tests/read', dependencies: ['setup'] },
    { name: 'write', testDir: './tests/write', dependencies: ['read'] },
  ],
});
`);
    writeFileSync(join(repo.dir, 'tests', 'auth.setup.ts'), `import { test } from '@playwright/test';
test('sign in', async ({ page }) => { await page.setContent('<p>login</p>'); });
`);
    writeFileSync(join(repo.dir, 'tests', 'read', 'list.spec.ts'), `import { expect, test } from '@playwright/test';
test('shows invoice list', async ({ page }) => {
  await page.setContent('<h1>Invoices</h1>');
  await expect(page.locator('h1')).toHaveText('Invoices');
});
`);
    const depProfile = {
      ...JSON.parse(readFileSync(join(repo.dir, '.scenario-test', 'profile.json'), 'utf8')),
      testDir: 'tests',
      configFiles: ['playwright.config.ts'],
      runCommand: 'npx playwright test {spec} --project=read',
    };
    const result = await runPlaywright({ cwd: repo.dir, profile: depProfile, environment: 'local', spec: 'tests/read/list.spec.ts', outDir: join(repo.home, 'dep-read'), label: 'dep-read', env: repo.env });
    assert.equal(result.problem, null);
    assert.equal(result.exitCode, 0);
    const tests = allTests(JSON.parse(readFileSync(result.reportFile, 'utf8')));
    const setupResults = tests.flatMap((s) => s.tests.filter((item) => item.projectName === 'setup').flatMap((item) => item.results));
    const readResults = tests.flatMap((s) => s.tests.filter((item) => item.projectName === 'read').flatMap((item) => item.results));
    assert.equal(setupResults.length, 1);
    assert.equal(setupResults[0].attachments.some((a) => a.name === 'video'), false, 'setup project must stay unrecorded');
    assert.equal(readResults.length, 1);
    assert.equal(readResults[0].attachments.some((a) => a.name === 'video'), true, 'target read project must record video');
    const dashboardHtml = readFileSync(result.dashboardFile, 'utf8');
    assert.match(dashboardHtml, /shows invoice list/);
    assert.doesNotMatch(dashboardHtml, /sign in/);
  } finally {
    repo.cleanup();
  }
});

test('a helper project records video only when it cannot also run as a dependency of a project that runs the target', () => {
  const configDir = resolve('/repo');
  const target = resolve('/repo/tests/read/list.spec.ts');
  const recorded = (projects, extra = {}) => [...targetProjectsToRecord(projects, { configDir, target, skipped: [], path, ...extra })].sort();
  assert.deepEqual(recorded([{ name: 'read', testDir: 'tests/read' }, { name: 'write', testDir: 'tests/write', dependencies: ['read'] }]), ['read']);
  assert.deepEqual(recorded([{ name: 'bootstrap', testDir: 'tests/read' }, { name: 'main', testDir: 'tests/read', dependencies: ['bootstrap'] }]), ['main']);
  assert.deepEqual(recorded([{ name: 'bootstrap' }, { name: 'main', dependencies: ['bootstrap'] }], { testDir: 'tests' }), ['main']);
  assert.deepEqual(recorded([{ name: 'prepare', testDir: 'tests/read' }, { name: 'mid', testDir: 'tests/other', dependencies: ['prepare'] }, { name: 'main', testDir: 'tests', dependencies: ['mid'] }]), ['main']);
  assert.deepEqual(recorded([{ name: 'read', testDir: 'tests' }, { name: 'write', testDir: 'tests', testMatch: '**/*.{spec,test}.ts', dependencies: ['read'] }]), ['write']);
  const sticky = /tests[\\/]read[\\/]/g;
  const regexLayout = [{ name: 'read', testDir: 'tests', testMatch: sticky }, { name: 'write', testDir: 'tests', testMatch: /tests[\\/]write[\\/]/, dependencies: ['read'] }];
  assert.deepEqual(recorded(regexLayout), ['read']);
  assert.deepEqual(recorded(regexLayout), ['read']);
  assert.deepEqual(recorded([{ name: 'read', testDir: 'tests' }, { name: 'write', testDir: 'tests', testIgnore: [/read/], dependencies: ['read'] }]), ['read']);
  assert.deepEqual(recorded([{ name: 'read', testDir: 'tests' }, { name: 'write', testDir: 'tests', testIgnore: '**/read/**', dependencies: ['read'] }]), ['write']);
  assert.deepEqual(recorded([{ name: 'read', testDir: 'tests/read' }, { name: 'write', testDir: 'tests/write', dependencies: ['read'], teardown: 'cleanup' }, { name: 'cleanup', testDir: 'tests/read' }]), ['read']);
  for (const name of ['setup', 'globalSetup', 'authSetup', 'auth-setup', 'authenticate', 'loginFlow', 'signIn', 'sign-in', 'seeding', 'teardown']) {
    assert.deepEqual(recorded([{ name, testDir: 'tests/read' }, { name: 'write', testDir: 'tests/write', dependencies: [name] }]), [], name);
  }
  assert.deepEqual(recorded([{ name: 'read', testDir: 'tests/read' }, { name: 'write', testDir: 'tests/write', dependencies: ['read'] }], { skipped: ['read'] }), []);
  assert.deepEqual(recorded([{ name: 'read', testDir: 'tests/read' }, { name: 'write', testDir: 'tests/write', dependencies: ['read'] }], { target: resolve('/repo/tests/read/setup.ts') }), []);
  assert.deepEqual(recorded([{ name: 'read', testDir: 'tests/read' }, { name: 'write', testDir: 'tests/write', dependencies: ['read'] }], { target: '' }), []);
  assert.deepEqual(recorded([{ name: 'read', testDir: '..e2e' }, { name: 'write', testDir: 'tests/write', dependencies: ['read'] }], { target: resolve('/repo/..e2e/list.spec.ts') }), ['read']);
});

test('a helper project that also runs as a dependency stays unrecorded and its passing tests get no card, even in the target spec file', async () => {
  const repo = copyFixture();
  try {
    mkdirSync(join(repo.dir, 'tests', 'read'), { recursive: true });
    writeFileSync(join(repo.dir, 'playwright.config.ts'), `import { defineConfig } from '@playwright/test';
export default defineConfig({
  projects: [
    { name: 'bootstrap', testDir: './tests/read' },
    { name: 'main', testDir: './tests/read', dependencies: ['bootstrap'] },
  ],
});
`);
    writeFileSync(join(repo.dir, 'tests', 'read', 'sign-in.spec.ts'), `import { test } from '@playwright/test';
test('types the password', async ({ page }) => { await page.setContent('<input value="not-a-real-password">'); });
`);
    writeFileSync(join(repo.dir, 'tests', 'read', 'list.spec.ts'), `import { expect, test } from '@playwright/test';
test('shows invoice list', async ({ page }) => {
  await page.setContent('<h1>Invoices</h1>');
  await expect(page.locator('h1')).toHaveText('Invoices');
});
`);
    const depProfile = {
      ...JSON.parse(readFileSync(join(repo.dir, '.scenario-test', 'profile.json'), 'utf8')),
      testDir: 'tests',
      configFiles: ['playwright.config.ts'],
      runCommand: 'npx playwright test {spec} --project=main',
    };
    const result = await runPlaywright({ cwd: repo.dir, profile: depProfile, environment: 'local', spec: 'tests/read/list.spec.ts', outDir: join(repo.home, 'dep-bootstrap'), label: 'dep-bootstrap', env: repo.env });
    assert.equal(result.problem, null);
    assert.equal(result.exitCode, 0);
    const runs = allTests(JSON.parse(readFileSync(result.reportFile, 'utf8'))).flatMap((s) => s.tests.map((item) => ({ title: s.title, project: item.projectName, video: item.results.some((r) => r.attachments.some((a) => a.name === 'video')) })));
    assert.deepEqual(runs.filter((r) => r.project === 'bootstrap').map((r) => [r.title, r.video]).sort(), [['shows invoice list', false], ['types the password', false]]);
    assert.deepEqual(runs.filter((r) => r.project === 'main').map((r) => [r.title, r.video]), [['shows invoice list', true]]);
    const dashboardHtml = readFileSync(result.dashboardFile, 'utf8');
    assert.match(dashboardHtml, /shows invoice list/);
    assert.doesNotMatch(dashboardHtml, /types the password/);
    assert.doesNotMatch(dashboardHtml, /project=bootstrap/);
  } finally {
    repo.cleanup();
  }
});

test('the spec filter also matches the spec path relative to the workDir Playwright runs from', () => {
  const pattern = new RegExp(specFilterPattern(fx.dir, 'ui/web-e2e/tests/cart.spec.ts', undefined, join(fx.dir, 'ui', 'web-e2e')));
  assert.equal(pattern.test('tests/cart.spec.ts'), true);
  assert.equal(pattern.test('ui/web-e2e/tests/cart.spec.ts'), true);
  assert.equal(pattern.test('web-e2e/tests/cart.spec.ts'), false);
});
