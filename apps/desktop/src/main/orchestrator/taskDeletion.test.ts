import { aTaskNumber } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { deletionConfirm } from "./taskDeletion.js";
import type { WorktreeLeftovers } from "./taskWorktrees.js";

/** A worktree as read: one for each thing left in it. */
const left = (read: Omit<WorktreeLeftovers, "left">): WorktreeLeftovers => ({
	...read,
	left: [read.changed, read.ahead, read.loose]
		.filter((count) => count > 0)
		.map((count) => ({ root: read.root, reason: String(count) })),
});

const task = { number: aTaskNumber(12), title: "ログイン修正" };

describe("the confirm before a task is deleted", () => {
	it("deleting only the task names the agents stopped and the worktrees kept", () => {
		const confirm = deletionConfirm({
			task,
			agents: ["W1"],
			worktrees: { kind: "stay", roots: ["/src/app_12"] },
			kept: [],
		});
		expect(confirm.message).toBe("%12「ログイン修正」を削除しますか？");
		expect(confirm.detail).toContain("先にエージェントを止めます: W1");
		expect(confirm.detail).toContain("ワークツリーは残します:\n・/src/app_12");
		expect(confirm.detail).toContain("ブランチは削除しません");
		// What is left in a kept worktree is not lost: no forced choice.
		expect(confirm.rows.map((one) => one.label)).toEqual([
			"キャンセル",
			"削除",
		]);
		expect(confirm.discards).toBe(false);
	});

	it("a clean worktree is removed on a plain 削除, its branch kept", () => {
		const confirm = deletionConfirm({
			task,
			agents: [],
			worktrees: {
				kind: "removed",
				removed: [
					left({
						root: "/src/app_12",
						branch: "feature/12",
						changed: 0,
						ahead: 0,
						loose: 0,
					}),
				],
			},
			kept: [{ root: "/src/app", reason: "マスターのワークスペース" }],
		});
		expect(confirm.message).toBe(
			"%12「ログイン修正」とワークツリーを削除しますか？",
		);
		expect(confirm.detail).toContain(
			"・/src/app_12（ブランチ feature/12 は残す）",
		);
		expect(confirm.detail).toContain("・/src/app（マスターのワークスペース）");
		expect(confirm.rows.find((one) => one.word === "delete")?.label).toBe(
			"削除",
		);
		expect(confirm.discards).toBe(false);
	});

	it("work left refuses the plain deletion: only the forced choice, with what is lost", () => {
		const confirm = deletionConfirm({
			task,
			agents: ["W1"],
			worktrees: {
				kind: "removed",
				removed: [
					left({
						root: "/src/app_12",
						branch: "feature/12",
						changed: 2,
						ahead: 3,
						loose: 0,
					}),
					left({ root: "/src/app_12b", changed: 1, ahead: 0, loose: 0 }),
				],
			},
			kept: [],
		});
		expect(confirm.rows.map((one) => one.label)).toEqual([
			"キャンセル",
			"変更を破棄して削除",
		]);
		expect(confirm.rows.find((one) => one.word === "delete")?.label).toBe(
			"変更を破棄して削除",
		);
		expect(confirm.discards).toBe(true);
		expect(confirm.detail).toContain(
			"・/src/app_12（ブランチ feature/12 は残す、コミットしていない変更 2 件、push していないコミット 3 件）",
		);
		expect(confirm.detail).toContain("コミットしていない変更 3 件が失われます");
		expect(confirm.detail).toContain(
			"push していないコミット 3 件はブランチに残ります",
		);
		expect(confirm.detail).not.toContain("どのブランチにもない");
	});

	it("commits no branch has are work left too: counted, and said to be gone for good", () => {
		const confirm = deletionConfirm({
			task,
			agents: [],
			worktrees: {
				kind: "removed",
				removed: [
					left({ root: "/src/app_12", changed: 0, ahead: 0, loose: 2 }),
					left({ root: "/src/app_12b", changed: 0, ahead: 0, loose: 1 }),
				],
			},
			kept: [],
		});
		expect(confirm.discards).toBe(true);
		expect(confirm.rows.map((one) => one.label)).toEqual([
			"キャンセル",
			"変更を破棄して削除",
		]);
		expect(confirm.detail).toContain(
			"・/src/app_12（どのブランチにもないコミット 2 件）",
		);
		expect(confirm.detail).toContain(
			"どのブランチにもないコミットが 3 件あります。消すと元に戻せません。",
		);
	});
});
