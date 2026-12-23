/**
 * `gd` `gD` `CTRL-]` `CTRL-W ]` `gy` `gI` `declarationJump` through the
 * fake port.
 */

import { machineFile } from "../../../model/workspaceFile";
import { VIM_WINDOW_ENTRIES } from "../windowKeys.testKit";
import { FakeTree, oneWindow } from "../tree.testKit";
import { describe, expect, it } from "vitest";
import type { Feature, Location } from "../../../model/languageRequests";
import { SessionStore } from "../../session/host";
import { editBuffer } from "../../session/buffers";
import {
  currentBuffer,
  currentWindow,
  type Session,
  type SessionStep,
} from "../../session/model";
import { openPath } from "../../session/open";
import {
  FakeLanguageFeatures,
  fakeLanguages,
} from "../languageFeatures.testKit";
import { vim } from "../vim.testKit";
import { localDeclaration } from "../motions/searchWord";
import { declarationJump } from "./definition";
import { diagnosticFloat } from "./diagnostic";

function must(step: SessionStep): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

function start(): Session {
  const s = must(
    openPath(oneWindow(undefined, "/w"), { file: machineFile("a.rs") }),
  );
  return must(editBuffer(s, { buffer: 1 }));
}

function store(): SessionStore {
  return new SessionStore({ session: start(), effects: [] });
}

function setup(notation: string, provided: Feature[], session?: SessionStore) {
  const features = new FakeLanguageFeatures(new Set(provided), "fake-ls");
  const v = vim(notation, {
    language: { languages: fakeLanguages, features },
    options: { "editor.language": "rust" },
    session,
    // `declarationJump` has no key of its own; a binding gives it one.
    // `definitionSplit` on Vim's `<C-w>]`: the Editor binds none by default.
    // `gd` as Vim's text search: the Editor's `gd` is the diagnostics.
    entries: [
      ...VIM_WINDOW_ENTRIES,
      { ...declarationJump, keys: ["<F2>"] },
      { ...localDeclaration, keys: ["gd"] },
      { ...diagnosticFloat, keys: [] },
    ],
  });
  return { v, features };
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

describe("CTRL-] and gd with a server", () => {
  it("CTRL-] jumps to the first definition in this buffer", async () => {
    const { v, features } = setup("fo|o\nbar\nbaz", ["definition"], store());
    v.keys("<C-]>");
    expect(features.requests).toHaveLength(1);
    features.requests[0].resolve([at(3, 2), at(2, 1)]);
    await flush();
    expect(v.cursors.cursors[0].head).toEqual({ lineNumber: 3, column: 2 });
  });

  it("CTRL-] reports a server's error, never searching the text instead", async () => {
    const { v, features } = setup("fo|o\nbar\nfoo", ["definition"]);
    v.keys("<C-]>");
    features.requests[0].reject(new Error("boom"));
    await flush();
    expect(v.engine.message?.text).toBe("E: fake-ls: boom");
    expect(v.cursors.cursors[0].head).toEqual({ lineNumber: 1, column: 3 });
  });

  it("gd and gD search the text, asking nothing, as Neovim's do", () => {
    const { v, features } = setup("foo\nbar\nfo|o", [
      "declaration",
      "definition",
    ]);
    v.keys("gD");
    expect(v.cursors.cursors[0].head).toEqual({ lineNumber: 1, column: 1 });
    v.keys("Ggd");
    expect(features.requests).toHaveLength(0);
  });

  it("declarationJump asks for the declaration and jumps to it", async () => {
    const { v, features } = setup("fo|o\nbar", ["declaration"], store());
    v.keys("<F2>");
    expect(features.requests.map((r) => r.feature)).toEqual(["declaration"]);
    features.requests[0].resolve([at(2, 2)]);
    await flush();
    expect(v.cursors.cursors[0].head).toEqual({ lineNumber: 2, column: 2 });
  });

  it("no answer is an error naming the server", async () => {
    const { v, features } = setup("fo|o", ["definition"]);
    v.keys("<C-]>");
    features.requests[0].resolve([]);
    await flush();
    expect(v.engine.message?.text).toBe("E: fake-ls: 定義が見つかりません");
  });
});

describe("without a provider", () => {
  it("CTRL-] says there is no server", () => {
    const { v, features } = setup("fo|o", []);
    v.keys("<C-]>");
    expect(v.engine.message?.text).toBe(
      "E: rust の言語サーバーはどれも定義を提供していません",
    );
    expect(features.requests).toHaveLength(0);
  });

  it("gd searches the text", () => {
    const { v } = setup("foo\nbar\nba|r foo", []);
    v.keys("gd");
    expect(v.cursors.cursors[0].head.lineNumber).toBe(2);
  });
});

describe("gy and gI", () => {
  it("one answer is a jump", async () => {
    const { v, features } = setup("fo|o\nbar", ["implementation"], store());
    v.keys("gI");
    features.requests[0].resolve([at(2, 3)]);
    await flush();
    expect(v.cursors.cursors[0].head).toEqual({ lineNumber: 2, column: 3 });
  });

  it("several answers open a result list below", async () => {
    const tree = new FakeTree(start());
    const session = tree.store;
    const { v, features } = setup("fo|o\nbar", ["typeDefinition"], session);
    v.keys("gy");
    features.requests[0].resolve([at(2, 1), at(1, 2, "/w/b.rs")]);
    await flush();
    expect(tree.last?.slice(0, 2)).toEqual(["split", "down"]);
    await tree.made();
    const s = session.state;
    const list = currentBuffer(s).list;
    expect(list?.title).toBe("型定義: 2 箇所");
    expect(list?.text.split("\n")).toEqual(["/w/a.rs:2:1:bar", "/w/b.rs:1:2:"]);
  });
});

describe("CTRL-W ]", () => {
  it("opens the file in a split below", async () => {
    const tree = new FakeTree(start());
    const session = tree.store;
    const { v, features } = setup("fo|o", ["definition"], session);
    v.keys("<C-w>]");
    features.requests[0].resolve([at(4, 2, "/w/other.rs")]);
    await flush();
    expect(tree.last?.slice(0, 2)).toEqual(["split", "down"]);
    await tree.made();
    const s = session.state;
    expect(s.windows.size).toBe(2);
    const win = currentWindow(s);
    expect(currentBuffer(s).file?.path).toBe("/w/other.rs");
    expect(win.cursorsByBuffer.get(win.buffer)?.cursors[0].head).toEqual({
      lineNumber: 4,
      column: 2,
    });
  });
});
