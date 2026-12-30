/**
 * What the other acts do is tested through the Editor's files
 * (`files.test.ts`).
 */

import { skipFor } from "../../model/needs.testKit.js";
import { existsSync } from "node:fs";
import {
	chmod,
	link,
	lstat,
	mkdir,
	readdir,
	readFile,
	readlink,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { makeTempDir } from "../../model/temp.testKit.js";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalRuntime } from "../runtime/local.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import { TREE_ACT_SCRIPT, treeAct } from "./treeActs.js";

const local = new LocalRuntime();

let dir = "";
beforeEach(() => {
	dir = makeTempDir("devhub-tree-acts-");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

/** This machine, its script as `change` has it. */
const scripted = (
	change: (script: string) => string,
): Pick<ToolchainRuntime, "exec"> => ({
	exec: (request) =>
		local.exec({
			...request,
			argv: request.argv.map((word) =>
				word === TREE_ACT_SCRIPT ? change(word) : word,
			),
		}),
});

/**
 * This machine, as if its disk ignored case: the script's two questions of
 * what is at a name find it by a name in another case. The rest is its own.
 */
const ignoringCase = scripted((script) =>
	script.replace(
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
	),
);

/**
 * An `mv` whose `-n` looks first and renames after (`takeName.ts` says which
 * do).
 */
const MV_THAT_LOOKS_FIRST = `mv() {
	[ "$1" = -n ] || { command mv "$@"; return; }
	at=$4
	[ ! -d "$at" ] || at=$at/\${3##*/}
	if [ -e "$at" ] || [ -L "$at" ]; then return 0; fi
	sleep 0.1
	command mv -f -- "$3" "$at"
}
`;
const lookingFirst = scripted((script) => MV_THAT_LOOKS_FIRST + script);

describe("a name that many want at once", () => {
	for (const [mv, runtime] of [
		["this machine's mv", local],
		["an mv that looks first", lookingFirst],
	] as const) {
		it(`is one copy's alone, a file's, a link's and a folder's, with ${mv}`, async () => {
			await writeFile(join(dir, "a.sh"), "one\n", { mode: 0o755 });
			await symlink("nowhere", join(dir, "link"));
			await mkdir(join(dir, "src/deep"), { recursive: true });
			await writeFile(join(dir, "src/deep/f"), "in it\n");
			await chmod(join(dir, "src"), 0o750);
			for (const name of ["a.sh", "link", "src"]) {
				const to = join(dir, `to-${name}`);
				await mkdir(to);
				const made = await Promise.all(
					Array.from({ length: 6 }, () =>
						treeAct(runtime, {
							kind: "transfer",
							root: dir,
							way: "copy",
							paths: [join(dir, name)],
							folder: to,
						}),
					),
				);
				const paths = made
					.flat()
					.map((one) => (one.kind === "done" ? one.to : one.reason));
				expect(new Set(paths).size).toBe(6);
				expect((await readdir(to)).sort()).toEqual(
					paths.map((path) => basename(path)).sort(),
				);
				for (const path of paths)
					if (name === "a.sh") {
						expect(await readFile(path, "utf8")).toBe("one\n");
						expect((await lstat(path)).mode & 0o777).toBe(0o755);
					} else if (name === "link")
						expect(await readlink(path)).toBe("nowhere");
					else {
						expect(await readdir(path)).toEqual(["deep"]);
						expect(await readFile(join(path, "deep/f"), "utf8")).toBe(
							"in it\n",
						);
						expect((await lstat(path)).mode & 0o777).toBe(0o750);
					}
			}
		});

		it(`is one file's alone when several are renamed to it, with ${mv}`, async () => {
			const names = ["a", "b", "c", "d"];
			for (const name of names) await writeFile(join(dir, name), name);
			const said = (
				await Promise.all(
					names.map((name) =>
						treeAct(runtime, {
							kind: "rename",
							root: dir,
							from: join(dir, name),
							to: join(dir, "new"),
						}),
					),
				)
			).flat();
			expect(said.map((one) => one.kind).sort()).toEqual([
				"done",
				"refused",
				"refused",
				"refused",
			]);
			const has = await readdir(dir);
			expect(has).toHaveLength(4);
			const kept = await Promise.all(
				has.map((name) => readFile(join(dir, name), "utf8")),
			);
			expect(kept.sort()).toEqual(names);
		});
	}
});

describe("an act that stops half way", () => {
	const with_ = (program: string) => scripted((script) => program + script);

	it("leaves no empty file at the new name of one that went meanwhile", async () => {
		await writeFile(join(dir, "a"), "one\n");
		const [said] = await treeAct(
			with_('mv() { rm -f -- "$3"; command mv "$@"; }\n'),
			{ kind: "rename", root: dir, from: join(dir, "a"), to: join(dir, "b") },
		);
		expect(said).toMatchObject({ kind: "failed" });
		expect(await readdir(dir)).toEqual([]);
	});

	it("says where the part of a folder is that was copied or moved", async () => {
		const full = (to: string) =>
			`mkdir -p "${to}"; echo half > "${to}/a"; echo "cp: error writing: No space left on device" >&2; return 1;`;
		await mkdir(join(dir, "src"));
		await mkdir(join(dir, "to"));
		await writeFile(join(dir, "src/a"), "whole\n");
		for (const [way, program] of [
			["copy", `cp() { ${full("$4")} }\n`],
			["move", `mv() { ${full("$4")} }\n`],
		] as const) {
			const left = join(dir, "to/src");
			expect(
				await treeAct(with_(program), {
					kind: "transfer",
					root: dir,
					way,
					paths: [join(dir, "src")],
					folder: join(dir, "to"),
				}),
			).toEqual([
				{
					kind: "failed",
					path: join(dir, "src"),
					reason: "cp: error writing: No space left on device",
					left,
				},
			]);
			expect(await readFile(join(dir, "src/a"), "utf8")).toBe("whole\n");
			await rm(left, { recursive: true });
		}
	});
});

describe("a rename by the case of a name alone", () => {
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
