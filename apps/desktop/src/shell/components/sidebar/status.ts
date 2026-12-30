import type { AgentWire } from "../../../ipc/appShell";
import { agentStatusWord } from "../../../model/agentStatus";
import { onlyNotStarted } from "../../../model/agentFailure";
import { agentFailureTitle } from "../../../model/agentFailureWords";
import type { OrchestratorBoardWire } from "../../../ipc/orchestratorBoard";
import { agentTask } from "../../../ipc/boardReading";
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
  type AgentMark,
} from "../StatusMark";

/**
 * An Agent's one mark and its word: the trouble its task is stopped on
 * (`troubleStopped`) before whatever the Agent itself is doing, since nothing
 * moves until the report is answered.
 */
export function agentMark(
  agent: Pick<AgentWire, "id" | "drawn" | "launch" | "failure">,
  board: Pick<OrchestratorBoardWire, "agentStates" | "tasks">,
): SaidStatus {
  if (troubleStopped(agentTask(board, agent.id)))
    return { status: "failed", word: TROUBLE_STOPPED_WORD };
  return ownMark(agent);
}

/**
 * An Agent's mark by itself, no task asked about: its launch while it has not
 * started, then its status.
 */
export function ownMark(
  agent: Pick<AgentWire, "drawn" | "launch" | "failure">,
): SaidStatus {
  switch (agent.launch?.kind) {
    case "under_way":
      return { status: "working", word: launchNote(agent.launch.step) };
    case "failed":
      // Where nothing of it failed, it waits to be started.
      return onlyNotStarted(agent.failure)
        ? { status: "held", word: agentFailureTitle("not_started") }
        : { status: "failed", word: LAUNCH_FAILED_WORD };
    case undefined:
      return {
        status: agentStatus(agent.drawn),
        word: agentWord(agent.drawn),
      };
  }
}

export function withUnread(words: string, agent: AgentMark): string {
  return unreadShows(agent) ? `${words}、未読` : words;
}

/**
 * What an Agent's mark says, and whose it is where it is not an Agent's own row
 * ("ターミナル: 処理中").
 */
export function agentWord(agent: AgentMark, subject?: string): string {
  const said = withUnread(agentStatusWord(agent.status), agent);
  return subject === undefined ? said : `${subject}: ${said}`;
}
