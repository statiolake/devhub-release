import { describe, expect, it } from "vitest";
import { deletionConfirm } from "./taskDeletion.js";

const task = { id: 12, title: "ログイン修正" };

describe("the confirm before a task is deleted", () => {
	it("deleting only the task names the agents stopped and the worktrees kept", () => {
		const confirm = deletionConfirm({
			task,
			agents: ["W1"],
			removeWorktrees: false,
			worktrees: [{ root: "/src/app_12", changed: 3, ahead: 1 }],
			kept: [],
		});
		expect(confirm.message).toBe("%12「ログイン修正」 を削除しますか？");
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
			removeWorktrees: true,
			worktrees: [
				{ root: "/src/app_12", branch: "feature/12", changed: 0, ahead: 0 },
			],
			kept: [{ root: "/src/app", why: "マスターのワークスペース" }],
		});
		expect(confirm.message).toBe(
			"%12「ログイン修正」 とワークツリーを削除しますか？",
		);
		expect(confirm.detail).toContain(
			"・/src/app_12 (ブランチ feature/12 は残す)",
		);
		expect(confirm.detail).toContain("・/src/app (マスターのワークスペース)");
		expect(confirm.rows[confirm.deleteId]?.label).toBe("削除");
		expect(confirm.discards).toBe(false);
	});

	it("work left refuses the plain deletion: only the forced choice, with what is lost", () => {
		const confirm = deletionConfirm({
			task,
			agents: ["W1"],
			removeWorktrees: true,
			worktrees: [
				{ root: "/src/app_12", branch: "feature/12", changed: 2, ahead: 3 },
				{ root: "/src/app_12b", changed: 1, ahead: 0 },
			],
			kept: [],
		});
		expect(confirm.rows.map((one) => one.label)).toEqual([
			"キャンセル",
			"変更を破棄して削除",
		]);
		expect(confirm.rows[confirm.deleteId]?.label).toBe("変更を破棄して削除");
		expect(confirm.discards).toBe(true);
		expect(confirm.detail).toContain(
			"・/src/app_12 (ブランチ feature/12 は残す、コミットしていない変更 2 件、push していないコミット 3 件)",
		);
		expect(confirm.detail).toContain("コミットしていない変更 3 件が失われます");
		expect(confirm.detail).toContain(
			"push していないコミット 3 件はブランチに残ります",
		);
	});
});
