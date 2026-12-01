/**
 * LS2: the diagnostics of a buffer joined from the servers and the
 * extensions, and the status bar's counts.
 */

import { describe, expect, it } from "vitest";
import type { Diagnostic } from "../core/languageFeatures";
import { ExtensionDiagnostics, statusCounts } from "./diagnostics";

const diag = (
  line: number,
  severity: Diagnostic["severity"],
  message = "m",
): Diagnostic => ({
  range: {
    startLineNumber: line,
    startColumn: 1,
    endLineNumber: line,
    endColumn: 2,
  },
  severity,
  message,
});

describe("ExtensionDiagnostics", () => {
  it("joins an extension's items of the file, under its source, sorted", () => {
    let changed = 0;
    const ext = new ExtensionDiagnostics(() => {
      changed++;
    });
    ext.set("docker", "/w/a.rs", [diag(1, "warning")]);
    ext.set("docker", "/w/b.rs", [diag(9, "error")]);
    expect(changed).toBe(2);
    const joined = ext.join(
      [diag(2, "error", "rustc"), diag(0 + 3, "hint")],
      "/w/a.rs",
    );
    expect(joined.map((d) => [d.range.startLineNumber, d.source])).toEqual([
      [1, "docker"],
      [2, undefined],
      [3, undefined],
    ]);
  });

  it("an empty set clears the file; another file or none is the servers' alone", () => {
    const ext = new ExtensionDiagnostics(() => undefined);
    const servers = [diag(2, "error")];
    ext.set("x", "/w/a.rs", [diag(1, "info")]);
    ext.set("x", "/w/a.rs", []);
    expect(ext.join(servers, "/w/a.rs")).toBe(servers);
    expect(ext.join(servers, undefined)).toBe(servers);
  });
});

describe("statusCounts", () => {
  it("counts errors and warnings, the error role when there is an error", () => {
    expect(
      statusCounts([
        diag(1, "error"),
        diag(2, "error"),
        diag(3, "warning"),
        diag(4, "hint"),
      ]),
    ).toEqual({
      diagnostics: {
        label: "2 errors, 1 warning",
        detail: "2 errors, 1 warning, 1 hint",
        errors: true,
      },
    });
  });

  it("shows nothing without an error or a warning", () => {
    expect(statusCounts([])).toEqual({});
    expect(statusCounts([diag(1, "info")])).toEqual({});
  });
});
