/**
 * `g.` through the fake ports.
 */

import { describe, expect, it } from "vitest";
import type { CodeAction, Feature } from "../../../model/languageRequests";
import {
  FakeLanguageFeatures,
  FakePrompts,
  FakeWorkspaceEdits,
  fakeLanguages,
} from "../languageFeatures.testKit";
import { vim } from "../vim.testKit";

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

function setup(
  notation: string,
  provided: Feature[] = ["codeAction", "executeCommand"],
) {
  const features = new FakeLanguageFeatures(new Set(provided), "fake-ls");
  const prompts = new FakePrompts();
  const edits = new FakeWorkspaceEdits("/w/a.rs");
  const v = vim(notation, {
    language: { languages: fakeLanguages, features, prompts, edits },
    options: { "editor.language": "rust" },
  });
  return { v, features, prompts, edits };
}

const edit = (text: string): CodeAction["edit"] => [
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
        text,
      },
    ],
  },
];

function choose(prompts: FakePrompts, index: number | undefined) {
  const q = prompts.asked.at(-1);
  if (q?.kind !== "choose") throw new Error("no quick pick");
  q.answer(index);
}

describe("g.", () => {
  it("asks at the cursor, lists the actions (preferred first, kind, disabled) and applies the chosen edit in one undo step", async () => {
    const { v, features, prompts, edits } = setup("fo|o bar");
    v.keys("g.");
    expect(features.requests[0].at).toEqual({
      range: {
        startLineNumber: 1,
        startColumn: 3,
        endLineNumber: 1,
        endColumn: 3,
      },
    });
    const actions: CodeAction[] = [
      { title: "Extract", kind: "refactor.extract", edit: edit("x") },
      { title: "Fix", kind: "quickfix", preferred: true, edit: edit("baz") },
      { title: "Nope", disabled: "not here" },
    ];
    features.requests[0].resolve(actions);
    await flush();
    const asked = prompts.asked[0];
    expect(asked.kind === "choose" && asked.rows).toEqual([
      { label: "Fix", detail: "quickfix" },
      { label: "Extract", detail: "refactor.extract" },
      { label: "Nope", unavailable: "not here" },
    ]);
    choose(prompts, 0);
    await flush();
    expect(edits.applied).toHaveLength(1);
    v.is("|baz bar");
    v.keys("u").is("fo|o bar");
  });

  it("a command goes to the server that offered it, and its wait ignores the buffer changing", async () => {
    const { v, features, prompts } = setup("fo|o");
    v.keys("g.");
    features.requests[0].resolve([
      {
        title: "Run",
        server: "other-ls",
        command: { title: "Run", command: "x.run", arguments: [1] },
      },
    ]);
    await flush();
    choose(prompts, 0);
    await flush();
    expect(features.requests[1]).toMatchObject({
      feature: "executeCommand",
      at: {
        server: "other-ls",
        command: { title: "Run", command: "x.run", arguments: [1] },
      },
    });
    // the server's own edit arrives meanwhile
    v.buffer.pushEditOperations(
      v.cursors,
      [
        {
          range: {
            startLineNumber: 1,
            startColumn: 1,
            endLineNumber: 1,
            endColumn: 2,
          },
          text: "F",
        },
      ],
      () => v.cursors,
    );
    features.requests[1].resolve(null);
    await flush();
    expect(v.engine.lastFailed).toBe(false);
    expect(v.engine.waiting).toBe(false);
  });

  it("an edit and a command: the edit first, then the command", async () => {
    const { v, features, prompts, edits } = setup("fo|o");
    v.keys("g.");
    features.requests[0].resolve([
      {
        title: "Both",
        server: "s",
        edit: edit("a"),
        command: { title: "c", command: "c" },
      },
    ]);
    await flush();
    choose(prompts, 0);
    await flush();
    expect(edits.applied).toHaveLength(1);
    expect(features.requests[1].feature).toBe("executeCommand");
  });

  it("visual mode asks at the selection and returns to normal mode", async () => {
    const { v, features } = setup("a|bc de\nxyz", ["codeAction"]);
    v.keys("vjl");
    v.keys("g.");
    expect(features.requests[0].at).toEqual({
      range: {
        startLineNumber: 1,
        startColumn: 2,
        endLineNumber: 2,
        endColumn: 4,
      },
    });
    expect(v.mode).toBe("normal");
  });

  it("asks about the whole of the last character, and of a block's columns", () => {
    const one = setup("a|b😀c", ["codeAction"]);
    one.v.keys("vlg.");
    expect(one.features.requests[0].at).toMatchObject({
      range: { startColumn: 2, endColumn: 5 },
    });
    const block = setup("abc|d\nefgh", ["codeAction"]);
    block.v.keys("<C-v>jhhg.");
    expect(block.features.requests[0].at).toEqual({
      range: {
        startLineNumber: 1,
        startColumn: 2,
        endLineNumber: 2,
        endColumn: 5,
      },
    });
  });

  it("a cancel, a disabled choice and no actions do nothing", async () => {
    const a = setup("fo|o");
    a.v.keys("g.");
    a.features.requests[0].resolve([{ title: "Fix", edit: edit("x") }]);
    await flush();
    choose(a.prompts, undefined);
    await flush();
    expect(a.edits.applied).toHaveLength(0);
    expect(a.v.engine.lastFailed).toBe(false);
    const b = setup("fo|o");
    b.v.keys("g.");
    b.features.requests[0].resolve([]);
    await flush();
    expect(b.v.engine.message?.text).toBe("コードアクションはありません");
    expect(b.prompts.asked).toHaveLength(0);
  });

  it("the applier's refusal and a server's error are the command's", async () => {
    const a = setup("fo|o");
    a.v.keys("g.");
    a.features.requests[0].resolve([{ title: "Fix", edit: edit("x") }]);
    await flush();
    a.edits.refuse = "E: version moved";
    choose(a.prompts, 0);
    await flush();
    expect(a.v.engine.message?.text).toBe("E: version moved");
    const b = setup("fo|o");
    b.v.keys("g.");
    b.features.requests[0].reject(new Error("boom"));
    await flush();
    expect(b.v.engine.message?.text).toBe("E: fake-ls: boom");
  });

  it("without a provider says so", () => {
    const { v } = setup("fo|o", []);
    v.keys("g.");
    expect(v.engine.message?.text).toBe(
      "E: rust の言語サーバーはどれもコードアクションを提供していません",
    );
  });
});
