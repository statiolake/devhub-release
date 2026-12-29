/**
 * What a token report is told of this DevHub (`tokenReports.ts`): whose each
 * open session is, whose a finished one was, and when the plan's windows
 * reset. How the tokens are added up is `main/tokenUsage/`'s.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultConfig, type Config } from "../../model/config.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentId, agentProfileId, sessionId } from "../../model/ids.js";
import { machineOfHost, THIS_MACHINE } from "../../model/machineId.js";
import { addRunningAgent } from "../../model/agents.testKit.js";
import type { TokenUsagePorts } from "../tokenUsage/tokenUsageWiring.js";
import { claudeWindow } from "../agent/conversation/claude/usageWindows.js";
import { servicesWith } from "./lateServices.testKit.js";
import { UsageLimits } from "./usageLimits.js";
import type { TokenReportsPorts } from "./tokenReports.js";
import { modelWithAgent } from "../../model/state.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";

const started: TokenUsagePorts[] = [];
vi.mock("../tokenUsage/tokenUsageWiring.js", async (original) => ({
	...(await original<typeof import("../tokenUsage/tokenUsageWiring.js")>()),
	startTokenUsage: (ports: TokenUsagePorts) => {
		started.push(ports);
		return {};
	},
}));

const { TokenReports } = await import("./tokenReports.js");

const ORCHESTRATOR = agentId("550e8400-e29b-41d4-a716-4466554400a1");
const OWN = agentId("550e8400-e29b-41d4-a716-4466554400a2");
const SHELL = agentId("550e8400-e29b-41d4-a716-4466554400a3");
const GONE = "550e8400-e29b-41d4-a716-4466554400a4";
const RESET = 1_800_000_000_000;

const profile = (kind: "claude" | "opencode") =>
	AgentProfile.create(agentProfileId(kind), kind, kind, kind, [], new Map());

const TASKS = [
	{
		id: 7,
		title: "The report",
		agents: [
			{
				agentId: GONE,
				name: "Builder",
				sessions: ["ended-1"],
				boundAt: 1,
				stoppedAt: 2,
			},
		],
	},
];

function world(config: Config = defaultConfig()) {
	const model = modelWithAgent(ORCHESTRATOR, profile("claude"));
	addRunningAgent(model, model.scratchWorkspaceId, OWN, profile("claude"));
	addRunningAgent(model, model.scratchWorkspaceId, SHELL, profile("opencode"));
	const limits = new UsageLimits();
	limits.observe("claude", {
		...claudeWindow("five_hour"),
		usedPercent: 10,
		resetsAt: RESET,
	});
	const billedAt = vi.fn(() => true);
	const billedTo = vi.fn((id: string) => id === OWN);
	const heard = vi.fn();
	const used = vi.fn();
	const reports = new TokenReports({
		userDataPath: "/scratch-test/devhub",
		stateFolder: () => "/scratch-test/devhub/devhub",
		notices: { fileSaid: () => undefined },
		config: () => config,
		model: () => model,
		services: servicesWith({
			orchestrator: {
				orchestratorAgentId: ORCHESTRATOR,
			},
			tasks: { tasks: () => TASKS },
			billing: { apiFallback: { billedAt, billedTo } },
			tokenUsage: { heard },
		}),
		usage: fakeOf<TokenReportsPorts["usage"]>("usage", {
			limits,
			spend: { current: () => ({ spendUsd: 3 }), used },
		}),
		sessionNow: async (id) => (id === OWN ? sessionId("live-1") : undefined),
		recordOf: ({ session }) =>
			session === "closed-1"
				? ({ name: "Helper", managed: true } as ReturnType<
						TokenReportsPorts["recordOf"]
					>)
				: undefined,
	});
	reports.start();
	return { ports: started.at(-1)!, model, billedAt, heard, used, reports };
}

beforeEach(() => {
	started.length = 0;
});

describe("a token report", () => {
	it("knows each open Agent by its name, its Workspace and what it is here", async () => {
		const { ports, model } = world();
		// A CLI whose transcripts are not read is nobody's.
		expect(ports.agents().map((one) => one.id)).toEqual([ORCHESTRATOR, OWN]);
		expect(ports.agents().map((one) => one.owner)).toEqual([
			expect.objectContaining({
				role: "orchestrator",
				workspaceId: model.scratchWorkspaceId,
				workspaceLabel: "Scratch",
				machine: THIS_MACHINE,
			}),
			expect.objectContaining({ role: "unmanaged" }),
		]);
		expect(await ports.sessionOf(OWN)).toBe("live-1");
		expect(ports.machines().map((one) => one.id)).toEqual(["local"]);
	});

	it("finds whose a session was by its task, and then by what was written down of it", () => {
		const context = world().ports.context();
		expect(
			context.ownerOf?.({
				machine: THIS_MACHINE,
				cli: "claude",
				session: sessionId("ended-1"),
			}),
		).toEqual({
			agentId: GONE,
			name: "Builder",
			machine: THIS_MACHINE,
			role: "worker",
		});
		expect(
			context.ownerOf?.({
				machine: THIS_MACHINE,
				cli: "claude",
				session: sessionId("closed-1"),
			}),
		).toEqual({
			name: "Helper",
			machine: THIS_MACHINE,
			role: "worker",
		});
		expect(
			context.ownerOf?.({
				machine: THIS_MACHINE,
				cli: "claude",
				session: sessionId("nobody"),
			}),
		).toBeUndefined();
		// The same session id on another machine is another session.
		expect(
			context.ownerOf?.({
				machine: machineOfHost("build.example.com"),
				cli: "claude",
				session: sessionId("ended-1"),
			}),
		).toBeUndefined();
		expect(context.tasks).toEqual([
			{
				id: 7,
				title: "The report",
				// The task's own record of them, whole: the report reads what it needs.
				agents: TASKS[0]!.agents,
			},
		]);
		expect(context.resets).toEqual({ "five-hour": RESET });
	});

	it("tells what the API was billed only where the API is used", () => {
		const { claude, ...rest } = defaultConfig();
		const without = world({
			...rest,
			claude: { ...claude, api_switch: false, api_monthly_limit_usd: 0 },
		}).ports.context();
		expect(without).not.toHaveProperty("api");

		const { ports, billedAt } = world({
			...rest,
			claude: { ...claude, api_switch: true },
		});
		const context = ports.context();
		expect(context.api?.credit).toEqual({ spendUsd: 3 });
		expect(ports.billed(THIS_MACHINE, sessionId("live-1"), 5)).toBe(true);
		expect(billedAt).toHaveBeenCalledWith("local", "live-1", 5);
	});

	it("keeps what an Agent's CLI was answered as that Agent's, with whether the API key paid", async () => {
		const { reports, heard, used, model } = world();
		const counts = {
			input: 1,
			output: 2,
			cacheRead: 0,
			cacheWrite5m: 0,
			cacheWrite1h: 0,
		};
		const request = {
			key: "msg_1",
			at: 5,
			model: "claude-opus-5-6",
			session: sessionId("live-1"),
			counts,
		};
		reports.heard(ORCHESTRATOR, [request]);
		expect(heard).toHaveBeenLastCalledWith([
			expect.objectContaining({ cli: "claude", request, api: false }),
		]);
		expect(used).not.toHaveBeenCalled();
		reports.heard(OWN, [request]);
		expect(heard).toHaveBeenLastCalledWith([
			expect.objectContaining({
				request,
				api: true,
				owner: expect.objectContaining({
					agentId: OWN,
					workspaceId: model.scratchWorkspaceId,
				}),
			}),
		]);
		expect(used).toHaveBeenCalledTimes(1);
		// One of no CLI that is counted, and one that is closed.
		heard.mockClear();
		reports.heard(SHELL, [request]);
		reports.heard(agentId(GONE), [request]);
		expect(heard).not.toHaveBeenCalled();
		// A side question is on the session its Agent runs.
		await reports.asideUsed(OWN, { model: "claude-opus-5-6", counts }, true);
		expect(heard).toHaveBeenLastCalledWith([
			expect.objectContaining({
				api: true,
				request: expect.objectContaining({
					key: expect.stringMatching(/^aside:/u),
					session: "live-1",
				}),
			}),
		]);
	});
});
