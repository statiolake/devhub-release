import type { PageId } from "../../model/ids";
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
import {
  must,
  oneWindow,
  madeWindow,
  splits,
  aWindow,
} from "../core/tree.testKit";

/** Two windows, `a.ts` in window 1, `b.ts` in window 2, which is current. */
function twoWindows(): { session: Session; left: PageId; right: PageId } {
  const s = madeWindow(oneWindow("a.ts"));
  return {
    session: must(openPath(s, { file: machineFile("b.ts") })),
    left: aWindow(1),
    right: aWindow(2),
  };
}

/** As `carryOutDrop` (`page/drops.ts`) does. */
function openDropped(
  session: Session,
  windowId: PageId,
  paths: readonly string[],
): SessionStep {
  const [first, ...rest] = paths;
  return listDropped(
    first === undefined
      ? ok(session)
      : openChosen(session, {
          file: machineFile(first),
          windowId,
          beside: windowId,
        }),
    rest,
  );
}

describe("a drop", () => {
  it("an Editor window dropped on shows the file (it switches its buffer, as `:e`); the other keeps its own", () => {
    const { session, left, right } = twoWindows();
    const step = openDropped(session, left, ["/work/c.ts"]);
    const s = must(step);
    expect(bufferOf(s, windowOf(s, left).bufferId).file?.path).toBe(
      "/work/c.ts",
    );
    expect(bufferOf(s, windowOf(s, right).bufferId).file?.path).toBe(
      "/work/b.ts",
    );
    expect(splits(step)).toBe(false);
    expect(currentWindowId(s)).toBe(left);
  });

  it("leaves a changed buffer as it is, asking nothing (hidden, as `:e` with 'hidden')", () => {
    const { session, left } = twoWindows();
    const a = windowOf(session, left).bufferId;
    const step = openDropped(setModified(session, a, true), left, [
      "/elsewhere/notes.md",
    ]);
    const s = must(step);
    expect(bufferOf(s, a)).toMatchObject({
      text: { modified: true },
      loaded: true,
    });
    expect(bufferOf(s, windowOf(s, left).bufferId).file?.path).toBe(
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
    expect(windowOf(s, left).bufferId).toBe(windowOf(s, right).bufferId);
    expect(splits(step)).toBe(false);
  });

  it("nothing dropped: nothing changes", () => {
    const { session, left } = twoWindows();
    expect(openDropped(session, left, []).session).toBe(session);
  });
});
