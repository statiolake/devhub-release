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
import { describeView } from "../core/view.suite";
import { monacoUnderJsdom } from "./jsdom.testKit";
import { monaco } from "./load";
import { editorOptions } from "./options";
import { MonacoView } from "./view";

const ROW = 20;

beforeAll(monacoUnderJsdom);

const made: { dispose(): void }[] = [];
afterEach(() => {
  for (const one of made.splice(0)) one.dispose();
});

/** An editor 10 rows high on `text`, and its view. */
function viewOn(
  text: string,
  options: { readonly smoothScrolling: boolean },
  language?: string,
) {
  const host = document.createElement("div");
  document.body.append(host);
  const model = monaco.editor.createModel(text, language);
  const editor = monaco.editor.create(host, {
    ...editorOptions(model),
    // jsdom measures no text: wrapped by Monaco's count.
    wrappingStrategy: "simple",
    wordWrap: "off",
    model,
    dimension: { width: 400, height: 10 * ROW },
    lineHeight: ROW,
    ...options,
  });
  made.push(editor, model, { dispose: () => host.remove() });
  const view = new MonacoView(editor);
  return { editor, model, view };
}

/** The same on 200 numbered lines. */
const window10 = (smooth = true) =>
  viewOn(
    Array.from({ length: 200 }, (_, i) => `line ${String(i + 1)}`).join("\n"),
    { smoothScrolling: smooth },
  );

describeView("Monaco's view", (text, { offSide, ...options }) => {
  // Monaco's plain text is off-side; JSON's blocks end by braces.
  const { model, view } = viewOn(
    text,
    { smoothScrolling: false },
    offSide === true ? "plaintext" : "json",
  );
  model.updateOptions(options);
  return { view, text: () => model.getValue() };
});

it("opens a pair of brackets with indents of the indent width, whatever the tab width", () => {
  const { model, view } = viewOn(
    '\t{"a": {}}\n{}',
    { smoothScrolling: false },
    "json",
  );
  model.updateOptions({ tabSize: 8, indentSize: 2, insertSpaces: true });
  const at = [
    { lineNumber: 1, column: 9 },
    { lineNumber: 2, column: 2 },
  ];
  view.showCursors(
    { cursors: at.map((p) => ({ head: p, anchor: p, wantX: 0 })), primary: 0 },
    "insert",
  );
  view.insert.newline();
  view.insert.type("x");
  expect(model.getValue()).toBe(
    [
      '\t{"a": {',
      `${" ".repeat(10)}x`,
      `${" ".repeat(8)}}}`,
      "{",
      "  x",
      "}",
    ].join("\n"),
  );
});

describe("Enter, where the lines it made are written again", () => {
  /** Enter at the end of `line`, a tab 8 wide and an indent 4. */
  function entered(line: string, column: number) {
    const { model, view } = viewOn(line, { smoothScrolling: false }, "json");
    model.updateOptions({ tabSize: 8, indentSize: 4, insertSpaces: false });
    const head = { lineNumber: 1, column };
    view.showCursors(
      { cursors: [{ head, anchor: head, wantX: 0 }], primary: 0 },
      "insert",
    );
    view.insert.newline();
    return { model, view };
  }

  it("is one step of the undo with what is typed after it", () => {
    const { model, view } = entered("\t{  1}", 3);
    view.insert.type("x");
    expect(model.getValue()).toBe("\t{\n\t    x1}");
    void model.undo();
    expect(model.getValue()).toBe("\t{  1}");
  });

  it("the next Enter leaves no blanks on the line nothing was typed on", () => {
    const { model, view } = entered("\t{", 3);
    view.insert.newline();
    expect(model.getValue()).toBe("\t{\n\n\t    ");
  });
});

/** Until Monaco's animation is over. */
async function settled(editor: monaco.editor.ICodeEditor): Promise<void> {
  const deadline = Date.now() + 2000;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    // eslint-disable-next-line no-restricted-syntax -- Monaco's own, in none of its types
    const held = editor as unknown as {
      _getViewModel(): {
        viewLayout: { hasPendingScrollAnimation(): boolean };
      };
    };
    const vm = held._getViewModel();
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

  it("a reveal with 'scrolloff' leaves a window scrolled past the file's end where it is", () => {
    const { editor, view } = window10(false);
    editor.updateOptions({ cursorSurroundingLines: 3 });
    view.scrollToViewLine(195, "top");
    view.reveal({ lineNumber: 200, column: 1 }, "minimal");
    expect(view.visibleViewLines()).toEqual({ first: 195, last: 200 });
  });

  it("a place opened stands in the middle, unless it is in view with lines around it", () => {
    const { editor, view } = window10(false);
    editor.layout({ width: 400, height: 21 * ROW });
    view.reveal({ lineNumber: 100, column: 1 }, "place");
    const { first, last } = view.visibleViewLines();
    expect(Math.abs(100 - first - (last - 100))).toBeLessThanOrEqual(1);
    // In view with lines around it: nothing scrolls.
    view.reveal({ lineNumber: 104, column: 1 }, "place");
    expect(view.visibleViewLines()).toEqual({ first, last });
    // In view, but at the edge.
    view.reveal({ lineNumber: last, column: 1 }, "place");
    expect(view.visibleViewLines().first).toBeGreaterThan(first);
    // The file's first line needs none above it.
    view.scrollToViewLine(1, "top");
    view.reveal({ lineNumber: 1, column: 1 }, "place");
    expect(view.visibleViewLines().first).toBe(1);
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
