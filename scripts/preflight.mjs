import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { connect } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { environmentOf, homeDir, loadProfile, readEnvFile, playwrightCwd, repoSlug, assertSafeRelativePath, workDirProblem } from './lib/context.mjs';
import { recordStage } from './lib/outcome.mjs';

export const PROBE_MARKER = '// scenario-test probe: written and deleted by the plugin';

export function probeOwnershipPath(cwd, profile, env = process.env) {
  const path = assertSafeRelativePath(profile.probePath);
  const key = createHash('sha256').update(path).digest('hex').slice(0, 12);
  return join(homeDir(env), 'evidence', repoSlug(cwd), '_probe', `probe-owner-${key}.json`);
}

function isIgnored(cwd, path) {
  try {
    execFileSync('git', ['check-ignore', '-q', '--', path], { cwd, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function checkBaseUrl(baseUrl) {
  return new Promise((resolveResult) => {
    let url;
    try {
      url = new URL(baseUrl);
    } catch (error) {
      resolveResult({ checked: true, status: null, error: error.message });
      return;
    }
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || undefined,
      path: `${url.pathname}${url.search}`,
      method: 'GET',
      rejectUnauthorized: false,
    }, (response) => {
      response.resume();
      resolveResult({ checked: true, status: response.statusCode ?? null, error: null });
    });
    request.setTimeout(10_000, () => request.destroy(new Error('Request timed out')));
    request.once('error', (error) => resolveResult({ checked: true, status: null, error: error.message }));
    request.end();
  });
}

function portOf(url) {
  return Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
}

async function isLoopback(hostname) {
  try {
    const addresses = await lookup(hostname.replace(/^\[|\]$/g, ''), { all: true });
    return addresses.some(({ address }) => address === '::1' || address.startsWith('127.'));
  } catch {
    return false;
  }
}

function answersOnLoopback(port) {
  return new Promise((resolveResult) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.setTimeout(2_000, () => socket.destroy());
    socket.once('connect', () => { socket.destroy(); resolveResult(true); });
    socket.once('close', () => resolveResult(false));
    socket.once('error', () => resolveResult(false));
  });
}

const splitCommandLine = (commandLine) => [...commandLine.matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, bare]) => quoted ?? bare);

function listenerArgs(port) {
  try {
    if (process.platform === 'win32') {
      const script = `$p = (Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess; if ($p) { (Get-CimInstance Win32_Process -Filter "ProcessId=$p").CommandLine }`;
      return splitCommandLine(execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
    }
    const pid = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n')[0].trim();
    if (!pid) return [];
    // ps prints arguments without quotes, so a folder with a space in its name would be cut there.
    if (process.platform === 'linux') return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
    return splitCommandLine(execFileSync('ps', ['-o', 'command=', '-p', pid], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    return [];
  }
}

function normalisedPath(path) {
  const forward = path.replaceAll('\\', '/').replace(/\/{2,}/g, '/').replace(/\/$/, '');
  return process.platform === 'win32' ? forward.toLowerCase() : forward;
}

// Playwright's reuseExistingServer silently runs against any server already on the port, so a dev server
// from another worktree would be tested in place of this checkout's code.
export async function foreignServer(cwd, baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    return null;
  }
  const port = portOf(url);
  if (!(await isLoopback(url.hostname)) || !(await answersOnLoopback(port))) return null;
  const match = listenerArgs(port).map((arg) => arg.match(/^(.+?)[\\/]node_modules[\\/]/)).find(Boolean);
  if (!match) return null;
  const checkout = normalisedPath(match[1]);
  const here = normalisedPath(resolve(cwd));
  return here === checkout || here.startsWith(`${checkout}/`) ? null : { port, checkout };
}

export async function foreignServerProblem(cwd, baseUrl) {
  const server = await foreignServer(cwd, baseUrl);
  return server && `Port ${server.port} is served by a dev server from ${server.checkout}, not this checkout; Playwright would test that code. Stop it or free the port`;
}

function removeLeftoverProbe(cwd, profile, env) {
  const probePath = assertSafeRelativePath(profile.probePath);
  const absolutePath = resolve(cwd, probePath);
  if (!existsSync(absolutePath)) {
    return { removedProbe: false, probePathTaken: false };
  }
  let recorded;
  try {
    recorded = JSON.parse(readFileSync(probeOwnershipPath(cwd, profile, env), 'utf8')).content;
  } catch {
    return { removedProbe: false, probePathTaken: true };
  }
  if (typeof recorded !== 'string' || readFileSync(absolutePath, 'utf8') !== recorded) return { removedProbe: false, probePathTaken: true };
  unlinkSync(absolutePath);
  unlinkSync(probeOwnershipPath(cwd, profile, env));
  return { removedProbe: true, probePathTaken: false };
}

export async function preflight({ cwd, profile, environment, env = process.env }) {
  const selectedEnvironment = environmentOf(profile, environment);
  const workDirError = workDirProblem(cwd, profile);
  const envFile = profile.envFile ? assertSafeRelativePath(profile.envFile) : null;
  const storageState = profile.storageState ? assertSafeRelativePath(profile.storageState) : null;
  const envFilePath = envFile ? join(cwd, envFile) : null;
  const envFileMissing = Boolean(envFilePath && !existsSync(envFilePath));
  const fileValues = envFilePath ? readEnvFile(envFilePath) : {};
  const missing = selectedEnvironment.requires.filter((name) => {
    const value = env[name] ?? fileValues[name];
    return typeof value !== 'string' || value.trim() === '';
  });
  const notIgnored = [...new Set([envFile, storageState].filter((path) => path && !isIgnored(cwd, path)))];
  const paths = removeLeftoverProbe(cwd, profile, env);
  const baseUrl = selectedEnvironment.startedByPlaywright
    ? { checked: false, status: null, error: null }
    : await checkBaseUrl(selectedEnvironment.baseUrl);
  const otherServer = workDirError ? null : await foreignServer(playwrightCwd(cwd, profile), selectedEnvironment.baseUrl);
  const ok = !workDirError && missing.length === 0 && notIgnored.length === 0 && !paths.probePathTaken && (!baseUrl.checked || baseUrl.status !== null) && !otherServer;
  return { ok, workDirProblem: workDirError, missing, envFileMissing, notIgnored, baseUrl, foreignServer: otherServer, ...paths };
}

async function main() {
  const args = process.argv.slice(2);
  let environment;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--env') environment = args[++index];
    else throw new Error(`Unknown argument: ${args[index]}`);
  }
  const cwd = process.cwd();
  const { profile } = loadProfile(cwd);
  const result = await preflight({ cwd, profile, environment: environment || profile.redEnvironment });
  process.stdout.write(`${JSON.stringify(result)}\n`);
  recordStage('preflight', result);
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`${JSON.stringify({ ok: false, error: error.message })}\n`);
    recordStage('preflight', { problem: error.message });
    process.exitCode = 1;
  }
}
