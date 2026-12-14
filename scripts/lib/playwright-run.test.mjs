import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { copyFixture } from '../__fixtures__/copy-fixture.mjs';
import { playwrightProblem, runPlaywright, specFilterPattern } from './playwright-run.mjs';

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

test('a setup project that still runs keeps its dependency even when that dependency is skipped', async () => {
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
    const result = await runPlaywright({ cwd: optionalFx.dir, profile: setupProfile, environment: 'local', spec: 'tests/optional-main.spec.ts', outDir, label: 'optional-retained-dependency', skipSetup: ['seed'], env: optionalFx.env });
    assert.equal(result.problem, null);
    const projects = allTests(JSON.parse(readFileSync(result.reportFile, 'utf8'))).flatMap((spec) => spec.tests.filter((item) => item.results.length).map((item) => item.projectName));
    assert.ok(projects.includes('seed'));
    assert.ok(projects.includes('setup'));
    assert.ok(projects.includes('middle'));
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

test('the Dark mode button switches the page, ?theme forces a mode, and html.js survives both', async () => {
  const { chromium } = await import('@playwright/test');
  const r = await runPlaywright({ cwd: fx.dir, profile, environment: 'local', spec: 'tests/demo-2-clean.spec.ts', outDir, label: 'modes', env: fx.env });
  const url = pathToFileURL(r.dashboardFile).href;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ colorScheme: 'light' });
    const look = () => page.evaluate(() => [document.documentElement.classList.contains('js'), document.documentElement.classList.contains('dark'), getComputedStyle(document.body).backgroundColor]);
    const button = page.getByRole('button', { name: 'Dark mode' });
    await page.goto(url);
    assert.deepEqual(await look(), [true, false, 'rgb(255, 255, 255)']);
    await button.click({ timeout: 2000 });
    assert.deepEqual(await look(), [true, true, 'rgb(22, 23, 26)']);
    assert.equal(await button.getAttribute('aria-pressed'), 'true');
    await page.reload();
    assert.equal((await look())[1], true, 'the choice is remembered');
    await page.goto(`${url}?theme=light`);
    assert.equal((await look())[1], false);
  } finally {
    await browser.close();
  }
});
