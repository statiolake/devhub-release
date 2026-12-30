/**
 * One bound per external call a close makes, into things that can stop
 * answering entirely: a `tmux` that never returns, an Editor's host that never
 * says what is unsaved, a `git worktree remove` against a disk that has gone
 * away.
 *
 * A deadline that is hit is a step failure like any other, and the next close
 * runs the same steps again.
 */

import { withinDeadline } from "../withDeadline.js";
import {
	CLOSE_STEPS,
	type CloseStep,
	type DiagnosticCode,
} from "../../model/close.js";
import { NamedFailure } from "../../model/failure.js";

/** Generous enough that a slow-but-working step still finishes. */
export const CLOSE_STEP_TIMEOUT_MS = 20_000;

/** A close by force waits only for what answers at once. */
export const FORCED_STEP_TIMEOUT_MS = 3_000;

const CLOSE_TIMEOUT_DIAGNOSTIC = {
	// Not "not running": an Editor that never answered is, as far as anything
	// here can tell, up and busy — and very likely what the person looks at.
	editor: "close_editor_unresponsive",
	agents: "close_agents_unknown",
	terminal: "close_terminal_unknown",
	worktree: "cleanup_failed",
	state: "cleanup_failed",
} as const satisfies Record<CloseStep, DiagnosticCode>;

/**
 * The longest a close can legitimately take before anything has gone wrong: its
 * steps run in sequence, and an operation's deadline has to be longer than
 * this.
 */
export const CLOSE_BUDGET_MS = CLOSE_STEPS.length * CLOSE_STEP_TIMEOUT_MS;

export class CloseTimeout extends Error {
	constructor(readonly diagnostic: DiagnosticCode) {
		super(`close step timed out: ${diagnostic}`);
		this.name = "CloseTimeout";
	}
}

export function withCloseDeadline<T>(
	step: CloseStep,
	work: Promise<T>,
	timeoutMs: number = CLOSE_STEP_TIMEOUT_MS,
): Promise<T> {
	return withinDeadline(
		() => work,
		timeoutMs,
		() => new CloseTimeout(CLOSE_TIMEOUT_DIAGNOSTIC[step]),
	);
}

/**
 * What a step left behind, when what stopped it was the machine not answering;
 * `undefined` is any other failure, to be thrown again.
 *
 * The rule: *as few resources as possible left behind, but the close always
 * completes*. Stopping there would leave a row nobody can get rid of, for the
 * repeat asks the same unreachable machine the same question, and the sessions
 * run on either way. Everything else — a tmux that answered and refused, a step
 * that ran out of its deadline while the host was up — still stops the close,
 * because those are the ones trying again can fix.
 *
 * The sessions are closed by the sweep afterwards (`sessionSweep.ts`).
 */
export function sessionsLeftRunning(
	step: CloseStep,
	machine: string,
	error: unknown,
): string | undefined {
	if (step !== "agents" && step !== "terminal") return undefined;
	if (!(error instanceof NamedFailure)) return undefined;
	// A machine DevHub cannot reach (`unreachableFailure`), cannot log into,
	// or stopped connecting to until it is signed in again: none of them
	// stops a session there, however often it is asked.
	switch (error.wire.code) {
		case "workspace_unavailable":
		case "machine_unavailable":
		case "machine_sign_in_failed":
			break;
		default:
			return undefined;
	}
	return sessionsOn(step, machine);
}

export function sessionsOn(
	step: "agents" | "terminal",
	machine: string,
): string {
	return `${machine} の${step === "agents" ? "エージェント" : "ターミナル"}`;
}

/** `machine`: that machine, up to its particle. */
export function closedOnceReached(machine: string): string {
	return `${machine}接続できたときに、DevHub が閉じます。`;
}

/**
 * The one sentence a completed close says about what it could not stop, however
 * many steps left something: two sentences would read as two things gone wrong.
 */
export function sessionsLeftRunningDetail(left: readonly string[]): string {
	return `${left.join("、")}。${closedOnceReached("次にそのマシンへ")}`;
}
