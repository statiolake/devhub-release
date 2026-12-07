/**
 * Where DevHub's main process is in its life, in one place, and the one
 * shutdown every way of quitting ends in.
 *
 * # The phases
 *
 * - `running`: everything is served.
 * - `stopping`: a quit has begun (`before-quit`). Nothing new is accepted at
 *   the doors from outside (the `devhub` command's socket, the phone's page),
 *   the producers of work are stopped, and what must be kept is written. The
 *   pages are still served, because the Editor pages' last changes are
 *   asked of them now.
 * - `stopped`: the pages are closed to main. Nothing a page sends is served
 *   (`pageIpc.ts`), nothing is drawn to one, and the model's moves are no
 *   longer carried out (`appController.ts`, `drain`): the runtimes are being
 *   let go of, and what was still in flight fails *because* they are. Then
 *   `app.exit(0)`, which destroys the windows and the utility processes under
 *   whatever is still running.
 *
 * DevHub crashed with Electron's "A JavaScript error occurred in the main
 * process" when it was quit while busy because none of this was a state:
 * shutdown took a few milliseconds, `app.exit` came at once, and the work in
 * flight then failed under it and reported to a window that no longer
 * existed — `shellWindow()` threw, in an IPC handler or a failure's
 * publication, and that throw was the dialog (`docs/process-model.md`,
 * "Quitting").
 *
 * # The shutdown
 *
 * One ordered list of named steps, run once: a second quit while it runs
 * (Quit pressed again, a signal on top of the menu's) joins it instead of
 * letting Electron's own quit tear the app down under it. Each step is
 * awaited in order. A step that fails is a real failure: it is logged as an
 * error and, in a test, written to the test's file (`mainErrors.ts`), and the
 * steps after it still run. The whole is bounded: past the deadline the
 * steps still running are *named* on the log, and DevHub leaves anyway — a
 * quit that does not quit is worse than any tidying it waits for.
 */

import { noteMainError, setMainErrorPhase } from "../diagnostics/mainErrors.js";

export type LifecyclePhase = "running" | "stopping" | "stopped";

let phase: LifecyclePhase = "running";

setMainErrorPhase(() => phase);

/** Where DevHub is now. */
export function lifecyclePhase(): LifecyclePhase {
	return phase;
}

/**
 * Whether DevHub is on its way out (`stopping` or `stopped`).
 *
 * Asked by anything that reacts to something *ending*. Every page, every
 * terminal and every host ends when DevHub quits, and none of those endings is
 * news: there is no page left to tell and nothing left to restart.
 */
export function isQuitting(): boolean {
	return phase !== "running";
}

/** Whether the pages are closed to main: nothing is served to or drawn on one. */
export function pagesClosed(): boolean {
	return phase === "stopped";
}

let lettingGo = false;

/**
 * Whether the shutdown is letting go of the runtimes (the `stopped` steps
 * have begun): from then on, work in flight that fails against a runtime
 * fails *because* of the quit, and is said as that.
 *
 * Its own fact, not `pagesClosed()`: a shutdown past its deadline closes the
 * pages without having let go of anything, and a failure then is a failure.
 */
export function runtimesLetGo(): boolean {
	return lettingGo;
}

function enter(next: LifecyclePhase): void {
	if (phase === next) return;
	phase = next;
	console.log(`[devhub] quit: ${next}`);
}

/** A step of the shutdown: what it is called on the log, and what it does. */
export interface ShutdownStep {
	readonly name: string;
	readonly run: () => void | Promise<void>;
}

/**
 * The shutdown's steps, in order. `stopping` steps run with the pages still
 * served; `stopped` steps after they are closed.
 */
export interface ShutdownPlan {
	readonly stopping: readonly ShutdownStep[];
	readonly stopped: readonly ShutdownStep[];
}

export interface ShutdownOptions {
	readonly deadlineMs: number;
	readonly log?: (line: string) => void;
	readonly warn?: (line: string) => void;
	readonly fail?: (step: string, error: unknown) => void;
	readonly setTimer?: (fn: () => void, ms: number) => unknown;
	readonly clearTimer?: (timer: unknown) => void;
}

let running: Promise<void> | undefined;

/**
 * Which shutdown is DevHub's own: `resetLifecycleForTests` begins a new one,
 * and a shutdown begun before it moves nothing any more (its steps that are
 * still held, and its deadline, belong to a test that has ended).
 */
let generation = 0;

/** Ends the deadline of the shutdown under way, for `resetLifecycleForTests`. */
let stopDeadline: (() => void) | undefined;

/**
 * Run the shutdown, once. A second call while it runs, or after, is the same
 * shutdown: its promise.
 *
 * Resolves when every step has ended or the deadline has passed, whichever
 * is first; never rejects (a failing step is reported, not thrown, so the
 * steps after it run and the exit still comes).
 */
export function shutdown(
	plan: ShutdownPlan,
	options: ShutdownOptions,
): Promise<void> {
	running ??= runShutdown(plan, options);
	return running;
}

async function runShutdown(
	plan: ShutdownPlan,
	options: ShutdownOptions,
): Promise<void> {
	const log =
		options.log ??
		((line: string) => {
			console.log(line);
		});
	const warn =
		options.warn ??
		((line: string) => {
			console.warn(line);
		});
	const fail =
		options.fail ??
		((step: string, error: unknown) => {
			console.error(`[devhub] quit: the step "${step}" failed`);
			noteMainError("shutdown-step", error);
		});
	const setTimer =
		options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
	const clearTimer =
		options.clearTimer ??
		((timer: unknown) => {
			clearTimeout(timer as NodeJS.Timeout);
		});
	const started = Date.now();
	const mine = generation;
	const ours = (): boolean => generation === mine;
	/** The step running now, for the deadline's line. */
	let current = "";
	const steps = async (): Promise<void> => {
		enter("stopping");
		for (const step of plan.stopping) await runStep(step);
		if (!ours()) return;
		enter("stopped");
		lettingGo = true;
		for (const step of plan.stopped) await runStep(step);
	};
	const runStep = async (step: ShutdownStep): Promise<void> => {
		current = step.name;
		try {
			await step.run();
		} catch (error: unknown) {
			fail(step.name, error);
		}
	};
	let timer: unknown;
	const deadline = new Promise<"late">((resolve) => {
		timer = setTimer(() => {
			resolve("late");
		}, options.deadlineMs);
	});
	stopDeadline = () => {
		clearTimer(timer);
	};
	const ended = await Promise.race([
		steps().then(() => "done" as const),
		deadline,
	]);
	clearTimer(timer);
	if (!ours()) return;
	stopDeadline = undefined;
	if (ended === "late") {
		// Said, not hidden: what was still running is left running, and the exit
		// that follows ends it. The pages are closed (the windows are about to
		// be destroyed), but no step let go of the runtimes: a failure from
		// here on is not said as the quit's (`runtimesLetGo`).
		warn(
			`[devhub] quit: the shutdown did not finish within ${String(options.deadlineMs)} ms; still running: "${current}" (DevHub leaves anyway)`,
		);
		enter("stopped");
		return;
	}
	log(`[devhub] quit: shut down in ${String(Date.now() - started)} ms`);
}

/**
 * For tests: back to `running`, with no shutdown begun. A shutdown a test
 * left held moves nothing from here on: its deadline is cleared, and its
 * steps, if they are ever let go of, no longer change the phase. (A held
 * shutdown's 60 s deadline used to fire a minute later, in whichever test
 * file the shared worker was running by then, and left it `stopped`.)
 */
export function resetLifecycleForTests(): void {
	generation += 1;
	stopDeadline?.();
	stopDeadline = undefined;
	phase = "running";
	lettingGo = false;
	running = undefined;
}

/**
 * For tests: what a test file left of DevHub's lifecycle, or `undefined` when
 * it is as a fresh process has it (`running`, no shutdown begun). A file that
 * quits must reset (`resetLifecycleForTests`), or the files after it in a
 * shared worker start out quitting (`test/sharedProcess.ts`).
 */
export function lifecycleLeftForTests(): string | undefined {
	if (phase === "running" && running === undefined && !lettingGo) {
		return undefined;
	}
	return `phase ${phase}${running === undefined ? "" : ", a shutdown begun"}${lettingGo ? ", the runtimes let go of" : ""}`;
}
