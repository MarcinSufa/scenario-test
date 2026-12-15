# Branding the dashboard

The dashboard can show your team's name, logo, colours and fonts. The screenshots below use the name "Acme QA", the logo and the starter theme from this page.

<p align="center">
  <img src="assets/dashboard-light.png" width="49%" alt="The dashboard in light mode with the Acme QA name and logo and a teal accent.">
  <img src="assets/dashboard-dark.png" width="49%" alt="The same dashboard in dark mode, with a lighter teal accent.">
</p>

## Configure it in the profile

Add `dashboard` to `.scenario-test/profile.json`:

```json
"dashboard": { "brandName": "Acme QA", "logo": ".scenario-test/logo.svg", "themeCss": ".scenario-test/theme.css" }
```

| Field | Value |
| --- | --- |
| `brandName` | Text in the top left, at most 60 characters. A longer or empty name makes the profile invalid |
| `logo` | A `.svg`, `.png`, `.jpg`, `.jpeg` or `.webp` file, embedded in the page. It sits on a plate (`--logo-bg`), white in dark mode, so a dark logo stays visible |
| `themeCss` | One `.css` file, added after the dashboard's own CSS |

All three are optional. Both paths are relative to the repository root, also when the profile is saved in your home folder, so commit the files if other checkouts and CI should show them. The whole field list is in [profile.md](../skills/scenario-test/profile.md#the-dashboard).

The page starts in the system's light or dark mode; the sun or moon button, named **Dark mode**, switches it, and `?theme=dark` or `?theme=light` in the address forces one.

## Starter theme

Save this as `.scenario-test/theme.css`. It sets the accent (selection, focus, the main button), the links and the corner radius, with light values under `:root` and dark values under `:root.dark`:

```css
/* Light mode */
:root {
  --sel: #0f766e;
  --sel-bg: #e6f4f1;
  --sel-ink: #134e4a;
  --sel-hover: #115e59;
  --link: #0f766e;
  --radius: 10px;
}

/* Dark mode, inside @media screen so a page printed from dark mode stays light */
@media screen {
  :root.dark {
    --sel: #2dd4bf;
    --sel-bg: #123b37;
    --sel-ink: #ccfbf1;
    --sel-hover: #5eead4;
    --link: #5eead4;
  }
}
```

Every colour you set in `:root` needs its dark value under `:root.dark`, or dark mode keeps the light colour. Keep the dark block inside `@media screen`: the dashboard prints in light mode, and a bare `:root.dark` block would print dark colours on white paper.

## Variables

Override any of these. Anything you leave out keeps the dashboard's default.

| Variables | Used for |
| --- | --- |
| `--bg`, `--pane`, `--code-bg`, `--hover`, `--hatch`, `--ph` | Page, side panel, code, hovered row, unreached code lines, empty picture |
| `--ink`, `--ink-2`, `--muted`, `--link` | Text, secondary text, labels, links |
| `--line`, `--line-2`, `--ctl`, `--shadow` | Dividers, light dividers, control borders, picture shadow |
| `--sel`, `--sel-bg`, `--sel-ink`, `--sel-hover`, `--on-sel` | Accent: selection, focus and the main button, and the text on it |
| `--fail`, `--warn`, `--pass`, `--flaky`, each also with `-ink` and `-bg`; `--fail-hover`, `--on-mark` | Outcomes: icon, text and background; hovered failed row; the sign inside an icon |
| `--sans`, `--mono`, `--radius`, `--radius-sm` | Fonts and corners; `--radius-sm` follows `--radius` |
| `--logo-bg`, `--video-bg`, `--video-ink` | Plate behind the logo, video frame and its text |

Change the outcome colours with care: people read red, amber and green as fail, warning and pass.

## Fonts

Font files in the repository are embedded in the dashboard for you. Point a relative `url()` at a `.woff2`, `.woff`, `.ttf` or `.otf` file. The path is read from the theme file's folder and must stay inside the repository; `node_modules` counts as inside. For example, with `npm install --save-dev @fontsource-variable/manrope`:

```css
@font-face {
  font-family: Manrope;
  font-weight: 200 800;
  src: url("../node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2") format("woff2");
}
:root { --sans: Manrope, system-ui, sans-serif; }
```

Every embedded font is copied into every dashboard, so name only what you need: one variable file instead of a file per weight, and only the subsets your text uses (`latin` above, not `latin-ext`, `cyrillic` or `greek`). `--mono` works the same way for code. A font file that cannot be read is left out with a warning, and the next font in the list is used.

## Security rules

A dashboard is shared as a file, attached to tickets and opened offline, so it must not contact another host. That would leak who opened the report and when, and the page could change after it was shared.

- **No outside addresses.** When a theme is set, the page carries a Content Security Policy that allows only the file itself, `file:`, `data:` and `blob:`. An `@import` or a `url()` with `http:`, `https:` or `//` is blocked by the browser, and the run prints a warning: `dashboard themeCss <path> names an outside address (@import or url); the dashboard blocks it, so use a font file in the repository or a data: URI`. Load fonts from the repository as above, not from a font service.
- **Pictures as `data:` URIs.** Fonts are the only files the run embeds from a theme. The dashboard is written outside the repository, so a relative `url()` to a picture points nowhere. Write small pictures in the CSS as `data:image/svg+xml,...` or `data:image/png;base64,...`. For the logo use the `logo` field.
- **Only files inside the repository.** A `logo`, `themeCss` or font that is missing, is not a file, has the wrong extension, or links outside the repository is left out with a warning such as `dashboard themeCss <path> is left out and the default style is used: it links outside the repository`. The run goes on with the default style, so a broken theme never stops a test run.
