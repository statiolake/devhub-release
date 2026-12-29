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
 * still works apart from it — a command run in the background, a subagent or
 * a teammate at work. It takes the person's next message as an idle Agent
 * does, and it is not idle: stopping it stops what is still working, and
 * the Agent usually takes its turn again by itself when that ends.
 *
 * Only a conversation says any of these (`conversationStatus`).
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
  /** In a word, wherever the person reads it. */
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

/** An Agent's status in a word, wherever the person reads it. */
export function agentStatusWord(status: AgentStatus): string {
  return STATUS[status].word;
}

/**
 * Why an Agent is owed a look, expressed as the status that earned it.
 *
 * Unread is a fact about the person, not about the Agent — which is why it is
 * not a sixth status — but it always has a reason, and the reason is always a
 * status the Agent went into while nobody was watching. Carrying that status
 * rather than a vocabulary of its own is what lets the unread dot be drawn in
 * the same colour as the status mark that caused it, without anything having
 * to translate between two lists that could drift apart.
 */
export type UnreadReason = AgentStatus;

/**
 * Whether the Agent is at a prompt that takes what is sent to it: idle, or
 * `background` — its turn is over and it takes the next message as it would
 * idle, while something it started still works.
 */
export function agentAtPrompt(status: AgentStatus): boolean {
  return STATUS[status].turn === "over";
}

/**
 * Whether the Agent is still at work: `working`, or `background` — its turn
 * is over, but a command, a subagent or a teammate it set going still runs,
 * and it usually takes its turn again by itself when that ends.
 *
 * **One rule for "is it done yet".** The other half is `agentTurnDone`. What
 * the person is told of their own Agents ("Finished", `agentNotifications.ts`), what the
 * orchestrator's invariant counts as working (`invariant.ts`, a 処理中
 * task with none of its agents at work is `idle`) all go by these two, so
 * neither says "done" while background work runs.
 */
export function agentAtWork(status: AgentStatus): boolean {
  return STATUS[status].runs;
}

/** Whether the Agent is idle with no message on its way to it: idle alone is also just before a sent one starts a turn. */
export function betweenTurns(agent: {
  readonly workStatus: AgentStatus;
  readonly sending: boolean;
}): boolean {
  return agent.workStatus === "idle" && !agent.sending;
}

/** Whether a turn of the Agent's is not over: at work, or asking the person. */
export function agentAtTurn(status: AgentStatus): boolean {
  return STATUS[status].runs || STATUS[status].turn === "asks";
}

/** Whether a turn of the Agent's may not be over: one that cannot be read may be at it. */
export function mayBeAtTurn(status: AgentStatus): boolean {
  return agentAtTurn(status) || status === "unknown";
}

/**
 * Whether the Agent is truly done: `idle`, with nothing it started still
 * running (not `background`). See `agentAtWork`.
 */
export function agentTurnDone(status: AgentStatus): boolean {
  return agentAtPrompt(status) && !STATUS[status].runs;
}

/**
 * Whether the Agent's turn ended in this status: the prompt is the person's
 * again, or it failed. `waiting` is inside a turn: it asked the person and
 * goes on with the answer.
 */
export function agentTurnEnded(status: AgentStatus): boolean {
  return agentAtPrompt(status) || STATUS[status].turn === "failed";
}

/** Whether nothing of the Agent moves until the person acts. */
export function agentAwaitsPerson(status: AgentStatus): boolean {
  return !STATUS[status].runs && STATUS[status].turn !== "unknown";
}

/**
 * Whether an Agent of `status`, `requests` of its asks open, is where
 * `agent wait` waits for it: `waiting` for somebody, `idle` with its turn
 * over, a failure's too, or either.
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
