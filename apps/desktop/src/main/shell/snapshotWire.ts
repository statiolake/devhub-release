/**
 * The projection seam: model values in, App Shell wire values out.
 *
 * Nothing downstream of here knows about the model's classes. The way back,
 * what a page asks for, is the model's own intent (`pageIntent`,
 * `ipc/appShell.ts`).
 *
 * What crosses as the model has it is picked by its list of fields
 * (`sent`, `model/sent.ts`); what is written out here is what the page is told
 * in another way: a flag absent instead of false, an order, a path written
 * from home. Either way a field leaves main because it is named.
 */

import { agentsOf } from "../../ipc/snapshotReading.js";
import type { AgentId } from "../../model/ids.js";
import {
	type RepositoryOf,
	type DirectOf,
	drawnWorkspaces,
} from "../../model/drawnOrder.js";
import { ANSI_COLOURS } from "../../model/themes/color.js";
import { drawnAgent, type DrawnAgent } from "../../model/drawnAgent.js";
import { claudeModel } from "../../model/agentModel.js";
import {
	abbreviateHome,
	type WorkspaceLocation,
} from "../../model/location.js";
import type { AgentProfile } from "../../model/agentProfile.js";
import type { AgentSnapshot, AppSnapshot } from "../../model/appModel.js";
import { isSidebarWidth } from "../../model/sidebarWidth.js";
import { groupKeyFor } from "../../model/workspaceOrder.js";
import {
	TERMINAL_ZOOM_NONE,
	isTerminalZoomPercent,
	terminalZoomFactor,
} from "../../model/terminalZoom.js";
import { type AppReadiness, type IntentOutcome } from "../../model/intents.js";
import {
	AGENT_FIELDS,
	CONTAINER_FIELDS,
	CONTEXT_FIELDS,
	HISTORY_FIELDS,
	ORCHESTRATOR_VIEW_FIELDS,
	PROMPT_CACHE_FIELDS,
	type PromptCachesWire,
	type PromptCacheWire,
	SIDEBAR_FIELDS,
	SMART_BUTTONS_FIELDS,
	CLOSE_FIELDS,
	WORKSPACE_LOCATION_FIELDS,
	WORKSPACE_STATE_FIELDS,
	type AgentProfilesWire,
	type AgentProfileWire,
	type AgentWire,
	type AppAppearanceWire,
	type AppOutcomeWire,
	type AppSnapshotWire,
	type WorkspaceWire,
	TERMINAL_PALETTE_FIELDS,
	type TerminalPaletteWire,
	type TerminalThemeWire,
	OUTCOME_FIELDS,
} from "../../ipc/appShell.js";
import { isPaletteColor } from "../../model/palette.js";
import { sent } from "../../model/sent.js";
import {
	APPEARANCE,
	type AppearanceConfig,
} from "../../model/configTables/appearance.js";
import { settingValueRefusal } from "../../model/configTables/declare.js";
import { wrongIn } from "../../model/configTables/fileValues.js";
import {
	TERMINAL,
	type MacOptionIsMeta,
} from "../../model/configTables/terminal.js";
import { builtinThemes, type Theme } from "../../model/themes/theme.js";
import {
	DEFAULT_DARK_THEME,
	DEFAULT_LIGHT_THEME,
} from "../../model/themes/selection.js";

/** A projection that cannot be represented on the wire is a bug, not a state. */
export class SnapshotWireError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SnapshotWireError";
	}
}

/**
 * The palettes a terminal wears: the colour theme DevHub wears, whichever
 * scheme the page is in — that theme is what decides the scheme. Without a
 * theme (a controller built in a test) DevHub's own two stand in.
 */
export function terminalThemeWire(worn: Theme | undefined): TerminalThemeWire {
	const named = (name: string): Theme => {
		const theme = builtinThemes().find((one) => one.name === name);
		if (!theme) throw new SnapshotWireError(`no built-in theme ${name}`);
		return theme;
	};
	return {
		light: sent(worn ?? named(DEFAULT_LIGHT_THEME), TERMINAL_PALETTE_FIELDS),
		dark: sent(worn ?? named(DEFAULT_DARK_THEME), TERMINAL_PALETTE_FIELDS),
	};
}

/**
 * A palette a pane can be given: sixteen ANSI colours and every other colour a
 * colour. The selection's foreground may be absent — a theme that leaves it
 * unset keeps each cell's own colour under the selection, as VS Code does.
 */
export function terminalPaletteIsValid(palette: TerminalPaletteWire): boolean {
	return (
		palette.palette.length === ANSI_COLOURS &&
		[
			palette.background,
			palette.foreground,
			palette.cursor,
			palette.cursorText,
			palette.selectionBackground,
			...(palette.selectionForeground === undefined
				? []
				: [palette.selectionForeground]),
			...palette.palette,
		].every(isPaletteColor)
	);
}

export function appearanceWire(
	config: AppearanceConfig,
	theme: Theme | undefined,
	macOptionIsMeta: MacOptionIsMeta = TERMINAL.keys.mac_option_is_meta.default,
	zoomPercent: number = TERMINAL_ZOOM_NONE,
): AppAppearanceWire {
	const wire: AppAppearanceWire = {
		titleBar: config.title_bar,
		terminalFontFamily: config.terminal_font_family,
		terminalFontSize: config.terminal_font_size,
		terminalLineHeight: config.terminal_line_height,
		terminalZoom: terminalZoomFactor(zoomPercent),
		terminalFontThicken: config.terminal_font_thicken,
		terminalScrollSensitivity: config.terminal_scroll_sensitivity,
		terminalMargin: config.terminal_margin,
		terminalTheme: terminalThemeWire(theme),
		terminalMacOptionIsMeta: macOptionIsMeta,
	};
	validateAppearanceWire(config, wire);
	return wire;
}

function validateAppearanceWire(
	config: AppearanceConfig,
	wire: AppAppearanceWire,
): void {
	if (
		wrongIn(APPEARANCE, config, [APPEARANCE.name]) !== undefined ||
		!isTerminalZoomPercent(Math.round(wire.terminalZoom * 100)) ||
		settingValueRefusal(
			TERMINAL.keys.mac_option_is_meta,
			wire.terminalMacOptionIsMeta,
		) !== undefined ||
		!terminalPaletteIsValid(wire.terminalTheme.light) ||
		!terminalPaletteIsValid(wire.terminalTheme.dark)
	) {
		throw new SnapshotWireError(
			"appearance projection is outside the supported range",
		);
	}
}

export function agentProfilesWire(
	profiles: readonly AgentProfile[],
): AgentProfilesWire {
	const projected: AgentProfileWire[] = profiles.map((profile) => ({
		id: profile.id,
		displayName: profile.displayName,
		kind: profile.kind,
		presentation: profile.presentation,
		...modelWire(profile),
	}));
	return {
		availability: "available",
		profiles: projected,
	};
}

/** Its `--model`, as a wire's `model`. */
function modelWire(profile: AgentProfile): { readonly model?: string } {
	const model = claudeModel(profile);
	return model === undefined ? {} : { model };
}

function agentWire(
	agent: AgentSnapshot,
	directOf: DirectOf,
	children: readonly AgentSnapshot[],
): AgentWire {
	const direct = directOf(agent.id);
	return {
		...sent(agent, AGENT_FIELDS),
		drawn: drawnAgent(agent, children, direct),
		...(direct ? { direct } : {}),
		...modelWire(agent.profile),
		...(agent.lastTurn?.stopped?.kind === "cut" ? { turnCut: true } : {}),
	};
}

/**
 * The home directory of the machine a Workspace's folder is on, as of the last
 * time that machine answered — `undefined` for a host nothing has reached yet.
 *
 * It is keyed on the *location* and not on the Workspace, because that is what
 * it is a fact about: every row on one host shares one home, and asking per row
 * would be the same question asked five times with five chances to differ. It
 * is asked for here, in the one place the list is projected, because main is
 * the only side that can ask a machine anything — see `WorkspaceWire.displayRoot`.
 */
export type HomeOf = (location: WorkspaceLocation) => string | undefined;

export function promptCachesWire(
	agents: Iterable<Pick<AgentSnapshot, "id" | "promptCache">>,
): PromptCachesWire {
	const caches: Record<AgentId, PromptCacheWire> = {};
	for (const { id, promptCache } of agents)
		if (promptCache !== undefined)
			caches[id] = sent(promptCache, PROMPT_CACHE_FIELDS);
	return caches;
}

export function snapshotWire(
	snapshot: AppSnapshot,
	readiness: AppReadiness,
	repositoryOf: RepositoryOf,
	homeOf: HomeOf,
	directOf: DirectOf,
): AppSnapshotWire {
	if (snapshot.revision > Number.MAX_SAFE_INTEGER) {
		throw new SnapshotWireError("snapshot revision is outside the safe range");
	}
	const children = agentsOf(snapshot).filter(
		(agent) => agent.parent !== undefined,
	);
	const workspaces: WorkspaceWire[] = drawnWorkspaces(
		snapshot,
		repositoryOf,
	).map((workspace) => ({
		id: workspace.id,
		label: workspace.label,
		location: sent(workspace.location, WORKSPACE_LOCATION_FIELDS),
		root: workspace.root,
		displayRoot: abbreviateHome(workspace.root, homeOf(workspace.location)),
		key: workspace.key,
		groupKey: groupKeyFor(workspace.key, repositoryOf(workspace.id)),
		state: sent(workspace.state, WORKSPACE_STATE_FIELDS),
		close: sent(workspace.close, CLOSE_FIELDS),
		agents: workspace.agents.map((agent) =>
			agentWire(
				agent,
				directOf,
				children.filter((child) => child.parent === agent.id),
			),
		),
		canCreateAgent: workspace.canCreateAgent,
		...(workspace.lastAgentId === undefined
			? {}
			: { lastAgentId: workspace.lastAgentId }),
		...(workspace.managed ? { managed: true as const } : {}),
		...(workspace.container === undefined
			? {}
			: { container: sent(workspace.container, CONTAINER_FIELDS) }),
		...(workspace.pinned ? { pinned: true as const } : {}),
		...(workspace.terminalEnded === undefined
			? {}
			: { terminalEnded: workspace.terminalEnded }),
		...(Object.keys(workspace.terminalLabels).length === 0
			? {}
			: { terminalLabels: workspace.terminalLabels }),
		...(Object.keys(workspace.pageLooks).length === 0
			? {}
			: { pageLooks: workspace.pageLooks }),
		...(Object.keys(workspace.touches).length === 0
			? {}
			: { touches: workspace.touches }),
		...(workspace.terminals.status === "idle" &&
		workspace.terminals.unread === undefined
			? {}
			: {
					terminals: {
						status: workspace.terminals.status,
						...(workspace.terminals.unread === undefined
							? {}
							: { unread: workspace.terminals.unread }),
					},
				}),
	}));
	const wire: AppSnapshotWire = {
		revision: snapshot.revision,
		readiness,
		selection: {
			context: sent(snapshot.selection.context, CONTEXT_FIELDS),
		},
		...(snapshot.showing === undefined ? {} : { showing: snapshot.showing }),
		workspaces,
		scratchWorkspaceId: snapshot.scratchWorkspaceId,
		...(snapshot.orchestratorAgentId === undefined
			? {}
			: { orchestratorAgentId: snapshot.orchestratorAgentId }),
		...(snapshot.orchestratorWorkspaceId === undefined
			? {}
			: { orchestratorWorkspaceId: snapshot.orchestratorWorkspaceId }),
		sidebar: sent(snapshot.sidebar, SIDEBAR_FIELDS),
		...(snapshot.keepAwake ? { keepAwake: true as const } : {}),
		smartButtons: sent(snapshot.smartButtons, SMART_BUTTONS_FIELDS),
		history: sent(snapshot.history, HISTORY_FIELDS),
		...(snapshot.historyEntry === undefined
			? {}
			: { historyEntry: snapshot.historyEntry }),
		visited: snapshot.visited.map((context) => sent(context, CONTEXT_FIELDS)),
		orchestratorView: sent(snapshot.orchestratorView, ORCHESTRATOR_VIEW_FIELDS),
	};
	if (!isSidebarWidth(wire.sidebar.width)) {
		throw new SnapshotWireError("sidebar width is outside the App Shell range");
	}
	return wire;
}

/**
 * A snapshot as the pages are sent it (`Projection.shown`): what the Agents
 * and the terminals of a machine that does not answer are doing is not known
 * now, so what they did last is not said as if it were: an Agent is drawn as
 * not known, and terminals, which speak only when there is something to say,
 * say nothing. An end nobody has seen yet (idle, unread) is as true as it was.
 *
 * What is sent, and never what main decides by: an Agent's status there (may
 * its Workspace be closed?) is the last one known.
 */
export function asKnownNow(snapshot: AppSnapshotWire): AppSnapshotWire {
	if (snapshot.workspaces.every((one) => one.silence === undefined))
		return snapshot;
	return {
		...snapshot,
		workspaces: snapshot.workspaces.map((workspace) => {
			if (workspace.silence === undefined) return workspace;
			const { terminals, ...rest } = workspace;
			return {
				...rest,
				...(terminals !== undefined && endedUnseen(terminals)
					? { terminals }
					: {}),
				agents: workspace.agents.map((agent) =>
					endedUnseen(agent.drawn)
						? agent
						: {
								...agent,
								drawn: { ...agent.drawn, status: "unknown" as const },
							},
				),
			};
		}),
	};
}

function endedUnseen(
	one: Pick<DrawnAgent, "status"> & Partial<Pick<DrawnAgent, "unread">>,
): boolean {
	return one.status === "idle" && one.unread !== undefined;
}

export function outcomeWire(
	outcome: IntentOutcome,
	readiness: AppReadiness,
	repositoryOf: RepositoryOf,
	homeOf: HomeOf,
	directOf: DirectOf,
): AppOutcomeWire {
	const snapshot = snapshotWire(
		outcome.snapshot,
		readiness,
		repositoryOf,
		homeOf,
		directOf,
	);
	return { ...sent(outcome, OUTCOME_FIELDS), snapshot };
}
