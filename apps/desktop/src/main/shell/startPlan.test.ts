import { afterEach, describe, expect, it, vi } from "vitest";
import { Refusal } from "../../model/refusal.js";
import { StartupRefusal } from "../diagnostics/mainErrors.js";
import { EVERYTHING, startGate } from "../startGate.js";
import { resetLifecycleForTests } from "./lifecycle.js";
import { failedAt, StartPlan } from "./startPlan.js";

afterEach(() => {
	resetLifecycleForTests();
	startGate.open([EVERYTHING]);
});

describe("the start's steps", () => {
	it("run in order, each on what those before it made, and open what waited", async () => {
		const ran: string[] = [];
		const asked = { kind: "effect", effect: "persist_state" } as const;
		const plan = StartPlan.begin
			.step({ name: "one", run: () => ({ first: 1 }) })
			.step({
				name: "two",
				run: async ({ first }) => {
					expect(startGate.hold(asked, () => ran.push("waited"))).toBe(true);
					return { second: first + 1 };
				},
				opens: ({ second }) => (second === 2 ? [asked] : []),
			})
			.step({
				name: "three",
				run: ({ first, second }) => {
					ran.push(`three on ${String(first)} and ${String(second)}`);
				},
				opens: () => [EVERYTHING],
			});
		expect(plan.names).toEqual(["one", "two", "three"]);
		expect(await plan.carryOut()).toEqual({ first: 1, second: 2 });
		expect(ran).toEqual(["waited", "three on 1 and 2"]);
	});

	it("end at the one that fails, said by its name", async () => {
		const after = vi.fn();
		const failed = StartPlan.begin
			.step({
				name: "設定の読み込み",
				run: () => {
					throw new Error("EACCES");
				},
			})
			.step({ name: "after", run: after })
			.carryOut();
		await expect(failed).rejects.toThrow(
			"起動の「設定の読み込み」で失敗しました。EACCES",
		);
		expect(after).not.toHaveBeenCalled();
	});
});

describe("what a start failed with", () => {
	it("keeps where it happened, and a refusal its own words", () => {
		const cause = new Error("EACCES");
		expect((failedAt("a", cause) as Error).stack).toContain(cause.stack);
		const refused = failedAt("a", new Refusal("in English", "日本語"));
		expect(refused).toMatchObject({
			shown: "起動の「a」で失敗しました。日本語",
		});
		const whole = new StartupRefusal("title", "its file and why");
		expect(failedAt("a", whole)).toBe(whole);
	});
});
