/**
 * What the shell region draws in the content area: the three states in which
 * no region has anything to show there — starting up, a Workspace being
 * opened or closed, one whose folder has gone.
 *
 * The states are drawn *in place of* a region, in that region's rectangle
 * (`windowLayout.ts`); a region that existed only to say "there is nothing
 * here" would be an empty room.
 */

import { selectedWorkspace } from "../../../model/sidebarOrder";
import { RETRY_LABEL } from "../../../model/noticeWords";
import { CLOSING_WORD } from "../../../model/stoppedAgent";
import type { ReactNode } from "react";
import type { WorkspaceWire } from "../../../ipc/appShell";
import { boardAlone } from "../../../model/snapshotReading";
import { contextOf, useModel } from "../../model/documentModel";
import { useShellPage } from "../../ShellPageContext";
import { useWindowLayout } from "../../window/arrangement";
import { shellBridge } from "../../window/bridge";
import {
  closeDiagnosticLabel,
  closeFailureLabel,
} from "../../../model/closeFailureWords";
import { Empty, Failure, Waiting, type SurfaceAnswers } from "./SurfaceState";
import {
  connectsByPerson,
  silenceLine,
  silenceWaitsOnPerson,
} from "../../../model/machineSilence";
import type { WorktreeStep } from "../../../model/workspace";
import {
  openingWait,
  workspaceNotOpened,
} from "../../../model/workspaceOpeningWords";
import type { LayoutRect } from "../../../model/geometry";
import { workbenchRect } from "../../../model/windowLayout";

/** Where the workbench is drawn now, from the window's layout as drawn. */
function useWorkbenchArea(): LayoutRect | undefined {
  return useWindowLayout(({ size, state }) =>
    state === undefined ? undefined : workbenchRect(size, state),
  );
}

/**
 * A Workspace being opened. While its machine does not answer, that is what is
 * waited for, in the words its row has; where nothing moves until the person
 * does something, it is no wait, and `connect` is the thing to do.
 */
function Opening({
  workspace,
  step,
  connect,
}: {
  readonly workspace: WorkspaceWire;
  readonly step: WorktreeStep | undefined;
  readonly connect: SurfaceAnswers["primary"];
}) {
  const { silence } = workspace;
  const line = silenceLine(workspace, Date.now());
  if (silence === undefined || line === undefined)
    return <Waiting label={openingWait(workspace.label, step)} />;
  return silenceWaitsOnPerson(silence) ? (
    <Empty
      title={line}
      actions={
        connectsByPerson(silence) && connect !== undefined
          ? { primary: { ...connect, label: "接続する" } }
          : undefined
      }
    />
  ) : (
    <Waiting label={line} />
  );
}

/** Why this Workspace cannot be shown, in the Sidebar's own vocabulary. */
export function Unavailable({
  workspace,
  actions,
  onClose,
}: {
  readonly workspace: WorkspaceWire | undefined;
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
    return <Waiting label={`ワークスペースを${CLOSING_WORD}`} />;
  }
  if (state.kind === "under_way") {
    return (
      <Opening
        workspace={workspace}
        step={state.step}
        connect={actions?.primary}
      />
    );
  }
  if (state.kind === "failed") {
    return (
      <Failure
        summary={workspaceNotOpened(workspace.label)}
        detail={state.detail}
        actions={{
          ...actions,
          quiet: { label: "ワークスペースを閉じる", run: onClose },
        }}
      />
    );
  }
  // Two facts, not one: a folder that has gone missing and a close that
  // stopped are independent, and either used to overwrite the other. The
  // close is the newer news, so it is what the pane leads with.
  const closeFailed = close.kind === "failed";
  const detail =
    close.kind === "failed"
      ? closeFailureLabel(close)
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
  // The readiness, what the content area holds, and the Workspace selected
  // when it cannot be shown: nothing else of the snapshot.
  const view = useModel(["snapshot", "preview"], ({ snapshot, preview }) => {
    if (snapshot === undefined) return undefined;
    const holds = boardAlone(snapshot)
      ? "board"
      : snapshot.showing === undefined
        ? "nothing"
        : "workspace";
    return {
      readiness: snapshot.readiness,
      holds,
      workspace:
        holds === "nothing"
          ? selectedWorkspace(snapshot, contextOf(snapshot, preview))
          : undefined,
    };
  });
  const area = useWorkbenchArea();
  if (view === undefined) return null;
  const { holds, workspace } = view;

  // At most two answers (`SurfaceAnswers`): the way on, and the one way
  // only this pane offers. Closing it is the Sidebar row's own close.
  const unavailableActions: SurfaceAnswers | undefined =
    workspace === undefined || workspace.state.kind === "available"
      ? undefined
      : {
          // The commands (`retry_workspace`, `locate_workspace`) on the
          // Workspace in view, which is this one.
          primary: {
            label: RETRY_LABEL,
            run: () => void shellBridge().runCommandLine("retry_workspace"),
          },
          ...(workspace.state.kind === "unavailable"
            ? {
                quiet: {
                  label: "場所を探す…",
                  run: () =>
                    void shellBridge().runCommandLine("locate_workspace"),
                },
              }
            : {}),
        };

  let surfaceState: string;
  let body: ReactNode = null;
  // Only the transient states announce themselves; a workbench speaks for
  // itself, and `aria-live` on it would narrate every frame of output.
  let announce = true;

  if (view.readiness !== "ready") {
    surfaceState = "loading";
    body = <Waiting label="DevHub を準備中…" />;
  } else if (holds === "nothing") {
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
  } else if (holds === "board") {
    // The Agents' view covers this rectangle entirely, so there is nothing to
    // draw under it. The workbenches stay built and running behind it: this
    // is the board covering a workbench, not a workbench going away.
    surfaceState = "agent";
  } else {
    surfaceState = "editor";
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
