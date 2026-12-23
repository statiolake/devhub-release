import { describe, expect, it } from "vitest";
import { FailureOnce } from "./failureOnce.js";

describe("a machine's failure, in the log", () => {
	it("is said once per reason, and again after it recovered", () => {
		const once = new FailureOnce();
		expect(once.failed("ssh:a", "unreachable")).toBe(true);
		expect(once.failed("ssh:a", "unreachable")).toBe(false);
		expect(once.failed("ssh:b", "unreachable")).toBe(true);
		expect(once.failed("ssh:a", "timeout")).toBe(true);
		once.succeeded("ssh:a");
		expect(once.failed("ssh:a", "timeout")).toBe(true);
	});
});
