/**
 * What `AppController` does once DevHub is quitting (`lifecycle.ts`,
 * `docs/process-model.md` "Quitting"). Its methods are called on an object
 * holding only what they read, as in `appControllerAccounts.test.ts`: the
 * whole controller needs Electron.
 *
 * DevHub crashed with "A JavaScript error occurred in the main process" when
 * it was quit while busy: a page's message, a failure's publication or the
 * model's moves reached `shellWindow()` after the window was destroyed. These
 * are the gates that make that a state, each asked directly here; the quit
 * test (`test/app/quit-fuzz.mjs`) quits the real app at many moments.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { TerminalFailure } from "../../ipc/terminal.js";
import { intentId, operationId } from "../../model/intents.js";
import { coordinatorFor, scratchModel } from "../../model/testWorkspaces.js";
import { portFailure } from "../terminal/ports.js";
import { refuse } from "../terminal/service.js";
import { TmuxTerminalRuntime } from "../terminal/tmux.js";
import { AppController } from "./appController.js";
import {
	pagesClosed,
	resetLifecycleForTests,
	runtimesLetGo,
	shutdown,
} from "./lifecycle.js";
import { FailureOnce } from "./terminalActivityLoop.js";

/** An `AppController` that has only `fields`. */
function controller(fields: object) {
	return Object.assign(Object.create(AppController.prototype), fields);
}

const quiet = { log: () => undefined, warn: () => undefined };

/**
 * DevHub held in `phase`: `stopping`; `stopped`, the runtimes being let go
 * of; or `late`, a shutdown past its deadline (pages closed, nothing let go
 * of). The function it answers ends the shutdown.
 */
async function holdIn(
	phase: "stopping" | "stopped" | "late",
): Promise<() => Promise<void>> {
	vi.spyOn(console, "log").mockImplementation(() => undefined);
	let release: () => void = () => undefined;
	const held = {
		name: "held",
		run: () =>
			new Promise<void>((resolve) => {
				release = resolve;
			}),
	};
	const done = shutdown(
		phase === "stopped"
			? { stopping: [], stopped: [held] }
			: { stopping: [held], stopped: [] },
		{ ...quiet, deadlineMs: phase === "late" ? 5 : 60_000 },
	);
	// The shutdown reaches the held step at once; past its deadline, after it.
	if (phase === "late") await done;
	return async () => {
		release();
		await done;
	};
}

afterEach(() => {
	resetLifecycleForTests();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("the phases the gates ask", () => {
	it("are what holdIn says they are", async () => {
		await holdIn("stopped");
		expect([pagesClosed(), runtimesLetGo()]).toEqual([true, true]);
		resetLifecycleForTests();
		await holdIn("late");
		expect([pagesClosed(), runtimesLetGo()]).toEqual([true, false]);
	});
});

describe("drawing on the pages", () => {
	it("needs the window while DevHub runs", () => {
		const app = controller({ webListeners: [] });
		expect(() => app.send("devhub:snapshot", {})).toThrow(
			/has not been created/,
		);
		expect(() => app.sendToDisplay("devhub:notice", {})).toThrow(
			/has not been created/,
		);
	});

	it("draws nothing, and asks no window, once the pages are closed", async () => {
		await holdIn("stopped");
		const listener = vi.fn();
		const app = controller({ webListeners: [listener] });
		app.send("devhub:snapshot", {});
		app.sendToDisplay("devhub:notice", {});
		expect(listener).not.toHaveBeenCalled();
	});

	// Seed 196: a GitHub round under way at the quit moved the board after
	// the window was gone, and the board's publication retitled the window.
	it("retitles and repaints no window once the pages are closed", async () => {
		const listener = vi.fn();
		const app = controller({ webListeners: [listener] });
		expect(() => app.refreshWindowTitle()).toThrow(/has not been created/);
		expect(() => app.publishTheme({})).toThrow(/has not been created/);
		await holdIn("stopped");
		app.refreshWindowTitle();
		app.publishTheme({});
		expect(listener).not.toHaveBeenCalled();
	});
});

describe("a failure published once the pages are closed", () => {
	const failure = {
		code: "machine_command_failed",
		summary: "A command on the machine failed.",
		detail: "terminal runtime failed",
	};

	it("is said on the log as the quit's while the runtimes are let go of", async () => {
		await holdIn("stopped");
		const said = vi.spyOn(console, "log");
		const errors = vi.spyOn(console, "error");
		controller({}).publishError(failure);
		expect(String(said.mock.calls.at(-1)?.[0])).toContain(
			"quit: after DevHub closed its pages, not drawn: machine_command_failed: terminal runtime failed",
		);
		expect(errors).not.toHaveBeenCalled();
	});

	it("is an error after a shutdown that ran past its deadline", async () => {
		await holdIn("late");
		const errors = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		controller({}).publishError(failure);
		expect(String(errors.mock.calls.at(-1)?.[0])).toContain(
			"a failure after DevHub closed its pages, not drawn: machine_command_failed",
		);
	});
});

describe("the model's moves once the pages are closed", () => {
	it("are not carried out, and a change to the state is said as not written", async () => {
		const coordinator = coordinatorFor(scratchModel());
		const workspaceId = coordinator.model.workspaces[0]!.id;
		const app = controller({ coordinator, cursor: 0, draining: false });
		app.cursor = coordinator.subscribeFrom(0).cursor;
		await holdIn("stopped");
		const perform = vi.fn();
		app.perform = perform;
		const warned = vi
			.spyOn(console, "warn")
			.mockImplementation(() => undefined);
		coordinator.dispatchUser({
			intentId: intentId("550e8400-e29b-41d4-a716-000000000001"),
			operationId: operationId("550e8400-e29b-41d4-a716-000000000002"),
			intent: { type: "set_workspace_managed", workspaceId, managed: true },
		});
		app.drain();
		expect(perform).not.toHaveBeenCalled();
		expect(warned.mock.calls.map((call) => String(call[0]))).toEqual([
			"[devhub] quit: the model moved after DevHub closed its pages; that change is not written to state.json",
		]);
		// Said once: the cursor moved past it.
		app.drain();
		expect(warned).toHaveBeenCalledTimes(1);
	});
});

describe("the effects under way at the quit", () => {
	it("are waited for until none is, including one an ending effect started", async () => {
		vi.useFakeTimers();
		const effectsInFlight = new Map<Promise<void>, string>();
		const app = controller({ effectsInFlight });
		const track = (kind: string, ms: number, then?: () => void) => {
			const effect = new Promise<void>((resolve) => {
				setTimeout(() => {
					then?.();
					resolve();
				}, ms);
			});
			effectsInFlight.set(effect, kind);
			void effect.then(() => effectsInFlight.delete(effect));
		};
		// The first, ending, moves the model: its save starts as it ends.
		track("open_terminal", 100, () => track("persist_state", 300));
		let ended = false;
		const waiting = app.effectsEnded(1_000).then(() => {
			ended = true;
		});
		await vi.advanceTimersByTimeAsync(150);
		expect(ended).toBe(false);
		await vi.advanceTimersByTimeAsync(300);
		await waiting;
		expect(ended).toBe(true);
		expect(effectsInFlight.size).toBe(0);
	});

	it("are named when they outlast the wait, and left running", async () => {
		vi.useFakeTimers();
		const warned = vi
			.spyOn(console, "warn")
			.mockImplementation(() => undefined);
		const effectsInFlight = new Map<Promise<void>, string>([
			[new Promise<void>(() => undefined), "launch_agent"],
		]);
		const waiting = controller({ effectsInFlight }).effectsEnded(1_000);
		await vi.advanceTimersByTimeAsync(1_000);
		await waiting;
		expect(String(warned.mock.calls[0]?.[0])).toBe(
			"[devhub] quit: launch_agent ×1 still under way after 1000 ms; left to end with the runtimes",
		);
	});
});

describe("the shutdown's plan", () => {
	it("stops the work, writes the state after the effects, then lets go of the runtimes", () => {
		const plan = controller({}).shutdownPlan();
		expect(plan.stopping.map((step: { name: string }) => step.name)).toEqual([
			"stop the work",
			"write the clean-quit flag",
			"write the Editor pages' changes",
			"write the token usage",
			"let the effects under way end",
			"write the state",
		]);
		expect(plan.stopped.map((step: { name: string }) => step.name)).toEqual([
			"detach the terminals",
			"stop following the conversations",
			"end the extension hosts",
		]);
	});

	it("writes the state through the same saves as the model's own", async () => {
		const request = vi.fn(async () => undefined);
		const plan = controller({ persistSaves: { request } }).shutdownPlan();
		const write = plan.stopping.find(
			(step: { name: string }) => step.name === "write the state",
		);
		await write.run();
		expect(request).toHaveBeenCalledTimes(1);
	});
});

describe("work in flight that fails as DevHub goes", () => {
	const failed = () =>
		new TerminalFailure("surface_unavailable", {
			cause: portFailure("failed"),
		});

	it("is a terminal request's error while DevHub runs or stops", async () => {
		const errors = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		refuse(failed());
		await holdIn("stopping");
		refuse(failed());
		expect(errors).toHaveBeenCalledTimes(2);
	});

	it("is said as the quit's once the runtimes are let go of", async () => {
		await holdIn("stopped");
		const said = vi.spyOn(console, "log");
		const errors = vi.spyOn(console, "error");
		expect(refuse(failed())).toMatchObject({ ok: false });
		expect(String(said.mock.calls.at(-1)?.[0])).toContain(
			"quit: a terminal request ended on: surface_unavailable",
		);
		expect(errors).not.toHaveBeenCalled();
	});

	// Seed 412: a create in flight as the process host was let go of failed,
	// and so did the look after it, which said so as an error.
	it("is the quit's in the look after a failed create, once the runtimes are let go of", async () => {
		const look = () =>
			Object.assign(Object.create(TmuxTerminalRuntime.prototype), {
				host: { where: "" },
				timeoutMs: 1_000,
				listSessions: () =>
					Promise.reject(
						new Error("tmux could not be started: DevHub is quitting"),
					),
			}).sessionThere("devhub", "ws-1", undefined);
		const errors = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		expect(await look()).toBeUndefined();
		await holdIn("late");
		await look();
		expect(errors).toHaveBeenCalledTimes(2);
		resetLifecycleForTests();
		await holdIn("stopped");
		const said = vi.spyOn(console, "log");
		await look();
		expect(errors).toHaveBeenCalledTimes(2);
		expect(String(said.mock.calls.at(-1)?.[0])).toContain(
			"[devhub] quit: after a failed create, DevHub could not read whether ws-1 is there: ",
		);
	});

	it("is the machine's failure in a terminal activity round, unless the runtimes are let go of", async () => {
		const round = () =>
			controller({
				terminalsWiring: {
					runtimes: {
						for: () => Promise.reject(portFailure("failed")),
					},
				},
				terminalActivityFailures: new FailureOnce(),
			}).observeTerminalsOn("local");
		const errors = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		await holdIn("late");
		await round();
		expect(String(errors.mock.calls.at(-1)?.[0])).toContain(
			"terminal activity on local:",
		);
		resetLifecycleForTests();
		await holdIn("stopped");
		const said = vi.spyOn(console, "log");
		errors.mockClear();
		await round();
		expect(errors).not.toHaveBeenCalled();
		expect(String(said.mock.calls.at(-1)?.[0])).toContain(
			"quit: a terminal activity round on local ended on:",
		);
	});
});
