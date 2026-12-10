export type TokenKind = 'kw' | 'str' | 'com' | 'act' | 'word' | 'punct' | 'ws';

export interface Token {
  kind: TokenKind;
  text: string;
  line: number;
}

export interface Range {
  from: number;
  to: number;
}

export interface SourceOutline {
  lines: Token[][];
  test?: Range;
  scenario?: Range;
  actionLines: number[];
}

const KEYWORDS = new Set([
  'import', 'export', 'from', 'const', 'let', 'var', 'await', 'async', 'function', 'return', 'if', 'else', 'for', 'of', 'in',
  'while', 'do', 'new', 'typeof', 'true', 'false', 'null', 'undefined', 'test', 'describe',
]);
export const SHOPPER_ACTIONS = new Set(['addToCart', 'setQuantity', 'remove', 'expectEmptyCart']);

const WORD = /[A-Za-z0-9_$]+/y;
const SPACE = /[ \t]+/y;

function stringEnd(text: string, start: number): number {
  const quote = text[start];
  let i = start + 1;
  while (i < text.length && text[i] !== quote) {
    if (text[i] === '\\') i++;
    else if (text[i] === '\n' && quote !== '`') return i;
    i++;
  }
  return Math.min(i + 1, text.length);
}

// ponytail: no `${}` nesting in template literals and no regex literals; a spec that needs them gets plain text there, not a crash.
function scan(source: string[]): Token[] {
  const text = source.join('\n');
  const tokens: Token[] = [];
  let line = 1;
  let i = 0;
  const push = (kind: TokenKind, end: number) => {
    for (const [k, part] of text.slice(i, end).split('\n').entries()) {
      if (k > 0) line++;
      if (part) tokens.push({ kind, text: part, line });
    }
    i = end;
  };
  while (i < text.length) {
    const c = text[i];
    if (c === '\n') {
      line++;
      i++;
    } else if (c === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i);
      push('com', nl < 0 ? text.length : nl);
    } else if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      push('com', close < 0 ? text.length : close + 2);
    } else if (c === "'" || c === '"' || c === '`') {
      push('str', stringEnd(text, i));
    } else {
      SPACE.lastIndex = i;
      WORD.lastIndex = i;
      if (SPACE.test(text)) push('ws', SPACE.lastIndex);
      else if (WORD.test(text)) push(KEYWORDS.has(text.slice(i, WORD.lastIndex)) ? 'kw' : 'word', WORD.lastIndex);
      else push('punct', i + 1);
    }
  }
  return tokens;
}

function closingParen(code: Token[], open: number): number | undefined {
  let depth = 0;
  for (let k = open; k < code.length; k++) {
    if (code[k].text === '(') depth++;
    else if (code[k].text === ')' && --depth === 0) return k;
  }
  return undefined;
}

function shopperCall(code: Token[], k: number): boolean {
  return code[k - 1]?.text === '.' && code[k - 2]?.text === 'shopper' && code[k + 1]?.text === '(';
}

export function outline(source: string[], testLine: number): SourceOutline {
  const tokens = scan(source);
  const code = tokens.filter((t) => t.kind !== 'ws' && t.kind !== 'com' && t.kind !== 'str');
  code.forEach((t, k) => {
    if (SHOPPER_ACTIONS.has(t.text) && shopperCall(code, k)) t.kind = 'act';
  });

  const lines: Token[][] = source.map(() => []);
  for (const t of tokens) lines[t.line - 1]?.push(t);

  const open = code.findIndex((t) => t.line >= testLine && t.text === '(');
  const close = open < 0 ? undefined : closingParen(code, open);
  if (close === undefined) return { lines, actionLines: [] };
  const test = { from: testLine, to: code[close].line };
  const inTest = code.slice(open, close + 1);

  const at = inTest.findIndex((t, k) => t.text === 'scenario' && shopperCall(inTest, k));
  const scenarioClose = at < 0 ? undefined : closingParen(inTest, at + 1);
  const scenario = scenarioClose === undefined ? undefined : { from: inTest[at - 2].line, to: inTest[scenarioClose].line };
  return { lines, test, scenario, actionLines: inTest.filter((t) => t.kind === 'act').map((t) => t.line) };
}
