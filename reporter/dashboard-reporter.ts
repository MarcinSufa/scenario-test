import * as fs from 'node:fs';
import * as path from 'node:path';
import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestResult } from '@playwright/test/reporter';
import { applyVideoTimes, parseCheckpoint, parseRunContext, type Card, type Checkpoint, type Outcome, type Requirement, type StepCheck } from './evidence';
import { renderPage } from './render';
import { loadBrand } from '../scripts/lib/branding.mjs';
import { maskDeep } from '../scripts/lib/privacy.mjs';
import { videoShrinker } from '../scripts/lib/shrink-video.mjs';

export interface DashboardOptions {
  outputDir?: string;
  diagnosisDir?: string;
  projects?: string[];
}

type Attachment = TestResult['attachments'][number];

const OUTCOME_ORDER: Record<Outcome, number> = { failed: 0, inconclusive: 1, passed: 2, skipped: 3 };

export default class DashboardReporter implements Reporter {
  private readonly options: DashboardOptions;
  private configDir = process.cwd();
  private suite?: Suite;
  private readonly results = new Map<string, TestResult>();
  private helperProjects = new Set<string>();
  private targetSpec?: string;
  private requirements = new Map<string, Requirement>();
  private readonly shrinkVideo = videoShrinker();

  constructor(options: DashboardOptions = {}) {
    this.options = options;
  }

  printsToStdio(): boolean {
    return false;
  }

  onBegin(config: FullConfig, suite: Suite): void {
    this.configDir = config.configFile ? path.dirname(config.configFile) : config.rootDir;
    this.suite = suite;
    this.helperProjects = new Set(config.projects.flatMap((p) => [...p.dependencies, ...(p.teardown ? [p.teardown] : [])]));
    this.targetSpec = process.env.SCENARIO_TEST_SPEC_FILE ? path.resolve(process.env.SCENARIO_TEST_SPEC_FILE) : undefined;
    this.requirements = readRequirements(process.env.SCENARIO_TEST_REQUIREMENTS_FILE);
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    this.results.set(test.id, result);
  }

  onEnd(result: FullResult): void {
    try {
      const outputDir = path.resolve(process.env.SCENARIO_TEST_DASHBOARD_DIR || this.options.outputDir || path.join(this.configDir, 'results/dashboard'));
      const diagnosisDir = path.resolve(this.configDir, this.options.diagnosisDir ?? 'results/diagnosis');
      const mediaDir = path.join(outputDir, 'media');
      const projects = this.options.projects;
      const tests = (this.suite?.allTests() ?? []).filter(
        (t) => this.results.has(t.id) && (!projects || projects.includes(t.parent.project()?.name ?? '')) && !this.isQuietHelper(t),
      );
      if (projects && tests.length === 0) return;
      fs.rmSync(mediaDir, { recursive: true, force: true });
      fs.mkdirSync(mediaDir, { recursive: true });

      const cards = tests.map((test, i) => {
        const testResult = this.results.get(test.id) as TestResult;
        try {
          return this.buildCard(test, testResult, i + 1, mediaDir, diagnosisDir);
        } catch (error) {
          return this.brokenCard(test, testResult, i + 1, error);
        }
      });
      cards.sort((a, b) => OUTCOME_ORDER[a.outcome] - OUTCOME_ORDER[b.outcome]);

      const file = path.join(outputDir, 'index.html');
      const secrets = Object.fromEntries((JSON.parse(process.env.SCENARIO_TEST_MASK_VALUES || '[]') as string[]).map((value, index) => [String(index), value]));
      const testDataOnly = process.env.SCENARIO_TEST_TEST_DATA_ONLY === '1';
      fs.writeFileSync(file, renderPage({ cards: maskDeep(cards, secrets), startTime: result.startTime, durationMs: result.duration, status: result.status, brand: loadBrand(process.env.SCENARIO_TEST_DASHBOARD_BRAND), testDataOnly }));
      console.log(`Dashboard: ${file}`);
    } catch (error) {
      console.error(`Dashboard reporter could not write the page: ${describe(error)}`);
    }
  }

  // Setup, seed and teardown tests only get a card when they fail, since then they explain why the real tests did not run.
  // Tests from the target spec file itself are never hidden, even when their project appears in another project's dependencies.
  private isQuietHelper(test: TestCase): boolean {
    if (this.targetSpec && samePath(test.location.file, this.targetSpec)) return false;
    const status = this.results.get(test.id)?.status;
    return this.helperProjects.has(test.parent.project()?.name ?? '') && (status === 'passed' || status === 'skipped');
  }

  private baseCard(test: TestCase, result: TestResult, n: number): Card {
    return {
      id: `t${n}`,
      outcome: 'failed',
      title: titleOf(test),
      testTitle: test.title,
      specFile: toPosix(path.relative(this.configDir, test.location.file)),
      line: test.location.line,
      durationMs: result.duration,
      retry: result.retry,
      flaky: false,
      steps: [],
      assumptions: [],
      checkpoints: [],
      checks: [],
      baseUrl: test.parent.project()?.use.baseURL,
      stepTitles: [],
      failingStep: undefined,
      videoHrefs: [],
      otherImages: [],
      errors: result.errors.map((e) => stripAnsi(e.message ?? e.value ?? 'unknown error')),
      missing: [],
      problems: [],
      project: test.parent.project()?.name,
      stoppedLines: [],
      ...readSource(test.location.file),
    };
  }

  private brokenCard(test: TestCase, result: TestResult, n: number, error: unknown): Card {
    const card = this.baseCard(test, result, n);
    const inconclusive = annotationsOf(test, result).find((a) => a.type === 'inconclusive');
    card.inconclusiveReason = inconclusive?.description;
    card.outcome = inconclusive ? 'inconclusive' : result.status === 'passed' ? 'passed' : 'failed';
    card.problems.push(`The dashboard could not read this test's evidence: ${describe(error)}`);
    return card;
  }

  private buildCard(test: TestCase, result: TestResult, n: number, mediaDir: string, diagnosisDir: string): Card {
    const card = this.baseCard(test, result, n);
    const annotations = annotationsOf(test, result);
    const inconclusive = annotations.find((a) => a.type === 'inconclusive');
    card.request = annotations.find((a) => a.type === 'scenario')?.description;
    card.steps = annotations.filter((a) => a.type === 'interpreted-step').map((a) => a.description ?? '');
    card.assumptions = annotations.filter((a) => a.type === 'assumption').map((a) => a.description ?? '');
    card.stoppedLines = [
      ...new Set(annotations.filter((a) => a.type === 'stopped-action-line').map((a) => Number(a.description)).filter((n) => Number.isInteger(n) && n > 0)),
    ];
    card.inconclusiveReason = inconclusive ? (inconclusive.description ?? '') : undefined;
    card.outcome = inconclusive ? 'inconclusive' : result.status === 'passed' ? 'passed' : result.status === 'skipped' ? 'skipped' : 'failed';
    card.flaky = card.outcome === 'passed' && result.retry > 0;
    card.stepTitles = result.steps.filter((s) => s.category === 'test.step').map((s) => s.title);
    card.failingStep = failingTestStep(result.steps);
    card.checks = stepChecks(result.steps, test.location.file, result.error);
    if (!card.checks.length && card.outcome === 'failed' && result.error) card.checks = [wholeTestCheck(result, test.location.file)];
    const requirementId = annotations.find((a) => a.type === 'requirement')?.description;
    card.requirement = requirementId === undefined ? undefined : this.requirements.get(requirementId);

    const testMediaDir = path.join(mediaDir, card.id);
    const copy = (attachment: Attachment, fileName: string): string | undefined => {
      const target = path.join(testMediaDir, sanitize(fileName));
      fs.mkdirSync(testMediaDir, { recursive: true });
      if (attachment.body) {
        fs.writeFileSync(target, attachment.body);
      } else if (attachment.path && fs.existsSync(attachment.path)) {
        fs.copyFileSync(attachment.path, target);
      } else {
        card.problems.push(`Attachment "${attachment.name}" has no file on disk.`);
        return undefined;
      }
      return `media/${card.id}/${sanitize(fileName)}`;
    };

    const images = new Map<string, Attachment>();
    const videos: Attachment[] = [];
    for (const attachment of result.attachments) {
      if (attachment.name === 'cart-checkpoint') {
        card.checkpoints.push(this.readCheckpoint(attachment, card));
      } else if (attachment.name === 'run-context') {
        const parsed = readJson(attachment);
        const { context, problem } = parsed.error ? { context: undefined, problem: `run-context: ${parsed.error}` } : parseRunContext(parsed.value);
        if (problem) card.problems.push(problem);
        if (context) card.runContext = context;
      } else if (attachment.name === 'trace') {
        continue;
      } else if (attachment.name === 'video' || attachment.contentType.startsWith('video/')) {
        videos.push(attachment);
        const href = copy(attachment, `video-${card.videoHrefs.length + 1}${path.extname(attachment.path ?? '') || '.webm'}`);
        if (href) {
          card.videoHrefs.push(href);
          const shrink = this.shrinkVideo(path.join(mediaDir, card.id, path.basename(href)));
          if (!shrink.shrunk) console.log(`Video ${href} kept at full size: ${shrink.reason}`);
        }
      } else if (attachment.contentType.startsWith('image/')) {
        images.set(attachment.name, attachment);
      }
    }

    applyVideoTimes(card, result.steps, videos.length === 1 ? readHead(videos[0]) : undefined);
    card.checkpoints.sort((a, b) => (a.index ?? Infinity) - (b.index ?? Infinity));
    for (const cp of card.checkpoints) {
      const name = `cart-checkpoint-${cp.index}.png`;
      const image = cp.index === null ? undefined : images.get(name);
      if (image) {
        cp.screenshotHref = copy(image, name);
        images.delete(name);
      } else {
        cp.problems.push(`screenshot ${name} is missing`);
      }
    }
    let other = 0;
    for (const [name, image] of images) {
      const href = copy(image, `image-${++other}${path.extname(image.path ?? '') || '.png'}`);
      if (href) card.otherImages.push({ name, href });
    }

    card.diagnosis = readDiagnosis(diagnosisDir, test.location.file);

    if (card.checkpoints.length && card.outcome !== 'skipped') {
      if (card.request === undefined) card.missing.push('the tester\'s request (annotation "scenario")');
      if (!card.steps.length) card.missing.push('interpreted steps (annotation "interpreted-step")');
      if (!card.runContext) card.missing.push('run context (attachment "run-context")');
      if (!card.videoHrefs.length) card.missing.push('video');
    }
    return card;
  }

  private readCheckpoint(attachment: Attachment, card: Card): Checkpoint {
    const parsed = readJson(attachment);
    if (parsed.error) {
      const cp = parseCheckpoint({});
      cp.problems = [`cart-checkpoint ${card.checkpoints.length + 1} could not be read: ${parsed.error}`];
      cp.match = false;
      cp.action = '(unreadable checkpoint)';
      return cp;
    }
    return parseCheckpoint(parsed.value);
  }
}

function readJson(attachment: Attachment): { value?: unknown; error?: string } {
  try {
    const raw = attachment.body ? attachment.body.toString('utf8') : attachment.path ? fs.readFileSync(attachment.path, 'utf8') : undefined;
    if (raw === undefined) return { error: 'attachment has neither a body nor a file' };
    return { value: JSON.parse(raw) };
  } catch (error) {
    return { error: describe(error) };
  }
}

function readHead(attachment: Attachment, bytes = 64 * 1024): Uint8Array | undefined {
  if (attachment.body) return attachment.body.subarray(0, bytes);
  if (!attachment.path) return undefined;
  let fd: number | undefined;
  try {
    fd = fs.openSync(attachment.path, 'r');
    const head = Buffer.alloc(bytes);
    return head.subarray(0, fs.readSync(fd, head, 0, bytes, 0));
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function readDiagnosis(diagnosisDir: string, specFile: string): string | undefined {
  const base = path.basename(specFile);
  const candidates = [base, base.replace(/\.[cm]?[jt]sx?$/, ''), base.replace(/(\.(spec|test))?\.[cm]?[jt]sx?$/, '')];
  for (const name of new Set(candidates)) {
    const file = path.join(diagnosisDir, `${name}.md`);
    try {
      if (fs.statSync(file).isFile()) return fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
  }
  return undefined;
}

function readSource(file: string): Pick<Card, 'source' | 'sourceError'> {
  try {
    return { source: fs.readFileSync(file, 'utf8').replace(/\r?\n$/, '').split(/\r?\n/) };
  } catch (error) {
    return { sourceError: describe(error) };
  }
}

function annotationsOf(test: TestCase, result: TestResult): TestResult['annotations'] {
  return result.annotations?.length ? result.annotations : test.annotations;
}

function failingTestStep(steps: TestResult['steps']): string | undefined {
  for (const step of steps) {
    if (step.category === 'test.step' && hasStepError(step)) return step.title;
    const nested = failingTestStep(step.steps);
    if (nested) return nested;
  }
  return undefined;
}

const USER_ACTION = /^(Click|Double click|Fill|Type|Press|Check|Uncheck|Select option|Set input files|Hover|Tap|Navigate|Reload|Go back|Go forward|Expect)\b/;

function actionTitle(step: TestResult['steps'][number]): string {
  const verb = step.title.replace(/^(Fill|Type) ".*"$/s, '$1');
  return step.subtitle ? `${verb} ${step.subtitle}` : verb;
}

function firstLine(message: string | undefined): string {
  return stripAnsi(message ?? '').split('\n')[0].trim();
}

// Actions called straight from the test body (or a helper or page object without test.step) would
// otherwise leave the table and the video timeline empty until the first test.step. Waits and polls
// are left out, and so is an error the test caught and went on from: only the one that ended it counts.
function bodyActions(steps: TestResult['steps'], testError: TestResult['error']): TestResult['steps'] {
  const fatal = testError ? firstLine(testError.message ?? testError.value) : undefined;
  const kept: TestResult['steps'] = [];
  for (const step of steps) {
    if (step.category !== 'pw:api' && step.category !== 'expect') continue;
    const fatalHere = Boolean(step.error) && firstLine(step.error?.message ?? step.error?.value) === fatal;
    if (step.error ? !fatalHere : !USER_ACTION.test(step.title)) continue;
    const previous = kept.at(-1);
    if (!fatalHere && previous && !previous.error && actionTitle(previous) === actionTitle(step)) continue;
    kept.push(step);
  }
  return kept;
}

function stepChecks(steps: TestResult['steps'], file: string, testError: TestResult['error']): StepCheck[] {
  const flat = (list: TestResult['steps']): TestResult['steps'] => list.flatMap((s) => [s, ...flat(s.steps)]);
  const specSteps = flat(steps).filter((s) => s.category === 'test.step' && s.location?.file === file);
  // A wait that times out is started before the click it waits for; it failed when it ran out.
  const at = (s: TestResult['steps'][number]) => s.startTime.getTime() + (s.category !== 'test.step' && s.error ? s.duration : 0);
  return [...specSteps, ...bodyActions(steps, testError)]
    .sort((a, b) => at(a) - at(b))
    .map((s, i) => ({
      n: i + 1,
      title: s.category === 'test.step' ? s.title : actionTitle(s),
      passed: !hasStepError(s),
      line: s.location?.file === file ? s.location.line : undefined,
      startMs: at(s),
      error: firstStepError(s),
    }));
}

function wholeTestCheck(result: TestResult, file: string): StepCheck {
  const error = result.error!;
  return {
    n: 1,
    title: 'Test body (no test.step around the failure)',
    passed: false,
    line: error.location?.file === file ? error.location.line : undefined,
    startMs: result.startTime.getTime() + result.duration,
    error: stripAnsi(error.message ?? error.value ?? 'unknown error'),
  };
}

function firstStepError(step: TestResult['steps'][number]): string | undefined {
  if (step.error) return stripAnsi(step.error.message ?? step.error.value ?? 'unknown error');
  for (const child of step.steps) {
    const nested = firstStepError(child);
    if (nested) return nested;
  }
  return undefined;
}

function readRequirements(file: string | undefined): Map<string, Requirement> {
  const found = new Map<string, Requirement>();
  if (!file) return found;
  try {
    const brief = JSON.parse(fs.readFileSync(file, 'utf8'));
    const reference = typeof brief?.reference === 'string' ? brief.reference : undefined;
    for (const r of Array.isArray(brief?.requirements) ? brief.requirements : []) {
      if (typeof r?.id === 'string' && typeof r?.text === 'string') found.set(r.id, { id: r.id, text: r.text, reference });
    }
  } catch {
    // An unreadable brief only leaves the requirement text out of the page.
  }
  return found;
}

function hasStepError(step: TestResult['steps'][number]): boolean {
  return Boolean(step.error) || step.steps.some(hasStepError);
}

function titleOf(test: TestCase): string {
  const parts: string[] = [];
  for (let suite: Suite | undefined = test.parent; suite && suite.type === 'describe'; suite = suite.parent) parts.unshift(suite.title);
  return [...parts, test.title].join(' > ');
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

function samePath(a: string, b: string): boolean {
  const first = path.resolve(a);
  const second = path.resolve(b);
  return process.platform === 'win32' ? first.toLowerCase() === second.toLowerCase() : first === second;
}

function sanitize(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]/g, '_');
}

function stripAnsi(s: string): string {
  return s.replace(/\u001b\[[0-9;]*m/g, '');
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
