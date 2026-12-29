/**
 * The Agents of tasks that have stopped (`endedTaskAgents.ts`): what is asked
 * once as one stops, what the board is told is in the way, one gone on with
 * by the person, and its conversation read without its CLI.
 */

import { hushed } from "../../model/console.testKit.js";
import { anAgentProfileId } from "../../model/ids.testKit.js";
import { aTaskAgent } from "../../model/taskAgents.testKit.js";
import { agentAs } from "../../model/agents.testKit.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentId, sessionId } from "../../model/ids.js";
import { errorWireAt, NamedFailure } from "../../model/failure.js";
import { ResumeRefused } from "../../model/resumeObstacle.js";
import type { TaskAgent } from "../../model/taskAgents.js";
import type { EndedTaskAgentsPorts } from "./endedTaskAgents.js";
import { servicesWith } from "./lateServices.testKit.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { THIS_MACHINE } from "../../model/machineId.js";

const claudeHistory = vi.fn();
vi.mock("../agent/conversation/claude/history.js", async (original) => ({
	...(await original<
		typeof import("../agent/conversation/claude/history.js")
	>()),
	claudeHistory: (...asked: unknown[]): unknown => claudeHistory(...asked),
}));

const { EndedTaskAgents } = await import("./endedTaskAgents.js");

const WORKER = agentId("550e8400-e29b-41d4-a716-4466554400a0");
const OTHER = agentId("550e8400-e29b-41d4-a716-4466554400a1");
const SESSION = sessionId("550e8400-e29b-41d4-a716-4466554400c0");

const stopped = (more: Partial<TaskAgent> = {}): TaskAgent =>
	aTaskAgent({
		agentId: WORKER,
		name: "Worker",
		kind: "claude",
		profileId: anAgentProfileId("claude"),
		machine: THIS_MACHINE,
		folder: "/projects/app",
		sessions: [SESSION],
		...more,
	});
const WORKING = agentAs({ id: WORKER, name: "Worker" });
const OPEN = agentAs({ id: OTHER, name: "Worker" });
const PLACE = { machine: THIS_MACHINE, folder: "/projects/app" };

beforeEach(() => {
	vi.restoreAllMocks();
	claudeHistory.mockReset().mockResolvedValue([]);
});

/** One task whose agent is `agent`, stopped; `ports`: what else answers. */
function world(
	agent: TaskAgent = stopped(),
	ports: Partial<EndedTaskAgentsPorts> = {},
) {
	const orchestrator = {
		tasks: { resumeTarget: (): unknown => ({ agent }) },
		members: {
			setResumeObstacles: vi.fn(),
			agentsOf: () => [{ record: agent, resumable: true }],
		},
	};
	const tasks = {
		tasks: () => [{ agents: [agent] }],
		observe: vi.fn((): readonly TaskAgent[] => [agent]),
		folderGone: vi.fn(),
		sessionGone: vi.fn(),
	};
	const said: BoardNotice[] = [];
	const arrive = vi.fn();
	const taskAgentObstacle = vi.fn(() => undefined as unknown);
	const agents = new EndedTaskAgents({
		services: servicesWith({
			orchestrator,
			tasks,
		}),
		notices: noticesInto(said),
		feed: {
			openAgentIds: () => new Set([OTHER]),
			workAgents: () => [WORKING, OPEN],
			placeOf: () => PLACE,
		},
		folders: fakeOf<EndedTaskAgentsPorts["folders"]>("ResumeFolders", {
			folderObstacle: async () => undefined,
			taskAgentObstacle,
		}),
		profiles: fakeOf<EndedTaskAgentsPorts["profiles"]>("AgentProfiles", {
			configured: () => ({}),
			forSessions: async () => ({ runtime: {}, profile: {} }),
		}),
		sessionKept: async () => true,
		resumeTaskAgent: async () => OTHER,
		arrive,
		...ports,
	});
	return { agents, orchestrator, tasks, said, arrive, taskAgentObstacle };
}

describe("a task's agent that stops", () => {
	it("is asked once what its folder is and whether its CLI keeps its session, and the board is told", async () => {
		const sessionKept = vi.fn(async () => false);
		const { agents, orchestrator, tasks } = world(stopped(), { sessionKept });
		agents.observe();
		await vi.waitFor(() => {
			expect(orchestrator.members.setResumeObstacles).toHaveBeenCalledTimes(1);
		});
		expect(tasks.observe).toHaveBeenCalledExactlyOnceWith(
			[WORKING, OPEN],
			expect.any(Function),
			expect.any(Number),
			new Set([OTHER]),
		);
		expect(tasks.folderGone).toHaveBeenCalledExactlyOnceWith(
			WORKER,
			"/projects/app",
			undefined,
		);
		expect(sessionKept).toHaveBeenCalledExactlyOnceWith(
			{ machine: "local", root: "/projects/app" },
			"claude",
			SESSION,
		);
		expect(tasks.sessionGone).toHaveBeenCalledExactlyOnceWith(WORKER, SESSION);
	});

	it("whose machine does not answer keeps its record as it was, and the log says why", async () => {
		const warned = hushed("warn");
		const { agents, orchestrator, tasks } = world(stopped(), {
			sessionKept: () => Promise.reject(new Error("no answer")),
		});
		agents.observe();
		await vi.waitFor(() => {
			expect(orchestrator.members.setResumeObstacles).toHaveBeenCalledTimes(1);
		});
		expect(tasks.sessionGone).not.toHaveBeenCalled();
		expect(String(warned.mock.calls[0]?.[0])).toContain("no answer");
	});

	it("as it closes is brought up to date before it goes", () => {
		const { agents, tasks } = world();
		tasks.observe.mockReturnValue([]);
		agents.closed(WORKER);
		expect(tasks.observe).toHaveBeenCalledExactlyOnceWith(
			[WORKING, OPEN],
			expect.any(Function),
			expect.any(Number),
			new Set([OTHER]),
		);
		agents.closed(agentId("550e8400-e29b-41d4-a716-4466554400a9"));
		expect(tasks.observe).toHaveBeenCalledTimes(1);
	});
});

describe("what is in the way of going on with one", () => {
	it("is read from its record, and put on the board by its id", () => {
		const obstacle = { kind: "no_session", agent: "Worker" };
		const { agents, orchestrator, taskAgentObstacle } = world(
			stopped({ sessionGone: SESSION }),
		);
		taskAgentObstacle.mockReturnValue(obstacle);
		agents.refresh();
		expect(taskAgentObstacle).toHaveBeenCalledExactlyOnceWith(
			stopped({ sessionGone: SESSION }),
		);
		expect(
			orchestrator.members.setResumeObstacles,
		).toHaveBeenCalledExactlyOnceWith(new Map([[WORKER, obstacle]]));
	});
});

describe("one the person goes on with", () => {
	it("is shown once it runs", async () => {
		const resumeTaskAgent = vi.fn(async () => OTHER);
		const { agents, arrive } = world(stopped(), { resumeTaskAgent });
		expect(await agents.resume(WORKER)).toBe(OTHER);
		expect(resumeTaskAgent).toHaveBeenCalledExactlyOnceWith(WORKER);
		expect(arrive).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				type: "select_context",
				context: { kind: "agent", agentId: OTHER },
			}),
		);
	});

	it("and cannot is said once in the person's words, and nothing is shown; the board follows the record the resume wrote, not a re-read here", async () => {
		const { agents, said, arrive, orchestrator } = world(stopped(), {
			resumeTaskAgent: () =>
				Promise.reject(
					new ResumeRefused(
						{ kind: "clone_unknown", folder: "/src/app_128", clones: [] },
						"%1's agent ran in /src/app_128, which no longer exists, and it is not a worktree of a clone DevHub can find",
					),
				),
		});
		expect(await agents.resume(WORKER)).toBeUndefined();
		expect(said).toEqual([
			{
				summary: "このセッションを続けられません。",
				detail:
					"ワークツリー app_128 は削除済みで、作り直す元のリポジトリが見つかりません。元のリポジトリをワークスペースとして開くと再開できます。",
				technical:
					"%1's agent ran in /src/app_128, which no longer exists, and it is not a worktree of a clone DevHub can find",
			},
		]);
		expect(arrive).not.toHaveBeenCalled();
		expect(orchestrator.members.setResumeObstacles).not.toHaveBeenCalled();
	});

	it("and a machine or the CLI refuses is said in its own words", async () => {
		const wire = errorWireAt("workspace_unavailable");
		const { agents, said } = world(stopped(), {
			resumeTaskAgent: () => Promise.reject(new NamedFailure(wire)),
		});
		expect(await agents.resume(WORKER)).toBeUndefined();
		expect(said.map((one) => one.summary)).toEqual([wire.summary]);
	});

	it("and fails for any other reason is left to whoever asked", async () => {
		const { agents, said } = world(stopped(), {
			resumeTaskAgent: () =>
				Promise.reject(new Error("the machine did not answer")),
		});
		await expect(agents.resume(WORKER)).rejects.toThrow(
			"the machine did not answer",
		);
		expect(said).toEqual([]);
	});
});

describe("the conversation of one", () => {
	it("is read from what Claude kept, in the folder it ran in", async () => {
		const { agents } = world();
		expect(await agents.conversation(WORKER)).toMatchObject({ kind: "events" });
		expect(claudeHistory).toHaveBeenCalledExactlyOnceWith(
			{ runtime: {}, profile: {} },
			"/projects/app",
			SESSION,
		);
	});

	it.each([
		["one that ran no session", stopped({ sessions: [] }), "残っていません"],
		["one of Codex's", stopped({ kind: "codex" }), "Codex の会話"],
	])(
		"is said to be unreadable, never drawn empty: %s",
		async (_, agent, why) => {
			const { agents } = world(agent);
			expect(await agents.conversation(WORKER)).toEqual({
				kind: "unreadable",
				reason: expect.stringContaining(why) as unknown,
			});
			expect(claudeHistory).not.toHaveBeenCalled();
		},
	);

	it("is refused in words of one that runs, and of an Agent no task has", async () => {
		const { agents, orchestrator } = world();
		orchestrator.tasks.resumeTarget = () => ({
			agent: stopped(),
			live: WORKER,
		});
		await expect(agents.conversation(WORKER)).rejects.toThrow("動いています");
		orchestrator.tasks.resumeTarget = () => undefined;
		await expect(agents.conversation(WORKER)).rejects.toThrow(
			"どのタスクのエージェントでもありません",
		);
	});
});
