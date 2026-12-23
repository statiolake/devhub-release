/**
 * A message DevHub could not send to an Agent, as the toast that says it:
 * one per Agent while its readings say it, gone when the next reading does
 * not say it. The Agent's own failure is its page's notice
 * (`model/agentFailureNotice.test.ts`), never a toast.
 */

import { describe, expect, it } from "vitest";
import type { Agent } from "../../model/agent.js";
import { type AgentInjection, NO_INJECTION } from "../../model/agentReading.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { injectionFailures } from "./agentFailureNotices.js";
import { quietNotices } from "./notices.testKit.js";

function said(injection: AgentInjection) {
	const agent = fakeOf<Agent>("Agent", {
		id: "agent-1" as Agent["id"],
		reading: fakeOf<Agent["reading"]>("AgentRoundReading", { injection }),
	});
	return injectionFailures({ agents: [agent], agentLabel: () => "Codex 1" });
}

describe("a message DevHub could not send to an Agent", () => {
	it("is a toast with the reason, while it is the last thing its queue says", () => {
		const { board } = quietNotices();
		board.standing("s", said({ queued: 1, failed: "tmux send-keys failed" }));
		expect(board.toasts()).toMatchObject([
			{
				summary: "Codex 1 へのメッセージを送信できませんでした。",
				detail:
					"キューに残っています。エージェントの準備ができたら送信します。",
				level: "error",
				// tmux's words are copied, not drawn.
				actions: [{ label: "詳細をコピー", copies: true }],
			},
		]);
		board.standing("s", said({ queued: 0 }));
		expect(board.toasts()).toEqual([]);
	});

	it("says nothing of an Agent whose queue has nothing to say", () => {
		expect(said(NO_INJECTION)).toEqual([]);
	});
});
