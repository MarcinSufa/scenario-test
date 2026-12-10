import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';

const fixtureDir = dirname(fileURLToPath(import.meta.url));
const projectDir = join(fixtureDir, 'project');
const tempRoot = join(fixtureDir, '.tmp');

export function copyFixture() {
  mkdirSync(tempRoot, { recursive: true });
  const dir = mkdtempSync(join(tempRoot, 'fixture-'));
  const home = mkdtempSync(join(tmpdir(), 'scenario test home '));
  try {
    cpSync(projectDir, dir, { recursive: true });
    writeFileSync(join(dir, '.env.fixture'), 'FIXTURE_USER=fixture-user-value\n');
    writeFileSync(join(dir, '.gitignore'), '.env.fixture\n');
    execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'pipe' });
    execFileSync('git', ['config', 'user.email', 'fixture@example.invalid'], { cwd: dir, stdio: 'pipe' });
    execFileSync('git', ['config', 'user.name', 'Scenario Fixture'], { cwd: dir, stdio: 'pipe' });
    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'pipe' });
    execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: dir, stdio: 'pipe' });
    return {
      dir: resolve(dir),
      home,
      env: { ...process.env, SCENARIO_TEST_HOME: home },
      cleanup() {
        rmSync(dir, { recursive: true, force: true });
        rmSync(home, { recursive: true, force: true });
      },
    };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
}

export async function serveFrom(checkout) {
  const script = join(checkout, 'node_modules', 'fake-dev-server', 'server.js');
  mkdirSync(dirname(script), { recursive: true });
  writeFileSync(script, "require('node:http').createServer((q, s) => s.end('ok')).listen(0, '127.0.0.1', function () { console.log(this.address().port); });\n", 'utf8');
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'ignore'] });
  const port = await new Promise((resolvePort) => child.stdout.once('data', (data) => resolvePort(Number(String(data).trim()))));
  return { port, stop: () => child.kill() };
}
