import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { lastProbePath, readLastProbe, readProbeRecord } from '../probe.mjs';
import { assertSafeRelativePath, evidenceDir, homeDir, requiredSecrets, skippedSetup, specNameOf, withSpecLock } from './context.mjs';
import { assertEvidenceSpec, isReasoning, readEvidence, readRequirements, validateBrief, writeEvidence, writeRequirements } from './evidence.mjs';
import { maskDeep } from './privacy.mjs';
import { git, hasCommit, updateSnapshotRef } from './snapshot.mjs';

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const BUNDLE_REF = 'refs/heads/red';
const COMMIT_IDENTITY = Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap((role) => [
  [`GIT_${role}_NAME`, 'scenario-test'],
  [`GIT_${role}_EMAIL`, 'scenario-test@example.invalid'],
  [`GIT_${role}_DATE`, '2000-01-01T00:00:00Z'],
]));

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string';
const isOptionalText = (value) => value === undefined || value === null || isText(value);
const isDate = (value) => isText(value) && !Number.isNaN(Date.parse(value));
const isObjectId = (value) => isText(value) && OBJECT_ID.test(value);
const isListOf = (value, check) => Array.isArray(value) && value.every(check);

async function withScratchRepository(cwd, use) {
  const directory = mkdtempSync(join(tmpdir(), 'scenario-test-bundle-'));
  try {
    const format = git(cwd, ['rev-parse', '--show-object-format']).trim();
    git(directory, ['init', '--quiet', '--bare', '--template=', `--object-format=${format}`, 'repo.git']);
    return await use({
      scratchGit: (args, options) => git(directory, ['--git-dir=repo.git', ...args], options),
      repository: join(directory, 'repo.git'),
      bundle: join(directory, 'red.bundle'),
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function bundleOf(cwd, tree) {
  return withScratchRepository(cwd, ({ scratchGit, repository, bundle }) => {
    const objects = resolve(cwd, git(cwd, ['rev-parse', '--git-path', 'objects']).trim());
    writeFileSync(join(repository, 'objects', 'info', 'alternates'), `${objects.replaceAll('\\', '/')}\n`);
    const commit = scratchGit(['commit-tree', tree, '-m', 'red snapshot'], { env: COMMIT_IDENTITY }).trim();
    scratchGit(['update-ref', BUNDLE_REF, commit]);
    scratchGit(['bundle', 'create', '--quiet', bundle, BUNDLE_REF]);
    return readFileSync(bundle);
  });
}

function withoutLocalFiles(run) {
  if (!run) return run;
  const { reportFile, logFile, dashboard, ...rest } = run;
  return rest;
}

function withoutHomePaths(value, env) {
  const homes = [homeDir(env), homedir()].map((path) => resolve(path)).filter((path) => dirname(path) !== path);
  const patterns = homes.map((path) => {
    const parts = path.split(/[\\/]/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return new RegExp(`(?<![\\w.-])${parts.join('[\\\\/]+')}(?![\\w.-])`, 'gi');
  });
  return JSON.parse(JSON.stringify(value, (key, item) => isText(item) ? patterns.reduce((text, pattern) => text.replace(pattern, '~'), item) : item));
}

function assertFreeFolder(path) {
  let entries = [];
  try {
    entries = readdirSync(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`Cannot export into ${path}: ${error.code}`);
  }
  if (entries.length) throw new Error(`Export folder is not empty: ${path}`);
}

export async function exportEvidence({ cwd, profile, spec, out, env = process.env }) {
  const specFile = assertSafeRelativePath(spec.replaceAll('\\', '/'));
  const target = resolve(cwd, out);
  assertFreeFolder(target);
  const dir = evidenceDir(cwd, specNameOf(specFile, profile), env);
  assertEvidenceSpec(dir, specFile);
  return withSpecLock(dir, specFile, async () => {
    const evidence = readEvidence(dir);
    if (!evidence?.red) throw new Error('A red run is required before export');
    const { commit: redCommit, snapshot: redSnapshot } = evidence.red;
    const brief = readRequirements(dir);
    const probes = Object.keys(profile.environments).map((name) => [name, readLastProbe(cwd, name, env)]).filter(([, record]) => record);
    const manifest = { version: 1, specFile, reference: brief.reference, exportedAt: new Date().toISOString(), redCommit, redSnapshot, probes: probes.map(([name]) => name) };
    const secrets = requiredSecrets(cwd, profile, env);
    const portable = withoutHomePaths({ ...evidence, specFile, red: withoutLocalFiles(evidence.red), green: withoutLocalFiles(evidence.green) }, env);
    const contents = [
      ['manifest.json', json(manifest)],
      ['requirements.json', json(maskDeep({ ...brief, specFile }, secrets))],
      ['evidence.json', json(maskDeep(portable, secrets))],
      ...probes.map(([name, record]) => [`probes/${name}.json`, json(record)]),
      ['red.bundle', await bundleOf(cwd, redSnapshot)],
    ];
    for (const [name, content] of contents) {
      const path = join(target, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content, { flag: 'wx' });
    }
    return { out: target, files: contents.map(([name]) => name), redCommit };
  });
}

function regularFile(from, name) {
  const path = join(from, name);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error(`The import folder has no regular file ${name}`);
  return path;
}

function readObject(from, name) {
  const path = regularFile(from, name);
  let value;
  try { value = JSON.parse(readFileSync(path, 'utf8')); } catch {}
  if (!isObject(value)) throw new Error(`${name} must hold a JSON object`);
  return value;
}

function assertKnownEnvironment(profile, name) {
  if (!isText(name) || !Object.hasOwn(profile.environments, name)) throw new Error(`Unknown environment ${name}. Known environments: ${Object.keys(profile.environments).join(', ')}`);
  assertSafeRelativePath(name);
}

function isAssertion(assertion) {
  return isObject(assertion) && Number.isInteger(assertion.line) && assertion.line > 0 && isText(assertion.text) && !/[\r\n]/.test(assertion.text);
}

function isDerivedActual(derived) {
  return isObject(derived) && isText(derived.value) && isReasoning(derived.reasoning);
}

function isFact(fact) {
  return isObject(fact) && isText(fact.title) && isText(fact.outcome) && ['file', 'project', 'requirement', 'status', 'stepTitle', 'stepKind', 'message', 'errorHash', 'gapReason'].every((key) => isOptionalText(fact[key]))
    && (fact.assertion === undefined || isAssertion(fact.assertion)) && (fact.derivedActual === undefined || isDerivedActual(fact.derivedActual))
    && (fact.simulated === undefined || isListOf(fact.simulated, isText));
}

function isCause(cause) {
  return isObject(cause) && isText(cause.test) && isOptionalText(cause.project) && isListOf(cause.locations, (item) => isObject(item) && isText(item.file));
}

function isRun(run) {
  return isObject(run) && isDate(run.date) && (run.commit === null || isObjectId(run.commit)) && isObjectId(run.snapshot);
}

function evidenceProblem({ red, green, confirmations, requirements }) {
  if (!isRun(red)) return 'the red run needs a date, a commit and a snapshot';
  if (!isListOf(red.tests, isFact)) return 'red.tests is malformed';
  if (!isListOf(red.expectedSteps, (step) => isObject(step) && isText(step.test) && isText(step.title) && isText(step.hash))) return 'red.expectedSteps is malformed';
  if (red.causes !== undefined && !isListOf(red.causes, isCause)) return 'red.causes is malformed';
  if (red.runs !== undefined && !(Number.isInteger(red.runs) && red.runs > 0)) return 'red.runs must be a positive integer';
  if (red.skippedSetup !== undefined && !isListOf(red.skippedSetup, isText)) return 'red.skippedSetup is malformed';
  if (!isListOf(confirmations, isObject)) return 'confirmations is malformed';
  if (!isListOf(requirements, (item) => isObject(item) && isText(item.id) && isText(item.outcome))) return 'requirements is malformed';
  if (green !== null && !(isRun(green) && (green.gaps === undefined || isListOf(green.gaps, isText)))) return 'the green run is malformed';
  return null;
}

function readFolder(from, profile) {
  const manifest = readObject(from, 'manifest.json');
  if (manifest.version !== 1) throw new Error(`Unsupported manifest version ${manifest.version}; this plugin reads version 1`);
  const brief = readObject(from, 'requirements.json');
  const evidence = readObject(from, 'evidence.json');
  const problems = validateBrief(brief);
  if (problems.length) throw new Error(problems.join('; '));
  skippedSetup(profile, brief.needsSetup);
  const specFile = assertSafeRelativePath(manifest.specFile);
  for (const [name, value] of [['requirements.json', brief], ['evidence.json', evidence]]) {
    if (value.specFile !== specFile) throw new Error(`${name} belongs to ${value.specFile}, not ${specFile}`);
    if (value.reference !== manifest.reference) throw new Error(`${name} names another reference than manifest.json`);
  }
  if (evidence.version !== 1 || evidence.kind !== brief.kind) throw new Error('evidence.json has another version or kind than expected');
  const problem = evidenceProblem(evidence);
  if (problem) throw new Error(`evidence.json: ${problem}`);
  if (manifest.redCommit !== evidence.red.commit || manifest.redSnapshot !== evidence.red.snapshot) throw new Error('manifest.json and evidence.json name different red runs');
  if (!Array.isArray(manifest.probes)) throw new Error('manifest.json probes must be an array');
  for (const name of [...manifest.probes, evidence.red.environment, ...(evidence.green ? [evidence.green.environment] : [])]) assertKnownEnvironment(profile, name);
  const probes = manifest.probes.map((name) => {
    const file = `probes/${name}.json`;
    const record = readProbeRecord(regularFile(from, file));
    if (!record) throw new Error(`${file} is not a probe record`);
    return [name, record];
  });
  const portable = { ...evidence, red: withoutLocalFiles(evidence.red), green: withoutLocalFiles(evidence.green) };
  return { specFile, brief, evidence: portable, probes, bundle: readFileSync(regularFile(from, 'red.bundle')) };
}

function unpackBundle(scratchGit, bundle, tree) {
  let bundledTree;
  try {
    const heads = scratchGit(['bundle', 'unbundle', bundle]).trim().split(/\r?\n/);
    if (heads.length !== 1) throw new Error('one head expected');
    const commit = scratchGit(['rev-parse', '--verify', `${heads[0].split(' ')[0]}^{commit}`]).trim();
    scratchGit(['fsck', '--no-dangling', commit]);
    scratchGit(['update-ref', BUNDLE_REF, commit]);
    bundledTree = scratchGit(['rev-parse', '--verify', `${commit}^{tree}`]).trim();
  } catch {
    throw new Error('red.bundle is not a complete git bundle with one commit');
  }
  if (bundledTree !== tree) throw new Error('red.bundle does not hold the red snapshot that evidence.json names');
}

function savedState(cwd, dir, ref) {
  const files = ['requirements.json', 'evidence.json'].map((name) => join(dir, name)).map((path) => [path, existsSync(path) ? readFileSync(path) : null]);
  const oid = git(cwd, ['for-each-ref', '--format=%(objectname)', ref]).trim();
  return () => {
    for (const [path, bytes] of files) {
      if (!bytes) rmSync(path, { force: true });
      else if (!existsSync(path) || !readFileSync(path).equals(bytes)) writeFileSync(path, bytes);
    }
    git(cwd, oid ? ['update-ref', ref, oid] : ['update-ref', '-d', ref]);
  };
}

export async function importEvidence({ cwd, profile, from, replace = false, env = process.env }) {
  const { specFile, brief, evidence, probes, bundle: bundleBytes } = readFolder(resolve(cwd, from), profile);
  const specName = specNameOf(specFile, profile);
  const tree = evidence.red.snapshot;
  return withScratchRepository(cwd, ({ scratchGit, repository, bundle }) => {
    writeFileSync(bundle, bundleBytes);
    unpackBundle(scratchGit, bundle, tree);
    const dir = evidenceDir(cwd, specName, env);
    return withSpecLock(dir, specFile, () => {
      assertEvidenceSpec(dir, specFile);
      if (readEvidence(dir)?.red && !replace) throw new Error(`This clone already has a red run for ${specFile}; use --replace to overwrite it`);
      git(cwd, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', repository, BUNDLE_REF]);
      const ref = `refs/scenario-test/${specName}/red`;
      const restore = savedState(cwd, dir, ref);
      let evidenceFile;
      try {
        updateSnapshotRef({ cwd, snapshot: { ref, tree } });
        for (const [name, record] of probes) {
          if (readLastProbe(cwd, name, env)) continue;
          const path = lastProbePath(cwd, name, env);
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, json(record), 'utf8');
        }
        writeRequirements(dir, brief, { replace, profile });
        evidenceFile = writeEvidence(dir, evidence);
      } catch (error) {
        restore();
        throw error;
      }
      const redCommitAvailable = hasCommit({ cwd, commit: evidence.red.commit });
      return { specFile, reference: brief.reference, redCommitAvailable, evidenceFile };
    });
  });
}
