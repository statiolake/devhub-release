/** Files dropped from the OS on an Editor window: shown in it, as `:e` shows a file; the rest listed. */

import { machineFile } from "../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import { bufferOfFile } from "./buffers";
import { setModified } from "./session.testKit";
import { listDropped } from "./drop";
import {
  bufferOf,
  currentWindowId,
  ok,
  windowOf,
  type Session,
  type SessionStep,
} from "./model";
import { openChosen, openPath } from "./open";
import { goToWindow, openWindow } from "./windows";
import { oneWindow } from "../core/tree.testKit";

function must(step: SessionStep): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

/** Two windows, `a.ts` in window 1, `b.ts` in window 2, which is current. */
function twoWindows(): { session: Session; left: number; right: number } {
  const made = openWindow(oneWindow("a.ts"), {});
  let s = must(made.step);
  s = must(goToWindow(s, made.window, { place: false }));
  s = must(openPath(s, { file: machineFile("b.ts") }));
  return { session: s, left: 1, right: made.window };
}

/** The split a step asks the tree for, as its words. */
function splitOf(step: SessionStep): readonly string[] | undefined {
  const effect = step.effects.find(
    (one) => one.type === "pane" && one.words[0] === "split",
  );
  return effect?.type === "pane" ? effect.words : undefined;
}

/** What the page does with a drop on `window` (`carryOutDrop`): the first file by `openChosen`, the rest listed. */
function openDropped(
  session: Session,
  window: number,
  paths: readonly string[],
): SessionStep {
  const [first, ...rest] = paths;
  return listDropped(
    first === undefined
      ? ok(session)
      : openChosen(session, {
          file: machineFile(first),
          window,
          beside: window,
        }),
    rest,
  );
}

describe("a drop", () => {
  it("an Editor window dropped on shows the file (it switches its buffer, as `:e`); the other keeps its own", () => {
    const { session, left, right } = twoWindows();
    const step = openDropped(session, left, ["/work/c.ts"]);
    const s = must(step);
    expect(bufferOf(s, windowOf(s, left).buffer).file?.path).toBe("/work/c.ts");
    expect(bufferOf(s, windowOf(s, right).buffer).file?.path).toBe(
      "/work/b.ts",
    );
    expect(splitOf(step)).toBeUndefined();
    expect(currentWindowId(s)).toBe(left);
  });

  it("leaves a changed buffer as it is, asking nothing (hidden, as `:e` with 'hidden')", () => {
    const { session, left } = twoWindows();
    const a = windowOf(session, left).buffer;
    const step = openDropped(setModified(session, a, true), left, [
      "/elsewhere/notes.md",
    ]);
    const s = must(step);
    expect(bufferOf(s, a)).toMatchObject({
      text: { modified: true },
      loaded: true,
    });
    // A file outside the Workspace folder opens as `:e /abs/path` does.
    expect(bufferOf(s, windowOf(s, left).buffer).file?.path).toBe(
      "/elsewhere/notes.md",
    );
  });

  it("several files: the first shown, the rest listed buffers not loaded yet", () => {
    const { session, left } = twoWindows();
    const step = openDropped(session, left, [
      "/work/c.ts",
      "/work/d.ts",
      "/work/b.ts",
    ]);
    const s = must(step);
    const d = bufferOfFile(s, machineFile("/work/d.ts"));
    expect(d).toBeDefined();
    expect(bufferOf(s, d!)).toMatchObject({ listed: true, loaded: false });
    // One that is open already stays the one buffer it is.
    expect(
      [...s.buffers.values()].filter((one) => one.file?.path === "/work/b.ts"),
    ).toHaveLength(1);
  });

  it("a file another window shows: the window dropped on shows it too (`switchbuf` uselast), nothing split", () => {
    const { session, left, right } = twoWindows();
    const step = openDropped(session, left, ["/work/b.ts"]);
    const s = must(step);
    expect(windowOf(s, left).buffer).toBe(windowOf(s, right).buffer);
    expect(splitOf(step)).toBeUndefined();
  });

  it("nothing dropped: nothing changes", () => {
    const { session, left } = twoWindows();
    expect(openDropped(session, left, []).session).toBe(session);
  });
});
