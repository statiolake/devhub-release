/**
 * What `AppController` itself does so that a terminal agent is never the
 * orchestrator's (`model/turns.ts`, `turnReadable`). Its methods are called on
 * an object holding only what they read, over a real model: the whole
 * controller needs Electron.
 */

import { describe, expect, it, vi } from "vitest";
import {
	AgentProfile,
	agentId,
	agentProfileId,
	type AgentId,
	type AgentPresentation,
} from "../../model/domain.js";
import type { AppModel } from "../../model/appModel.js";
import type { UserIntent } from "../../model/intents.js";
import { localWorkspace, scratchModel } from "../../model/testWorkspaces.js";
import type { LiveTaskAgent } from "../../model/tasks.js";
import { TaskStore } from "../orchestrator/taskStore.js";
import { AppController } from "./appController.js";
import type { Notice } from "./noticeBoard.js";

const CLAUDE = AgentProfile.create(
	agentProfileId("claude"),
	"Claude",
	"claude",
	"claude",
);
const id = (n: number) =>
	agentId(
		`550e8400-e29b-41d4-a716-4466554400${n.toString(16).padStart(2, "0")}`,
	);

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
	/** The session each agent runs; absent, one of its own. */
	sessions?: Map<string, string>,
) {
	const model: AppModel = scratchModel();
	const workspace = localWorkspace("/dev/project");
	model.addWorkspace(workspace);
	for (const one of agents) {
		model.addAgent(workspace.id, one.id, CLAUDE, one.presentation);
		if (one.managed === true)
			(
				model.agent(one.id) as unknown as { managedValue: boolean }
			).managedValue = true;
	}
	const dispatched: UserIntent[] = [];
	const dispatchAwaiting = vi.fn(async (intent: UserIntent) => {
		dispatched.push(intent);
		if (intent.type === "set_agent_managed")
			model.setAgentManaged(intent.agentId, intent.managed);
		return { kind: "applied" };
	});
	const logs: string[] = [];
	const log = vi.spyOn(console, "log").mockImplementation((line: string) => {
		logs.push(line);
	});
	const app = Object.assign(Object.create(AppController.prototype), {
		coordinator: { model },
		dispatchAwaiting,
		orchestrator: undefined,
		lastRepositoryStatus: { workspaces: [] },
		sessionMeta: {
			sessionKnown: (agent: string) =>
				sessions === undefined
					? `session-${agent.slice(-2)}`
					: sessions.get(agent),
			modelOf: () => undefined,
		},
		taskStore: undefined,
	}) as Record<string, (...args: never[]) => unknown>;
	const call = <T>(name: string, ...args: unknown[]): T =>
		(app[name] as unknown as (...a: unknown[]) => T).apply(app, args);
	return {
		model,
		app,
		dispatched,
		logs,
		call,
		done: () => log.mockRestore(),
	};
}

function storeBinding(agent: AgentId): TaskStore {
	const store = TaskStore.inMemory();
	const task = store.createTask({ title: "移行" }, 1);
	store.bind(task.id, [{ agentId: agent, name: "w" }], 1, "primary");
	return store;
}

describe("AppController and terminal agents", () => {
	it("takes a managed terminal no open task binds out of management on launch, said; one bound stays, said", async () => {
		const free = id(1);
		const bound = id(2);
		const gui = id(3);
		const { model, dispatched, logs, call, done } = world([
			{ id: free, presentation: "tui", managed: true },
			{ id: bound, presentation: "tui", managed: true },
			{ id: gui, presentation: "gui", managed: true },
		]);
		call("releaseTerminalAgents", storeBinding(bound));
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

	// Its task waits on the board meanwhile, level (端末エージェント):
	// orchestratorService.test.ts, "bound from before, holds its task 待機".
	it("does not adopt a terminal bound to an open task, however many saves", async () => {
		const terminal = id(1);
		const gui = id(2);
		const { dispatched, call, done } = world([
			{ id: terminal, presentation: "tui" },
			{ id: gui, presentation: "gui" },
		]);
		const store = storeBinding(terminal);
		store.bind(
			store.tasks()[0]!.id,
			[{ agentId: gui, name: "g" }],
			2,
			"primary",
		);
		call("adoptTaskAgents", store);
		call("adoptTaskAgents", store);
		await Promise.resolve();
		expect(dispatched).toEqual([
			{ type: "set_agent_managed", agentId: gui, managed: true },
		]);
		done();
	});

	it("refuses to hand a terminal over, and hands a GUI agent over", async () => {
		const terminal = id(1);
		const gui = id(2);
		const { dispatched, call, done } = world([
			{ id: terminal, presentation: "tui" },
			{ id: gui, presentation: "gui" },
		]);
		await expect(
			call<Promise<unknown>>("handAgentOver", terminal, true),
		).rejects.toThrow(
			/.* は管理できません: ターミナル \(TUI\) のエージェントは Orchestrator の管理下に置けません/u,
		);
		expect(dispatched).toEqual([]);
		await call<Promise<unknown>>("handAgentOver", gui, true);
		expect(dispatched).toEqual([
			{ type: "set_agent_managed", agentId: gui, managed: true },
		]);
		done();
	});

	it("does not put a session's management back on a terminal that goes on with it, said; a GUI one it does", async () => {
		const terminal = id(1);
		const gui = id(2);
		const { dispatched, logs, call, done } = world([
			{ id: terminal, presentation: "tui" },
			{ id: gui, presentation: "gui" },
		]);
		call("restoreSessionMeta", terminal, { role: "a" }, true);
		call("restoreSessionMeta", gui, {}, true);
		await new Promise((settle) => setTimeout(settle, 0));
		expect(dispatched).toEqual([
			{ type: "set_agent_meta", agentId: terminal, key: "role", value: "a" },
			{ type: "set_agent_managed", agentId: gui, managed: true },
		]);
		expect(logs).toEqual([
			expect.stringMatching(
				/its session was managed, and it goes on as a terminal: not put back/u,
			),
		]);
		done();
	});

	it("follows a terminal a task's record takes, managed or not, and only managed GUI agents", () => {
		const terminal = id(1);
		const managed = id(2);
		const person = id(3);
		const loose = id(4);
		const { app, call, done } = world([
			{ id: terminal, presentation: "tui" },
			{ id: managed, presentation: "gui", managed: true },
			{ id: person, presentation: "gui" },
			{ id: loose, presentation: "tui" },
		]);
		(app as unknown as { taskStore: TaskStore }).taskStore =
			storeBinding(terminal);
		const live =
			call<
				readonly { agentId: string; presentation: string; session?: string }[]
			>("liveWorkAgents");
		expect(
			live.map(({ agentId, presentation, session }) => ({
				agentId,
				presentation,
				session,
			})),
		).toEqual([
			{ agentId: terminal, presentation: "tui", session: "session-01" },
			{ agentId: managed, presentation: "gui", session: "session-02" },
		]);
		done();
	});

	it("goes GUI → terminal → GUI with a task's session: never the terminal, nor a GUI agent while the terminal is open; the one after it once it closes; taken out, put back by the next save; a past session resumed is not taken", async () => {
		const first = id(1);
		const terminal = id(2);
		const back = id(3);
		const past = id(4);
		const later = id(5);
		const sessions = new Map<string, string>([[first, "S"]]);
		const { app, model, dispatched, call, done } = world(
			[{ id: first, presentation: "gui", managed: true }],
			sessions,
		);
		const store = storeBinding(first);
		(app as unknown as { taskStore: TaskStore }).taskStore = store;
		const workspace = model.workspaces[0]!.id;
		const open = (
			agent: AgentId,
			presentation: AgentPresentation,
			session: string,
		) => {
			model.addAgent(workspace, agent, CLAUDE, presentation);
			sessions.set(agent, session);
		};
		/** A save: adoption, then the store's reading of who works (`observeWork`). */
		const save = async () => {
			call("adoptTaskAgents", store);
			await Promise.resolve();
			store.observe(
				call<readonly LiveTaskAgent[]>("liveWorkAgents"),
				Date.now(),
				call<ReadonlySet<string>>("openAgentIds"),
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
		// Continue in Terminal: the GUI agent goes, the terminal goes on with S.
		model.agentExited(first);
		open(terminal, "tui", "S");
		await save();
		expect(named()).toEqual([terminal]);
		// A GUI agent on S while the terminal is open: not taken.
		open(back, "gui", "S");
		await save();
		await save();
		expect(dispatched).toEqual([]);
		expect(named()).toEqual([terminal]);
		// The terminal closes: the GUI agent on S is the orchestrator's, and
		// the record takes it.
		model.agentExited(terminal);
		await save();
		await save();
		expect(dispatched).toEqual([
			{ type: "set_agent_managed", agentId: back, managed: true },
		]);
		expect(named()).toEqual([back]);
		// It goes on to a new session; taken out of management (by DevHub's
		// own release), a record naming it puts it back on the next save: a
		// task's member is the orchestrator's.
		sessions.set(back, "S2");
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
		// Gone, a GUI agent on the record's past session is not taken; one
		// on the session it resumes is.
		model.agentExited(back);
		open(past, "gui", "S");
		await save();
		await save();
		expect(dispatched).toEqual([]);
		open(later, "gui", "S2");
		await save();
		expect(dispatched).toEqual([
			{ type: "set_agent_managed", agentId: later, managed: true },
		]);
		done();
	});

	it("says once a failure, in the log and in orchestrator events, that an agent could not be put under management, however many saves try; again once it failed anew", async () => {
		const gui = id(1);
		const { app, call, done } = world([{ id: gui, presentation: "gui" }]);
		const notes: string[] = [];
		const failing = new Map<string, string>();
		(app as unknown as { orchestrator: unknown }).orchestrator = {
			orchestratorAgentId: undefined,
			noteLine: (type: string) => notes.push(type),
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
		};
		let refuse = true;
		app.dispatchAwaiting = vi.fn(async () => {
			if (refuse) throw new Error("refused");
			return { kind: "applied" };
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
				call("adoptTaskAgents", store);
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

	it("gives a session's metadata back even when its management cannot be", async () => {
		const gui = id(1);
		const { app, call, done } = world([{ id: gui, presentation: "gui" }]);
		const tried: UserIntent[] = [];
		app.dispatchAwaiting = vi.fn(async (intent: UserIntent) => {
			tried.push(intent);
			if (intent.type === "set_agent_managed") throw new Error("refused");
			return { kind: "applied" };
		});
		const published: Notice[] = [];
		app.report = (notice: Notice) => published.push(notice);
		call("restoreSessionMeta", gui, { role: "a" }, true);
		await new Promise((settle) => setTimeout(settle, 0));
		expect(tried).toEqual([
			{ type: "set_agent_managed", agentId: gui, managed: true },
			{ type: "set_agent_meta", agentId: gui, key: "role", value: "a" },
		]);
		// Said on the toast, not only on the log.
		expect(published).toEqual([
			expect.objectContaining({
				summary: expect.stringContaining(
					"オーケストレーターの管理下に戻す処理",
				) as unknown,
				technical: "refused",
			}),
		]);
		done();
	});
});
