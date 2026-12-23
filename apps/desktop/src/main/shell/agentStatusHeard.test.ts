/**
 * What a GUI Agent's conversation says is the Agent's status at once, however
 * long the machine's rounds wait: the real wiring, engine client, rounds and
 * pace, with the engine's own words told by the test.
 */

import { afterEach, describe, expect, it } from "vitest";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { AppModel } from "../../model/appModel.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentId, agentProfileId, workspaceId } from "../../model/ids.js";
import { Workspace } from "../../model/workspace.js";
import { workspaceLocation } from "../../model/location.js";
import { EMPTY_TRANSCRIPT } from "../../model/conversation.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { NO_GOAL_JUDGE } from "../agent/conversation/ports.testKit.js";
import {
	AGENTS_OFF,
	memoryRecords,
} from "../agent/conversation/limitResume.testKit.js";
import {
	observeConversation,
	type ConversationFacts,
} from "../agent/conversation/reading.js";
import { engineOn } from "../agentEngine/inMain.testKit.js";
import type { FromEngine } from "../agentEngine/protocol.js";
import { FakePtyServer } from "../pty/fakePtyServer.testKit.js";
import type { Runtime } from "../runtime/runtime.js";
import { AgentReconcilers } from "./agentReconciler.js";
import { wireAgents } from "./agentWiring.js";
import { PollCadence } from "./pollCadence.js";
import { THIS_MACHINE } from "../../model/machineId.js";

const WORKSPACE = workspaceId("00000000-0000-4000-8000-0000000000f1");
const AGENT = agentId("00000000-0000-4000-8000-0000000000f2");

/** What the engine says of a conversation whose Agent is `status`. */
function facts(status: "idle" | "working"): ConversationFacts {
	return {
		observation: {
			...observeConversation({
				transcript: EMPTY_TRANSCRIPT,
				lost: undefined,
				crashed: undefined,
			}),
			standing: { at: status === "idle" ? "rest" : "turn" },
			status,
		},
		sessionId: undefined,
		mcpServers: undefined,
		silentSince: undefined,
		written: 0,
		sending: false,
		lastAtRest: undefined,
		asking: [],
		unasked: false,
		journalRead: true,
		carries: [],
		goalGoesOnReopened: false,
		loopAt: undefined,
		limitResumeAt: undefined,
	};
}

const over: (() => void)[] = [];
afterEach(() => {
	for (const stop of over.splice(0)) stop();
});

/** One Agent on a machine asked every `intervalMs`, with DevHub out of sight. */
async function outOfSight(intervalMs: number) {
	const model = new AppModel(
		new Workspace(
			WORKSPACE,
			workspaceLocation({ kind: "local", path: "/srv/api" }),
		),
	);
	addRunningAgent(
		model,
		WORKSPACE,
		AGENT,
		AgentProfile.create(
			agentProfileId("claude"),
			"Claude",
			"claude",
			"claude",
			[],
			new Map(),
		),
	);
	const server = new FakePtyServer();
	await server.spawn({
		id: AGENT,
		owner: { kind: "agent-host", agentId: AGENT },
		workspaceId: WORKSPACE,
		root: "/srv/api",
		keepAfterExit: false,
	});
	let tell: (message: FromEngine) => void = () => undefined;
	let die = () => undefined as void;
	const engine = engineOn(
		() => {
			throw new Error("the engine is the test's");
		},
		() => ({
			postMessage: () => undefined,
			onMessage: (listener) => {
				tell = listener;
			},
			onExit: (listener) => {
				die = () => {
					listener(1);
				};
			},
			kill: () => undefined,
		}),
	);
	const pace = new PollCadence();
	pace.set({ focused: false, visible: false });
	const { adapter } = wireAgents({
		ptys: () => Promise.resolve(server),
		model: () => model,
		machineOf: () => THIS_MACHINE,
		machineRuntime: () =>
			fakeOf<Runtime>("Runtime", {
				names: {},
				home: () => Promise.resolve("/home/user"),
				ptyPlan: undefined,
				deepestExisting: undefined,
				linkAt: () => Promise.resolve(undefined),
			}),
		report: () => undefined,
		clientVersion: "0.0.0-test",
		profileTag: "0123456789ab",
		settings: AGENTS_OFF,
		heldMessages: memoryRecords(),
		goalJudge: NO_GOAL_JUDGE,
		engine,
		observed: (observation) => {
			model.reconcileAgents({ observations: [observation], exited: [] });
		},
		folderTrust: {
			check: () =>
				Promise.resolve({
					servers: [],
					leftOut: [],
					programsOff: [],
					keepOut: [],
					projectRoot: "/",
				}),
		},
	});
	const loops = new AgentReconcilers({
		pace,
		reconcile: async (host) => {
			model.reconcileAgents(await adapter.reconcile(host.id));
		},
		onFailure: (error) => {
			throw error;
		},
	});
	over.push(() => {
		loops.stop();
		engine.dispose();
	});
	loops.follow([
		{
			id: THIS_MACHINE,
			cadence: {
				reconcileIntervalMs: intervalMs,
				repositoryPollMs: 60_000,
				repositoryFocusRefreshMinIntervalMs: 5_000,
				headWatchPollMs: undefined,
			},
		},
	]);
	await new Promise((resolve) => setTimeout(resolve, 20));
	return {
		model,
		adapter,
		die: () => {
			die();
		},
		says: (said: ConversationFacts) => {
			tell({ type: "facts", agentId: AGENT, facts: said });
		},
	};
}

/** Until `done`, or a tenth of a round's wait has passed. */
async function soon(done: () => boolean): Promise<boolean> {
	const until = performance.now() + 1_000;
	while (!done() && performance.now() < until)
		await new Promise((resolve) => setTimeout(resolve, 1));
	return done();
}

describe("what a conversation says, while nobody looks at DevHub", () => {
	it("is in the model when it is said, not at the machine's next round", async () => {
		const { model, says } = await outOfSight(60_000);
		says(facts("working"));
		expect(await soon(() => model.agent(AGENT)?.status === "working")).toBe(
			true,
		);
		says(facts("idle"));
		expect(await soon(() => model.agent(AGENT)?.status === "idle")).toBe(true);
	});

	it("is what is held for it too, and that nobody follows it when its engine ended", async () => {
		const { model, says, adapter, die } = await outOfSight(60_000);
		says(facts("idle"));
		await soon(() => model.agent(AGENT)?.status === "idle");
		adapter.queueInjection({ agentId: AGENT, text: "次へ", origin: "event" });
		expect(
			await soon(() => model.agent(AGENT)?.reading.injection.queued === 1),
		).toBe(true);
		die();
		expect(await soon(() => model.agent(AGENT)?.status === "unknown")).toBe(
			true,
		);
	});
});
