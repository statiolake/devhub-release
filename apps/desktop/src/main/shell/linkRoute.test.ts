import { describe, expect, it } from "vitest";
import type { AgentId, WorkspaceId } from "../../model/domain.js";
import { isLinkTarget, type LinkRouteModel, routeLink } from "./linkRoute.js";

const WS_A = "00000000-0000-4000-8000-00000000000a" as WorkspaceId;
const WS_B = "00000000-0000-4000-8000-00000000000b" as WorkspaceId;
const AG_A = "00000000-0000-4000-8000-0000000000a1" as AgentId;
const AG_B = "00000000-0000-4000-8000-0000000000b1" as AgentId;
const ORCH = "00000000-0000-4000-8000-0000000000c1" as AgentId;

/** Workspaces A (Agent a1) and B (Agent b1), Agent `shown` on screen. */
function model(
	over: {
		readonly shown?: AgentId;
		readonly side?: WorkspaceId;
		readonly last?: WorkspaceId;
		readonly agents?: Readonly<Record<string, WorkspaceId>>;
		readonly paired?: Readonly<Record<string, AgentId>>;
	} = {},
): LinkRouteModel {
	const agents = over.agents ?? { [AG_A]: WS_A, [AG_B]: WS_B };
	const paired = over.paired ?? { [WS_A]: AG_A, [WS_B]: AG_B };
	const shownWorkspace =
		over.shown === undefined ? undefined : agents[over.shown];
	return {
		agent: (id: AgentId) =>
			agents[id] === undefined ? undefined : { workspaceId: agents[id] },
		workspace: (id: WorkspaceId) =>
			id === WS_A || id === WS_B ? { id } : undefined,
		pairedAgentIn: (id: WorkspaceId) => paired[id],
		terminalAgentId: () => over.shown,
		sideWorkspaceId: () => over.side ?? shownWorkspace,
		linkWorkspaceId: () => over.last ?? shownWorkspace,
		orchestratorAgentId: ORCH,
	} as unknown as LinkRouteModel;
}

describe("a link's route", () => {
	it("opens a task's link in its Workspace, beside its open Agent, whatever Workspace is shown", () => {
		expect(
			routeLink(
				model({ shown: AG_A }),
				{ workspaceId: WS_B, agentId: AG_B },
				undefined,
			),
		).toEqual({
			kind: "browser",
			workspaceId: WS_B,
			select: { kind: "agent", agentId: AG_B },
		});
	});

	it("opens a task with no open Agent in its Workspace, beside that Workspace's own", () => {
		expect(
			routeLink(model({ shown: AG_A }), { workspaceId: WS_B }, undefined),
		).toEqual({
			kind: "browser",
			workspaceId: WS_B,
			select: { kind: "agent", agentId: AG_B },
		});
	});

	it("selects the Workspace itself when it has no Agent to show beside — never the system's browser", () => {
		const bare = model({ agents: {}, paired: {} });
		expect(routeLink(bare, { workspaceId: WS_B }, undefined)).toEqual({
			kind: "browser",
			workspaceId: WS_B,
			select: { kind: "workspace", workspaceId: WS_B },
		});
		const orchestrator = model({ paired: { [WS_B]: ORCH } });
		expect(routeLink(orchestrator, { workspaceId: WS_B }, undefined)).toEqual({
			kind: "browser",
			workspaceId: WS_B,
			select: { kind: "workspace", workspaceId: WS_B },
		});
	});

	it("selects nothing when the Workspace's right area is the one on screen", () => {
		expect(
			routeLink(model({ shown: AG_B }), { workspaceId: WS_B }, undefined),
		).toEqual({ kind: "browser", workspaceId: WS_B });
	});

	it("ignores an Agent that is not in the target Workspace", () => {
		expect(
			routeLink(model(), { workspaceId: WS_B, agentId: AG_A }, undefined),
		).toEqual({
			kind: "browser",
			workspaceId: WS_B,
			select: { kind: "agent", agentId: AG_B },
		});
	});

	it("routes a link whose Workspace has closed, or with none, as any other: the right area's, else the last selected", () => {
		const gone = "00000000-0000-4000-8000-00000000000f";
		expect(
			routeLink(model({ last: WS_A }), { workspaceId: gone }, undefined),
		).toEqual({
			kind: "browser",
			workspaceId: WS_A,
			select: { kind: "agent", agentId: AG_A },
		});
		expect(routeLink(model({ shown: AG_A }), undefined, WS_B)).toEqual({
			kind: "browser",
			workspaceId: WS_B,
			select: { kind: "agent", agentId: AG_B },
		});
		expect(routeLink(model({ shown: AG_A }), undefined, undefined)).toEqual({
			kind: "browser",
			workspaceId: WS_A,
		});
		// No Workspace at all: the system's.
		expect(routeLink(model(), undefined, undefined)).toEqual({
			kind: "external",
		});
	});

	it("opens a link of a Workspace with no Agent (or only the orchestrator) in that Workspace's own view", () => {
		expect(
			routeLink(
				model({ last: WS_A, paired: { [WS_A]: ORCH } }),
				undefined,
				undefined,
			),
		).toEqual({
			kind: "browser",
			workspaceId: WS_A,
			select: { kind: "workspace", workspaceId: WS_A },
		});
		const bare = model({ last: WS_B, agents: {}, paired: {} });
		expect(routeLink(bare, undefined, undefined)).toEqual({
			kind: "browser",
			workspaceId: WS_B,
			select: { kind: "workspace", workspaceId: WS_B },
		});
	});

	it("selects nothing when the link is clicked in the Workspace's own view, its pages on screen", () => {
		// The Workspace selected full: its pages fill the view (`sideWorkspaceId`).
		expect(routeLink(model({ side: WS_B }), undefined, WS_B)).toEqual({
			kind: "browser",
			workspaceId: WS_B,
		});
		expect(
			routeLink(
				model({ side: WS_B }),
				{ workspaceId: WS_B, agentId: AG_B },
				undefined,
			),
		).toEqual({ kind: "browser", workspaceId: WS_B });
	});

	it("takes from a page only a Workspace, with an Agent at most", () => {
		expect(isLinkTarget({ workspaceId: "w" })).toBe(true);
		expect(isLinkTarget({ workspaceId: "w", agentId: "a" })).toBe(true);
		expect(isLinkTarget({ agentId: "a" })).toBe(false);
		expect(isLinkTarget({ workspaceId: "w", url: "x" })).toBe(false);
		expect(isLinkTarget("w")).toBe(false);
		expect(isLinkTarget(null)).toBe(false);
	});
});
