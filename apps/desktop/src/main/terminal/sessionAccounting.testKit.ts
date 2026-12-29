import { OWNER, OTHER_OWNER } from "./tmux.testKit.js";
import { aWorkspaceId, anAgentId } from "../../model/ids.testKit.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import { freshState } from "../../model/stateRecord.js";
import type { MarkedSession } from "./ports.js";
import { type SweepAccounting } from "./sessionAccounting.js";
import type { OwnedSessionRecord } from "./ports.js";
export const WORKSPACE_ONE = aWorkspaceId(
	"11111111-1111-4111-8111-111111111111",
);

export const AGENT_ONE = anAgentId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");

export const AGENT_TWO = anAgentId("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");

export function workspaceSession(workspaceId: WorkspaceId): OwnedSessionRecord {
	return {
		kind: "workspace",
		workspaceId,
		sessionName: `ws-${workspaceId.slice(0, 20)}`,
	};
}

export function agentSession(
	agentId: AgentId,
	workspaceId: WorkspaceId,
): OwnedSessionRecord {
	return {
		kind: "agent",
		agentId,
		workspaceId,
		sessionName: `ag-${agentId}`,
	};
}

export function accounting(
	workspaces: readonly WorkspaceId[],
	agents: readonly AgentId[],
	whole = true,
): SweepAccounting {
	return {
		whole,
		workspaces: new Set(workspaces),
		agents: new Set(agents),
	};
}

export const mine = (record: OwnedSessionRecord): MarkedSession => ({
	record,
	owner: OWNER,
});

export const theirs = (record: OwnedSessionRecord): MarkedSession => ({
	record,
	owner: OTHER_OWNER,
});

export const before = (record: OwnedSessionRecord): MarkedSession => ({
	record,
	owner: undefined,
});

/** A state whose second Agent's snapshot still gives a key as plain text. */
export function heldState() {
	const state = freshState();
	const agent = (agent_id: string, env: Record<string, string>) => ({
		agent_id,
		workspace_id: WORKSPACE_ONE,
		profile_id: "codex",
		profile_env: env,
		presentation: "tui" as const,
		ordinal: 1,
		temporary_name: "Codex",
		status: "waiting" as const,
		unread: { kind: "none" as const },
	});
	state.workspaces = [
		{
			workspace_id: WORKSPACE_ONE,
			canonical_path: "/w",
			pinned: false,
			lifecycle: { kind: "available" },
			agents: [
				agent(AGENT_ONE, {}),
				agent(AGENT_TWO, { OPENAI_API_KEY: "sk-held" }),
			],
		} as unknown as (typeof state.workspaces)[number],
	];
	return state;
}
