import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
	EditorBackupWire,
	EditorHotExitBufferWire,
} from "../../ipc/contract.js";
import {
	EditorHotExit,
	HOT_EXIT_DIRECTORY,
	hotExitBackup,
	hotExitBuffers,
} from "./hotExit.js";
import { sessionKey } from "./session.js";

describe("hot exit: the Editor's unsaved buffers, a backup each", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "devhub-editor-hot-exit-"));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	const A = sessionKey("local", "/work/a");
	const B = sessionKey("ssh:host", "/work/a");
	const root = () => join(dir, HOT_EXIT_DIRECTORY);
	const folderOf = (key: string) =>
		join(
			root(),
			createHash("sha256").update(key, "utf8").digest("hex").slice(0, 32),
		);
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
	const notes: EditorHotExitBufferWire = {
		number: 1,
		kind: "file",
		path: "/work/a/notes.txt",
		text: "ne\ntwo\n",
		base: "abc",
		bom: false,
		encoding: "shift_jis",
		cursor: { lineNumber: 2, column: 3 },
	};
	const untitled: EditorHotExitBufferWire = {
		number: 2,
		kind: "untitled",
		text: "scratch",
		base: null,
		bom: false,
		encoding: "utf-8",
		cursor: { lineNumber: 1, column: 7 },
	};
	/** A record as the first format kept it: no encoding. */
	const firstFormat = ({
		encoding: _encoding,
		...rest
	}: EditorHotExitBufferWire) => rest;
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
		expect(again.refused).toBeUndefined();
		expect(again.get(A)).toEqual([notes, untitled]);
		expect(again.get(B)).toEqual([untitled]);
		expect(again.get(sessionKey("local", "/work/b"))).toEqual([]);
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
			path: notes.path,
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

	it("keeps a container file's side (CW6), reads version 2 as UTF-8, and refuses a version-2 header that names one", () => {
		const container: EditorHotExitBufferWire = {
			...notes,
			number: 3,
			path: "/usr/lib/rustlib/src/lib.rs",
			on: "toolchain",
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
		const again = new EditorHotExit(dir);
		expect(again.get(A)).toEqual([{ ...notes, encoding: "utf-8" }]);
		expect(again.refused).toMatch(/not version 2, 3 or 4/u);
		expect(() => hotExitBackup({ ...sent(untitled), on: "toolchain" })).toThrow(
			/is not one/u,
		);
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

	it("leaves a backup that was being written when DevHub went as it was before", () => {
		const kept = new EditorHotExit(dir);
		kept.backup(A, sent(notes));
		writeFileSync(join(folderOf(A), "1.backup.part"), "half a wri");
		const again = new EditorHotExit(dir);
		expect(again.refused).toBeUndefined();
		expect(again.get(A)).toEqual([notes]);
		expect(files().some((one) => one.endsWith(".part"))).toBe(false);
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
		const again = new EditorHotExit(dir);
		expect(again.get(A)).toEqual([untitled]);
		expect(again.get(B)).toEqual([]);
		expect(again.refused).toMatch(/not as long as its header says/u);
		expect(again.refused).toMatch(/not the file of the buffer it names/u);
		expect(again.refused).not.toMatch(/ne\\ntwo|scratch/u);
		expect(files().filter((f) => f.includes(".unreadable-"))).toHaveLength(3);
		// What was moved aside stays, whatever is discarded or dropped.
		again.discard(A, 2);
		again.drop(B);
		expect(files().filter((f) => f.includes(".unreadable-"))).toHaveLength(3);
		expect(files().filter((f) => f.endsWith(".backup"))).toEqual([]);
	});

	it("moves the first format's file into backups once, then deletes it", () => {
		mkdirSync(root());
		const name = createHash("sha256").update(A, "utf8").digest("hex");
		const old = join(root(), `${name.slice(0, 32)}.json`);
		writeFileSync(
			old,
			`${JSON.stringify({ version: 1, key: A, buffers: [firstFormat(notes), firstFormat(untitled)] })}\n`,
		);
		// The first format was written when the Editor read UTF-8 alone.
		const read = [{ ...notes, encoding: "utf-8" }, untitled];
		const kept = new EditorHotExit(dir);
		expect(kept.refused).toBeUndefined();
		expect(kept.get(A)).toEqual(read);
		expect(existsSync(old)).toBe(false);
		expect(files()).toHaveLength(2);
		expect(new EditorHotExit(dir).get(A)).toEqual(read);
	});

	it("keeps the first format's file when its backups cannot be written", () => {
		mkdirSync(root());
		const name = createHash("sha256").update(A, "utf8").digest("hex");
		const old = join(root(), `${name.slice(0, 32)}.json`);
		writeFileSync(
			old,
			`${JSON.stringify({ version: 1, key: A, buffers: [firstFormat(notes)] })}\n`,
		);
		// Where its backups go is taken by a file.
		writeFileSync(join(root(), name.slice(0, 32)), "");
		const kept = new EditorHotExit(dir);
		expect(kept.refused).toMatch(/バックアップとして書き出せませんでした/u);
		expect(existsSync(old)).toBe(true);
	});

	it("moves a first-format file that is not its own aside", () => {
		mkdirSync(root());
		writeFileSync(join(root(), "0123.json"), "{ not json");
		const kept = new EditorHotExit(dir);
		expect(kept.refused).toMatch(/を読めませんでした \(it is not JSON\)/u);
		expect(files().some((f) => f.includes(".unreadable-"))).toBe(true);
	});

	it("checks what the page sends, naming a bad record by its place, never its text", () => {
		expect(hotExitBackup(sent(notes))).toEqual(sent(notes));
		expect(() => hotExitBackup({ ...sent(notes), chunks: [1] })).toThrow(
			/^the Editor's unsaved buffer is not one$/u,
		);
		expect(() =>
			hotExitBackup({ ...sent(notes), path: "relative", secret: "s3cret" }),
		).toThrow(/^the Editor's unsaved buffer 1 is not one$/u);
		expect(hotExitBuffers([notes, untitled])).toEqual([notes, untitled]);
		expect(() => hotExitBuffers("no")).toThrow(/not a list/u);
		expect(() =>
			hotExitBuffers([notes, { ...untitled, text: 3, secret: "s3cret" }]),
		).toThrow(/^the Editor's unsaved buffer 2 is not one$/u);
		expect(() => hotExitBuffers([{ ...untitled, path: "/work/a/x" }])).toThrow(
			/buffer 1/u,
		);
		expect(() =>
			hotExitBuffers([{ ...notes, cursor: { lineNumber: 0, column: 1 } }]),
		).toThrow(/buffer 1/u);
	});
});
