import { nodeIn } from "./taskStore.testKit.js";
import { loopTurn, nextMoment } from "../../model/waiting.testKit.js";
import { escalationsShown, taskWireOf } from "./boardWire.testKit.js";
import { linkId } from "../../model/github.js";
import { itemAt, knownItem, pullState } from "../../model/github.testKit.js";
import { agentTask } from "../../ipc/boardReading.js";
import { taskStateWords } from "../../model/taskState.js";
import { describe, expect, it, vi } from "vitest";
import {
	assignmentWorkflows,
	noticesOf,
	forMemberOf,
	memberKeys,
	readBack,
	ISSUE1,
	ORCH,
	WORKER,
	ISSUE_URL,
	withPulls,
	world,
	issue,
	issueAt,
	ISSUE_9_ELSEWHERE,
	BODY,
	H,
	MIN,
	taskWithMember,
	toldTo,
	agentIn,
	issueTask,
} from "./orchestratorWorld.testKit.js";
import { aPermissionAsk } from "../../model/conversation.testKit.js";

describe("the invariant", () => {
	it("notifies the leader once about an assigned Issue until it is tracked", async () => {
		const run = world({ items: [] });
		run.invariant.items = [issue(), issue()];
		run.later(61_000);
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		expect(run.store.tasks()).toHaveLength(0);
		const notices = () =>
			run.service.events
				.recent(100)
				.flatMap(({ event }) =>
					event.type === "devhub.untracked_issues" ? [event.text] : [],
				);
		expect(notices()).toEqual([expect.stringContaining(ISSUE_URL)]);
		issueTask(run);
		run.later(61_000);
		await nextMoment();
		expect(notices()).toHaveLength(1);
	});

	it("follows an Issue GitHub gives another name: its task is found by both, and two tasks on it are both kept and said once", async () => {
		const OLD = "https://github.com/acme/old/issues/123";
		const run = world({ items: [] });
		const lines = (type: string) =>
			run.service.events
				.recent(100)
				.flatMap(({ event }) =>
					event.type === type && "text" in event ? [event.text] : [],
				);
		const one = run.service.tasks.newTask({
			title: "旧名",
			issue: itemAt(OLD),
		});
		// Before GitHub answered for the old name, it is another item.
		const two = run.service.tasks.newTask({
			title: "新名",
			issue: itemAt(ISSUE_URL),
		});
		run.invariant.items = [issue()];
		run.invariant.renamed.set(linkId(OLD), itemAt(ISSUE_URL));
		run.service.githubPolled();
		await nextMoment();
		expect(run.store.tasks().map((task) => [task.id, task.issue])).toEqual([
			[one.id, itemAt(ISSUE_URL)],
			[two.id, itemAt(ISSUE_URL)],
		]);
		expect(lines("devhub.links_changed")).toEqual([
			expect.stringContaining("acme/old#123 は GitHub で acme/app#123"),
		]);
		expect(lines("devhub.shared_issue")).toEqual([
			expect.stringMatching(/^[^\n]*2 つ以上開いている \(GitHub で/u),
		]);
		expect(lines("devhub.shared_issue")).toEqual([
			expect.stringContaining(
				`${ISSUE_URL}: %${String(one.number)}「旧名」、%${String(two.number)}「新名」`,
			),
		]);
		expect(() =>
			run.service.tasks.newTask({ title: "また", issue: itemAt(OLD) }),
		).toThrow(
			new RegExp(`はもう %${String(one.number)}「旧名」 のものです`, "u"),
		);
		run.later(61_000);
		await nextMoment();
		expect(lines("devhub.shared_issue")).toHaveLength(1);
	});

	it("tells an Agent started on an Issue the name GitHub gives it now, and only that one", () => {
		const OLD = "https://github.com/acme/old/issues/123";
		const agentItemRenamed = vi.fn();
		const run = world({ items: [], ports: { agentItemRenamed } });
		Object.assign(agentIn(run, WORKER), { meta: { issue: OLD } });
		run.invariant.renamed.set(linkId(OLD), itemAt(ISSUE_URL));
		run.service.githubPolled();
		expect(agentItemRenamed.mock.calls).toEqual([[WORKER, ISSUE_URL]]);
	});

	it("after a restart, nothing is said twice: an assigned Issue still untracked is not brought up again", async () => {
		const untracked = (run: ReturnType<typeof world>) =>
			run.service.events
				.recent(100)
				.flatMap(({ event }) =>
					event.type === "devhub.untracked_issues" ? [event.text] : [],
				);
		const first = world({ items: [] });
		first.invariant.items = [issue()];
		first.later(61_000);
		await nextMoment();
		expect(untracked(first)).toEqual([expect.stringContaining(ISSUE_URL)]);
		// Said: counted once the router's turn on it is over.
		first.routerDone();
		await nextMoment();
		const run = world({
			items: [],
			store: readBack(first),
			start: first.clock.now(),
		});
		run.invariant.items = [issue()];
		run.later(61_000);
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		expect(untracked(run)).toEqual([]);
		// No longer assigned, then assigned again: a new condition, said.
		run.invariant.items = [];
		run.later(61_000);
		await nextMoment();
		run.invariant.items = [issue()];
		run.later(61_000);
		await nextMoment();
		expect(untracked(run)).toEqual([expect.stringContaining(ISSUE_URL)]);
	});

	it("does not make a task for an item a task's lane set already covers (a pull request under its Issue)", () => {
		const PR = "https://github.com/acme/app/pull/5";
		const run = world({ items: [] });
		issueTask(run);
		run.invariant.items = [
			issue({ related: [itemAt(PR)] }),
			knownItem(PR, {
				title: "fix",
				assignedToMe: true,
				boards: [{ ref: "acme/7", lane: "Todo" }],
			}),
		];
		run.later(61_000);
		expect(run.store.tasks()).toHaveLength(1);
	});

	it("does not make a task for a pull request of mine under an Issue: only roots start a task", () => {
		const PR = "https://github.com/acme/app/pull/5";
		const run = world({ items: [] });
		run.invariant.items = [
			issue({
				assignedToMe: false,
				assignees: ["carol"],
				related: [itemAt(PR)],
			}),
			knownItem(PR, {
				title: "fix",
				assignedToMe: true,
				boards: [{ ref: "acme/7", lane: "Todo" }],
				related: [itemAt(ISSUE_URL)],
			}),
		];
		run.later(61_000);
		expect(run.store.tasks()).toHaveLength(0);
	});

	it("keeps the task when its item is unassigned later and its workflow says such an Issue waits: 待機 under the state's name, never nagged", () => {
		const run = world({ items: [], workflows: assignmentWorkflows });
		run.invariant.items = [issue()];
		run.later(61_000);
		const task = issueTask(run);
		run.invariant.items = [
			issue({ assignedToMe: false, assignees: ["carol"] }),
		];
		run.sent.length = 0;
		run.later(61_000);
		run.later(61_000);
		expect(run.store.tasks().map((one) => one.id)).toEqual([task!.id]);
		const wire = taskWireOf(run, task!.id);
		expect(wire.cardsHold).toBe("担当が他の人");
		expect(taskStateWords(wire.state)).toBe("待機 (担当が他の人)");
		expect(wire.workflow).toMatchObject({
			reading: {
				kind: "matched",
				state: {
					name: "担当が他の人",
					work: "paused",
				},
			},
		});
		// The card itself is open: nothing of it says whose it is.
		expect(wire.issue?.state).toBe("open");
		expect(
			run.sent.some((one) =>
				one.startsWith(`[task.notice] %${String(task.number)}`),
			),
		).toBe(false);
	});

	it("holds nothing by assignment without a workflow, or in a workflow that does not ask: someone else's Issue and an unassigned one are driven", () => {
		const anyOpen = {
			"acme/7": [
				{
					name: "work",
					work: "active" as const,
					when: [{ fact: "issue.state" as const, equals: "open" }],
				},
			],
		};
		for (const workflows of [undefined, anyOpen])
			for (const assignees of [["carol"], []]) {
				const run = world({
					items: [issue({ assignedToMe: false, assignees })],
					...(workflows === undefined ? {} : { workflows }),
				});
				const task = issueTask(run);
				run.service.observe();
				const wire = taskWireOf(run, task.id);
				expect(wire.cardsHold).toBeUndefined();
				expect(wire.state.kind).not.toBe("waiting");
				expect(wire.issue?.state).toBe("open");
				if (workflows !== undefined)
					expect(wire.workflow).toMatchObject({
						reading: {
							kind: "matched",
							state: {
								name: "work",
								work: "active",
							},
						},
					});
			}
	});

	it("says a task matching no state as workflow_unmatched whoever is assigned: an Issue nobody or someone else holds is no exception", () => {
		const mineOnly = {
			"acme/7": [
				{
					name: "work",
					work: "active" as const,
					when: [
						{ fact: "issue.state" as const, equals: "open" },
						{ fact: "issue.assigned_to_me" as const, equals: true },
					],
				},
			],
		};
		const run = world({
			workflows: mineOnly,
			items: [issue({ assignedToMe: false, assignees: ["carol"] })],
		});
		const task = issueTask(run);
		run.later(61_000);
		run.later(61_000);
		const wire = taskWireOf(run, task.id);
		expect(wire.workflow).toMatchObject({ reading: { kind: "unmatched" } });
		expect(wire.cardsHold).toBeUndefined();
		expect(noticesOf(run, task.id).map((one) => one.kind)).toContain(
			"workflow_unmatched",
		);
	});

	it.each(["full", "saving"] as const)(
		"records failing CI on an unassigned task as its event, and asks the leader for a member naming it, in %s",
		async (mode) => {
			const PR = "https://github.com/acme/app/pull/42";
			const run = world();
			run.service.modes.setMode(mode);
			await nextMoment();
			withPulls(run, issueTask(run, ISSUE1), [PR]);
			run.invariant.items = [
				issueAt(ISSUE1),
				knownItem(PR, {
					title: "決済",
					assignedToMe: true,
					pull: pullState({
						awaiting: 0,
						checks: "failing",
						additions: 1,
						deletions: 1,
					}),
				}),
			];
			run.later(61_000);
			await nextMoment();
			const task = run.store.tasks()[0]!;
			expect(memberKeys(run, task.id)).toEqual([
				expect.stringMatching(/^ci_failing /u),
			]);
			const ask = run.sent.find((one) => one.startsWith("[task.notice]"));
			expect(ask).toContain("CI が失敗しています");
			// Waiting for a member: never delivered to anyone yet.
			expect(forMemberOf(run, task.id)[0]!.rungs).toBeUndefined();
		},
	);

	it("asks for a task for a managed agent on none, and shows it on its row", async () => {
		const run = world({ managed: true });
		expect(run.service.board.wire().agentStates[WORKER]).toEqual({
			needsAction: "agent_untasked",
		});
		const task = taskWithMember(run, { title: "A" });
		run.service.observe();
		// Bound and idle: the loop nagged it (a member's run on its way).
		expect(run.service.board.wire().agentStates[WORKER]).toEqual({
			taskId: task.id,
			canDirectTalk: true,
		});
		expect(agentTask(run.service.board.wire(), WORKER)?.state).toEqual({
			kind: "processing",
		});
		expect(
			run.service.board.status({ kind: "agent", agentId: WORKER }),
		).toMatchObject({
			subject: "agent",
			task: { id: task.id },
		});
	});

	describe("states, each a row of the ledger", () => {
		const said = (run: ReturnType<typeof world>, type: string) =>
			run.service.events
				.recent(500)
				.filter((one) => one.event.type === type && one.fate === "delivered")
				.length;

		it("says a state raised while off once it is on, though DevHub restarted in between: a line held is not said", () => {
			const run = world({ managed: true, mode: "off" });
			for (let pass = 0; pass < 3; pass++) run.later(61_000);
			expect(said(run, "agent.untasked")).toBe(0);
			const again = world({
				managed: true,
				mode: "off",
				store: readBack(run),
				start: run.clock.now(),
			});
			again.later(61_000);
			again.service.modes.setMode("full");
			for (let pass = 0; pass < 3; pass++) again.later(61_000);
			expect(said(again, "agent.untasked")).toBe(1);
		});

		it("while off a due row is not even dispatched (no queue, nothing dropped), and stays due uncounted; turning on says it once and counts it", () => {
			const run = world({ managed: true, mode: "off" });
			for (let pass = 0; pass < 3; pass++) run.later(61_000);
			const rows = () =>
				run.store.rows().filter((one) => one.kind === "agent_untasked");
			expect(rows()).toHaveLength(1);
			expect(rows()[0]!.rungs ?? []).toHaveLength(0);
			expect(
				run.service.events
					.recent(500)
					.filter((one) => one.event.type === "agent.untasked"),
			).toEqual([]);
			run.service.modes.setMode("full");
			run.later(61_000);
			expect(said(run, "agent.untasked")).toBe(1);
			// Counted when the router's turn on it is over, not before.
			expect(rows()[0]!.rungs ?? []).toHaveLength(0);
			run.routerDone();
			expect(rows()[0]!.rungs ?? []).toHaveLength(1);
			for (let pass = 0; pass < 3; pass++) run.later(61_000);
			expect(said(run, "agent.untasked")).toBe(1);
		});

		it("says an untasked agent once in saving too, however long it stands", () => {
			const run = world({ managed: true, mode: "saving" });
			for (let hour = 0; hour < 48; hour++) run.later(H);
			expect(said(run, "agent.untasked")).toBe(1);
		});

		it("says an untasked agent once while it stands, never on a clock; again when it settles and comes back; not again after a restart", () => {
			const run = world({ managed: true });
			expect(said(run, "agent.untasked")).toBe(1);
			for (let hour = 0; hour < 6; hour++) run.later(H);
			expect(said(run, "agent.untasked")).toBe(1);
			run.invariant.managed.delete(WORKER);
			run.later(61_000);
			run.invariant.managed.add(WORKER);
			run.later(61_000);
			expect(said(run, "agent.untasked")).toBe(2);
			run.routerDone();
			const again = world({
				managed: true,
				store: readBack(run),
				start: run.clock.now(),
			});
			for (let pass = 0; pass < 3; pass++) again.later(61_000);
			expect(said(again, "agent.untasked")).toBe(0);
		});

		it("asks the gates due in one gate.check: again on each slot one stays unanswered, not for one that only goes, not again after a restart", () => {
			const run = world({ items: [ISSUE_9_ELSEWHERE] });
			run.service.tasks.newTask({ title: "release" });
			const gate = (what: string) =>
				run.service.gates.newGate({
					conditions: [{ kind: "external", what }],
					by: { kind: "party", name: "human: Bob" },
					before: [nodeIn(run.store)("t1")],
				});
			const first = gate("Bob の承認");
			gate("法務の OK");
			const due = run.service.board
				.wire()
				.plan.gates.find((one) => one.id === first.id)!.check!.nextAt!;
			run.later(due - run.clock.now());
			run.later(61_000);
			expect(said(run, "gate.check")).toBe(1);
			const told = run.service.events
				.recent(500)
				.find((one) => one.event.type === "gate.check")!;
			expect(run.service.events.line(told.event)).toContain("Bob の承認");
			expect(run.service.events.line(told.event)).toContain("法務の OK");
			// Within its slot: nothing more, however many passes.
			for (let pass = 0; pass < 10; pass++) run.later(61_000);
			expect(said(run, "gate.check")).toBe(1);
			// One answered: the other was asked already, nothing to say.
			run.service.gates.passGate(first.id, "Bob が承認した");
			run.later(61_000);
			expect(said(run, "gate.check")).toBe(1);
			// A restart in the same slot: not asked again.
			const again = world({
				items: [ISSUE_9_ELSEWHERE],
				store: readBack(run),
				start: run.clock.now(),
			});
			for (let pass = 0; pass < 3; pass++) again.later(61_000);
			expect(said(again, "gate.check")).toBe(0);
			// The next slot, still unanswered: asked again, alone.
			again.later(30 * MIN);
			expect(said(again, "gate.check")).toBe(1);
			const asked = again.service.events
				.recent(500)
				.find((one) => one.event.type === "gate.check")!;
			expect(again.service.events.line(asked.event)).not.toContain(
				"Bob の承認",
			);
		});

		it("a gate's check row stands while off (a gate before no pinned task is not asked about), and is not asked again on, in the same slot", () => {
			const run = world({ items: [ISSUE_9_ELSEWHERE] });
			run.service.tasks.newTask({ title: "release" });
			const gate = run.service.gates.newGate({
				conditions: [{ kind: "external", what: "Bob の承認" }],
				by: { kind: "party", name: "human: Bob" },
				before: [nodeIn(run.store)("t1")],
			});
			const due = run.service.board
				.wire()
				.plan.gates.find((one) => one.id === gate.id)!.check!.nextAt!;
			run.later(due - run.clock.now());
			run.later(61_000);
			expect(said(run, "gate.check")).toBe(1);
			run.routerDone();
			const rows = (on: ReturnType<typeof world>) =>
				on.store.rows().filter((one) => one.kind === "gate_check");
			const before = rows(run);
			expect(before).toMatchObject([
				{ subject: { kind: "gate", id: gate.id }, rungs: [{ to: "leader" }] },
			]);
			const again = world({
				items: [ISSUE_9_ELSEWHERE],
				store: readBack(run),
				start: run.clock.now(),
				mode: "off",
			});
			for (let pass = 0; pass < 3; pass++) again.later(61_000);
			expect(rows(again)).toEqual(before);
			again.service.modes.setMode("full");
			for (let pass = 0; pass < 3; pass++) again.later(61_000);
			expect(said(again, "gate.check")).toBe(0);
			expect(rows(again)).toEqual(before);
		});
	});

	it("reads a task's whole state in one status call", async () => {
		const run = world({ items: [issue()] });
		const task = issueTask(run);
		expect(
			run.service.board.status({ kind: "task", taskId: task.id }),
		).toMatchObject({
			subject: "task",
			task: { id: task.id, title: "API整理" },
			items: [{ item: { number: 123, state: "open" } }],
		});
		expect(
			run.service.board.status({ kind: "item", item: "acme/app#123" }),
		).toMatchObject({
			subject: "item",
			tasks: [{ id: task.id }],
		});
	});
});

describe("quiescence: nothing is told while anyone works on the task (docs/orchestrator.md, 「Active and quiescent」)", () => {
	const PR = "https://github.com/acme/app/pull/42";
	/** Linked to ISSUE1 and pull request #42, WORKER idle. */
	const setup = (options: Parameters<typeof world>[0] = {}) => {
		const run = world({ items: [], ...options });
		const task = withPulls(run, issueTask(run, ISSUE1), [PR]);
		const cards = (checks: "passing" | "failing") => {
			run.invariant.items = [
				issueAt(ISSUE1, { title: "API整理" }),
				knownItem(PR, {
					title: "決済",
					assignedToMe: true,
					pull: pullState({ awaiting: 0, checks, head: "abc1234" }),
				}),
			];
		};
		const failing = () => {
			cards("failing");
		};
		cards("passing");
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "idle");
		// The main leader's first turn (its init) over.
		run.routerDone();
		const ci = () => toldTo(run, WORKER, "CI が失敗しています");
		return { run, task, failing, ci };
	};

	it("a leader turn handling the task while its member is idle: a CI failure is not delivered until that turn is over", async () => {
		const { run, task, failing, ci } = setup();
		await nextMoment();
		// The person's direct talk ends: the member's turn on the words it is
		// left with, then a leader turn about %1 — the event in flight first:
		// the member's no_progress, told it when it stopped, gone on up to the
		// leader's audit.
		run.service.directTalk.setDirectTalk(WORKER, true);
		run.service.directTalk.setDirectTalk(WORKER, false);
		await loopTurn();
		run.status(WORKER, "working");
		await nextMoment();
		run.status(WORKER, "idle");
		await loopTurn();
		expect(
			run.sent.filter(
				(one) =>
					one.includes(`[task.notice] %${String(task.number)}`) &&
					one.includes("[member_ignored]"),
			),
		).toHaveLength(1);
		// The leader is at it, the member idle: CI fails.
		failing();
		for (let pass = 0; pass < 3; pass += 1) {
			run.later(61_000);
			await loopTurn();
		}
		expect(ci()).toEqual([]);
		expect(memberKeys(run, task.id)).toEqual([
			expect.stringMatching(/^ci_failing /u),
		]);
		// The leader's turn ends: the next leader turn about the task is the
		// direct talk's catch-up (a one-off), and the CI waits for it too.
		run.routerDone();
		await loopTurn();
		run.later(61_000);
		await loopTurn();
		expect(
			run.sent.filter(
				(one) =>
					one.includes(`[task.notice] %${String(task.number)}`) &&
					one.includes("direct_talk"),
			),
		).toHaveLength(1);
		expect(ci()).toEqual([]);
		// That turn ends: nobody works on the task, and it goes.
		run.routerDone();
		await loopTurn();
		run.later(61_000);
		await loopTurn();
		expect(ci()).toHaveLength(1);
	});

	it("from the person's answer until the member's turn on it ends, nothing else is delivered and nothing raised again — no timer in it", async () => {
		const { run, task, failing, ci } = setup();
		await loopTurn();
		const asked = await run.raiseInTurn({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "トークンが要る",
			markdown: BODY,
			agentId: WORKER,
		});
		await nextMoment();
		failing();
		run.later(61_000);
		await loopTurn();
		expect(ci()).toEqual([]);
		await run.service.answers.give(asked.id, "トークンを置いた");
		await nextMoment();
		// DevHub's own about its leader's turns goes to a tracking task: not this.
		const raised = () =>
			run.service.escalations
				.all()
				.filter((one) => one.taskId === task.id)
				.map((one) => one.id);
		const next = raised();
		// The answer on its way to the leader, and the leader's turn on it,
		// however many hours it runs: nothing goes.
		run.later(9 * 60_000);
		await loopTurn();
		expect(ci()).toEqual([]);
		run.status(ORCH, "working");
		await nextMoment();
		run.later(3 * 60 * 60_000);
		await loopTurn();
		expect(ci()).toEqual([]);
		// Its words to the member, and the member's turn on them: still
		// nothing else.
		run.service.memberWords.instructMember(task.id, "トークンを使って続けて");
		await nextMoment();
		run.status(WORKER, "working");
		await nextMoment();
		run.status(ORCH, "idle");
		await loopTurn();
		run.later(2 * 60 * 60_000);
		await loopTurn();
		expect(ci()).toEqual([]);
		expect(raised()).toEqual(next);
		// Over, nobody at work: the event goes, once.
		run.status(WORKER, "idle");
		await nextMoment();
		run.later(61_000);
		await loopTurn();
		expect(ci()).toHaveLength(1);
		expect(raised()).toEqual(next);
	});

	it("in direct talk: no permission prompt raised, nothing to the member or the leader; after it, once nobody works on the task, the prompt is raised", async () => {
		const { run, task, failing, ci } = setup();
		run.service.directTalk.setDirectTalk(WORKER, true);
		const at = run.sent.length;
		failing();
		const agent = agentIn(run, WORKER);
		agent.permission = aPermissionAsk({ what: "コマンド: rm -rf build" });
		run.status(WORKER, "waiting");
		const prompts = () =>
			escalationsShown(run.service).filter(
				(one) => one.subject?.startsWith("permission ") === true,
			);
		for (let pass = 0; pass < 3; pass += 1) {
			run.later(11 * 60_000);
			await loopTurn();
		}
		expect(prompts()).toEqual([]);
		expect(ci()).toEqual([]);
		expect(
			run.sent
				.slice(at)
				.filter((one) => one.includes(`%${String(task.number)}`))
				.map((one) => one.slice(0, 200)),
		).toEqual([]);
		run.service.directTalk.setDirectTalk(WORKER, false);
		await loopTurn();
		// The leader's catch-up turn about the task (direct_talk) over.
		run.routerDone();
		run.later(61_000);
		await loopTurn();
		expect(prompts()).toHaveLength(1);
	});

	it("off: the observation is recorded and told once the mode is on again", async () => {
		const { run, task, failing, ci } = setup({ mode: "off" });
		failing();
		for (let pass = 0; pass < 3; pass += 1) {
			run.later(61_000);
			await loopTurn();
		}
		expect(memberKeys(run, task.id)).toEqual([
			expect.stringMatching(/^ci_failing /u),
		]);
		expect(ci()).toEqual([]);
		run.service.modes.setMode("full");
		run.routerDone();
		run.later(61_000);
		await loopTurn();
		run.routerDone();
		run.later(61_000);
		await loopTurn();
		expect(ci()).toHaveLength(1);
	});
});
