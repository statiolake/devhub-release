import { describe, expect, it } from "vitest";
import { MEMORY_LINES } from "../../model/leaderMemory.js";
import {
	tasksFromJson,
	tasksJson,
} from "../../model/tasksStorage/current/file.js";
import { ORCH, world, REC, BODY } from "./orchestratorWorld.testKit.js";

describe("the leader's memory", () => {
	const HEAD = "■ リーダーの記憶";
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	const lesson = (text: string) => ({ text, at: 1, from: 1 });

	it("reads the master's answer with a quick_text step and keeps the one line it draws, read back after a restart", async () => {
		const asked: string[] = [];
		const run = world({
			ports: {
				memoryReading: (prompt) => {
					asked.push(prompt);
					return Promise.resolve(
						"ADD: 本番 DB に触る日取りはリーダーが決めず、マスターに聞く",
					);
				},
			},
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		const one = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await run.service.answers.give(one.id, "月曜に");
		await settle();
		await settle();
		expect(asked).toHaveLength(1);
		expect(asked[0]).toContain("ツールは使わないでください");
		expect(asked[0]).toContain("■ マスターの答え: 「月曜に」");
		expect(asked[0]).toContain("リーダー自身がマスターに上げた");
		const kept = {
			text: "本番 DB に触る日取りはリーダーが決めず、マスターに聞く",
			from: one.id,
		};
		expect(run.store.lessons()).toEqual([expect.objectContaining(kept)]);
		const read = tasksFromJson(
			JSON.parse(JSON.stringify(tasksJson(run.store.file))),
		);
		expect(read.lessons).toEqual([expect.objectContaining(kept)]);
		expect(run.logs.some((line) => line.includes("learned (added)"))).toBe(
			true,
		);
	});

	it("a reading that fails or does not read is logged and nothing is learned: no report", async () => {
		for (const reading of [
			() => Promise.reject(new Error("quick_text broke")),
			() => Promise.resolve("たぶん覚えておくとよいです"),
		]) {
			const run = world({ ports: { memoryReading: reading } });
			const task = run.service.tasks.newTask({ title: "移行" });
			const one = run.service.escalations.raise({
				origin: "leader",
				kind: "question",
				recommendation: REC,
				taskId: task.id,
				title: "本番DB",
				markdown: BODY,
			});
			await run.service.answers.give(one.id, "月曜に");
			await settle();
			await settle();
			expect(run.store.lessons()).toEqual([]);
			expect(run.service.troubles.all()).toEqual([]);
			expect(run.logs.some((line) => line.includes("nothing learned"))).toBe(
				true,
			);
			expect(run.service.board.wire().memory.failure).toEqual(
				expect.objectContaining({ from: one.id }),
			);
		}
	});

	it("a full list takes only a REPLACE: an ADD is a failure shown in the person's view, cleared by the next reading that reads", async () => {
		const replies = ["ADD: 新しい教訓", "REPLACE 3: まとめた教訓"];
		const run = world({
			ports: { memoryReading: () => Promise.resolve(replies.shift()) },
		});
		const full = Array.from({ length: MEMORY_LINES }, (_, at) =>
			lesson(`教訓 ${String(at)}`),
		);
		run.store.setLessons(full);
		// Each ask on a task of its own: once the first is answered, the
		// leader's turn on its task's start ask (確認中) would keep a second
		// draft there unshown.
		const ask = () =>
			run.service.escalations.raise({
				origin: "leader",
				kind: "question",
				recommendation: REC,
				taskId: run.service.tasks.newTask({ title: "移行" }).id,
				title: "本番DB",
				markdown: BODY,
			});
		const first = ask();
		await run.service.answers.give(first.id, "月曜に");
		await settle();
		await settle();
		expect(run.store.lessons()).toEqual(full);
		const failure = run.service.board.wire().memory.failure;
		expect(failure?.from).toBe(first.id);
		expect(failure?.reason).toMatch(/満杯/u);
		expect(run.service.troubles.all()).toEqual([]);
		const second = ask();
		await run.service.answers.give(second.id, "火曜に");
		await settle();
		await settle();
		expect(run.store.lessons()[2]?.text).toBe("まとめた教訓");
		expect(run.store.lessons()).toHaveLength(MEMORY_LINES);
		expect(run.service.board.wire().memory.failure).toBeUndefined();
	});

	it("gives the memory with DevHub's first message to a new main leader, and as a message of its own after a compaction or a change", async () => {
		const run = world({ context: "s1:0" });
		run.store.setLessons([lesson("本番に触る日はマスターが決める")]);
		const carrying = () => run.sent.filter((text) => text.includes(HEAD));
		const task = run.service.tasks.newTask({ title: "移行" });
		const one = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await run.service.answers.give(one.id, "月曜に");
		run.routerDone();
		expect(carrying()).toHaveLength(1);
		expect(carrying()[0]).toContain("- 本番に触る日はマスターが決める");
		// The same context: not again.
		run.service.observe();
		expect(carrying()).toHaveLength(1);
		// Compacted: a message of its own, at the next pass.
		const at = run.agents.findIndex((agent) => agent.id === ORCH);
		run.agents[at] = { ...run.agents[at]!, contextKey: "s1:1" };
		run.service.observe();
		expect(carrying()).toHaveLength(2);
		expect(carrying()[1]).toMatch(/^システム: 会話が要約されたので/u);
		// The person's edit: the new list, a message of its own (once the
		// last give is settled).
		await settle();
		const { digest } = run.service.board.wire().memory;
		run.service.memory.editMemory("ログは 30 日残す\n", digest);
		expect(carrying()).toHaveLength(3);
		expect(carrying()[2]).toContain("- ログは 30 日残す");
		expect(carrying()[2]).not.toContain("本番に触る日");
		// An edit on a list that changed meanwhile is refused.
		expect(() => run.service.memory.editMemory("x", digest)).toThrow(
			/開いている間にリーダーの記憶が変わりました/u,
		);
		// The same context holds the list given
		// before, so a line added is told alone, not the list again.
		await settle();
		run.service.memory.editMemory(
			"ログは 30 日残す\n本番は金曜に触らない\n",
			run.service.board.wire().memory.digest,
		);
		expect(carrying()).toHaveLength(4);
		expect(carrying()[3]).toMatch(/変わったところを渡します/u);
		expect(carrying()[3]).toContain("- 追加: 本番は金曜に触らない");
		expect(carrying()[3]).not.toContain("- ログは 30 日残す");
	});
});
