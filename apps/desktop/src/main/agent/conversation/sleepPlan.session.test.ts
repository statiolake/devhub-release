/**
 * The sleep watcher's plan on a real session: the scrubbed capture played
 * through the Claude adapter, the transcript it ends with judged by
 * `sleepPlan` as the conversation judges it, on the capture's own clock.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Transcript } from "../../../model/conversation.js";
import {
	SLEEP_OFF,
	compactsNow,
	sleepPlan,
	type SleepSettings,
} from "./sleepPlan.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { fixture } from "./claude/adapter.testKit.js";

const ON: SleepSettings = {
	autoCompact: true,
	leadSeconds: 60,
	minTokens: 20_000,
	sleepIdleAfterSeconds: 3600,
};

const lines = fixture("claude-session.capture.ndjson");

/** The time the CLI stamped on the line, if it stamped one. */
function stamp(line: string): number | undefined {
	const match = /"timestamp":"([^"]+)"/.exec(line);
	return match === null ? undefined : Date.parse(match[1]!);
}

/** The capture played, the clock following its stamps. */
function play(): Transcript {
	vi.useFakeTimers();
	vi.setSystemTime(
		stamp(lines.find(({ line }) => stamp(line) !== undefined)!.line)!,
	);
	const adapter = new ClaudeAdapter("replay");
	for (const { side, line } of lines) {
		const at = stamp(line);
		if (at !== undefined && at > Date.now()) vi.setSystemTime(at);
		if (side === "sent") adapter.sent(line);
		else adapter.received(line);
	}
	return adapter.transcript;
}

const restful = () => ({
	restfulSince: Date.now(),
	spent: undefined,
	sleepFailed: false,
	sendAt: undefined,
});

describe("the sleep watcher on the captured session", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("reads the 1h TTL off the stream and a context above the minimum", () => {
		const transcript = play();
		const cache = transcript.usage?.promptCache;
		expect(cache?.ttlSeconds).toBe(3600);
		expect(cache?.ttlKnown).toBe(true);
		expect(cache?.expiresAt).toBeGreaterThan(Date.now());
		expect(transcript.usage?.contextTokens).toBeGreaterThanOrEqual(20_000);
		expect(transcript.state).toEqual({ phase: "ready", turn: "none" });
	});

	it("compacts a minute before the hour runs out, and then sleeps", () => {
		const transcript = play();
		const expiresAt = transcript.usage!.promptCache!.expiresAt!;
		const plan = sleepPlan(transcript, ON, restful());
		expect(plan).toEqual({
			at: expiresAt - 60_000,
			expiresAt,
			compact: true,
			sleep: true,
		});
		expect(compactsNow(plan!, plan!.at)).toBe(true);
	});

	it("only sleeps then with the compaction off, and does nothing with both off", () => {
		const transcript = play();
		const expiresAt = transcript.usage!.promptCache!.expiresAt!;
		expect(
			sleepPlan(transcript, { ...ON, autoCompact: false }, restful()),
		).toEqual({
			at: expiresAt - 60_000,
			expiresAt,
			compact: false,
			sleep: true,
		});
		expect(sleepPlan(transcript, SLEEP_OFF, restful())).toBeUndefined();
	});
});
