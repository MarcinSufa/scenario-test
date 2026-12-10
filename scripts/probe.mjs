import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { evidenceDir, environmentOf, homeDir, repoSlug, loadProfile, assertSafeRelativePath } from './lib/context.mjs';
import { runPlaywright, timestamp } from './lib/playwright-run.mjs';
import { PROBE_MARKER, probeOwnershipPath } from './preflight.mjs';

function allTests(report) {
  const tests = [];
  function visit(suites) {
    for (const suite of suites || []) {
      for (const spec of suite.specs || []) tests.push(spec);
      visit(suite.suites);
    }
  }
  visit(report?.suites);
  return tests;
}

function baseUrlKey(value) {
  return value.endsWith('/') ? value.slice(0, -1) : value;
}

function lastProbePath(cwd, environment, env) {
  const safeEnvironment = assertSafeRelativePath(environment);
  return join(homeDir(env), 'evidence', repoSlug(cwd), '_probe', `last-${safeEnvironment}.json`);
}

function runDate(outDir) {
  let date = new Date();
  while (existsSync(join(outDir, `probe-${timestamp(date)}.report.json`)) || existsSync(join(outDir, `probe-${timestamp(date)}.log`))) {
    date = new Date(date.getTime() + 1000);
  }
  return date;
}

function failedOutsideProbe(report, cwd, probePath) {
  return allTests(report).some((spec) => {
    if (spec.file && resolve(cwd, spec.file) === probePath) return false;
    return (spec.tests || []).some((item) => (item.results || []).some((result) => result.status === 'failed'));
  });
}

function probeWithoutResult(report, cwd, probePath) {
  return allTests(report).some((spec) => spec.file && resolve(cwd, spec.file) === probePath && (spec.tests || []).some((item) => !Array.isArray(item.results) || item.results.length === 0));
}

function probeOutputPath(outDir, date) {
  return join(outDir, `probe-${timestamp(date)}.json`);
}

function emptyResult(kind, expectedBaseUrl, logFile = null) {
  return { ok: false, kind, effectiveBaseUrl: null, expectedBaseUrl, snapshot: null, snapshotFile: null, logFile };
}

export function readLastProbe(cwd, environment, env = process.env) {
  try {
    const value = JSON.parse(readFileSync(lastProbePath(cwd, environment, env), 'utf8'));
    if (typeof value.effectiveBaseUrl !== 'string' || typeof value.at !== 'string' || Number.isNaN(Date.parse(value.at))) return null;
    return { effectiveBaseUrl: value.effectiveBaseUrl, at: value.at };
  } catch {
    return null;
  }
}

export async function probe({ cwd, profile, environment, route = null, env = process.env, extraEnv = {} }) {
  const selectedEnvironment = environmentOf(profile, environment);
  const expectedBaseUrl = selectedEnvironment.baseUrl;
  if (route !== null && !selectedEnvironment.testDataOnly) return emptyResult('snapshot-refused', expectedBaseUrl);

  let spec;
  try {
    spec = assertSafeRelativePath(profile.probePath);
  } catch {
    return emptyResult('probe-path-taken', expectedBaseUrl);
  }
  const specPath = resolve(cwd, spec);
  if (existsSync(specPath)) return emptyResult('probe-path-taken', expectedBaseUrl);

  const outDir = evidenceDir(cwd, '_probe', env);
  const date = runDate(outDir);
  const resultPath = probeOutputPath(outDir, date);
  const ownerPath = probeOwnershipPath(cwd, profile, env);
  mkdirSync(dirname(specPath), { recursive: true });
  const pageFixture = route === null ? '' : 'page, ';
  const source = [
    `${PROBE_MARKER} ${randomUUID()}`,
    "import { test } from '@playwright/test';",
    "import { writeFileSync } from 'node:fs';",
    `test('scenario-test probe', async ({ ${pageFixture}baseURL }) => {`,
    '  let snapshot = null;',
    '  if (process.env.SCENARIO_TEST_PROBE_ROUTE) {',
    '    await page.goto(process.env.SCENARIO_TEST_PROBE_ROUTE);',
    "    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});",
    "    snapshot = await page.locator('body').ariaSnapshot();",
    '  }',
    '  writeFileSync(process.env.SCENARIO_TEST_PROBE_OUT, JSON.stringify({ baseURL: baseURL ?? null, snapshot }));',
    '});',
  ].join('\n');

  try {
    writeFileSync(specPath, source, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') return emptyResult('probe-path-taken', expectedBaseUrl);
    throw error;
  }
  writeFileSync(ownerPath, JSON.stringify({ content: source }));

  let successful = false;
  try {
    const run = await runPlaywright({
      cwd,
      profile,
      environment,
      spec,
      outDir,
      label: 'probe',
      extraEnv: {
        ...extraEnv,
        SCENARIO_TEST_PROBE_OUT: resultPath,
        SCENARIO_TEST_PROBE_ROUTE: route ?? '',
      },
      env,
      now: date,
    });

    if (!existsSync(resultPath)) {
      let report = null;
      if (existsSync(run.reportFile)) {
        try {
          report = JSON.parse(readFileSync(run.reportFile, 'utf8'));
        } catch {}
      }
      const kind = report && (failedOutsideProbe(report, cwd, specPath) || probeWithoutResult(report, cwd, specPath)) ? 'dependency-failed' : 'not-run';
      return emptyResult(kind, expectedBaseUrl, run.logFile);
    }

    let output;
    try {
      output = JSON.parse(readFileSync(resultPath, 'utf8'));
    } catch {
      return emptyResult('not-run', expectedBaseUrl, run.logFile);
    }
    if (run.problem || !run.started || run.exitCode !== 0) return emptyResult('inconclusive', expectedBaseUrl, run.logFile);
    const effectiveBaseUrl = typeof output.baseURL === 'string' ? output.baseURL : null;
    if (effectiveBaseUrl === null) return emptyResult('not-run', expectedBaseUrl, run.logFile);
    if (baseUrlKey(effectiveBaseUrl) !== baseUrlKey(expectedBaseUrl)) {
      unlinkSync(resultPath);
      return { ok: false, kind: 'base-url-mismatch', effectiveBaseUrl, expectedBaseUrl, snapshot: null, snapshotFile: null, logFile: run.logFile };
    }

    let snapshot = null;
    let snapshotFile = null;
    if (route !== null) {
      snapshot = typeof output.snapshot === 'string' ? output.snapshot : '';
      snapshotFile = join(outDir, `probe-${timestamp(date)}.snapshot.txt`);
      writeFileSync(snapshotFile, snapshot, { encoding: 'utf8', flag: 'wx' });
    }

    const record = { effectiveBaseUrl, at: new Date().toISOString() };
    const recordPath = lastProbePath(cwd, environment, env);
    mkdirSync(dirname(recordPath), { recursive: true });
    writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    successful = true;
    return { ok: true, kind: null, effectiveBaseUrl, expectedBaseUrl, snapshot, snapshotFile, logFile: run.logFile };
  } finally {
    if (!successful) try { unlinkSync(resultPath); } catch {}
    try {
      if (readFileSync(specPath, 'utf8') === source) unlinkSync(specPath);
    } catch {}
    try {
      const owner = JSON.parse(readFileSync(ownerPath, 'utf8'));
      if (owner.content === source) unlinkSync(ownerPath);
    } catch {}
  }
}

async function main() {
  const args = process.argv.slice(2);
  let environment;
  let route = null;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--env' && args[index + 1]) environment = args[++index];
    else if (args[index] === '--route' && args[index + 1]) route = args[++index];
    else throw new Error(`Unknown argument: ${args[index]}`);
  }
  const cwd = process.cwd();
  const { profile } = loadProfile(cwd);
  const result = await probe({ cwd, profile, environment: environment || profile.redEnvironment, route });
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`${JSON.stringify({ ok: false, error: error.message })}\n`);
    process.exitCode = 1;
  }
}
