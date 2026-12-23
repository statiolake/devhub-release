/**
 * The Orchestrator's three modes, in the order they are offered, with what
 * each one does: the one list the status bar's item, its picker, the
 * Sidebar's row and the commands say them from. How the mode changes, and
 * what each lets through, is `main/orchestrator/mode.ts`'s.
 */

export type OrchestratorMode = "full" | "saving" | "off";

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

export interface OrchestratorModeWords {
  readonly label: string;
  readonly hint: string;
}

const WORDS: Readonly<Record<OrchestratorMode, OrchestratorModeWords>> = {
  full: {
    label: "Full",
    hint: "各イベントをすぐ、それぞれ専用のリーダーのターンに送る。",
  },
  saving: {
    label: "Saving",
    hint: `リーダーのターンを同時に ${String(SAVING_FORK_CAP)} つ、実行中のタスクを ${String(SAVING_MAX_RUNNING)} つまでにした Full。`,
  },
  off: {
    label: "Off",
    hint: "あなたの言葉とピン留めしたタスクのことだけを送り、ほかは送らない。GitHub は読み続ける。起動時はいつも Off。",
  },
};

export const ORCHESTRATOR_MODES: readonly (OrchestratorModeWords & {
  readonly mode: OrchestratorMode;
})[] = (["full", "saving", "off"] as const).map((mode) => ({
  mode,
  ...WORDS[mode],
}));

/** Said wherever there is no Orchestrator Agent. */
export const ORCHESTRATOR_STOPPED = "Orchestrator は停止中";

export function modeWords(mode: OrchestratorMode): OrchestratorModeWords {
  return WORDS[mode];
}

export function isOrchestratorMode(value: unknown): value is OrchestratorMode {
  return typeof value === "string" && Object.hasOwn(WORDS, value);
}
