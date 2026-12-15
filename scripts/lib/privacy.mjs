export const JIRA_ENV_NAMES = ['JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN', 'JIRA_CREDENTIALS_FILE'];

function replaceMatches(text, pattern, replacement, count) {
  return text.replace(pattern, (...args) => {
    count.value += 1;
    return typeof replacement === 'function' ? replacement(...args) : replacement;
  });
}

export function maskCredentials(text, secrets = {}) {
  const count = { value: 0 };
  let masked = String(text);
  const values = Object.values(secrets).filter((value) => typeof value === 'string' && value.trim().length >= 3).sort((a, b) => b.length - a.length);
  for (const value of values) {
    const parts = masked.split(value);
    count.value += parts.length - 1;
    masked = parts.join('[masked]');
  }
  masked = replaceMatches(masked, /-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?-----END [^-\r\n]*PRIVATE KEY-----/g, '[masked]', count);
  masked = replaceMatches(masked, /([a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)[^\s/@]+(@[^\s/]+(?:\/[^\s]*)?)/gi, (_match, prefix, suffix) => `${prefix}[masked]${suffix}`, count);
  masked = replaceMatches(masked, /(Authorization\s*:\s*(?:Bearer|Basic)\s+)[^\s,;]+/gi, '$1[masked]', count);
  const patterns = [
    /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
    /\bAKIA[A-Z0-9]{16}\b/g,
    /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
    /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
    /\bATATT3[A-Za-z0-9]{20,}\b/g,
    /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  ];
  for (const pattern of patterns) masked = replaceMatches(masked, pattern, '[masked]', count);
  // An already masked value that ends a source string literal is skipped, or the code after the closing quote would be masked with it.
  masked = replaceMatches(masked, /((?:pass(?:word|wd)?|pwd|secret|token|api[-_ ]?key|access[-_ ]?key|client[-_ ]?secret)\s*["']?\s*[:=]\s*)(?!\[masked\](?:["'`][),](?=[\s.,;)]|$)|[\s,;]|$))(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;]+)/gi, (_match, prefix) => `${prefix}[masked]`, count);
  return { text: masked, masked: count.value };
}

export function maskDeep(value, secrets = {}, key = '') {
  if (typeof value === 'string') return /href$/i.test(key) ? value : maskCredentials(value, secrets).text;
  if (Array.isArray(value)) return value.map((item) => maskDeep(item, secrets, key));
  if (value && Object.getPrototypeOf(value) === Object.prototype) return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, maskDeep(item, secrets, name)]));
  return value;
}
