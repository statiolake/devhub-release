// @vitest-environment jsdom
/**
 * The float a command opens (`pageFloat.ts`), in the page: a jump's is there
 * after the jump, whatever the jump scrolled, and goes with the next move.
 */

import { describe, expect, it } from "vitest";
import {
  A,
  editor,
  pageUnderJsdom,
  type TestEditor,
} from "./controller.testKit";

pageUnderJsdom();

const LINES = Array.from({ length: 200 }, (_, i) => `line ${String(i + 1)}`);

/** An Editor on `a.txt`, an extension's diagnostic on its line 150. */
async function onFile(): Promise<TestEditor> {
  const e = await editor({ files: { [A]: LINES.join("\n") } });
  e.controller.extensionDiagnostics.set("lint", A, [
    {
      range: {
        startLineNumber: 150,
        startColumn: 2,
        endLineNumber: 150,
        endColumn: 4,
      },
      severity: "error",
      message: "wrong here",
    },
  ]);
  return e;
}

describe("a jump's float", () => {
  it("is there once the jump has landed, and goes with the next move", async () => {
    const e = await onFile();
    e.keys("]d");
    expect(e.controller.chrome.now().float?.parts).toEqual([
      { kind: "markdown", text: "**エラー** · lint\n\nwrong here" },
    ]);
    e.keys("h");
    expect(e.controller.chrome.now().float).toBeUndefined();
  });

  it("what a key could not do is said at the cursor, not as a notice", async () => {
    const e = await onFile();
    e.keys("gd");
    expect(e.controller.chrome.now().float?.parts).toEqual([
      { kind: "markdown", text: "カーソル位置に診断はありません" },
    ]);
    expect(e.reported).toEqual([]);
  });
});

describe("the keys and an open float", () => {
  const float = (e: TestEditor) => e.controller.chrome.now().float;

  it("<Esc> closes one that has not the keys", async () => {
    const e = await onFile();
    e.keys("]d");
    expect(float(e)).toBeDefined();
    e.keys("<Esc>");
    expect(float(e)).toBeUndefined();
  });

  it("only the command a float is of gives it the keys: what a key could not do never takes them", async () => {
    const e = await onFile();
    e.keys("gd");
    e.keys("gd");
    expect(float(e)?.focused).toBe(false);
    e.keys("]d");
    e.keys("gd");
    expect(float(e)?.focused).toBe(true);
  });

  it("a key the focused float has no use for is the text's, and closes it", async () => {
    const e = await onFile();
    e.keys("]d");
    e.keys("gd");
    const line = e.controller.windows.current?.engine.cursors.cursors[0].head;
    e.controller.float.pass(["w"]);
    expect(float(e)).toBeUndefined();
    const now = e.controller.windows.current?.engine.cursors.cursors[0].head;
    expect(now).not.toEqual(line);
  });
});
