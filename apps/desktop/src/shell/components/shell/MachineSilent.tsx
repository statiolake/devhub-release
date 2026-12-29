/**
 * What a page drawn from a machine says while that machine does not answer
 * (`WorkspaceWire.silence`; `docs/design-language.md`, "Out of date"): what
 * DevHub is doing about it, and of when what is on screen is. Over the
 * page's first line and taking no height, since a band would lay a terminal
 * out again; and nothing while the machine answers. One line where the pane
 * has the width, so it says what the person acts on, and the rest is its
 * tooltip's.
 *
 * It is the page's own line and no notice: it is about what is drawn here,
 * and is over by itself. That the machine cannot be reached, and why, is the
 * machine's notice (`main/shell/machineReach.ts`).
 */

import type { WorkspaceId } from "../../../model/ids";
import { CONNECT_LABEL } from "../../../model/noticeWords";
import { workspaceById } from "../../../ipc/snapshotReading";
import type { CommandId } from "../../../model/commands";
import {
  connectsByPerson,
  silenceLine,
  silenceWaitsOnPerson,
} from "../../../model/machineSilence";
import { useModel } from "../../model/documentModel";
import { runCommandLine } from "../../window/runCommandLine";
import { Waiting } from "./SurfaceState";

export function MachineSilent({
  workspaceId,
  terminal = false,
  mayRun,
}: {
  readonly workspaceId: WorkspaceId;
  /** The page takes keys that go to the machine: it says that it does not now. */
  readonly terminal?: boolean;
  /** As the Sidebar's: whether the page may run a command. Absent: every one. */
  readonly mayRun?: ((command: CommandId) => boolean) | undefined;
}) {
  const view = useModel(["snapshot"], ({ snapshot }) => {
    const workspace = workspaceById(snapshot, workspaceId);
    return workspace?.silence === undefined
      ? undefined
      : { location: workspace.location, silence: workspace.silence };
  });
  const line = view && silenceLine(view, Date.now());
  if (view === undefined || line === undefined) return null;
  const { silence } = view;
  return (
    <div className="mac-float machine-silent mac-wait" data-shape="code">
      {silenceWaitsOnPerson(silence) ? (
        <span role="status">{line}</span>
      ) : (
        <Waiting line label={line} />
      )}
      {terminal ? (
        <span title="直前に入力したものは、届いていないことがあります">
          入力は送っていません
        </span>
      ) : null}
      {!connectsByPerson(silence) ? null : mayRun?.("retry_workspace") ===
        false ? (
        <span>デスクトップの DevHub で接続してください</span>
      ) : (
        <button
          type="button"
          className="mac-button"
          data-size="small"
          onClick={() => {
            runCommandLine("retry_workspace");
          }}
        >
          {CONNECT_LABEL}
        </button>
      )}
    </div>
  );
}
