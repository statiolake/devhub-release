/**
 * A fork of the orchestrator's session as DevHub starts, reads and forgets it
 * (`orchestratorForks.ts`), against session files in a folder of its own.
 * When a delivery is forked, and what its end does, is the pool's
 * (`orchestrator/forks.test.ts`).
 */

import { anOutcome } from "./operations.testKit.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { addRunningAgent } from "../../model/agents.testKit.js";
import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import { AgentProfile } from "../../model/agentProfile.js";
import {
	agentId,
	agentProfileId,
	workspaceId,
	type AgentId,
} from "../../model/ids.js";
import type { UserIntent } from "../../model/intents.js";
import type { PurposePick, Purpose } from "../../model/orchestratorPurposes.js";
import { ownSessionMeta } from "../../model/ownSessions.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { claudeProjectName } from "../agent/conversation/claude/sessionFiles.js";
import { NoRouterSession, PurposesExhausted } from "../orchestrator/forks.js";
import type { AskForAgent } from "./askedAgent.js";
import {
	OrchestratorForks,
	type OrchestratorForksPorts,
} from "./orchestratorForks.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { configWith } from "../../model/config.testKit.js";

const HOME = workspaceId("550e8400-e29b-41d4-a716-4466554400d1");
const LEADER = agentId("550e8400-e29b-41d4-a716-4466554400e1");
const FORK = agentId("550e8400-e29b-41d4-a716-4466554400e2");
const SESSION = "leader-session";

/** The orchestrator's folder, and where its Claude keeps sessions. */
let root = "";
let claude = "";
beforeEach(() => {
	root = makeTempDir("devhub-forks-root-");
	claude = makeTempDir("devhub-forks-claude-");
});

/** The leader's session is on disk, as Claude keeps it. */
function sessionKept(): void {
	const folder = join(claude, "projects", claudeProjectName(root));
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, `${SESSION}.jsonl`), "{}\n");
}

function world(
	options: {
		readonly kind?: "claude" | "codex";
		/** The session each Agent's conversation says it runs. */
		readonly sessions?: ReadonlyMap<AgentId, string>;
		readonly entries?: readonly unknown[];
		readonly pick?: PurposePick;
		/** What dispatching the fork's name throws. */
		readonly renameFails?: Error;
	} = {},
) {
	const model = scratchModel();
	model.addWorkspace(localWorkspace(root, HOME));
	const kind = options.kind ?? "claude";
	addRunningAgent(
		model,
		HOME,
		LEADER,
		AgentProfile.create(
			agentProfileId("leader"),
			"Leader",
			kind,
			kind,
			[],
			new Map([["CLAUDE_CONFIG_DIR", claude]]),
		),
	);
	const sessions = options.sessions ?? new Map([[LEADER, SESSION]]);
	const asked: AskForAgent[] = [];
	const queued: { readonly text: string; readonly agentId: AgentId }[] = [];
	const dispatched: UserIntent[] = [];
	const held: string[] = [];
	const closed: string[] = [];
	/** Whether the Agent was known as a fork when its launch would have read it. */
	const knownAtLaunch: boolean[] = [];
	const forks: OrchestratorForks = new OrchestratorForks({
		model: () => model,
		config: () =>
			configWith({
				orchestrator: {
					model: "opus",
					effort: "high",
					permissions: ["task"],
				},
			}),
		agents: () =>
			fakeOf<ReturnType<OrchestratorForksPorts["agents"]>>("agents", {
				conversations: {
					of: (id: AgentId) =>
						Promise.resolve({
							snapshot: () =>
								Promise.resolve({
									transcript: {
										session: { sessionId: sessions.get(id) },
										entries: options.entries ?? [],
									},
								}),
						}),
				},
				adapter: {
					queueInjection: (request: (typeof queued)[number]) => {
						queued.push(request);
						return "send";
					},
				},
			}),
		askForAgent: (start, _context, tell) => {
			asked.push(start);
			tell?.(FORK);
			knownAtLaunch.push(forks.isFork(FORK));
			return Promise.resolve({
				id: FORK,
				started: Promise.resolve({
					kind: "updated",
					snapshot: model.snapshot(),
				}),
			});
		},
		dispatch: (intent) => {
			dispatched.push(intent);
			return options.renameFails === undefined
				? Promise.resolve(anOutcome)
				: Promise.reject(options.renameFails);
		},
		configuredProfile: (id) => ({ id }) as ConfiguredAgentProfile,
		profileUsability: {
			refreshProfileUsability: () => Promise.resolve(),
			pickPurpose: () => options.pick ?? { kind: "unset" },
		},
		modelOf: () => undefined,
		hold: (id) => held.push(id),
		close: (id) => closed.push(id),
	});
	const service = forks.forService();
	const start = (purpose?: Purpose) =>
		service.start({
			orchestratorId: LEADER,
			label: "タスク 12",
			text: "%12 が終わった",
			pictures: [],
			...(purpose === undefined ? {} : { purpose }),
		});
	return {
		model,
		forks,
		service,
		start,
		asked,
		queued,
		dispatched,
		held,
		closed,
		knownAtLaunch,
	};
}

describe("a delivery's fork", () => {
	it("goes on from the leader's session as a new one, on the leader's profile, with the delivery as its first message", async () => {
		sessionKept();
		const { start, forks, asked, queued, dispatched, held, knownAtLaunch } =
			world();
		await expect(start()).resolves.toBe(FORK);
		expect(asked).toEqual([
			{
				workspaceId: HOME,
				profileId: agentProfileId("leader"),
				extraArgs: ["--effort", "high", "--resume", SESSION, "--fork-session"],
				focus: "none",
				meta: ownSessionMeta("delivery", LEADER),
				model: { name: "opus", chosen: false },
			},
		]);
		// Its launch gives it the orchestrator's skill for being one.
		expect(knownAtLaunch).toEqual([true]);
		expect(forks.freshRole(FORK)).toBeUndefined();
		expect(held).toEqual([FORK]);
		expect(dispatched).toEqual([
			{ type: "rename_agent", agentId: FORK, name: "タスク 12" },
		]);
		// The person's grant goes with it, after the delivery.
		expect(queued).toHaveLength(1);
		expect(queued[0]!.agentId).toBe(FORK);
		expect(queued[0]!.text).toMatch(/^%12 が終わった\n\n---\n\n./);
	});

	it("is not started from a session Claude no longer keeps, or that has not begun", async () => {
		const gone = world();
		await expect(gone.start()).rejects.toThrow(NoRouterSession);
		expect(gone.asked).toEqual([]);
		const unbegun = world({ sessions: new Map() });
		await expect(unbegun.start()).rejects.toThrow(NoRouterSession);
		expect(unbegun.asked).toEqual([]);
	});

	it("is closed when it cannot be set up, and its start fails with the reason", async () => {
		sessionKept();
		const { start, closed, queued } = world({
			renameFails: new Error("no such Agent"),
		});
		await expect(start()).rejects.toThrow("no such Agent");
		expect(closed).toEqual([FORK]);
		expect(queued).toEqual([]);
	});

	it("has its turn read only while it runs in a session of its own", async () => {
		sessionKept();
		const entries = [
			{ kind: "user", id: "asked", parent: null, text: "%12", images: [] },
			{
				kind: "assistant",
				id: "said",
				parent: null,
				blocks: [{ kind: "text", markdown: "見ている" }],
				streaming: false,
			},
		];
		const own = world({
			entries,
			sessions: new Map([
				[LEADER, SESSION],
				[FORK, "fork-session"],
			]),
		});
		await own.start();
		await expect(own.service.finished(FORK)).resolves.toMatchObject({
			over: false,
			text: "見ている",
			asked: "asked",
		});
		const same = world({
			entries,
			sessions: new Map([
				[LEADER, SESSION],
				[FORK, SESSION],
			]),
		});
		await same.start();
		await expect(same.service.finished(FORK)).rejects.toThrow(SESSION);
	});
});

describe("a gate check", () => {
	it("is a fresh session on its purpose's own profile, whatever the leader's session is", async () => {
		const { start, forks, asked } = world({
			sessions: new Map(),
			pick: { kind: "profile", profile: "checker", purpose: "gate_checker" },
		});
		await start("gate_checker");
		expect(asked).toEqual([
			{
				workspaceId: HOME,
				profileId: agentProfileId("checker"),
				extraArgs: [],
				focus: "none",
				meta: ownSessionMeta("gate_checker", LEADER),
			},
		]);
		expect(forks.isFork(FORK)).toBe(true);
		expect(forks.freshRole(FORK)).toBe("gate");
	});

	it("waits, with each profile's reason, while none of its profiles is usable", async () => {
		const { start, asked } = world({
			pick: {
				kind: "exhausted",
				skipped: [
					{
						profile: "checker",
						unusable: {
							provider: "claude",
							reason: { message: "usage limit", shown: "使用上限に到達" },
							until: 5,
						},
					},
				],
				until: 5,
			},
		});
		const refused: unknown = await start("gate_checker").catch(
			(error: unknown) => error,
		);
		expect(refused).toBeInstanceOf(PurposesExhausted);
		expect(refused).toMatchObject({
			until: 5,
			skipped: [
				{
					profile: "checker",
					unusable: {
						provider: "claude",
						reason: { shown: "使用上限に到達" },
						until: 5,
					},
				},
			],
		});
		expect(asked).toEqual([]);
	});
});

describe("whether a leader can be forked", () => {
	it("is refused for one that is not open, and for one that is not Claude's", () => {
		expect(world().service.problem(LEADER)).toBeUndefined();
		expect(world().service.problem(FORK)).toContain("開いていません");
		expect(world({ kind: "codex" }).service.problem(LEADER)).toContain("codex");
	});
});

describe("a fork that has gone", () => {
	it("is no longer known as one", async () => {
		const { start, forks } = world({
			pick: { kind: "profile", profile: "checker", purpose: "gate_checker" },
		});
		await start("gate_checker");
		forks.forget(FORK);
		expect(forks.isFork(FORK)).toBe(false);
		expect(forks.freshRole(FORK)).toBeUndefined();
	});
});
