/**
 * The real `rg` is the one DevHub carries (`out/rg`), delivered to the fake
 * host from there: its cases are skipped in a checkout that has not fetched it.
 */

import { needs } from "../../model/needs.testKit.js";
import { execFileSync } from "node:child_process";
import {
	chmod,
	copyFile,
	mkdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import type {
	EditorGrepMatchWire,
	EditorSearchEventWire,
	EditorSearchRequestWire,
} from "../../ipc/editorFiles.js";
import { deliveredDirectory } from "../runtime/machineHome.js";
import { bundledRg, bundledRgMissing } from "../runtime/bundledRg.js";
import { LocalRuntime } from "../runtime/local.js";
import type { Runtime, ToolProgram } from "../runtime/runtime.js";
import type { ToolDelivery } from "../runtime/toolDelivery.js";
import { EditorSearch, searchArgv } from "./search.js";
import {
	fakeRuntime,
	withFakeSsh,
	FAKE_ENVIRONMENT,
} from "../runtime/sshRuntime.testKit.js";
import { bothRead } from "../../model/refusal.js";
import { overriding } from "../../model/overriding.testKit.js";
import { shellProgram } from "../../model/scratch.testKit.js";
import { makeTempDir } from "../../model/temp.testKit.js";

withFakeSsh();

let remoteHome: string;
let workshop: string;

beforeAll(async () => {
	remoteHome = makeTempDir("devhub-editor-home-");
	workshop = makeTempDir("devhub-editor-rgbuild-");
});
const REAL_RG = bundledRg();

const lacksRg = REAL_RG === undefined ? bundledRgMissing().message : undefined;

/** A tarball with `rg` at its top, as ripgrep's. */
function rgDelivery(workshop: string): ToolDelivery {
	return {
		tool: "rg",
		version: "test",
		directory: deliveredDirectory("rg"),
		tarball: async () => {
			const top = join(workshop, "ripgrep-test");
			await mkdir(top, { recursive: true });
			await copyFile(REAL_RG as string, join(top, "rg"));
			await chmod(join(top, "rg"), 0o755);
			const archive = join(workshop, "ripgrep-test.tar.gz");
			execFileSync("tar", ["czf", archive, "-C", workshop, "ripgrep-test"]);
			return {
				bytes: new Uint8Array(await readFile(archive)),
				topLevelDirectory: "ripgrep-test",
				verifiedSha256: "0".repeat(64),
			};
		},
	};
}

const runtimes: [string, () => Runtime][] = [
	["local", () => new LocalRuntime()],
	[
		"ssh",
		() =>
			fakeRuntime({
				localEnvironment: {
					...FAKE_ENVIRONMENT,
					HOME: remoteHome,
				},
				rg: rgDelivery(workshop),
			}),
	],
];

const withRg = (runtime: Runtime, program: ToolProgram): Runtime =>
	overriding(runtime, { rgProgram: () => Promise.resolve(program) });

const grep = (
	id: number,
	pattern: string,
	more: { readonly glob?: string; readonly ignored?: boolean } = {},
): EditorSearchRequestWire => ({
	id,
	kind: "grep",
	ignored: false,
	pattern,
	...more,
});

/** Matches as they came, by path and line: `rg`'s threads find them in any order. */
const inOrder = (matches: readonly EditorGrepMatchWire[]) =>
	matches.toSorted((a, b) =>
		a.path === b.path ? a.line - b.line : a.path < b.path ? -1 : 1,
	);

/** `run` settles at the search's `done` or `error`. */
function searching(runtime: Runtime, root: string) {
	const events: EditorSearchEventWire[] = [];
	const waiting = new Map<number, (event: EditorSearchEventWire) => void>();
	const search = new EditorSearch(runtime, root, (event) => {
		events.push(event);
		if (event.kind === "done" || event.kind === "error")
			waiting.get(event.id)?.(event);
	});
	return {
		events,
		search,
		run(request: EditorSearchRequestWire) {
			const end = new Promise<EditorSearchEventWire>((resolve) =>
				waiting.set(request.id, resolve),
			);
			search.start(request);
			return end;
		},
		paths: (id: number) =>
			events.flatMap((e) => (e.id === id && e.kind === "files" ? e.paths : [])),
		matches: (id: number) =>
			events.flatMap((e) =>
				e.id === id && e.kind === "matches" ? e.matches : [],
			),
	};
}

describe("the search's argv", () => {
	it("is words only: the pattern and glob stay one word each", () => {
		const argv = searchArgv(
			"/usr/bin/rg",
			grep(1, "-x; rm -rf $HOME", { glob: "*.ts" }),
		);
		expect(argv).toContain("-x; rm -rf $HOME");
		expect(argv[argv.indexOf("-e") + 1]).toBe("-x; rm -rf $HOME");
		expect(argv.slice(-2)).toEqual(["--", "."]);
		expect(argv.filter((a) => a === "-g")).toHaveLength(2);
		expect(argv[argv.lastIndexOf("-g") + 1]).toBe("*.ts");
	});
});

for (const [name, make] of runtimes) {
	describe(`the Editor's search on the ${name} runtime`, needs(lacksRg), () => {
		let dir: string;
		beforeEach(async () => {
			dir = makeTempDir("devhub-editor-search-");
			await mkdir(join(dir, "src"));
			await mkdir(join(dir, "node_modules/dep"), { recursive: true });
			await mkdir(join(dir, ".git"));
			await writeFile(join(dir, "src/a.ts"), "const needle = 1;\nother\n");
			await writeFile(join(dir, "src/b.md"), "a needle here\nNeedle too\n");
			await writeFile(join(dir, ".hidden"), "needle\n");
			await writeFile(join(dir, ".gitignore"), "ignored.txt\n");
			await writeFile(join(dir, "ignored.txt"), "needle\n");
			await writeFile(join(dir, "node_modules/dep/x.js"), "needle\n");
			await writeFile(join(dir, ".git/config"), "needle\n");
			await writeFile(join(dir, "bin.dat"), Buffer.from([0x6e, 0, 0x6e]));
		});
		afterEach(() => rm(dir, { recursive: true, force: true }));

		it("lists the files: hidden and git-ignored ones in, the skipped folders out", async () => {
			const s = searching(make(), dir);
			const end = await s.run({ id: 1, kind: "files" });
			expect(s.paths(1).sort()).toEqual(
				[
					".gitignore",
					".hidden",
					"bin.dat",
					"ignored.txt",
					"src/a.ts",
					"src/b.md",
				].sort(),
			);
			expect(end).toEqual({ id: 1, kind: "done", count: 6, capped: false });
		});

		it("greps with line and column, smart case, with a glob, past no `.gitignore` unless asked", async () => {
			const s = searching(make(), dir);
			await s.run(grep(1, "needle"));
			expect(inOrder(s.matches(1))).toEqual([
				{ path: ".hidden", line: 1, column: 1, text: "needle" },
				{ path: "src/a.ts", line: 1, column: 7, text: "const needle = 1;" },
				{ path: "src/b.md", line: 1, column: 3, text: "a needle here" },
				{ path: "src/b.md", line: 2, column: 1, text: "Needle too" },
			]);
			await s.run(grep(2, "Needle"));
			expect(s.matches(2).map((m) => m.text)).toEqual(["Needle too"]);
			await s.run(grep(3, "needle", { glob: "*.ts" }));
			expect(s.matches(3).map((m) => m.path)).toEqual(["src/a.ts"]);
			await writeFile(join(dir, ".ignore"), "src/b.md\n");
			await s.run(grep(4, "needle"));
			expect(inOrder(s.matches(4)).map((m) => m.path)).toEqual([
				".hidden",
				"src/a.ts",
			]);
			await s.run(grep(5, "needle", { ignored: true }));
			expect(inOrder(s.matches(5)).map((m) => m.path)).toEqual([
				".hidden",
				"ignored.txt",
				"src/a.ts",
				"src/b.md",
				"src/b.md",
			]);
		});

		it("says nothing found as done, and a bad pattern as an error", async () => {
			const s = searching(make(), dir);
			expect(await s.run(grep(1, "zzzzqq"))).toEqual({
				id: 1,
				kind: "done",
				count: 0,
				capped: false,
			});
			const bad = await s.run(grep(2, "("));
			expect(bad.kind).toBe("error");
			const empty = await s.run(grep(3, ""));
			expect(empty).toEqual({
				id: 3,
				kind: "error",
				message: "パターンが空です",
			});
		});

		it("takes a pattern with a dash and shell characters literally", async () => {
			await writeFile(join(dir, "odd.txt"), "x -n $(touch pwned) y\n");
			const s = searching(make(), dir);
			await s.run(grep(1, "-n \\$\\(touch"));
			expect(s.matches(1).map((m) => m.path)).toEqual(["odd.txt"]);
		});

		it("two requests are two searches, each to its end", async () => {
			const s = searching(make(), dir);
			s.search.start({ id: 1, kind: "files" });
			const end = await s.run(grep(2, "needle"));
			expect(end.kind).toBe("done");
			await vi.waitFor(() => {
				expect(s.events.some((e) => e.id === 1 && e.kind === "done")).toBe(
					true,
				);
			});
			expect(s.matches(2)).toHaveLength(4);
		});
	});
}

describe("the search without a delivered rg", () => {
	it("is an error the page can show, with the reason the runtime gave", async () => {
		const runtime = withRg(new LocalRuntime(), {
			kind: "unavailable",
			reason: {
				message: "This build of DevHub has no rg",
				shown: "DevHub のアプリに rg が入っていません。",
			},
		});
		const s = searching(runtime, tmpdir());
		const end = await s.run({ id: 1, kind: "files" });
		expect(end).toEqual({
			id: 1,
			kind: "error",
			message: "DevHub のアプリに rg が入っていません。",
		});
	});

	// A working `rg` first on the PATH.
	it("does not fall back to an rg on the PATH", async () => {
		const empty = makeTempDir("devhub-editor-pathrg-");
		try {
			await writeFile(join(empty, "rg"), "#!/bin/sh\necho from/the/path\n", {
				mode: 0o755,
			});
			const saved = process.env["PATH"];
			process.env["PATH"] = `${empty}:${saved ?? ""}`;
			try {
				const runtime = withRg(new LocalRuntime(), {
					kind: "unavailable",
					reason: bothRead("no delivered rg"),
				});
				const s = searching(runtime, empty);
				const end = await s.run({ id: 1, kind: "files" });
				expect(end.kind).toBe("error");
				expect(s.paths(1)).toEqual([]);
			} finally {
				process.env["PATH"] = saved;
			}
		} finally {
			await rm(empty, { recursive: true, force: true });
		}
	});
});

describe("the search's rg is the delivered one", needs(lacksRg), () => {
	it("runs the bundled rg locally and the installed one on a host, whatever the PATH has", async () => {
		const local = await new LocalRuntime().rgProgram();
		expect(local).toEqual({ kind: "resolved", path: REAL_RG });
		const host = await runtimes[1]![1]().rgProgram();
		expect(host).toEqual({
			kind: "resolved",
			path: `${remoteHome}/.devhub-server/rg/test/rg`,
		});
	});
});

describe("the search with a scripted rg", () => {
	let dir: string;
	let tools: string;
	beforeAll(async () => {
		dir = makeTempDir("devhub-editor-fakerg-");
		tools = join(dir, "tools");
		await mkdir(tools);
	});
	afterAll(() => rm(dir, { recursive: true, force: true }));

	async function rg(script: string): Promise<string> {
		const folder = makeTempDir("t-");
		return shellProgram(join(folder, "rg"), script);
	}

	const scripted = (path: string): Runtime =>
		withRg(new LocalRuntime(), { kind: "resolved", path });

	it("streams in batches, whole lines across chunks, and sends the rest at the end", async () => {
		const path = await rg(
			`printf 'a/one\\na/tw'; sleep 0.2; printf 'o\\n'; seq 1 2500 | sed 's/^/n/'; printf 'last'`,
		);
		const s = searching(scripted(path), dir);
		const end = await s.run({ id: 1, kind: "files" });
		const all = s.paths(1);
		expect(all.slice(0, 2)).toEqual(["a/one", "a/two"]);
		expect(all.at(-1)).toBe("last");
		expect(all).toHaveLength(2503);
		expect(end).toEqual({ id: 1, kind: "done", count: 2503, capped: false });
		const batches = s.events.filter((e) => e.kind === "files");
		expect(batches.length).toBeGreaterThan(2);
		for (const b of batches) expect(b.paths.length).toBeLessThanOrEqual(1000);
	});

	it("stops rg at the cap and says it was capped", async () => {
		const path = await rg(`yes x/y | head -n 100000000`);
		const s = searching(scripted(path), dir);
		const end = await s.run({ id: 1, kind: "files" });
		expect(end).toEqual({ id: 1, kind: "done", count: 100_000, capped: true });
		expect(s.paths(1)).toHaveLength(100_000);
	});

	it("caps a grep's matches", async () => {
		const path = await rg(`yes 'f.ts:3:4:text' | head -n 100000000`);
		const s = searching(scripted(path), dir);
		const end = await s.run(grep(1, "x"));
		expect(end).toEqual({ id: 1, kind: "done", count: 5_000, capped: true });
		expect(s.matches(1)[0]).toEqual({
			path: "f.ts",
			line: 3,
			column: 4,
			text: "text",
		});
	});

	it("cancels by id and says nothing for it", async () => {
		const path = await rg(`echo first; sleep 30`);
		const s = searching(scripted(path), dir);
		s.search.start({ id: 1, kind: "files" });
		await new Promise((r) => setTimeout(r, 300));
		s.search.cancel(1);
		await new Promise((r) => setTimeout(r, 300));
		expect(
			s.events.filter((e) => e.kind === "done" || e.kind === "error"),
		).toEqual([]);
	});

	it("says exit 2 with results as a warning, and without any as an error", async () => {
		const warned = await rg(
			`echo ok/file; echo 'rg: denied: Permission denied' >&2; exit 2`,
		);
		const s = searching(scripted(warned), dir);
		expect(await s.run({ id: 1, kind: "files" })).toEqual({
			id: 1,
			kind: "done",
			count: 1,
			capped: false,
			warning: "rg: denied: Permission denied",
		});
		const failed = await rg(`echo 'regex parse error' >&2; exit 2`);
		const t = searching(scripted(failed), dir);
		expect(await t.run(grep(1, "("))).toEqual({
			id: 1,
			kind: "error",
			message: "regex parse error",
		});
	});

	it("does not take a line that is not a match for one", async () => {
		const path = await rg(`echo 'not a vimgrep line'`);
		const s = searching(scripted(path), dir);
		const end = await s.run(grep(1, "x"));
		expect(end).toMatchObject({ kind: "error" });
	});
});
