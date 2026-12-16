# Repository profile

A profile is reviewed configuration written by `/scenario-test init`. Inspect the Playwright config, test folders, rules, and environment variable names used by config and setup files. Propose values the repository establishes; ask for an environment URL not named in the files and whether each environment contains test data only. The profile stores variable names and non-secret addresses, never variable values.

## Fields

| Field | Meaning |
| --- | --- |
| `version` | Profile format version, currently `1`. |
| `testDir` | Playwright test directory. |
| `specPath` | Output path template with placeholders established by the repository, such as `{ref}`, `{module}`, and `{summary}`. |
| `probePath` | Temporary probe spec path. |
| `runCommand` | Repository's Playwright command, containing `{spec}`. With `npm run <script>`, put `--` before `{spec}` (`npm run e2e -- {spec}`), or npm keeps the flags the plugin adds. Never set `--config` or `-c` here: name the config in `configFiles`. |
| `workDir` | Optional relative subfolder inside the repository from which `runCommand` runs, for repositories whose Playwright package and `playwright.config.*` live in a subdirectory such as `web-e2e` or `ui/web-e2e`. All other profile paths stay relative to the repository root. |
| `configFiles` | Playwright configuration files: `.ts`, `.mts`, `.js`, `.mjs` or `.cjs`. The first one is used for every run. |
| `environments` | Map of names to `baseUrl`, `testDataOnly`, `requires`, and optional `startedByPlaywright`. |
| `redEnvironment` | Environment used to record the pre-fix run. Defaults to the same local checkout. |
| `greenEnvironment` | Environment for later verification. |
| `rules` | Repository guidance files that govern tests. Read these before generation. |
| `pageObjects` | Existing page object paths to reuse. |
| `helpers` | Existing helper paths to reuse. |
| `envFile` | Repository env file loaded by the Playwright config. |
| `baseUrlVar` | Environment variable overridden with the selected profile base URL for each run. The probe checks the effective URL. |
| `storageState` | Login state path used by the repository. |
| `optionalSetup` | Optional map of Playwright setup project names a scenario may leave out, each with `provides` (what data it creates) and optional `dataFile` (where it writes that data). Needs a config in `configFiles`. |
| `dashboard` | Optional team branding of the dashboard: `brandName` (at most 60 characters), `logo` (`.svg`, `.png`, `.jpg`, `.jpeg` or `.webp`) and `themeCss` (one `.css` file). See [The dashboard](#the-dashboard). |
| `jira.site` | Jira site used as a configuration hint. |

Each environment's `baseUrl` is an HTTP or HTTPS URL with no credentials. `requires` lists only variable names with no code default; it never contains values. `testDataOnly` is true only when that environment's account sees test data only. Set `startedByPlaywright` when the Playwright config starts the app itself. If a dev server from another checkout already holds that port, preflight and run stop instead of letting Playwright reuse it.

During `init`, propose `optionalSetup` from the config's dependency graph and the setup files: a project that others depend on and that only creates data is a candidate. Never list a project that signs in. Leaving a project out keeps its own dependencies, so login still runs, and the repository's config is not edited.

## Example

Values are the example to confirm during init:

```json
{
  "version": 1,
  "testDir": "e2e",
  "specPath": "e2e/{module}/{ref}-{summary}.spec.ts",
  "probePath": "e2e/scenario-test-probe.spec.ts",
  "runCommand": "pnpm exec playwright test {spec} --project=chromium",
  "configFiles": ["playwright.config.ts"],
  "rules": ["e2e/CLAUDE.md"],
  "pageObjects": ["e2e/*/pages/**"],
  "helpers": ["e2e/shared/helpers/**"],
  "envFile": ".env.e2e",
  "baseUrlVar": "E2E_BASE_URL",
  "storageState": "e2e/.auth/user.json",
  "optionalSetup": { "seed": { "provides": "customers and orders", "dataFile": "e2e/.data/seed.json" } },
  "environments": {
    "local": { "baseUrl": "https://app.local.example.com:5003/app/", "startedByPlaywright": true, "testDataOnly": true, "requires": ["E2E_USER_EMAIL", "E2E_USER_PASSWORD"] },
    "dev": { "baseUrl": "https://dev.app.example.com/app/", "testDataOnly": true, "requires": ["E2E_USER_EMAIL", "E2E_USER_PASSWORD"] }
  },
  "redEnvironment": "local",
  "greenEnvironment": "local",
  "jira": { "site": "example.atlassian.net" }
}
```

The Jira site is only a hint. For fetching Jira, configure `JIRA_BASE_URL`, `JIRA_EMAIL`, and `JIRA_API_TOKEN` in the process environment, or point `JIRA_CREDENTIALS_FILE` outside the repository at a JSON file. That file may use keys `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`, or the alternative keys `site`, `email`, `token`. Keep its values out of the profile.

## The dashboard

The dashboard starts in the system's light or dark mode and has a sun or moon button, named **Dark mode**, that switches it; `?theme=dark` or `?theme=light` in the address forces one. A team can add its name, logo and colours:

```json
"dashboard": { "brandName": "Acme QA", "logo": ".scenario-test/logo.svg", "themeCss": ".scenario-test/theme.css" }
```

Both paths are relative to the repository root, also when the profile is in the home folder, so commit the files if other checkouts should show them. A file that is missing, or that links outside the repository, is left out with a warning; the run goes on with the default style.

`themeCss` is added after the dashboard's own CSS. Override these variables in it:

| Variables | Used for |
| --- | --- |
| `--bg`, `--pane`, `--code-bg`, `--hover`, `--hatch`, `--ph` | Page, side panel, code, hovered row, unreached code lines, empty picture |
| `--ink`, `--ink-2`, `--muted`, `--link` | Text, secondary text, labels, links |
| `--line`, `--line-2`, `--ctl`, `--shadow` | Dividers, light dividers, control borders, picture shadow |
| `--sel`, `--sel-bg`, `--sel-ink`, `--sel-hover`, `--on-sel` | Accent: selection, focus and the main button, and the text on it |
| `--fail`, `--warn`, `--pass`, `--flaky`, each also with `-ink` and `-bg`; `--fail-hover`, `--on-mark` | Outcomes: icon, text and background; hovered failed row; the sign inside an icon |
| `--sans`, `--mono`, `--radius`, `--radius-sm` | Fonts and corners; `--radius-sm` follows `--radius` |
| `--logo-bg`, `--video-bg`, `--video-ink` | Plate behind the logo (white in dark mode, so a dark logo stays visible), video frame and its text |

`:root` sets the light values; a colour also needs its dark value under `:root.dark`. Keep that block inside `@media screen`, so a page printed from dark mode stays light:

```css
:root { --sel: #0f766e; --link: #0f766e; --radius: 10px; }
@media screen { :root.dark { --sel: #2dd4bf; --link: #5eead4; } }
```

A shared report must not contact another host, so a page with a theme blocks outside addresses in `@import` and `url()`, and the run warns about them. Embed pictures as `data:` URIs; a relative `url()` to a picture does not work, because the dashboard is written outside the repository.

Fonts are embedded for you: a relative `url()` to a `.woff2`, `.woff`, `.ttf` or `.otf` file is read from the theme file's folder and must stay inside the repository, `node_modules` included. Name only the subsets and weights you need, because each one makes every dashboard larger. A font that cannot be read is left out with a warning.

```css
@font-face {
  font-family: Manrope;
  font-weight: 200 800;
  src: url("../node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2") format("woff2");
}
:root { --sans: Manrope, system-ui, sans-serif; }
```

## Location and lookup

Lookup checks the repository's `.scenario-test/profile.json` first, then `~/.scenario-test/profiles/<remote-url-slug>.json`. During `init --refresh`, rebuild the profile from current repository config and setup files, then merge back person-edited values only when the refreshed profile still validates. Ask for values the files cannot establish. Save in the home folder by default, so worktrees of the same repository find it and the repository stays unchanged. Save it in the repository only when the person asks and the team is adopting it. A committed profile is team configuration; a generated spec is the only file the plugin leaves for a pull request. Evidence stays outside the checkout under `~/.scenario-test/evidence/`.
