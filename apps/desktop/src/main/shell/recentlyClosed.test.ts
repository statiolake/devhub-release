/**
 * What was closed lately, brought back (`recentlyClosed.ts`): what an entry is
 * made of, the order of two quick presses, and what is said, kept or dropped
 * when something cannot come back. The stack's own rules are
 * `model/recentlyClosed.test.ts`'s; the folder's open is `folderOpens.test.ts`'s.
 */

import { anOutcome } from "./operations.testKit.js";
import { aTaskAgent } from "../../model/taskAgents.testKit.js";
import { aConfiguredAgentProfile } from "../../model/configTables/agentProfiles.testKit.js";
import { OWN_SESSION_KEY } from "../../model/ownSessions.js";
import { anAgentId, anAgentProfileId } from "../../model/ids.testKit.js";
import { freshState } from "../../model/stateRecord.js";
import { savedStateOver } from "./savedState.testKit.js";
import { taskId } from "../../model/orchestrationIds.js";
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppModel } from "../../model/appModel.js";
import { agentId, type WorkspaceId, sessionId } from "../../model/ids.js";
import type { Agent } from "../../model/agent.js";
import type { IntentOutcome, UserIntent } from "../../model/intents.js";
import type { Task } from "../../model/tasks.js";
import type {
	ClosedAgentRecord,
	ClosedEntryRecord,
	ClosedPageRecord,
} from "../../model/recentlyClosed.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { codex, addRunningAgent } from "../../model/agents.testKit.js";
import { errorWireAt, NamedFailure, withDetail } from "../../model/failure.js";
import { RETRY_LABEL } from "../../model/noticeWords.js";
import type { WorktreeWanted } from "../../model/worktrees.js";
import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import type { sessionPresent } from "../agent/conversation/resume.js";
import type { SessionContext } from "../orchestrator/sessionContext.js";
import { servicesWith } from "./lateServices.testKit.js";
import { quietNotices } from "./notices.testKit.js";
import type { RecentlyClosedPorts } from "./recentlyClosed.js";
import { sessionWorktree } from "./sessionWorktree.js";

const FOLDER = "/home/user/app";

const stat = vi.fn<(path: string) => Promise<string>>();
const present = vi.fn<typeof sessionPresent>();

vi.mock("../runtime/registry.js", async (original) => ({
	...(await original<typeof import("../runtime/registry.js")>()),
	runtimeFor: () => ({ id: "local", stat }),
}));
vi.mock("../agent/conversation/resume.js", async (original) => ({
	...(await original<typeof import("../agent/conversation/resume.js")>()),
	sessionPresent: (...input: Parameters<typeof sessionPresent>) =>
		present(...input),
}));

/** What was put up in the main window; the list answers `chosen`. */
let shown: string[] = [];
let chosen = -1;
vi.mock("./shellWindow.js", async (original) => ({
	...(await original<typeof import("./shellWindow.js")>()),
	shellWindow: () => ({
		modals: {
			choose: async ({ kind }: { readonly kind: string }) => {
				shown.push(kind);
				return chosen;
			},
		},
	}),
}));

const { RecentlyClosed } = await import("./recentlyClosed.js");
const { localRuntime } = await import("../runtime/registry.js");

const configured: ConfiguredAgentProfile = aConfiguredAgentProfile({
	id: anAgentProfileId("codex"),
	kind: "codex",
	command: "codex",
});

/** A model with its Scratch alone; what is opened or started goes into it. */
function world(ports: Partial<RecentlyClosedPorts> = {}) {
	const model: AppModel = scratchModel();
	const state = freshState();
	const notices = quietNotices();
	const dispatched: UserIntent[] = [];
	const opened: string[] = [];
	const wanted: WorktreeWanted[] = [];
	const started: {
		session: string | undefined;
		name: string | undefined;
		context: SessionContext | undefined;
	}[] = [];
	const tasks: Pick<Task, "id" | "issue" | "agents">[] = [];
	const written: { agent: string; session: string | undefined }[] = [];
	const saves: number[] = [];
	const saved = savedStateOver(state, () =>
		saves.push(state.recently_closed.length),
	);
	const pages: { page: ClosedPageRecord; tab: number | undefined }[] = [];
	const addAgent = (workspaceId: WorkspaceId): Agent => {
		const id = agentId(randomUUID());
		addRunningAgent(model, workspaceId, id, codex);
		return model.agent(id)!;
	};
	const closed = new RecentlyClosed({
		model: () => model,
		saved: () => saved,
		listChanged: () => undefined,
		notices,
		homeOf: () => "/home/user",
		leaving: async () => ({ session: sessionId("session-1"), carries: [] }),
		closing: (agent, session) => written.push({ agent: agent.id, session }),
		conversationGone: () => undefined,
		dispatch: async (intent) => {
			dispatched.push(intent);
			return anOutcome;
		},
		openFolder: async (location, worktree) => {
			opened.push(location.path);
			if (worktree !== undefined) wanted.push(worktree);
			const workspace = localWorkspace(location.path);
			model.addWorkspace(workspace);
			return workspace.id;
		},
		configuredProfile: (id) => (id === configured.id ? configured : undefined),
		sessionsProfile: async () => ({ runtime: localRuntime(), profile: codex }),
		services: servicesWith({ tasks: { tasks: () => tasks } }),
		askForAgent: async (start, context) => {
			started.push({ session: start.resume, name: start.name, context });
			return {
				id: addAgent(start.workspaceId).id,
				started: Promise.resolve({} as IntentOutcome),
			};
		},
		openPage: async (_workspaceId, page, tab) => {
			pages.push({ page, tab: tab });
		},
		...ports,
	});
	const said = () =>
		notices.board.toasts().map(({ summary, detail }) => ({ summary, detail }));
	return {
		model,
		state,
		notices,
		dispatched,
		opened,
		wanted,
		started,
		tasks,
		written,
		saves,
		pages,
		addAgent,
		closed,
		said,
	};
}

const agent = (
	name: string,
	more: Partial<ClosedAgentRecord> = {},
): ClosedAgentRecord => ({
	profile_id: anAgentProfileId("codex"),
	profile_kind: "codex",
	display_name: name,
	session: sessionId(`session-${name}`),
	...more,
});
const workspaceEntry = (
	path: string,
	agents: ClosedAgentRecord[] = [],
): ClosedEntryRecord => ({
	kind: "workspace",
	closed_at: 1,
	place: { kind: "local", path },
	agents,
});
const agentEntry = (closed: ClosedAgentRecord): ClosedEntryRecord => ({
	kind: "agent",
	closed_at: 1,
	place: { kind: "local", path: FOLDER },
	agent: closed,
});

beforeEach(() => {
	vi.clearAllMocks();
	shown = [];
	chosen = -1;
	stat.mockResolvedValue("directory");
	present.mockResolvedValue(true);
});

describe("an entry", () => {
	it("of a Workspace has its Agents on the sessions they were in, each written down as it closes", async () => {
		const { model, addAgent, written, closed } = world();
		const workspace = localWorkspace(FOLDER);
		model.addWorkspace(workspace);
		const one = addAgent(workspace.id);
		const closing = await closed.closedWorkspaceEntry(workspace.id);
		expect(closing?.unread).toEqual([]);
		expect(closing?.entry).toMatchObject({
			kind: "workspace",
			place: { kind: "local", path: FOLDER },
			agents: [
				{
					profile_id: "codex",
					session: sessionId("session-1"),
					agent_id: one.id,
				},
			],
		});
		expect(written).toEqual([
			{ agent: one.id, session: sessionId("session-1") },
		]);
	});

	it("of a Workspace leaves out the sessions DevHub ran in it for itself, as closing one of them does", async () => {
		const { model, addAgent, closed } = world();
		const workspace = localWorkspace(FOLDER);
		model.addWorkspace(workspace);
		const own = addAgent(workspace.id);
		own.setMeta(OWN_SESSION_KEY, "gate_checker");
		expect(await closed.closedAgentEntry(own.id)).toBeUndefined();
		const closing = await closed.closedWorkspaceEntry(workspace.id);
		expect(closing?.entry).toMatchObject({ kind: "workspace", agents: [] });
	});

	it("carries an Agent's loop to whichever Agent goes on with its session, tried again too, until that one is closed", async () => {
		const line = '{"type":"devhub_loop","record":{}}';
		let carries: readonly string[] = [line];
		const { model, addAgent, closed } = world({
			leaving: async () => ({ session: sessionId("session-1"), carries }),
		});
		const one = addAgent(model.scratchWorkspaceId);
		closed.rememberClosedEntry((await closed.closedAgentEntry(one.id))!);
		expect(
			closed.carriedInto({ cli: "codex", session: sessionId("session-1") }),
		).toEqual([line]);
		expect(
			closed.carriedInto({ cli: "claude", session: sessionId("session-1") }),
		).toEqual([]);
		await closed.reopenClosed();
		expect(
			closed.carriedInto({ cli: "codex", session: sessionId("session-1") }),
		).toEqual([line]);
		expect(
			closed.carriedInto({ cli: "codex", session: sessionId("session-1") }),
		).toEqual([line]);
		carries = [];
		const two = addAgent(model.scratchWorkspaceId);
		closed.rememberClosedEntry((await closed.closedAgentEntry(two.id))!);
		expect(
			closed.carriedInto({ cli: "codex", session: sessionId("session-1") }),
		).toEqual([]);
	});

	it("of an Agent whose session cannot be told has none", async () => {
		const { model, addAgent, written, closed } = world({
			leaving: async () => ({ session: undefined, carries: [] }),
		});
		const one = addAgent(model.scratchWorkspaceId);
		const { entry } = (await closed.closedAgentEntry(one.id))!;
		expect(entry.kind === "agent" && "session" in entry.agent).toBe(false);
		expect(written).toEqual([{ agent: one.id, session: undefined }]);
	});

	it("says, once it has closed, which Agents were not read in time", async () => {
		const { model, addAgent, said, closed } = world({
			leaving: async () => ({
				session: sessionId("session-1"),
				carries: [],
				unread: true,
			}),
		});
		const workspace = localWorkspace(FOLDER);
		model.addWorkspace(workspace);
		const name = model.agentLabel(addAgent(workspace.id).id);
		const closing = (await closed.closedWorkspaceEntry(workspace.id))!;
		expect(closing.unread).toEqual([name]);
		expect(said()).toEqual([]);
		closed.rememberClosedEntry(closing);
		expect(said()).toEqual([
			{
				summary: `会話の記録を時間内に読み終えられないまま、「${name}」を閉じました。`,
				detail: expect.stringContaining("繰り返しか目標があった場合"),
			},
		]);
	});

	it("is never made of a session of DevHub's own, whose session is written down all the same", async () => {
		const { model, addAgent, written, closed } = world();
		const one = addAgent(model.scratchWorkspaceId);
		model.setAgentMeta(one.id, "purpose", "delivery");
		expect(await closed.closedAgentEntry(one.id)).toBeUndefined();
		expect(written).toEqual([
			{ agent: one.id, session: sessionId("session-1") },
		]);
	});

	it("is never made of Scratch, or of an Agent that is not open", async () => {
		const { model, closed } = world();
		expect(
			await closed.closedWorkspaceEntry(model.scratchWorkspaceId),
		).toBeUndefined();
		expect(await closed.closedAgentEntry(agentId(randomUUID()))).toBe(
			undefined,
		);
	});
});

describe("where an Agent was", () => {
	it("is on its entry, and it is asked for there again", async () => {
		const at: unknown[] = [];
		const { model, state, addAgent, closed } = world({
			askForAgent: async (start) => {
				at.push(start.at);
				return {
					id: agentId(randomUUID()),
					started: Promise.resolve({} as IntentOutcome),
				};
			},
		});
		const workspace = localWorkspace(FOLDER);
		model.addWorkspace(workspace);
		addAgent(workspace.id);
		const second = addAgent(workspace.id);
		addAgent(workspace.id);
		const { entry } = (await closed.closedAgentEntry(second.id))!;
		expect(entry).toMatchObject({ row: 1, tab: 1 });
		state.recently_closed = [entry];
		await closed.reopenClosed();
		expect(at).toEqual([{ row: 1, tab: 1 }]);
	});
});

describe("a closed page", () => {
	it("comes back in its Workspace where its tab was, the last closed first", async () => {
		const { model, state, pages, dispatched, closed } = world();
		const workspace = localWorkspace(FOLDER);
		model.addWorkspace(workspace);
		const file = { of: "editor", path: `${FOLDER}/a.ts` } as const;
		const shell = { of: "terminal", cwd: `${FOLDER}/src` } as const;
		closed.rememberPages(workspace.id, [{ page: file, label: "a.ts", tab: 2 }]);
		closed.rememberPages(workspace.id, [{ page: shell, label: "zsh", tab: 0 }]);
		await closed.reopenClosed();
		await closed.reopenClosed();
		expect(pages).toEqual([
			{ page: shell, tab: 0 },
			{ page: file, tab: 2 },
		]);
		expect(dispatched[0]).toMatchObject({
			context: { kind: "workspace", workspaceId: workspace.id },
		});
		expect(state.recently_closed).toEqual([]);
	});

	it("that is a web page is what an address there offers, and no other Workspace's", () => {
		const { model, closed } = world();
		const workspace = localWorkspace(FOLDER);
		const other = localWorkspace("/home/user/other");
		model.addWorkspace(workspace);
		model.addWorkspace(other);
		const web = (url: string) => ({
			page: { of: "browser", url } as const,
			label: "題",
		});
		closed.rememberPages(workspace.id, [
			web("https://a.test/"),
			{ page: { of: "terminal" }, label: "zsh" },
		]);
		closed.rememberPages(other.id, [web("https://b.test/")]);
		expect(closed.webPages(workspace.id)).toEqual([
			{ url: "https://a.test/", title: "題" },
		]);
	});

	it("is not begun anew when its file is gone; a terminal starts in the Workspace's folder", async () => {
		const { model, pages, said, closed } = world();
		const workspace = localWorkspace(FOLDER);
		model.addWorkspace(workspace);
		stat.mockResolvedValue("absent");
		closed.rememberPages(workspace.id, [
			{ page: { of: "terminal", cwd: "/gone" }, label: "zsh" },
			{ page: { of: "editor", path: "/gone/a.ts" }, label: "a.ts" },
		]);
		await closed.reopenClosed();
		await closed.reopenClosed();
		expect(pages).toEqual([{ page: { of: "terminal" }, tab: undefined }]);
		expect(said()[0]?.detail).toContain(
			"ファイルが削除されたか移動されています",
		);
	});
});

describe("a closed Workspace", () => {
	it("is opened again, its Agents started on their sessions, the first one shown, and leaves the stack", async () => {
		const { state, opened, started, dispatched, saves, said, closed, model } =
			world();
		state.recently_closed = [
			workspaceEntry(FOLDER, [
				agent("a", { agent_id: anAgentId("aaaa0000") }),
				agent("b", { named: true }),
			]),
		];
		await closed.reopenClosed();
		expect(opened).toEqual([FOLDER]);
		expect(started).toEqual([
			{ session: "session-a", name: undefined, context: undefined },
			{ session: "session-b", name: "b", context: undefined },
		]);
		const [first] = model.workspaces.flatMap((one) => one.agents);
		expect(dispatched).toEqual([
			{
				type: "select_context",
				context: { kind: "agent", agentId: first!.id },
			},
		]);
		// A link to the closed one leads to the one it became.
		expect(state.agent_aliases).toEqual([{ from: "aaaa0000", to: first!.id }]);
		expect(state.recently_closed).toEqual([]);
		expect(saves[0]).toBe(0);
		expect(said()).toEqual([]);
	});

	it("is focused when it is open, its Agents back on the stack, the first on top", async () => {
		const { model, state, opened, started, dispatched, closed } = world();
		const workspace = localWorkspace(FOLDER);
		model.addWorkspace(workspace);
		state.recently_closed = [workspaceEntry(FOLDER, [agent("a"), agent("b")])];
		await closed.reopenClosed();
		expect(opened).toEqual([]);
		expect(started).toEqual([]);
		expect(dispatched).toEqual([
			{
				type: "select_context",
				context: { kind: "workspace", workspaceId: workspace.id },
			},
		]);
		expect(
			state.recently_closed.map((one) =>
				one.kind === "agent" ? one.agent.display_name : one.kind,
			),
		).toEqual(["a", "b"]);
	});

	it("whose folder is gone is said, dropped, and not opened", async () => {
		const { state, opened, said, closed } = world();
		stat.mockResolvedValue("absent");
		state.recently_closed = [workspaceEntry(FOLDER), workspaceEntry("/other")];
		await closed.reopenClosed();
		expect(opened).toEqual([]);
		expect(state.recently_closed).toEqual([workspaceEntry("/other")]);
		expect(said()).toEqual([
			{
				summary: "閉じたものを元に戻せませんでした。",
				detail: `ワークスペース ~/app はもう開き直せないため、最近閉じた項目から外しました。フォルダが削除されたか移動されています。`,
			},
		]);
	});

	it("whose close deleted its worktree has it made again as it opens; one that cannot be is dropped, one its machine did not answer for is kept", async () => {
		const entry: ClosedEntryRecord = {
			kind: "workspace",
			closed_at: 1,
			place: { kind: "local", path: FOLDER },
			agents: [],
			worktree: { repository: "/home/user/clone", branch: "topic" },
		};
		const reopened = async (failure?: NamedFailure) => {
			stat.mockImplementation(async (path) =>
				path === FOLDER ? "absent" : "directory",
			);
			const at = world(
				failure === undefined
					? {}
					: { openFolder: () => Promise.reject(failure) },
			);
			at.state.recently_closed = [entry];
			await at.closed.reopenClosed();
			return at;
		};
		const made = await reopened();
		expect(made.opened).toEqual([FOLDER]);
		expect(made.wanted).toEqual([
			sessionWorktree("/home/user/clone", { path: FOLDER, branch: "topic" }),
		]);
		expect(made.state.recently_closed).toEqual([]);

		const never = await reopened(
			new NamedFailure(
				withDetail(errorWireAt("workspace_unavailable"), "the path is taken"),
			),
		);
		expect(never.state.recently_closed).toEqual([]);
		expect(never.said()[0]?.detail).toContain("the path is taken");

		const later = await reopened(
			new NamedFailure(errorWireAt("machine_unavailable")),
		);
		expect(later.state.recently_closed).toEqual([entry]);
	});

	it("whose machine does not answer keeps its place on the stack, and is tried again by the notice's button", async () => {
		const { state, notices, opened, said, closed } = world();
		stat.mockRejectedValueOnce(new Error("the host did not answer"));
		const entry = workspaceEntry(FOLDER);
		state.recently_closed = [entry, workspaceEntry("/other")];
		await closed.reopenClosed();
		expect(state.recently_closed).toEqual([entry, workspaceEntry("/other")]);
		expect(said()).toEqual([
			{
				summary: "閉じたものを元に戻せませんでした。",
				detail: "ワークスペース ~/app は最近閉じた項目に残っています。",
			},
		]);
		const [toast] = notices.board.toasts();
		const again =
			toast!.actions?.findIndex((one) => one.label === RETRY_LABEL) ?? -1;
		expect(again).toBeGreaterThanOrEqual(0);
		notices.board.act(toast!.id, again);
		await vi.waitFor(() => {
			expect(opened).toEqual([FOLDER]);
		});
		expect(state.recently_closed).toEqual([workspaceEntry("/other")]);
	});

	it("brings back what it can, and says which Agent did not come", async () => {
		const { state, started, said, closed } = world();
		present.mockImplementation(
			async (_at, _folder, session) => session !== "session-b",
		);
		state.recently_closed = [workspaceEntry(FOLDER, [agent("a"), agent("b")])];
		await closed.reopenClosed();
		expect(started.map((one) => one.session)).toEqual(["session-a"]);
		expect(said()).toHaveLength(1);
		expect(said()[0]?.detail).toContain("一部は戻りませんでした。「b」");
		expect(said()[0]?.detail).toContain("ワークスペース ~/app を");
		expect(said()[0]?.detail).not.toContain(FOLDER);
		expect(state.recently_closed).toEqual([]);
	});
});

describe("a closed Agent", () => {
	it("that has no session is refused before its folder is opened", async () => {
		const { state, opened, started, said, closed } = world();
		state.recently_closed = [
			agentEntry({
				profile_id: anAgentProfileId("codex"),
				profile_kind: "codex",
				display_name: "a",
			}),
		];
		await closed.reopenClosed();
		expect(opened).toEqual([]);
		expect(started).toEqual([]);
		expect(state.recently_closed).toEqual([]);
		expect(said()[0]?.detail).toContain("続ける会話がありません。");
	});

	it("that is a member of an open task goes on as that task's", async () => {
		const { state, tasks, started, closed } = world();
		tasks.push(
			{
				id: taskId(3),
				agents: [aTaskAgent({ agentId: anAgentId("other"), name: "a" })],
			},
			{
				id: taskId(4),
				agents: [
					aTaskAgent({
						agentId: anAgentId("before"),
						name: "a",
						sessions: [sessionId("session-a")],
					}),
				],
			},
		);
		state.recently_closed = [agentEntry(agent("a"))];
		await closed.reopenClosed();
		expect(started).toEqual([
			{
				session: "session-a",
				name: undefined,
				context: { role: "worker", task: 4 },
			},
		]);
	});

	it("whose profile is no longer in the settings is refused", async () => {
		const { state, started, said, closed } = world();
		state.recently_closed = [
			agentEntry(agent("a", { profile_id: anAgentProfileId("gone") })),
		];
		await closed.reopenClosed();
		expect(started).toEqual([]);
		expect(said()[0]?.detail).toContain("プロファイル「gone」");
	});
});

it("two quick presses bring back the newest and then the one before it", async () => {
	const { state, opened, closed } = world();
	state.recently_closed = [workspaceEntry("/one"), workspaceEntry("/two")];
	await Promise.all([closed.reopenClosed(), closed.reopenClosed()]);
	expect(opened).toEqual(["/one", "/two"]);
	expect(state.recently_closed).toEqual([]);
	// With nothing left the press does nothing.
	await closed.reopenClosed();
	expect(opened).toEqual(["/one", "/two"]);
});

describe("the list of what was closed", () => {
	it("is put up in the main window, and reopens the one chosen", async () => {
		const { state, opened, closed } = world();
		state.recently_closed = [workspaceEntry("/one"), workspaceEntry("/two")];
		chosen = 1;
		await closed.openRecentlyClosed();
		expect(shown).toEqual(["recently-closed"]);
		expect(opened).toEqual(["/two"]);
		expect(state.recently_closed).toEqual([workspaceEntry("/one")]);
	});

	it("put away reopens nothing", async () => {
		const { state, opened, closed } = world();
		state.recently_closed = [workspaceEntry("/one")];
		await closed.openRecentlyClosed();
		expect(opened).toEqual([]);
		expect(state.recently_closed).toHaveLength(1);
	});
});
