/**
 * What `AppController` does once DevHub is quitting (`lifecycle.ts`,
 * `docs/process-model.md` "Quitting"). Its methods are called on an object
 * holding only what they read: the
 * whole controller needs Electron.
 *
 * DevHub crashed with "A JavaScript error occurred in the main process" when
 * it was quit while busy: a page's message, a failure's publication or the
 * model's moves reached `shellWindow()` after the window was destroyed. These
 * are the gates that make that a state, each asked directly here; the quit
 * test (`test/app/quit-fuzz.mjs`) quits the real app at many moments.
 */

import { anAct } from "../questions/questions.testKit.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppOutcomeWire } from "../../ipc/appShell.js";
import { TerminalFailure } from "../../ipc/terminal.js";
import {
	coordinatorFor,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { portFailure } from "../terminal/ports.js";
import { terminalRefused } from "../terminal/service.js";
import { TmuxTerminalRuntime } from "../terminal/tmux.js";
import { AppController } from "./appController.js";
import { WindowTitle } from "./windowTitle.js";
import { CloseQuestions, type CloseQuestionsPorts } from "./closeQuestions.js";
import { LateServices } from "./lateServices.js";
import {
	pagesClosed,
	resetLifecycleForTests,
	runtimesLetGo,
	shutdown,
} from "./lifecycle.js";
import { quietNotices } from "./notices.testKit.js";
import { Operations } from "./operations.js";
import type { SecretsWiring } from "./secretsWiring.js";

/** An `AppController` that has only `fields`, and is still starting. */
function controller(fields: object) {
	return Object.assign(
		Object.create(AppController.prototype),
		{ services: new LateServices() },
		fields,
	);
}

const quiet = { log: () => undefined, warn: () => undefined };

/**
 * DevHub held in `phase`: `stopping`; or `stopped`, the runtimes being let go
 * of. The function it answers ends the shutdown.
 */
function holdIn(phase: "stopping" | "stopped"): () => Promise<void> {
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
		{ ...quiet, deadlineMs: 60_000 },
	);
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
		holdIn("stopped");
		expect([pagesClosed(), runtimesLetGo()]).toEqual([true, true]);
		resetLifecycleForTests();
		holdIn("stopping");
		expect([pagesClosed(), runtimesLetGo()]).toEqual([false, false]);
	});
});

describe("drawing on the pages", () => {
	// Seed 196: a GitHub round under way at the quit moved the board after
	// the window was gone, and the board's publication retitled the window.
	it("retitles no window once the pages are closed", async () => {
		const title = new WindowTitle({
			snapshot: () => coordinatorFor(scratchModel()).snapshot(),
			board: () => undefined,
			repositories: () => ({ workspaces: [] }),
		});
		expect(() => title.refresh()).toThrow(/has not been created/);
		holdIn("stopped");
		expect(() => title.refresh()).not.toThrow();
	});
});

describe("a failure published once the pages are closed", () => {
	const failure = {
		key: "machine_command_failed",
		summary: "A command on the machine failed.",
		detail: "terminal runtime failed",
	};

	it("is said on the log as the quit's while the runtimes are let go of", async () => {
		holdIn("stopped");
		const said = vi.spyOn(console, "log");
		const errors = vi.spyOn(console, "error");
		const notices = quietNotices();
		notices.report(failure);
		// The journal says what the board holds, as an ERROR of DevHub's.
		expect(notices.board.history()).toEqual([]);
		expect(String(said.mock.calls.at(-1)?.[0])).toContain(
			"quit: after DevHub closed its pages, not drawn: machine_command_failed: terminal runtime failed",
		);
		expect(errors).not.toHaveBeenCalled();
	});
});

describe("the model's moves once the pages are closed", () => {
	it("are not carried out, and a change to the state is said as not written", async () => {
		const coordinator = coordinatorFor(scratchModel());
		const workspaceId = coordinator.model.workspaces[0]!.id;
		const perform = vi.fn();
		const operations = new Operations({
			coordinator,
			notices: quietNotices(),
			secrets: {} as SecretsWiring,
			waitsForTrust: () => false,
			moved: () => undefined,
			perform,
		});
		coordinator.take();
		holdIn("stopped");
		const warned = vi
			.spyOn(console, "warn")
			.mockImplementation(() => undefined);
		operations.apply({
			type: "set_workspace_managed",
			workspaceId,
			managed: true,
		});
		expect(perform).not.toHaveBeenCalled();
		expect(warned.mock.calls.map((call) => String(call[0]))).toEqual([
			"[devhub] quit: the model moved after DevHub closed its pages; that change is not written to state.json",
		]);
		// Said once: the event was taken.
		operations.apply({
			type: "set_workspace_managed",
			workspaceId,
			managed: true,
		});
		expect(warned).toHaveBeenCalledTimes(1);
	});
});

// A close whose inspection was under way at the quit answers with its
// question after the pages are closed.
describe("a close's question that comes once the pages are closed", () => {
	it("is said and not asked, where it asks the window while DevHub runs", async () => {
		const outcome = {
			kind: "confirmation_required",
			confirmationId: "550e8400-e29b-41d4-a716-4466554400c0",
			purpose: {
				kind: "agent_close",
				agentId: "550e8400-e29b-41d4-a716-4466554400a0",
			},
		} as unknown as AppOutcomeWire;
		const questions = new CloseQuestions({} as CloseQuestionsPorts);
		expect(() => questions.raise(outcome, anAct())).toThrow(
			/has not been created/,
		);
		holdIn("stopped");
		const said = vi.spyOn(console, "log");
		expect(questions.raise(outcome, anAct())).toBe(outcome);
		expect(String(said.mock.calls.at(-1)?.[0])).toBe(
			"[devhub] quit: a question (agent_close) after DevHub closed its pages: not asked",
		);
	});
});

describe("the shutdown's plan", () => {
	it("stops the work, writes the state after the effects, then lets go of the runtimes", () => {
		const plan = controller({}).shutdownPlan();
		expect(plan.stopping.map((step: { name: string }) => step.name)).toEqual([
			"作業の停止",
			"正常終了フラグの書き込み",
			"エディタのページの変更の書き込み",
			"設定ウインドウの変更の書き込み",
			"トークン使用量の書き込み",
			"実行中の処理の完了待ち",
			"状態の書き込み",
		]);
		expect(plan.stopped.map((step: { name: string }) => step.name)).toEqual([
			"ターミナルの切り離し",
			"会話の追跡の停止",
			"拡張機能ホストの終了",
			"ホストでの処理の終了",
			"SSH エージェントの終了",
		]);
	});

	it("writes the state through the same saves as the model's own", async () => {
		const saveModel = vi.fn(async () => undefined);
		const plan = controller({ saved: { saveModel } }).shutdownPlan();
		const write = plan.stopping.find(
			(step: { name: string }) => step.name === "状態の書き込み",
		);
		await write.run();
		expect(saveModel).toHaveBeenCalledTimes(1);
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
		terminalRefused(failed());
		holdIn("stopping");
		terminalRefused(failed());
		expect(errors).toHaveBeenCalledTimes(2);
	});

	it("is said as the quit's once the runtimes are let go of", async () => {
		holdIn("stopped");
		const said = vi.spyOn(console, "log");
		const errors = vi.spyOn(console, "error");
		expect(terminalRefused(failed())).toMatchObject({ ok: false });
		expect(String(said.mock.calls.at(-1)?.[0])).toContain(
			"quit: a terminal request ended on: surface_unavailable",
		);
		expect(errors).not.toHaveBeenCalled();
	});

	// Seed 412: a start in flight as the process host was let go of failed,
	// and so did the look after it, which said so as an error.
	it("is the quit's in the look after a failed start, once the runtimes are let go of", async () => {
		const look = () =>
			Object.assign(Object.create(TmuxTerminalRuntime.prototype), {
				host: { names: {} },
			}).ptyTaken(
				{
					again: () => ({
						run: () =>
							Promise.reject(
								new Error("tmux could not be started: DevHub is quitting"),
							),
					}),
				},
				"rterm0001",
			);
		const errors = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		expect(await look()).toBeUndefined();
		holdIn("stopping");
		await look();
		expect(errors).toHaveBeenCalledTimes(2);
		resetLifecycleForTests();
		holdIn("stopped");
		const said = vi.spyOn(console, "log");
		await look();
		expect(errors).toHaveBeenCalledTimes(2);
		expect(String(said.mock.calls.at(-1)?.[0])).toContain(
			"[devhub] quit: after a failed start, DevHub could not read whether PTY rterm0001 is there: ",
		);
	});
});
