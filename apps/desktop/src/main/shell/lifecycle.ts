/**
 * Where DevHub's main process is in its life, in one place: how far it has
 * started, what runs of it so far, and the one shutdown every way of quitting
 * ends in.
 *
 * # The phases
 *
 * - `running`: DevHub starts, and then everything is served.
 * - `stopping`: a quit has begun (`before-quit`). Nothing new is accepted at
 *   the doors from outside (the `devhub` command's socket, the phone's page),
 *   the producers of work are stopped, and what must be kept is written. The
 *   pages are still served, because the Editor pages' last changes are
 *   asked of them now.
 * - `stopped`: the pages are closed to main. Nothing a page sends is served
 *   (`pageIpc.ts`), nothing is drawn to one, and the model's moves are no
 *   longer carried out (`operations.ts`): the runtimes are being
 *   let go of, and what was still in flight fails *because* they are. Then
 *   `app.exit(0)`, which destroys the windows and the utility processes under
 *   whatever is still running.
 *
 * It is a state because of what is in flight at a quit: ended at once, that
 * work would fail and report to a window that no longer exists, and
 * `shellWindow()` throwing there is Electron's "A JavaScript error occurred
 * in the main process" (`docs/process-model.md`, "Quitting").
 *
 * # The start
 *
 * A quit can come at any moment of the start, and is answered as any other:
 * by one handler, there before Electron is ready (`answerQuits`), from what
 * has been made so far. For that the start tells two things, here:
 *
 * - **each step** (`startPlan.ts`) is run through `startStep`, which looks before
 *   and after it, so that nothing else has to ask whether DevHub is quitting:
 *   a start that was quit ends there. What is made between two steps is made
 *   in one turn of the event loop, which no quit comes into.
 * - **each part made** that a quit has something to do about is told to
 *   `runs`, in the turn that made it.
 *
 * The step a quit finds under way runs to its end, which the shutdown waits
 * for first (until its deadline): a part is made whole and then stopped, never
 * stopped half made, and no step of the start runs beside one of the shutdown. A step that waits
 * for something outside DevHub (the login shell) takes `quitSignal`, ends what
 * it waits for, and settles.
 *
 * # The shutdown
 *
 * One ordered list of named steps, run once: a second quit while it runs
 * (Quit pressed again, a signal on top of the menu's) joins it instead of
 * letting Electron's own quit tear the app down under it. Each step is
 * awaited in order. A step that fails is a real failure: it is logged as an
 * error and, in a test, written to the test's file (`mainErrors.ts`), and the
 * steps after it still run. The waiting is bounded, for each phase: past its
 * deadline the step still running is *named* on the log, and it and the ones
 * after it are no longer waited for — a quit that does not quit is worse than
 * any tidying it waits for. They are still begun, every one, in their order:
 * there is one order, and its last step is reached on every way out of it.
 */

import { SYSTEM_CLOCK, type Clock } from "../../model/clock.js";
import { noteMainError, setMainErrorPhase } from "../diagnostics/mainErrors.js";
import { flushUnwrittenFiles } from "../storage/unwrittenFiles.js";

/** How long a quit waits for the `stopping` steps before it goes on without. */
const SHUTDOWN_DEADLINE_MS = 3_000;

/**
 * And for the `stopped` ones, before DevHub leaves: they tell what runs to
 * end, which takes as long as it takes to hand that over.
 */
const LET_GO_DEADLINE_MS = 1_000;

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

/**
 * Whether the shutdown is letting go of the runtimes, which it does as soon as
 * the pages are closed: from then on, work in flight that fails against a
 * runtime fails *because* of the quit, and is said as that.
 */
export function runtimesLetGo(): boolean {
	return phase === "stopped";
}

/**
 * Says `ended`, what work in flight ended on, as the quit's, once the
 * runtimes are let go of. False before that: a failure is a failure then, and
 * its caller's to say.
 */
export function saidAsQuit(ended: string): boolean {
	if (!runtimesLetGo()) return false;
	console.log(`[devhub] quit: ${ended}`);
	return true;
}

let quitAsked = new AbortController();

/**
 * Aborts as a quit begins: what a wait of the start takes, to end what it
 * waits for. It then settles with a value, never with the abort: that DevHub
 * is quitting is no failure of what was waited for.
 */
export function quitSignal(): AbortSignal {
	return quitAsked.signal;
}

function enter(next: LifecyclePhase): void {
	if (phase === next) return;
	phase = next;
	console.log(`[devhub] quit: ${next}`);
	quitAsked.abort();
}

/** A step of the shutdown: what it is called on the log, and what it does. */
export interface ShutdownStep {
	readonly name: string;
	readonly run: () => void | Promise<void>;
}

/**
 * The shutdown's steps, in order. `stopping` steps run with the pages still
 * served; `stopped` steps after they are closed. Each is read when the one
 * before it has ended.
 */
export interface ShutdownPlan {
	readonly stopping: Iterable<ShutdownStep>;
	readonly stopped: Iterable<ShutdownStep>;
}

/** What a quit does about one part of DevHub that runs. */
export interface RunningPart {
	/** What it is asked through from outside, closed before any part is stopped. */
	readonly doors?: readonly ShutdownStep[];
	/** `ShutdownPlan.stopping`, in the order the parts were made. */
	readonly stopping?: readonly ShutdownStep[];
	/** `ShutdownPlan.stopped`, the part made last first: it stands on those before it. */
	readonly stopped?: readonly ShutdownStep[];
}

/** What runs of DevHub so far, in the order it was made. */
const parts: RunningPart[] = [];

/** `part` runs from now on: told by the start, in the turn that made it. */
export function runs(part: RunningPart): void {
	parts.push(part);
}

/** The step of the start under way, settled when it is over. */
let starting:
	| { readonly name: string; readonly over: Promise<unknown> }
	| undefined;

/**
 * One step of the start that waits: `run`, and what it answers.
 *
 * Once a quit has begun, this never settles, whether the step was still to run
 * or was under way (it runs to its end, which the shutdown waits for): the
 * start ends here, and nothing after it is made or shown. What such a step
 * fails with is the shutdown's to report.
 */
export async function startStep<T>(
	name: string,
	run: () => T | Promise<T>,
): Promise<T> {
	if (isQuitting()) return startEnded();
	const over = (async () => run())();
	starting = { name, over };
	try {
		const made = await over;
		return isQuitting() ? await startEnded() : made;
	} catch (error: unknown) {
		if (isQuitting()) return startEnded();
		throw error;
	} finally {
		starting = undefined;
	}
}

function startEnded(): Promise<never> {
	return new Promise(() => undefined);
}

/** The shutdown of what runs now. */
function planOfWhatRuns(): ShutdownPlan {
	return {
		stopping: (function* () {
			const step = starting;
			if (step !== undefined)
				yield {
					name: `the start's step under way ("${step.name}")`,
					run: async () => {
						console.log(
							`[devhub] quit: DevHub was still starting; the start ends with "${step.name}"`,
						);
						await step.over;
					},
				};
			// Read now: that step may just have made one.
			for (const part of parts) yield* part.doors ?? [];
			for (const part of parts) yield* part.stopping ?? [];
		})(),
		stopped: (function* () {
			for (const part of [...parts].reverse()) yield* part.stopped ?? [];
		})(),
	};
}

/** The part of Electron's `app` that a quit is asked of. */
export interface QuitApp {
	on(
		event: "before-quit",
		listener: (event: { preventDefault(): void }) => void,
	): unknown;
	exit(code: number): void;
}

/**
 * Answer every quit of DevHub's life: the menu, Command-Q, a signal
 * (`quitTrace.ts`), the coordinator's `detach`. Called once, before Electron
 * is ready (`main.ts`): there is no moment at which a quit is anybody else's.
 *
 * Every one is the one shutdown: the start ended if it is under way, the doors
 * closed, the work stopped, the state written, the pages closed, the runtimes
 * let go of, in that order, and then `app.exit`. Electron's own quit never
 * runs: it would close the windows under the shutdown, which is why the event
 * is refused every time, including a second quit while the first is under way
 * (it joins it).
 *
 * It hangs off `before-quit` rather than `will-quit` because `will-quit`
 * comes after every window has agreed to close, and a page can hold that
 * negotiation open — which leaves the person with an app that will not
 * quit. `before-quit` always fires, so the state is always written and the
 * deadline always applies.
 */
export function answerQuits(app: QuitApp): void {
	app.on("before-quit", (event) => {
		event.preventDefault();
		if (isQuitting()) {
			console.log(
				"[devhub] quit: asked again while shutting down; the shutdown under way goes on",
			);
			return;
		}
		// Whoever asked has said so already (`quitTrace.ts`); this is the one
		// shutdown, starting.
		console.log("[devhub] quit: before-quit — shutting down");
		void shutdown(planOfWhatRuns(), {
			deadlineMs: SHUTDOWN_DEADLINE_MS,
		}).then(() => {
			// After every step, one that was not waited for to its end
			// included: nothing changes DevHub's own files from here on.
			flushUnwrittenFiles((_path, error) => {
				noteMainError("shutdown-step", error);
			});
			app.exit(0);
		});
	});
}

export interface ShutdownOptions {
	/** For the `stopping` steps; the `stopped` ones have `LET_GO_DEADLINE_MS`. */
	readonly deadlineMs: number;
	readonly log?: (line: string) => void;
	readonly warn?: (line: string) => void;
	readonly fail?: (step: string, error: unknown) => void;
	readonly clock?: Pick<Clock, "after">;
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
 * Resolves when every step has ended or has been begun and is past its phase's
 * deadline, whichever is first; never rejects (a failing step is reported, not
 * thrown, so the steps after it run and the exit still comes).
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
	const clock = options.clock ?? SYSTEM_CLOCK;
	const started = Date.now();
	const mine = generation;
	const ours = (): boolean => generation === mine;
	let late = false;
	const runStep = async (step: ShutdownStep): Promise<void> => {
		try {
			await step.run();
		} catch (error: unknown) {
			fail(step.name, error);
		}
	};
	const phases = [
		["stopping", plan.stopping, options.deadlineMs],
		["stopped", plan.stopped, LET_GO_DEADLINE_MS],
	] as const;
	for (const [phaseNow, steps, ms] of phases) {
		enter(phaseNow);
		const time = { up: false };
		let off: (() => void) | undefined;
		const deadline = new Promise<void>((resolve) => {
			off = clock.after(ms, () => {
				time.up = true;
				resolve();
			});
		});
		stopDeadline = () => {
			off?.();
		};
		for (const step of steps) {
			const ended = runStep(step);
			// Begun is all: the phase's time is up.
			if (time.up) continue;
			await Promise.race([ended, deadline]);
			if (!ours()) return;
			if (!time.up) continue;
			// Said, not hidden: it is left running, and the exit ends it.
			late = true;
			warn(
				`[devhub] quit: the shutdown did not finish within ${String(ms)} ms; still running: "${step.name}" (the rest is begun without waiting, and DevHub leaves)`,
			);
		}
		off?.();
		stopDeadline = undefined;
	}
	if (late) return;
	log(`[devhub] quit: shut down in ${String(Date.now() - started)} ms`);
}

/**
 * For tests: back to `running`, with nothing made and no shutdown begun. A shutdown a test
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
	quitAsked = new AbortController();
	parts.length = 0;
	starting = undefined;
	running = undefined;
}

/**
 * For tests: what a test file left of DevHub's lifecycle, or `undefined` when
 * it is as a fresh process has it (`running`, nothing made, no shutdown
 * begun). A file that quits must reset (`resetLifecycleForTests`), or the
 * files after it in a shared worker start out quitting
 * (`test/sharedProcess.ts`).
 */
export function lifecycleLeftForTests(): string | undefined {
	const left = [
		...(phase === "running" ? [] : [`phase ${phase}`]),
		...(starting === undefined ? [] : [`the start at "${starting.name}"`]),
		...(parts.length === 0 ? [] : [`${String(parts.length)} parts running`]),
		...(running === undefined ? [] : ["a shutdown begun"]),
	];
	return left.length === 0 ? undefined : left.join(", ");
}
