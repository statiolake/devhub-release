/**
 * What the person hands to the orchestrator from the window: never a terminal
 * (`model/turns.ts`, `turnReadable`), and never in silence. Manage with
 * Orchestrator refused (the orchestrator's own Agent, a terminal), and the
 * orchestrator's release of a Workspace refused, are said on the toast.
 *
 * What takes a terminal out of the orchestrator's management, and never puts
 * one in, is `orchestratorFeed.test.ts`'s.
 */

import { anAgentId } from "../../model/ids.testKit.js";
import { describe, expect, it, vi } from "vitest";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentId, agentProfileId, workspaceId } from "../../model/ids.js";
import type { UserIntent } from "../../model/intents.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { HandOver, type HandOverPorts } from "./handOver.js";
import { servicesWith } from "./lateServices.testKit.js";
import { NamedFailure } from "../../model/failure.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto, quietNotices } from "./notices.testKit.js";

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

const orchestrated = (leaderTurns: object = {}) =>
	servicesWith({
		orchestrator: { orchestratorAgentId: undefined, leaderTurns },
	});

describe("the hand-over and terminal agents", () => {
	it("refuses to hand a terminal over, and hands a GUI agent over", async () => {
		const terminal = agentId("550e8400-e29b-41d4-a716-446655440001");
		const gui = agentId("550e8400-e29b-41d4-a716-446655440002");
		const model = scratchModel();
		const workspace = localWorkspace("/dev/project");
		model.addWorkspace(workspace);
		addRunningAgent(model, workspace.id, terminal, MINE);
		addRunningAgent(model, workspace.id, gui, CLAUDE);
		const dispatched: UserIntent[] = [];
		const handedOver = vi.fn(() => Promise.resolve());
		const handOver = new HandOver({
			model: () => model,
			dispatch: (intent) => {
				dispatched.push(intent);
				return Promise.resolve({ kind: "applied" } as never);
			},
			services: orchestrated({ handedOver }),
			agentCalled: (id) => id,
			notices: quietNotices(),
			repositories: () => ({ of: () => undefined }),
		});
		await expect(handOver.agent(terminal)).rejects.toThrow(
			/.* は管理できません: ターミナル \(TUI\) のエージェントは Orchestrator の管理下に置けません/u,
		);
		expect(dispatched).toEqual([]);
		expect(handedOver).not.toHaveBeenCalled();
		await handOver.agent(gui);
		expect(dispatched).toEqual([
			{ type: "set_agent_managed", agentId: gui, managed: true },
		]);
		expect(handedOver).toHaveBeenCalledExactlyOnceWith(gui, undefined);
	});
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** What hands over an Agent the model calls `Codex 1`. */
const handing = (ports: Pick<HandOverPorts, "dispatch" | "notices">) => {
	const model = scratchModel();
	return new HandOver({
		model: () => model,
		services: orchestrated(),
		repositories: () => ({ of: () => undefined }),
		agentCalled: () => "Codex 1",
		...ports,
	});
};

describe("a refusal the person's own act met", () => {
	it("Manage with Orchestrator refused is said on the toast", async () => {
		const published: BoardNotice[] = [];
		const app = handing({
			dispatch: () =>
				Promise.reject(
					new Error("a terminal Agent cannot be managed by the orchestrator"),
				),
			notices: noticesInto(published),
		});
		app.manageAgent(anAgentId("5d7fd0e2-2a0e-4a2b-9f3e-9a1a0a0b1c2d"));
		await settle();
		expect(published).toEqual([
			expect.objectContaining({
				summary: expect.stringContaining("Codex 1") as unknown,
				// The exception's words are copied, never the sentence.
				technical: expect.stringContaining(
					"a terminal Agent cannot be managed",
				) as unknown,
			}),
		]);
	});

	it("a worded refusal keeps its own words", async () => {
		const published: BoardNotice[] = [];
		const refusal = new NamedFailure({
			code: "invalid_intent",
			module: "app",
			summary: "Orchestrator 自身は管理下に置けません。",
			actions: [],
			runtimeVersion: "test",
			timestampMs: 0,
		});
		const app = handing({
			dispatch: () => Promise.reject(refusal),
			notices: noticesInto(published),
		});
		app.manageAgent(anAgentId("5d7fd0e2-2a0e-4a2b-9f3e-9a1a0a0b1c2d"));
		await settle();
		expect(published.map((one) => one.summary)).toEqual([
			"Orchestrator 自身は管理下に置けません。",
		]);
	});

	it("the orchestrator's release of a Workspace refused is said", async () => {
		const published: BoardNotice[] = [];
		const app = handing({
			dispatch: () => Promise.reject(new Error("the workspace is closing")),
			notices: noticesInto(published),
		});
		app.releaseWorkspace(workspaceId("550e8400-e29b-41d4-a716-446655440003"));
		await settle();
		expect(published).toEqual([
			expect.objectContaining({
				technical: expect.stringContaining(
					"the workspace is closing",
				) as unknown,
			}),
		]);
	});
});
