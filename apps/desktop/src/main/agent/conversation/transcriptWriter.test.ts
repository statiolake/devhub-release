/** What the writer every adapter draws by does the same for all of them. */

import { describe, expect, it } from "vitest";
import { entryId, type TurnOutcome } from "../../../model/conversation.js";
import { tool } from "../../../model/conversation.testKit.js";
import { TranscriptWriter, type TurnEnded } from "./transcriptWriter.js";

function writer(onPlan = true): TranscriptWriter {
	const it = new TranscriptWriter({
		agent: () => "Agent",
		program: () => "agent",
		adapter: () => "Agent",
		noticeId: () => entryId("notice"),
		asked: () => [],
		waits: () => false,
		signIn: () => "Sign in.",
		onPlan: () => onPlan,
	});
	it.setState({ phase: "ready", turn: "running" });
	return it;
}

const stopped = (it: TranscriptWriter) => {
	const last = it.current.entries.findLast((each) => each.kind === "turn-end");
	return last?.stopped;
};

function ended(
	outcome: TurnOutcome,
	detail: string,
	{ onPlan, ...said }: Partial<TurnEnded> & { readonly onPlan?: boolean } = {},
): TranscriptWriter {
	const it = writer(onPlan);
	it.turnEnd({
		id: entryId("t1"),
		outcome,
		detail,
		usage: undefined,
		durationMs: undefined,
		stopped: undefined,
		answers: [],
		when: "live",
		...said,
	});
	return it;
}

describe("why a turn stopped", () => {
	it("is its CLI's usage limit by the words of its failure, where no signal said it, and by no others", () => {
		const words =
			"You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 5:18 AM.";
		expect(stopped(ended("failed", words))).toEqual({
			kind: "limit",
			resetsAt: undefined,
		});
		expect(stopped(ended("completed", words))).toBeUndefined();
		for (const other of [
			"stream disconnected before completion: error sending request",
			"Rate limit reached for requests; retrying",
			"unexpected status 500 Internal Server Error",
		])
			expect(stopped(ended("failed", other)), other).toBeUndefined();
	});

	it("is no limit on an API key, nor in a session's past, whether a signal or the words said it", () => {
		const words = "You've hit your usage limit.";
		const limit = { kind: "limit", resetsAt: undefined } as const;
		for (const said of [{ onPlan: false }, { when: "history" }] as const)
			for (const stopped_ of [limit, undefined])
				expect(
					stopped(ended("failed", words, { ...said, stopped: stopped_ })),
				).toBeUndefined();
		expect(
			stopped(
				ended("failed", words, { onPlan: false, stopped: { kind: "credit" } }),
			),
		).toEqual({ kind: "credit" });
	});

	it("is a missing sign-in, which stops the conversation and stays, by a signal or by the words of a failure", () => {
		const phase = (it: TranscriptWriter) => {
			it.turnNow(false);
			return it.current.state.phase;
		};
		const words = "Your refresh token has expired. Please sign in again.";
		const broken = ended("failed", words);
		expect(phase(broken)).toBe("broken");
		expect(broken.current.state).toMatchObject({
			failure: {
				code: "not_signed_in",
				detail: `agent の応答: “${words}”。Sign in.`,
			},
		});
		expect(phase(ended("failed", "401", { signedOut: true }))).toBe("broken");
		expect(phase(ended("completed", words))).toBe("ready");
		expect(phase(ended("failed", "Overloaded"))).toBe("ready");
		expect(
			phase(ended("failed", words, { when: "history", signedOut: true })),
		).toBe("ready");
	});

	it("is the end of its program, for the turn that was running", () => {
		const it = writer();
		it.programEnded({ kind: "vanished", stderrTail: "" }, () => undefined);
		expect(stopped(it)).toEqual({ kind: "cut" });
	});
});

describe("what a turn left open", () => {
	it("is over with it: a call still running was interrupted, one that ended stays as it did", () => {
		const it = writer();
		it.emit(tool("running", { status: "running" }));
		it.emit(tool("done", { status: "succeeded" }));
		it.turnLeft(it.current.entries);
		expect(
			it.current.entries.map((each) => each.kind === "tool" && each.status),
		).toEqual(["interrupted", "succeeded"]);
	});
});

describe("a call that was refused", () => {
	it("ends as denied however its CLI ends it, unless it went through", () => {
		const it = writer();
		for (const id of ["failed", "interrupted", "succeeded"] as const) {
			it.emit(tool(id, { status: "running" }));
			it.callRefused(entryId(id), { summary: "no", detail: undefined });
			it.emit({
				type: "entry",
				entry: { ...it.tool(entryId(id))!, status: id },
			});
		}
		expect(
			it.current.entries.map(
				(each) => each.kind === "tool" && [each.status, each.denial?.summary],
			),
		).toEqual([
			["denied", "no"],
			["denied", "no"],
			["succeeded", "no"],
		]);
	});
});
