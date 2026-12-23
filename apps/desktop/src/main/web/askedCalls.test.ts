import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CALL_HELD_MS, CALL_KEPT_MS } from "../../ipc/webWire.js";
import { AskedCalls, type CallReply } from "./askedCalls.js";

const done = (body: string): CallReply => ({ status: 200, body });
const state = (of: string) => done(JSON.stringify({ state: of }));

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("the calls a phone asked for", () => {
	it("run once, however often they are asked, and answer the same", async () => {
		const asked = new AskedCalls();
		const work = vi.fn(() => Promise.resolve(done("1")));
		expect(await asked.answer("me", "a", work)).toEqual(done("1"));
		expect(await asked.answer("me", "a", work)).toEqual(done("1"));
		expect(await asked.answer("me", "a")).toEqual(done("1"));
		expect(work).toHaveBeenCalledTimes(1);
	});

	it("are each sign-in's own", async () => {
		const asked = new AskedCalls();
		await asked.answer("me", "a", () => Promise.resolve(done("1")));
		expect(await asked.answer("another", "a")).toEqual(state("never-arrived"));
	});

	it("say they are being worked on rather than nothing, and hand over the answer when there is one", async () => {
		const asked = new AskedCalls();
		let finish: (reply: CallReply) => void = () => undefined;
		const first = asked.answer(
			"me",
			"a",
			() => new Promise((resolve) => (finish = resolve)),
		);
		await vi.advanceTimersByTimeAsync(CALL_HELD_MS);
		expect(await first).toEqual(state("working"));
		const second = asked.answer("me", "a");
		finish(done("late"));
		expect(await second).toEqual(done("late"));
	});

	it("keep a refusal as they keep an answer", async () => {
		const asked = new AskedCalls();
		const refused = { status: 403, body: '{"error":"no"}' };
		await asked.answer("me", "a", () => Promise.resolve(refused));
		expect(await asked.answer("me", "a")).toEqual(refused);
	});

	it("do not keep a large answer once it was handed over, and say so", async () => {
		const asked = new AskedCalls();
		const large = done("x".repeat(600 * 1024));
		const work = vi.fn(() => Promise.resolve(large));
		expect(await asked.answer("me", "a", work)).toEqual(large);
		expect(await asked.answer("me", "a", work)).toEqual(state("forgotten"));
		expect(work).toHaveBeenCalledTimes(1);
	});

	it("keep the newest answers when there are more than may be kept", async () => {
		const asked = new AskedCalls();
		const some = done("x".repeat(500 * 1024));
		for (let id = 0; id < 10; id += 1)
			await asked.answer("me", String(id), () => Promise.resolve(some));
		expect(await asked.answer("me", "0")).toEqual(state("forgotten"));
		expect(await asked.answer("me", "9")).toEqual(some);
	});

	it("are known for as long as a page may ask, and then let go", async () => {
		const asked = new AskedCalls();
		await asked.answer("me", "a", () => Promise.resolve(done("1")));
		await vi.advanceTimersByTimeAsync(CALL_KEPT_MS);
		expect(await asked.answer("me", "a")).toEqual(done("1"));
		await vi.advanceTimersByTimeAsync(2 * 60_000);
		expect(await asked.answer("me", "a")).toEqual(state("never-arrived"));
	});
});
