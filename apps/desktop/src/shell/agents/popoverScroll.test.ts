/**
 * A node's popover over the Orchestrator's diagram holds the diagram still
 * (the person: 「ポップアップのスクロールが一番下に行ったら全体もスクロール
 * するのは使いづらい。ポップアップがある限り本体はスクロールしないでよさそう」):
 * a wheel at the popover's bottom does not go on into the diagram, a wheel
 * beside it does not scroll the diagram, nor do Page Down, Space or End from
 * inside it; closing it gives the diagram its scrolling back, from where it
 * was; nothing moves as it opens or closes.
 *
 * Driven in DevHub's own Electron with real wheel and key events over the
 * real stylesheets (`popoverScrollProbe.mjs`); skipped where there is no
 * display to run it on (`layoutPage.testKit.ts`).
 */
import { needs } from "../../model/needs.testKit";
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { lacksLayout, layoutCommand, SRC } from "../styles/layoutPage.testKit";

const SHEETS = [
  "shell/styles/tokens.css",
  "shell/styles/shell.css",
  "shell/agents/agentsPage.css",
  "shell/conversation/conversation.css",
  "shell/agents/orchestrator.css",
];

const lines = (count: number) =>
  Array.from({ length: count }, (_, at) => `<p>行 ${String(at + 1)}</p>`).join(
    "",
  );

interface State {
  readonly pane: number;
  readonly popover: number | null;
  readonly popoverEnd: number | null;
  readonly canvas: readonly number[];
  readonly paneWidth: number;
}

describe("the diagram behind a node's popover", needs(lacksLayout), () => {
  it("holds still while the popover is open, and scrolls again once it closes", async () => {
    const dir = join(SRC, "..", "..", "..", ".spike", "layout");
    mkdirSync(dir, { recursive: true });
    const page = join(dir, "popover-scroll.html");
    writeFileSync(
      page,
      `<!doctype html><html lang="ja"><head><meta charset="utf-8">${SHEETS.map(
        (sheet) =>
          `<link rel="stylesheet" href="${pathToFileURL(join(SRC, sheet)).href}">`,
      ).join(
        "",
      )}</head><body style="margin:0"><div class="orchestrator-layer orchestrator-graph" style="height:400px;width:600px"><div class="orchestrator-graph-canvas" style="height:2000px;width:560px"></div></div><template><div class="orchestrator-graph-popover" role="dialog" tabindex="-1" style="left:20px;top:240px;width:300px;max-height:200px"><div class="orchestrator-popover-body">${lines(40)}</div></div></template></body></html>`,
    );
    const [program, ...args] = layoutCommand!;
    const run = await promisify(execFile)(
      program!,
      [...args, join(SRC, "shell/agents/popoverScrollProbe.mjs"), page],
      { encoding: "utf8", timeout: 60_000 },
    ).catch((error: { stdout?: string; stderr?: string }) => ({
      stdout: error.stdout ?? "",
      stderr: error.stderr ?? String(error),
    }));
    const line = run.stdout
      .split("\n")
      .find((one) => one.startsWith("SCROLL "));
    expect(line, run.stderr).toBeDefined();
    const result = JSON.parse(line!.slice("SCROLL ".length)) as Record<
      | "closed"
      | "opened"
      | "wheelAtPopoverBottom"
      | "wheelOutside"
      | "keys"
      | "reclosed"
      | "wheelAfterClose",
      State
    > & { readonly snippet: Readonly<Record<string, number>> };
    const { closed, opened, wheelAtPopoverBottom, wheelOutside, keys } = result;
    // Opening moves nothing, and keeps where the diagram was.
    expect(closed.pane).toBe(200);
    expect(opened.pane).toBe(200);
    expect(opened.canvas).toEqual(closed.canvas);
    expect(opened.paneWidth).toBe(closed.paneWidth);
    // The popover does scroll; its bottom does not hand on to the diagram.
    expect(opened.popoverEnd).toBeGreaterThan(0);
    expect(wheelAtPopoverBottom.popover).toBe(wheelAtPopoverBottom.popoverEnd);
    expect(wheelAtPopoverBottom.pane).toBe(200);
    expect(wheelOutside.pane).toBe(200);
    expect(keys.pane).toBe(200);
    // A wheel over a code snippet in the text scrolls the popover.
    const { snippet } = result;
    expect(snippet[".conversation-code-header"]).toBeGreaterThan(0);
    expect(snippet[".conversation-code pre"]).toBeGreaterThan(0);
    // Closing moves nothing, and the diagram scrolls again.
    expect(result.reclosed.pane).toBe(200);
    expect(result.reclosed.canvas).toEqual(closed.canvas);
    expect(result.reclosed.paneWidth).toBe(closed.paneWidth);
    expect(result.wheelAfterClose.pane).toBeGreaterThan(200);
  }, 90_000);
});
