/**
 * The `devhub:` links in main (`devhubLinks.ts`). What a link names is
 * `model/devhubLink.test.ts`'s, what each does
 * `ipc/devhubLinkNavigation.test.ts`'s.
 */

import { anOutcome } from "./operations.testKit.js";
import {
	anAgentId,
	anAgentProfileId,
	aSessionId,
	aTaskId,
	aTaskNumber,
} from "../../model/ids.testKit.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	EMPTY_BOARD,
	type OrchestratorBoardWire,
} from "../../ipc/orchestratorBoard.js";
import { LINK_CALLS } from "../../ipc/links.js";
import { claude, addRunningAgent } from "../../model/agents.testKit.js";
import type { Closed } from "../../model/archive.js";
import { type AgentId, sessionId, type SessionId } from "../../model/ids.js";
import type { UserIntent } from "../../model/intents.js";
import { COPIED_SHOWN_MS } from "../../model/noticeWords.js";
import type { ClosedEntryRecord } from "../../model/recentlyClosed.js";
import { failureText } from "../../model/failure.js";
import {
	wireOf,
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import type { LinkCallParts } from "./devhubLinks.js";
import { quietNotices } from "./notices.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";

const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
vi.mock("../electron.js", () => ({
	electron: {
		clipboard: {
			readText: () => writeText.mock.lastCall?.[0] ?? "",
			writeText: (text: string) => writeText(text),
		},
	},
}));

const { answerLinkCalls, DevhubLinks } = await import("./devhubLinks.js");

const APP = "/home/user/app";
const AGENT = anAgentId("3f2a9c1e-7b4d-4e2a-9c1e-7b4d4e2a9c1e");
const NEXT = anAgentId("550e8400-e29b-41d4-a716-446655440001");
const GONE = anAgentId("7c1d0000-0000-4000-8000-000000000001");

const closedAgent: ClosedEntryRecord = {
	kind: "agent",
	closed_at: 1,
	place: { kind: "local", path: APP },
	agent: {
		agent_id: GONE,
		profile_id: anAgentProfileId("claude"),
		profile_kind: "claude",
		display_name: "API fix",
		session: sessionId("session-gone"),
	},
};

function world(
	given: {
		readonly board?: OrchestratorBoardWire;
		readonly closed?: Closed;
		/** Who a task's Agent of an earlier id is now. */
		readonly now?: AgentId;
		readonly sessions?: Readonly<Record<string, string>>;
	} = {},
) {
	const model = scratchModel();
	const workspace = localWorkspace(APP);
	model.addWorkspace(workspace);
	const add = (id: AgentId) => addRunningAgent(model, workspace.id, id, claude);
	add(AGENT);
	const state: {
		agent_aliases: { from: AgentId; to: AgentId }[];
		recently_closed: ClosedEntryRecord[];
	} = { agent_aliases: [], recently_closed: [] };
	const notices = quietNotices();
	const dispatched: UserIntent[] = [];
	const opened: unknown[] = [];
	const reopened: (ClosedEntryRecord | undefined)[] = [];
	const bringToFront = vi.fn();
	/** Who the gates were told GONE is now, each time they were asked. */
	const asked: (AgentId | undefined)[] = [];
	const links = new DevhubLinks({
		model: () => model,
		snapshot: () => wireOf(model),
		orchestrator: () => ({
			board: { wire: () => given.board ?? EMPTY_BOARD },
			tasks: { agentNow: () => given.now },
			closedCalled: () => given.closed,
		}),
		tasks: () => ({
			followAgents: (now) => {
				asked.push(now(GONE));
			},
		}),
		notices,
		state: () => state,
		dispatch: async (intent) => {
			dispatched.push(intent);
			return anOutcome;
		},
		openLinkedFile: async (...file) => {
			opened.push(file);
		},
		sessionNow: async (id) => given.sessions?.[id] as SessionId | undefined,
		// What the reopen makes: the Agent under a new id.
		reopenEntry: async (entry) => {
			reopened.push(entry);
			add(NEXT);
			state.agent_aliases.push({ from: GONE, to: NEXT });
		},
		bringToFront,
	});
	const toasts = () => notices.board.toasts().map((one) => one.summary);
	return {
		model,
		asked,
		workspace,
		add,
		state,
		toasts,
		dispatched,
		opened,
		reopened,
		bringToFront,
		links,
	};
}

const selects = (id: string) => ({
	kind: "select_context",
	context: { kind: "agent", agentId: id },
	reason: "explicit",
});
const why = async (asked: Promise<unknown>): Promise<string> =>
	asked.then(
		() => "followed",
		(error: unknown) => failureText(error),
	);

afterEach(() => {
	vi.useRealTimers();
	writeText.mockClear();
});

describe("a link copied", () => {
	it("is on the clipboard as it goes on naming the place, or as Markdown with its name", async () => {
		const { links } = world();
		await links.copyDevhubLink(`devhub:agent/${AGENT}`, false);
		expect(writeText).toHaveBeenLastCalledWith(`devhub:agent/${AGENT}`);
		expect(links.devhubLinkText(`devhub:agent/${AGENT}`, true)).toMatch(
			/^\[.+\]\(devhub:agent\/3f2a9c1e.*\)$/u,
		);
		expect(() => links.devhubLinkText("https://example.com", false)).toThrow(
			"devhub: リンクとして読めません",
		);
	});

	it("is said for a moment, one notice whatever is copied after it", async () => {
		vi.useFakeTimers();
		const { links, toasts } = world();
		await links.copyText("/home/user/app/a.ts");
		await links.copyText("/home/user/app/b.ts");
		expect(toasts()).toEqual(["コピーしました: /home/user/app/b.ts"]);
		vi.advanceTimersByTime(COPIED_SHOWN_MS);
		expect(toasts()).toEqual([]);
	});
});

describe("a link followed from outside a page", () => {
	it("brings the window forward and selects what it names, as an explicit move", async () => {
		const { links, dispatched, bringToFront } = world();
		await links.openDevhubUrl(`devhub://agent/${AGENT}/`);
		expect(bringToFront).toHaveBeenCalledTimes(1);
		expect(dispatched).toMatchObject([selects(AGENT)]);
	});

	it("that leads nowhere says why, and selects nothing", async () => {
		const { links, dispatched } = world();
		expect(await why(links.openDevhubUrl("https://example.com"))).toContain(
			"devhub: リンクとして読めません",
		);
		expect(await why(links.openDevhubUrl("devhub:task/9"))).toContain(
			"このタスクはありません。",
		);
		expect(await why(links.openDevhubUrl(`devhub:agent/${GONE}`))).toContain(
			"最近閉じた項目にもありません",
		);
		expect(dispatched).toEqual([]);
	});

	it("to a task that has ended says how it ended", async () => {
		const { links } = world({
			closed: {
				kind: "task",
				id: aTaskId(9),
				number: aTaskNumber(9),
				title: "列の追加",
				what: "完了",
				at: 0,
				record: {},
			},
		});
		const said = await why(links.openDevhubUrl("devhub:task/9"));
		expect(said).toContain("列の追加");
		expect(said).toContain("閉じたものは読むだけです");
	});

	it("to a task's Agent resumed since selects the one it goes by now", async () => {
		const { links, dispatched, reopened } = world({ now: AGENT });
		await links.openDevhubUrl(`devhub:agent/${GONE}`);
		expect(dispatched).toMatchObject([selects(AGENT)]);
		expect(reopened).toEqual([]);
	});

	it("to an Agent reopened since selects the one it came back as", async () => {
		const { links, state, dispatched, reopened } = world();
		state.agent_aliases.push({ from: GONE, to: AGENT });
		await links.openDevhubUrl(`devhub:agent/${GONE}`);
		expect(dispatched).toMatchObject([selects(AGENT)]);
		expect(reopened).toEqual([]);
	});

	it("follows an Agent through every id it had, a resume's and a reopen's, and knows none of one that is gone", async () => {
		const { links, state } = world();
		state.agent_aliases.push(
			{ from: GONE, to: NEXT },
			{ from: NEXT, to: AGENT },
		);
		expect(links.agentNow(GONE)).toBe(AGENT);
		expect(links.agentNow("90090090")).toBeUndefined();
	});

	it("is what Back, Forward and the gates follow, asked once an Agent opened or was reopened", () => {
		const { links, model, asked, add, state } = world();
		add(GONE);
		model.agentExited(GONE);
		expect(links.followAgents()).toBe(false);
		expect(links.followAgents()).toBe(false);
		expect(asked).toEqual([undefined]);
		state.agent_aliases = [{ from: GONE, to: AGENT }];
		expect(links.followAgents()).toBe(true);
		expect(asked).toEqual([undefined, AGENT]);
		expect(links.followAgents()).toBe(false);
		expect(asked).toHaveLength(2);
	});

	it("to a closed Agent reopens it and selects what came back", async () => {
		const { links, state, dispatched, reopened } = world();
		state.recently_closed.push(closedAgent);
		await links.openDevhubUrl(`devhub:agent/${GONE}`);
		expect(reopened).toEqual([closedAgent]);
		expect(dispatched).toMatchObject([selects(NEXT)]);
	});

	it("to a closed Agent whose session another one resumed selects that one", async () => {
		const { links, state, dispatched, reopened } = world({
			sessions: { [AGENT]: "session-gone" },
		});
		state.recently_closed.push(closedAgent);
		await links.openDevhubUrl(`devhub:agent/${GONE}`);
		expect(reopened).toEqual([]);
		expect(dispatched).toMatchObject([selects(AGENT)]);
	});
});

describe("the Agent running a session", () => {
	it("is found by the session's id, or by a prefix of four characters only one has", async () => {
		const { links, add } = world({
			sessions: { [AGENT]: "abcd-1", [NEXT]: "abcd-2" },
		});
		expect(await links.agentRunningSession(aSessionId("abcd"))).toBe(AGENT);
		add(NEXT);
		expect(await links.agentRunningSession(aSessionId("abcd-2"))).toBe(NEXT);
		expect(await links.agentRunningSession(aSessionId("abcd"))).toBeUndefined();
		expect(await links.agentRunningSession(aSessionId("abc"))).toBeUndefined();
	});
});

describe("what a page's links ask", () => {
	function calls() {
		const { links } = world();
		const answers = new Map<string, (...given: unknown[]) => unknown>();
		const went: unknown[] = [];
		answerLinkCalls(
			fakeOf<Parameters<typeof answerLinkCalls>[0]>("PageIpc", {
				handle: (channel: string, answer: (...given: never[]) => unknown) => {
					answers.set(channel, answer as (...given: unknown[]) => unknown);
				},
				on: () => undefined,
			}),
			{
				links,
				files: {} as LinkCallParts["files"],
				openLink: async (...link) => {
					went.push(link);
				},
				openFileInBrowser: async (...file) => {
					went.push(file);
				},
				openOrchestratorFile: async () => undefined,
				orchestrator: () => ({ closedCalled: () => undefined }),
				launchEnvironment: () => ({}),
			},
		);
		const ask = async (name: keyof typeof LINK_CALLS, ...given: unknown[]) =>
			answers.get(LINK_CALLS[name].channel)!({ sender: {} }, ...given);
		return { went, ask };
	}

	it("is the web's to open, never a `devhub:` link's", async () => {
		const { went, ask } = calls();
		await ask("openLink", "https://example.com", undefined, undefined);
		expect(went).toEqual([["https://example.com", undefined, undefined]]);
		await expect(ask("openLink", "devhub:orchestrator")).rejects.toThrow();
		await expect(
			ask("openLink", "https://example.com", undefined, "elsewhere"),
		).rejects.toThrow();
		expect(went).toHaveLength(1);
	});

	it("opens a file of no Workspace as one on this machine", async () => {
		const { went, ask } = calls();
		await ask("openFileInBrowser", "/home/user/a.html", "system");
		expect(went).toEqual([["/home/user/a.html", "system", {}]]);
	});

	it("knows no closed task the Orchestrator does not", async () => {
		const { ask } = calls();
		expect(await ask("devhubClosed", { kind: "task", number: 3 })).toBeNull();
	});
});
