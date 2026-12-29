/**
 * `gR` through the fake ports.
 */

import { nextMoment } from "../../../model/waiting.testKit";
import { describe, expect, it } from "vitest";
import type { WorkspaceEdit } from "../../../model/languageRequests";
import { withEdits } from "../languageFeatures.testKit";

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

describe("gR", () => {
  it("prepares, asks the name, renames at the cursor, applies in the command's undo step", async () => {
    const { v, features, prompts, edits } = withEdits("fo|o bar", [
      "rename",
      "prepareRename",
    ]);
    v.keys("gR");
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
    await nextMoment();
    expect(prompts.asked).toHaveLength(1);
    expect(prompts.asked[0]).toMatchObject({ kind: "input", default: "foo" });
    if (prompts.asked[0].kind === "input") prompts.asked[0].answer("baz");
    await nextMoment();
    expect(features.requests[1]).toMatchObject({
      feature: "rename",
      at: { pos: { lineNumber: 1, column: 3 }, newName: "baz" },
    });
    features.requests[1].resolve(rename("baz"));
    await nextMoment();
    expect(edits.applied).toHaveLength(1);
    v.is("|baz bar");
    v.keys("u").is("fo|o bar");
  });

  it("without prepareRename starts from the word under the cursor", async () => {
    const { v, features, prompts } = withEdits("fo|o bar", ["rename"]);
    v.keys("gR");
    expect(features.requests).toHaveLength(0);
    expect(prompts.asked[0]).toMatchObject({ kind: "input", default: "foo" });
  });

  it("a null prepare says the position cannot be renamed", async () => {
    const { v, features, prompts } = withEdits("fo|o", [
      "rename",
      "prepareRename",
    ]);
    v.keys("gR");
    features.requests[0].resolve(null);
    await nextMoment();
    expect(v.engine.message?.text).toBe(
      "E: fake-ls: ここでは名前を変更できません",
    );
    expect(prompts.asked).toHaveLength(0);
  });

  it("a cancel, an empty or an unchanged name asks nothing more", async () => {
    for (const answer of [undefined, "", "  ", "foo"]) {
      const { v, features, prompts } = withEdits("fo|o", ["rename"]);
      v.keys("gR");
      if (prompts.asked[0].kind === "input") prompts.asked[0].answer(answer);
      await nextMoment();
      expect(features.requests).toHaveLength(0);
      expect(v.engine.lastFailed).toBe(false);
    }
  });

  it("the applier's refusal is the command's error", async () => {
    const { v, features, prompts, edits } = withEdits("fo|o", ["rename"]);
    v.keys("gR");
    if (prompts.asked[0].kind === "input") prompts.asked[0].answer("bar");
    await nextMoment();
    edits.refuse = "E: version moved";
    features.requests[0].resolve(rename("bar"));
    await nextMoment();
    expect(v.engine.message?.text).toBe("E: version moved");
    v.is("fo|o");
  });

  it("a server's error is the error", async () => {
    const { v, features, prompts } = withEdits("fo|o", ["rename"]);
    v.keys("gR");
    if (prompts.asked[0].kind === "input") prompts.asked[0].answer("bar");
    await nextMoment();
    features.requests[0].reject(new Error("boom"));
    await nextMoment();
    expect(v.engine.message?.text).toBe("E: fake-ls: boom");
  });

  it("without a provider says so; no word says so", () => {
    const none = withEdits("fo|o", []);
    none.v.keys("gR");
    expect(none.v.engine.message?.text).toBe(
      "E: rust の言語サーバーはどれも名前の変更を提供していません",
    );
    const blank = withEdits("|  x", ["rename"]);
    blank.v.keys("gR");
    expect(blank.v.engine.message?.text).toBe(
      "E: カーソル位置に名前を変更する単語がありません",
    );
  });
});
