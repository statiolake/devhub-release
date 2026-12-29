/**
 * The Orchestrator's three modes, in the order they are offered, with what
 * each one does: the one list the status bar's item, its picker, the
 * Sidebar's row and the commands say them from. How the mode changes, and
 * what each lets through, is `main/orchestrator/mode.ts`'s.
 */

const MODES = ["full", "saving", "off"] as const;
export type OrchestratorMode = (typeof MODES)[number];

/** The mode every launch starts in: nothing of it is persisted. */
export const LAUNCH_MODE = "off" satisfies OrchestratorMode;

/** The most leader turns running at once; the rest wait, in order. */
export const FORK_CAP = 5;

/**
 * Saving is full with lower concurrency: **at most `SAVING_FORK_CAP`
 * leader turns at once** (full: `FORK_CAP`), and at most
 * `SAVING_MAX_RUNNING` tasks running. Two: one long leader turn does not
 * make the person's words wait behind it, and a burst costs at most two
 * turns at a time. Nothing else differs.
 */
export const SAVING_FORK_CAP = 2;

/** How often the plan review goes while a task is open (`main/orchestrator/planReview.ts`). */
export const PLAN_REVIEW_EVERY_MS = 30 * 60_000;

/** The most tasks running at once in saving (and off), at most `max_running`. */
export const SAVING_MAX_RUNNING = 2;

/**
 * How many leader turns may run at once in `mode`. Saving cuts work, never
 * what the master waits on (`awaited`: the person's own words, a member's
 * escalation to screen, on no board until a leader passes it): that gets
 * full's cap in saving too.
 */
export function leaderTurnCap(
  mode: OrchestratorMode,
  awaited: boolean,
): number {
  return mode === "saving" && !awaited ? SAVING_FORK_CAP : FORK_CAP;
}

/** How many tasks may run at once in `mode`: `max` (`max_running`), at most `SAVING_MAX_RUNNING` unless full. */
export function runningCap(mode: OrchestratorMode, max: number): number {
  return mode === "full" ? max : Math.min(SAVING_MAX_RUNNING, max);
}

export interface OrchestratorModeWords {
  readonly label: string;
  readonly hint: string;
}

/**
 * What each mode does, said to the master (`you`) or to an Agent: the master's
 * own words are "yours" to one and "the master's" to the other.
 */
export function modeDoes(mode: OrchestratorMode, you: boolean): string {
  switch (mode) {
    case "full":
      return "各イベントをすぐ、それぞれ専用のリーダーのターンに送る。";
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

/** Said wherever there is no Orchestrator Agent. */
export const ORCHESTRATOR_STOPPED = "Orchestrator は停止中";

export function modeWords(mode: OrchestratorMode): OrchestratorModeWords {
  return { label: LABELS[mode], hint: modeDoes(mode, true) };
}

export function isOrchestratorMode(value: unknown): value is OrchestratorMode {
  return typeof value === "string" && Object.hasOwn(LABELS, value);
}
