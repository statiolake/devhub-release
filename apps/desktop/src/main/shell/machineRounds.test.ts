/**
 * The rounds over Agents and terminals (`machineRounds.ts`): which machines
 * have one, and what a round over terminals that failed says while DevHub
 * runs and while it quits.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { UserIntent } from "../../model/intents.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import { portFailure } from "../terminal/ports.js";
import type { AgentWiring } from "./agentWiring.js";
import { resetLifecycleForTests, shutdown } from "./lifecycle.js";
import { MachineRounds } from "./machineRounds.js";
import { PollCadence } from "./pollCadence.js";
import type { TerminalWiring } from "./terminalWiring.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { machineOfHost } from "../../model/machineId.js";

afterEach(() => {
	resetLifecycleForTests();
	vi.restoreAllMocks();
});

/** Rounds over a model whose one Workspace is Scratch, on a machine whose tmux does not answer. */
function world() {
	const asked = vi.fn(() => Promise.reject(portFailure("failed")));
	const dispatched: UserIntent[] = [];
	const applied: UserIntent[] = [];
	const rounds = new MachineRounds({
		model: () => model,
		pace: new PollCadence(),
		idleSeconds: () => 5,
		dispatch: async (intent) => dispatched.push(intent),
		apply: (intent) => applied.push(intent),
	});
	const model = scratchModel();
	const start = () => {
		rounds.start(
			fakeOf<TerminalWiring>("TerminalWiring", { runtimes: { for: asked } }),
			{} as AgentWiring,
		);
	};
	return { rounds, start, asked, dispatched, applied };
}

/** The round begun by `start` has run to its end. */
const ended = () => new Promise((resolve) => setImmediate(resolve));

describe("the rounds", () => {
	it("begin with `start`, over the terminals of a machine with a Workspace and the Agents of one with an Agent", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const { rounds, start, asked, dispatched, applied } = world();
		rounds.follow();
		await ended();
		expect(asked).not.toHaveBeenCalled();
		start();
		await ended();
		rounds.stop();
		expect(asked).toHaveBeenCalledTimes(1);
		// No Agent is on it; and a machine that did not answer changes no row.
		expect(dispatched).toEqual([]);
		expect(applied).toEqual([]);
	});

	it("one over a machine's Agents is about that machine", async () => {
		const { rounds, dispatched } = world();
		await rounds.reconcile(machineOfHost("example.com"));
		expect(dispatched).toEqual([
			{ type: "reconcile_agents", machine: machineOfHost("example.com") },
		]);
	});
});

describe("a round over terminals a stream is heard from", () => {
	it("lists them once more after the stream has gone quiet, and then no more", async () => {
		vi.useFakeTimers();
		try {
			const ptyList = vi.fn(() => Promise.resolve([]));
			let heard = 1;
			const model = scratchModel();
			const rounds = new MachineRounds({
				model: () => model,
				pace: new PollCadence(),
				idleSeconds: () => 5,
				dispatch: async () => undefined,
				apply: () => undefined,
			});
			rounds.start(
				fakeOf<TerminalWiring>("TerminalWiring", {
					runtimes: {
						for: () => Promise.resolve({ adapterAvailable: true, ptyList }),
					},
					machines: { heard: () => heard, listed: () => undefined },
				}),
				{} as AgentWiring,
			);
			await vi.advanceTimersByTimeAsync(20_000);
			expect(ptyList).toHaveBeenCalledTimes(2);
			heard = 2;
			await vi.advanceTimersByTimeAsync(20_000);
			expect(ptyList).toHaveBeenCalledTimes(4);
			rounds.stop();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("a round over terminals that failed", () => {
	it("is the machine's failure", async () => {
		const errors = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		const { rounds, start } = world();
		start();
		await ended();
		rounds.stop();
		expect(String(errors.mock.calls.at(-1)?.[0])).toContain(
			"terminal activity on local:",
		);
	});

	it("is said and not counted against it once the quit lets go of the runtimes", async () => {
		const said = vi.spyOn(console, "log").mockImplementation(() => undefined);
		const errors = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		let release: () => void = () => undefined;
		const done = shutdown(
			{
				stopping: [],
				stopped: [
					{
						name: "held",
						run: () =>
							new Promise<void>((resolve) => {
								release = resolve;
							}),
					},
				],
			},
			{ log: () => undefined, warn: () => undefined, deadlineMs: 60_000 },
		);
		const { rounds, start } = world();
		start();
		await ended();
		rounds.stop();
		expect(errors).not.toHaveBeenCalled();
		expect(String(said.mock.calls.at(-1)?.[0])).toContain(
			"quit: a terminal activity round on local ended on:",
		);
		release();
		await done;
	});
});
