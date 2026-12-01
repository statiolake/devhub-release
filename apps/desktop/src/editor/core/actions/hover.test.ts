/**
 * LS4: `K` through the fake port and the fake float.
 */

import { describe, expect, it } from "vitest";
import type { Feature } from "../languageFeatures";
import {
  FakeFloats,
  FakeLanguageFeatures,
  fakeLanguages,
} from "../testing/languageFeatures";
import { vim } from "../testing/vim";

function setup(notation: string, provided: Feature[]) {
  const features = new FakeLanguageFeatures(new Set(provided), "fake-ls");
  const floats = new FakeFloats();
  const v = vim(notation, {
    language: { languages: fakeLanguages, features, floats },
    options: { filetype: "rust" },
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
      { at: { lineNumber: 2, column: 3 }, markdown: "```rust\nfn foo()\n```" },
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
    expect(v.engine.message?.text).toBe("No information available");
    expect(floats.opened).toEqual([]);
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
      "E: no language server for rust provides hover",
    );
    expect(features.requests).toHaveLength(0);
    expect(floats.opened).toEqual([]);
  });
});
