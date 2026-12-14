import { readFileSync, realpathSync } from 'node:fs';
import { extname, isAbsolute, join, relative, sep } from 'node:path';

const LOGO_TYPES = { '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
export const BRAND_FILES = { logo: Object.keys(LOGO_TYPES), themeCss: ['.css'] };
const OUTSIDE_ADDRESS = /@import\b|url\(\s*["']?\s*(?:[a-z][a-z0-9+.-]*:)?\/\//i;

const extensionOf = (path) => extname(path).toLowerCase();

function readOr(field, path, read) {
  try {
    return read();
  } catch (error) {
    console.warn(`dashboard ${field} ${path} is left out and the default style is used: ${error.message}`);
    return undefined;
  }
}

// The path in the profile is checked as text only, so a link could still lead out of the repository or to another kind of file.
function realBrandFile(cwd, field, path) {
  const file = realpathSync(join(cwd, path));
  const inside = relative(realpathSync(cwd), file);
  if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error('it links outside the repository');
  if (!BRAND_FILES[field].includes(extensionOf(file))) throw new Error(`it links to a file that is not ${BRAND_FILES[field].join(', ')}`);
  const content = readFileSync(file, 'utf8');
  if (field === 'themeCss' && OUTSIDE_ADDRESS.test(content)) {
    console.warn(`dashboard themeCss ${path} names an outside address (@import or url); the dashboard blocks it, so embed the file as a data: URI`);
  }
  return file;
}

export function resolveBrand(cwd, dashboard = {}) {
  const brand = { brandName: dashboard.brandName };
  for (const field of Object.keys(BRAND_FILES)) {
    const path = dashboard[field];
    if (path !== undefined) brand[field] = readOr(field, path, () => realBrandFile(cwd, field, path));
  }
  return brand;
}

export function loadBrand(json) {
  const { brandName, logo, themeCss } = readOr('settings', 'SCENARIO_TEST_DASHBOARD_BRAND', () => JSON.parse(json || '{}')) ?? {};
  return {
    brandName,
    logo: logo && readOr('logo', logo, () => `data:${LOGO_TYPES[extensionOf(logo)]};base64,${readFileSync(logo).toString('base64')}`),
    themeCss: themeCss && readOr('themeCss', themeCss, () => readFileSync(themeCss, 'utf8').replace(/^\uFEFF/, '').replace(/<\/(?=style)/gi, '<\\/')),
  };
}
