/**
 * Insert `<C-s>`, trigger characters and the label's Markdown.
 */

import { describe, expect, it } from "vitest";
import type { Feature, SignatureHelp } from "../../../model/languageRequests";
import {
  FakeLanguageFeatures,
  FakeSignature,
} from "../languageFeatures.testKit";
import { vim } from "../vim.testKit";
import { signatureMarkdown } from "./signature";

function setup(provided: readonly Feature[] = ["signatureHelp"]) {
  const signature = new FakeSignature();
  const features = new FakeLanguageFeatures(new Set(provided));
  features.triggers = { signatureHelp: ["(", ","] };
  const v = vim("|", {
    options: { "editor.language": "python" },
    language: { signature, features },
  });
  return { v, signature };
}

describe("signature help keys", () => {
  it("<C-s> asks, and does nothing without a server", () => {
    const { v, signature } = setup();
    v.keys("i<C-s>");
    expect(signature.done).toEqual(["open"]);
    const none = setup([]);
    none.v.keys("i<C-s>");
    expect(none.signature.done).toEqual([]);
    expect(none.v.engine.message).toBeUndefined();
  });

  it("a trigger character asks with it; while shown any character asks again", () => {
    const { v, signature } = setup();
    v.keys("if(");
    v.keys("a");
    expect(signature.done).toEqual(["open auto trigger (", "open auto"]);
  });

  it("a character that is not a trigger asks nothing while hidden", () => {
    const { v, signature } = setup();
    v.keys("iab");
    expect(signature.done).toEqual([]);
  });

  it("leaving insert mode closes it", () => {
    const { v, signature } = setup();
    v.keys("i<C-s><Esc>");
    expect(signature.done).toEqual(["open", "close"]);
  });
});

describe("signatureMarkdown", () => {
  const help: SignatureHelp = {
    signatures: [
      {
        label: "f(a: int, b: str)",
        documentation: "Does f.",
        parameters: [
          { label: [2, 8], documentation: "the a" },
          { label: "b: str" },
        ],
      },
      { label: "f()", parameters: [] },
    ],
    active: 0,
    activeParameter: 0,
  };
  it("fences the label, names the active parameter, adds the documentation", () => {
    expect(signatureMarkdown(help, "python")).toBe(
      "*1/2*\n\n```python\nf(a: int, b: str)\n```\n\n**a: int**: the a\n\nDoes f.",
    );
  });
  it("is nothing for no signature", () => {
    expect(signatureMarkdown({ ...help, signatures: [] }, "python")).toBe(
      undefined,
    );
  });
});
