/**
 * A failure about one Agent, as the toast that says it: one per Agent while
 * its readings say it, its buttons main's closures, gone when the next
 * reading does not say it.
 */

import { describe, expect, it, vi } from "vitest";
import type { AgentFailureStateWire, AgentWire } from "../../ipc/appShell.js";
import { NoticeJournal } from "../diagnostics/notices.js";
import {
	AgentFailureNotices,
	ON_SDK_TERMINAL,
	agentFailureKey,
} from "./agentFailureNotices.js";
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
	const buttons = {
		followAgain: vi.fn(() => Promise.resolve()),
		startAgain: vi.fn(() => Promise.resolve()),
		restart: vi.fn(() => Promise.resolve()),
		show: vi.fn(),
		openTerminal: vi.fn(() => Promise.resolve()),
		continueInTerminal: vi.fn(() => Promise.resolve()),
	};
	const notices = new AgentFailureNotices({
		report: (notice) => board.report(notice),
		resolve: (key) => {
			board.resolve(key);
		},
		buttons,
	});
	const toast = () => {
		const toasts = board.toasts();
		expect(toasts).toHaveLength(1);
		return toasts[0]!;
	};
	const press = (label: string) => {
		const shown = toast();
		const index = shown.actions.indexOf(label);
		expect(index).toBeGreaterThanOrEqual(0);
		board.act(shown.id, index);
	};
	return { board, buttons, notices, toast, press };
}

describe("a failure about one Agent", () => {
	it("is a toast that says what DevHub was allowed to say, the Agent a place to go to", () => {
		const { notices, toast, press, buttons } = wired();
		notices.observe([
			agent({
				code: "agent_runtime_unavailable",
				detail: "DevHub could not find 'tmux' on PATH.",
			}),
		]);
		expect(toast()).toMatchObject({
			summary: "このエージェントのターミナルに接続できませんでした。",
			detail: "DevHub could not find 'tmux' on PATH.",
			level: "error",
		});
		// Which Agent is the first button, never a prefix on the sentence.
		expect(toast().actions[0]).toBe("Codex 1 を表示");
		press("Codex 1 を表示");
		expect(buttons.show).toHaveBeenCalledWith("agent-1");
	});

	it("is one toast while it stands, and goes when the readings stop saying it", () => {
		const { board, notices, toast } = wired();
		const failed = agent({ code: "conversation_refused", detail: "first" });
		notices.observe([failed]);
		const id = toast().id;
		notices.observe([failed]);
		notices.observe([
			agent({ code: "conversation_refused", detail: "second" }),
		]);
		expect(toast()).toMatchObject({ id, detail: "second" });
		notices.observe([agent(undefined)]);
		expect(board.toasts()).toEqual([]);
		expect(
			board.holds(agentFailureKey("agent-1", { code: "conversation_refused" })),
		).toBe(false);
	});

	it("is a new toast when the failure is a different one", () => {
		const { board, notices, toast } = wired();
		notices.observe([agent({ code: "conversation_refused" })]);
		const first = toast().id;
		notices.observe([agent({ code: "conversation_failed" })]);
		expect(toast().id).not.toBe(first);
		expect(
			board.holds(agentFailureKey("agent-1", { code: "conversation_refused" })),
		).toBe(false);
	});

	it("goes with its Agent", () => {
		const { board, notices } = wired();
		notices.observe([agent({ code: "conversation_refused" })]);
		notices.observe([]);
		expect(board.toasts()).toEqual([]);
	});
});

describe("what a failure's toast offers", () => {
	it("restarts the session of a GUI Agent its CLI stopped, as the Sidebar does", () => {
		const { notices, toast, press, buttons } = wired();
		notices.observe([agent({ code: "conversation_not_signed_in" })]);
		expect(toast().actions).toEqual([
			"Codex 1 を表示",
			"再試行",
			"ターミナルを開いてサインイン",
		]);
		press("再試行");
		expect(buttons.restart).toHaveBeenCalledWith("agent-1");
		press("ターミナルを開いてサインイン");
		expect(buttons.openTerminal).toHaveBeenCalledWith(
			expect.objectContaining({ id: "agent-1", profileId: "codex" }),
		);
	});

	it("offers an ACP agent no terminal to sign in on: its command is a protocol server", () => {
		const { notices, toast, buttons } = wired();
		notices.observe([
			agent(
				{ code: "conversation_not_signed_in" },
				{ profileId: "antigravity", profileKind: "acp" },
			),
		]);
		expect(toast().actions).toEqual(["Codex 1 を表示", "再試行"]);
		expect(buttons.openTerminal).not.toHaveBeenCalled();
	});

	it("carries a conversation DevHub cannot follow on in a terminal, and no Restart", () => {
		const { notices, toast, press, buttons } = wired();
		notices.observe([agent({ code: "conversation_protocol_mismatch" })]);
		expect(toast().actions).toEqual(["Codex 1 を表示", "ターミナルで続ける"]);
		press("ターミナルで続ける");
		expect(buttons.continueInTerminal).toHaveBeenCalledWith("agent-1");
	});

	it("says why the terminal is not offered while the Agent is on the API key", () => {
		const { notices, toast } = wired();
		notices.observe([
			agent({ code: "conversation_refused" }, { billingVia: "api_switch" }),
		]);
		expect(toast().actions).not.toContain("ターミナルで続ける");
		expect(toast().detail).toContain(ON_SDK_TERMINAL);
		expect(ON_SDK_TERMINAL).toMatch(/サブスクリプション/u);
	});

	it("follows a conversation its machine stopped again", () => {
		const { notices, toast, press, buttons } = wired();
		notices.observe([agent({ code: "conversation_failed", retryable: true })]);
		expect(toast().actions).toEqual([
			"Codex 1 を表示",
			"再試行",
			"ターミナルで続ける",
		]);
		press("再試行");
		expect(buttons.followAgain).toHaveBeenCalledWith("agent-1");
		expect(buttons.restart).not.toHaveBeenCalled();
	});

	it("offers nothing for a terminal Agent's own failures", () => {
		const { notices, toast } = wired();
		notices.observe([
			agent({ code: "tmux_session_conflict" }, { presentation: "tui" }),
		]);
		expect(toast().actions).toEqual(["Codex 1 を表示"]);
	});

	it("starts again an Agent whose start failed", () => {
		const { notices, toast, press, buttons } = wired();
		notices.observe([
			agent(
				{ code: "agent_runtime_unavailable", notStarted: true },
				{ presentation: "tui" },
			),
		]);
		expect(toast().actions).toEqual(["Codex 1 を表示", "再試行"]);
		press("再試行");
		expect(buttons.startAgain).toHaveBeenCalledWith("agent-1");
	});

	it("leaves a sign-in that waits to its machine's notice, and retries one that failed", () => {
		const { board, notices, toast, press, buttons } = wired();
		notices.observe([
			agent({
				code: "machine_sign_in",
				signIn: { state: "waiting", host: "devbox", url: "https://x" },
			}),
		]);
		expect(board.toasts()).toEqual([]);
		notices.observe([
			agent({
				code: "machine_sign_in",
				signIn: { state: "failed", host: "devbox", reason: "cancelled" },
			}),
		]);
		expect(toast().detail).toBe("cancelled");
		press("再試行");
		expect(buttons.startAgain).toHaveBeenCalledWith("agent-1");
	});

	it("says a button's own failure rather than swallowing it", async () => {
		const { board, notices, press, buttons } = wired();
		buttons.continueInTerminal.mockRejectedValueOnce(new Error("no session"));
		notices.observe([agent({ code: "conversation_failed" })]);
		press("ターミナルで続ける");
		await Promise.resolve();
		await Promise.resolve();
		// Its own notice; the exception's words are copied, not drawn.
		expect(board.toasts().map((toast) => toast.summary)).toContain(
			"ターミナルで続けるを実行できませんでした。",
		);
		expect(board.toasts().at(-1)?.actions).toEqual(["詳細をコピー"]);
	});
});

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

	it("stands beside a failure of the Agent itself", () => {
		const { board, notices } = wired();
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
		expect(board.toasts()).toHaveLength(2);
	});
});
