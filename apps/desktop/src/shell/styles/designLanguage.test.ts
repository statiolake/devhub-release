/**
 * The design language (`docs/design-language.md`) holds: every theme gives
 * every anchor the token layer asks for, the text tokens read at WCAG AA in
 * DevHub's own themes (and in the fallback `tokens.css` comes up in), and a
 * family moved onto the tokens does not grow its own colours and sizes
 * again.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { paletteVariables, isPaletteColor } from "../../ipc/palette";
import {
  contrast,
  hexOf,
  parseHex,
  normalizeHex,
} from "../../model/themes/color";
import { builtinThemes, shellPaletteOfTheme } from "../../model/themes/theme";

const SRC = join(__dirname, "..", "..");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");
const TOKENS = read("shell/styles/tokens.css");

/** The strength `tokens.css` gives an ink token (`--ink-secondary: 66%`). */
function strength(name: string): number {
  const found = new RegExp(`${name}:\\s*([0-9.]+)%;`, "u").exec(TOKENS);
  if (found === null) throw new Error(`tokens.css has no ${name}`);
  return Number(found[1]) / 100;
}

/** `color-mix(in srgb, ink amount, transparent)` over `ground`, as drawn. */
function over(ground: string, ink: string, amount: number): string {
  const g = parseHex(normalizeHex(ground));
  const i = parseHex(normalizeHex(ink));
  const at = (a: number, b: number) => a + (b - a) * amount;
  return hexOf({ r: at(g.r, i.r), g: at(g.g, i.g), b: at(g.b, i.b) });
}

/** The anchors the token layer is written over: what a theme must give. */
const ANCHORS = [
  "--canvas",
  "--chrome",
  "--surface",
  "--primary",
  "--accent",
  "--accent-ink",
  "--severity-error",
  "--severity-warning",
  "--severity-info",
  "--severity-hint",
];

describe("the token layer's anchors", () => {
  it("are each declared once in tokens.css, with a fallback for both appearances", () => {
    for (const name of ANCHORS) {
      const declared = TOKENS.match(new RegExp(`^\\s*${name}:`, "gmu")) ?? [];
      expect(declared, name).toHaveLength(1);
    }
    for (const name of ANCHORS.filter((one) => one.startsWith("--severity")))
      expect(TOKENS).toMatch(
        new RegExp(`${name}: light-dark\\(#[0-9a-f]{6}, #[0-9a-f]{6}\\);`, "u"),
      );
  });

  it("are given, every one and nothing else, by every built-in theme", () => {
    for (const theme of builtinThemes()) {
      const given = paletteVariables(shellPaletteOfTheme(theme));
      expect(
        given.map(([name]) => name).filter((name) => name.startsWith("--")),
        theme.name,
      ).toEqual(ANCHORS);
      for (const [name, value] of given)
        if (name.startsWith("--"))
          expect(isPaletteColor(value), `${theme.name} ${name}`).toBe(true);
    }
  });

  it("make the four severities readable on the surface in every built-in theme", () => {
    for (const theme of builtinThemes()) {
      const palette = shellPaletteOfTheme(theme);
      for (const severity of [
        palette.error,
        palette.warning,
        palette.info,
        palette.hint,
      ])
        expect(
          contrast(severity, palette.surface),
          `${theme.name} ${severity}`,
        ).toBeGreaterThanOrEqual(4.45);
    }
  });
});

describe("WCAG AA for the text tokens", () => {
  /** Each text token as drawn on the ground it is read on. */
  const texts = (p: {
    surface: string;
    chrome: string;
    ink: string;
    accent: string;
    accentInk: string;
    severities: readonly string[];
  }) => [
    ["primary on surface", p.ink, p.surface],
    ["primary on chrome", p.ink, p.chrome],
    [
      "secondary on surface",
      over(p.surface, p.ink, strength("--ink-secondary")),
      p.surface,
    ],
    [
      "secondary on chrome",
      over(p.chrome, p.ink, strength("--ink-secondary")),
      p.chrome,
    ],
    ["accent on surface", p.accent, p.surface],
    ["accent-ink on accent", p.accentInk, p.accent],
    ...p.severities.map((one) => [
      `severity ${one} on surface`,
      one,
      p.surface,
    ]),
    // The inline diagnostic: its severity on its own faint ground.
    ...p.severities.map((one) => [
      `severity ${one} on its wash`,
      one,
      over(p.surface, one, strength("--ink-severity-wash")),
    ]),
  ];

  for (const name of ["DevHub Dark", "DevHub Light"]) {
    it(`holds in ${name}`, () => {
      const theme = builtinThemes().find((one) => one.name === name);
      if (theme === undefined) throw new Error(`no theme ${name}`);
      const p = shellPaletteOfTheme(theme);
      for (const [what, ink, ground] of texts({
        ...p,
        severities: [p.error, p.warning, p.info, p.hint],
      }))
        expect(
          contrast(ink, ground),
          `${name}: ${what}`,
        ).toBeGreaterThanOrEqual(4.5);
    });
  }

  it("holds in the fallback tokens.css comes up in, both appearances", () => {
    const pair = (name: string): [string, string] => {
      const found = new RegExp(
        `${name}: light-dark\\((#[0-9a-f]{6}), (#[0-9a-f]{6})\\);`,
        "u",
      ).exec(TOKENS);
      if (found === null) throw new Error(`${name} is not a light-dark pair`);
      return [found[1], found[2]];
    };
    const severities = [
      "--severity-error",
      "--severity-warning",
      "--severity-info",
      "--severity-hint",
    ].map(pair);
    const surface = pair("--surface");
    const accent = pair("--accent");
    const accentInk = pair("--accent-ink");
    for (const side of [0, 1] as const) {
      // The fallback ink is black or white at 85%.
      const ink = over(surface[side], side === 0 ? "#000000" : "#ffffff", 0.85);
      for (const [what, text, ground] of texts({
        surface: surface[side],
        chrome: surface[side],
        ink,
        accent: accent[side],
        accentInk: accentInk[side],
        severities: severities.map((one) => one[side]),
      }))
        expect(
          contrast(text, ground),
          `${side === 0 ? "light" : "dark"}: ${what}`,
        ).toBeGreaterThanOrEqual(4.5);
    }
  });
});

/**
 * The families moved onto the design language (`docs/design-language.md`,
 * "Migration"): their stylesheets name no colour, and no type size,
 * spacing, radius or duration of their own — only the tokens. A hairline
 * (1px) and a focus edge or half step (2px) are the only lengths written
 * out. A family is added here when it is migrated, so the list only grows.
 */
const MIGRATED = [
  // A. The Editor
  "editor/page/editor.css",
  "editor/monaco/view.css",
  // B. The shell: pickers, sheets, dialogs, notices, the Sidebar, the
  // title bar, tooltips, the right area's chrome
  "shell/styles/macos.css",
  "shell/styles/shell.css",
  "shell/styles/toast.css",
  "shell/styles/reorder.css",
  "shell/side/side.css",
  "shell/sidebar/sidebarPage.css",
  "shell/tooltip/tooltipPage.css",
  "shell/picker/picker.css",
  "shell/completion/completionMenu.css",
  "shell/window/document.css",
  "shell/components/tabStrip/tabStrip.css",
  // C. The Agent conversation and the Orchestrator
  "shell/conversation/conversation.css",
  "shell/agents/smartButtons.css",
  "shell/agents/orchestrator.css",
  "shell/agents/agentsPage.css",
  // D. Settings
  "settings/settings.css",
  // E. The terminal's chrome, the Task Manager, the token manager, the
  // grid, the pane page, the window background, the phone's page and the
  // extension pages (the tmux surfaces are to be deleted)
  "shell/terminal/terminal.css",
  "taskManager/taskManager.css",
  "tokenManager/tokenManager.css",
  "shell/grid/grid.css",
  "shell/pane/panePage.css",
  "shell/styles/windowBackground.css",
  "web/web.css",
  "editor/page/extensionPage/page.css",
];

/** The declarations a stylesheet may not write a literal in. */
const GUARDED =
  /^(font-size|border(?:-[a-z]+)*-radius|padding(?:-[a-z]+)*|margin(?:-[a-z]+)*|gap|row-gap|column-gap|outline-offset|box-shadow|letter-spacing|transition(?:-duration)?)$/u;

function violations(css: string): string[] {
  const out: string[] = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//gu, "");
  for (const declaration of text.matchAll(
    /(?:^|[;{])\s*([a-z-]+)\s*:\s*([^;{}]+)/gu,
  )) {
    const [, property, value] = declaration;
    if (property.startsWith("--")) continue;
    if (/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/iu.test(value))
      out.push(`${property}: ${value.trim()} (a colour)`);
    if (!GUARDED.test(property)) continue;
    for (const [, n] of value.matchAll(/(-?[0-9.]+)px\b/gu))
      if (![0, 1, 2].includes(Math.abs(Number(n))))
        out.push(`${property}: ${value.trim()} (${n}px)`);
    if (property === "font-size" && /[0-9]px\b/u.test(value))
      out.push(`${property}: ${value.trim()} (a type size)`);
    if (property.startsWith("transition") && /\b[0-9.]+m?s\b/u.test(value))
      out.push(`${property}: ${value.trim()} (a duration)`);
  }
  return out;
}

describe("a migrated family keeps to the tokens", () => {
  for (const file of MIGRATED)
    it(`${file} names no colour, size, spacing, radius or duration of its own`, () => {
      expect(violations(read(file))).toEqual([]);
    });

  // A token that is named but declared nowhere draws nothing: the value
  // falls back to what is inherited, silently (`--ink`, `--text-secondary`,
  // `--chrome-raised` and `--label` did). Every custom property a migrated
  // sheet reads is declared in a stylesheet, written by the page's code (a
  // literal name in the source), or one Monaco's own sheets declare.
  it("reads no custom property that nothing declares", () => {
    const sources = (dir: string, pattern: RegExp): string[] =>
      readdirSync(join(SRC, dir), { recursive: true, encoding: "utf8" })
        .filter((file) => pattern.test(file) && !/\.test\./u.test(file))
        .map((file) => readFileSync(join(SRC, dir, file), "utf8"));
    const declared = new Set<string>();
    for (const css of sources(".", /\.css$/u))
      for (const [, name] of css.matchAll(/(--[\w-]+)\s*:/gu))
        declared.add(name);
    // A name the code builds (`--devhub-editor-role-${role}`) is its prefix.
    const prefixes = ["--vscode-"];
    for (const code of sources(".", /\.tsx?$/u)) {
      for (const [, name] of code.matchAll(/["'`](--[\w-]+)/gu))
        declared.add(name);
      for (const [, prefix] of code.matchAll(/`(--[\w-]+-)\$\{/gu))
        prefixes.push(prefix);
    }
    const undeclared = MIGRATED.flatMap((file) =>
      [...read(file).matchAll(/var\((--[\w-]+)/gu)]
        .map(([, name]) => name)
        .filter(
          (name) =>
            !declared.has(name) &&
            !prefixes.some((prefix) => name.startsWith(prefix)),
        )
        .map((name) => `${file}: ${name}`),
    );
    expect([...new Set(undeclared)]).toEqual([]);
  });

  it("the guard sees what it guards", () => {
    expect(
      violations(
        ".a { color: #fff; padding: 4px 1px; font-size: 12px; transition: opacity 120ms ease; margin: 0 2px; }",
      ),
    ).toEqual([
      "color: #fff (a colour)",
      "padding: 4px 1px (4px)",
      "font-size: 12px (12px)",
      "font-size: 12px (a type size)",
      "transition: opacity 120ms ease (a duration)",
    ]);
  });
});

describe("the completion's kind colours", () => {
  it("the selected row keeps every kind's colour Monaco gives the others", () => {
    const monaco = readFileSync(
      join(
        SRC,
        "..",
        "node_modules/monaco-editor/esm/vs/editor/contrib/symbolIcons/browser/symbolIcons.css",
      ),
      "utf8",
    );
    const pairs = (css: string, focused: boolean) =>
      [
        ...css.matchAll(
          focused
            ? /\.monaco-list-row\.focused\s+\.codicon\.codicon-symbol-([a-z-]+)\s*\{\s*color:\s*var\((--vscode-symbolIcon-[A-Za-z]+)\);/gu
            : /\.codicon-symbol-([a-z-]+)\s*\{\s*color:\s*var\((--vscode-symbolIcon-[A-Za-z]+)\);/gu,
        ),
      ].map((found) => `${found[1]} ${found[2]}`);
    const given = pairs(monaco, false);
    expect(given.length).toBeGreaterThan(20);
    expect(pairs(read("editor/page/editor.css"), true)).toEqual(given);
  });
});
