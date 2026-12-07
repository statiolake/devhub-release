/**
 * The one shutdown every quit ends in (`lifecycle.ts`).
 *
 * Quitting DevHub while it was busy showed Electron's "A JavaScript error
 * occurred in the main process": the shutdown was over in milliseconds, the
 * exit came at once, and the work still in flight then reported to a window
 * that was gone. These are the shutdown's own rules; `test/app/quit-fuzz.mjs`
 * quits the real app at many moments.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
	isQuitting,
	lifecycleLeftForTests,
	lifecyclePhase,
	pagesClosed,
	resetLifecycleForTests,
	runtimesLetGo,
	shutdown,
	type ShutdownOptions,
} from "./lifecycle.js";

afterEach(() => {
	resetLifecycleForTests();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

function quiet(): ShutdownOptions & {
	readonly logged: string[];
	readonly warned: string[];
	readonly failed: [string, unknown][];
} {
	const logged: string[] = [];
	const warned: string[] = [];
	const failed: [string, unknown][] = [];
	vi.spyOn(console, "log").mockImplementation(() => undefined);
	return {
		deadlineMs: 1_000,
		logged,
		warned,
		failed,
		log: (line) => logged.push(line),
		warn: (line) => warned.push(line),
		fail: (step, error) => failed.push([step, error]),
	};
}

describe("DevHub's phases", () => {
	it("runs until a quit, stops with the pages served, then closes them", async () => {
		const options = quiet();
		expect(lifecyclePhase()).toBe("running");
		expect(isQuitting()).toBe(false);
		const during: Record<string, [boolean, boolean, boolean]> = {};
		await shutdown(
			{
				stopping: [
					{
						name: "write the state",
						run: () => {
							during["stopping"] = [
								isQuitting(),
								pagesClosed(),
								runtimesLetGo(),
							];
						},
					},
				],
				stopped: [
					{
						name: "let go of the runtimes",
						run: () => {
							during["stopped"] = [
								isQuitting(),
								pagesClosed(),
								runtimesLetGo(),
							];
						},
					},
				],
			},
			options,
		);
		expect(during).toEqual({
			stopping: [true, false, false],
			stopped: [true, true, true],
		});
		expect(lifecyclePhase()).toBe("stopped");
	});
});

describe("the shutdown", () => {
	it("runs its steps once, in order, each awaited", async () => {
		const options = quiet();
		const ran: string[] = [];
		const step = (name: string, ms: number) => ({
			name,
			run: () =>
				new Promise<void>((resolve) => {
					setTimeout(() => {
						ran.push(name);
						resolve();
					}, ms);
				}),
		});
		await shutdown(
			{ stopping: [step("a", 5), step("b", 1)], stopped: [step("c", 1)] },
			options,
		);
		expect(ran).toEqual(["a", "b", "c"]);
	});

	it("is joined, not started again, by a second quit while it runs", async () => {
		const options = quiet();
		let runs = 0;
		let release: () => void = () => undefined;
		const plan = {
			stopping: [
				{
					name: "write the state",
					run: () =>
						new Promise<void>((resolve) => {
							runs += 1;
							release = resolve;
						}),
				},
			],
			stopped: [],
		};
		const first = shutdown(plan, options);
		expect(isQuitting()).toBe(true);
		const second = shutdown(plan, options);
		expect(second).toBe(first);
		release();
		await Promise.all([first, second]);
		expect(runs).toBe(1);
	});

	it("reports a step that fails, and still runs the steps after it", async () => {
		const options = quiet();
		const ran: string[] = [];
		const failure = new Error("the state file could not be written");
		await shutdown(
			{
				stopping: [
					{
						name: "write the state",
						run: () => {
							throw failure;
						},
					},
					{ name: "write the token usage", run: () => void ran.push("usage") },
				],
				stopped: [
					{
						name: "detach the terminals",
						run: () => Promise.reject(new Error("tmux went")),
					},
					{ name: "end the hosts", run: () => void ran.push("hosts") },
				],
			},
			options,
		);
		expect(ran).toEqual(["usage", "hosts"]);
		expect(options.failed.map(([step]) => step)).toEqual([
			"write the state",
			"detach the terminals",
		]);
		expect(options.failed[0]?.[1]).toBe(failure);
	});

	it("leaves at its deadline, naming the step still running, with the pages closed", async () => {
		vi.useFakeTimers();
		const options = quiet();
		const done = shutdown(
			{
				stopping: [
					{
						name: "write the Editor pages' changes",
						run: () => new Promise<void>(() => undefined),
					},
				],
				stopped: [],
			},
			{ ...options, deadlineMs: 3_000 },
		);
		await vi.advanceTimersByTimeAsync(3_000);
		await done;
		expect(options.warned).toEqual([
			`[devhub] quit: the shutdown did not finish within 3000 ms; still running: "write the Editor pages' changes" (DevHub leaves anyway)`,
		]);
		expect(pagesClosed()).toBe(true);
		// Nothing was let go of: a failure now is not the quit's.
		expect(runtimesLetGo()).toBe(false);
	});
});

describe("a test's reset", () => {
	// A held shutdown's real 60 s deadline fired a minute after its test had
	// reset, in whichever file the shared worker ran by then, and left that
	// file's DevHub `stopped`.
	it("leaves nothing of a held shutdown that can move DevHub afterwards", async () => {
		vi.useFakeTimers();
		const options = quiet();
		let release: () => void = () => undefined;
		void shutdown(
			{
				stopping: [
					{
						name: "held",
						run: () =>
							new Promise<void>((resolve) => {
								release = resolve;
							}),
					},
				],
				stopped: [],
			},
			{ ...options, deadlineMs: 60_000 },
		);
		expect(lifecycleLeftForTests()).toBe("phase stopping, a shutdown begun");
		resetLifecycleForTests();
		expect(lifecycleLeftForTests()).toBeUndefined();
		// Its deadline passes, and its step ends: neither moves DevHub.
		await vi.advanceTimersByTimeAsync(60_000);
		release();
		await vi.advanceTimersByTimeAsync(0);
		expect(lifecyclePhase()).toBe("running");
		expect(runtimesLetGo()).toBe(false);
		expect(options.warned).toEqual([]);
		expect(vi.getTimerCount()).toBe(0);
	});
});
