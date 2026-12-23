/**
 * The usage-limits readout, fed by the adapters themselves: real captured
 * lines go through the Claude and Codex adapters, and the events they emit go
 * through the listener main registers on the conversation registry.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ClaudeAdapter } from "../agent/conversation/claude/adapter.js";
import { CodexAdapter } from "../agent/conversation/codex/adapter.js";
import type { ProtocolAdapter } from "../agent/conversation/protocolAdapter.js";
import type { UsageLimitsWire } from "../../ipc/usageLimits.js";
import type { ConversationEvent } from "../../model/conversation.js";
import type { AgentId } from "../../model/ids.js";
import type { AgentProfileKind } from "../../model/agentProfile.js";
import {
	UsageLimits,
	usageLimitsListener,
	usageReadingListener,
} from "./usageLimits.js";

/** The events an adapter emits for a capture, in order. */
function eventsOf(
	adapter: ProtocolAdapter,
	capture: URL,
): readonly ConversationEvent[] {
	const events: ConversationEvent[] = [];
	for (const text of readFileSync(capture, "utf8").split("\n")) {
		if (text.startsWith("> "))
			events.push(...adapter.sent(text.slice(2)).events);
		else if (text.startsWith("< "))
			events.push(...adapter.received(text.slice(2)).events);
	}
	return events;
}

const CLAUDE_CAPTURE = new URL(
	"../agent/conversation/fixtures/claude-session.capture.ndjson",
	import.meta.url,
);
const CODEX_CAPTURE = new URL(
	"../agent/conversation/codex/fixtures/codex-greeting.capture.ndjson",
	import.meta.url,
);

function readout(kinds: Record<string, AgentProfileKind>) {
	const limits = new UsageLimits();
	const published: UsageLimitsWire[] = [];
	const listen = usageLimitsListener(
		limits,
		(agentId) => kinds[agentId],
		(wire) => published.push(wire),
	);
	const feed = (agentId: string, events: readonly ConversationEvent[]) => {
		for (const event of events) listen(agentId as AgentId, 1, event);
	};
	return { limits, published, feed };
}

describe("the usage-limits readout", () => {
	it("says nothing is known for a CLI no Agent has reported for", () => {
		expect(new UsageLimits().wire()).toEqual({
			clis: [{ cli: "claude" }, { cli: "codex" }],
		});
	});

	it("takes each CLI's limit from what its GUI Agents report", () => {
		const { limits, published, feed } = readout({
			a: "claude",
			b: "codex",
		});
		feed("a", eventsOf(new ClaudeAdapter("replay"), CLAUDE_CAPTURE));
		feed(
			"b",
			eventsOf(
				new CodexAdapter({
					clientVersion: "0.1.0",
					cwd: "/home/testuser/project",
					resumeThreadId: undefined,
				}),
				CODEX_CAPTURE,
			),
		);
		const wire = limits.wire();
		const claude = wire.clis.find((one) => one.cli === "claude");
		const codex = wire.clis.find((one) => one.cli === "codex");
		// The capture's last `rate_limit_event`: 98% of the five-hour window
		// and 80% of the seven-day one, resets in epoch seconds on the wire.
		expect(claude?.windows).toEqual([
			{
				window: "5-hour",
				durationMinutes: 300,
				usedPercent: 98,
				resetsAt: 1_790_280_600_000,
			},
			{
				window: "7-day",
				durationMinutes: 10_080,
				usedPercent: 80,
				resetsAt: 1_790_517_600_000,
			},
		]);
		expect(codex?.windows).toEqual([
			{
				window: "5-hour",
				durationMinutes: 300,
				usedPercent: 0,
				resetsAt: 1_790_313_079_000,
			},
			{
				window: "7-day",
				durationMinutes: 10_080,
				usedPercent: 17,
				resetsAt: 1_790_593_906_000,
			},
		]);
		// Published when it changed, and only then.
		expect(published.at(-1)).toEqual(wire);
	});

	it("keeps the newer reading whichever Agent's arrives last", () => {
		// Journals replay at startup in no particular order across Agents, so
		// a later window, or more used of the same one, is what makes a
		// reading newer.
		const limits = new UsageLimits();
		const w = (usedPercent: number, resetsAt: number) => ({
			window: "5-hour",
			durationMinutes: 300,
			usedPercent,
			resetsAt,
		});
		// Windows of one limit are a window apart.
		const W = 5 * 60 * 60_000;
		expect(limits.observe("claude", w(40, 2 * W))).toBe(true);
		expect(limits.observe("claude", w(90, 1 * W))).toBe(false);
		expect(limits.observe("claude", w(30, 2 * W))).toBe(false);
		expect(limits.observe("claude", w(55, 2 * W))).toBe(true);
		expect(limits.observe("claude", w(5, 3 * W))).toBe(true);
		// Another window is its own reading, and does not displace this one.
		expect(
			limits.observe("claude", {
				window: "7-day",
				durationMinutes: 10_080,
				usedPercent: 1,
				resetsAt: 1,
			}),
		).toBe(true);
		expect(limits.wire().clis[0]).toEqual({
			cli: "claude",
			windows: [
				{
					window: "5-hour",
					durationMinutes: 300,
					usedPercent: 5,
					resetsAt: 3 * 5 * 60 * 60_000,
				},
				{
					window: "7-day",
					durationMinutes: 10_080,
					usedPercent: 1,
					resetsAt: 1,
				},
			],
		});
	});

	it("counts an Agent's report as a read, by an Agent, only when it moves the readout", () => {
		let clock = 1_000;
		const limits = new UsageLimits(() => clock);
		const listen = usageLimitsListener(
			limits,
			() => "claude",
			() => undefined,
		);
		const report = (usedPercent: number) =>
			listen("a" as AgentId, 1, {
				type: "usage",
				usage: {
					inputTokens: undefined,
					outputTokens: undefined,
					cachedInputTokens: undefined,
					contextTokens: undefined,
					contextWindow: undefined,
					costUsd: undefined,
					rateLimits: [
						{
							window: "5-hour",
							durationMinutes: 300,
							usedPercent,
							resetsAt: 9_000_000,
						},
					],
				},
			});
		report(40);
		expect(limits.wire().clis[0]!.read).toEqual({ at: 1_000, by: "agent" });
		expect(limits.agentReadAt("claude")).toBe(1_000);
		// The same limits again (a token count's usage event, a replay): not now.
		clock = 5_000;
		report(40);
		report(30);
		expect(limits.agentReadAt("claude")).toBe(1_000);
		clock = 9_000;
		report(41);
		expect(limits.agentReadAt("claude")).toBe(9_000);
		// The reader's read is the latest read, and leaves the Agents' time.
		clock = 10_000;
		limits.read("claude", "reader");
		expect(limits.wire().clis[0]!.read).toEqual({ at: 10_000, by: "reader" });
		expect(limits.agentReadAt("claude")).toBe(9_000);
	});

	it("takes resets a moment apart as one window, so a reset said with another fraction or in whole seconds never holds it", () => {
		const limits = new UsageLimits();
		const reset = Date.parse("2026-09-28T15:00:00Z");
		const w = (usedPercent: number, resetsAt: number) => ({
			window: "5-hour",
			durationMinutes: 300,
			usedPercent,
			resetsAt,
		});
		// The stream's whole second, then the endpoint's fractions: more used
		// is newer whichever says the reset later.
		expect(limits.observe("claude", w(40, reset))).toBe(true);
		expect(limits.observe("claude", w(45, reset - 441))).toBe(true);
		expect(limits.observe("claude", w(50, reset - 897))).toBe(true);
		expect(limits.observe("claude", w(48, reset))).toBe(false);
		// The same reading again with another fraction changes nothing.
		expect(limits.observe("claude", w(50, reset - 12))).toBe(false);
		expect(limits.wire().clis[0]!.windows).toEqual([w(50, reset - 897)]);
		// The next window is hours later, and newer whatever it has used.
		expect(limits.observe("claude", w(1, reset + 5 * 60 * 60_000))).toBe(true);
	});

	it("refuses a rate limit from an Agent that cannot have a GUI", () => {
		const { feed } = readout({ c: "cursor" });
		expect(() =>
			feed("c", [
				{
					type: "usage",
					usage: {
						inputTokens: undefined,
						outputTokens: undefined,
						cachedInputTokens: undefined,
						contextTokens: undefined,
						contextWindow: undefined,
						costUsd: undefined,
						rateLimits: [
							{
								window: "5-hour",
								durationMinutes: 300,
								usedPercent: 1,
								resetsAt: 1,
							},
						],
					},
				},
			]),
		).toThrow(/only Claude and Codex have a GUI/u);
	});
});

describe("the usage report", () => {
	it("says when each window's reading was last taken or confirmed", () => {
		let now = 1000;
		const limits = new UsageLimits(() => now);
		const window = (usedPercent: number) => ({
			window: "5-hour",
			durationMinutes: 300,
			usedPercent,
			resetsAt: 9_000_000,
		});
		limits.observe("claude", window(10));
		now = 5000;
		// The same reading again confirms it; an older one does not.
		limits.observe("claude", window(10));
		now = 9000;
		limits.observe("claude", window(5));
		expect(limits.report().clis[0]!.windows).toEqual([
			{ ...window(10), seenAt: 5000 },
		]);
		expect(limits.report().clis[1]).toEqual({ cli: "codex" });
	});
});

describe("the windows shown", () => {
	const fiveHour = {
		window: "5-hour",
		durationMinutes: 300,
		usedPercent: 40,
		resetsAt: 9_000_000,
	};
	const week = {
		window: "7-day",
		durationMinutes: 7 * 24 * 60,
		usedPercent: 20,
		resetsAt: 90_000_000,
	};
	const shown = (limits: UsageLimits) =>
		limits.wire().clis[0]!.windows?.map((one) => one.window);

	it("drops a window the reader's latest reading no longer reports", () => {
		const limits = new UsageLimits();
		const listener = usageReadingListener(
			limits,
			() => undefined,
			() => undefined,
		);
		listener.deliver("claude", { kind: "windows", windows: [fiveHour, week] });
		expect(shown(limits)).toEqual(["5-hour", "7-day"]);
		// The plan changed: the five-hour limit is gone.
		listener.deliver("claude", { kind: "windows", windows: [week] });
		expect(shown(limits)).toEqual(["7-day"]);
		expect(limits.report().clis[0]!.windows?.map((one) => one.window)).toEqual([
			"7-day",
		]);
	});

	it("drops every window on a reading of no plan limits", () => {
		const limits = new UsageLimits();
		const listener = usageReadingListener(
			limits,
			() => undefined,
			() => undefined,
		);
		listener.deliver("claude", { kind: "windows", windows: [fiveHour, week] });
		listener.deliver("claude", { kind: "no_plan_limits" });
		expect(shown(limits)).toBeUndefined();
		expect(limits.wire().clis[0]!.note).toBe("no_plan_limits");
	});

	it("keeps every window when an attempt gives nothing: unread, not gone", () => {
		const limits = new UsageLimits();
		const listener = usageReadingListener(
			limits,
			() => undefined,
			() => undefined,
		);
		listener.deliver("claude", { kind: "windows", windows: [fiveHour, week] });
		listener.problem("claude", { at: 1, text: "could not read" });
		expect(shown(limits)).toEqual(["5-hour", "7-day"]);
	});

	it("never drops a window on a GUI Agent's report, which may name one window only", () => {
		const limits = new UsageLimits();
		const listener = usageReadingListener(
			limits,
			() => undefined,
			() => undefined,
		);
		listener.deliver("claude", { kind: "windows", windows: [fiveHour, week] });
		const listen = usageLimitsListener(
			limits,
			() => "claude",
			() => undefined,
		);
		listen("agent" as AgentId, 1, {
			type: "usage",
			usage: { rateLimits: [{ ...week, usedPercent: 25 }] },
		} as unknown as ConversationEvent);
		expect(shown(limits)).toEqual(["5-hour", "7-day"]);
	});
});
