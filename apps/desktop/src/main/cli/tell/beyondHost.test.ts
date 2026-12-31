import { rowPicked } from "../../../ipc/quickPick.js";
import { idsIn } from "../../orchestrator/taskStore.testKit.js";
import { THIS_MACHINE, machineOfHost } from "../../../model/machineId.js";
import {
	anAgentId,
	aTaskId,
	aWorkspaceId,
	aTaskNumber,
	aTroubleNumber,
	anEscalationNumber,
} from "../../../model/ids.testKit.js";
import { workspaceRoot } from "../../../model/location.js";
import { describe, expect, it } from "vitest";

import {
	cardOf,
	VERB_CARDS,
	type CardedVerb,
} from "../../../model/verbCards.js";
import { agentAs } from "../../../model/agents.testKit.js";
import { observeAll } from "../../orchestrator/orchestratorWorld.testKit.js";
import { questionsFor } from "../../questions/questions.testKit.js";
import { type BeyondHost, HostConsents } from "./beyondHost.js";
import { tellCaller } from "./caller.js";
import {
	agent,
	BRIEF,
	coordinator,
	ORCHESTRATOR,
	setup,
	viaSocket,
	workspace,
} from "./service.testKit.js";
import { CALLED_LINES, commandOf } from "./whoMayRun.testKit.js";
import { taskRef } from "../../../model/plan.js";
import { troubleOpen } from "../../../model/troubles.js";

const HERE = anAgentId("aaaa1111-0000-4000-8000-000000000000");
const THERE = anAgentId("dddd4444-0000-4000-8000-000000000000");
const THERE_TOO = anAgentId("eeee5555-0000-4000-8000-000000000000");

/** Beside this machine's Workspaces, one with two Agents on the host `box`. */
function withHost() {
	const made = setup();
	made.ports.spaces = [
		...made.ports.spaces,
		workspace({
			id: aWorkspaceId("f0000000-0000-4000-8000-0000000000b0"),
			name: "far",
			root: workspaceRoot("/srv/far"),
			machine: machineOfHost("box"),
			selected: false,
			agents: [
				agent({
					id: THERE,
					name: "far-one",
					workspaceId: aWorkspaceId("f0000000-0000-4000-8000-0000000000b0"),
				}),
				agent({
					id: THERE_TOO,
					name: "far-two",
					workspaceId: aWorkspaceId("f0000000-0000-4000-8000-0000000000b0"),
				}),
			],
		}),
	];
	return made;
}

const AGENT = tellCaller({
	origin: `ssh:box\tf0000000-0000-4000-8000-0000000000b0\t${THERE}`,
	machine: machineOfHost("box"),
});
const TERMINAL = tellCaller({
	origin: machineOfHost("box\tf0000000-0000-4000-8000-0000000000b0\tnone"),
	machine: machineOfHost("box"),
});
const PROGRAM = tellCaller({
	origin: undefined,
	machine: machineOfHost("box"),
});

/** Before `%1`, waiting on somebody outside. */
function waitingGate(ports: ReturnType<typeof setup>["ports"]) {
	return ports.service.gates.newGate({
		conditions: [{ kind: "external", what: "the release" }],
		by: { kind: "party", name: "upstream maintainer" },
		expect: { kind: "within", ms: 5 * 3_600_000 },
		before: [taskRef(idsIn(ports.store).task(1))],
	});
}

async function asked(
	words: readonly string[],
	caller: typeof AGENT,
): Promise<readonly BeyondHost[]> {
	const { ports, service } = withHost();
	ports.beyondHostWord = "no";
	const before = ports.calls.length;
	await viaSocket(service, words, caller).catch(() => undefined);
	if (ports.beyondHostAsked.length > 0)
		expect(ports.calls.slice(before)).toEqual([]);
	return ports.beyondHostAsked;
}

describe("what an ssh host asks past itself", () => {
	it.each([
		["stops an Agent here", ["agent", "stop", HERE], "agent stop"],
		["restarts one", ["agent", "restart", HERE], "agent restart"],
		["interrupts one", ["agent", "interrupt", HERE], "agent interrupt"],
		["reads one's conversation", ["agent", "read", HERE], "agent read"],
		[
			"makes a worktree here",
			[
				"workspace",
				"open",
				"f0000000-0000-4000-8000-000000000001",
				"--worktree",
				"fix",
			],
			"workspace open",
		],
		[
			"takes a question back",
			["escalation", "withdraw", "1"],
			"escalation withdraw",
		],
		["presses a command of the window", ["run", "app.quit"], "run"],
		[
			"starts an Agent here",
			[
				"agent",
				"new",
				"--workspace",
				"f0000000-0000-4000-8000-000000000001",
				"--name",
				"x",
			],
			"agent new",
		],
	])("%s: the person is asked", async (_what, words, spelled) => {
		for (const caller of [AGENT, TERMINAL, PROGRAM]) {
			const [one, ...more] = await asked(words, caller);
			expect(more).toEqual([]);
			expect(one).toMatchObject({ machine: "ssh:box", command: spelled });
		}
	});

	it("a gate made there only says something, and goes on", async () => {
		const gate = (until: string) => [
			...["task", "gate", "new", "--before", "%1"],
			...["--until", until, "--expect", "2h"],
		];
		expect(await asked(gate("external:the release"), TERMINAL)).toEqual([]);
	});

	it.each([
		["stops an Agent there", ["agent", "stop", THERE_TOO]],
		["reads one there", ["agent", "read", THERE_TOO]],
		["starts one there", ["agent", "new", "--workspace", "far", "--name", "x"]],
		["goes on with a session there", ["agent", "resume", "c1aa"]],
		["opens a folder there", ["workspace", "open", "/srv/other"]],
		["writes to an Agent here", ["agent", "send", HERE, "--text", "done"]],
		["reads the board", ["board"]],
		["notifies", ["notify", "--text", "done"]],
	])("%s: goes on as before", async (_what, words) => {
		for (const caller of [AGENT, TERMINAL])
			expect(await asked(words, caller)).toEqual([]);
	});

	it("resumes a task's Agent of this machine: the person is asked, whatever clone --workspace names", async () => {
		const { ports, service } = withHost();
		ports.beyondHostWord = "no";
		const task = ports.service.tasks.newTask({ title: "t" });
		ports.service.tasks.bindTask(
			task.id,
			anAgentId("dddd4444-0000-4000-8000-000000000000"),
		);
		observeAll(
			ports,
			[
				agentAs({
					id: anAgentId("dddd4444-0000-4000-8000-000000000000"),
					name: "x",
				}),
			],
			{
				machine: THIS_MACHINE,
				folder: "/src/app_1",
			},
		);
		observeAll(ports, []);
		for (const more of [[], ["--workspace", "/srv/far"]]) {
			await viaSocket(
				service,
				["agent", "resume", `%${String(task.number)}`, ...more],
				TERMINAL,
			).catch(() => undefined);
			expect(ports.beyondHostAsked.splice(0)).toHaveLength(1);
		}
	});

	it("this machine's own callers are never asked", async () => {
		const here = tellCaller({
			origin: `local\tf0000000-0000-4000-8000-000000000001\t${HERE}`,
			machine: THIS_MACHINE,
		});
		expect(await asked(["agent", "stop", THERE], here)).toEqual([]);
	});

	it("does it when the person lets it", async () => {
		const { ports, service } = withHost();
		await viaSocket(service, ["agent", "stop", HERE], AGENT);
		expect(ports.beyondHostAsked).toHaveLength(1);
		expect(ports.calls).toContain(`stop ${HERE}`);
	});

	/** By name: one added to this list is a decision. */
	it("lets go on only what says something", () => {
		const free = (Object.keys(VERB_CARDS) as CardedVerb[]).filter(
			(verb) => "onlySays" in VERB_CARDS[verb],
		);
		expect(free).toEqual([
			"agent-rename",
			"agent-meta",
			"agent-send",
			"session-meta",
			"group-ask",
			"usage-tokens",
			"focus",
			"notify",
			"task-new",
			"task-edit",
			"task-deadline",
			"task-after",
			"task-before",
			"task-deps-set",
			"task-priority",
			"task-gate-new",
			"task-gate-wait",
			"task-link",
			"task-unlink",
			"task-done",
			"task-workflow-enter",
			"escalation-new",
			"trouble-new",
			"trouble-edit",
			"trouble-separate",
			"escalation-reraise",
			"escalation-edit",
		]);
	});

	it("lets go on nothing that ends a report, a gate or a binding of another's", async () => {
		for (const line of CALLED_LINES) {
			const command = commandOf(line);
			if (cardOf(command.verb)?.onlySays !== true) continue;
			const { ports, service } = withHost();
			const { tasks } = ports.service;
			ports.service.leaderTurns.assign(ORCHESTRATOR);
			const task = tasks.newTask({ title: "t" });
			tasks.newTask({ title: "u" });
			ports.store.bind(
				task.id,
				{ agentId: THERE, name: "b" },
				ports.clock.now(),
			);
			ports.store.bind(
				task.id,
				{ agentId: HERE, name: "a" },
				ports.clock.now(),
			);
			const gate = waitingGate(ports);
			const reporter = tellCaller({
				origin: `local\tf0000000-0000-4000-8000-000000000001\t${HERE}`,
				machine: THIS_MACHINE,
			});
			await viaSocket(
				service,
				[
					...["escalation", "new", "--task", "1"],
					"--title",
					"q",
					"--body",
					BRIEF,
				],
				reporter,
			);
			await viaSocket(
				service,
				["trouble", "new", "--no-task", "--title", "t", "--body", "b"],
				reporter,
			);
			// By the leader, whom no card refuses these.
			await (async () => service.run(command, coordinator))().catch(
				() => undefined,
			);
			const report = ports.store.troubleCalled(aTroubleNumber(1));
			const { answer, withdrawn } = ports.store.escalationCalled(
				anEscalationNumber(1),
			);
			expect([answer, withdrawn, troubleOpen(report)], line).toEqual([
				undefined,
				undefined,
				true,
			]);
			// What was checked of a gate is a word on it: the rest stands.
			const { checked: _checked, ...stands } = ports.store.gate(gate.id) ?? {};
			expect(stands, line).toEqual(gate);
			const { agents, memberId } = ports.store.task(task.id)!;
			expect([agents.map((one) => one.agentId), memberId], line).toEqual([
				[THERE, HERE],
				HERE,
			]);
		}
	});

	describe("a gate and who works on a task", () => {
		/** `%1` with an Agent here and a gate before it; `%2` with none. */
		function planned() {
			const made = withHost();
			const { tasks } = made.ports.service;
			tasks.newTask({ title: "t" });
			tasks.newTask({ title: "u" });
			tasks.bindTask(idsIn(made.ports.store).task(1), HERE);
			waitingGate(made.ports);
			made.ports.beyondHostWord = "no";
			const ask = async (
				words: readonly string[],
				caller: typeof AGENT = AGENT,
			) => {
				await viaSocket(made.service, words, caller).catch(() => undefined);
				return made.ports.beyondHostAsked
					.splice(0)
					.map(({ about, tasks: of }) => ({
						about,
						tasks: of.map((one) => one.number),
					}));
			};
			return { ...made, ask };
		}

		it("asks about another's, with the tasks the answer may be for", async () => {
			const { ask } = planned();
			const gate = [{ about: "gate=1 (%1)", tasks: [1] }];
			expect(await ask(["task", "gate", "pass", "g1"])).toEqual(gate);
			expect(await ask(["task", "gate", "remove", "g1"])).toEqual(gate);
			expect(
				await ask(["task", "gate", "edit", "g1", "--expect", "2h"]),
			).toEqual(gate);
			expect(await ask(["task", "after", "%1", "g1", "--remove"])).toEqual(
				gate,
			);
			const near = { about: expect.stringContaining("Claude 1"), tasks: [1] };
			expect(await ask(["task", "unbind", "%1", HERE])).toEqual([near]);
			// It is taken from the task it is on too.
			expect(await ask(["task", "bind", "%2", HERE])).toEqual([
				{ ...near, tasks: [2, 1] },
			]);
			const { ports, ask: byLeader } = planned();
			ports.service.leaderTurns.assign(THERE);
			expect(await byLeader(["agent", "forward", HERE, "req-1"])).toEqual([
				near,
			]);
		});

		it("asks about an order of tasks taken away, and not about one put in", async () => {
			const { ports, ask } = planned();
			const { tasks } = ports.service;
			tasks.newTask({ title: "v" });
			tasks.bindTask(idsIn(ports.store).task(2), THERE);
			expect(await ask(["task", "after", "%2", "%1"])).toEqual([]);
			expect(await ask(["task", "deps", "set", "2=1,3"])).toEqual([]);
			const order = [{ about: "%1 のあとに %2", tasks: [2, 1] }];
			expect(await ask(["task", "after", "%2", "%1", "--remove"])).toEqual(
				order,
			);
			expect(await ask(["task", "deps", "set", "2=3"])).toEqual([
				{ about: "%1 のあとに %2", tasks: [2, 3, 1] },
			]);
			expect(await ask(["task", "before", "%1", "%2", "--remove"])).toEqual([
				{ about: "%1 のあとに %2", tasks: [1, 2] },
			]);
			expect(await ask(["task", "deps", "set", "2="])).toEqual([
				{ about: "%1 のあとに %2、%3 のあとに %2", tasks: [2, 1, 3] },
			]);
			// The same lists again take nothing away; nor did what was refused.
			expect(await ask(["task", "deps", "set", "2=1,3"])).toEqual([]);
			expect(
				ports.service.board
					.taskWires()
					.find((one) => one.number === 2)
					?.plan.after.map((one) => one.mark),
			).toEqual(["%1", "%3"]);
		});

		it("asks about what makes another's task wait, and not its own", async () => {
			const { ports, ask } = planned();
			ports.service.tasks.newTask({ title: "v" });
			ports.service.tasks.bindTask(idsIn(ports.store).task(2), THERE);
			const until = ["--until", "external:the release", "--expect", "2h"];
			const made = ["--title", "w"];
			const by = ["--by", "upstream"];
			const cases: readonly (readonly [string[], string])[] = [
				[["task", "after", "%1", "%2"], "%2 のあとに %1"],
				[["task", "before", "%2", "%1"], "%2 のあとに %1"],
				[["task", "deps", "set", "1=2"], "%2 のあとに %1"],
				[["task", "before", "%2", "g1"], "gate=1 (%1)"],
				[
					["task", "gate", "new", "--before", "%1", ...until, ...by],
					"新しいゲートのあとに %1",
				],
				[["task", "new", ...made, "--before", "%1"], "新しいタスクのあとに %1"],
			];
			for (const [words, about] of cases) {
				const [one, ...more] = await ask(words);
				expect(more).toEqual([]);
				expect(one?.about, words.join(" ")).toBe(about);
				expect(one?.tasks).toContain(1);
			}
			expect(
				ports.service.board.taskWires().find((one) => one.number === 1)?.plan
					.after,
			).toHaveLength(1);
			for (const words of [
				["task", "after", "%2", "%3"],
				["task", "before", "%1", "%2"],
				["task", "gate", "new", "--before", "%2", ...until, ...by],
				["task", "new", ...made, "--before", "%2"],
				["task", "new", ...made, "--after", "%1"],
			])
				expect(await ask(words), words.join(" ")).toEqual([]);
			expect(
				ports.service.board.taskWires().find((one) => one.number === 2)?.plan
					.after,
			).toHaveLength(4);
			// One that waits already is not changed by saying so again.
			expect(await ask(["task", "after", "%2", "%1"], TERMINAL)).toEqual([]);
		});

		it("asks about one that has stopped, by the machine its record has", async () => {
			const { ports, ask } = planned();
			observeAll(ports, [agentAs({ id: HERE, name: "Claude 1" })]);
			ports.spaces = ports.spaces.map((one) =>
				one.machine === "local" ? { ...one, agents: [] } : one,
			);
			expect(await ask(["task", "unbind", "%1", HERE])).toHaveLength(1);
		});

		it("lets a host's Agent change the gates of its own task, and its own binding", async () => {
			const { ports, ask } = planned();
			ports.service.tasks.bindTask(idsIn(ports.store).task(2), THERE);
			expect(await ask(["task", "unbind", "%2", THERE])).toEqual([]);
			expect(await ask(["task", "gate", "remove", "g1"])).toHaveLength(1);
			ports.store.unbind(idsIn(ports.store).task(1), HERE, ports.clock.now());
			ports.service.tasks.bindTask(idsIn(ports.store).task(1), THERE);
			// A terminal there is no Agent of the task.
			expect(
				await ask(["task", "gate", "remove", "g1"], TERMINAL),
			).toHaveLength(1);
			expect(await ask(["task", "gate", "remove", "g1"])).toEqual([]);
			expect(ports.store.gates()).toEqual([]);
		});
	});
});

describe("the question about a host", () => {
	const FIRST = { id: aTaskId(1), number: aTaskNumber(1) };
	const SECOND = { id: aTaskId(2), number: aTaskNumber(2) };
	const about: BeyondHost = {
		machine: machineOfHost("box"),
		agent: "far-one",
		command: "agent stop",
		about: "このマシンのエージェント near",
		tasks: [],
		gone: undefined,
	};

	it("names the host, the Agent and what is asked, and once is once", async () => {
		const { questions, drawn } = questionsFor(() =>
			Promise.resolve(rowPicked(0)),
		);
		const consents = new HostConsents(questions);
		await consents.ask(about);
		await consents.ask(about);
		expect(drawn).toHaveLength(2);
		expect(JSON.stringify(drawn[0])).toMatch(/box.*far-one.*agent stop/u);
	});

	it("the whole host is let until DevHub quits, and that host only", async () => {
		const { questions, drawn } = questionsFor(() =>
			Promise.resolve(rowPicked(1)),
		);
		const consents = new HostConsents(questions);
		await consents.ask(about);
		await consents.ask({ ...about, command: "run", about: "DevHub 全体" });
		expect(drawn).toHaveLength(1);
		await consents.ask({ ...about, machine: machineOfHost("other") });
		expect(drawn).toHaveLength(2);
	});

	it("a task's plan is let until DevHub quits: for that host and those tasks only, and it says so", async () => {
		const { questions, drawn } = questionsFor(() =>
			Promise.resolve(rowPicked(1)),
		);
		const consents = new HostConsents(questions);
		const gate = {
			...about,
			command: "task gate pass",
			about: "gate=1 (%1)",
			tasks: [FIRST],
		};
		await consents.ask(gate);
		await consents.ask({ ...gate, command: "task unbind" });
		expect(drawn).toHaveLength(1);
		expect(JSON.stringify(drawn[0])).toMatch(
			/DevHub を終了するまで、[^"]*box からの %1 のゲート・順序・担当の変更/u,
		);
		await consents.ask({ ...gate, tasks: [FIRST, SECOND] });
		expect(drawn).toHaveLength(2);
		await consents.ask({ ...gate, machine: machineOfHost("other") });
		expect(drawn).toHaveLength(3);
		const { questions: once, drawn: other } = questionsFor(() =>
			Promise.resolve(rowPicked(1)),
		);
		const fresh = new HostConsents(once);
		await fresh.ask(gate);
		await fresh.ask({ ...about, command: "task drop" });
		expect(other).toHaveLength(2);
	});

	it("a no is said with what still goes, and is asked again next time", async () => {
		const { questions, drawn } = questionsFor(() =>
			Promise.resolve(rowPicked(2)),
		);
		const consents = new HostConsents(questions);
		await expect(consents.ask(about)).rejects.toThrow(
			/マスターは許しませんでした.*box の中のことは、これまでどおりできます/u,
		);
		await expect(consents.ask(about)).rejects.toThrow();
		expect(drawn).toHaveLength(2);
	});

	it("nobody's answer is not a no", async () => {
		const { questions } = questionsFor(undefined, {
			now: () => 0,
			after: (_ms, run) => {
				queueMicrotask(run);
				return () => undefined;
			},
		});
		await expect(new HostConsents(questions).ask(about)).rejects.toThrow(
			/マスターが断ったのではありません/u,
		);
	});
});
