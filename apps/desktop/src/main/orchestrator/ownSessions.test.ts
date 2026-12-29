import { type AgentId } from "../../model/ids.js";
import { fakeOf } from "../../model/fake.testKit.js";
import type { IntentOutcome } from "../../model/intents.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { describe, expect, it, type Mock, vi } from "vitest";
import { isOwnSession } from "../../model/ownSessions.js";
import {
	ownSessionsToClose,
	startOwnSession,
	type OwnSessionPorts,
} from "./ownSessions.js";

function ports(fail?: "create" | "name" | "launch"): OwnSessionPorts & {
	readonly ownSessions: { readonly close: Mock; readonly hold: Mock };
	readonly queueInjection: Mock<OwnSessionPorts["queueInjection"]>;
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
								: Promise.resolve(fakeOf<IntentOutcome>("IntentOutcome", {})),
					}),
		ownSessions: { hold: vi.fn(), close: vi.fn() },
		dispatch: () =>
			fail === "name" ? Promise.reject(new Error("name")) : Promise.resolve(),
		queueInjection: vi.fn<OwnSessionPorts["queueInjection"]>(),
	};
}

const BEGINS = {
	name: "a check",
	first: (id: AgentId) => ({
		text: `you are ${id}`,
		origin: "command" as const,
	}),
};

describe("DevHub's own sessions", () => {
	it("starts one, held and set up, and leaves it open for its call", async () => {
		const one = ports();
		await expect(startOwnSession(one, BEGINS)).resolves.toBe("a1");
		expect(one.ownSessions.hold).toHaveBeenCalledExactlyOnceWith("a1");
		expect(one.queueInjection).toHaveBeenCalledExactlyOnceWith({
			agentId: "a1",
			text: "you are a1",
			origin: "command",
		});
		expect(one.ownSessions.close).not.toHaveBeenCalled();
	});

	it("closes one whose setup or launch fails, and rejects with that failure", async () => {
		for (const step of ["name", "launch"] as const) {
			const one = ports(step);
			await expect(startOwnSession(one, BEGINS)).rejects.toThrow(step);
			expect(one.ownSessions.close).toHaveBeenCalledExactlyOnceWith("a1");
		}
	});

	it("has nothing to close when its row was never made", async () => {
		const one = ports("create");
		await expect(startOwnSession(one, BEGINS)).rejects.toThrow("create");
		expect(one.ownSessions.close).not.toHaveBeenCalled();
	});

	it("closes every row marked as DevHub's own that no call holds, and no other", () => {
		const idle = { kind: "idle" } as const;
		const rows: Parameters<typeof ownSessionsToClose>[0] = [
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
			{ id: anAgentId("n"), meta: {}, close: idle },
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
