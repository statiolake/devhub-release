/**
 * The design language (`docs/design-language.md`) holds: every theme gives
 * every anchor the token layer asks for, the text tokens read at WCAG AA in
 * DevHub's own themes (and in the fallback `tokens.css` comes up in), and a
 * family moved onto the tokens does not grow its own colours and sizes
 * again.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { paletteVariables, isPaletteColor } from "../../model/palette";
import { contrast, paintedOn, oklchOf } from "../../model/themes/color";
import { builtinThemes, shellPaletteOfTheme } from "../../model/themes/theme";
import { isTestSupport } from "../../model/testSupport.testKit";
import { readSheet, stylesheets } from "../../../test/sheet";

const SRC = join(__dirname, "..", "..");
const read = (path: string) => readSheet(join(SRC, path));
const TOKENS = read("shell/styles/tokens.css");

/** The strength `tokens.css` gives an ink token (`--ink-secondary: 66%`). */
function strength(name: string): number {
  const found = new RegExp(`${name}:\\s*([0-9.]+)%;`, "u").exec(TOKENS);
  if (found === null) throw new Error(`tokens.css has no ${name}`);
  return Number(found[1]) / 100;
}

/** `color-mix(in srgb, ink amount, transparent)` over `ground`, as drawn. */
const over = (ground: string, ink: string, amount: number) =>
  paintedOn(ink, ground, amount);

/** The anchors the token layer is written over: what a theme must give. */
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

/**
 * The colours that mean one thing, which a theme gives at its own tone
 * (`model/themes/meaningColours.ts`, whose test holds what they are).
 */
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
  // A pane is a card on the chrome, and the step between the two grounds is
  // all that draws it: no built-in theme may give a chrome closer to its
  // surface than this.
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

// `--tertiary` is deliberately not held to AA below: it carries marks,
// placeholders and what is unavailable, never a sentence.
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
 * "What it guards"): their stylesheets name no colour, and no type size,
 * spacing, radius or duration of their own — only the tokens. A hairline
 * (1px) and a focus edge or half step (2px) are the only lengths written
 * out. A family is added here when it is migrated, so the list only grows.
 */
const MIGRATED = [
  // A. The Editor
  "editor/page/editor.css",
  "editor/monaco/view.css",
  // B. The shell: pickers, sheets, dialogs, notices, the Sidebar, the
  // title bar, tooltips, the page host's chrome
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
  "shell/terminal/control/control.css",
  "taskManager/taskManager.css",
  "tokenManager/tokenManager.css",
  "shell/grid/grid.css",
  "shell/pane/panePage.css",
  "shell/styles/windowBackground.css",
  "web/web.css",
  "editor/page/extensionPage/page.css",
  // F. What DevHub draws over a web page
  "pageOverlay/pageOverlay.css",
];

/** The declarations a stylesheet may not write a literal in. */
const GUARDED =
  /^(font-size|border(?:-[a-z]+)*-radius|padding(?:-[a-z]+)*|margin(?:-[a-z]+)*|gap|row-gap|column-gap|outline-offset|box-shadow|letter-spacing|transition(?:-duration)?)$/u;

/**
 * Signals that play once and are no change of state: a mark laid over a web
 * page where the Agent acted, and the light a plan's node takes when its
 * state turns. Each is longer than any state's change on purpose.
 */
const SIGNALS = [
  "browser-agent-ripple",
  "browser-agent-look",
  "orchestrator-node-arrive-light",
];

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
    if (/cubic-bezier\(/u.test(value))
      out.push(`${property}: ${value.trim()} (a curve)`);
    // An animation that plays once is a change of state and takes a token's
    // duration; one that loops has a period, which is no state's duration.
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
    // `0s` is no duration: a press changes the ground at once.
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

  // A width more than one surface has is a role (`docs/design-language.md`,
  // "Widths"): a sheet that writes the same length for one says the role
  // again, and does not follow it.
  it("no sheet writes a shared width out", () => {
    const shared = ["words", "notice", "list", "float", "picker"].map(
      (name) => new RegExp(`--${name}-width: (\\d+px);`, "u").exec(TOKENS)![1]!,
    );
    const wrong: string[] = [];
    for (const file of stylesheets(SRC)) {
      const css = readSheet(file).replace(/\/\*[\s\S]*?\*\//gu, "");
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

  // A corner is one of the four (`docs/design-language.md`, "Shape"): in
  // every sheet of the app, migrated or not, and in a style written in
  // code. `0` squares a corner that joins another; `inherit` is a fill
  // inside its track.
  it("no sheet and no code writes a radius of its own", () => {
    const wrong: string[] = [];
    const files = readdirSync(SRC, { recursive: true, encoding: "utf8" });
    for (const file of files.filter((one) => /\.css$/u.test(one))) {
      const css = read(file).replace(/\/\*[\s\S]*?\*\//gu, "");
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
    for (const file of files.filter(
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

  // A control's face is its name; its key is in its tooltip
  // (`docs/design-language.md`, "Where a key is told"). Read from the
  // source: nothing between a `<button` and its `</button>` is a `kbd` or
  // a keycap. (A waiting card's answers say theirs by `data-key`.)
  it("no button shows a key on its face", () => {
    const wrong: string[] = [];
    const files = readdirSync(SRC, { recursive: true, encoding: "utf8" });
    for (const file of files.filter(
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
  // somebody happens to see it. So the sheet that draws with the codicons
  // declares their font itself, from a file that is there: a page with its
  // rules has the font, whatever its entry imports. A part is read in the
  // sheet that imports it, which is all that may (`frameParts/parts.css`
  // lists whole sheets for the frame's build, not parts).
  it("a sheet that draws with the codicons declares their font", () => {
    const drawing: string[] = [];
    const files = readdirSync(SRC, { recursive: true, encoding: "utf8" });
    const imported = (kind: RegExp, statement: RegExp) =>
      files
        .filter((one) => kind.test(one) && !one.startsWith("frameParts"))
        .flatMap((one) =>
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
    for (const file of files.filter((one) => /\.css$/u.test(one))) {
      if (parts.has(file) || file === join("frameParts", "parts.css")) continue;
      const css = read(file).replace(/\/\*[\s\S]*?\*\//gu, "");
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

  // One resize handle (`.mac-sash`, `buttons.css`): the grip and the resize
  // cursor are its rules' alone, in every sheet of the app. A site places
  // it and sizes it and draws nothing; while a drag is on, the document
  // holds the cursor (`body.is-resizing-*`).
  // An extension's page has the handle's own class and no site's, so the
  // frame's sheet places it there.
  it("only the one resize handle shows the resize cursor", () => {
    const placing = ["shell/styles/buttons.css", "frameParts/frame.css"];
    const wrong: string[] = [];
    const files = readdirSync(SRC, { recursive: true, encoding: "utf8" });
    for (const file of files.filter((one) => /\.css$/u.test(one))) {
      const css = readFileSync(join(SRC, file), "utf8").replace(
        /\/\*[\s\S]*?\*\//gu,
        "",
      );
      for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
        if (!/cursor\s*:\s*(?:col|row|ew|ns|nesw|nwse)-resize/u.test(body!))
          continue;
        const owned = selector!
          .split(",")
          .every((one) =>
            /^(?:\.mac-sash\[data-axis="(?:row|column)"\]|body\.is-resizing-[\w-]+)$/u.test(
              one.trim(),
            ),
          );
        if (
          !owned ||
          (file !== "shell/styles/buttons.css" && /mac-sash/u.test(selector!))
        )
          wrong.push(`${file}: ${selector!.trim()}`);
      }
      if (!placing.includes(file) && /\.mac-sash\b/u.test(css))
        wrong.push(`${file}: styles .mac-sash`);
    }
    expect(wrong).toEqual([]);
  });

  // A token that is named but declared nowhere draws nothing: the value
  // falls back to what is inherited, silently (`--ink`, `--text-secondary`,
  // `--chrome-raised` and `--label` did). Every custom property a migrated
  // sheet reads is declared in a stylesheet, written by the page's code (a
  // literal name in the source), or one Monaco's own sheets declare.
  it("reads no custom property that nothing declares", () => {
    const sources = (dir: string, pattern: RegExp): string[] =>
      readdirSync(join(SRC, dir), { recursive: true, encoding: "utf8" })
        .filter((file) => pattern.test(file) && !isTestSupport(file))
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

/** Each declaration of a sheet, its comments gone: the property and its value. */
function declarations(css: string): (readonly [string, string])[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//gu, "");
  return [...text.matchAll(/(?:^|[;{])\s*([a-z-]+)\s*:\s*([^;{}]+)/gu)].map(
    (one) => [one[1]!, one[2]!.replace(/\s+/gu, " ").trim()] as const,
  );
}

/** No guarded sheet has a fault of this kind: each that does is said, with what it holds. */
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
 * The lines the language names for one role each, by the sheet that draws
 * them (`docs/design-language.md`, "Lines"). The plan's own: a dependency
 * (`--line-strong`), the unread edge (dashed, its `--line-strong` set as
 * the node's edge variable), and the asking ring, 3px outside the node's
 * edge (at rest in the node's variables, and lit when a node is arrived
 * at). The mark of a pane an Agent acts on: its edge, 2px outside the
 * focus edge, which stays inside it, and its glow; and its tab's line
 * with its light (the glow, not the colour, tells it from a group). And
 * two marks over a web page, whose ground is anyone's: the box round what
 * an Agent acts on, with a light outside its edge, and a pin, with an edge
 * of its ink and a shadow.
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
  const text = css.replace(/\/\*[\s\S]*?\*\//gu, "");
  const out: string[] = [];
  for (const [, selector, body] of text.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    if (!/:(?:hover|active|focus-visible)\b/u.test(selector!)) continue;
    if (/(?:^|;)\s*(?:background(?:-color)?|outline)\s*:/u.test(body!))
      out.push(selector!.replace(/\s+/gu, " ").trim());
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
 * How many custom properties `tokens.css` declares: the Sidebar's
 * glyphs are the language's two sizes and its rows the one row, so it has no
 * size of its own but where its columns start; a token nothing reads is
 * not kept (`tokenLedger.test.ts`); the two opacities of what is out of play
 * are tokens, where each surface had a strength of its own
 * (`opacity.test.ts`); the gap between the rows of a list that is chosen
 * from is one; the focus mark (its line and how far off it stands) and
 * a filled button's ink under the pointer and pressed are one each; and so are
 * a conversation's column and its bubble, where and how wide what hangs from
 * the top of the window is, the accent's line, how a moving part moves, how
 * long a refusal shakes, and what a box that grows takes of the window.
 */
const TOKEN_BOUND = 179;

describe("the language stays small", () => {
  // In a sheet other than the primitives': no dashed line, no border wider
  // than 2px, no `--line-strong` (a control's edge is the primitive's), and
  // a `box-shadow` only as an elevation or a ring of 1-2px.
  // The Orchestrator's plan has lines of its own that no other sheet may
  // draw (`docs/design-language.md`, "Every line there is"), and a pane an
  // Agent acts on its edge outside the focus edge ("Lines"): they are named
  // here, not counted.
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

  // The primitives say what hover, press and focus look like; a family's
  // sheet that sets a ground or an outline for one says it a second time.
  it("a migrated sheet states no state", () => {
    none("states", stateFaults, ["shell/styles/macos.css"]);
  });

  // Type has one scale, three weights, no capitals and no tracking
  // (`docs/design-language.md`, "Type and icons").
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

  // A token is added by taking one away, or by raising this where the
  // design language (`docs/design-language.md`) gains a fact.
  it("tokens.css declares no more tokens than it did", () => {
    const names = new Set(
      [
        ...TOKENS.replace(/\/\*[\s\S]*?\*\//gu, "").matchAll(
          /(?:^|[;{\s])(--[a-z0-9-]+)\s*:/gu,
        ),
      ].map((one) => one[1]!),
    );
    expect(names.size).toBeLessThanOrEqual(TOKEN_BOUND);
  });
});

// The window has one status bar (`docs/design-language.md`, "Status bar"):
// a page registers items and draws none.
describe("one status bar", () => {
  const files = (pattern: RegExp) =>
    readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter(
      (file) => pattern.test(file) && !isTestSupport(file),
    );

  it("only the shell's status bar draws a status item, and only the window mounts it", () => {
    const outside = (needle: RegExp) =>
      files(/\.(?:tsx?|css)$/u).filter(
        (file) =>
          !file.replaceAll("\\", "/").startsWith("shell/statusBar/") &&
          needle.test(readFileSync(join(SRC, file), "utf8")),
      );
    expect(outside(/status-bar-item|status-bar-item/u)).toEqual([]);
    expect(
      // An element, and not the wire's type of the name as a type argument.
      outside(/(?<![\w$])<StatusBar(?=[\s/>])/u).map((file) =>
        file.replaceAll("\\", "/"),
      ),
    ).toEqual(["shell/window/ShellDocument.tsx"]);
  });

  it("no sheet outside it places or sizes a status line of its own", () => {
    const faults: string[] = [];
    for (const file of files(/\.css$/u)) {
      if (file.replaceAll("\\", "/").startsWith("shell/statusBar/")) continue;
      const css = readFileSync(join(SRC, file), "utf8").replace(
        /\/\*[\s\S]*?\*\//gu,
        "",
      );
      for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/gu))
        if (
          /statusbar|statusline|status-line|page-status/iu.test(selector!) &&
          /(?:^|[;\s])(?:position|height|min-height)\s*:/u.test(body!)
        )
          faults.push(`${file}: ${selector!.trim()}`);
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
    // Each inside the one rule of the focused row's icon.
    const focused =
      /\.monaco-list-row\.focused\s+\.codicon \{((?:\s*&\.[^{}]*\{[^{}]*\})+)\s*\}/u.exec(
        read("editor/page/editor.css"),
      )?.[1];
    expect(pairs(focused ?? "")).toEqual(given);
  });
});

// A weight says what a text is, never the state it is in
// (`docs/design-language.md`, "Type"): selected, current, under the pointer,
// focused or unread, an item measures what it measured at rest. A heavier
// label is wider, so the current tab used to grow when it was switched to
// and a cut title was cut at another letter.
describe("no state changes what an item measures", () => {
  /** A selector that says where the selection, the pointer or the keys are, or what is unread. */
  const STATE =
    /\[aria-(?:selected|current|checked|pressed)|\[data-(?:current|selected|active|on|unread)\b|:(?:hover|active|checked|focus(?:-visible|-within)?)\b|[.-](?:is-)?(?:selected|current|active|unread)\b/u;
  /** What gives type its width. */
  const TYPE =
    /^(?:font|font-weight|font-size|font-family|font-stretch|font-style|font-variation-settings|letter-spacing|word-spacing|text-transform)$/u;

  /** Each rule of a sheet that sets type under a state: its selector and the property. */
  function measureFaults(css: string): string[] {
    const text = css.replace(/\/\*[\s\S]*?\*\//gu, "");
    const out: string[] = [];
    for (const [, selector, body] of text.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
      if (!STATE.test(selector!)) continue;
      for (const [property] of declarations(`{${body!}}`))
        if (TYPE.test(property))
          out.push(`${selector!.replace(/\s+/gu, " ").trim()} { ${property} }`);
    }
    return out;
  }

  // The notices' history (`shell/styles/toast.css`): an unseen entry keeps
  // the notice's medium summary. An entry is a block as wide as the
  // history, not one of a set the selection moves over.
  const KEPT = [
    "shell/styles/toast.css: .notice-history-entry:not([data-unread]) > .toast-summary { font-weight }",
  ];

  it("no rule under a state sets a weight, a size, a face or a spacing of type", () => {
    const faults = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) => file.endsWith(".css"))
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
    // One width for every menu (the Editor's and the command line's), fixed
    // so it does not jump as rows change: no width of the command line's own.
    const menu =
      /\.devhub-editor-page \.monaco-editor \.suggest-widget \{([^}]*)\}/u.exec(
        EDITOR,
      )?.[1] ?? "";
    expect(menu).toContain("width: min(var(--float-width), 100%) !important;");
    expect(menu).not.toMatch(/(?:min|max)-width:|width: auto/u);
    const sheet = EDITOR.replace(/\/\*[\s\S]*?\*\//gu, "");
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
    // One width, not one without a preview and another with one: a preview
    // that came later widened the sheet under the pointer.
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
    // Every sheet is the float (`panelSheet`), never the class alone, which
    // has no ground.
    for (const one of ["Panel.tsx", "Picker.tsx"])
      expect(read(`shell/components/shell/${one}`), one).toContain(
        "{...panelSheet(anchor, ",
      );
    // Every sheet is on the layer (`Panel.tsx`, `Picker.tsx`), which gives
    // it its width; one with a preview beside its list has no other.
    expect(rule(".picker-layer > .picker")).toContain(one);
    expect(rule(".picker.has-preview")).not.toMatch(/\bwidth:/u);
    // Nothing in the sheet is sized by what it holds.
    expect(sheet).not.toMatch(
      /(?:max-|min-)?width:\s*(?:max|fit|min)-content/u,
    );
    // The command line is a picker too: the same width.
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
 * How a part looks has one source, the app's own sheets
 * (`docs/design-language.md`, "The book"): the design book imports them and
 * shows the components as they draw themselves (`src/designBook/`). What it
 * writes itself is what a figure stands in.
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
