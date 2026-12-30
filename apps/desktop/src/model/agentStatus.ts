import type { Agent } from "./agent.js";
import type { AgentWaitUntil } from "./verbCards.js";

/**
 * What an Agent is doing.
 *
 * `unknown` is not a failure and not a transient. It is the permanent answer
 * for an Agent that runs the person's own command (a `custom` profile) — and it
 * is what every Agent reports until its conversation says otherwise. Folding
 * it into `error` would tell
 * somebody who deliberately attached a plain command that something is wrong;
 * folding it into `idle` would claim a reading nobody took.
 *
 * `background` is an Agent whose turn is over while something it set going
 * still works apart from it (`docs/agent-gui.md` says what each reader of a
 * status makes of it). The Agent usually takes its turn again by itself when
 * that ends.
 */
export const AGENT_STATUSES = [
  "working",
  "background",
  "waiting",
  "idle",
  "error",
  "unknown",
] as const;

export type AgentStatus = (typeof AGENT_STATUSES)[number];

/** What a status says, each fact once: every rule over statuses reads it here. */
interface StatusFacts {
  readonly word: string;
  /** Something of it runs: its turn, or what that set going. */
  readonly runs: boolean;
  /**
   * Its turn: going on, held for the person's answer, over, over on a
   * failure, or not known.
   */
  readonly turn: "on" | "asks" | "over" | "failed" | "unknown";
}

const STATUS: Readonly<Record<AgentStatus, StatusFacts>> = {
  working: { word: "処理中", runs: true, turn: "on" },
  background: { word: "バックグラウンド", runs: true, turn: "over" },
  waiting: { word: "回答待ち", runs: false, turn: "asks" },
  idle: { word: "待機", runs: false, turn: "over" },
  error: { word: "エラー", runs: false, turn: "failed" },
  unknown: { word: "不明", runs: false, turn: "unknown" },
};

export function agentStatusWord(status: AgentStatus): string {
  return STATUS[status].word;
}

export function agentAtPrompt(status: AgentStatus): boolean {
  return STATUS[status].turn === "over";
}

/**
 * Whether the Agent is still at work.
 *
 * **One rule for "is it done yet".** The other half is `agentTurnDone`:
 * everything that says an Agent is done goes by these two, so nothing says it
 * while background work runs.
 */
export function agentAtWork(status: AgentStatus): boolean {
  return STATUS[status].runs;
}

/** Whether the Agent is idle with no message on its way to it: idle alone is also just before a sent one starts a turn. */
export function betweenTurns(
  agent: Pick<Agent, "workStatus" | "sending">,
): boolean {
  return agent.workStatus === "idle" && !agent.sending;
}

export function agentAtTurn(status: AgentStatus): boolean {
  return STATUS[status].runs || STATUS[status].turn === "asks";
}

/** Whether a turn of the Agent's may not be over: one that cannot be read may be at it. */
export function mayBeAtTurn(status: AgentStatus): boolean {
  return agentAtTurn(status) || status === "unknown";
}

export function agentTurnDone(status: AgentStatus): boolean {
  return agentAtPrompt(status) && !STATUS[status].runs;
}

/**
 * Whether the Agent's turn ended in this status: the prompt is the person's
 * again, or it failed.
 */
export function agentTurnEnded(status: AgentStatus): boolean {
  return agentAtPrompt(status) || STATUS[status].turn === "failed";
}

/** Whether nothing of the Agent moves until the person acts. */
export function agentAwaitsPerson(status: AgentStatus): boolean {
  return !STATUS[status].runs && STATUS[status].turn !== "unknown";
}

/**
 * Whether an Agent of `status`, `requests` of its asks open, is where `agent
 * wait` waits for it.
 */
export function isWhere(
  until: AgentWaitUntil,
  status: AgentStatus,
  requests: number,
): boolean {
  const waiting = status === "waiting" || requests > 0;
  const idle = status === "idle" || status === "error";
  return until === "idle"
    ? idle
    : until === "waiting"
      ? waiting
      : idle || waiting;
}
