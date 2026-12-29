/**
 * Two windows on one buffer (`docs/editor.md` "Buffers, windows, tab
 * pages"): two engines over one text, sharing the editor's stores and its
 * `EditorHub`. The hooks hear a change once, in the engine that made it;
 * `.`, `".` and a macro being recorded are the editor's, not a window's.
 */

import { describe, expect, it } from "vitest";
import { builtinRegistry } from "./builtins";
import { createEngine } from "./createEngine";
import { EditorHub, StateStore, type SharedServices } from "./services";
import { changeList, jumpList } from "./jumps";
import { parseKeys } from "./keys";
import { OptionStore } from "./optionStore";
import { RegisterStore } from "./registers";
import { StringBuffer } from "./stringBuffer";
import { FakeView } from "./fakeView.testKit";
import { parse, print } from "./notation.testKit";
import type { Engine } from "./engine";

const registry = builtinRegistry("mac");

/** One buffer, `engines` windows on it, each at its own cursor; a second buffer (2) with its own window. */
function editor(text: string, at: readonly number[], other = "") {
  const hub = new EditorHub();
  const shared: SharedServices = {
    hub,
    registers: new RegisterStore(undefined, {
      lastInserted: () => hub.engines.lastInserted,
      fileName: () => undefined,
      lastSearch: () => undefined,
    }),
    options: new OptionStore(registry),
    state: new StateStore(),
  };
  const buffer = new StringBuffer(text);
  const views: FakeView[] = [];
  const make = (b: StringBuffer, line: number) => {
    const pos = { lineNumber: line, column: 1 };
    const view = new FakeView(b);
    views.push(view);
    return createEngine({
      buffer: b,
      view,
      registry,
      shared,
      cursors: { cursors: [{ head: pos, anchor: pos }], primary: 0 },
    }).engine;
  };
  const engines = at.map((line) => make(buffer, line));
  const otherBuffer = new StringBuffer(other, { id: 2 });
  return {
    buffer,
    engines,
    /** Of `engines`, then `other`'s. */
    views,
    other: make(otherBuffer, 1),
    otherBuffer,
    shared,
  };
}

function keys(engine: Engine, typed: string): void {
  for (const key of parseKeys(typed)) engine.handleKey(key);
}

const changesOf = (shared: SharedServices) =>
  shared.state.get(changeList, 1).entries.map((p) => p.lineNumber);

describe("two windows on one buffer", () => {
  it("a change is noted once on the change list, where the engine that made it is", () => {
    const { engines, shared } = editor("a\nb\nc\nd\ne\nf", [2, 5]);
    keys(engines[0], "x");
    expect(changesOf(shared)).toEqual([2]);
    keys(engines[1], "x");
    expect(changesOf(shared)).toEqual([2, 5]);
  });

  it("marks follow a change once", () => {
    const { engines } = editor("a\nb\nc\nd\ne", [3, 1]);
    keys(engines[0], "ma");
    keys(engines[1], "Onew<Esc>");
    keys(engines[1], "G'a");
    expect(engines[1].cursors.cursors[0].head.lineNumber).toBe(4);
  });

  it("the jump list follows a change once", () => {
    const { engines, shared } = editor("a\nb\nc\nd\ne", [3, 1]);
    keys(engines[0], "G");
    expect(shared.state.get(jumpList, 1).entries[0].pos.lineNumber).toBe(3);
    keys(engines[1], "Onew<Esc>");
    expect(shared.state.get(jumpList, 1).entries[0].pos.lineNumber).toBe(4);
  });

  it.each([
    ["a line put above", "2G", "ggOnew<Esc>", [3, 1]],
    ["a line above gone", "3G", "ggdd", [2, 1]],
    ["text put before it on its line", "2G$", "2G0ihello <Esc>", [2, 11]],
    ["text before it on its line gone", "2G$", "2G0dw", [2, 2]],
    ["its line and those after it gone", "3G", "2GdG", [1, 3]],
    ["the change undone", "3G", "ggddu", [3, 1]],
  ])(
    "the other window's cursor stays on its text, drawn there: %s",
    (_, there, change, [line, column]) => {
      const { engines, views } = editor("a a\nbb bb\nc c\nd", [1, 1]);
      keys(engines[0], there);
      keys(engines[1], change);
      const head = { lineNumber: line, column };
      expect(engines[0].cursors.cursors[0].head).toEqual(head);
      expect(views[0].shown?.set.cursors[0].head).toEqual(head);
    },
  );

  it("an insert's start is the inserting engine's (i_CTRL-U at N cursors)", () => {
    const { buffer, engines } = editor("ab\ncd\nef", [1, 3]);
    keys(engines[1], "A");
    keys(engines[0], "A");
    keys(engines[0], "xy<C-u><Esc>");
    expect(buffer.getValue()).toBe("ab\ncd\nef");
  });
});

describe("the editor's . , \". and macro", () => {
  it(". in one window repeats the change made in another", () => {
    const { engines, other, otherBuffer } = editor("abc", [1], "xyz");
    keys(engines[0], "x");
    keys(other, ".");
    expect(otherBuffer.getValue()).toBe("yz");
  });

  it(". repeats an insert made in another window", () => {
    const { engines, other, otherBuffer } = editor("abc", [1], "xyz");
    keys(engines[0], "iQ<Esc>");
    keys(other, ".");
    expect(otherBuffer.getValue()).toBe("Qxyz");
  });

  it('". is the last insert, whichever window typed it', () => {
    const { engines, other, shared } = editor("abc", [1], "xyz");
    keys(engines[0], "iQ<Esc>");
    expect(shared.registers.get(".")?.values).toEqual([["Q"]]);
    keys(other, "iR<Esc>");
    expect(shared.registers.get(".")?.values).toEqual([["R"]]);
  });

  it("a recording goes on in another window and stops there", () => {
    const { engines, other, shared } = editor("abc", [1], "xyz");
    keys(engines[0], "qa");
    expect(other.recording).toBe("a");
    keys(other, "xq");
    expect(engines[0].recording).toBeUndefined();
    expect(shared.registers.get("a")?.values).toEqual([["x"]]);
  });

  it("N cursors: . from another window at every cursor", () => {
    const { engines, other, otherBuffer } = editor("abc", [1], "xyz\nxyz");
    keys(engines[0], "x");
    const pos = (line: number) => ({ lineNumber: line, column: 1 });
    other.handleViewCursors({
      cursors: [
        { head: pos(1), anchor: pos(1) },
        { head: pos(2), anchor: pos(2) },
      ],
      primary: 0,
    });
    keys(other, ".");
    const parsed = parse("‖yz\n|yz");
    expect(
      print(otherBuffer.getValue(), other.cursors, { visual: false }),
    ).toBe(print(parsed.text, parsed.cursors, { visual: false }));
  });
});
