import { declaredOf } from "./orchestratorWorld.testKit.js";
import type { OrchestratorBoardWire } from "../../ipc/orchestratorBoard.js";
import type { TaskId } from "../../model/ids.js";
import { itemAt } from "../../model/github.testKit.js";
import { loopTurn, nextMoment } from "../../model/waiting.testKit.js";
import { TROUBLE_SCREENING_TAG } from "../../model/orchestratorEvents.js";
import { tasksIn } from "../../ipc/orchestratorBoard.testKit.js";
import { describe, expect, it } from "vitest";
import { escalationState } from "../../model/escalations.js";
import { type OrchestratorServicePorts } from "./orchestratorService.js";
import { QUICK_STEP_LONGEST_MS } from "./quickAsk.js";
import { troubleOpen, TROUBLE_SCREENING_MS } from "../../model/troubles.js";
import {
	readBack,
	WORKER,
	world,
	REVIEW_BODY,
	issue,
	ISSUE_URL,
	raisedNow,
	taskWithMember,
	aReport,
	agentIn,
} from "./orchestratorWorld.testKit.js";
import { taskWireOf } from "./boardWire.testKit.js";

describe("never swallowed: a DevHub bug is the person's, as a rule-based escalation", () => {
	it("a separate trouble's task waits on the master: 回答待ち on the board, its header and the Sidebar's count, as a blocking one's task is; moved, the task it left is not", async () => {
		const run = world();
		const task = taskWithMember(run, { title: "A" });
		/** The state the board says of task `id`. */
		const state = (id: TaskId | undefined) =>
			run.service.board.wire().tasks.find((each) => each.id === id)?.state.kind;
		// It lets the work go on: on a task of its own.
		const beside = run.service.troubles.fileTrouble(
			aReport(task.id, { blocking: false, title: "通知が二重に届く" }),
		);
		expect(run.store.task(beside.taskId)?.tracking).toBe(true);
		// The leader's review of an agent's report is a turn on it (確認中);
		// that turn over, the report waits on the master.
		run.routerDone();
		expect(state(beside.taskId)).toBe("answer");
		expect(state(task.id)).not.toBe("answer");
		// A blocking one holds the task it is on; moved (trouble separate, by
		// anyone), its new task waits on the master and the task it left does not.
		const slot = run.service.troubles.fileTrouble(
			aReport(task.id, { title: "worktree を作れない" }),
		);
		run.routerDone();
		// The member's run on what it was told meanwhile (no_progress) ends.
		await loopTurn();
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		run.later(1_000);
		await loopTurn();
		expect(state(task.id)).toBe("answer");
		const moved = run.service.troubles.separateTrouble(slot.id, {
			by: { kind: "person" },
		});
		expect(moved.taskId).not.toBe(task.id);
		expect(state(moved.taskId)).toBe("answer");
		expect(state(task.id)).not.toBe("answer");
		// Each report counted once on the board's 回答待ち (what the Sidebar
		// sums): one per task waiting on the master.
		expect(
			tasksIn(run.service.board.wire(), "answer")
				.flatMap((one) => one.troubles ?? [])
				.map((one) => one.id)
				.sort(),
		).toEqual([beside.id, slot.id].sort());
		// Handled, it waits on nothing: its task closes.
		run.service.troubles.handleTrouble(beside.id, "close");
		run.service.observe();
		await nextMoment();
		expect(run.store.task(beside.taskId)).toBeUndefined();
		expect(state(beside.taskId)).toBeUndefined();
	});

	it("a button leaves its task as the pass leaves it, told on at once: nothing published in between says 放置", async () => {
		for (const [how, issueUrl] of [
			["close", undefined],
			["retry", undefined],
			// Its cards are read again before it is told on.
			["close", ISSUE_URL],
		] as const) {
			const boards: OrchestratorBoardWire[] = [];
			const run = world({
				items: [issue()],
				readCard: () => Promise.resolve(),
				ports: {
					publish: (board) => {
						boards.push(board);
					},
				},
			});
			const task = run.service.tasks.newTask({
				title: "A",
				...(issueUrl === undefined ? {} : { issue: itemAt(issueUrl) }),
			});
			const said = () =>
				boards.map(
					(board) => board.tasks.find((one) => one.id === task.id)?.state.kind,
				);
			run.service.tasks.bindTask(task.id, WORKER);
			const trouble = run.service.troubles.fileTrouble(
				aReport(task.id, { title: "worktree を作れない" }),
			);
			run.routerDone();
			await loopTurn();
			expect(said().at(-1), how).toBe("answer");
			boards.length = 0;
			run.service.troubles.handleTrouble(trouble.id, how);
			await loopTurn();
			// Up to its member told: what follows is that turn's.
			expect(said().slice(0, said().indexOf("processing") + 1), how).toEqual(
				issueUrl === undefined ? ["processing"] : ["checking", "processing"],
			);
		}
	});

	it("a rule's report closed with its cause lets go what it held in the same pass: a done draft is on the board", async () => {
		const run = world();
		const task = taskWithMember(run, { title: "A" });
		const open = () =>
			run.service.troubles
				.all()
				.filter((one) => one.taskId === task.id && troubleOpen(one));
		for (let pass = 0; pass < 8 && open().length === 0; pass += 1) {
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			run.later(1_000);
			run.routerDone();
			await loopTurn();
		}
		expect(open().map((one) => one.condition?.kind)).toEqual(["no_progress"]);
		// Done said by a member at rest: what moved is the cause gone.
		const escalation = declaredOf(
			await run.service.endings.finishTask(task.id, {
				markdown: REVIEW_BODY,
				agentId: WORKER,
			}),
		);
		run.service.observe();
		expect(open()).toEqual([]);
		expect(escalationState(run.service.escalations.byId(escalation!.id)!)).toBe(
			"open",
		);
	});

	it("handling one trouble settles that one only: the other about the task stands, through 「閉じる」 and 「完了」", async () => {
		const run = world({
			finishTaskWork: async () => ["エージェントを止めた"],
		});
		const task = taskWithMember(run, { title: "A" });
		const report = (title: string, blocking: boolean) =>
			run.service.troubles.fileTrouble({
				taskId: task.id,
				blocking,
				title,
				markdown: "壊れた",
				origin: "leader",
			});
		// One blocking the task, the other on a task of its own about it.
		const slot = report("a", true);
		const beside = report("b", false);
		// The leader's reviews of the reports, turns of their own, over.
		run.routerDone();
		expect(slot.taskId).toBe(task.id);
		expect(beside.aboutId).toBe(task.id);
		expect(run.store.task(beside.taskId)?.tracking).toBe(true);
		run.service.troubles.handleTrouble(slot.id, "close");
		expect(run.service.troubles.trouble(slot.id)?.handled).toMatchObject({
			how: "close",
		});
		expect(run.service.troubles.trouble(beside.id)?.handled).toBeUndefined();
		// The member's done: 「完了」 closes the task; the other report stands
		// until the person handles it.
		run.routerDone();
		const done = await run.inTurn(() =>
			run.service.endings.finishTask(task.id, {
				markdown: REVIEW_BODY,
				agentId: WORKER,
			}),
		);
		expect(
			escalationState(run.service.escalations.byId(declaredOf(done).id)!),
		).toBe("open");
		await run.service.answers.give(declaredOf(done).id, "完了", "完了");
		await loopTurn();
		expect(run.store.task(task.id)).toBeUndefined();
		expect(run.service.troubles.trouble(beside.id)?.handled).toBeUndefined();
		expect(run.store.task(beside.taskId)).toBeDefined();
	});
});

describe("an agent's 困りごと: the leader checks it before the master is alerted", () => {
	const raised = (run: ReturnType<typeof world>) => {
		const task = taskWithMember(run, { title: "A" });
		const report = run.service.troubles.fileTrouble(
			aReport(task.id, {
				blocking: false,
				title: "CI がとても長い",
				markdown: "待っていたら不当な待ちと判定された",
			}),
		);
		return { task, report };
	};

	it("is put to the leader's check, the master not alerted yet; release raises it", () => {
		const run = world();
		const { report } = raised(run);
		expect(
			run.service.troubles.trouble(report.id)?.screening?.released,
		).toBeUndefined();
		expect(
			run.sent.filter((one) => one.includes(`[${TROUBLE_SCREENING_TAG}]`)),
		).toHaveLength(1);
		expect(run.sent.join("\n")).toContain(
			`trouble screen ${String(report.number)} answer --text`,
		);
		run.service.troubles.releaseTrouble(report.id, {
			by: { kind: "leader" },
			reason: "CI が本当に 1 時間かかる",
		});
		expect(
			run.service.troubles.trouble(report.id)?.screening?.released,
		).toMatchObject({
			by: { kind: "leader" },
			reason: "CI が本当に 1 時間かかる",
		});
		expect(() =>
			run.service.troubles.releaseTrouble(report.id, {
				by: { kind: "leader" },
				reason: "x",
			}),
		).toThrow(/確認待ちではありません/u);
	});

	it("answered by the leader: closed without the master, why kept on it, its task given the words", () => {
		const run = world();
		const { task, report } = raised(run);
		run.service.troubles.answerTrouble(report.id, {
			by: { kind: "leader" },
			text: "CI の待ちは escalation new で上げればよい",
			reason: "待ち方の誤解",
		});
		expect(run.service.troubles.trouble(report.id)?.handled).toMatchObject({
			how: "resolved",
			reason: "待ち方の誤解",
		});
		expect(
			(readBack(run).task(task.id)?.instruction ?? []).map((one) => one.text),
		).toEqual([
			expect.stringContaining("CI の待ちは escalation new で上げればよい"),
		]);
	});

	it("one DevHub raised is refused while its cause holds, saying what stands and how it ends; taken off once that is over", async () => {
		const run = world();
		const task = taskWithMember(run, { title: "止まる" });
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await nextMoment();
		const row = run.store.rows().find((one) => one.kind === "no_progress")!;
		expect(row).toBeDefined();
		const report = raisedNow(
			run.service.troubles.raiseByDevhub({
				taskId: task.id,
				blocking: true,
				origin: "devhub",
				title: "誰も解消できなかった",
				markdown: "body",
				condition: { subject: row.subject, kind: row.kind, marks: row.marks },
			}),
		);
		const resolve = () =>
			run.service.troubles.answerTrouble(report.id, {
				by: { kind: "leader" },
				text: "進めてよい",
				reason: "もう済んだ",
			});
		expect(resolve).toThrow(row.text);
		expect(resolve).toThrow(
			/ひとりでに閉じます.*trouble show 1 .*「再試行」か「閉じる」/u,
		);
		expect(run.service.troubles.trouble(report.id)?.handled).toBeUndefined();
		// Its event over: the leader takes it off.
		run.store.setRows(
			(one) => one.kind === "no_progress",
			() => [],
		);
		resolve();
		expect(run.service.troubles.trouble(report.id)?.handled).toMatchObject({
			how: "resolved",
			reason: "もう済んだ",
		});
		// What its task's history says of it.
		expect(taskWireOf(run, task.id).pastTroubles).toMatchObject([
			{
				id: report.id,
				title: "誰も解消できなかった",
				how: "resolved",
				reason: "もう済んだ",
			},
		]);
	});

	it("is released by itself when the check is not done in time: no report waits on the leader", () => {
		const run = world();
		const { report } = raised(run);
		run.later(TROUBLE_SCREENING_MS + 31_000);
		expect(
			run.service.troubles.trouble(report.id)?.screening?.released,
		).toMatchObject({
			by: { kind: "devhub" },
		});
	});
});

describe("a report DevHub raised by itself is read by quick_text before the person is alerted", () => {
	/** A member silent on DevHub's words past its limit: DevHub's own report. */
	const silent = (reading: OrchestratorServicePorts["troubleReading"]) => {
		const alerts: number[] = [];
		const asked: string[] = [];
		const run = world({
			ports: {
				troubleReading: (prompt) => {
					asked.push(prompt);
					return reading(prompt);
				},
				troubleRaised: (report) => {
					alerts.push(report.number);
				},
			},
		});
		taskWithMember(run, { title: "黙る" });
		const agent = agentIn(run, WORKER);
		agent.silentSince = run.clock.now();
		agent.sending = true;
		run.status(WORKER, "working");
		run.later(10 * 60_000);
		const report = () =>
			run.service.troubles
				.all()
				.find(
					(one) => troubleOpen(one) && one.condition?.kind === "words_untaken",
				);
		return { run, alerts, asked, report };
	};

	it("stands at once, alerts once the reading is added, marked the step's guess; the question carries the report, no secret", async () => {
		let answer: (reply: string | undefined) => void = () => undefined;
		const { run, alerts, asked, report } = silent(
			() =>
				new Promise((resolve) => {
					answer = resolve;
				}),
		);
		const raised = report();
		expect(raised).toBeDefined();
		await loopTurn();
		// The report stands; the person is not alerted yet.
		expect(alerts).toEqual([]);
		expect(asked).toHaveLength(1);
		expect(asked[0]).toContain(raised!.title);
		answer("メンバーの CLI が DevHub の書き込みを読めていないようです。");
		await loopTurn();
		await loopTurn();
		expect(alerts).toEqual([raised!.number]);
		const now = run.service.troubles
			.all()
			.find((one) => one.id === raised!.id)!;
		expect(now.reading).toContain(
			"なぜうまくいかなかったか（短い問いの見立て）",
		);
		expect(now.reading).toContain("確かめた事実ではありません");
		expect(now.reading).toContain(
			"> メンバーの CLI が DevHub の書き込みを読めていないようです。",
		);
		expect(run.logs.some((line) => line.includes("its reading added"))).toBe(
			true,
		);
	});

	it("a reading that fails is logged and the report alerted as raised: no new report, no second reading", async () => {
		const { run, alerts, asked, report } = silent(() =>
			Promise.reject(new Error("quick_text broke")),
		);
		await nextMoment();
		const raised = report()!;
		const before = raised.markdown;
		await loopTurn();
		await loopTurn();
		expect(alerts).toEqual([raised.number]);
		expect(
			run.service.troubles.all().find((one) => one.id === raised.id)!.markdown,
		).toBe(before);
		expect(
			run.logs.some(
				(line) =>
					line.includes("its reading failed") &&
					line.includes("quick_text broke"),
			),
		).toBe(true);
		expect(run.service.troubles.all().filter(troubleOpen)).toHaveLength(1);
		run.later(61_000);
		await loopTurn();
		expect(asked).toHaveLength(1);
	});

	it("no usable profile, or an empty answer: alerted as raised, said in the log", async () => {
		for (const reply of [undefined, "  "]) {
			const { run, alerts, report } = silent(() => Promise.resolve(reply));
			const raised = report()!;
			await loopTurn();
			await loopTurn();
			expect(alerts).toEqual([raised.number]);
			expect(
				run.service.troubles.all().find((one) => one.id === raised.id)!
					.markdown,
			).not.toContain("短い問いの見立て");
			expect(
				run.logs.some((line) =>
					line.includes(
						reply === undefined
							? "no usable quick_text profile"
							: "said nothing",
					),
				),
			).toBe(true);
		}
	});

	it("a reading that does not come in time: alerted as raised at its bound; a late answer is not added", async () => {
		let answer: (reply: string | undefined) => void = () => undefined;
		const { run, alerts, report } = silent(
			() =>
				new Promise((resolve) => {
					answer = resolve;
				}),
		);
		await nextMoment();
		const raised = report()!;
		await loopTurn();
		run.pass(QUICK_STEP_LONGEST_MS - 1);
		await nextMoment();
		expect(alerts).toEqual([]);
		run.pass(1);
		await nextMoment();
		expect(alerts).toEqual([raised.number]);
		answer("遅い答え");
		await loopTurn();
		await loopTurn();
		expect(alerts).toEqual([raised.number]);
		expect(
			run.service.troubles.all().find((one) => one.id === raised.id)!.markdown,
		).not.toContain("遅い答え");
		expect(run.logs.some((line) => line.includes("came after its alert"))).toBe(
			true,
		);
	});

	it("its cause over before its reading settles, no pass since: not alerted", async () => {
		let answer: (reply: string | undefined) => void = () => undefined;
		const { run, alerts, report } = silent(
			() =>
				new Promise((resolve) => {
					answer = resolve;
				}),
		);
		expect(report()).toBeDefined();
		await loopTurn();
		const agent = agentIn(run, WORKER);
		delete agent.silentSince;
		answer("説明");
		await loopTurn();
		await loopTurn();
		expect(alerts).toEqual([]);
		run.later(61_000);
		expect(report()).toBeUndefined();
	});

	it("handled before its reading settles: neither added nor alerted", async () => {
		let answer: (reply: string | undefined) => void = () => undefined;
		const { run, alerts, report } = silent(
			() =>
				new Promise((resolve) => {
					answer = resolve;
				}),
		);
		const raised = report()!;
		await loopTurn();
		run.service.troubles.handleTrouble(raised.id, "close");
		answer("説明");
		await loopTurn();
		await loopTurn();
		expect(alerts).toEqual([]);
		expect(
			run.logs.some((line) => line.includes("over before its alert")),
		).toBe(true);
	});

	it("is not resolved by the leader while the words are still not taken; it is once they are", async () => {
		const { run, report } = silent(() => Promise.resolve(undefined));
		await loopTurn();
		const raised = report()!;
		const resolve = () =>
			run.service.troubles.answerTrouble(raised.id, {
				by: { kind: "leader" },
				text: "進めてよい",
				reason: "読めている",
			});
		expect(resolve).toThrow(/原因がまだ続いています/u);
		const agent = agentIn(run, WORKER);
		delete agent.silentSince;
		resolve();
		expect(run.service.troubles.trouble(raised.id)?.handled?.how).toBe(
			"resolved",
		);
	});

	it("handled while it waited for another's reading: not read", async () => {
		const answers: ((reply: string) => void)[] = [];
		const { run, asked } = silent(
			() => new Promise((resolve) => void answers.push(resolve)),
		);
		await loopTurn();
		expect(asked).toHaveLength(1);
		const waiting = ["別の失敗", "もう一つの失敗"].map((title) =>
			raisedNow(
				run.service.troubles.raiseByDevhub({
					blocking: false,
					origin: "devhub",
					title,
					markdown: title,
				}),
			),
		);
		run.service.troubles.handleTrouble(waiting[0]!.id, "close");
		answers[0]!("説明");
		await loopTurn();
		await loopTurn();
		// The one still standing is read next.
		expect(asked).toHaveLength(2);
		expect(asked[1]).toContain("もう一つの失敗");
	});

	it("an agent's own report is not read: its alert waits for the leader's review alone", async () => {
		const asked: string[] = [];
		const run = world({
			ports: {
				troubleReading: (prompt) => {
					asked.push(prompt);
					return Promise.resolve("x");
				},
			},
		});
		const task = run.service.tasks.newTask({ title: "t" });
		run.service.troubles.fileTrouble(
			aReport(task.id, {
				blocking: false,
				title: "CLI が変",
				markdown: "body",
			}),
		);
		await loopTurn();
		expect(asked).toEqual([]);
	});
});

describe("an agent's report is checked by quick_text against the open ones before it is filed", () => {
	const raising = (same: OrchestratorServicePorts["troubleSame"]) => {
		const asked: string[] = [];
		const run = world({
			ports: {
				...(same === undefined
					? {}
					: {
							troubleSame: (prompt: string) => {
								asked.push(prompt);
								return same(prompt);
							},
						}),
			},
		});
		const report = (title: string) => ({
			blocking: false,
			title,
			markdown: `${title} の本文`,
			origin: "member" as const,
			raisedBy: WORKER,
		});
		return { run, asked, report };
	};

	it("with nothing open, files it without asking", async () => {
		const { run, asked, report } = raising(() => Promise.resolve("NONE"));
		const made = await run.service.troubles.raiseTrouble(report("一つめ"));
		expect(made.kind).toBe("raised");
		expect(asked).toEqual([]);
	});

	it("the same defect as an open one: not filed, that one returned", async () => {
		const { run, asked, report } = raising((prompt) =>
			Promise.resolve(/## (\d+):/u.exec(prompt)?.[1] ?? "NONE"),
		);
		const first = run.service.troubles.fileTrouble(
			report("--purpose を案内している"),
		);
		const made = await run.service.troubles.raiseTrouble(
			report("--purpose がない"),
		);
		expect(made).toEqual({
			kind: "same",
			report: expect.objectContaining({ id: first.id }),
		});
		expect(asked[0]).toContain("--purpose がない");
		expect(run.service.troubles.all().filter(troubleOpen)).toHaveLength(1);
	});

	it("NONE: filed", async () => {
		const { run, report } = raising(() => Promise.resolve("NONE"));
		run.service.troubles.fileTrouble(report("一つめ"));
		const made = await run.service.troubles.raiseTrouble(report("二つめ"));
		expect(made.kind).toBe("raised");
		expect(run.service.troubles.all().filter(troubleOpen)).toHaveLength(2);
	});

	it("whose task closed while it was checked is filed apart from it", async () => {
		let closing: () => void = () => undefined;
		const { run, report } = raising(() => {
			closing();
			return Promise.resolve("NONE");
		});
		run.service.troubles.fileTrouble(report("一つめ"));
		const task = run.service.tasks.newTask({ title: "移行" });
		closing = () => {
			run.store.close(task.id, { what: "外す" }, 1);
		};
		const made = await run.service.troubles.raiseTrouble({
			...report("二つめ"),
			taskId: task.id,
			blocking: true,
		});
		expect(made).toMatchObject({
			kind: "raised",
			apartFrom: { id: task.id },
			report: { blocking: false },
		});
	});

	it("a check that fails or answers nothing readable files it all the same, and DevHub says so once per cause", async () => {
		let reply: () => Promise<string | undefined> = () =>
			Promise.reject(new Error("boom"));
		const { run, report } = raising(() => reply());
		run.service.troubles.fileTrouble(report("一つめ"));
		expect(
			(await run.service.troubles.raiseTrouble(report("二つめ"))).kind,
		).toBe("raised");
		expect(
			(await run.service.troubles.raiseTrouble(report("三つめ"))).kind,
		).toBe("raised");
		reply = () => Promise.resolve("たぶん 1");
		expect(
			(await run.service.troubles.raiseTrouble(report("四つめ"))).kind,
		).toBe("raised");
		const checks = run.service.troubles
			.all()
			.filter((one) => one.condition?.kind === "trouble_same")
			.map((one) => one.condition?.marks);
		expect(checks).toEqual(["failed", "unclear"]);
		expect(
			run.service.troubles
				.all()
				.filter((one) => one.origin !== "devhub")
				.map((one) => one.title),
		).toEqual(["一つめ", "二つめ", "三つめ", "四つめ"]);
	});
});
