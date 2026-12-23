/**
 * What the orchestrator's service is given of the rest of DevHub
 * (`orchestratorFeed.ts`), over a real model: which Agents are its tasks'
 * work — a terminal never is the orchestrator's (`model/turns.ts`,
 * `turnReadable`) — and when it is told again. How the service reads them is
 * `orchestrator/orchestratorService.test.ts`'s, and what is asked of GitHub
 * `orchestrator/githubItems.test.ts`'s.
 */

import { heardOf } from "../pageStates.testKit.js";
import { knownItem } from "../../model/github.testKit.js";
import { GitHubItemKeeper } from "./githubItemKeeper.js";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ORCHESTRATOR_BOARD_CALLS } from "../../ipc/orchestratorBoard.js";
import type { RepositoryStatusWire } from "../../ipc/repositoryStatus.js";
import { addRunningAgent } from "../../model/agents.testKit.js";
import type { Config } from "../../model/config.js";
import {
	AgentProfile,
	type AgentPresentation,
} from "../../model/agentProfile.js";
import {
	agentId,
	agentProfileId,
	type AgentId,
	workspaceId,
	type SessionId,
	sessionId,
} from "../../model/ids.js";
import { operationId, type UserIntent } from "../../model/intents.js";
import { DEFAULT_ORCHESTRATOR } from "../../model/config.testKit.js";
import { bothRead } from "../../model/refusal.js";
import {
	coordinatorFor,
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { TaskStore } from "../orchestrator/taskStore.js";
import { noteGitHubCall, resetGitHubBudgets } from "./githubHttp.js";
import { servicesWith } from "./lateServices.testKit.js";
import { quietNotices } from "./notices.testKit.js";
import {
	OrchestratorFeed,
	type OrchestratorFeedPorts,
} from "./orchestratorFeed.js";
import { PollCadence } from "./pollCadence.js";

const CLAUDE = AgentProfile.create(
	agentProfileId("claude"),
	"Claude",
	"claude",
	"claude",
);
/** The person's own command: a terminal. */
const MINE = AgentProfile.create(
	agentProfileId("mine"),
	"Mine",
	"custom",
	"my-agent",
);
const profileOf = (presentation: AgentPresentation) =>
	presentation === "gui" ? CLAUDE : MINE;
const id = (n: number) =>
	agentId(
		`550e8400-e29b-41d4-a716-4466554400${n.toString(16).padStart(2, "0")}`,
	);

/** The Orchestrator before anyone started it. */
const NO_ORCHESTRATOR = {
	orchestrator: { orchestratorAgentId: undefined, observe: () => undefined },
};

/** The Workspace every Agent here runs in. */
const PROJECT = workspaceId("550e8400-e29b-41d4-a716-4466554400ff");

/**
 * A model with one Workspace and an Agent per `agents` entry. One managed
 * terminal is as a record kept from before reads it: the model refuses to
 * make one (`Agent.setManaged`).
 */
function world(
	agents: readonly {
		readonly id: AgentId;
		readonly presentation: AgentPresentation;
		readonly managed?: boolean;
	}[],
	options: {
		/** The session each agent runs; absent, one of its own. */
		readonly sessions?: Map<string, SessionId>;
		/** The services asked; absent, an Orchestrator that has not been started. */
		readonly services?: Parameters<typeof servicesWith>[0];
		readonly dispatch?: OrchestratorFeedPorts["dispatch"];
		readonly ports?: Partial<OrchestratorFeedPorts>;
	} = {},
) {
	const model = scratchModel();
	const coordinator = coordinatorFor(model);
	model.addWorkspace(localWorkspace("/dev/project", PROJECT));
	for (const one of agents) {
		addRunningAgent(model, PROJECT, one.id, profileOf(one.presentation));
		if (one.managed === true)
			(
				model.agent(one.id) as unknown as { managedValue: boolean }
			).managedValue = true;
		const session = options.sessions
			? options.sessions.get(one.id)
			: sessionId(`session-${one.id.slice(-2)}`);
		if (session !== undefined) model.setAgentSession(one.id, session);
	}
	const dispatched: UserIntent[] = [];
	const applied: UserIntent[] = [];
	const logs: string[] = [];
	const log = vi.spyOn(console, "log").mockImplementation((line: string) => {
		logs.push(line);
	});
	const feed = new OrchestratorFeed({
		items: new GitHubItemKeeper(),
		services: servicesWith(options.services ?? NO_ORCHESTRATOR),
		model: () => model,
		config: () =>
			({
				orchestrator: { github: DEFAULT_ORCHESTRATOR.github },
			}) as unknown as Config,
		apply: (intent) => {
			applied.push(intent);
			coordinator.dispatchUser(intent, operationId(randomUUID()));
		},
		dispatch:
			options.dispatch ??
			((intent) => {
				dispatched.push(intent);
				if (intent.type === "set_agent_managed")
					model.setAgentManaged(intent.agentId, intent.managed);
				return Promise.resolve({ kind: "applied" });
			}),
		notices: quietNotices(),
		sessionMeta: () => ({
			modelOf: () => undefined,
		}),
		repositories: () => ({ workspaces: [] }),
		environment: () => Promise.resolve({}),
		pace: new PollCadence(),
		syncRoot: () => undefined,
		...options.ports,
	});
	return {
		model,
		feed,
		dispatched,
		applied,
		logs,
		done: () => log.mockRestore(),
	};
}

/** The Orchestrator, told what became of an adoption: nothing of it is looked at. */
const ORCHESTRATOR = {
	orchestratorAgentId: undefined,
	board: {
		adoptionTried: () => undefined,
		adoptionDone: () => undefined,
		adoptionFailed: () => true,
	},
	modes: { noteLine: () => undefined },
};

function storeBinding(agent: AgentId): TaskStore {
	const store = TaskStore.inMemory();
	const task = store.createTask({ title: "移行" }, 1);
	store.bind(task.id, [{ agentId: agent, name: "w" }], 1, "primary");
	return store;
}

describe("which open Agents are its tasks' work", () => {
	it("takes a managed terminal no open task binds out of management on launch, said; one bound stays, said", async () => {
		const free = id(1);
		const bound = id(2);
		const gui = id(3);
		const { model, dispatched, logs, feed, done } = world(
			[
				{ id: free, presentation: "tui", managed: true },
				{ id: bound, presentation: "tui", managed: true },
				{ id: gui, presentation: "gui", managed: true },
			],
			{ services: { orchestrator: ORCHESTRATOR } },
		);
		feed.releaseTerminalAgents(storeBinding(bound));
		await Promise.resolve();
		expect(dispatched).toEqual([
			{ type: "set_agent_managed", agentId: free, managed: false },
		]);
		expect(model.agent(free)?.managed).toBe(false);
		expect(model.agent(bound)?.managed).toBe(true);
		expect(model.agent(gui)?.managed).toBe(true);
		expect(logs).toEqual([
			expect.stringMatching(
				/is a terminal bound to an open task: its task waits until a GUI agent takes it/u,
			),
			expect.stringMatching(
				/is a terminal kept under the orchestrator's management: taken out of it/u,
			),
		]);
		done();
	});

	// Its task waits on the board meanwhile, level (ターミナルのエージェント):
	// orchestratorService.test.ts, "bound from before, holds its task 待機".
	it("does not adopt a terminal bound to an open task, however many saves", async () => {
		const terminal = id(1);
		const gui = id(2);
		const { dispatched, feed, done } = world(
			[
				{ id: terminal, presentation: "tui" },
				{ id: gui, presentation: "gui" },
			],
			{ services: { orchestrator: ORCHESTRATOR } },
		);
		const store = storeBinding(terminal);
		store.bind(
			store.tasks()[0]!.id,
			[{ agentId: gui, name: "g" }],
			2,
			"primary",
		);
		feed.adoptTaskAgents(store);
		feed.adoptTaskAgents(store);
		await Promise.resolve();
		expect(dispatched).toEqual([
			{ type: "set_agent_managed", agentId: gui, managed: true },
		]);
		done();
	});

	it("follows managed GUI agents alone: no other, and no terminal, though a task's record names it", () => {
		const terminal = id(1);
		const managed = id(2);
		const person = id(3);
		const loose = id(4);
		const { feed, done } = world(
			[
				{ id: terminal, presentation: "tui" },
				{ id: managed, presentation: "gui", managed: true },
				{ id: person, presentation: "gui" },
				{ id: loose, presentation: "tui" },
			],
			{
				services: { tasks: storeBinding(terminal), orchestrator: ORCHESTRATOR },
			},
		);
		expect(feed.workAgents().map((one) => [one.id, one.session])).toEqual([
			[managed, "session-02"],
		]);
		done();
	});

	it("goes on with a task's session from one agent to the next: not while the one its record names is open, but once it closes; taken out, put back by the next save; a past session resumed is not taken", async () => {
		const first = id(1);
		const back = id(3);
		const past = id(4);
		const later = id(5);
		const sessions = new Map<string, SessionId>([[first, sessionId("S")]]);
		const store = storeBinding(first);
		const { model, dispatched, feed, done } = world(
			[{ id: first, presentation: "gui", managed: true }],
			{ sessions, services: { tasks: store, orchestrator: ORCHESTRATOR } },
		);
		const open = (agent: AgentId, session: SessionId) => {
			addRunningAgent(model, PROJECT, agent, CLAUDE);
			model.setAgentSession(agent, session);
		};
		/** A save: adoption, then the store's reading of who works (`TaskStore.observe`). */
		const save = async () => {
			feed.adoptTaskAgents(store);
			await Promise.resolve();
			store.observe(
				feed.workAgents(),
				(agent) => feed.placeOf(agent),
				Date.now(),
				feed.openAgentIds(),
			);
		};
		const named = () =>
			store
				.task(store.tasks()[0]!.id)!
				.agents.map(
					(one) =>
						`${one.agentId}${one.stoppedAt === undefined ? "" : " stopped"}`,
				);
		await save();
		expect(store.tasks()[0]!.agents[0]!.sessions).toEqual(["S"]);
		// Another agent on S while the one named is open: not taken.
		open(back, sessionId("S"));
		await save();
		await save();
		expect(dispatched).toEqual([]);
		expect(named()).toEqual([first]);
		// The one named closes: the other on S is the orchestrator's, and the
		// record takes it.
		model.agentExited(first);
		await save();
		await save();
		expect(dispatched).toEqual([
			{ type: "set_agent_managed", agentId: back, managed: true },
		]);
		expect(named()).toEqual([back]);
		// It goes on to a new session; taken out of management (by DevHub's
		// own release), a record naming it puts it back on the next save: a
		// task's member is the orchestrator's.
		model.setAgentSession(back, sessionId("S2"));
		await save();
		expect(store.tasks()[0]!.agents[0]!.sessions).toEqual(["S", "S2"]);
		model.setAgentManaged(back, false);
		dispatched.length = 0;
		await save();
		expect(dispatched).toEqual([
			{ type: "set_agent_managed", agentId: back, managed: true },
		]);
		model.setAgentManaged(back, true);
		dispatched.length = 0;
		await save();
		expect(dispatched).toEqual([]);
		// Gone, an agent on the record's past session is not taken; one
		// on the session it resumes is.
		model.agentExited(back);
		open(past, sessionId("S"));
		await save();
		await save();
		expect(dispatched).toEqual([]);
		open(later, sessionId("S2"));
		await save();
		expect(dispatched).toEqual([
			{ type: "set_agent_managed", agentId: later, managed: true },
		]);
		done();
	});

	it("says once a failure, in the log and in orchestrator events, that an agent could not be put under management, however many saves try; again once it failed anew", async () => {
		const gui = id(1);
		const notes: string[] = [];
		const failing = new Map<string, string>();
		const orchestrator = {
			orchestratorAgentId: undefined,
			modes: { noteLine: (type: string) => notes.push(type) },
			board: {
				adoptionFailed: (agentId: string, why: string) => {
					const fresh = !failing.has(agentId);
					failing.set(agentId, why);
					return fresh;
				},
				adoptionTried: (tried: ReadonlySet<string>) => {
					for (const agentId of [...failing.keys()])
						if (!tried.has(agentId)) failing.delete(agentId);
				},
				adoptionDone: (agentId: string) => failing.delete(agentId),
			},
		};
		let refuse = true;
		const { feed, done } = world([{ id: gui, presentation: "gui" }], {
			services: { orchestrator },
			dispatch: () =>
				refuse
					? Promise.reject(new Error("refused"))
					: Promise.resolve({ kind: "applied" }),
		});
		const warnings: string[] = [];
		const warn = vi
			.spyOn(console, "warn")
			.mockImplementation((line: string) => {
				warnings.push(line);
			});
		const store = storeBinding(gui);
		const saves = async (n: number) => {
			for (let save = 0; save < n; save++) {
				feed.adoptTaskAgents(store);
				await new Promise((settle) => setTimeout(settle, 0));
			}
		};
		await saves(3);
		const said =
			/could not be put under the orchestrator's management: refused/u;
		expect(warnings).toEqual([expect.stringMatching(said)]);
		expect(notes).toEqual(["agent_adopt_failed"]);
		// It stands for its row while it fails, and while the agent is still
		// unmanaged work.
		expect([...failing]).toEqual([[gui, "refused"]]);
		// Done once: the failure goes; a new one is said again.
		refuse = false;
		await saves(1);
		expect(failing.size).toBe(0);
		refuse = true;
		await saves(2);
		expect(warnings).toEqual([
			expect.stringMatching(said),
			expect.stringMatching(said),
		]);
		expect(notes).toEqual(["agent_adopt_failed", "agent_adopt_failed"]);
		warn.mockRestore();
		done();
	});
});

describe("what it is given of each Agent", () => {
	it("is what the Agent asks in its browser, its session, and its Workspace's branch and pull request", () => {
		const gui = id(1);
		const pull = knownItem("https://github.com/acme/web/pull/12");
		const { feed, done } = world(
			[{ id: gui, presentation: "gui", managed: true }],
			{
				services: { tasks: TaskStore.inMemory(), orchestrator: ORCHESTRATOR },
				ports: {
					repositories: () =>
						({
							workspaces: [
								{
									workspaceId: PROJECT,
									branch: "feature/12",
									pullRequest: pull,
								},
							],
						}) as unknown as RepositoryStatusWire,
				},
			},
		);
		const [agent] = feed.workAgents();
		expect(agent?.id).toBe(gui);
		expect(feed.placeOf(agent!)).toEqual({
			branch: "feature/12",
			folder: "/dev/project",
			machine: "local",
		});
		expect(feed.workspaceToken(PROJECT)).toBe("project");
		expect(feed.workspacePull(PROJECT)).toBe(pull);
		done();
	});
});

describe("when it is told again", () => {
	// Nothing is asked of GitHub: its first poll is a timer that never fires.
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	function told(orchestratorAgentId: AgentId | undefined) {
		const seen = { observed: 0, published: 0 };
		const orchestrator = {
			...ORCHESTRATOR,
			orchestratorAgentId: orchestratorAgentId as string | undefined,
			observe: () => {
				seen.observed += 1;
			},
			board: {
				...ORCHESTRATOR.board,
				publish: () => {
					seen.published += 1;
				},
			},
			leaderTurns: { release: () => undefined },
			cardReads: { taskItemLinks: () => [] },
		};
		return { seen, orchestrator };
	}

	it("has the model's Orchestrator row follow the Agent it names, one move for the projections in between", async () => {
		const gui = id(1);
		const { seen, orchestrator } = told(gui);
		const { feed, model, applied, done } = world(
			[{ id: gui, presentation: "gui" }],
			{ services: { orchestrator } },
		);
		feed.sync();
		feed.sync();
		expect(model.orchestratorAgentId).toBeUndefined();
		await Promise.resolve();
		expect(applied).toEqual([{ type: "orchestrator_assigned", agentId: gui }]);
		expect(model.orchestratorAgentId).toBe(gui);
		expect(seen.observed).toBe(2);
		orchestrator.orchestratorAgentId = undefined;
		feed.sync();
		await Promise.resolve();
		expect(model.orchestratorAgentId).toBeUndefined();
		feed.stop();
		done();
	});

	it("reads a burst of projections once, at its end", async () => {
		const { seen, orchestrator } = told(undefined);
		const { feed, done } = world([], { services: { orchestrator } });
		feed.syncSoon();
		feed.syncSoon();
		expect(seen.observed).toBe(0);
		await new Promise((resolve) => setImmediate(resolve));
		expect(seen.observed).toBe(1);
		done();
	});

	it("follows GitHub while an orchestrator runs, and no longer once stopped", () => {
		const { orchestrator } = told(undefined);
		const { feed, done } = world([], { services: { orchestrator } });
		feed.followGitHub();
		expect(feed.githubItems.state().mode).toBe("idle");
		orchestrator.orchestratorAgentId = id(1);
		feed.followGitHub();
		expect(feed.githubItems.state().mode).toBe("active");
		feed.stop();
		expect(feed.githubItems.state().mode).toBe("idle");
		done();
	});

	it("tells how GitHub stands and the board apart: both when the polling moved, GitHub alone when a request ended, neither after the stop", () => {
		const { seen, orchestrator } = told(id(1));
		const { feed, done } = world([], { services: { orchestrator } });
		const said = heardOf(ORCHESTRATOR_BOARD_CALLS.onGitHubStatus, () =>
			feed.githubStatus.wire(),
		);
		const states = () => said().map((one) => one.state);
		feed.followGitHub();
		expect(states()).toEqual(["idle", "active"]);
		expect(seen.published).toBe(1);
		// No longer followed: its first poll never comes.
		feed.stop();
		expect(states()).toEqual(["idle", "active", "idle"]);
		expect(seen.published).toBe(2);
		noteGitHubCall("rest");
		feed.githubStatus.publishSoon();
		vi.advanceTimersByTime(1000);
		expect(states()).toEqual(["idle", "active", "idle", "idle"]);
		expect(seen.published).toBe(2);
		noteGitHubCall("rest", {
			reason: bothRead("HTTP 502"),
			rateLimited: false,
		});
		feed.githubStatus.publishSoon();
		feed.stop();
		vi.advanceTimersByTime(1000);
		expect(said()).toHaveLength(4);
		resetGitHubBudgets();
		done();
	});
});
