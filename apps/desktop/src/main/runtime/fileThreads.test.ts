/**
 * A read of this machine's files (`fileThreads.ts`): its limit, and what a
 * disk that does not answer may take of Node's file threads.
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileThreads, HERE_AT_ONCE, LASTS_AFTER_MS } from "./fileThreads.js";
import { LocalRuntime } from "./local.js";
import {
	ANY_VERSION,
	FILE_LOOK_TIMEOUT_MS,
	readHere,
	saveHere,
	transferTimeoutMs,
	type FileSaved,
} from "./wholeFile.js";

vi.mock("./wholeFile.js", async (original) => {
	const real = await original<typeof import("./wholeFile.js")>();
	return {
		...real,
		readHere: vi.fn(real.readHere),
		saveHere: vi.fn(real.saveHere),
	};
});

/** A call to a disk, answered when the test says so. */
function call<T>() {
	let answer!: (value: T) => void;
	let fail!: (error: Error) => void;
	const answered = new Promise<T>((resolve, reject) => {
		answer = resolve;
		fail = reject;
	});
	return { answered, answer, fail };
}

const never = () => new Promise<never>(() => undefined);
const noCommand = () => Promise.reject(new Error("no command was due"));

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("a read here", () => {
	it("that has not answered at its limit fails, is told so, and what it says later is dropped", async () => {
		const threads = new FileThreads();
		const disk = call<string>();
		let letGo: AbortSignal | undefined;
		const read = threads.run(
			5_000,
			(underWay) => {
				letGo = underWay.letGo;
				return disk.answered;
			},
			noCommand,
		);
		const failed = expect(read).rejects.toMatchObject({ code: "timed_out" });
		await vi.advanceTimersByTimeAsync(4_999);
		expect(letGo?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await failed;
		expect(letGo?.aborted).toBe(true);
		// Late, and with an error: nobody hears it, and it is nobody's crash.
		disk.fail(new Error("the drive went away"));
		await vi.advanceTimersByTimeAsync(0);
	});

	it("has longer once it says how much is to come", async () => {
		const disk = call<string>();
		const read = new FileThreads().run(
			5_000,
			(underWay) => {
				underWay.allow(20_000);
				return disk.answered;
			},
			noCommand,
		);
		await vi.advanceTimersByTimeAsync(19_999);
		disk.answer("all of it");
		expect(await read).toBe("all of it");
	});
});

describe("the threads reads have", () => {
	/** `HERE_AT_ONCE` reads of a disk that does not answer. */
	const stuck = (threads: FileThreads) =>
		Array.from({ length: HERE_AT_ONCE }, () => {
			const disk = call<string>();
			const read = threads.run(5_000, () => disk.answered, noCommand);
			read.catch(() => undefined);
			return { disk, read };
		});

	it("are never more than its share: a further read waits, and has the first that is free", async () => {
		const threads = new FileThreads();
		const [first] = stuck(threads);
		const here = vi.fn(() => Promise.resolve("here"));
		const further = threads.run(5_000, here, noCommand);
		await vi.advanceTimersByTimeAsync(LASTS_AFTER_MS / 2);
		expect(here).not.toHaveBeenCalled();
		first!.disk.answer("read");
		expect(await further).toBe("here");
	});

	it("are kept by reads that were let go, so that trying again takes a command and no thread", async () => {
		const threads = new FileThreads();
		const [first] = stuck(threads);
		const here = vi.fn(never);
		// One that waited goes by command once every thread is seen to be kept.
		const waited = threads.run(5_000, here, () => Promise.resolve("command"));
		await vi.advanceTimersByTimeAsync(LASTS_AFTER_MS);
		expect(await waited).toBe("command");
		// The waits are over; the threads are not free.
		await vi.advanceTimersByTimeAsync(5_000);
		for (let again = 0; again < 5; again += 1)
			expect(
				await threads.run(5_000, here, () => Promise.resolve("command")),
			).toBe("command");
		expect(here).not.toHaveBeenCalled();
		// The disk answers one: its thread is free, and reads are done here again.
		first!.disk.answer("late");
		await vi.advanceTimersByTimeAsync(0);
		expect(
			await threads.run(5_000, () => Promise.resolve("here"), noCommand),
		).toBe("here");
	});
});

describe("a file of this machine", () => {
	it("whose disk does not answer is ETIMEDOUT after the limit every machine has, and other files are read all the same", async () => {
		const dir = await mkdtemp(join(tmpdir(), "devhub-file-threads-"));
		try {
			const good = join(dir, "good.txt");
			await writeFile(good, "text\n");
			const runtime = new LocalRuntime();
			for (let i = 0; i < HERE_AT_ONCE; i += 1)
				vi.mocked(readHere).mockImplementationOnce(never);
			const dead = Array.from({ length: HERE_AT_ONCE }, () =>
				expect(
					runtime.readFile("/dead/f", { atMost: 100 }),
				).rejects.toMatchObject({ path: "/dead/f", code: "ETIMEDOUT" }),
			);
			await vi.advanceTimersByTimeAsync(FILE_LOOK_TIMEOUT_MS);
			await Promise.all(dead);
			vi.useRealTimers();
			expect(await runtime.readFile(good, { atMost: 100 })).toEqual({
				kind: "bytes",
				bytes: Buffer.from("text\n"),
			});
			expect((await runtime.readdir(dir)).map((entry) => entry.name)).toEqual([
				"good.txt",
			]);
			await expect(runtime.readdir(join(dir, "none"))).rejects.toMatchObject({
				code: "ENOENT",
			});
		} finally {
			vi.useRealTimers();
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe("a file of this machine saved", () => {
	const TEXT = Buffer.from("text\n");
	const LIMIT = transferTimeoutMs(TEXT.byteLength);

	it("to a disk that does not answer is unanswered at its limit, and trying again begins nothing until that save has ended", async () => {
		const disk = call<FileSaved>();
		const written: FileSaved = {
			kind: "written",
			version: "v",
			created: false,
		};
		vi.mocked(saveHere).mockClear();
		vi.mocked(saveHere)
			.mockImplementationOnce(() => disk.answered)
			.mockResolvedValueOnce(written);
		const runtime = new LocalRuntime();
		const save = () => runtime.saveFile("/dead/f", TEXT, ANY_VERSION);
		for (let attempt = 0; attempt < 3; attempt += 1) {
			const saved = save();
			await vi.advanceTimersByTimeAsync(LIMIT);
			expect(await saved).toEqual({
				kind: "unanswered",
				reason: "ディスクが時間内に応答しませんでした。",
			});
		}
		expect(saveHere).toHaveBeenCalledTimes(1);
		const last = save();
		await vi.advanceTimersByTimeAsync(0);
		expect(saveHere).toHaveBeenCalledTimes(1);
		disk.answer(written);
		await vi.advanceTimersByTimeAsync(0);
		expect(await last).toEqual(written);
		expect(saveHere).toHaveBeenCalledTimes(2);
	});

	it("while the threads are kept is saved all the same", async () => {
		const dir = await mkdtemp(join(tmpdir(), "devhub-file-threads-"));
		try {
			const good = join(dir, "good.txt");
			const runtime = new LocalRuntime();
			for (let i = 0; i < HERE_AT_ONCE; i += 1) {
				vi.mocked(readHere).mockImplementationOnce(never);
				runtime.readFile("/dead/f", { atMost: 1 }).catch(() => undefined);
			}
			await vi.advanceTimersByTimeAsync(LASTS_AFTER_MS);
			vi.useRealTimers();
			expect(await runtime.saveFile(good, TEXT, null)).toMatchObject({
				kind: "written",
				created: true,
			});
			expect(await readFile(good, "utf8")).toBe("text\n");
		} finally {
			vi.useRealTimers();
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("let go before it has begun to write leaves the file as it was", async () => {
		const dir = await mkdtemp(join(tmpdir(), "devhub-file-threads-"));
		try {
			const path = join(dir, "f.txt");
			await writeFile(path, "before\n");
			const letGo = AbortSignal.abort();
			await expect(
				saveHere(path, TEXT, ANY_VERSION, undefined, {
					allow: () => undefined,
					letGo,
				}),
			).rejects.toThrow();
			expect(await readFile(path, "utf8")).toBe("before\n");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
