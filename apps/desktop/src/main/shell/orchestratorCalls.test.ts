/**
 * What the pages ask of the Orchestrator (`orchestratorCalls.ts`): what is
 * refused before it is reached, and what reaches it, or the part beside it.
 */

import type { TaskId } from "../../model/orchestrationIds.js";
import { anAct } from "../questions/questions.testKit.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ESCALATION_EMBED_CALLS } from "../../ipc/escalationEmbeds.js";
import { ORCHESTRATOR_CALLS } from "../../ipc/orchestrator.js";
import {
	EMPTY_BOARD,
	type GitHubStatusWire,
	ORCHESTRATOR_BOARD_CALLS,
} from "../../ipc/orchestratorBoard.js";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { agentId } from "../../model/ids.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import type { PageIpc } from "../pageIpc.js";
import { toDomainProfile } from "./domainProfile.js";
import { servicesWith } from "./lateServices.testKit.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import {
	answerOrchestratorCalls,
	type OrchestratorCallParts,
} from "./orchestratorCalls.js";
import { fakeOf } from "../../model/fake.testKit.js";

const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400a0");

afterEach(() => {
	vi.restoreAllMocks();
});

const GITHUB: GitHubStatusWire = { state: "active", boards: [], assigned: 3 };

function world(ports: Partial<OrchestratorCallParts> = {}) {
	const handlers = new Map<
		string,
		(event: unknown, ...given: unknown[]) => unknown
	>();
	const answer = (
		channel: string,
		handler: (event: unknown, ...given: unknown[]) => unknown,
	) => {
		handlers.set(channel, handler);
	};
	const model = scratchModel();
	addRunningAgent(
		model,
		model.scratchWorkspaceId,
		AGENT,
		toDomainProfile({
			id: "claude",
			display_name: "Claude",
			kind: "claude",
			command: "claude",
			args: [],
			env: {},
		}),
	);
	const orchestrator = {
		board: { wire: () => ({ ...EMPTY_BOARD, revision: 4 }) },
		troubles: { handleTrouble: vi.fn() },
		answers: { give: vi.fn(async () => undefined) },
		directTalk: { setDirectTalk: vi.fn() },
		leaderTurns: {
			forkList: (): readonly unknown[] => [
				{ key: "fork-1", label: "テスト", person: true },
				{ key: "fork-2", label: "点検", person: false },
			],
			dropFork: vi.fn(),
			request: vi.fn(),
		},
		tasks: { moveTaskFromGraph: vi.fn() },
		modes: { setMode: vi.fn() },
		flushStore: vi.fn(),
	};
	const said: BoardNotice[] = [];
	const did = vi.fn();
	const picked = vi.fn(async () => "keep");
	const setGrant = vi.fn();
	const dispatched = vi.fn(async () => undefined);
	answerOrchestratorCalls(
		fakeOf<Pick<PageIpc, "handle" | "on">>("PageIpc", {
			handle: answer,
			on: answer,
		}),
		fakeOf<OrchestratorCallParts>("OrchestratorCallParts", {
			model: () => model,
			services: servicesWith({ orchestrator }),
			browsers: { agents: { setGrant } },
			drafts: {
				isEmpty: () => true,
				carried: async (_: unknown, act: () => unknown) => act(),
			},
			notices: noticesInto(said),
			operations: { dispatch: dispatched },
			questions: { act: () => anAct(), pick: picked },
			endedTaskAgents: {
				resume: async (id: string) => {
					did("resume", id);
					return id;
				},
				conversation: async () => ({ kind: "events", events: [] }),
			},
			orchestratorHome: {
				startAsSet: async () => did("start"),
				restart: async (clean: boolean) => did("restart", clean),
			},
			finishedWork: {
				taskWorktreeRoots: async () => [],
				deleteTask: async (task: TaskId, worktree: boolean) =>
					did("delete", task, worktree),
			},
			extensionCommands: { runTaskCommand: async () => undefined },
			githubStatus: { wire: () => GITHUB },
			bringToFront: () => did("front"),
			...ports,
		}),
	);
	/** A page's call, by its channel; a refusal rejects, whenever it is made. */
	const ask = async (
		{ channel }: { readonly channel: string },
		...given: unknown[]
	) => handlers.get(channel)!({ sender: undefined }, ...given);
	/** What a page that begins to listen to a state is told. */
	const stands = (state: "onOrchestratorBoard" | "onGitHubStatus"): unknown => {
		const { channel } = ORCHESTRATOR_BOARD_CALLS[state];
		const send = vi.fn();
		handlers.get(channel)!({ sender: { send, on: vi.fn(), once: vi.fn() } });
		expect(send).toHaveBeenCalledTimes(1);
		return send.mock.lastCall?.[1] as unknown;
	};
	return {
		model,
		stands,
		orchestrator,
		said,
		did,
		picked,
		setGrant,
		dispatched,
		ask,
	};
}

describe("the board", () => {
	it("is the Orchestrator's", () => {
		const board = "onOrchestratorBoard";
		expect(world().stands(board)).toEqual({ ...EMPTY_BOARD, revision: 4 });
	});

	it("has GitHub's status beside it, never in it", () => {
		expect(world().stands("onGitHubStatus")).toBe(GITHUB);
	});
});

describe("an act on the Orchestrator", () => {
	it("reaches it as the page gave it, and is refused before it when it names nothing", async () => {
		const { orchestrator, ask } = world();
		await ask(ORCHESTRATOR_CALLS.moveOrchestratorTask, 4, 7, true);
		expect(
			orchestrator.tasks.moveTaskFromGraph,
		).toHaveBeenCalledExactlyOnceWith(4, 7, true);
		await expect(
			ask(ORCHESTRATOR_CALLS.moveOrchestratorTask, 4, "7", true),
		).rejects.toThrow();
		expect(orchestrator.tasks.moveTaskFromGraph).toHaveBeenCalledTimes(1);

		await ask(ORCHESTRATOR_CALLS.sendOrchestratorRequest, "  確認して ");
		expect(orchestrator.leaderTurns.request).toHaveBeenCalledExactlyOnceWith(
			"確認して",
		);
		await expect(
			ask(ORCHESTRATOR_CALLS.sendOrchestratorRequest, "  "),
		).rejects.toThrow();
		await expect(
			ask(ORCHESTRATOR_CALLS.setOrchestratorMode, "loud"),
		).rejects.toThrow();
		expect(orchestrator.modes.setMode).not.toHaveBeenCalled();
	});

	it("is on disk before the page is answered: the person says it once", async () => {
		const { orchestrator, ask } = world();
		const order: string[] = [];
		orchestrator.answers.give.mockImplementation(async () => {
			await Promise.resolve();
			order.push("answered");
			return undefined;
		});
		orchestrator.flushStore.mockImplementation(() => order.push("written"));
		await ask(ORCHESTRATOR_CALLS.answerEscalation, 3, "はい");
		expect(order).toEqual(["answered", "written"]);
		// One that fails half way has written its part of it too.
		orchestrator.answers.give.mockRejectedValue(new Error("half way"));
		await expect(
			ask(ORCHESTRATOR_CALLS.answerEscalation, 3, "はい"),
		).rejects.toThrow("half way");
		expect(order).toEqual(["answered", "written", "written"]);
	});

	it("answers an escalation with the person's words, a choice and pictures only when given", async () => {
		const { orchestrator, ask } = world();
		await ask(ORCHESTRATOR_CALLS.answerEscalation, 3, "はい");
		expect(orchestrator.answers.give).toHaveBeenCalledTimes(1);
		expect(orchestrator.answers.give.mock.lastCall?.slice(0, 3)).toEqual([
			3,
			"はい",
			undefined,
		]);
		await expect(
			ask(ORCHESTRATOR_CALLS.answerEscalation, 3, undefined),
		).rejects.toThrow();
		expect(orchestrator.answers.give).toHaveBeenCalledTimes(1);
	});

	it("on a fork with the person's own words is asked about first; without them it is not", async () => {
		const { orchestrator, picked, ask } = world();
		await ask(ORCHESTRATOR_CALLS.dropOrchestratorFork, "fork-1");
		expect(orchestrator.leaderTurns.dropFork).not.toHaveBeenCalled();
		picked.mockResolvedValue("withdraw");
		await ask(ORCHESTRATOR_CALLS.dropOrchestratorFork, "fork-1");
		expect(orchestrator.leaderTurns.dropFork).toHaveBeenLastCalledWith(
			"fork-1",
			true,
		);
		await ask(ORCHESTRATOR_CALLS.dropOrchestratorFork, "fork-2");
		expect(orchestrator.leaderTurns.dropFork).toHaveBeenLastCalledWith(
			"fork-2",
			false,
		);
		expect(picked).toHaveBeenCalledTimes(2);
	});
});

describe("direct talk ended from the board", () => {
	it("says that words typed and not sent are still there, with a way to them", async () => {
		const { orchestrator, model, said, did, dispatched, ask } = world({
			drafts: { isEmpty: () => false, carried: async (_, act) => await act() },
		});
		await ask(ORCHESTRATOR_CALLS.endDirectTalk, AGENT);
		expect(
			orchestrator.directTalk.setDirectTalk,
		).toHaveBeenCalledExactlyOnceWith(AGENT, false);
		expect(said).toHaveLength(1);
		expect(said[0]?.summary).toContain(model.agentLabel(AGENT));
		await said[0]?.actions?.[0]?.run();
		expect(dispatched).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				type: "select_context",
				context: { kind: "agent", agentId: AGENT },
			}),
		);
		await vi.waitFor(() => {
			expect(did).toHaveBeenCalledWith("front");
		});
	});

	it("says nothing when nothing was typed", async () => {
		const { said, ask } = world();
		await ask(ORCHESTRATOR_CALLS.endDirectTalk, AGENT);
		expect(said).toEqual([]);
	});
});

describe("an Agent's access from the status bar", () => {
	it("is set for one of the Workspace's own Agents, and only a grant the phone may set", async () => {
		const { model, setGrant, ask } = world();
		const change = (more: Record<string, unknown> = {}) => ({
			agentId: AGENT,
			grant: "private",
			on: true,
			...more,
		});
		const scratch = model.scratchWorkspaceId;
		await ask(ORCHESTRATOR_CALLS.setAgentAccess, scratch, change());
		expect(setGrant).toHaveBeenCalledExactlyOnceWith(AGENT, "private", true);

		const gone = agentId("550e8400-e29b-41d4-a716-4466554400a9");
		await expect(
			ask(
				ORCHESTRATOR_CALLS.setAgentAccess,
				scratch,
				change({ agentId: gone }),
			),
		).rejects.toThrow("the agent is not in the workspace");
		await expect(
			ask(
				ORCHESTRATOR_CALLS.setAgentAccess,
				"550e8400-e29b-41d4-a716-4466554400c9",
				change(),
			),
		).rejects.toThrow("もう開いていません");
		await expect(
			ask(ORCHESTRATOR_CALLS.setAgentAccess, scratch, change({ on: "yes" })),
		).rejects.toThrow();
		expect(setGrant).toHaveBeenCalledTimes(1);
	});
});

describe("the files an escalation's words name", () => {
	it("are asked for as a list of paths, in a folder or in none", async () => {
		const { ask } = world();
		expect(
			await ask(ESCALATION_EMBED_CALLS.resolveEscalationPaths, undefined, []),
		).toEqual([]);
		await expect(
			ask(ESCALATION_EMBED_CALLS.resolveEscalationPaths, 1, []),
		).rejects.toThrow("cwd is not text");
		await expect(
			ask(ESCALATION_EMBED_CALLS.resolveEscalationPaths, undefined, [1]),
		).rejects.toThrow("paths[0] is not text");
	});
});
