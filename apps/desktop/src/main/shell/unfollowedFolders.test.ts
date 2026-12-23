import { describe, expect, it } from "vitest";
import type { BoardNotice } from "./noticeBoard.js";
import { UNFOLLOWED_FOLDERS, UnfollowedFolders } from "./unfollowedFolders.js";

describe("the folders DevHub cannot follow", () => {
	it("are one notice, with where they are shown and what helps, until all are followed", () => {
		const said: BoardNotice[] = [];
		const resolved: string[] = [];
		const folders = new UnfollowedFolders();
		const tree = folders.of("tree", "/work/a");
		// Before there is a board, it is held.
		tree(new Error("ENOSPC: System limit for number of file watchers reached"));
		folders.attach({
			report: (notice) => said.push(notice),
			resolve: (key) => resolved.push(key),
		});
		const settings = folders.of("settings", "/work/b");
		settings(new Error("EIO"));
		const last = said.at(-1);
		expect(last).toMatchObject({ key: UNFOLLOWED_FOLDERS, level: "info" });
		expect(last?.detail).toMatch(/^\/work\/a ほか 1 件のフォルダ/u);
		expect(last?.detail).toContain("ファイルツリー、設定ファイル");
		expect(last?.detail).toContain("上限に達しています");
		// Not what ENOSPC is elsewhere, and no code of the system's.
		expect(last?.detail).not.toMatch(/ディスクに空き|ENOSPC|EIO/u);
		expect(last?.technical).toMatch(/ENOSPC.*\n.*EIO/u);
		tree(undefined);
		expect(said.at(-1)?.detail).not.toContain("上限");
		expect(resolved).toEqual([]);
		settings(undefined);
		expect(resolved).toEqual([UNFOLLOWED_FOLDERS]);
	});
});
