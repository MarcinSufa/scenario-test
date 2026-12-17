import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { evidenceDir, environmentOf, homeDir, repoSlug, loadProfile, assertSafeRelativePath, requiredSecrets, skippedSetup } from './lib/context.mjs';
import { classifyReport } from './lib/classify.mjs';
import { recordStage } from './lib/outcome.mjs';
import { runPlaywright, timestamp } from './lib/playwright-run.mjs';
import { PROBE_MARKER, probeOwnershipPath } from './preflight.mjs';

function baseUrlKey(value) {
  return value.endsWith('/') ? value.slice(0, -1) : value;
}

export function lastProbePath(cwd, environment, env) {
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

function probeOutputPath(outDir, date) {
  return join(outDir, `probe-${timestamp(date)}.json`);
}

function emptyResult(kind, expectedBaseUrl, logFile = null, failure = null) {
  return { ok: false, kind, effectiveBaseUrl: null, expectedBaseUrl, snapshot: null, snapshotFile: null, logFile, failure };
}

export function readProbeRecord(path) {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof value.effectiveBaseUrl !== 'string' || typeof value.at !== 'string' || Number.isNaN(Date.parse(value.at))) return null;
    return { effectiveBaseUrl: value.effectiveBaseUrl, at: value.at };
  } catch {
    return null;
  }
}

export function readLastProbe(cwd, environment, env = process.env) {
  try { return readProbeRecord(lastProbePath(cwd, environment, env)); } catch { return null; }
}

function cygpath(path) {
  return execFileSync('cygpath', ['-u', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r?\n$/, '');
}

// Git Bash on Windows rewrites an argument such as /cart to C:/Program Files/Git/cart before node sees it.
export function typedRoute(route, restore = cygpath) {
  if (!/^[A-Za-z]:[\\/]/.test(route)) return route;
  let typed = '';
  try { typed = restore(route); } catch {}
  if (!typed.startsWith('/')) throw new Error(`The route "${route}" is a Windows path, not a page. Pass it without the leading slash, for example --route cart`);
  return typed;
}

export async function probe({ cwd, profile, environment, route = null, withSetup = [], env = process.env, extraEnv = {} }) {
  const skipSetup = skippedSetup(profile, withSetup);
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
    '  const writeResult = (result) => writeFileSync(process.env.SCENARIO_TEST_PROBE_OUT, JSON.stringify({ baseURL: baseURL ?? null, ...result }));',
    '  if (process.env.SCENARIO_TEST_PROBE_ROUTE) {',
    "    if (typeof page.locator('body').ariaSnapshot !== 'function') return writeResult({ routeUnsupported: true });",
    '    await page.goto(process.env.SCENARIO_TEST_PROBE_ROUTE);',
    "    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});",
    "    snapshot = await page.locator('body').ariaSnapshot();",
    '  }',
    '  writeResult({ snapshot });',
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
      skipSetup,
    });

    if (!existsSync(resultPath)) {
      let classified = null;
      try {
        const report = JSON.parse(readFileSync(run.reportFile, 'utf8'));
        classified = classifyReport(report, { cwd, specFile: spec, requirements: [], testDataOnly: selectedEnvironment.testDataOnly, secrets: requiredSecrets(cwd, profile, env) });
      } catch {}
      return emptyResult(classified?.kind ?? 'not-run', expectedBaseUrl, run.logFile, classified?.failure);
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
      return { ...emptyResult('base-url-mismatch', expectedBaseUrl, run.logFile), effectiveBaseUrl };
    }

    if (output.routeUnsupported) return { ...emptyResult('route-unsupported', expectedBaseUrl, run.logFile), effectiveBaseUrl, problem: '--route needs Playwright 1.49 or newer' };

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
  const withSetup = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--env' && args[index + 1]) environment = args[++index];
    else if (args[index] === '--route' && args[index + 1]) route = typedRoute(args[++index]);
    else if (args[index] === '--with-setup' && args[index + 1]) withSetup.push(args[++index]);
    else throw new Error(`Unknown argument: ${args[index]}`);
  }
  const cwd = process.cwd();
  const { profile } = loadProfile(cwd);
  const result = await probe({ cwd, profile, environment: environment || profile.redEnvironment, route, withSetup });
  process.stdout.write(`${JSON.stringify(result)}\n`);
  const { snapshot, ...recorded } = result;
  recordStage('probe', recorded);
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`${JSON.stringify({ ok: false, error: error.message })}\n`);
    recordStage('probe', { problem: error.message });
    process.exitCode = 1;
  }
}
