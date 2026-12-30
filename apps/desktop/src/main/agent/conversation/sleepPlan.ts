/**
 * What an idle GUI Agent's one sleep watcher does next, and when
 * (`docs/agent-gui.md`, "Asleep when idle"): `IdleWatch` owns the timer, this
 * module only decides.
 *
 * A compaction reads the prefix from the cache, which matters only when its
 * request starts: the lead has to cover the time to get it written and sent,
 * and a watcher that comes with less than `MIN_REMAINING_MS` left compacts
 * nothing.
 *
 * The compaction asks only that the Agent be idle as a compaction needs; the
 * sleep asks that nothing at all go on (`#restful`), which the conversation
 * judges.
 */

import { standingOf, clearOf } from "../../../model/conversationStanding.js";
import { type Transcript, isOwnEntry } from "../../../model/conversation.js";
import { limitStop } from "../../../model/conversationReadings.js";

export interface SleepSettings {
	readonly autoCompact: boolean;
	readonly leadSeconds: number;
	readonly minTokens: number;
	/** 0: no sleep at all, by the cache's end either. */
	readonly sleepIdleAfterSeconds: number;
}

export const SLEEP_OFF: SleepSettings = {
	autoCompact: false,
	leadSeconds: 0,
	minTokens: 0,
	sleepIdleAfterSeconds: 0,
};

export const MIN_REMAINING_MS = 15_000;

export interface SleepPlan {
	readonly at: number;
	/** The cache end it fires for; undefined for the idle limit. */
	readonly expiresAt: number | undefined;
	readonly compact: boolean;
	/** After the compaction, if there is one. */
	readonly sleep: boolean;
}

export function sleepsIdle(
	settings: Pick<SleepSettings, "sleepIdleAfterSeconds">,
): boolean {
	return settings.sleepIdleAfterSeconds > 0;
}

/**
 * Undefined when the watcher has nothing to do. `restfulSince`: undefined when
 * something goes on (then it can only compact).
 */
export function sleepPlan(
	transcript: Transcript,
	settings: SleepSettings,
	idle: {
		readonly restfulSince: number | undefined;
		/** The cache end already acted on (`expiresAt`). */
		readonly spent: number | undefined;
		/** Sleep could not be done in this idle period: it is not tried again. */
		readonly sleepFailed: boolean;
		/** When DevHub sends the Agent something by itself next (its loop). */
		readonly sendAt: number | undefined;
	},
): SleepPlan | undefined {
	// What is sent before the cache's end, or as the idle limit comes, finds
	// the CLI up: stopped a moment before, it would be started again for it.
	const unless = (plan: SleepPlan): SleepPlan | undefined =>
		idle.sendAt !== undefined &&
		idle.sendAt < plan.at + settings.leadSeconds * 1000
			? undefined
			: plan;
	const sleep =
		idle.restfulSince !== undefined &&
		sleepsIdle(settings) &&
		!idle.sleepFailed;
	const expiresAt = transcript.usage?.promptCache?.expiresAt;
	if (expiresAt !== undefined && expiresAt !== idle.spent) {
		const compact = compactWanted(transcript, settings);
		if (!compact && !sleep) return undefined;
		return unless({
			at: expiresAt - settings.leadSeconds * 1000,
			expiresAt,
			compact,
			sleep,
		});
	}
	if (!sleep) return undefined;
	return unless({
		at: idle.restfulSince! + settings.sleepIdleAfterSeconds * 1000,
		expiresAt: undefined,
		compact: false,
		sleep,
	});
}

export function compactsNow(plan: SleepPlan, now: number): boolean {
	return (
		plan.compact &&
		plan.expiresAt !== undefined &&
		plan.expiresAt - now >= MIN_REMAINING_MS
	);
}

function compactWanted(
	transcript: Transcript,
	settings: SleepSettings,
): boolean {
	return (
		settings.autoCompact &&
		idleForCompaction(transcript) &&
		(transcript.usage?.contextTokens ?? 0) >= settings.minTokens &&
		!compactedLast(transcript)
	);
}

function idleForCompaction(transcript: Transcript): boolean {
	return (
		clearOf("written", standingOf(transcript)) &&
		// The limit refuses a compaction as any turn.
		limitStop(transcript) === undefined
	);
}

function compactedLast(transcript: Transcript): boolean {
	for (let i = transcript.entries.length - 1; i >= 0; i -= 1) {
		const entry = transcript.entries[i]!;
		if (!isOwnEntry(entry)) continue;
		if (entry.kind === "compaction") return true;
		if (entry.kind === "user" || entry.kind === "assistant") return false;
	}
	return false;
}
