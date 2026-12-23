/*
 * The row under the composer in a pane as narrow as a phone's page, laid out
 * by DevHub's own Electron from the real stylesheets: how many tasks work in
 * the background and how full the context is stand beside each other, never
 * one over the other.
 */
import { needs } from "../../model/needs.testKit";
import { describe, expect, it } from "vitest";
import { layOut, lacksLayout } from "../styles/layoutPage.testKit";

const SHEETS = [
  "shell/styles/tokens.css",
  "shell/styles/macos.css",
  "shell/conversation/conversation.css",
];

const footer = (count: string) =>
  `<div style="width:360px"><div class="conversation-footer"><div class="conversation-footer-row"><button data-measure type="button" class="conversation-background-toggle"><span class="mac-twisty"></span><span class="conversation-background-mark"></span><span class="conversation-background-count">${count}</span><span class="conversation-background-titles">Run the tests, Read the logs</span></button><div class="conversation-context"><span class="conversation-context-meter"></span><span>Context 21% · 42k / 200k</span></div></div></div></div>`;

describe("the row under the composer in a narrow pane", () => {
  it(
    "holds the count and the context without either running over the other",
    { timeout: 60_000, ...needs(lacksLayout) },
    async () => {
      const { samples, log } = await layOut(
        "composer-footer",
        SHEETS,
        [
          {
            name: "footer",
            variants: {
              short: footer("バックグラウンドタスク 2 件"),
              long: footer(
                "バックグラウンドタスク 12 件（キュー待ち 3・失敗 1）",
              ),
            },
          },
        ],
        "1",
      );
      expect(samples, log).toBeDefined();
      // The button gives way to the readout beside it, so what ran over the
      // readout is what does not fit in the button.
      for (const [name, tasks] of Object.entries(samples![0]!.variants))
        expect(tasks.scrollWidth, name).toBeLessThanOrEqual(
          Math.ceil(tasks.width),
        );
    },
  );
});
