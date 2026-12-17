import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main as checkSpecMain } from '../../scripts/check-spec.mjs';
import { validateBrief } from '../../scripts/lib/evidence.mjs';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const skillDir = join(root, 'skills', 'scenario-test');
const skillFiles = ['SKILL.md', 'spec-shape.md', 'outcomes.md', 'privacy.md', 'profile.md', 'cause.md', 'notes.md', 'requirements.md'];

function readSkillFiles() {
  return skillFiles.map((name) => [name, readFileSync(join(skillDir, name), 'utf8')]);
}

test('the description loaded into every session is one line of at most 300 characters', () => {
  const skill = readFileSync(join(skillDir, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
  const parsed = skill.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  assert.ok(parsed, 'SKILL.md must start with a closed frontmatter block');
  const match = parsed[1].match(/^description:[ \t]*(.*)$/m);
  assert.ok(match, 'frontmatter has no description line');
  assert.ok(match[1].trim().length <= 300, 'description exceeds 300 characters');
});

test('the SKILL.md body stays within 13500 bytes', () => {
  const skill = readFileSync(join(skillDir, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
  const parsed = skill.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  assert.ok(parsed, 'SKILL.md must start with a closed frontmatter block');
  assert.ok(Buffer.byteLength(parsed[2], 'utf8') <= 13500, 'SKILL.md body exceeds 13500 bytes');
});

test('the requirements reference includes a valid brief example and the challenger is read-only', () => {
  const requirements = readFileSync(join(skillDir, 'requirements.md'), 'utf8');
  const example = [...requirements.matchAll(/```json\s*\n([\s\S]*?)\n```/g)].map((match) => JSON.parse(match[1]))
    .find((value) => Array.isArray(value?.requirements) && value.requirements.some((requirement) => requirement.dispute));
  assert.ok(example, 'requirements.md must contain a brief example with a dispute');
  assert.deepEqual(validateBrief(example), []);
  const agentPath = join(root, 'agents', 'requirements-challenger.md');
  assert.equal(existsSync(agentPath), true, 'the challenger agent must be at the plugin root');
  const agent = readFileSync(agentPath, 'utf8').replace(/\r\n/g, '\n');
  const frontmatter = agent.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(frontmatter, 'the challenger agent needs frontmatter');
  const fields = Object.fromEntries(frontmatter[1].split('\n').map((line) => line.match(/^([a-z]+):\s*(.*)$/)).filter(Boolean).map(([, key, value]) => [key, value.trim()]));
  assert.equal(fields.name, 'requirements-challenger');
  assert.ok(fields.description, 'the challenger agent needs a description');
  assert.deepEqual(fields.tools.split(/\s*,\s*/).sort(), ['Glob', 'Grep', 'Read']);
});

test('every script the skill files name exists', () => {
  for (const [file, content] of readSkillFiles()) {
    for (const match of content.matchAll(/scripts\/([a-z-]+\.mjs)/g)) {
      assert.ok(existsSync(join(root, 'scripts', match[1])), `${file} names missing scripts/${match[1]}`);
    }
  }
});

test('every command line script is named in SKILL.md', () => {
  const skill = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
  const scripts = readdirSync(join(root, 'scripts'))
    .filter((name) => name.endsWith('.mjs') && !name.endsWith('.test.mjs'));
  for (const name of scripts) assert.ok(skill.includes(name), `SKILL.md does not name scripts/${name}`);
});

test('every reference file is named in SKILL.md', () => {
  const skill = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
  for (const name of skillFiles.slice(1)) assert.ok(skill.includes(name), `SKILL.md does not name ${name}`);
});

test('the example spec in spec-shape.md passes check-spec', async () => {
  const content = readFileSync(join(skillDir, 'spec-shape.md'), 'utf8');
  const example = content.match(/```ts\s*\n([\s\S]*?)\n```/);
  assert.ok(example, 'spec-shape.md must contain a TypeScript example');
  const requirements = [...example[1].matchAll(/type:\s*'requirement',\s*description:\s*'(R[1-9]\d*)'/g)].map((match) => match[1]);
  const unique = [...new Set(requirements)];
  assert.ok(unique.length > 0, 'example must annotate at least one requirement');
  const fixture = mkdtempSync(join(tmpdir(), 'scenario-test-skill-'));
  const previousCwd = process.cwd();
  const previousExitCode = process.exitCode;
  const output = [];
  const write = process.stdout.write;
  try {
    mkdirSync(join(fixture, '.scenario-test'), { recursive: true });
    mkdirSync(join(fixture, 'tests'), { recursive: true });
    writeFileSync(join(fixture, '.scenario-test', 'profile.json'), JSON.stringify({
      version: 1,
      testDir: 'tests',
      specPath: 'tests/{ref}-{summary}.spec.ts',
      probePath: 'tests/scenario-test-probe.spec.ts',
      runCommand: 'npx playwright test {spec}',
      configFiles: [],
      environments: { local: { baseUrl: 'https://example.invalid/', testDataOnly: true, requires: [] } },
      redEnvironment: 'local',
      greenEnvironment: 'local',
    }), 'utf8');
    const spec = join(fixture, 'tests', 'scenario-skill-example.spec.ts');
    const requirementsPath = join(fixture, 'tests', 'scenario-skill-requirements.json');
    writeFileSync(spec, example[1], 'utf8');
    writeFileSync(requirementsPath, JSON.stringify({ requirements: unique.map((id) => ({ id })) }), 'utf8');
    process.chdir(fixture);
    process.stdout.write = (chunk) => {
      output.push(String(chunk));
      return true;
    };
    await checkSpecMain(['tests/scenario-skill-example.spec.ts', '--requirements', 'tests/scenario-skill-requirements.json']);
  } finally {
    process.stdout.write = write;
    process.chdir(previousCwd);
    if (process.exitCode !== previousExitCode) process.exitCode = previousExitCode ?? 0;
    rmSync(fixture, { recursive: true, force: true });
  }
  const result = JSON.parse(output.join(''));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.violations, []);
});

test('spec-shape takes role and name locators from the page accessibility tree and finds an unnamed dialog by its text', () => {
  const shape = readFileSync(join(skillDir, 'spec-shape.md'), 'utf8');
  assert.match(shape, /role and name locator[^\n]*accessibility tree/i);
  assert.ok(shape.includes("page.getByRole('dialog').filter({ hasText:"), 'spec-shape.md has no unnamed dialog example');
});
