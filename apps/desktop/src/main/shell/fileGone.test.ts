import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FileKind } from "../runtime/runtime.js";
import { notThereDetail } from "./fileGone.js";

/** This Mac's disk, as a runtime sees it. */
const disk = {
	names: { host: "this Mac" },
	realpath: (path: string) => Promise.resolve(path),
	linkAt: () => Promise.resolve(undefined),
	stat: (path: string): Promise<FileKind> => {
		try {
			return Promise.resolve(
				statSync(path).isDirectory() ? "directory" : "file",
			);
		} catch {
			return Promise.resolve("absent");
		}
	},
};

describe("why a linked file is not there", () => {
	let root: string;
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "devhub-file-gone-"));
		mkdirSync(join(root, "app", "src"), { recursive: true });
		mkdirSync(join(root, "wt-other", "src"), { recursive: true });
		writeFileSync(join(root, "app", "src", "a.ts"), "");
		writeFileSync(join(root, "wt-other", "src", "a.ts"), "");
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	it("says a worktree removed since, and where the same file is", async () => {
		const gone = join(root, "wt-gone");
		const detail = await notThereDetail(disk, join(gone, "src", "a.ts"), {
			base: gone,
			roots: [join(root, "app"), join(root, "wt-other")],
		});
		expect(detail).toBe(
			`${gone} を起点に、this Mac の ${gone}/src/a.ts を探しました。フォルダ ${gone} がもうありません。リンクができた後に、ワークツリーかチェックアウトが削除されたと考えられます。同じファイルが ${root}/app/src/a.ts, ${root}/wt-other/src/a.ts にあります（開いている別のワークスペースの、メインのチェックアウトか別のワークツリー）。そちらから開いてください。`,
		);
	});

	it("says the file alone is gone when its folder is there, and the same path in another Workspace", async () => {
		const detail = await notThereDetail(
			disk,
			join(root, "app", "src", "b.ts"),
			{
				roots: [join(root, "app"), join(root, "wt-other")],
			},
		);
		expect(detail).toContain(
			`フォルダ ${root}/app/src はありますが、ファイルがありません。`,
		);
		expect(detail).not.toContain("同じファイルが");
		writeFileSync(join(root, "wt-other", "src", "b.ts"), "");
		expect(
			await notThereDetail(disk, join(root, "app", "src", "b.ts"), {
				roots: [join(root, "app"), join(root, "wt-other")],
			}),
		).toContain(`同じファイルが ${root}/wt-other/src/b.ts にあります`);
	});

	it("looks for it from `/` for a Workspace on `/`, never by a relative path", async () => {
		const asked: string[] = [];
		const machine = {
			...disk,
			stat: (path: string): Promise<FileKind> => {
				asked.push(path);
				if (path === "/app/src") return Promise.resolve("directory");
				return Promise.resolve(path === "/src/b.ts" ? "file" : "absent");
			},
		};
		expect(
			await notThereDetail(machine, "/app/src/b.ts", { roots: ["/", "/app/"] }),
		).toContain("同じファイルが /src/b.ts にあります");
		expect(asked.filter((path) => !path.startsWith("/"))).toEqual([]);
	});
});
