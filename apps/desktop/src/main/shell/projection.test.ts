/**
 * What a page draws the model from (`projection.ts`): every snapshot it is
 * handed has what main alone knows of an Agent, however it was asked for.
 */

import { aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it, vi } from "vitest";
import { type AppSnapshotWire, PROJECTION_CALLS } from "../../ipc/appShell.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentProfileId } from "../../model/ids.js";
import { NO_INJECTION } from "../../model/agentReading.js";
import { AGENT, launching } from "./agentLaunching.testKit.js";
import { servicesWith } from "./lateServices.testKit.js";
import { Projection, type ProjectionPorts } from "./projection.js";
import { heardOf } from "../pageStates.testKit.js";

/** Agents DevHub has moved nowhere: on their own plan and account. */
const PLAIN = servicesWith({
	billing: {
		apiFallback: { onApi: () => false, askOf: () => undefined },
		claudeAccounts: { movedTo: () => undefined },
	},
});

/** The projection of a model with one Agent that has started, and what it told. */
function world(given: Partial<ProjectionPorts> = {}, profile?: AgentProfile) {
	const { coordinator, finish } = launching(profile);
	finish();
	const did: string[] = [];
	const projection = new Projection({
		coordinator,
		repositoryOf: () => undefined,
		homeOf: () => undefined,
		directOf: () => false,
		services: PLAIN,
		taskCommands: () => [],
		unread: () => 0,
		machines: { silenceOf: () => ({}) },
		cards: { wire: () => ({}) },
		browserGrants: () => ({ on: [], here: [] }),
		terminalGrants: () => ({ on: [], here: [] }),
		keysByLine: () => ({}),
		settingsRevision: () => "r1",
		changed: () => {
			did.push("changed");
		},
		observeAgents: () => {
			did.push("observed");
		},
		...given,
	});
	const sent = heardOf(PROJECTION_CALLS.onSnapshot, () => projection.shown());
	return { projection, coordinator, did, sent };
}

const agentsOf = (snapshot: AppSnapshotWire | undefined) =>
	snapshot?.workspaces.flatMap((one) => one.agents);

const SWITCHED = servicesWith({
	billing: {
		apiFallback: { onApi: () => true, askOf: () => undefined },
		claudeAccounts: { movedTo: () => "Claude (B)" },
	},
});

describe("what main adds to the model", () => {
	it("says which settings DevHub runs on, and sends them as they change", () => {
		let revision = "r1";
		const { projection, sent } = world({ settingsRevision: () => revision });
		projection.moved();
		revision = "r2";
		projection.moved();
		expect(sent().map((one) => one.settingsRevision)).toEqual(["r1", "r2"]);
	});

	it("sends the account and API billing with a snapshot a model event causes", () => {
		const { projection, sent } = world({ services: SWITCHED });
		projection.moved();
		expect(agentsOf(sent().at(-1))).toEqual([
			expect.objectContaining({
				account: "Claude (B)",
				billing: "api",
				billingVia: "api_switch",
			}),
		]);
	});

	it("says an Agent whose profile hands its CLI a key is on the API, for as long as it runs", () => {
		const keyed = AgentProfile.create(
			agentProfileId("claude-key"),
			"Claude (API key)",
			"claude",
			"claude",
			[],
			new Map(),
			undefined,
			new Map([["ANTHROPIC_API_KEY", "devhub://local/anthropic-api-key"]]),
		);
		const agents = agentsOf(world({}, keyed).projection.snapshot());
		expect(agents).toEqual([
			expect.objectContaining({ billing: "api", billingVia: "profile" }),
		]);
		// Never the key, nor where it is.
		expect(JSON.stringify(agents)).not.toMatch(/anthropic-api-key/u);
	});

	it("says nothing of the API for a profile signed in to the plan, once switched back", () => {
		let onApi = true;
		const { projection } = world({
			services: servicesWith({
				billing: {
					apiFallback: { onApi: () => onApi, askOf: () => undefined },
					claudeAccounts: { movedTo: () => undefined },
				},
			}),
		});
		expect(agentsOf(projection.snapshot())).toEqual([
			expect.objectContaining({ billing: "api", billingVia: "api_switch" }),
		]);
		onApi = false;
		const after = agentsOf(projection.snapshot());
		expect(after?.[0]).not.toHaveProperty("billing");
		expect(after?.[0]).not.toHaveProperty("billingVia");
	});

	it("hands a dispatch's outcome the same main-side facts as a pushed snapshot", () => {
		const entries: NonNullable<
			AppSnapshotWire["taskCommands"]
		>[number]["entries"] = [
			{ id: "open", title: "Diff", key: "d", when: { taskHas: "workspace" } },
		];
		const { projection, coordinator } = world({
			services: SWITCHED,
			taskCommands: () => [{ repository: "me/review", entries }],
		});
		const outcome = projection.outcomeOf({
			kind: "noop",
			snapshot: coordinator.snapshot(),
		});
		// A page draws the last snapshot it got: an outcome without these would
		// take the task entries and the billing off it until the next push.
		expect(outcome.snapshot.taskCommands).toEqual([
			{ repository: "me/review", entries },
		]);
		expect(agentsOf(outcome.snapshot)).toEqual([
			expect.objectContaining({ billing: "api" }),
		]);
	});
});

describe("a machine that does not answer", () => {
	it("has its Agents said as not known to every page, and as last known to main", () => {
		const { projection, coordinator, sent } = world({
			machines: {
				silenceOf: () => ({ silence: { since: 1, doing: "asking" } }),
			},
		});
		coordinator.model.setAgentStatus(AGENT, "working");
		projection.publish();
		const status = (snapshot: AppSnapshotWire | undefined) =>
			agentsOf(snapshot)?.map((one) => one.drawn.status);
		const outcome = projection.outcomeOf({
			kind: "noop",
			snapshot: coordinator.snapshot(),
		});
		for (const page of [sent().at(-1), projection.shown(), outcome.snapshot])
			expect(status(page)).toEqual(["unknown"]);
		expect(status(projection.snapshot())).toEqual(["working"]);
	});
});

describe("the projection told", () => {
	it("goes to what follows it, then to who observes the Agents", () => {
		const { projection, did } = world();
		projection.moved();
		expect(did).toEqual(["changed", "observed"]);
	});

	it("is not sent again while it says the same; what follows it is asked each time", () => {
		const unread = vi.fn(() => 0);
		const { projection, did, sent } = world({ unread });
		projection.publish();
		expect(sent()).toHaveLength(1);
		projection.publish();
		expect(sent()).toHaveLength(1);
		expect(did).toEqual(["changed", "changed"]);
		unread.mockReturnValue(1);
		projection.publish();
		expect(sent().slice(1)).toMatchObject([{ unreadNotifications: 1 }]);
		expect(did).toHaveLength(3);
	});

	it("tells the prompt caches apart: when one moved, and the snapshot that says the same not again", () => {
		const { projection, coordinator, sent } = world();
		const told = heardOf(PROJECTION_CALLS.onPromptCaches, () =>
			projection.promptCaches(),
		);
		projection.moved();
		expect(told()).toEqual([{}]);
		expect(projection.promptCaches()).toEqual({});
		const cache = {
			ttlSeconds: 300,
			ttlKnown: true,
			expiresAt: 9_000,
			hitRatio: 0.9,
			requests: 2,
			misses: 0,
			recacheTokens: 48_000,
		};
		const reads = (promptCache: typeof cache | undefined) =>
			coordinator.model.agent(AGENT)?.observe({
				activity: undefined,
				standing: { at: "unread" },
				injection: NO_INJECTION,
				promptCache,
			});
		reads(cache);
		projection.moved();
		expect(told()).toHaveLength(2);
		projection.moved();
		expect(told().slice(1)).toEqual([{ [AGENT]: cache }]);
		expect(sent()).toHaveLength(1);
		expect(projection.promptCaches()).toEqual({ [AGENT]: cache });
		reads(undefined);
		projection.moved();
		expect(told().slice(2)).toEqual([{}]);
	});

	it("names each Workspace as the Sidebar does", () => {
		const { projection, coordinator } = world();
		const id = coordinator.model.workspaceForAgent(AGENT)?.id;
		expect(projection.labels().get(aWorkspaceId(id ?? ""))).toBe("project");
	});
});
