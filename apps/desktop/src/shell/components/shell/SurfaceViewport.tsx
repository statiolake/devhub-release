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
  type WorkspaceSnapshot,
} from "../../../ipc/appShell";
import { useModel } from "../../model/documentModel";
import { useShellPage } from "../../ShellPageContext";
import { useWindowLayout } from "../../window/arrangement";
import { shellBridge } from "../../window/bridge";
import { closeDiagnosticLabel, closeFailureLabel } from "./diagnosticLabel";
import { Failure, Waiting, type SurfaceAnswers } from "./SurfaceState";
import { workbenchRect, type LayoutRect } from "../../../model/windowLayout";

/** Where the workbench is drawn now, from the window's layout as drawn. */
function useWorkbenchArea(): LayoutRect | undefined {
  return useWindowLayout(({ size, state }) =>
    state === undefined ? undefined : workbenchRect(size, state),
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
          ? { primary: { label: "ワークスペースを閉じる", run: onClose } }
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
export function SurfaceViewport() {
  const { closeWorkspace } = useShellPage();
  // The readiness, the kind of what the content area holds, and the
  // Workspace selected when it cannot be shown: nothing else of the snapshot.
  const view = useModel(["snapshot"], ({ snapshot }) => {
    if (snapshot === undefined) return undefined;
    const layout = snapshot.layout;
    return {
      readiness: snapshot.readiness,
      layout,
      workspace:
        layout.kind === "unavailable"
          ? workspaceForContext(snapshot, snapshot.selection.context)
          : undefined,
    };
  });
  const area = useWorkbenchArea();
  if (view === undefined) return null;
  const { layout, workspace } = view;

  // At most two answers (`SurfaceAnswers`): the way on, and the one way
  // only this pane offers. Closing it is the Sidebar row's own close.
  const unavailableActions: SurfaceAnswers | undefined =
    workspace?.state.kind === "unavailable"
      ? {
          // The commands (`retry_workspace`, `locate_workspace`) on the
          // Workspace in view, which is this one.
          primary: {
            label: "再試行",
            run: () => void shellBridge().runCommandLine("retry_workspace"),
          },
          quiet: {
            label: "場所を探す…",
            run: () => void shellBridge().runCommandLine("locate_workspace"),
          },
        }
      : undefined;

  let surfaceState: string;
  let body: ReactNode = null;
  let editorKey: string | undefined;
  // Only the transient states announce themselves; a workbench speaks for
  // itself, and `aria-live` on it would narrate every frame of output.
  let announce = true;

  if (view.readiness !== "ready") {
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
        aria-busy={view.readiness !== "ready" ? "true" : undefined}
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
