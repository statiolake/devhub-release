/**
 * What a session is known by once its Agent is gone (`sessionNames.ts`): the
 * name a person gave, written down as the Agents are saved and given back to
 * the one that goes on with the session, and the metadata given back with it.
 * The list's own rules are `model/sessionNames.test.ts`'s; how the metadata is
 * kept, `sessionMetaKeeper.test.ts`'s.
 */

import { freshState } from "../../model/stateRecord.js";
import { savedStateOver } from "./savedState.testKit.js";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentProfile } from "../../model/agentProfile.js";
import {
	agentId,
	agentProfileId,
	type AgentId,
	sessionId,
} from "../../model/ids.js";
import type { UserIntent } from "../../model/intents.js";
import type { PersistedAppState } from "../../model/stateRecord.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { LocalRuntime } from "../runtime/local.js";
import { SessionMetaFile } from "../agent/conversation/sessionMetaFile.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import { type KnownSession, SessionMetaKeeper } from "./sessionMetaKeeper.js";
import { SessionNames, type SessionNamesPorts } from "./sessionNames.js";

const id = (n: number) =>
	agentId(
		`550e8400-e29b-41d4-a716-4466554400${n.toString(16).padStart(2, "0")}`,
	);

let directory: string;
beforeEach(() => {
	directory = makeScratchDir("session-names");
});
afterEach(() => {
	removeScratchDir(directory);
});

function world(ports: Partial<SessionNamesPorts> = {}) {
	const model = scratchModel();
	const workspace = localWorkspace("/home/user/app");
	model.addWorkspace(workspace);
	const state = freshState();
	const said: BoardNotice[] = [];
	const dispatched: UserIntent[] = [];
	const save = vi.fn<() => void>();
	const saved = savedStateOver(state, save);
	const sessionMeta = new SessionMetaKeeper(
		SessionMetaFile.load(join(directory, "session-meta.json")).index,
		{
			agents: () => model.workspaces.flatMap((one) => one.agents),
			sessionOf: async () => undefined,
			runs: (agent, session) => {
				model.setAgentSession(agent, session);
			},
			restore: (agent, meta, managed) => {
				names.restoreSessionMeta(agent, meta, managed);
			},
		},
	);
	const names = new SessionNames({
		model: () => model,
		saved: () => saved,
		notices: noticesInto(said),
		sessionMeta: () => sessionMeta,
		dispatch: async (intent) => {
			dispatched.push(intent);
		},
		gitCommand: async (runtime) => ({ runtime, git: "git" }),
		agentCalled: (agent) => model.agentLabelIfOpen(agent) ?? agent,
		...ports,
	});
	/** An Agent started on `session`, or afresh; `name`: as a person named it. */
	const open = (
		agent: AgentId,
		{
			session,
			name,
		}: {
			readonly session?: string;
			readonly name?: string;
		} = {},
	) => {
		model.addAgent(
			workspace.id,
			agent,
			AgentProfile.create(
				agentProfileId("claude"),
				"Claude",
				"claude",
				"claude",
				session === undefined ? [] : ["--resume", session],
				new Map(),
			),
			undefined,
			name,
		);
	};
	const written = () =>
		state.session_names.map(({ session, name }) => ({ session, name }));
	return {
		model,
		state,
		said,
		dispatched,
		save,
		sessionMeta,
		names,
		open,
		written,
	};
}

/** What was put after the save by `queueMicrotask`, and what it started. */
const settled = () => new Promise((settle) => setTimeout(settle, 0));

describe("a name a person gave an Agent", () => {
	it("is written down for the session it goes on with, on the save, and again once renamed", () => {
		const { model, state, names, open, written } = world();
		open(id(1), { session: "session-1", name: "review" });
		names.sweepSessionNames();
		expect(written()).toEqual([{ session: "session-1", name: "review" }]);
		const before = state.session_names;
		names.sweepSessionNames();
		expect(state.session_names).toBe(before);
		model.renameAgent(id(1), "release");
		names.sweepSessionNames();
		expect(written()).toEqual([{ session: "session-1", name: "release" }]);
	});

	it("is written down and saved when its CLI names the session, and nothing is for an Agent nobody named", () => {
		const { save, names, open, written } = world();
		open(id(1), { name: "review" });
		open(id(2));
		names.sweepSessionNames();
		expect(written()).toEqual([]);
		names.sessionNamed(id(1), sessionId("session-1"));
		names.sessionNamed(id(2), sessionId("session-2"));
		expect(written()).toEqual([{ session: "session-1", name: "review" }]);
		expect(save).toHaveBeenCalledTimes(1);
	});

	it("is written down as it closes, with its metadata, for the session it was in; a session nobody can tell has neither", () => {
		const { model, sessionMeta, names, open, written } = world();
		open(id(1), { name: "review" });
		open(id(2));
		open(id(3), { name: "release" });
		model.setAgentMeta(id(1), "role", "reviewer");
		model.setAgentMeta(id(2), "role", "worker");
		names.closed(model.agent(id(1))!, sessionId("session-1"));
		names.closed(model.agent(id(2))!, sessionId("session-2"));
		names.closed(model.agent(id(3))!, undefined);
		expect(written()).toEqual([{ session: "session-1", name: "review" }]);
		expect(
			sessionMeta.index.of("claude", sessionId("session-1"))?.meta,
		).toEqual({
			role: "reviewer",
		});
		expect(
			sessionMeta.index.of("claude", sessionId("session-2"))?.meta,
		).toEqual({
			role: "worker",
		});
	});

	it("is given back to an Agent started since on the session, and not to one DevHub started with", async () => {
		const { state, dispatched, names, open } = world();
		names.rememberSessionName("claude", sessionId("session-1"), "review");
		names.rememberSessionName("claude", sessionId("session-2"), "release");
		open(id(1), { session: "session-1" });
		state.workspaces = [
			{ agents: [{ agent_id: id(1) }] },
		] as unknown as PersistedAppState["workspaces"];
		names.seedSessionNames();
		open(id(2), { session: "session-2" });
		names.sweepSessionNames();
		names.sweepSessionNames();
		// After the save: a rename is an intent of its own.
		expect(dispatched).toEqual([]);
		await settled();
		expect(dispatched).toEqual([
			{ type: "rename_agent", agentId: id(2), name: "release" },
		]);
	});

	it("is given back after `/resume`, unless the Agent has a name of its own", async () => {
		const { dispatched, names, open } = world();
		names.rememberSessionName("claude", sessionId("session-1"), "review");
		open(id(1));
		open(id(2), { name: "mine" });
		await names.sessionResumedIn(id(1), sessionId("session-1"));
		await names.sessionResumedIn(id(2), sessionId("session-1"));
		await names.sessionResumedIn(id(1), sessionId("session-9"));
		expect(dispatched).toEqual([
			{ type: "rename_agent", agentId: id(1), name: "review" },
		]);
	});

	it("that could not be given back is said", async () => {
		const { said, names, open } = world({
			dispatch: async () => {
				throw new Error("refused");
			},
		});
		names.rememberSessionName("claude", sessionId("session-1"), "review");
		open(id(1), { session: "session-1" });
		names.sweepSessionNames();
		await settled();
		expect(said).toEqual([
			expect.objectContaining({
				summary: expect.stringContaining(
					"セッション名 review を戻す処理",
				) as unknown,
				technical: "refused",
			}),
		]);
	});
});

describe("a listed session", () => {
	it("goes by what the open Agent on it is called, and by a name given once that is gone", async () => {
		const known = new Map<string, KnownSession>([
			["session-2", { liveAgentId: id(2) }],
			["session-3", {}],
		]);
		const { state, names, open } = world({
			sessionMeta: () =>
				fakeOf<SessionMetaKeeper>("SessionMetaKeeper", { known: () => known }),
		});
		open(id(1));
		open(id(2));
		state.session_names = [
			{
				kind: "claude",
				session: sessionId("session-3"),
				name: "review",
				at: 1,
			},
		];
		const { nameOf } = await names.listingContext(
			new LocalRuntime(),
			directory,
			"claude",
		);
		expect(
			["session-2", "session-3", "session-4"].map((id) =>
				nameOf!(sessionId(id)),
			),
		).toEqual(["Claude 2", "review", undefined]);
	});
});

describe("a session's metadata", () => {
	it("is given back even when its management cannot be, which is said", async () => {
		const tried: UserIntent[] = [];
		const { said, names, open } = world({
			dispatch: async (intent) => {
				tried.push(intent);
				if (intent.type === "set_agent_managed") throw new Error("refused");
			},
		});
		open(id(1));
		names.restoreSessionMeta(id(1), { role: "a" }, true);
		await settled();
		expect(tried).toEqual([
			{ type: "set_agent_managed", agentId: id(1), managed: true },
			{ type: "set_agent_meta", agentId: id(1), key: "role", value: "a" },
		]);
		// Said on the toast, not only on the log.
		expect(said).toEqual([
			expect.objectContaining({
				summary: expect.stringContaining(
					"オーケストレーターの管理下に戻す処理",
				) as unknown,
				technical: "refused",
			}),
		]);
	});
});
