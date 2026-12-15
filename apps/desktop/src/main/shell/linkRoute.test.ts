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
} from "./linkRoute.js";

const WS_A = "00000000-0000-4000-8000-00000000000a" as WorkspaceId;
const WS_B = "00000000-0000-4000-8000-00000000000b" as WorkspaceId;
const AG_A = "00000000-0000-4000-8000-0000000000a1" as AgentId;
const AG_B = "00000000-0000-4000-8000-0000000000b1" as AgentId;
const ORCH = "00000000-0000-4000-8000-0000000000c1" as AgentId;
const SCRATCH = "00000000-0000-4000-8000-00000000000e" as WorkspaceId;
const WS_O = "00000000-0000-4000-8000-00000000000c" as WorkspaceId;
const PAGE = "https://example.com/page";

/**
 * Workspaces A (Agent a1) and B (Agent b1); `shown` is the Agent on screen,
 * which no answer may read.
 */
function model(
	over: {
		readonly shown?: AgentId;
		readonly agents?: Readonly<Record<string, WorkspaceId>>;
	} = {},
): LinkRouteModel {
	const agents = over.agents ?? { [AG_A]: WS_A, [AG_B]: WS_B };
	return {
		agent: (id: AgentId) =>
			agents[id] === undefined ? undefined : { workspaceId: agents[id] },
		workspace: (id: WorkspaceId) =>
			id === WS_A || id === WS_B || id === WS_O || id === SCRATCH
				? { id }
				: undefined,
		scratchWorkspaceId: SCRATCH,
		orchestratorAgentId: ORCH,
	} as unknown as LinkRouteModel;
}

/** `linkWorkspace` for a link that is no GitHub page, with no repositories read. */
function workspaceOf(m: LinkRouteModel, target: LinkTarget): string {
	return linkWorkspace(m, [], PAGE, target);
}

describe("a link's Workspace, by where it came from", () => {
	it("is the task's Workspace, whatever Workspace is shown", () => {
		expect(
			workspaceOf(model({ shown: AG_A }), { workspaceId: WS_B, agentId: AG_B }),
		).toBe(WS_B);
		expect(workspaceOf(model({ agents: {} }), { workspaceId: WS_B })).toBe(
			WS_B,
		);
	});

	it("is the Workspace whose page it was clicked in, else the Agent's", () => {
		expect(workspaceOf(model(), { page: WS_B, agentId: AG_A })).toBe(WS_B);
		expect(workspaceOf(model({ shown: AG_B }), { agentId: AG_A })).toBe(WS_A);
	});

	it("is Scratch for a link whose Workspace has closed, or with none — never the Workspace on screen", () => {
		const gone = "00000000-0000-4000-8000-00000000000f";
		expect(workspaceOf(model({ shown: AG_A }), { workspaceId: gone })).toBe(
			SCRATCH,
		);
		expect(workspaceOf(model({ shown: AG_A }), {})).toBe(SCRATCH);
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
