import type { AgentSnapshot, AgentStatus } from "../../../ipc/appShell";
import type { OrchestratorBoardWire } from "../../../ipc/contract";
import {
  agentStatus,
  troubleStoppedTasks,
  TROUBLE_STOPPED_WORD,
  type Status,
} from "../StatusMark";

const STATUS_LABELS: Record<AgentStatus, string> = {
  working: "処理中",
  background: "バックグラウンド",
  waiting: "応答待ち",
  idle: "待機",
  error: "エラー",
  unknown: "不明",
};

export function statusLabel(status: AgentStatus): string {
  return STATUS_LABELS[status];
}

/**
 * An Agent's one mark and its word. An Agent whose task is stopped on a
 * trouble (`troubleStopped`, off the board) shows that, as its task's node
 * does in the Orchestrator: nothing moves until the report is answered,
 * whatever the Agent itself is doing.
 */
export function agentMark(
  agent: Pick<AgentSnapshot, "id" | "status" | "unread">,
  board: Pick<
    OrchestratorBoardWire,
    "agentStates" | "answer" | "inProgress" | "waiting"
  >,
): { readonly status: Status; readonly word: string } {
  const task = board.agentStates?.[agent.id]?.task?.id;
  if (
    task !== undefined &&
    troubleStoppedTasks(board).some((one) => one.id === task)
  )
    return { status: "failed", word: TROUBLE_STOPPED_WORD };
  return {
    status: agentStatus(agent.status, agent.unread),
    word: agentWord(agent.status, agent.unread),
  };
}

/**
 * What an Agent's mark says: its status, "unread" with it when that is
 * what the mark draws (idle, gone idle unseen: `agentStatus`), and whose
 * it is where it is not an Agent's own row ("ターミナル: 処理中").
 */
export function agentWord(
  status: AgentStatus,
  unread?: AgentStatus | undefined,
  subject?: string,
): string {
  const said =
    status === "idle" && unread !== undefined
      ? `${statusLabel(status)}、未読`
      : statusLabel(status);
  return subject === undefined ? said : `${subject}: ${said}`;
}
