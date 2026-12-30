/** The guard of the design language (`docs/design-language.md`, "The guard"). */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { paletteVariables, isPaletteColor } from "../../model/palette";
import { contrast, paintedOn, oklchOf } from "../../model/themes/color";
import { builtinThemes, shellPaletteOfTheme } from "../../model/themes/theme";
import { isTestSupport } from "../../model/testSupport.testKit";
import {
  declaredTokens,
  readSheet,
  stylesheets,
  rulesOf,
  uncommented,
} from "../../../test/sheet";

const SRC = join(__dirname, "..", "..");
const read = (path: string) => readSheet(join(SRC, path));
const FILES = readdirSync(SRC, { recursive: true, encoding: "utf8" });
const SHEETS = FILES.filter((file) => /\.css$/u.test(file));
const TOKENS = read("shell/styles/tokens.css");

/** `--ink-secondary: 66%`: 0.66. */
function strength(name: string): number {
  const found = new RegExp(`${name}:\\s*([0-9.]+)%;`, "u").exec(TOKENS);
  if (found === null) throw new Error(`tokens.css has no ${name}`);
  return Number(found[1]) / 100;
}

/** `color-mix(in srgb, ink amount, transparent)` over `ground`, as drawn. */
const over = (ground: string, ink: string, amount: number) =>
  paintedOn(ink, ground, amount);

/** What a theme must give. */
const ANCHORS = [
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

/** `model/themes/meaningColours.ts`, whose test holds what they are. */
const MEANINGS = [
  "--status-working",
  "--status-waiting",
  "--status-idle",
  "--status-done",
  "--pinned",
  "--bond",
  "--group-1",
  "--group-2",
  "--group-3",
  "--group-4",
  "--group-5",
  "--group-6",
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

  it("are given, every one, with the colours that mean one thing and nothing else, by every built-in theme", () => {
    for (const theme of builtinThemes()) {
      const given = paletteVariables(shellPaletteOfTheme(theme));
      expect(
        given.map(([name]) => name).filter((name) => name.startsWith("--")),
        theme.name,
      ).toEqual([...ANCHORS, ...MEANINGS]);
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

describe("the frame is a step from the surface", () => {
  it("by at least 0.035 in OKLCH lightness, in every built-in theme", () => {
    for (const theme of builtinThemes()) {
      const palette = shellPaletteOfTheme(theme);
      expect(
        Math.abs(oklchOf(palette.chrome).l - oklchOf(palette.surface).l),
        theme.name,
      ).toBeGreaterThanOrEqual(0.035);
    }
  });
});

// `--tertiary` is not held to AA: it carries marks, placeholders and what is
// unavailable, never a sentence.
describe("WCAG AA for the text tokens", () => {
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
    // An inline diagnostic: its severity on its own faint ground.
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
      // As `tokens.css` mixes it: black or white at 85%.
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
 * The families on the tokens (`docs/design-language.md`, "What it guards"). 1px
 * (a hairline) and 2px (a focus edge, a half step) are the only lengths written
 * out.
 */
const MIGRATED = [
  "editor/page/editor.css",
  "editor/monaco/view.css",
  "shell/styles/macos.css",
  "shell/styles/shell.css",
  "shell/styles/toast.css",
  "shell/styles/reorder.css",
  "shell/styles/wait.css",
  "shell/pageHost/pageHost.css",
  "shell/sidebar/sidebarPage.css",
  "shell/tooltip/tooltipPage.css",
  "shell/picker/picker.css",
  "shell/window/document.css",
  "shell/window/floats.css",
  "shell/components/tabStrip/tabStrip.css",
  "shell/statusBar/statusBar.css",
  "shell/pageDrops/pageDrops.css",
  "shell/conversation/conversation.css",
  "shell/agents/smartButtons.css",
  "shell/agents/orchestrator.css",
  "shell/agents/agentsPage.css",
  "settings/settings.css",
  "shell/terminal/terminal.css",
  "shell/terminal/control/control.css",
  "taskManager/taskManager.css",
  "tokenManager/tokenManager.css",
  "shell/grid/grid.css",
  "shell/pane/panePage.css",
  "shell/styles/windowBackground.css",
  "web/web.css",
  "editor/page/extensionPage/page.css",
  "pageOverlay/pageOverlay.css",
];

const GUARDED =
  /^(font-size|border(?:-[a-z]+)*-radius|padding(?:-[a-z]+)*|margin(?:-[a-z]+)*|gap|row-gap|column-gap|outline-offset|box-shadow|letter-spacing|transition(?:-duration)?)$/u;

/**
 * Signals that play once and are no change of state: each is longer than any
 * state's change on purpose.
 */
const SIGNALS = [
  "browser-agent-ripple",
  "browser-agent-look",
  "orchestrator-node-arrive-light",
];

function violations(css: string): string[] {
  const out: string[] = [];
  const text = uncommented(css);
  for (const declaration of text.matchAll(
    /(?:^|[;{])\s*([a-z-]+)\s*:\s*([^;{}]+)/gu,
  )) {
    const [, property, value] = declaration;
    if (property.startsWith("--")) continue;
    if (/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/iu.test(value))
      out.push(`${property}: ${value.trim()} (a colour)`);
    if (/cubic-bezier\(/u.test(value))
      out.push(`${property}: ${value.trim()} (a curve)`);
    if (
      property === "animation" &&
      /\b[0-9.]+m?s\b/u.test(value) &&
      !/\binfinite\b/u.test(value) &&
      !SIGNALS.some((name) => value.includes(name))
    )
      out.push(`${property}: ${value.trim()} (a duration)`);
    if (property === "font" && /[0-9]px\b/u.test(value))
      out.push(`${property}: ${value.trim()} (a type size)`);
    if (!GUARDED.test(property)) continue;
    for (const [, n] of value.matchAll(/(-?[0-9.]+)px\b/gu))
      if (![0, 1, 2].includes(Math.abs(Number(n))))
        out.push(`${property}: ${value.trim()} (${n}px)`);
    if (property === "font-size" && /[0-9]px\b/u.test(value))
      out.push(`${property}: ${value.trim()} (a type size)`);
    if (
      property.startsWith("transition") &&
      /\b(?!0m?s\b)[0-9.]+m?s\b/u.test(value)
    )
      out.push(`${property}: ${value.trim()} (a duration)`);
  }
  return out;
}

describe("a migrated family keeps to the tokens", () => {
  for (const file of MIGRATED)
    it(`${file} names no colour, size, spacing, radius or duration of its own`, () => {
      expect(violations(read(file))).toEqual([]);
    });

  // `docs/design-language.md`, "Widths".
  it("no sheet writes a shared width out", () => {
    const shared = ["words", "notice", "list", "float", "picker"].map(
      (name) => new RegExp(`--${name}-width: (\\d+px);`, "u").exec(TOKENS)![1]!,
    );
    const wrong: string[] = [];
    for (const file of stylesheets(SRC)) {
      const css = uncommented(readSheet(file));
      // What a `clamp()` keeps is a least, one component's own.
      for (const [, property, value] of css.matchAll(
        /[;{]\s*((?:max-)?width)\s*:\s*([^;{}]+)/gu,
      ))
        if (
          value!
            .replace(/clamp\(.*$/su, "")
            .split(/[\s(),]+/u)
            .some((part) => shared.includes(part))
        )
          wrong.push(`${file}: ${property!}: ${value!.trim()}`);
    }
    expect(wrong).toEqual([]);
  });

  // `docs/design-language.md`, "Shape": migrated or not. `0` squares a corner
  // that joins another; `inherit` is a fill inside its track.
  it("no sheet and no code writes a radius of its own", () => {
    const wrong: string[] = [];
    for (const file of SHEETS) {
      const css = uncommented(read(file));
      for (const [, value] of css.matchAll(
        /border(?:-[a-z]+)*-radius\s*:\s*([^;{}]+)/gu,
      ))
        for (const part of value!.trim().split(/\s+/u))
          if (
            !/^(?:var\(--radius-(?:small|medium|large|pill)\)|0|inherit)$/u.test(
              part,
            )
          )
            wrong.push(`${file}: border-radius: ${value!.trim()}`);
    }
    for (const file of FILES.filter(
      (one) => /\.tsx?$/u.test(one) && !isTestSupport(one),
    ))
      for (const [, value] of read(file).matchAll(
        /borderRadius["']?\s*:\s*(["'`][^"'`]*["'`]|[0-9.]+)/gu,
      ))
        if (
          !/^["'`]var\(--radius-(?:small|medium|large|pill)\)["'`]$/u.test(
            value!,
          )
        )
          wrong.push(`${file}: borderRadius: ${value!}`);
    expect(wrong).toEqual([]);
  });

  // Read from the source, between a `<button` and its `</button>`. A waiting
  // card's answers say theirs by `data-key`.
  it("no button shows a key on its face", () => {
    const wrong: string[] = [];
    for (const file of FILES.filter(
      (one) => /\.tsx$/u.test(one) && !isTestSupport(one),
    ))
      for (const [button] of read(file).matchAll(
        /<button\b[\s\S]*?<\/button>/gu,
      ))
        if (/<kbd\b|mac-keycap|<Keycap\b/u.test(button))
          wrong.push(`${file}: ${button.slice(0, 80).replace(/\s+/gu, " ")}`);
    expect(wrong).toEqual([]);
  });

  // An icon font a page does not have draws an empty box, and only where
  // somebody happens to see it. A part is read in the sheet that imports it,
  // which is all that may (`frameParts/parts.css` lists whole sheets for the
  // frame's build, not parts).
  it("a sheet that draws with the codicons declares their font", () => {
    const drawing: string[] = [];
    const imported = (kind: RegExp, statement: RegExp) =>
      FILES.filter(
        (one) => kind.test(one) && !one.startsWith("frameParts"),
      ).flatMap((one) =>
        [...readFileSync(join(SRC, one), "utf8").matchAll(statement)].map(
          ([, path]) => join(dirname(one), path!),
        ),
      );
    const parts = new Set(imported(/\.css$/u, /^@import "(\.[^"]+)";$/gmu));
    for (const sheet of imported(/\.tsx?$/u, /^import "(\.[^"]+\.css)";$/gmu))
      if (sheet !== join("shell", "styles", "tokens.css"))
        expect(parts, `${sheet} is a part, and a page's own`).not.toContain(
          sheet,
        );
    for (const file of SHEETS) {
      if (parts.has(file) || file === join("frameParts", "parts.css")) continue;
      const css = uncommented(read(file));
      const faces = [...css.matchAll(/@font-face\s*\{([^}]*)\}/gu)]
        .map(([, body]) => body!)
        .filter((body) => /font-family:\s*"?codicon"?\s*;/u.test(body));
      const rules = css.replace(/@font-face\s*\{[^}]*\}/gu, "");
      if (!/\bfont(?:-family)?\s*:[^;}]*\bcodicon\b/u.test(rules)) continue;
      drawing.push(file);
      expect(faces, `${file} declares the codicons' font`).toHaveLength(1);
      const url = /url\("([^"]+)"\)/u.exec(faces[0]!)?.[1] ?? "";
      expect(existsSync(join(SRC, dirname(file), url)), url).toBe(true);
    }
    expect(drawing).toContain("shell/styles/macos.css");
  });

  // `.mac-sash`: a site places it and sizes it and draws nothing. An
  // extension's page has the handle's own class and no site's, so the frame's
  // sheet places it there.
  it("only the one resize handle shows the resize cursor", () => {
    const placing = ["shell/styles/buttons.css", "frameParts/frame.css"];
    const wrong: string[] = [];
    for (const file of SHEETS) {
      const css = readFileSync(join(SRC, file), "utf8");
      for (const { selector, body } of rulesOf(css)) {
        if (!/cursor\s*:\s*(?:col|row|ew|ns|nesw|nwse)-resize/u.test(body))
          continue;
        const owned = selector
          .split(",")
          .every((one) =>
            /^(?:\.mac-sash\[data-axis="(?:row|column)"\]|body\.is-resizing-[\w-]+)$/u.test(
              one.trim(),
            ),
          );
        if (
          !owned ||
          (file !== "shell/styles/buttons.css" && /mac-sash/u.test(selector))
        )
          wrong.push(`${file}: ${selector}`);
      }
      if (!placing.includes(file) && /\.mac-sash\b/u.test(uncommented(css)))
        wrong.push(`${file}: styles .mac-sash`);
    }
    expect(wrong).toEqual([]);
  });

  // One that is declared nowhere falls back to what is inherited, silently.
  // Declared is: in a stylesheet, by the page's code (a literal name in the
  // source), or in Monaco's own sheets.
  it("reads no custom property that nothing declares", () => {
    const sources = (dir: string, pattern: RegExp): string[] =>
      readdirSync(join(SRC, dir), { recursive: true, encoding: "utf8" })
        .filter((file) => pattern.test(file) && !isTestSupport(file))
        .map((file) => readFileSync(join(SRC, dir, file), "utf8"));
    const declared = new Set<string>();
    for (const css of sources(".", /\.css$/u))
      for (const [, name] of css.matchAll(/(--[\w-]+)\s*:/gu))
        declared.add(name);
    // `--devhub-editor-role-${role}` counts by its prefix.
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
        ".a { color: #fff; padding: 4px 1px; font-size: 12px; transition: opacity 120ms ease; margin: 0 2px; animation: in 140ms cubic-bezier(0, 0, 1, 1); animation: spin 1s linear infinite; }",
      ),
    ).toEqual([
      "color: #fff (a colour)",
      "padding: 4px 1px (4px)",
      "font-size: 12px (12px)",
      "font-size: 12px (a type size)",
      "transition: opacity 120ms ease (a duration)",
      "animation: in 140ms cubic-bezier(0, 0, 1, 1) (a curve)",
      "animation: in 140ms cubic-bezier(0, 0, 1, 1) (a duration)",
    ]);
  });
});

function declarations(css: string): (readonly [string, string])[] {
  const text = uncommented(css);
  return [...text.matchAll(/(?:^|[;{])\s*([a-z-]+)\s*:\s*([^;{}]+)/gu)].map(
    (one) => [one[1]!, one[2]!.replace(/\s+/gu, " ").trim()] as const,
  );
}

/** Each sheet that has such a fault is said, with what it holds. */
function none(
  kind: string,
  faults: (css: string, file: string) => string[],
  skip: readonly string[] = [],
): void {
  const wrong = MIGRATED.filter((file) => !skip.includes(file)).flatMap(
    (file) =>
      faults(read(file), file).map((fault) => `${file}, ${kind}: ${fault}`),
  );
  expect(wrong).toEqual([]);
}

/** An elevation, the drop mark's edge, or a ring or line of 1–2px (`--hairline` is 1) in one colour. */
const RING =
  /^(?:none|var\(--elevation-[a-z-]+\)|var\(--drop-edge\)|(?:inset )?(?:(?:-?[012](?:px)?|var\(--hairline\)|calc\(-1 \* var\(--hairline\)\)) ){2,3}(?:(?:[12]px|var\(--hairline\)) )?(?:var\([^()]*\)|color-mix\((?:[^()]|\([^()]*\))*\)|transparent))$/u;

function lineFaults(css: string): string[] {
  const out: string[] = [];
  for (const [property, value] of declarations(css)) {
    if (property.startsWith("--")) continue;
    if (/\bdashed\b/u.test(value)) out.push(`${property}: ${value} (dashed)`);
    if (/--line-strong\b/u.test(value))
      out.push(`${property}: ${value} (--line-strong)`);
    if (/^border(?:-[a-z]+)*$/u.test(property) && !property.includes("radius"))
      for (const [, n] of value.matchAll(/([0-9.]+)px\b/gu))
        if (Number(n) > 2) out.push(`${property}: ${value} (${n!}px wide)`);
    if (property === "box-shadow" && !RING.test(value))
      out.push(`${property}: ${value} (not an elevation or a ring)`);
  }
  return out;
}

/**
 * The lines the language names for one role each, by the sheet that draws them
 * (`docs/design-language.md`, "Every line there is"): the plan's own, and the
 * mark of a pane an Agent acts on with its tab's. And two marks over a web
 * page, whose ground is anyone's: the box round what an Agent acts on, and a
 * pin.
 */
const NAMED_LINES: Readonly<Record<string, readonly string[]>> = {
  "shell/agents/orchestrator.css": [
    "stroke: var(--line-strong) (--line-strong)",
    "border-style: dashed (dashed)",
    "box-shadow: inset 0 0 0 var(--hairline) var(--node-inner), 0 0 0 calc(2px + var(--hairline)) var(--node-ring) (not an elevation or a ring)",
    "box-shadow: inset 0 0 0 var(--hairline) var(--node-call), 0 0 0 calc(2px + var(--hairline)) var(--selection-focused) (not an elevation or a ring)",
  ],
  "pageOverlay/pageOverlay.css": [
    "box-shadow: 0 0 0 2px color-mix(in srgb, var(--over-page-agent) 70%, transparent), 0 0 0 var(--space-1) color-mix(in srgb, var(--over-page-agent) 18%, transparent) (not an elevation or a ring)",
    "box-shadow: 0 0 0 2px var(--over-page-ink), 0 1px 2px var(--over-page-shadow) (not an elevation or a ring)",
  ],
  "shell/pane/panePage.css": [
    "box-shadow: 0 0 0 2px var(--touch), var(--touch-glow) (not an elevation or a ring)",
    "box-shadow: 0 0 0 var(--hairline) var(--focus-ring), 0 0 0 calc(var(--hairline) + 2px) var(--touch), var(--touch-glow) (not an elevation or a ring)",
  ],
  "shell/components/tabStrip/tabStrip.css": [
    "box-shadow: inset 0 -2px 0 var(--touch), inset 0 calc(-1 * var(--space-2)) var(--space-3) calc(-1 * var(--space-2)) var(--touch) (not an elevation or a ring)",
  ],
};

function heightFaults(css: string): string[] {
  return declarations(css)
    .filter(([property]) =>
      /^(?:height|min-height|line-height)$/u.test(property),
    )
    .filter(
      ([, value]) =>
        /[0-9]px\b/u.test(value.replace(/\b0px\b/gu, "")) ||
        /^[0-9.]*[1-9][0-9.]*$/u.test(value),
    )
    .map(([property, value]) => `${property}: ${value}`);
}

function stateFaults(css: string): string[] {
  const out: string[] = [];
  for (const { selector, body } of rulesOf(css)) {
    if (!/:(?:hover|active|focus-visible)\b/u.test(selector)) continue;
    if (/(?:^|;)\s*(?:background(?:-color)?|outline)\s*:/u.test(body))
      out.push(selector);
  }
  return out;
}

/** A type size that is not the scale's: `em`, `%`, `rem`, a sum. */
function sizeFaults(css: string): string[] {
  return declarations(css)
    .filter(([property]) => property === "font-size")
    .filter(
      ([, value]) =>
        !/^(?:var\(--(?:text|icon-size)[a-z-]*\)|inherit|0)$/u.test(value),
    )
    .map(([property, value]) => `${property}: ${value}`);
}

/** A weight that is not one of the three: a number, `bold`, `bolder`. */
function weightFaults(css: string): string[] {
  return declarations(css)
    .filter(([property]) => property === "font-weight")
    .filter(([, value]) => !/^(?:var\(--weight-[a-z]+\)|inherit)$/u.test(value))
    .map(([property, value]) => `${property}: ${value}`);
}

function capsFaults(css: string): string[] {
  return declarations(css)
    .filter(
      ([property, value]) =>
        (property === "text-transform" && !/^(?:none|inherit)$/u.test(value)) ||
        (property === "font-variant-caps" && value !== "normal"),
    )
    .map(([property, value]) => `${property}: ${value}`);
}

function trackingFaults(css: string): string[] {
  return declarations(css)
    .filter(
      ([property, value]) =>
        property === "letter-spacing" && !/^(?:normal|0|inherit)$/u.test(value),
    )
    .map(([property, value]) => `${property}: ${value}`);
}

/**
 * How many custom properties `tokens.css` declares. A token is added by taking
 * one away, or by raising this where the design language gains a fact.
 */
const TOKEN_BOUND = 180;

describe("the language stays small", () => {
  // `NAMED_LINES` are named, not counted. A control's edge (`--line-strong`) is
  // the primitives'.
  it("lines have roles", () => {
    none(
      "lines",
      (css, file) =>
        lineFaults(css).filter(
          (one) => !(NAMED_LINES[file] ?? []).includes(one),
        ),
      ["shell/styles/macos.css"],
    );
  });

  it("a height is a token's", () => {
    none("heights", heightFaults);
  });

  // The primitives say what hover, press and focus look like.
  it("a migrated sheet states no state", () => {
    none("states", stateFaults, ["shell/styles/macos.css"]);
  });

  // `docs/design-language.md`, "Type and icons".
  it("a type size is the scale's", () => {
    none("sizes", sizeFaults);
  });

  it("a weight is one of the three", () => {
    none("weights", weightFaults);
  });

  it("nothing is upper-cased", () => {
    none("caps", capsFaults);
  });

  it("nothing is letter-spaced", () => {
    none("tracking", trackingFaults);
  });

  it("the guard sees a size, a weight, capitals and tracking", () => {
    const css =
      ".a { font-size: 0.9em; font-size: var(--text-small); font-weight: 600; font-weight: var(--weight-medium); text-transform: uppercase; letter-spacing: 0.04em; }";
    expect(sizeFaults(css)).toEqual(["font-size: 0.9em"]);
    expect(weightFaults(css)).toEqual(["font-weight: 600"]);
    expect(capsFaults(css)).toEqual(["text-transform: uppercase"]);
    expect(trackingFaults(css)).toEqual(["letter-spacing: 0.04em"]);
  });

  it("tokens.css declares no more tokens than it did", () => {
    expect(declaredTokens(TOKENS).length).toBeLessThanOrEqual(TOKEN_BOUND);
  });
});

describe("one status bar", () => {
  it("only the shell's status bar draws a status item, and only the window mounts it", () => {
    const outside = (needle: RegExp) =>
      FILES.filter(
        (file) =>
          /\.(?:tsx?|css)$/u.test(file) &&
          !isTestSupport(file) &&
          !file.startsWith("shell/statusBar/") &&
          needle.test(readFileSync(join(SRC, file), "utf8")),
      );
    expect(outside(/status-bar-item/u)).toEqual([]);
    expect(
      // An element, and not the wire's type of the name as a type argument.
      outside(/(?<![\w$])<StatusBar(?=[\s/>])/u),
    ).toEqual(["shell/window/ShellDocument.tsx"]);
  });

  it("no sheet outside it places or sizes a status line of its own", () => {
    const faults: string[] = [];
    for (const file of SHEETS) {
      if (file.startsWith("shell/statusBar/")) continue;
      for (const { selector, body } of rulesOf(
        readFileSync(join(SRC, file), "utf8"),
      ))
        if (
          /statusbar|statusline|status-line|page-status/iu.test(selector) &&
          /(?:^|[;\s])(?:position|height|min-height)\s*:/u.test(body)
        )
          faults.push(`${file}: ${selector}`);
    }
    expect(faults).toEqual([]);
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
    const pairs = (css: string) =>
      [
        ...css.matchAll(
          /\.codicon-symbol-([a-z-]+)\s*\{\s*color:\s*var\((--vscode-symbolIcon-[A-Za-z]+)\);/gu,
        ),
      ].map((found) => `${found[1]} ${found[2]}`);
    const given = pairs(monaco);
    expect(given.length).toBeGreaterThan(20);
    const focused =
      /\.monaco-list-row\.focused\s+\.codicon \{((?:\s*&\.[^{}]*\{[^{}]*\})+)\s*\}/u.exec(
        read("editor/page/editor.css"),
      )?.[1];
    expect(pairs(focused ?? "")).toEqual(given);
  });
});

describe("no state changes what an item measures", () => {
  /** Where the selection, the pointer or the keys are, or what is unread. */
  const STATE =
    /\[aria-(?:selected|current|checked|pressed)|\[data-(?:current|selected|active|on|unread)\b|:(?:hover|active|checked|focus(?:-visible|-within)?)\b|[.-](?:is-)?(?:selected|current|active|unread)\b/u;
  /** What gives type its width. */
  const TYPE =
    /^(?:font|font-weight|font-size|font-family|font-stretch|font-style|font-variation-settings|letter-spacing|word-spacing|text-transform)$/u;

  /** Its selector and the property. */
  function measureFaults(css: string): string[] {
    const out: string[] = [];
    for (const { selector, body } of rulesOf(css)) {
      if (!STATE.test(selector)) continue;
      for (const [property] of declarations(`{${body}}`))
        if (TYPE.test(property)) out.push(`${selector} { ${property} }`);
    }
    return out;
  }

  // An unseen entry of the notices' history keeps the notice's medium summary:
  // it is a block as wide as the history, not one of a set the selection moves
  // over.
  const KEPT = [
    "shell/styles/toast.css: .notice-history-entry:not([data-unread]) > .toast-summary { font-weight }",
  ];

  it("no rule under a state sets a weight, a size, a face or a spacing of type", () => {
    const faults = [...SHEETS]
      .sort()
      .flatMap((file) =>
        measureFaults(read(file)).map((fault) => `${file}: ${fault}`),
      );
    expect(faults).toEqual(KEPT);
  });

  it("sees a weight on the selected, the hovered and the unread, and none at rest", () => {
    expect(
      measureFaults(
        '.tab[aria-selected="true"] { color: red; font-weight: var(--weight-medium); } .row:hover .title { letter-spacing: 0; } .row.is-unread .label { font: inherit; } .tab:has(.tab-unread) .label { font-weight: var(--weight-medium); } .title { font-weight: var(--weight-semibold); } .button[data-kind="primary"] { font-weight: var(--weight-medium); }',
      ),
    ).toEqual([
      '.tab[aria-selected="true"] { font-weight }',
      ".row:hover .title { letter-spacing }",
      ".row.is-unread .label { font }",
      ".tab:has(.tab-unread) .label { font-weight }",
    ]);
  });
});

describe("rounded shapes never touch (`docs/design-language.md`, Shape)", () => {
  const EDITOR = read("editor/page/editor.css");
  const LOAD = read("editor/monaco/load.ts");
  const space1 = Number(/--space-1:\s*(\d+)px;/u.exec(TOKENS)?.[1]);

  it("the completion menu's padding and its details' gap are `--space-1`, in the sheet and in Monaco's pixels", () => {
    expect(Number(/export const MENU_SPACE = (\d+);/u.exec(LOAD)?.[1])).toBe(
      space1,
    );
    const menu =
      /\.devhub-editor-page \.monaco-editor \.suggest-widget \{([^}]*)\}/u.exec(
        EDITOR,
      )?.[1] ?? "";
    expect(menu).toContain(
      "border-block: var(--space-1) solid transparent !important;",
    );
    const row =
      /\.devhub-editor-page \.monaco-editor \.suggest-widget \.monaco-list-row \{([^}]*)\}/u.exec(
        EDITOR,
      )?.[1] ?? "";
    expect(row).toContain("left: var(--space-1);");
    expect(row).toContain("width: calc(100% - 2 * var(--space-1));");
  });

  it("the command line's completion menu hangs below its field, `--space-1` clear, by the field's measured depth", () => {
    const menu =
      /\.devhub-editor-cmdline \.monaco-editor \.suggest-widget \{([^}]*)\}/u.exec(
        EDITOR,
      )?.[1] ?? "";
    expect(menu).toContain(
      "margin-top: calc(var(--cmdline-menu-drop, 0px) + var(--space-1));",
    );
    expect(read("editor/page/CommandLine.tsx")).toMatch(
      /setProperty\("--cmdline-menu-drop"/u,
    );
  });

  it("a float's widest is `--float-width`: every completion menu, the details panel and the dialog", () => {
    const width = Number(/--float-width:\s*(\d+)px;/u.exec(TOKENS)?.[1]);
    expect(width).toBeGreaterThan(0);
    expect(
      Number(/DETAILS_WIDTH = \{ min: \d+, max: (\d+) \}/u.exec(LOAD)?.[1]),
    ).toBe(width);
    const menu =
      /\.devhub-editor-page \.monaco-editor \.suggest-widget \{([^}]*)\}/u.exec(
        EDITOR,
      )?.[1] ?? "";
    expect(menu).toContain("width: min(var(--float-width), 100%) !important;");
    expect(menu).not.toMatch(/(?:min|max)-width:|width: auto/u);
    const sheet = uncommented(EDITOR);
    const widths = [
      ...sheet.matchAll(/([^{}]*\.suggest-widget\s*)\{([^}]*)\}/gu),
    ].filter(([, , body]) =>
      /(?:^|[\s;])(?:min-|max-)?width:/u.test(body ?? ""),
    );
    expect(
      widths.map(([, selector]) =>
        (selector ?? "").replace(/\s+/gu, " ").trim(),
      ),
    ).toEqual([".devhub-editor-page .monaco-editor .suggest-widget"]);
    expect(read("shell/styles/macos.css")).toContain(
      "width: min(var(--float-width), calc(100vw - 2 * var(--gutter)));",
    );
  });

  it("every picker is one width, set aside for a preview whether or not one comes", () => {
    expect(TOKENS).toMatch(/--picker-width:\s*960px;/u);
    expect(TOKENS).not.toMatch(/--picker-width-/u);
    const css = read("shell/styles/macos.css");
    expect(css).not.toMatch(/--picker-width-/u);
    const sheet = css.slice(
      css.indexOf(".picker {"),
      css.indexOf("/* A row that cannot be chosen"),
    );
    expect(TOKENS).toContain(
      "--panel-width: min(var(--picker-width), calc(100vw - 2 * var(--gutter)));",
    );
    const one = "width: var(--panel-width);";
    const rule = (selector: string) => {
      const at = sheet.indexOf(`${selector} {`);
      expect(at).toBeGreaterThanOrEqual(0);
      return sheet.slice(at, sheet.indexOf("}", at));
    };
    // The class alone has no ground.
    for (const one of ["Panel.tsx", "Picker.tsx"])
      expect(read(`shell/components/shell/${one}`), one).toContain(
        "{...panelSheet(anchor, ",
      );
    // The layer gives a sheet its width.
    expect(rule(".picker-layer > .picker")).toContain(one);
    expect(rule(".picker.has-preview")).not.toMatch(/\bwidth:/u);
    expect(sheet).not.toMatch(
      /(?:max-|min-)?width:\s*(?:max|fit|min)-content/u,
    );
    // The command line is a picker too.
    const line = /\.devhub-editor-cmdline \{([^}]*)\}/u.exec(EDITOR)?.[1] ?? "";
    expect(line).toContain(one);
  });

  it("the command line is the list alone: no preview widens it", () => {
    expect(EDITOR).not.toMatch(/devhub-editor-cmdline\[data-preview\]/u);
    expect(EDITOR).not.toMatch(/devhub-editor-cmdline-about/u);
    expect(read("editor/page/CommandLine.tsx")).not.toMatch(/data-preview/u);
  });
});

/**
 * `docs/design-language.md`, "The book". What it writes itself is what a figure
 * stands in.
 */
describe("the design book says no look of its own", () => {
  const BOOK = join(SRC, "../../../docs/design/book");
  const plain = (css: string) => css.replace(/\/\*.*?\*\//gsu, "");
  const own = (name: string) => readFileSync(join(BOOK, name), "utf8");
  const pages = readdirSync(BOOK).filter((name) => name.endsWith(".html"));
  const COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|okl(?:ch|ab))a?\(/iu;
  const rules = [
    ...plain(own("book.css")).matchAll(/([^{};]+)\{([^{}]*)\}/gu),
  ].map(([, head, body]) => ({
    head: head!.replace(/\s+/gu, " ").trim(),
    said: body!
      .split(";")
      .map((one) => one.trim())
      .filter((one) => one !== ""),
  }));

  it("has no sheet but its own page's and what `pnpm book` writes", () => {
    expect(
      readdirSync(BOOK).filter((name) => name.endsWith(".css")),
      "a second sheet of parts or tokens: import the app's in book.css",
    ).toEqual(["book.css", "drawn.css"]);
    for (const name of pages)
      expect(
        [...own(name).matchAll(/<link[^>]*href="([^"]+)"/gu)].map(
          ([, href]) => href,
        ),
        name,
      ).toEqual(["book.css", "drawn.css"]);
  });

  it("imports sheets that are there: a page opened from disk says nothing of one that is not", () => {
    const imports = [...own("book.css").matchAll(/@import "([^"]+)"/gu)];
    expect(imports.length).toBeGreaterThan(0);
    expect(
      imports
        .map(([, path]) => path!)
        .filter((path) => !existsSync(join(BOOK, path))),
    ).toEqual([]);
  });

  it("writes a colour only for what is not the interface: a terminal's, the syntax's, a web page's, do and don't", () => {
    const written = rules.flatMap(({ head, said }) =>
      said
        .filter((one) => COLOUR.test(one))
        .filter((one) => !/^--(?:t-\w+|s-\w+|do|dont):/u.test(one))
        .filter(() => !head.startsWith(".page-mock"))
        .map((one) => `book.css ${head} { ${one} }`),
    );
    for (const name of pages) {
      const page = own(name);
      const styled = [
        ...page.matchAll(/style="([^"]*)"|<style>(.*?)<\/style>/gsu),
      ];
      for (const [, inline, sheet] of styled)
        if (COLOUR.test(inline ?? sheet!))
          written.push(`${name} ${(inline ?? sheet!).trim()}`);
    }
    expect(written, "a colour is a token of the app's tokens.css").toEqual([]);
  });

  it("gives a token of the app's no value of its own", () => {
    const theirs = new Set(
      [...TOKENS.matchAll(/^\s*(--[\w-]+):/gmu)].map(([, name]) => name),
    );
    const again = rules.flatMap(({ head, said }) =>
      said
        .map((one) => one.split(":")[0]!)
        // The ground a part stands on is for the surface to say.
        .filter((name) => theirs.has(name) && name !== "--ground")
        .map((name) => `${head} { ${name} }`),
    );
    expect(again).toEqual([]);
  });

  it("only places a part of the app's: how one looks is said in its sheet", () => {
    const theirs = new Set(
      stylesheets(SRC).flatMap((path) =>
        [
          ...plain(readFileSync(path, "utf8")).matchAll(/\.([a-z][\w-]*)/giu),
        ].map(([, name]) => name!),
      ),
    );
    const PLACES =
      /^(?:position|inset|top|right|bottom|left|(?:min-|max-)?(?:width|height)|margin|padding|flex|display|gap|overflow|transform|animation|z-index|contain|isolation|align|justify)(?:-[a-z-]+)?:/u;
    // A frame between two states, and the selected row Monaco's own script
    // colours with the token named.
    const HELD = [
      "opacity: 0.6",
      "background: var(--vscode-editorSuggestWidget-selectedBackground)",
    ];
    const dressed = rules
      // A "don't" is the part with what is wrong put on it.
      .filter(({ head }) => !head.includes("[data-wrong"))
      .filter(({ head }) =>
        [
          ...head
            .replace(/:not\([^()]*\)/gu, "")
            .matchAll(/\.([a-z][\w-]*)/giu),
        ].some(([, name]) => theirs.has(name!)),
      )
      .flatMap(({ head, said }) =>
        said
          .filter((one) => !PLACES.test(one) && !HELD.includes(one))
          .map((one) => `${head} { ${one} }`),
      );
    expect(dressed).toEqual([]);
  });
});
