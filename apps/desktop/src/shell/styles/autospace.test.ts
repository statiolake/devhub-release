/**
 * The space between Japanese and Latin letters or digits is drawn where text
 * is read, and not where characters must stay where they are — laid out in
 * DevHub's own Electron (`layoutPage.testKit.ts`). Which rules set it is
 * `textSpacing.test.ts`'s.
 *
 * Each sample is drawn twice: as DevHub draws it, and inside a wrapper that
 * turns the spacing off (`text-autospace: no-autospace`). Where it is on, the
 * first is wider; where it is off — a code span — the
 * two are the same width.
 */
import { needs } from "../../model/needs.testKit";
import { describe, expect, it } from "vitest";
import { layOut, lacksLayout } from "./layoutPage.testKit";

const TEXT = "DevHubでテスト123を実行";

const SAMPLES: Record<string, (text: string) => string> = {
  "sidebar row": (text) =>
    `<div class="app-shell"><nav class="sidebar"><div class="sidebar-row workspace-row"><div class="row-head"><button class="sidebar-context-button"><span class="row-text"><span class="row-label" data-measure>${text}</span></span></button></div></div></nav></div>`,
  "transcript paragraph": (text) =>
    `<div class="conversation-surface"><div class="conversation-markdown"><p><span data-measure>${text}</span></p></div></div>`,
  chip: (text) =>
    `<span><button class="orchestrator-chip" data-measure style="max-width:none">${text}</button></span>`,
  "code span": (text) =>
    `<div class="conversation-surface"><div class="conversation-markdown"><p><code data-measure>${text}</code></p></div></div>`,
  "composer field": (text) =>
    `<div class="conversation-surface"><div class="conversation-composer-field"><textarea class="conversation-composer-input" data-measure wrap="off" style="width:20px;white-space:pre;overflow:hidden">${text}</textarea></div></div>`,
};

/** Where the spacing is drawn, and where it is not. */
const SPACED = [
  "sidebar row",
  "transcript paragraph",
  "chip",
  "composer field",
];
const UNSPACED = ["code span"];

const SHEETS = [
  "shell/styles/tokens.css",
  "shell/styles/shell.css",
  "shell/styles/macos.css",
  "shell/sidebar/sidebarPage.css",
  "shell/agents/agentsPage.css",
  "shell/agents/orchestrator.css",
  "shell/conversation/conversation.css",
];

describe(
  "the space between Japanese and Latin, laid out",
  needs(lacksLayout),
  () => {
    it("is drawn in a Sidebar row, a transcript paragraph and a chip, in the composer's field, and not in code", async () => {
      const { samples, log } = await layOut(
        "autospace",
        SHEETS,
        Object.entries(SAMPLES).map(([name, draw]) => ({
          name,
          variants: {
            drawn: draw(TEXT),
            off: `<div style="text-autospace: no-autospace">${draw(TEXT)}</div>`,
          },
        })),
        "2",
      );
      expect(samples, log).toBeDefined();
      const width = (name: string, variant: string): number => {
        const measured = samples!.find((one) => one.name === name)!.variants[
          variant
        ]!;
        // A field's text is its scroll width; anything else, its box.
        return name === "composer field"
          ? measured.scrollWidth
          : measured.width;
      };
      for (const name of SPACED) {
        // Three boundaries (b|で, ト|1, 3|を), about 1/8em each.
        expect(width(name, "drawn"), name).toBeGreaterThan(
          width(name, "off") + 2,
        );
      }
      for (const name of UNSPACED)
        expect(width(name, "drawn"), name).toBeCloseTo(width(name, "off"), 2);
    }, 90_000);
  },
);
