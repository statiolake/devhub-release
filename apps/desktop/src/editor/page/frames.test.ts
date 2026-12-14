import { describe, expect, it } from "vitest";
import { emptySession, type Session } from "../session/model";
import { splitWindow } from "../session/windows";
import { tabClose, tabNew } from "../session/tabs";
import { setModified, updateBuffer } from "../session/buffers";
import { openPath } from "../session/open";
import {
  CONFLICT_FLAG,
  pageFrames,
  SASH_WIDTH,
  tabLineShown,
  STATUS_BAR_HEIGHT,
  statusLine,
  tabLineItems,
  WINDOW_TITLE_HEIGHT,
} from "./frames";
import { TAB_STRIP_HEIGHT } from "../../shell/components/tabStrip/metrics";

const PAGE = { x: 0, y: 0, width: 800, height: 600 };
const start = (): Session => emptySession("/work").session;
/** The windows' area: under the tab strip, over the status bar. */
const TOP = TAB_STRIP_HEIGHT;
const BOTTOM = 600 - STATUS_BAR_HEIGHT;

describe("the page's frames", () => {
  it("lays the tab strip on top, one window under it with no title, the status bar at the bottom", () => {
    const frames = pageFrames(start(), PAGE, 2);
    expect(frames.tabStrip).toEqual({
      x: 0,
      y: 0,
      width: 800,
      height: TAB_STRIP_HEIGHT,
    });
    expect(frames.windows).toHaveLength(1);
    const [only] = frames.windows;
    expect(only.editor).toEqual({
      x: 0,
      y: TOP,
      width: 800,
      height: BOTTOM - TOP,
    });
    expect(only.title).toBeUndefined();
    expect(only.separator).toBeUndefined();
    expect(only.current).toBe(true);
    expect(frames.statusBar).toEqual({
      x: 0,
      y: BOTTOM,
      width: 800,
      height: STATUS_BAR_HEIGHT,
    });
  });

  it("lays two windows of a :vs side by side, each titled, a separator between them", () => {
    const s = splitWindow(start(), { side: "left" }).session;
    const frames = pageFrames(s, PAGE, 2);
    const [left, right] = frames.windows;
    expect(left.editor.x).toBe(0);
    expect(left.title).toEqual({
      x: 0,
      y: TOP,
      width: left.editor.width,
      height: WINDOW_TITLE_HEIGHT,
    });
    expect(left.editor.y).toBe(TOP + WINDOW_TITLE_HEIGHT);
    expect(left.separator).toEqual({
      x: left.editor.width,
      y: TOP,
      width: 1,
      height: BOTTOM - TOP,
    });
    expect(right.editor.x).toBe(left.editor.width + 1);
    expect(right.editor.x + right.editor.width).toBe(800);
    expect(right.separator).toBeUndefined();
    // The new window is current and on the left.
    expect(left.current).toBe(true);
    expect(right.current).toBe(false);
  });

  it("puts a sash over each border between windows, straddling it, for the pointer to drag", () => {
    expect(pageFrames(start(), PAGE, 2).sashes).toEqual([]);
    const vs = pageFrames(
      splitWindow(start(), { side: "left" }).session,
      PAGE,
      2,
    );
    expect(vs.sashes).toHaveLength(1);
    const [sash] = vs.sashes;
    expect(sash.border.axis).toBe("row");
    expect(sash.rect).toEqual({
      x: 400 - SASH_WIDTH / 2,
      y: TOP,
      width: SASH_WIDTH,
      height: BOTTOM - TOP,
    });
    const sp = pageFrames(
      splitWindow(start(), { side: "above" }).session,
      PAGE,
      2,
    );
    expect(sp.sashes[0].border.axis).toBe("column");
    expect(sp.sashes[0].rect).toEqual({
      x: 0,
      y: TOP + Math.round((BOTTOM - TOP) / 2) - SASH_WIDTH / 2,
      width: 800,
      height: SASH_WIDTH,
    });
  });

  it("stacks three windows of :sp, each with its own title above it, sharing the height exactly", () => {
    let s = splitWindow(start(), { side: "above" }).session;
    s = splitWindow(s, { side: "above" }).session;
    const frames = pageFrames(s, PAGE, 2);
    expect(frames.windows).toHaveLength(3);
    let y = TOP;
    for (const w of frames.windows) {
      expect(w.title?.y).toBe(y);
      expect(w.editor.y).toBe(y + WINDOW_TITLE_HEIGHT);
      expect(w.editor.width).toBe(800);
      y = w.editor.y + w.editor.height;
    }
    expect(y).toBe(BOTTOM);
    const heights = frames.windows.map((w) => w.editor.height);
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1);
  });

  it("lays the current tab page's windows under the tab strip", () => {
    let s = splitWindow(start(), { side: "left" }).session;
    s = tabNew(s).session;
    const frames = pageFrames(s, PAGE, 2);
    expect(frames.windows).toHaveLength(1);
    expect(frames.windows[0].editor.y).toBe(TAB_STRIP_HEIGHT);
  });
});

describe("the tab strip", () => {
  it("has a tab with one tab page too", () => {
    expect(tabLineItems(start())).toEqual([
      {
        index: 0,
        id: 1,
        label: "[無名]",
        windows: 1,
        modified: false,
        current: true,
        container: false,
      },
    ]);
  });

  it("names each page by its current window's buffer, counts its windows and marks the modified", () => {
    let s = openPath(start(), { path: "src/a.ts" }).session;
    s = splitWindow(s, { side: "above" }).session;
    s = tabNew(s).session;
    s = setModified(s, 1, true);
    expect(tabLineItems(s)).toEqual([
      {
        index: 0,
        id: 1,
        label: "src/a.ts",
        windows: 2,
        modified: true,
        current: false,
        container: false,
      },
      {
        index: 1,
        id: 2,
        label: "[無名]",
        windows: 1,
        modified: false,
        current: true,
        container: false,
      },
    ]);
  });
});

describe("a container file's marks (CW6)", () => {
  it("is `[container]` in its tab, `api:` before its path and `Container` in the status", () => {
    const s = openPath(start(), {
      path: "/usr/lib/rustlib/src/lib.rs",
      on: "toolchain",
    }).session;
    expect(tabLineItems(s)).toEqual([
      {
        index: 0,
        id: 1,
        label: "/usr/lib/rustlib/src/lib.rs",
        windows: 1,
        modified: false,
        current: true,
        container: true,
      },
    ]);
    const state = { mode: "normal", cursors: 1, line: 1, column: 1 } as const;
    expect(statusLine(s, 1, state, "api")).toMatchObject({
      name: "api:/usr/lib/rustlib/src/lib.rs",
      flags: ["コンテナ"],
    });
    // Before main has said the container's name.
    expect(statusLine(s, 1, state).name).toBe(
      "container:/usr/lib/rustlib/src/lib.rs",
    );
  });
});

describe("a window's status", () => {
  it("says the name, modified, the flags in words, the mode, the cursors and the position", () => {
    const s = setModified(start(), 1, true);
    expect(
      statusLine(s, 1, { mode: "insert", cursors: 3, line: 4, column: 2 }),
    ).toEqual({
      name: "[無名]",
      modified: true,
      flags: [],
      mode: "挿入",
      cursors: "カーソル 3 個",
      position: "4 行、2 列",
    });
    expect(
      statusLine(start(), 1, {
        mode: "visualLine",
        cursors: 1,
        line: 1,
        column: 1,
      }),
    ).toEqual({
      name: "[無名]",
      modified: false,
      flags: [],
      mode: "ビジュアル 行",
      position: "1 行、1 列",
    });
  });

  it("says a read-only buffer and a conflict in Japanese, the conflict as the flag the status bar warns of", () => {
    const s = updateBuffer(start(), 1, {
      readOnly: true,
      conflict: { diskHash: "h" },
    });
    const state = { mode: "normal", cursors: 1, line: 1, column: 1 } as const;
    expect(statusLine(s, 1, state).flags).toEqual([
      "読み取り専用",
      CONFLICT_FLAG,
    ]);
  });
});

describe("'showtabline' (the tab strip's row)", () => {
  const area = (s: Session, stal: number) => {
    const frames = pageFrames(s, PAGE, stal);
    return { strip: frames.tabStrip.height, top: frames.windowArea.y };
  };

  it("with 1 (the default) is there with two tab pages and gone with one, the windows taking its row", () => {
    const one = start();
    expect(area(one, 1)).toEqual({ strip: 0, top: 0 });
    const two = tabNew(one).session;
    expect(area(two, 1)).toEqual({ strip: TAB_STRIP_HEIGHT, top: TOP });
    const back = tabClose(two).session;
    expect(area(back, 1)).toEqual({ strip: 0, top: 0 });
  });

  it("with 2 is always there, with 0 never", () => {
    const one = start();
    const two = tabNew(one).session;
    expect([one, two].map((s) => area(s, 2).strip)).toEqual([
      TAB_STRIP_HEIGHT,
      TAB_STRIP_HEIGHT,
    ]);
    expect([one, two].map((s) => area(s, 0).strip)).toEqual([0, 0]);
    expect(tabLineShown(1, 0)).toBe(false);
  });

  it("gives the freed row to the window, whole", () => {
    const frames = pageFrames(start(), PAGE, 1);
    expect(frames.windows[0].editor).toEqual({
      x: 0,
      y: 0,
      width: 800,
      height: BOTTOM,
    });
  });
});
