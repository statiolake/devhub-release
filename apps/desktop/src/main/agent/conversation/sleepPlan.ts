/**
 * What an idle GUI Agent's one sleep watcher does next, and when
 * ("Asleep" in `conversation.ts`): `IdleWatch` owns the timer, this module
 * only decides.
 *
 * The watcher is on the fact that bounds what keeping the CLI up is worth:
 * the main conversation's prompt cache's end (`Usage.promptCache.expiresAt`:
 * the last response's time plus the TTL of the last cache write; Claude
 * reports it). Past that, the next message writes the whole prefix again
 * whether the CLI was kept up or not. So `leadSeconds` before it, while the
 * cache is still warm:
 *
 * 1. a context of at least `minTokens` is compacted (`/compact`), if
 *    `[agents] auto_compact_before_cache_expiry` is on and the conversation
 *    moved on since its last compaction: the summary reads the prefix from
 *    cache, and leaves a much smaller conversation whose next re-write is
 *    cheap. The cache matters only when the compaction's request starts, so
 *    the lead has to cover the time to get it written and sent, and a
 *    watcher that comes with less than `MIN_REMAINING_MS` left (the Mac
 *    slept, the cache went cold during a turn) compacts nothing;
 * 2. then the CLI is put to sleep — after the compaction's turn, or at once.
 *
 * A cache end the watcher has already acted on (`spent`: it fired for it,
 * or the CLI fell asleep with it) is not watched again: a CLI woken for
 * something that took no turn has nothing cached to wait for. Where there is
 * no cache end to watch — a CLI that reports none (Codex, OpenCode), a
 * Claude yet to take a turn, or one woken on a spent end — the CLI is put to
 * sleep `sleepIdleAfterSeconds` after it became restful instead. 0 turns
 * sleeping off altogether, the cache's included; the compaction is its own
 * setting and still runs.
 *
 * The compaction asks only that the Agent be idle as a compaction needs (no
 * turn, question, message held or on its way, compaction, usage-limit
 * resume); the sleep asks that nothing at all go on (`#restful`: no
 * background work or MCP sign-in either), which the conversation judges.
 */

import { standingOf, clearOf } from "../../../model/conversationStanding.js";
import { type Transcript, isOwnEntry } from "../../../model/conversation.js";
import { limitStop } from "../../../model/conversationReadings.js";

export interface SleepSettings {
	/** `[agents] auto_compact_before_cache_expiry`. */
	readonly autoCompact: boolean;
	/**
	 * `[agents] auto_compact_lead_seconds`: how long before the cache's end
	 * the watcher fires, to compact or to sleep.
	 */
	readonly leadSeconds: number;
	/** `[agents] auto_compact_min_tokens`: smaller conversations are not compacted. */
	readonly minTokens: number;
	/**
	 * `[agents] sleep_idle_after_seconds`: how long a CLI with no cache end to
	 * watch may sit restful before it is put to sleep. 0, never: no sleep at
	 * all, by the cache's end either.
	 */
	readonly sleepIdleAfterSeconds: number;
}

/** Neither compacts nor sleeps, so when it would is nothing. */
export const SLEEP_OFF: SleepSettings = {
	autoCompact: false,
	leadSeconds: 0,
	minTokens: 0,
	sleepIdleAfterSeconds: 0,
};

/** With less than this left, a compaction would not start in time to read the cache. */
export const MIN_REMAINING_MS = 15_000;

/** What the watcher does when it fires, and when that is. */
export interface SleepPlan {
	/** When it fires. */
	readonly at: number;
	/** The cache end it fires for; undefined for the idle limit. */
	readonly expiresAt: number | undefined;
	/** It compacts first, if there is still `MIN_REMAINING_MS` of the cache left then. */
	readonly compact: boolean;
	/** It puts the CLI to sleep (after the compaction, if there is one). */
	readonly sleep: boolean;
}

/**
 * The watcher's plan for the conversation now, or undefined when it has
 * nothing to do. `restfulSince`: since when nothing at all has gone on, or
 * undefined when something does (then it can only compact).
 */
export function sleepPlan(
	transcript: Transcript,
	settings: SleepSettings,
	idle: {
		readonly restfulSince: number | undefined;
		/** The cache end already acted on. */
		readonly spent: number | undefined;
		/** This idle period's sleep could not be done: it is not tried again. */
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
		settings.sleepIdleAfterSeconds > 0 &&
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

/** Whether the plan compacts when it fires `now`: the cache still warm enough for it. */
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
		// The limit it stands stopped at refuses a compaction as any turn.
		limitStop(transcript) === undefined
	);
}

/** Whether nothing was said since the conversation's last compaction. */
function compactedLast(transcript: Transcript): boolean {
	for (let i = transcript.entries.length - 1; i >= 0; i -= 1) {
		const entry = transcript.entries[i]!;
		if (!isOwnEntry(entry)) continue;
		if (entry.kind === "compaction") return true;
		if (entry.kind === "user" || entry.kind === "assistant") return false;
	}
	return false;
}
