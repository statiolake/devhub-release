import { describe, expect, it } from "vitest";
import { parseTellArguments } from "./command.js";
import { usageJson, usageText } from "./usage.js";

/** Local wall-clock times, so the expectations hold in any time zone. */
const at = (day: number, hours: number, minutes = 0) =>
	new Date(2026, 10, day, hours, minutes).getTime();

const now = at(5, 14, 5);

describe("devhub --tell usage", () => {
	it("parses, with --json before or after the verb", () => {
		expect(parseTellArguments(["usage"])).toEqual({
			kind: "tell",
			command: { verb: "usage" },
			json: false,
		});
		expect(parseTellArguments(["usage", "--json"])).toMatchObject({
			command: { verb: "usage" },
			json: true,
		});
		expect(parseTellArguments(["--json", "usage"])).toMatchObject({
			json: true,
		});
		expect(parseTellArguments(["usage", "claude"]).kind).toBe("invalid");
	});

	it("says one line per CLI: windows, resets, when read, and why not since", () => {
		const text = usageText(
			{
				clis: [
					{
						cli: "claude",
						read: { at: at(5, 14, 2), by: "agent" },
						problem: { at: at(5, 14, 4), text: "429 from the endpoint" },
						windows: [
							{
								window: "5-hour",
								durationMinutes: 300,
								usedPercent: 16.4,
								resetsAt: at(5, 19, 20),
							},
							{
								window: "7-day",
								durationMinutes: 10080,
								usedPercent: 39,
								resetsAt: at(8, 10, 0),
							},
						],
					},
					{
						cli: "codex",
						note: "no_plan_limits",
						read: { at: at(5, 14, 1), by: "reader" },
					},
				],
			},
			now,
		);
		expect(text.split("\n")).toEqual([
			"claude: 5-hour 16% resets 19:20, 7-day 39% resets 11-08 10:00 · read 14:02 by an Agent (3m ago) · last attempt: 429 from the endpoint",
			"codex: no plan limits · read 14:01 (4m ago)",
		]);
	});

	it("says a window that has reset, a command not on this machine, and nothing read", () => {
		expect(
			usageText(
				{
					clis: [
						{
							cli: "claude",
							read: { at: at(5, 12, 5), by: "reader" },
							windows: [
								{
									window: "5-hour",
									durationMinutes: 300,
									usedPercent: 85,
									resetsAt: at(5, 14, 0),
								},
							],
						},
						{ cli: "codex", note: "cli_not_found" },
					],
				},
				now,
			).split("\n"),
		).toEqual([
			"claude: 5-hour reset 14:00 (was 85%) · read 12:05 (2h ago)",
			"codex: not read: its command is not on this machine",
		]);
		expect(usageText({ clis: [{ cli: "codex" }] }, now)).toBe(
			"codex: not known yet · never read",
		);
	});

	it("answers a stable JSON schema, with nulls for what is not known", () => {
		const json = usageJson(
			{
				clis: [
					{
						cli: "claude",
						read: { at: now - 120_000, by: "reader" },
						windows: [
							{
								window: "5-hour",
								durationMinutes: 300,
								usedPercent: 82,
								resetsAt: at(5, 19, 20),
								seenAt: now - 30_000,
							},
							{ window: "7-day" },
						],
					},
					{
						cli: "codex",
						problem: { at: now - 1000, text: "failed" },
					},
				],
			},
			now,
		);
		expect(json).toEqual({
			schema: 1,
			at: new Date(now).toISOString(),
			claudeApiKey: null,
			clis: [
				{
					cli: "claude",
					plan: "limits",
					windows: [
						{
							window: "5-hour",
							durationMinutes: 300,
							usedPercent: 82,
							resetsAt: new Date(at(5, 19, 20)).toISOString(),
							reset: false,
							seenAt: new Date(now - 30_000).toISOString(),
							ageSeconds: 30,
						},
						{
							window: "7-day",
							durationMinutes: null,
							usedPercent: null,
							resetsAt: null,
							reset: false,
							seenAt: null,
							ageSeconds: null,
						},
					],
					lastReadAt: new Date(now - 120_000).toISOString(),
					lastReadBy: "reader",
					ageSeconds: 30,
					problem: null,
					note: null,
					extraUsage: null,
				},
				{
					cli: "codex",
					plan: null,
					windows: [],
					lastReadAt: null,
					lastReadBy: null,
					ageSeconds: null,
					problem: { at: new Date(now - 1000).toISOString(), text: "failed" },
					note: null,
					extraUsage: null,
				},
			],
		});
	});
});

describe("devhub --tell usage: Claude's extra usage", () => {
	const report = (extraUsage: object) => ({
		clis: [
			{
				cli: "claude" as const,
				read: { at: now, by: "reader" as const },
				extraUsage: { readAt: now, ...extraUsage } as {
					enabled: boolean;
					readAt: number;
				},
			},
		],
	});

	it("says used / limit (left), and the JSON in cents", () => {
		const extra = {
			enabled: true,
			monthlyLimit: 10_000,
			used: 2_714,
			currency: "USD",
		};
		expect(usageText(report(extra), now)).toContain(
			"extra usage $27.14 / $100.00 ($72.86 left)",
		);
		expect(usageJson(report(extra), now).clis[0]!.extraUsage).toEqual({
			enabled: true,
			monthlyLimit: 10_000,
			used: 2_714,
			remaining: 7_286,
			currency: "USD",
			readAt: new Date(now).toISOString(),
		});
	});

	it("says no limit, and off", () => {
		expect(usageText(report({ enabled: true, used: 1_240 }), now)).toContain(
			"extra usage $12.40 this month (no limit)",
		);
		expect(usageText(report({ enabled: false, used: 0 }), now)).toContain(
			"extra usage off or used up ($0.00 used this month)",
		);
	});
});

describe("the Claude API key", () => {
	const now = Date.parse("2026-11-05T14:05:00Z");
	it("says whether it is registered, never the key", () => {
		expect(
			usageText({ claudeApiKey: { kind: "missing" }, clis: [] }, now),
		).toContain("claude API key: not registered");
		expect(
			usageText({ claudeApiKey: { kind: "registered" }, clis: [] }, now),
		).toBe("claude API key: registered");
		expect(
			usageJson({ claudeApiKey: { kind: "registered" }, clis: [] }, now)
				.claudeApiKey,
		).toEqual({ registered: true });
		expect(
			usageJson({ claudeApiKey: { kind: "missing" }, clis: [] }, now)
				.claudeApiKey,
		).toEqual({ registered: false });
	});
	it("says why it cannot be told, never that it is not registered", () => {
		const report = {
			claudeApiKey: { kind: "unread" as const, why: "it is locked" },
			clis: [],
		};
		const text = usageText(report, now);
		expect(text).toContain("claude API key: cannot be read: it is locked");
		expect(text).not.toContain("not registered");
		expect(usageJson(report, now).claudeApiKey).toEqual({
			unread: "it is locked",
		});
	});
});
