import { hushed } from "../../model/console.testKit.js";
import { loopTurn } from "../../model/waiting.testKit.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	answerQuits,
	isQuitting,
	lifecycleLeftForTests,
	lifecyclePhase,
	pagesClosed,
	quitSignal,
	resetLifecycleForTests,
	runs,
	runtimesLetGo,
	shutdown,
	startStep,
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
	hushed("log");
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
						name: "状態の書き込み",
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
		const gate = Promise.withResolvers<void>();
		const plan = {
			stopping: [
				{
					name: "状態の書き込み",
					run: () => {
						runs += 1;
						return gate.promise;
					},
				},
			],
			stopped: [],
		};
		const first = shutdown(plan, options);
		expect(isQuitting()).toBe(true);
		const second = shutdown(plan, options);
		expect(second).toBe(first);
		gate.resolve();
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
						name: "状態の書き込み",
						run: () => {
							throw failure;
						},
					},
					{
						name: "トークン使用量の書き込み",
						run: () => void ran.push("usage"),
					},
				],
				stopped: [
					{
						name: "ターミナルの切り離し",
						run: () => Promise.reject(new Error("tmux went")),
					},
					{ name: "end the hosts", run: () => void ran.push("hosts") },
				],
			},
			options,
		);
		expect(ran).toEqual(["usage", "hosts"]);
		expect(options.failed.map(([step]) => step)).toEqual([
			"状態の書き込み",
			"ターミナルの切り離し",
		]);
		expect(options.failed[0]?.[1]).toBe(failure);
	});

	const held = (name: string) => ({
		name,
		run: () => new Promise<void>(() => undefined),
	});
	const lateLine = (step: string, ms: number) =>
		`[devhub] quit: the shutdown did not finish within ${String(ms)} ms; still running: "${step}" (the rest is begun without waiting, and DevHub leaves)`;

	it("goes on at its deadline, naming the step still running: every step is reached, and the runtimes let go of are waited for", async () => {
		vi.useFakeTimers();
		const options = quiet();
		const ran: string[] = [];
		let over = false;
		const done = shutdown(
			{
				stopping: [
					held("エディタのページの変更の書き込み"),
					{ name: "状態の書き込み", run: () => void ran.push("state") },
				],
				stopped: [
					{
						name: "ホストでの処理の終了",
						run: async () => {
							ran.push(`hosts, ${lifecyclePhase()}`);
							await new Promise((resolve) => setTimeout(resolve, 20));
							ran.push("their ends handed over");
						},
					},
					{
						name: "let go of the process host",
						run: () => void ran.push("process host"),
					},
				],
			},
			{ ...options, deadlineMs: 3_000 },
		).then(() => {
			over = true;
		});
		await vi.advanceTimersByTimeAsync(2_999);
		expect(ran).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(ran).toEqual(["state", "hosts, stopped"]);
		expect(over).toBe(false);
		await vi.advanceTimersByTimeAsync(20);
		await done;
		expect(ran.slice(2)).toEqual(["their ends handed over", "process host"]);
		expect(options.warned).toEqual([
			lateLine("エディタのページの変更の書き込み", 3_000),
		]);
		expect([pagesClosed(), runtimesLetGo()]).toEqual([true, true]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("gives the letting go a deadline of its own, and reaches its last step past it", async () => {
		vi.useFakeTimers();
		const options = quiet();
		const last = vi.fn();
		const done = shutdown(
			{
				stopping: [],
				stopped: [
					held("ホストでの処理の終了"),
					{ name: "let go of the process host", run: last },
				],
			},
			{ ...options, deadlineMs: 3_000 },
		);
		await vi.advanceTimersByTimeAsync(1_000);
		await done;
		expect(last).toHaveBeenCalledTimes(1);
		expect(options.warned).toEqual([lateLine("ホストでの処理の終了", 1_000)]);
	});
});

/** DevHub's `app`, as a quit is asked of it. */
function quittable() {
	const said: string[] = [];
	const failed: string[] = [];
	vi.spyOn(console, "log").mockImplementation((line) => {
		said.push(String(line));
	});
	vi.spyOn(console, "warn").mockImplementation((line) => {
		said.push(String(line));
	});
	vi.spyOn(console, "error").mockImplementation((line) => {
		failed.push(String(line));
	});
	let answer: (event: { preventDefault(): void }) => void = () => {
		throw new Error("nobody answers a quit");
	};
	const { promise: exit, resolve: exited } = Promise.withResolvers<number>();
	answerQuits({
		on: (_event, listener) => {
			answer = listener;
		},
		exit: exited,
	});
	return {
		said,
		failed,
		exit,
		/** Ask to quit; whether Electron's own quit was refused. */
		quit: (): boolean => {
			let refused = false;
			answer({
				preventDefault: () => {
					refused = true;
				},
			});
			return refused;
		},
	};
}

describe("a quit while DevHub starts", () => {
	it("is answered before anything is made", async () => {
		const app = quittable();
		expect(app.quit()).toBe(true);
		expect(await app.exit).toBe(0);
		expect(app.failed).toEqual([]);
		// What the start would have done first.
		const first = vi.fn();
		void startStep("read the settings", first);
		await loopTurn();
		expect(first).not.toHaveBeenCalled();
	});

	it("ends the start with the step under way, and stops what has been made in the shutdown's order", async () => {
		const app = quittable();
		const ran: string[] = [];
		const step = (name: string) => ({
			name,
			run: () => void ran.push(name),
		});
		runs({ stopped: [step("process host")] });
		runs({ doors: [step("socket's door")] });
		const controller = Promise.withResolvers<string>();
		const after = vi.fn();
		void startStep("make the controller", async () => {
			await controller.promise;
			ran.push("the controller is made");
			runs({
				stopping: [step("write the state")],
				stopped: [step("let go of the runtimes")],
			});
		}).then(after);
		app.quit();
		await loopTurn();
		expect(ran).toEqual([]);
		controller.resolve("made");
		expect(await app.exit).toBe(0);
		expect(ran).toEqual([
			"the controller is made",
			"socket's door",
			"write the state",
			"let go of the runtimes",
			"process host",
		]);
		expect(after).not.toHaveBeenCalled();
		expect(app.said).toContain(
			`[devhub] quit: DevHub was still starting; the start ends with "make the controller"`,
		);
	});

	it("ends what the step was waiting for", async () => {
		const app = quittable();
		const shell = vi.fn();
		void startStep(
			"wait for the login shell's environment",
			() =>
				new Promise<void>((resolve) => {
					quitSignal().addEventListener("abort", () => {
						shell("ended");
						resolve();
					});
				}),
		);
		app.quit();
		expect(shell).toHaveBeenCalledWith("ended");
		expect(await app.exit).toBe(0);
		expect(app.said.join("\n")).not.toContain("did not finish within");
	});

	it("reports what the step under way failed with, and the start does not", async () => {
		const app = quittable();
		const ran: string[] = [];
		runs({ doors: [{ name: "door", run: () => void ran.push("door") }] });
		let fail: (error: Error) => void = () => undefined;
		const start = vi.fn();
		void startStep(
			"read the state",
			() =>
				new Promise<void>((_resolve, reject) => {
					fail = reject;
				}),
		).then(start, start);
		app.quit();
		fail(new Error("state.json は使えません"));
		expect(await app.exit).toBe(0);
		expect(app.failed.join("\n")).toContain("state.json は使えません");
		expect(ran).toEqual(["door"]);
		expect(start).not.toHaveBeenCalled();
	});

	it("leaves at its deadline when the step under way does not end, and a second quit joins it", async () => {
		vi.useFakeTimers();
		const app = quittable();
		void startStep("read the state", () => new Promise(() => undefined));
		expect(app.quit()).toBe(true);
		expect(app.quit()).toBe(true);
		await vi.advanceTimersByTimeAsync(3_000);
		expect(await app.exit).toBe(0);
		expect(app.said).toContain(
			"[devhub] quit: asked again while shutting down; the shutdown under way goes on",
		);
		expect(app.said.join("\n")).toContain(
			`still running: "the start's step under way ("read the state")"`,
		);
	});

	it("is no part of a start that nobody quits: its steps answer, or fail", async () => {
		expect(await startStep("one", () => 1)).toBe(1);
		expect(await startStep("two", () => Promise.resolve("2"))).toBe("2");
		await expect(
			startStep("three", () => {
				throw new Error("the socket is taken");
			}),
		).rejects.toThrow("the socket is taken");
		expect(lifecycleLeftForTests()).toBeUndefined();
	});
});

describe("a test's reset", () => {
	it("forgets what was made, and names it until then", () => {
		runs({});
		void startStep("held", () => new Promise(() => undefined));
		expect(lifecycleLeftForTests()).toBe(
			'the start at "held", 1 parts running',
		);
		resetLifecycleForTests();
		expect(lifecycleLeftForTests()).toBeUndefined();
	});

	it("leaves nothing of a held shutdown that can move DevHub afterwards", async () => {
		vi.useFakeTimers();
		const options = quiet();
		const gate = Promise.withResolvers<void>();
		void shutdown(
			{
				stopping: [{ name: "held", run: () => gate.promise }],
				stopped: [],
			},
			{ ...options, deadlineMs: 60_000 },
		);
		expect(lifecycleLeftForTests()).toBe("phase stopping, a shutdown begun");
		resetLifecycleForTests();
		expect(lifecycleLeftForTests()).toBeUndefined();
		await vi.advanceTimersByTimeAsync(60_000);
		gate.resolve();
		await vi.advanceTimersByTimeAsync(0);
		expect(lifecyclePhase()).toBe("running");
		expect(runtimesLetGo()).toBe(false);
		expect(options.warned).toEqual([]);
		expect(vi.getTimerCount()).toBe(0);
	});
});
