import { createHash } from 'node:crypto';

const blank = (value) => value.replace(/[^\n]/g, ' ');

function skipString(source, start) {
  const quote = source[start];
  let i = start + 1;
  while (i < source.length && source[i] !== quote) {
    if (source[i] === '\\') i += 1;
    else if (quote !== '`' && source[i] === '\n') break;
    i += 1;
  }
  return i;
}

function closingParen(source, from) {
  let depth = 1;
  let i = from;
  while (i < source.length && depth > 0) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      const newline = source.indexOf('\n', i + 2);
      i = newline === -1 ? source.length : newline + 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2);
      i = close === -1 ? source.length : close + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipString(source, i) + 1;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    i += 1;
  }
  return i;
}

function maskTemplate(body) {
  let out = '';
  let i = 0;
  while (i < body.length) {
    if (body.startsWith('${', i)) {
      const end = Math.min(closingParen(body, i + 2), body.length);
      out += `\${${maskCode(body.slice(i + 2, end - 1))}}`;
      i = end;
      continue;
    }
    const step = body[i] === '\\' ? 2 : 1;
    out += blank(body.slice(i, i + step));
    i += step;
  }
  return out.slice(0, body.length);
}

export function maskCode(source) {
  const chars = source.split('');
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i);
      const stop = end === -1 ? source.length : end;
      for (let j = i; j < stop; j += 1) chars[j] = ' ';
      i = stop;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const found = source.indexOf('*/', i + 2);
      const stop = found === -1 ? source.length : found + 2;
      for (let j = i; j < stop; j += 1) if (chars[j] !== '\n') chars[j] = ' ';
      i = stop;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const end = skipString(source, i);
      if (ch === '`') {
        const body = source.slice(i + 1, end);
        const masked = maskTemplate(body);
        for (let j = 0; j < masked.length; j += 1) chars[i + 1 + j] = masked[j];
      } else {
        for (let j = i + 1; j < end; j += 1) if (chars[j] !== '\n') chars[j] = ' ';
      }
      i = end + 1;
      continue;
    }
    i += 1;
  }
  return chars.join('');
}

function matching(source, from, open = '(', close = ')') {
  const expected = [close];
  for (let i = from; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '(') expected.push(')');
    else if (ch === '[') expected.push(']');
    else if (ch === '{') expected.push('}');
    else if ((ch === ')' || ch === ']' || ch === '}') && expected.at(-1) === ch) {
      expected.pop();
      if (expected.length === 0) return i + 1;
    }
  }
  return source.length;
}

function callRanges(source, expression) {
  const masked = maskCode(source);
  const ranges = [];
  const regex = new RegExp(expression, 'g');
  for (const match of masked.matchAll(regex)) {
    const open = masked.indexOf('(', match.index + match[0].length - 1);
    if (open === -1) continue;
    const close = matching(masked, open + 1);
    ranges.push({ start: match.index, open, end: close - 1, args: splitArguments(source, open + 1, close - 1) });
  }
  return ranges;
}

function splitArguments(source, start, end) {
  const masked = maskCode(source);
  const args = [];
  let from = start;
  let depth = 0;
  for (let i = start; i < end; i += 1) {
    const ch = masked[i];
    if ('([{'.includes(ch)) depth += 1;
    else if (')]}'.includes(ch)) depth -= 1;
    else if (ch === ',' && depth === 0) {
      args.push({ start: from, end: i });
      from = i + 1;
    }
  }
  if (from < end || args.length > 0) args.push({ start: from, end });
  if (args.length > 0 && source.slice(args.at(-1).start, args.at(-1).end).trim() === '') args.pop();
  return args;
}

function readString(source, range) {
  if (!range) return null;
  const raw = source.slice(range.start, range.end).trim();
  if (raw.length < 2 || !["'", '"'].includes(raw[0]) || raw.at(-1) !== raw[0]) return null;
  return raw.slice(1, -1).replace(/\\([\\'"nrt])/g, (_, ch) => ({ n: '\n', r: '\r', t: '\t' })[ch] ?? ch);
}

function stringProperty(text, name) {
  const match = [...maskCode(text).matchAll(/(?<=[{,]\s*)([\w$]+|(['"]) *\2)\s*:\s*(?=['"`])/g)]
    .find((found) => [name, `'${name}'`, `"${name}"`].includes(text.slice(found.index, found.index + found[1].length)));
  if (!match) return null;
  const start = match.index + match[0].length;
  const end = skipString(text, start) + 1;
  if (text[start] !== '`') return readString(text, { start, end });
  const body = text.slice(start + 1, end - 1);
  return body.includes('${') ? null : body;
}

function annotation(source, args, type) {
  for (const arg of args) {
    const raw = source.slice(arg.start, arg.end);
    for (const { index, 0: { length } } of maskCode(raw).matchAll(/\{[^{}]*\}/g)) {
      const object = raw.slice(index, index + length);
      const description = stringProperty(object, 'type') === type ? stringProperty(object, 'description') : null;
      if (description !== null) return description;
    }
  }
  return null;
}

export function simulatedAnnotations(source) {
  return [...maskCode(source).matchAll(/\{[^{}]*\}/g)]
    .map((match) => ({ index: match.index, text: source.slice(match.index, match.index + match[0].length) }))
    .filter(({ text }) => stringProperty(text, 'type') === 'simulated')
    .map(({ index, text }) => ({ index, described: /\bdescription\b(?!['"]?\s*:\s*(['"`])\s*\1)/.test(text) }));
}

function bodyRange(source, args) {
  const candidate = args.at(-1);
  if (!candidate) return null;
  const masked = maskCode(source);
  const classic = masked.slice(candidate.start, candidate.end).match(/^\s*(?:async\s+)?function\b[^(]*\(/);
  const arrow = masked.indexOf('=>', candidate.start);
  if (!classic && (arrow === -1 || arrow >= candidate.end)) return null;
  const open = masked.indexOf('{', classic ? matching(masked, candidate.start + classic[0].length) : arrow + 2);
  if (open === -1 || open >= candidate.end) return null;
  const end = matching(masked, open + 1, '{', '}');
  return { start: open + 1, end: Math.min(end - 1, candidate.end) };
}

function lineOf(source, index) {
  return source.slice(0, index).split('\n').length;
}

function isEmptyBody(source, range) {
  if (!range) return true;
  return maskCode(source.slice(range.start, range.end)).trim().replace(/;|\s/g, '') === '';
}

export function testCalls(source) {
  return callRanges(source, '(?<![\\w$.])test(?:\\.(fixme|only|skip))?\\s*\\(').map(({ start, end, args }) => {
    const formMatch = source.slice(start, end).match(/^test(?:\.(fixme|only|skip))?/);
    const range = bodyRange(source, args);
    return {
      form: formMatch?.[1] ?? 'test',
      title: readString(source, args[0]),
      line: lineOf(source, start),
      requirement: annotation(source, args, 'requirement'),
      gapReason: annotation(source, args, 'gap'),
      simulated: simulatedAnnotations(source.slice(start, end)).length > 0,
      body: range ? source.slice(range.start, range.end) : '',
      bodyIsEmpty: isEmptyBody(source, range),
    };
  });
}

export function stepsOf(body) {
  return callRanges(body, '\\btest\\.step\\s*\\(').map(({ start, args }) => {
    const title = readString(body, args[0]) ?? '';
    const range = bodyRange(body, args);
    return {
      title,
      kind: title.startsWith('expected:') ? 'expected' : title.startsWith('new:') ? 'new' : 'other',
      body: range ? body.slice(range.start, range.end) : '',
      _start: start,
    };
  }).map(({ _start, ...step }) => step);
}

export function expectedSteps(source) {
  const records = [];
  for (const call of testCalls(source)) {
    for (const step of stepsOf(call.body)) {
      if (step.kind !== 'expected') continue;
      const body = step.body.replace(/\r\n?/g, '\n').split('\n').map((line) => line.trim()).join('\n');
      records.push({ test: call.title ?? '', title: step.title, hash: createHash('sha256').update(body).digest('hex') });
    }
  }
  return records;
}
