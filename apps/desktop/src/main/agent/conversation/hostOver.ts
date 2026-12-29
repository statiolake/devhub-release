/**
 * A host that is over, as the journal says it: the line DevHub writes there
 * once it finds one (`HostLink.over`), and what that line is to the
 * conversation.
 *
 * An Agent leaves DevHub by the person's close or the Orchestrator's own
 * clean-up, never because its program went: the machine restarted, the tmux
 * server was killed, the CLI exited or crashed. Without its program it is
 * asleep (`conversation.ts`, "Asleep"), and is woken as any sleeping Agent is.
 * How the program ended changes only what is said of it, and is in the line
 * because a replay has to say the same.
 *
 * - `vanished` or an exit of 0 with nothing going on is nothing to say: the
 *   row reads as asleep.
 * - A turn it cut short is said to be cut, and is not gone on with: whether
 *   to is the person's word.
 * - A CLI that ended before it was ready did not start (`startFailed`). It is
 *   not started again by itself, which would only end the same way: the
 *   conversation says why and waits for a restart.
 */

import { tailOf } from "../../../model/cutText.js";
import { exitCodeWords, endedAs } from "../../../model/endedWords.js";
import { programSaid } from "../../../model/programSaid.js";
import { devhubLine, lineTypeOf } from "./devhubLines.js";

/** How a host that is no longer running ended. */
export type HostEnding =
	/** The CLI exited, and this is its status (128 + n for a signal). */
	| {
			readonly kind: "exited";
			readonly code: number;
			readonly stderrTail: string;
	  }
	/** The host could not start the CLI; the reason is in `stderrTail`. */
	| { readonly kind: "host_failed"; readonly stderrTail: string }
	/**
	 * Nothing was written down: the machine went away under it, or its session
	 * was killed.
	 */
	| { readonly kind: "vanished"; readonly stderrTail: string };

/**
 * What `HostLink.over` found: the host still runs or is on its way; it is
 * over, and the journal says so now; or the journal said so already.
 */
export type HostOver = "running" | "said" | "known";

/** The most of the CLI's last words the journal keeps. */
const LAST_WORDS = 1_000;

/** The journal's line for a host that ended so. */
export function overMark(ending: HostEnding): string {
	const { stderrTail, ...how } = ending;
	return devhubLine({
		type: "devhub_over",
		...how,
		said: tailOf(stderrTail.trim(), LAST_WORDS),
	});
}

/**
 * What the line says, if `line` is one. One cut short (the disk was full)
 * says no more than that the host is over.
 */
export function overOf(line: string): HostEnding | undefined {
	if (lineTypeOf("gone", line) !== "devhub_over") return undefined;
	let value: {
		readonly kind: HostEnding["kind"];
		readonly code?: number;
		readonly said: string;
	};
	try {
		value = JSON.parse(line) as typeof value;
	} catch {
		return { kind: "vanished", stderrTail: "" };
	}
	return value.kind === "exited"
		? { kind: "exited", code: value.code!, stderrTail: value.said }
		: { kind: value.kind, stderrTail: value.said };
}

/**
 * A GUI Agent's CLI that ended because it wanted a terminal: `stdin is not a
 * terminal` and the like. Under the GUI host it never has one (its input is
 * the host's pipe), so this is a CLI started on its interactive path.
 */
export function wantedTerminal(ending: HostEnding): boolean {
	return (
		ending.kind === "exited" &&
		ending.code !== 0 &&
		/\b(?:is )?not an? (?:terminal|tty)\b/i.test(ending.stderrTail)
	);
}

/**
 * What took the CLI away was not its own doing: nothing was written down, or
 * a signal to hang up or stop ended it, as a machine going down sends.
 */
function takenAway(ending: HostEnding): boolean {
	return (
		ending.kind === "vanished" ||
		(ending.kind === "exited" && (ending.code === 129 || ending.code === 143))
	);
}

/**
 * Whether the ending is a CLI that did not start: its host could not start
 * it, or it exited by itself before it was `ready`.
 */
export function startFailed(ending: HostEnding, ready: boolean): boolean {
	return ending.kind === "host_failed" || (!ready && !takenAway(ending));
}

/** Whether the CLI ended in an error of its own. */
export function crashed(ending: HostEnding): boolean {
	return ending.kind === "exited" && ending.code !== 0 && !takenAway(ending);
}

/** The program's account of the ending, for the log and what the person copies. */
export function endingDetail(program: string, ending: HostEnding): string {
	const said = programSaid(ending.stderrTail);
	const words = said === "" ? "" : `: ${said}`;
	switch (ending.kind) {
		case "exited":
			return wantedTerminal(ending)
				? `DevHub started ${program} without a terminal, on its interactive path, which needs one: a bug in DevHub, not in ${program} (${endedAs(ending)})${words}`
				: `${program} ended with ${endedAs(ending)}${words}`;
		case "host_failed":
			return `${program} could not be started${words}`;
		case "vanished":
			return `${program} is gone with its session, which wrote down no ending: the machine restarted, or the session was killed${words}`;
	}
}

/** Why the CLI did not start, for the person: DevHub's sentence, and the CLI's last words. */
export function startFailedWords(agent: string, ending: HostEnding): string {
	const said = programSaid(ending.stderrTail);
	const words = said === "" ? "" : `\n${said}`;
	if (wantedTerminal(ending))
		return `DevHub が ${agent} を正しく起動できませんでした。DevHub の不具合です。${words}`;
	return ending.kind === "exited"
		? `${agent} は起動の途中で終了しました（${exitCodeWords(ending.code)}）。${words}`
		: `${agent} を起動できませんでした。${words}`;
}
