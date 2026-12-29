import type { PageId } from "./pageId.js";
import { aPageId, aWorkspaceId } from "./ids.testKit.js";
import { describe, expect, it } from "vitest";
import {
  TERMINALS_IDLE,
  TerminalPanes,
  type TerminalPaneObservation,
} from "./terminalActivity.js";
import { scratchModel } from "./workspaces.testKit.js";
import { newTab, selectTab, single, split, zoom } from "./layoutTree.js";
import { Workspace } from "./workspace.js";
import { workspaceId } from "./ids.js";
import { workspaceLocation } from "./location.js";

const WORKING = { status: "working", unread: undefined } as const;
const UNREAD = { status: "idle", unread: "idle" } as const;

function pane(id: PageId, running: boolean): TerminalPaneObservation {
  return { id, running };
}

const NONE: ReadonlySet<PageId> = new Set();
const on = (...ids: PageId[]): ReadonlySet<PageId> => new Set(ids);

const A = aPageId("raaaaaaaa");
const B = aPageId("rbbbbbbbb");
const C = aPageId("rcccccccc");

describe("a Workspace's terminals", () => {
  it("is idle and draws nothing until something runs", () => {
    const panes = new TerminalPanes();
    expect(panes.activity).toEqual(TERMINALS_IDLE);
    expect(panes.observe([pane(A, false)], NONE)).toBe(false);
    expect(panes.activity).toEqual(TERMINALS_IDLE);
  });

  it("says which terminal runs what, quiet or not, and that it moved", () => {
    const panes = new TerminalPanes();
    const vim = { ...pane(A, false), program: "vim" };
    expect(panes.observe([vim, pane(B, false)], NONE)).toBe(true);
    expect(panes.programs).toEqual([{ terminal: A, program: "vim" }]);
    expect(panes.activity).toEqual(TERMINALS_IDLE);
    expect(panes.observe([vim, pane(B, false)], NONE)).toBe(false);
    expect(panes.observe([pane(A, false), pane(B, false)], NONE)).toBe(true);
    expect(panes.programs).toEqual([]);
  });

  it("goes working → finished unseen → unread → viewed → read", () => {
    const panes = new TerminalPanes();
    expect(panes.observe([pane(A, true)], NONE)).toBe(true);
    expect(panes.activity).toEqual(WORKING);
    // The command exited, or went quiet: the same event here.
    expect(panes.observe([pane(A, false)], NONE)).toBe(true);
    expect(panes.activity).toEqual(UNREAD);
    // Still unread round after round while nobody looks.
    expect(panes.observe([pane(A, false)], NONE)).toBe(false);
    expect(panes.activity).toEqual(UNREAD);
    // Another terminal is on screen, not this one.
    expect(panes.observe([pane(A, false)], on(B))).toBe(false);
    expect(panes.activity).toEqual(UNREAD);
    // Now it is: read.
    expect(panes.observe([pane(A, false)], on(A))).toBe(true);
    expect(panes.activity).toEqual(TERMINALS_IDLE);
  });

  it("is never unread when it finishes while being looked at", () => {
    const panes = new TerminalPanes();
    panes.observe([pane(A, true)], on(A));
    panes.observe([pane(A, false)], on(A));
    expect(panes.activity).toEqual(TERMINALS_IDLE);
  });

  it("goes back to working when output resumes, and unread again when it settles", () => {
    const panes = new TerminalPanes();
    panes.observe([pane(A, true)], NONE);
    panes.observe([pane(A, false)], NONE);
    expect(panes.activity).toEqual(UNREAD);
    panes.observe([pane(A, true)], NONE);
    // Unread is still owed, and drawn as working (`unreadShows`).
    expect(panes.activity).toEqual({ status: "working", unread: "idle" });
    panes.observe([pane(A, false)], NONE);
    expect(panes.activity).toEqual(UNREAD);
  });

  it("is read by `read` for the terminals on screen only", () => {
    const panes = new TerminalPanes();
    panes.observe([pane(A, true), pane(B, true)], NONE);
    panes.observe([pane(A, false), pane(B, false)], NONE);
    expect(panes.activity).toEqual(UNREAD);
    // A is read; B is not on screen, so it is still owed.
    expect(panes.read(on(A))).toBe(false);
    expect(panes.activity).toEqual(UNREAD);
    // B closed: nothing left to look at, and so nothing left unread.
    expect(panes.observe([pane(A, false)], NONE)).toBe(true);
    expect(panes.activity).toEqual(TERMINALS_IDLE);
  });

  it("rolls several terminals up: working if any is, unread if any is", () => {
    const panes = new TerminalPanes();
    panes.observe([pane(A, true), pane(B, true)], NONE);
    panes.observe([pane(A, false), pane(B, true)], NONE);
    expect(panes.activity).toEqual({ status: "working", unread: "idle" });
  });

  it("forgets a terminal that closed, unread included", () => {
    const panes = new TerminalPanes();
    panes.observe([pane(A, true)], NONE);
    panes.observe([pane(A, false)], NONE);
    expect(panes.observe([], NONE)).toBe(true);
    expect(panes.activity).toEqual(TERMINALS_IDLE);
    // A terminal first seen idle was never seen working: no unread.
    panes.observe([pane(C, false)], NONE);
    expect(panes.activity).toEqual(TERMINALS_IDLE);
  });
});

describe("the model's half of seen", () => {
  const WS = workspaceId("550e8400-e29b-41d4-a716-446655440000");
  const OTHER = workspaceId("550e8400-e29b-41d4-a716-446655440001");

  /** A, B split in the first tab; C alone in the second; the first shown. */
  const LAYOUT = newTab(
    split(
      single({ id: A, of: "terminal" }),
      A,
      "right",
      { id: B, of: "terminal" },
      {
        focus: false,
      },
    ),
    { id: C, of: "terminal" },
    false,
  );

  function model() {
    const app = scratchModel();
    for (const [id, path] of [
      [WS, "/dev/a"],
      [OTHER, "/dev/b"],
    ] as const) {
      app.addWorkspace(
        new Workspace(id, workspaceLocation({ kind: "local", path })),
      );
    }
    app.setTerminalLayout(WS, LAYOUT);
    return app;
  }

  function terminalsOf(app: ReturnType<typeof model>) {
    return app.snapshot().workspaces.find((one) => one.id === WS)?.terminals;
  }

  /** One terminal working, then finished. */
  function finish(app: ReturnType<typeof model>, id: PageId) {
    app.observeTerminalActivity([{ workspaceId: WS, panes: [pane(id, true)] }]);
    app.observeTerminalActivity([
      { workspaceId: WS, panes: [pane(id, false)] },
    ]);
  }

  it("is on screen for the current tab of the Workspace in view, in front", () => {
    const app = model();
    expect(app.terminalsOnScreen(WS)).toEqual(NONE);
    app.setWindowFocused(true);
    app.selectContext({ kind: "workspace", workspaceId: WS });
    expect(app.terminalsOnScreen(WS)).toEqual(on(A, B));
    expect(app.terminalsOnScreen(OTHER)).toEqual(NONE);
    app.setTerminalLayout(WS, zoom(LAYOUT, B));
    expect(app.terminalsOnScreen(WS)).toEqual(on(B));
    app.setTerminalLayout(WS, selectTab(LAYOUT, 1));
    expect(app.terminalsOnScreen(WS)).toEqual(on(C));
    app.selectContext({ kind: "workspace", workspaceId: OTHER });
    expect(app.terminalsOnScreen(WS)).toEqual(NONE);
    app.selectContext({ kind: "workspace", workspaceId: WS });
    app.setWindowFocused(false);
    expect(app.terminalsOnScreen(WS)).toEqual(NONE);
  });

  it("raises unread for a Workspace nobody is looking at, and clears it when it is selected", () => {
    const app = model();
    app.setWindowFocused(true);
    app.observeTerminalActivity([{ workspaceId: WS, panes: [pane(A, true)] }]);
    expect(terminalsOf(app)).toEqual(WORKING);
    app.observeTerminalActivity([{ workspaceId: WS, panes: [pane(A, false)] }]);
    expect(terminalsOf(app)).toEqual(UNREAD);
    app.selectContext({ kind: "workspace", workspaceId: WS });
    expect(terminalsOf(app)).toEqual(TERMINALS_IDLE);
  });

  it("is not seen while DevHub is behind another window, and is read when it comes back", () => {
    const app = model();
    app.setWindowFocused(true);
    app.selectContext({ kind: "workspace", workspaceId: WS });
    app.setWindowFocused(false);
    finish(app, A);
    expect(terminalsOf(app)).toEqual(UNREAD);
    app.setWindowFocused(true);
    expect(terminalsOf(app)).toEqual(TERMINALS_IDLE);
  });

  it("is not seen in a tab behind, and is read when its tab is turned to", () => {
    const app = model();
    app.setWindowFocused(true);
    app.selectContext({ kind: "workspace", workspaceId: WS });
    finish(app, C);
    expect(terminalsOf(app)).toEqual(UNREAD);
    app.setTerminalLayout(WS, selectTab(LAYOUT, 1));
    expect(terminalsOf(app)).toEqual(TERMINALS_IDLE);
  });

  it("is not seen behind a zoomed pane, nor while another Workspace is in view, and is read when shown", () => {
    const app = model();
    app.setWindowFocused(true);
    app.selectContext({ kind: "workspace", workspaceId: WS });
    app.setTerminalLayout(WS, zoom(LAYOUT, B));
    finish(app, A);
    expect(terminalsOf(app)).toEqual(UNREAD);
    app.setTerminalLayout(WS, LAYOUT);
    expect(terminalsOf(app)).toEqual(TERMINALS_IDLE);
    app.selectContext({ kind: "workspace", workspaceId: OTHER });
    finish(app, A);
    expect(terminalsOf(app)).toEqual(UNREAD);
    app.selectContext({ kind: "workspace", workspaceId: WS });
    expect(terminalsOf(app)).toEqual(TERMINALS_IDLE);
  });

  it("finishing on screen raises nothing", () => {
    const app = model();
    app.setWindowFocused(true);
    app.selectContext({ kind: "workspace", workspaceId: WS });
    finish(app, B);
    expect(terminalsOf(app)).toEqual(TERMINALS_IDLE);
  });

  it("skips a Workspace it does not have, and only bumps the revision on a change", () => {
    const app = model();
    const before = app.snapshot().revision;
    app.observeTerminalActivity([
      { workspaceId: aWorkspaceId("gone"), panes: [pane(A, true)] },
      { workspaceId: WS, panes: [pane(A, false)] },
    ]);
    expect(app.snapshot().revision).toBe(before);
  });
});
