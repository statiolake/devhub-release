/**
 * Antigravity's plan quota, as its CLI's quota command says it
 * (`docs/agent-gui.md`, "Antigravity's quota").
 */

import { Place } from "../../../../model/place.js";
import { momentIn } from "../../../../model/clockTime.js";
import { programJson } from "../../../../model/programSaid.js";
import { isRecord } from "../../../../model/record.js";
import { atLeast } from "../../../../model/versions.js";
import {
	FIVE_HOUR_MINUTES,
	usageWindow,
	WEEK_MINUTES,
	type UsageReading,
	type UsageWindow,
} from "../../../../model/usage.js";
import {
	type LineProcess,
	ProcessEnded,
} from "../../../process/lineProcess.js";
import type { UsageSource } from "../usageSource.js";
import { succeeded } from "../../../../model/endedWords.js";

/**
 * The first version of the Antigravity CLI DevHub reads the quota of: what an
 * older one does with `usage` is in `docs/agent-gui.md`, "Antigravity's quota".
 */
export const ANTIGRAVITY_USAGE_SINCE = [1, 6, 1] as const;

/**
 * The arguments of the reading, after the profile's program. `--json` is the
 * CLI's shorthand for `--output-format json`.
 */
export const ANTIGRAVITY_USAGE_ARGS = ["usage", "--json"] as const;

/** Whether `version` (`agentInfo.version`) is one DevHub reads. */
export function hasUsageCommand(version: string | undefined): boolean {
	return atLeast(version, ANTIGRAVITY_USAGE_SINCE);
}

/** The documented windows' lengths in minutes, by the CLI's `window`. */
const WINDOWS: Readonly<Record<string, number>> = {
	"5h": FIVE_HOUR_MINUTES,
	weekly: WEEK_MINUTES,
};

function mismatch(where: Place, what: string): Error {
	return new Error(
		`agy usage --json answered in a shape DevHub does not read: ${where} ${what}`,
	);
}

/** `agy usage --json`'s whole output, read into the readout's windows. */
export function decodeAntigravityUsage(output: string): readonly UsageWindow[] {
	const root = programJson("agy usage --json", output);
	const command = isRecord(root) ? root["command"] : undefined;
	if (!isRecord(command))
		throw mismatch(Place.of("command"), "is not an object");
	if (command["name"] !== "usage")
		throw mismatch(
			Place.of("command.name"),
			`is ${JSON.stringify(command["name"])}`,
		);
	const data = command["data"];
	if (!isRecord(data))
		throw mismatch(Place.of("command.data"), "is not an object");
	const groups = data["groups"];
	if (!Array.isArray(groups))
		throw mismatch(Place.of("command.data.groups"), "is not a list");
	const windows: UsageWindow[] = [];
	for (const [g, group] of groups.entries()) {
		const at = Place.of("command.data.groups").item(g);
		if (!isRecord(group)) throw mismatch(at, "is not an object");
		const pool = group["name"];
		if (typeof pool !== "string" || pool.trim() === "")
			throw mismatch(at.at("name"), "is not a name");
		const buckets = group["buckets"];
		if (buckets === undefined || buckets === null) continue;
		if (!Array.isArray(buckets))
			throw mismatch(at.at("buckets"), "is not a list");
		for (const [b, bucket] of buckets.entries()) {
			const here = at.at("buckets").item(b);
			if (!isRecord(bucket)) throw mismatch(here, "is not an object");
			const window = bucket["window"];
			if (typeof window !== "string" || window === "")
				throw mismatch(here.at("window"), "is not a window");
			// A pool of models each, never the account's own.
			const which = usageWindow(WINDOWS[window] ?? window, pool.trim());
			if (windows.some((one) => one.window === which.window))
				throw mismatch(here, `is a second “${which.window}”`);
			const remaining = bucket["remaining_fraction"];
			if (
				remaining !== undefined &&
				(typeof remaining !== "number" || remaining < 0 || remaining > 1)
			)
				throw mismatch(
					here.at("remaining_fraction"),
					`is ${JSON.stringify(remaining)}, not 0–1`,
				);
			const reset = bucket["reset_time"];
			let resetsAt: number | undefined;
			if (reset !== undefined && reset !== null) {
				const parsed = momentIn(reset);
				if (parsed === undefined)
					throw mismatch(
						here.at("reset_time"),
						`is ${JSON.stringify(reset)}, not a time`,
					);
				// The epoch itself stands for "no reset" on an unused bucket.
				resetsAt = parsed > 0 ? parsed : undefined;
			}
			windows.push({
				...which,
				usedPercent:
					remaining === undefined ? undefined : (1 - remaining) * 100,
				resetsAt,
			});
		}
	}
	return windows;
}

/** `agy usage --json`, read once it has ended. */
export class AntigravityUsageSource implements UsageSource {
	readonly #lines: string[] = [];

	constructor(private readonly child: LineProcess) {
		child.onLine((line) => {
			this.#lines.push(line);
		});
	}

	close(): void {
		this.child.kill();
	}

	/**
	 * Its stdin is closed, as a run from a shell's `</dev/null`: it is sent
	 * nothing.
	 */
	open(): Promise<void> {
		this.child.closeInput();
		return Promise.resolve();
	}

	async read(): Promise<UsageReading> {
		const { ended } = this.child;
		if (!ended.aborted) {
			await new Promise<void>((resolve) => {
				ended.addEventListener(
					"abort",
					() => {
						resolve();
					},
					{ once: true },
				);
			});
		}
		const reason: unknown = ended.reason;
		// Signed out, it says so on stderr with exit code 1: the reason
		// quotes it.
		if (!(reason instanceof ProcessEnded) || !succeeded(reason)) throw reason;
		return {
			kind: "windows",
			windows: decodeAntigravityUsage(this.#lines.join("\n")),
		};
	}
}
