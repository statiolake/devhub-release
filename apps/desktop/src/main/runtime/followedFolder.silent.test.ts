import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { hushed } from "../../model/console.testKit.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import {
	followFolder,
	lookAtFollowed,
	LAST_PAUSE_MS,
} from "./followedFolder.js";

/** The disk's answers still to come, one for each question it was asked. */
const asked: (() => void)[] = [];
let silent = true;

vi.mock("node:fs/promises", async (original) => {
	const real = await original<typeof import("node:fs/promises")>();
	return {
		...real,
		stat: async (...of: Parameters<typeof real.stat>) => {
			await new Promise<void>((answer) => {
				asked.push(answer);
				if (!silent) answer();
			});
			return real.stat(...of);
		},
	};
});

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval"] });
	hushed("error");
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

it("a disk that does not answer is asked one question, until it does", async () => {
	const following = [1, 2, 3].map(() =>
		followFolder({
			folder: makeTempDir("silent-"),
			changed: () => undefined,
			anew: () => undefined,
			trouble: () => undefined,
		}),
	);
	const looked = lookAtFollowed();
	await vi.advanceTimersByTimeAsync(5 * LAST_PAUSE_MS);
	await looked;
	expect(asked).toHaveLength(1);

	silent = false;
	asked[0]!();
	await vi.advanceTimersByTimeAsync(0);
	await vi.waitFor(async () => {
		await vi.advanceTimersByTimeAsync(LAST_PAUSE_MS);
		expect(asked.length).toBeGreaterThan(following.length);
	});
	for (const one of following) one.close();
});
