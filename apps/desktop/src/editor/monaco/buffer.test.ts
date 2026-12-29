// @vitest-environment jsdom
/**
 * The contract (`core/bufferContract.suite.ts`) on `MonacoBuffer` over a
 * real `ITextModel`, as `core/stringBuffer.test.ts` runs it on the double.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { bufferContract } from "../core/bufferContract.suite";
import { fromDocument } from "../core/buffer";
import { oneCaret } from "../core/types";
import { MonacoBuffer, createModel, selectionsToPlaces } from "./buffer";
import { monacoUnderJsdom } from "./jsdom.testKit";
import { monaco } from "./load";

beforeAll(monacoUnderJsdom);

describe("MonacoBuffer keeps the TextBuffer contract", () => {
  for (const contract of bufferContract(
    (text, init) => new MonacoBuffer(1, createModel(text, init)),
  )) {
    it(contract.name, contract.run);
  }
});

describe("selections as places", () => {
  it("sorts by head, keeps the primary (Monaco's first) and merges equal heads", () => {
    const s = (l: number, c: number) => new monaco.Selection(l, c, l, c);
    expect(selectionsToPlaces([s(3, 1), s(1, 2), s(3, 1), s(2, 1)])).toEqual({
      cursors: [
        {
          head: { lineNumber: 1, column: 2 },
          anchor: { lineNumber: 1, column: 2 },
        },
        {
          head: { lineNumber: 2, column: 1 },
          anchor: { lineNumber: 2, column: 1 },
        },
        {
          head: { lineNumber: 3, column: 1 },
          anchor: { lineNumber: 3, column: 1 },
        },
      ],
      primary: 2,
    });
  });
});

describe("two windows' buffers over one model", () => {
  it("hand their listeners the same change, so the engines hear it once (EditorHub)", () => {
    const model = createModel("abc", {});
    const a = new MonacoBuffer(1, model);
    const b = new MonacoBuffer(1, model);
    const heard: unknown[] = [];
    a.onDidChangeContent((change) => heard.push(change));
    b.onDidChangeContent((change) => heard.push(change));
    model.setValue("xyz");
    expect(heard).toHaveLength(2);
    expect(heard[0]).toBe(heard[1]);
    model.dispose();
  });
});

describe("an edit up to the document's end", () => {
  for (const [name, text, end] of [
    ["LF buffer, LF text", "a\nb", "\n"],
    ["LF buffer, CRLF text", "a\nb", "\r\n"],
    ["CRLF buffer, LF text", "a\r\nb", "\n"],
    ["CRLF buffer, CRLF text", "a\r\nb", "\r\n"],
  ] as const) {
    it(`leaves no empty line after it (${name})`, () => {
      const buffer = new MonacoBuffer(1, createModel(text));
      const edits = fromDocument(buffer, [
        {
          range: {
            startLineNumber: 2,
            startColumn: 1,
            endLineNumber: 3,
            endColumn: 1,
          },
          text: `c${end}`,
        },
      ]);
      const at = oneCaret({ lineNumber: 1, column: 1 });
      buffer.pushEditOperations(at, [...edits], () => at);
      expect(buffer.getLineCount()).toBe(2);
      expect(buffer.getLineContent(2)).toBe("c");
    });
  }

  const span = (
    fromLine: number,
    from: number,
    toLine: number,
    to: number,
  ) => ({
    startLineNumber: fromLine,
    startColumn: from,
    endLineNumber: toLine,
    endColumn: to,
  });
  for (const [name, edits, left] of [
    ["the empty lines at the end", [["", span(2, 1, 4, 1)]], ["a"]],
    ["every line", [["", span(1, 1, 4, 1)]], [""]],
    [
      "each line apart",
      [
        ["", span(2, 1, 3, 1)],
        ["", span(3, 1, 4, 1)],
      ],
      ["a"],
    ],
    [
      "the lines after one written again",
      [
        ["b\n", span(1, 1, 2, 1)],
        ["", span(2, 1, 4, 1)],
      ],
      ["b"],
    ],
    [
      "every line, for others after the end",
      [
        ["", span(1, 1, 4, 1)],
        ["x\ny\n", span(4, 1, 4, 1)],
      ],
      ["x", "y"],
    ],
    ["all but one empty line", [["", span(3, 1, 4, 1)]], ["a", ""]],
  ] as const) {
    it.each(["\n", "\r\n"])(`takes out ${name} (%j)`, (eol) => {
      const buffer = new MonacoBuffer(1, createModel(["a", "", ""].join(eol)));
      const at = oneCaret({ lineNumber: 1, column: 1 });
      const inBuffer = fromDocument(
        buffer,
        edits.map(([text, range]) => ({ text, range })),
      );
      buffer.pushEditOperations(at, [...inBuffer], () => at);
      expect(buffer.getValue()).toBe(left.join(eol));
    });
  }
});
