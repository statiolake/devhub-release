/**
 * LS5: `grr` and `gO` through the fake port.
 */

import { describe, expect, it } from "vitest";
import type { DocumentSymbol, Feature, Location } from "../languageFeatures";
import { SessionStore } from "../../session/host";
import { editBuffer } from "../../session/buffers";
import {
  currentBuffer,
  emptySession,
  type Session,
  type Step,
} from "../../session/model";
import { openPath } from "../../session/open";
import {
  FakeLanguageFeatures,
  FakeSymbols,
  fakeLanguages,
} from "../testing/languageFeatures";
import { vim } from "../testing/vim";

function must(step: Step): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

function store(): SessionStore {
  let s = must(openPath(must(emptySession("/w")), { path: "a.rs" }));
  s = must(editBuffer(s, { buffer: 1 }));
  return new SessionStore({ session: s, effects: [] });
}

function setup(notation: string, provided: Feature[], session?: SessionStore) {
  const features = new FakeLanguageFeatures(new Set(provided), "fake-ls");
  const symbols = new FakeSymbols();
  const v = vim(notation, {
    language: { languages: fakeLanguages, features, symbols },
    options: { filetype: "rust" },
    session,
  });
  return { v, features, symbols };
}

const at = (line: number, column: number, path = "/w/a.rs"): Location => ({
  file: { on: "machine", path },
  range: {
    startLineNumber: line,
    startColumn: column,
    endLineNumber: line,
    endColumn: column + 1,
  },
});
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

describe("grr", () => {
  it("opens a list even for one reference, asking with the declaration", async () => {
    const session = store();
    const { v, features } = setup("fo|o\nbar", ["references"], session);
    v.keys("grr");
    expect(features.requests[0].at).toEqual({
      pos: { lineNumber: 1, column: 3 },
      includeDeclaration: true,
    });
    features.requests[0].resolve([at(2, 1)]);
    await flush();
    const list = currentBuffer(session.state).list;
    expect(list?.title).toBe("references: 1 locations");
    expect(list?.text).toBe("/w/a.rs:2:1:bar");
  });

  it("no answer is an error naming the server", async () => {
    const { v, features } = setup("fo|o", ["references"]);
    v.keys("grr");
    features.requests[0].resolve([]);
    await flush();
    expect(v.engine.message?.text).toBe("E: fake-ls: no references found");
  });

  it("a server's error is the error", async () => {
    const { v, features } = setup("fo|o", ["references"]);
    v.keys("grr");
    features.requests[0].reject(new Error("boom"));
    await flush();
    expect(v.engine.message?.text).toBe("E: fake-ls: boom");
  });

  it("without a provider says so and asks nothing", () => {
    const { v, features } = setup("fo|o", []);
    v.keys("grr");
    expect(v.engine.message?.text).toBe(
      "E: no language server for rust provides references",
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
  const symbol: DocumentSymbol = {
    name: "S",
    kind: "struct",
    range: range(1),
    selectionRange: range(1),
  };

  it("hands the symbols to the picker", async () => {
    const { v, features, symbols } = setup("fo|o", ["documentSymbol"]);
    v.keys("gO");
    expect(features.requests[0].feature).toBe("documentSymbol");
    features.requests[0].resolve([symbol]);
    await flush();
    expect(symbols.opened).toEqual([[symbol]]);
  });

  it("no symbols is an error; no provider says so", async () => {
    const { v, features, symbols } = setup("fo|o", ["documentSymbol"]);
    v.keys("gO");
    features.requests[0].resolve([]);
    await flush();
    expect(v.engine.message?.text).toBe("E: fake-ls: no symbols found");
    expect(symbols.opened).toEqual([]);
    const none = setup("fo|o", []);
    none.v.keys("gO");
    expect(none.v.engine.message?.text).toBe(
      "E: no language server for rust provides document symbols",
    );
  });
});
