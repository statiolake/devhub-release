import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { operationDeadline } from "./operationDeadline.js";

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("an operation's deadline", () => {
	it("expires an operation nothing completes", () => {
		const expire = vi.fn();
		operationDeadline(1000, () => false, expire);
		vi.advanceTimersByTime(999);
		expect(expire).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(expire).toHaveBeenCalledOnce();
	});

	it("does not run while the operation waits on the person, and expires within a period of their answer", () => {
		let asking = true;
		const expire = vi.fn();
		operationDeadline(1000, () => asking, expire);
		// The trust question stands for far longer than the bound.
		vi.advanceTimersByTime(60_000);
		expect(expire).not.toHaveBeenCalled();
		asking = false;
		vi.advanceTimersByTime(999);
		expect(expire).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1000);
		expect(expire).toHaveBeenCalledOnce();
	});

	it("never expires one that ended", () => {
		const expire = vi.fn();
		operationDeadline(1000, () => false, expire).cancel();
		vi.advanceTimersByTime(5000);
		expect(expire).not.toHaveBeenCalled();
	});
});
