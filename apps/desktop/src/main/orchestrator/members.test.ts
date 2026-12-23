import { escalationsShown } from "./boardWire.testKit.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { agentMarks, agentOfMarks } from "../../model/condition.js";
import { sessionId } from "../../model/ids.js";
import { knownItem } from "../../model/github.testKit.js";
import { stateWhy } from "../../model/taskState.js";
import { tasksIn } from "../../ipc/orchestratorBoard.testKit.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import { describe, expect, it } from "vitest";
import type { QuestionAsk } from "../../model/conversationReadings.js";
import { HANDOVER_MS } from "./handover.js";
import { TaskStore } from "./taskStore.js";
import {
	tasksFromJson,
	tasksJson,
} from "../../model/tasksStorage/current/file.js";
import { escalationState } from "../../model/escalations.js";
import { YES_REPLY } from "../../model/escalationKinds.js";
import { RECHECK_NOTE } from "./escalations.js";
import { troubleOpen } from "../../model/troubles.js";
import {
	observeAll,
	followed,
	readBack,
	ISSUE1,
	ORCH,
	WORKER,
	OTHER,
	tick,
	answerDeliveries,
	world,
	issue,
	REC,
	BODY,
	REVIEW_BODY,
	settle,
	asks,
	HERE,
} from "./orchestratorWorld.testKit.js";

describe("never swallowed: a DevHub bug is the person's, as a rule-based escalation", () => {
	describe("the primary member (Task.primary)", () => {
		it("sends the task's words to its primary, never to a secondary that worked or was bound later", () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "移行" });
			run.service.tasks.bindTask(task.id, [OTHER], "primary");
			run.service.tasks.bindTask(task.id, [WORKER], "secondary");
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			expect(run.store.task(task.id)!.primary).toBe(OTHER);
			expect(run.service.memberWords.instructMember(task.id, "続けて")).toBe(
				"live",
			);
			expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
			expect(run.to.some((one) => one.agent === OTHER)).toBe(true);
			expect(
				run.service.board.taskWire(run.store.task(task.id)!).primaryAgentId,
			).toBe(OTHER);
		});

		it("tells the leader at once when a task's agents have no primary, listing them with the verb to choose", async () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "移行" });
			run.service.tasks.bindTask(task.id, [WORKER, OTHER], "secondary");
			run.service.observe();
			await tick();
			const told = run.sent.join("\n");
			expect(told).toContain("start_member");
			expect(told).toContain(`%${String(task.id)} に動ける主担当がいません`);
			expect(told).toContain(`task primary ${String(task.id)} <agent>`);
			expect(told).toContain(`(${WORKER.slice(0, 8)})`);
			expect(told).toContain(`(${OTHER.slice(0, 8)})`);
			// Chosen: the words go to it.
			run.service.tasks.choosePrimary(task.id, WORKER);
			expect(run.service.memberWords.instructMember(task.id, "続けて")).toBe(
				"live",
			);
		});

		it("leaves the task with none when the primary is unbound, and never picks another", () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "移行" });
			run.service.tasks.bindTask(task.id, [WORKER], "primary");
			run.service.tasks.bindTask(task.id, [OTHER], "secondary");
			run.store.unbind(task.id, WORKER, run.clock.now);
			expect(run.store.task(task.id)!.primary).toBeUndefined();
			expect(run.service.tasks.pickAgent(task.id)).toBeUndefined();
		});

		it("tells the leader of a closed secondary (stale_members), with unbind and primary", () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "移行" });
			run.service.tasks.bindTask(task.id, [WORKER], "primary");
			run.service.tasks.bindTask(task.id, [OTHER], "secondary");
			run.agents.splice(
				run.agents.findIndex((agent) => agent.id === OTHER),
				1,
			);
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			run.service.observe();
			const rows = run.store
				.rows()
				.filter((one) => one.kind === "stale_members");
			expect(rows).toHaveLength(1);
			expect(rows[0]!.marks).toBe(OTHER);
			expect(rows[0]!.text).toContain(`task unbind ${String(task.id)} <agent>`);
		});

		it("routes an extension's message to an agent of a task to the task's primary (sendFromExtension), and leaves others' agents alone", () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "移行" });
			run.service.tasks.bindTask(task.id, [WORKER], "primary");
			run.service.tasks.bindTask(task.id, [OTHER], "secondary");
			expect(run.service.memberWords.extensionRecipient(OTHER)).toMatchObject({
				task: task.id,
				id: WORKER,
			});
			expect(
				run.service.memberWords.sendFromExtension(OTHER, "このコメントを見て"),
			).toBe(true);
			run.service.observe();
			expect(run.to.filter((one) => one.agent === OTHER)).toEqual([]);
			expect(
				run.to.some(
					(one) =>
						one.agent === WORKER && one.text.includes("このコメントを見て"),
				),
			).toBe(true);
			expect(run.service.memberWords.extensionRecipient(ORCH)).toBeUndefined();
			expect(run.service.memberWords.sendFromExtension(ORCH, "x")).toBe(false);
		});

		it("keeps the primary on the entry a resume takes (succeedTaskAgent): one entry, never the old one beside it", () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "移行" });
			run.service.tasks.bindTask(task.id, [WORKER], "primary");
			const next = run.service.tasks.succeedTaskAgent(task.id, WORKER, OTHER);
			expect(next.primary).toBe(OTHER);
			expect(next.agents.map((one) => one.agentId)).toEqual([OTHER]);
		});
	});
});

describe("the loop (docs/orchestrator.md, 「The loop」)", () => {
	describe("a member by its presence (holderOf: read off the open agents alone)", () => {
		const worker = followed(WORKER, { name: "fix", session: sessionId("s1") });
		const toMember = (run: ReturnType<typeof world>, words: string) =>
			run.to.filter((one) => one.agent === WORKER && one.text.includes(words));
		const listed = (run: ReturnType<typeof world>) =>
			run.agents.find((one) => one.id === WORKER) as { managed?: boolean };

		it("open but not followed (not managed): nothing typed, no member asked for, the words wait", async () => {
			const run = world({ worker: { status: "idle", managed: false } });
			const task = run.service.tasks.newTask({ title: "管理外" });
			run.service.tasks.bindTask(task.id, [WORKER], "primary");
			expect(run.service.memberWords.instructMember(task.id, "続けて")).toBe(
				"unfollowed",
			);
			run.service.observe();
			await tick();
			expect(toMember(run, "続けて")).toEqual([]);
			expect(run.store.task(task.id)?.instruction).toHaveLength(1);
			expect(asks(run, task.id).join("\n")).not.toContain("start_member");
			// It stands still and says so: the board row and task show.
			expect(run.service.states.all().get(task.id)).toEqual({
				kind: "waiting",
				on: { kind: "unfollowed" },
			});
			expect(
				tasksIn(run.service.board.wire(), "waiting").find(
					(one) => one.id === task.id,
				),
			).toMatchObject({
				state: { kind: "waiting", on: { kind: "unfollowed" } },
			});
		});

		it("is reached again once followed: the words that waited go, once", async () => {
			const run = world({ worker: { status: "idle", managed: false } });
			const task = run.service.tasks.newTask({ title: "戻った" });
			run.service.tasks.bindTask(task.id, [WORKER], "primary");
			expect(run.service.memberWords.instructMember(task.id, "続けて")).toBe(
				"unfollowed",
			);
			expect(toMember(run, "続けて")).toEqual([]);
			listed(run).managed = true;
			run.service.observe();
			await tick();
			run.service.observe();
			await tick();
			expect(toMember(run, "続けて")).toHaveLength(1);
			expect(run.store.task(task.id)?.instruction).toBeUndefined();
			expect(run.service.states.all().get(task.id)).not.toMatchObject({
				on: { kind: "unfollowed" },
			});
			// Passes after it: still once.
			for (let i = 0; i < 3; i += 1) {
				run.later(61_000);
				run.service.observe();
				await tick();
			}
			expect(toMember(run, "続けて")).toHaveLength(1);
		});

		it("in off, reads off, and nothing goes to the leader of it: the mode comes before it", async () => {
			const run = world({
				worker: { status: "idle", managed: false },
				mode: "off",
			});
			const task = run.service.tasks.newTask({ title: "管理外でオフ" });
			run.service.tasks.bindTask(task.id, [WORKER], "primary");
			run.service.observe();
			await tick();
			expect(run.service.states.all().get(task.id)).toEqual({
				kind: "waiting",
				on: { kind: "off" },
			});
			expect(
				tasksIn(run.service.board.wire(), "waiting").find(
					(one) => one.id === task.id,
				),
			).toMatchObject({
				state: { kind: "waiting", on: { kind: "off" } },
			});
			expect(asks(run, task.id)).toEqual([]);
		});

		it("is given its task's events once followed again: once, not on later passes", async () => {
			const run = world({ worker: { status: "idle", managed: false } });
			const task = run.service.tasks.newTask({
				title: "API整理",
				issue: ISSUE1,
			});
			run.service.tasks.bindTask(task.id, [WORKER], "primary");
			run.invariant.items = [
				issue({
					...knownItem(ISSUE1),
					title: "API整理",
					comments: { count: 0 },
				}),
			];
			run.later(1_000);
			run.invariant.items = [
				issue({
					...knownItem(ISSUE1),
					title: "API整理",
					comments: {
						count: 1,
						last: {
							author: "carol",
							devhub: false,
							mine: false,
						},
					},
				}),
			];
			run.later(1_000);
			await tick();
			expect(toMember(run, "carol のコメントがあります")).toEqual([]);
			listed(run).managed = true;
			for (let i = 0; i < 4; i += 1) {
				run.later(61_000);
				run.service.observe();
				await tick();
			}
			expect(toMember(run, "carol のコメントがあります")).toHaveLength(1);
		});

		it("closed (its agent not open): the leader is asked for a member", async () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "閉じた" });
			run.service.tasks.bindTask(task.id, [WORKER], "primary");
			// Closed, with no session to resume.
			run.agents.splice(
				run.agents.findIndex((one) => one.id === WORKER),
				1,
			);
			run.service.observe();
			await tick();
			expect(asks(run, task.id).join("\n")).toContain("start_member");
		});

		it("its member closed mid-turn (the agent leaves the roster), the task is never left: resumed on its session, and what cannot be resumed reaches the master as a trouble within one leader turn", async () => {
			for (const how of [
				"no session",
				"resume refused",
				"resumed, never seen",
				"leader busy",
			] as const) {
				const session = how === "no session" ? undefined : sessionId("s1");
				const run = world({
					worker: {
						status: "working",
						...(session === undefined ? {} : { session }),
					},
					resumeMember: () =>
						how === "resume refused"
							? Promise.reject(new Error("no such session"))
							: Promise.resolve(anAgentId("resumed")),
				});
				const task = run.service.tasks.newTask({ title: "落ちる" });
				run.service.tasks.bindTask(task.id, [WORKER], "primary");
				if (session !== undefined)
					observeAll(run, [followed(WORKER, { name: "fix", session })]);
				run.service.observe();
				await tick();
				// Closed mid-turn: its agent is gone from the roster.
				run.agents.splice(
					run.agents.findIndex((one) => one.id === WORKER),
					1,
				);
				const states: string[] = [];
				for (let pass = 0; pass < 8; pass += 1) {
					run.later(5 * 60_000);
					run.service.observe();
					await tick();
					// The leader's turns run and end, without settling it (busy
					// for the first half hour in one case).
					if (how !== "leader busy" || pass >= 5) {
						run.status(ORCH, "working");
						run.status(ORCH, "idle");
					} else run.status(ORCH, "working");
					states.push(run.service.states.all().get(task.id)?.kind ?? "-");
				}
				// Never 放置 at a pass: resumed (処理中), the leader asked (確認中),
				// then the master's (回答待ち).
				expect(states, how).not.toContain("neglected");
				expect(states.at(-1), how).toBe("answer");
				expect(
					run.service.troubles
						.all()
						.filter((one) => one.taskId === task.id && troubleOpen(one))
						.map((one) => one.blocking),
					how,
				).toEqual([true]);
				if (session !== undefined)
					expect(run.logs.join("\n"), how).toContain(
						"resume a1b2c3d4 with the event",
					);
			}
		});

		it("members whose programs all ended (the machine restarted) keep their tasks, and are told to go on as max_running lets them, none started anew", async () => {
			const started: string[] = [];
			const run = world({
				maxRunning: 1,
				resumeMember: ({ agentId }) => {
					started.push(agentId);
					return Promise.resolve(anAgentId("resumed"));
				},
			});
			for (const member of [WORKER, OTHER]) {
				const task = run.service.tasks.newTask({ title: `作業 ${member}` });
				run.service.tasks.bindTask(task.id, [member], "primary");
				run.status(member, "working");
			}
			await settle();
			const before = run.to.length;
			for (const member of [WORKER, OTHER]) {
				const at = run.agents.findIndex((one) => one.id === member);
				run.agents[at] = {
					...run.agents[at]!,
					status: "idle",
					asleep: true,
					lastTurn: { outcome: "interrupted" },
				};
			}
			run.service.observe();
			await settle();
			const told = () =>
				run.to
					.slice(before)
					.map((one) => one.agent)
					.filter((agent) => agent === WORKER || agent === OTHER);
			expect(told()).toHaveLength(1);
			const [first] = told();
			// It works, then stops for good: the slot is the other's.
			run.status(first!, "working");
			await settle();
			expect(told()).toEqual([first]);
			expect(started).toEqual([]);
			expect(
				run.store.tasks().map((task) => task.agents.map((one) => one.agentId)),
			).toEqual([[WORKER], [OTHER]]);
		});

		it("is the same reading for a terminal: one open holds its task from the first pass, and takes nothing", () => {
			const first = world({ worker: { status: "idle", presentation: "tui" } });
			const task = first.service.tasks.newTask({ title: "端末" });
			first.store.bind(
				task.id,
				[{ agentId: WORKER, name: "agent w" }],
				0,
				"primary",
			);
			const run = world({
				worker: { status: "idle", presentation: "tui" },
				store: TaskStore.inMemory(first.store.file),
			});
			expect(() =>
				run.service.memberWords.instructMember(task.id, "続けて"),
			).toThrow(/^%\d+ のメンバーへの言葉は届けられません/u);
			expect(run.service.states.all().get(task.id)).toMatchObject({
				kind: "waiting",
				on: { kind: "terminal" },
			});
		});

		it("is not changed by an observe, nor by a restart through the JSON store: a followed member takes the words from the first pass, once", async () => {
			const first = world();
			const task = first.service.tasks.newTask({ title: "再起動" });
			first.service.tasks.bindTask(task.id, [WORKER], "primary");
			observeAll(first, [worker]);
			const holder = () => first.service.members.taskHeldBy(WORKER);
			const before = holder();
			observeAll(first, [worker]);
			first.store.observe([], () => HERE, first.clock.now, new Set([WORKER]));
			expect(holder()).toEqual(before);
			// DevHub again, on the store read back: no observe yet.
			const run = world({
				store: TaskStore.inMemory(
					tasksFromJson(
						JSON.parse(JSON.stringify(tasksJson(first.store.file))),
					),
				),
			});
			expect(run.service.members.taskHeldBy(WORKER)).toEqual(before);
			expect(run.service.memberWords.instructMember(task.id, "続けて")).toBe(
				"live",
			);
			run.service.observe();
			await tick();
			run.service.observe();
			await tick();
			expect(toMember(run, "続けて")).toHaveLength(1);
			expect(asks(run, task.id).join("\n")).not.toContain("start_member");
		});

		it("closed before the open agents' sessions are read (a launch): nothing resumed, no member asked for, until they are", async () => {
			let read = false;
			const first = world();
			const task = first.service.tasks.newTask({ title: "起動直後" });
			first.service.tasks.bindTask(task.id, [WORKER], "primary");
			observeAll(first, [worker]);
			const run = world({
				store: TaskStore.inMemory(first.store.file),
				leaderUnlisted: false,
				sessionsRead: () => read,
			});
			run.agents.splice(
				run.agents.findIndex((one) => one.id === WORKER),
				1,
			);
			expect(run.service.memberWords.instructMember(task.id, "続けて")).toBe(
				"sessionsNotRead",
			);
			run.service.observe();
			expect(asks(run, task.id).join("\n")).not.toContain("start_member");
			// What the pass before it was gone sent it is over.
			await tick();
			run.later(HANDOVER_MS);
			// The words are not on their way: what the board says is waited for
			// is the reading, not the member's taking them.
			expect(run.service.states.all().get(task.id)).toEqual({
				kind: "neglected",
				on: { kind: "sessions" },
			});
			read = true;
			expect(run.service.memberWords.instructMember(task.id, "もう一度")).toBe(
				"resumable",
			);
		});

		it("closed with something in the way of its resume (the fact the board's pill reads): not resumed, and the leader is told it has no member, with what is in the way", async () => {
			const run = world();
			const task = run.service.tasks.newTask({
				title: "元のリポジトリが消えた",
			});
			run.service.tasks.bindTask(task.id, [WORKER], "primary");
			observeAll(run, [worker]);
			run.agents.splice(
				run.agents.findIndex((one) => one.id === WORKER),
				1,
			);
			observeAll(run, []);
			run.service.members.setResumeObstacles(
				new Map([
					[
						WORKER,
						{ kind: "clone_unknown", folder: "/src/app_128", clones: [] },
					],
				]),
			);
			// The same fact, for the board and for the loop.
			expect(
				run.service.board
					.taskWire(run.store.task(task.id)!)
					.agents.find((one) => one.agentId === WORKER),
			).toMatchObject({
				resumable: false,
				obstacle: { kind: "clone_unknown" },
			});
			expect(run.service.memberWords.instructMember(task.id, "もう一度")).toBe(
				"none",
			);
			run.service.observe();
			await tick();
			const told = asks(run, task.id).join("\n");
			expect(told).toContain("start_member");
			expect(told).toContain(
				"- 主担当 fix は再開できません: ワークツリー app_128 は削除済みで、作り直す元のリポジトリが見つかりません。元のリポジトリをワークスペースとして開くと再開できます。",
			);

			// Read again with nothing in the way: resumable again.
			run.service.members.setResumeObstacles(new Map());
			expect(run.service.memberWords.instructMember(task.id, "三度目")).toBe(
				"resumable",
			);
		});
	});
});

describe("a terminal agent", () => {
	it("is never bound to a task: DevHub cannot read what its turns did", () => {
		const run = world({ worker: { status: "idle", presentation: "tui" } });
		const task = run.service.tasks.newTask({ title: "移行" });
		expect(() =>
			run.service.tasks.bindTask(task.id, [WORKER], "primary"),
		).toThrow(
			/を %1 に付けていません: ターミナル \(TUI\) のエージェントは Orchestrator の管理下に置けません/u,
		);
		expect(run.store.task(task.id)!.agents).toEqual([]);
	});

	it("bound from before, holds its task 待機 (ターミナルのエージェント): nothing goes to it, nor to the leader about it, however long; the question on it stands however long (as any other)", async () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		const asked = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "トークン",
			markdown: BODY,
		});
		// Bound before a terminal was refused (the store kept it).
		run.store.bind(
			task.id,
			[{ agentId: WORKER, name: "agent w" }],
			0,
			"primary",
		);
		run.to.length = 0;
		for (let pass = 0; pass < 4; pass++) {
			run.later(60 * 60_000);
			run.service.observe();
			await tick();
		}
		expect(run.service.states.all().get(task.id)).toEqual({
			kind: "waiting",
			on: { kind: "terminal" },
		});
		expect(
			tasksIn(run.service.board.wire(), "waiting").find(
				(one) => one.id === task.id,
			),
		).toMatchObject({
			state: { kind: "waiting", on: { kind: "terminal" } },
		});
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		// The leader is told nothing of it (the plan's review is of every task).
		expect(
			run.to.filter(
				(one) =>
					one.agent !== WORKER && one.text.includes(`%${String(task.id)}`),
			),
		).toEqual([]);
		expect(run.commands).toEqual([]);
		expect(run.service.escalations.byId(asked.id)?.withdrawn).toBeUndefined();
	});

	it("bound from before, gives the person's answer to the question on its task to a leader turn about the task, like every answer: nothing goes to the terminal", async () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		const asked = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			options: ["済ませた", "できない"],
			recommendation: { ...REC, option: "済ませた" },
			taskId: task.id,
			title: "鍵",
			markdown: BODY,
		});
		await tick();
		run.store.bind(
			task.id,
			[{ agentId: WORKER, name: "agent w" }],
			0,
			"primary",
		);
		run.to.length = 0;
		run.service.observe();
		await tick();
		await run.service.answers.give(asked.id, "済ませた", "済ませた");
		await tick();
		expect(run.store.task(task.id)?.escalationAnswers).toMatchObject([
			{ escalation: asked.id },
		]);
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
	});

	it("bound from before, takes a question raised for its task (its answer is a leader turn's, never the terminal's)", async () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		run.store.bind(
			task.id,
			[{ agentId: WORKER, name: "agent w" }],
			0,
			"primary",
		);
		const asked = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "トークン",
			markdown: BODY,
		});
		await tick();
		expect(escalationState(run.service.escalations.byId(asked.id)!)).toBe(
			"open",
		);
	});

	it("bound from before, says on the board that an instruction kept for it waits, and its working screen is not 処理中", () => {
		const run = world({
			managed: true,
			worker: { status: "working", presentation: "tui" },
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		// Words kept for a member before any was bound: the leader's (the
		// master's go to the leader then).
		run.service.memberWords.instructMember(task.id, "テストを足して");
		run.store.bind(
			task.id,
			[{ agentId: WORKER, name: "agent w" }],
			0,
			"primary",
		);
		run.service.observe();
		expect(run.service.states.all().get(task.id)).toEqual({
			kind: "waiting",
			on: { kind: "terminal" },
		});
		expect(
			tasksIn(run.service.board.wire(), "waiting").find(
				(one) => one.id === task.id,
			),
		).toMatchObject({
			state: { kind: "waiting", on: { kind: "terminal" } },
			instructionHeld: true,
		});
		expect(stateWhy(run.service.board.taskWire(run.store.task(task.id)!))).toBe(
			"ターミナルのエージェント · 保留中の指示あり",
		);
		expect(run.store.task(task.id)!.instruction).toHaveLength(1);
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
	});

	it("bound from before, refuses words for its task at the door: the person's, the leader's; an answer goes to a leader turn as every answer", async () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		const asked = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "トークン",
			markdown: BODY,
		});
		await tick();
		run.store.bind(
			task.id,
			[{ agentId: WORKER, name: "agent w" }],
			0,
			"primary",
		);
		const refused =
			/^%1 の(指示|メンバーへの言葉)は届けられません: このタスクの agent \(agent \w+\) はターミナル \(TUI\) で動いています。伝えることは、そのターミナルに直接入力してください \(タスクの指示にはなりません\)。DevHub に任せるなら GUI のあるプロファイルで起動し直してください \(agent new、task bind\)。何も変えていません。$/u;
		// The leader is not pointed at the terminal: typing in it is the person's.
		const refusedLeader =
			/^%1 のメンバーへの言葉は届けられません: このタスクは人がターミナル \(TUI\) で進めています。リーダーからは何も送らず、人が GUI で起動し直すのを待ってください。何も変えていません。$/u;
		expect(() =>
			run.service.memberWords.instruct(task.id, "テストを足して"),
		).toThrow(refused);
		expect(() =>
			run.service.memberWords.instructMember(task.id, "続けて"),
		).toThrow(refusedLeader);
		expect(() =>
			run.service.memberWords.instructMember(task.id, "続けて"),
		).not.toThrow(/agent send/u);
		// On the board: only the person answers it, and their answer is a
		// leader turn's.
		await expect(
			run.service.answers.answerFor(asked.id, YES_REPLY, {
				agentId: ORCH,
				reason: "r",
			}),
		).rejects.toThrow(/答えるのはマスターだけです/u);
		expect(run.store.task(task.id)!.instruction).toBeUndefined();
		await run.service.answers.give(asked.id, YES_REPLY, YES_REPLY);
		await tick();
		expect(run.store.task(task.id)?.escalationAnswers).toMatchObject([
			{ escalation: asked.id },
		]);
	});

	it("bound from before, takes a done report and a trouble: 「完了」 closes the task, the re-check withdraws the report but not the trouble", async () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		run.store.bind(
			task.id,
			[{ agentId: WORKER, name: "agent w" }],
			0,
			"primary",
		);
		const report = (await run.service.endings.finishTask(task.id, {
			markdown: REVIEW_BODY,
		}))!.escalation!;
		expect(report.kind).toBe("done");
		run.service.observe();
		expect(run.service.escalations.byId(report.id)?.withdrawn).toBeUndefined();
		run.service.escalations.recheck();
		expect(run.service.escalations.byId(report.id)?.withdrawn?.note).toBe(
			RECHECK_NOTE,
		);
		// A trouble (`devhub --tell trouble new --blocking`): no re-check takes it.
		const trouble = run.service.troubles.fileTrouble({
			taskId: task.id,
			blocking: true,
			title: "不具合",
			markdown: BODY,
			origin: "leader",
		});
		run.later(61 * 60_000);
		run.service.escalations.recheck();
		expect(troubleOpen(run.service.troubles.trouble(trouble.id)!)).toBe(true);
		run.service.troubles.handleTrouble(trouble.id, "close");
		const again = (await run.service.endings.finishTask(task.id, {
			markdown: REVIEW_BODY,
		}))!.escalation!;
		await run.service.answers.give(again.id, "完了", "完了");
		await tick();
		expect(run.service.taskFinished(task.id)).toBe(true);
	});

	it("bound from before, gives 「直してほしい」 on its done report to a leader turn about the task", async () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		run.store.bind(
			task.id,
			[{ agentId: WORKER, name: "agent w" }],
			0,
			"primary",
		);
		const report = (await run.service.endings.finishTask(task.id, {
			markdown: REVIEW_BODY,
		}))!.escalation!;
		run.service.observe();
		await run.service.answers.give(report.id, "直してほしい", "直してほしい");
		await tick();
		// The leader's turn on the untasked agent over: the answer goes.
		run.routerDone();
		await tick();
		expect(answerDeliveries(run, report.id)).toHaveLength(1);
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		expect(run.store.task(task.id)?.done).toBeUndefined();
	});

	it("stopped, lets its task go on as any other: the next agent is a GUI one", async () => {
		const run = world({
			managed: true,
			worker: { status: "idle", presentation: "tui" },
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		run.store.bind(
			task.id,
			[{ agentId: WORKER, name: "agent w" }],
			0,
			"primary",
		);
		run.service.observe();
		expect(run.service.states.all().get(task.id)).toMatchObject({
			kind: "waiting",
			on: { kind: "terminal" },
		});
		run.agents.splice(
			run.agents.findIndex((one) => one.id === WORKER),
			1,
		);
		run.service.observe();
		await tick();
		expect(run.service.states.all().get(task.id)).not.toMatchObject({
			on: { kind: "terminal" },
		});
	});
});

describe("an agent going on with a member's session from the window, before observe takes the record to it (recordTakes)", () => {
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	const NEXT = anAgentId("b0b00000-0000-4000-8000-000000000000");
	const ASK: QuestionAsk = {
		request: "q1",
		questions: [
			{
				id: "方式",
				header: "方式",
				text: "どちらで?",
				options: [
					{ label: "一括", description: "一度に", preview: undefined },
					{ label: "段階", description: "少しずつ", preview: undefined },
				],
				multiSelect: false,
				allowsOther: true,
			},
		],
	};
	/**
	 * Task bound to WORKER on session s-1; WORKER closes and B continues
	 * s-1 from the window (managed: adopted). No save has run since, so
	 * the record still names WORKER.
	 */
	const setup = (ports: Partial<OrchestratorServicePorts> = {}) => {
		const run = world({ ports });
		const task = run.service.tasks.newTask({ title: "続き" });
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		observeAll(run, [followed(WORKER, { session: sessionId("s-1") })]);
		run.agents.splice(
			run.agents.findIndex((one) => one.id === WORKER),
			1,
		);
		run.agents.push({
			id: NEXT,
			name: "B",
			workspaceId: "w",
			status: "idle",
			close: "idle",
			presentation: "gui",
			managed: true,
			kind: "claude",
			session: sessionId("s-1"),
		});
		return { run, task };
	};

	it("counts B's turn for the task: in progress, and no nag goes out while it works", async () => {
		const { run, task } = setup();
		run.status(NEXT, "working");
		for (let i = 0; i < 3; i += 1) {
			run.later(61_000);
			await settle();
		}
		expect(run.store.task(task.id)?.agents[0]?.agentId).toBe(WORKER);
		expect(run.service.states.all().get(task.id)?.kind).toBe("processing");
		expect(
			run.to.filter((one) => one.text.includes("が止まっています")),
		).toEqual([]);
	});

	it("keeps the person's direct talk with B on the record that takes it: held, said once, ended", () => {
		const { run, task } = setup();
		expect(run.service.directTalk.setDirectTalk(NEXT, true)).toBeDefined();
		expect(run.service.directTalk.isDirectTalk(NEXT)).toBe(true);
		expect(run.store.task(task.id)?.agents[0]?.directTalk).toBeDefined();
		// Already in it: nothing said again.
		expect(run.service.directTalk.setDirectTalk(NEXT, true)).toBeUndefined();
		run.service.directTalk.setDirectTalk(NEXT, false);
		expect(run.service.directTalk.isDirectTalk(NEXT)).toBe(false);
		expect(run.store.task(task.id)?.agents[0]?.directTalk).toBeUndefined();
	});

	it("gives B's question, one DevHub cannot decline, to the leader as the task's member's", async () => {
		const { run, task } = setup({
			declineQuestion: () => Promise.reject(new Error("no such request")),
		});
		run.status(NEXT, "working");
		await tick();
		const agent = run.agents.find((one) => one.id === NEXT) as {
			question?: unknown;
		};
		agent.question = ASK;
		run.status(NEXT, "waiting");
		await tick();
		run.later(61_000);
		await settle();
		const lines = run.sent.filter((one) => one.includes("[member.question]"));
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain(`%${String(task.id)}`);
		expect(
			run.to.filter((one) => one.text.includes("が止まっています")),
		).toEqual([]);
	});
});

describe("a member that takes nothing written to it and says nothing", () => {
	// Words never taken are a blocking trouble on the task
	// (docs/orchestrator.md, "困りごと"): DevHub could not reach its member.
	const untaken = (on: ReturnType<typeof world>) =>
		on.service.troubles
			.all()
			.filter(
				(one) => troubleOpen(one) && one.condition?.kind === "words_untaken",
			);

	it("is a blocking trouble on its task after 10 minutes: one while it stands, across a restart and the hour; over once it takes them, a new silence raises a new one", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "黙る" });
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		const agent = run.agents.find((one) => one.id === WORKER) as {
			silentSince?: number;
			/** Words written to it untaken, as the app reads a silent one (`AgentInjection.coming`). */
			sending?: boolean;
		};
		agent.silentSince = run.clock.now;
		agent.sending = true;
		run.status(WORKER, "working");
		run.later(9 * 60_000);
		expect(untaken(run)).toEqual([]);
		run.later(61_000);
		run.later(61_000);
		expect(untaken(run)).toHaveLength(1);
		const [row] = untaken(run);
		expect(row).toMatchObject({
			taskId: task.id,
			blocking: true,
			origin: "devhub",
			condition: { marks: agentMarks(WORKER) },
		});
		expect(row!.title).toContain("agent a1 が");
		expect(row!.title).toContain("10 分取らない");
		expect(row!.markdown).toContain("黙り始めた時刻");
		// Still silent: the same one.
		run.later(61_000);
		expect(untaken(run).map((one) => one.id)).toEqual([row!.id]);
		// A restart, and the hour: the same one.
		const again = world({
			store: readBack(run),
			start: run.clock.now,
			worker: {
				status: "working",
				silentSince: run.clock.now - 11 * 60_000,
				sending: true,
			},
		});
		const relaunched = again.agents.find((one) => one.id === WORKER) as {
			silentSince?: number;
			sending?: boolean;
		};
		again.later(61_000);
		again.later(61 * 60_000);
		expect(untaken(again).map((one) => one.id)).toEqual([row!.id]);
		// It takes the words: the report is over by itself. A new silence:
		// raised anew at its 10 minutes.
		delete relaunched.silentSince;
		delete relaunched.sending;
		again.later(61_000);
		expect(untaken(again)).toEqual([]);
		expect(again.service.troubles.trouble(row!.id)?.handled?.how).toBe("over");
		relaunched.silentSince = again.clock.now;
		relaunched.sending = true;
		again.later(10 * 60_000);
		again.later(61_000);
		expect(untaken(again)).toHaveLength(1);
		expect(untaken(again)[0]!.id).not.toBe(row!.id);
	});

	it("is raised by the pass, never by a read: the board's moment and the task states write nothing", () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "黙る" });
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		const agent = run.agents.find((one) => one.id === WORKER) as {
			silentSince?: number;
		};
		// Silent past its 10 minutes, no pass since.
		agent.silentSince = run.clock.now - 11 * 60_000;
		const before = JSON.stringify(run.store.file);
		run.service.states.all();
		run.service.board.wire();
		escalationsShown(run.service);
		run.service.troubles.all();
		expect(JSON.stringify(run.store.file)).toBe(before);
		run.service.observe();
		expect(untaken(run)).toHaveLength(1);
	});

	it("handled while the silence lasts: raised again at the next pass, under a new number", () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "黙る" });
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		const agent = run.agents.find((one) => one.id === WORKER) as {
			silentSince?: number;
		};
		agent.silentSince = run.clock.now;
		run.status(WORKER, "working");
		run.later(10 * 60_000);
		run.later(61_000);
		const [row] = untaken(run);
		expect(row).toBeDefined();
		run.service.troubles.handleTrouble(row!.id, "close");
		run.later(61_000);
		const [fresh] = untaken(run);
		expect(fresh?.id).toBeGreaterThan(row!.id);
		expect(fresh?.taskId).toBe(task.id);
	});

	it("raises each silent member of a task, not only the first: one each, both on the task", () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "二人とも黙る" });
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		run.service.tasks.bindTask(task.id, [OTHER], "secondary");
		for (const id of [WORKER, OTHER]) {
			const agent = run.agents.find((one) => one.id === id) as {
				silentSince?: number;
			};
			agent.silentSince = run.clock.now;
			run.status(id, "working");
		}
		run.later(10 * 60_000);
		run.later(61_000);
		const rows = untaken(run);
		expect(
			rows.map((one) => agentOfMarks(one.condition!.marks)).sort(),
		).toEqual([OTHER, WORKER].sort());
		expect(rows.map((one) => one.taskId)).toEqual([task.id, task.id]);
	});
});
