/*
 * An option's radio lies over its own row, laid out by DevHub's own Electron
 * from the real stylesheets. Laid against the conversation's scroller it
 * stood at the very top of it, and pressing an option (which focuses it)
 * scrolled a long conversation to its start.
 */
import { needs } from "../../model/needs.testKit";
import { describe, expect, it } from "vitest";
import { layOut, lacksLayout } from "../styles/layoutPage.testKit";

const SHEETS = [
  "shell/styles/tokens.css",
  "shell/styles/macos.css",
  "shell/conversation/conversation.css",
];

const CONTROL =
  '<input type="radio" class="conversation-question-control" name="q">';

describe("an option's control", () => {
  it(
    "is as large as its row, in whatever row it stands",
    { timeout: 60_000, ...needs(lacksLayout) },
    async () => {
      const { samples, log } = await layOut(
        "question-row",
        SHEETS,
        [
          {
            name: "rows",
            variants: {
              option: `<label data-measure class="mac-list-row conversation-question-option">${CONTROL}<span>Two columns</span></label>`,
              other: `<div data-measure class="mac-list-row">${CONTROL}<span>One</span></div>`,
            },
          },
        ],
        "1",
      );
      expect(samples, log).toBeDefined();
      for (const [name, row] of Object.entries(samples![0]!.variants))
        expect([row.parts[0]!.width, row.parts[0]!.height], name).toEqual([
          row.width,
          row.height,
        ]);
    },
  );
});
