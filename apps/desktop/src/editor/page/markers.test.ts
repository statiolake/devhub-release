// @vitest-environment jsdom
/**
 * The virtual text of a line's diagnostics (`editor.diagnostics.virtual_text`).
 */

import { describe, expect, it } from "vitest";
import type { Diagnostic } from "../core/languageFeatures";
import { virtualTextOf } from "./markers";

const d = (severity: Diagnostic["severity"], message: string): Diagnostic => ({
  range: {
    startLineNumber: 1,
    startColumn: 1,
    endLineNumber: 1,
    endColumn: 2,
  },
  severity,
  message,
});

describe("virtualTextOf", () => {
  it("is a ■ per diagnostic and the first line of the worst one's message, in its role", () => {
    expect(
      virtualTextOf([
        d("hint", "consider this"),
        d("error", "mismatched types\nexpected i32"),
        d("warning", "unused"),
      ]),
    ).toEqual({ text: "■■■ mismatched types", severity: "error" });
  });

  it("takes the first of the worst", () => {
    expect(virtualTextOf([d("warning", "one"), d("warning", "two")])).toEqual({
      text: "■■ one",
      severity: "warning",
    });
  });
});
