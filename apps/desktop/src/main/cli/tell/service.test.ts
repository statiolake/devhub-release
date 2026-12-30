/**
 * What `TellService` holds every command to before its verb runs: who may run
 * it, what direct talk and a quit refuse, and the card an operation needs read
 * first. What each verb answers is tested beside it (`verbs/`).
 */

import { idsIn } from "../../orchestrator/taskStore.testKit.js";
import { nextMoment } from "../../../model/waiting.testKit.js";
import {
	escalationsShown,
	taskWireOf,
} from "../../orchestrator/boardWire.testKit.js";
import {
	anAgentId,
	aWorkspaceId,
	anEscalationNumber,
} from "../../../model/ids.testKit.js";
import { escalationState } from "../../../model/escalations.js";
import { itemAt, knownItem } from "../../../model/github.testKit.js";

import { afterEach, describe, expect, it, vi } from "vitest";
import { resetLifecycleForTests } from "../../shell/lifecycle.js";
import { holdShutdownIn } from "../../shell/lifecycle.testKit.js";
import { VERB_CARDS, type CardedVerb } from "../../../model/verbCards.js";
import { parseTellArguments, type TellCommand } from "./command.js";
import { tellCaller } from "./caller.js";
import { parsePaneOrigin } from "../../../model/paneOrigin.js";
import { TellService } from "./service.js";
import { TellMemory } from "./memory.js";
import {
	BRIEF,
	FakePorts,
	coordinator,
	readElsewhere,
	readBlocked,
	setup,
	viaSocket,
	withAgent,
	ORCHESTRATOR,
	orchestrated,
} from "./service.testKit.js";
import { limitReached } from "../../shell/githubHttp.js";
import { THIS_MACHINE } from "../../../model/machineId.js";
import type { AgentGrant } from "../../../model/grants.js";

describe("direct talk", () => {
	it("in direct talk, refuses the orchestrator's acts on the agent and the agent's escalations, and no one else's", async () => {
		const { service, ports } = orchestrated();
		const task = ports.service.tasks.newTask({ title: "移行" });
		ports.service.tasks.bindTask(
			task.id,
			anAgentId("aaaa1111-0000-4000-8000-000000000000"),
		);
		ports.service.directTalk.setDirectTalk(
			anAgentId("aaaa1111-0000-4000-8000-000000000000"),
			true,
		);
		const worker = parsePaneOrigin(
			"local\tf0000000-0000-4000-8000-00000000005c\taaaa1111-0000-4000-8000-000000000000",
		);
		await expect(
			viaSocket(
				service,
				["agent", "send", "aaaa", "--text", "続けて"],
				coordinator,
			),
		).rejects.toThrow(/直接会話中/u);
		await expect(
			viaSocket(service, ["agent", "stop", "aaaa"], coordinator),
		).rejects.toThrow(/直接会話中/u);
		// Reading is the orchestrator's still.
		await viaSocket(service, ["agent", "read", "aaaa"], coordinator);
		// Anyone else may write to it.
		await viaSocket(
			service,
			["agent", "send", "aaaa", "--text", "やあ"],
			undefined,
		);
		await expect(
			viaSocket(
				service,
				[
					"escalation",
					"new",
					"--task",
					"1",
					"--title",
					"流す",
					"--body",
					BRIEF,
				],
				worker,
			),
		).rejects.toThrow(/マスターと直接会話中です/u);
		await expect(
			viaSocket(
				service,
				["agent", "send", ORCHESTRATOR, "--text", "聞いて"],
				worker,
			),
		).rejects.toThrow(/マスターと直接会話中です/u);
		// Over: as ever.
		ports.service.directTalk.setDirectTalk(
			anAgentId("aaaa1111-0000-4000-8000-000000000000"),
			false,
		);
		await nextMoment();
		await viaSocket(
			service,
			["agent", "send", "aaaa", "--text", "続けて"],
			coordinator,
		);
	});
});

describe("the verbs that are the person's alone (their cards' `by`)", () => {
	const AGENT = {
		machine: THIS_MACHINE,
		agentId: anAgentId("aaaa1111-0000-4000-8000-000000000000"),
		workspaceId: undefined,
	} as const;

	it("says why to the person typing in a terminal an Agent opened, and where to do it", async () => {
		const { service } = setup();
		await expect(
			service.run({ verb: "secrets-list" }, { ...AGENT, opened: true }),
		).rejects.toThrow(
			/このターミナルはエージェントが開いたもの.*自分で開いたターミナルか DevHub のウインドウで行ってください/u,
		);
	});

	it("asks for a caller that is no Agent under a name that says whether that is known", async () => {
		const { service, ports } = setup();
		const names: string[] = [];
		Object.assign(ports.secrets, {
			ssh: {
				askpass: (_prompt: string, caller: { name: string }) => {
					names.push(caller.name);
					return Promise.resolve("");
				},
			},
		});
		const askpass = {
			verb: "secrets-askpass",
			prompt: "alice@build.example.com's password: ",
		} as const;
		const terminal = {
			machine: THIS_MACHINE,
			agentId: undefined,
			workspaceId: aWorkspaceId("f0000000-0000-4000-8000-000000000001"),
		};
		const none = { kind: "none", reason: "外" } as const;
		await service.run(askpass, { ...terminal, proof: { kind: "terminal" } });
		await service.run(askpass, { ...terminal, proof: none });
		await service.run(askpass, { ...terminal, proof: none, label: "sync" });
		expect(names).toEqual([
			"エージェントでないターミナル",
			"エージェントのものか確かめられない呼び出し元",
			"エージェントのものか確かめられない呼び出し元 (sync)",
		]);
	});

	it("runs them for the person", async () => {
		const { service, ports } = setup();
		Object.assign(ports, { keyTrace: () => Promise.resolve("keys") });
		await expect(
			service.run({ verb: "debug-keys" }, undefined),
		).resolves.toMatchObject({ message: "keys" });
	});
});

describe("what gives a permission or answers for the person (VerbCard.gives)", () => {
	const TERMINAL = parsePaneOrigin(
		"local\tf0000000-0000-4000-8000-000000000001\tnone",
	)!;

	const NOT_KNOWN = {
		...TERMINAL,
		proof: { kind: "none", reason: "この devhub は外で動いています" },
	} as const;

	const KNOWN = { ...TERMINAL, proof: { kind: "terminal" } } as const;

	const withPorts = () => {
		const made = setup();
		const set: string[] = [];
		const approved: string[] = [];
		Object.assign(made.ports, {
			browser: {
				held: () => ({ on: [], here: [] }),
				resetGrants: () => {
					set.push("settings");
				},
				setGrant: (_agent: string, grant: string, on: boolean) => {
					set.push(`${grant}=${on ? "on" : "off"}`);
				},
			},
		});
		Object.assign(made.ports.secrets, {
			credentials: {
				pending: () => [],
				approveAtTerminal: (id: string) => {
					approved.push(id);
					return "承認に回しました";
				},
			},
		});
		return { ...made, set, approved };
	};

	const access = (...set: readonly [AgentGrant, boolean][]) =>
		({
			verb: "agent-access",
			agent: "aaaa",
			set: set.map(([grant, on]) => ({ grant, on })),
		}) as const;

	const ANSWER = {
		verb: "agent-answer",
		agent: "aaaa",
		request: "req-1",
		options: [2],
	} as const;

	it("is these verbs", () => {
		expect(
			(Object.keys(VERB_CARDS) as CardedVerb[]).filter(
				(verb) => "gives" in VERB_CARDS[verb],
			),
		).toEqual(["agent-answer", "secrets-approve", "agent-access"]);
	});

	it("is refused to a caller that names no Agent and is not known to be the person: nothing is done, and it says why and where", async () => {
		const { service, conversation, set, approved } = withPorts();
		for (const [command, says] of [
			[ANSWER, /会話に出ている質問で行ってください/u],
			[
				{ verb: "secrets-approve", request: "q1" } as TellCommand,
				/ウインドウに出ている質問で行ってください/u,
			],
			[
				access(["private", false], ["fill_logins", true]),
				/ステータスバー右の許可の項目で行ってください.*許可を外す/u,
			],
			[
				{ ...access(), settings: true } as TellCommand,
				/ステータスバー右の許可の項目で行ってください/u,
			],
		] as const)
			for (const caller of [
				NOT_KNOWN,
				tellCaller({ origin: undefined, machine: THIS_MACHINE }, "script"),
			]) {
				const said = service.run(command, caller);
				await expect(said, command.verb).rejects.toThrow(says);
				await expect(said).rejects.toThrow(/何も変えていません/u);
			}
		await expect(service.run(ANSWER, NOT_KNOWN)).rejects.toThrow(
			/この devhub は外で動いています/u,
		);
		expect({ set, approved, answered: conversation.answered }).toEqual({
			set: [],
			approved: [],
			answered: [],
		});
	});

	it("is taken from the person's own terminal, and an answer from another Agent as before", async () => {
		const { service, conversation, set, approved } = withPorts();
		await service.run(
			{
				...access(["fill_logins", true]),
				settings: true,
			} as TellCommand,
			KNOWN,
		);
		await service.run({ verb: "secrets-approve", request: "q1" }, KNOWN);
		await service.run(ANSWER, KNOWN);
		await service.run(ANSWER, coordinator);
		expect({ set, approved }).toEqual({
			// Put back first, then what the line names.
			set: ["settings", "fill_logins=on"],
			approved: ["q1"],
		});
		expect(conversation.answered).toHaveLength(2);
	});

	it("leaves reading, and turning a grant off, to anyone who could", async () => {
		const { service, set } = withPorts();
		for (const line of [
			["agent-access", "aaaa"],
			["agent-access", "aaaa", "private=off"],
			["secrets", "approve"],
		]) {
			const parsed = parseTellArguments(line);
			if (parsed.kind !== "tell") throw new Error(JSON.stringify(parsed));
			await service.run(parsed.command, NOT_KNOWN);
		}
		expect(set).toEqual(["private=off"]);
	});
});

describe("a card an operation needs, read from GitHub on demand", () => {
	const CARD = "https://github.com/acme/app/issues/42";

	const gate = [
		"task",
		"gate",
		"new",
		"--expect",
		"2d",
		"--before",
		"1",
		"--until",
		"external:Bob",
		"--by",
		"upstream maintainer",
	];

	function onDemand() {
		const { service, ports } = setup();
		ports.conversations.get("aaaa1111-0000-4000-8000-000000000000")!.pending =
			[];
		ports.service.leaderTurns.assign(
			anAgentId("bbbb2222-0000-4000-8000-000000000000"),
		);
		const calls: string[] = [];
		ports.readCard = (url) => {
			calls.push(url);
			return Promise.resolve();
		};
		ports.forks = {
			isFork: (id: string) => id === "fade0001-0000-4000-8000-000000000000",
		};
		// A question is the person's own here: a leader raises none. Done and
		// drop as a fork asks them.
		const run = (args: string[]) =>
			viaSocket(
				service,
				args,
				args[0] === "escalation" && args[1] === "new"
					? undefined
					: args[0] === "task" && (args[1] === "drop" || args[1] === "done")
						? parsePaneOrigin(
								"local\tf0000000-0000-4000-8000-00000000005c\tfade0001-0000-4000-8000-000000000000",
							)
						: coordinator,
			);
		return { service, ports, calls, run };
	}

	it("creates just the requested task when the Issue is discovered during its card read", async () => {
		const { ports, run } = onDemand();
		ports.readCard = (url) => {
			readBlocked(ports, url);
			return Promise.resolve();
		};
		await expect(
			run(["task", "new", "--title", "API", "--issue", CARD]),
		).resolves.toBeDefined();
		expect(ports.store.tasks()).toHaveLength(1);
	});

	it("refuses task link of a pull request when DevHub cannot read the cards", async () => {
		const { ports, run } = onDemand();
		ports.items = [];
		await run(["task", "new", "--title", "API", "--issue", CARD]);
		ports.readCard = () =>
			Promise.reject(new Error("Could not resolve to an Issue: not found"));
		await expect(
			run(["task", "link", "1", "https://github.com/acme/app/pull/43"]),
		).rejects.toThrow(/を読めませんでした/u);
		expect(ports.store.tasks()[0]!.issue).toEqual(itemAt(CARD));
	});

	it("reads an unread card for a gate, then the gate rule runs on what was read", async () => {
		const { ports, calls, run } = onDemand();
		// The card is read while the task is made, and that read must not let
		// DevHub's own adoption make a task for it first (one per item).
		ports.items = [];
		await run(["task", "new", "--title", "API", "--issue", CARD]);
		calls.length = 0;
		ports.readCard = (url) => {
			calls.push(url);
			readBlocked(ports, url);
			return Promise.resolve();
		};
		const made = await run(gate);
		expect(calls).toEqual([CARD]);
		expect(made.message).toMatch(/^作りました: gate=1 /u);
	});

	it("refuses on the real facts read: a card someone else's, with no workflow, is workable and not blocked", async () => {
		const { ports, calls, run } = onDemand();
		ports.items = [];
		ports.readCard = (url) => {
			calls.push(url);
			readElsewhere(ports, 42);
			return Promise.resolve();
		};
		await run(["task", "new", "--title", "API", "--issue", CARD]);
		expect(calls).toEqual([CARD]);
		await expect(run(gate)).rejects.toThrow(/には進められるカード/u);
		// Refused on the reading, the card is read again and judged again.
		expect(calls).toEqual([CARD, CARD]);
	});

	it("fails the operation with GitHub's reason; the card is its task's, unread until a read of it succeeds: no notice, and no escalation beside the task's shown one", async () => {
		const { ports, calls, run } = onDemand();
		await nextMoment();
		ports.items = [];
		await run(["task", "new", "--title", "API", "--issue", CARD]);
		ports.readCard = (url) => {
			calls.push(url);
			return Promise.reject(
				new Error(
					"Could not resolve to a Resource with the URL (token sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA)",
				),
			);
		};
		await run([
			"escalation",
			"new",
			"--task",
			"1",
			"--title",
			"流す",
			"--body",
			BRIEF,
		]);
		// Its raiser gone (no caller), and the leader's turn that made the
		// task over: the draft is shown at the next pass.
		withAgent(ports, "bbbb2222-0000-4000-8000-000000000000", {
			status: "idle",
		});
		ports.service.observe();
		await nextMoment();
		expect(
			escalationState(ports.store.escalationCalled(anEscalationNumber(1))),
		).toBe("open");
		const error = await run(gate).then(
			() => undefined,
			(failure: unknown) => failure as Error,
		);
		expect(error?.message).toMatch(
			/task gate new: DevHub は GitHub から https:\/\/github\.com\/acme\/app\/issues\/42 を読めませんでした: Could not resolve/u,
		);
		expect(error?.message).toContain("トークンのスコープ");
		expect(error?.message).not.toContain("AAAAAAAAAAAAAAAAAAAAAAAA");
		const cardsHold = () =>
			taskWireOf(ports, idsIn(ports.store).task(1)).cardsHold;
		const said = () => {
			expect(cardsHold()).toBe("カード未読");
			// A notice is for a card that no task has.
			expect([...ports.notices.keys()]).toEqual([]);
			// One escalation shown per task: !1 keeps it.
			expect(
				escalationsShown(ports.service).filter(
					(one) => one.taskId === idsIn(ports.store).task(1),
				),
			).toHaveLength(1);
			expect(
				escalationsShown(ports.service).filter(
					(one) => one.origin === "devhub",
				),
			).toEqual([]);
			expect(
				ports.store.escalationCalled(anEscalationNumber(1)).question.markdown,
			).not.toContain(CARD);
		};
		said();
		// Again: the same card and reason, still on the task alone.
		await expect(run(gate)).rejects.toThrow(/を読めませんでした/u);
		said();
		ports.readCard = (url) => {
			calls.push(url);
			readBlocked(ports, url);
			return Promise.resolve();
		};
		expect((await run(gate)).message).toMatch(/^作りました: gate=1 /u);
		expect(calls.at(-1)).toBe(CARD);
		expect(cardsHold()).not.toBe("カード未読");
	});

	it("reads the unread card for an agent's gate and makes the gate at once", async () => {
		const agent = parsePaneOrigin(
			"local\tf0000000-0000-4000-8000-00000000005c\tbbbb2222-0000-4000-8000-000000000000",
		);
		const ports = new FakePorts();
		ports.conversations.get("aaaa1111-0000-4000-8000-000000000000")!.pending =
			[];
		ports.service.leaderTurns.assign(
			anAgentId("bbbb2222-0000-4000-8000-000000000000"),
		);
		const calls: string[] = [];
		ports.readCard = (url) => {
			calls.push(url);
			readBlocked(ports, url);
			return Promise.resolve();
		};
		const service = new TellService(ports, { now: () => 0 }, new TellMemory());
		ports.service.tasks.newTask({ title: "待つ", issue: itemAt(CARD) });
		const answer = await viaSocket(service, gate, agent);
		// The operation's read; the pass may read the task's cards again
		// before telling the leader of it (its start_member: "re-read before
		// any urge"), never another card.
		expect(calls[0]).toBe(CARD);
		expect(new Set(calls)).toEqual(new Set([CARD]));
		expect(answer.message).toMatch(/^作りました: gate=1 /u);
		expect(ports.service.gates.all()).toHaveLength(1);
	});

	it("reads before GitHub's first complete pass, and the task and the gate proceed", async () => {
		const { ports, calls, run } = onDemand();
		expect(ports.items).toBeUndefined();
		ports.readCard = (url) => {
			calls.push(url);
			ports.cards = [
				knownItem(url, {
					title: "#42",
					assignedToMe: true,
					boards: [{ ref: "acme/7", lane: "Blocked" }],
				}),
			];
			return Promise.resolve();
		};
		ports.workflows = {
			"acme/7": [
				{
					name: "blocked",
					work: "waiting",
					when: [{ fact: "issue.lane", equals: "Blocked" }],
				},
				{ name: "work", work: "active", when: [] },
			],
		};
		await run(["task", "new", "--title", "API", "--issue", CARD]);
		expect(calls).toEqual([CARD]);
		const made = await run(gate);
		expect(made.message).toMatch(/^作りました: gate=1 /u);
		expect(calls).toEqual([CARD]);
		expect(ports.service.escalations.all()).toEqual([]);
	});

	it("a fork drops a task with an Issue whoever is assigned, and reads no card for it: a drop is about the task, not a reading", async () => {
		const { ports, calls, run } = onDemand();
		ports.items = [];
		await run(["task", "new", "--title", "API", "--issue", CARD]);
		ports.readCard = (url) => {
			calls.push(url);
			return Promise.resolve();
		};
		readElsewhere(ports, 42);
		calls.length = 0;
		expect((await run(["task", "drop", "1"])).message).toMatch(
			/^%1 .*を外しました/u,
		);
		expect(calls).toEqual([]);
	});

	it("reads nothing again for a command that is not refused, nor for a refusal that is not about a card", async () => {
		const { ports, calls, run } = onDemand();
		ports.items = [];
		ports.readCard = (url) => {
			calls.push(url);
			readElsewhere(ports, 42);
			return Promise.resolve();
		};
		await run(["task", "new", "--title", "API", "--issue", CARD]);
		calls.length = 0;
		await run(["task", "new", "--title", "B"]);
		await run(["task", "new", "--title", "C"]);
		// Not refused (no card): nothing read.
		await run(["task", "drop", "3"]);
		expect(calls).toEqual([]);
		// Not refused (no workflow: work is free): no card, nothing read.
		await run(["task", "done", "2", "--body", BRIEF]);
		expect(calls).toEqual([]);
	});

	it("fails with GitHub's reason when the card cannot be read again, instead of the refusal on the old reading", async () => {
		const { ports, run } = onDemand();
		ports.items = [];
		await run(["task", "new", "--title", "API", "--issue", CARD]);
		readElsewhere(ports, 42);
		ports.readCard = () =>
			Promise.reject(limitReached("GitHub rate limit: 0/5000", undefined));
		await expect(run(gate)).rejects.toThrow(
			/DevHub は GitHub から .*を読めませんでした: .*GitHub の利用上限に達しています。.*GitHub rate limit/u,
		);
	});
});

describe("devhub --tell while DevHub quits", () => {
	afterEach(() => {
		resetLifecycleForTests();
		vi.restoreAllMocks();
	});

	it("refuses a change whose cards GitHub gave only after the quit began", async () => {
		const { service, ports } = setup();
		const issue = "https://github.com/acme/app/issues/42";
		let read = 0;
		ports.readCard = (url) => {
			read += 1;
			readBlocked(ports, url);
			holdShutdownIn("stopping");
			return Promise.resolve();
		};
		const parsed = parseTellArguments([
			"task",
			"new",
			"--title",
			"A",
			"--issue",
			issue,
		]);
		if (parsed.kind !== "tell") throw new Error(JSON.stringify(parsed));
		await expect(service.run(parsed.command, undefined)).rejects.toThrow(
			"DevHub は終了中なので、何も変えていません。",
		);
		expect(read).toBe(1);
		expect(ports.store.tasks()).toEqual([]);
	});

	it("refuses a change, saying why, and still answers a reading", async () => {
		const { service } = setup();
		holdShutdownIn("stopping");
		const parsed = parseTellArguments(["task", "new", "--title", "A"]);
		if (parsed.kind !== "tell") throw new Error(JSON.stringify(parsed));
		await expect(service.run(parsed.command, undefined)).rejects.toThrow(
			"DevHub は終了中なので、何も変えていません。起動してからもう一度実行してください。",
		);
		await expect(
			service.run({ verb: "workspace-list" }, undefined),
		).resolves.toBeDefined();
	});
});
