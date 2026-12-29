/**
 * Antigravity's plan quota, as DevHub's usage reader reads it
 * (`main/shell/usageReaders.ts`): which ACP profile is Antigravity, and what its CLI's
 * documented quota command says.
 *
 * # Which profile is Antigravity
 *
 * Antigravity runs in DevHub as any ACP agent does (`kind = "acp"`, `agy
 * acp`), and an ACP profile's command is free-form, so the command is never
 * read for a name. The agent says what it is itself: `agentInfo.name` in its
 * answer to ACP's `initialize`, the protocol's field "intended for
 * programmatic or logical use". Antigravity's says `ANTIGRAVITY_AGENT_NAME`
 * (`agy acp` 1.5.32). So the reader starts each ACP profile's command, with
 * its arguments (they are what start the ACP server), sends `initialize`
 * alone — which opens no session and answers signed out too — and stops it;
 * the first profile in Settings' order that answers with that name is the one
 * read, as the first profile of a kind is for Claude and Codex. Each ACP
 * profile is asked once per start of DevHub.
 *
 * # What is read
 *
 * `<the profile's program> usage --json`: the Antigravity CLI's own command
 * for "account quota usage" without starting a conversation (Antigravity CLI
 * 1.5.22 and later, "Model quotas (/usage)" and the CLI reference; `--json`
 * is its shorthand for `--output-format json`; read from 1.6.1,
 * `ANTIGRAVITY_USAGE_SINCE`). No model is called. Its stdin is closed at
 * once: it is sent nothing. Its JSON
 * is one object, `command.data.groups[]`, each group a pool of models
 * (`Gemini Models`, `Claude and GPT models`) with its `buckets[]`: a `window`
 * (`5h`, `weekly`), `remaining_fraction` (0–1) and `reset_time` (ISO 8601).
 * Each bucket is one window of the readout, named by its length and its
 * group — `5-hour Gemini Models`, `7-day Claude and GPT models` — so the
 * Sidebar labels it as it labels Claude's per-model weeks. The CLI leaves
 * out `remaining_fraction` when it has no figure (a count-based bucket, or
 * none known), and that window is shown with no percentage, never 0 or 100.
 * A group with no buckets is informational (a shared-pool plan) and has no
 * window. Anything else in another shape is a failure, said in the words of
 * what did not match: a number is never guessed.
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

/**
 * The first version of the Antigravity CLI DevHub reads. `agy usage` came in
 * 1.5.22, but until 1.6.1 a headless `agy usage` opened `/dev/tty` and
 * started `tmux` for terminal probes, and on macOS concurrent token
 * refreshes across `agy` and `agy acp` could sign the other sessions out —
 * what a reading every minute beside live Agents is.
 */
export const ANTIGRAVITY_USAGE_SINCE = [1, 6, 1] as const;

/** The arguments of the reading, after the profile's program. */
export const ANTIGRAVITY_USAGE_ARGS = ["usage", "--json"] as const;

/**
 * Whether `version` (`agentInfo.version`) is one DevHub reads
 * (`ANTIGRAVITY_USAGE_SINCE`). A version that does not read as numbers is
 * not assumed to be: an older CLI may take `usage` for a prompt.
 */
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
		// No buckets: an informational group, with no window to show.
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

/**
 * `agy usage --json`, read whole: every line it writes until it has ended,
 * and only an end with exit code 0 is a reading. It is sent nothing.
 */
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

	/** Sent nothing: its stdin is closed, as a run from a shell's `</dev/null`. */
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
		if (!(reason instanceof ProcessEnded) || reason.code !== 0) throw reason;
		return {
			kind: "windows",
			windows: decodeAntigravityUsage(this.#lines.join("\n")),
		};
	}
}
