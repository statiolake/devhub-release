/**
 * What the shell region draws in the content area: the three states in which
 * no region has anything to show there — starting up, a workbench being
 * rebuilt, a Workspace whose folder has gone.
 *
 * The states are drawn *in place of* a region, in that region's rectangle
 * (`windowLayout.ts`); a region that existed only to say "there is nothing
 * here" would be an empty room.
 */

import type { ReactNode } from "react";
import {
  workspaceForContext,
  type AppSnapshot,
  type WorkspaceSnapshot,
} from "../../../ipc/appShell";
import { useShellPage } from "../../ShellPageContext";
import { useWindowLayout } from "../../window/arrangement";
import { closeDiagnosticLabel, closeFailureLabel } from "./diagnosticLabel";
import { Failure, Waiting } from "./SurfaceState";
import { workbenchRect, type LayoutRect } from "../../../model/windowLayout";

/** Where the workbench is drawn now, from the window's layout as drawn. */
function useWorkbenchArea(): LayoutRect | undefined {
  const { size, state } = useWindowLayout();
  if (state === undefined) return undefined;
  return workbenchRect(size, state);
}

export interface SurfaceViewportProps {
  readonly snapshot: AppSnapshot;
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
  } else if (layout.kind === "orchestrator") {
    // The Agents' view covers this rectangle entirely, so there is nothing to
    // draw under it. The workbenches stay built and running behind it: this
    // is the board covering a workbench, not a workbench going away.
    surfaceState = "agent";
  } else {
    surfaceState = layout.kind;
    editorKey = layout.editorKey;
    announce = false;
  }

  // Nothing at all until main has said what the window holds: one frame at
  // launch.
  if (!area) return null;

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
    </>
  );
}
