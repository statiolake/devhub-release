import type {
	AgentWire,
	AppAppearanceWire,
	AppOutcomeWire,
	AppSnapshotWire,
	WorkspaceWire,
	AgentProfileWire,
} from "./appShell.js";
import {
	type AgentId,
	agentProfileId,
	workspaceId,
	type WorkspaceId,
} from "../model/ids.js";
import {
	anAgentId,
	aWorkspaceId,
	aConfirmationId,
	anAgentProfileId,
} from "../model/ids.testKit.js";
import { unasked } from "../model/fake.testKit.js";
import { workspaceRoot } from "../model/location.js";

/** What a case says of a wire: only the fields it is about, in its own words. */
type Said<Wire> = { readonly [K in keyof Wire]?: unknown };

/** What a Workspace at `path` says of where it is, `shown` as the person reads it. */
export const rootedAt = (path: string, shown = path) => ({
	root: workspaceRoot(path),
	displayRoot: shown,
	key: path,
});

/** A Workspace as a page is sent it: local, there, with no Agent, unless `said`. */
export function workspaceRow(
	id: WorkspaceId | string,
	label: string,
	said: Partial<WorkspaceWire> = {},
): WorkspaceWire {
	return {
		id: aWorkspaceId(id),
		label,
		location: { kind: "local" },
		...rootedAt(`/projects/${label}`),
		groupKey: said.key ?? `/projects/${label}`,
		state: { kind: "available" },
		pinned: true,
		close: { kind: "idle" },
		canCreateAgent: true,
		agents: [],
		...said,
	};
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
		...rootedAt("/home/example/junk/20260923", "~/junk/20260923"),
		...overrides,
	});
}

/** The window's looks as a page is sent them: a test names what its case is about. */
export const anAppearance = (
	over: Partial<AppAppearanceWire> = {},
): AppAppearanceWire => ({
	titleBar: "shown",
	terminalFontFamily: "monospace",
	terminalFontSize: 12,
	terminalLineHeight: 1.2,
	terminalZoom: 1,
	terminalFontThicken: false,
	terminalScrollSensitivity: 1,
	terminalMargin: 8,
	terminalTheme: unasked("AppAppearanceWire.terminalTheme"),
	terminalMacOptionIsMeta: false,
	...over,
});

/** A profile Agents are started from, as a page is sent it: Claude's unless `over`. */
export const aProfileWire = (
	id: string,
	displayName: string,
	over: Partial<AgentProfileWire> = {},
): AgentProfileWire => ({
	id: anAgentProfileId(id),
	displayName,
	kind: "claude",
	presentation: "gui",
	...over,
});

/** What main answers a close of `agentId` with that the person is to confirm. */
export const confirmationRequired = (
	confirmationId: string,
	agentId: AgentId,
	snapshot: AppSnapshotWire,
) =>
	({
		kind: "confirmation_required",
		confirmationId: aConfirmationId(confirmationId),
		purpose: { kind: "agent_close", agentId },
		snapshot,
	}) as const satisfies AppOutcomeWire;

/** `id` open at `path` and called by its folder, with an Agent of each of `agents`. */
export const openAt = (
	id: WorkspaceId | string,
	path: string,
	...agents: readonly string[]
): WorkspaceWire =>
	workspaceRow(id, path.slice(path.lastIndexOf("/") + 1), {
		...rootedAt(path),
		agents: agents.map((each) => agentRow(each, aWorkspaceId(id))),
	});

/** Scratch selected: what `{ kind: "global" }` used to spell. */
export const ON_SCRATCH = {
	kind: "workspace",
	workspaceId: SCRATCH_ID,
} as const;
