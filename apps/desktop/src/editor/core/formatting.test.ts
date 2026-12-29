/**
 * `=` `gq` `:lsp format` through the fake port, and `gw` left alone.
 */

import { nextMoment } from "../../model/waiting.testKit";
import { mergeTouching, spansOfLines } from "./lineSpans";
import { describe, expect, it } from "vitest";
import type { Feature } from "../../model/languageRequests";
import type { TextEdit } from "./types";
import {
  FakeLanguageFeatures,
  fakeLanguages,
} from "./languageFeatures.testKit";
import { vimWithVimKeys as vim } from "./vimKeys.testKit";
import { lsp } from "./ex/commands/lsp";

function setup(
  notation: string,
  provided: Feature[] = ["rangeFormatting", "formatting"],
  options: Record<string, string | number | boolean> = {},
) {
  const features = new FakeLanguageFeatures(new Set(provided), "fake-ls");
  const v = vim(notation, {
    language: { languages: fakeLanguages, features },
    options: { "editor.language": "rust", ...options },
    entries: [lsp],
  });
  return { v, features };
}

const edit = (
  line: number,
  from: number,
  to: number,
  text: string,
): TextEdit => ({
  range: {
    startLineNumber: line,
    startColumn: from,
    endLineNumber: line,
    endColumn: to,
  },
  text,
});

describe("spans", () => {
  it("merges overlapping and adjacent lines, and groups lines in runs", () => {
    expect(
      mergeTouching([
        { start: 5, end: 6 },
        { start: 1, end: 2 },
        { start: 3, end: 3 },
        { start: 9, end: 9 },
      ]),
    ).toEqual([
      { start: 1, end: 3 },
      { start: 5, end: 6 },
      { start: 9, end: 9 },
    ]);
    expect(spansOfLines([1, 2, 4, 5, 6, 8])).toEqual([
      { start: 1, end: 2 },
      { start: 4, end: 6 },
      { start: 8, end: 8 },
    ]);
  });
});

describe("= with a range formatter", () => {
  it("asks for the lines with the buffer's options and applies the answer in one undo step", async () => {
    const { v, features } = setup("|a\n    b\nc", undefined, {
      "editor.indent_width": 2,
      "editor.insert_spaces": false,
    });
    v.keys("=j");
    expect(features.requests).toHaveLength(1);
    expect(features.requests[0]).toMatchObject({
      feature: "rangeFormatting",
      at: {
        range: {
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: 2,
          endColumn: 6,
        },
        tabSize: 2,
        insertSpaces: false,
      },
    });
    features.requests[0].resolve([edit(2, 1, 5, "  ")]);
    await nextMoment();
    v.is("|a\n  b\nc");
    v.keys("u").is("|a\n    b\nc");
  });

  it("`.` asks again", async () => {
    const { v, features } = setup("|a\n  b");
    v.keys("==");
    features.requests[0].resolve([]);
    await nextMoment();
    v.keys(".");
    expect(features.requests).toHaveLength(2);
  });

  it("without a provider keeps the previous line's indent", () => {
    const { v, features } = setup("  a\n|b", []);
    v.keys("==");
    expect(features.requests).toHaveLength(0);
    v.is("  a\n|  b");
  });

  it("N cursors: one request per run of lines, every answer in one undo step", async () => {
    const { v, features } = setup("|a\n  b\n‖c\n  d\ne");
    v.keys("==");
    expect(features.requests).toHaveLength(2);
    features.requests[0].resolve([edit(1, 1, 2, "A")]);
    features.requests[1].resolve([edit(3, 1, 2, "C")]);
    await nextMoment();
    expect(v.notation()).toContain("A");
    v.keys("u");
    expect(v.notation()).not.toContain("C");
  });

  it("cursors on adjacent lines are one request", () => {
    const { v, features } = setup("|a\n‖b\nc");
    v.keys("==");
    expect(features.requests).toHaveLength(1);
  });
});

describe("gq with a range formatter", () => {
  it("is the server's formatter, not Vim's; gw stays Vim's", async () => {
    const { v, features } = setup("|aa bb\ncc");
    v.keys("gqj");
    expect(features.requests).toHaveLength(1);
    features.requests[0].resolve([edit(1, 1, 3, "AA")]);
    await nextMoment();
    v.is("AA bb\n|cc");
    v.keys("gwj");
    expect(features.requests).toHaveLength(1);
  });

  it("overlapping edits fail the command, nothing changed", async () => {
    const { v, features } = setup("|abc");
    v.keys("gqq");
    features.requests[0].resolve([edit(1, 1, 3, "x"), edit(1, 2, 4, "y")]);
    await nextMoment();
    expect(v.engine.message?.text).toBe(
      "E: フォーマッタの編集が重なっています",
    );
    v.is("|abc");
  });

  it("a server's error is the error", async () => {
    const { v, features } = setup("|abc");
    v.keys("gqq");
    features.requests[0].reject(new Error("boom"));
    await nextMoment();
    expect(v.engine.message?.text).toBe("E: fake-ls: boom");
  });
});

describe(":lsp format", () => {
  it("formats the whole buffer", async () => {
    const { v, features } = setup("|a\nb");
    v.keys(":lsp format<CR>");
    expect(features.requests[0]).toMatchObject({
      feature: "formatting",
      at: { tabSize: 4, insertSpaces: true },
    });
    features.requests[0].resolve([edit(2, 1, 2, "B")]);
    await nextMoment();
    v.is("|a\nB");
    v.keys("u").is("|a\nb");
  });

  it("says there is no formatter, and takes no argument", () => {
    const { v } = setup("|a", []);
    v.keys(":lsp format<CR>");
    expect(v.engine.message?.text).toBe(
      "E: rust の言語サーバーはどれも整形を提供していません",
    );
    v.keys(":lsp format x<CR>");
    expect(v.engine.message?.text).toBe("E488: 余分な文字があります");
  });
});
