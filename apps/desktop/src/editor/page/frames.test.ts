import { describe, expect, it } from "vitest";
import { emptySession, type Session } from "../session/model";
import { splitWindow } from "../session/windows";
import { tabNew } from "../session/tabs";
import { setModified } from "../session/buffers";
import { openPath } from "../session/open";
import {
  COMMAND_LINE_HEIGHT,
  pageFrames,
  statusLine,
  STATUS_LINE_HEIGHT,
  TAB_LINE_HEIGHT,
  tabLineItems,
} from "./frames";

const PAGE = { x: 0, y: 0, width: 800, height: 600 };
const start = (): Session => emptySession("/work").session;

describe("the page's frames", () => {
  it("lays one window over the page, its status line under it, the command line at the bottom", () => {
    const frames = pageFrames(start(), PAGE);
    expect(frames.tabLine).toBeUndefined();
    expect(frames.windows).toHaveLength(1);
    const [only] = frames.windows;
    const statusTop = 600 - COMMAND_LINE_HEIGHT - STATUS_LINE_HEIGHT;
    expect(only.editor).toEqual({ x: 0, y: 0, width: 800, height: statusTop });
    expect(only.status).toEqual({
      x: 0,
      y: statusTop,
      width: 800,
      height: STATUS_LINE_HEIGHT,
    });
    expect(only.separator).toBeUndefined();
    expect(only.current).toBe(true);
    expect(frames.commandLine).toEqual({
      x: 0,
      y: 600 - COMMAND_LINE_HEIGHT,
      width: 800,
      height: COMMAND_LINE_HEIGHT,
    });
  });

  it("lays two windows of a :vs side by side, a separator between them", () => {
    const s = splitWindow(start(), { side: "left" }).session;
    const frames = pageFrames(s, PAGE);
    const [left, right] = frames.windows;
    expect(left.editor.x).toBe(0);
    expect(left.separator).toEqual({
      x: left.editor.width,
      y: 0,
      width: 1,
      height: 600 - COMMAND_LINE_HEIGHT,
    });
    expect(right.editor.x).toBe(left.editor.width + 1);
    expect(right.editor.x + right.editor.width).toBe(800);
    expect(right.separator).toBeUndefined();
    // The new window is current and on the left.
    expect(left.current).toBe(true);
    expect(right.current).toBe(false);
  });

  it("stacks three windows of :sp, each with its own status line, sharing the height exactly", () => {
    let s = splitWindow(start(), { side: "above" }).session;
    s = splitWindow(s, { side: "above" }).session;
    const frames = pageFrames(s, PAGE);
    expect(frames.windows).toHaveLength(3);
    let y = 0;
    for (const w of frames.windows) {
      expect(w.editor.y).toBe(y);
      expect(w.status.y).toBe(w.editor.y + w.editor.height);
      expect(w.editor.width).toBe(800);
      y = w.status.y + w.status.height;
    }
    expect(y).toBe(600 - COMMAND_LINE_HEIGHT);
    const heights = frames.windows.map((w) => w.editor.height);
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1);
  });

  it("draws a tab line with two tab pages, and lays the current page's windows under it", () => {
    let s = splitWindow(start(), { side: "left" }).session;
    s = tabNew(s).session;
    const frames = pageFrames(s, PAGE);
    expect(frames.tabLine).toEqual({
      x: 0,
      y: 0,
      width: 800,
      height: TAB_LINE_HEIGHT,
    });
    expect(frames.windows).toHaveLength(1);
    expect(frames.windows[0].editor.y).toBe(TAB_LINE_HEIGHT);
  });
});

describe("the tab line", () => {
  it("is not drawn with one tab page", () => {
    expect(tabLineItems(start())).toBeUndefined();
  });

  it("names each page by its current window's buffer, counts its windows and marks the modified", () => {
    let s = openPath(start(), { path: "src/a.ts" }).session;
    s = splitWindow(s, { side: "above" }).session;
    s = tabNew(s).session;
    s = setModified(s, 1, true);
    expect(tabLineItems(s)).toEqual([
      {
        index: 0,
        label: "src/a.ts",
        windows: 2,
        modified: true,
        current: false,
      },
      {
        index: 1,
        label: "[No Name]",
        windows: 1,
        modified: false,
        current: true,
      },
    ]);
  });
});

describe("a status line", () => {
  it("says the name, the flags, the mode, the cursors and line:col", () => {
    const s = setModified(start(), 1, true);
    expect(
      statusLine(s, 1, { mode: "insert", cursors: 3, line: 4, column: 2 }),
    ).toEqual({
      name: "[No Name]",
      flags: ["[+]"],
      mode: "INSERT",
      cursors: "3 cursors",
      position: "4:2",
    });
    expect(
      statusLine(start(), 1, {
        mode: "normal",
        cursors: 1,
        line: 1,
        column: 1,
      }),
    ).toEqual({ name: "[No Name]", flags: [], mode: "", position: "1:1" });
  });
});
