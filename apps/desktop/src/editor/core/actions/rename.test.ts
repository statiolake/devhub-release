/**
 * LS7: `grn` through the fake ports.
 */

import { describe, expect, it } from "vitest";
import type { Feature, WorkspaceEdit } from "../languageFeatures";
import {
  FakeLanguageFeatures,
  FakePrompts,
  FakeWorkspaceEdits,
  fakeLanguages,
} from "../testing/languageFeatures";
import { vim } from "../testing/vim";

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

function setup(notation: string, provided: Feature[]) {
  const features = new FakeLanguageFeatures(new Set(provided), "fake-ls");
  const prompts = new FakePrompts();
  const edits = new FakeWorkspaceEdits("/w/a.rs");
  const v = vim(notation, {
    language: { languages: fakeLanguages, features, prompts, edits },
    options: { filetype: "rust" },
  });
  return { v, features, prompts, edits };
}

const rename = (to: string): WorkspaceEdit => [
  {
    file: { on: "machine", path: "/w/a.rs" },
    edits: [
      {
        range: {
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: 1,
          endColumn: 4,
        },
        text: to,
      },
    ],
  },
];

describe("grn", () => {
  it("prepares, asks the name, renames at the cursor, applies in the command's undo step", async () => {
    const { v, features, prompts, edits } = setup("fo|o bar", [
      "rename",
      "prepareRename",
    ]);
    v.keys("grn");
    expect(features.requests[0].feature).toBe("prepareRename");
    features.requests[0].resolve({
      range: {
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 4,
      },
      placeholder: "foo",
    });
    await flush();
    expect(prompts.asked).toHaveLength(1);
    expect(prompts.asked[0]).toMatchObject({ kind: "input", default: "foo" });
    if (prompts.asked[0].kind === "input") prompts.asked[0].answer("baz");
    await flush();
    expect(features.requests[1]).toMatchObject({
      feature: "rename",
      at: { pos: { lineNumber: 1, column: 3 }, newName: "baz" },
    });
    features.requests[1].resolve(rename("baz"));
    await flush();
    expect(edits.applied).toHaveLength(1);
    v.is("|baz bar");
    v.keys("u").is("fo|o bar");
  });

  it("without prepareRename starts from the word under the cursor", async () => {
    const { v, features, prompts } = setup("fo|o bar", ["rename"]);
    v.keys("grn");
    expect(features.requests).toHaveLength(0);
    expect(prompts.asked[0]).toMatchObject({ kind: "input", default: "foo" });
  });

  it("a null prepare says the position cannot be renamed", async () => {
    const { v, features, prompts } = setup("fo|o", ["rename", "prepareRename"]);
    v.keys("grn");
    features.requests[0].resolve(null);
    await flush();
    expect(v.engine.message?.text).toBe("E: fake-ls: cannot rename here");
    expect(prompts.asked).toHaveLength(0);
  });

  it("a cancel, an empty or an unchanged name asks nothing more", async () => {
    for (const answer of [undefined, "", "  ", "foo"]) {
      const { v, features, prompts } = setup("fo|o", ["rename"]);
      v.keys("grn");
      if (prompts.asked[0].kind === "input") prompts.asked[0].answer(answer);
      await flush();
      expect(features.requests).toHaveLength(0);
      expect(v.engine.lastFailed).toBe(false);
    }
  });

  it("the applier's refusal is the command's error", async () => {
    const { v, features, prompts, edits } = setup("fo|o", ["rename"]);
    v.keys("grn");
    if (prompts.asked[0].kind === "input") prompts.asked[0].answer("bar");
    await flush();
    edits.refuse = "E: version moved";
    features.requests[0].resolve(rename("bar"));
    await flush();
    expect(v.engine.message?.text).toBe("E: version moved");
    v.is("fo|o");
  });

  it("a server's error is the error", async () => {
    const { v, features, prompts } = setup("fo|o", ["rename"]);
    v.keys("grn");
    if (prompts.asked[0].kind === "input") prompts.asked[0].answer("bar");
    await flush();
    features.requests[0].reject(new Error("boom"));
    await flush();
    expect(v.engine.message?.text).toBe("E: fake-ls: boom");
  });

  it("without a provider says so; no word says so", () => {
    const none = setup("fo|o", []);
    none.v.keys("grn");
    expect(none.v.engine.message?.text).toBe(
      "E: no language server for rust provides rename",
    );
    const blank = setup("|  x", ["rename"]);
    blank.v.keys("grn");
    expect(blank.v.engine.message?.text).toBe(
      "E: no word under the cursor to rename",
    );
  });
});
