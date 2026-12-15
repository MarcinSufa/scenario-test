export type Outcome = 'failed' | 'inconclusive' | 'passed' | 'skipped';

export interface ExpectedLine {
  name: string;
  unitPriceCents: number | null;
  quantity: number | null;
  lineCents: number | null;
}

export interface DisplayedLine {
  name: string;
  quantity: number | null;
  unitPriceText: string;
  lineText: string;
}

export interface Checkpoint {
  index: number | null;
  action: string;
  expected: { totalCents: number | null; lines: ExpectedLine[] };
  displayed: { totalText: string; totalCents: number | null; lines: DisplayedLine[] };
  match: boolean;
  mismatches: string[];
  problems: string[];
  screenshotHref?: string;
  videoSeconds?: number;
  line?: number;
}

export interface StepCheck {
  n: number;
  title: string;
  passed: boolean;
  line?: number;
  startMs?: number;
  videoSeconds?: number;
  error?: string;
}

export interface Requirement {
  id: string;
  text: string;
  reference?: string;
}

export interface RunContext {
  uiUrl: string;
  apiUrl: string;
  build: string;
  specFile: string;
  products: { id: string; name: string; unitPriceCents: number | null }[];
  bug: string;
}

export interface Card {
  id: string;
  outcome: Outcome;
  title: string;
  testTitle?: string;
  specFile: string;
  line: number;
  durationMs: number;
  retry: number;
  flaky: boolean;
  request?: string;
  steps: string[];
  assumptions: string[];
  inconclusiveReason?: string;
  checkpoints: Checkpoint[];
  checks: StepCheck[];
  requirement?: Requirement;
  baseUrl?: string;
  stepTitles: string[];
  failingStep?: string;
  runContext?: RunContext;
  videoHrefs: string[];
  videoDurationSeconds?: number;
  traceHref?: string;
  otherImages: { name: string; href: string }[];
  diagnosis?: string;
  errors: string[];
  missing: string[];
  problems: string[];
  project?: string;
  source?: string[];
  sourceError?: string;
  stoppedLines: number[];
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export function formatCents(cents: number | null | undefined): string {
  return typeof cents === 'number' && Number.isInteger(cents) ? usd.format(cents / 100) : 'n/a';
}

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

function integer(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function parseCheckpoint(raw: unknown): Checkpoint {
  const problems: string[] = [];
  const cp = isRecord(raw) ? raw : {};
  if (!isRecord(raw)) problems.push('checkpoint is not a JSON object');
  const expected = isRecord(cp.expected) ? cp.expected : {};
  const displayed = isRecord(cp.displayed) ? cp.displayed : {};
  if (!isRecord(cp.expected)) problems.push('expected is missing');
  if (!isRecord(cp.displayed)) problems.push('displayed is missing');

  const index = integer(cp.index);
  if (index === null) problems.push('index is missing');
  const expectedTotal = integer(expected.totalCents);
  if (expectedTotal === null) problems.push('expected.totalCents is missing or not integer cents');
  if (!Array.isArray(displayed.lines) || !Array.isArray(expected.lines)) problems.push('expected or displayed lines are missing');
  const displayedTotal = integer(displayed.totalCents);
  const mismatches = list(cp.mismatches).map(text).filter(Boolean);
  const line = integer(cp.line);

  let match: boolean;
  if (typeof cp.match === 'boolean') {
    match = cp.match;
  } else {
    match = mismatches.length === 0 && expectedTotal !== null && expectedTotal === displayedTotal;
    problems.push('match flag is missing, derived from the totals');
  }

  return {
    index,
    action: text(cp.action) || '(action not recorded)',
    expected: {
      totalCents: expectedTotal,
      lines: list(expected.lines).filter(isRecord).map((l) => ({
        name: text(l.name),
        unitPriceCents: integer(l.unitPriceCents),
        quantity: integer(l.quantity),
        lineCents: integer(l.lineCents),
      })),
    },
    displayed: {
      totalText: text(displayed.totalText),
      totalCents: displayedTotal,
      lines: list(displayed.lines).filter(isRecord).map((l) => ({
        name: text(l.name),
        quantity: integer(l.quantity),
        unitPriceText: text(l.unitPriceText),
        lineText: text(l.lineText),
      })),
    },
    match,
    mismatches,
    problems,
    ...(line !== null && line > 0 ? { line } : {}),
  };
}

export function parseRunContext(raw: unknown): { context?: RunContext; problem?: string } {
  if (!isRecord(raw)) return { problem: 'run-context is not a JSON object' };
  return {
    context: {
      uiUrl: text(raw.uiUrl),
      apiUrl: text(raw.apiUrl),
      build: text(raw.build),
      specFile: text(raw.specFile),
      products: list(raw.products).filter(isRecord).map((p) => ({
        id: text(p.id),
        name: text(p.name),
        unitPriceCents: integer(p.unitPriceCents),
      })),
      bug: text(raw.bug),
    },
  };
}

export interface TimedStep {
  title: string;
  category: string;
  startTime: Date;
  steps: TimedStep[];
}

const CHECKPOINT_STEP_PREFIX = 'Cart after "';
// Playwright starts the video when it creates the page; on 22 real checkpoints the checkpoint step
// opened 0.13 to 0.34 s (video time) after the cart first showed its total and up to 0.06 s after the
// next action had replaced it. Counting from "Create page" plus this margin lands inside that window.
const VIDEO_START_AFTER_CREATE_PAGE_MS = 100;

// Checkpoints must still be in attachment order, which is the order their steps ran in.
export function applyVideoTimes(card: Card, steps: readonly TimedStep[], videoHead: Uint8Array | undefined): void {
  if (card.videoHrefs.length !== 1 || !videoHead) return;
  const duration = webmDurationSeconds(videoHead);
  if (duration !== undefined) card.videoDurationSeconds = duration;

  const timed = flattenSteps(steps).sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
  const createPage = timed.find((s) => s.category === 'pw:api' && s.title === 'Create page')?.startTime.getTime();
  const videoStart = createPage === undefined ? undefined : createPage + VIDEO_START_AFTER_CREATE_PAGE_MS;
  if (videoStart === undefined) return;
  const at = (startMs: number) => {
    const seconds = nonNegative(Math.max(0, (startMs - videoStart) / 1000));
    return seconds === undefined || duration === undefined ? seconds : Math.min(seconds, duration);
  };
  for (const check of card.checks) if (check.startMs !== undefined) check.videoSeconds = at(check.startMs);
  const checkpointSteps = timed.filter((s) => s.category === 'test.step' && s.title.startsWith(CHECKPOINT_STEP_PREFIX));
  if (checkpointSteps.length !== card.checkpoints.length) return;
  card.checkpoints.forEach((cp, i) => {
    const seconds = at(checkpointSteps[i].startTime.getTime());
    if (seconds !== undefined) cp.videoSeconds = seconds;
  });
}

function flattenSteps(steps: readonly TimedStep[]): TimedStep[] {
  return steps.flatMap((s) => [s, ...flattenSteps(s.steps)]);
}

function nonNegative(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined;
}

const EBML_SEGMENT = 0x18538067;
const EBML_INFO = 0x1549a966;
const EBML_TIMECODE_SCALE = 0x2ad7b1;
const EBML_DURATION = 0x4489;

function readVint(bytes: Uint8Array, pos: number, keepMarker: boolean): { value: number; length: number } | undefined {
  const first = bytes[pos];
  if (first === undefined || first === 0) return undefined;
  const length = Math.clz32(first) - 23;
  if (pos + length > bytes.length) return undefined;
  let value = keepMarker ? first : first & (0xff >> length);
  for (let i = 1; i < length; i++) value = value * 256 + bytes[pos + i];
  return { value, length };
}

export function webmDurationSeconds(head: Uint8Array): number | undefined {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  let timecodeScaleNs = 1_000_000;
  let duration: number | undefined;
  let infoEnd = Infinity;
  for (let pos = 0; pos < head.length && pos < infoEnd; ) {
    const id = readVint(head, pos, true);
    const size = id && readVint(head, pos + id.length, false);
    if (!id || !size) break;
    const body = pos + id.length + size.length;
    if (id.value === EBML_SEGMENT || id.value === EBML_INFO) {
      if (id.value === EBML_INFO) infoEnd = body + size.value;
      pos = body;
      continue;
    }
    if (body + size.value > head.length) break;
    if (id.value === EBML_TIMECODE_SCALE) {
      timecodeScaleNs = 0;
      for (let i = 0; i < size.value; i++) timecodeScaleNs = timecodeScaleNs * 256 + head[body + i];
    } else if (id.value === EBML_DURATION && (size.value === 4 || size.value === 8)) {
      duration = size.value === 4 ? view.getFloat32(body) : view.getFloat64(body);
    }
    pos = body + size.value;
  }
  return duration === undefined || timecodeScaleNs <= 0 ? undefined : nonNegative((duration * timecodeScaleNs) / 1e9);
}

export function expectedArithmetic(cp: Checkpoint): string {
  const terms = cp.expected.lines.map((l) => `${l.quantity ?? '?'} x ${formatCents(l.unitPriceCents)}`);
  return `${terms.length ? terms.join(' + ') : 'empty cart'} = ${formatCents(cp.expected.totalCents)}`;
}

export function firstFailingCheckpoint(card: Card): Checkpoint | undefined {
  return card.checkpoints.find((cp) => !cp.match);
}

function totalsAgree(cp: Checkpoint): boolean {
  return cp.expected.totalCents !== null && cp.expected.totalCents === cp.displayed.totalCents;
}

export function firstFieldDifference(cp: Checkpoint): string | undefined {
  return cp.match || !totalsAgree(cp) ? undefined : (cp.mismatches[0] ?? cp.problems[0] ?? 'Mismatch');
}

function displayedTotal(cp: Checkpoint): string {
  return cp.displayed.totalText || formatCents(cp.displayed.totalCents);
}

export function bugReport(card: Card): { subject: string; body: string } {
  const failing = firstFailingCheckpoint(card);
  const ctx = card.runContext;
  const lines: string[] = [
    `${card.outcome === 'inconclusive' ? 'Inconclusive' : 'Failed'}: ${card.title}`,
    `Spec: ${card.specFile}:${card.line}`,
    '',
    `Scenario: ${card.request ?? '(not recorded)'}`,
  ];
  if (card.steps.length) {
    lines.push('Steps:', ...card.steps.map((s, i) => `  ${i + 1}. ${s}`));
  }
  if (card.assumptions.length) {
    lines.push('Assumptions:', ...card.assumptions.map((a) => `  - ${a}`));
  }
  lines.push('');
  if (card.inconclusiveReason !== undefined) lines.push(`Inconclusive because: ${card.inconclusiveReason || '(no reason given)'}`);
  if (failing) {
    lines.push(
      `First failing checkpoint: #${failing.index ?? '?'} after "${failing.action}"`,
      `Expected total: ${expectedArithmetic(failing)}`,
      `Displayed total: ${displayedTotal(failing)}${totalsAgree(failing) ? ' (equal to the expected total)' : ''}`,
    );
    if (failing.mismatches.length) lines.push('Differences:', ...failing.mismatches.map((m) => `  - ${m}`));
  } else {
    lines.push(card.checkpoints.length ? 'No checkpoint mismatched.' : 'No cart checkpoint was recorded.');
    const last = card.checkpoints[card.checkpoints.length - 1];
    if (last) lines.push(`Last checkpoint: #${last.index ?? '?'} after "${last.action}", expected ${expectedArithmetic(last)}, displayed ${displayedTotal(last)}`);
  }
  if (card.errors.length) lines.push(`Error: ${card.errors[0].split('\n')[0].replace(/^Error:\s*/, '')}`);
  lines.push(
    '',
    'Environment:',
    `  UI: ${ctx?.uiUrl || 'unknown'}`,
    `  API: ${ctx?.apiUrl || 'unknown'}`,
    `  Build: ${ctx?.build || 'not set'}`,
  );
  if (ctx?.bug) lines.push(`  Injected bug: ${ctx.bug}`);
  return {
    subject: `[cart-test] ${card.outcome}: ${card.title}`,
    body: lines.join('\n'),
  };
}

export function firstFailingCheck(card: Card): StepCheck | undefined {
  return card.checks.find((c) => !c.passed);
}

export function expectedAndReceived(error: string | undefined): { expected?: string; received?: string } {
  if (!error) return {};
  const value = (label: string) => new RegExp(`^\\s*${label}(?: [a-z]+)?:\\s*(.+)$`, 'mi').exec(error)?.[1]?.trim();
  return { expected: value('Expected'), received: value('Received') };
}

function seconds(ms: string): string {
  const n = Number(ms);
  return n < 1000 ? `${n} ms` : `${Number((n / 1000).toFixed(1))} s`;
}

export function plainFailure(error: string): string {
  const { expected, received } = expectedAndReceived(error);
  const timeout = /^\s*Timeout:\s*(\d+)ms/mi.exec(error)?.[1];
  const within = timeout ? ` within ${seconds(timeout)}` : '';
  if (/element\(s\) not found/i.test(error)) return `Nothing on the page matched the element this step looks for${within}.`;
  if (expected !== undefined && received !== undefined) return `The app showed ${received}, the test expected ${expected}.`;
  const action = /\b(?:locator|page)\.(\w+): Timeout (\d+)ms exceeded/.exec(error);
  if (action) return `The ${action[1]} could not happen within ${seconds(action[2])}: the element was missing or not ready.`;
  const testTimeout = /Test timeout of (\d+)ms exceeded/.exec(error);
  if (testTimeout) return `The test ran out of time after ${seconds(testTimeout[1])}.`;
  const first = error.split('\n').find((l) => l.trim())?.trim() ?? '';
  return first.replace(/^\w*Error:\s*/, '') || 'The step failed.';
}

export function stepBugReport(card: Card, notReached: string[]): { subject: string; body: string } {
  const failing = firstFailingCheck(card);
  const req = card.requirement;
  const { expected, received } = expectedAndReceived(failing?.error ?? card.errors[0]);
  const lines: string[] = [
    `${card.outcome === 'inconclusive' ? 'Inconclusive' : 'Failed'}: ${card.title}`,
    `Spec: ${card.specFile}:${card.line}`,
    '',
    ...(req ? [`Requirement ${req.id}${req.reference ? ` (${req.reference})` : ''}: ${req.text}`] : []),
    'Steps:',
    ...card.checks.map((c) => `  ${c.n}. ${c.title}: ${c.passed ? 'passed' : 'FAILED'}`),
    ...notReached.map((t, i) => `  ${card.checks.length + i + 1}. ${t}: not reached`),
    '',
  ];
  if (card.inconclusiveReason !== undefined) lines.push(`Inconclusive because: ${card.inconclusiveReason || '(no reason given)'}`);
  if (failing) lines.push(`Failing step: ${failing.n}. ${failing.title}`);
  if (expected !== undefined) lines.push(`Expected: ${expected}`);
  if (received !== undefined) lines.push(`Received: ${received}`);
  if (card.errors.length) lines.push(`Error: ${card.errors[0].split('\n')[0].replace(/^Error:\s*/, '')}`);
  lines.push('', 'Environment:', `  URL: ${card.baseUrl || 'unknown'}`);
  return { subject: `${req?.reference ? `[${req.reference}] ` : ''}${card.outcome}: ${card.title}`, body: lines.join('\n') };
}
