/**
 * `K` through the fake port and the fake float.
 */

import { describe, expect, it } from "vitest";
import type { Diagnostic, Feature } from "../../../model/languageRequests";
import {
  FakeFloats,
  FakeLanguageFeatures,
  fakeLanguages,
} from "../languageFeatures.testKit";
import { vim } from "../vim.testKit";

function setup(notation: string, provided: Feature[]) {
  const features = new FakeLanguageFeatures(new Set(provided), "fake-ls");
  const floats = new FakeFloats();
  const v = vim(notation, {
    language: { languages: fakeLanguages, features, floats },
    options: { "editor.language": "rust" },
  });
  return { v, features, floats };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

describe("K", () => {
  it("asks for the hover at the cursor and opens the float there", async () => {
    const { v, features, floats } = setup("a\nfo|o", ["hover"]);
    v.keys("K");
    expect(features.requests.map((r) => [r.feature, r.at])).toEqual([
      ["hover", { pos: { lineNumber: 2, column: 3 } }],
    ]);
    features.requests[0].resolve({ markdown: "```rust\nfn foo()\n```" });
    await flush();
    expect(floats.opened).toEqual([
      {
        at: { lineNumber: 2, column: 3 },
        markdown: "```rust\nfn foo()\n```",
        about: "hover",
      },
    ]);
    expect(floats.focused).toBe(false);
  });

  it("K again focuses the open float, asking nothing", async () => {
    const { v, features, floats } = setup("fo|o", ["hover"]);
    v.keys("K");
    features.requests[0].resolve({ markdown: "docs" });
    await flush();
    v.keys("K");
    expect(floats.focused).toBe(true);
    expect(features.requests).toHaveLength(1);
  });

  it("an empty answer says there is nothing", async () => {
    const { v, features, floats } = setup("fo|o", ["hover"]);
    v.keys("K");
    features.requests[0].resolve(null);
    await flush();
    expect(v.engine.message?.text).toBe("情報はありません");
    // At the cursor, as a key that cannot do what it asks (`feedback.ts`).
    expect(v.engine.message?.error).toBe(true);
    expect(floats.opened).toEqual([]);
  });

  it("on a diagnostic says it at once, and the hover under it", async () => {
    const { v, features, floats } = setup("a\nfo|o", ["hover"]);
    const on = (startColumn: number, message: string): Diagnostic => ({
      range: {
        startLineNumber: 2,
        startColumn,
        endLineNumber: 2,
        endColumn: startColumn + 1,
      },
      severity: "error",
      message,
    });
    features.diagnosticList = [on(1, "elsewhere"), on(3, "here")];
    v.keys("K");
    expect(floats.opened.map((one) => one.markdown)).toEqual([
      "**エラー**\n\nhere",
    ]);
    features.requests[0].resolve({ markdown: "docs" });
    await flush();
    expect(floats.opened[1]?.markdown).toBe(
      "**エラー**\n\nhere\n\n---\n\ndocs",
    );
  });

  it("on a diagnostic, no hover is no complaint", async () => {
    const asked = setup("|foo", ["hover"]);
    const one: Diagnostic = {
      range: {
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 1,
      },
      severity: "warning",
      message: "here",
    };
    asked.features.diagnosticList = [one];
    asked.v.keys("K");
    asked.features.requests[0].resolve(null);
    await flush();
    expect(asked.v.engine.message).toBeUndefined();
    const none = setup("|foo", []);
    none.features.diagnosticList = [one];
    none.v.keys("K");
    expect(none.v.engine.message).toBeUndefined();
    expect(none.floats.opened).toHaveLength(1);
  });

  it("a server's error is the error", async () => {
    const { v, features } = setup("fo|o", ["hover"]);
    v.keys("K");
    features.requests[0].reject(new Error("boom"));
    await flush();
    expect(v.engine.message?.text).toBe("E: fake-ls: boom");
  });

  it("without a provider says there is no server", () => {
    const { v, features, floats } = setup("fo|o", []);
    v.keys("K");
    expect(v.engine.message?.text).toBe(
      "E: rust の言語サーバーはどれもホバーを提供していません",
    );
    expect(features.requests).toHaveLength(0);
    expect(floats.opened).toEqual([]);
    // With no server of the language at all: the line that adds one.
    features.anyServer = false;
    v.keys("K");
    expect(v.engine.message?.text).toBe(
      "E: rust の言語サーバーが設定されていません。:lsp add で追加できます",
    );
  });
});
