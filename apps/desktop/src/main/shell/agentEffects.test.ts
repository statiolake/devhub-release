import {
	anAgentId,
	anOperationId,
	aWorkspaceId,
} from "../../model/ids.testKit.js";
import { hushed } from "../../model/console.testKit.js";
import { claude } from "../../model/agents.testKit.js";
import { machineOfHost } from "../../model/machineId.js";
import { describe, expect, it, vi } from "vitest";
import { operationToken, type ProviderEvent } from "../../model/intents.js";
import { AgentEffects, type AgentEffectsPorts } from "./agentEffects.js";
import { servicesWith } from "./lateServices.testKit.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import {
	ConversationRefused,
	ConversationStopped,
} from "../agent/conversation/failures.js";
import { HostLinkFailure } from "../agent/conversation/hostFailure.js";
import { fakeOf } from "../../model/fake.testKit.js";

vi.mock("../runtime/registry.js", async (original) => ({
	...(await original<typeof import("../runtime/registry.js")>()),
	runtimeById: () => ({ names: { host: "example.com" } }),
}));

const WS = aWorkspaceId("550e8400-e29b-41d4-a716-4466554400c0");
const AGENT = anAgentId("550e8400-e29b-41d4-a716-4466554400a0");
const GONE = anAgentId("550e8400-e29b-41d4-a716-4466554400a1");
const HOST = machineOfHost("example.com");
const TOKEN = operationToken(
	anOperationId("550e8400-e29b-41d4-a716-000000000001"),
	1,
);
function world(
	adapter?: object,
	{
		workspace,
		restart,
		place = false,
	}: {
		readonly workspace?: unknown;
		readonly restart?: () => Promise<void>;
		/** Whether its Workspace is open. */
		readonly place?: boolean;
	} = { workspace: {} },
) {
	const did: string[] = [];
	const accepted: ProviderEvent[] = [];
	const said: BoardNotice[] = [];
	const failed = vi.fn();
	const answered = vi.fn();
	const effects = new AgentEffects({
		coordinator: fakeOf<AgentEffectsPorts["coordinator"]>("AppCoordinator", {
			model: {
				agent: (id: string) => (id === GONE ? undefined : {}),
				workspace: () => workspace,
				agentLabelIfOpen: () => "Claude 2",
				workspaceForAgent: () => ({ machine: HOST }),
			},
			launchAnswered: () => undefined,
		}),
		operations: {
			accept: (event) => {
				did.push(event.kind);
				accepted.push(event);
			},
			settle: () => undefined,
			dispatchOwn: () => undefined,
		} as AgentEffectsPorts["operations"],
		services: servicesWith({
			agents: { adapter, restart },
			sweeper: { leftOn: (machine: string) => did.push(`sweep ${machine}`) },
			billing: {
				claudeAccounts: { forget: () => did.push("account forgotten") },
			},
		}),
		notices: noticesInto(said),
		profiles: {} as AgentEffectsPorts["profiles"],
		openings: {
			launchPlace: () =>
				place
					? Promise.resolve(fakeOf("Workspace", {}))
					: Promise.reject(new Error("not opened here")),
		},
		recentlyClosed: fakeOf<AgentEffectsPorts["recentlyClosed"]>(
			"RecentlyClosed",
			{
				closedAgentEntry: () => Promise.resolve({}),
				rememberClosedEntry: () => did.push("remembered"),
			},
		),
		rounds: { reconcile: () => Promise.resolve() },
		machines: { failed, answered },
		answers: { startAgain: () => Promise.resolve() },
		secrets: {} as AgentEffectsPorts["secrets"],
		save: () => did.push("saved"),
		publishSnapshot: () => undefined,
	});
	return { effects, did, accepted, said, failed, answered };
}

describe("a launch", () => {
	it("is saved from its ask, before its CLI is started", async () => {
		const { effects, did } = world(
			{
				launch: () => {
					did.push("started");
					return Promise.resolve({ kind: "failed", code: "stop_failed" });
				},
			},
			{ workspace: {}, place: true },
		);
		await effects.launch({
			kind: "launch_agent",
			token: TOKEN,
			workspaceId: WS,
			agentId: AGENT,
			profile: claude,
		});
		expect(did).toEqual(["saved", "started", "agent_launch_completed"]);
	});

	it("in a Workspace that has gone is answered as failed, with what was missing", async () => {
		const { effects, accepted } = world({}, { workspace: undefined });
		await effects.launch({
			kind: "launch_agent",
			token: TOKEN,
			workspaceId: WS,
			agentId: AGENT,
			profile: claude,
		});
		expect(accepted).toEqual([
			expect.objectContaining({
				kind: "agent_launch_completed",
				result: expect.objectContaining({
					kind: "failed",
					code: "workspace_unavailable",
				}) as unknown,
			}),
		]);
	});
});

describe("a restart", () => {
	it("on another profile leaves the account it was moved to; on its own keeps it", async () => {
		for (const [switches, first] of [
			[{ switchesProfile: true }, ["account forgotten"]],
			[{}, []],
		] as const) {
			const { effects, did } = world(undefined, {
				restart: () => Promise.resolve(),
			});
			await effects.restart({
				kind: "restart_agent",
				token: TOKEN,
				agentId: AGENT,
				...switches,
			});
			expect(did).toEqual([...first, "agent_restart_completed"]);
		}
	});
});

describe("a close", () => {
	it("the person asked for remembers the Agent before it is answered: the answer's save writes both", async () => {
		const close = () => Promise.resolve({ kind: "closed" });
		const { effects, did } = world({ close });
		await effects.close({
			kind: "close_agent",
			token: TOKEN,
			agentId: AGENT,
			force: false,
		});
		expect(did).toEqual(["remembered", "agent_close_completed"]);
	});

	it("by force ends as closed when it failed, and what is left is swept once the model let go", async () => {
		const { effects, did, accepted, said } = world({
			close: () => Promise.resolve({ kind: "failed", code: "stop_failed" }),
		});
		await effects.close({
			kind: "close_agent",
			token: TOKEN,
			agentId: AGENT,
			force: true,
		});
		expect(accepted).toMatchObject([{ result: { kind: "closed" } }]);
		expect(did).toEqual([
			"remembered",
			"agent_close_completed",
			`sweep ${HOST}`,
		]);
		expect(said).toHaveLength(1);
	});

	it("that failed, and one the model no longer has, are not remembered", async () => {
		const failed = world({
			close: () => Promise.resolve({ kind: "failed", code: "stop_failed" }),
		});
		await failed.effects.close({
			kind: "close_agent",
			force: false,
			token: TOKEN,
			agentId: AGENT,
		});
		expect(failed.did).toEqual(["agent_close_completed"]);
		const ended = world({ close: () => Promise.resolve({ kind: "closed" }) });
		await ended.effects.close({
			kind: "close_agent",
			force: false,
			token: TOKEN,
			agentId: GONE,
		});
		expect(ended.did).toEqual(["agent_close_completed"]);
	});
});

describe("a restart that failed", () => {
	const failing = async (failure: Error) => {
		const made = world(undefined, { restart: () => Promise.reject(failure) });
		await made.effects.restart({
			kind: "restart_agent",
			token: TOKEN,
			agentId: AGENT,
		});
		expect(made.did).toEqual(["operation_failed"]);
		return made;
	};

	it("is said once, with the Agent's name, and answered with its reason", async () => {
		const { said, accepted } = await failing(
			new ConversationRefused("まだ読み込み中です。"),
		);
		expect(said).toHaveLength(1);
		expect(said[0]?.summary).toBe(
			"「Claude 2」の CLI を起動し直せませんでした。",
		);
		expect(said[0]?.detail).toContain("まだ読み込み中です。");
		expect(accepted[0]).toMatchObject({
			failure: { detail: "まだ読み込み中です。" },
		});
	});

	it("is not said again when the conversation shows it, and is answered all the same", async () => {
		const { said, accepted } = await failing(
			new ConversationStopped("会話が止まりました。", { reported: true }),
		);
		expect(said).toEqual([]);
		expect(accepted[0]).toMatchObject({
			failure: { detail: "会話が止まりました。" },
		});
	});

	it("by its host is what to do, the host's own words beside it", async () => {
		const { said } = await failing(
			new HostLinkFailure("stream_lost", "the host said no", undefined),
		);
		expect(said).toHaveLength(1);
		expect(said[0]).toMatchObject({
			summary: "「Claude 2」の CLI を起動し直せませんでした。",
			technical: "the host said no",
		});
		const unreplaced = await failing(
			new HostLinkFailure("not_replaced", "said there", undefined),
		);
		expect(unreplaced.said).toEqual([]);
	});
});

describe("a machine's round", () => {
	it("that was answered is the machine's answer, and the model's reconciliation", async () => {
		const reconciliation = { observations: [], exited: [] };
		const { effects, accepted, answered } = world({
			reconcile: () => Promise.resolve(reconciliation),
		});
		await effects.reconcile({
			kind: "reconcile_agents",
			token: TOKEN,
			machine: HOST,
		});
		expect(answered).toHaveBeenCalledExactlyOnceWith(HOST);
		expect(accepted).toEqual([
			{ kind: "agents_reconciled", token: TOKEN, reconciliation },
		]);
	});

	it("that failed is the machine's failure, and the operation is over", async () => {
		hushed("error");
		try {
			const { effects, did, failed, answered } = world({
				reconcile: () => Promise.reject(new Error("no route")),
			});
			await effects.reconcile({
				kind: "reconcile_agents",
				token: TOKEN,
				machine: HOST,
			});
			expect(failed).toHaveBeenCalledTimes(1);
			expect(failed.mock.calls[0]?.[0]).toBe(HOST);
			expect(answered).not.toHaveBeenCalled();
			expect(did).toEqual(["operation_failed"]);
		} finally {
			vi.restoreAllMocks();
		}
	});
});
