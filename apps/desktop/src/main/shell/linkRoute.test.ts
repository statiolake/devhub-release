import { describe, expect, it } from "vitest";
import type { AgentId, WorkspaceId } from "../../model/domain.js";
import type {
	LinkTarget,
	WorkspaceRepositoryWire,
} from "../../ipc/contract.js";
import {
	isLinkTarget,
	type LinkRouteModel,
	linkWorkspace,
	routeLink,
} from "./linkRoute.js";

const WS_A = "00000000-0000-4000-8000-00000000000a" as WorkspaceId;
const WS_B = "00000000-0000-4000-8000-00000000000b" as WorkspaceId;
const AG_A = "00000000-0000-4000-8000-0000000000a1" as AgentId;
const AG_B = "00000000-0000-4000-8000-0000000000b1" as AgentId;
const ORCH = "00000000-0000-4000-8000-0000000000c1" as AgentId;
const SCRATCH = "00000000-0000-4000-8000-00000000000e" as WorkspaceId;
const WS_O = "00000000-0000-4000-8000-00000000000c" as WorkspaceId;
const PAGE = "https://example.com/page";

/** Workspaces A (Agent a1) and B (Agent b1), Agent `shown` on screen. */
function model(
	over: {
		readonly shown?: AgentId;
		readonly side?: WorkspaceId;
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
			id === WS_A || id === WS_B || id === WS_O || id === SCRATCH
				? { id }
				: undefined,
		pairedAgentIn: (id: WorkspaceId) => paired[id],
		terminalAgentId: () => over.shown,
		sideWorkspaceId: () => over.side ?? shownWorkspace,
		scratchWorkspaceId: SCRATCH,
		orchestratorAgentId: ORCH,
	} as unknown as LinkRouteModel;
}

/** `routeLink` for a link that is no GitHub page, with no repositories read. */
function route(
	m: LinkRouteModel,
	target: Omit<LinkTarget, "page"> | undefined,
	page: string | undefined,
) {
	return routeLink(m, [], PAGE, {
		...target,
		...(page === undefined ? {} : { page }),
	});
}

describe("a link's route", () => {
	it("opens a task's link in its Workspace, beside its open Agent, whatever Workspace is shown", () => {
		expect(
			route(
				model({ shown: AG_A }),
				{ workspaceId: WS_B, agentId: AG_B },
				undefined,
			),
		).toEqual({
			workspaceId: WS_B,
			select: { kind: "agent", agentId: AG_B },
		});
	});

	it("opens a task with no open Agent in its Workspace, beside that Workspace's own", () => {
		expect(
			route(model({ shown: AG_A }), { workspaceId: WS_B }, undefined),
		).toEqual({
			workspaceId: WS_B,
			select: { kind: "agent", agentId: AG_B },
		});
	});

	it("selects the Workspace itself when it has no Agent to show beside — never the system's browser", () => {
		const bare = model({ agents: {}, paired: {} });
		expect(route(bare, { workspaceId: WS_B }, undefined)).toEqual({
			workspaceId: WS_B,
			select: { kind: "workspace", workspaceId: WS_B },
		});
		const orchestrator = model({ paired: { [WS_B]: ORCH } });
		expect(route(orchestrator, { workspaceId: WS_B }, undefined)).toEqual({
			workspaceId: WS_B,
			select: { kind: "workspace", workspaceId: WS_B },
		});
	});

	it("selects nothing when the Workspace's right area is the one on screen", () => {
		expect(
			route(model({ shown: AG_B }), { workspaceId: WS_B }, undefined),
		).toEqual({ workspaceId: WS_B });
	});

	it("ignores an Agent that is not in the target Workspace", () => {
		expect(
			route(model(), { workspaceId: WS_B, agentId: AG_A }, undefined),
		).toEqual({
			workspaceId: WS_B,
			select: { kind: "agent", agentId: AG_B },
		});
	});

	it("routes a link whose Workspace has closed, or with none, as any other: the page's it was clicked in, else Scratch — never the Workspace on screen", () => {
		const gone = "00000000-0000-4000-8000-00000000000f";
		expect(
			route(model({ shown: AG_A }), { workspaceId: gone }, undefined),
		).toEqual({
			workspaceId: SCRATCH,
			select: { kind: "workspace", workspaceId: SCRATCH },
		});
		expect(route(model({ shown: AG_A }), undefined, WS_B)).toEqual({
			workspaceId: WS_B,
			select: { kind: "agent", agentId: AG_B },
		});
		expect(route(model({ shown: AG_A }), undefined, undefined)).toEqual({
			workspaceId: SCRATCH,
			select: { kind: "workspace", workspaceId: SCRATCH },
		});
	});

	it("opens an Agent's link in the Agent's Workspace, beside it, whichever Workspace was used last", () => {
		expect(route(model({ shown: AG_B }), { agentId: AG_A }, undefined)).toEqual(
			{
				workspaceId: WS_A,
				select: { kind: "agent", agentId: AG_A },
			},
		);
	});

	it("opens a link of a Workspace with no Agent (or only the orchestrator) in that Workspace's own view", () => {
		expect(
			route(
				model({ paired: { [WS_A]: ORCH } }),
				{ workspaceId: WS_A },
				undefined,
			),
		).toEqual({
			workspaceId: WS_A,
			select: { kind: "workspace", workspaceId: WS_A },
		});
	});

	it("selects nothing when the link is clicked in the Workspace's own view, its pages on screen", () => {
		// The Workspace selected full: its pages fill the view (`sideWorkspaceId`).
		expect(route(model({ side: WS_B }), undefined, WS_B)).toEqual({
			workspaceId: WS_B,
		});
		expect(
			route(
				model({ side: WS_B }),
				{ workspaceId: WS_B, agentId: AG_B },
				undefined,
			),
		).toEqual({ workspaceId: WS_B });
	});

	it("takes from a page only a Workspace, an Agent, the region it was in, or those together", () => {
		expect(isLinkTarget({ workspaceId: "w" })).toBe(true);
		expect(isLinkTarget({ workspaceId: "w", agentId: "a" })).toBe(true);
		expect(isLinkTarget({ agentId: "a" })).toBe(true);
		expect(isLinkTarget({ page: "side:w" })).toBe(true);
		expect(isLinkTarget({ page: 3 })).toBe(false);
		expect(isLinkTarget({})).toBe(false);
		expect(isLinkTarget({ workspaceId: "w", url: "x" })).toBe(false);
		expect(isLinkTarget("w")).toBe(false);
		expect(isLinkTarget(null)).toBe(false);
	});
});

describe("a link's Workspace", () => {
	const repositories: readonly WorkspaceRepositoryWire[] = [
		{
			workspaceId: WS_A,
			branch: "feature/#12-tidy",
			issueRepository: { owner: "acme", repository: "app" },
		},
		{
			workspaceId: WS_B,
			branch: "fix/acme/tracker#7-crash",
			issueRepository: { owner: "acme", repository: "other" },
			pullRequest: {
				number: 40,
				url: "https://github.com/acme/other/pull/40",
				title: "Fix the crash",
				state: "open",
				conversations: { unresolved: 0, uncounted: 0 },
			},
		},
	];
	const of = (url: string, origin: LinkTarget = {}) =>
		linkWorkspace(model({ shown: AG_B }), repositories, url, origin);

	it("is the checkout of the GitHub Issue or pull request it is", () => {
		expect(of("https://github.com/acme/app/issues/12")).toBe(WS_A);
		expect(of("https://github.com/ACME/App/pull/12/files")).toBe(WS_A);
		// `owner/repo#N` in the branch: a tracker's Issue.
		expect(of("https://github.com/acme/tracker/issues/7")).toBe(WS_B);
		// The pull request read for the branch.
		expect(of("https://github.com/acme/other/pull/40")).toBe(WS_B);
	});

	it("is the one checkout of the repository a GitHub page is in", () => {
		expect(of("https://github.com/acme/app/blob/main/README.md")).toBe(WS_A);
		expect(of("https://github.com/acme/other")).toBe(WS_B);
	});

	it("is Scratch for a page nothing ties to a Workspace", () => {
		expect(of(PAGE)).toBe(SCRATCH);
		// #12 of another repository is not this checkout's #12.
		expect(of("https://github.com/acme/other/issues/12")).toBe(WS_B);
		expect(of("https://github.com/someone/else/issues/12")).toBe(SCRATCH);
		// Worktrees of one repository: none of them.
		const twice = [
			...repositories,
			{ ...repositories[0]!, workspaceId: WS_O, branch: "main" },
		];
		expect(
			linkWorkspace(
				model(),
				twice,
				"https://github.com/acme/app/tree/main",
				{},
			),
		).toBe(SCRATCH);
	});

	it("is the Agent's own over the GitHub page it names", () => {
		expect(of("https://github.com/acme/other/pull/40", { agentId: AG_A })).toBe(
			WS_A,
		);
	});

	it("is, for the Orchestrator's links, the checkout they name, else the Orchestrator's Workspace", () => {
		const m = model({ agents: { [AG_A]: WS_A, [AG_B]: WS_B, [ORCH]: WS_O } });
		const target = { agentId: ORCH };
		expect(
			linkWorkspace(
				m,
				repositories,
				"https://github.com/acme/other/pull/40",
				target,
			),
		).toBe(WS_B);
		expect(linkWorkspace(m, repositories, PAGE, target)).toBe(WS_O);
	});
});
