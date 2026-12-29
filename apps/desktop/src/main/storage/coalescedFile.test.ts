import { loopTurn } from "../../model/waiting.testKit.js";
import {
	mkdirSync,
	readFileSync,
	readdirSync,
	rmdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { CoalescedFile } from "./coalescedFile.js";
import {
	flushUnwrittenFiles,
	onUnwrittenFiles,
	REWRITE_MS,
} from "./unwrittenFiles.js";

/** Memory, the file that follows it, and how many times it was written out. */
function following(delayMs?: number) {
	const folder = makeTempDir("devhub-coalesced-");
	const path = join(folder, "made", "kept.json");
	const memory = { value: 0, asked: 0 };
	const file = new CoalescedFile(
		path,
		() => {
			memory.asked += 1;
			return JSON.stringify(memory.value);
		},
		delayMs,
	);
	const set = (value: number) => {
		memory.value = value;
		file.changed();
	};
	const read = (): unknown => JSON.parse(readFileSync(path, "utf8"));
	return { folder, path, memory, file, set, read };
}

afterEach(() => {
	vi.useRealTimers();
	flushUnwrittenFiles(() => undefined);
	onUnwrittenFiles(() => undefined);
});

describe("a file written without holding main's thread", () => {
	it("follows memory, privately, with nothing left beside it", async () => {
		const { path, file, set, read } = following();
		set(1);
		// Not on this turn: nothing waited for the disk.
		expect(() => read()).toThrow(/ENOENT/u);
		await file.written();
		expect(read()).toBe(1);
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(statSync(join(path, "..")).mode & 0o777).toBe(0o700);
		expect(readdirSync(join(path, ".."))).toEqual(["kept.json"]);
	});

	it("has a change told at once before it returns, and one that cannot be written fails nobody", () => {
		vi.useFakeTimers();
		const { folder, path, memory, file, read } = following(1_000);
		const said: ReadonlySet<string>[] = [];
		onUnwrittenFiles((files) => said.push(new Set(files.keys())));
		memory.value = 1;
		file.changedAtOnce();
		expect(read()).toBe(1);
		expect(said).toEqual([]);
		// The folder it is in is a file: nothing can be written there.
		rmSync(join(folder, "made"), { recursive: true });
		writeFileSync(join(folder, "made"), "");
		memory.value = 2;
		file.changedAtOnce();
		expect(said).toEqual([new Set([path])]);
		rmSync(join(folder, "made"));
		memory.value = 3;
		file.changedAtOnce();
		expect(read()).toBe(3);
		expect(said.at(-1)).toEqual(new Set());
	});

	it("writes a burst of changes at most twice, the last of them last", async () => {
		const { memory, file, set, read } = following();
		for (let value = 1; value <= 50; value += 1) set(value);
		await file.written();
		expect(read()).toBe(50);
		expect(memory.asked).toBeLessThanOrEqual(2);
		// Nothing changed since: nothing is written.
		const { asked } = memory;
		await file.written();
		expect(memory.asked).toBe(asked);
	});

	it("waits for the changes that follow the first, for as long as it was given", async () => {
		vi.useFakeTimers();
		const { memory, file, set, read } = following(100);
		set(1);
		await vi.advanceTimersByTimeAsync(60);
		set(2);
		expect(memory.asked).toBe(0);
		// From the first change, not the last: a change that never stops
		// coming does not keep the file waiting for ever.
		await vi.advanceTimersByTimeAsync(40);
		expect(memory.asked).toBe(1);
		await file.written();
		expect(read()).toBe(2);
	});

	it("is written at once by whoever waits for it, its delay or not", async () => {
		const { file, set, read } = following(60_000);
		set(1);
		await file.written();
		expect(read()).toBe(1);
	});
});

describe("what is still waiting when DevHub ends", () => {
	it("is on disk before the process goes, a write under way or not", async () => {
		const waiting = following(60_000);
		waiting.set(1);
		const writing = following();
		writing.set(1);
		writing.set(2);
		flushUnwrittenFiles();
		expect(waiting.read()).toBe(1);
		expect(writing.read()).toBe(2);
		// The write that was under way is of the older text: it never lands.
		await writing.file.written();
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(writing.read()).toBe(2);
		expect(readdirSync(join(writing.path, ".."))).toEqual(["kept.json"]);
	});

	it("never has an older text over it, wherever the write under way had got to", async () => {
		for (let round = 0; round < 40; round += 1) {
			const { file, set, read, path } = following();
			set(1);
			// Let it get a little further each round.
			for (let turn = 0; turn < round % 8; turn += 1) await loopTurn();
			set(2);
			file.flush();
			expect(read()).toBe(2);
			await file.written();
			await new Promise((resolve) => setTimeout(resolve, 2));
			expect(read()).toBe(2);
			expect(readdirSync(join(path, ".."))).toEqual(["kept.json"]);
		}
	});

	it("says the one that could not be written, and writes the others", () => {
		const refused = following(60_000);
		writeFileSync(join(refused.folder, "made"), "a file, not a folder");
		const kept = following(60_000);
		refused.set(1);
		kept.set(1);
		const failed: string[] = [];
		flushUnwrittenFiles((path) => failed.push(path));
		expect(failed).toEqual([refused.path]);
		expect(kept.read()).toBe(1);
	});
});

describe("a write that fails", () => {
	it("rejects for whoever waits, stands until the file is written, and is tried again", async () => {
		const said: (readonly string[])[] = [];
		onUnwrittenFiles((files) => said.push([...files.keys()]));
		const { folder, path, file, set, read } = following();
		writeFileSync(join(folder, "made"), "a file, not a folder");
		set(1);
		await expect(file.written()).rejects.toThrow();
		set(2);
		await expect(file.written()).rejects.toThrow();
		// Said once for one reason, however often it is tried.
		expect(said).toEqual([[path]]);
		rmSync(join(folder, "made"));
		mkdirSync(join(folder, "made"));
		set(3);
		await file.written();
		expect(said).toEqual([[path], []]);
		expect(read()).toBe(3);
	});

	it("is said once for one reason, whatever each write was staged as", async () => {
		const said: string[] = [];
		onUnwrittenFiles((files) =>
			said.push(...[...files.values()].map(({ reason }) => reason)),
		);
		const { path, file, set } = following();
		// A folder where the file goes: the write fails as it is renamed.
		mkdirSync(path, { recursive: true });
		for (const value of [1, 2, 3]) {
			set(value);
			await expect(file.written()).rejects.toThrow();
		}
		expect(said).toHaveLength(1);
		expect(said[0]).toContain(path);
		expect(said[0]).not.toContain(".tmp");
	});

	it("is tried again with nothing changed", async () => {
		vi.useFakeTimers();
		const { path, file, set, read } = following();
		mkdirSync(path, { recursive: true });
		set(1);
		await expect(file.written()).rejects.toThrow();
		rmdirSync(path);
		await vi.advanceTimersByTimeAsync(REWRITE_MS);
		await vi.waitFor(() => {
			expect(read()).toBe(1);
		});
	});

	it("is told to a listener that came after it", async () => {
		onUnwrittenFiles(() => undefined);
		const { folder, path, file, set } = following();
		writeFileSync(join(folder, "made"), "a file, not a folder");
		set(1);
		await expect(file.written()).rejects.toThrow();
		const said: string[] = [];
		onUnwrittenFiles((files) => said.push(...files.keys()));
		expect(said).toEqual([path]);
	});
});
