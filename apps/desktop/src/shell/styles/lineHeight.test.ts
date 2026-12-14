/**
 * A line of UI text is the same height whatever script is on it (the
 * person: 「日本語が混ざろうが行の高さは変わらないようにしてね」).
 *
 * With `line-height: normal` it was not: a glyph the system font has no
 * shape for comes from a fallback font (kana, kanji and 「」 from a CJK font,
 * an emoji from the colour emoji font) whose ascent is taller, and `normal`
 * makes the line as tall as the tallest font on it. So a Sidebar row with
 * Japanese in it lost its descenders at the bottom of the row's one-line
 * box, and a chip, a tab or a paragraph with Japanese was a pixel or two
 * taller than the same thing in Latin. The UI's line height is a number now
 * (`--line-height-ui`, `tokens.css`), inherited by everything.
 *
 * Two halves. The stylesheets: nothing puts `normal` back — no
 * `line-height: normal`, no `font:` shorthand without a line height (the
 * shorthand resets it), the windows that do not load `tokens.css` carry the
 * same value. And the layout, in DevHub's own Electron: each kind of line —
 * a Sidebar row, plain text, a transcript paragraph, a chip, a tab, a
 * popover's body, the prompt's buttons — drawn once in Latin and once with
 * Japanese, 「」 and an emoji, at the same height, and the Sidebar row's text
 * not clipped. The layout half needs a display: on Linux without one it runs
 * under `scripts/with-xvfb.sh` when Xvfb is there, and is skipped otherwise.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { layOut, layoutCommand, SRC } from "./layoutPage";

function stylesheets(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return stylesheets(path);
    return entry.name.endsWith(".css") ? [path] : [];
  });
}

/** The value a stylesheet gives `--line-height-ui`. */
function tokenIn(file: string): string | undefined {
  return /--line-height-ui:\s*([^;]+);/u.exec(readFileSync(file, "utf8"))?.[1];
}

describe("the stylesheets", () => {
  const sheets = stylesheets(SRC).map((file) => ({
    file: relative(SRC, file),
    // Comments say `normal` in passing; only declarations count.
    text: readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//gu, ""),
  }));

  it("define the UI's line height once, on the root every window loads", () => {
    const token = tokenIn(join(SRC, "shell/styles/tokens.css"));
    expect(token).toBe("calc(15.5 / 13)");
    const text = readFileSync(join(SRC, "shell/styles/tokens.css"), "utf8");
    expect(text).toContain("line-height: var(--line-height-ui);");
    // A form control's own stylesheet sets `normal`; it inherits instead.
    expect(text).toMatch(
      /:where\(button, input, select, textarea, optgroup\) \{\s*line-height: inherit;/u,
    );
    // The windows of their own load it, and none says it a second time.
    for (const entry of [
      "settings/SettingsApp.tsx",
      "taskManager/TaskManagerApp.tsx",
      "tokenManager/TokenManagerApp.tsx",
    ])
      expect(readFileSync(join(SRC, entry), "utf8"), entry).toContain(
        'import "../shell/styles/tokens.css";',
      );
    for (const { file, text: sheet } of sheets)
      if (file !== join("shell", "styles", "tokens.css"))
        expect(sheet, file).not.toContain("--line-height-ui:");
  });

  it("never put `normal` back", () => {
    const offenders = sheets.flatMap(({ file, text }) => [
      ...[...text.matchAll(/line-height:\s*normal/gu)].map(() => file),
      // The `font` shorthand resets line-height to `normal` unless it names
      // one after the size (`11px / …`).
      ...[...text.matchAll(/(?<![-\w])font:\s*([^;]+);/gu)]
        .filter(
          ([, value]) =>
            !/^\s*(inherit|initial|unset|revert)\s*$/u.test(value!) &&
            !value!.includes("/"),
        )
        .map(([declaration]) => `${file}: ${declaration}`),
    ]);
    expect(offenders).toEqual([]);
  });
});

const LATIN = "Deploy the queue, gjpqy ÀÉ";
const MIXED = "日本語「確認」gjpqy ÀÉ 🚀";

/** Each kind of line, as its component draws it (`text` is one line). */
const SAMPLES: Record<string, (text: string) => string> = {
  "sidebar row": (text) =>
    `<div class="app-shell" data-sidebar-density="compact"><nav class="sidebar"><div class="sidebar-row workspace-row"><div class="row-head"><button class="sidebar-context-button"><span class="row-text" data-measure><span class="row-label">${text}</span><span class="row-branch">main</span></span></button></div></div></nav></div>`,
  "plain text, three lines": (text) =>
    `<div data-measure>${text}<br>${text}<br>${text}</div>`,
  "transcript paragraph, three lines": (text) =>
    `<div class="conversation-markdown"><p data-measure>${text}<br>${text}<br>${text}</p></div>`,
  chip: (text) =>
    `<button class="orchestrator-chip" data-measure>${text}</button>`,
  tab: (text) =>
    `<div class="control-tabs"><div class="control-tabs-list"><button class="control-tab" data-measure>${text}</button></div></div>`,
  "popover body, two lines": (text) =>
    `<div class="orchestrator-popover-body" data-measure><p>${text}<br>${text}</p></div>`,
  "prompt button": (text) =>
    `<button class="mac-button default" data-measure>${text}</button>`,
  "question button": (text) =>
    `<button class="orchestrator-request-button" data-measure>${text}</button>`,
  "prompt hint": (text) =>
    `<span class="control-prompt-hint" data-measure style="display:block">${text}</span>`,
};

const SHEETS = [
  "shell/styles/tokens.css",
  "shell/styles/shell.css",
  "shell/styles/macos.css",
  "shell/sidebar/sidebarPage.css",
  "shell/agents/agentsPage.css",
  "shell/agents/orchestrator.css",
  "shell/conversation/conversation.css",
  "shell/terminal/control/tabs.css",
  "shell/terminal/control/prompt.css",
];

describe.skipIf(layoutCommand === undefined)(
  "a line of UI text, laid out",
  () => {
    it.each(["1", "2"])(
      "is as tall with Japanese and an emoji on it as in Latin, at scale %s",
      async (scale) => {
        const { samples, log } = await layOut(
          "line-height",
          SHEETS,
          Object.entries(SAMPLES).map(([name, draw]) => ({
            name,
            variants: { latin: draw(LATIN), mixed: draw(MIXED) },
          })),
          scale,
        );
        expect(samples, log).toBeDefined();
        expect(samples!.map((one) => one.name)).toEqual(Object.keys(SAMPLES));
        for (const { name, variants } of samples!) {
          expect(variants["latin"]!.height, name).toBeGreaterThan(0);
          expect(variants["mixed"]!.height, name).toBeCloseTo(
            variants["latin"]!.height,
            2,
          );
        }
        const row = samples!.find((one) => one.name === "sidebar row")!;
        expect(row.variants["latin"]!.clipped).toBe(false);
        expect(row.variants["mixed"]!.clipped).toBe(false);
      },
      90_000,
    );
  },
);
