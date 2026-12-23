import { aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import {
	AutoCloser,
	autoCloseLogLine,
	type DoneWorkspace,
} from "./autoClose.js";

function harness(initial: DoneWorkspace[]) {
	let done = initial;
	const timers: { ms: number; run: () => void; cancelled: boolean }[] = [];
	const closed: string[] = [];
	const released: string[] = [];
	const notes: { line: string; event: Record<string, unknown> }[] = [];
	let reasons: ReadonlyMap<string, string> = new Map();
	const closer = new AutoCloser({
		done: () => done,
		close: (workspace) => {
			closed.push(workspace.id);
			done = done.filter((one) => one.id !== workspace.id);
			return Promise.resolve({ discarded: ["a.txt", "b/c.ts"] });
		},
		release: (workspace) => released.push(workspace.id),
		reasons: (next) => {
			reasons = next;
		},
		note: (line, event) => notes.push({ line, event }),
		setTimer: (ms, run) => {
			const timer = { ms, run, cancelled: false };
			timers.push(timer);
			return {
				cancel: () => {
					timer.cancelled = true;
				},
			};
		},
	});
	return {
		closer,
		set: (next: DoneWorkspace[]) => {
			done = next;
		},
		fire: async () => {
			for (const timer of timers.splice(0)) if (!timer.cancelled) timer.run();
			await new Promise((resolve) => setTimeout(resolve, 0));
		},
		timers,
		closed,
		released,
		notes,
		reasons: () => reasons,
	};
}

const done = (overrides: Partial<DoneWorkspace> = {}): DoneWorkspace => ({
	id: aWorkspaceId("w"),
	label: "app_12",
	pinned: false,
	personAgents: 0,
	managedAgents: 1,
	busy: false,
	unsaved: [],
	programs: [],
	worktree: { branch: "12-fix", ahead: 0 },
	...overrides,
});

describe("a managed Workspace whose work is done", () => {
	it("is closed after the delay, re-checked, and logged with what went", async () => {
		const run = harness([done({ worktree: { branch: "12-fix", ahead: 2 } })]);
		run.closer.observe();
		expect(run.closed).toEqual([]);
		expect(run.timers.map((one) => one.ms)).toEqual([60_000]);
		await run.fire();
		expect(run.closed).toEqual(["w"]);
		// Unpushed commits and leftovers do not keep it: said in the log.
		expect(run.notes[0]!.line).toBe(
			"[workspace.auto_closed] app_12: 完了して 60 秒、閉じた; 未コミットの変更 2 件を破棄 (a.txt, b/c.ts); ブランチ 12-fix に未 push のコミット 2 件 (ブランチは残る)",
		);
		expect(run.notes[0]!.event).toMatchObject({
			type: "workspace.auto_closed",
			discarded: ["a.txt", "b/c.ts"],
		});
		expect(run.reasons().size).toBe(0);
	});

	it("is not closed when a follow-up starts within the delay", async () => {
		const run = harness([done()]);
		run.closer.observe();
		// The orchestrator starts its follow-up: not done any more.
		run.set([]);
		run.closer.observe();
		await run.fire();
		expect(run.closed).toEqual([]);
	});

	it("is kept, 要整理 with why, while an agent in it is at work", async () => {
		const run = harness([done({ busy: true })]);
		run.closer.observe();
		await run.fire();
		expect(run.closed).toEqual([]);
		expect(run.reasons().get("w")).toBe("エージェントが動作中");
	});

	it("is kept, 要整理 with the program, while the person's terminal runs one, and closed once it ends", async () => {
		const run = harness([done({ programs: ["vim"] })]);
		run.closer.observe();
		await run.fire();
		expect(run.closed).toEqual([]);
		expect(run.reasons().get("w")).toBe(
			"ターミナルでプログラムが実行中（vim）",
		);
		run.set([done()]);
		run.closer.observe();
		expect(run.reasons().size).toBe(0);
		await run.fire();
		expect(run.closed).toEqual(["w"]);
	});

	it("is kept, 要整理 with the files, while its Editor holds text not saved, and closed once it is", async () => {
		const typed = done({ unsaved: ["a.md", "b.md", "c.md", "d.md"] });
		const run = harness([typed]);
		run.closer.observe();
		await run.fire();
		expect(run.closed).toEqual([]);
		expect(run.reasons().get("w")).toBe(
			"エディタに保存していない変更あり（a.md, b.md, c.md, …）",
		);
		run.set([done()]);
		run.closer.observe();
		expect(run.reasons().size).toBe(0);
		// Typed again within the delay: re-read at its end.
		run.set([typed]);
		await run.fire();
		expect(run.closed).toEqual([]);
		run.set([done()]);
		run.closer.observe();
		await run.fire();
		expect(run.closed).toEqual(["w"]);
	});

	it("is never closed with the person's agents in it, and leaves the orchestrator's side with no managed agent left", async () => {
		const run = harness([done({ personAgents: 1 })]);
		run.closer.observe();
		await run.fire();
		expect(run.closed).toEqual([]);
		expect(run.reasons().get("w")).toBe("人のエージェントあり");
		run.set([done({ personAgents: 1, managedAgents: 0 })]);
		run.closer.observe();
		run.closer.observe();
		expect(run.released).toEqual(["w"]);
		expect(run.closed).toEqual([]);
	});

	it("is never closed when the person opened it too: left to their rows once no managed agent is left", async () => {
		const run = harness([done({ pinned: true })]);
		run.closer.observe();
		await run.fire();
		expect(run.closed).toEqual([]);
		expect(run.reasons().get("w")).toBe("人のサイドバーにある");
		run.set([done({ pinned: true, managedAgents: 0 })]);
		run.closer.observe();
		await run.fire();
		expect(run.released).toEqual(["w"]);
		expect(run.closed).toEqual([]);
	});
});

it("says the folder it kept", () => {
	expect(autoCloseLogLine(done(), { kept: "/projects/app" }, 60_000)).toBe(
		"[workspace.auto_closed] app_12: 完了して 60 秒、閉じた; フォルダ /projects/app は残した",
	);
});
