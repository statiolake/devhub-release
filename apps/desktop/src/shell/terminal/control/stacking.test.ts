import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { CONTROL_Z } from "./stacking";

describe("the terminal surface's stacking order", () => {
  it("puts the cursor and the preedit over the grid, and the state over all", () => {
    const z = CONTROL_Z;
    expect(z.panes).toBeLessThan(z.notice);
    expect(z.notice).toBeLessThan(z.cursor);
    expect(z.cursor).toBeLessThan(z.preedit);
    expect(z.preedit).toBeLessThan(z.state);
  });

  it("is the only stacking order the surface's CSS states", async () => {
    const css = await readFile(
      new URL("./control.css", import.meta.url),
      "utf8",
    );
    for (const m of css.matchAll(/z-index:\s*([^;]+);/g))
      expect(m[1]).toMatch(/^(var\(--control-z-[a-zA-Z]+\)|-1)$/);
  });
});
