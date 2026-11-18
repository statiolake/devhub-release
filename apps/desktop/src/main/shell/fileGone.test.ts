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
	where: " on this Mac",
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
			`Looked for ${gone}/src/a.ts on this Mac, from ${gone}. The folder ${gone} is not there any more — a worktree or checkout removed since the link was drawn? The same file is at ${root}/app/src/a.ts, ${root}/wt-other/src/a.ts (another open Workspace: its main checkout or another worktree) — open it from there.`,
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
			`Its folder ${root}/app/src is there; the file is not`,
		);
		expect(detail).not.toContain("The same file is at");
		writeFileSync(join(root, "wt-other", "src", "b.ts"), "");
		expect(
			await notThereDetail(disk, join(root, "app", "src", "b.ts"), {
				roots: [join(root, "app"), join(root, "wt-other")],
			}),
		).toContain(`The same file is at ${root}/wt-other/src/b.ts`);
	});
});
