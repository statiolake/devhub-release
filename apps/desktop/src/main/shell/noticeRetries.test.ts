import { describe, expect, it, vi } from "vitest";
import { NoticeRetries } from "./noticeRetries.js";

const SLOT = "app\u0000workspace_unavailable";

/** The token of the latest publication into `SLOT`, as its notice carries. */
let token = "";

/** A refusal main drew into `SLOT` while the request ran. */
class Drawn extends Error {}

function failingInto(retries: NoticeRetries, outcomes: (string | Error)[]) {
	const request = vi.fn(async () => {
		const next = outcomes.shift();
		if (next instanceof Drawn) token = retries.published(SLOT);
		if (next instanceof Error) throw next;
		return next ?? "opened";
	});
	return request;
}

const identityOf = (error: unknown) =>
	error instanceof Drawn ? SLOT : undefined;

describe("Try Again on a notice a request failed into", () => {
	it("asks the same request again", async () => {
		const retries = new NoticeRetries(vi.fn());
		const request = failingInto(retries, [new Drawn("no answer"), "opened"]);
		await expect(retries.attempt(request, identityOf)).rejects.toThrow(
			"no answer",
		);
		expect(retries.retry(SLOT, token)).toBe("started");
		await vi.waitFor(() => {
			expect(request).toHaveBeenCalledTimes(2);
		});
		// Pressed once, asked once: the button is spent until the next failure.
		await vi.waitFor(() => {
			expect(retries.retry(SLOT, token)).toBe("none");
		});
		expect(request).toHaveBeenCalledTimes(2);
	});

	it("offers it again when the retry fails too, and draws nothing twice", async () => {
		const failedAgain = vi.fn();
		const retries = new NoticeRetries(failedAgain);
		const request = failingInto(retries, [
			new Drawn("first"),
			new Drawn("second"),
		]);
		await retries.attempt(request, identityOf).catch(() => undefined);
		retries.retry(SLOT, token);
		await vi.waitFor(() => {
			expect(failedAgain).toHaveBeenCalledTimes(1);
		});
		expect(retries.retry(SLOT, token)).toBe("started");
	});

	it("hands a retry's undrawn failure on to be drawn", async () => {
		const failedAgain = vi.fn();
		const retries = new NoticeRetries(failedAgain);
		const undrawn = new Error("the IPC went away");
		const request = failingInto(retries, [new Drawn("first"), undrawn]);
		await retries.attempt(request, identityOf).catch(() => undefined);
		retries.retry(SLOT, token);
		await vi.waitFor(() => {
			expect(failedAgain).toHaveBeenCalledWith(undrawn);
		});
	});

	it("is the projection's when a later failure took the slot", async () => {
		const retries = new NoticeRetries(vi.fn());
		const request = failingInto(retries, [new Drawn("open failed")]);
		await retries.attempt(request, identityOf).catch(() => undefined);
		// Something else failed into the same notice: its Try Again is no
		// longer the open's.
		token = retries.published(SLOT);
		expect(retries.retry(SLOT, token)).toBe("none");
		expect(request).toHaveBeenCalledTimes(1);
	});

	it("is not hung on a notice the failure was not drawn into", async () => {
		const retries = new NoticeRetries(vi.fn());
		token = retries.published(SLOT);
		// Refused, and said as the same code, but drawn somewhere else (an
		// Agent's pane): nothing was published while it ran.
		const request = vi.fn(() => Promise.reject(new Drawn("elsewhere")));
		await retries.attempt(request, identityOf).catch(() => undefined);
		expect(retries.retry(SLOT, token)).toBe("none");
	});

	it("does nothing on a second press while the retry is being asked", async () => {
		const retries = new NoticeRetries(vi.fn());
		let answer: (value: string) => void = () => undefined;
		const outcomes: (string | Error)[] = [new Drawn("first")];
		const request = vi.fn(async () => {
			const next = outcomes.shift();
			if (next instanceof Drawn) {
				token = retries.published(SLOT);
				throw next;
			}
			return new Promise<string>((resolve) => {
				answer = resolve;
			});
		});
		await retries.attempt(request, identityOf).catch(() => undefined);
		expect(retries.retry(SLOT, token)).toBe("started");
		// Not the projection's either: the press is nothing at all.
		expect(retries.retry(SLOT, token)).toBe("running");
		expect(request).toHaveBeenCalledTimes(2);
		answer("opened");
		await vi.waitFor(() => {
			expect(retries.retry(SLOT, token)).toBe("none");
		});
		expect(request).toHaveBeenCalledTimes(2);
	});

	it("runs each publication's own retry, and never another's of the same identity", async () => {
		const retries = new NoticeRetries(vi.fn());
		const first = failingInto(retries, [new Drawn("first")]);
		await retries.attempt(first, identityOf).catch(() => undefined);
		const older = token;
		const second = failingInto(retries, [new Drawn("second")]);
		await retries.attempt(second, identityOf).catch(() => undefined);
		expect(retries.retry(SLOT, token)).toBe("started");
		await vi.waitFor(() => {
			expect(second).toHaveBeenCalledTimes(2);
		});
		expect(first).toHaveBeenCalledTimes(1);
		expect(retries.retry(SLOT, older)).toBe("started");
		await vi.waitFor(() => {
			expect(first).toHaveBeenCalledTimes(2);
		});
		expect(second).toHaveBeenCalledTimes(2);
	});

	it("does not let a retry that fails again take a later publication's retry", async () => {
		const retries = new NoticeRetries(vi.fn());
		let fail: () => void = () => undefined;
		let calls = 0;
		const first = vi.fn(async () => {
			calls += 1;
			if (calls === 1) {
				token = retries.published(SLOT);
				throw new Drawn("first");
			}
			// The retry: it fails again, but only once the other open has
			// failed into the slot meanwhile.
			await new Promise<void>((resolve) => {
				fail = resolve;
			});
			token = retries.published(SLOT);
			throw new Drawn("first, again");
		});
		await retries.attempt(first, identityOf).catch(() => undefined);
		expect(retries.retry(SLOT, token)).toBe("started");
		const second = failingInto(retries, [new Drawn("second")]);
		await retries.attempt(second, identityOf).catch(() => undefined);
		const secondToken = token;
		fail();
		await vi.waitFor(() => {
			expect(token).not.toBe(secondToken);
		});
		await Promise.resolve();
		// The second open's notice still asks the second open again.
		expect(retries.retry(SLOT, secondToken)).toBe("started");
		await vi.waitFor(() => {
			expect(second).toHaveBeenCalledTimes(2);
		});
	});

	it("asks both requests a publication met again", async () => {
		const retries = new NoticeRetries(vi.fn());
		let publish: () => void = () => undefined;
		const met = new Promise<void>((resolve) => {
			publish = resolve;
		});
		const one = vi.fn(async () => {
			await met;
			throw new Drawn("one");
		});
		const two = vi.fn(async () => {
			await met;
			throw new Drawn("two");
		});
		const both = Promise.all([
			retries.attempt(one, identityOf).catch(() => undefined),
			retries.attempt(two, identityOf).catch(() => undefined),
		]);
		token = retries.published(SLOT);
		publish();
		await both;
		expect(retries.retry(SLOT, token)).toBe("started");
		await vi.waitFor(() => {
			expect(one).toHaveBeenCalledTimes(2);
			expect(two).toHaveBeenCalledTimes(2);
		});
	});

	it("asks a publication's requests again one after the other, and holds its button till the last", async () => {
		const retries = new NoticeRetries(vi.fn());
		let publish: () => void = () => undefined;
		const met = new Promise<void>((resolve) => {
			publish = resolve;
		});
		const release: Record<string, () => void> = {};
		const held = (name: string) => {
			let calls = 0;
			return vi.fn(async () => {
				calls += 1;
				if (calls === 1) {
					await met;
					throw new Drawn(name);
				}
				await new Promise<void>((resolve) => {
					release[name] = resolve;
				});
				return "opened";
			});
		};
		const one = held("one");
		const two = held("two");
		const both = Promise.all([
			retries.attempt(one, identityOf).catch(() => undefined),
			retries.attempt(two, identityOf).catch(() => undefined),
		]);
		token = retries.published(SLOT);
		publish();
		await both;
		expect(retries.retry(SLOT, token)).toBe("started");
		await vi.waitFor(() => {
			expect(one).toHaveBeenCalledTimes(2);
		});
		// Not side by side: the second waits for the first to settle.
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(two).toHaveBeenCalledTimes(1);
		release.one?.();
		await vi.waitFor(() => {
			expect(two).toHaveBeenCalledTimes(2);
		});
		// One of the two has settled; the other still runs, and holds it.
		expect(retries.retry(SLOT, token)).toBe("running");
		release.two?.();
		await vi.waitFor(() => {
			expect(retries.retry(SLOT, token)).toBe("none");
		});
	});

	it("runs another notice's retry of the same code while one is being asked", async () => {
		const retries = new NoticeRetries(vi.fn());
		let answer: (value: string) => void = () => undefined;
		const outcomes: (string | Error)[] = [new Drawn("first"), "hang"];
		const first = vi.fn(async () => {
			const next = outcomes.shift();
			if (next instanceof Drawn) {
				token = retries.published(SLOT);
				throw next;
			}
			return new Promise<string>((resolve) => {
				answer = resolve;
			});
		});
		await retries.attempt(first, identityOf).catch(() => undefined);
		const firstToken = token;
		expect(retries.retry(SLOT, firstToken)).toBe("started");
		// Another open fails into the same notice slot meanwhile.
		const second = failingInto(retries, [new Drawn("second")]);
		await retries.attempt(second, identityOf).catch(() => undefined);
		expect(retries.retry(SLOT, firstToken)).toBe("running");
		expect(retries.retry(SLOT, token)).toBe("started");
		await vi.waitFor(() => {
			expect(second).toHaveBeenCalledTimes(2);
		});
		answer("opened");
	});

	it("leaves a notice with no request behind it to the projection", () => {
		const retries = new NoticeRetries(vi.fn());
		expect(retries.retry("app\u0000persistence_degraded", "1")).toBe("none");
	});

	it("asks the rest of a publication's requests when one's failure cannot be said", async () => {
		let throwOnce = true;
		const failedAgain = vi.fn(() => {
			if (throwOnce) {
				throwOnce = false;
				throw new Error("the window is gone");
			}
		});
		const retries = new NoticeRetries(failedAgain);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		let publish: () => void = () => undefined;
		const met = new Promise<void>((resolve) => {
			publish = resolve;
		});
		const once = (name: string, then: string | Error) => {
			let calls = 0;
			return vi.fn(async () => {
				calls += 1;
				if (calls === 1) {
					await met;
					throw new Drawn(name);
				}
				if (then instanceof Error) throw then;
				return then;
			});
		};
		const one = once("one", new Error("the IPC went away"));
		const two = once("two", "opened");
		const both = Promise.all([
			retries.attempt(one, identityOf).catch(() => undefined),
			retries.attempt(two, identityOf).catch(() => undefined),
		]);
		token = retries.published(SLOT);
		publish();
		await both;
		expect(retries.retry(SLOT, token)).toBe("started");
		await vi.waitFor(() => {
			expect(two).toHaveBeenCalledTimes(2);
		});
		// Settled: the button is not held for good.
		await vi.waitFor(() => {
			expect(retries.retry(SLOT, token)).toBe("none");
		});
		expect(warn).toHaveBeenCalled();
		warn.mockRestore();
	});

	it("offers a group that fails again together, round after round", async () => {
		const retries = new NoticeRetries(vi.fn());
		let publish: () => void = () => undefined;
		const met = new Promise<void>((resolve) => {
			publish = resolve;
		});
		const failing = (name: string) => {
			let calls = 0;
			return vi.fn(async () => {
				calls += 1;
				if (calls === 1) await met;
				else token = retries.published(SLOT);
				throw new Drawn(`${name} ${String(calls)}`);
			});
		};
		const one = failing("one");
		const two = failing("two");
		const both = Promise.all([
			retries.attempt(one, identityOf).catch(() => undefined),
			retries.attempt(two, identityOf).catch(() => undefined),
		]);
		token = retries.published(SLOT);
		publish();
		await both;
		for (const round of [2, 3]) {
			const pressed = token;
			expect(retries.retry(SLOT, pressed)).toBe("started");
			await vi.waitFor(() => {
				expect(two).toHaveBeenCalledTimes(round);
			});
			await vi.waitFor(() => {
				expect(retries.retry(SLOT, pressed)).toBe("none");
			});
			expect(one).toHaveBeenCalledTimes(round);
			// Each failed into a notice of its own; the latest asks both.
			expect(token).not.toBe(pressed);
		}
		expect(retries.retry(SLOT, token)).toBe("started");
		await vi.waitFor(() => {
			expect(one).toHaveBeenCalledTimes(4);
			expect(two).toHaveBeenCalledTimes(4);
		});
	});

	it("holds the notice a group's request failed into till the group settles", async () => {
		const retries = new NoticeRetries(vi.fn());
		let publish: () => void = () => undefined;
		const met = new Promise<void>((resolve) => {
			publish = resolve;
		});
		let release: () => void = () => undefined;
		let oneCalls = 0;
		let twoCalls = 0;
		const one = vi.fn(async () => {
			oneCalls += 1;
			if (oneCalls > 1) token = retries.published(SLOT);
			else await met;
			throw new Drawn("one");
		});
		const two = vi.fn(async () => {
			twoCalls += 1;
			if (twoCalls > 1)
				await new Promise<void>((resolve) => {
					release = resolve;
				});
			else {
				await met;
				throw new Drawn("two");
			}
			throw new Error("not drawn");
		});
		const both = Promise.all([
			retries.attempt(one, identityOf).catch(() => undefined),
			retries.attempt(two, identityOf).catch(() => undefined),
		]);
		token = retries.published(SLOT);
		publish();
		await both;
		const first = token;
		expect(retries.retry(SLOT, first)).toBe("started");
		await vi.waitFor(() => {
			expect(two).toHaveBeenCalledTimes(2);
		});
		// One has failed into a new notice; two is still being asked.
		expect(token).not.toBe(first);
		expect(retries.retry(SLOT, token)).toBe("running");
		release();
		await vi.waitFor(() => {
			expect(retries.retry(SLOT, first)).toBe("none");
		});
		expect(retries.retry(SLOT, token)).toBe("started");
		await vi.waitFor(() => {
			expect(one).toHaveBeenCalledTimes(3);
		});
		expect(two).toHaveBeenCalledTimes(2);
	});

	it("offers a group's request that failed again under a later notice of its slot", async () => {
		const retries = new NoticeRetries(vi.fn());
		let publish: () => void = () => undefined;
		const met = new Promise<void>((resolve) => {
			publish = resolve;
		});
		let release: () => void = () => undefined;
		let oneCalls = 0;
		let twoCalls = 0;
		const one = vi.fn(async () => {
			oneCalls += 1;
			if (oneCalls > 1) token = retries.published(SLOT);
			else await met;
			throw new Drawn("one");
		});
		const two = vi.fn(async () => {
			twoCalls += 1;
			if (twoCalls === 1) {
				await met;
				throw new Drawn("two");
			}
			await new Promise<void>((resolve) => {
				release = resolve;
			});
			return "opened";
		});
		const both = Promise.all([
			retries.attempt(one, identityOf).catch(() => undefined),
			retries.attempt(two, identityOf).catch(() => undefined),
		]);
		token = retries.published(SLOT);
		publish();
		await both;
		const first = token;
		expect(retries.retry(SLOT, first)).toBe("started");
		await vi.waitFor(() => {
			expect(two).toHaveBeenCalledTimes(2);
		});
		// While two is asked, another open fails into the slot: its notice
		// is the one the slot shows now.
		const other = failingInto(retries, [new Drawn("other")]);
		await retries.attempt(other, identityOf).catch(() => undefined);
		const latest = token;
		release();
		await vi.waitFor(() => {
			expect(retries.retry(SLOT, first)).toBe("none");
		});
		// Pressed once the group has settled, the slot's notice asks the
		// other open and one, which failed again into an earlier notice.
		expect(retries.retry(SLOT, latest)).toBe("started");
		await vi.waitFor(() => {
			expect(other).toHaveBeenCalledTimes(2);
			expect(one).toHaveBeenCalledTimes(3);
		});
	});

	it("holds a notice two groups hold till both have settled, and runs no third beside them", async () => {
		const retries = new NoticeRetries(vi.fn());
		const gates: Record<string, () => void> = {};
		const gate = (name: string) =>
			new Promise<void>((resolve) => {
				gates[name] = resolve;
			});
		// a: fails into its notice; asked again, it is held, then fails again.
		let aCalls = 0;
		const a = vi.fn(async () => {
			aCalls += 1;
			if (aCalls === 2) await gate("a");
			if (aCalls <= 2) {
				if (aCalls === 1) token = retries.published(SLOT);
				throw new Drawn("a");
			}
			return "opened";
		});
		// b fails into its own notice; asked again, it fails into a new one.
		let bCalls = 0;
		const b = vi.fn(async () => {
			bCalls += 1;
			if (bCalls <= 2) {
				token = retries.published(SLOT);
				throw new Drawn("b");
			}
			return "opened";
		});
		// c met b's notice; asked again after b, it is held.
		let met: () => void = () => undefined;
		const meeting = new Promise<void>((resolve) => {
			met = resolve;
		});
		let cCalls = 0;
		const c = vi.fn(async () => {
			cCalls += 1;
			if (cCalls === 1) {
				await meeting;
				throw new Drawn("c");
			}
			await gate("c");
			return "opened";
		});
		await retries.attempt(a, identityOf).catch(() => undefined);
		const tokenA = token;
		// c starts before b's failure is published, so it meets b's notice.
		const bAndC = Promise.all([
			retries.attempt(c, identityOf).catch(() => undefined),
			retries.attempt(b, identityOf).catch(() => undefined),
		]);
		met();
		await bAndC;
		const tokenB = token;
		// One: a, held. Two: b, which fails into a new notice at once, then
		// c, held.
		expect(retries.retry(SLOT, tokenA)).toBe("started");
		await vi.waitFor(() => {
			expect(aCalls).toBe(2);
		});
		expect(retries.retry(SLOT, tokenB)).toBe("started");
		await vi.waitFor(() => {
			expect(cCalls).toBe(2);
		});
		const shared = token;
		expect(shared).not.toBe(tokenB);
		// a fails again into the newest notice too, and its group settles:
		// a is offered there, but the other group still holds it.
		gates.a?.();
		await vi.waitFor(() => {
			expect(retries.retry(SLOT, tokenA)).toBe("none");
		});
		expect(retries.retry(SLOT, shared)).toBe("running");
		expect(aCalls).toBe(2);
		gates.c?.();
		await vi.waitFor(() => {
			expect(retries.retry(SLOT, tokenB)).toBe("none");
		});
		// Both settled: the newest notice asks a and b again.
		expect(retries.retry(SLOT, shared)).toBe("started");
		await vi.waitFor(() => {
			expect(aCalls).toBe(3);
			expect(bCalls).toBe(3);
		});
	});
});
