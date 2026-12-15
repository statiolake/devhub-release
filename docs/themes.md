# Colour themes

DevHub's colours are its own. A theme is a terminal palette, the way Ghostty's
are — sixteen ANSI colours, the background and foreground, the cursor and the
text under it, the selection — and everything DevHub paints is derived from
the one the settings select: the window and every page, the terminals, and
the Editor.

How the shell and the Editor's UI use these colours — the tokens a theme's
anchors become, the severities, type, spacing and the shared primitives — is
`docs/design-language.md`.

## Choosing one

```toml
[appearance]
theme = "Catppuccin Mocha"                                  # both appearances
theme = "light:Catppuccin Latte,dark:Catppuccin Mocha"      # one each
```

`light:<name>,dark:<name>` is Ghostty's spelling, in either order; the half is
picked by the appearance DevHub is in (`appearance.mode`: `auto` follows
macOS). A name matches exactly, else ignoring case. A name no theme has is said
once (a notice) and DevHub's own theme is worn for that half. The default is
`light:DevHub Light,dark:DevHub Dark`.

A change to the file applies at once: the window, the terminals and the
Editor are recoloured live. **Theme: Preview…** (the command line, or
Settings ▸ General ▸ Appearance ▸ Preview Themes…) lists every theme and wears
the one under the cursor while the list is open; Return keeps it for the
session and Escape goes back. It writes nothing: `settings.toml` stays the
source of truth, and the next save, Reload or restart wears what it says.

## Built in

- **DevHub Dark** and **DevHub Light**: the terminal colours of VS Code's
  "Dark 2026" and "Light 2026", which were DevHub's defaults before its themes
  were its own (`model/themes/devhubThemes.ts`).
- **The collection**: 267 themes from
  [iTerm2-Color-Schemes](https://github.com/mbadolato/iTerm2-Color-Schemes),
  the collection Ghostty ships, at a pinned commit
  (`model/themes/builtinThemes.generated.ts`, about 48 KB). The collection is
  MIT; each theme's copyright is its author's, and the collection records each
  theme's licence in `licenses.yml`. Only the permissively licensed ones are
  bundled — MIT, Apache-2.0, ISC, CC0, WTFPL, Zlib, Unlicense, 0BSD. The 594
  marked `unknown`, the 18 `nonfree` and the 28 under a copyleft licence (GPL,
  LGPL, CC-BY-SA) are left out.
  `distribution/licenses/iTerm2-Color-Schemes.txt`, which ships in the app's
  `Resources/licenses`, lists every bundled theme with its licence and source.

To refresh the collection, check out iTerm2-Color-Schemes (only `ghostty/`,
`licenses.yml` and `LICENSE` are read) and run

```sh
node apps/desktop/scripts/import-terminal-themes.mjs <checkout>
```

which rewrites the generated table and that licence file. Nothing is fetched at
runtime.

## Your own

```toml
[themes."My Theme"]
background = "#1e1e2e"
foreground = "#cdd6f4"
cursor = "#f5e0dc"                 # optional: the foreground
cursor_text = "#1e1e2e"            # optional: the background
selection_background = "#585b70"   # optional: a quarter from background to foreground
selection_foreground = "#cdd6f4"   # optional: a selected cell keeps its colour
palette = [                        # ANSI 0–15: black, red, green, yellow, blue,
  "#45475a", "#f38ba8", "#a6e3a1", "#f9e2af",   # magenta, cyan, white, then
  "#89b4fa", "#f5c2e7", "#94e2d5", "#bac2de",   # the bright eight
  "#585b70", "#f38ba8", "#a6e3a1", "#f9e2af",
  "#89b4fa", "#f5c2e7", "#94e2d5", "#a6adc8",
]
```

and name it in `[appearance] theme`. One named like a built-in theme replaces
it. A table DevHub cannot use is refused with its path, as any setting is
(DevHub keeps running on the last settings it accepted): a colour that is not
`#rrggbb` / `#rgb`, a palette that is not exactly sixteen colours, a key it
does not know, a missing `background`, `foreground` or `palette`, or a name
`appearance.theme` could not spell (one with a comma, or starting `light:` /
`dark:`). `neovim_colorscheme` and `neovim_plugin`, which named a theme's
own colorscheme for the Neovim DevHub used to host, are retired: a theme that
still has them loads, the keys are ignored and Settings names them once.

## What is derived from it

**The window and pages** (`shellPaletteOfTheme`):

| Token       | From                                                                                                                                                 |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `surface`   | the background: content sits on the same ground as the terminal beside it                                                                            |
| `chrome`    | the background 0.03 darker in OKLCH lightness (lighter on a ground already near black): the Sidebar and title band, a frame rather than a second hue |
| `canvas`    | the same as `chrome`                                                                                                                                 |
| `ink`       | the foreground                                                                                                                                       |
| `accent`    | blue — ANSI 4, or 12 when it reads better — lifted to 4.5:1 on the ground if it must be, since the accent is mostly read as ink                      |
| `accentInk` | whichever of the background and the foreground holds more contrast on the accent                                                                     |

Everything else (hairlines, washes, raised and sunken surfaces, status
colours) is derived from those in `tokens.css`, as before.

**The terminals**: the theme's colours as they are.

**The programs in the terminals**: the theme is published as before
(`DEVHUB_THEME`, `DEVHUB_FZF_COLORS`, `~/.local/state/devhub/theme.json`;
[window-and-pages.md](window-and-pages.md), "Terminal
programs").

**The Editor**: VS Code's workbench colours and TextMate token colours
made from the theme (`model/themes/editorRoles.ts`), below.

## Programs in the terminal follow the theme

Every program in a DevHub terminal can see the theme, with no DevHub-specific
support: DevHub names no editor and no colorscheme. tmux's own colours (the
status line, pane borders) are ANSI colours of the terminal's palette, which
is the theme's, so they follow with it.

- **Environment**, for panes started after a change: stated in each DevHub
  tmux server's global environment (`set-environment -g`): `DEVHUB_THEME`
  (name), `DEVHUB_THEME_KIND` and `DEVHUB_THEME_BACKGROUND` (`dark`/`light`),
  `DEVHUB_THEME_COLORS`, `DEVHUB_FZF_COLORS`, and `DEVHUB_THEME_FILE`.
- **File**, for programs already running: `DEVHUB_THEME_FILE`
  (`$XDG_STATE_HOME/devhub/theme.json`) holds one JSON object
  (`version: 2`, `name`, `kind`, `background`, `temporary`, `colors` with
  `background`, `foreground`, `ansi[0..15]`, ..., and `fzf`). It is rewritten
  whole on every change by writing beside it and renaming into place, so it
  is never half-written but its inode changes: **watch the directory (or
  re-arm after each event), not the file's inode**.

The exact variables and fields are in [window-and-pages.md](window-and-pages.md),
"Terminal programs". Nerd Font icons draw in every pane: the grid puts its
bundled Symbols font first in every font stack and fits each icon to its cell.

## The Editor's colours

The Editor (`docs/editor.md`) is Monaco, which is themed the way VS Code is:
workbench colours by their ids, and token colours by TextMate scopes. A
DevHub theme is a terminal palette, so the step from one to the other is
fixed in one place, `editorRoles(theme)` (`model/themes/editorRoles.ts`);
`monacoTheme.ts` turns that into Monaco's theme (each Monarch token to its
scope, `MONARCH_SCOPES`, the longest scope that has a colour winning) and
the page's own colours (the status lines, the tab line, the command line).

**Workbench colours** (`EditorColors`):

| VS Code id                                                              | From                                                                                                                                                 |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `editor.background`, `editor.foreground`                                | the theme's background and foreground                                                                                                                |
| `editor.lineHighlightBackground`                                        | background → foreground, 7% (OKLab): a step without a new hue                                                                                        |
| `editor.selectionBackground`                                            | the theme's selection, while the text reads on it at 3.5:1; else the ground tinted toward a bluish foreground                                        |
| `editor.findMatchHighlightBackground`                                   | yellow mixed 30% into the ground, the text kept                                                                                                      |
| `editor.findMatchBackground`                                            | orange (the match being typed toward)                                                                                                                |
| `editor.rangeHighlightBackground`                                       | blue (a yank's flash)                                                                                                                                |
| `editorCursor.foreground`, `editorCursor.background`                    | the theme's `cursor` and `cursor_text`                                                                                                               |
| `editorLineNumber.foreground`                                           | the comment colour 30% toward the background; the current line's is the foreground                                                                   |
| `editorWhitespace.foreground`, `editorIndentGuide.*`                    | 18% (the active guide 28%)                                                                                                                           |
| `editorBracketMatch.background`                                         | 20%                                                                                                                                                  |
| `editorGroup.border`                                                    | 28%: between windows, around the command line                                                                                                        |
| `statusBar.*`                                                           | 13%, the foreground on it: the current window's status line and tab page                                                                             |
| `tab.inactive*`                                                         | 7%, the comment colour on it: every other window's and tab page                                                                                      |
| `focusBorder`                                                           | blue                                                                                                                                                 |
| `editorError.foreground`, `editorWarning.foreground`                    | red, yellow                                                                                                                                          |
| `diffEditor.insertedLineBackground`, `diffEditor.removedLineBackground` | green, red mixed 14% into the ground, the text kept: an extension's `diffView` (XT9), inline as decorations and side by side in Monaco's diff editor |
| `diffEditor.insertedTextBackground`, `diffEditor.removedTextBackground` | 30%: the characters changed within a line, side by side                                                                                              |

**Token colours** (TextMate scopes, a rule matching a scope and every scope
under it):

| Scope                                                                                | From                                                  | Why                                                                                                                                |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `comment`                                                                            | ANSI 8 (bright black), italic                         | the terminal's own "dim" colour, used when it sits between the ground and the text, else the foreground half-way to the background |
| `keyword`, `storage`, `entity.name.tag`, `markup.heading`                            | magenta (5); in a grey theme the foreground in bold   | Dark+, One Dark Pro, Tokyo Night and Catppuccin agree                                                                              |
| `keyword.operator`, `punctuation`                                                    | the foreground 25% toward the background              | quieter than the words                                                                                                             |
| `string`                                                                             | green (2)                                             | every family                                                                                                                       |
| `constant.character.escape`, `string.regexp`, `meta.annotation`, `meta.preprocessor` | cyan (6)                                              |                                                                                                                                    |
| `constant.numeric`, `constant.language`, `constant`                                  | orange, made half-way between red and yellow in OKLCH | ANSI has none                                                                                                                      |
| `entity.name.type`, `support.type`, `entity.name.namespace`                          | yellow (3)                                            |                                                                                                                                    |
| `entity.name.function`, `support.function`                                           | blue (4)                                              |                                                                                                                                    |
| `variable`                                                                           | the foreground                                        |                                                                                                                                    |
| `variable.language` (`this`, `self`), `support.variable`                             | red (1)                                               |                                                                                                                                    |
| `entity.other.attribute-name`, `variable.other.property`                             | blue mixed 45% toward the foreground                  | so it is not read as a function                                                                                                    |
| `invalid`                                                                            | red                                                   |                                                                                                                                    |

Every text role reaches 4.5:1 on the background (WCAG AA), comments 3:1,
line numbers 2.2:1: a colour that does not is moved in lightness only, hue and
chroma kept, and a theme's own colour that reads is never touched. For each
hue the normal ANSI colour is taken when it reads, else the bright one. A slot
with no hue in a theme whose others have one, or a copy of an earlier slot, is given its canonical hue at the
theme's typical lightness and chroma. A theme that is grey throughout stays
grey, and keywords are told by weight instead.

A Neovim run in a terminal wears its own colorscheme; the theme reaches it
only as any terminal program's does (the `DEVHUB_THEME*` variables and
`theme.json`, above). DevHub no longer pushes a colorscheme into one.
