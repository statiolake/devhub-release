/**
 * A message DevHub could not send to an Agent, as the toast that says it:
 * one per Agent while its readings say it, gone when the next reading does
 * not say it. The Agent's own failure is its page's notice
 * (`model/agentFailureNotice.test.ts`), never a toast.
 */

import { describe, expect, it } from "vitest";
import type { AgentFailureStateWire, AgentWire } from "../../ipc/appShell.js";
import { NoticeJournal } from "../diagnostics/notices.js";
import { AgentFailureNotices } from "./agentFailureNotices.js";
import { NoticeBoard } from "./noticeBoard.js";

function agent(
	failure: AgentFailureStateWire | undefined,
	more: Partial<AgentWire> = {},
): AgentWire {
	return {
		id: "agent-1",
		workspaceId: "workspace-1",
		displayName: "Codex 1",
		ordinal: 1,
		profileId: "codex",
		profileKind: "codex",
		presentation: "gui",
		status: "error",
		runtimeHealth: "healthy",
		controlState: { kind: "running" },
		unread: undefined,
		activity: undefined,
		injection: { kind: "idle" },
		...(failure === undefined ? {} : { failure }),
		...more,
	} as unknown as AgentWire;
}

function wired() {
	const board = new NoticeBoard({
		changed: () => undefined,
		journal: new NoticeJournal({ write: () => undefined }),
		copy: () => undefined,
	});
	const notices = new AgentFailureNotices({
		report: (notice) => board.report(notice),
		resolve: (key) => {
			board.resolve(key);
		},
	});
	const toast = () => {
		const toasts = board.toasts();
		expect(toasts).toHaveLength(1);
		return toasts[0]!;
	};
	return { board, notices, toast };
}

describe("a message DevHub could not send to an Agent", () => {
	function queued(lastResult: AgentWire["injection"]["lastResult"]) {
		return agent(undefined, {
			injection: { queued: 1, waitingFor: "agent_busy", lastResult },
		});
	}

	it("is a toast with the reason, while it is the last thing its queue says", () => {
		const { board, notices, toast } = wired();
		notices.observe([
			queued({ kind: "failed", reason: "tmux send-keys failed" }),
		]);
		expect(toast()).toMatchObject({
			summary: "Codex 1 へのメッセージを送信できませんでした。",
			detail: "キューに残っています。エージェントの準備ができたら送信します。",
			level: "error",
			// tmux's words are copied, not drawn.
			actions: ["詳細をコピー"],
		});
		notices.observe([queued({ kind: "sent" })]);
		expect(board.toasts()).toEqual([]);
	});

	it("is the only toast of an Agent that failed too: the failure is its page's", () => {
		const { board, notices, toast } = wired();
		notices.observe([
			agent(
				{ code: "conversation_refused" },
				{
					injection: {
						queued: 1,
						waitingFor: "agent_busy",
						lastResult: { kind: "failed", reason: "no" },
					},
				},
			),
		]);
		expect(board.toasts()).toHaveLength(1);
		expect(toast().summary).toBe(
			"Codex 1 へのメッセージを送信できませんでした。",
		);
	});

	it("says nothing of an Agent's own failure", () => {
		const { board, notices } = wired();
		notices.observe([agent({ code: "conversation_refused" })]);
		expect(board.toasts()).toEqual([]);
	});
});
