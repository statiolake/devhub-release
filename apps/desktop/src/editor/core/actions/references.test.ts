/**
 * `gr` and `gO` through the fake port.
 */

import { nextMoment } from "../../../model/waiting.testKit";
import {
  aLocation,
  aDocumentSymbol,
} from "../../../model/languageRequests.testKit";
import { onRustFile, FakeTree } from "../tree.testKit";
import { describe, expect, it } from "vitest";
import type { DocumentSymbol, Feature } from "../../../model/languageRequests";
import type { SessionStore } from "../../session/host";
import { currentBuffer } from "../../session/model";
import {
  FakeLanguageFeatures,
  FakePickers,
  fakeLanguages,
} from "../languageFeatures.testKit";
import { vim } from "../vim.testKit";

function setup(notation: string, provided: Feature[], session?: SessionStore) {
  const features = new FakeLanguageFeatures(new Set(provided), "fake-ls");
  const symbols = new FakePickers();
  const v = vim(notation, {
    language: { languages: fakeLanguages, features, pickers: symbols },
    options: { "editor.language": "rust" },
    session,
  });
  return { v, features, symbols };
}

describe("gr", () => {
  it("opens a list even for one reference, asking with the declaration", async () => {
    const tree = new FakeTree(onRustFile());
    const session = tree.store;
    const { v, features } = setup("fo|o\nbar", ["references"], session);
    v.keys("gr");
    expect(features.requests[0].at).toEqual({
      pos: { lineNumber: 1, column: 3 },
      includeDeclaration: true,
    });
    features.requests[0].resolve([aLocation(2, 1)]);
    await nextMoment();
    await tree.made();
    const list = currentBuffer(session.state).list;
    expect(list?.title).toBe("参照: 1 箇所");
    expect(list?.text).toBe("/w/a.rs:2:1:bar");
  });

  it("no answer is an error naming the server", async () => {
    const { v, features } = setup("fo|o", ["references"]);
    v.keys("gr");
    features.requests[0].resolve([]);
    await nextMoment();
    expect(v.engine.message?.text).toBe("E: fake-ls: 参照が見つかりません");
  });

  it("a server's error is the error", async () => {
    const { v, features } = setup("fo|o", ["references"]);
    v.keys("gr");
    features.requests[0].reject(new Error("boom"));
    await nextMoment();
    expect(v.engine.message?.text).toBe("E: fake-ls: boom");
  });

  it("without a provider says so and asks nothing", () => {
    const { v, features } = setup("fo|o", []);
    v.keys("gr");
    expect(v.engine.message?.text).toBe(
      "E: rust の言語サーバーはどれも参照を提供していません",
    );
    expect(features.requests).toHaveLength(0);
  });
});

describe("gO", () => {
  const range = (line: number) => ({
    startLineNumber: line,
    startColumn: 1,
    endLineNumber: line,
    endColumn: 4,
  });
  const symbol: DocumentSymbol = aDocumentSymbol({
    name: "S",
    range: range(1),
    selectionRange: range(1),
  });

  it("hands the symbols to the picker", async () => {
    const { v, features, symbols } = setup("fo|o", ["documentSymbol"]);
    v.keys("gO");
    expect(features.requests[0].feature).toBe("documentSymbol");
    features.requests[0].resolve([symbol]);
    await nextMoment();
    expect(symbols.opened).toEqual([[symbol]]);
  });

  it("no symbols is an error; no provider says so", async () => {
    const { v, features, symbols } = setup("fo|o", ["documentSymbol"]);
    v.keys("gO");
    features.requests[0].resolve([]);
    await nextMoment();
    expect(v.engine.message?.text).toBe("E: fake-ls: シンボルが見つかりません");
    expect(symbols.opened).toEqual([]);
    const none = setup("fo|o", []);
    none.v.keys("gO");
    expect(none.v.engine.message?.text).toBe(
      "E: rust の言語サーバーはどれもドキュメントのシンボルを提供していません",
    );
  });
});
