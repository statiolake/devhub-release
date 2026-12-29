/**
 * `:qa`: every Editor window's place closed, all or none, through the
 * tree's one close rule (`pane close --scope kind`); a modified buffer
 * only its windows show refuses it first, by the same rule
 * (`model/editorSession.ts`), as for `:q`.
 */

import { machineFile } from "../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import { must, oneWindow } from "../core/tree.testKit";
import { updateBuffer } from "./buffers";
import { setModified } from "./session.testKit";
import { type Session } from "./model";
import { openPath } from "./open";
import { quitAll } from "./quit";
import { goToWindow, openWindow } from "./windows";

/** Windows 1 (a.ts) and 3 (c.ts, current), 2 (b.ts); d.ts hidden. */
function workspace(): Session {
  let s = must(openPath(oneWindow(), { file: machineFile("d.ts") }));
  s = must(openPath(s, { file: machineFile("a.ts") }));
  for (const path of ["b.ts", "c.ts"]) {
    const made = openWindow(s, { from: 1 });
    s = must(goToWindow(must(made.step), made.window, { place: false }));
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
        words: ["close", "editor:3", "--scope", "kind", "--top"],
      },
    ]);
  });

  it("a modified buffer the windows show, and no other: E37 naming it, nothing sent", () => {
    const s = workspace();
    const shown = s.windows.get(3)!.buffer;
    const step = quitAll(setModified(s, shown, true));
    expect(step.error?.words).toMatch(/^"c\.ts" /u);
    expect(step.effects).toEqual([]);
  });

  it(":qa! forces it: what the windows' buffers would lose goes", () => {
    expect(quitAll(workspace(), { force: true }).effects).toEqual([
      {
        type: "pane",
        words: ["close", "editor:3", "--scope", "kind", "--top", "--force"],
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
