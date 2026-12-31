import { idsIn } from "../../../orchestrator/taskStore.testKit.js";
import { anAgentId, aTroubleNumber } from "../../../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { parseTellArguments } from "../command.js";
import { parsePaneOrigin } from "../../../../model/paneOrigin.js";
import { coordinator, viaSocket, orchestrated } from "../service.testKit.js";

describe("trouble", () => {
	it("raises a separate trouble from no task with --no-task; a report from a finished task is raised, never refused", async () => {
		const { service } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		const raised = await run([
			"trouble",
			"new",
			"--title",
			"DevHub への要望: 案内が分かりにくい",
			"--body",
			"どこで迷ったか",
			"--no-task",
		]);
		expect(raised.message).toMatch(
			/^困りごと trouble 1「DevHub への要望: 案内が分かりにくい」を別タスク %1 に上げました。作業を続けてください。$/u,
		);
		expect(raised.data).not.toHaveProperty("about");
		expect(() =>
			run(["trouble", "new", "--title", "止まる", "--body", "b", "--blocking"]),
		).toThrow(/--task <t>.*--no-task/u);
		await run(["task", "new", "--title", "済んだ"]);
		await run([
			"task",
			"done",
			"2",
			"--body",
			"終わりました",
			"--no-visual-appropriate",
		]);
		const late = await run([
			"trouble",
			"new",
			"--title",
			"完了後に気づいた",
			"--body",
			"通知が誤っていた",
			"--task",
			"2",
			"--blocking",
		]);
		expect(late.message).toContain("困りごと trouble 2「");
	});

	it("trouble new on a closed task is raised apart from it, and says so; one there never was is refused", async () => {
		const { service, ports } = orchestrated();
		const closed = ports.store.createTask({ title: "済んだ" }, 1);
		ports.store.close(closed.id, { what: "完了" }, 2);
		const on = (task: string) =>
			viaSocket(
				service,
				[
					...["trouble", "new", "--title", "完了後に気づいた"],
					...["--body", "通知が誤っていた", "--task", task, "--blocking"],
				],
				coordinator,
			);
		const raised = await on(String(closed.number));
		expect(raised.message).toContain(
			`%${String(closed.number)} はもう閉じているので、タスクから離して上げました。`,
		);
		expect(raised.data).toMatchObject({
			blocking: false,
			markdown: expect.stringContaining(`%${String(closed.number)}「済んだ」`),
		});
		await expect(on("99")).rejects.toThrow(/%99 はありません/u);
	});

	it("trouble list and trouble show read the open reports; an empty list names the other noun's list", async () => {
		const { service } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		const none = await run(["trouble", "list"]);
		expect(none.message).toMatch(/^開いている困りごとはありません/u);
		expect(none.message).toContain("escalation list");
		expect((await run(["escalation", "list"])).message).toContain(
			"trouble list",
		);
		await run([
			"trouble",
			"new",
			"--title",
			"案内が分かりにくい",
			"--body",
			"どこで迷ったか",
			"--no-task",
		]);
		const listed = await run(["trouble", "list"]);
		expect(listed.message).toMatch(
			/^trouble 1 {2}open {2}%1 {2}separate {2}/mu,
		);
		expect(listed.message).toContain("案内が分かりにくい");
		expect(listed.data).toMatchObject({
			troubles: [{ number: 1, title: "案内が分かりにくい" }],
		});
		expect((await run(["trouble", "list", "--task", "1"])).message).toContain(
			"trouble 1",
		);
		const shown = await run(["trouble", "show", "1"]);
		expect(shown.message).toContain("案内が分かりにくい");
		expect(shown.message).toContain("どこで迷ったか");
		await expect(run(["trouble", "show", "9"])).rejects.toThrow(
			/trouble list/u,
		);
	});

	it("a trouble on several tasks is listed once with all of them, under each of them, and says that it stops them", async () => {
		const { service, ports } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		const ids = ["A", "B"].map(
			(title) => ports.service.tasks.newTask({ title }).id,
		);
		ports.store.raiseTrouble(
			{
				taskId: ids[0]!,
				taskIds: ids,
				blocking: true,
				origin: "devhub",
				title: "GitHub を読めない",
				markdown: "本文",
			},
			0,
		);
		const listed = await run(["trouble", "list"]);
		expect(listed.message).toMatch(/^trouble 1 {2}open {2}%1,%2 {2}blocking /u);
		expect(listed.message.split("\n")).toHaveLength(1);
		expect(listed.data).toMatchObject({
			troubles: [{ number: 1, taskIds: ids }],
		});
		for (const number of [1, 2])
			expect(
				(await run(["trouble", "list", "--task", String(number)])).message,
			).toContain("trouble 1");
		const shown = (await run(["trouble", "show", "1"])).message;
		for (const number of [1, 2])
			expect(shown).toContain(`task: %${String(number)}`);
		expect(shown).toContain("同じ原因で %1、%2 を止めている");
		expect(shown).toContain('actions: "再試行", "知らせを止める"');
		// The person knows of it.
		ports.store.setTrouble(idsIn(ports.store).trouble(1), (one) => ({
			...one,
			seen: { at: 1 },
		}));
		expect((await run(["trouble", "list"])).message).toMatch(
			/^trouble 1 {2}seen {2}%1,%2 {2}blocking /u,
		);
		expect((await run(["trouble", "show", "1"])).message).toMatch(
			/\[seen\][^]*actions: "再試行"$/u,
		);
	});

	it("trouble edit: anyone revises a report's words; it stands with its number, the words it had kept with who and when; trouble separate is anyone's too", async () => {
		const { service, ports } = orchestrated();
		const run = (args: string[], caller = coordinator) =>
			viaSocket(service, args, caller);
		await run(["task", "new", "--title", "不具合の例"]);
		ports.service.tasks.bindTask(
			idsIn(ports.store).task(1),
			anAgentId("aaaa1111-0000-4000-8000-000000000000"),
		);
		const worker = parsePaneOrigin(
			"local\tf0000000-0000-4000-8000-00000000005c\taaaa1111-0000-4000-8000-000000000000",
		);
		const raised = await run([
			"trouble",
			"new",
			"--title",
			"壊れた",
			"--body",
			"動かない",
			"--blocking",
			"--task",
			"1",
		]);
		expect(raised.message).toContain("困りごと trouble 1「");
		// The member revises the leader's report.
		const byMember = await run(
			["trouble", "edit", "1", "--title", "worktree を作れない"],
			worker,
		);
		expect(byMember.message).toMatch(
			/^trouble 1「worktree を作れない」を書き直しました \(版 1。状態も番号もそのままで/u,
		);
		await viaSocket(
			service,
			["trouble", "edit", "1", "--body", "git worktree add が exit 128"],
			undefined,
		);
		const now = ports.store.troubleCalled(aTroubleNumber(1));
		expect(now).toMatchObject({
			number: 1,
			taskId: idsIn(ports.store).task(1),
			blocking: true,
			title: "worktree を作れない",
			markdown: "git worktree add が exit 128",
		});
		expect(now.handled).toBeUndefined();
		expect(
			now.revisions?.map((one) => [one.by, one.title, one.markdown]),
		).toEqual([
			[
				{ kind: "agent", agentId: "aaaa1111-0000-4000-8000-000000000000" },
				"壊れた",
				"動かない",
			],
			[{ kind: "outside" }, "worktree を作れない", "動かない"],
		]);
		const shown = (await run(["task", "show", "1"])).message;
		expect(shown).toContain("revised: by aaaa1111-0000-4000-8000-000000000000");
		expect(shown).toContain("revised: by outside");
		await expect(
			run(["trouble", "edit", "1", "--title", "worktree を作れない"]),
		).rejects.toThrow(/はもうその文面です/u);
		expect(parseTellArguments(["trouble", "edit", "1"])).toMatchObject({
			kind: "invalid",
		});
		// Moved by the member, which did not raise it.
		await run(["trouble", "separate", "1", "--reason", "回避できた"], worker);
		expect(ports.store.troubleCalled(aTroubleNumber(1)).moved?.by).toEqual({
			kind: "agent",
			agentId: "aaaa1111-0000-4000-8000-000000000000",
		});
		const own = ports.store.troubleCalled(aTroubleNumber(1)).taskId;
		expect(ports.store.task(own)?.title).toBe("困りごと: worktree を作れない");
		await run([
			"trouble",
			"edit",
			"1",
			"--title",
			"git worktree add が失敗する",
		]);
		expect(ports.store.task(own)?.title).toBe(
			"困りごと: git worktree add が失敗する",
		);
		await run([
			"task",
			"edit",
			String(ports.store.taskNumber(own!)),
			"--title",
			"worktree の件",
		]);
		await run(["trouble", "edit", "1", "--title", "worktree を作れない (再)"]);
		expect(ports.store.task(own)?.title).toBe("worktree の件");
	});

	// A trouble reads as an escalation does wherever the CLI lists them.
	it("lists a trouble as it lists an escalation: the board's line, task show's block", async () => {
		const { service } = orchestrated();
		const run = (args: string[]) => viaSocket(service, args, coordinator);
		await run(["task", "new", "--title", "完了の例"]);
		await run(["task", "new", "--title", "不具合の例"]);
		await run([
			"task",
			"done",
			"1",
			"--body",
			"終わりました",
			"--no-visual-appropriate",
		]);
		const raised = await run([
			"trouble",
			"new",
			"--title",
			"通知が誤っている",
			"--body",
			"CI は通っている",
			"--blocking",
			"--task",
			"2",
		]);
		expect(raised.message).toContain("困りごと trouble 1「");
		expect((await run(["status", "%2"])).message.split("\n")[1]).toMatch(
			/^\? trouble 1「通知が誤っている」 asked just now$/u,
		);
		// `task show` prints an escalation's block so once shown; a draft, as here,
		// `escalation show` does.
		const done = (await run(["escalation", "show", "1"])).message;
		const trouble = (await run(["task", "show", "2"])).message;
		// Lines either may have or not (what DevHub recorded raising it,
		// its links) aside.
		const shape = (lines: readonly string[]) =>
			lines
				.filter((line) => !/^(起票のきっかけ|links): /u.test(line))
				.map((line) =>
					line
						.replace(/^(!\d+|trouble \d+) .*$/u, "<ref> <title>")
						.replace(/^origin: .*$/u, "origin: <origin>")
						.replace(/^--- the (question|report), .*$/u, "--- <at>")
						.replace(/^(options|actions): .*$/u, "<buttons>"),
				);
		expect(shape(done.split("\n").slice(1))).toEqual([
			"<ref> <title>",
			"origin: <origin>",
			"--- <at>",
			"終わりました",
			"<buttons>",
		]);
		expect(shape(trouble.split("\n\n")[1]!.split("\n"))).toEqual([
			"<ref> <title>",
			"origin: <origin>",
			"--- <at>",
			"CI は通っている",
			"<buttons>",
		]);
		expect(trouble).toContain('actions: "再試行", "閉じる"');
		expect(trouble).not.toMatch(/^trouble 1 \(blocking/mu);
	});
});
