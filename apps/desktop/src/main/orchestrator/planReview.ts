/**
 * The plan review (`docs/orchestrator.md`, "The plan review"): every
 * `[orchestrator] state_resend` (default 30 minutes) while a task is open,
 * DevHub tells the orchestrator to re-check its plan — the order and the
 * deadlines, restructured where something will not make it or the
 * person's later words put other work first — and to say what changed or
 * why nothing did. It goes as a `plan.review` event
 * (`orchestratorService.ts`, `#announceReview`), a fork of its own that
 * holds nothing else back: what it writes is guarded by the tasks'
 * revisions (`--rev`). An agent does not re-plan by itself; this is the
 * one clock of DevHub's own. Counted from the last review — kept in the
 * tasks file across launches — or from the orchestrator's start (its
 * `init` has it read the board). `off`: never. Never while the mode is
 * off; one that came due while off goes when it turns on.
 */

import type { OrchestratorMode } from "./mode.js";
import { offOrInterval } from "../../model/orchestratorSettings.js";

/** `state_resend` in ms; undefined: off (or not an interval). */
export function reviewIntervalMs(setting: string): number | undefined {
	const ms = offOrInterval(setting);
	return ms === undefined || ms <= 0 ? undefined : ms;
}

/**
 * When the next review is due: `anchor` (the last review, or the
 * orchestrator's start, whichever is later) plus the interval; `anchor`
 * unknown, now. Never while off, or with the review off.
 */
export function nextReviewAt(
	mode: OrchestratorMode,
	anchor: number | undefined,
	intervalMs: number | undefined,
	now: number,
): number | undefined {
	if (mode === "off" || intervalMs === undefined) return undefined;
	return anchor === undefined ? now : anchor + intervalMs;
}
