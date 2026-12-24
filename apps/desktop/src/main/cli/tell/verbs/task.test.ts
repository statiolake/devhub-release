/**
 * `devhub --tell task …`: tasks, their gates and their order.
 */

import { anAgentId } from "../../../../model/ids.testKit.js";
import { taskId } from "../../../../model/orchestrationIds.js";
import { knownItem } from "../../../../model/github.testKit.js";
import { describe, expect, it } from "vitest";
import { parseTellArguments } from "../command.js";
import { parsePaneOrigin } from "../../../../model/paneOrigin.js";
import { TASK_CLOSED_NOTE } from "../../../../model/escalations.js";
import {
	BRIEF,
	coordinator,
	readElsewhere,
	setup,
	viaSocket,
	withAgent,
	ASSIGNED_ISSUE,
	FULL_ASSIGN,
	orchestrated,
} from "../service.testKit.js";

describe("task new, and its Issue", () => {
	it("makes a task with no deadline and no place, and does not create a task for a managed Issue start", async () => {
		const { service, ports } = setup();
		await expect(viaSocket(service, FULL_ASSIGN, coordinator)).rejects.toThrow(
			/--task <id> を付けてください/u,
		);
		expect(ports.store.tasks()).toHaveLength(0);
		expect(ports.prepares).toEqual([]);
		const made = await viaSocket(
			service,
			["task", "new", "--title", "期限なし"],
			coordinator,
		);
		expect(made.message).toMatch(/^%1 .*を作りました。/u);
		expect(made.message).not.toMatch(
			/未配置|unplaced|deadline|latest finish|risk/iu,
		);
		expect(ports.store.tasks()).toHaveLength(1);
		expect(ports.store.tasks()[0]!.deadline).toBeUndefined();
		const plan = await viaSocket(service, ["task", "plan"], coordinator);
		expect(plan.message).toContain("期限なし");
		expect(plan.message).not.toMatch(/未配置|unplaced|deadlines at risk/u);
		expect(ports.prepares).toEqual([]);
	});

	it("tracks a closed Issue explicitly and refuses a second Issue", async () => {
		const { service, ports } = setup();
		ports.items = [
			knownItem(ASSIGNED_ISSUE, { state: "closed", assignedToMe: false }),
		];
		ports.service.observe();
		const make = (title: string, link: string) =>
			viaSocket(
				service,
				["task", "new", "--title", title, "--issue", link],
				coordinator,
			);
		await expect(make("閉じた Issue", ASSIGNED_ISSUE)).resolves.toBeDefined();
		await expect(make("重複", ASSIGNED_ISSUE)).rejects.toThrow(
			/はもう %1 「閉じた Issue」 のものです。開いたタスクは Issue に 1 つです/u,
		);
		await expect(
			viaSocket(
				service,
				["task", "link", "1", "https://github.com/o/r/issues/8"],
				coordinator,
			),
		).rejects.toThrow(
			/タスクの Issue は作成時の 1 つだけで、後から付けたり替えたりはしません。.* は %1 にリンクしません/u,
		);
		const other = ports.service.tasks.newTask({ title: "Other" });
		await expect(
			viaSocket(
				service,
				[
					"task",
					"link",
					String(other.id),
					"http://www.github.com/O/R/issues/7#issuecomment-1",
				],
				coordinator,
			),
		).rejects.toThrow(/は %2 にリンクしません/u);
		expect(ports.store.task(taskId(1))?.issue).toBe(ASSIGNED_ISSUE);
		expect(ports.store.task(other.id)?.issue).toBeUndefined();
	});
});

describe("tasks and their gates", () => {
	it("shows a task that closed as what it was, from the archive, and refuses a write naming it: read only, nothing changed", async () => {
		const { service, ports } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		await run(["task", "new", "--title", "移行の作業"]);
		await run(["task", "drop", "1"]);
		for (let i = 0; i < 5; i += 1) await Promise.resolve();
		ports.service.observe();
		await new Promise((done) => setTimeout(done, 0));
		expect(ports.store.task(taskId(1))).toBeUndefined();
		const shown = await run(["task", "show", "1"]);
		expect(shown.message).toMatch(
			/^%1 「移行の作業」: \S+ に 外す で閉じました \(タスクを外した \(リーダーの片付け\)\)\n読むだけ \(アーカイブ\): 記録: 'task show 1'\n\n閉じたときの記録:\n\{/u,
		);
		expect(shown.data).toMatchObject({ kind: "task", id: 1, how: "外す" });
		await expect(
			run(["task", "edit", "1", "--title", "別の名前"]),
		).rejects.toThrow(
			/^%1 「移行の作業」: \S+ に 外す で閉じました \(タスクを外した \(リーダーの片付け\)\)。閉じたものは読むだけで、何も変えていません \(記録: 'task show 1'\)。続きの作業は新しいタスクにしてください: 'task new'。$/u,
		);
		// One that never was is still none; the next number is new.
		await expect(run(["task", "show", "9"])).rejects.toThrow(
			/%9 はありません/u,
		);
		const next = await run(["task", "new", "--title", "次"]);
		expect(next.message).toContain("%2");
	});

	// A gate's conditions are edited whole.
	it("edits a gate's conditions whole, with the second look a new gate gets", async () => {
		const { service, ports } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		await run(["task", "new", "--title", "待つ作業"]);
		await run([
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
		]);
		const edited = await run([
			"task",
			"gate",
			"edit",
			"g1",
			"--until",
			"external:'Carol の返事'",
		]);
		expect(edited.message.split("\n")[0]).toMatch(
			/^gate=1 open \(external 'Carol の返事'\) by upstream maintainer → t1/u,
		);
		expect(edited.message).toContain(
			"ゲートの条件を直しました。見直してください:",
		);
		expect((await run(["task", "show", "1"])).message).toContain(
			"plan: 前が未了 (gate=1 external 'Carol の返事')",
		);
		// A condition already true meets it at once, said in the answer.
		ports.clock.now = Date.parse("2001-01-01T00:00:00Z");
		const met = await run([
			"task",
			"gate",
			"edit",
			"g1",
			"--until",
			"time:2000-01-01T00:00",
		]);
		expect(met.message).toMatch(/^直しました: .*\nすぐに満たされました: /u);
		expect((await run(["task", "show", "1"])).message).not.toContain("gate=1");
	});

	// A drop says what its cleanup did, never
	// a stop or a removal that did not happen.
	it("answers a drop with what its cleanup stopped, removed and left", async () => {
		const { service, ports } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		await run(["task", "new", "--title", "調査"]);
		await run(["task", "new", "--title", "修正"]);
		let steps: readonly string[] = [];
		const drop = ports.service.endings.dropTask.bind(ports.service.endings);
		ports.service.endings.dropTask = async (id) => {
			await drop(id);
			return { steps };
		};
		const nothing = (await run(["task", "drop", "1"])).message;
		expect(nothing).not.toContain("エージェントを止め、worktree を消しました");
		expect(nothing).toContain(
			"止めたエージェントも消した worktree もありません",
		);
		expect(nothing).toContain(
			"ほかのタスクに移したエージェントとその worktree には触れていません",
		);
		steps = [
			"エージェント aaaa1111-0000 を止めた",
			"worktree /src/app_12 を削除し、ワークスペースを閉じた",
			"ワークスペース /src/app は残した（worktree ではない）",
		];
		const some = (await run(["task", "drop", "2"])).message;
		expect(some).toContain(
			"後片付け: エージェント aaaa1111-0000 を止めた。worktree /src/app_12 を削除し、ワークスペースを閉じた。ワークスペース /src/app は残した（worktree ではない）。",
		);
	});

	it("plans tasks as a DAG: --after, gates with their satisfier, deadlines, and task plan as text", async () => {
		const { service, ports } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		await run([
			"task",
			"new",
			"--title",
			"API を先に",
			"--estimate",
			"L",
			"--scope",
			"src/api/",
		]);
		const ui = await run([
			"task",
			"new",
			"--title",
			"UI を後で",
			"--after",
			"1",
			"--deadline",
			"2099-01-01T09:00",
			"--scope",
			"src/ui",
		]);
		// Made in the leader's own turn: 確認中 until it ends.
		expect(ui.message).toContain(
			"%2 確認中 「UI を後で」 を作りました。計画の中で待ちます",
		);
		expect(ui.message).toContain("after: %1「API を先に」");
		readElsewhere(ports, 9);
		// A gate needs who satisfies it.
		await expect(
			run([
				"task",
				"gate",
				"new",
				"--expect",
				"2d",
				"--before",
				"2",
				"--until",
				"external:Bob",
			]),
		).rejects.toThrow(/ゲートには満たす者を付けてください/u);
		const gate = await run([
			"task",
			"gate",
			"new",
			"--expect",
			"2d",
			"--before",
			"2",
			"--until",
			"external:Bob",
			"--by",
			"upstream maintainer",
		]);
		// An agent's gate is made at once, with its second look after it.
		expect(gate.message.split("\n")[0]).toBe(
			"作りました: gate=1 open (external 'Bob') by upstream maintainer → t2 — 30 分ごとに確認、まだ一度もなし",
		);
		expect(gate.message).toContain("ゲートを作りました。見直してください:");
		// A cycle is refused when the edge is registered.
		await expect(run(["task", "after", "1", "2"])).rejects.toThrow(
			/%2 の後に %1 を置くと循環になります: %1 → %2 → %1/u,
		);
		const shown = (await run(["task", "show", "2"])).message;
		expect(shown).toContain("plan: 前が未了 (%1, gate=1 external 'Bob')");
		expect(shown).toContain("deadline: ");
		const first = (await run(["task", "show", "1"])).message;
		expect(first).toContain("latest finish: ");
		const plan = (await run(["task", "plan"])).message;
		// The run queue first: what runs, of how many, and what waits.
		expect(plan.split("\n")[0]).toMatch(
			/^メンバー: 実行中 0 \(上限 5\)、空き待ち 0/u,
		);
		expect(plan.split("\n")[1]).toBe("優先度順: %1 (0) → %2 (-1)");
		expect(plan.split("\n").slice(3, 6)).toEqual([
			expect.stringMatching(/^⏸ %2 確認中 「UI を後で」 優先度 -1 ⏰ /u),
			expect.stringMatching(
				// No deadline of its own: the latest finish derived from %2's.
				/^ {2}▶ %1 確認中 「API を先に」 優先度 0 \[L\] \(遅くとも /u,
			),
			expect.stringMatching(
				/^ {2}◇ gate=1 open 「「Bob」」 by upstream maintainer/u,
			),
		]);
		// A task waiting in the plan is started on all the same:
		// its wait is said, never a refusal.
		const started = await run([
			"agent",
			"new",
			"--workspace",
			"w1",
			"--profile",
			"claude",
			"--managed",
			"--task",
			"2",
			"--primary",
			"--name",
			"member-1",
		]);
		expect(started.message).toContain(
			"%2 は、計画でその前にある %1, gate=1 external 'Bob' が未了のまま進みます。順序がもう要らなければ計画を直してください (task gate remove <g>、task after 2 <node> --remove)。",
		);
		// Passed: deleted, its record on the file only.
		await run(["task", "gate", "pass", "1", "--note", "マージされた"]);
		const after = (await run(["task", "show", "2"])).message;
		expect(after).toContain("plan: 前が未了 (%1)");
		expect(after).not.toContain("gate=1 external");
		await expect(run(["task", "gate", "pass", "1"])).rejects.toThrow(
			/gate=1 は満たされ \(リーダーが通した: マージされた\)、消しました/u,
		);
		void ports;
	});

	it("gives a new task a priority by --priority / --priority-before / --priority-after, else below the lowest, and task priority moves it", async () => {
		const { service, ports } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		const last = await run(["task", "new", "--title", "A"]);
		expect(last.message).toContain(
			"優先度 0: 計画の順で 1/1 (既定で最下位です",
		);
		expect(last.message).toContain("plan: 待つものなし, priority 0");
		await run(["task", "new", "--title", "B"]);
		const first = await run([
			"task",
			"new",
			"--title",
			"C",
			"--priority",
			"10",
		]);
		expect(first.message).toContain("優先度 10: 計画の順で 1/3。");
		await run(["task", "new", "--title", "D", "--priority-before", "2"]);
		await run(["task", "new", "--title", "E", "--priority-after", "3"]);
		expect(ports.service.board.wire().plan.run!.order).toEqual([3, 5, 1, 4, 2]);
		// A taken value is refused, with free ones next to it.
		await expect(
			Promise.resolve().then(() =>
				run(["task", "new", "--title", "F", "--priority", "10"]),
			),
		).rejects.toThrow(/priority 10 is %3's/u);
		await expect(
			Promise.resolve().then(() =>
				run([
					"task",
					"new",
					"--title",
					"F",
					"--priority",
					"1",
					"--priority-after",
					"2",
				]),
			),
		).rejects.toThrow(/どれか 1 つにしてください/u);
		await expect(
			Promise.resolve().then(() =>
				run(["task", "new", "--title", "F", "--priority-before", "99"]),
			),
		).rejects.toThrow(/not an open task/u);
		const moved = await run([
			"task",
			"priority",
			"set",
			"2",
			"3",
			"5",
			"1",
			"4",
		]);
		expect(moved.message).toContain("%2 → %3 → %5 → %1 → %4");
		expect(ports.service.board.wire().plan.run!.order).toEqual([2, 3, 5, 1, 4]);

		await expect(
			run(["task", "priority", "set", "4", "4", "1", "2", "3"]),
		).rejects.toThrow(/開いているタスクをすべて 1 回ずつ渡してください/u);
		expect(ports.service.board.wire().plan.run!.order).toEqual([2, 3, 5, 1, 4]);
	});

	it("sets the dependencies between tasks as one change (task deps set)", async () => {
		const { service, ports } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		for (const title of ["A", "B", "C", "D"])
			await run(["task", "new", "--title", title]);
		await run(["task", "after", "3", "1"]);
		const answer = await run(["task", "deps", "set", "3=2", "4=1,3"]);
		expect(answer.message).toContain(
			"依存を 1 つの変更として設定しました: + %2 のあとに %3, + %1 のあとに %4, + %3 のあとに %4, - %1 のあとに %3。",
		);
		const after = (id: number) =>
			ports.service.board
				.taskWires()
				.find((one) => one.id === id)!
				.plan.after.map((one) => one.ref);
		expect(after(3)).toEqual(["t2"]);
		expect([...after(4)].sort()).toEqual(["t1", "t3"]);
		// Refused whole: a cycle in the result, or a task not there.
		await expect(run(["task", "deps", "set", "2=4"])).rejects.toThrow(
			/循環になります/u,
		);
		await expect(run(["task", "deps", "set", "3=2,9"])).rejects.toThrow();
		expect(after(3)).toEqual(["t2"]);
		// Already so: nothing.
		expect((await run(["task", "deps", "set", "3=2"])).message).toContain(
			"依存はすでにそのとおり",
		);
	});

	it("refuses an unordered scope overlap: an ordinary task between the two orders them", async () => {
		const { service } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		await run(["task", "new", "--title", "A", "--scope", "src/x.ts"]);
		await expect(
			run(["task", "new", "--title", "B", "--scope", "src/"]),
		).rejects.toThrow(
			/task new を断りました: スコープ \(src\/x\.ts\) が %1 と重なり、2 つに順序がありません.*--after 1 \/ --before 1.*何も作っていません。/u,
		);
		// Ordered, it is made.
		const b = await run([
			"task",
			"new",
			"--title",
			"B",
			"--scope",
			"src/",
			"--after",
			"1",
		]);
		expect(b.message).toMatch(/^%2 確認中 「B」 を作りました/u);
		// An edit that would make an overlap is refused too.
		await run(["task", "new", "--title", "C", "--scope", "docs/"]);
		await expect(
			run(["task", "edit", "3", "--scope", "src/x.ts"]),
		).rejects.toThrow(/が %1 と重なり、2 つに順序がありません/u);
		// A merge conflict is an ordinary task between the two.
		const made = await run([
			"task",
			"new",
			"--title",
			"統合: #1 と #2 のマージ衝突",
			"--after",
			"1",
			"--before",
			"2",
			"--scope",
			"src/x.ts",
		]);
		expect(made.message).toMatch(
			/^%4 確認中 「統合: #1 と #2 のマージ衝突」 を作りました/u,
		);
	});

	it("refuses a gate before a task whose card is unread or not blocked (here: someone else's Issue, which no workflow holds)", async () => {
		const { service, ports } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		await run([
			"task",
			"new",
			"--title",
			"API",
			"--issue",
			"https://github.com/acme/app/issues/42",
		]);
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
		// Not read yet: its lane is not known, so refused.
		ports.readsOpen = false;
		ports.cards = [];
		await expect(run(gate)).rejects.toThrow(
			/gate=1 は付けられません: .*まだ GitHub から読めていない.*work = "waiting"/u,
		);
		// Read, someone else's and with no workflow: its assignee holds
		// nothing, the card is workable, so refused too.
		readElsewhere(ports, 42);
		await expect(run(gate)).rejects.toThrow(
			/には進められるカード \(開いていて、ワークフローの状態が止めていない\)/u,
		);
	});

	it("orders the plan by priority (task priority), and accepts a start the same with the slots free or full", async () => {
		const { service, ports } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		for (const title of ["A", "B", "C"])
			await run(["task", "new", "--title", title]);
		const ordered = await run(["task", "priority", "set", "3", "1", "2"]);
		expect(ordered.message).toContain("優先度順: %3 → %1 → %2。");
		const data = (await run(["task", "plan"])).data as {
			tasks: { id: number; plan: { queue?: unknown }; questions: unknown[] }[];
			run: { order: number[]; limit: number; words: string };
		};
		expect(data.run).toMatchObject({
			order: [3, 1, 2],
			limit: 5,
			words: expect.stringMatching(
				/^メンバー: 実行中 0 \(上限 5\)、空き待ち 0/u,
			),
		});
		expect(data.tasks.map((one) => one.id)).toEqual([1, 2, 3]);
		// No task carries a place in a queue.
		expect(data.tasks[2]!.plan.queue).toBeUndefined();
		const args = [
			"agent",
			"new",
			"--workspace",
			"w1",
			"--profile",
			"claude",
			"--managed",
			"--task",
			"2",
			"--name",
			"B",
			"--prompt",
			"B をやる",
			"--primary",
		];
		const replies: string[] = [];
		for (const mode of ["full", "saving"]) {
			await viaSocket(service, ["orchestrator", "mode", mode], undefined);
			replies.push((await run(args)).message);
		}
		// One reply whatever the slots: nothing says it waits.
		expect(replies[0]).toBe(replies[1]);
		expect(replies[0]).toMatch(
			/^開始しました: DevHub が %2 の agent new を実行し/u,
		);
		expect(replies[0]).not.toMatch(/queue|待ち|unqueue/u);
		expect(ports.accepted).toHaveLength(2);
		await expect(
			Promise.resolve().then(() => run(["task", "unqueue", "2"])),
		).rejects.toThrow(/task unqueue はなくなりました/u);
	});

	it("makes, edits, parks behind a gate, links, binds and completes a task, and lists it", async () => {
		const { service, ports } = orchestrated();
		const made = await viaSocket(
			service,
			["task", "new", "--title", "ログイン 500 の修正"],
			coordinator,
		);
		expect(made.data).toMatchObject({ id: 1, state: { kind: "checking" } });
		expect(made.data).not.toHaveProperty("issue");
		expect(made.message).toMatch(
			/%1 確認中 「ログイン 500 の修正」 を作りました/u,
		);
		expect(() =>
			viaSocket(
				service,
				[
					"task",
					"link",
					"1",
					"https://github.com/acme/app/pull/128=ログイン 500 の PR",
				],
				coordinator,
			),
		).toThrow(/タスクのリンクにはもうラベルがありません/u);
		await viaSocket(
			service,
			["task", "bind", "%1", "Claude 1", "--primary"],
			coordinator,
		);
		const edited = await viaSocket(
			service,
			["task", "edit", "#1", "--estimate", "S"],
			coordinator,
		);
		expect(edited.data).toMatchObject({
			agents: [{ agentId: "aaaa1111-0000", name: "Claude 1" }],
		});
		await viaSocket(
			service,
			[
				"task",
				"gate",
				"new",
				"--expect",
				"2d",
				"--before",
				"1",
				"--until",
				"external:'Bob の返事'",
				"--by",
				"Bob",
			],
			coordinator,
		);
		const shown = await viaSocket(service, ["task", "show", "1"], coordinator);
		expect(shown.message).toContain(
			"after: gate=1 external 'Bob の返事' (by Bob)",
		);
		expect(shown.message).toContain("agents: 主担当 Claude 1 (aaaa1111, ");
		expect(
			(await viaSocket(service, ["task", "list"], coordinator)).message,
		).toBe("%1 処理中 「ログイン 500 の修正」");
		await viaSocket(service, ["task", "unbind", "1", "Claude 1"], coordinator);
		await expect(
			viaSocket(
				service,
				["task", "unlink", "1", "https://github.com/acme/app/issues/128"],
				coordinator,
			),
		).rejects.toThrow(/は GitHub の pull request の URL ではありません/u);
		// Drop is the leader's: an agent with no task of its own is told to ask it.
		await expect(
			viaSocket(
				service,
				["task", "drop", "1"],
				parsePaneOrigin("local\tscratch-id\tcccc3333-0000"),
			),
		).rejects.toThrow(/task drop を実行できるのはリーダーだけです/u);
		// task done raises the task's done escalation as its draft, shown
		// (never screened) once its raiser stops; the person's 完了 closes
		// the task.
		const done = await viaSocket(
			service,
			["task", "done", "1", "--body", BRIEF],
			coordinator,
		);
		expect(done.message).toMatch(/^完了を報告しました: !\d+/u);
		expect(
			ports.service.escalations
				.all()
				.find((one) => one.kind === "done" && one.taskId === 1)?.draft,
		).toBeDefined();
		// Its raiser stopped: shown.
		withAgent(ports, "bbbb2222-0000", { status: "idle" });
		ports.service.observe();
		const review = ports.service.escalations
			.all()
			.find((one) => one.kind === "done" && one.taskId === 1)!;
		expect(review.draft).toBeUndefined();
		expect(review.screening).toBeUndefined();
		await ports.service.answers.give(review.id, "完了", "完了");
		await new Promise((done) => setTimeout(done, 0));
		expect(ports.store.task(taskId(1))).toBeUndefined();
		expect(
			(await viaSocket(service, ["task", "list"], coordinator)).message,
		).toMatch(/^開いているタスクはありません/u);
		expect(() =>
			viaSocket(service, ["task", "list", "--all"], coordinator),
		).toThrow(/task list の --all はなくなりました/u);
		// Closed is not gone: shown as what it was, from the archive.
		expect(
			(await viaSocket(service, ["task", "show", "1"], coordinator)).message,
		).toMatch(/^%1 「[^」]+」: \S+ に 完了 で閉じました/u);
		// No status is set by a command: it is the plan's.
		expect(
			parseTellArguments(["task", "status", "1", "waiting"]),
		).toMatchObject({ kind: "invalid" });
	});
});

describe("task memo", () => {
	it("refuses the retired memo, saying where its job went", () => {
		for (const argv of [
			["task", "edit", "1", "--memo", "x"],
			["task", "edit", "1", "--clear-memo"],
			["task", "new", "--title", "A", "--memo", "x"],
			["memo", "set", "x", "y"],
		])
			expect(parseTellArguments(argv)).toMatchObject({
				kind: "invalid",
				message: expect.stringMatching(
					/memo はなくなりました \(タスクにメモはありません\)/u,
				),
			});
	});
});

describe("an ephemeral task: a custom timer's own scratch work", () => {
	function world() {
		const { service, ports } = setup();
		ports.service.leaderTurns.assign(anAgentId("bbbb2222-0000"));
		return { service, ports };
	}

	it("is made only in a custom timer's delivery", async () => {
		const { service } = world();
		// An Agent with no task, whatever its environment says it is for.
		const agentsOwn = parsePaneOrigin("local\tw1\taaaa1111-0000");
		for (const caller of [coordinator, undefined, agentsOwn])
			await expect(
				viaSocket(
					service,
					["task", "new", "--title", "定時の確認", "--ephemeral"],
					caller,
				),
			).rejects.toThrow(/の配信を処理している間だけ使えます/u);
	});

	it("is made in a timer's fork, and by the main leader in the turn a timer was sent to it itself", async () => {
		const { service, ports } = world();
		const timerFork = parsePaneOrigin("local\tscratch-id\thandler-0000");
		ports.forks = { isFork: (id: string) => id === "handler-0000" };
		ports.service.leaderTurns.forkContext = (id: string) =>
			id === "handler-0000"
				? { role: "handler", delivery: "fork-1", timer: true }
				: undefined;
		const line = ["task", "new", "--title", "定時の確認", "--ephemeral"];
		const forked = await viaSocket(service, line, timerFork);
		expect(forked.message).toMatch(/^%\d+ .*を作りました/u);
		// No fork took the timer: the main leader was sent it itself.
		ports.service.events.dispatch({
			type: "timer.elapsed",
			name: "slack",
			interval: "1h",
			source: "settings",
		});
		const routed = await viaSocket(service, line, coordinator);
		expect(routed.message).toMatch(/^%\d+ .*を作りました/u);
		expect(ports.store.tasks().filter((one) => one.ephemeral)).toHaveLength(2);
	});

	it("escalates like any task, and closes at once on task done; what was open on it is withdrawn with it", async () => {
		const { service, ports } = world();
		const task = ports.service.tasks.newTask({
			title: "定時の確認",
			ephemeral: true,
		});
		const raised = await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				String(task.id),
				"--title",
				"確認結果を出してよいか",
				"--body",
				BRIEF,
			],
			undefined,
		);
		expect(raised.message).not.toMatch(/is ephemeral/u);
		ports.service.observe();
		const open = ports.service.escalations.all()[0]!;
		expect(open.draft).toBeUndefined();
		const done = await viaSocket(
			service,
			["task", "done", String(task.id), "--body", BRIEF],
			coordinator,
		);
		expect(done.message).toMatch(/^%\d+ .*を(すぐに)?閉じました/u);
		expect(ports.store.task(task.id)).toBeUndefined();
		// What was open on it goes with it.
		expect(ports.service.escalations.byId(open.id)?.withdrawn?.note).toBe(
			TASK_CLOSED_NOTE,
		);
	});
});

describe("the leader's housekeeping: task drop, never a close without the workflow", () => {
	function world() {
		const { service, ports } = setup();
		ports.conversations.get("aaaa1111-0000")!.pending = [];
		ports.service.leaderTurns.assign(anAgentId("bbbb2222-0000"));
		ports.forks = { isFork: (id: string) => id === "handler-0000" };
		return { service, ports };
	}

	const fork = parsePaneOrigin("local\tscratch-id\thandler-0000");

	it("drops as the main leader (its subagents share its origin) or a fork, cards or not; nobody closes without the workflow", async () => {
		const { service, ports } = world();
		ports.readsOpen = false;
		ports.service.tasks.newTask({ title: "重複 A" });
		ports.service.tasks.newTask({ title: "重複 B" });
		ports.service.tasks.newTask({
			title: "C",
			issue: "https://github.com/acme/app/issues/5",
		});
		// task done closes nothing: it raises the done escalation, for the
		// person's 完了 — the main leader's too (each the task's draft; a
		// second beside it is a draft too: no draft blocks a raise).
		for (const [caller, id] of [
			[fork, 1],
			[coordinator, 2],
		] as const)
			expect(
				(
					await viaSocket(
						service,
						["task", "done", String(id), "--body", BRIEF],
						caller,
					)
				).message,
			).toMatch(/^完了を報告しました: !\d+/u);
		expect(
			(
				await viaSocket(
					service,
					["task", "done", "1", "--body", BRIEF],
					coordinator,
				)
			).message,
		).toMatch(/^完了を報告しました: !\d+/u);
		expect(ports.store.task(taskId(1))?.done).toBeUndefined();
		expect(
			(await viaSocket(service, ["task", "drop", "1"], coordinator)).message,
		).toMatch(/^%1 .*を外しました/u);
		// A fork is the leader: a task with no card is its to drop.
		expect(
			(await viaSocket(service, ["task", "drop", "2"], fork)).message,
		).toMatch(/^%2 .*を外しました/u);
		// Its Issue not read: its workflow is not known yet; task done is
		// raised all the same, the state said at the report's head.
		expect(
			(
				await viaSocket(
					service,
					["task", "done", "3", "--body", BRIEF],
					coordinator,
				)
			).message,
		).toContain("工程はまだ決まっていません");
		// A task with a card, whoever is assigned, is any leader's
		// housekeeping: a fork drops it as the main leader does.
		ports.items = [
			knownItem("https://github.com/acme/app/issues/5", {
				title: "C",
				assignedToMe: true,
			}),
		];
		ports.service.observe();
		expect(
			(await viaSocket(service, ["task", "drop", "3"], fork)).message,
		).toMatch(/^%3 .*を外しました/u);
		expect(ports.store.tasks()).toEqual([]);
	});

	it("task cleanup — the one command that discards a held cleanup's leftovers — is the leader's or the person's (no agent), never a member's", async () => {
		const { service, ports } = world();
		const task = ports.service.tasks.newTask({ title: "移行" });
		const member = parsePaneOrigin("local\tscratch-id\tdddd4444-0000");
		await expect(
			viaSocket(
				service,
				["task", "cleanup", String(task.id), "--discard"],
				member,
			),
		).rejects.toThrow(
			/task cleanup を実行できるのはリーダーとマスターだけです/u,
		);
		// The person's own terminal and the leader reach the orchestrator,
		// which refuses a task whose cleanup holds nothing.
		for (const caller of [undefined, coordinator, fork])
			await expect(
				viaSocket(
					service,
					["task", "cleanup", String(task.id), "--discard"],
					caller,
				),
			).rejects.toThrow(/後片付けは止まっていない/u);
	});

	it("the leader's task done on a task with stopped agents goes to --agent, else to its primary member; with neither it asks for --agent", async () => {
		const { service, ports } = world();
		const task = ports.service.tasks.newTask({ title: "移行" });
		ports.service.tasks.bindTask(
			task.id,
			[anAgentId("dddd4444-0000"), anAgentId("eeee5555-0000")],
			"secondary",
		);
		// No primary member: nothing is chosen for the caller, the contact
		// is asked for by name.
		await expect(
			viaSocket(
				service,
				["task", "done", String(task.id), "--body", BRIEF],
				coordinator,
			),
		).rejects.toThrow(/--agent を付けてください: .*タスクに主担当はいません/u);
		// The primary member is the contact when it is not named.
		ports.service.tasks.choosePrimary(task.id, anAgentId("eeee5555-0000"));
		const done = await viaSocket(
			service,
			["task", "done", String(task.id), "--body", BRIEF],
			coordinator,
		);
		expect(done.message).toMatch(/^完了を報告しました: !\d+/u);
		const first = ports.service.escalations
			.all()
			.filter((one) => one.taskId === task.id)
			.at(-1)!;
		expect(first.agentId).toBe("eeee5555-0000");
		ports.service.escalations.withdraw(first.id, undefined, { who: "leader" });
		const named = await viaSocket(
			service,
			[
				"task",
				"done",
				String(task.id),
				"--agent",
				"dddd4444-0000",
				"--body",
				BRIEF,
			],
			coordinator,
		);
		expect(named.message).toMatch(/^完了を報告しました: !\d+/u);
		expect(
			ports.service.escalations
				.all()
				.filter((one) => one.taskId === task.id)
				.at(-1)!.agentId,
		).toBe("dddd4444-0000");
	});
});
