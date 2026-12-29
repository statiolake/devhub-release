/**
 * The Orchestrator's row before a Workspace is open at its folder: its board,
 * and Start beside it.
 *
 * Every Agent is at its pane in its Workspace's tree, a terminal Agent and a
 * GUI Agent's conversation alike, the leader in the second pane of the row's
 * locked tab (`pane/PageApp.tsx`), and once that Workspace is open so is the
 * board. This region is what the row shows until then: mounted for the
 * window's life, over the whole content area (`model/windowLayout.ts`,
 * `surfaceRect`), and shown for that row alone.
 *
 * What goes wrong here is handed to main, which says it as a notice.
 */

import { AgentsFrame } from "./AgentsFrame";
import { boardAlone } from "../../model/navigationContext";
import { AgentsProvider, useAgentsPart } from "./AgentsContext";
import { useModel } from "../model/documentModel";
import { AgentsDevhubLinks } from "./devhubLinks";
import { OrchestratorStart } from "./OrchestratorStart";
import { HeldBoard } from "./HeldBoard";
import "./orchestrator.css";

export function AgentsApp({
  shown,
}: {
  /** False while its region is kept but not on screen. */
  readonly shown: boolean;
}) {
  return (
    <AgentsProvider>
      <AgentsDevhubLinks>
        <OrchestratorRow shown={shown} />
      </AgentsDevhubLinks>
    </AgentsProvider>
  );
}

function OrchestratorRow({ shown }: { readonly shown: boolean }) {
  const board = useAgentsPart("board");
  const alone = useModel(
    ["snapshot"],
    ({ snapshot }) => snapshot !== undefined && boardAlone(snapshot),
  );
  if (!alone) return null;
  return (
    <AgentsFrame board>
      <HeldBoard shown={shown} />
      <div className="agents-main">
        <OrchestratorStart board={board} />
      </div>
    </AgentsFrame>
  );
}
