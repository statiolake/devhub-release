import type { AgentWire } from "../../../ipc/appShell";
import { agentStatusWord, type AgentStatus } from "../../../model/agentStatus";
import type { OrchestratorBoardWire } from "../../../ipc/orchestratorBoard";
import { agentTask } from "../../../model/boardReading";
import {
  LAUNCH_FAILED_WORD,
  launchNote,
} from "../../../model/agentLaunchWords";
import {
  agentStatus,
  troubleStopped,
  TROUBLE_STOPPED_WORD,
  unreadShows,
  type SaidStatus,
} from "../StatusMark";

/**
 * An Agent's one mark and its word. An Agent whose task is stopped on a
 * trouble (`troubleStopped`, off the board) shows that, as its task's node
 * does in the Orchestrator: nothing moves until the report is answered,
 * whatever the Agent itself is doing.
 */
export function agentMark(
  agent: Pick<AgentWire, "id" | "drawn" | "launch">,
  board: Pick<OrchestratorBoardWire, "agentStates" | "tasks">,
): SaidStatus {
  if (troubleStopped(agentTask(board, agent.id)))
    return { status: "failed", word: TROUBLE_STOPPED_WORD };
  return ownMark(agent);
}

/**
 * An Agent's mark by itself, no task asked about: its launch while it has not
 * started (Busy: the spinner in the mark's place), then its status.
 */
export function ownMark(
  agent: Pick<AgentWire, "drawn" | "launch">,
): SaidStatus {
  switch (agent.launch?.kind) {
    case "under_way":
      return { status: "working", word: launchNote(agent.launch.step) };
    case "failed":
      return { status: "failed", word: LAUNCH_FAILED_WORD };
    case undefined:
      return {
        status: agentStatus(agent.drawn.status, agent.drawn.unread),
        word: agentWord(agent.drawn.status, agent.drawn.unread),
      };
  }
}

/**
 * What an Agent's mark says: its status, "unread" with it when that is
 * what the mark draws (`unreadShows`), and whose
 * it is where it is not an Agent's own row ("ターミナル: 処理中").
 */
export function agentWord(
  status: AgentStatus,
  unread?: AgentStatus | undefined,
  subject?: string,
): string {
  const said = unreadShows(status, unread)
    ? `${agentStatusWord(status)}、未読`
    : agentStatusWord(status);
  return subject === undefined ? said : `${subject}: ${said}`;
}
