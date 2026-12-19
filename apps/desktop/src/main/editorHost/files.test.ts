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
	readFile,
	rename,
	rm,
	stat,
	symlink,
	truncate,
	unlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { makeSocketDir } from "../../model/testScratch.js";
import { LocalRuntime } from "../runtime/local.js";
import type { Runtime } from "../runtime/runtime.js";
import { SshRuntime } from "../runtime/ssh.js";
import type { ToolDelivery } from "../runtime/toolDelivery.js";
import type {
	EditorDirectoryChangeWire,
	EditorTreeOpWire,
} from "../../ipc/contract.js";
import {
	EditorFiles,
	DETECT,
	hashBytes,
	plainReason,
	MAX_FILE_BYTES,
	type FileChange,
} from "./files.js";
import {
	FAKE_SSH_VERSION,
	FAKE_SSH_VERSION_LINE,
} from "../runtime/fakeSsh.fixture.js";

/** The hash of a file holding `text` as UTF-8: what its machine's `sha256sum` says. */
const hashText = (text: string): string => hashBytes(Buffer.from(text, "utf8"));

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
			dir = await mkdtemp(join(tmpdir(), "devhub-editor-files-"));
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
				hash: hashBytes(bytes),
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
				hash: hashBytes(bytes),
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
					"Shift_JIS で書けない文字「😀」(U+1F600、1 行 4 列) があるため書き込みません",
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

		// ---- the file tree (FT1) ----------------------------------------------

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

		it("copies and moves into a folder under a free name, never over one (#324)", async () => {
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

describe("a look at a watched file that a write of DevHub's own overtakes", () => {
	it("is not told as a change: it saw the file before the write", async () => {
		const dir = await mkdtemp(join(tmpdir(), "devhub-editor-files-"));
		const path = join(dir, "a.txt");
		await writeFile(path, "one\n");
		const local = new LocalRuntime();
		// The look's hash is taken, and its answer held until the write is
		// done: a poll that began just before the write's `cat`.
		let holding = false;
		let release: () => void = () => {};
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		const runtime = new Proxy(local, {
			get(target, key) {
				if (key === "exec")
					return async (request: Parameters<Runtime["exec"]>[0]) => {
						const held = holding;
						holding = false;
						const result = await target.exec(request);
						if (held) await released;
						return result;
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
			// The look's hash is asked for (after the runtime is).
			await until("the look's exec", () => !holding);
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
		expect(plainReason("the connection closed")).toBe("the connection closed");
	});
});
