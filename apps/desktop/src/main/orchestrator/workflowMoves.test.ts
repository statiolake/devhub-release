import { escalationId } from "../../model/orchestrationIds.js";
import { describe, expect, it } from "vitest";
import type { OrchestratorConfig } from "../../model/configTables/orchestrator.js";
import { rowsOf } from "../../model/row.js";
import { troubleOpen } from "../../model/troubles.js";
import {
	newAgent,
	troubleFor,
	memberKeys,
	readBack,
	ORCH,
	WORKER,
	ISSUE_URL,
	tick,
	world,
	issue,
	REC,
	REVIEW_BODY,
} from "./orchestratorWorld.testKit.js";

describe("a blocked task starts as any other: DevHub moves no lane", () => {
	const blocked = () => issue({ boards: [{ ref: "acme/7", lane: "Blocked" }] });
	const settle = () => new Promise((resolve) => setImmediate(resolve));

	it("carries out a start of a blocked task as of any other", async () => {
		const started: number[] = [];
		const run = world({
			items: [blocked()],
			blockingLanes: ["Blocked"],
			runStart: (task) => {
				started.push(task);
				return Promise.resolve("started");
			},
		});
		const task = run.service.tasks.newTask({ title: "API", issue: ISSUE_URL });
		run.service.memberWords.runBackground(task.id, newAgent(task.id));
		await settle();
		expect(started).toEqual([task.id]);
	});

	it("has no port or method that writes a lane", () => {
		const run = world({ items: [blocked()], blockingLanes: ["Blocked"] });
		const service = run.service as unknown as Record<string, unknown>;
		for (const name of ["moveCard", "refuseBlockedStart", "tasksWithCard"])
			expect(service[name]).toBeUndefined();
	});
});

describe("guarded moves: a move on GitHub a guard forbids is the task's workflow_unmatched, the leader's first, never written back (docs/orchestrator.md, \"Guarded moves\")", () => {
	const lane = (name: string) =>
		[
			{ fact: "issue.state", equals: "open" },
			{ fact: "issue.lane", equals: name },
		] as const;
	const workflows: OrchestratorConfig["github"]["workflows"] = {
		"acme/7": [
			{
				name: "done",
				done: "auto",
				when: [{ fact: "issue.state", equals: "closed" }],
			},
			{
				name: "work",
				work: "active",
				primary_entry_point: true,
				entry: { lane: "Workbench" },
				when: [...lane("Workbench")],
			},
			{
				name: "merge",
				work: "active",
				approval: "merge",
				when: [...lane("Merge")],
			},
			{
				name: "review",
				work: "waiting",
				exit_approval: "leave-review",
				when: [...lane("Review")],
			},
			{
				name: "gone",
				work: "paused",
				drop: true,
				when: [...lane("Gone")],
			},
		],
	};
	const at = (name: string, state: "open" | "closed" = "open") =>
		issue({
			state,
			assignees: ["alice"],
			boards: [{ ref: "acme/7", lane: name }],
		});

	/**
	 * A fake GitHub: the Issue's lane, read on every poll. Every write
	 * DevHub would make to it is recorded (`writes`): none is expected.
	 */
	const guarded = (first: string) => {
		const writes: unknown[] = [];
		const run = world({
			workflows,
			items: [at(first)],
			changeWorkflowPlacement: async (_url, _project, change) => {
				writes.push(change);
			},
		});
		const task = run.service.tasks.newTask({ title: "A", issue: ISSUE_URL });
		// Its member, idle: a task with none has its start_member first.
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		run.service.observe();
		/** Someone (an agent's `gh`, the person in GitHub's UI) moves the card. */
		const move = async (name: string, state: "open" | "closed" = "open") => {
			run.invariant.items = [at(name, state)];
			run.service.githubPolled();
			for (let i = 0; i < 5; i += 1) await tick();
		};
		const approve = (step: string) =>
			run.store.approve(task.id, step, { escalation: escalationId(99), at: 1 });
		const state = () =>
			run.service.board.taskWire(run.store.task(task.id)!).workflow;
		/** The leader told of the move: its `workflow_unmatched`, as DevHub read it. */
		const told = () =>
			run.to
				.filter(
					(one) =>
						one.agent === ORCH && one.text.includes("[workflow_unmatched]"),
				)
				.map((one) => one.text);
		/** The move's row: the leader's, never the member's. */
		const guardRows = () =>
			rowsOf(run.store.rows(), task.id).filter(
				(one) =>
					one.kind === "workflow_unmatched" && one.marks.startsWith('["guard"'),
			);
		/**
		 * The leader's turn about the task (its `start_member`, the notice)
		 * over: the task is quiescent, and what stands is said
		 * (docs/orchestrator.md, "Active and quiescent").
		 */
		const quiet = async () => {
			run.routerDone();
			for (let i = 0; i < 5; i += 1) await tick();
		};
		return { run, task, writes, move, approve, state, told, guardRows, quiet };
	};

	it("writes nothing back for a move into a gated state without its approval: the leader is told the fact, once per move, once nobody works on the task; the member is told nothing", async () => {
		const { run, task, writes, move, state, told, guardRows, quiet } =
			guarded("Workbench");
		await tick();
		expect(run.store.task(task.id)?.placed).toMatchObject({
			project: "acme/7",
			state: "work",
			lane: "Workbench",
			assignees: ["alice"],
		});
		await move("Merge");
		await tick();
		expect(writes).toEqual([]);
		// Not in the step: the reading is no state, the state it was in
		// legitimately kept.
		expect(state()).toMatchObject({ reading: { kind: "unmatched" } });
		expect(run.store.task(task.id)?.placed).toMatchObject({
			state: "work",
			lane: "Workbench",
		});
		expect(run.store.task(task.id)?.approvals?.["deliverable"]).toBeUndefined();
		// The leader's turn about the task runs: nothing is said yet.
		expect(told()).toEqual([]);
		await quiet();
		await tick();
		expect(told()).toEqual([
			expect.stringMatching(
				/^\[task\.notice\] %1「A」 — \[workflow_unmatched\] Issue が承認なしで工程「merge」に移されています \(レーン Merge、担当者 alice、承認の工程 "merge"\)。前に正しく読んだ工程: 「work」\(レーン Workbench、担当者 alice\)。.*\n.*trouble new .*困りごと.*$/u,
			),
		]);
		// A fact, never what to do; nothing written back, nothing said undone.
		expect(told()[0]).not.toMatch(/戻しました|戻させ/u);
		// Counted once the leader's turn on it is over.
		await quiet();
		expect(guardRows()).toHaveLength(1);
		expect(guardRows()[0]!.rungs?.map((one) => one.to)).toEqual(["leader"]);
		expect(
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("承認なしで"),
			),
		).toEqual([]);
		// The same move standing: said once, never written, on every reading;
		// the leader's turn over and the move still there, the master's rung —
		// a blocking trouble raised by rule.
		const first = guardRows()[0]!;
		await move("Merge");
		await tick();
		await move("Merge");
		await tick();
		expect(writes).toEqual([]);
		expect(told()).toHaveLength(1);
		const trouble = troubleFor(run, first);
		expect(trouble).toBeDefined();
		expect(run.service.troubles.trouble(trouble!)).toMatchObject({
			blocking: true,
		});
		expect(troubleOpen(run.service.troubles.trouble(trouble!)!)).toBe(true);
		// Moved back by hand: read in its state again, the row gone, and
		// the report with it.
		await move("Workbench");
		await tick();
		expect(state()).toMatchObject({
			reading: { kind: "matched", state: { name: "work" } },
		});
		expect(guardRows()).toEqual([]);
		expect(told()).toHaveLength(1);
		expect(run.service.troubles.trouble(trouble!)?.handled?.how).toBe("over");
		// The same move again, after a legitimate reading: a new move, said
		// once the leader's turn about the task is over.
		await move("Merge");
		await tick();
		await quiet();
		await tick();
		expect(told()).toHaveLength(2);
		expect(writes).toEqual([]);
	});

	it("the member's turn-end check writes nothing back either, and leaves a guarded move to the leader", async () => {
		const { run, task, writes, move, told, quiet } = guarded("Workbench");
		run.status(WORKER, "working");
		await move("Merge");
		run.status(WORKER, "idle");
		for (let i = 0; i < 5; i += 1) await tick();
		await quiet();
		expect(writes).toEqual([]);
		expect(memberKeys(run, task.id)).toEqual([]);
		expect(
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("承認なしで"),
			),
		).toEqual([]);
		expect(told()).toHaveLength(1);
	});

	it("while a proceed for the step is open, tells nobody; once it is closed and nobody works on the task, the leader is told, once", async () => {
		const { run, task, writes, move, told, quiet } = guarded("Workbench");
		// The leader's, straight to the board (a member's goes through the
		// leader's screening turn first, its own event).
		const report = run.raiseDraft({
			origin: "leader",
			kind: "approval",
			step: "merge",
			recommendation: REC,
			taskId: task.id,
			title: "マージしてよいか",
			markdown: REVIEW_BODY,
		});
		await move("Merge");
		await quiet();
		expect(writes).toEqual([]);
		// An escalation is open on the task: it waits for the person.
		expect(told()).toEqual([]);
		await move("Merge");
		expect(told()).toEqual([]);
		run.service.escalations.withdraw(report.id, undefined, { who: "leader" });
		await quiet();
		await move("Merge");
		await quiet();
		expect(told()).toHaveLength(1);
		expect(memberKeys(run, task.id)).toEqual([]);
		// Once per move; nothing written.
		await move("Merge");
		expect(told()).toHaveLength(1);
		expect(writes).toEqual([]);
	});

	// Off pauses what DevHub does: saying the move is an act, so it waits
	// for the turn-on; the breach stands meanwhile, as GitHub shows it.
	it("says nothing of a guarded move while off, and says it once on the turn-on, writing nothing", async () => {
		const { run, task, writes, move, state, told, quiet } =
			guarded("Workbench");
		run.service.modes.setMode("off");
		await move("Merge");
		await quiet();
		expect(writes).toEqual([]);
		expect(told()).toEqual([]);
		expect(state()).toMatchObject({ reading: { kind: "unmatched" } });
		expect(run.store.task(task.id)?.placed).toMatchObject({
			state: "work",
			lane: "Workbench",
		});
		run.service.modes.setMode("full");
		await quiet();
		expect(writes).toEqual([]);
		expect(told()).toHaveLength(1);
	});

	it("says a pinned task's guarded move while off, as in full, writing nothing", async () => {
		const { run, task, writes, move, told, quiet } = guarded("Workbench");
		run.service.modes.setMode("off");
		run.service.tasks.setPinned(task.id, true);
		await move("Merge");
		await quiet();
		expect(writes).toEqual([]);
		expect(told()).toHaveLength(1);
	});

	it("lets the move be once the step is proceeded, and records the new state", async () => {
		const { run, task, writes, move, approve, state, told, guardRows } =
			guarded("Workbench");
		approve("merge");
		await move("Merge");
		expect(writes).toEqual([]);
		expect(told()).toEqual([]);
		expect(guardRows()).toEqual([]);
		expect(state()).toMatchObject({
			reading: { kind: "matched", state: { name: "merge" } },
		});
		expect(run.store.task(task.id)?.placed).toMatchObject({
			state: "merge",
			lane: "Merge",
		});
	});

	it("lets an unapproved move stand once the step is proceeded after it: the state is entered then", async () => {
		const { run, task, writes, move, approve, state, told, guardRows, quiet } =
			guarded("Workbench");
		await move("Merge");
		await quiet();
		expect(told()).toHaveLength(1);
		approve("merge");
		await move("Merge");
		expect(writes).toEqual([]);
		expect(told()).toHaveLength(1);
		expect(guardRows()).toEqual([]);
		expect(state()).toMatchObject({
			reading: { kind: "matched", state: { name: "merge" } },
		});
		expect(run.store.task(task.id)?.placed).toMatchObject({
			state: "merge",
		});
	});

	it("writes nothing back for a move out of a state with exit_approval; it consumes no proceed, and leaving with the step proceeded consumes it", async () => {
		const { run, task, writes, move, approve, state, told, quiet } =
			guarded("Review");
		run.store.approve(task.id, "merge", {
			escalation: escalationId(98),
			at: 1,
		});
		await move("Workbench");
		await quiet();
		expect(writes).toEqual([]);
		expect(told()[0]).toMatch(
			/Issue が承認なしで工程「review」から工程「work」に移されています \(レーン Workbench、担当者 alice、承認の工程 "leave-review"\)。前に正しく読んだ工程: 「review」\(レーン Review、担当者 alice\)。誰が動かしたかを確かめ/u,
		);
		// The reading is not applied: the state left is still the one recorded,
		// and no proceed is taken by it.
		expect(run.store.task(task.id)?.placed).toMatchObject({
			state: "review",
		});
		expect(Object.keys(run.store.task(task.id)?.approvals ?? {})).toEqual([
			"merge",
		]);
		await move("Review");
		expect(state()).toMatchObject({
			reading: { kind: "matched", state: { name: "review" } },
		});
		approve("leave-review");
		run.service.observe();
		await move("Workbench");
		expect(writes).toEqual([]);
		expect(told()).toHaveLength(1);
		expect(state()).toMatchObject({
			reading: { kind: "matched", state: { name: "work" } },
		});
		expect(run.store.task(task.id)?.approvals?.["deliverable"]).toBeUndefined();
	});

	it("does not close a task by its workflow out of a state it may not leave: the closed Issue is said, not reopened", async () => {
		const { run, task, writes, move, told, quiet } = guarded("Review");
		await move("Review", "closed");
		await quiet();
		expect(run.service.taskFinished(task.id)).toBe(false);
		expect(writes).toEqual([]);
		expect(told()).toEqual([
			expect.stringContaining(
				"前に正しく読んだ工程: 「review」(レーン Review、担当者 alice)。Issue は閉じています",
			),
		]);
	});

	it("does not drop a task by its workflow out of a state it may not leave", async () => {
		const { run, task, writes, move, told, quiet } = guarded("Review");
		await move("Gone");
		await quiet();
		expect(run.store.task(task.id)?.done).toBeUndefined();
		expect(writes).toEqual([]);
		expect(told()).toHaveLength(1);
	});

	it("keeps the state it was last read in across a restart", async () => {
		const { run } = guarded("Review");
		expect(readBack(run).tasks()[0]?.placed).toMatchObject({
			state: "review",
			lane: "Review",
		});
	});
});
