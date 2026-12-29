import type { AgentWire, WorkspaceWire } from "./appShell.js";
import { agentProfileId, workspaceId, type WorkspaceId } from "../model/ids.js";
import { anAgentId, aWorkspaceId } from "../model/ids.testKit.js";

/** What a case says of a wire: only the fields it is about, in its own words. */
type Said<Wire> = { readonly [K in keyof Wire]?: unknown };

/** A Workspace as a page is sent it: local, there, with no Agent, unless `said`. */
export function workspaceRow(
	id: string,
	label: string,
	said: Said<WorkspaceWire> = {},
): WorkspaceWire {
	const path = `/projects/${label}`;
	return {
		id,
		label,
		location: { kind: "local" },
		root: path,
		displayRoot: path,
		key: path,
		state: { kind: "available" },
		pinned: true,
		close: { kind: "idle" },
		canCreateAgent: true,
		agents: [],
		...said,
	} as unknown as WorkspaceWire;
}

/** An Agent as a page is sent it: Claude, idle and read, unless `said`. */
export function agentRow(
	id: string,
	workspaceId: WorkspaceId,
	said: Said<AgentWire> = {},
): AgentWire {
	const agent: AgentWire = {
		id: anAgentId(id),
		workspaceId: aWorkspaceId(workspaceId),
		name: id,
		profile: {
			id: agentProfileId("claude"),
			kind: "claude",
			chosenModel: undefined,
		},
		presentation: "gui",
		ordinal: 0,
		drawn: { status: "idle", unread: undefined },
		named: false,
		meta: {},
		managed: false,
		failure: undefined,
		draftEnds: undefined,
		launch: undefined,
		activity: undefined,
		close: { kind: "idle" },
		automaticActions: [],
	};
	return { ...agent, ...said } as AgentWire;
}

/**
 * Scratch, as tests draw it: today's daily folder, an ordinary Workspace that
 * the snapshot names in `scratchWorkspaceId`. Every snapshot has one, so every
 * fixture that renders the Sidebar starts its `workspaces` with it. Its id
 * is of the shape the model makes, never the word a person types for it.
 */
export const SCRATCH_ID: WorkspaceId = workspaceId(
	"0f6b1c52-7a3d-4e18-9c40-5d2e8f7a6b31",
);

export function scratchWorkspace(
	overrides: Partial<WorkspaceWire> = {},
): WorkspaceWire {
	return workspaceRow(SCRATCH_ID, "Scratch", {
		root: "/home/example/junk/20260923",
		displayRoot: "~/junk/20260923",
		key: "/home/example/junk/20260923",
		...overrides,
	});
}

/** Scratch selected: what `{ kind: "global" }` used to spell. */
export const ON_SCRATCH = {
	kind: "workspace",
	workspaceId: SCRATCH_ID,
} as const;
