// @vitest-environment jsdom

/**
 * What the pointer said last is drawn until main's own is
 * (`DocumentModel.previewUntil`): letting a divider go never draws a frame
 * of the size it had before.
 */

import { nextMoment } from "../../model/waiting.testKit";
import { aWorkspaceId } from "../../model/ids.testKit";
import type { WorkspaceId } from "../../model/ids";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WindowArrangementWire } from "../../ipc/window";
import type { AppSnapshotWire } from "../../ipc/appShell";
import { previewed } from "../window/arrangement";
import { contextOf, DocumentModel } from "./documentModel";
import { fakeOf } from "../../model/fake.testKit";

/** The document's next frame, when the test says. */
let frame: (() => void) | undefined;
beforeEach(() => {
  frame = undefined;
  vi.stubGlobal("requestAnimationFrame", (draw: () => void) => {
    frame = draw;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  return () => {
    vi.unstubAllGlobals();
  };
});

const arrangement = (width: number) =>
  ({
    state: { sidebar: { width, collapsed: false } },
  }) as unknown as WindowArrangementWire;

function connected() {
  let push: (value: WindowArrangementWire) => void = () => undefined;
  const model = new DocumentModel(
    fakeOf<ConstructorParameters<typeof DocumentModel>[0]>("ShellBridge", {
      onWindowArrangement: (heard: typeof push) => {
        push = heard;
      },
    }),
  );
  /** The Sidebar's width at each change drawn. */
  const widths: (number | undefined)[] = [];
  model.subscribe(["arrangement", "preview"], () => {
    const now = model.get();
    widths.push(
      now.preview.sidebarWidth ?? now.arrangement?.state.sidebar.width,
    );
  });
  return {
    model,
    widths,
    say: (value: WindowArrangementWire) => {
      push(value);
    },
  };
}

describe("a preview main was told of", () => {
  it("stays until the frame main's own is drawn in", async () => {
    const { model, widths, say } = connected();
    say(arrangement(248));
    frame?.();
    model.preview({ sidebarWidth: 300 });
    let answer = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    model.previewUntil("sidebarWidth", answered);
    // Main says the arrangement, then answers; the frame comes after both.
    say(arrangement(300));
    answer();
    await answered;
    await Promise.resolve();
    expect(model.get().preview.sidebarWidth).toBe(300);
    frame?.();
    expect(model.get().preview).toEqual({});
    expect(new Set(widths)).toEqual(new Set([248, 300]));
    expect(widths.indexOf(300)).toBe(widths.lastIndexOf(248) + 1);
  });

  it("goes back to main's when main refuses, and leaves what the pointer has said since", async () => {
    const { model, say } = connected();
    say(arrangement(248));
    frame?.();
    model.preview({ sidebarWidth: 300 });
    model.previewUntil("sidebarWidth", Promise.reject(new Error("no")));
    await nextMoment();
    model.preview({ sidebarWidth: 320 });
    frame?.();
    expect(model.get().preview.sidebarWidth).toBe(320);
    model.previewUntil("sidebarWidth", Promise.reject(new Error("no")));
    await nextMoment();
    frame?.();
    expect(model.get().preview).toEqual({});
  });
});

describe("a Workspace the person has just chosen", () => {
  const SELECT = {
    type: "select_context",
    context: { kind: "workspace", workspaceId: aWorkspaceId("B") },
  } as const;
  const snapshot = (revision: number, workspaceId: WorkspaceId) =>
    ({
      revision,
      selection: { context: { kind: "workspace", workspaceId } },
    }) as unknown as AppSnapshotWire;
  const showing = (editorKey: string) =>
    ({
      state: { sidebar: {}, surface: { kind: "editor", editorKey } },
      trees: [
        { workspaceId: "A", editorKey: "a" },
        { workspaceId: "B", editorKey: "b" },
      ],
    }) as unknown as WindowArrangementWire;

  function world(asked: Promise<unknown>) {
    const raised = vi.fn();
    const model = new DocumentModel(
      fakeOf<ConstructorParameters<typeof DocumentModel>[0]>("ShellBridge", {
        dispatch: () => asked as never,
        raiseFailure: raised,
      }),
    );
    model.seed({
      snapshot: snapshot(1, aWorkspaceId("A")),
      arrangement: showing("a"),
    });
    /** What is drawn: the row selected, and the tree on screen. */
    const drawn = () => {
      const { snapshot: said, preview, arrangement } = model.get();
      if (said === undefined || arrangement === undefined) return undefined;
      return [
        contextOf(said, preview),
        previewed(arrangement.state, preview).surface,
      ];
    };
    return { model, drawn, raised };
  }
  const at = (workspaceId: WorkspaceId, editorKey: string) => [
    { kind: "workspace", workspaceId },
    { kind: "editor", editorKey },
  ];

  it("is drawn at once over what main said, which stays as main said it", async () => {
    let answer = (_: unknown) => {};
    const { model, drawn } = world(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const before = model.get();
    const asked = model.dispatch(SELECT);
    expect(drawn()).toEqual(at(aWorkspaceId("B"), "b"));
    expect(model.get().snapshot).toBe(before.snapshot);
    expect(model.get().arrangement).toBe(before.arrangement);
    // Main says the arrangement, then answers; the frame comes after both.
    model.seed({ arrangement: showing("b") });
    answer({ kind: "updated", snapshot: snapshot(2, aWorkspaceId("B")) });
    await asked;
    expect(drawn()).toEqual(at(aWorkspaceId("B"), "b"));
    frame?.();
    expect(model.get().preview).toEqual({});
    expect(drawn()).toEqual(at(aWorkspaceId("B"), "b"));
  });

  it("is main's again when main refuses", async () => {
    const { model, drawn, raised } = world(Promise.reject(new Error("no")));
    await model.dispatch(SELECT);
    frame?.();
    expect(drawn()).toEqual(at(aWorkspaceId("A"), "a"));
    expect(raised).toHaveBeenCalledOnce();
  });
});
