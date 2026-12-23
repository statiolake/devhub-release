/**
 * What stands in the Orchestrator's place while it is not running, and
 * starts it.
 */

import { ORCHESTRATOR_STOPPED } from "../../model/orchestratorModes";
import { commandTitle } from "../../model/commands";
import type { OrchestratorBoardWire } from "../../ipc/orchestratorBoard";
import { useAgentsPart } from "./AgentsContext";
import { useState } from "react";
import { Empty } from "../components/shell/SurfaceState";
import { commandLineRun } from "../window/runCommandLine";

/** Where the orchestrator's pane goes while none is assigned. */
export function OrchestratorStart({
  board,
}: {
  readonly board: OrchestratorBoardWire;
}) {
  const reportFailure = useAgentsPart("reportFailure");
  const [starting, setStarting] = useState(false);
  const { root, model } = board.start;
  const runs = `${root === undefined ? "フォルダは未設定です。" : `${root} で `}Claude Code${model === undefined ? " " : `（${model}）`}を動かします。`;
  return (
    <div className="orchestrator-start">
      <Empty
        title={`${ORCHESTRATOR_STOPPED}です`}
        message={runs}
        actions={{
          primary: {
            label: commandTitle("orchestrator_start"),
            busy: starting,
            run: () => {
              setStarting(true);
              // Its command, waited for: it settles once it has started.
              commandLineRun("orchestrator_start")
                .catch(reportFailure)
                .finally(() => {
                  setStarting(false);
                });
            },
          },
        }}
      />
    </div>
  );
}
