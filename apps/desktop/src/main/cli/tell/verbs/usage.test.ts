/**
 * `devhub --tell usage`.
 */

import { describe, expect, it } from "vitest";
import { coordinator, setup, viaSocket } from "../service.testKit.js";

describe("devhub --tell usage", () => {
	it("answers the readout as text and JSON, and reads nothing else", async () => {
		const { ports, service, advance } = setup();
		const resetsAt = 5 * 3_600_000;
		advance(60_000);
		ports.usageReport = {
			clis: [
				{
					cli: "claude",
					read: { at: 0, by: "reader" },
					windows: [
						{
							window: "5-hour",
							durationMinutes: 300,
							usedPercent: 16,
							resetsAt,
							seenAt: 0,
						},
					],
				},
				{
					cli: "codex",
					note: "no_plan_limits",
					read: { at: 30_000, by: "reader" },
				},
			],
		};
		const answer = await viaSocket(service, ["usage", "--json"], coordinator);
		expect(ports.calls).toEqual(["usage"]);
		expect(answer.message.split("\n")).toHaveLength(2);
		expect(answer.message).toMatch(/^claude: 5-hour 16% resets /u);
		expect(answer.data).toMatchObject({
			schema: 1,
			clis: [
				{
					cli: "claude",
					plan: "limits",
					ageSeconds: 60,
					windows: [
						{
							window: "5-hour",
							durationMinutes: 300,
							usedPercent: 16,
							ageSeconds: 60,
						},
					],
				},
				{ cli: "codex", plan: "no_plan_limits", windows: [], problem: null },
			],
		});
	});
});

describe("devhub --tell usage --by", () => {
	it("asks for the range it names, and answers the table and the report", async () => {
		const { ports, service, advance } = setup();
		advance(10 * 3_600_000);
		const answer = await viaSocket(
			service,
			["usage", "--by", "model", "--since", "3h", "--cache", "weighted"],
			coordinator,
		);
		expect(ports.tokenQueries).toEqual([
			{ range: "custom", by: "model", from: 7 * 3_600_000 },
		]);
		expect(answer.message).toMatch(/est\. cost/u);
		expect(answer.data).toMatchObject({ schema: 1, cache: "weighted" });
		await viaSocket(service, ["usage", "--by", "task"], coordinator);
		expect(ports.tokenQueries[1]).toEqual({ range: "window5h", by: "task" });
		// The limits are still what `usage` alone says.
		await viaSocket(service, ["usage"], coordinator);
		expect(ports.tokenQueries).toHaveLength(2);
	});
});
