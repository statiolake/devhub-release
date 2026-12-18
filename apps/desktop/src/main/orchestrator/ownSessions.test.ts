import { describe, expect, it, vi } from "vitest";
import {
	isOwnSession,
	ownSessionsToClose,
	startOwnSession,
	type OwnSessionPorts,
} from "./ownSessions.js";

function ports(fail?: "create" | "mark" | "setup"): OwnSessionPorts & {
	readonly close: ReturnType<typeof vi.fn>;
	readonly hold: ReturnType<typeof vi.fn>;
} {
	const boom = (step: string) => () =>
		fail === step ? Promise.reject(new Error(step)) : Promise.resolve();
	return {
		create: () =>
			fail === "create"
				? Promise.reject(new Error("create"))
				: Promise.resolve("a1"),
		hold: vi.fn(),
		mark: boom("mark"),
		setup: boom("setup"),
		close: vi.fn(),
	};
}

describe("DevHub's own sessions (#311)", () => {
	it("starts one marked and set up, and leaves it open for its call", async () => {
		const one = ports();
		await expect(startOwnSession(one)).resolves.toBe("a1");
		expect(one.hold).toHaveBeenCalledExactlyOnceWith("a1");
		expect(one.close).not.toHaveBeenCalled();
	});

	it("closes one whose mark or setup fails, and rejects with that failure", async () => {
		for (const step of ["mark", "setup"] as const) {
			const one = ports(step);
			await expect(startOwnSession(one)).rejects.toThrow(step);
			expect(one.close).toHaveBeenCalledExactlyOnceWith("a1");
		}
	});

	it("has nothing to close when its row was never made", async () => {
		const one = ports("create");
		await expect(startOwnSession(one)).rejects.toThrow("create");
		expect(one.close).not.toHaveBeenCalled();
	});

	it("closes every row marked as DevHub's own that no call holds, and no other (#358)", () => {
		const running = { kind: "running" };
		const rows: readonly {
			readonly id: string;
			readonly meta?: Readonly<Record<string, string>>;
			readonly controlState: { readonly kind: string };
		}[] = [
			{ id: "q", meta: { purpose: "quick_text" }, controlState: running },
			{ id: "s", meta: { purpose: "screener" }, controlState: running },
			{
				id: "g",
				meta: { purpose: "gate_checker", parent: "o" },
				controlState: running,
			},
			{ id: "d", meta: { purpose: "delivery" }, controlState: running },
			{
				id: "f",
				meta: { purpose: "quick_text" },
				controlState: { kind: "stop-failed" },
			},
			{
				id: "t",
				meta: { purpose: "quick_text" },
				controlState: { kind: "stopping" },
			},
			{
				id: "m",
				meta: { parent: "o", role: "reviewer" },
				controlState: running,
			},
			{ id: "x", meta: { purpose: "something else" }, controlState: running },
			{ id: "n", controlState: running },
		];
		// At startup nothing is held: every one but the one stopping.
		expect(ownSessionsToClose(rows, new Set()).map((one) => one.id)).toEqual([
			"q",
			"s",
			"g",
			"d",
			"f",
		]);
		// After: those whose calls run are left to them; a failed close is
		// tried again.
		expect(
			ownSessionsToClose(rows, new Set(["q", "g", "d"])).map((one) => one.id),
		).toEqual(["s", "f"]);
		expect(isOwnSession(undefined)).toBe(false);
	});
});
