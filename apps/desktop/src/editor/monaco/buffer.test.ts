// @vitest-environment jsdom
/**
 * The F1 contract (`core/bufferContract.suite.ts`) on `MonacoBuffer` over a
 * real `ITextModel`, as `core/stringBuffer.test.ts` runs it on the double.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { bufferContract } from "../core/bufferContract.suite";
import { MonacoBuffer, createModel, selectionsToPlaces } from "./buffer";
import { monacoUnderJsdom } from "./jsdom.testing";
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
