/**
 * The Editor's files (`files.ts`) on this machine's runtime and on the
 * runtime contract's fake ssh (`runtime/ssh.test.ts`: an `ssh` that runs the
 * remote command here), so the remote path (the poll, the writes through a
 * shell) is the one under test.
 */

import {
	chmod,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	readlink,
	rename,
	rm,
	stat,
	realpath,
	symlink,
	truncate,
	unlink,
	writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { makeSocketDir } from "../../model/scratch.testKit.js";
import { LocalRuntime } from "../runtime/local.js";
import { RuntimeFileError, type Runtime } from "../runtime/runtime.js";
import { SshRuntime } from "../runtime/ssh.js";
import { versionOf } from "../runtime/wholeFile.js";
import { lookAtFollowed } from "../runtime/followedFolder.js";
import type {
	EditorDirectoryChangeWire,
	EditorTreeOpWire,
} from "../../ipc/editorFiles.js";
import {
	EditorFiles,
	DETECT,
	MAX_FILE_BYTES,
	type FileChange,
} from "./files.js";
import { FAKE_SSH, FAKE_SSH_VERSION } from "../runtime/fakeSsh.fixture.js";
import { FAKE_TMUX } from "../runtime/sshRuntime.testKit.js";
import { plainReason } from "../../model/failure.js";

/** The hash of a file holding `text` as UTF-8: what its machine's `sha256sum` says. */
const hashText = (text: string): string => versionOf(Buffer.from(text, "utf8"));

let bin: string;
let sockets: string;

beforeAll(async () => {
	bin = await mkdtemp(join(tmpdir(), "devhub-editor-fake-ssh-"));
	sockets = makeSocketDir("edssh");
	await writeFile(join(bin, "ssh"), FAKE_SSH, { mode: 0o700 });
	await chmod(join(bin, "ssh"), 0o700);
});
afterAll(async () => {
	await rm(bin, { recursive: true, force: true });
	await rm(sockets, { recursive: true, force: true });
});

const runtimes: [string, boolean, () => Runtime][] = [
	["local", true, () => new LocalRuntime()],
	[
		"ssh",
		false,
		() =>
			new SshRuntime({
				host: "build-box.example.com",
				controlDirectory: join(sockets, "c"),
				sshPath: join(bin, "ssh"),
				sshVersion: FAKE_SSH_VERSION,
				localEnvironment: { ...process.env, SHELL: "/bin/sh" },
				tmux: FAKE_TMUX,
			}),
	],
];

async function until(
	what: string,
	check: () => boolean,
	ms = 10_000,
): Promise<void> {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}

for (const [name, local, make] of runtimes) {
	describe(`the Editor's files on the ${name} runtime`, () => {
		let dir: string;
		let files: EditorFiles;
		const changes: FileChange[] = [];
		const listings: EditorDirectoryChangeWire[] = [];

		const open = async () => {
			// Its own path, which a Mac's temporary folder is not (`/var`).
			dir = await realpath(
				await mkdtemp(join(tmpdir(), "devhub-editor-files-")),
			);
			changes.length = 0;
			listings.length = 0;
			const runtime = make();
			files = new EditorFiles(() => Promise.resolve(runtime), {
				local,
				pollMs: 50,
				onChange: (change) => changes.push(change),
				onListing: (change) => listings.push(change),
			});
		};
		afterEach(async () => {
			await files.close();
			await rm(dir, { recursive: true, force: true });
		});

		it("reads a file with its hash, a BOM taken off and CRLF kept", async () => {
			await open();
			const path = join(dir, "a.txt");
			await writeFile(path, "﻿one\r\ntwo\r\n");
			const read = await files.read(path);
			expect(read).toEqual({
				kind: "text",
				text: "one\r\ntwo\r\n",
				encoding: "utf-8" as const,
				bom: true,
				hash: hashText("﻿one\r\ntwo\r\n"),
			});
		});

		it("says a file's own path where a link was followed, read or changed", async () => {
			await open();
			const path = join(dir, "a.txt");
			const link = join(dir, "link.txt");
			await writeFile(path, "one\n");
			await symlink("a.txt", link);
			expect(await files.read(path)).not.toHaveProperty("real");
			expect(await files.read(link)).toMatchObject({ real: path });
			files.watch([link]);
			await writeFile(path, "two\n");
			await vi.waitFor(() => {
				expect(changes.at(-1)?.read).toMatchObject({
					text: "two\n",
					real: path,
				});
			});
		});

		it("says a file that is not there is new, and refuses binary, undecidable text and directories", async () => {
			await open();
			expect(await files.read(join(dir, "none.txt"))).toEqual({
				kind: "absent",
			});
			await writeFile(join(dir, "nul.bin"), Buffer.from([0x61, 0x00, 0x62]));
			await writeFile(
				join(dir, "latin1.txt"),
				Buffer.from([0x63, 0x61, 0x66, 0xe9]),
			);
			expect(await files.read(join(dir, "nul.bin"))).toEqual({
				kind: "refused",
				reason: "バイナリのため開きません",
			});
			expect(await files.read(join(dir, "latin1.txt"))).toEqual({
				kind: "refused",
				reason: "UTF-8 でも Shift_JIS でも EUC-JP でもないため開きません",
			});
			expect(await files.read(dir)).toEqual({
				kind: "refused",
				reason: "フォルダです",
			});
		});

		it("says a file past the confirmation limit is large, reads it when told to, and refuses one past 256 MiB", async () => {
			const runtime = make();
			files = new EditorFiles(() => Promise.resolve(runtime), {
				local,
				pollMs: 50,
				confirmBytes: 8,
				onChange: () => undefined,
			});
			dir = await mkdtemp(join(tmpdir(), "devhub-editor-files-"));
			const path = join(dir, "big.txt");
			await writeFile(path, "123456789\n");
			expect(await files.read(path)).toEqual({ kind: "large", bytes: 10 });
			expect(await files.read(path, DETECT, true)).toEqual({
				kind: "text",
				text: "123456789\n",
				encoding: "utf-8" as const,
				bom: false,
				hash: hashText("123456789\n"),
			});
			// The picker's preview reads at most so much, said or not.
			expect(await files.read(path, DETECT, true, 9)).toEqual({
				kind: "large",
				bytes: 10,
			});
			// A sparse file: its size is said without reading it.
			const huge = join(dir, "huge.txt");
			await writeFile(huge, "");
			await truncate(huge, MAX_FILE_BYTES + 1);
			expect(await files.read(huge, DETECT, true)).toEqual({
				kind: "refused",
				reason: "256 MiB を超えるため開きません",
			});
		});

		it("asks about a file past 10 MB only where it crosses a link", async () => {
			await open();
			const path = join(dir, "eleven.bin");
			await writeFile(path, "");
			await truncate(path, 11 * 1024 * 1024);
			expect((await files.read(path)).kind).toBe(local ? "refused" : "large");
		});

		it("writes at the hash it read, keeping the BOM and the file's mode", async () => {
			await open();
			const path = join(dir, "run.sh");
			await writeFile(path, "﻿echo one\n");
			await chmod(path, 0o755);
			const read = await files.read(path);
			if (read.kind !== "text") throw new Error("not read");
			const written = await files.write({
				path,
				text: "echo two\n",
				encoding: "utf-8" as const,
				bom: read.bom,
				hash: read.hash,
				force: false,
			});
			expect(written).toEqual({
				kind: "written",
				hash: hashText("﻿echo two\n"),
				bytes: 12,
				created: false,
			});
			expect(await readFile(path, "utf8")).toBe("﻿echo two\n");
			expect((await stat(path)).mode & 0o777).toBe(0o755);
		});

		it("reads a Shift_JIS file, hashes its bytes, writes it back byte for byte, and refuses what Shift_JIS has not", async () => {
			await open();
			const path = join(dir, "sjis.txt");
			// 「日本語①\r\n」 as Windows writes it (CP932).
			const bytes = Buffer.from([
				0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea, 0x87, 0x40, 0x0d, 0x0a,
			]);
			await writeFile(path, bytes);
			const read = await files.read(path);
			expect(read).toEqual({
				kind: "text",
				text: "日本語①\r\n",
				encoding: "shift_jis",
				bom: false,
				hash: versionOf(bytes),
			});
			if (read.kind !== "text") throw new Error("not read");
			const request = {
				path,
				text: read.text,
				encoding: read.encoding,
				bom: read.bom,
				hash: read.hash,
				force: false,
			};
			expect(await files.write(request)).toEqual({
				kind: "written",
				hash: versionOf(bytes),
				bytes: bytes.length,
				created: false,
			});
			expect(await readFile(path)).toEqual(bytes);
			const refused = await files.write({
				...request,
				text: "日本語😀\r\n",
			});
			expect(refused).toEqual({
				kind: "failed",
				reason:
					"Shift_JIS で書けない文字「😀」（U+1F600、1 行 4 列）があるため書き込みません",
			});
			expect(await readFile(path)).toEqual(bytes);
		});

		it("refuses a write after a change on disk (E949), and :w! overwrites", async () => {
			await open();
			const path = join(dir, "a.txt");
			await writeFile(path, "one\n");
			const read = await files.read(path);
			if (read.kind !== "text") throw new Error("not read");
			await writeFile(path, "changed by an Agent\n");
			const request = {
				path,
				text: "mine\n",
				encoding: "utf-8" as const,
				bom: false,
				hash: read.hash,
				force: false,
			};
			expect(await files.write(request)).toEqual({ kind: "changed" });
			expect(await readFile(path, "utf8")).toBe("changed by an Agent\n");
			expect((await files.write({ ...request, force: true })).kind).toBe(
				"written",
			);
			expect(await readFile(path, "utf8")).toBe("mine\n");
		});

		it("writes a new file, and refuses when one appeared meanwhile", async () => {
			await open();
			const path = join(dir, "new.txt");
			expect(
				await files.write({
					path,
					text: "x\n",
					encoding: "utf-8" as const,
					bom: false,
					hash: null,
					force: false,
				}),
			).toEqual({
				kind: "written",
				hash: hashText("x\n"),
				bytes: 2,
				created: true,
			});
			const other = join(dir, "other.txt");
			await writeFile(other, "someone's\n");
			expect(
				await files.write({
					path: other,
					text: "x\n",
					encoding: "utf-8" as const,
					bom: false,
					hash: null,
					force: false,
				}),
			).toEqual({
				kind: "changed",
			});
		});

		it("says why a write failed", async () => {
			await open();
			const written = await files.write({
				path: join(dir, "no-such-dir", "a.txt"),
				text: "x",
				encoding: "utf-8" as const,
				bom: false,
				hash: null,
				force: false,
			});
			expect(written.kind).toBe("failed");
		});

		it("tells a watched file's change and its deletion, and not its own write", async () => {
			await open();
			const path = join(dir, "a.txt");
			await writeFile(path, "one\n");
			const read = await files.read(path);
			if (read.kind !== "text") throw new Error("not read");
			files.watch([path]);
			const written = await files.write({
				path,
				text: "two\n",
				encoding: "utf-8" as const,
				bom: false,
				hash: read.hash,
				force: false,
			});
			expect(written.kind).toBe("written");
			await new Promise((resolve) => setTimeout(resolve, 400));
			expect(changes).toEqual([]);
			// Written whole, as an editor saves: `writeFile` truncates and then
			// writes, and a poll that falls between the two (on a loaded
			// machine it does) rightly tells an empty file first.
			await writeFile(`${path}.new`, "three\n");
			await rename(`${path}.new`, path);
			await until("the change", () => changes.length > 0);
			expect(changes[0]).toEqual({
				path,
				read: {
					kind: "text",
					text: "three\n",
					encoding: "utf-8" as const,
					bom: false,
					hash: hashText("three\n"),
				},
			});
			await unlink(path);
			await until("the deletion", () => changes.length > 1);
			expect(changes[1]).toEqual({ path, read: { kind: "absent" } });
		});

		it("stops telling a path it no longer watches", async () => {
			await open();
			const path = join(dir, "a.txt");
			await writeFile(path, "one\n");
			await files.read(path);
			files.watch([path]);
			files.watch([]);
			await writeFile(path, "two\n");
			await new Promise((resolve) => setTimeout(resolve, 400));
			expect(changes).toEqual([]);
		});

		// ---- the file tree ----------------------------------------------

		const names = (listing: Awaited<ReturnType<EditorFiles["list"]>>) =>
			listing.kind === "entries"
				? listing.entries
						.map((e) => `${e.name}${e.directory ? "/" : ""}`)
						.sort()
				: listing;

		it("lists a directory, dot files and directories included, and says why not", async () => {
			await open();
			await writeFile(join(dir, ".env"), "");
			await writeFile(join(dir, "a.txt"), "");
			await mkdir(join(dir, "src"));
			expect(names(await files.list(dir))).toEqual([".env", "a.txt", "src/"]);
			expect((await files.list(join(dir, "nothing"))).kind).toBe("failed");
		});

		it("creates a file or a directory with the directories on the way, never over one", async () => {
			await open();
			expect(await files.create(join(dir, "a/b/c.txt"), false)).toEqual({
				kind: "done",
			});
			expect(await readFile(join(dir, "a/b/c.txt"), "utf8")).toBe("");
			expect(await files.create(join(dir, "d/e"), true)).toEqual({
				kind: "done",
			});
			expect((await stat(join(dir, "d/e"))).isDirectory()).toBe(true);
			await writeFile(join(dir, "kept.txt"), "mine\n");
			expect(await files.create(join(dir, "kept.txt"), false)).toEqual({
				kind: "failed",
				reason: "kept.txt はすでにあります",
			});
			expect(await files.create(join(dir, "d"), true)).toEqual({
				kind: "failed",
				reason: "d はすでにあります",
			});
			expect(await readFile(join(dir, "kept.txt"), "utf8")).toBe("mine\n");
		});

		it("renames a file and a directory, never over one, and does not tell the old path as deleted", async () => {
			await open();
			const path = join(dir, "a.txt");
			await writeFile(path, "one\n");
			await files.read(path);
			files.watch([path]);
			expect(await files.rename(path, join(dir, "sub/b.txt"))).toEqual({
				kind: "done",
			});
			expect(await readFile(join(dir, "sub/b.txt"), "utf8")).toBe("one\n");
			await writeFile(join(dir, "c.txt"), "");
			expect(
				await files.rename(join(dir, "c.txt"), join(dir, "sub/b.txt")),
			).toEqual({
				kind: "failed",
				reason: "b.txt はすでにあります",
			});
			expect(await files.rename(join(dir, "sub"), join(dir, "lib"))).toEqual({
				kind: "done",
			});
			expect(names(await files.list(dir))).toEqual(["c.txt", "lib/"]);
			expect((await files.rename(join(dir, "gone"), join(dir, "x"))).kind).toBe(
				"failed",
			);
			await new Promise((resolve) => setTimeout(resolve, 400));
			expect(changes).toEqual([]);
		});

		it("copies and moves into a folder under a free name, never over one", async () => {
			await open();
			await writeFile(join(dir, "a.txt"), "one\n");
			await mkdir(join(dir, "src/deep"), { recursive: true });
			await writeFile(join(dir, "src/deep/x.ts"), "x\n");
			await mkdir(join(dir, "d"));
			const copy = (paths: string[], folder: string) =>
				files.treeOp({
					kind: "transfer",
					root: dir,
					way: "copy",
					paths,
					folder,
				});
			expect(
				await copy([join(dir, "a.txt"), join(dir, "src")], join(dir, "d")),
			).toEqual({
				done: [
					{ from: join(dir, "a.txt"), path: join(dir, "d/a.txt") },
					{ from: join(dir, "src"), path: join(dir, "d/src") },
				],
				failed: [],
			});
			expect(await readFile(join(dir, "d/src/deep/x.ts"), "utf8")).toBe("x\n");
			// The name taken: Finder's next one, twice.
			expect((await copy([join(dir, "a.txt")], dir)).done).toEqual([
				{ from: join(dir, "a.txt"), path: join(dir, "a copy.txt") },
			]);
			expect((await copy([join(dir, "a.txt")], dir)).done).toEqual([
				{ from: join(dir, "a.txt"), path: join(dir, "a copy 2.txt") },
			]);
			expect(await readFile(join(dir, "a.txt"), "utf8")).toBe("one\n");
			// The extension is what follows the last dot, but a first one.
			for (const [name, next] of [
				["src", "src copy"],
				[".env", ".env copy"],
				["a.tar.gz", "a.tar copy.gz"],
			] as const) {
				if (name !== "src") await writeFile(join(dir, name), "");
				expect((await copy([join(dir, name)], dir)).done).toEqual([
					{ from: join(dir, name), path: join(dir, next) },
				]);
			}
			// Never into itself.
			expect(
				(await copy([join(dir, "src")], join(dir, "src/deep"))).failed,
			).toEqual([
				{
					path: join(dir, "src"),
					reason: "src をそれ自身の中にコピーすることはできません",
				},
			]);
			// A move into a folder that has the name: the free one, the old gone.
			await writeFile(join(dir, "d/b.txt"), "mine\n");
			await writeFile(join(dir, "b.txt"), "moved\n");
			expect(
				await files.treeOp({
					kind: "transfer",
					root: dir,
					way: "move",
					paths: [join(dir, "b.txt")],
					folder: join(dir, "d"),
				}),
			).toEqual({
				done: [{ from: join(dir, "b.txt"), path: join(dir, "d/b copy.txt") }],
				failed: [],
			});
			expect(await readFile(join(dir, "d/b.txt"), "utf8")).toBe("mine\n");
			expect(await readFile(join(dir, "d/b copy.txt"), "utf8")).toBe("moved\n");
		});

		it("refuses what is outside the tree's root, through a link too, and the root itself", async () => {
			await open();
			const root = join(dir, "root");
			const away = join(dir, "away");
			await mkdir(root);
			await mkdir(away);
			await writeFile(join(away, "secret.txt"), "s\n");
			await writeFile(join(root, "a.txt"), "a\n");
			await symlink(away, join(root, "out"));
			const failed = async (op: EditorTreeOpWire) =>
				(await files.treeOp(op)).failed.length;
			expect(
				await failed({
					kind: "trash",
					root,
					paths: [join(root, "out/secret.txt")],
				}),
			).toBe(1);
			expect(
				await failed({
					kind: "transfer",
					root,
					way: "move",
					paths: [join(root, "a.txt")],
					folder: join(root, "out"),
				}),
			).toBe(1);
			expect(
				await failed({
					kind: "create",
					root,
					path: join(root, "out/new"),
					directory: true,
				}),
			).toBe(1);
			expect(
				await failed({ kind: "rename", root, from: root, to: join(dir, "r2") }),
			).toBe(1);
			expect(
				await failed({
					kind: "create",
					root,
					path: join(root, "../x"),
					directory: false,
				}),
			).toBe(1);
			expect(await readFile(join(away, "secret.txt"), "utf8")).toBe("s\n");
			expect(await readFile(join(root, "a.txt"), "utf8")).toBe("a\n");
			// The link row itself is the tree's: renamed as a link.
			expect(
				(
					await files.treeOp({
						kind: "rename",
						root,
						from: join(root, "out"),
						to: join(root, "link"),
					})
				).done,
			).toEqual([{ from: join(root, "out"), path: join(root, "link") }]);
		});

		it("gives each of many copies at once a name of its own", async () => {
			await open();
			await writeFile(join(dir, "a.sh"), "one\n", { mode: 0o755 });
			await mkdir(join(dir, "d"));
			const made = await Promise.all(
				Array.from({ length: 6 }, () =>
					files.treeOp({
						kind: "transfer",
						root: dir,
						way: "copy",
						paths: [join(dir, "a.sh")],
						folder: join(dir, "d"),
					}),
				),
			);
			const paths = made.flatMap(({ done }) => done.map((one) => one.path));
			expect(new Set(paths).size).toBe(6);
			expect((await readdir(join(dir, "d"))).length).toBe(6);
			for (const path of paths) {
				expect(await readFile(path, "utf8")).toBe("one\n");
				expect((await stat(path)).mode & 0o777).toBe(0o755);
			}
		});

		it("acts on a link as the link, one to nothing included", async () => {
			await open();
			await symlink("nowhere", join(dir, "dangling"));
			await mkdir(join(dir, "d"));
			const at = join(dir, "dangling");
			expect(await files.create(at, false)).toEqual({
				kind: "failed",
				reason: "dangling はすでにあります",
			});
			expect(await files.rename(at, join(dir, "link"))).toEqual({
				kind: "done",
			});
			const { done } = await files.treeOp({
				kind: "transfer",
				root: dir,
				way: "copy",
				paths: [join(dir, "link")],
				folder: join(dir, "d"),
			});
			expect(done).toHaveLength(1);
			expect(await readlink(join(dir, "d/link"))).toBe("nowhere");
		});

		it("takes any name as a name in the tree's acts", async () => {
			await open();
			for (const name of [
				"$(touch ran)",
				"`touch ran`",
				"a\n'b\" $HOME",
				"*",
			]) {
				const path = join(dir, "d", name);
				expect(await files.create(path, false)).toEqual({ kind: "done" });
				expect(await files.create(path, false)).toEqual({
					kind: "failed",
					reason: `${name} はすでにあります`,
				});
				expect(await files.rename(path, join(dir, name))).toEqual({
					kind: "done",
				});
				expect(await files.remove(join(dir, name))).toEqual({ kind: "done" });
			}
			expect(await readdir(dir)).toEqual(["d"]);
			// The fake host's commands run in this process's directory.
			expect(existsSync("ran")).toBe(false);
		});

		it("trashes only with a Trash, never deleting for good", async () => {
			await open();
			await writeFile(join(dir, "a.txt"), "");
			const result = await files.treeOp({
				kind: "trash",
				root: dir,
				paths: [join(dir, "a.txt")],
			});
			expect(result.done).toEqual([]);
			expect(result.failed[0]?.reason).toContain("ゴミ箱に入れられません");
			expect(await readFile(join(dir, "a.txt"), "utf8")).toBe("");
			const trashed: string[] = [];
			const withTrash = new EditorFiles(() => Promise.resolve(make()), {
				local,
				pollMs: 50,
				onChange: () => undefined,
				trash: (path) => {
					trashed.push(path);
					return Promise.resolve();
				},
			});
			expect(
				(
					await withTrash.treeOp({
						kind: "trash",
						root: dir,
						paths: [join(dir, "a.txt")],
					})
				).done,
			).toEqual([{ path: join(dir, "a.txt") }]);
			expect(trashed).toEqual([join(dir, "a.txt")]);
			await withTrash.close();
		});

		it("deletes a file, and a directory with everything in it", async () => {
			await open();
			await writeFile(join(dir, "a.txt"), "");
			await mkdir(join(dir, "src/deep"), { recursive: true });
			await writeFile(join(dir, "src/deep/x.ts"), "");
			expect(await files.remove(join(dir, "a.txt"))).toEqual({ kind: "done" });
			expect(await files.remove(join(dir, "src"))).toEqual({ kind: "done" });
			expect(names(await files.list(dir))).toEqual([]);
		});

		it("tells a followed directory's new entries, once, and not after it is let go", async () => {
			await open();
			await writeFile(join(dir, "a.txt"), "");
			await files.list(dir);
			files.watchDirectories([dir]);
			await new Promise((resolve) => setTimeout(resolve, 300));
			expect(listings).toEqual([]);
			await writeFile(join(dir, "b.txt"), "");
			await until("the listing", () => listings.length > 0);
			expect(listings[0]?.directory).toBe(dir);
			expect(
				names(listings[0]?.listing ?? { kind: "failed", reason: "" }),
			).toEqual(["a.txt", "b.txt"]);
			await new Promise((resolve) => setTimeout(resolve, 300));
			expect(listings).toHaveLength(1);
			files.watchDirectories([]);
			await writeFile(join(dir, "c.txt"), "");
			await new Promise((resolve) => setTimeout(resolve, 400));
			expect(listings).toHaveLength(1);
		});
	});
}

describe("what an act on a file costs its machine", () => {
	for (const [name, local, make] of runtimes)
		it(`is one command, whatever is found (${name}: ${local ? "no child process at all" : "one round trip"})`, async () => {
			const dir = await mkdtemp(join(tmpdir(), "devhub-editor-files-"));
			const runtime = make();
			const files = new EditorFiles(() => Promise.resolve(runtime), {
				local,
				pollMs: 60_000,
				confirmBytes: 64,
				onChange: () => undefined,
				onListing: () => undefined,
			});
			try {
				const path = join(dir, "a.txt");
				const large = join(dir, "large.txt");
				const binary = join(dir, "nul.bin");
				await writeFile(path, "one\n");
				await writeFile(large, "x".repeat(65));
				await writeFile(binary, Buffer.from([0x61, 0x00]));
				// What is asked of a machine once (its login environment).
				await files.read(join(dir, "none"));
				files.watch([path]);
				const cost = async (act: () => Promise<unknown>) => {
					const before = runtime.reading().execsLastMinute;
					await act();
					return runtime.reading().execsLastMinute - before;
				};
				const write = (text: string, hash: string | null) => () =>
					files.write({
						path,
						text,
						encoding: "utf-8",
						bom: false,
						hash,
						force: false,
					});
				const one = local ? 0 : 1;
				expect({
					open: await cost(() => files.read(path)),
					"open, large": await cost(() => files.read(large)),
					"open, binary": await cost(() => files.read(binary)),
					preview: await cost(() => files.read(large, DETECT, true, 8)),
					"a poll, unchanged": await cost(() => files.check(path)),
					save: await cost(write("two\n", hashText("one\n"))),
					"save, changed": await cost(write("x\n", hashText("one\n"))),
					list: await cost(() => files.list(dir)),
				}).toEqual({
					open: one,
					"open, large": one,
					"open, binary": one,
					preview: one,
					"a poll, unchanged": one,
					save: one,
					"save, changed": one,
					list: one,
				});
				await writeFile(path, "theirs\n");
				expect(await cost(() => files.check(path))).toBe(one);
				// The tree's acts are the same one command on every machine.
				const tree = (op: EditorTreeOpWire) => () => files.treeOp(op);
				const moved = join(dir, "d/b/moved.txt");
				const transfer = (way: "move" | "copy", paths: string[]) =>
					tree({
						kind: "transfer",
						root: dir,
						way,
						paths,
						folder: join(dir, "d"),
					});
				expect({
					create: await cost(
						tree({
							kind: "create",
							root: dir,
							path: join(dir, "d/b/c.txt"),
							directory: false,
						}),
					),
					rename: await cost(
						tree({ kind: "rename", root: dir, from: path, to: moved }),
					),
					"copy, three": await cost(transfer("copy", [large, binary, moved])),
					"move, two, names taken": await cost(
						transfer("move", [large, binary]),
					),
					"refused, gone": await cost(transfer("copy", [large])),
					delete: await cost(() => files.remove(join(dir, "d"))),
				}).toEqual({
					create: 1,
					rename: 1,
					"copy, three": 1,
					"move, two, names taken": 1,
					"refused, gone": 1,
					delete: 1,
				});
				expect(await readdir(dir)).toEqual([]);
			} finally {
				await files.close();
				await rm(dir, { recursive: true, force: true });
			}
		});
});

describe("a round of the poll", () => {
	const ssh = () => {
		const make = runtimes.find(([name]) => name === "ssh")?.[2];
		if (make === undefined) throw new Error("no ssh runtime");
		return make();
	};
	const followed = async (runtime: Runtime) => {
		const dir = await mkdtemp(join(tmpdir(), "devhub-editor-files-"));
		const paths = ["a", "b", "c"].map((name) => join(dir, name));
		for (const path of paths) await writeFile(path, "one\n");
		await mkdir(join(dir, "d"));
		const changes: string[] = [];
		const files = new EditorFiles(() => Promise.resolve(runtime), {
			local: false,
			pollMs: 60_000,
			onChange: ({ path }) => changes.push(path),
			onListing: ({ directory }) => changes.push(directory),
		});
		for (const path of paths) await files.read(path);
		files.watch(paths);
		for (const one of [dir, join(dir, "d")]) await files.list(one);
		files.watchDirectories([dir, join(dir, "d")]);
		return { dir, files, changes };
	};
	it("is one command, whatever is followed, and one more for each that changed", async () => {
		const runtime = ssh();
		const { dir, files, changes } = await followed(runtime);
		const execs = () => runtime.reading().execsLastMinute;
		try {
			const before = execs();
			files.arrived(0);
			await until("the round", () => execs() > before);
			await new Promise((resolve) => setTimeout(resolve, 400));
			expect(execs() - before).toBe(1);
			expect(changes).toEqual([]);
			await writeFile(join(dir, "b"), "two\n");
			await writeFile(join(dir, "d/new"), "");
			files.arrived(0);
			await until("the changes", () => changes.length === 2);
			expect(changes).toEqual([join(dir, "b"), join(dir, "d")]);
			expect(execs() - before).toBe(4);
		} finally {
			await files.close();
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("begins as the person comes to the Editor, unless one just ended", async () => {
		const { dir, files, changes } = await followed(ssh());
		try {
			await writeFile(join(dir, "b"), "two\n");
			files.arrived(60_000);
			await until("the change", () => changes.length > 0);
			expect(changes).toEqual([join(dir, "b")]);
			await writeFile(join(dir, "c"), "two\n");
			await new Promise((resolve) => setTimeout(resolve, 100));
			files.arrived(60_000);
			await new Promise((resolve) => setTimeout(resolve, 400));
			expect(changes).toHaveLength(1);
		} finally {
			await files.close();
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("looks at each by itself when the one command has no answer", async () => {
		const local = new LocalRuntime();
		const runtime = new Proxy(local, {
			get(target, key) {
				if (key === "exec") return () => Promise.reject(new Error("silent"));
				const value: unknown = Reflect.get(target, key, target);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		const { dir, files, changes } = await followed(runtime);
		try {
			await writeFile(join(dir, "c"), "two\n");
			files.arrived(0);
			await until("the change", () => changes.length > 0);
			expect(changes).toEqual([join(dir, "c")]);
		} finally {
			await files.close();
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe("a connection cut in the middle of a save", () => {
	/**
	 * A host whose saves get only the first bytes of what was sent: their
	 * stdin then ends as if that were all, which is what a cut looks like
	 * there, and the connection is gone. `ended`: what the host does to the
	 * commands of a lost connection comes too.
	 */
	const cutHost = async (dir: string, ended: boolean) => {
		const ssh = join(dir, "ssh");
		const command = FAKE_SSH.replace(
			'exec /bin/sh -c "$1"',
			[
				'case "$1" in *devhub-save*) ;; *) exec /bin/sh -c "$1";; esac',
				ended
					? `{ head -c 4096; sleep 0.3; } | setsid /bin/sh -c 'trap "" HUP TERM; (sleep 0.1; kill -HUP 0; kill -TERM 0) & trap - HUP TERM; exec /bin/sh -c "$1"' sh "$1"`
					: 'head -c 4096 | /bin/sh -c "$1"',
				"echo 'client_loop: send disconnect: Broken pipe' >&2",
				"exit 255",
			].join("\n"),
		);
		expect(command).not.toBe(FAKE_SSH);
		await writeFile(ssh, command, { mode: 0o700 });
		return new SshRuntime({
			host: "build-box.example.com",
			controlDirectory: join(sockets, ended ? "e" : "d"),
			sshPath: ssh,
			sshVersion: FAKE_SSH_VERSION,
			localEnvironment: { ...process.env, SHELL: "/bin/sh", TMPDIR: dir },
			tmux: FAKE_TMUX,
		});
	};

	for (const ended of process.platform === "linux" ? [false, true] : [false])
		it(`leaves the file as it was, and nothing aside${ended ? ", its command ended by the host" : ""}`, async () => {
			const dir = await mkdtemp(join(tmpdir(), "devhub-editor-cut-"));
			const runtime = await cutHost(dir, ended);
			const files = new EditorFiles(() => Promise.resolve(runtime), {
				local: false,
				pollMs: 60_000,
				onChange: () => undefined,
			});
			try {
				const path = join(dir, "a.txt");
				await writeFile(path, "the old file\n");
				const read = await files.read(path);
				if (read.kind !== "text") throw new Error("not read");
				const written = await files.write({
					path,
					text: "new ".repeat(100_000),
					encoding: "utf-8",
					bom: false,
					hash: read.hash,
					force: false,
				});
				if (written.kind !== "failed") throw new Error("not refused");
				expect(written.reason).toContain("もう一度保存してください");
				expect(await readFile(path, "utf8")).toBe("the old file\n");
				expect(
					(await readdir(dir)).filter((one) => one.startsWith("devhub-save")),
				).toEqual([]);
			} finally {
				await files.close();
				await rm(dir, { recursive: true, force: true });
			}
		});
});

describe("an act of the tree whose answer is lost", () => {
	it("keeps what was answered, and says what may have become of the rest", async () => {
		const local = new LocalRuntime();
		let stdout = "";
		const runtime = {
			readFile: local.readFile.bind(local),
			saveFile: local.saveFile.bind(local),
			readdir: local.readdir.bind(local),
			exec: () =>
				Promise.resolve({
					code: 255,
					signal: null,
					stdout: Buffer.from(stdout),
					stderr: Buffer.from("client_loop: send disconnect: Broken pipe\n"),
				}),
		};
		const files = new EditorFiles(() => Promise.resolve(runtime), {
			local: false,
			pollMs: 60_000,
			onChange: () => undefined,
		});
		stdout = "begun\0\0done\0a.txt\0do";
		const result = await files.treeOp({
			kind: "transfer",
			root: "/work",
			way: "move",
			paths: ["/work/a.txt", "/work/b.txt"],
			folder: "/work/d",
		});
		expect(result.done).toEqual([
			{ from: "/work/a.txt", path: "/work/d/a.txt" },
		]);
		expect(result.failed.map((one) => one.path)).toEqual(["/work/b.txt"]);
		expect(result.failed[0]?.reason).toContain(
			"移動の結果を受け取れませんでした（client_loop: send disconnect: Broken pipe）",
		);
		stdout = "";
		const removed = await files.remove("/work/a.txt");
		expect(removed.kind === "failed" && removed.reason).toContain("途中か");
		await files.close();
	});
});

describe("a look at a watched file that a write of DevHub's own overtakes", () => {
	it("is not told as a change: it saw the file before the write", async () => {
		const dir = await mkdtemp(join(tmpdir(), "devhub-editor-files-"));
		const path = join(dir, "a.txt");
		await writeFile(path, "one\n");
		const local = new LocalRuntime();
		// The look is taken, and its answer held until the write is done: a
		// poll that read the file just before the write.
		let holding = false;
		let release: () => void = () => {};
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		const runtime = new Proxy(local, {
			get(target, key) {
				if (key === "readFile")
					return async (...asked: Parameters<Runtime["readFile"]>) => {
						const held = holding;
						holding = false;
						const found = await target.readFile(...asked);
						if (held) await released;
						return found;
					};
				const value: unknown = Reflect.get(target, key, target);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		const changes: FileChange[] = [];
		const files = new EditorFiles(() => Promise.resolve(runtime), {
			local: false,
			pollMs: 60_000,
			onChange: (change) => changes.push(change),
			onListing: () => {},
		});
		try {
			const read = await files.read(path);
			if (read.kind !== "text") throw new Error("not read");
			files.watch([path]);
			holding = true;
			const looking = files.check(path);
			// The file is asked for (after the runtime is).
			await until("the look", () => !holding);
			const written = await files.write({
				path,
				text: "two\n",
				encoding: "utf-8" as const,
				bom: false,
				hash: read.hash,
				force: false,
			});
			expect(written.kind).toBe("written");
			release();
			await looking;
			expect(changes).toEqual([]);
		} finally {
			await files.close();
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe("a followed folder that is replaced", () => {
	it("is listed anew, and followed again", async () => {
		const parent = await mkdtemp(join(tmpdir(), "devhub-editor-files-"));
		const dir = join(parent, "d");
		await mkdir(dir);
		const listings: EditorDirectoryChangeWire[] = [];
		const local = new LocalRuntime();
		const files = new EditorFiles(() => Promise.resolve(local), {
			local: true,
			pollMs: 60_000,
			onChange: () => undefined,
			onListing: (change) => listings.push(change),
		});
		const shows = (name: string) => {
			const listing = listings.at(-1)?.listing;
			return (
				listing?.kind === "entries" &&
				listing.entries.some((entry) => entry.name === name)
			);
		};
		try {
			await files.list(dir);
			files.watchDirectories([dir]);
			await rm(dir, { recursive: true });
			await mkdir(dir);
			await writeFile(join(dir, "missed.txt"), "");
			// Where the platform says nothing of it, the next look finds it.
			await lookAtFollowed();
			await until("what was missed", () => shows("missed.txt"));
			await new Promise((resolve) => setTimeout(resolve, 1_000));
			await writeFile(join(dir, "after.txt"), "");
			await until("what came after", () => shows("after.txt"));
		} finally {
			await files.close();
			await rm(parent, { recursive: true, force: true });
		}
	});
});

describe("a machine that stops answering", () => {
	it("changes nothing that is shown, and what changed meanwhile is told once it is back", async () => {
		const dir = await mkdtemp(join(tmpdir(), "devhub-editor-files-"));
		const local = new LocalRuntime();
		let cut = false;
		const answer = <T>(act: () => Promise<T>): Promise<T> =>
			cut ? Promise.reject(new Error("the connection is gone")) : act();
		const changes: FileChange[] = [];
		const listings: EditorDirectoryChangeWire[] = [];
		const files = new EditorFiles(
			() =>
				Promise.resolve({
					readFile: (path, ask) => answer(() => local.readFile(path, ask)),
					saveFile: (path, bytes, over) =>
						answer(() => local.saveFile(path, bytes, over)),
					readdir: (path) => answer(() => local.readdir(path)),
					exec: (request) => answer(() => local.exec(request)),
				}),
			{
				local: false,
				pollMs: 60_000,
				onChange: (change) => changes.push(change),
				onListing: (change) => listings.push(change),
			},
		);
		try {
			const same = join(dir, "same.txt");
			const other = join(dir, "other.txt");
			await writeFile(same, "one\n");
			await writeFile(other, "one\n");
			await files.list(dir);
			await files.read(same);
			await files.read(other);
			files.watch([same, other]);
			files.watchDirectories([dir]);
			const look = async () => {
				await files.check(same);
				await files.check(other);
				await files.checkListing(dir);
			};
			cut = true;
			await look();
			expect([...changes, ...listings]).toEqual([]);
			expect(await files.list(dir)).toMatchObject({
				kind: "failed",
				unanswered: true,
			});
			await writeFile(other, "two\n");
			cut = false;
			await look();
			expect(changes.map((change) => change.path)).toEqual([other]);
			expect(changes[0]?.read.kind).toBe("text");
			expect(listings.at(-1)?.listing.kind).toBe("entries");
			// A folder that is gone is an answer.
			await rm(dir, { recursive: true });
			await files.checkListing(dir);
			expect(listings.at(-1)?.listing).toMatchObject({ kind: "failed" });
			expect(listings.at(-1)?.listing).not.toHaveProperty("unanswered");
		} finally {
			await files.close();
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe("a folder that could not be listed", () => {
	it("is not followed until it is listed: following asks the disk on main's own thread", async () => {
		const dir = await mkdtemp(join(tmpdir(), "devhub-editor-files-"));
		const local = new LocalRuntime();
		let answers = false;
		const listings: EditorDirectoryChangeWire[] = [];
		const files = new EditorFiles(
			() =>
				Promise.resolve({
					readFile: (path, ask) => local.readFile(path, ask),
					saveFile: (path, bytes, over) => local.saveFile(path, bytes, over),
					readdir: (path) =>
						answers
							? local.readdir(path)
							: Promise.reject(new RuntimeFileError(path, "ETIMEDOUT")),
					exec: (request) => local.exec(request),
				}),
			{
				local: true,
				pollMs: 60_000,
				onChange: () => undefined,
				onListing: (change) => listings.push(change),
			},
		);
		try {
			expect((await files.list(dir)).kind).toBe("failed");
			files.watchDirectories([dir]);
			answers = true;
			await writeFile(join(dir, "a.txt"), "");
			await new Promise((resolve) => setTimeout(resolve, 400));
			expect(listings).toEqual([]);
			expect((await files.list(dir)).kind).toBe("entries");
			await writeFile(join(dir, "b.txt"), "");
			await until("the listing", () => listings.length > 0);
		} finally {
			await files.close();
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe("a failure's words, as the Editor says them", () => {
	it("are plain Japanese for what a file system answers most, the cause's own otherwise", () => {
		expect(plainReason("EACCES: permission denied, open '/x'")).toBe(
			"権限がありません",
		);
		expect(plainReason("cannot create /x: Permission denied")).toBe(
			"権限がありません",
		);
		expect(plainReason("ENOSPC: no space left on device")).toBe(
			"ディスクに空きがありません",
		);
		expect(plainReason("ETIMEDOUT")).toMatch(
			/^ディスクが時間内に応答しませんでした。.*もう一度試してください$/u,
		);
		expect(plainReason("the connection closed")).toBe("the connection closed");
	});
});
