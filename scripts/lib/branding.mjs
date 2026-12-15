import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const LOGO_TYPES = { '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
export const BRAND_FILES = { logo: Object.keys(LOGO_TYPES), themeCss: ['.css'] };
const FONT_TYPES = { '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf' };
const FONT_ADDRESS = /url\(\s*(["']?)(?![a-z][a-z0-9+.-]*:|\/)([^"')?#]+\.(?:woff2?|ttf|otf))(?:[?#][^"')]*)?\1\s*\)/gi;
const OUTSIDE_ADDRESS = /@import\b|url\(\s*["']?\s*(?:[a-z][a-z0-9+.-]*:)?\/\//i;

const extensionOf = (path) => extname(path).toLowerCase();

function readOr(field, path, read) {
  try {
    return read();
  } catch (error) {
    console.warn(`dashboard ${field} ${path} is left out and the default ${field === 'font' ? 'or next font' : 'style'} is used: ${error.message}`);
    return undefined;
  }
}

// The path in the profile is checked as text only, so a link could still lead out of the repository or to another kind of file.
function realFileInside(root, path, extensions) {
  const file = realpathSync(resolve(root, path));
  const inside = relative(realpathSync(root), file);
  if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error('it links outside the repository');
  if (!extensions.includes(extensionOf(file))) throw new Error(`it links to a file that is not ${extensions.join(', ')}`);
  if (!statSync(file).isFile()) throw new Error('it is not a file');
  return file;
}

const fontFile = (root, themeFile, path) => realFileInside(root, join(dirname(themeFile), decodeURIComponent(path.trim())), Object.keys(FONT_TYPES));

function embedFonts(css, themeFile, root) {
  return css.replace(FONT_ADDRESS, (address, quote, path) => readOr('font', path, () => {
    const file = fontFile(root, themeFile, path);
    return `url("data:${FONT_TYPES[extensionOf(file)]};base64,${readFileSync(file).toString('base64')}")`;
  }) ?? address);
}

function realBrandFile(cwd, field, path) {
  const file = realFileInside(cwd, path, BRAND_FILES[field]);
  if (field === 'themeCss') {
    const content = readFileSync(file, 'utf8');
    if (OUTSIDE_ADDRESS.test(content)) console.warn(`dashboard themeCss ${path} names an outside address (@import or url); the dashboard blocks it, so use a font file in the repository or a data: URI`);
    // Only for the warnings: the reporter embeds the fonts, but its output stays in the log file.
    for (const [, , font] of content.matchAll(FONT_ADDRESS)) readOr('font', font, () => fontFile(cwd, file, font));
  }
  return file;
}

export function resolveBrand(cwd, dashboard = {}) {
  const brand = { root: cwd, brandName: dashboard.brandName };
  for (const field of Object.keys(BRAND_FILES)) {
    const path = dashboard[field];
    if (path !== undefined) brand[field] = readOr(field, path, () => realBrandFile(cwd, field, path));
  }
  return brand;
}

export function loadBrand(json) {
  const { root, brandName, logo, themeCss } = readOr('settings', 'SCENARIO_TEST_DASHBOARD_BRAND', () => JSON.parse(json || '{}')) ?? {};
  return {
    brandName,
    logo: logo && readOr('logo', logo, () => `data:${LOGO_TYPES[extensionOf(logo)]};base64,${readFileSync(logo).toString('base64')}`),
    themeCss: themeCss && readOr('themeCss', themeCss, () => embedFonts(readFileSync(themeCss, 'utf8').replace(/^\uFEFF/, ''), themeCss, root).replace(/<\/(?=style)/gi, '<\\/')),
  };
}
