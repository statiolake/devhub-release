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

export const rootedAt = (path: string, shown = path) => ({
	root: workspaceRoot(path),
	displayRoot: shown,
	key: path,
});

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
 * Scratch, as tests draw it. Every snapshot has one, so every fixture that
 * renders the Sidebar starts its `workspaces` with it. Its id is of the shape
 * the model makes, never the word a person types for it.
 */
export const SCRATCH_ID: WorkspaceId = aWorkspaceId(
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

export const openAt = (
	id: WorkspaceId | string,
	path: string,
	...agents: readonly string[]
): WorkspaceWire =>
	workspaceRow(id, path.slice(path.lastIndexOf("/") + 1), {
		...rootedAt(path),
		agents: agents.map((each) => agentRow(each, aWorkspaceId(id))),
	});

export const ON_SCRATCH = {
	kind: "workspace",
	workspaceId: SCRATCH_ID,
} as const;
