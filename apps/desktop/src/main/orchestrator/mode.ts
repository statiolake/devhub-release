/**
 * The Orchestrator's mode: **full**, **saving** or **off**
 * (`docs/orchestrator.md`, "Modes").
 *
 * Pure: the readout and the time come in, the decision goes out.
 */

import { usageShareWords } from "../../model/usage.js";
import type { Wording } from "../../model/notice.js";
import { clockTime } from "../../model/clockTime.js";
import type { OrchestratorMode } from "../../model/orchestratorModes.js";
import { planWindowWords, type UsageOver } from "../../model/usageClis.js";

/** What moved the mode, for the notice and the log. */
export type ModeChange = {
	readonly from: OrchestratorMode;
	readonly to: OrchestratorMode;
} & (
	| {
			readonly by: "person";
	  }
	| {
			readonly by: "usage";
			/** Into saving: the window over. Back to full: absent. */
			readonly over?: UsageOver;
	  }
	| {
			/** The nightly switch (`[orchestrator.auto_off]`): to off, at `at`. */
			readonly by: "clock";
			readonly to: "off";
			readonly at: number;
	  }
);

export class OrchestratorModeControl {
	#mode: OrchestratorMode;
	#auto: UsageOver | undefined;
	/** The person left saving for full while over: not undone until under. */
	#heldFull = false;

	constructor(initial: OrchestratorMode) {
		this.#mode = initial;
	}

	get mode(): OrchestratorMode {
		return this.#mode;
	}

	/** Why saving is in force, when it was entered automatically. */
	get auto(): UsageOver | undefined {
		return this.#auto;
	}

	/**
	 * The person chose `mode`, with `over` the readout's window over the
	 * threshold now (if any). Every change it makes, in order: the choice,
	 * then — full chosen from off while a window is over — saving.
	 */
	choose(
		mode: OrchestratorMode,
		over: UsageOver | undefined,
	): readonly ModeChange[] {
		const from = this.#mode;
		this.#auto = undefined;
		this.#heldFull = mode === "full" && from === "saving" && over !== undefined;
		const changes: ModeChange[] = [];
		if (from !== mode) {
			this.#mode = mode;
			changes.push({ by: "person", from, to: mode });
		}
		const auto = this.observe(over);
		if (auto !== undefined) changes.push(auto);
		return changes;
	}

	/** The nightly switch's hour (`at`) has come. */
	switchOff(at: number): ModeChange | undefined {
		const from = this.#mode;
		if (from === "off") return undefined;
		this.#mode = "off";
		this.#auto = undefined;
		this.#heldFull = false;
		return { by: "clock", from, to: "off", at };
	}

	/**
	 * The readout moved (or the threshold, or a reset passed): `over` is the
	 * window over the threshold now, if any. The change it makes, if one.
	 */
	observe(over: UsageOver | undefined): ModeChange | undefined {
		const savesByItself = this.#mode === "saving" && this.#auto !== undefined;
		if (over === undefined) {
			this.#heldFull = false;
			if (!savesByItself) return undefined;
			this.#auto = undefined;
			this.#mode = "full";
			return { by: "usage", from: "saving", to: "full" };
		}
		if (savesByItself) {
			this.#auto = over;
			return undefined;
		}
		if (this.#mode !== "full" || this.#heldFull) return undefined;
		this.#mode = "saving";
		this.#auto = over;
		return { by: "usage", from: "full", to: "saving", over };
	}
}

/**
 * The notice an automatic switch into saving puts up, saying why and what
 * comes next; undefined for any other change (nothing to explain).
 */
export function savingNotice(
	change: ModeChange,
	now: number,
): Wording | undefined {
	if (change.by !== "usage" || change.over === undefined) return undefined;
	const { over } = change;
	return {
		summary: `${planWindowWords(over)}が ${usageShareWords(over.usedPercent)} になったため、Orchestrator を Saving に切り替えました。`,
		detail: `同時に動かすリーダーとタスクを減らします。止める仕事や、伝えずに捨てるものはありません。${over.resetsAt === undefined ? "枠がリセットされると" : `${clockTime(over.resetsAt, now)} に枠がリセットされると`}、Full に戻ります。`,
		level: "info",
	};
}
