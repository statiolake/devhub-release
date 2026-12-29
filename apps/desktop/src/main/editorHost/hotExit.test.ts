import { hushed } from "../../model/console.testKit.js";
import { anEditorHotExitBufferWire } from "../../ipc/editorHotExit.testKit.js";
import { drawnLine } from "../../model/notice.js";
import { storedFile } from "../../model/editorSessionFile.js";
import { machineFile } from "../../model/workspaceFile.js";
import fs, {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type EditorBackupWire,
	type EditorHotExitBufferWire,
	hotExitBackup,
	hotExitBuffers,
} from "../../ipc/editorHotExit.js";
import { EditorHotExit, HOT_EXIT_DIRECTORY } from "./hotExit.js";
import { sessionKey } from "./session.js";
import { THIS_MACHINE, machineOfHost } from "../../model/machineId.js";
import { sha256Hex } from "../../model/sha256.js";

/**
 * `run` with room for `room` bytes on the disk: a write past it is cut short
 * and says how much it wrote, as the system's is, and the next one fails.
 */
function withRoom(room: number, run: () => void): void {
	const { writeSync, writeFileSync } = fs;
	const write = (fd: number, text: string): number => {
		if (room === 0) throw new Error("ENOSPC: no space left on device, write");
		const bytes = Buffer.from(text).subarray(0, room);
		room -= bytes.length;
		return writeSync(fd, bytes);
	};
	fs.writeSync = write as typeof fs.writeSync;
	fs.writeFileSync = ((file: number, text: string) => {
		for (let rest = text; rest !== ""; ) rest = rest.slice(write(file, rest));
	}) as typeof fs.writeFileSync;
	syncBuiltinESMExports();
	try {
		run();
	} finally {
		Object.assign(fs, { writeSync, writeFileSync });
		syncBuiltinESMExports();
	}
}

describe("hot exit: the Editor's unsaved buffers, a backup each", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "devhub-editor-hot-exit-"));
	});
	afterEach(() => {
		vi.restoreAllMocks();
		rmSync(dir, { recursive: true, force: true });
	});

	/** What the log says of the files that do not read: what is wrong in each. */
	const logged = () => {
		const warn = hushed("warn");
		return () => warn.mock.calls.map(([line]) => String(line)).join("\n");
	};

	const A = sessionKey({ machine: THIS_MACHINE, root: "/work/a" });
	const B = sessionKey({ machine: machineOfHost("host"), root: "/work/a" });
	const root = () => join(dir, HOT_EXIT_DIRECTORY);
	const folderOf = (key: string) => join(root(), sha256Hex(key, 32));
	/** Every file under the directory, as `folder/name`. */
	const files = () =>
		existsSync(root())
			? readdirSync(root(), { recursive: true, withFileTypes: true })
					.filter((entry) => entry.isFile())
					.map((entry) =>
						join(entry.parentPath, entry.name).slice(root().length + 1),
					)
					.sort()
			: [];
	const notes: EditorHotExitBufferWire = anEditorHotExitBufferWire({
		number: 1,
		kind: "file",
		file: machineFile("/work/a/notes.txt"),
		text: "ne\ntwo\n",
		base: "abc",
		encoding: "shift_jis",
		cursor: { lineNumber: 2, column: 3 },
	});
	const untitled: EditorHotExitBufferWire = anEditorHotExitBufferWire({
		number: 2,
		kind: "untitled",
		text: "scratch",
		encoding: "utf-8",
		cursor: { lineNumber: 1, column: 7 },
	});
	/** A record as the first format kept it: no encoding. */
	const firstFormat = ({
		encoding: _encoding,
		file,
		...rest
	}: EditorHotExitBufferWire) => ({ ...rest, ...storedFile(file) });
	/** A record as the page sends it: its text in chunks. */
	const sent = (
		record: EditorHotExitBufferWire,
		chunks = [record.text.slice(0, 2), record.text.slice(2)],
	): EditorBackupWire => {
		const { text: _text, ...rest } = record;
		return { ...rest, chunks };
	};

	it("keeps each buffer in a file of its own, written at once, across a restart", () => {
		const kept = new EditorHotExit(dir);
		kept.backup(A, sent(notes));
		kept.backup(A, sent(untitled));
		kept.backup(B, sent(untitled));
		expect(kept.get(A)).toEqual([notes, untitled]);
		expect(files()).toHaveLength(3);
		const again = new EditorHotExit(dir);
		expect(again.refused).toEqual([]);
		expect(again.get(A)).toEqual([notes, untitled]);
		expect(again.get(B)).toEqual([untitled]);
		expect(
			again.get(sessionKey({ machine: THIS_MACHINE, root: "/work/b" })),
		).toEqual([]);
	});

	it("writes a header of what the buffer is, then its text, for its owner only", () => {
		const kept = new EditorHotExit(dir);
		kept.backup(A, sent(notes));
		const [name] = files();
		const path = join(root(), name);
		expect(name).toMatch(/^[0-9a-f]{32}\/1\.backup$/u);
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(statSync(join(root(), name, "..")).mode & 0o777).toBe(0o700);
		const raw = readFileSync(path, "utf8");
		const header = JSON.parse(raw.slice(0, raw.indexOf("\n"))) as Record<
			string,
			unknown
		>;
		expect(header).toMatchObject({
			version: 4,
			key: A,
			number: 1,
			kind: "file",
			path: notes.file?.path,
			base: "abc",
			bom: false,
			encoding: "shift_jis",
			cursor: notes.cursor,
			length: notes.text.length,
		});
		expect(typeof header.savedAt).toBe("number");
		expect(raw.slice(raw.indexOf("\n") + 1)).toBe(notes.text);
		expect(files().some((one) => one.endsWith(".part"))).toBe(false);
	});

	it("keeps a container file's side, reads version 2 as UTF-8, and refuses a version-2 header that names one", () => {
		const container: EditorHotExitBufferWire = {
			...notes,
			number: 3,
			file: { on: "toolchain", path: "/usr/lib/rustlib/src/lib.rs" },
		};
		const kept = new EditorHotExit(dir);
		kept.backup(A, sent(notes));
		kept.backup(A, sent(container));
		expect(new EditorHotExit(dir).get(A)).toEqual([notes, container]);
		// A version-2 backup (before container files and encodings) is read
		// as it is, in UTF-8.
		const one = join(folderOf(A), "1.backup");
		const raw = readFileSync(one, "utf8");
		const end = raw.indexOf("\n");
		const header = JSON.parse(raw.slice(0, end)) as Record<string, unknown>;
		writeFileSync(
			one,
			`${JSON.stringify({ ...header, version: 2, encoding: undefined })}${raw.slice(end)}`,
		);
		// A version-2 header cannot name a container file.
		const three = join(folderOf(A), "3.backup");
		const raw3 = readFileSync(three, "utf8");
		const end3 = raw3.indexOf("\n");
		const header3 = JSON.parse(raw3.slice(0, end3)) as Record<string, unknown>;
		writeFileSync(
			three,
			`${JSON.stringify({ ...header3, version: 2, encoding: undefined })}${raw3.slice(end3)}`,
		);
		const log = logged();
		const again = new EditorHotExit(dir);
		expect(again.get(A)).toEqual([{ ...notes, encoding: "utf-8" }]);
		expect(again.refused).toEqual([
			{
				summary:
					"DevHub の記録 3.backup を読めませんでした（中身が DevHub の書いた形ではありません）。",
				detail: `元のファイルは ${three}.corrupt に移し、そのファイルにあった、エディタで保存していない変更は復元していません。DevHub はこのまま使えます。`,
			},
		]);
		expect(log()).toMatch(/3\.backup does not read: .*not version 2, 3 or 4/u);
		expect(() =>
			hotExitBackup(
				{
					...sent(untitled),
					file: { on: "toolchain", path: "/etc/hosts" },
				},
				"backup",
			),
		).toThrow(/backup\.file is not left out/u);
	});

	it("rewrites only the buffer that changed, and removes one discarded", () => {
		const kept = new EditorHotExit(dir);
		kept.backup(A, sent(notes));
		kept.backup(A, sent(untitled));
		const untitledFile = join(folderOf(A), "2.backup");
		const before = statSync(untitledFile).mtimeMs;
		kept.backup(A, sent({ ...notes, text: "changed\n" }));
		expect(statSync(untitledFile).mtimeMs).toBe(before);
		kept.discard(A, 1);
		expect(files()).toEqual([
			`${folderOf(A).slice(root().length + 1)}/2.backup`,
		]);
		kept.discard(A, 2);
		expect(files()).toEqual([]);
		expect(existsSync(folderOf(A))).toBe(false);
		expect(new EditorHotExit(dir).get(A)).toEqual([]);
	});

	it("drops a Workspace closed with its changes discarded", () => {
		const kept = new EditorHotExit(dir);
		kept.backup(A, sent(notes));
		kept.backup(B, sent(untitled));
		kept.drop(A);
		expect(kept.get(A)).toEqual([]);
		const again = new EditorHotExit(dir);
		expect(again.get(A)).toEqual([]);
		expect(again.get(B)).toEqual([untitled]);
	});

	it("leaves the backup before as it was when one cannot be written whole, and keeps the text for a reloaded page", () => {
		const kept = new EditorHotExit(dir);
		kept.backup(A, sent(notes));
		const longer = { ...notes, text: "x".repeat(400) };
		withRoom(500, () => {
			expect(() => {
				kept.backup(A, sent(longer));
			}).toThrow("ENOSPC");
		});
		expect(kept.get(A)).toEqual([longer]);
		const again = new EditorHotExit(dir);
		expect(again.refused).toEqual([]);
		expect(again.get(A)).toEqual([notes]);
		expect(files()).toHaveLength(1);
	});

	it("leaves a backup that was being written when DevHub went as it was before", () => {
		const kept = new EditorHotExit(dir);
		kept.backup(A, sent(notes));
		writeFileSync(join(folderOf(A), "1.backup.part"), "half a wri");
		writeFileSync(join(folderOf(A), "1.backup.7.0a1b2c3d.tmp"), "half a wri");
		const again = new EditorHotExit(dir);
		expect(again.refused).toEqual([]);
		expect(again.get(A)).toEqual([notes]);
		expect(files()).toHaveLength(1);
	});

	it("moves aside a backup cut short, or named for another buffer or Workspace, saying so without its text", () => {
		const kept = new EditorHotExit(dir);
		kept.backup(A, sent(notes));
		kept.backup(A, sent(untitled));
		kept.backup(B, sent(untitled));
		const one = join(folderOf(A), "1.backup");
		writeFileSync(one, readFileSync(one, "utf8").slice(0, -2));
		const two = join(folderOf(A), "2.backup");
		writeFileSync(join(folderOf(A), "3.backup"), readFileSync(two, "utf8"));
		const b = join(folderOf(B), "2.backup");
		const raw = readFileSync(b, "utf8");
		const end = raw.indexOf("\n");
		const header = JSON.parse(raw.slice(0, end)) as Record<string, unknown>;
		writeFileSync(
			b,
			`${JSON.stringify({ ...header, key: A })}${raw.slice(end)}`,
		);
		const log = logged();
		const again = new EditorHotExit(dir);
		expect(again.get(A)).toEqual([untitled]);
		expect(again.get(B)).toEqual([]);
		for (const moved of [one, join(folderOf(A), "3.backup"), b])
			expect(again.refused.map(drawnLine).join("\n")).toContain(
				`を読めませんでした（中身が DevHub の書いた形ではありません）。元のファイルは ${moved}.corrupt に移し、`,
			);
		expect(log()).toMatch(
			/1\.backup does not read: .*not as long as its header says/u,
		);
		expect(log()).toMatch(
			/3\.backup does not read: .*not the file of the buffer it names/u,
		);
		expect(`${JSON.stringify(again.refused)}${log()}`).not.toMatch(
			/ne\\ntwo|scratch/u,
		);
		expect(files().filter((f) => f.endsWith(".corrupt"))).toHaveLength(3);
		// What was moved aside stays, whatever is discarded or dropped.
		again.discard(A, 2);
		again.drop(B);
		expect(files().filter((f) => f.endsWith(".corrupt"))).toHaveLength(3);
		expect(files().filter((f) => f.endsWith(".backup"))).toEqual([]);
	});

	it("goes along when the Workspace's folder moved, beside what is kept there", () => {
		const kept = new EditorHotExit(dir);
		const inA = { ...notes, file: machineFile("/work/a/notes.md") };
		kept.backup(A, sent(inA));
		kept.backup(A, sent(untitled));
		const there = sessionKey({ machine: THIS_MACHINE, root: "/new/a" });
		kept.backup(there, sent({ ...untitled, text: "theirs" }));
		kept.move(
			{ machine: THIS_MACHINE, root: "/work/a" },
			{ machine: THIS_MACHINE, root: "/new/a" },
		);
		const again = new EditorHotExit(dir);
		expect(again.get(A)).toEqual([]);
		expect(again.get(there)).toEqual([
			{ ...inA, file: machineFile("/new/a/notes.md") },
			{ ...untitled, text: "theirs" },
			{ ...untitled, number: untitled.number + 1 },
		]);
	});

	it("refuses a buffer whose file a newer DevHub wrote, and leaves that as it is", () => {
		new EditorHotExit(dir).backup(A, sent(notes));
		const [one] = files().map((file) => join(root(), file));
		const newer = readFileSync(one!, "utf8").replace(
			/"version":\d+/u,
			'"version":999',
		);
		writeFileSync(one!, newer);
		logged();
		const kept = new EditorHotExit(dir);
		expect(() => {
			kept.backup(A, sent(notes));
		}).toThrow(/is not kept/u);
		expect(readFileSync(one!, "utf8")).toBe(newer);
	});

	it("goes on with every other Workspace's where one's folder cannot be looked at", () => {
		new EditorHotExit(dir).backup(B, sent(notes));
		symlinkSync(join(dir, "nowhere"), folderOf(A));
		const kept = new EditorHotExit(dir);
		expect(kept.get(B)).toEqual([notes]);
		expect(kept.refused.map(drawnLine).join("\n")).toContain(folderOf(A));
	});

	it("moves the first format's file into backups once, then deletes it", () => {
		mkdirSync(root());
		const old = join(root(), `${sha256Hex(A, 32)}.json`);
		writeFileSync(
			old,
			`${JSON.stringify({ version: 1, key: A, buffers: [firstFormat(notes), firstFormat(untitled)] })}\n`,
		);
		// The first format was written when the Editor read UTF-8 alone.
		const read = [{ ...notes, encoding: "utf-8" }, untitled];
		const kept = new EditorHotExit(dir);
		expect(kept.refused).toEqual([]);
		expect(kept.get(A)).toEqual(read);
		expect(existsSync(old)).toBe(false);
		expect(files()).toHaveLength(2);
		expect(new EditorHotExit(dir).get(A)).toEqual(read);
	});

	it("keeps the first format's file when its backups cannot be written", () => {
		mkdirSync(root());
		const old = join(root(), `${sha256Hex(A, 32)}.json`);
		writeFileSync(
			old,
			`${JSON.stringify({ version: 1, key: A, buffers: [firstFormat(notes)] })}\n`,
		);
		// Where its backups go is taken by a file.
		writeFileSync(join(root(), sha256Hex(A, 32)), "");
		const kept = new EditorHotExit(dir);
		expect(kept.refused.map(drawnLine).join("\n")).toContain(old);
		expect(existsSync(old)).toBe(true);
	});

	it("moves a first-format file that is not its own aside", () => {
		mkdirSync(root());
		writeFileSync(join(root(), "0123.json"), "{ not json");
		const kept = new EditorHotExit(dir);
		expect(kept.refused.map((one) => one.summary).join("\n")).toContain(
			"を読めませんでした（中身が DevHub の書いた形ではありません）",
		);
		expect(files().some((f) => f.endsWith(".corrupt"))).toBe(true);
	});

	it("checks what the page sends, naming a bad record by its place, never its text", () => {
		expect(hotExitBackup(sent(notes), "backup")).toEqual(sent(notes));
		expect(() =>
			hotExitBackup({ ...sent(notes), chunks: [1] }, "backup"),
		).toThrow(/^backup\.chunks\[0\] is not text; nothing was done\./u);
		expect(() =>
			hotExitBackup(
				{
					...sent(notes),
					file: machineFile("relative"),
					secret: "s3cret",
				},
				"backup",
			),
		).toThrow(
			/^backup\.file is not a file of the Workspace; nothing was done\.(?!.*s3cret)/u,
		);
		expect(hotExitBuffers([notes, untitled])).toEqual([notes, untitled]);
		expect(() => hotExitBuffers("no")).toThrow(/not a list/u);
		expect(() =>
			hotExitBuffers([notes, { ...untitled, text: 3, secret: "s3cret" }]),
		).toThrow(/^the Editor's unsaved buffer 2 is not one$/u);
		expect(() =>
			hotExitBuffers([{ ...untitled, file: machineFile("/work/a/x") }]),
		).toThrow(/buffer 1/u);
		expect(() =>
			hotExitBuffers([{ ...notes, cursor: { lineNumber: 0, column: 1 } }]),
		).toThrow(/buffer 1/u);
	});
});
