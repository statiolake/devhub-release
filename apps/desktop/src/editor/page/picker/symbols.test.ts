import { aDocumentSymbol } from "../../../model/languageRequests.testKit";
import { describe, expect, it } from "vitest";
import type { DocumentSymbol } from "../../../model/languageRequests";
import { symbolItems } from "./symbols";

const r = (line: number, column = 1) => ({
  startLineNumber: line,
  startColumn: column,
  endLineNumber: line,
  endColumn: column + 1,
});

describe("symbolItems", () => {
  it("lists a container, then its children with the container's name", () => {
    const tree: DocumentSymbol[] = [
      aDocumentSymbol({
        name: "S",
        range: r(1),
        selectionRange: r(1, 8),
        children: [
          {
            name: "f",
            kind: "method",
            range: r(2),
            selectionRange: r(2, 5),
            children: [
              {
                name: "x",
                kind: "variable",
                range: r(3),
                selectionRange: r(3),
              },
            ],
          },
        ],
      }),
      { name: "main", kind: "function", range: r(9), selectionRange: r(9, 4) },
    ];
    expect(
      symbolItems(tree, "/w/a.rs").map((i) => [
        i.name,
        i.container,
        i.line,
        i.column,
      ]),
    ).toEqual([
      ["S", undefined, 1, 8],
      ["f", "S", 2, 5],
      ["x", "S.f", 3, 1],
      ["main", undefined, 9, 4],
    ]);
  });
});
