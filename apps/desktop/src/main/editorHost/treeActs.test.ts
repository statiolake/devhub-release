/**
 * A rename by the case of a name alone (`treeActs.ts`). What the other acts
 * do is tested through the Editor's files (`files.test.ts`).
 */

import { skipFor } from "../../model/needs.testKit.js";
import { existsSync } from "node:fs";
import {
	link,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalRuntime } from "../runtime/local.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import { TREE_ACT_SCRIPT, treeAct } from "./treeActs.js";

const local = new LocalRuntime();

/**
 * This machine, as if its disk ignored case: the script's two questions of
 * what is at a name find it by a name in another case. The rest is its own.
 */
const ignoringCase: Pick<ToolchainRuntime, "exec"> = {
	exec: (request) =>
		local.exec({
			...request,
			argv: request.argv.map((word) =>
				word === TREE_ACT_SCRIPT
					? word.replace(
							"say begun\n",
							() => `folded() { printf %s "$1" | tr A-Z a-z; }
there() {
	for t in "\${1%/*}"/* "\${1%/*}"/.*; do
		{ [ -e "$t" ] || [ -L "$t" ]; } && [ "$(folded "$t")" = "$(folded "$1")" ] && return 0
	done
	return 1
}
inode() { folded "$1"; }
say begun
`,
						)
					: word,
			),
		}),
};

describe("a rename by the case of a name alone", () => {
	let dir = "";
	beforeEach(async () => {
		dir = await realpath(await mkdtemp(join(tmpdir(), "devhub-tree-acts-")));
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});
	const rename = (
		runtime: Pick<ToolchainRuntime, "exec">,
		from: string,
		to: string,
	) =>
		treeAct(runtime, {
			kind: "rename",
			root: dir,
			from: join(dir, from),
			to: join(dir, to),
		});

	it("is done on a disk that ignores case, where the new name is the file's own", async () => {
		await writeFile(join(dir, "Foo.ts"), "one\n");
		await mkdir(join(dir, "Src"));
		await writeFile(join(dir, "Src/a"), "");
		await symlink("nowhere", join(dir, "Link"));
		// The disk itself, where it does (a Mac's default).
		const runtime = existsSync(join(dir, "foo.ts")) ? local : ignoringCase;
		for (const [from, to] of [
			["Foo.ts", "foo.ts"],
			["Src", "src"],
			["Link", "link"],
		] as const)
			expect(await rename(runtime, from, to)).toEqual([
				{ kind: "done", path: join(dir, from), to: join(dir, to) },
			]);
		expect((await readdir(dir)).sort()).toEqual(["foo.ts", "link", "src"]);
		expect(await readFile(join(dir, "foo.ts"), "utf8")).toBe("one\n");
		expect(await readdir(join(dir, "src"))).toEqual(["a"]);
	});

	it("is refused when the folder has both names, hard links of one file included", async (context) => {
		await writeFile(join(dir, "Foo.ts"), "one\n");
		skipFor(
			context,
			existsSync(join(dir, "foo.ts"))
				? "This disk ignores case, so no folder on it has both names: run the tests on one that does not."
				: undefined,
		);
		await link(join(dir, "Foo.ts"), join(dir, "foo.ts"));
		await writeFile(join(dir, "Bar.ts"), "two\n");
		await writeFile(join(dir, "bar.ts"), "three\n");
		for (const runtime of [local, ignoringCase])
			for (const name of ["foo.ts", "bar.ts"])
				expect(
					await rename(
						runtime,
						name.replace(/^./u, (c) => c.toUpperCase()),
						name,
					),
				).toMatchObject([
					{ kind: "refused", reason: `${name} はすでにあります` },
				]);
		expect((await readdir(dir)).sort()).toEqual([
			"Bar.ts",
			"Foo.ts",
			"bar.ts",
			"foo.ts",
		]);
		expect(await readFile(join(dir, "bar.ts"), "utf8")).toBe("three\n");
	});

	it("is only that: another name that is there is taken, whatever the disk", async () => {
		await writeFile(join(dir, "Foo.ts"), "one\n");
		await link(join(dir, "Foo.ts"), join(dir, "Bar.ts"));
		expect(await rename(ignoringCase, "Foo.ts", "bar.ts")).toMatchObject([
			{ kind: "refused", reason: "bar.ts はすでにあります" },
		]);
		expect((await readdir(dir)).sort()).toEqual(["Bar.ts", "Foo.ts"]);
	});
});
