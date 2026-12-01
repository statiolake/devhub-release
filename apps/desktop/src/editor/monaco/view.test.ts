// @vitest-environment jsdom
/**
 * Engine scrolls animate, and the view reports the window where the
 * animation ends (`view.ts`, `viewGeometry.ts`), on a real Monaco editor
 * under jsdom. jsdom measures nothing, so the engine's own keys are
 * `core/actions/scroll.test.ts`' (over a view that animates the same way),
 * and the frames, with the caret on its text in each, are the Electron
 * test's (`test/editor/`).
 */

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { monacoUnderJsdom } from "./jsdom.testing";
import { monaco } from "./load";
import { editorOptions } from "./options";
import { MonacoView } from "./view";

const ROW = 20;

beforeAll(monacoUnderJsdom);

const made: { dispose(): void }[] = [];
afterEach(() => {
  for (const one of made.splice(0)) one.dispose();
});

/** An editor 10 rows high on 200 numbered lines, and its view. */
function window10(smooth = true) {
  const host = document.createElement("div");
  document.body.append(host);
  const model = monaco.editor.createModel(
    Array.from({ length: 200 }, (_, i) => `line ${String(i + 1)}`).join("\n"),
  );
  const editor = monaco.editor.create(host, {
    ...editorOptions(model),
    // jsdom measures no text: wrapped by Monaco's count.
    wrappingStrategy: "simple",
    wordWrap: "off",
    model,
    dimension: { width: 400, height: 10 * ROW },
    lineHeight: ROW,
    smoothScrolling: smooth,
  });
  made.push(editor, model, { dispose: () => host.remove() });
  const view = new MonacoView(editor);
  return { editor, view };
}

/** Until Monaco's animation is over. */
async function settled(editor: monaco.editor.ICodeEditor): Promise<void> {
  const deadline = Date.now() + 2000;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    const vm = (
      editor as unknown as {
        _getViewModel(): {
          viewLayout: { hasPendingScrollAnimation(): boolean };
        };
      }
    )._getViewModel();
    if (!vm.viewLayout.hasPendingScrollAnimation()) return;
    if (Date.now() > deadline) throw new Error("the animation never ended");
  }
}

describe("engine scrolls animate; the engine sees where they land", () => {
  it("zt animates, and the window is at its target from the start", async () => {
    const { editor, view } = window10();
    view.scrollToViewLine(41, "top");
    // Not drawn there yet: the animation starts on the next frame.
    expect(editor.getScrollTop()).toBe(0);
    expect(view.visibleViewLines()).toEqual({ first: 41, last: 50 });
    expect(view.geometry.targetScrollTop()).toBe(40 * ROW);
    await settled(editor);
    expect(editor.getScrollTop()).toBe(40 * ROW);
  });

  it("a scroll asked for mid-animation counts from the target", async () => {
    const { editor, view } = window10();
    view.scrollToViewLine(21, "top");
    view.scrollByViewLines(5);
    expect(view.visibleViewLines().first).toBe(26);
    await settled(editor);
    expect(editor.getScrollTop()).toBe(25 * ROW);
  });

  it("two CTRL-D steps quickly: one animation, retargeted, to exactly two half windows", async () => {
    const { editor, view } = window10();
    view.scrollByViewLines(5);
    view.scrollByViewLines(5);
    expect(view.visibleViewLines()).toEqual({ first: 11, last: 20 });
    expect(editor.getScrollTop()).toBeLessThan(10 * ROW);
    await settled(editor);
    expect(editor.getScrollTop()).toBe(10 * ROW);
  });

  it("a reveal off the screen animates", async () => {
    const { editor, view } = window10();
    view.reveal({ lineNumber: 200, column: 1 }, "minimal");
    expect(view.visibleViewLines().last).toBe(200);
    expect(editor.getScrollTop()).toBe(0);
    await settled(editor);
    expect(view.visibleViewLines().last).toBe(200);
  });

  it("a reveal scrolls as little as it takes: none on the last row, one row at once", async () => {
    const { editor, view } = window10();
    view.scrollToViewLine(100, "top");
    await settled(editor);
    view.reveal({ lineNumber: 109, column: 1 }, "minimal");
    view.reveal({ lineNumber: 100, column: 1 }, "minimal");
    expect(view.geometry.targetScrollTop()).toBe(99 * ROW);
    view.reveal({ lineNumber: 110, column: 1 }, "minimal");
    expect(editor.getScrollTop()).toBe(100 * ROW);
    view.reveal({ lineNumber: 98, column: 1 }, "minimal");
    expect(view.visibleViewLines()).toEqual({ first: 98, last: 107 });
    // 'scrolloff' rows on each side
    editor.updateOptions({ cursorSurroundingLines: 2 });
    view.reveal({ lineNumber: 107, column: 1 }, "minimal");
    expect(view.visibleViewLines()).toEqual({ first: 100, last: 109 });
  });

  it("with smoothScrolling off every scroll is immediate", () => {
    const { editor, view } = window10(false);
    view.scrollByViewLines(5);
    expect(editor.getScrollTop()).toBe(5 * ROW);
    view.scrollToViewLine(41, "top");
    expect(editor.getScrollTop()).toBe(40 * ROW);
    view.reveal({ lineNumber: 200, column: 1 }, "centerIfOutside");
    expect(view.visibleViewLines().last).toBe(200);
    expect(editor.getScrollTop()).toBe(view.geometry.targetScrollTop());
  });
});
