import { bugReport, expectedAndReceived, expectedArithmetic, firstFailingCheck, firstFailingCheckpoint, firstFieldDifference, formatCents, plainFailure, stepBugReport, type Card, type Checkpoint, type StepCheck } from './evidence';
import type { Brand } from '../scripts/lib/branding.mjs';
import { maskCredentials } from '../scripts/lib/privacy.mjs';
import { outline, type Range, type SourceOutline, type Token, type TokenKind } from './source';

export interface PageInput {
  cards: Card[];
  startTime: Date;
  durationMs: number;
  status: string;
  brand?: Brand;
  testDataOnly?: boolean;
}

type Group = 'failed' | 'inconclusive' | 'flaky' | 'passed' | 'skipped';

const GROUPS: Group[] = ['failed', 'inconclusive', 'flaky', 'passed', 'skipped'];
const FILTERS: Group[] = ['failed', 'inconclusive', 'flaky', 'passed'];
const WORD: Record<Group, string> = { failed: 'Failed', inconclusive: 'Inconclusive', flaky: 'Flaky', passed: 'Passed', skipped: 'Skipped' };
const GROUP_HEAD: Record<Group, string> = { ...WORD, flaky: 'Flaky (passed on retry)' };

interface Unreached {
  n: number;
  action: string;
  note: string;
  decision: boolean;
  line?: number;
}

type MarkState = 'passed' | 'failed' | 'unchecked' | 'decision';

interface LineMark {
  row: number;
  n: number;
  state: MarkState;
  note: string;
}

interface CodeView {
  outline: SourceOutline;
  shown: Range;
  marks: Map<number, LineMark[]>;
}

const MAX_SHOWN_LINES = 400;
const LINES_AROUND_TEST = 20;
const WORST_FIRST: MarkState[] = ['failed', 'decision', 'unchecked', 'passed'];
const MARK_ICON: Record<MarkState, Group> = { passed: 'passed', failed: 'failed', unchecked: 'skipped', decision: 'inconclusive' };

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  return `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s`;
}

function localParts(d: Date): { date: string; time: string; offset: string } {
  const pad = (n: number) => String(n).padStart(2, '0');
  const minutes = -d.getTimezoneOffset();
  const abs = Math.abs(minutes);
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
    offset: `${minutes >= 0 ? '+' : '-'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`,
  };
}

function money(cents: number | null): string {
  return cents === null ? '' : formatCents(cents);
}

function displayedTotal(cp: Checkpoint): string {
  return cp.displayed.totalCents !== null ? formatCents(cp.displayed.totalCents) : cp.displayed.totalText;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function mmss(seconds: number): string {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function videoDuration(card: Card): number | undefined {
  const d = card.videoDurationSeconds;
  return typeof d === 'number' && Number.isFinite(d) && d > 0 && card.videoHrefs.length ? d : undefined;
}

function timeOf(card: Card, cp: Checkpoint): number | undefined {
  const t = cp.videoSeconds;
  return videoDuration(card) !== undefined && typeof t === 'number' && Number.isFinite(t) && t >= 0 ? t : undefined;
}

function groupOf(card: Card): Group {
  return card.outcome === 'passed' && card.flaky ? 'flaky' : card.outcome;
}

function iconId(g: Group): string {
  return g === 'skipped' ? 'i-skip' : `i-${g}`;
}

function colour(g: Group): string {
  return g === 'skipped' ? 'c-skip' : `c-${g}`;
}

function icon(g: Group, cls = `i ${colour(g)}`): string {
  return `<svg class="${cls}" aria-hidden="true"><use href="#${iconId(g)}"/></svg>`;
}

const NEQ = '<svg aria-hidden="true"><use href="#i-neq"/></svg>';

function tag(g: Group): string {
  return `<span class="tag tag--${g}">${icon(g, 'i')}${WORD[g]}</span>`;
}

function titleHtml(title: string): string {
  const cut = title.lastIndexOf(' > ');
  return cut < 0 ? esc(title) : `${esc(title.slice(0, cut))} <span>&gt; ${esc(title.slice(cut + 3))}</span>`;
}

function distinct(values: (string | undefined)[]): string[] {
  return [...new Set(values.filter((v): v is string => Boolean(v)))];
}

function failingWithTotals(card: Card): Checkpoint | undefined {
  const cp = firstFailingCheckpoint(card);
  return cp && cp.expected.totalCents !== null && cp.displayed.totalCents !== null ? cp : undefined;
}

function unreachedSteps(card: Card): Unreached[] {
  if (card.outcome !== 'failed' && card.outcome !== 'inconclusive') return [];
  const done = card.checkpoints.length;
  const last = card.checkpoints[done - 1]?.index;
  const stopped = last == null ? 'Not reached: the run stopped before the first checkpoint.' : `Not reached: the run stopped after checkpoint ${last}.`;
  return card.steps.slice(done).map((action, i) => {
    const decision = card.outcome === 'inconclusive' && i === 0;
    return { n: done + i + 1, action, decision, note: decision ? 'No expected total: waiting on the decision above.' : stopped };
  });
}

function brandMark({ brandName, logo }: Brand): string {
  if (!brandName && !logo) return '';
  const image = logo ? `<img class="strip__logo" src="${esc(logo)}" alt="${esc(brandName ?? 'Logo')}">` : '';
  const name = brandName ? `<span class="strip__name"${logo ? ' aria-hidden="true"' : ''}>${esc(brandName)}</span>` : '';
  return `\n  <div class="strip__brand">${image}${name}</div>`;
}

function strip(input: PageInput, groups: Map<Group, Card[]>): string {
  const ctx = input.cards.map((c) => c.runContext);
  const none = !ctx.some(Boolean);
  const ui = distinct([...ctx.map((c) => c?.uiUrl), ...(none ? input.cards.map((c) => c.baseUrl) : [])]);
  const api = distinct(ctx.map((c) => c?.apiUrl));
  const showApi = api.length > 0 || input.cards.some((c) => c.checkpoints.length > 0);
  const builds = distinct(ctx.map((c) => c?.build));
  const bugs = distinct(ctx.map((c) => c?.bug));
  const worst = GROUPS.find((g) => groups.get(g)?.length);
  const { date, time, offset } = localParts(input.startTime);
  const when = `${date} ${time} (UTC${offset})`;
  const list = (values: string[]) => (values.length ? values.join(', ') : 'unknown');
  const title = [when, `UI ${list(ui)}`, `API ${list(api)}`, ...(builds.length ? [`build ${builds.join(', ')}`] : []), ...(bugs.length ? [`injected bug ${bugs.join(', ')}`] : [])].join(', ');
  const counts = FILTERS.map(
    (g) => `<button type="button" class="count" data-filter="${g}" aria-pressed="false">${icon(g)}${WORD[g]} <b data-count="${g}">${groups.get(g)?.length ?? 0}</b></button>`,
  ).join('\n    ');
  const unusual = input.status !== 'passed' && input.status !== 'failed';
  return `<header class="strip" role="banner">${brandMark(input.brand ?? {})}
  <div class="strip__status${worst ? ` strip__status--${worst}` : ''}">${worst ? icon(worst, colour(worst)) : icon('skipped', 'c-skip')}<span>${worst ? `Run ${WORD[worst].toLowerCase()}` : 'No test ran'}</span></div>
  <div class="counts" role="group" aria-label="Show only one outcome (press again to show all)">
    ${counts}
  </div>
  <p class="strip__meta" title="${esc(title)}">
    <span><b data-total-dur>${esc(duration(input.durationMs))}</b> total</span>
    ${unusual ? `<span>Run <b>${esc(input.status)}</b></span>` : ''}
    <span><time datetime="${date}T${time}${offset}">${esc(when)}</time></span>
    <span>UI <span class="mono">${esc(list(ui))}</span></span>
    ${showApi ? `<span>API <span class="mono">${esc(list(api))}</span></span>` : ''}
    ${builds.length ? `<span>Build <span class="mono">${esc(builds.join(', '))}</span></span>` : ''}
    ${bugs.length ? `<span>Injected bug <span class="mono">${esc(bugs.join(', '))}</span></span>` : ''}
  </p>
  <button type="button" class="mode-toggle" aria-pressed="false" aria-label="Dark mode" title="Dark mode"><svg class="mode-toggle__sun" aria-hidden="true"><use href="#i-sun"/></svg><svg class="mode-toggle__moon" aria-hidden="true"><use href="#i-moon"/></svg></button>
</header>`;
}

function row(card: Card): string {
  const g = groupOf(card);
  return `<li class="row" data-outcome="${g}" data-file="${esc(card.specFile)}"><a href="#${esc(card.id)}" title="${esc(card.title)}"><svg class="i ${colour(g)}" role="img" aria-label="${WORD[g]}"><use href="#${iconId(g)}"/></svg><span class="row__title">${esc(card.title)}</span><span class="row__dur num">${esc(duration(card.durationMs))}</span></a></li>`;
}

function group(g: Group, cards: Card[]): string {
  if (g === 'skipped' && !cards.length) return '';
  const open = g !== 'passed' && g !== 'skipped';
  return `<section class="group" data-group="${g}"${cards.length ? '' : ' hidden'}>
    <h2 class="group__head"><button type="button" class="group__toggle" aria-expanded="${open}" aria-controls="g-${g}"><svg class="group__chev" aria-hidden="true"><use href="#i-chev"/></svg>${icon(g)}${GROUP_HEAD[g]}<span class="group__n" data-gcount>${cards.length}</span></button></h2>
    <ul class="rows" id="g-${g}"${open ? '' : ' hidden'}>${cards.map(row).join('\n      ')}</ul>
  </section>`;
}

// The whole page is masked after rendering, but that pass cannot see a credential once it is percent-encoded.
function mailto(subject: string, body: string): string {
  const enc = (text: string) => encodeURIComponent(maskCredentials(text).text);
  return `mailto:?subject=${enc(subject)}&body=${enc(body.replace(/\n/g, '\r\n'))}`;
}

function header(card: Card, g: Group, fixable: boolean, report: { subject: string; body: string } | undefined): string {
  const id = esc(card.id);
  const retries = card.retry === 0 ? 'no retries' : card.flaky ? `passed on retry ${card.retry}` : `retry ${card.retry}`;
  return `<header>
    <div class="scn__top">
      ${tag(g)}
      <span class="scn__meta"><code>${esc(card.specFile)}:${card.line}</code>, ${esc(duration(card.durationMs))}, ${retries}</span>
      <div class="actions">
        <span class="btn-status" aria-live="polite"></span>
        ${fixable ? `<button type="button" class="btn btn--primary" data-goto="${id}-fix">Fix prompt</button>` : ''}
        ${report ? `<button type="button" class="btn" data-copy="${id}-report">Copy bug report</button>
        <a class="btn" href="${esc(mailto(report.subject, report.body))}">Email bug report</a>` : ''}
        <button type="button" class="btn" data-copylink>Copy link</button>
      </div>
    </div>
    <h2 class="scn__title" id="${id}-title" tabindex="-1">${titleHtml(card.title)}</h2>
  </header>`;
}

function question(card: Card): string {
  return `<section class="question" aria-labelledby="${esc(card.id)}-q">
    <p class="question__label">${icon('inconclusive', 'i')}The harness could not judge this step. A human must decide:</p>
    <p class="question__q" id="${esc(card.id)}-q">${card.inconclusiveReason ? esc(card.inconclusiveReason) : 'The test gave no reason.'}</p>
  </section>`;
}

function figures(card: Card, cp: Checkpoint): string {
  const exp = cp.expected.totalCents;
  const shown = cp.displayed.totalCents;
  const of = Math.max(card.steps.length, card.checkpoints.length);
  const diff = exp !== null && shown !== null ? shown - exp : null;
  const field = firstFieldDifference(cp);
  return `<div class="figures">
    ${exp !== null ? `<div class="fig fig--expected"><p class="fig__label">Expected</p><p class="fig__value">${formatCents(exp)}</p><p class="fig__note">computed from the product API</p></div>` : ''}
    ${displayedTotal(cp) ? `<div class="fig fig--displayed${field ? ' fig--same' : ''}"><p class="fig__label">Displayed</p><p class="fig__value">${esc(displayedTotal(cp))}</p><p class="fig__note">shown in the cart</p></div>` : ''}
    ${diff ? `<div class="fig fig--diff"><p class="fig__label">Mismatch, off by</p><p class="fig__value">${NEQ}${formatCents(Math.abs(diff))}</p><p class="fig__note">displayed is ${diff < 0 ? 'lower' : 'higher'}</p></div>` : ''}
    ${field ? `<div class="fig fig--diff fig--field"><p class="fig__label">Mismatch in</p><p class="fig__value">${esc(field)}</p><p class="fig__note">the totals are equal</p></div>` : ''}
    <div class="fig fig--where"><p class="fig__label">Where</p><p class="fig__value">Checkpoint ${esc(cp.index ?? '?')} of ${of}</p><p class="fig__note">after “${esc(cp.action)}”</p></div>
  </div>`;
}

function stepTime(card: Card, check: StepCheck): number | undefined {
  const t = check.videoSeconds;
  return videoDuration(card) !== undefined && typeof t === 'number' && Number.isFinite(t) && t >= 0 ? t : undefined;
}

const STEP_CALL = /test\.step\(\s*(['"`])(.*?)\1/;

function stepsNotReached(card: Card, out: SourceOutline | undefined): Unreached[] {
  if ((card.outcome !== 'failed' && card.outcome !== 'inconclusive') || !out?.test || !card.source) return [];
  const ran = new Set(card.checks.map((c) => c.line));
  const last = Math.max(out.test.from, ...card.checks.map((c) => c.line ?? 0));
  const stoppedAt = card.checks[card.checks.length - 1];
  const note = stoppedAt ? `Not reached: the run stopped at step ${stoppedAt.n}.` : 'Not reached: the run stopped before the first step.';
  const found: Unreached[] = [];
  for (let line = last + 1; line <= out.test.to; line++) {
    const m = STEP_CALL.exec(card.source[line - 1] ?? '');
    if (m && !ran.has(line)) found.push({ n: card.checks.length + found.length + 1, action: m[2], note, decision: false, line });
  }
  return found;
}

function stepFigures(card: Card, check: StepCheck, total: number): string {
  const { expected, received } = expectedAndReceived(check.error ?? card.errors[0]);
  return `<div class="figures">
    ${expected !== undefined ? `<div class="fig fig--expected"><p class="fig__label">Expected</p><p class="fig__value">${esc(expected)}</p><p class="fig__note">what the requirement asks for</p></div>` : ''}
    ${received !== undefined ? `<div class="fig fig--diff"><p class="fig__label">Received</p><p class="fig__value">${NEQ}${esc(received)}</p><p class="fig__note">what the app did</p></div>` : ''}
    <div class="fig fig--where"><p class="fig__label">Where</p><p class="fig__value">Step ${check.n} of ${total}</p><p class="fig__note">“${esc(check.title)}”</p></div>
  </div>`;
}

function stepPassline(card: Card): string {
  if (card.outcome === 'skipped') return '<p class="passline">Skipped: the test did not run.</p>';
  if (!card.checks.length || card.checks.some((c) => !c.passed)) return '';
  return `<p class="passline">${plural(card.checks.length, 'step')} passed</p>`;
}

function stepRow(card: Card, check: StepCheck, inView: Shown): string {
  const id = esc(card.id);
  const line = inView(check.line) ? check.line : undefined;
  const t = stepTime(card, check);
  const seek = t === undefined ? '' : `<button type="button" class="seek" data-seek="${t}" aria-label="Pause at ${mmss(t)}, step ${check.n}">${mmss(t)}</button>`;
  const g: Group = check.passed ? 'passed' : 'failed';
  const detail = check.passed || !check.error
    ? ''
    : `\n          <tr class="cp-detail"><td colspan="4"><details class="cp-err"><summary>${slot('failure', `${id} ${check.n}`, `<span class="cp-err__say">${esc(plainFailure(check.error))}</span>`)}<span class="cp-err__less">Hide details</span><span class="cp-err__more">Show details</span></summary><pre class="out">${esc(check.error)}</pre></details></td></tr>`;
  return `<tr class="cp cp--${check.passed ? 'match' : 'mismatch'}"${rowAttrs(id, check.n, line)}${t === undefined ? '' : ` data-t="${t}"`}><td class="cp__n num">${check.n}</td><td>${slot('note', `${id} ${check.n}`, `<span class="cp__say">${esc(check.title)}</span>`)}${lineLink(id, line)}</td><td class="cp__res"><span>${icon(g)}${check.passed ? 'Passed' : 'Failed'}</span></td><td class="num">${seek}</td></tr>${detail}`;
}

// A coding agent fills these slots after the run with scripts/describe.mjs; the default content stays when it does not.
function slot(kind: 'note' | 'failure', key: string, content: string): string {
  return `<!--scenario-test:${kind} ${key}-->${content}<!--/scenario-test:${kind} ${key}-->`;
}

function stepUnreachedRow(id: string, u: Unreached, inView: Shown): string {
  const line = inView(u.line) ? u.line : undefined;
  return `<tr class="cp cp--unchecked"${rowAttrs(id, u.n, line)}><td class="cp__n num">${u.n}</td><td>${esc(u.action)}${lineLink(id, line)}<span class="cp__why">${esc(u.note)}</span></td><td class="cp__res"><span>${icon('skipped')}Not reached</span></td><td class="num"></td></tr>`;
}

function stepTable(card: Card, g: Group, unreached: Unreached[], inView: Shown): string {
  if (!card.checks.length && !unreached.length) return '';
  const id = esc(card.id);
  const heading = g === 'flaky' ? 'Steps in the passing attempt' : 'Steps: what the test did and what it checked';
  return `<section aria-labelledby="${id}-cph">
      <h3 class="h3" id="${id}-cph">${heading}</h3>
      <div class="scroll"><table class="cps">
        <thead><tr><th scope="col" class="num">#</th><th scope="col">Step</th><th scope="col">Result</th><th scope="col" class="num"><span class="sr">Video</span></th></tr></thead>
        <tbody>
          ${[...card.checks.map((c) => stepRow(card, c, inView)), ...unreached.map((u) => stepUnreachedRow(id, u, inView))].join('\n          ')}
        </tbody>
      </table></div>
    </section>`;
}

function stepFixData(card: Card, unreached: Unreached[], failing: StepCheck): string {
  const { expected, received } = expectedAndReceived(failing.error ?? card.errors[0]);
  const req = card.requirement;
  const data = {
    kind: 'steps',
    title: card.title,
    outcome: 'failed',
    spec: `${card.specFile}:${card.line}`,
    duration: duration(card.durationMs),
    requirement: req ? { id: req.id, text: req.text, reference: req.reference } : undefined,
    steps: [
      ...card.checks.map((c) => {
        const t = stepTime(card, c);
        return { n: c.n, title: c.title, line: c.line, result: c.passed ? 'passed' : 'failed', t: t === undefined ? undefined : mmss(t) };
      }),
      ...unreached.map((u) => ({ n: u.n, title: u.action, line: u.line, result: 'not reached' })),
    ],
    failing: { n: failing.n, title: failing.title, line: failing.line },
    expected,
    received,
    error: failing.error ?? card.errors[0],
    env: { url: card.baseUrl || 'unknown' },
    video: card.videoHrefs[0] ?? 'not recorded',
    trace: card.traceHref ?? 'not recorded',
  };
  return `<script type="application/json" class="scn-data">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
}

function flakyline(card: Card): string {
  return `<div class="flakyline"><p><b>Passed on retry.</b> Attempt ${card.retry + 1} passed after ${plural(card.retry, 'failed attempt')}. The checkpoints below are from the passing attempt; the harness does not keep the failed ones.</p></div>`;
}

function passline(card: Card): string {
  if (card.outcome === 'skipped') return '<p class="passline">Skipped: the test did not run.</p>';
  const last = card.checkpoints[card.checkpoints.length - 1];
  if (!last || card.checkpoints.some((cp) => !cp.match) || last.expected.totalCents === null) return '';
  return `<p class="passline">${plural(card.checkpoints.length, 'checkpoint')} matched, final total <b>${formatCents(last.expected.totalCents)}</b></p>`;
}

function notice(card: Card): string {
  const unreadable = card.checkpoints.filter((cp) => cp.problems.length).length;
  const items = [
    ...card.missing.map((m) => `Missing: ${esc(m)}`),
    ...card.problems.map(esc),
    ...(unreadable ? [`${plural(unreadable, 'checkpoint')} with problems reading the evidence, listed in the table`] : []),
  ];
  if (!items.length) return '';
  return `<section class="notice"><p><b>Evidence incomplete.</b></p><ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul></section>`;
}

function compareTables(cp: Checkpoint): string {
  if (!cp.expected.lines.length && !cp.displayed.lines.length) return '';
  const mark = (value: string, bad: boolean) => `<td class="num${bad ? ' cell--mismatch' : ''}">${bad ? '<span class="sr">mismatch: </span>' : ''}${esc(value)}</td>`;
  const expectedByName = new Map(cp.expected.lines.map((l) => [l.name, l]));
  const shownNames = new Set(cp.displayed.lines.map((l) => l.name));
  const head = '<thead><tr><th scope="col">Product</th><th scope="col" class="num">Qty</th><th scope="col" class="num">Unit</th><th scope="col" class="num">Line</th></tr></thead>';
  const expectedRows = cp.expected.lines
    .map((l) => `<tr><th scope="row"${shownNames.has(l.name) ? '' : ' class="cell--mismatch"'}>${shownNames.has(l.name) ? '' : '<span class="sr">not displayed: </span>'}${esc(l.name)}</th><td class="num">${esc(l.quantity ?? '')}</td><td class="num">${money(l.unitPriceCents)}</td><td class="num">${money(l.lineCents)}</td></tr>`)
    .join('');
  const shownRows = cp.displayed.lines
    .map((l) => {
      const e = expectedByName.get(l.name);
      return `<tr><th scope="row"${e ? '' : ' class="cell--mismatch"'}>${e ? '' : '<span class="sr">not expected: </span>'}${esc(l.name)}</th>${mark(String(l.quantity ?? ''), !!e && e.quantity !== l.quantity)}${mark(l.unitPriceText, !!e && l.unitPriceText.trim() !== money(e.unitPriceCents))}${mark(l.lineText, !!e && l.lineText.trim() !== money(e.lineCents))}</tr>`;
    })
    .join('');
  const totalBad = cp.expected.totalCents !== cp.displayed.totalCents;
  return `<div class="compare">
              <table class="ctable"><caption>Expected (model)</caption>
                ${head}
                <tbody>${expectedRows}</tbody>
                <tfoot><tr><th scope="row" colspan="3">Total</th><td class="num">${money(cp.expected.totalCents)}</td></tr></tfoot></table>
              <table class="ctable"><caption>Displayed (browser)</caption>
                ${head}
                <tbody>${shownRows}</tbody>
                <tfoot><tr><th scope="row" colspan="3">Total</th>${mark(cp.displayed.totalText || money(cp.displayed.totalCents), totalBad)}</tr></tfoot></table>
            </div>`;
}

function detailRow(cp: Checkpoint): string {
  const diffs = [...cp.mismatches, ...cp.problems];
  const arith = expectedArithmetic(cp);
  const cut = arith.lastIndexOf(' = ');
  return `<tr class="cp-detail"><td colspan="7">
            ${diffs.length ? `<ul class="diffs" aria-label="Fields that differ">${diffs.map((d) => `<li>${NEQ}<span>${esc(d)}</span></li>`).join('')}</ul>` : ''}
            ${cp.expected.totalCents !== null ? `<p class="formula">Expected: ${esc(arith.slice(0, cut))} = <b>${esc(arith.slice(cut + 3))}</b></p>` : ''}
            ${compareTables(cp)}
            ${cp.screenshotHref ? `<figure class="shot"><a href="${esc(cp.screenshotHref)}"><img loading="lazy" src="${esc(cp.screenshotHref)}" alt="Cart screenshot at checkpoint ${esc(cp.index ?? '?')}"></a><figcaption>Cart at checkpoint ${esc(cp.index ?? '?')}</figcaption></figure>` : ''}
          </td></tr>`;
}

type Shown = (line: number | undefined) => line is number;

function lineLink(id: string, line: number | undefined): string {
  return line === undefined ? '' : `<a class="cp__line" href="#${id}-L${line}">line ${line}</a>`;
}

function rowAttrs(id: string, row: number, line: number | undefined): string {
  return ` id="${id}-cp${row}"${line === undefined ? '' : ` data-line="${line}"`}`;
}

function checkpointRow(card: Card, cp: Checkpoint, row: number, inView: Shown): string {
  const id = esc(card.id);
  const line = inView(cp.line) ? cp.line : undefined;
  const bad = !cp.match;
  const t = timeOf(card, cp);
  const seek = t === undefined ? '' : `<button type="button" class="seek" data-seek="${t}" aria-label="Pause at ${mmss(t)}, checkpoint ${esc(cp.index ?? '?')}">${mmss(t)}</button>`;
  const exp = cp.expected.totalCents;
  const shown = cp.displayed.totalCents;
  const field = firstFieldDifference(cp);
  const diff = field ? 'in the cart lines' : bad && exp !== null && shown !== null && shown !== exp ? `${shown < exp ? '&minus;' : '+'}${formatCents(Math.abs(shown - exp))}` : '';
  const why = !bad && cp.problems.length ? `<span class="cp__why">${cp.problems.map(esc).join('; ')}</span>` : '';
  const g: Group = bad ? 'failed' : 'passed';
  return `<tr class="cp cp--${bad ? 'mismatch' : 'match'}"${rowAttrs(id, row, line)}${t === undefined ? '' : ` data-t="${t}"`}><td class="cp__n num">${esc(cp.index ?? '')}</td><td>${esc(cp.action)}${lineLink(id, line)}${why}</td><td class="num" data-label="Expected">${money(exp)}</td><td class="num${field ? '' : ' cp__disp'}" data-label="Displayed">${esc(displayedTotal(cp))}</td><td class="num" data-label="Difference">${diff}</td><td class="cp__res"><span>${icon(g)}${bad ? 'Mismatch' : 'Match'}</span></td><td class="num">${seek}</td></tr>${bad ? `\n          ${detailRow(cp)}` : ''}`;
}

function unreachedRow(id: string, u: Unreached, inView: Shown): string {
  const line = inView(u.line) ? u.line : undefined;
  return `<tr class="cp cp--unchecked${u.decision ? ' cp--decision' : ''}"${rowAttrs(id, u.n, line)}><td class="cp__n num">${u.n}</td><td>${esc(u.action)}${lineLink(id, line)}<span class="cp__why">${esc(u.note)}</span></td><td class="num" data-label="Expected"></td><td class="num" data-label="Displayed"></td><td class="num" data-label="Difference"></td><td class="cp__res"><span>${u.decision ? icon('inconclusive') : icon('skipped')}Not checked</span></td><td class="num"></td></tr>`;
}

function checkpointTable(card: Card, g: Group, unreached: Unreached[], inView: Shown): string {
  if (!card.checkpoints.length && !unreached.length) return '';
  const id = esc(card.id);
  const heading = g === 'flaky' ? 'Checkpoints in the passing attempt: expected against displayed total' : 'Checkpoints: expected against displayed total after every action';
  return `<section aria-labelledby="${id}-cph">
      <h3 class="h3" id="${id}-cph">${heading}</h3>
      <div class="scroll"><table class="cps">
        <thead><tr><th scope="col" class="num">#</th><th scope="col">Action</th><th scope="col" class="num">Expected</th><th scope="col" class="num">Displayed</th><th scope="col" class="num">Difference</th><th scope="col">Result</th><th scope="col" class="num"><span class="sr">Video</span></th></tr></thead>
        <tbody>
          ${[...card.checkpoints.map((cp, i) => checkpointRow(card, cp, i + 1, inView)), ...unreached.map((u) => unreachedRow(id, u, inView))].join('\n          ')}
        </tbody>
      </table></div>
    </section>`;
}

function video(card: Card, stepTotal = card.checks.length): string {
  const [first, ...more] = card.videoHrefs;
  const cart = card.checkpoints.length > 0;
  const failed = cart ? undefined : card.checks.find((c) => !c.passed);
  const failShot = failed ? card.otherImages[0] : undefined;
  const shots = [
    ...card.checkpoints.filter((cp) => cp.match && cp.screenshotHref).map((cp) => ({ name: `Cart at checkpoint ${cp.index ?? '?'}`, href: cp.screenshotHref as string })),
    ...card.otherImages.filter((s) => s !== failShot),
  ];
  if (!first && !card.traceHref && !shots.length) return '';
  const links = [
    ...(first ? [`<li><a href="${esc(first)}">Open video file</a></li>`] : []),
    ...more.map((href, i) => `<li><a href="${esc(href)}">Open video file ${i + 2}</a></li>`),
    ...(card.traceHref ? [`<li><a href="${esc(card.traceHref)}" download>Download trace</a>, then open it with <code>npx playwright show-trace</code> or at trace.playwright.dev.</li>`] : []),
  ];
  const dur = videoDuration(card);
  const points = cart
    ? card.checkpoints.map((cp) => ({ n: String(cp.index ?? '?'), label: cp.action, ok: cp.match, t: timeOf(card, cp) }))
    : card.checks.map((c) => ({ n: String(c.n), label: c.title, ok: c.passed, t: stepTime(card, c) }));
  const [what, good, bad] = cart ? ['Checkpoint', 'match', 'mismatch'] : ['Step', 'passed', 'failed'];
  const timed = points.flatMap((pt) => (pt.t === undefined ? [] : [{ ...pt, t: pt.t, left: `${(Math.min(100, Math.max(0, (pt.t / (dur as number)) * 100))).toFixed(1)}%` }]));
  const failAt = timed.find((m) => !m.ok);
  const marks = timed
    .map(({ n, label, ok, t, left }) => {
      const g: Group = ok ? 'passed' : 'failed';
      const name = `${what} ${esc(n)}, ${ok ? good : bad}, ${mmss(t)}`;
      return `<button type="button" class="mark c-${g}" style="left:${left}" data-seek="${t}" aria-label="${name}" title="${name}: ${esc(label)}"><svg aria-hidden="true"><use href="#i-${g}"/></svg></button>`;
    })
    .join('\n        ');
  const chapters = timed
    .map(({ n, label, ok, t }) => {
      const g: Group = ok ? 'passed' : 'failed';
      return `<li><button type="button"${ok ? '' : ' class="is-mismatch"'} data-seek="${t}">${icon(g)}<span>${esc(n)}. ${esc(label)}${ok ? '' : ` (${bad})`}</span><span class="t">${mmss(t)}</span></button></li>`;
    })
    .join('\n        ');
  const axis = timed.length
    ? `<div class="axis">
        <div class="axis__line"></div><div class="axis__progress"></div>
        ${failAt ? `<span class="axis__fail" style="left:${failAt.left}" aria-hidden="true"></span>` : ''}
        ${marks}
      </div>
      <div class="axis__times"><span>0:00</span><span>${mmss(dur as number)}</span></div>${cart ? `
      <ol class="chapters">
        ${chapters}
      </ol>` : ''}`
    : '<div class="axis" hidden><div class="axis__line"></div><div class="axis__progress"></div></div>';
  const failT = failed ? stepTime(card, failed) : undefined;
  const failFigure = failed && failShot
    ? `<figure class="vid__fail">
        <figcaption><span class="vid__fail-h">${icon('failed')}Screen when step ${failed.n} failed</span>${failT === undefined ? '' : `<button type="button" class="seek" data-seek="${failT}" aria-label="Play from ${mmss(failT)}, step ${failed.n}">Play from ${mmss(failT)}</button>`}</figcaption>
        <p class="vid__fail-step">Step ${failed.n}: ${esc(failed.title)}</p>
        <p class="vid__fail-note">What the app showed when this check failed. Click to open it full size.</p>
        <a href="${esc(failShot.href)}"><img loading="lazy" src="${esc(failShot.href)}" alt="Screenshot when step ${failed.n} failed"></a>
      </figure>`
    : '';
  const [on, after] = timed;
  const now = !cart && on
    ? `
      <div class="vid__now" data-total="${stepTotal}">
        <p class="vid__now-n">Now on screen</p>
        <p class="vid__now-t">Step ${esc(on.n)} of ${stepTotal}: ${esc(on.label)}</p>
        <p class="vid__now-meta"><span class="vid__now-time">${mmss(on.t)}</span> · <span class="vid__now-res">${on.ok ? 'Passed' : 'Failed'}</span></p>
        <p class="vid__now-next">${after ? `Next: step ${esc(after.n)}, ${esc(after.label)}` : 'Last step in the video'}</p>
        <div class="vid__nav"><button type="button" class="seek" data-nav="prev">◀ Previous step</button><button type="button" class="seek" data-nav="next">Next step ▶</button></div>
      </div>`
    : '';
  return `<aside class="vid${cart ? '' : ' vid--steps'}" aria-label="Recording"${dur === undefined ? '' : ` data-duration="${dur}"`}>
      ${first ? `<div class="vid__frame"><video preload="none" controls playsinline data-src="${esc(first)}"></video><p class="vid__ph">Video${dur === undefined ? '' : ` (${mmss(dur)})`}</p></div>
      ${axis}${now}` : ''}
      ${failFigure}
      ${links.length ? `<ul class="vid__links">${links.join('')}</ul>` : ''}
      ${shots.length ? `<p class="sub">Other screenshots</p>
      <ul class="thumbs">${shots.map((s) => `<li><a href="${esc(s.href)}"><img loading="lazy" src="${esc(s.href)}" alt="${esc(s.name)}" title="${esc(s.name)}"></a></li>`).join('')}</ul>` : ''}
    </aside>`;
}

function fixData(card: Card, unreached: Unreached[], failing: Checkpoint): string {
  const dollars = (cents: number | null) => (cents === null ? undefined : cents / 100);
  const videoAt = (cp: Checkpoint) => {
    const t = timeOf(card, cp);
    return t === undefined ? undefined : mmss(t);
  };
  const checkpoints = [
    ...card.checkpoints.map((cp) =>
      cp.expected.totalCents === null || cp.displayed.totalCents === null
        ? { n: cp.index, action: cp.action, result: 'unchecked', note: cp.problems.join('; ') || 'totals not recorded' }
        : {
            n: cp.index,
            action: cp.action,
            expected: dollars(cp.expected.totalCents),
            displayed: dollars(cp.displayed.totalCents),
            result: cp.match ? 'match' : 'mismatch',
            t: videoAt(cp),
            fields: firstFieldDifference(cp) ? (cp.mismatches.length ? cp.mismatches : cp.problems) : undefined,
          },
    ),
    ...unreached.map((u) => ({ n: u.n, action: u.action, result: 'unchecked', note: u.note })),
  ];
  const ctx = card.runContext;
  const data = {
    title: card.title,
    outcome: 'failed',
    spec: `${card.specFile}:${card.line}`,
    duration: duration(card.durationMs),
    request: card.request,
    steps: card.steps,
    assumptions: card.assumptions,
    checkpoints,
    diffs: failing.mismatches,
    formula: expectedArithmetic(failing),
    prices: (ctx?.products ?? []).filter((p) => p.unitPriceCents !== null).map((p) => ({ product: p.name, id: p.id, price: dollars(p.unitPriceCents) })),
    env: { ui: ctx?.uiUrl || 'unknown', api: ctx?.apiUrl || 'unknown', build: ctx?.build || 'not set', injectedBug: ctx?.bug || null },
    video: card.videoHrefs[0] ?? 'not recorded',
    trace: card.traceHref ?? 'not recorded',
  };
  return `<script type="application/json" class="scn-data">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
}

function fixPanel(card: Card, active: boolean): string {
  const id = esc(card.id);
  const lead = card.checkpoints.length
    ? 'A ready prompt built from this test: steps, expected and displayed totals, field differences, unit prices, environment and evidence. Paste it into your coding agent in the shop’s repository. You can edit it before copying.'
    : 'A ready prompt built from this test: the requirement, every step and its result, expected and received values, environment and evidence. Paste it into your coding agent in the app’s repository. You can edit it before copying.';
  return `<div class="tabs__panel fix${active ? ' is-active' : ''}" role="tabpanel" id="${id}-fix" aria-labelledby="${id}-tab-fix">
    <div class="fix__head tabs__ph"><h3 class="h3" id="${id}-fixh">Fix with a coding agent</h3></div>
    <p class="fix__lead">${lead}</p>
    <fieldset class="fix__modes">
      <legend class="sr">Prompt type</legend>
      <label class="mode"><input type="radio" name="${id}-mode" value="identify" checked><span><b>Find the cause</b><span>Read only. Classify app bug or test bug, report file and line.</span></span></label>
      <label class="mode"><input type="radio" name="${id}-mode" value="fix-app"><span><b>Fix the app bug</b><span>Smallest app change, a unit test, re-run the spec and the suite.</span></span></label>
    </fieldset>
    <label class="sr" for="${id}-prompt">Prompt</label>
    <textarea class="fix__prompt" id="${id}-prompt" spellcheck="false"></textarea>
    <div class="fix__bar"><button type="button" class="btn btn--primary" data-copyprompt>Copy prompt</button><span class="btn-status" aria-live="polite"></span><span class="fix__meta"></span></div>
    </div>`;
}

function placeUnreached(card: Card, unreached: Unreached[], out: SourceOutline | undefined): Unreached[] {
  const [stopped] = card.stoppedLines;
  const placed = unreached.map((u, i) => (i === 0 && stopped !== undefined ? { ...u, line: stopped } : u));
  const open = placed.filter((u) => u.line === undefined).length;
  if (!open || !out?.test || card.checkpoints.some((cp) => cp.line === undefined)) return placed;
  const { from, to } = out.test;
  const last = stopped ?? card.checkpoints[card.checkpoints.length - 1]?.line ?? from;
  const calls = out.actionLines.filter((l) => l > last && l <= to);
  if (calls.length !== open) return placed;
  let next = 0;
  return placed.map((u) => (u.line === undefined ? { ...u, line: calls[next++] } : u));
}

function checkpointNote(cp: Checkpoint, n: number): string {
  const field = firstFieldDifference(cp);
  return cp.match
    ? `<b>Match</b>, checkpoint ${n}: ${esc(displayedTotal(cp))}`
    : field
      ? `<b>Mismatch</b>, checkpoint ${n}: ${esc(field)}`
      : `<b>Mismatch</b>, checkpoint ${n}: expected ${money(cp.expected.totalCents) || 'n/a'}, displayed ${esc(displayedTotal(cp) || 'n/a')}`;
}

function codeView(card: Card, out: SourceOutline, unreached: Unreached[]): CodeView {
  const total = out.lines.length;
  const around = out.test ?? { from: card.line, to: card.line };
  const from = Math.max(1, Math.min(around.from, total) - LINES_AROUND_TEST);
  const to = Math.min(total, around.to + LINES_AROUND_TEST, from + MAX_SHOWN_LINES - 1);
  const marks = new Map<number, LineMark[]>();
  const add = (line: number | undefined, mark: LineMark) => {
    if (line !== undefined && line >= from && line <= to) marks.set(line, [...(marks.get(line) ?? []), mark]);
  };
  card.checkpoints.forEach((cp, i) => {
    const n = cp.index ?? i + 1;
    add(cp.line, { row: i + 1, n, state: cp.match ? 'passed' : 'failed', note: checkpointNote(cp, n) });
  });
  for (const c of card.checks) {
    add(c.line, { row: c.n, n: c.n, state: c.passed ? 'passed' : 'failed', note: `<b>${c.passed ? 'Passed' : 'Failed'}</b>, step ${c.n}: ${esc(c.title)}` });
  }
  const what = card.checkpoints.length ? 'checkpoint' : 'step';
  for (const u of unreached) {
    add(u.line, { row: u.n, n: u.n, state: u.decision ? 'decision' : 'unchecked', note: u.decision ? `<b>Needs a decision</b>, ${what} ${u.n}: not checked` : `<b>Not checked</b>, ${what} ${u.n}: not reached` });
  }
  return { outline: out, shown: { from, to }, marks };
}

const TOKEN_CLASS: Partial<Record<TokenKind, string>> = { kw: 'tk-kw', str: 'tk-str', com: 'tk-com', act: 'tk-act' };

function tokenHtml(t: Token): string {
  const cls = TOKEN_CLASS[t.kind];
  return cls ? `<span class="${cls}">${esc(t.text)}</span>` : esc(t.text);
}

function worstMark(marks: LineMark[]): LineMark | undefined {
  for (const state of WORST_FIRST) {
    const found = marks.find((m) => m.state === state);
    if (found) return found;
  }
  return undefined;
}

function codeLine(card: Card, view: CodeView, n: number): string {
  const id = esc(card.id);
  const marks = view.marks.get(n) ?? [];
  const worst = worstMark(marks);
  const scn = view.outline.scenario;
  const tokens = view.outline.lines[n - 1];
  const cls = worst ? ` ln--${worst.state}` : scn && n >= scn.from && n <= scn.to ? ' ln--meta' : n === card.line ? ' ln--start' : '';
  const indent = /^\s*/.exec(card.source?.[n - 1] ?? '')?.[0].length ?? 0;
  const notes = marks.map((m) => `<a class="ln__note" href="#${id}-cp${m.row}">${m.note}</a>`);
  const li = `<li class="ln${cls}" id="${id}-L${n}" data-n="${n}"${worst ? ` data-cp="${worst.row}" tabindex="0"` : ' tabindex="-1"'} style="--i:${indent}"><span class="ln__mark">${worst ? icon(MARK_ICON[worst.state]) : ''}</span><code class="ln__code">${tokens.map(tokenHtml).join('')}</code>${notes.length > 1 ? `<span class="ln__notes">${notes.join('')}</span>` : notes.join('')}</li>`;
  return scn && n === scn.to ? `${li}\n        <li class="ln-printnote" aria-hidden="true">Lines ${scn.from} to ${scn.to} repeat the request, steps and assumptions shown under Intent.</li>` : li;
}

function shellArg(value: string): string {
  return /^[\w./\\:@=-]+$/.test(value) ? value : JSON.stringify(value);
}

function runCommand(card: Card): string {
  return ['npx playwright test', shellArg(card.specFile), ...(card.project ? [`--project=${shellArg(card.project)}`] : [])].join(' ');
}

const LEGEND = `<p class="code__legend" aria-hidden="true"><span>${icon('passed')}Match</span><span>${icon('failed')}Mismatch</span><span>${icon('skipped')}Not checked</span><span>${icon('inconclusive')}Needs a decision</span>`;
const STEP_LEGEND = `<p class="code__legend" aria-hidden="true"><span>${icon('passed')}Passed</span><span>${icon('failed')}Failed</span><span>${icon('skipped')}Not reached</span></p>`;

function codePanel(card: Card, g: Group, view: CodeView | undefined, active: boolean): string {
  const id = esc(card.id);
  const cmd = esc(runCommand(card));
  const run = `<span class="code__run">Run again: <code>${cmd}</code></span>
        <button type="button" class="btn" data-copytext="${cmd}">Copy command</button>
        <span class="btn-status" aria-live="polite"></span>`;
  let body = `<p class="code__none">The source of ${esc(card.specFile)} could not be read${card.sourceError ? ` (${esc(card.sourceError)})` : ''}, so no line is marked.</p>
      <div class="code__bar">
        ${run}
      </div>`;
  if (view) {
    const { from, to } = view.shown;
    const total = view.outline.lines.length;
    const cut = from > 1 || to < total;
    const lines = Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => codeLine(card, view, from + i));
    const scn = view.outline.scenario;
    const dimmed = scn && scn.from >= from && scn.to <= to;
    const cartTest = card.checkpoints.length > 0;
    body = `${cartTest ? `<p class="code__claim"><svg class="i" aria-hidden="true"><use href="#i-noexp"/></svg><span><b>No expected totals in this test.</b> It only lists shopper actions. The harness computes the expected total from the product API and compares it with the cart after every action; each marked line below produced one checkpoint.</span></p>` : ''}
      <div class="code__bar">
        <button type="button" class="btn" data-copytest>${cut ? 'Copy shown lines' : 'Copy test'}</button>
        ${run}
      </div>
      <ol class="code__lines" aria-label="Source of ${esc(card.specFile.split(/[\\/]/).pop())}, line numbers are not copied">
        ${lines.join('\n        ')}
      </ol>
      ${cut ? `<p class="code__cap">Lines ${from} to ${to} of ${total} are shown; the rest is in the file.</p>` : ''}
      ${cartTest ? `${LEGEND}${dimmed ? '<span class="code__legend-meta">Dimmed: scenario text, same as Intent</span>' : ''}</p>` : view.marks.size ? STEP_LEGEND : ''}`;
    if (g === 'passed' || g === 'skipped') body = `<details class="code__more"><summary>Show the code (${plural(lines.length, 'line')})</summary>${body}</details>`;
  }
  return `<div class="tabs__panel code${active ? ' is-active' : ''}" role="tabpanel" id="${id}-code" aria-labelledby="${id}-tab-code">
      <h3 class="h3 tabs__ph">Test code <code>${esc(card.specFile)}:${card.line}</code></h3>
      ${body}
    </div>`;
}

function codeMeta(card: Card, view: CodeView | undefined, unreached: Unreached[]): string {
  const cart = card.checkpoints.length > 0;
  const actions = (cart ? card.checkpoints.length : card.checks.length) + unreached.length;
  const lines = [...(view?.marks.entries() ?? [])].sort(([a], [b]) => a - b);
  const at = (state: MarkState) => lines.find(([, marks]) => marks.some((m) => m.state === state))?.[0];
  const failed = at('failed');
  const decision = at('decision');
  const allMatched = cart ? !unreached.length && card.checkpoints.every((cp) => cp.match) : card.checks.length > 0 && !unreached.length && card.checks.every((c) => c.passed);
  return [
    view ? plural(view.outline.lines.length, 'line') : '',
    actions ? plural(actions, cart ? 'shopper action' : 'step') : '',
    failed !== undefined ? `line ${failed} failed` : decision !== undefined ? `line ${decision} not checked` : allMatched ? (cart ? 'all matched' : 'all passed') : '',
  ]
    .filter(Boolean)
    .join(', ');
}

interface Tab {
  key: 'code' | 'fix';
  label: string;
  meta: string;
  panel: (active: boolean) => string;
}

function tabs(card: Card, list: Tab[]): string {
  if (!list.length) return '';
  const id = esc(card.id);
  const name = list.length > 1 ? 'Test code and fix prompt' : list[0].key === 'code' ? 'Test code' : 'Fix prompt';
  const buttons = list
    .map((t, i) => `<button type="button" role="tab" class="tab" id="${id}-tab-${t.key}" aria-controls="${id}-${t.key}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${t.label}${t.meta ? `<span class="tab__meta">${esc(t.meta)}</span>` : ''}</button>`)
    .join('');
  return `<section class="tabs" id="${id}-tabs" aria-label="${name}">
    <div class="tabs__bar" role="tablist" aria-label="${name}">
      ${buttons}${causeSlot('tab', id)}
      <code class="tabs__path">${esc(card.specFile)}:${card.line}</code>
    </div>
    ${list.map((t, i) => t.panel(i === 0)).join('\n    ')}${causeSlot('panel', id)}
  </section>`;
}

// scripts/lib/cause.mjs fills these after the run, when a likely cause is written for a proved red test.
function causeSlot(kind: 'tab' | 'panel', id: string): string {
  return `<!--scenario-test:cause-${kind} ${id}--><!--/scenario-test:cause-${kind} ${id}-->`;
}

function cardIndex(cards: Card[], testDataOnly = false): string {
  const index = cards.map((c) => {
    const errorGroups = new Map<string, number>();
    const errorGroup = (error: string) => errorGroups.get(error) ?? errorGroups.set(error, errorGroups.size + 1).size;
    const failingCheck = c.checkpoints.length ? undefined : firstFailingCheck(c);
    const failShot = failingCheck ? c.otherImages[0] : undefined;
    const { expected, received } = failingCheck ? expectedAndReceived(failingCheck.error ?? c.errors[0]) : {};
    return {
      id: c.id,
      title: c.testTitle ?? c.title,
      project: c.project || null,
      outcome: groupOf(c),
      spec: `${c.specFile}:${c.line}`,
      requirement: c.requirement ? { id: c.requirement.id, text: c.requirement.text } : null,
      expected: expected ?? null,
      received: received ?? null,
      videos: c.videoHrefs,
      images: [
        ...c.checkpoints.flatMap((cp) => (cp.screenshotHref ? [{ name: `Cart at checkpoint ${cp.index ?? '?'}`, href: cp.screenshotHref }] : [])),
        ...c.otherImages.map((s) => (s === failShot && failingCheck ? { name: `Screen when step ${failingCheck.n} failed`, href: s.href } : s)),
      ],
      notReached: c.checkpoints.length || !c.checks.length ? [] : stepsNotReached(c, c.source ? outline(c.source, c.line) : undefined).map((u) => ({ n: u.n, action: u.action })),
      checkpoints: c.checkpoints.map((cp) => ({ n: cp.index, action: cp.action, expected: money(cp.expected.totalCents), displayed: displayedTotal(cp), passed: cp.match, differences: [...cp.mismatches, ...cp.problems] })),
      steps: c.checkpoints.length
        ? []
        : c.checks.map((s) => ({
            n: s.n,
            title: s.title,
            line: s.line ?? null,
            passed: s.passed,
            ...(s.error ? (testDataOnly ? { error: s.error } : { hasError: true, errorGroup: errorGroup(s.error) }) : {}),
          })),
    };
  });
  return `<script type="application/json" id="scenario-test-cards">${JSON.stringify(index).replace(/</g, '\\u003c')}</script>`;
}

function inline(text: string): string {
  return esc(text).replace(/`([^`]+)`/g, '<code>$1</code>');
}

function diagnosis(card: Card): string {
  if (card.diagnosis === undefined) return '';
  const id = esc(card.id);
  let label = '';
  const kv: string[] = [];
  const paragraphs: string[] = [];
  for (const raw of card.diagnosis.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const classification = /^Classification:\s*(.+?)\.?$/i.exec(line);
    const pair = /^([A-Z][A-Za-z' ]{0,24}):\s+(.+)$/.exec(line);
    if (classification && !label) {
      const g: Group = /inconclusive/i.test(classification[1]) ? 'inconclusive' : 'failed';
      label = `<p class="diag__label tag tag--${g}">${icon(g, 'i')}Classification: ${esc(classification[1])}</p>`;
    } else if (pair && pair[1] === 'Open question') {
      paragraphs.push(`<p><b>Open question:</b> ${inline(pair[2])}</p>`);
    } else if (pair) {
      kv.push(`<dt>${esc(pair[1])}</dt><dd>${inline(pair[2])}</dd>`);
    } else {
      paragraphs.push(`<p>${inline(line)}</p>`);
    }
  }
  return `<section class="sec diag" aria-labelledby="${id}-dx">
    <h3 class="h3" id="${id}-dx">Likely cause (agent diagnosis)</h3>
    ${label}
    ${paragraphs.join('\n    ')}
    ${kv.length ? `<dl class="kv">${kv.join('')}</dl>` : ''}
  </section>`;
}

function intent(card: Card): string {
  const req = card.requirement;
  const left = [
    req ? `<p class="sub" style="margin-top:0">Requirement ${esc(req.id)}${req.reference ? ` from ${esc(req.reference)}` : ''}</p>\n        <blockquote class="request">${esc(req.text)}</blockquote>` : '',
    card.request !== undefined ? `<p class="sub" style="margin-top:0">Tester’s request</p>\n        <blockquote class="request">${esc(card.request)}</blockquote>` : '',
    card.assumptions.length ? `<p class="sub">Assumptions</p>\n        <ul class="assumptions">${card.assumptions.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>` : '',
  ].filter(Boolean);
  const ran = card.checkpoints.length
    ? `<ul class="ran">${card.checkpoints
        .map((cp) =>
          cp.match
            ? `<li>${'<svg class="i c-passed" role="img" aria-label="passed"><use href="#i-passed"/></svg>'}<span>${esc(cp.action)}</span><span class="num">${money(cp.expected.totalCents)}</span></li>`
            : `<li>${'<svg class="i c-failed" role="img" aria-label="failed"><use href="#i-failed"/></svg>'}<b>${esc(cp.action)}</b><b class="num">${money(cp.expected.totalCents)}</b></li>`,
        )
        .join('')}</ul>`
    : card.checks.length
      ? `<ul class="ran">${card.checks
          .map((c) =>
            c.passed
              ? `<li><svg class="i c-passed" role="img" aria-label="passed"><use href="#i-passed"/></svg><span>${esc(c.title)}</span></li>`
              : `<li><svg class="i c-failed" role="img" aria-label="failed"><use href="#i-failed"/></svg><b>${esc(c.title)}</b></li>`,
          )
          .join('')}</ul>`
    : card.stepTitles.length
      ? `<ol class="steps">${card.stepTitles.map((t) => `<li>${esc(t)}</li>`).join('')}</ol>`
      : '';
  const right = [
    card.failingStep !== undefined ? `<p class="sub" style="margin-top:0">Failing step</p>\n        <p>${esc(card.failingStep)}</p>` : '',
    card.steps.length ? `<p class="sub" style="margin-top:0">Interpreted steps</p>\n        <ol class="steps">${card.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>` : '',
    ran ? `<p class="sub"${card.steps.length ? '' : ' style="margin-top:0"'}>What ran${card.checkpoints.length ? ' (cart total after each action)' : ''}</p>\n        ${ran}` : '',
  ].filter(Boolean);
  if (!left.length && !right.length) return '';
  return `<section class="sec" aria-labelledby="${esc(card.id)}-int">
    <h3 class="h3" id="${esc(card.id)}-int">Intent</h3>
    <div class="cols">
      <div>
        ${left.join('\n        ')}
      </div>
      <div>
        ${right.join('\n        ')}
      </div>
    </div>
  </section>`;
}

function context(card: Card, report: { subject: string; body: string } | undefined, failing: Checkpoint | undefined): string {
  const ctx = card.runContext;
  const id = esc(card.id);
  const errorsOpen = card.outcome === 'failed' && !failing;
  const details = [
    card.errors.length ? `<details class="more no-print"${errorsOpen ? ' open' : ''}><summary>Error output</summary><pre class="out">${esc(card.errors.join('\n\n'))}</pre></details>` : '',
    report ? `<details class="more no-print"><summary>Preview bug report</summary><pre class="out" id="${id}-report">${esc(report.body)}</pre></details>` : '',
  ].filter(Boolean);
  if (!ctx && !details.length) return '';
  const products = ctx?.products.length
    ? `<table class="prices"><thead><tr><th scope="col">Product</th><th scope="col">Id</th><th scope="col" class="num">Unit price (API)</th></tr></thead>
        <tbody>${ctx.products.map((p) => `<tr><td>${esc(p.name)}</td><td class="mono">${esc(p.id)}</td><td class="num">${money(p.unitPriceCents)}</td></tr>`).join('')}</tbody></table>`
    : '';
  const kv = ctx
    ? `<h3 class="h3" id="${id}-ctx">Run context</h3>
    <div class="cols">
      <dl class="kv"><dt>UI URL</dt><dd class="mono">${esc(ctx.uiUrl || 'unknown')}</dd><dt>API URL</dt><dd class="mono">${esc(ctx.apiUrl || 'unknown')}</dd><dt>Build</dt><dd>${esc(ctx.build || 'not set')}</dd>${ctx.bug ? `<dt>Injected bug</dt><dd class="mono">${esc(ctx.bug)}</dd>` : ''}</dl>
      ${products}
    </div>`
    : '';
  return `<section class="sec"${ctx ? ` aria-labelledby="${id}-ctx"` : ''}>
    ${kv}
    ${details.join('\n    ')}
  </section>`;
}

function article(card: Card): string {
  const g = groupOf(card);
  const cartTest = card.checkpoints.length > 0;
  const failing = firstFailingCheckpoint(card);
  const fixable = g === 'failed' ? failingWithTotals(card) : undefined;
  const stepCard = !cartTest && card.checks.length > 0;
  const failingCheck = stepCard ? firstFailingCheck(card) : undefined;
  const out = card.source ? outline(card.source, card.line) : undefined;
  const unreached = stepCard ? stepsNotReached(card, out) : placeUnreached(card, unreachedSteps(card), out);
  const broken = card.outcome === 'failed' || card.outcome === 'inconclusive';
  const report = cartTest && broken ? bugReport(card) : stepCard && broken ? stepBugReport(card, unreached.map((u) => u.action)) : undefined;
  const stepFixable = g === 'failed' ? failingCheck : undefined;
  const view = out ? codeView(card, out, unreached) : undefined;
  const inView: Shown = (line): line is number => line !== undefined && view !== undefined && line >= view.shown.from && line <= view.shown.to;
  const tabList: Tab[] = [
    ...(card.source || card.sourceError !== undefined
      ? [{ key: 'code' as const, label: 'Test code', meta: codeMeta(card, view, unreached), panel: (active: boolean) => codePanel(card, g, view, active) }]
      : []),
    ...(fixable || stepFixable ? [{ key: 'fix' as const, label: 'Fix with a coding agent', meta: 'Prompt for your coding agent', panel: (active: boolean) => fixPanel(card, active) }] : []),
  ];
  const top =
    g === 'inconclusive' ? question(card)
    : g === 'failed' ? (failing ? figures(card, failing) : failingCheck ? stepFigures(card, failingCheck, card.checks.length + unreached.length) : '')
    : g === 'flaky' ? flakyline(card)
    : stepCard ? stepPassline(card)
    : passline(card);
  const table = stepCard ? stepTable(card, g, unreached, inView) : checkpointTable(card, g, unreached, inView);
  const aside = video(card, card.checks.length + (stepCard ? unreached.length : 0));
  return `<article class="scn" id="${esc(card.id)}" data-outcome="${g}" aria-labelledby="${esc(card.id)}-title">
  ${header(card, g, Boolean(fixable || stepFixable), report)}
  ${top}
  ${notice(card)}
  ${table || aside ? `<div class="split">\n    ${table}\n    ${aside}\n  </div>` : ''}
  ${cartTest ? diagnosis(card) : ''}
  ${tabs(card, tabList)}
  ${fixable ? fixData(card, unreached, fixable) : stepFixable ? stepFixData(card, unreached, stepFixable) : ''}
  ${intent(card)}
  ${context(card, report, failing)}
</article>`;
}

export function renderPage(input: PageInput): string {
  const groups = new Map<Group, Card[]>(GROUPS.map((g) => [g, input.cards.filter((c) => groupOf(c) === g)]));
  const ordered = GROUPS.flatMap((g) => groups.get(g) ?? []);
  const worst = GROUPS.find((g) => groups.get(g)?.length);
  const hasCartTests = input.cards.some((card) => card.checkpoints.length > 0);
  const { date, time } = localParts(input.startTime);
  const { brandName, themeCss } = input.brand ?? {};
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">${themeCss ? `\n${LOCAL_FILES_ONLY}` : ''}
<title>${brandName ? `${esc(brandName)} - ` : ''}${hasCartTests ? 'Cart test run' : 'Test run'}: ${worst ? WORD[worst].toLowerCase() : 'no test ran'} (${date} ${time})</title>
<style>
${CSS}
${EXTRA_CSS}
</style>
<script>
${MODE_SCRIPT}
</script>${themeCss ? `\n<style id="scenario-test-theme">\n${themeCss}\n</style>` : ''}
</head>
<body>
<script>document.documentElement.classList.add('js')</script>

${SPRITE}

${strip(input, groups)}

<div class="app">

<nav class="list" aria-label="Scenarios">
  <div class="list__search">
    <label class="sr" for="q">Search scenarios</label>
    <input id="q" type="search" placeholder="Search title or file" autocomplete="off">
    <p class="list__keys"><kbd>j</kbd> <kbd>k</kbd> move, <kbd>n</kbd> next failed, <kbd>Enter</kbd> open</p>
  </div>
  ${GROUPS.map((g) => group(g, groups.get(g) ?? [])).filter(Boolean).join('\n  ')}
  <p class="list__empty" id="empty"${ordered.length ? ' hidden' : ''}>${ordered.length ? 'No scenario matches.' : 'No test ran.'}</p>
</nav>

<main class="detail" id="detail">
${ordered.map(article).join('\n\n')}
</main>
</div>
${cardIndex(ordered, input.testDataOnly)}
${ordered.length ? `\n<script>\n${APP_SCRIPT}\n</script>` : ''}
</body>
</html>
`;
}

// A report is shared, so a team's CSS must not make it call another host.
const LOCAL_FILES_ONLY = `<meta http-equiv="Content-Security-Policy" content="default-src 'self' file: data: blob: 'unsafe-inline'">`;

const EXTRA_CSS = String.raw`
/* ===== Added for this harness: skipped scenarios, evidence notices, real images ===== */
.actions{flex-wrap:wrap}
.tag--skipped{background:var(--line-2);color:var(--ink-2)}
.tag--skipped svg{color:var(--muted)}
.notice{margin:14px 0 0;padding:10px 14px;border-left:3px solid var(--warn);background:var(--warn-bg)}
.notice p{margin:0}
.notice ul{margin:4px 0 0;padding-left:20px}
.shot img{display:block;width:100%;border:1px solid var(--line);border-radius:var(--radius-sm)}
.thumbs{flex-wrap:wrap}
.thumbs img{display:block;width:84px;aspect-ratio:16/10;object-fit:cover;object-position:top;border:1px solid var(--line);border-radius:var(--radius-sm)}
.ln__notes{display:flex;flex-direction:column;align-items:flex-end;justify-self:end}
.code__none{margin:0;color:var(--ink-2)}
.code__cap{margin:6px 0 0;color:var(--muted);font-size:12px}
@media screen and (max-width:760px){.ln__notes{grid-column:3;justify-self:start;align-items:flex-start}}
`;

const CSS = String.raw`
:root{
  --bg:#fff; --pane:#f7f7f5; --ink:#18181b; --ink-2:#3b3c42; --muted:#5c5d66;
  --line:#e2e2de; --line-2:#efefec; --ctl:#86878f;
  --fail:#c4261b; --fail-ink:#8c1d13; --fail-bg:#fde7e4;
  --warn:#a35f00; --warn-ink:#6b4200; --warn-bg:#fdf0d3;
  --pass:#1d7a43; --pass-ink:#155c33; --pass-bg:#e3f1e8;
  --sel:#2453c7; --sel-bg:#eaf0fc; --sel-ink:#14306f; --sel-hover:#1b43a3; --on-sel:#fff;
  --link:#1d4ab0; --hover:#efefec; --fail-hover:#fbdcd8; --ph:#efeeea; --code-bg:#fbfbfa; --hatch:#f1f1ee;
  --on-mark:#fff; --shadow:rgba(0,0,0,.08);
  --flaky:#4a4fa3; --flaky-ink:#2d307a; --flaky-bg:#ecedf9;
  color-scheme:light;
  --sans:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
  --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;
  --logo-bg:transparent; --video-bg:#2b2b2f; --video-ink:#e6e6ea;
  --radius:6px; --radius-sm:calc(var(--radius)*2/3);
  --strip:56px;
}
@media screen{
:root.dark{
  --bg:#16171a; --pane:#1d1f23; --ink:#e8e8ea; --ink-2:#c3c4c9; --muted:#9a9ba3;
  --line:#2e3036; --line-2:#25272c; --ctl:#5d5f68;
  --fail:#f0695c; --fail-ink:#ff9b90; --fail-bg:#3a1a17;
  --warn:#e0a030; --warn-ink:#f3c66b; --warn-bg:#352812;
  --pass:#4cc27a; --pass-ink:#86dca6; --pass-bg:#15301f;
  --sel:#6d9bff; --sel-bg:#1c2a4a; --sel-ink:#c9d8ff; --sel-hover:#8fb2ff; --on-sel:#0d1220;
  --link:#8fb2ff; --hover:#25272c; --fail-hover:#4a211d; --ph:#25272c; --code-bg:#1a1c20; --hatch:#24262b;
  --on-mark:#16171a; --shadow:rgba(0,0,0,.4);
  --flaky:#9aa0ff; --flaky-ink:#c3c6ff; --flaky-bg:#24264a;
  --logo-bg:#fff;
  color-scheme:dark;
}
}
*{box-sizing:border-box}
html,body{margin:0;height:100%}
body{background:var(--bg);color:var(--ink);font:13px/1.45 var(--sans)}
a{color:var(--link)}
code,.mono{font-family:var(--mono);font-size:12px}
:focus-visible{outline:2px solid var(--sel);outline-offset:2px}
.num{font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
svg.i{width:16px;height:16px;flex:none}
.c-failed{color:var(--fail)} .c-inconclusive{color:var(--warn)} .c-passed{color:var(--pass)} .c-skip{color:var(--muted)}
button{font:inherit;color:inherit}

/* ===== BLOCK: run strip ===== */
.strip{height:var(--strip);display:flex;align-items:center;gap:20px;padding:0 16px;border-bottom:1px solid var(--line);background:var(--bg);overflow:hidden}
.strip__brand{display:flex;align-items:center;gap:10px;min-width:0;max-width:340px;padding-right:20px;border-right:1px solid var(--line)}
.strip__brand~.strip__meta{flex-shrink:1000}
.strip__logo{min-width:0;height:32px;max-width:160px;padding:2px;border-radius:var(--radius-sm);background:var(--logo-bg);object-fit:contain}
.strip__name{flex-shrink:1000;font-size:15px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.strip__status{display:flex;align-items:center;gap:8px;font-size:16px;font-weight:700;white-space:nowrap}
.strip__status svg{width:22px;height:22px}
.strip__status--failed{color:var(--fail-ink)}
.strip__status--inconclusive{color:var(--warn-ink)}
.strip__status--passed{color:var(--pass-ink)}
.counts{display:flex;gap:6px}
.count{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 10px;border:1px solid var(--ctl);border-radius:var(--radius);background:var(--bg);cursor:pointer;white-space:nowrap}
.count b{font-variant-numeric:tabular-nums}
.count:hover{background:var(--pane)}
.count[aria-pressed="true"]{border:2px solid var(--sel);padding:0 9px;background:var(--sel-bg);color:var(--sel-ink)}
.strip__meta{margin:0;margin-left:auto;display:flex;gap:6px 14px;font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.strip__meta b{color:var(--ink);font-weight:600}
.mode-toggle{flex:none;display:grid;place-items:center;width:30px;height:30px;padding:0;border:1px solid var(--ctl);border-radius:var(--radius);background:var(--bg);color:var(--ink-2);cursor:pointer}
.mode-toggle svg{width:18px;height:18px}
.mode-toggle[aria-pressed="true"] .mode-toggle__sun,.mode-toggle:not([aria-pressed="true"]) .mode-toggle__moon{display:none}
.mode-toggle:hover{background:var(--pane)}
.mode-toggle[aria-pressed="true"]{background:var(--sel-bg);border-color:var(--sel);color:var(--sel-ink)}
html:not(.js) .mode-toggle{display:none}
@media print{.mode-toggle{display:none}}

/* ===== Shell ===== */
.app{display:grid;grid-template-columns:340px minmax(0,1fr);height:calc(100vh - var(--strip))}

/* ===== BLOCK: scenario list ===== */
.list{border-right:1px solid var(--line);background:var(--pane);overflow:auto;display:flex;flex-direction:column}
.list__search{position:sticky;top:0;z-index:1;padding:10px 12px;background:var(--pane);border-bottom:1px solid var(--line)}
.list__search input{width:100%;height:32px;padding:0 10px;border:1px solid var(--ctl);border-radius:var(--radius);background:var(--bg);font:inherit;color:var(--ink)}
.list__keys{margin:6px 0 0;color:var(--muted);font-size:12px}
kbd{font-family:var(--mono);font-size:11px;padding:0 4px;border:1px solid var(--ctl);border-radius:3px;background:var(--bg)}
.group[hidden]{display:none}
.group__head{margin:0;font-size:13px}
.group__toggle{display:flex;align-items:center;gap:8px;width:100%;height:32px;padding:0 12px;border:0;border-bottom:1px solid var(--line);background:var(--pane);font-weight:600;text-align:left;cursor:pointer}
.group__toggle:hover{background:var(--hover)}
.group__chev{width:12px;height:12px;transition:transform .1s}
.group__toggle[aria-expanded="false"] .group__chev{transform:rotate(-90deg)}
.group__n{margin-left:auto;font-variant-numeric:tabular-nums;color:var(--muted);font-weight:400}
.rows{list-style:none;margin:0;padding:0;background:var(--bg)}
.rows[hidden]{display:none}
.row[hidden]{display:none}
.row a{display:grid;grid-template-columns:16px minmax(0,1fr) auto;gap:8px;align-items:center;height:32px;padding:0 12px 0 13px;border-bottom:1px solid var(--line-2);color:var(--ink);text-decoration:none}
.row a:hover{background:var(--pane)}
.row__title{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.row__dur{color:var(--muted)}
.row a[aria-current="true"]{background:var(--sel-bg);box-shadow:inset 3px 0 0 var(--sel);font-weight:600}
.row a:focus-visible{outline-offset:-2px}
.list__empty{padding:12px;color:var(--muted)}
.list__demo{margin:auto 0 0;padding:10px 12px;color:var(--muted);font-size:12px;border-top:1px solid var(--line)}

/* ===== BLOCK: scenario detail ===== */
.detail{overflow:auto;scroll-padding-top:12px}
.scn{padding:16px 24px 40px;max-width:1400px}
.js .scn{display:none}
.js .scn.is-active{display:block}
.scn__top{display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px}
.scn__meta{color:var(--muted)}
.actions{display:flex;gap:6px;margin-left:auto}
.btn{display:inline-flex;align-items:center;height:30px;padding:0 10px;border:1px solid var(--ctl);border-radius:var(--radius);background:var(--bg);color:var(--ink);text-decoration:none;cursor:pointer;white-space:nowrap}
.btn:hover{background:var(--pane);color:var(--ink)}
.btn-status{color:var(--pass-ink);font-size:12px}
.btn-status:empty{display:none}
.scn__title{margin:10px 0 0;font-size:20px;line-height:1.3;font-weight:700;letter-spacing:-.01em}
.scn__title span{font-weight:400;color:var(--muted)}
.scn__title:focus{outline:none}
.scn__title:focus-visible{outline:2px solid var(--sel);outline-offset:4px}

/* Tag (GOV.UK style: lighter fill, dark text, not interactive) */
.tag{display:inline-flex;align-items:center;gap:5px;padding:2px 8px 2px 6px;border-radius:var(--radius-sm);font-weight:600;font-size:13px}
.tag--failed{background:var(--fail-bg);color:var(--fail-ink)}
.tag--failed svg{color:var(--fail)}
.tag--inconclusive{background:var(--warn-bg);color:var(--warn-ink);outline:1.5px dashed var(--warn);outline-offset:-1.5px}
.tag--inconclusive svg{color:var(--warn)}
.tag--passed{background:var(--pass-bg);color:var(--pass-ink)}
.tag--passed svg{color:var(--pass)}

/* Human question (inconclusive): shown first */
.question{margin:14px 0 0;padding:14px 16px;border:1.5px dashed var(--warn);border-radius:var(--radius);background:var(--warn-bg)}
.question__label{display:flex;align-items:center;gap:6px;margin:0;font-weight:600;color:var(--warn-ink)}
.question__q{margin:4px 0 0;font-size:17px;font-weight:700;line-height:1.35}
.question p{margin:6px 0 0}
.question__opts{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 0;padding:0;list-style:none}
.question__opts li{padding:2px 10px;border:1px solid var(--warn);border-radius:var(--radius-sm);background:var(--bg)}

/* Figures */
.figures{display:flex;flex-wrap:wrap;margin:16px 0 0;padding:12px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
.fig{padding:0 28px 0 0;margin-right:28px;border-right:1px solid var(--line)}
.fig:last-child{border-right:0}
.fig__label{margin:0;color:var(--muted)}
.fig__value{margin:2px 0 0;display:flex;align-items:center;gap:6px;font-size:32px;line-height:1.1;font-weight:700;letter-spacing:-.01em;font-variant-numeric:tabular-nums}
.fig__value svg{width:22px;height:22px}
.fig--displayed .fig__value{color:var(--fail-ink);text-decoration:underline;text-decoration-thickness:3px;text-underline-offset:5px}
.fig--diff .fig__value{color:var(--fail-ink)}
.fig--where .fig__value,.fig--field .fig__value{font-size:18px;letter-spacing:0;margin-top:8px}
.fig--same .fig__value{color:inherit;text-decoration:none}
.fig--field{max-width:340px}
.fig__note{margin:2px 0 0;color:var(--muted);font-size:12px}
.passline{margin:14px 0 0;padding:12px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line);font-size:16px}
.passline b{font-size:24px;font-variant-numeric:tabular-nums}

/* Main split: table 60 / video 40 */
.split{display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:24px;align-items:start;margin-top:16px}
.h3{margin:0 0 8px;font-size:13px;font-weight:600}

/* Checkpoint table */
.scroll{max-height:60vh;overflow-y:auto}
.cps{width:100%;border-collapse:collapse}
.scroll .cps>thead>tr>th{position:sticky;top:0;z-index:1;background:var(--bg)}
.cps>thead>tr>th,.cps>tbody>tr>td{padding:0 8px;height:34px;border-bottom:1px solid var(--line-2);text-align:left;vertical-align:middle}
.cps>thead>tr>th{height:28px;font-weight:600;color:var(--muted);border-bottom:1px solid var(--line)}
.cps>thead>tr>.num,.cps>tbody>tr>.num{text-align:right}
.cps tbody tr.cp{cursor:pointer}
.cps tbody tr.cp:hover{background:var(--pane)}
.cp__n{color:var(--muted);width:28px}
.cp__res{white-space:nowrap}
.cp__res span{display:inline-flex;align-items:center;gap:5px;font-weight:600}
.cp--match .cp__res span{color:var(--pass-ink)}
.cp--mismatch{background:var(--fail-bg)}
.cps tbody tr.cp--mismatch:hover{background:var(--fail-hover)}
.cp--mismatch>td{font-weight:600}
.cp--mismatch>td:first-child{box-shadow:inset 3px 0 0 var(--fail)}
.cp--mismatch .cp__res span{color:var(--fail-ink)}
.cp--mismatch .cp__disp{color:var(--fail-ink);text-decoration:underline;text-decoration-thickness:2px;text-underline-offset:3px}
.cp--unchecked>td{color:var(--ink-2)}
.cp--unchecked .cp__res span{color:var(--muted)}
.cp--decision .cp__res span{color:var(--warn-ink)}
.cp--decision>td:first-child{box-shadow:inset 3px 0 0 var(--warn)}
.cp__why{display:block;font-size:12px;color:var(--muted)}
.cp__more>summary{cursor:pointer;list-style:none}.cp__more>summary::-webkit-details-marker{display:none}
.cp__more>summary::after{content:"code";margin-left:6px;font-size:12px;font-weight:400;color:var(--link)}
.cp__more[open]>summary::after{content:"hide code"}
.cp__code{display:block;margin-top:4px;font:12px/1.45 var(--mono);font-weight:400;color:var(--muted);overflow-wrap:anywhere}
.cp-err>summary{cursor:pointer;list-style:none;font-weight:600}.cp-err>summary::-webkit-details-marker{display:none}
.cp-err__more,.cp-err__less{margin-left:8px;font-size:12px;font-weight:400;color:var(--link)}
.cp-err__less,.cp-err[open] .cp-err__more{display:none}
.cp-err[open] .cp-err__less{display:inline}
.cp-err>.out{margin-top:8px}
.cps tr.is-playing>td{background:var(--sel-bg)}
.cps tr.is-playing>td:first-child{box-shadow:inset 3px 0 0 var(--sel)}
.seek{height:26px;padding:0 8px;border:1px solid var(--ctl);border-radius:var(--radius-sm);background:var(--bg);font-variant-numeric:tabular-nums;cursor:pointer}
.seek:hover{background:var(--pane)}
.cps>tbody>tr.cp-detail>td{padding:10px 8px 14px 16px;height:auto;background:var(--bg);border-bottom:1px solid var(--line);box-shadow:inset 3px 0 0 var(--fail)}
.cp-detail>td{cursor:default}
.diffs{list-style:none;margin:0;padding:0;display:grid;gap:3px}
.diffs li{display:flex;gap:6px;align-items:baseline}
.diffs svg{width:13px;height:13px;color:var(--fail);transform:translateY(2px)}
.formula{margin:8px 0 0;padding:6px 10px;background:var(--pane);border-radius:var(--radius-sm);font-variant-numeric:tabular-nums}
.compare{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px 18px;margin-top:10px}
.ctable{width:100%;border-collapse:collapse}
.ctable caption{text-align:left;font-weight:600;padding-bottom:4px}
.ctable th,.ctable td{padding:3px 6px;border-bottom:1px solid var(--line-2);text-align:left}
.ctable thead th{color:var(--muted);font-weight:600;border-bottom:1px solid var(--line)}
.ctable .num{text-align:right}
.ctable tbody th{font-weight:400}
.ctable tfoot th,.ctable tfoot td{font-weight:700;border-bottom:0;border-top:1.5px solid var(--ink)}
.cell--mismatch{background:var(--fail-bg);color:var(--fail-ink);font-weight:700;box-shadow:inset 0 -2px 0 var(--fail)}
.cell--mismatch::before{content:"\2260\00a0"}
.shot{margin:10px 0 0;width:220px}
.shot figcaption{color:var(--muted);font-size:12px;margin-top:3px}
.ph{display:grid;place-items:center;text-align:center;background:var(--ph);border:1px dashed var(--ctl);border-radius:var(--radius-sm);color:var(--muted);font-size:12px}
.shot .ph{aspect-ratio:16/10}

/* ===== BLOCK: video ===== */
.vid{position:sticky;top:12px}
.vid__frame{position:relative;aspect-ratio:16/9;max-height:250px;margin:0 auto;background:var(--video-bg);border-radius:var(--radius);overflow:hidden}
.vid__frame video{display:block;width:100%;height:100%;object-fit:contain;background:var(--video-bg)}
.vid--steps .vid__frame{max-height:none}
.vid__fail{margin:14px 0 0;padding-top:10px;border-top:1px solid var(--line)}
.vid__fail figcaption{display:flex;justify-content:space-between;align-items:center;gap:8px}
.vid__fail-h{display:flex;align-items:center;gap:6px;font-weight:600;color:var(--fail-ink)}
.vid__fail-step{margin:4px 0 0;overflow-wrap:anywhere}
.vid__fail-note{margin:2px 0 8px;color:var(--muted);font-size:12px}
.vid__fail img{display:block;max-width:100%;max-height:32vh;width:auto;height:auto;border:1px solid var(--line);border-radius:var(--radius-sm);box-shadow:0 1px 3px var(--shadow)}
.vid__now{margin:8px 0 0;padding:8px 10px;border-radius:var(--radius-sm);background:var(--pane);font-size:12px}
.vid__now p{margin:0 0 4px}
.vid__now-n{font-weight:600;color:var(--muted);text-transform:uppercase;font-size:11px}
.vid__now-t{font-size:14px;font-weight:600;overflow-wrap:anywhere}
.vid__now-meta,.vid__now-next{color:var(--muted);overflow-wrap:anywhere}
.vid__nav{display:flex;gap:8px;margin-top:6px}
.vid__ph{position:absolute;inset:0;display:grid;place-items:center;margin:0;color:var(--video-ink);font-size:12px;pointer-events:none}
.vid.has-src .vid__ph{display:none}
.axis{position:relative;height:28px;margin:8px 10px 0}
.axis__line{position:absolute;left:0;right:0;top:13px;height:2px;background:var(--line)}
.axis__progress{position:absolute;left:0;top:13px;height:2px;width:0;background:var(--ink-2)}
.axis__fail{position:absolute;top:2px;bottom:2px;width:2px;margin-left:-1px;background:var(--fail)}
.mark{position:absolute;top:4px;width:20px;height:20px;margin-left:-10px;padding:0;border:0;border-radius:50%;background:var(--bg);display:grid;place-items:center;cursor:pointer}
.mark svg{width:18px;height:18px}
.vid--steps .mark.c-passed{top:6px;width:4px;height:16px;margin-left:-2px;border-radius:2px;background:currentColor;opacity:.75}
.vid--steps .mark.c-passed svg{display:none}
.vid--steps .mark.c-passed:hover,.vid--steps .mark.c-passed:focus-visible{opacity:1;transform:scaleX(1.6)}
.vid--steps .mark.c-failed{z-index:1}
.axis__times{display:flex;justify-content:space-between;margin:0 10px;color:var(--muted);font-size:12px;font-variant-numeric:tabular-nums}
.chapters{list-style:none;margin:8px 0 0;padding:0;border-top:1px solid var(--line);max-height:40vh;overflow-y:auto}
.chapters button{display:grid;grid-template-columns:16px minmax(0,1fr) auto;gap:8px;align-items:center;width:100%;min-height:30px;padding:4px 8px;border:0;border-bottom:1px solid var(--line-2);background:none;text-align:left;cursor:pointer}
.chapters button:hover{background:var(--pane)}
.chapters .t{font-variant-numeric:tabular-nums;color:var(--muted)}
.chapters .is-mismatch{font-weight:600;color:var(--fail-ink)}
.chapters button.is-playing{background:var(--sel-bg);box-shadow:inset 3px 0 0 var(--sel)}
.vid__links{list-style:none;margin:10px 0 0;padding:0;display:grid;gap:3px;font-size:12px}
.thumbs{display:flex;gap:6px;margin:6px 0 0;padding:0;list-style:none}
.thumbs .ph{width:84px;aspect-ratio:16/10}

/* Lower sections */
.sec{margin-top:24px;padding-top:14px;border-top:1px solid var(--line)}
.cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:24px}
.diag__label{display:inline-flex;align-items:center;gap:5px;margin:0 0 8px}
.diag p{margin:0 0 6px;font-size:14px;line-height:1.55;max-width:75ch}
.kv{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:3px 14px;margin:0}
.kv dt{color:var(--muted)}
.kv dd{margin:0;word-break:break-all}
.request{margin:0;padding-left:12px;border-left:3px solid var(--ink);font-size:14px;line-height:1.55;max-width:65ch}
.sub{margin:12px 0 4px;font-weight:600}
.steps,.assumptions{margin:0;padding-left:20px}
.ran{list-style:none;margin:0;padding:0;max-height:50vh;overflow-y:auto}
.ran li{display:grid;grid-template-columns:16px minmax(0,1fr) auto;gap:8px;align-items:center;min-height:30px;padding:3px 0;border-bottom:1px solid var(--line-2)}
.prices{width:100%;border-collapse:collapse}
.prices th,.prices td{padding:4px 6px;border-bottom:1px solid var(--line-2);text-align:left}
.prices thead th{color:var(--muted);font-weight:600;border-bottom:1px solid var(--line)}
.prices .num{text-align:right}
.prices td.mono{font-size:11.5px;word-break:break-all}
details.more{margin-top:10px}
details.more summary{cursor:pointer;font-weight:600}
pre.out{margin:6px 0 0;padding:10px 12px;background:var(--pane);border-radius:var(--radius-sm);font:12px/1.5 var(--mono);white-space:pre-wrap;word-break:break-word}


/* ===== Flaky (passed on retry): shape + word, not colour alone ===== */
.c-flaky{color:var(--flaky)}
.strip__status--flaky{color:var(--flaky-ink)}
.tag--flaky{background:var(--flaky-bg);color:var(--flaky-ink)}
.tag--flaky svg{color:var(--flaky)}
.attempts{border-collapse:collapse;margin:12px 0 0;min-width:420px}
.attempts th,.attempts td{padding:4px 12px 4px 0;border-bottom:1px solid var(--line-2);text-align:left}
.attempts thead th{color:var(--muted);font-weight:600;border-bottom:1px solid var(--line)}
.attempts .num{text-align:right}
.attempts td span{display:inline-flex;align-items:center;gap:5px;font-weight:600}
.flakyline{margin:14px 0 0;padding:12px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
.flakyline p{margin:0;font-size:15px}
.flakyline b{font-variant-numeric:tabular-nums}

/* ===== BLOCK: fix prompt ===== */
.btn--primary{background:var(--sel);border-color:var(--sel);color:var(--on-sel)}
.btn--primary:hover{background:var(--sel-hover);color:var(--on-sel)}
.fix{margin-top:24px;padding:16px;border:1px solid var(--line);border-radius:var(--radius);background:var(--pane)}
.fix__head{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px}
.fix__head .h3{margin:0;font-size:15px}
.fix__lead{margin:4px 0 0;color:var(--ink-2);max-width:80ch}
.fix__modes{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0 0;padding:0;border:0}
.fix__modes legend{padding:0;margin-bottom:6px;font-weight:600}
.mode{position:relative;display:flex;gap:8px;align-items:flex-start;padding:8px 12px 8px 10px;border:1px solid var(--ctl);border-radius:var(--radius);background:var(--bg);cursor:pointer;max-width:340px}
.mode input{margin:2px 0 0;accent-color:var(--sel)}
.mode b{display:block}
.mode span{display:block;color:var(--muted);font-size:12px}
.mode:has(input:checked){border:2px solid var(--sel);padding:7px 11px 7px 9px;background:var(--sel-bg)}
.mode:has(input:focus-visible){outline:2px solid var(--sel);outline-offset:2px}
.fix__prompt{display:block;width:100%;min-height:280px;margin:12px 0 0;padding:12px;border:1px solid var(--ctl);border-radius:var(--radius);background:var(--bg);color:var(--ink);font:12px/1.55 var(--mono);resize:vertical}
.fix__bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin-top:10px}
.fix__meta{color:var(--muted);font-size:12px;margin-left:auto}
@media print{.fix{display:none}}

/* ===== BLOCK: test code (evidence) ===== */
.code-sec{padding-top:10px}
.code__sum{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px;padding:4px 0;cursor:pointer;list-style:none}
.code__sum::-webkit-details-marker{display:none}
.code__sum::before{content:"";width:0;height:0;border:5px solid transparent;border-left:6px solid var(--ink-2);transform:translateY(1px);transition:transform .1s}
.code[open]>.code__sum::before{transform:translate(-2px,3px) rotate(90deg)}
.code__title{margin:0;font-size:13px}
.code__path{color:var(--ink-2)}
.code__facts{color:var(--muted)}
.code__claim{display:flex;gap:8px;align-items:flex-start;margin:8px 0 0;max-width:90ch;color:var(--ink-2)}
.code__claim svg{margin-top:1px;color:var(--ink-2)}
.code__bar{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;margin:10px 0 0}
.code__run{color:var(--muted);font-size:12px;min-width:0;overflow-wrap:anywhere}
.code__run code{color:var(--ink)}
.code__lines{list-style:none;margin:10px 0 0;padding:6px 0;border:1px solid var(--line);border-radius:var(--radius);background:var(--code-bg);font:12px/20px var(--mono);counter-reset:none}
.ln{display:grid;grid-template-columns:4.5ch 22px minmax(0,1fr) minmax(0,auto);column-gap:6px;align-items:start;padding:0 10px 0 0;scroll-margin:40px}
.ln::before{content:attr(data-n);text-align:right;color:var(--muted);user-select:none;-webkit-user-select:none}
.ln__mark{display:flex;align-items:center;height:20px;user-select:none;-webkit-user-select:none}
.ln__mark svg{width:14px;height:14px}
.ln__code{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere;padding-left:calc((var(--i,0) + 4) * 1ch);text-indent:calc((var(--i,0) + 4) * -1ch);color:var(--ink)}
.ln__note{justify-self:end;max-width:52ch;padding:0 0 0 12px;color:var(--ink-2);font:12px/20px var(--sans);text-align:right;text-decoration:none;user-select:none;-webkit-user-select:none}
.ln__note:hover{text-decoration:underline}
.ln--start::before{font-weight:700;color:var(--ink)}
.ln--meta .ln__code,.ln--meta::before{color:var(--muted)}
.ln--meta .tk-str{color:var(--muted)}
.tk-kw{color:var(--muted)}
.tk-act{font-weight:700}
.tk-com{color:var(--muted);font-style:italic}
.ln--passed .ln__note{color:var(--pass-ink)}
.ln--failed{background:var(--fail-bg);box-shadow:inset 3px 0 0 var(--fail)}
.ln--failed .ln__code{font-weight:600}
.ln--failed .ln__note{color:var(--fail-ink)}
.ln--failed::before{color:var(--fail-ink);font-weight:700}
.ln--unchecked{box-shadow:inset 3px 0 0 transparent;background:repeating-linear-gradient(135deg,transparent 0 6px,var(--hatch) 6px 8px)}
.ln--unchecked .ln__note{color:var(--muted)}
.ln--decision{background:var(--warn-bg);outline:1.5px dashed var(--warn);outline-offset:-1.5px}
.ln--decision .ln__note{color:var(--warn-ink)}
.ln.is-selected{outline:2px solid var(--sel);outline-offset:-2px}
.ln.is-selected:not(.ln--failed):not(.ln--decision){background:var(--sel-bg)}
.ln:focus:not(.is-selected){outline:none}
.ln:focus-visible{outline:2px solid var(--sel);outline-offset:-2px}
.ln:target,.cps tr.cp:target{outline:2px solid var(--sel);outline-offset:-2px}
.ln-printnote{display:none}
.code__legend{display:flex;flex-wrap:wrap;gap:4px 14px;margin:8px 0 0;color:var(--muted);font-size:12px}
.code__legend span{display:inline-flex;align-items:center;gap:4px}
.code__legend svg{width:13px;height:13px}
.cp__line{margin-left:6px;font-size:12px;font-weight:400;color:var(--link);white-space:nowrap}
.cps tr.is-selected{outline:2px solid var(--sel);outline-offset:-2px}
.cps tr.cp--match.is-selected>td{background:var(--sel-bg)}
@media screen and (max-width:760px){
  .ln{grid-template-columns:4ch 18px minmax(0,1fr);row-gap:0}
  .ln__note{grid-column:3;justify-self:start;max-width:none;text-align:left;padding:0 0 4px}
}
@media print{
  .code__bar,.code__legend,.cp__line{display:none}
  .code__lines{font-size:8pt;line-height:13pt;padding:2px 0}
  .ln{grid-template-columns:4ch 14px minmax(0,1fr) auto}
  .ln__mark svg{width:10px;height:10px}
  .ln__note{font-size:8pt;line-height:13pt}
  .ln--meta{display:none}
  .ln-printnote{display:block;padding:0 0 0 calc(4ch + 26px);color:var(--muted);font:italic 8pt/13pt var(--sans)}
  .code__claim{margin-top:4px}
  .code-sec{break-inside:auto}
  .is-selected{outline:none !important}
}

/* ===== BLOCK: tabs card (test code, fix prompt) ===== */
.tabs{margin-top:24px;border:1px solid var(--line);border-radius:var(--radius);background:var(--bg)}
.tabs__bar{display:flex;flex-wrap:wrap;align-items:stretch;padding:0 8px;border-bottom:1px solid var(--line);background:var(--pane);border-radius:var(--radius) var(--radius) 0 0}
.tab{display:flex;flex-direction:column;align-items:flex-start;padding:9px 14px 7px;margin-bottom:-1px;border:0;border-bottom:3px solid transparent;background:none;font-weight:600;text-align:left;cursor:pointer}
.tab:hover{background:var(--hover)}
.tab[aria-selected="true"]{background:var(--bg);border-bottom-color:var(--ink);box-shadow:1px 0 0 var(--line),-1px 0 0 var(--line)}
.tab:focus-visible{outline-offset:-3px}
.tab__meta{font-weight:400;font-size:12px;color:var(--muted)}
.tabs__path{margin-left:auto;align-self:center;padding:6px 6px;color:var(--muted);overflow-wrap:anywhere}
.tabs__panel{padding:14px 16px 16px}
.tabs__ph{margin:0 0 6px}
.js .tabs__ph{display:none}
html:not(.js) .tabs__bar{display:none}
html:not(.js) .tabs__panel+.tabs__panel{border-top:1px solid var(--line)}
.js .tabs__panel:not(.is-active){display:none}
.tabs .fix{margin:0;border:0;border-radius:0 0 var(--radius) var(--radius);background:var(--bg)}
.js .tabs .fix .fix__head{display:none}
.tabs .code__claim{margin-top:0}
.code__more>summary{cursor:pointer;font-weight:600;padding:2px 0}
.code__more[open]>summary{margin-bottom:8px}
@media screen and (max-width:560px){.tabs__path{display:none}.tab{flex:1 1 50%}}
@media print{
  .tabs{border:0}
  .tabs__bar{display:none}
  .js .tabs__panel.code{display:block;padding:0}
  .js .tabs__ph{display:block;margin-top:10px}
}

@media screen and (min-width:861px){html,body{overflow:hidden}}
/* ===== Responsive ===== */
@media screen and (max-width:1100px){
  .split{grid-template-columns:minmax(0,1fr)}
  .vid{position:static;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:0 20px;max-width:900px}
  .vid__frame{grid-row:span 6;align-self:start;width:100%;max-height:none}
}
@media screen and (max-width:860px){
  .strip{height:auto;min-height:var(--strip);flex-wrap:wrap;padding:8px 12px;gap:8px 12px}
  .strip__meta{margin-left:0;flex-wrap:wrap;white-space:normal;width:100%}
  .strip__brand{width:100%;max-width:none;padding-right:0;border-right:0}
  .app{display:block;height:auto}
  .list{max-height:45vh;border-right:0;border-bottom:1px solid var(--line)}
  .detail{overflow:visible}
  .scn{padding:14px 12px 32px}
  .vid{display:block;max-width:560px}
  .cols,.compare{grid-template-columns:minmax(0,1fr)}
  .actions{margin-left:0}
}
@media screen and (max-width:560px){
  .counts{flex-wrap:wrap}
  .fig{border-right:0;margin-right:0;padding-right:20px;flex:1 1 40%}
  .fig__value{font-size:26px}
  .cps>thead{display:none}
  .cps,.cps>tbody{display:block}
  .cps tr.cp{display:grid;grid-template-columns:24px minmax(0,1fr) minmax(0,1fr) auto;grid-template-areas:"n act act act" ". ex dp dp" ". df res seek";column-gap:8px;row-gap:2px;padding:6px 0;border-bottom:1px solid var(--line-2)}
  .cps tr.cp td{height:auto;border:0;padding:2px 6px}
  .cps tr.cp td:nth-child(1){grid-area:n}.cps tr.cp td:nth-child(2){grid-area:act}.cps tr.cp td:nth-child(3){grid-area:ex;text-align:left}.cps tr.cp td:nth-child(4){grid-area:dp;text-align:left}.cps tr.cp td:nth-child(5){grid-area:df;text-align:left}.cps tr.cp td:nth-child(6){grid-area:res}.cps tr.cp td:nth-child(7){grid-area:seek}
  .cps tr.cp td[data-label]:not(:empty)::before{content:attr(data-label) " ";color:var(--muted);font-weight:400}
  .cps>tbody>tr.cp-detail{display:block}.cps>tbody>tr.cp-detail>td{display:block}
}
@media (prefers-reduced-motion:reduce){.group__chev{transition:none}}

/* ===== Print: selected scenario ===== */
@media print{
  @page{size:A4;margin:12mm}
  html,body{height:auto}
  body{font-size:9.5pt}
  .strip{height:auto;padding:0 0 6px;border-bottom:1px solid #999}
  .counts,.list,.vid,.actions,.no-print{display:none !important}
  .strip__meta{margin-left:0;flex-wrap:wrap;white-space:normal;overflow:visible}
  .strip{flex-wrap:wrap}
  .app{display:block;height:auto}
  .detail{overflow:visible}
  .scn{padding:8px 0 0;max-width:none}
  .split{display:block}
  .fig__value{font-size:20pt}
  .cps>thead>tr>th:last-child,.cps>tbody>tr.cp>td:last-child{display:none}
  .cps>thead>tr>th,.cps>tbody>tr>td{height:24px}
  .cps>tbody>tr.cp-detail>td{padding:6px 8px 8px 12px}
  .sec{margin-top:12px;padding-top:8px}
  .cps tr,.compare,.question,.figures,.kv,.prices,.ran li{break-inside:avoid}
  a{color:#000}
}
`.slice(1, -1);

// Runs in <head> so a dark page never flashes light; ?theme=dark|light in the URL wins, then the last choice, then the system.
const MODE_SCRIPT = String.raw`
(function(){
  var root=document.documentElement, key='scenario-test-mode', stored=null;
  try{stored=localStorage.getItem(key)}catch(e){}
  var asked=new URLSearchParams(location.search).get('theme');
  var mode=asked==='dark'||asked==='light'?asked:stored||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');
  function sync(){var b=document.querySelector('.mode-toggle');if(b)b.setAttribute('aria-pressed',String(root.classList.contains('dark')))}
  root.classList.toggle('dark',mode==='dark');
  document.addEventListener('DOMContentLoaded',sync);
  document.addEventListener('click',function(e){
    if(!e.target.closest||!e.target.closest('.mode-toggle'))return;
    var dark=root.classList.toggle('dark');
    try{localStorage.setItem(key,dark?'dark':'light')}catch(err){}
    sync();
  });
})();
`.slice(1, -1);

const SPRITE = String.raw`
<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false">
  <symbol id="i-failed" viewBox="0 0 20 20"><circle cx="10" cy="10" r="8.5" fill="currentColor"/><path d="M6.9 6.9l6.2 6.2M13.1 6.9l-6.2 6.2" style="stroke:var(--on-mark)" stroke-width="2.2" stroke-linecap="round"/></symbol>
  <symbol id="i-inconclusive" viewBox="0 0 20 20"><path d="M10 1.4l8.6 8.6-8.6 8.6L1.4 10z" style="fill:var(--bg)" stroke="currentColor" stroke-width="1.8" stroke-dasharray="3 1.6" stroke-linejoin="round"/><path d="M8.2 7.7a1.9 1.9 0 1 1 2.5 1.8c-.5.2-.7.6-.7 1.1v.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="10" cy="13.4" r="1.1" fill="currentColor"/></symbol>
  <symbol id="i-passed" viewBox="0 0 20 20"><circle cx="10" cy="10" r="8.5" fill="currentColor"/><path d="M6 10.3l2.7 2.7 5.3-5.6" fill="none" style="stroke:var(--on-mark)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></symbol>
  <symbol id="i-flaky" viewBox="0 0 20 20"><rect x="1.5" y="1.5" width="17" height="17" rx="3.5" fill="currentColor"/><path d="M14 8.2A4.3 4.3 0 0 0 6.2 7.6M6 11.8a4.3 4.3 0 0 0 7.8.6" fill="none" style="stroke:var(--on-mark)" stroke-width="1.7" stroke-linecap="round"/><path d="M5.6 5.2v2.8h2.8M14.4 14.8V12h-2.8" fill="none" style="stroke:var(--on-mark)" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></symbol>
  <symbol id="i-skip" viewBox="0 0 20 20"><circle cx="10" cy="10" r="8" style="fill:var(--bg)" stroke="currentColor" stroke-width="1.8" stroke-dasharray="3 2.3"/><path d="M6.5 10h7" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></symbol>
  <symbol id="i-sun" viewBox="0 0 20 20"><circle cx="10" cy="10" r="3.6" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M10 1.8v2M10 16.2v2M1.8 10h2M16.2 10h2M4.2 4.2l1.4 1.4M14.4 14.4l1.4 1.4M4.2 15.8l1.4-1.4M14.4 5.6l1.4-1.4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></symbol>
  <symbol id="i-moon" viewBox="0 0 20 20"><path d="M16.5 12.4A7 7 0 0 1 7.6 3.5a7 7 0 1 0 8.9 8.9z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></symbol>
  <symbol id="i-chev" viewBox="0 0 12 12"><path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></symbol>
  <symbol id="i-neq" viewBox="0 0 20 20"><path d="M4 7.5h12M4 12.5h12M13 3.5L7 16.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></symbol>
  <symbol id="i-noexp" viewBox="0 0 20 20"><circle cx="10" cy="10" r="8.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M12.4 7.4c-.4-.9-1.3-1.4-2.4-1.4-1.4 0-2.4.8-2.4 1.9 0 2.6 5 1.4 5 4.2 0 1.1-1.1 1.9-2.6 1.9-1.2 0-2.2-.6-2.6-1.5M10 4.6v1.4M10 14v1.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M4.2 15.8L15.8 4.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></symbol>
</svg>
`.slice(1, -1);

const APP_SCRIPT = String.raw`
(function(){
  var $=function(s,r){return (r||document).querySelector(s)}, $$=function(s,r){return [].slice.call((r||document).querySelectorAll(s))};
  var q=$('#q'), filter='all', detail=$('#detail');
  function rows(){return $$('.row')}
  function visibleRows(){return rows().filter(function(r){return !r.hidden&&!r.parentNode.hidden&&!r.closest('.group').hidden})}
  function setOpen(g,open){var b=$('.group__toggle',g);b.setAttribute('aria-expanded',String(open));$('.rows',g).hidden=!open}
  function counts(){
    ['failed','inconclusive','flaky','passed'].forEach(function(o){var n=$$('.row[data-outcome="'+o+'"]').length;$('[data-count="'+o+'"]').textContent=n;$('.group[data-group="'+o+'"] [data-gcount]').textContent=n});
  }
  function apply(){
    var term=q.value.trim().toLowerCase(),n=0;
    $$('.group').forEach(function(g){
      var k=0;$$('.row',g).forEach(function(r){var ok=(filter==='all'||r.dataset.outcome===filter)&&(!term||($('a',r).title+' '+(r.dataset.file||'')).toLowerCase().indexOf(term)>-1);r.hidden=!ok;if(ok)k++});
      g.hidden=k===0;n+=k;
      if(term&&k)setOpen(g,true);
    });
    $('#empty').hidden=n>0;
  }
  function loadVideo(art){
    $$('.vid video').forEach(function(v){if(v.closest('.scn')!==art&&v.getAttribute('src')){v.pause();v.removeAttribute('src');v.load()}});
    var v=art&&$('.vid video',art);if(v&&v.dataset.src&&!v.getAttribute('src')){v.src=v.dataset.src;v.closest('.vid').classList.add('has-src')}
  }
  function select(id,focusDetail){
    var el=document.getElementById(id),art=el&&(el.classList.contains('scn')?el:el.closest('.scn'));if(!art)return;
    var target=el!==art?el:null;id=art.id;
    $$('.scn.is-active').forEach(function(a){a.classList.remove('is-active')});art.classList.add('is-active');
    rows().forEach(function(r){var a=$('a',r),on=a.hash==='#'+id;a.setAttribute('aria-current',String(on));if(on){var g=r.closest('.group');if(r.parentNode.hidden)setOpen(g,true);a.scrollIntoView({block:'nearest'})}});
    if(location.hash!=='#'+(target?target.id:id))history.replaceState(null,'','#'+(target?target.id:id));
    loadVideo(art);fillPrompt(art);detail.scrollTop=0;
    var timed=$$('tr.cp[data-t]',art);if(timed.length)nowPanel(art,timed,timed[0]);
    if(target)setTimeout(function(){reveal(art,target,true)},0);
    if(focusDetail)$('.scn__title',art).focus();
    if(innerWidth>860)requestAnimationFrame(function(){scrollTo(0,0)});
  }
  function current(){var a=$('.row a[aria-current="true"]');return a&&a.closest('.row')}
  function move(d){var v=visibleRows(),i=v.indexOf(current());var nx=v[Math.max(0,Math.min(v.length-1,i+d))]||v[0];if(nx){select($('a',nx).hash.slice(1));$('a',nx).focus()}}
  function nextFailed(){var f=$$('.row[data-outcome="failed"]').filter(function(r){return !r.hidden});if(!f.length)return;var i=f.indexOf(current());var nx=f[(i+1)%f.length];select($('a',nx).hash.slice(1));$('a',nx).focus()}
  function keepInBox(el){var b=el.closest('.scroll,.chapters');if(!b)return;var r=el.getBoundingClientRect(),q=b.getBoundingClientRect();if(r.top<q.top||r.bottom>q.bottom)b.scrollTop+=r.top-q.top-q.height/3}
  function mmss(s){s=Math.max(0,Math.round(s));return Math.floor(s/60)+':'+String(s%60).padStart(2,'0')}
  function stepText(tr){var c=tr.cells[1],s=$('.cp__say',c);return (s||c.firstChild).textContent}
  function stepName(tr){return 'step '+tr.cells[0].textContent+', '+stepText(tr)}
  function nowPanel(art,rows,tr){
    var p=$('.vid__now',art);if(!p||!tr)return;var nx=rows[rows.indexOf(tr)+1];
    $('.vid__now-t',p).textContent='Step '+tr.cells[0].textContent+' of '+p.dataset.total+': '+stepText(tr);
    $('.vid__now-time',p).textContent=mmss(+tr.dataset.t);
    $('.vid__now-res',p).textContent=tr.classList.contains('cp--mismatch')?'Failed':'Passed';
    $('.vid__now-next',p).textContent=nx?'Next: '+stepName(nx):'Last step in the video';
  }
  function step(art,d){
    var rows=$$('tr.cp[data-t]',art),cur=art._pick||$('tr.cp.is-playing',art)||rows[0],nx=rows[rows.indexOf(cur)+d];
    if(!nx)return;art._pick=nx;seek(art,+nx.dataset.t);
  }
  function highlight(art,t){
    var rows=$$('tr.cp[data-t]',art),best=null;rows.forEach(function(tr){tr.classList.remove('is-playing');if(+tr.dataset.t<=t+.05)best=tr});
    if(art._pick&&best&&+art._pick.dataset.t===+best.dataset.t)best=art._pick;
    if(best){best.classList.add('is-playing');keepInBox(best)}
    nowPanel(art,rows,best);
    $$('.chapters button',art).forEach(function(b){var on=!!best&&+b.dataset.seek===+best.dataset.t;b.classList.toggle('is-playing',on);if(on)keepInBox(b)});
    var vid=$('.vid',art),dur=+vid.dataset.duration||1;$('.axis__progress',vid).style.width=Math.min(100,t/dur*100)+'%';
  }
  function seek(art,t){
    var v=$('.vid video',art);highlight(art,t);if(!v||!v.getAttribute('src'))return;
    v.pause();
    if(v.readyState>0){v.currentTime=t;return}
    v.addEventListener('loadedmetadata',function(){v.currentTime=t},{once:true});v.preload='auto';v.load();
  }
  /* ---------- code lines <-> checkpoint rows ---------- */
  function pair(art,el){
    if(el.matches('tr.cp'))return [el, el.dataset.line?document.getElementById(art.id+'-L'+el.dataset.line):null];
    var n=el.dataset.cp;return [n?document.getElementById(art.id+'-cp'+n):null, el];
  }
  function mark(art,el){
    $$('.is-selected',art).forEach(function(x){x.classList.remove('is-selected')});
    pair(art,el).forEach(function(x){if(x)x.classList.add('is-selected')});
  }
  function scrollToEl(el){
    if(innerWidth>860){detail.scrollTop+=el.getBoundingClientRect().top-detail.getBoundingClientRect().top-Math.max(40,(detail.clientHeight-el.offsetHeight)/3)}
    else el.scrollIntoView({block:'center'});
  }
  function activate(tab,focus){
    var bar=tab.closest('[role=tablist]');
    $$('[role=tab]',bar).forEach(function(t){var on=t===tab;t.setAttribute('aria-selected',String(on));t.tabIndex=on?0:-1;var p=document.getElementById(t.getAttribute('aria-controls'));if(p)p.classList.toggle('is-active',on)});
    if(focus)tab.focus();
  }
  function showPanel(p){var t=p&&document.getElementById(p.getAttribute('aria-labelledby'));if(t&&t.getAttribute('role')==='tab')activate(t)}
  function reveal(art,el,focus){
    showPanel(el.closest('[role=tabpanel]'));
    var d=el.closest('details');if(d&&!d.open)d.open=true;
    mark(art,el);scrollToEl(el);if(focus)el.focus({preventScroll:true});
  }

  /* events */
  document.addEventListener('click',function(e){
    var a=e.target.closest('.row a');if(a){e.preventDefault();select(a.hash.slice(1),e.detail===0);return}
    var f=e.target.closest('.count');if(f){filter=(f.getAttribute('aria-pressed')==='true')?'all':f.dataset.filter;$$('.count').forEach(function(x){x.setAttribute('aria-pressed',String(x.dataset.filter===filter))});if(filter!=='all')setOpen($('.group[data-group="'+filter+'"]'),true);apply();return}
    var g=e.target.closest('.group__toggle');if(g){setOpen(g.closest('.group'),g.getAttribute('aria-expanded')!=='true');return}
    var nv=e.target.closest('[data-nav]');if(nv){step(nv.closest('.scn'),nv.dataset.nav==='next'?1:-1);return}
    var s=e.target.closest('[data-seek]');if(s){var sa=s.closest('.scn');sa._pick=s.closest('tr.cp');seek(sa,+s.dataset.seek);return}
    var ln=e.target.closest('a.cp__line,a.ln__note,a[href^="#t"][href*="-L"]');
    if(ln){var tg=document.getElementById(ln.hash.slice(1));if(tg){e.preventDefault();var art2=tg.closest('.scn');history.replaceState(null,'',ln.hash);reveal(art2,tg,true);if(tg.matches('tr.cp[data-t]'))seek(art2,+tg.dataset.t)}return}
    var tr=e.target.closest('tr.cp');if(tr){var ar=tr.closest('.scn');mark(ar,tr);if(tr.dataset.t)seek(ar,+tr.dataset.t);return}
    var li=e.target.closest('li.ln[data-cp]');if(li){mark(li.closest('.scn'),li);return}
    var ct=e.target.closest('[data-copytest],[data-copytext]');if(ct){
      var txt2=ct.hasAttribute('data-copytext')?ct.dataset.copytext:$$('.ln__code',ct.closest('.code')).map(function(c){return c.textContent}).join('\n')+'\n',st2=$('.btn-status',ct.closest('.code__bar'));
      var ok=function(){st2.textContent='Copied';setTimeout(function(){st2.textContent=''},1800)};
      var fb2=function(){var ta=document.createElement('textarea');ta.value=txt2;document.body.appendChild(ta);ta.select();try{document.execCommand('copy');ok()}catch(_){st2.textContent='Copy failed'}ta.remove()};
      if(navigator.clipboard&&window.isSecureContext)navigator.clipboard.writeText(txt2).then(ok,fb2);else fb2();return}
    var c=e.target.closest('[data-copy],[data-copylink]');if(c){
      var txt=c.hasAttribute('data-copylink')?location.href:document.getElementById(c.dataset.copy).textContent,st=$('.btn-status',c.closest('.actions'));
      var done=function(){st.textContent='Copied';setTimeout(function(){st.textContent=''},1800)};
      var fb=function(){var ta=document.createElement('textarea');ta.value=txt;document.body.appendChild(ta);ta.select();try{document.execCommand('copy');done()}catch(_){st.textContent='Copy failed'}ta.remove()};
      if(navigator.clipboard&&window.isSecureContext)navigator.clipboard.writeText(txt).then(done,fb);else fb();
    }
  });
  document.addEventListener('timeupdate',function(e){var art=e.target.closest&&e.target.closest('.scn');if(art)highlight(art,e.target.currentTime)},true);
  q.addEventListener('input',apply);
  document.addEventListener('keydown',function(e){
    if(e.target.matches('[role=tab]')&&/^(ArrowLeft|ArrowRight|Home|End)$/.test(e.key)){var ts=$$('[role=tab]',e.target.closest('[role=tablist]')),k=ts.indexOf(e.target);k=e.key==='Home'?0:e.key==='End'?ts.length-1:(k+(e.key==='ArrowRight'?1:-1)+ts.length)%ts.length;e.preventDefault();activate(ts[k],true);return}
    if(e.target.matches('input,textarea,select,video')||e.altKey||e.ctrlKey||e.metaKey)return;
    var inList=e.target.closest&&e.target.closest('.list');
    if(e.key==='j'||(inList&&e.key==='ArrowDown')){e.preventDefault();move(1)}
    else if(e.key==='k'||(inList&&e.key==='ArrowUp')){e.preventDefault();move(-1)}
    else if(e.key==='n'){e.preventDefault();nextFailed()}
    else if(e.key==='Enter'&&e.target.matches('li.ln[data-cp]')){e.preventDefault();var a3=e.target.closest('.scn'),row=document.getElementById(a3.id+'-cp'+e.target.dataset.cp);if(row){reveal(a3,row,false);if($('.seek',row))$('.seek',row).focus()}}
  });
  addEventListener('hashchange',function(){select(location.hash.slice(1))});
  addEventListener('load',function(){if(innerWidth>860)setTimeout(function(){scrollTo(0,0)},0)});


  /* ---------- Fix prompt: built from the scenario's JSON (script.scn-data) ---------- */
  function $m(x){return '$'+(+x).toFixed(2)}
  function vt(t){return t==null?'':' (video '+t+')'}
  function specPath(s){return s.replace(/:\d+$/,'')}
  function cpLine(c){
    if(c.result==='match')return c.n+'. '+c.action+': expected '+$m(c.expected)+', displayed '+$m(c.displayed)+', match'+vt(c.t);
    if(c.result==='mismatch'&&c.fields)return c.n+'. '+c.action+': expected '+$m(c.expected)+', displayed '+$m(c.displayed)+', the totals match, MISMATCH'+(c.fields.length?' in: '+c.fields.join('; '):'')+vt(c.t);
    if(c.result==='mismatch')return c.n+'. '+c.action+': expected '+$m(c.expected)+', displayed '+$m(c.displayed)+', MISMATCH, off by '+$m(Math.abs(c.expected-c.displayed))+vt(c.t);
    return c.n+'. '+c.action+': not checked'+(c.note?' ('+c.note+')':'');
  }
  function buildStepPrompt(d,mode){
    var f=d.failing||{}, sp=specPath(d.spec), r=d.requirement, L=[];
    var titles={'identify':'Find the root cause of a failing end-to-end test. Do not edit any file.','fix-app':'Fix the app bug behind a failing end-to-end test.'};
    L.push('# Task: '+titles[mode],'');
    L.push('## The test','Test: '+d.title,'Spec: '+d.spec,'Outcome: failed, '+d.duration);
    if(r)L.push('Requirement '+r.id+(r.reference?' ('+r.reference+')':'')+': '+r.text);
    L.push('','## What happened');
    d.steps.forEach(function(s){L.push(s.n+'. '+s.title+': '+s.result+(s.line?' (line '+s.line+')':'')+vt(s.t))});
    if(d.expected!=null)L.push('','Expected: '+d.expected);
    if(d.received!=null)L.push('Received: '+d.received);
    if(d.error)L.push('','Error:',d.error);
    L.push('','## Environment and evidence','App: '+d.env.url);
    var ft=d.steps.filter(function(s){return s.n===f.n})[0]||{};
    L.push('Video: '+d.video+(ft.t?' (the failing step starts at '+ft.t+')':''),'Trace: '+d.trace,'');
    L.push('## Steps');
    L.push('1. Reproduce: npx playwright test '+sp+' --retries=0 --trace on. Confirm that step '+f.n+' ("'+f.title+'") fails the same way.');
    L.push('2. Rule out a test bug first. Read the spec up to line '+(f.line||'?')+': does it do what the requirement describes, and does it wait for the app before checking? Compare with the trace and the video.');
    L.push('3. If the test is right, follow the user action before step '+f.n+' through the app: UI event handler, state or service, API request and response. Find the first place where the value diverges from the expected one'+(d.expected!=null?' ('+d.expected+')':'')+'.');
    if(mode==='identify'){
      L.push('4. Report: classification (app bug, test bug or environment), the file and line where it goes wrong, the evidence (code excerpt, trace step, network call) and the smallest fix you would make. Do not change code.');
    }else{
      L.push('4. If it turns out to be a test bug or an environment problem, stop and report instead of patching around it.');
      L.push('5. Make the smallest change in the app so that step '+f.n+' passes.');
      L.push('6. Do not edit the spec or its expected values to make it pass. No retries, no sleeps, no longer timeouts.');
      L.push('7. Add or update a unit test next to the fixed code that fails before your change and passes after it.');
      L.push('8. Run the spec again, then the suite it belongs to.');
      L.push('9. Report: root cause (file and line), the diff, and the test results.');
    }
    return L.join('\n');
  }
  function buildPrompt(d,mode){
    if(d.kind==='steps')return buildStepPrompt(d,mode);
    var bad=d.checkpoints.filter(function(c){return c.result==='mismatch'})[0]||{}, prev=d.checkpoints[bad.n-2], flaky=d.outcome==='flaky', sp=specPath(d.spec), L=[];
    var titles={'identify':'Find the root cause of a failing end-to-end cart test. Do not edit any file.','fix-app':'Fix the app bug behind a failing end-to-end cart test.','identify-flaky':'Find out why an end-to-end cart test is flaky. Do not edit any file.','fix-test':'Stabilise a flaky end-to-end cart test without weakening it.'};
    L.push('# Task: '+titles[mode],'');
    L.push('## The test','Scenario: '+d.title,'Spec: '+d.spec,'Outcome: '+(flaky?'flaky (failed, then passed on retry)':'failed')+', '+d.duration);
    if(d.request)L.push('Tester\'s request: "'+d.request+'"');
    if(d.steps&&d.steps.length)L.push('Interpreted steps: '+d.steps.map(function(s,i){return (i+1)+'. '+s}).join('; '));
    if(d.assumptions&&d.assumptions.length){L.push('Assumptions:');d.assumptions.forEach(function(a){L.push('- '+a)})}
    L.push('','## What happened'+(flaky?' in the failing attempt':''),'After every shopper action the test compares two cart totals. Expected is computed independently from the product API; displayed is what the browser shows.');
    d.checkpoints.forEach(function(c){L.push(cpLine(c))});
    if(d.diffs&&d.diffs.length){L.push('','Differences at checkpoint '+bad.n+':');d.diffs.forEach(function(x){L.push('- '+x)})}
    if(d.formula)L.push('Expected total: '+d.formula);
    if(d.prices&&d.prices.length)L.push('Unit prices from the API: '+d.prices.map(function(p){return p.product+(p.id?' ('+p.id+')':'')+' '+$m(p.price)}).join('; '));
    if(d.attempts){L.push('','Attempts:');d.attempts.forEach(function(a){L.push('- Attempt '+a.n+': '+a.result+(a.where?' at '+a.where:'')+', '+a.duration)})}
    L.push('','## Environment and evidence','UI: '+d.env.ui+', API: '+d.env.api+', build: '+d.env.build);
    if(d.env.injectedBug)L.push('Fault injection flag active in the demo shop: '+d.env.injectedBug+'. Check whether this flag explains the result before changing anything else.');
    L.push('Video: '+d.video+(bad.t!=null?' (the mismatch is at '+bad.t+')':''),'Trace: '+d.trace+' (open with npx playwright show-trace '+d.trace+')','');
    L.push('## Steps');
    if(mode==='identify'||mode==='fix-app'){
      L.push('1. Reproduce: npx playwright test '+sp+' --retries=0 --trace on. Confirm the same mismatch at checkpoint '+bad.n+'.');
      L.push('2. Rule out a test bug first. Read the spec around "'+bad.action+'": does it perform the action the tester meant, and does it wait for the cart to update before reading the total? Compare with the trace and the video.');
      L.push('3. If the test is right, follow "'+bad.action+'" through the app: UI event handler, cart state or service, API request and response, total calculation, rendering. Find the first place where the value diverges from the expected one ('+(d.diffs&&d.diffs[0]||'see the differences above')+').');
      if(mode==='identify'){
        L.push('4. Report: classification (app bug, test bug or environment), the file and line where it goes wrong, the evidence (code excerpt, trace step, network call) and the smallest fix you would make. Do not change code.');
      }else{
        L.push('4. If it turns out to be a test bug or the fault injection flag, stop and report instead of patching around it.');
        L.push('5. Make the smallest change in the app so that after "'+bad.action+'" the cart shows the expected values (total '+$m(bad.expected)+').');
        L.push('6. Do not edit the generated spec, its expected values or the cart model to make it pass. No retries, no sleeps, no longer timeouts.');
        L.push('7. Add or update a unit test next to the fixed code that fails before your change and passes after it.');
        L.push('8. Run the spec, then the whole cart suite: npx playwright test tests/generated --retries=0.');
        L.push('9. Report: root cause (file and line), the diff, and the test results.');
      }
    }else{
      L.push('1. Reproduce: npx playwright test '+sp+' --repeat-each=20 --retries=0 --trace retain-on-failure. Note how many runs fail and at which checkpoint.');
      if(bad.fields)L.push('2. Compare the failing attempt with the passing one at checkpoint '+bad.n+'.');
      else L.push('2. Compare the failing attempt with the passing one. At checkpoint '+bad.n+' the displayed total '+$m(bad.displayed)+(prev&&+prev.expected===+bad.displayed?' equals the total before the action ('+$m(prev.expected)+')':'')+', which suggests the total was read before the cart finished updating.');
      L.push('3. Check the spec and its helpers (page objects, shopper fixture): is the total read once with textContent() or innerText() instead of a retrying web-first assertion, or before the cart request finishes?');
      L.push('4. Check the app too: can the UI show a stale total after the request finished (debounce, optimistic update, out-of-order responses)? If so, it is an app bug, not a test bug.');
      if(mode==='identify-flaky'){
        L.push('5. Report: classification (race in the test, stale UI in the app, or environment), the file and line, the evidence and the fix you propose. Do not change code.');
      }else{
        L.push('5. Fix the wait, not the expectation: after "'+bad.action+'" wait for the cart to settle with a web-first assertion, for example await expect(cartTotal).toHaveText(\''+$m(bad.expected)+'\'), or wait for the cart API response.');
        L.push('6. Do not add fixed sleeps (waitForTimeout), raise timeouts, add retries, loosen expected values or skip checkpoints.');
        L.push('7. If the race is in a shared helper, fix it there and list the other specs that use it.');
        L.push('8. Prove it: npx playwright test '+sp+' --repeat-each=30 --retries=0 must pass 30 of 30, then run the cart suite once.');
        L.push('9. Report: cause, diff and the repeat results. If the evidence shows the app is at fault, stop and report instead.');
      }
    }
    return L.join('\n');
  }
  function fillPrompt(art){
    var fx=art&&$('.fix',art);if(!fx)return;
    var raw=$('script.scn-data',art);if(!raw)return;
    var d=JSON.parse(raw.textContent),mode=($('.fix__modes input:checked',fx)||{}).value,ta=$('.fix__prompt',fx);
    ta.value=buildPrompt(d,mode);
    $('.fix__meta',fx).textContent=ta.value.split('\n').length+' lines, '+ta.value.length+' characters';
  }
  document.addEventListener('change',function(e){if(e.target.matches('.fix__modes input'))fillPrompt(e.target.closest('.scn'))});
  document.addEventListener('input',function(e){if(e.target.matches('.fix__prompt')){var fx=e.target.closest('.fix');$('.fix__meta',fx).textContent=e.target.value.split('\n').length+' lines, '+e.target.value.length+' characters (edited)'}});
  document.addEventListener('click',function(e){
    var tb=e.target.closest('[role=tab]');if(tb){activate(tb);return}
    var g=e.target.closest('[data-goto]');if(g){var t=document.getElementById(g.dataset.goto);if(t.getAttribute('role')==='tabpanel')showPanel(t);if(innerWidth>860){detail.scrollTop+=t.getBoundingClientRect().top-detail.getBoundingClientRect().top-12}else t.scrollIntoView({block:'start'});$('.fix__prompt',t).focus({preventScroll:true});return}
    var c=e.target.closest('[data-copyprompt]');if(c){
      var fx=c.closest('.fix'),txt=$('.fix__prompt',fx).value,st=$('.btn-status',fx);
      var done=function(){st.textContent='Copied';setTimeout(function(){st.textContent=''},1800)};
      var fb=function(){var ta=$('.fix__prompt',fx);ta.select();try{document.execCommand('copy');done()}catch(_){st.textContent='Copy failed'}};
      if(navigator.clipboard&&window.isSecureContext)navigator.clipboard.writeText(txt).then(done,fb);else fb();
    }
  });

  window.__report={select:select,counts:counts,apply:apply};
  counts();
  var start=location.hash.slice(1);
  select(document.getElementById(start)?start:$('.row a').hash.slice(1));
})();
`.slice(1, -1);
