import { describe, expect, it } from "vitest";
import { KeyTrace, formatKeyTrace, traceKeyName } from "./keyTrace.js";

describe("the key trace", () => {
  it("keeps the last entries, oldest first", () => {
    let now = 0;
    const trace = new KeyTrace(3, () => ++now);
    for (const text of ["a", "b", "c", "d"]) trace.add("page", text);
    expect(trace.entries().map((e) => e.text)).toEqual(["b", "c", "d"]);
  });

  it("names keys, never what was typed", () => {
    expect(traceKeyName("a")).toBe("printable");
    expect(traceKeyName("あ")).toBe("printable");
    // One character to a person, written with several code points.
    expect(traceKeyName("か\u3099")).toBe("printable");
    expect(traceKeyName("👍🏽")).toBe("printable");
    expect(traceKeyName(" ")).toBe("printable");
    expect(traceKeyName("<CR>")).toBe("<CR>");
    expect(traceKeyName("<C-w>")).toBe("<C-w>");
  });

  it("merges rings by time", () => {
    const text = formatKeyTrace([
      { t: 2000, at: "pty-host", text: "second" },
      { t: 1000, at: "page", text: "first" },
    ]);
    expect(text.split("\n").map((l) => l.split(" ").pop())).toEqual([
      "first",
      "second",
    ]);
  });
});
