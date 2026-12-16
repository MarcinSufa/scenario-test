import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { BRAND_FILES } from './branding.mjs';

export function homeDir(env = process.env) {
  return env.SCENARIO_TEST_HOME ? resolve(env.SCENARIO_TEST_HOME) : join(homedir(), '.scenario-test');
}

export function slugOfUrl(url) {
  let value = String(url).trim();
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  value = value.replace(/^[^/@:]+@/, '');
  value = value.replace(/^[^/]+@/, '');
  value = value.replace(/\.git\/?$/i, '').replace(/\/+$/, '');
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

export function repoSlug(cwd) {
  try {
    const remote = git(cwd, ['remote', 'get-url', 'origin']);
    if (remote) return slugOfUrl(remote);
  } catch {}
  const commonDir = git(cwd, ['rev-parse', '--git-common-dir']);
  return `local-${basename(dirname(resolve(cwd, commonDir))).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
}

// A wrapper such as dotenv has a -c of its own, so only the arguments Playwright receives are read.
function choosesConfig(runCommand) {
  const playwrightArgs = runCommand.match(/\bplaywright\s+test\b(.*)/s)?.[1] ?? runCommand.split(/\s--\s/).at(-1);
  return /(?:^|\s)(?:--config(?=[\s=]|$)|-c)/.test(playwrightArgs);
}

export function validateProfile(value) {
  const problems = [];
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return ['profile must be an object'];
  if (value.version !== 1) problems.push('version must be 1');
  if (typeof value.testDir !== 'string' || !value.testDir) problems.push('testDir must be a non-empty string');
  if (typeof value.specPath !== 'string' || !value.specPath) problems.push('specPath must be a non-empty string');
  if (typeof value.probePath !== 'string' || !value.probePath) problems.push('probePath must be a non-empty string');
  if (typeof value.runCommand !== 'string' || !value.runCommand.includes('{spec}')) problems.push('runCommand must contain {spec}');
  else if (choosesConfig(value.runCommand)) problems.push('runCommand must not set --config or -c, because the plugin passes its own; name the config file in configFiles instead');
  if (value.workDir !== undefined) {
    try {
      assertSafeRelativePath(value.workDir);
    } catch {
      problems.push('workDir must be a relative path inside the repository');
    }
  }
  if (!Array.isArray(value.configFiles) || value.configFiles.some((file) => typeof file !== 'string')) problems.push('configFiles must be an array of paths');
  if (!value.environments || typeof value.environments !== 'object' || Array.isArray(value.environments) || Object.keys(value.environments).length === 0) {
    problems.push('environments must contain at least one environment');
  } else {
    for (const [name, environment] of Object.entries(value.environments)) {
      if (!environment || typeof environment !== 'object' || Array.isArray(environment)) {
        problems.push(`environment ${name} must be an object`);
        continue;
      }
      let url;
      try {
        url = new URL(environment.baseUrl);
      } catch {}
      if (!url || !['http:', 'https:'].includes(url.protocol)) problems.push(`environment ${name} baseUrl must be an http or https URL`);
      else if (url.username || url.password) problems.push(`environment ${name} baseUrl must not contain credentials`);
      if (typeof environment.testDataOnly !== 'boolean') problems.push(`environment ${name} testDataOnly must be a boolean`);
      if (!Array.isArray(environment.requires) || environment.requires.some((item) => typeof item !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(item))) {
        problems.push(`environment ${name} requires must be an array of environment variable names`);
      }
      if (environment.startedByPlaywright !== undefined && typeof environment.startedByPlaywright !== 'boolean') {
        problems.push(`environment ${name} startedByPlaywright must be a boolean`);
      }
    }
  }
  for (const field of ['redEnvironment', 'greenEnvironment']) {
    if (typeof value[field] !== 'string' || !value.environments || !Object.hasOwn(value.environments, value[field])) {
      problems.push(`${field} must name an environment`);
    }
  }
  if (value.optionalSetup !== undefined) problems.push(...optionalSetupProblems(value));
  if (value.dashboard !== undefined) problems.push(...dashboardProblems(value.dashboard));
  return problems;
}

function dashboardProblems(dashboard) {
  if (!dashboard || typeof dashboard !== 'object' || Array.isArray(dashboard)) return ['dashboard must be an object'];
  const { brandName } = dashboard;
  const problems = [];
  if (brandName !== undefined && (typeof brandName !== 'string' || !brandName.trim() || brandName.length > 60)) problems.push('dashboard brandName must be a non-empty string of at most 60 characters');
  for (const [field, extensions] of Object.entries(BRAND_FILES)) {
    if (dashboard[field] === undefined) continue;
    try {
      if (extensions.includes(extname(assertSafeRelativePath(dashboard[field])).toLowerCase())) continue;
    } catch {}
    problems.push(`dashboard ${field} must be a relative path inside the repository ending in ${extensions.join(', ')}`);
  }
  return problems;
}

function optionalSetupProblems({ optionalSetup, configFiles }) {
  if (!optionalSetup || typeof optionalSetup !== 'object' || Array.isArray(optionalSetup)) return ['optionalSetup must be an object'];
  const problems = [];
  for (const [name, entry] of Object.entries(optionalSetup)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      problems.push(`optionalSetup ${name} must be an object`);
      continue;
    }
    if (typeof entry.provides !== 'string' || !entry.provides) problems.push(`optionalSetup ${name} provides must be a non-empty string`);
    if (entry.dataFile !== undefined && (typeof entry.dataFile !== 'string' || !entry.dataFile)) problems.push(`optionalSetup ${name} dataFile must be a non-empty string`);
  }
  if (Object.keys(optionalSetup).length && !configFiles?.[0]) problems.push('optionalSetup needs a Playwright config in configFiles');
  return problems;
}

export function skippedSetup(profile, needed = []) {
  const known = Object.keys(profile.optionalSetup ?? {});
  const unknown = needed.find((name) => !known.includes(name));
  if (unknown !== undefined) throw new Error(`Unknown optional setup ${unknown}. Known: ${known.join(', ') || 'none'}`);
  return known.filter((name) => !needed.includes(name));
}

function profileAt(path) {
  let profile;
  try {
    profile = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`Invalid profile at ${path}: ${error.message}`);
  }
  const problems = validateProfile(profile);
  if (problems.length) throw new Error(`Invalid profile at ${path}: ${problems.join('; ')}`);
  return { profile, path };
}

export function loadProfile(cwd, env = process.env) {
  const repositoryPath = join(cwd, '.scenario-test', 'profile.json');
  if (existsSync(repositoryPath)) return profileAt(repositoryPath);
  const homePath = join(homeDir(env), 'profiles', `${repoSlug(cwd)}.json`);
  if (existsSync(homePath)) return profileAt(homePath);
  throw new Error(`No profile found. Looked in ${repositoryPath} and ${homePath}`);
}

export function environmentOf(profile, name) {
  const known = Object.keys(profile.environments || {});
  const environment = profile.environments?.[name];
  if (!environment) throw new Error(`Unknown environment ${name}. Known environments: ${known.join(', ')}`);
  return {
    name,
    baseUrl: environment.baseUrl,
    startedByPlaywright: environment.startedByPlaywright ?? false,
    testDataOnly: environment.testDataOnly,
    requires: [...environment.requires],
  };
}

export function readEnvFile(path) {
  let contents;
  try {
    contents = readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  const values = {};
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '').trim();
    values[match[1]] = value;
  }
  return values;
}

export function requiredSecrets(cwd, profile, env = process.env) {
  const fileValues = profile.envFile ? readEnvFile(join(cwd, assertSafeRelativePath(profile.envFile))) : {};
  const names = [...new Set(Object.values(profile.environments).flatMap((item) => item.requires ?? []))];
  return Object.fromEntries(names.map((name) => [name, env[name] ?? fileValues[name] ?? '']));
}

export function specNameOf(specPath, profile) {
  let name = specPath.replaceAll('\\', '/');
  if (profile?.testDir) {
    const testDir = profile.testDir.replaceAll('\\', '/').replace(/\/$/, '');
    if (name.startsWith(`${testDir}/`)) name = name.slice(testDir.length + 1);
    else if (name === testDir) name = '';
  } else {
    name = basename(name);
  }
  const cleaned = name.replace(/\.spec\.[^.]+$/, '').replace(/\.[^.]+$/, '').replaceAll('_', '_u').replaceAll('/', '__').replace(/[^A-Za-z0-9_.-]/g, '_')
    .replace(/\.\./g, '_').replace(/^\./, '_').replace(/\.$/i, '_').replace(/\.lock$/i, '_')
    .replace(/@\{/g, '_').replace(/^@$/, '_').replace(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:$|\.)/i, '_$1') || '_';
  return cleaned;
}

export function withSpecLock(dir, specPath, operation) {
  const lockPath = join(dir, '.lock');
  const lock = { pid: process.pid, startedAt: new Date().toISOString(), specPath };
  let descriptor;
  try {
    descriptor = openSync(lockPath, 'wx');
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let holder;
    try { holder = JSON.parse(readFileSync(lockPath, 'utf8')); } catch {}
    const stale = (path) => {
      try { return Date.now() - statSync(path).mtimeMs > 60_000; } catch { return false; }
    };
    if ((!holder && stale(lockPath)) || stale(`${lockPath}.takeover`)) {
      const stalePath = stale(`${lockPath}.takeover`) ? `${lockPath}.takeover` : lockPath;
      try { unlinkSync(stalePath); } catch {}
      return withSpecLock(dir, specPath, operation);
    }
    if (holder && !processIsAlive(holder.pid)) {
      const takeoverPath = `${lockPath}.takeover`;
      let takeover;
      try { takeover = openSync(takeoverPath, 'wx'); } catch {}
      if (takeover === undefined) throw new Error(`Evidence is locked by pid ${holder.pid} since ${holder.startedAt} for ${holder.specPath || 'unknown spec'}`);
      closeSync(takeover);
      try {
        const current = JSON.parse(readFileSync(lockPath, 'utf8'));
        if (current.pid === holder.pid && current.startedAt === holder.startedAt && !processIsAlive(current.pid)) unlinkSync(lockPath);
      } catch {}
      try { unlinkSync(takeoverPath); } catch {}
      return withSpecLock(dir, specPath, operation);
    }
    throw new Error(`Evidence is locked by pid ${holder?.pid ?? 'unknown'} since ${holder?.startedAt ?? 'unknown'} for ${holder?.specPath ?? 'unknown spec'}`);
  }
  writeFileSync(descriptor, `${JSON.stringify(lock)}\n`);
  closeSync(descriptor);
  return Promise.resolve().then(operation).finally(() => {
    try {
      const current = JSON.parse(readFileSync(lockPath, 'utf8'));
      if (current.pid === lock.pid && current.startedAt === lock.startedAt) unlinkSync(lockPath);
    } catch {}
  });
}

export async function withDashboardLock(dashboardFile, operation, { waitMs = 5000, stepMs = 25 } = {}) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      return await withSpecLock(dirname(dashboardFile), dashboardFile, operation);
    } catch (error) {
      if (!error?.message?.startsWith('Evidence is locked by pid ')) throw error;
      if (Date.now() >= deadline) throw new Error(error.message.replace('Evidence is locked', 'The dashboard is locked'));
      await new Promise((done) => setTimeout(done, stepMs));
    }
  }
}

function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

export function evidenceDir(cwd, specName, env = process.env) {
  const path = join(homeDir(env), 'evidence', repoSlug(cwd), specName);
  mkdirSync(path, { recursive: true });
  return path;
}

export function playwrightCwd(cwd, profile) {
  return profile?.workDir ? resolve(cwd, assertSafeRelativePath(profile.workDir)) : cwd;
}

export function workDirProblem(cwd, profile) {
  if (!profile?.workDir) return null;
  const dir = playwrightCwd(cwd, profile);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return `workDir ${profile.workDir} is not a directory`;
  const rel = relative(realpathSync(cwd), realpathSync(dir));
  if (!rel) return `workDir ${profile.workDir} is the repository root; leave workDir out instead`;
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return `workDir ${profile.workDir} points outside the repository`;
  return null;
}

export function assertSafeRelativePath(path) {
  if (typeof path !== 'string' || path.length === 0 || path.split('/').some((segment) => !/^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/.test(segment) || segment === '.' || segment === '..')) {
    throw new Error(`Unsafe relative path: ${path}`);
  }
  return path;
}
