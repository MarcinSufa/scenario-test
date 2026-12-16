import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBrand } from './branding.mjs';
import { environmentOf, assertSafeRelativePath, playwrightCwd, requiredSecrets, workDirProblem } from './context.mjs';
import { JIRA_ENV_NAMES } from './privacy.mjs';

export function timestamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

export function commitOf(cwd) {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

export function nextRunDate(dir, label) {
  let date = new Date();
  while (existsSync(join(dir, `${label}-${timestamp(date)}.report.json`)) || existsSync(join(dir, `${label}-${timestamp(date)}.log`)) || existsSync(join(dir, `${label}-${timestamp(date)}-dashboard`))) {
    date = new Date(date.getTime() + 1000);
  }
  return date;
}

export function playwrightProblem(run, report = null, classified = null, { allowNonZero = false } = {}) {
  if (run.problem || !run.started || !run.reportFile) return run.problem || 'Playwright did not start';
  if (!report || !classified) return null;
  if (!allowNonZero && run.exitCode !== 0) return `Playwright exited with code ${run.exitCode}`;
  if (report.errors?.length) return 'Playwright reported a run level error; see the log';
  return classified.problem || (classified.tests.length === 0 ? 'Playwright report is inconclusive' : null);
}

function escapePathForRegex(path) {
  return path.replaceAll('\\', '/').split('/').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]');
}

export function specFilterPattern(cwd, spec, testDir, runCwd = cwd) {
  const absolute = resolve(cwd, spec);
  const paths = new Set([spec, absolute]);
  for (const base of [testDir && resolve(cwd, testDir), runCwd !== cwd && runCwd].filter(Boolean)) {
    const rel = relative(base, absolute);
    if (rel !== '..' && !rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(rel)) paths.add(rel);
  }
  return `^(?:${[...paths].map(escapePathForRegex).join('|')})$`;
}

function isCommonJs(configPath) {
  if (configPath.endsWith('.cjs')) return true;
  if (!configPath.endsWith('.js')) return false;
  for (let dir = dirname(configPath); ; dir = dirname(dir)) {
    const packageFile = join(dir, 'package.json');
    if (existsSync(packageFile)) return JSON.parse(readFileSync(packageFile, 'utf8')).type !== 'module';
    if (dir === dirname(dir)) return true;
  }
}

// A project records video only when it may run the target spec and cannot also run as a dependency of such a project:
// Playwright runs a dependency's whole file set without the spec filter, so its sign-in and seed tests would be filmed.
// When a string glob makes this unclear, the project is assumed to run the target, which keeps its dependencies unrecorded.
// Setup-like names, teardowns and skipped projects never record: their pages sign in and a video would show the credentials.
export function targetProjectsToRecord(projects, { configDir, target, testDir, testMatch, testIgnore, skipped, path }) {
  if (!target || /(?:^|[./_-])(?:setup|teardown)\.[cm]?[jt]sx?$/i.test(target.replaceAll('\\', '/'))) return new Set();
  const unixTarget = target.replaceAll('\\', '/');
  const matches = (pattern) => [target, unixTarget].some((file) => {
    pattern.lastIndex = 0;
    return pattern.test(file);
  });
  const patterns = (value) => [value].flat().filter((pattern) => pattern !== undefined);
  const mayRun = (project) => {
    const rel = path.relative(path.resolve(configDir, project.testDir || testDir || '.'), target);
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false;
    const match = patterns(project.testMatch ?? testMatch);
    if (match.length > 0 && match.every((pattern) => pattern instanceof RegExp) && !match.some(matches)) return false;
    return !patterns(project.testIgnore ?? testIgnore).some((pattern) => pattern instanceof RegExp && matches(pattern));
  };
  const byName = new Map(projects.map((project) => [project.name, project]));
  const dependencies = new Set();
  const visit = (project) => {
    for (const name of [...(project?.dependencies ?? []), ...(project?.teardown ? [project.teardown] : [])]) {
      if (dependencies.has(name)) continue;
      dependencies.add(name);
      visit(byName.get(name));
    }
  };
  const runners = projects.filter(mayRun);
  runners.forEach(visit);
  const teardowns = new Set(projects.map((project) => project.teardown).filter(Boolean));
  const setupLike = (name) => /(?:^|[^a-z])(?:setup|teardown|auth|log-?in|sign-?in|seed)/i.test(String(name ?? '').replace(/([a-z0-9])([A-Z])/g, '$1-$2'));
  return new Set(runners.map((project) => project.name).filter((name) => !dependencies.has(name) && !teardowns.has(name) && !skipped.includes(name) && !setupLike(name)));
}

function generatedConfigSource(configPath, skipSetup, targetSpec) {
  const commonJs = isCommonJs(configPath);
  const specifier = JSON.stringify(`./${basename(configPath)}`);
  // Playwright also accepts import syntax in a .js config of a CommonJS package; require then returns it under default.
  const load = commonJs
    ? `const _path = require('node:path');\nconst loaded = require(${specifier});\nconst base = loaded.default ?? loaded;`
    : `import _path from 'node:path';\nimport base from ${specifier};`;
  // The function is copied as source so the generated config and the unit tests run the same code.
  return `${load}

const { projects = [], ...rest } = base;
const targetProjectsToRecord = ${targetProjectsToRecord.toString()};
const helpers = new Set(projects.flatMap((p) => [...(p.dependencies ?? []), ...(p.teardown ? [p.teardown] : [])]));
const skippedNames = ${JSON.stringify(skipSetup)};
const skipped = new Map(projects.filter((p) => skippedNames.includes(p.name)).map((p) => [p.name, p.dependencies ?? []]));
const withoutSkipped = (names, seen = new Set()) => [...new Set(names.flatMap((name) => {
  if (!skipped.has(name)) return [name];
  if (seen.has(name)) return [];
  seen.add(name);
  return withoutSkipped(skipped.get(name), seen);
}))];
const runnable = projects.map((p) => ({ ...p, dependencies: withoutSkipped(p.dependencies ?? []) }));
const recorded = targetProjectsToRecord(runnable, { configDir: ${JSON.stringify(dirname(configPath))}, target: ${JSON.stringify(targetSpec ?? '')}, testDir: rest.testDir, testMatch: rest.testMatch, testIgnore: rest.testIgnore, skipped: skippedNames, path: _path });
const withVideo = (p) => {
  if (recorded.has(p.name)) return { ...p, use: { ...p.use, video: 'on' }, metadata: { ...p.metadata, scenarioTestRecorded: true } };
  return helpers.has(p.name) ? p : { ...p, use: { ...p.use, video: 'on' } };
};

${commonJs ? 'module.exports =' : 'export default'} projects.length
  ? { ...rest, projects: runnable.map(withVideo) }
  : { ...rest, use: { ...rest.use, video: 'on' } };
`;
}

export async function runPlaywright({ cwd, profile, environment, spec, outDir, label, extraEnv = {}, env = process.env, now = new Date(), skipSetup = [] }) {
  const safeSpec = assertSafeRelativePath(spec);
  const selectedEnvironment = environmentOf(profile, environment);
  const fileBase = `${label}-${timestamp(now)}`;
  const reportFile = resolve(outDir, `${fileBase}.report.json`);
  const logFile = resolve(outDir, `${fileBase}.log`);
  const dashboardDir = resolve(outDir, `${fileBase}-dashboard`);
  const dashboardFile = join(dashboardDir, 'index.html');
  mkdirSync(outDir, { recursive: true });
  if (existsSync(reportFile) || existsSync(logFile) || existsSync(dashboardDir)) {
    return { started: false, exitCode: null, reportFile, logFile, dashboardFile, problem: 'A report, log or dashboard already exists for this run' };
  }

  const wdProblem = workDirProblem(cwd, profile);
  if (wdProblem) {
    return { started: false, exitCode: null, reportFile, logFile, dashboardFile, problem: wdProblem };
  }
  const runCwd = playwrightCwd(cwd, profile);

  const targetSpec = resolve(cwd, safeSpec);
  const artifactsDir = resolve(outDir, `${fileBase}-artifacts`);
  const reporterPath = fileURLToPath(new URL('../../reporter/dashboard-reporter.ts', import.meta.url));
  const specPattern = specFilterPattern(cwd, safeSpec, profile.testDir, runCwd);
  const baseConfig = profile.configFiles?.[0] ? resolve(cwd, profile.configFiles[0]) : null;
  const videoConfig = baseConfig ? join(dirname(baseConfig), `.scenario-test-${fileBase}.config${extname(baseConfig)}`) : null;
  const configFlag = videoConfig ? ` --config="${videoConfig}"` : '';
  const command = `${profile.runCommand.replaceAll('{spec}', `"${specPattern}"`)}${configFlag} --reporter=list,json,"${reporterPath}" --retries=0 --output="${artifactsDir}"`;
  const childEnv = {
    ...env,
    SCENARIO_TEST_REQUIREMENTS_FILE: join(outDir, 'requirements.json'),
    ...extraEnv,
    PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile,
    PLAYWRIGHT_JSON_OUTPUT_NAME: reportFile,
    SCENARIO_TEST_DASHBOARD_DIR: dashboardDir,
    SCENARIO_TEST_DASHBOARD_BRAND: JSON.stringify(resolveBrand(cwd, profile.dashboard)),
    SCENARIO_TEST_MASK_VALUES: JSON.stringify(Object.values(requiredSecrets(cwd, profile, env)).filter(Boolean)),
    SCENARIO_TEST_TEST_DATA_ONLY: selectedEnvironment.testDataOnly ? '1' : '0',
  };
  if (profile.baseUrlVar) childEnv[profile.baseUrlVar] = selectedEnvironment.baseUrl;
  const jiraNames = new Set(JIRA_ENV_NAMES.map((name) => name.toUpperCase()));
  for (const name of Object.keys(childEnv)) if (jiraNames.has(name.toUpperCase())) delete childEnv[name];

  if (videoConfig) writeFileSync(videoConfig, generatedConfigSource(baseConfig, skipSetup, targetSpec), { flag: 'wx' });
  try {
    return await spawnRun({ command, cwd: runCwd, childEnv, logFile, reportFile, dashboardFile });
  } finally {
    if (videoConfig) rmSync(videoConfig, { force: true });
  }
}

async function spawnRun({ command, cwd, childEnv, logFile, reportFile, dashboardFile }) {
  const log = createWriteStream(logFile, { flags: 'wx' });
  let child;
  try {
    child = spawn(command, { shell: true, cwd, env: childEnv });
  } catch (error) {
    log.end();
    return { started: false, exitCode: null, reportFile, logFile, dashboardFile, problem: `Could not start Playwright: ${error.message}` };
  }
  child.stdout?.pipe(log, { end: false });
  child.stderr?.pipe(log, { end: false });

  const result = await new Promise((resolveResult) => {
    let started = true;
    let spawnProblem = null;
    child.once('error', (error) => {
      started = false;
      spawnProblem = `Could not start Playwright: ${error.message}`;
    });
    child.once('close', (exitCode) => {
      log.end(() => {
        resolveResult({ started, exitCode, spawnProblem });
      });
    });
  });

  let problem = result.spawnProblem;
  if (!problem && !existsSync(reportFile)) problem = 'Playwright finished with no report file';
  return { started: result.started, exitCode: result.exitCode, reportFile, logFile, dashboardFile, problem };
}
