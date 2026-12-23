import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DevhubStart, START_LIMIT_MS } from "./devhubStart.js";
import { startedWith } from "./devhubStart.testKit.js";

/** Somebody who waits: what they were told, and their leaving. */
function waiter() {
	const leaves = new AbortController();
	const held = vi.fn<() => void>();
	return { gone: leaves.signal, held, leave: () => leaves.abort() };
}

describe("DevHub's start, waited for", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("hands everyone who waited what it made, in the order they asked", async () => {
		const start = new DevhubStart<string>();
		const served: string[] = [];
		const first = waiter();
		const asked = ["first", "second"].map((name) =>
			start.ended(first).then((made) => {
				served.push(`${name}: ${made}`);
			}),
		);
		expect(first.held).toHaveBeenCalledTimes(2);
		expect(start.over).toBe(false);
		start.done("handlers");
		await Promise.all(asked);
		expect(served).toEqual(["first: handlers", "second: handlers"]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("says nothing of waiting once it is over", async () => {
		const late = waiter();
		expect(await startedWith("handlers").ended(late)).toBe("handlers");
		expect(late.held).not.toHaveBeenCalled();
	});

	it("refuses with why it failed, whoever waited and whoever asks after", async () => {
		const start = new DevhubStart<string>();
		const waited = start.ended(waiter());
		start.failed(new Error("state.json は使えません"));
		await expect(waited).rejects.toThrow(
			/起動できなかったため、何もしていません。[^]*state\.json は使えません/u,
		);
		await expect(start.ended(waiter())).rejects.toThrow(
			"state.json は使えません",
		);
	});

	it("refuses whoever waited, and whoever asks after, when DevHub is quit meanwhile", async () => {
		const start = new DevhubStart<string>();
		const waited = start.ended(waiter());
		start.quit();
		const said =
			/起動の途中で終了しました。頼まれたことは何もしていません。DevHub を起動してから/u;
		await expect(waited).rejects.toThrow(said);
		await expect(start.ended(waiter())).rejects.toThrow(said);
		// What the start fails with as it is cut short is not why.
		start.failed(new Error("cut short"));
		await expect(start.ended(waiter())).rejects.toThrow(said);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("stays done when something fails after it, or DevHub is quit", async () => {
		const start = startedWith("handlers");
		start.failed(new Error("later"));
		start.quit();
		expect(await start.ended(waiter())).toBe("handlers");
		expect(() => start.done("again")).toThrow("twice");
	});

	it("is not waited for without end", async () => {
		const start = new DevhubStart<string>();
		const waited = start.ended(waiter());
		const refused = expect(waited).rejects.toThrow("60 秒たっても");
		await vi.advanceTimersByTimeAsync(START_LIMIT_MS);
		await refused;
	});

	it("does nothing for one who left, before or while it is asked", async () => {
		const start = new DevhubStart<string>();
		const one = waiter();
		const waited = start.ended(one);
		one.leave();
		await expect(waited).rejects.toThrow("取りやめられた");
		await expect(start.ended(one)).rejects.toThrow("取りやめられた");
		expect(vi.getTimerCount()).toBe(0);
		start.done("handlers");
	});
});
