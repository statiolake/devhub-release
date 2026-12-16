import { describe, expect, it, vi } from "vitest";
import {
	isOwnSession,
	orphanedOwnSessions,
	startOwnSession,
	type OwnSessionPorts,
} from "./ownSessions.js";

function ports(fail?: "create" | "mark" | "setup"): OwnSessionPorts & {
	readonly close: ReturnType<typeof vi.fn>;
} {
	const boom = (step: string) => () =>
		fail === step ? Promise.reject(new Error(step)) : Promise.resolve();
	return {
		create: () =>
			fail === "create"
				? Promise.reject(new Error("create"))
				: Promise.resolve("a1"),
		mark: boom("mark"),
		setup: boom("setup"),
		close: vi.fn(),
	};
}

describe("DevHub's own sessions (#311)", () => {
	it("starts one marked and set up, and leaves it open for its call", async () => {
		const one = ports();
		await expect(startOwnSession(one)).resolves.toBe("a1");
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

	it("finds every row a restart brought back marked as DevHub's own, and no other", () => {
		const rows: readonly {
			readonly id: string;
			readonly meta?: Readonly<Record<string, string>>;
		}[] = [
			{ id: "q", meta: { purpose: "quick_text" } },
			{ id: "s", meta: { purpose: "screener" } },
			{ id: "g", meta: { purpose: "gate_checker", parent: "o" } },
			{ id: "d", meta: { purpose: "delivery" } },
			{ id: "m", meta: { parent: "o", role: "reviewer" } },
			{ id: "x", meta: { purpose: "something else" } },
			{ id: "n" },
		];
		expect(orphanedOwnSessions(rows).map((one) => one.id)).toEqual([
			"q",
			"s",
			"g",
			"d",
		]);
		expect(isOwnSession(undefined)).toBe(false);
	});
});
