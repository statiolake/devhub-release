/**
 * `devhub --tell orchestrator …`.
 */

import { anAgentId } from "../../../../model/ids.testKit.js";
import { pullState, knownItem } from "../../../../model/github.testKit.js";
import {
	taskId,
	type TaskId,
	escalationId,
} from "../../../../model/orchestrationIds.js";
import { tick } from "../../../orchestrator/orchestratorWorld.testKit.js";
import { dateTime } from "../../../../model/clockTime.js";
import { GRANT_HEAD } from "../../../../model/orchestratorPermissions.js";
import { answerAbout, answeredNext } from "../../../orchestrator/eventWords.js";
import { describe, expect, it } from "vitest";
import { parseTellArguments } from "../command.js";
import type { TaskState } from "../../../../model/taskState.js";
import { rowsOf } from "../../../../model/row.js";
import {
	coordinator,
	setup,
	viaSocket,
	ORCHESTRATOR,
	orchestrated,
} from "../service.testKit.js";

describe("the Orchestrator row from the command line", () => {
	it("says the same members' count in orchestrator status as in task plan: one count, run_background's", async () => {
		const { service } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		for (const title of ["A", "B", "C"])
			await run(["task", "new", "--title", title]);
		const status = (await run(["orchestrator", "status"])).message;
		const header = (await run(["task", "plan"])).message.split("\n")[0]!;
		const words = /メンバー: [^·\n]+?空き待ち \d+/u;
		expect(header).toMatch(/^メンバー: 実行中 0 \(上限 5\)、空き待ち 0/u);
		expect(status.match(words)?.[0]).toBe(header.match(words)?.[0]);
	});

	it("builds the whole board only for a command that answers with it: one fact of it has its own call", async () => {
		const { service, ports } = orchestrated();
		let built = 0;
		const board = ports.service.board;
		const whole = board.wire.bind(board);
		// What the board publishes as it moves is no command's.
		board.publish = () => undefined;
		board.wire = () => {
			built += 1;
			return whole();
		};
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		await run(["task", "new", "--title", "A"]);
		await run(["task", "new", "--title", "B"]);
		await run(["task", "after", "2", "1"]);
		await run(["task", "priority", "set", "2", "1"]);
		await run(["memory", "show"]);
		await run(["agent", "list"]);
		expect(built).toBe(0);
		await run(["board"]);
		expect(built).toBe(1);
	});

	it("files the board's tasks by the state each says of itself, and counts them so: 放置 is never under 処理中", async () => {
		const { service, ports } = orchestrated();
		const wire = ports.service.board.wire();
		const task = ports.service.tasks.newTask({ title: "A" });
		const as = (id: TaskId, title: string, state: TaskState) => ({
			...ports.service.board.taskWire(task),
			id,
			title,
			state,
		});
		ports.service.board.wire = () => ({
			...wire,
			tasks: [
				as(taskId(1), "動く", { kind: "processing" }),
				as(taskId(2), "見る", { kind: "checking" }),
				as(taskId(3), "残る", {
					kind: "neglected",
					on: { kind: "pass" },
				}),
				as(taskId(4), "待つ", { kind: "waiting", on: { kind: "off" } }),
			],
		});
		const board = await viaSocket(service, ["board"], coordinator);
		const heads = board.message
			.split("\n")
			.filter((line) => /^\S+ \w+ \(\d+\):$|^ {2}%/u.test(line));
		expect(heads).toEqual([
			"放置 neglected (1):",
			"  %3 放置 (次: 何をするか決める) 「残る」",
			"処理中 processing (1):",
			"  %1 処理中 「動く」",
			"確認中 checking (1):",
			"  %2 確認中 「見る」",
			"待機 waiting (1):",
			"  %4 待機 (オフ) 「待つ」",
			"needs action (0):",
		]);
		const status = await viaSocket(
			service,
			["orchestrator", "status"],
			coordinator,
		);
		expect(status.message).toContain(
			" · 放置 1 · 処理中 1 · 確認中 1 · 待機 1\n",
		);
		expect(status.data).toMatchObject({
			counts: { neglected: 1, processing: 1, checking: 1, waiting: 1 },
		});
	});

	it("starts one with every choice named, and only one", async () => {
		const { service, ports } = setup();
		await expect(
			viaSocket(service, ["orchestrator", "start"], undefined),
		).rejects.toThrow(
			/--root <path> を付けてください.*\/Users\/me\/orchestrator/u,
		);
		expect(ports.calls).toEqual([]);
		// Its profile is gone: it always runs Claude Code, on [orchestrator] model.
		await expect(async () =>
			viaSocket(
				service,
				["orchestrator", "start", "--root", "/srv/o", "--profile", "claude"],
				coordinator,
			),
		).rejects.toThrow(
			/--profile はなくなりました。.*\[orchestrator\] model、effort、env/u,
		);
		await viaSocket(
			service,
			["orchestrator", "start", "--root", "/srv/o"],
			undefined,
		);
		expect(ports.calls).toEqual(["orchestrator-start /srv/o"]);
		// The init line, then the person's grant DevHub says for them.
		expect(ports.delivered[0]?.[1]).toContain(GRANT_HEAD);
		expect(ports.delivered[0]?.[1]?.split("\n\n---\n\n")[0]).toBe(
			"[devhub.init] — devhub --tell board で現状を確認してください。",
		);
		await expect(
			viaSocket(
				service,
				["orchestrator", "start", "--root", "/srv/o"],
				undefined,
			),
		).rejects.toThrow(/もう動いています/u);
		const status = await viaSocket(
			service,
			["orchestrator", "status"],
			undefined,
		);
		expect(status.data).toMatchObject({ agentId: ORCHESTRATOR });
	});

	it("gives one subject's whole state in one call: a task, an item, or an agent", async () => {
		const { service, ports } = orchestrated();
		const PR = "https://github.com/acme/app/pull/9";
		ports.items = [
			knownItem(PR, {
				title: "設定画面",
				assignedToMe: false,
				boards: [{ ref: "acme/7", lane: "Review" }],
				pull: pullState({
					review: "changes_requested",
					unresolved: 2,
					awaiting: 2,
					checks: "failing",
				}),
			}),
		];
		const lonely = await viaSocket(
			service,
			["--json", "status", "acme/app#9"],
			undefined,
		);
		expect(lonely.data).toMatchObject({
			subject: "item",
			item: {
				kind: "pr",
				ref: "pr=acme/app#9",
				state: "open",
				assigned: false,
				inPopulation: false,
				projects: [{ project: "acme/7", lane: "Review" }],
				pullRequest: { review: "changes_requested", unresolved: 2 },
			},
			tasks: [],
		});
		const worker = ports.spaces[0]!.agents[0]!;
		ports.spaces[0] = {
			...ports.spaces[0]!,
			agents: [{ ...worker, status: "idle", managed: true }],
		};
		const made = ports.service.tasks.newTask({
			title: "設定画面のレビュー対応",
			issue: "https://github.com/acme/app/issues/8",
		});
		const task = ports.store.syncPulls(made.id, [PR], made.updatedAt);
		ports.service.tasks.bindTask(task.id, [worker.id], "primary");
		// Its agent idle past the grace a task gets once it can move.
		ports.clock.now += 10 * 60_000;
		ports.service.observe();
		await tick();
		const linked = await viaSocket(
			service,
			["--json", "status", PR],
			undefined,
		);
		// Its Issue's card not read yet: 未読. Its events wait for the cards
		// (DevHub says nothing of its own about a task it cannot place): no
		// run went to its member.
		expect(linked.data).toMatchObject({
			tasks: [
				{ id: task.id, state: { kind: "unread", on: { kind: "github" } } },
			],
		});
		const byTask = await viaSocket(
			service,
			["--json", "status", `%${String(task.id)}`],
			undefined,
		);
		expect(byTask.data).toMatchObject({
			subject: "task",
			task: { id: task.id },
			items: [{ ref: "pr=acme/app#9", pullRequest: { checks: "failing" } }],
			agents: [{ id: worker.id, status: "idle" }],
		});
		// What its member must hear is the task's rows to it, not a leader line.
		expect(
			rowsOf(ports.store.rows(), task.id).map(
				(one) => `${one.kind} ${one.marks}`,
			),
		).toEqual([
			expect.stringMatching(/^ci_failing /u),
			expect.stringMatching(/^review_comments /u),
			// The review's verdict is its own event (changes requested).
			`changes_requested ${PR}`,
		]);
		const byAgent = await viaSocket(
			service,
			["status", worker.id.slice(0, 4)],
			undefined,
		);
		expect(byAgent.data).toMatchObject({
			subject: "agent",
			agent: { id: worker.id },
			task: { id: task.id, title: "設定画面のレビュー対応" },
			workspace: { issue: null },
		});
		// Its task is said as the task says itself, its state included.
		const itself = (
			await viaSocket(service, ["task", "show", String(task.id)], undefined)
		).message.split("\n")[0]!;
		expect(itself).toMatch(/^%\d+ \S+ .*「設定画面のレビュー対応」$/u);
		expect(byAgent.message).toContain(`task: ${itself}`);
		await expect(
			viaSocket(service, ["status", "acme/app#404"], undefined),
		).rejects.toThrow(
			/は acme\/app#404 を読んでいません: 登録した Projects をまだ読んでいません。.*GitHub polling:/u,
		);
		await expect(
			viaSocket(service, ["status", "%99"], undefined),
		).rejects.toThrow(/%99 はありません/u);
	});

	it("lists what needs action on the board, and counts my items in status", async () => {
		const { service, ports } = orchestrated();
		const empty = await viaSocket(service, ["board"], undefined);
		expect(empty.data).toMatchObject({ needsAction: [] });
		expect(empty.message).toContain("needs action (0):");
		ports.github = {
			state: "active",
			assigned: 5,
			boards: [{ ref: "acme/7", title: "Team" }, { ref: "me/2" }],
		};
		const status = await viaSocket(
			service,
			["orchestrator", "status"],
			undefined,
		);
		expect(status.message).toContain("GitHub polling: active");
		expect(status.message).toContain(
			"GitHub polling: active, Projects で自分に割り当てられた開いている項目 5 件, Projects acme/7 me/2",
		);
		// More than GitHub's search gives: how many are not read, and what helps.
		ports.github = {
			state: "active",
			assigned: 1000,
			notGiven: 54,
			boards: [{ ref: "acme/7" }],
		};
		expect(
			(await viaSocket(service, ["orchestrator", "status"], undefined)).message,
		).toContain(
			"開いている項目 1000 件, GitHub の検索が返さなかった項目 54 件 (前に読めたものはそのときの内容、ほかは未読。1 回の検索が返すのは 1,000 件まで。タスクにリンクすれば読む), Projects acme/7",
		);
		// And an item DevHub has not read may be one of them.
		await expect(
			viaSocket(service, ["status", "acme/app#404"], undefined),
		).rejects.toThrow(
			/acme\/app#404 を読んでいません: 読めた範囲では、登録した Projects の開いている項目ではなく.*GitHub の検索が返さなかった項目 54 件/u,
		);
		// No Project registered: said plainly, never as a fault.
		ports.github = { state: "active", assigned: 0, boards: [] };
		const none = await viaSocket(
			service,
			["orchestrator", "status"],
			undefined,
		);
		expect(none.message).toContain(
			"GitHub polling: active, 自分への割り当てなし: Project の登録なし (タスクがリンクするカードは読みます)",
		);
		const at = Date.UTC(2026, 10, 5, 3, 0, 0);
		ports.github = {
			state: "active",
			boards: [{ ref: "acme/7" }],
			reading: { of: "assigned", page: 2 },
			lastAt: Date.UTC(2026, 10, 5, 3, 0, 0),
			lastOutcome: "failed",
			nextAt: Date.UTC(2026, 10, 5, 3, 3, 0),
			problem: "Project acme/7: Resource protected by SAML enforcement.",
			problemAt: Date.UTC(2026, 10, 5, 3, 0, 0),
		};
		const failing = await viaSocket(
			service,
			["orchestrator", "status"],
			undefined,
		);
		expect(failing.message).toContain(
			`GitHub polling: active, 対象はまだ分かっていません: searching the open items assigned to me, page 2 (the first full pass is not done: card events wait for it), Projects acme/7, last GraphQL poll ${dateTime(at)} (failed: Project acme/7: Resource protected by SAML enforcement.), next poll ${dateTime(at + 3 * 60_000)}, last error (since ${dateTime(at)}): Project acme/7: Resource protected by SAML enforcement.`,
		);
		// A request out, or the next right after it: never a next poll before the last.
		ports.github = {
			state: "active",
			boards: [{ ref: "acme/7" }],
			lastAt: Date.UTC(2026, 10, 5, 3, 0, 0),
			lastOutcome: "in_flight",
			nextAt: Date.UTC(2026, 10, 5, 2, 59, 0),
		};
		const out = await viaSocket(service, ["orchestrator", "status"], undefined);
		expect(out.message).toContain(
			`last GraphQL poll ${dateTime(at)} (in flight), next poll right after this one`,
		);
	});

	it("pauses events: an answer and a request go while paused; a script's line is kept and said once on resume (no queue)", async () => {
		const { service, ports } = orchestrated();
		ports.delivered = [];
		await viaSocket(service, ["orchestrator", "pause"], undefined);
		ports.service.tasks.newTask({ title: "仕事" });
		ports.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: { text: "推奨どおり", reversible: true },
			taskId: taskId(1),
			title: "one",
			markdown: "x",
		});
		// Shown at the next pass (no raiser to wait for).
		ports.service.observe();
		await ports.service.answers.give(escalationId(1), "a");
		// The answer, once: the main leader carries it, so no copy besides;
		// after the words, as DevHub's, what it does with them. The
		// leader's memory is empty: nothing goes with it.
		expect(ports.delivered.map(([, text]) => text)).toEqual([
			`!1 「a」\n${answerAbout({ id: taskId(1), title: "仕事" }, escalationId(1), "one")}`,
			answeredNext(escalationId(1)),
		]);
		ports.delivered = [];
		ports.service.leaderTurns.request("b");
		expect(ports.delivered.map(([, text]) => text)).toEqual([
			expect.stringMatching(/^%2 マスターからの依頼 .*\nb$/u),
		]);
		ports.delivered = [];
		expect(ports.service.lines.emit("custom.deploy", "staging").fate).toBe(
			"kept",
		);
		expect(ports.service.lines.emit("custom.build", "done").fate).toBe("kept");
		expect(ports.delivered).toEqual([]);
		expect(ports.service.board.wire()).toMatchObject({ paused: true });
		// Kept as rows of the ledger, not dispatched: nothing in the log yet.
		expect(
			ports.service.lines.eventLog(2).map((one) => one.type),
		).not.toContain("custom.deploy");
		const resumed = await viaSocket(
			service,
			["orchestrator", "resume"],
			undefined,
		);
		expect(resumed.data).toEqual({ paused: false, mode: "full" });
		// Each said once, on the turn-on, and never again.
		const said = () =>
			ports.delivered
				.map(([, text]) => text)
				.join("\n")
				.match(/\[custom\.(deploy|build)\][^\n]*/gu);
		expect(said()).toEqual([
			"[custom.deploy] — スクリプトか別のツールが送った知らせ (custom.deploy): staging",
			"[custom.build] — スクリプトか別のツールが送った知らせ (custom.build): done",
		]);
		ports.service.observe();
		expect(said()).toHaveLength(2);
	});

	it("lists recent events with what came of them, as lines or as data", async () => {
		const { service, ports } = orchestrated();
		ports.service.tasks.newTask({ title: "仕事" });
		ports.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: { text: "推奨どおり", reversible: true },
			taskId: taskId(1),
			title: "決めて",
			markdown: "A?",
		});
		// Shown at the next pass (no raiser to wait for).
		ports.service.observe();
		await ports.service.answers.give(escalationId(1), "A");
		ports.service.lines.emit("custom.deploy", "staging");
		const listed = await viaSocket(
			service,
			["orchestrator", "events", "--last", "5"],
			coordinator,
		);
		expect(listed.message).toMatch(
			/delivered +\[person.answered\] %1「仕事」 !1「決めて」/u,
		);
		expect(listed.message).toMatch(/\[custom\.deploy\] — .*: staging/u);
		expect(
			(
				await viaSocket(
					service,
					["orchestrator", "events", "--last", "1"],
					coordinator,
				)
			).message,
		).not.toContain("[init]");
		const parsed = parseTellArguments(["orchestrator", "events", "--json"]);
		expect(parsed).toMatchObject({
			kind: "tell",
			json: true,
			command: { verb: "orchestrator-events", last: 20 },
		});
		const data = (
			await viaSocket(service, ["orchestrator", "events"], coordinator)
		).data as { events: { type: string; fate: string; event: unknown }[] };
		// Full sends each at once: nothing waits for a batch.
		expect(data.events.map((one) => [one.type, one.fate])).toEqual([
			["devhub.init", "delivered"],
			["person.answered", "delivered"],
			["custom.deploy", "delivered"],
		]);
		expect(
			data.events.find((one) => one.type === "person.answered")?.event,
		).toMatchObject({
			type: "person.answered",
			escalationId: 1,
		});
		expect(
			parseTellArguments(["orchestrator", "events", "--last", "0"]),
		).toMatchObject({ kind: "invalid" });
	});

	it("emits custom events: at once while on, kept while off and said once on; a filtered type is refused", async () => {
		const { service, ports } = orchestrated();
		// The router at rest: each turn it carries is over at the next
		// reading (one turn per subject, and these share one).
		for (const space of ports.spaces)
			for (const one of space.agents)
				if (one.id === "bbbb2222-0000")
					(one as { status: string }).status = "idle";
		ports.delivered = [];
		const emit = (type: string, text: string) =>
			viaSocket(
				service,
				["orchestrator", "emit", "--type", type, "--text", text],
				undefined,
			);
		const line =
			"[custom.deploy] — スクリプトか別のツールが送った知らせ (custom.deploy): staging OK";
		await viaSocket(service, ["orchestrator", "pause"], undefined);
		const kept = await emit("custom.deploy", "staging OK");
		expect(kept.message).toContain(line);
		expect(kept.message).toMatch(/保留 \(off\)/u);
		expect(kept.data).toMatchObject({ fate: "kept", type: "custom.deploy" });
		// The same type and text fold into one row.
		await emit("custom.deploy", "staging OK");
		expect(ports.delivered).toEqual([]);
		expect(
			ports.store
				.rows()
				.filter((row) => row.kind === "emitted")
				.map((row) => row.marks),
		).toEqual(["custom.deploy staging OK"]);
		await viaSocket(service, ["orchestrator", "resume"], undefined);
		expect(ports.delivered.map(([, text]) => text)).toEqual([line]);
		// Said once: the row is gone, and a later pass says nothing more.
		ports.service.observe();
		expect(ports.delivered).toHaveLength(1);
		expect(ports.store.rows().filter((row) => row.kind === "emitted")).toEqual(
			[],
		);
		// On, it goes at once.
		const delivered = await emit("custom.deploy", "staging OK");
		expect(delivered.data).toMatchObject({ fate: "delivered" });
		expect(delivered.message).toMatch(/-- delivered$/u);
		expect(ports.delivered).toHaveLength(2);
		// The same again is a new line too, not folded into the one just
		// said: it goes once the router's turn on that one is over.
		ports.service.observe();
		expect((await emit("custom.deploy", "staging OK")).data).toMatchObject({
			fate: "delivered",
		});
		expect(ports.delivered).toHaveLength(3);
		// Its turn over at the next reading: said, the row gone.
		ports.service.observe();
		// A type [orchestrator] events filters out is refused: a non-zero exit
		// with the reason, and nothing is sent or kept, on or off.
		ports.events = ["custom.*", "!custom.noise"];
		await expect(emit("custom.noise", "x")).rejects.toThrow(
			/custom\.noise は \[orchestrator\] events で外されていて/u,
		);
		await viaSocket(service, ["orchestrator", "pause"], undefined);
		await expect(emit("custom.noise", "x")).rejects.toThrow(
			/何も送らず取っておいてもいません/u,
		);
		expect(ports.store.rows().filter((row) => row.kind === "emitted")).toEqual(
			[],
		);
		expect(ports.delivered).toHaveLength(3);
		for (const bad of [
			["orchestrator", "emit", "--type", "deploy", "--text", "x"],
			["orchestrator", "emit", "--type", "custom.Deploy", "--text", "x"],
			["orchestrator", "emit", "--type", "custom.deploy"],
		])
			expect(parseTellArguments(bad)).toMatchObject({ kind: "invalid" });
		expect(
			parseTellArguments([
				"orchestrator",
				"emit",
				"--type",
				"custom.x",
				"--text",
				"-",
			]),
		).toMatchObject({ command: { verb: "orchestrator-emit", text: "-" } });
	});

	it("lists the person's timers; set and clear are gone", async () => {
		const { service } = orchestrated();
		expect(
			(await viaSocket(service, ["orchestrator", "timer", "list"], undefined))
				.message,
		).toMatch(/^タイマーはありません/u);
		for (const args of [
			["orchestrator", "timer", "set", "sweep", "30m"],
			["orchestrator", "timer", "clear", "sweep"],
		])
			expect(parseTellArguments(args)).toMatchObject({
				kind: "invalid",
				message: expect.stringMatching(
					/はなくなりました。リーダーは自分のタイマーを作りません/u,
				),
			});
	});
});

describe("what the leader may not answer, and the person ends", () => {
	function world() {
		const { service, ports } = setup();
		ports.conversations.get("aaaa1111-0000")!.pending = [];
		ports.service.leaderTurns.assign(anAgentId("bbbb2222-0000"));
		ports.forks = { isFork: (id: string) => id === "handler-0000" };
		ports.service.tasks.newTask({ title: "A" });
		ports.service.tasks.newTask({ title: "B" });
		return { service, ports };
	}

	it("refuses to answer the person's escalation, and stops only a running fork", async () => {
		const { service } = world();
		expect(() =>
			viaSocket(service, ["escalation", "answer", "1", "はい"], coordinator),
		).toThrow(/ボードに出たものに答えるのはマスターだけです/u);
		await expect(
			viaSocket(
				service,
				["orchestrator", "forks", "stop", "fork-9"],
				undefined,
			),
		).rejects.toThrow(/は実行中ではありません/u);
	});
});
