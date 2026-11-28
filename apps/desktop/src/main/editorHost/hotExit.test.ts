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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditorHotExitBufferWire } from "../../ipc/contract.js";
import {
	EditorHotExit,
	HOT_EXIT_DIRECTORY,
	hotExitBuffers,
} from "./hotExit.js";
import { sessionKey } from "./session.js";

describe("hot exit: the Editor's unsaved buffers", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "devhub-editor-hot-exit-"));
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
		rmSync(dir, { recursive: true, force: true });
	});

	const A = sessionKey("local", "/work/a");
	const B = sessionKey("ssh:host", "/work/a");
	const files = () =>
		existsSync(join(dir, HOT_EXIT_DIRECTORY))
			? readdirSync(join(dir, HOT_EXIT_DIRECTORY))
			: [];
	const notes: EditorHotExitBufferWire = {
		number: 1,
		kind: "file",
		path: "/work/a/notes.txt",
		text: "ne\ntwo\n",
		base: "abc",
		bom: false,
		cursor: { lineNumber: 2, column: 3 },
	};
	const untitled: EditorHotExitBufferWire = {
		number: 2,
		kind: "untitled",
		text: "scratch",
		base: null,
		bom: false,
		cursor: { lineNumber: 1, column: 7 },
	};

	it("keeps each Workspace's buffers across a restart, written once things settle", () => {
		const kept = new EditorHotExit(dir, 100);
		kept.set(A, [notes]);
		kept.set(A, [notes, untitled]);
		kept.set(B, [untitled]);
		// A reloaded page is given the newest at once.
		expect(kept.get(A)).toEqual([notes, untitled]);
		expect(files()).toEqual([]);
		vi.advanceTimersByTime(100);
		expect(files()).toHaveLength(2);
		const again = new EditorHotExit(dir);
		expect(again.refused).toBeUndefined();
		expect(again.get(A)).toEqual([notes, untitled]);
		expect(again.get(B)).toEqual([untitled]);
		expect(again.get(sessionKey("local", "/work/b"))).toEqual([]);
	});

	it("writes only for its owner to read", () => {
		const kept = new EditorHotExit(dir, 100);
		kept.set(A, [notes]);
		kept.flush();
		const [name] = files();
		expect(statSync(join(dir, HOT_EXIT_DIRECTORY, name)).mode & 0o777).toBe(
			0o600,
		);
		expect(files().some((one) => one.endsWith(".part"))).toBe(false);
	});

	it("leaves nothing behind once every buffer is written", () => {
		const kept = new EditorHotExit(dir, 100);
		kept.set(A, [notes]);
		kept.flush();
		expect(files()).toHaveLength(1);
		kept.set(A, []);
		expect(kept.get(A)).toEqual([]);
		vi.advanceTimersByTime(100);
		expect(files()).toEqual([]);
		expect(new EditorHotExit(dir).get(A)).toEqual([]);
	});

	it("writes what is pending at once on flush", () => {
		const kept = new EditorHotExit(dir, 10_000);
		kept.set(A, [notes]);
		kept.flush();
		expect(new EditorHotExit(dir).get(A)).toEqual([notes]);
	});

	it("drops a Workspace closed with its changes discarded, pending write and all", () => {
		const kept = new EditorHotExit(dir, 100);
		kept.set(A, [notes]);
		kept.set(B, [untitled]);
		kept.flush();
		kept.set(A, [notes, untitled]);
		kept.drop(A);
		vi.advanceTimersByTime(100);
		expect(kept.get(A)).toEqual([]);
		const again = new EditorHotExit(dir);
		expect(again.get(A)).toEqual([]);
		expect(again.get(B)).toEqual([untitled]);
	});

	it("moves a file that is not its own aside, saying so without its text", () => {
		mkdirSync(join(dir, HOT_EXIT_DIRECTORY));
		writeFileSync(join(dir, HOT_EXIT_DIRECTORY, "0123.json"), "{ not json");
		const kept = new EditorHotExit(dir);
		expect(kept.refused).toMatch(/could not be read \(it is not JSON\)/u);
		expect(files().some((name) => name.includes(".unreadable-"))).toBe(true);
	});

	it("refuses a file named for another Workspace than the one it holds", () => {
		const kept = new EditorHotExit(dir, 100);
		kept.set(A, [notes]);
		kept.flush();
		const [name] = files();
		const path = join(dir, HOT_EXIT_DIRECTORY, name);
		const stored = JSON.parse(readFileSync(path, "utf8")) as { key: string };
		writeFileSync(path, JSON.stringify({ ...stored, key: B }));
		const again = new EditorHotExit(dir);
		expect(again.get(A)).toEqual([]);
		expect(again.get(B)).toEqual([]);
		expect(again.refused).toMatch(/not the file of the Workspace/u);
	});

	it("checks what the page sends, naming a bad record by its place, never its text", () => {
		expect(hotExitBuffers([notes, untitled])).toEqual([notes, untitled]);
		expect(() => hotExitBuffers("no")).toThrow(/not a list/u);
		expect(() =>
			hotExitBuffers([notes, { ...untitled, text: 3, secret: "s3cret" }]),
		).toThrow(/^the Editor's unsaved buffer 2 is not one$/u);
		expect(() => hotExitBuffers([{ ...notes, path: "relative" }])).toThrow(
			/buffer 1/u,
		);
		expect(() => hotExitBuffers([{ ...untitled, path: "/work/a/x" }])).toThrow(
			/buffer 1/u,
		);
		expect(() =>
			hotExitBuffers([{ ...notes, cursor: { lineNumber: 0, column: 1 } }]),
		).toThrow(/buffer 1/u);
	});
});
