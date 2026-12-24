import { pullState, knownItem } from "../../model/github.testKit.js";
import type { KnownItem } from "../../model/github.js";
import type { TaskId } from "../../model/orchestrationIds.js";
import { readTasksFile } from "../../model/tasksStorage/read.js";
import { tasksIn } from "../../ipc/orchestratorBoard.testKit.js";
import { describe, expect, it } from "vitest";
import { TaskStore } from "./taskStore.js";
import { taskRef } from "../../model/plan.js";
import type { GateTerm } from "../../model/gateTerms.js";
import {
	tasksFromJson,
	tasksJson,
} from "../../model/tasksStorage/current/file.js";
import {
	observeAll,
	filed,
	WORKER,
	ISSUE_URL,
	tick,
	closeInStore,
	world,
	issue,
	H,
	followed,
} from "./orchestratorWorld.testKit.js";
import { machineOfHost } from "../../model/machineId.js";

describe("the plan: waiting is derived, a gate names its satisfier", () => {
	it("makes a task after another wait until it is done, then says what freed it as task.idle's onset", async () => {
		const run = world();
		const api = run.service.tasks.newTask({ title: "API" });
		const ui = run.service.tasks.newTask({ title: "UI", after: ["t1"] });
		expect(filed(run.service, ui.id)).toBe("waiting");
		expect(
			tasksIn(run.service.board.wire(), "waiting").map((one) => one.id),
		).toEqual([ui.id]);
		expect(run.service.board.taskWire(ui).plan).toMatchObject({
			after: [{ ref: "t1", kind: "task", satisfied: false, short: "#1 の後" }],
		});
		closeInStore(run, api.id, "済み");
		expect(filed(run.service, ui.id)).toBe("in_progress");
		// Its turn came: the predecessor is gone with its edge.
		expect(run.store.task(api.id)).toBeUndefined();
		run.later(61_000);
		// Freed with nobody on it: the loop asked the leader for a member.
		expect(run.service.states.all().get(ui.id)?.kind).toBe("checking");
		expect(run.sent.join("\n")).toContain(`[task.notice] %${String(ui.id)}`);
	});

	it("refuses a cycle when the edge is registered", async () => {
		const run = world();
		run.service.tasks.newTask({ title: "A" });
		run.service.tasks.newTask({ title: "B", after: ["t1"] });
		expect(() => {
			run.store.addEdges([{ from: "t2", to: "t1" }], run.clock.now);
		}).toThrow(/%2 の後に %1 を置くと循環になります: %1 → %2 → %1/u);
	});

	it("refuses a gate with no satisfier, and one that holds nothing", async () => {
		const run = world();
		run.service.tasks.newTask({ title: "release" });
		const condition = {
			kind: "changed" as const,
			item: "https://github.com/acme/app/pull/9",
		};
		expect(() =>
			run.service.gates.newGate({
				conditions: [condition],
				by: undefined,
				before: ["t1"],
			}),
		).toThrow(/ゲートには満たす者を付けてください/u);
		expect(() =>
			run.service.gates.newGate({
				conditions: [condition],
				by: { kind: "party", name: "upstream maintainer" },
				before: [],
			}),
		).toThrow(/--before <task> を付けてください/u);
		// A time alone is the clock's.
		const timed = run.service.gates.newGate({
			conditions: [{ kind: "time", at: run.clock.now + H }],
			by: undefined,
			before: ["t1"],
		});
		expect(timed.by).toEqual({ kind: "clock" });
	});

	it("meets an item gate when DevHub reads its state: deletes it, its task a root, the record on the task", async () => {
		const run = world({
			items: [issue({ assignedToMe: false, assignees: ["carol"] })],
		});
		const task = run.service.tasks.newTask({ title: "後続" });
		const gate = run.service.gates.newGate({
			conditions: [{ kind: "changed", item: ISSUE_URL }],
			by: { kind: "party", name: "upstream maintainer" },
			before: [taskRef(task.id)],
		});
		expect(filed(run.service, task.id)).toBe("waiting");
		expect(run.service.cardReads.taskItemLinks()).toContain(ISSUE_URL);
		run.invariant.items = [
			issue({ state: "closed", assignedToMe: false, assignees: ["carol"] }),
		];
		run.service.observe();
		// Gone from the plan: its task has nothing before it.
		expect(run.service.gates.all().map((one) => one.id)).not.toContain(gate.id);
		expect(run.service.tasks.plan().preds(taskRef(task.id))).toEqual([]);
		expect(filed(run.service, task.id)).toBe("in_progress");
		// Its record, on the file.
		expect(run.store.file.emptiedGates).toMatchObject([
			{
				gate: gate.id,
				how: "changed acme/app#123 https://github.com/acme/app/issues/123: Issue #123: 状態 open→closed",
			},
		]);
		// Passing it again: it is gone, and the refusal says so.
		expect(() => run.service.gates.passGate(gate.id, undefined)).toThrow(
			/gate=1 は満たされ \(changed acme\/app#123 https:\/\/github\.com\/acme\/app\/issues\/123: Issue #123: 状態 open→closed\)、消しました/u,
		);
	});

	it("keeps a task waiting when a gate met was not all that held it", () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "後続" });
		const one = run.service.gates.newGate({
			conditions: [{ kind: "external", what: "Bob の承認" }],
			by: { kind: "party", name: "human: Bob" },
			before: [taskRef(task.id)],
		});
		run.service.gates.newGate({
			conditions: [{ kind: "external", what: "Carol の承認" }],
			by: { kind: "party", name: "human: Carol" },
			before: [taskRef(task.id)],
		});
		run.service.gates.passGate(one.id, "OK が来た");
		expect(filed(run.service, task.id)).toBe("waiting");
		expect(run.service.gates.all().map((gate) => gate.id)).toEqual([2]);
		expect(run.store.file.emptiedGates).toMatchObject([
			{
				gate: 1,
				words: "「Bob の承認」",
				how: "リーダーが通した: OK が来た",
			},
		]);
	});

	it("meets a time gate when its time comes, on the one timer armed for it", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "11/20 のリリース後" });
		run.service.gates.newGate({
			conditions: [{ kind: "time", at: run.clock.now + 5 * H }],
			by: undefined,
			before: [taskRef(task.id)],
		});
		expect(run.service.reviews.planNextAt(run.clock.now)).toBe(
			run.clock.now + 5 * H,
		);
		run.pass(5 * H + 100);
		expect(filed(run.service, task.id)).toBe("in_progress");
	});

	it("meets an external gate only when the orchestrator passes it", async () => {
		const run = world();
		const task = run.service.tasks.newTask({
			title: "Bob の返事の後",
			deadline: run.clock.now + 60 * 24 * H,
		});
		const gate = run.service.gates.newGate({
			conditions: [{ kind: "external", what: "Bob の返事" }],
			by: { kind: "party", name: "human: Bob" },
			before: [taskRef(task.id)],
		});
		run.slept(30 * 24 * H);
		expect(filed(run.service, task.id)).toBe("waiting");
		run.service.gates.passGate(gate.id, "Slack で OK が来た");
		expect(filed(run.service, task.id)).toBe("in_progress");
	});

	it("runs a cmd gate on its satisfier's machine, and stops it when met or removed", async () => {
		const run = world();
		const owner = run.service.tasks.newTask({ title: "deploy" });
		run.service.tasks.bindTask(owner.id, [WORKER], "primary");
		observeAll(run, [followed(WORKER)], {
			machine: machineOfHost("box"),
			folder: "/srv",
		});
		const task = run.service.tasks.newTask({ title: "確認" });
		run.service.gates.newGate({
			conditions: [
				{ kind: "cmd", command: "curl -fsS https://x", everyMs: 60_000 },
			],
			by: { kind: "task", task: owner.id },
			before: [taskRef(task.id)],
		});
		run.pass(61_000);
		expect(run.commands).toHaveLength(1);
		expect(run.commands[0]).toMatchObject({
			machine: machineOfHost("box"),
			folder: "/srv",
		});
		run.commands[0]!.settle(1);
		await tick();
		run.pass(61_000);
		expect(run.commands).toHaveLength(2);
		run.commands[1]!.settle(0);
		await tick();
		expect(filed(run.service, task.id)).toBe("in_progress");
		expect(run.service.gates.commandsRunning).toBe(0);
	});
});

describe("a cmd gate's last run, said", () => {
	it("says on the gate why its command did not meet it — not found, another exit — and logs it once per change", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "確認" });
		const gate = run.service.gates.newGate({
			conditions: [{ kind: "cmd", command: "gh pr checks 9", everyMs: 60_000 }],
			by: { kind: "party", name: "CI" },
			before: [taskRef(task.id)],
		});
		const unmet = () =>
			run.service.board.gateWire(
				run.service.gates.all().find((one) => one.id === gate.id)!,
			).conditions[0]!.unmet;
		run.pass(61_000);
		expect(unmet()).toBeUndefined();
		run.commands[0]!.settle({
			kind: "exited",
			code: 127,
			stderr: "sh: 1: gh: not found",
		});
		await tick();
		expect(unmet()).toEqual({
			at: run.clock.now,
			words: "コマンドが見つからない（終了コード 127）「sh: 1: gh: not found」",
		});
		const logged = () =>
			run.logs.filter((line) => line.startsWith(`[gate] g${String(gate.id)} `));
		expect(logged()).toHaveLength(1);
		// The same again: kept, not logged again.
		run.pass(61_000);
		run.commands[1]!.settle({
			kind: "exited",
			code: 127,
			stderr: "sh: 1: gh: not found",
		});
		await tick();
		expect(logged()).toHaveLength(1);
		// Another reason replaces it.
		run.pass(61_000);
		run.commands[2]!.settle({ kind: "timed_out" });
		await tick();
		expect(unmet()?.words).toBe("60 秒で終わらず止めた");
		expect(logged()).toHaveLength(2);
		// Met: the gate is gone, its command with it.
		run.pass(61_000);
		run.commands[3]!.settle(0);
		await tick();
		expect(filed(run.service, task.id)).toBe("in_progress");
		expect(run.service.gates.commandsRunning).toBe(0);
	});
});

describe("a changed: gate: any change to an Issue or pull request meets it", () => {
	const PULL = "https://github.com/acme/app/pull/9";
	const pull = (overrides: Partial<KnownItem> = {}): KnownItem =>
		knownItem(PULL, {
			title: "PR",
			assignedToMe: false,
			assignees: ["carol"],
			boards: [{ ref: "acme/7", lane: "In Progress" }],
			updatedAt: "2026-11-18T10:00:00Z",
			pull: pullState({
				review: "review_required",
				awaiting: 0,
				checks: "pending",
			}),
			...overrides,
		});
	const gated = () => {
		const run = world({ items: [pull()] });
		const task = run.service.tasks.newTask({ title: "後続" });
		const gate = run.service.gates.newGate({
			conditions: [{ kind: "changed", item: PULL }],
			by: { kind: "party", name: "human: review" },
			before: [taskRef(task.id)],
		});
		return { run, task, gate };
	};

	it("holds while nothing changes, and is met by each kind of change, saying what changed", () => {
		const changes: [Partial<KnownItem>, string][] = [
			[{ state: "merged" }, "PR #9: 状態 open→merged"],
			[
				{
					pull: pullState({
						review: "changes_requested",
						unresolved: 2,
						awaiting: 2,
						checks: "pending",
					}),
				},
				"PR #9: レビュー レビュー待ち→変更要求、未解決 0→2",
			],
			[
				{ boards: [{ ref: "acme/7", lane: "Done" }] },
				"PR #9: レーン acme/7: In Progress→acme/7: Done",
			],
			[{ assignees: ["bob"] }, "PR #9: 担当者 carol→bob"],
			[
				{ updatedAt: "2026-11-18T11:00:00Z" },
				"PR #9: 更新あり（コメント・コミット・ラベルなど）",
			],
		];
		for (const [change, words] of changes) {
			const { run, gate } = gated();
			run.invariant.items = [pull()];
			run.service.observe();
			expect(run.service.gates.all().map((one) => one.id)).toEqual([gate.id]);
			run.invariant.items = [pull(change)];
			run.service.observe();
			expect(run.service.gates.all()).toEqual([]);
			expect(run.store.file.emptiedGates).toMatchObject([
				{
					gate: gate.id,
					how: `changed acme/app#9 https://github.com/acme/app/pull/9: ${words}`,
				},
			]);
		}
	});

	it("counts from when it is armed: a change before then is not one", () => {
		const run = world({ items: [pull()] });
		const first = run.service.tasks.newTask({ title: "先" });
		const task = run.service.tasks.newTask({ title: "後続" });
		const gate = run.service.gates.newGate({
			conditions: [{ kind: "changed", item: PULL }],
			by: { kind: "party", name: "human: review" },
			before: [taskRef(task.id)],
			after: [taskRef(first.id)],
		});
		run.invariant.items = [
			pull({ boards: [{ ref: "acme/7", lane: "Review" }] }),
		];
		run.service.observe();
		closeInStore(run, first.id, "済み");
		// Armed now: the PR in Review is what a change is from.
		expect(run.service.gates.all().map((one) => one.id)).toEqual([gate.id]);
		run.invariant.items = [
			pull({
				boards: [{ ref: "acme/7", lane: "Review" }],
				assignees: ["bob"],
			}),
		];
		run.service.observe();
		expect(run.service.gates.all()).toEqual([]);
	});
});

describe("a gate never watches a closed item", () => {
	const PULL = "https://github.com/acme/app/pull/9";
	const pull = (state: "open" | "merged" | "closed"): KnownItem =>
		knownItem(PULL, {
			title: "PR",
			state: state === "open" ? "open" : state,
			assignedToMe: false,
			assignees: ["carol"],
			boards: [{ ref: "acme/7", lane: "ほぼ完了" }],
			pull: pullState({ awaiting: 0, checks: "pending" }),
		});
	const gateOn = (
		run: ReturnType<typeof world>,
		task: TaskId,
		condition: GateTerm,
	) =>
		run.service.gates.newGate({
			conditions: [condition],
			by: { kind: "party", name: "human" },
			before: [taskRef(task)],
		});

	it("is met at once when made on an item already closed or merged, with the record", () => {
		for (const [condition, facts] of [
			[
				{ kind: "changed", item: ISSUE_URL },
				issue({ state: "closed", assignedToMe: false, assignees: ["carol"] }),
			],
			[{ kind: "changed", item: PULL }, pull("merged")],
		] as const) {
			const run = world({ items: [facts as KnownItem] });
			const task = run.service.tasks.newTask({ title: "後続" });
			const gate = gateOn(run, task.id, condition as GateTerm);
			expect(run.service.gates.all()).toEqual([]);
			expect(run.store.file.emptiedGates).toMatchObject([
				{
					gate: gate.id,
					how: expect.stringMatching(
						/は既にクローズ済み \((closed|merged)\) のためゲートを即座に解除/u,
					),
				},
			]);
		}
	});

	it("is met when its item closes while it watches it", () => {
		const run = world({ items: [pull("open")] });
		const task = run.service.tasks.newTask({ title: "後続" });
		gateOn(run, task.id, { kind: "changed", item: PULL });
		run.service.observe();
		expect(run.service.gates.all()).toHaveLength(1);
		run.invariant.items = [pull("merged")];
		run.service.observe();
		expect(run.service.gates.all()).toEqual([]);
	});

	it("of a kind that is gone, kept in a file from before: off the plan as it is read, with the reason", () => {
		const before = world({ items: [pull("open")] });
		const task = before.service.tasks.newTask({ title: "後続" });
		gateOn(before, task.id, { kind: "changed", item: PULL });
		const file = JSON.stringify(tasksJson(before.store.file)).replace(
			'"kind":"changed"',
			'"kind":"checks-passed"',
		);
		expect(file).toContain('"kind":"checks-passed"');
		const read = readTasksFile(JSON.parse(file), 9);
		expect(read.said.join("\n")).toContain("は廃止された種類のゲート");
		const run = world({
			items: [pull("open")],
			store: TaskStore.inMemory(read.file),
		});
		expect(run.service.gates.all()).toEqual([]);
		expect(run.service.tasks.plan().preds(taskRef(task.id))).toEqual([]);
	});

	it("waiting behind something else, or kept from before: met by the first read that finds it closed", () => {
		const run = world({ items: [pull("open")] });
		const first = run.service.tasks.newTask({ title: "先" });
		const task = run.service.tasks.newTask({ title: "後続" });
		run.service.gates.newGate({
			conditions: [{ kind: "changed", item: PULL }],
			by: { kind: "party", name: "human" },
			before: [taskRef(task.id)],
			after: [taskRef(first.id)],
		});
		// Behind something else: held.
		expect(run.service.gates.all()).toHaveLength(1);
		run.invariant.items = [pull("closed")];
		run.service.observe();
		// Not armed, and still never watched: met.
		expect(run.service.gates.all()).toEqual([]);
		// Kept from before (a restart): met on the first reading.
		const kept = world({ items: [pull("open")] });
		const later = kept.service.tasks.newTask({ title: "後続" });
		gateOn(kept, later.id, { kind: "changed", item: PULL });
		const again = world({
			items: [pull("merged")],
			store: TaskStore.inMemory(
				tasksFromJson(JSON.parse(JSON.stringify(tasksJson(kept.store.file)))),
			),
		});
		again.service.observe();
		expect(again.service.gates.all()).toEqual([]);
	});
});

describe("a gate's targets, as links", () => {
	it("opens a pull request named short at its own URL once read, and a command nowhere", () => {
		const PULL = "https://github.com/acme/app/pull/9";
		const run = world({
			items: [
				knownItem(PULL, {
					title: "PR",
					assignedToMe: false,
					assignees: ["carol"],
				}),
			],
		});
		const task = run.service.tasks.newTask({ title: "後続" });
		run.service.gates.newGate({
			conditions: [
				{ kind: "changed", item: "https://github.com/acme/app/issues/9" },
			],
			by: { kind: "party", name: "human" },
			before: [taskRef(task.id)],
		});
		run.service.gates.newGate({
			conditions: [{ kind: "cmd", command: "make check", everyMs: 600_000 }],
			by: { kind: "party", name: "human" },
			before: [taskRef(task.id)],
		});
		const [items, command] = run.service.gates.all();
		expect(
			run.service.board.gateWire(items!).conditions.map((one) => one.urls),
		).toEqual([[PULL]]);
		expect(
			run.service.board.gateWire(command!).conditions[0]!.urls,
		).toBeUndefined();
		const after = run.service.board.taskWire(run.store.task(task.id)!).plan
			.after;
		expect(after.map((one) => one.urls)).toEqual([[PULL], undefined]);
	});
});
