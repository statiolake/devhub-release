/**
 * The Editor's search (`search.ts`) on this machine's runtime and on the
 * runtime contract's fake ssh, with the real `rg` DevHub carries (the one in
 * `out/rg`, delivered to the fake host from it; those cases are skipped in a
 * checkout that has not fetched it), and on a scripted `rg` for the
 * streaming, the cap, the cancelling and the exits.
 *
 * The search runs `Runtime.rgProgram()`'s `rg` and no other: a PATH with an
 * `rg` on it makes no difference (the last cases).
 */

import { execFileSync } from "node:child_process";
import {
	chmod,
	copyFile,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
	EditorSearchEventWire,
	EditorSearchRequestWire,
} from "../../ipc/contract.js";
import { makeSocketDir } from "../../model/testScratch.js";
import { bundledRg } from "../runtime/bundledRg.js";
import { LocalRuntime } from "../runtime/local.js";
import type { Runtime, ToolProgram } from "../runtime/runtime.js";
import { SshRuntime } from "../runtime/ssh.js";
import type { ToolDelivery } from "../runtime/toolDelivery.js";
import { EditorSearch, searchArgv } from "./search.js";
import {
	FAKE_SSH_VERSION,
	FAKE_SSH_VERSION_LINE,
} from "../runtime/fakeSsh.fixture.js";

/** `ssh [-o …] [-O check|exit] host -- <command>`, the command run here (as `ssh.test.ts`'s). */
const FAKE_SSH = `#!/bin/sh
${FAKE_SSH_VERSION_LINE}
control=''
operation=''
host=''
while [ $# -gt 0 ]; do
  case "$1" in
    -o) case "$2" in ControlPath=*) control="\${2#ControlPath=}"; control="\${control#\\"}"; control="\${control%\\"}";; esac; shift 2;;
    -O) operation="$2"; shift 2;;
    -tt|-T|-q) shift;;
    --) shift; break;;
    *) host="$1"; shift;;
  esac
done
marker="\${control%/*}/fake-master"
case "$operation" in
  check) [ -f "$marker" ] || { echo 'No ControlPath specified' >&2; exit 255; }
         echo "Master running (pid=4242)"; exit 0;;
  exit)  rm -f "$marker"; echo 'Exit request sent.'; exit 0;;
esac
[ -n "$host" ] || { echo 'fake ssh: no host' >&2; exit 255; }
mkdir -p "\${control%/*}" && : > "$marker"
exec /bin/sh -c "$1"
`;

const FAKE_TMUX: ToolDelivery = {
	tool: "tmux",
	version: "3.7c",
	directory: ".devhub-server/tmux",
	tarball: () => Promise.reject(new Error("no tmux is installed in this test")),
};

let bin: string;
let sockets: string;
let remoteHome: string;
let workshop: string;

beforeAll(async () => {
	bin = await mkdtemp(join(tmpdir(), "devhub-editor-fake-ssh-"));
	sockets = makeSocketDir("edssh");
	remoteHome = await mkdtemp(join(tmpdir(), "devhub-editor-home-"));
	workshop = await mkdtemp(join(tmpdir(), "devhub-editor-rgbuild-"));
	await writeFile(join(bin, "ssh"), FAKE_SSH, { mode: 0o700 });
	await chmod(join(bin, "ssh"), 0o700);
});
afterAll(async () => {
	await rm(bin, { recursive: true, force: true });
	await rm(sockets, { recursive: true, force: true });
	await rm(remoteHome, { recursive: true, force: true });
	await rm(workshop, { recursive: true, force: true });
});

const REAL_RG = bundledRg();

/** The bundled `rg` as a host delivery: a tarball with `rg` at its top, as ripgrep's. */
function rgDelivery(workshop: string): ToolDelivery {
	return {
		tool: "rg",
		version: "test",
		directory: ".devhub-server/rg",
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
			new SshRuntime({
				host: "build-box.example.com",
				controlDirectory: join(sockets, "c"),
				sshPath: join(bin, "ssh"),
				sshVersion: FAKE_SSH_VERSION,
				localEnvironment: {
					...process.env,
					SHELL: "/bin/sh",
					HOME: remoteHome,
				},
				tmux: FAKE_TMUX,
				rg: rgDelivery(workshop),
			}),
	],
];

/** `runtime`, but its `rgProgram` is `program`: the search's `rg`, scripted. */
function withRg(runtime: Runtime, program: ToolProgram): Runtime {
	return new Proxy(runtime, {
		get(target, key) {
			if (key === "rgProgram") return () => Promise.resolve(program);
			const value: unknown = Reflect.get(target, key, target);
			return typeof value === "function"
				? (value as (...a: unknown[]) => unknown).bind(target)
				: value;
		},
	});
}

/** A search whose events are collected; `finished` resolves at its `done` or `error`. */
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
		const argv = searchArgv("/usr/bin/rg", {
			id: 1,
			kind: "grep",
			pattern: "-x; rm -rf $HOME",
			glob: "*.ts",
		});
		expect(argv).toContain("-x; rm -rf $HOME");
		expect(argv[argv.indexOf("-e") + 1]).toBe("-x; rm -rf $HOME");
		expect(argv.slice(-2)).toEqual(["--", "."]);
		expect(argv.filter((a) => a === "-g")).toHaveLength(2);
		expect(argv[argv.lastIndexOf("-g") + 1]).toBe("*.ts");
	});
});

for (const [name, make] of runtimes) {
	describe.skipIf(REAL_RG === undefined)(
		`the Editor's search on the ${name} runtime`,
		() => {
			let dir: string;
			const start = async () => {
				dir = await mkdtemp(join(tmpdir(), "devhub-editor-search-"));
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
			};
			const stop = () => rm(dir, { recursive: true, force: true });

			it("lists the files: hidden and git-ignored ones in, the skipped folders out", async () => {
				await start();
				try {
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
				} finally {
					await stop();
				}
			});

			it("greps with line and column, sorted by path, smart case, with a glob", async () => {
				await start();
				try {
					const s = searching(make(), dir);
					await s.run({ id: 1, kind: "grep", pattern: "needle" });
					expect(s.matches(1)).toEqual([
						{ path: ".hidden", line: 1, column: 1, text: "needle" },
						{ path: "ignored.txt", line: 1, column: 1, text: "needle" },
						{ path: "src/a.ts", line: 1, column: 7, text: "const needle = 1;" },
						{ path: "src/b.md", line: 1, column: 3, text: "a needle here" },
						{ path: "src/b.md", line: 2, column: 1, text: "Needle too" },
					]);
					await s.run({ id: 2, kind: "grep", pattern: "Needle" });
					expect(s.matches(2).map((m) => m.text)).toEqual(["Needle too"]);
					await s.run({ id: 3, kind: "grep", pattern: "needle", glob: "*.ts" });
					expect(s.matches(3).map((m) => m.path)).toEqual(["src/a.ts"]);
				} finally {
					await stop();
				}
			});

			it("says nothing found as done, and a bad pattern as an error", async () => {
				await start();
				try {
					const s = searching(make(), dir);
					expect(
						await s.run({ id: 1, kind: "grep", pattern: "zzzzqq" }),
					).toEqual({ id: 1, kind: "done", count: 0, capped: false });
					const bad = await s.run({ id: 2, kind: "grep", pattern: "(" });
					expect(bad.kind).toBe("error");
					const empty = await s.run({ id: 3, kind: "grep", pattern: "" });
					expect(empty).toEqual({
						id: 3,
						kind: "error",
						message: "the pattern is empty",
					});
				} finally {
					await stop();
				}
			});

			it("takes a pattern with a dash and shell characters literally", async () => {
				await start();
				try {
					await writeFile(join(dir, "odd.txt"), "x -n $(touch pwned) y\n");
					const s = searching(make(), dir);
					await s.run({ id: 1, kind: "grep", pattern: "-n \\$\\(touch" });
					expect(s.matches(1).map((m) => m.path)).toEqual(["odd.txt"]);
				} finally {
					await stop();
				}
			});

			it("a newer request cancels the older, which says nothing more", async () => {
				await start();
				try {
					const s = searching(make(), dir);
					s.search.start({ id: 1, kind: "files" });
					const end = await s.run({ id: 2, kind: "grep", pattern: "needle" });
					expect(end.kind).toBe("done");
					expect(s.events.some((e) => e.id === 1 && e.kind === "done")).toBe(
						false,
					);
					expect(s.matches(2)).toHaveLength(5);
				} finally {
					await stop();
				}
			});
		},
	);
}

describe("the search without a delivered rg", () => {
	it("is an error the page can show, with the reason the runtime gave", async () => {
		const runtime = withRg(new LocalRuntime(), {
			kind: "unavailable",
			reason: "This build of DevHub has no rg",
		});
		const s = searching(runtime, tmpdir());
		const end = await s.run({ id: 1, kind: "files" });
		expect(end).toEqual({
			id: 1,
			kind: "error",
			message: "This build of DevHub has no rg",
		});
	});

	// Bundled tools are never the PATH's (`docs/bundled-binaries.md`): a
	// working `rg` first on the PATH is not a way around a build without one.
	it("does not fall back to an rg on the PATH", async () => {
		const empty = await mkdtemp(join(tmpdir(), "devhub-editor-pathrg-"));
		try {
			await writeFile(join(empty, "rg"), "#!/bin/sh\necho from/the/path\n", {
				mode: 0o755,
			});
			const saved = process.env["PATH"];
			process.env["PATH"] = `${empty}:${saved ?? ""}`;
			try {
				const runtime = withRg(new LocalRuntime(), {
					kind: "unavailable",
					reason: "no delivered rg",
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

describe.skipIf(REAL_RG === undefined)(
	"the search's rg is the delivered one",
	() => {
		it("runs the bundled rg locally and the installed one on a host, whatever the PATH has", async () => {
			const local = await new LocalRuntime().rgProgram();
			expect(local).toEqual({ kind: "resolved", path: REAL_RG });
			const host = await runtimes[1]![1]().rgProgram();
			expect(host).toEqual({
				kind: "resolved",
				path: `${remoteHome}/.devhub-server/rg/test/rg`,
			});
		});
	},
);

describe("the search with a scripted rg", () => {
	let dir: string;
	let tools: string;
	beforeAll(async () => {
		dir = await mkdtemp(join(tmpdir(), "devhub-editor-fakerg-"));
		tools = join(dir, "tools");
		await mkdir(tools);
	});
	afterAll(() => rm(dir, { recursive: true, force: true }));

	/** A script that is the `rg` the runtime delivers: its path. */
	async function rg(script: string): Promise<string> {
		const folder = await mkdtemp(join(tools, "t-"));
		await writeFile(join(folder, "rg"), `#!/bin/sh\n${script}\n`, {
			mode: 0o755,
		});
		return join(folder, "rg");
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
		const end = await s.run({ id: 1, kind: "grep", pattern: "x" });
		expect(end).toEqual({ id: 1, kind: "done", count: 5_000, capped: true });
		expect(s.matches(1)[0]).toEqual({
			path: "f.ts",
			line: 3,
			column: 4,
			text: "text",
		});
	});

	it("cancels a running rg: the older request is killed by the newer", async () => {
		const marker = join(dir, "still-running");
		const path = await rg(
			`if [ "$1" = --files ]; then echo first; sleep 30; touch ${marker}; else echo second:1:1:t; fi`,
		);
		const s = searching(scripted(path), dir);
		s.search.start({ id: 1, kind: "files" });
		await new Promise((r) => setTimeout(r, 300));
		const end = await s
			.run({ id: 2, kind: "grep", pattern: "x" })
			.catch((e: unknown) => e);
		expect(end).toEqual({ id: 2, kind: "done", count: 1, capped: false });
		expect(s.events.some((e) => e.id === 1 && e.kind !== "files")).toBe(false);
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
		expect(await t.run({ id: 1, kind: "grep", pattern: "(" })).toEqual({
			id: 1,
			kind: "error",
			message: "regex parse error",
		});
	});

	it("does not take a line that is not a match for one", async () => {
		const path = await rg(`echo 'not a vimgrep line'`);
		const s = searching(scripted(path), dir);
		const end = await s.run({ id: 1, kind: "grep", pattern: "x" });
		expect(end).toMatchObject({ kind: "error" });
	});
});
