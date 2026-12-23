/** Codex's subagents, each a thread of its own. */

import { describe, expect, it } from "vitest";
import {
	CHILD,
	fixture,
	Harness,
	MAIN,
	OPTIONS,
	outline,
	ready,
} from "./adapter.testKit.js";
import { RESTART_MARK } from "../journalMarks.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";
import { applyEvent } from "../../../../model/transcriptFold.js";
import { entryId } from "../../../../model/conversation.js";

describe("subagents", () => {
	it("hangs a subagent's thread under the call that started it", () => {
		const harness = ready();
		harness.command({
			kind: "send",
			text: "delegate",
			images: [],
			origin: "person",
		});
		const states: string[] = [];
		for (const line of fixture("subagent.handwritten.ndjson")) {
			harness.receive(line);
			const spawn = harness.transcript.entries.find(
				(entry) => entry.id === `${MAIN}/item-spawn`,
			);
			if (spawn?.kind === "tool" && spawn.spawns !== undefined) {
				states.push(`${spawn.spawns.label}/${spawn.spawns.state}`);
			}
		}
		expect(outline(harness.transcript)).toMatchInlineSnapshot(`
			[
			  "tool spawnAgent "サブエージェントを始める: List the files in src/" succeeded spawns explorer/succeeded",
			  "  assistant: Listing.",
			  "  tool commandExecution "ls src" succeeded -> "main.ts\\n"",
			  "tool wait "サブエージェントを待つ" succeeded",
			  "assistant: src/ has main.ts.",
			  "user(person): delegate",
			  "turn-end completed 2100ms",
			]
		`);
		expect(harness.entry(`${MAIN}/item-spawn`)).toMatchObject({
			spawns: {
				prompt: "List the files in src/\nand report back.",
				model: "gpt-5.5-mini",
			},
		});
		expect([...new Set(states)]).toEqual([
			"subagent/running",
			"Explorer/running",
			// Its thread's turn ended; the activity item then names it again.
			"Explorer/succeeded",
			"explorer/succeeded",
		]);
		// A subagent's turn does not end the conversation's turn.
		expect(harness.entry(`${CHILD}/child-say`)).toMatchObject({
			parent: `${MAIN}/item-spawn`,
		});
		// A message in the subagent's thread that DevHub did not send is its
		// parent Agent's, not the person's; nor is one in the Agent's own
		// thread, live, where nobody but DevHub writes for the person.
		const said = (threadId: string, id: string) =>
			harness.receive({
				method: "item/completed",
				params: {
					threadId,
					turnId: "turn-x",
					completedAtMs: 0,
					item: {
						type: "userMessage",
						id,
						clientId: null,
						content: [{ type: "text", text: "and lib/", text_elements: [] }],
					},
				},
			});
		said(CHILD, "child-told");
		said(MAIN, "main-told");
		expect(harness.entry(`${CHILD}/child-told`)).toMatchObject({
			origin: "other",
		});
		expect(harness.entry(`${MAIN}/main-told`)).toMatchObject({
			origin: "other",
		});
	});

	it("says a subagent is done when its thread's turn ends, with no activity item to say so, and running again when it starts another", () => {
		const harness = ready();
		harness.command({
			kind: "send",
			text: "delegate",
			images: [],
			origin: "person",
		});
		const state = () => {
			const spawn = harness.entry(`${MAIN}/item-spawn`);
			return spawn?.kind === "tool" ? spawn.spawns?.state : undefined;
		};
		const lines = fixture("subagent.handwritten.ndjson").filter(
			(line) => !line.includes('"subAgentActivity"'),
		);
		const childEnd = lines.findIndex(
			(line) =>
				line.includes('"turn/completed"') && line.includes("child-turn-1"),
		);
		for (const line of lines.slice(0, childEnd)) harness.receive(line);
		expect(state()).toBe("running");
		harness.receive(lines[childEnd]!);
		expect(state()).toBe("succeeded");
		harness.receive(
			lines[childEnd]!.replace('"turn/completed"', '"turn/started"')
				.replaceAll("child-turn-1", "child-turn-2")
				.replace('"status":"completed"', '"status":"inProgress"'),
		);
		expect(state()).toBe("running");
		harness.receive(
			lines[childEnd]!.replaceAll("child-turn-1", "child-turn-2").replace(
				'"status":"completed"',
				'"status":"failed"',
			),
		);
		expect(state()).toBe("failed");
	});

	it("lists a subagent while its thread runs, as working in the background, and lets it go when that ends", () => {
		const harness = ready();
		harness.command({
			kind: "send",
			text: "delegate",
			images: [],
			origin: "person",
		});
		const lines = fixture("subagent.handwritten.ndjson").filter(
			(line) => !line.includes('"subAgentActivity"'),
		);
		const childEnd = lines.findIndex(
			(line) =>
				line.includes('"turn/completed"') && line.includes("child-turn-1"),
		);
		for (const line of lines.slice(0, childEnd)) harness.receive(line);
		expect(harness.transcript.backgroundTasks).toEqual([
			{
				id: `${MAIN}/item-spawn`,
				kind: "subagent",
				title: expect.any(String),
				call: entryId(`${MAIN}/item-spawn`),
				// The spawn call's own start, as app-server's item/started said it.
				startedAt: 1_790_000_000_000,
				stoppable: true,
			},
		]);
		harness.receive(lines[childEnd]!);
		expect(harness.transcript.backgroundTasks).toEqual([]);
	});

	describe("stopped from the background tasks", () => {
		const CHILD = "00000000-0000-7000-8000-00000000000b";
		const SPAWN = `${MAIN}/item-spawn`;

		function delegated(): { harness: Harness; lines: string[] } {
			const harness = ready();
			harness.command({
				kind: "send",
				text: "delegate",
				images: [],
				origin: "person",
			});
			const lines = fixture("subagent.handwritten.ndjson").filter(
				(line) => !line.includes('"subAgentActivity"'),
			);
			return { harness, lines };
		}

		function upTo(lines: readonly string[], found: (line: string) => boolean) {
			const index = lines.findIndex(found);
			if (index < 0) throw new Error("the fixture has no such line");
			return index;
		}

		const childStart = (line: string) =>
			line.includes('"turn/started"') && line.includes("child-turn-1");

		it("cannot be stopped until app-server has said which turn it runs", () => {
			const { harness, lines } = delegated();
			for (const line of lines.slice(0, upTo(lines, childStart)))
				harness.receive(line);
			expect(harness.transcript.backgroundTasks).toEqual([
				expect.objectContaining({
					id: SPAWN,
					stoppable: {
						reason:
							"このサブエージェントがどのターンを実行中か Codex がまだ伝えていないため、中断する対象がありません。",
					},
				}),
			]);
		});

		it("interrupts the turn its thread runs, and leaves the list only when that turn ends", () => {
			const { harness, lines } = delegated();
			for (const line of lines.slice(0, upTo(lines, childStart) + 1))
				harness.receive(line);
			expect(harness.transcript.backgroundTasks[0]!.stoppable).toBe(true);
			const from = harness.written.length;
			harness.command({ kind: "stop-task", task: SPAWN });
			const [written] = harness.writesSince(from) as [
				{ id: number; method: string; params: unknown },
			];
			expect(written.method).toBe("turn/interrupt");
			expect(written.params).toEqual({
				threadId: CHILD,
				turnId: "child-turn-1",
			});
			harness.receive({ id: written.id, result: {} });
			// Not gone on DevHub's say-so: the turn has not ended yet.
			expect(harness.transcript.backgroundTasks.map((task) => task.id)).toEqual(
				[SPAWN],
			);
			harness.receive({
				method: "turn/completed",
				params: {
					threadId: CHILD,
					turn: {
						id: "child-turn-1",
						items: [],
						itemsView: "notLoaded",
						status: "interrupted",
						error: null,
						startedAt: 1790000000,
						completedAt: 1790000002,
						durationMs: 500,
					},
				},
			});
			expect(harness.transcript.backgroundTasks).toEqual([]);
		});

		it("says so when app-server refuses, and the subagent stays listed", () => {
			const { harness, lines } = delegated();
			for (const line of lines.slice(0, upTo(lines, childStart) + 1))
				harness.receive(line);
			const from = harness.written.length;
			harness.command({ kind: "stop-task", task: SPAWN });
			const [written] = harness.writesSince(from) as [{ id: number }];
			harness.receive({
				id: written.id,
				error: { code: -32600, message: "no such turn" },
			});
			const notice = harness.transcript.entries.at(-1)!;
			expect(notice).toMatchObject({
				kind: "notice",
				level: "error",
				text: NOTICE_WORDS.subagentStopRefused("Codex", "").text,
				detail: expect.stringContaining("no such turn"),
			});
			expect(harness.transcript.backgroundTasks.map((task) => task.id)).toEqual(
				[SPAWN],
			);
		});
	});

	it("takes the person's messages when app-server says its thread does, steered into its turn or starting one", () => {
		const harness = ready();
		harness.command({
			kind: "send",
			text: "delegate",
			images: [],
			origin: "person",
		});
		const lines = fixture("subagent.handwritten.ndjson").map((line) =>
			// The fixture's child thread, as app-server prints one that takes direct input.
			line.replace(
				'"parentThreadId":"00000000-0000-7000-8000-00000000000a",',
				'"parentThreadId":"00000000-0000-7000-8000-00000000000a","canAcceptDirectInput":true,',
			),
		);
		const childTurnStarted = lines.findIndex(
			(line) => line.includes('"turn/started"') && line.includes(CHILD),
		);
		for (const line of lines.slice(0, childTurnStarted + 1))
			harness.receive(line);
		expect(harness.entry(`${MAIN}/item-spawn`)).toMatchObject({
			spawns: { takesMessages: true },
		});
		harness.command({
			kind: "instruct",
			subagent: entryId(`${MAIN}/item-spawn`),
			text: "look in lib/ too",
		});
		expect(harness.lastWrite()).toMatchObject({
			method: "turn/steer",
			params: {
				threadId: CHILD,
				input: [{ type: "text", text: "look in lib/ too", text_elements: [] }],
				expectedTurnId: "child-turn-1",
			},
		});
		for (const line of lines.slice(childTurnStarted + 1)) harness.receive(line);
		harness.command({
			kind: "instruct",
			subagent: entryId(`${MAIN}/item-spawn`),
			text: "now summarize",
		});
		expect(harness.lastWrite()).toMatchObject({
			method: "turn/start",
			params: {
				threadId: CHILD,
				input: [{ type: "text", text: "now summarize", text_elements: [] }],
			},
		});
	});

	it("takes none when app-server does not say its thread does", () => {
		const harness = ready();
		harness.command({
			kind: "send",
			text: "delegate",
			images: [],
			origin: "person",
		});
		for (const line of fixture("subagent.handwritten.ndjson"))
			harness.receive(line);
		expect(harness.entry(`${MAIN}/item-spawn`)).toMatchObject({
			spawns: { takesMessages: false },
		});
	});

	describe("a thread no call is known to have started", () => {
		const STRAY = "00000000-0000-7000-8000-00000000000c";
		const said = (
			phase: "started" | "completed",
			id: string,
			text: string,
		) => ({
			method: `item/${phase}`,
			params: {
				threadId: STRAY,
				turnId: "t",
				[phase === "started" ? "startedAtMs" : "completedAtMs"]: 0,
				item: {
					type: "agentMessage",
					id,
					text,
					phase: null,
					memoryCitation: null,
					delivery: null,
					questions: null,
				},
			},
		});
		const mainTurn = (status: "inProgress" | "completed") => ({
			method: status === "inProgress" ? "turn/started" : "turn/completed",
			params: {
				threadId: MAIN,
				turn: {
					id: "turn-2",
					items: [],
					itemsView: "notLoaded",
					status,
					error: null,
					startedAt: 1790000000,
					completedAt: null,
					durationMs: null,
				},
			},
		});
		const startedBy = (call: string) => ({
			method: "item/completed",
			params: {
				threadId: MAIN,
				turnId: "turn-2",
				completedAtMs: 0,
				item: {
					type: "subAgentActivity",
					id: call,
					kind: "started",
					agentThreadId: STRAY,
					agentPath: "/root/late",
				},
			},
		});

		it("holds what it says, and says once, when the turn ends, that it is not shown", () => {
			const harness = ready();
			harness.receive(mainTurn("inProgress"));
			for (let n = 0; n < 100; n += 1) {
				harness.receive(said("started", `m${n}`, ""));
				harness.receive({
					method: "item/agentMessage/delta",
					params: {
						threadId: STRAY,
						turnId: "t",
						itemId: `m${n}`,
						delta: "hi",
					},
				});
				harness.receive(said("completed", `m${n}`, "hi"));
			}
			expect(harness.transcript.entries).toEqual([]);
			harness.receive(mainTurn("completed"));
			harness.receive(mainTurn("inProgress"));
			harness.receive(said("completed", "later", "again"));
			harness.receive(mainTurn("completed"));
			expect(
				outline(harness.transcript).filter((line) => line.startsWith("notice")),
			).toEqual([
				`notice(warning): ${NOTICE_WORDS.subagentUnplaced("Codex").text} ⟦codex 0.156.1 ran subagent thread ${STRAY} but never said which call started it, so what that thread did is not shown.⟧`,
			]);
		});

		it("draws what it held under the call once one is named, in the order it said it", () => {
			const harness = ready();
			harness.receive(said("started", "first", ""));
			harness.receive(said("completed", "first", "one"));
			harness.receive(said("started", "second", ""));
			harness.receive(said("completed", "second", "two"));
			harness.receive(startedBy("call_late"));
			expect(outline(harness.transcript)).toEqual([
				'tool spawnAgent "サブエージェントを始める: /root/late" succeeded spawns /root/late/running',
				"  assistant: one",
				"  assistant: two",
			]);
		});

		it("is given up once it says more than DevHub keeps, said once, and drawn as a card whose state is not known", () => {
			const harness = ready();
			for (let n = 0; n < 1005; n += 1)
				harness.receive(said("completed", `m${n}`, `${n}`));
			harness.receive(startedBy("call_late"));
			harness.receive(said("started", "after", ""));
			harness.receive({
				method: "item/agentMessage/delta",
				params: { threadId: STRAY, turnId: "t", itemId: "after", delta: "x" },
			});
			harness.receive(mainTurn("completed"));
			expect(outline(harness.transcript)).toEqual([
				`notice(warning): ${NOTICE_WORDS.subagentUnplaced("Codex").text} ⟦codex 0.156.1 said more on subagent thread ${STRAY} than DevHub keeps before it knows which call started the thread, so what that thread did is not shown.⟧`,
				'tool spawnAgent "サブエージェントを始める: /root/late" succeeded spawns /root/late/unknown',
				"turn-end completed -ms",
			]);
			expect(harness.transcript.backgroundTasks).toEqual([]);
		});

		it("says once that app-server reported on it, however often it does", () => {
			const harness = ready();
			for (let n = 0; n < 50; n += 1) {
				harness.receive({
					method: "item/completed",
					params: {
						threadId: MAIN,
						turnId: "turn-2",
						completedAtMs: 0,
						item: {
							type: "subAgentActivity",
							id: `subagent-completed-t${n}`,
							kind: "completed",
							agentThreadId: STRAY,
							agentPath: "/root/gone",
						},
					},
				});
			}
			expect(outline(harness.transcript)).toEqual([
				`notice(warning): ${NOTICE_WORDS.subagentUnplaced("Codex").text} ⟦codex 0.156.1 reported on subagent thread ${STRAY}, which DevHub never saw started.⟧`,
			]);
		});
	});
});

/**
 * Multi-agent v2, which codex-cli 0.158.0 runs: a spawn call is reported as
 * a `subAgentActivity` `started` item named by the call's id, with no
 * `collabAgentToolCall`, and the subagent's thread may have begun before it.
 */
describe("multi-agent v2 subagents", () => {
	const A = "00000000-0000-7000-8000-00000000000b";
	const B = "00000000-0000-7000-8000-00000000000c";
	const SPAWN_A = `${MAIN}/call_spawn_a`;
	const SPAWN_B = `${MAIN}/call_spawn_b`;
	const V1 = "00000000-0000-7000-8000-00000000000d";

	function delegated(
		lines: readonly string[] = fixture("subagent-v2.handwritten.ndjson"),
		each: (harness: Harness) => void = () => {},
	): Harness {
		const harness = ready();
		harness.command({
			kind: "send",
			text: "delegate",
			images: [],
			origin: "person",
		});
		for (const line of lines) {
			harness.receive(line);
			each(harness);
		}
		return harness;
	}

	it("draws each subagent's card from its started activity, what its thread said before that placed under it", () => {
		const harness = delegated();
		expect(outline(harness.transcript)).toMatchInlineSnapshot(`
			[
			  "tool spawnAgent "サブエージェントを始める: /root/reader" succeeded spawns /root/reader/succeeded",
			  "  assistant: Reading src.",
			  "  tool commandExecution "ls src" succeeded -> "main.ts\\n"",
			  "tool spawnAgent "サブエージェントを始める: /root/tester" succeeded spawns /root/tester/failed",
			  "  tool commandExecution "make test" succeeded -> "ok\\n"",
			  "tool wait "サブエージェントを待つ" succeeded",
			  "assistant: src/ has main.ts; the tests could not finish.",
			  "user(person): delegate",
			  "turn-end completed 2100ms",
			]
		`);
		expect(harness.entry(`${A}/a-say`)).toMatchObject({ parent: SPAWN_A });
	});

	it("follows each subagent from running to done or failed, and lists it in the background while it runs", () => {
		const states = new Map<string, string[]>();
		const tasks: string[] = [];
		delegated(undefined, (harness) => {
			for (const spawn of [SPAWN_A, SPAWN_B]) {
				const entry = harness.transcript.entries.find(
					(each) => each.id === spawn,
				);
				if (entry?.kind !== "tool" || entry.spawns === undefined) continue;
				const seen = states.get(spawn) ?? [];
				if (seen.at(-1) !== entry.spawns.state) seen.push(entry.spawns.state);
				states.set(spawn, seen);
			}
			const listed = harness.transcript.backgroundTasks
				.map((task) => task.id)
				.join(",");
			if (tasks.at(-1) !== listed) tasks.push(listed);
		});
		expect(states.get(SPAWN_A)).toEqual(["running", "succeeded"]);
		expect(states.get(SPAWN_B)).toEqual(["running", "failed"]);
		expect(tasks).toEqual(["", SPAWN_A, `${SPAWN_A},${SPAWN_B}`, SPAWN_B, ""]);
	});

	it("stops a subagent by interrupting its thread's turn, and takes the person's words when its thread does", () => {
		const lines = fixture("subagent-v2.handwritten.ndjson").map((line) =>
			line.replace(
				`"parentThreadId":"${MAIN}",`,
				`"parentThreadId":"${MAIN}","canAcceptDirectInput":true,`,
			),
		);
		const running = lines.findIndex(
			(line) => line.includes('"turn/started"') && line.includes("child-b-1"),
		);
		const harness = delegated(lines.slice(0, running + 1));
		expect(harness.entry(SPAWN_B)).toMatchObject({
			spawns: { takesMessages: true, state: "running" },
		});
		expect(
			harness.transcript.backgroundTasks.find((task) => task.id === SPAWN_B),
		).toMatchObject({ stoppable: true });
		const from = harness.written.length;
		harness.command({ kind: "stop-task", task: SPAWN_B });
		expect(harness.writesSince(from)).toEqual([
			{
				id: expect.any(Number),
				method: "turn/interrupt",
				params: { threadId: B, turnId: "child-b-1" },
			},
		]);
		harness.command({
			kind: "instruct",
			subagent: entryId(SPAWN_A),
			text: "look in lib/ too",
		});
		expect(harness.lastWrite()).toMatchObject({
			method: "turn/steer",
			params: { threadId: A, expectedTurnId: "child-a-1" },
		});
	});

	it("gives many parallel subagents a card each, whichever comes first of a thread's words and its call", () => {
		const count = 40;
		const thread = (n: number) =>
			`00000000-0000-7000-8000-${(0x100 + n).toString(16).padStart(12, "0")}`;
		const item = (
			threadId: string,
			phase: "started" | "completed",
			value: object,
		) =>
			JSON.stringify({
				method: `item/${phase}`,
				params: {
					threadId,
					turnId: threadId === MAIN ? "turn-2" : "child",
					[phase === "started" ? "startedAtMs" : "completedAtMs"]: 0,
					item: value,
				},
			});
		const childTurn = (threadId: string, status: "inProgress" | "completed") =>
			JSON.stringify({
				method: status === "inProgress" ? "turn/started" : "turn/completed",
				params: {
					threadId,
					turn: {
						id: "child",
						items: [],
						itemsView: "notLoaded",
						status,
						error: null,
						startedAt: 1790000000,
						completedAt: null,
						durationMs: null,
					},
				},
			});
		const message = (n: number) => ({
			type: "agentMessage",
			id: `say-${n}`,
			text: `helper ${n}`,
			phase: null,
			memoryCitation: null,
			delivery: null,
			questions: null,
		});
		const started = (n: number) => ({
			type: "subAgentActivity",
			id: `call_${n}`,
			kind: "started",
			agentThreadId: thread(n),
			agentPath: `/root/helper_${n}`,
		});
		// Every thread starts and speaks; its call comes after its words for
		// an even thread, before them for an odd one.
		const lines: string[] = [];
		for (let n = 0; n < count; n += 1) {
			if (n % 2 === 1)
				lines.push(
					item(MAIN, "started", started(n)),
					item(MAIN, "completed", started(n)),
				);
			lines.push(
				childTurn(thread(n), "inProgress"),
				item(thread(n), "completed", message(n)),
			);
		}
		for (let n = 0; n < count; n += 2)
			lines.push(
				item(MAIN, "started", started(n)),
				item(MAIN, "completed", started(n)),
			);
		const harness = delegated(lines);
		expect(harness.transcript.backgroundTasks).toHaveLength(count);
		for (let n = 0; n < count; n += 1)
			harness.receive(childTurn(thread(n), "completed"));
		expect(harness.transcript.backgroundTasks).toEqual([]);
		expect(
			outline(harness.transcript).filter((line) => line.includes("notice")),
		).toEqual([]);
		for (let n = 0; n < count; n += 1) {
			expect(harness.entry(`${thread(n)}/say-${n}`)).toMatchObject({
				parent: `${MAIN}/call_${n}`,
			});
			expect(harness.entry(`${MAIN}/call_${n}`)).toMatchObject({
				spawns: { label: `/root/helper_${n}`, state: "succeeded" },
			});
		}
	});

	it("rebuilds the same transcript from the journals and writes nothing", () => {
		const live = delegated();
		const replayed = new Harness();
		for (const line of live.written) {
			for (const event of replayed.adapter.sent(line).events)
				replayed.transcript = applyEvent(replayed.transcript, event);
		}
		for (const line of live.received) replayed.receive(line);
		expect(replayed.written).toEqual([]);
		expect(replayed.transcript).toEqual(live.transcript);
	});

	it("draws a resumed thread's past subagents from its history: done when it says so, else unknown, never running", () => {
		const harness = new Harness({ ...OPTIONS, resumeThreadId: MAIN });
		harness.start();
		const [initialize, account, start] = fixture(
			"handshake.handwritten.ndjson",
		);
		harness.receive(initialize!);
		harness.receive(account!);
		const opened = JSON.parse(start!) as {
			result: { thread: { turns: unknown[] } };
		};
		const activity = (id: string, kind: string, thread: string) => ({
			type: "subAgentActivity",
			id,
			kind,
			agentThreadId: thread,
			agentPath: thread === A ? "/root/reader" : "/root/tester",
		});
		opened.result.thread.turns = [
			{
				id: "old-turn",
				items: [
					activity("call_spawn_a", "started", A),
					activity("call_ask_a", "interacted", A),
					activity("subagent-completed-old", "completed", A),
					// Its turn failed: upstream says nothing of that here.
					activity("call_spawn_b", "started", B),
					// A multi-agent v1 spawn, running when it was recorded.
					{
						type: "collabAgentToolCall",
						id: "call_v1",
						tool: "spawnAgent",
						status: "completed",
						senderThreadId: MAIN,
						receiverThreadIds: [V1],
						prompt: "Look around.",
						model: null,
						reasoningEffort: null,
						agentsStates: { [V1]: { status: "running", message: null } },
					},
				],
				itemsView: "full",
				status: "completed",
				error: null,
				startedAt: null,
				completedAt: null,
				durationMs: 10,
			},
		];
		harness.receive(opened);
		expect(outline(harness.transcript)).toEqual([
			'tool spawnAgent "サブエージェントを始める: /root/reader" succeeded spawns /root/reader/succeeded',
			'tool sendMessage "サブエージェントにメッセージを送る: /root/reader" succeeded',
			'tool spawnAgent "サブエージェントを始める: /root/tester" succeeded spawns /root/tester/unknown',
			'tool spawnAgent "サブエージェントを始める: Look around." succeeded spawns subagent/unknown',
			"turn-end completed 10ms",
		]);
		expect(harness.transcript.backgroundTasks).toEqual([]);
	});

	describe("once the app-server that ran them is started again", () => {
		function restarted(): Harness {
			const lines = fixture("subagent-v2.handwritten.ndjson");
			const running = lines.findIndex(
				(line) => line.includes('"turn/started"') && line.includes("child-b-1"),
			);
			const harness = delegated(lines.slice(0, running + 1));
			expect(harness.transcript.backgroundTasks).toHaveLength(2);
			harness.receive(RESTART_MARK);
			return harness;
		}

		it("says of each subagent that was running that how it stands is unknown, and lists none", () => {
			const harness = restarted();
			expect(harness.entry(SPAWN_A)).toMatchObject({
				spawns: { state: "unknown" },
			});
			expect(harness.entry(SPAWN_B)).toMatchObject({
				spawns: { state: "unknown" },
			});
			expect(harness.transcript.backgroundTasks).toEqual([]);
		});

		it("says the same when the journal is read back after the restart", () => {
			const live = restarted();
			const replayed = new Harness();
			for (const line of live.written) {
				for (const event of replayed.adapter.sent(line).events)
					replayed.transcript = applyEvent(replayed.transcript, event);
			}
			for (const line of live.received) replayed.receive(line);
			expect(replayed.transcript.entries).toEqual(live.transcript.entries);
			expect(replayed.entry(SPAWN_A)).toMatchObject({
				spawns: { state: "unknown" },
			});
		});
	});

	it("says a subagent failed or was interrupted as its thread's turn was", () => {
		for (const status of ["failed", "interrupted"] as const) {
			const lines = fixture("subagent-v2.handwritten.ndjson").map((line) =>
				line.includes('"turn/completed"') && line.includes("child-a-1")
					? line.replace('"status":"completed"', `"status":"${status}"`)
					: line,
			);
			const harness = delegated(
				lines.filter((line) => !line.includes("subagent-completed")),
			);
			expect(harness.entry(SPAWN_A)).toMatchObject({
				spawns: { state: status },
			});
		}
	});
});
