/**
 * `devhub --tell escalation …`.
 */

import { requestId } from "../../../../model/conversation.js";
import { DEVHUB_SUBJECT } from "../../../../model/subject.js";
import { taskSubject } from "../../../../model/subject.js";
import { itemAt } from "../../../../model/github.testKit.js";
import { linkId } from "../../../../model/github.js";
import { nextMoment } from "../../../../model/waiting.testKit.js";
import { anAgentId } from "../../../../model/ids.testKit.js";
import { escalationId, taskId } from "../../../../model/orchestrationIds.js";

import { describe, expect, it } from "vitest";
import { parseTellArguments } from "../command.js";
import { tellFromWords } from "../request.js";
import { parsePaneOrigin } from "../../../../model/paneOrigin.js";
import {
	BRIEF,
	tellSources,
	coordinator,
	viaSocket,
	ORCHESTRATOR,
	orchestrated,
} from "../service.testKit.js";

describe("escalations", () => {
	// The command line's --event and --pr
	// reach the orchestrator, through the mapping the app raises with.
	it("raises a member's suppress_event with its --event and --pr, as the app maps it", async () => {
		const { service, ports } = orchestrated();
		const PR = "https://github.com/acme/app/pull/42";
		const fresh = ports.service.tasks.newTask({
			title: "移行",
			issue: itemAt("https://github.com/acme/app/issues/1"),
		});
		const task = ports.store.syncPulls(fresh.id, [itemAt(PR)], fresh.updatedAt);
		ports.service.tasks.bindTask(task.id, anAgentId("aaaa1111-0000"));
		// What it mutes stands on the task: its pull request's CI failing.
		ports.store.setRows(
			() => false,
			() => [
				{
					subject: taskSubject(task.id),
					kind: "ci_failing",
					marks: { card: linkId(PR), head: "abc1234" },
					text: "CI が失敗しています",
					at: 1,
				},
			],
		);
		const worker = parsePaneOrigin("local\tscratch-id\taaaa1111-0000");
		const made = await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--event",
				"ci_failing",
				"--pr",
				PR,
				"--task",
				String(task.id),
				"--title",
				"外部要因の CI 失敗の通知を止めたい",
				"--body",
				BRIEF,
			],
			worker,
		);
		expect(made.data).toMatchObject({
			kind: "suppress_event",
			suppress: { event: "ci_failing", subject: linkId(PR) },
		});
	});

	it("lists, boards and counts DevHub's escalation that names no task on its tracking task, like any", async () => {
		const { service, ports } = orchestrated();
		const raised = ports.store.raiseByDevhub(
			{
				// A CLI's permission prompt of an agent no task has.
				condition: {
					subject: DEVHUB_SUBJECT,
					kind: "permission",
					marks: { agentId: anAgentId("w9"), request: requestId("r1") },
				},
				title: "権限の確認: W9 が rm を",
				markdown: "- rm -rf build",
			},
			Date.now(),
		).escalation;
		const on = ports.store.task(raised.taskId)!;
		expect(on).toMatchObject({
			tracking: true,
			title: "権限の確認: W9 が rm を を追跡",
		});
		const id = String(raised.id);
		const list = (await viaSocket(service, ["escalation", "list"], coordinator))
			.message;
		expect(list).toContain(`!${id}  open  %${String(on.id)}  question `);
		expect(list).not.toContain("undefined");
		const board = await viaSocket(service, ["board"], coordinator);
		expect(board.message).toContain(
			"回答待ち answer — マスターの答え待ち (1):",
		);
		expect(board.message).toContain(`? !${id} 「権限の確認: W9`);
		expect(board.message).not.toContain("about no task");
		expect(board.data).not.toHaveProperty("untasked");
		const status = await viaSocket(
			service,
			["orchestrator", "status"],
			coordinator,
		);
		expect(status.message).toContain("回答待ち 1");
		expect(status.message).not.toContain("タスクのないエスカレーション");
		expect(status.data).not.toMatchObject({ counts: { untasked: 1 } });
		expect(status.message).not.toMatch(/警報|alarm/u);
		// Its kind once: the subject leads with it.
		const shown = (
			await viaSocket(service, ["escalation", "show", id], coordinator)
		).message;
		expect(shown).toContain("origin: devhub (permission agent=w9 request=r1)");
		expect(shown).toContain(`task: %${String(on.id)}`);
		expect(shown).not.toMatch(/警報|alarm/u);
	});

	it("asks one question per escalation, on a task, and shows and lists it", async () => {
		const { service, ports } = orchestrated();
		expect(
			parseTellArguments([
				"escalation",
				"new",
				"--title",
				"x",
				"--body",
				BRIEF,
			]),
		).toMatchObject({
			kind: "invalid",
			message: expect.stringMatching(/--task を付けてください/u),
		});
		await viaSocket(service, ["task", "new", "--title", "移行"], coordinator);
		const made = await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				"1",
				"--title",
				"本番DBのマイグレーション",
				"--body",
				`${BRIEF}\n実行してよいですか?`,
				"--link",
				"https://github.com/acme/app/pull/7",
			],
			undefined,
		);
		// A draft first, the task's: on the board once shown.
		expect(made.data).toMatchObject({
			id: 1,
			taskId: 1,
			state: "draft",
		});
		expect(made.message).toMatch(/の下書きとして上げました/u);
		expect(made.message).toMatch(/マスターのボードに出ます/u);
		// The router's turn that made the task ends: it is on the board.
		ports.spaces = ports.spaces.map((space) => ({
			...space,
			agents: space.agents.map((one) =>
				one.id === ORCHESTRATOR ? { ...one, status: "idle" } : one,
			),
		}));
		ports.service.observe();
		await nextMoment();
		expect(
			ports.service.escalations.byId(escalationId(1))?.draft,
		).toBeUndefined();
		expect(ports.service.states.all().get(taskId(1))?.kind).toBe("answer");
		await ports.service.answers.give(escalationId(1), "実行してよい");
		await nextMoment();
		// Closed, it is kept (the last ones) and shown answered; the list is
		// of the pending ones.
		const answered = await viaSocket(
			service,
			["escalation", "show", "1"],
			coordinator,
		);
		expect(answered.message).toContain("[answered]");
		expect(answered.message).toContain("実行してよい");
		expect(
			(await viaSocket(service, ["escalation", "list"], coordinator)).message,
		).toMatch(/^エスカレーションはありません \(.*trouble list です\)。$/u);
		// A follow-up is a new one; one that no longer stands is withdrawn.
		await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				"1",
				"--title",
				"staging も",
				"--body",
				BRIEF,
			],
			undefined,
		);
		await viaSocket(
			service,
			["escalation", "withdraw", "!2", "--note", "不要"],
			coordinator,
		);
		expect(() =>
			viaSocket(
				service,
				["escalation", "list", "--state", "withdrawn", "--task", "1"],
				coordinator,
			),
		).toThrow(/--state withdrawn はなくなりました/u);
		// A CLI's prompt and question DevHub raises are of the kind
		// observed: the old names are refused, naming it.
		for (const kind of ["permission", "member_question"])
			expect(
				parseTellArguments(["escalation", "list", "--kind", kind]),
			).toMatchObject({
				kind: "invalid",
				message: expect.stringMatching(
					new RegExp(
						`--kind ${kind} はなくなりました。.*は --kind question です`,
						"u",
					),
				),
			});
		// What each was raised in, recorded by DevHub: nothing known here (no
		// caller's turn), so none — never "unknown". A filter over the open
		// ones (the closed ones are gone).
		expect((made.data as { cause?: unknown }).cause).toBeUndefined();
		expect(
			(
				await viaSocket(
					service,
					["escalation", "list", "--cause", "timer.review_plan"],
					coordinator,
				)
			).message,
		).toMatch(
			/^timer\.review_plan で上がったエスカレーションはありません \(.*trouble list です\)。$/u,
		);
		// The verbs of a thread are gone, each saying where its job went.
		for (const verb of ["ask", "hold", "wait", "resume", "close", "link"])
			expect(parseTellArguments(["escalation", verb, "1"])).toMatchObject({
				kind: "invalid",
				message: expect.stringMatching(
					/はなくなりました。エスカレーションは 1 つの問いとその答えです/u,
				),
			});
		// No question on a done task.
		ports.store.close(taskId(1), { what: "完了" }, Date.now());
		await expect(
			viaSocket(
				service,
				["escalation", "new", "--task", "1", "--title", "x", "--body", BRIEF],
				undefined,
			),
		).rejects.toThrow(
			/%1 「[^」]+」: \S+ に 完了 で閉じました.*。閉じたものは読むだけで、何も変えていません/u,
		);
	});

	it("attaches the pictures the command sent, and refuses what is not one", async () => {
		const { service, ports } = orchestrated();
		ports.service.tasks.newTask({ title: "ログイン画面" });
		const png = Buffer.from([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1,
		]);
		const send = (argv: readonly string[], files: Record<string, string>) => {
			const words = tellFromWords(
				argv,
				"/srv/app",
				"/home/d",
				undefined,
				files,
			);
			if (words.kind !== "tell") throw new Error(JSON.stringify(words));
			return service.run(words.command, undefined);
		};
		const raise = (...attach: string[]) => [
			"escalation",
			"new",
			"--task",
			"1",
			"--title",
			"ログイン画面の新デザインを出してよいか",
			"--body",
			`${BRIEF}\n\n![修正後](shot.png)\n\n![修正前](before.png)`,
			...attach.flatMap((one) => ["--attach", one]),
		];
		const made = await send(
			raise("out/shot.png=修正後のログイン画面", "before.png=修正前"),
			{
				"/srv/app/out/shot.png": png.toString("base64"),
				"/srv/app/before.png": png.toString("base64"),
			},
		);
		expect(made.message).toContain(
			"画像を 2 枚、本文の置いた箇所に添付しました",
		);
		expect(
			ports.attached
				.at(-1)!
				.map((one) => [one.name, one.caption, one.bytes.length]),
		).toEqual([
			["shot.png", "修正後のログイン画面", png.length],
			["before.png", "修正前", png.length],
		]);
		await expect(
			send(raise("notes.txt"), { "/srv/app/notes.txt": "aGk=" }),
		).rejects.toThrow(/notes.txt は画像として扱えません/u);
		expect(parseTellArguments(raise("att-00000000"))).toMatchObject({
			kind: "invalid",
			message: expect.stringMatching(/添付の id はなくなりました/u),
		});
		expect(parseTellArguments(["attachment", "add", "shot.png"])).toMatchObject(
			{
				kind: "invalid",
				message: expect.stringMatching(/escalation new … --attach/u),
			},
		);
	});

	it("escalation answer is gone: the screening turn answers with escalation screen ID answer; the board is the person's", () => {
		for (const line of [
			["escalation", "answer", "1", "--yes", "--reason", "x"],
			["escalation", "answer", "1", "--option", "a"],
		])
			expect(parseTellArguments(line)).toMatchObject({
				kind: "invalid",
				message: expect.stringMatching(
					/escalation answer はなくなりました。.*escalation screen ID answer --text/u,
				),
			});
		// Nothing a tell command can carry reaches an answer.
		for (const [file, source] of tellSources()) {
			expect(source, file).not.toMatch(/\.answer\(\s*command\.id/u);
			expect(source, file).not.toMatch(/role:\s*"human"/u);
		}
	});
});
