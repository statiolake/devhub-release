/**
 * What a page drawn from a machine says while that machine does not answer
 * (`docs/design-language.md`, "Out of date"). That the machine cannot be
 * reached, and why, is the machine's notice (`main/shell/machineReach.ts`).
 */

import type { WorkspaceId } from "../../../model/ids";
import { CONNECT_LABEL } from "../../../model/noticeWords";
import { workspaceById } from "../../../ipc/snapshotReading";
import type { MayRun } from "../../../model/commands";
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
  /** The page takes keys that go to the machine. */
  readonly terminal?: boolean;
  readonly mayRun?: MayRun | undefined;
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
