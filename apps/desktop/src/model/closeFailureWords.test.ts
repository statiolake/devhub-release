/**
 * Every reason the model can compute is one a person can read. That it crosses
 * the wire with the state that carries it is
 * `main/shell/snapshotWire.test.ts`'s.
 */

import { describe, expect, it } from "vitest";
import { DIAGNOSTIC_CODES } from "./close.js";
import { closeDiagnosticLabel } from "./closeFailureWords.js";

describe("the close vocabulary", () => {
  it("gives every diagnostic a sentence of its own", () => {
    const labels = DIAGNOSTIC_CODES.map(closeDiagnosticLabel);
    for (const label of labels) {
      expect(label.length).toBeGreaterThan(0);
    }
    expect(new Set(labels).size).toBe(DIAGNOSTIC_CODES.length);
  });

  it("never names a control somewhere else, or a code", () => {
    for (const code of DIAGNOSTIC_CODES) {
      const label = closeDiagnosticLabel(code);
      expect(label).not.toContain(code);
      expect(label).not.toMatch(/from the Sidebar/);
    }
  });
});
