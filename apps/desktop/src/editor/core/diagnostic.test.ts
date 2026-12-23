/**
 * `]d` `[d` `]D` `[D` and `gd` over the fake port.
 */

import { VIM_WINDOW_ENTRIES } from "./windowKeys.testKit";
import { describe, expect, it } from "vitest";
import type { Diagnostic } from "../../model/languageRequests";
import {
  FakeFloats,
  FakeLanguageFeatures,
  fakeLanguages,
} from "./languageFeatures.testKit";
import { vim } from "./vim.testKit";

const diag = (
  line: number,
  column: number,
  message = "bad",
  severity: Diagnostic["severity"] = "error",
  extra: Partial<Diagnostic> = {},
): Diagnostic => ({
  range: {
    startLineNumber: line,
    startColumn: column,
    endLineNumber: line,
    endColumn: column + 1,
  },
  severity,
  message,
  ...extra,
});

function setup(notation: string, list: Diagnostic[] | undefined) {
  const features = new FakeLanguageFeatures(
    new Set(list === undefined ? [] : ["diagnostics"]),
  );
  features.diagnosticList = list ?? [];
  const floats = new FakeFloats();
  const v = vim(notation, {
    // `diagnosticFloat` on Vim's key: the Editor binds none by default.
    entries: VIM_WINDOW_ENTRIES,
    language: { languages: fakeLanguages, features, floats },
    options: { "editor.language": "rust" },
  });
  return { v, floats };
}

const head = (v: ReturnType<typeof vim>, i = 0) => v.cursors.cursors[i].head;

describe("]d [d ]D [D", () => {
  const list = [diag(1, 2), diag(1, 2, "again"), diag(3, 1), diag(5, 3)];
  const text = "|abc\nabc\nabc\nabc\nabc";

  it("]d goes to the next start, [d to the previous", () => {
    const { v } = setup(text, list);
    v.keys("]d");
    expect(head(v)).toEqual({ lineNumber: 1, column: 2 });
    v.keys("]d");
    expect(head(v)).toEqual({ lineNumber: 3, column: 1 });
    v.keys("[d");
    expect(head(v)).toEqual({ lineNumber: 1, column: 2 });
  });

  it("takes a count, and wraps", () => {
    const { v } = setup(text, list);
    v.keys("2]d");
    expect(head(v)).toEqual({ lineNumber: 3, column: 1 });
    v.keys("3]d");
    expect(head(v)).toEqual({ lineNumber: 3, column: 1 });
    v.keys("[d[d");
    expect(head(v)).toEqual({ lineNumber: 5, column: 3 });
  });

  it("]D and [D go to the last and the first", () => {
    const { v } = setup(text, list);
    v.keys("]D");
    expect(head(v)).toEqual({ lineNumber: 5, column: 3 });
    v.keys("[D");
    expect(head(v)).toEqual({ lineNumber: 1, column: 2 });
  });

  it("each cursor goes to its own next", () => {
    const { v } = setup("|abc\nabc\n‖abc\nabc\nabc", list);
    v.keys("]d");
    expect(v.cursors.cursors.map((c) => c.head)).toEqual([
      { lineNumber: 1, column: 2 },
      { lineNumber: 5, column: 3 },
    ]);
  });

  it("shows what it landed on there, every one that starts there", () => {
    const { v, floats } = setup(text, list);
    v.keys("]d");
    expect(floats.opened).toEqual([
      {
        at: { lineNumber: 1, column: 2 },
        markdown: "**エラー**\n\nbad\n\n---\n\n**エラー**\n\nagain",
        prefer: "below",
        about: "diagnostic",
      },
    ]);
    expect(floats.focused).toBe(false);
    v.keys("]D");
    expect(floats.opened).toHaveLength(2);
  });

  it("as an operator's target it shows nothing", () => {
    const { v, floats } = setup("|abc\nabc", [diag(2, 2)]);
    v.keys("d]d");
    expect(floats.opened).toEqual([]);
  });

  it("goes on from one past the line's end, and shows that one", () => {
    const { v, floats } = setup(text, [diag(1, 4, "';' expected"), diag(3, 1)]);
    v.keys("]d");
    expect(head(v)).toEqual({ lineNumber: 1, column: 3 });
    expect(floats.opened[0]?.markdown).toContain("';' expected");
    v.keys("]d");
    expect(head(v)).toEqual({ lineNumber: 3, column: 1 });
  });

  it("d]d is an exclusive motion", () => {
    const { v } = setup("|abc\nabc", [diag(2, 2)]);
    v.keys("d]d");
    v.is("|bc");
  });

  it("without a server says so; with nothing published says that", () => {
    const none = setup(text, undefined);
    none.v.keys("]d");
    expect(none.v.engine.message?.text).toBe(
      "E: rust の言語サーバーはどれも診断を提供していません",
    );
    const empty = setup(text, []);
    empty.v.keys("]d");
    expect(empty.v.engine.message?.text).toBe(
      "移動できる診断はこれ以上ありません",
    );
  });
});

describe("gd", () => {
  it("shows a message as it is written, not as Markdown", () => {
    const { v, floats } = setup("a|b", [
      diag(1, 1, "`__init__` of *A*\n  list[str]"),
    ]);
    v.keys("gd");
    expect(floats.opened[0]?.markdown).toBe(
      "**エラー**\n\n\\`\\_\\_init\\_\\_\\` of \\*A\\*\\\n  list\\[str\\]",
    );
  });

  it("shows the line's diagnostics in a float below the cursor", () => {
    const { v, floats } = setup("a\nb|c\nd", [
      diag(1, 1, "other"),
      diag(2, 1, "first", "error", { source: "rustc", code: "E0308" }),
      diag(2, 2, "second", "warning"),
    ]);
    v.keys("gd");
    expect(floats.opened).toEqual([
      {
        at: { lineNumber: 2, column: 2 },
        markdown:
          "**エラー** · rustc(E0308)\n\nfirst\n\n---\n\n**警告**\n\nsecond",
        prefer: "below",
        about: "diagnostic",
      },
    ]);
  });

  it("again focuses it", () => {
    const { v, floats } = setup("a|b", [diag(1, 1)]);
    v.keys("gdgd");
    expect(floats.opened).toHaveLength(1);
    expect(floats.focused).toBe(true);
  });

  it("a line without one says so; without a server, that", () => {
    const { v, floats } = setup("a|b\ncd", [diag(2, 1)]);
    v.keys("gd");
    expect(v.engine.message?.text).toBe("カーソル位置に診断はありません");
    expect(floats.opened).toEqual([]);
    const none = setup("a|b", undefined);
    none.v.keys("gd");
    expect(none.v.engine.message?.text).toBe(
      "E: rust の言語サーバーはどれも診断を提供していません",
    );
  });
});
