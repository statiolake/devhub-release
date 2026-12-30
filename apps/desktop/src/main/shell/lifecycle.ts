/**
 * Where DevHub's main process is in its life, in one place: how far it has
 * started, what runs of it so far, and the one shutdown every way of quitting
 * ends in (`docs/process-model.md`, "Quitting").
 * - `running`: DevHub starts, and then everything is served.
 * - `stopping`: a quit has begun (`before-quit`). Nothing new is accepted at
 *   the doors from outside. The pages are still served, because the Editor
 *   pages' last changes are asked of them now.
 * - `stopped`: the pages are closed to main, and the runtimes are being let go
 *   of.
 *
 * It is a state because of what is in flight at a quit: ended at once, that
 * work would fail and report to a window that no longer exists, and
 * `shellWindow()` throwing there is Electron's "A JavaScript error occurred in
 * the main process".
 *
 * What the start tells it here: `docs/process-model.md`, "A quit while DevHub
 * starts". What is made between two steps is made in one turn of the event
 * loop, which no quit comes into.
 *
 * The shutdown's waiting is bounded: a quit that does not quit is worse than
 * any tidying it waits for.
 */

import { SYSTEM_CLOCK, type Clock } from "../../model/clock.js";
import { noteMainError, setMainErrorPhase } from "../diagnostics/mainErrors.js";
import { flushUnwrittenFiles } from "../storage/unwrittenFiles.js";

const SHUTDOWN_DEADLINE_MS = 3_000;

/**
 * The `stopped` steps tell what runs to end, which takes as long as it takes to
 * hand that over.
 */
const LET_GO_DEADLINE_MS = 1_000;

export type LifecyclePhase = "running" | "stopping" | "stopped";

let phase: LifecyclePhase = "running";

setMainErrorPhase(() => phase);

export function lifecyclePhase(): LifecyclePhase {
	return phase;
}

/**
 * Whether DevHub is on its way out.
 *
 * Asked by anything that reacts to something *ending*: every page, every
 * terminal and every host ends when DevHub quits, and none of those endings is
 * news.
 */
export function isQuitting(): boolean {
	return phase !== "running";
}

export function pagesClosed(): boolean {
	return phase === "stopped";
}

/**
 * From then on, work in flight that fails against a runtime fails *because* of
 * the quit, and is said as that.
 */
export function runtimesLetGo(): boolean {
	return pagesClosed();
}

/**
 * Says `ended`, what work in flight ended on, as the quit's. False before the
 * runtimes are let go of: a failure is its caller's to say then.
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

/** `name`: what it is called on the log. */
export interface ShutdownStep {
	readonly name: string;
	readonly run: () => void | Promise<void>;
}

/**
 * `stopping` steps run with the pages still served; `stopped` steps after they
 * are closed. Each is read when the one before it has ended.
 */
export interface ShutdownPlan {
	readonly stopping: Iterable<ShutdownStep>;
	readonly stopped: Iterable<ShutdownStep>;
}

/** What a quit does about one part of DevHub that runs. */
export interface RunningPart {
	/** What it is asked through from outside, closed before any part is stopped. */
	readonly doors?: readonly ShutdownStep[];
	/** In the order the parts were made. */
	readonly stopping?: readonly ShutdownStep[];
	/** The part made last first: it stands on those before it. */
	readonly stopped?: readonly ShutdownStep[];
}

const parts: RunningPart[] = [];

export function runs(part: RunningPart): void {
	parts.push(part);
}

let starting:
	| { readonly name: string; readonly over: Promise<unknown> }
	| undefined;

/**
 * One step of the start that waits: `run`, and what it answers.
 *
 * Once a quit has begun, this never settles (`docs/process-model.md`, "A quit
 * while DevHub starts").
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

export interface QuitApp {
	on(
		event: "before-quit",
		listener: (event: { preventDefault(): void }) => void,
	): unknown;
	exit(code: number): void;
}

/**
 * Answer every quit of DevHub's life. Called once, before Electron is ready
 * (`main.ts`): there is no moment at which a quit is anybody else's.
 *
 * It hangs off `before-quit` rather than `will-quit` because `will-quit` comes
 * after every window has agreed to close, and a page can hold that negotiation
 * open, which leaves the person with an app that will not quit.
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
		console.log("[devhub] quit: before-quit — shutting down");
		void shutdown(planOfWhatRuns(), {
			deadlineMs: SHUTDOWN_DEADLINE_MS,
		}).then(() => {
			// After every step, one that was not waited for to its end included: nothing
			// changes DevHub's own files from here on.
			flushUnwrittenFiles((_path, error) => {
				noteMainError("shutdown-step", error);
			});
			app.exit(0);
		});
	});
}

export interface ShutdownOptions {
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

let stopDeadline: (() => void) | undefined;

/**
 * Run the shutdown, once: a second call is the same shutdown, its promise.
 *
 * Never rejects: a failing step is reported, not thrown, so the steps after it
 * run and the exit still comes.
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
			if (time.up) continue;
			await Promise.race([ended, deadline]);
			if (!ours()) return;
			if (!time.up) continue;
			// It is left running, and the exit ends it.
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
 * For tests: back to `running`, with nothing made and no shutdown begun. One a
 * test left held moves nothing from here on: its deadline would fire in
 * whichever test file the shared worker is running by then, and leave it
 * `stopped`.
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
 * For tests: what a test file left of DevHub's lifecycle; `undefined` when it
 * is as a fresh process has it. A file that quits must reset
 * (`test/sharedProcess.ts` says why).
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
