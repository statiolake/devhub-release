// @vitest-environment jsdom
/**
 * Invisible characters (`invisibles.ts`): the scan of a line, and the
 * decorations of a real Monaco editor under jsdom.
 */

import { codeLabel } from "../../model/hexText";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { InvisibleMarks, scanLine } from "./invisibles";
import { monacoUnderJsdom } from "./jsdom.testKit";
import { monaco } from "./load";
import { editorOptions } from "./options";

describe("scanLine", () => {
  it("marks NBSP by default", () => {
    expect(scanLine("a\u00a0b")).toEqual([
      { start: 1, end: 2, kind: "nbsp", codePoint: 0xa0 },
    ]);
  });

  it("marks the other unusual spaces, zero-width and control characters", () => {
    const text = "\u2003\u202f\u200b\ufeff\u00ad\u007f\u0085";
    expect(scanLine(text).map((m) => m.kind)).toEqual([
      "space",
      "space",
      "zerowidth",
      "zerowidth",
      "zerowidth",
      "control",
      "control",
    ]);
  });

  it("marks tag characters, but for the flags drawn with them", () => {
    const tags = (s: string) =>
      Array.from(s, (c) =>
        String.fromCodePoint(0xe0000 + c.charCodeAt(0)),
      ).join("");
    const flag = (region: string) => `🏴${tags(region)}\u{e007f}`;
    expect(scanLine(`a${tags("h")}b`)).toEqual([
      { start: 1, end: 3, kind: "zerowidth", codePoint: 0xe0068 },
    ]);
    for (const region of ["gbeng", "gbsct", "gbwls"])
      expect(scanLine(`x ${flag(region)} y`)).toEqual([]);
    expect(scanLine(flag("run"))).toHaveLength(4);
    expect(scanLine(`${flag("gbeng")}${tags("x")}`)).toHaveLength(1);
    expect(scanLine("❤️ 葛\u{e0100} 🏴")).toEqual([]);
  });

  it("leaves ordinary text, tabs, spaces and Japanese alone", () => {
    expect(scanLine("plain\ttext with spaces")).toEqual([]);
    expect(scanLine("日本語のテキスト、「括弧」ー！？")).toEqual([]);
    expect(scanLine("\u3000全角スペース")).toEqual([]);
  });

  it("marks U+3000 only under 'list'", () => {
    expect(scanLine("\u3000x", "list")).toEqual([
      { start: 0, end: 1, kind: "ideographic", codePoint: 0x3000 },
    ]);
    expect(scanLine("\u3000x", "on")).toEqual([]);
  });

  it("marks nothing when off", () => {
    expect(scanLine("a\u00a0b", "off")).toEqual([]);
  });

  it("labels a code point in four or more hex digits", () => {
    expect(codeLabel(0x200b)).toBe("200B");
    expect(codeLabel(0x7f)).toBe("007F");
  });
});

describe("InvisibleMarks on an editor", () => {
  beforeAll(monacoUnderJsdom);
  const made: { dispose(): void }[] = [];
  afterEach(() => {
    for (const one of made.splice(0)) one.dispose();
  });

  function marked(text: string) {
    const host = document.createElement("div");
    document.body.append(host);
    const model = monaco.editor.createModel(text);
    const editor = monaco.editor.create(host, {
      ...editorOptions(model),
      // jsdom measures no text: wrapped by Monaco's count.
      wrappingStrategy: "simple",
      wordWrap: "off",
      model,
      dimension: { width: 400, height: 100 },
    });
    const marks = new InvisibleMarks(editor);
    made.push(marks, editor, model, { dispose: () => host.remove() });
    const classes = () =>
      model
        .getAllDecorations()
        .map((d) => d.options.inlineClassName ?? "")
        .filter((c) => c.includes("devhub-invisible"));
    return { model, marks, classes };
  }

  it("decorates the NBSP and follows edits", async () => {
    const { model, marks, classes } = marked("a\u00a0b\nplain");
    marks.setMode("on");
    expect(classes()).toEqual(["devhub-invisible devhub-invisible-nbsp"]);
    model.applyEdits([
      {
        range: new monaco.Range(2, 1, 2, 1),
        text: "\u200b",
      },
    ]);
    await Promise.resolve();
    expect(classes()).toHaveLength(2);
    marks.setMode("off");
    expect(classes()).toEqual([]);
  });

  it("draws zero-width characters as a box with the code point", () => {
    const { model, marks } = marked("a\u200bb");
    marks.setMode("on");
    const d = model
      .getAllDecorations()
      .find((x) => x.options.before !== undefined && x.options.before !== null);
    expect(d?.options.before?.content).toBe("200B");
  });

  it("U+3000 is marked under 'list' alone", () => {
    const { marks, classes } = marked("\u3000x");
    marks.setMode("on");
    expect(classes()).toEqual([]);
    marks.setMode("list");
    expect(classes()).toEqual([
      "devhub-invisible devhub-invisible-ideographic",
    ]);
  });
});
