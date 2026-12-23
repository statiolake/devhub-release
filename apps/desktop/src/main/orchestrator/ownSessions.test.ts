import { type AgentId } from "../../model/ids.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { describe, expect, it, type Mock, vi } from "vitest";
import { isOwnSession } from "../../model/ownSessions.js";
import {
	ownSessionsToClose,
	startOwnSession,
	type OwnSessionPorts,
} from "./ownSessions.js";

function ports(fail?: "create" | "setup" | "launch"): OwnSessionPorts & {
	readonly close: Mock;
	readonly hold: Mock;
} {
	return {
		create: () =>
			fail === "create"
				? Promise.reject(new Error("create"))
				: Promise.resolve({
						id: anAgentId("a1"),
						started:
							fail === "launch"
								? Promise.reject(new Error("launch"))
								: Promise.resolve(),
					}),
		hold: vi.fn(),
		setup: () =>
			fail === "setup" ? Promise.reject(new Error("setup")) : Promise.resolve(),
		close: vi.fn(),
	};
}

describe("DevHub's own sessions", () => {
	it("starts one, held and set up, and leaves it open for its call", async () => {
		const one = ports();
		await expect(startOwnSession(one)).resolves.toBe("a1");
		expect(one.hold).toHaveBeenCalledExactlyOnceWith("a1");
		expect(one.close).not.toHaveBeenCalled();
	});

	it("closes one whose setup or launch fails, and rejects with that failure", async () => {
		for (const step of ["setup", "launch"] as const) {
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

	it("closes every row marked as DevHub's own that no call holds, and no other", () => {
		const idle = { kind: "idle" } as const;
		const rows: readonly {
			readonly id: AgentId;
			readonly meta?: Readonly<Record<string, string>>;
			readonly close: { readonly kind: "idle" | "running" | "failed" };
		}[] = [
			{ id: anAgentId("q"), meta: { purpose: "quick_text" }, close: idle },
			{ id: anAgentId("s"), meta: { purpose: "screener" }, close: idle },
			{
				id: anAgentId("g"),
				meta: { purpose: "gate_checker", parent: "o" },
				close: idle,
			},
			{ id: anAgentId("d"), meta: { purpose: "delivery" }, close: idle },
			{
				id: anAgentId("f"),
				meta: { purpose: "quick_text" },
				close: { kind: "failed" },
			},
			{
				id: anAgentId("t"),
				meta: { purpose: "quick_text" },
				close: { kind: "running" },
			},
			{
				id: anAgentId("m"),
				meta: { parent: "o", role: "reviewer" },
				close: idle,
			},
			{ id: anAgentId("x"), meta: { purpose: "something else" }, close: idle },
			{ id: anAgentId("n"), close: idle },
		];
		// At startup nothing is held: every one but the one being closed.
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
			ownSessionsToClose(rows, new Set(["q", "g", "d"].map(anAgentId))).map(
				(one) => one.id,
			),
		).toEqual(["s", "f"]);
		expect(isOwnSession(undefined)).toBe(false);
	});
});
