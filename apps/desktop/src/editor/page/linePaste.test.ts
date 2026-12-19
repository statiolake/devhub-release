import { describe, expect, it } from "vitest";
import { vim } from "../core/testing/vim";
import type { Platform } from "../../model/keyNotation";
import { lineRegistry } from "./linePaste";

/** A command line's engine on `platform`: `event` is the paste event's text, once. */
function line(
  notation: string,
  platform: Platform,
  options: { clipboard?: string; event?: string; mode?: "normal" } = {},
) {
  let event = options.event;
  const registry = lineRegistry(platform, () => {
    const text = event;
    event = undefined;
    return text;
  });
  return vim(notation, {
    registry,
    mode: options.mode ?? (notation.includes("[") ? "visual" : "insert"),
    ...(options.clipboard === undefined
      ? {}
      : { clipboard: options.clipboard }),
  });
}

describe("a command line's paste is one line", () => {
  it("off the Mac, Control-V in insert mode puts the clipboard as one line", () => {
    for (const platform of ["linux", "windows"] as const)
      line("ab|", platform, { clipboard: "x\ny\n" }).keys("<C-v>").is("abx y|");
  });

  it("on the Mac, Command-V does", () => {
    line("ab|", "mac", { clipboard: "x\ny" }).keys("<D-v>").is("abx y|");
  });

  it("the paste event's text, with its <Paste>, on every platform", () => {
    for (const platform of ["mac", "linux", "windows"] as const)
      line("|", platform, { clipboard: "stale", event: "w\nq\n" })
        .keys("<Paste>")
        .is("w q|");
  });

  it("a key bound to the act and the event go one way: the event's text once, then the clipboard", () => {
    const v = line("|", "linux", { clipboard: "c", event: "e" });
    v.keys("<Paste>").is("e|");
    v.keys("<C-v>").is("ec|");
  });

  it("in normal mode before the cursor, the cursor on its last character", () => {
    line("a|b", "linux", { clipboard: "x\ny\n", mode: "normal" })
      .keys("<Paste>")
      .is("ax |yb");
  });

  it("in visual mode in place of the selection", () => {
    line("a[bc]d", "mac", { clipboard: "1\n2" }).keys("<Paste>").is("a1 |2d");
  });

  it("Control-V off the Mac is still block visual in normal mode", () => {
    const v = line("a|b", "linux", { clipboard: "x", mode: "normal" });
    v.keys("<C-v>");
    expect(v.engine.mode).toBe("visualBlock");
  });

  it("a person's binding of the Editor's paste is the line's paste", () => {
    let event: string | undefined;
    const registry = lineRegistry("linux", () => {
      const text = event;
      event = undefined;
      return text;
    });
    const v = vim("a|b", {
      registry,
      mode: "normal",
      clipboard: "x\ny",
      bindings: [{ keys: "<F5>", in: "normal", command: "alias:guiPaste" }],
    });
    expect(v.keybindingProblems).toEqual([]);
    v.keys("<F5>").is("ax |yb");
  });

  it("keeps the Editor's keys for its paste: the clipboard's lines are never the line's", () => {
    const registry = lineRegistry("linux", () => undefined);
    expect(registry.insertAction("guiPasteInsert").keys).toContainEqual({
      keys: "<C-v>",
      on: ["windows", "linux"],
    });
    expect(registry.action("linePaste").keys).toContain("<Paste>");
  });
});
