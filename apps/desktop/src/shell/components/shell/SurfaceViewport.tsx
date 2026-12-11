/**
 * What the shell region draws in the content area: the three states in which
 * no region has anything to show there — starting up, a workbench being
 * rebuilt, a Workspace whose folder has gone — and the dividers: the seam
 * between the two halves of a split, and the one left of (or above) the
 * right area.
 *
 * The states are drawn *in place of* a region, in that region's rectangle
 * (`windowLayout.ts`); a region that existed only to say "there is nothing
 * here" would be an empty room.
 *
 * # The dividers
 *
 * A divider is a one-pixel line flush against both neighbours
 * (project-items#178, #190): the layout leaves exactly `SEAM_LINE` between
 * them. What the hand finds is wider: the divider's grab reaches
 * `SEAM_REACH` past the line on either side, over the neighbours — over a
 * conversation, a terminal, a browser's page — because the divider is drawn
 * over every region (`--z-chrome`). A press takes the pointer
 * (`setPointerCapture`), so the drag follows it over whatever is under it,
 * a page's webview included, until it is let go; while it is held, a
 * page takes no pointer at all (document.css).
 */

import {
  useCallback,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  clampSplitRatio,
  workspaceForContext,
  type AppSnapshot,
  type WorkspaceSnapshot,
} from "../../../ipc/appShell";
import { useShellPage } from "../../ShellPageContext";
import { previewLayout, useWindowLayout } from "../../window/arrangement";
import { useDragShield } from "../../window/dragShield";
import { closeDiagnosticLabel, closeFailureLabel } from "./diagnosticLabel";
import { Failure, Waiting } from "./SurfaceState";
import {
  SIDE_MAX_SHARE as TERMINAL_MAX_SHARE,
  SIDE_MIN_SHARE as TERMINAL_MIN_SHARE,
  clampSideShare as clampTerminalShare,
} from "../../../model/sideArea";
import {
  surfaceRect,
  terminalExtent,
  terminalSeam,
  terminalStacked,
  workbenchRect,
  type LayoutRect,
} from "../../../model/windowLayout";

/**
 * The divider between the Agent and its right area, where the layout puts
 * it: upright right of a full Agent, level under a split's. `extent` is what
 * a drag's share is a share *of* (`terminalExtent`).
 */
export interface TerminalSeamArea extends LayoutRect {
  readonly share: number;
  readonly stacked: boolean;
  readonly extent: LayoutRect;
}

/** The workbench's rectangle, the content area's width, and the right area's divider. */
interface WorkbenchArea extends LayoutRect {
  readonly contentWidth: number;
  readonly terminalSeam?: TerminalSeamArea;
}

/**
 * The divider left of the right area (`model/sideArea.ts`), or above it under
 * a split's Agent. What it moves is the right area's share of what it shares
 * with the Agent (`extent`). Exported for the browser's Electron suite, which
 * drags it across a page.
 */
export function TerminalSeam({
  seam,
  onPreview,
  onCommit,
}: {
  readonly seam: TerminalSeamArea;
  readonly onPreview: (share: number) => void;
  readonly onCommit: (share: number) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const preview = useRef(seam.share);
  const stacked = seam.stacked;
  const shareAt = (clientX: number, clientY: number): number | undefined => {
    const extent = seam.extent;
    // The terminal is past the pointer — right of it, or under it when it is
    // stacked under a split's Agent: its share is what is left of the area
    // past the divider's middle.
    if (stacked) {
      const available = extent.height - seam.height;
      if (available <= 0) return undefined;
      const below = extent.y + extent.height - (clientY + seam.height / 2);
      return clampTerminalShare(below / available);
    }
    const available = extent.width - seam.width;
    if (available <= 0) return undefined;
    const right = extent.x + extent.width - (clientX + seam.width / 2);
    return clampTerminalShare(right / available);
  };
  // Once per drag, whichever ends it first (`dragShield.ts`).
  const held = useRef(false);
  const stop = useCallback(() => {
    if (!held.current) return;
    held.current = false;
    onCommit(preview.current);
    setDragging(false);
  }, [onCommit]);
  useDragShield(dragging ? (stacked ? "rows" : "split") : undefined, stop);
  const finish = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    stop();
  };
  const step = (delta: number) =>
    onCommit(clampTerminalShare(seam.share + delta));
  return (
    <div
      className={`split-seam terminal-seam${stacked ? " is-stacked" : ""}`}
      style={{
        left: `${String(seam.x)}px`,
        top: `${String(seam.y)}px`,
        width: `${String(seam.width)}px`,
        height: `${String(seam.height)}px`,
      }}
    >
      <div
        className={`split-divider${dragging ? " is-dragging" : ""}`}
        role="separator"
        aria-label="ターミナルのサイズを変更"
        aria-orientation={stacked ? "horizontal" : "vertical"}
        aria-valuemin={TERMINAL_MIN_SHARE * 100}
        aria-valuemax={TERMINAL_MAX_SHARE * 100}
        aria-valuenow={Math.round(seam.share * 100)}
        tabIndex={0}
        onPointerDown={(event) => {
          preview.current = seam.share;
          event.currentTarget.setPointerCapture(event.pointerId);
          held.current = true;
          setDragging(true);
        }}
        onPointerMove={(event) => {
          if (!dragging) return;
          const next = shareAt(event.clientX, event.clientY);
          if (next === undefined) return;
          preview.current = next;
          onPreview(next);
        }}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={stop}
        onKeyDown={(event) => {
          // Left (up, stacked) grows the terminal, the way the divider moves.
          if (event.key === (stacked ? "ArrowUp" : "ArrowLeft")) {
            event.preventDefault();
            step(0.02);
          } else if (event.key === (stacked ? "ArrowDown" : "ArrowRight")) {
            event.preventDefault();
            step(-0.02);
          }
        }}
      />
    </div>
  );
}

/** Where the workbench is drawn now, from the window's layout as drawn. */
function useWorkbenchArea(): WorkbenchArea | undefined {
  const { size, state } = useWindowLayout();
  if (state === undefined) return undefined;
  const seam = terminalSeam(size, state);
  const extent = terminalExtent(size, state);
  const side = state.side;
  return {
    ...workbenchRect(size, state),
    contentWidth: surfaceRect(size, state).width,
    ...(seam === undefined || extent === undefined || side === undefined
      ? {}
      : {
          terminalSeam: {
            ...seam,
            share: side.share,
            stacked: terminalStacked(state),
            extent,
          },
        }),
  };
}

export interface SurfaceViewportProps {
  readonly snapshot: AppSnapshot;
}

/** The divider between the workbench and an Agent's pane, in a split. */
function SplitDivider({
  ratio,
  onPreview,
  onCommit,
  area,
}: {
  readonly ratio: number;
  readonly onPreview: (ratio: number) => void;
  readonly onCommit: (ratio: number) => void;
  /** Where the content area starts and how wide it is, in window pixels. */
  readonly area: { readonly left: number; readonly width: number };
}) {
  const [dragging, setDragging] = useState(false);
  const preview = useRef(ratio);

  // Against the content area, which is what the ratio is a ratio *of*: it
  // begins where the workbench's rectangle begins and runs to the window's
  // trailing edge.
  const ratioAt = (clientX: number): number | undefined => {
    if (area.width <= 0) return undefined;
    return clampSplitRatio((clientX - area.left) / area.width);
  };

  // Once per drag, whichever ends it first (`dragShield.ts`).
  const held = useRef(false);
  const stop = useCallback(() => {
    if (!held.current) return;
    held.current = false;
    onCommit(preview.current);
    setDragging(false);
  }, [onCommit]);
  useDragShield(dragging ? "split" : undefined, stop);

  const finish = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    stop();
  };

  const step = (delta: number) => onCommit(clampSplitRatio(ratio + delta));

  return (
    <div
      className={`split-divider${dragging ? " is-dragging" : ""}`}
      role="separator"
      aria-label="エージェントペインのサイズを変更"
      aria-orientation="vertical"
      aria-valuemin={25}
      aria-valuemax={85}
      aria-valuenow={Math.round(ratio * 100)}
      tabIndex={0}
      onPointerDown={(event) => {
        preview.current = ratio;
        event.currentTarget.setPointerCapture(event.pointerId);
        held.current = true;
        setDragging(true);
      }}
      onPointerMove={(event) => {
        if (!dragging) return;
        const next = ratioAt(event.clientX);
        if (next === undefined) return;
        preview.current = next;
        onPreview(next);
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={stop}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          step(-0.02);
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          step(0.02);
        }
      }}
    />
  );
}

/** Why this Workspace cannot be shown, in the Sidebar's own vocabulary. */
export function Unavailable({
  workspace,
  actions,
  onClose,
}: {
  readonly workspace: WorkspaceSnapshot | undefined;
  readonly actions: React.ComponentProps<typeof Failure>["actions"];
  /** Main's one close. Not an intent: see `closeWorkspace` in the client. */
  readonly onClose: () => void;
}) {
  if (!workspace) {
    return <Failure summary="選択していた項目はもう使えません。" />;
  }
  const state = workspace.state;
  const close = workspace.close;
  if (close.kind === "running") {
    return <Waiting label="ワークスペースを閉じています…" />;
  }
  // Two facts, not one: a folder that has gone missing and a close that
  // stopped are independent, and either used to overwrite the other. The
  // close is the newer news, so it is what the pane leads with.
  const closeFailed = close.kind === "failed";
  const detail =
    close.kind === "failed"
      ? closeFailureLabel(close.step, close.diagnostic, close.detail)
      : state.kind === "unavailable"
        ? closeDiagnosticLabel(state.reason)
        : workspace.root;
  return (
    <Failure
      summary={
        closeFailed
          ? "このワークスペースを閉じられませんでした。"
          : "このワークスペースは使用できません。"
      }
      detail={detail}
      /**
       * A failed close is answered where it is read. It used to say "retry
       * close from the Sidebar" and offer nothing: the pane a person was
       * looking at stated a problem, named a control somewhere else, and could
       * not be put away — which is what a workspace nobody could close looked
       * like from the inside.
       */
      actions={
        closeFailed
          ? [{ label: "ワークスペースを閉じる", primary: true, run: onClose }]
          : state.kind === "unavailable"
            ? actions
            : undefined
      }
    />
  );
}

/**
 * The states no region has anything to show for, drawn in the rectangle the
 * workbench would be in (`workbenchRect`), and the dividers.
 */
export function SurfaceViewport({ snapshot }: SurfaceViewportProps) {
  const { dispatch, closeWorkspace, chooseWorkspaceFolder } = useShellPage();
  const layout = snapshot.layout;
  const workspace = workspaceForContext(snapshot, snapshot.selection.context);
  const area = useWorkbenchArea();

  // The divider moves under the pointer; the model learns where it stopped.
  // Sending an intent per pointer move would put a round trip in the middle of
  // a drag, and the drag is the one thing that has to feel direct.
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const ratio = dragRatio ?? snapshot.splitRatio;
  const commitRatio = useCallback(
    (next: number) => {
      setDragRatio(next);
      void dispatch({ type: "resize_split", ratio: next }).finally(() => {
        setDragRatio(null);
        // The model has the number now, so the preview is over: the layout
        // reads the seam off the projection like everything else.
        previewLayout({ splitRatio: null });
      });
    },
    [dispatch],
  );

  // A drag moves the seam under the pointer, and every region either side
  // with it, in the same frame (`previewLayout`).
  const previewRatio = useCallback((next: number) => {
    setDragRatio(next);
    previewLayout({ splitRatio: next });
  }, []);

  // The terminal's divider: the pointer moves it, and the model learns where
  // it stopped — the same split of labour as the seam above. The share is
  // the right area's width beside a full Agent (`model/sideArea.ts`).
  const terminalSeam = area?.terminalSeam;
  const previewTerminal = useCallback((next: number) => {
    previewLayout({ sideShare: next });
  }, []);
  const commitTerminal = useCallback(
    (next: number) => {
      void dispatch({ type: "resize_side_area", share: next }).finally(() => {
        previewLayout({ sideShare: null });
      });
    },
    [dispatch],
  );

  const unavailableActions =
    workspace?.state.kind === "unavailable"
      ? ([
          {
            label: "再試行",
            primary: true,
            run: () =>
              void dispatch({
                type: "retry_workspace",
                workspaceId: workspace.id,
              }),
          },
          {
            label: "場所を探す…",
            run: () =>
              void chooseWorkspaceFolder().then((path) => {
                if (path)
                  void dispatch({
                    type: "locate_workspace",
                    workspaceId: workspace.id,
                    path,
                  });
              }),
          },
          {
            // Main's one close, the same one the Sidebar's button asks for.
            // This used to dispatch the raw lifecycle intent, which went around
            // the worktree rule entirely — so closing an unavailable worktree
            // from the Sidebar deleted the folder and closing the same
            // workspace from this pane did not.
            label: "閉じる",
            run: () => {
              closeWorkspace(workspace.id);
            },
          },
        ] as const)
      : undefined;

  let surfaceState: string;
  let body: ReactNode = null;
  let editorKey: string | undefined;
  // Only the transient states announce themselves; a workbench speaks for
  // itself, and `aria-live` on it would narrate every frame of output.
  let announce = true;

  if (snapshot.readiness !== "ready") {
    surfaceState = "loading";
    body = <Waiting label="接続中…" />;
  } else if (layout.kind === "unavailable") {
    surfaceState = workspace?.state.kind ?? "unavailable";
    body = (
      <Unavailable
        workspace={workspace}
        actions={unavailableActions}
        onClose={() => {
          if (workspace) closeWorkspace(workspace.id);
        }}
      />
    );
  } else if (layout.kind === "agent" || layout.kind === "orchestrator") {
    // The Agents' view covers this rectangle entirely, so there is nothing to
    // draw under it. The workbenches stay built and running behind both: this
    // is an Agent covering a workbench, not a workbench going away.
    surfaceState = "agent";
  } else {
    surfaceState = layout.kind;
    editorKey = layout.editorKey;
    announce = false;
  }

  // Nothing at all until main has said what the window holds: one frame at
  // launch.
  if (!area) return null;
  const split = layout.kind === "split";
  // The content area, as the layout has it.
  const content = { left: area.x, width: area.contentWidth };

  return (
    <>
      <section
        className="surface"
        aria-label="表示領域"
        aria-busy={snapshot.readiness !== "ready" ? "true" : undefined}
        aria-live={announce ? "polite" : undefined}
        data-surface-key={editorKey}
        data-surface-state={surfaceState}
        style={{
          left: `${String(area.x)}px`,
          top: `${String(area.y)}px`,
          width: `${String(area.width)}px`,
          height: `${String(area.height)}px`,
        }}
      >
        {body}
      </section>
      {terminalSeam === undefined ? null : (
        <TerminalSeam
          seam={terminalSeam}
          onPreview={previewTerminal}
          onCommit={commitTerminal}
        />
      )}
      {split ? (
        <div
          className="split-seam"
          style={{
            left: `${String(area.x + area.width)}px`,
            top: `${String(area.y)}px`,
            height: `${String(area.height)}px`,
          }}
        >
          <SplitDivider
            ratio={ratio}
            onPreview={previewRatio}
            onCommit={commitRatio}
            area={content}
          />
        </div>
      ) : null}
    </>
  );
}
