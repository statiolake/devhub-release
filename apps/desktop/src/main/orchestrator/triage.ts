/**
 * The review (`docs/orchestrator.md`, "Review: the re-check"): DevHub asks
 * the orchestrator to look at every open task again — still true? still
 * worth doing? — with the ones DevHub marks as maybe stale
 * (`staleness.ts`) and why; the orchestrator completes, re-links or keeps
 * each (with a memo saying why). It goes as a `triage` event.
 *
 * **Not on a schedule of its own.** What makes a task need another look is
 * read by DevHub, with no tokens, and said when it happens: a linked Issue
 * or pull request closing (`task.obsolete`), an agent stopping or a task
 * with no agent (`needs_action`, on its edges), a gate met
 * (`task.runnable`), the plan's nudges. The review is the catch-all for what DevHub cannot see
 * (work made moot elsewhere, a plan that drifted), so it goes rarely: at
 * most once per `[orchestrator] review_interval` (default once a day: one
 * forked turn a day, against the 16 to 48 a day the half-hourly triage
 * cost), counted from the last review — kept in the tasks file across
 * launches — or from the orchestrator's start (its `init` has it read the
 * board). `off`: never. Never while the mode is off; one that came due while
 * off goes when it turns on.
 */

import type { OrchestratorMode } from "./mode.js";
import { offOrInterval } from "../../model/orchestratorSettings.js";

/** `review_interval` in ms; undefined: off (or not an interval). */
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
