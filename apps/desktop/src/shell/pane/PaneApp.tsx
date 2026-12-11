/**
 * One terminal pane: a terminal surface on a tmux session, filling its
 * region. No header, no close button, no focus mark. Either an Agent's
 * terminal (its `tm-` session), or a Workspace's terminal (its `ws-`
 * session), which is attached again by itself when its session ends: a
 * Workspace's terminal is a place.
 *
 * # Where this region is
 *
 * Right of whatever the selection shows, when its Agent is the region's and
 * the pane is open (`model/agentTerminal.ts`, laid out by
 * `model/windowLayout.ts`). The divider left of it is not here: it is the
 * document's (`components/shell/SurfaceViewport.tsx`), its grab over both
 * neighbours.
 *
 * # Its contract with main
 *
 * - **reads**: the snapshot (its Agent's name, and that its terminal still
 *   exists), the appearance (the terminal's font and theme), the palette.
 * - **is pushed**: `snapshotChanged`, `appearanceChanged`, `themeChanged`.
 * - **asks**: the terminal channels. Closing is main's: `Cmd+Q X`, the
 *   shell exiting, `devhub --tell terminal close`.
 * - **draws no failure it raised**: what goes wrong here is handed to main.
 *
 * A person who wants a second shell splits inside it with tmux's own keys;
 * DevHub draws one terminal pane.
 */

import { startupMark } from "../startupMarks";
import { useMemo } from "react";
import { shellBridge } from "../window/bridge";
import {
  useAppearance,
  useProjection,
  useRaiseFailure,
} from "../model/pageModel";
import { TerminalSurface } from "../terminal/TerminalSurface";
import {
  paneTerminalSurfaceKey,
  workspaceOfTerminalPage,
  workspaceTerminalSurfaceKey,
} from "../../ipc/terminal";

export function PaneApp({ terminalId }: { readonly terminalId: string }) {
  const bridge = useMemo(() => shellBridge(), []);
  const reportFailure = useRaiseFailure(bridge);
  // This page asks no questions; a confirmation, should one ever come back
  // from a dispatch here, is the picker's to draw.
  const { state } = useProjection(bridge, reportFailure, () => {});
  const appearance = useAppearance(bridge, reportFailure);
  if (appearance !== undefined) startupMark("pane:appearance");
  if (state.status !== "ready") return null;
  startupMark("pane:projection");
  const workspaceId = workspaceOfTerminalPage(terminalId);
  const workspace =
    workspaceId === undefined
      ? undefined
      : state.snapshot.workspaces.find((one) => one.id === workspaceId);
  // The pane outlives its Workspace by at most one projection: main takes
  // the view away once the Workspace is gone from the model.
  if (!workspace) return null;
  const name = `${workspace.label} terminal`;
  return (
    <div className="app-shell pane-page">
      <div className="pane-body">
        <TerminalSurface
          surfaceKey={
            workspaceId === undefined
              ? paneTerminalSurfaceKey(terminalId)
              : workspaceTerminalSurfaceKey(workspaceId)
          }
          surfaceLabel={name}
          appearance={appearance}
          hideTitle
          reattachOnExit={workspaceId !== undefined}
        />
      </div>
    </div>
  );
}
