import { hushed } from "../../model/console.testKit.js";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	FIRST_PAUSE_MS,
	followFolder,
	Following,
	goneFailure,
	INTERRUPTED_MS,
	LAST_PAUSE_MS,
	lookAtFollowed,
	SAID_AFTER,
	type FolderWatch,
} from "./followedFolder.js";
import { makeTempDir } from "../../model/temp.testKit.js";

describe("what is followed", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		hushed("error");
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	/** Its watch begins, or fails with `answer.failure`. */
	function made(elsewhere = false) {
		const answer: { failure: unknown } = { failure: undefined };
		const begun: number[] = [];
		const told: unknown[] = [];
		let anew = 0;
		let closed = 0;
		const held: FolderWatch = {
			close: () => {
				closed += 1;
			},
		};
		const following = new Following({
			what: "/srv/one",
			begin: () => {
				begun.push(Date.now());
				return answer.failure === undefined
					? Promise.resolve(held)
					: Promise.reject(answer.failure);
			},
			anew: () => {
				anew += 1;
			},
			trouble: (failure) => told.push(failure),
			saidElsewhere: () => elsewhere,
		});
		following.began(held);
		return {
			following,
			answer,
			begun,
			told,
			anew: () => anew,
			closed: () => closed,
		};
	}

	it("begins again by itself, everything read when it ended and when it is back", async () => {
		const one = made();
		one.following.lost(new Error("EIO"));
		expect(one.closed()).toBe(1);
		expect(one.anew()).toBe(1);
		await vi.advanceTimersByTimeAsync(FIRST_PAUSE_MS);
		expect(one.begun).toHaveLength(1);
		expect(one.anew()).toBe(2);
		expect(one.told).toEqual([]);
		one.following.close();
		expect(one.closed()).toBe(2);
	});

	it("tries ever less often, says it once, and that it is back", async () => {
		const one = made();
		const failure = new Error("ENOSPC: System limit reached");
		one.answer.failure = failure;
		one.following.lost(failure);
		await vi.advanceTimersByTimeAsync(20 * LAST_PAUSE_MS);
		const pauses = one.begun.slice(1).map((at, i) => at - one.begun[i]!);
		expect(pauses.slice(0, 3)).toEqual([500, 1_000, 2_000]);
		expect(pauses.at(-1)).toBe(LAST_PAUSE_MS);
		expect(one.told).toEqual([failure]);
		// Read anew at each try: what is shown is one pause old at most.
		expect(one.anew()).toBe(one.begun.length + 1);
		one.answer.failure = undefined;
		await vi.advanceTimersByTimeAsync(LAST_PAUSE_MS);
		expect(one.told).toEqual([failure, undefined]);
		one.following.close();
	});

	it("does not say a folder that is gone, nor what is said elsewhere", async () => {
		const gone = made();
		gone.answer.failure = goneFailure("/srv/one", "does not exist");
		gone.following.lost(gone.answer.failure);
		const away = made(true);
		away.answer.failure = new Error("Connection closed");
		away.following.lost(away.answer.failure);
		await vi.advanceTimersByTimeAsync(5 * LAST_PAUSE_MS);
		expect(gone.begun.length).toBeGreaterThan(SAID_AFTER);
		expect([...gone.told, ...away.told]).toEqual([]);
		expect(away.anew()).toBe(1);
		// The machine is back: at once, not when the pause is over.
		away.answer.failure = undefined;
		away.following.again();
		await vi.advanceTimersByTimeAsync(0);
		expect(away.anew()).toBe(2);
		gone.following.close();
		away.following.close();
	});

	it("tries once more when it is asked to while a try is under way", async () => {
		const one = made(true);
		one.answer.failure = new Error("Connection closed");
		one.following.lost(one.answer.failure);
		vi.advanceTimersByTime(FIRST_PAUSE_MS);
		expect(one.begun).toHaveLength(1);
		one.answer.failure = undefined;
		one.following.again();
		await vi.advanceTimersByTimeAsync(0);
		expect(one.begun).toHaveLength(2);
		expect(one.anew()).toBe(2);
		one.following.close();
	});

	it("is over once it is closed, what was said of it too", async () => {
		const one = made();
		one.answer.failure = new Error("EIO");
		one.following.lost(one.answer.failure);
		await vi.advanceTimersByTimeAsync(LAST_PAUSE_MS);
		one.following.close();
		expect(one.told).toEqual([one.answer.failure, undefined]);
		const tries = one.begun.length;
		await vi.advanceTimersByTimeAsync(5 * LAST_PAUSE_MS);
		expect(one.begun).toHaveLength(tries);
	});
});

describe("a followed folder", () => {
	let root: string;
	let held: FolderWatch | undefined;
	beforeEach(() => {
		root = makeTempDir("devhub-followed-");
	});
	afterEach(() => {
		held?.close();
		held = undefined;
	});

	function follow(folder: string) {
		const names: (string | null)[] = [];
		const seen = { names, anew: 0, told: [] as unknown[] };
		held = followFolder({
			folder,
			changed: (name) => names.push(name),
			anew: () => {
				seen.anew += 1;
			},
			trouble: (failure) => seen.told.push(failure),
		});
		return seen;
	}
	const until = (what: () => boolean) =>
		vi.waitUntil(what, { timeout: 5_000, interval: 20 });

	it("is read anew on a Mac where it changed while another began or ended, which hides that from it", async () => {
		const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
		const other = join(root, "other");
		mkdirSync(other);
		writeFileSync(join(root, "old"), "");
		for (const [value, change, times] of [
			["linux", () => writeFileSync(join(root, "old"), "1"), 0],
			["darwin", () => undefined, 0],
			["darwin", () => writeFileSync(join(root, "old"), "2"), 1],
			["darwin", () => rmSync(join(root, "old")), 1],
		] as const) {
			Object.defineProperty(process, "platform", { ...platform, value });
			try {
				const seen = follow(root);
				const one = held;
				await new Promise((resolve) => setTimeout(resolve, 20));
				change();
				follow(other);
				held?.close();
				held = one;
				await new Promise((resolve) => {
					setTimeout(resolve, INTERRUPTED_MS + 300);
				});
				expect(seen.anew).toBe(times);
				one?.close();
			} finally {
				Object.defineProperty(process, "platform", platform);
			}
		}
	}, 15_000);

	it("is not read anew once nobody follows it, though a look at it was under way", async () => {
		const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
		Object.defineProperty(process, "platform", {
			...platform,
			value: "darwin",
		});
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const seen = follow(root);
			writeFileSync(join(root, "new"), "");
			vi.advanceTimersByTime(INTERRUPTED_MS);
			held?.close();
			vi.useRealTimers();
			await new Promise((resolve) => setTimeout(resolve, 200));
			expect(seen.anew).toBe(0);
		} finally {
			vi.useRealTimers();
			Object.defineProperty(process, "platform", platform);
		}
	});

	it("is followed again when it is removed and made again", async () => {
		const folder = join(root, "d");
		mkdirSync(folder);
		const seen = follow(folder);
		rmSync(folder, { recursive: true });
		mkdirSync(folder);
		// Where the platform says nothing of it, the next look finds it.
		await lookAtFollowed();
		await until(() => seen.anew >= 2);
		writeFileSync(join(folder, "after"), "");
		await until(() => seen.names.includes("after"));
		expect(seen.told).toEqual([]);
	});

	it("is followed again when a folder above it is replaced", async () => {
		const folder = join(root, "p", "d");
		mkdirSync(folder, { recursive: true });
		const seen = follow(folder);
		renameSync(join(root, "p"), join(root, "old"));
		mkdirSync(folder, { recursive: true });
		await lookAtFollowed();
		await until(() => seen.anew >= 2);
		writeFileSync(join(folder, "after"), "");
		await until(() => seen.names.includes("after"));
	});

	it("is followed once it is there", async () => {
		const folder = join(root, "later");
		const seen = follow(folder);
		expect(seen.anew).toBe(0);
		mkdirSync(folder);
		await until(() => seen.anew >= 1);
		writeFileSync(join(folder, "after"), "");
		await until(() => seen.names.includes("after"));
	});
});
