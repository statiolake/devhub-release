// @vitest-environment jsdom
/**
 * The virtual text of a line's diagnostics (`editor.diagnostics.virtual_text`).
 */

import { aDiagnostic } from "../../model/languageRequests.testKit";
import { describe, expect, it } from "vitest";
import type { Diagnostic } from "../../model/languageRequests";
import { virtualTextOf } from "./markers";

const d = (severity: Diagnostic["severity"], message: string): Diagnostic =>
  aDiagnostic(1, 1, severity, message);

describe("virtualTextOf", () => {
  it("is the first line of the worst one's message, in its severity, and +N for the others", () => {
    expect(
      virtualTextOf([
        d("hint", "consider this"),
        d("error", "mismatched types\nexpected i32"),
        d("warning", "unused"),
      ]),
    ).toEqual({ text: "mismatched types +2", severity: "error" });
  });

  it("takes the first of the worst", () => {
    expect(virtualTextOf([d("warning", "one"), d("warning", "two")])).toEqual({
      text: "one +1",
      severity: "warning",
    });
  });

  it("is the message alone for one", () => {
    expect(virtualTextOf([d("info", "a\nb")])).toEqual({
      text: "a",
      severity: "info",
    });
  });
});
