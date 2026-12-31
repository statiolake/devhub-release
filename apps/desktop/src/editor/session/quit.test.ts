import { aPageId } from "../../model/ids.testKit";
import { machineFile } from "../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import { must, oneWindow, madeWindow, aWindow } from "../core/tree.testKit";
import { updateBuffer } from "./buffers";
import { setModified } from "./session.testKit";
import { type Session } from "./model";
import { openPath } from "./open";
import { quitAll } from "./quit";

/** Windows 1 (a.ts) and 3 (c.ts, current), 2 (b.ts); d.ts hidden. */
function workspace(): Session {
  let s = oneWindow("d.ts");
  s = must(openPath(s, { file: machineFile("a.ts") }));
  for (const path of [aPageId("b.ts"), "c.ts"]) {
    s = madeWindow(s, { from: aWindow(1) });
    s = must(openPath(s, { file: machineFile(path) }));
  }
  return s;
}

describe("session :qa", () => {
  it("closes every place of the Editor's kind, from the current window's, all or none", () => {
    const s = setModified(workspace(), 1, true);
    const step = quitAll(s);
    expect(step.error).toBeUndefined();
    expect(step.session).toBe(s);
    expect(step.effects).toEqual([
      {
        type: "pane",
        words: ["close", `editor:${aWindow(3)}`, "--scope", "kind", "--top"],
      },
    ]);
  });

  it("a modified buffer the windows show, and no other: E37 naming it, nothing sent", () => {
    const s = workspace();
    const shown = s.windows.get(aWindow(3))!.bufferId;
    const step = quitAll(setModified(s, shown, true));
    expect(step.error?.words).toMatch(/^"c\.ts" /u);
    expect(step.effects).toEqual([]);
  });

  it(":qa! forces it: what the windows' buffers would lose goes", () => {
    expect(quitAll(workspace(), { force: true }).effects).toEqual([
      {
        type: "pane",
        words: [
          "close",
          `editor:${aWindow(3)}`,
          "--scope",
          "kind",
          "--top",
          "--force",
        ],
      },
    ]);
  });
});

describe("session :qa after a write", () => {
  it("a buffer being written makes the quit wait for the write (it does not stop on its modified)", () => {
    let s = workspace();
    s = setModified(s, 1, true);
    s = updateBuffer(s, 1, { writing: true });
    const step = quitAll(s);
    expect(step.error).toBeUndefined();
    expect(step.session).toBe(s);
    expect(step.effects).toEqual([
      { type: "afterWrites", then: { kind: "closeAll", force: false } },
    ]);
    expect(quitAll(s, { force: true }).effects).toEqual([
      { type: "afterWrites", then: { kind: "closeAll", force: true } },
    ]);
  });
});
