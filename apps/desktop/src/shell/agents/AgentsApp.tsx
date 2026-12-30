/**
 * The Orchestrator's row before a Workspace is open at its folder: its board,
 * and Start beside it. Once that Workspace is open, the leader and the board
 * are at their panes in its tree (`pane/PageApp.tsx`), as every Agent is.
 *
 * This region is mounted for the window's life, over the whole content area
 * (`model/windowLayout.ts`, `surfaceRect`), and shown for that row alone.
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
