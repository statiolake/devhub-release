import { describe, expect, it } from "vitest";
import type { AgentId, WorkspaceId } from "../../model/domain.js";
import { type PageRouteModel, routePage } from "./pageRoute.js";

const WS_A = "00000000-0000-4000-8000-00000000000a" as WorkspaceId;
const WS_B = "00000000-0000-4000-8000-00000000000b" as WorkspaceId;
const AG_A = "00000000-0000-4000-8000-0000000000a1" as AgentId;
const AG_B = "00000000-0000-4000-8000-0000000000b1" as AgentId;
const AG_B2 = "00000000-0000-4000-8000-0000000000b2" as AgentId;
const ORCH = "00000000-0000-4000-8000-0000000000c1" as AgentId;

/**
 * Workspaces A (Agent a1) and B (Agents b1, b2), and `side`: the Workspace
 * whose pages are on screen (beside its full Agent, or its own view).
 */
function model(
	over: {
		readonly side?: WorkspaceId;
		readonly agents?: Readonly<Record<string, WorkspaceId>>;
		readonly paired?: Readonly<Record<string, AgentId>>;
	} = {},
): PageRouteModel {
	const agents = over.agents ?? {
		[AG_A]: WS_A,
		[AG_B]: WS_B,
		[AG_B2]: WS_B,
		[ORCH]: WS_A,
	};
	const paired = over.paired ?? { [WS_A]: AG_A, [WS_B]: AG_B };
	return {
		agent: (id: AgentId) =>
			agents[id] === undefined ? undefined : { workspaceId: agents[id] },
		pairedAgentIn: (id: WorkspaceId) => paired[id],
		sideWorkspaceId: () => over.side,
		orchestratorAgentId: ORCH,
	} as unknown as PageRouteModel;
}

describe("where a Workspace's page is shown", () => {
	it("selects nothing when the Workspace's pages are on screen, beside its Agent or in its view", () => {
		expect(routePage(model({ side: WS_B }), WS_B)).toBeUndefined();
		expect(routePage(model({ side: WS_B }), WS_B, AG_B2)).toBeUndefined();
	});

	it("goes beside the asking Agent when it is the Workspace's", () => {
		expect(routePage(model({ side: WS_A }), WS_B, AG_B2)).toEqual({
			kind: "agent",
			agentId: AG_B2,
		});
		// Another Workspace's Agent, or the orchestrator, is not beside it.
		expect(routePage(model(), WS_B, AG_A)).toEqual({
			kind: "agent",
			agentId: AG_B,
		});
		expect(routePage(model({ paired: {} }), WS_A, ORCH)).toEqual({
			kind: "workspace",
			workspaceId: WS_A,
		});
	});

	it("goes beside the Workspace's paired Agent", () => {
		expect(routePage(model({ side: WS_A }), WS_B)).toEqual({
			kind: "agent",
			agentId: AG_B,
		});
	});

	it("shows a Workspace with no Agent (or only the orchestrator) in its own view — never refused", () => {
		expect(routePage(model({ agents: {}, paired: {} }), WS_B)).toEqual({
			kind: "workspace",
			workspaceId: WS_B,
		});
		expect(routePage(model({ paired: { [WS_A]: ORCH } }), WS_A)).toEqual({
			kind: "workspace",
			workspaceId: WS_A,
		});
	});
});
