import { describe, expect, it } from "vitest";
import { commandById } from "./commands.js";
import {
  BROWSER_OPENER_COMMANDS,
  BROWSER_OPENERS,
  browserOpeners,
  isHtmlFile,
} from "./fileOpeners.js";

describe("which file links open in a browser", () => {
  it("takes .html and .htm in any case, as a path or a file: URL", () => {
    for (const path of [
      "/w/out/report.html",
      "out/report.htm",
      "REPORT.HTML",
      "./a/b.HtM",
      "file:///w/out/report.html",
      "file:///w/out/report.html#summary",
    ])
      expect(isHtmlFile(path), path).toBe(true);
  });

  it("takes nothing else", () => {
    for (const path of [
      "/w/src/a.ts",
      "/w/out/report.html.bak",
      "/w/out/report.xhtml.md",
      "/w/html",
      "/w/out/.html/a.md",
      "README.md",
    ])
      expect(isHtmlFile(path), path).toBe(false);
  });

  it("offers both browsers for an HTML file on this machine, none on another or for another file", () => {
    expect(browserOpeners("/w/out/report.html", true)).toEqual([
      "builtin",
      "system",
    ]);
    expect(browserOpeners("/w/out/report.html", false)).toEqual([]);
    expect(browserOpeners("/w/src/a.ts", true)).toEqual([]);
  });

  it("names a DevHub command for each, reached from the command line", () => {
    for (const where of BROWSER_OPENERS)
      expect(commandById(BROWSER_OPENER_COMMANDS[where])?.needs).toBe(
        "workspace",
      );
  });
});
