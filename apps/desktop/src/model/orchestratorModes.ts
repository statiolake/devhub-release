/**
 * The Orchestrator's three modes, in the order they are offered. How the mode
 * changes, and what each lets through, is `main/orchestrator/mode.ts`'s.
 */

const MODES = ["full", "saving", "off"] as const;
export type OrchestratorMode = (typeof MODES)[number];

/** The mode every launch starts in: nothing of it is persisted. */
export const LAUNCH_MODE = "off" satisfies OrchestratorMode;

/** Running at once; the rest wait, in order. */
export const FORK_CAP = 5;

/**
 * The most leader turns at once in saving. Two: one long leader turn does not
 * make the person's words wait behind it, and a burst costs at most two turns
 * at a time.
 */
export const SAVING_FORK_CAP = 2;

/** While a task is open. */
export const PLAN_REVIEW_EVERY_MS = 30 * 60_000;

/** In saving, and in off. */
export const SAVING_MAX_RUNNING = 2;

/**
 * `awaited`: the master waits on the turn (the person's own words, a member's
 * escalation to screen, on no board until a leader passes it). Saving cuts
 * work, never what they wait on.
 */
export function leaderTurnCap(
  mode: OrchestratorMode,
  awaited: boolean,
): number {
  return mode === "saving" && !awaited ? SAVING_FORK_CAP : FORK_CAP;
}

/** `max`: `max_running`. */
export function runningCap(mode: OrchestratorMode, max: number): number {
  return mode === "full" ? max : Math.min(SAVING_MAX_RUNNING, max);
}

export interface OrchestratorModeWords {
  readonly label: string;
  readonly hint: string;
}

/** Where none waits. */
export const EACH_AT_ONCE =
  "各イベントをすぐ、それぞれ専用のリーダーのターンに送る";
/** What the plan's threshold does, `mode` spelled as its reader sees it. */
export const turnsUntilReset = (mode: string): string =>
  `${mode} に切り替わり、リセットで戻る`;

/**
 * What each mode does, said to the master (`you`) or to an Agent: the master's
 * own words are "yours" to one and "the master's" to the other.
 */
export function modeDoes(mode: OrchestratorMode, you: boolean): string {
  switch (mode) {
    case "full":
      return `${EACH_AT_ONCE}。`;
    case "saving":
      return `リーダーのターンを同時に ${String(SAVING_FORK_CAP)} つ、実行中のタスクを ${String(SAVING_MAX_RUNNING)} つまでにした Full。`;
    case "off":
      return `${you ? "あなた" : "マスター"}の言葉とピン留めしたタスクのことだけを送り、ほかは送らない。GitHub は読み続ける。起動時はいつも ${LABELS[LAUNCH_MODE]}。`;
  }
}

const LABELS: Readonly<Record<OrchestratorMode, string>> = {
  full: "Full",
  saving: "Saving",
  off: "Off",
};

export const ORCHESTRATOR_MODES: readonly (OrchestratorModeWords & {
  readonly mode: OrchestratorMode;
})[] = MODES.map((mode) => ({
  mode,
  ...modeWords(mode),
}));

export const ORCHESTRATOR_STOPPED = "Orchestrator は停止中";

export function modeWords(mode: OrchestratorMode): OrchestratorModeWords {
  return { label: LABELS[mode], hint: modeDoes(mode, true) };
}

export function isOrchestratorMode(value: unknown): value is OrchestratorMode {
  return typeof value === "string" && Object.hasOwn(LABELS, value);
}
