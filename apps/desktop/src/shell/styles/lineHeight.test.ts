/**
 * A line of UI text is the same height whatever script is on it
 * (`docs/design-language.md`, "Type and icons"): the stylesheets put no
 * `normal` back, and in DevHub's own Electron each kind of line is as tall in
 * Latin as with Japanese, 「」 and an emoji.
 */
import { needs } from "../../model/needs.testKit";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { stylesheets, uncommented } from "../../../test/sheet";
import { layOut, lacksLayout, SRC } from "./layoutPage.testKit";

function tokenIn(file: string): string | undefined {
  return /--line-height-ui:\s*([^;]+);/u.exec(readFileSync(file, "utf8"))?.[1];
}

describe("the stylesheets", () => {
  const sheets = stylesheets(SRC).map((file) => ({
    file: relative(SRC, file),
    text: uncommented(readFileSync(file, "utf8")),
  }));

  it("define the UI's line height once, on the root every window loads", () => {
    const token = tokenIn(join(SRC, "shell/styles/tokens.css"));
    expect(token).toBe("calc(15.5 / 13)");
    const text = readFileSync(join(SRC, "shell/styles/tokens.css"), "utf8");
    expect(text).toContain("line-height: var(--line-height-ui);");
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

/** Each as its component draws it; `text` is one line. */
const SAMPLES: Record<string, (text: string) => string> = {
  "sidebar row": (text) =>
    `<div class="app-shell"><nav class="sidebar"><div class="sidebar-row workspace-row"><div class="row-head"><button class="sidebar-context-button"><span class="row-text" data-measure><span class="mac-list-title row-label">${text}</span></span></button></div></div></nav></div>`,
  "plain text, three lines": (text) =>
    `<div data-measure>${text}<br>${text}<br>${text}</div>`,
  "transcript paragraph, three lines": (text) =>
    `<div class="conversation-markdown"><p data-measure>${text}<br>${text}<br>${text}</p></div>`,
  chip: (text) =>
    `<button class="orchestrator-chip" data-measure>${text}</button>`,
  tab: (text) =>
    `<div class="devhub-tabs"><div class="devhub-tab"><span class="devhub-tab-label" data-measure>${text}</span></div></div>`,
  "popover body, two lines": (text) =>
    `<div class="orchestrator-popover-body" data-measure><p>${text}<br>${text}</p></div>`,
  "prompt button": (text) =>
    `<button class="mac-button" data-kind="primary" data-measure>${text}</button>`,
  "question button": (text) =>
    `<button class="orchestrator-request-button" data-measure>${text}</button>`,
};

const SHEETS = [
  "shell/styles/tokens.css",
  "shell/styles/shell.css",
  "shell/styles/macos.css",
  "shell/sidebar/sidebarPage.css",
  "shell/agents/agentsPage.css",
  "shell/agents/orchestrator.css",
  "shell/conversation/conversation.css",
  "shell/components/tabStrip/tabStrip.css",
];

describe("a line of UI text, laid out", needs(lacksLayout), () => {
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
});
