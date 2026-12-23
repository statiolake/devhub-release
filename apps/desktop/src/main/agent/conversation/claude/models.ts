/**
 * What Claude Code's models are called: which of the handshake's choices a name
 * is, how a choice reads, and how a switch between two is said.
 */

import type { ClaudeLine, InitializeFacts } from "./decode.js";
import {
	NOTICE_WORDS,
	type NoticeLine,
} from "../../../../model/noticeWords.js";
import type { AgentSetting } from "../../../../model/conversation.js";

/**
 * The suffix that picks a model's 1M token context window, on an alias or a
 * full model name alike (`opus[1m]`, `claude-opus-4-8[1m]`): Claude Code's
 * model configuration, "Extended context".
 */
export const LONG_CONTEXT = "[1m]";

/**
 * The handshake's choice a model name is: the choice by that value (what
 * `set_model` was given), else one that resolves to it — a named alias
 * before `default`, which resolves to whatever the default is today.
 */
export function listedAs(
	models: InitializeFacts["models"],
	name: string,
): InitializeFacts["models"][number] | undefined {
	return (
		models.find((model) => model.id === name) ??
		models.find((model) => model.id !== "default" && model.resolved === name) ??
		models.find((model) => model.resolved === name)
	);
}

/**
 * How a model choice reads, in the picker's list and as its current value
 * alike: the full model name the session would report for it, and the value
 * `/model` is given for it when that is another name (`opus`, `default`),
 * so two choices that resolve to the same model today still read apart. The
 * CLI's own display name goes beside it (`detail`).
 */
export function modelChoice(
	value: string,
	resolved: string | undefined,
	displayName: string | undefined,
): AgentSetting["choices"][number] {
	return {
		id: value,
		label:
			resolved === undefined || resolved === value
				? value
				: `${resolved} (${value})`,
		...(displayName === undefined ? {} : { detail: displayName }),
		...(resolved === undefined ? {} : { resolved }),
	};
}

/** Why a model failed, by `model_fallback`'s trigger. */
const FAILURES: Readonly<Record<string, string>> = {
	overloaded: "was overloaded",
	server_error: "kept failing with server errors",
	model_not_found: "is not available",
	permission_denied: "is not available to this account",
	model_blocked: "is turned off for now",
	last_resort: "failed",
};

/** Why a consent gate moved off a model, by `model_consent_fallback`'s choice. */
const DECLINES: Readonly<Record<string, string>> = {
	cancelled: "its prompt was dismissed",
	switch_default: "you chose to switch the default model",
	consent: "the usage it needs could not be enabled",
};

/** A model switch, said as which model the conversation went from and to, why, and for how long. */
export function switchSentence(
	line: Extract<ClaudeLine, { type: "model_switch" }>,
): string {
	const { originalModel: from, fallbackModel: to, why } = line;
	switch (line.reason) {
		case "refusal": {
			const category = why === undefined ? "" : `, category ${why}`;
			return line.scope === "local"
				? `A subagent's answer came from ${to}: ${from} refused it (safety classifier${category}). The session model is unchanged.`
				: `Switched from ${from} to ${to}: ${from} refused the answer (safety classifier${category}). The session continues on ${to}.`;
		}
		case "failure": {
			const failed =
				why === undefined ? "failed" : (FAILURES[why] ?? `failed (${why})`);
			return `Switched from ${from} to ${to} for this turn: ${from} ${failed}. The next turn tries ${from} again.`;
		}
		case "consent": {
			const declined =
				why === undefined
					? "its consent prompt was declined"
					: (DECLINES[why] ?? `its consent prompt ended in ${why}`);
			return `Switched from ${from} to ${to}: ${declined}. The session continues on ${to}.`;
		}
	}
}

/** A model switch, as the person reads it; why is the detail's (`switchSentence`). */
export function switchWords(
	line: Extract<ClaudeLine, { type: "model_switch" }>,
): NoticeLine {
	const { originalModel: from, fallbackModel: to } = line;
	if (line.reason === "failure")
		return NOTICE_WORDS.modelSwitchedForTurn(from, to);
	return line.reason === "refusal" && line.scope === "local"
		? NOTICE_WORDS.subagentModelSwitched(from, to)
		: NOTICE_WORDS.modelSwitched(from, to);
}
