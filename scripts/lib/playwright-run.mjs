import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBrand } from './branding.mjs';
import { environmentOf, assertSafeRelativePath, requiredSecrets } from './context.mjs';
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

export function specFilterPattern(cwd, spec, testDir) {
  const absolute = resolve(cwd, spec);
  const paths = new Set([spec, absolute]);
  if (testDir) {
    const root = resolve(cwd, testDir);
    const fromTestDir = relative(root, absolute);
    if (fromTestDir !== '..' && !fromTestDir.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(fromTestDir)) paths.add(fromTestDir);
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

// Setup and teardown projects stay unrecorded: their pages sign in and a video would show the credentials.
function generatedConfigSource(configPath, skipSetup) {
  const commonJs = isCommonJs(configPath);
  const specifier = JSON.stringify(`./${basename(configPath)}`);
  // Playwright also accepts import syntax in a .js config of a CommonJS package; require then returns it under default.
  const load = commonJs ? `const loaded = require(${specifier});\nconst base = loaded.default ?? loaded;` : `import base from ${specifier};`;
  return `${load}

const { projects = [], ...rest } = base;
const helpers = new Set(projects.flatMap((p) => [...(p.dependencies ?? []), ...(p.teardown ? [p.teardown] : [])]));
const skipped = new Map(projects.filter((p) => ${JSON.stringify(skipSetup)}.includes(p.name)).map((p) => [p.name, p.dependencies ?? []]));
const withoutSkipped = (names, seen = new Set()) => [...new Set(names.flatMap((name) => {
  if (!skipped.has(name)) return [name];
  if (seen.has(name)) return [];
  seen.add(name);
  return withoutSkipped(skipped.get(name), seen);
}))];
const withVideo = (p) => (helpers.has(p.name) ? p : { ...p, use: { ...p.use, video: 'on' } });

${commonJs ? 'module.exports =' : 'export default'} projects.length
  ? { ...rest, projects: projects.map((p) => withVideo({ ...p, dependencies: withoutSkipped(p.dependencies ?? []) })) }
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

  const artifactsDir = resolve(outDir, `${fileBase}-artifacts`);
  const reporterPath = fileURLToPath(new URL('../../reporter/dashboard-reporter.ts', import.meta.url));
  const specPattern = specFilterPattern(cwd, safeSpec, profile.testDir);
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

  if (videoConfig) writeFileSync(videoConfig, generatedConfigSource(baseConfig, skipSetup), { flag: 'wx' });
  try {
    return await spawnRun({ command, cwd, childEnv, logFile, reportFile, dashboardFile });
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
