/**
 * The App Shell wire contract: everything main projects and the page draws,
 * derived from the model's shapes (`docs/window-and-pages.md`, "What a page is
 * sent is named, field by field"). What is spelled out here only the wire has:
 * a field main adds, and one the projection (`main/shell/snapshotWire.ts`) says
 * in another way.
 */

import type { TerminalFont } from "../model/fontFamily.js";
import { type AgentId, type PageId, type WorkspaceId } from "../model/ids.js";
import type { ExtensionTaskEntries } from "../model/taskCommands.js";
import type { QuestionInput } from "../model/questionInput.js";
import type { ApiAsk, BILLED_BECAUSE } from "../model/apiKey.js";
import {
	session,
	confirmation,
	agentProfile,
	agent,
	by,
	flag,
	kinds,
	kindsOf,
	listOf,
	named,
	oneOf,
	optional,
	readBy,
	such,
	type Taken,
	takes,
	text,
	whole,
	workspace,
} from "./takes.js";
import type { DrawnAgent } from "../model/drawnAgent.js";
import type { QuestionAnswerWire } from "./quickPick.js";
import type { Theme } from "../model/themes/theme.js";
import { call, family, state } from "./calls.js";
import type { SentFields, Sent } from "../model/sent.js";
import type {
	AgentSnapshot as ModelAgent,
	AppSnapshot as ModelSnapshot,
	WorkspaceSnapshot as ModelWorkspace,
	PageTouches,
} from "../model/appModel.js";
import type { PromptCache } from "../model/usage.js";
import type { MachineSilence } from "../model/machineSilence.js";
import type { TitleBarMode } from "../model/configTables/appearance.js";
import type { MacOptionIsMeta } from "../model/configTables/terminal.js";
import { AGENT_NAME_RULE, isAgentName } from "../model/agentName.js";
import type { AgentFailure } from "../model/agentFailure.js";
import type { AgentLaunch } from "../model/agentLaunch.js";
import type { AgentProfile } from "../model/agentProfile.js";
import type { AgentStatus } from "../model/agentStatus.js";
import type { Close } from "../model/close.js";
import type { ContainerAttachment } from "../model/container.js";
import type { NavigationContext } from "../model/navigationContext.js";
import type { WorkspaceLocation } from "../model/location.js";
import type {
	ResourceInspection,
	UnsavedEditorsInspection,
} from "../model/closeInspection.js";
import type { AgentGrant, HeldGrants, TerminalGrant } from "../model/grants.js";
import {
	type AppReadiness,
	type ConfirmationOutcomePurpose,
	type IntentOutcome,
} from "../model/intents.js";
import {
	type OrchestratorView,
	orchestratorPlace,
} from "../model/orchestratorView.js";
import { isSidebarWidth } from "../model/sidebarWidth.js";
import {
	type SmartButtonsSpot,
	smartButtonsSpot,
} from "../model/smartButtons.js";
import type { TerminalActivity } from "../model/terminalActivity.js";
import type { KeysByLine } from "../model/keybindings.js";

export interface AgentProfileWire
	extends Sent<
		AgentProfile,
		Record<"id" | "displayName" | "kind" | "presentation", true>
	> {
	/**
	 * A Claude profile's own `--model` (`model/agentModel.ts`); absent when its
	 * arguments name none, or it is not Claude's.
	 */
	readonly model?: string;
}
export type AgentProfilesAvailabilityWire =
	| "available"
	| "degraded"
	| "unavailable";
export type AgentProfilesDiagnosticWire =
	| "configuration_conflict"
	| "projection_unavailable";
export interface AgentProfilesWire {
	readonly availability: AgentProfilesAvailabilityWire;
	readonly diagnostic?: AgentProfilesDiagnosticWire | null;
	readonly profiles: readonly AgentProfileWire[];
}
export const AGENT_LAUNCH_FIELDS = {
	kind: true,
	step: true,
	blank: true,
} as const satisfies SentFields<AgentLaunch>;
export const AGENT_FAILURE_FIELDS = {
	code: true,
	reason: { message: true, shown: true },
	retryable: true,
	signIn: { kind: true, host: true, url: true },
} as const satisfies SentFields<AgentFailure>;
export type AgentFailureStateWire = Sent<
	AgentFailure,
	typeof AGENT_FAILURE_FIELDS
>;

export const PROMPT_CACHE_FIELDS = {
	ttlSeconds: true,
	ttlKnown: true,
	expiresAt: true,
	hitRatio: true,
	requests: true,
	misses: true,
	recacheTokens: true,
	autoCompactAt: true,
} as const satisfies SentFields<PromptCache>;
export type PromptCacheWire = Sent<PromptCache, typeof PROMPT_CACHE_FIELDS>;

/**
 * By the Agent's id; an Agent with nothing to say about one is not in it.
 * Beside the snapshot and not in it (`docs/web-ui.md`).
 */
export type PromptCachesWire = Readonly<Record<string, PromptCacheWire>>;

export interface AgentWire extends Sent<ModelAgent, typeof AGENT_FIELDS> {
	readonly drawn: DrawnAgent;
	/** Absent only in a snapshot that did not come through main (a test's). */
	readonly grants?: HeldGrants<AgentGrant>;
	/** `DirectTalk.isDirectTalk`; absent is not. */
	readonly direct?: true;
	/** Absent: the plan's subscription pays. */
	readonly billing?: "api";
	readonly billingVia?: keyof typeof BILLED_BECAUSE;
	/**
	 * The Claude account (a profile's name) the Agent was moved to when the
	 * one it started on ran out (`[claude] accounts`); absent: the account of
	 * its own profile.
	 */
	readonly account?: string;
	readonly apiAsk?: ApiAsk;
	/** Oldest first (`Credentials.questions`). Absent: none. */
	readonly credentialQuestions?: readonly CredentialQuestionWire[];
	/**
	 * The model a Claude Agent was started on, as its arguments name it. Absent
	 * when they name none.
	 */
	readonly model?: string;
	/**
	 * Its conversation stands at a turn that was cut (`stoppedAt`): said on its
	 * row until the next turn.
	 */
	readonly turnCut?: true;
}

/**
 * No colour scheme here: the shell chrome takes its colours from the colour
 * theme DevHub wears, so "light or dark" is already answered by the theme the
 * person chose.
 */
export interface AppAppearanceWire extends TerminalFont {
	readonly titleBar: TitleBarMode;
	/** The Agent panes' zoom, as a factor (`1.5` is 150 %). */
	readonly terminalZoom: number;
	readonly terminalFontThicken: boolean;
	readonly terminalScrollSensitivity: number;
	readonly terminalMargin: number;
	readonly terminalTheme: TerminalThemeWire;
	/**
	 * `[terminal] mac_option_is_meta`. It rides with the appearance because the
	 * same surfaces read it at the same moments: when a terminal is built, and
	 * live whenever settings change.
	 */
	readonly terminalMacOptionIsMeta: MacOptionIsMeta;
}
const ORCHESTRATOR_PLACE_FIELDS = {
	kind: true,
	popover: { kind: true, id: true },
	id: true,
} as const satisfies SentFields<OrchestratorView>;
export type OrchestratorPlaceWire = Sent<
	OrchestratorView,
	typeof ORCHESTRATOR_PLACE_FIELDS
>;

export const ORCHESTRATOR_VIEW_FIELDS = {
	view: ORCHESTRATOR_PLACE_FIELDS,
	arrived: true,
} as const satisfies SentFields<ModelSnapshot["orchestratorView"]>;
export type OrchestratorViewStateWire = Sent<
	ModelSnapshot["orchestratorView"],
	typeof ORCHESTRATOR_VIEW_FIELDS
>;

/**
 * The model's own intents (`UserIntent`) that a page may raise, with what each
 * takes: a page that asks for another is refused.
 */
export const pageIntent = kinds("kind", {
	select_context: {
		context: kindsOf<NavigationContext, "kind">("kind", {
			workspace: { workspaceId: workspace },
			agent: { agentId: agent },
			orchestrator: {},
		}),
		reason: optional(oneOf("explicit")),
	},
	resize_sidebar: {
		width: such(whole, isSidebarWidth, "a width the Sidebar has"),
	},
	toggle_sidebar: {},
	show_orchestrator_view: {
		view: readBy(orchestratorPlace, "a view of the Orchestrator pane"),
		reason: optional(oneOf("explicit")),
	},
	/**
	 * A task's own way back to the board: Back, when Back leads there;
	 * otherwise a navigation there.
	 */
	leave_orchestrator_view: {},
	reorder_workspaces: { order: listOf(workspace) },
	reorder_agents: { workspaceId: workspace, order: listOf(agent) },
	keep_awake: { on: flag },
	place_smart_buttons: {
		spot: optional(readBy(smartButtonsSpot, "a spot of the Smart Buttons")),
	},
	/** `resume` absent: starts afresh. */
	create_agent: {
		workspaceId: workspace,
		profileId: agentProfile,
		resume: optional(session),
	},
	rename_agent: {
		agentId: agent,
		name: such(text, isAgentName, AGENT_NAME_RULE),
	},
	/** Never false: the person takes no Agent out. */
	set_agent_managed: { agentId: agent, managed: oneOf(true) },
	set_workspace_container: {
		workspaceId: workspace,
		container: optional(
			by(
				(_given): _given is never => false,
				"left out: main alone attaches one",
			),
		),
	},
	set_workspace_managed: { workspaceId: workspace, managed: oneOf(true) },
	set_automatic_action: {
		agentId: agent,
		actionId: such(named, (id) => id.length <= 256, "an action's id"),
		automatic: flag,
	},
	request_close_agent: { agentId: agent },
	confirm_close_agent: { confirmationId: confirmation },
	restart_agent: { agentId: agent },
	confirm_restart_agent: { confirmationId: confirmation },
	mark_agent_unread: { agentId: agent },
	/**
	 * The page cannot *start* a close: only main can ask its question about the
	 * folder (`closeWorkspaceOrWorktree`), so the page's half is answering.
	 * `save`: 保存して閉じる.
	 */
	confirm_close_workspace: {
		confirmationId: confirmation,
		save: optional(oneOf(true)),
	},
});
export type PageIntent = Taken<typeof pageIntent>;

export interface AppSnapshotWire
	extends Sent<
		ModelSnapshot,
		Record<"revision" | "scratchWorkspaceId" | "historyEntry", true> & {
			readonly sidebar: typeof SIDEBAR_FIELDS;
			readonly smartButtons: typeof SMART_BUTTONS_FIELDS;
		}
	> {
	readonly showing?: WorkspaceId;
	readonly readiness: AppReadiness;
	readonly selection: { readonly context: ContextWire };
	readonly orchestratorAgentId?: AgentId;
	/** In the configuration's order. Absent: none. */
	readonly taskCommands?: readonly ExtensionTaskEntries[];
	/** Absent while none is open. */
	readonly orchestratorWorkspaceId?: WorkspaceId;
	readonly keepAwake?: true;
	/**
	 * How many toasts hid before the person saw them: the title bar's bell.
	 * Absent: none.
	 */
	readonly unreadNotifications?: number;
	/** Absent: not said yet, and a hint is its name alone. */
	readonly keysByLine?: KeysByLine;
	/**
	 * The revision of the file as it was last accepted: what a page read that
	 * follows from the settings is read again when it moves
	 * (`shell/model/settingsRevision.ts`). Absent: no file was accepted yet.
	 */
	readonly settingsRevision?: string;
	readonly workspaces: readonly WorkspaceWire[];
	/**
	 * Optional so that a snapshot written before history existed, every test
	 * fixture of the page, still reads: as nowhere to go, which is also the truth
	 * of a window that has only ever shown one thing.
	 */
	readonly history?: Sent<ModelSnapshot["history"], typeof HISTORY_FIELDS>;
	/** Absent: not said. */
	readonly visited?: readonly ContextWire[];
	readonly orchestratorView?: OrchestratorViewStateWire;
}

const SMART_BUTTONS_SPOT_FIELDS = {
	anchored: true,
	along: true,
	right: true,
	bottom: true,
} as const satisfies SentFields<SmartButtonsSpot>;
export type SmartButtonsSpotWire = Sent<
	SmartButtonsSpot,
	typeof SMART_BUTTONS_SPOT_FIELDS
>;
export const SMART_BUTTONS_FIELDS = {
	gui: SMART_BUTTONS_SPOT_FIELDS,
} as const satisfies SentFields<ModelSnapshot["smartButtons"]>;

export const SIDEBAR_FIELDS = {
	width: true,
	collapsed: true,
} as const satisfies SentFields<ModelSnapshot["sidebar"]>;

export const HISTORY_FIELDS = {
	canGoBack: true,
	canGoForward: true,
} as const satisfies SentFields<ModelSnapshot["history"]>;

const CLOSE_RESOURCE_FIELDS = {
	kind: true,
	count: true,
	each: true,
	diagnostic: true,
	reason: { message: true, shown: true },
} as const satisfies SentFields<ResourceInspection>;
export type CloseResourceWire = Sent<
	ResourceInspection,
	typeof CLOSE_RESOURCE_FIELDS
>;

const UNSAVED_EDITORS_FIELDS = {
	kind: true,
	tabs: true,
	diagnostic: true,
	reason: { message: true, shown: true },
} as const satisfies SentFields<UnsavedEditorsInspection>;
export type UnsavedEditorsWire = Sent<
	UnsavedEditorsInspection,
	typeof UNSAVED_EDITORS_FIELDS
>;

export const CONFIRMATION_FIELDS = {
	kind: true,
	inspection: {
		workspaceId: true,
		workspaceLabel: true,
		agents: CLOSE_RESOURCE_FIELDS,
		terminalProcesses: CLOSE_RESOURCE_FIELDS,
		unsavedEditors: UNSAVED_EDITORS_FIELDS,
		looseCommits: CLOSE_RESOURCE_FIELDS,
		idle: { agents: true, terminals: true },
	},
	worktree: true,
	agentId: true,
	failed: true,
} as const satisfies SentFields<ConfirmationOutcomePurpose>;
export type ConfirmationPurposeWire = Sent<
	ConfirmationOutcomePurpose,
	typeof CONFIRMATION_FIELDS
>;

export const OUTCOME_FIELDS = {
	kind: true,
	confirmationId: true,
	purpose: CONFIRMATION_FIELDS,
	operationId: true,
} as const satisfies SentFields<IntentOutcome>;
export type AppOutcomeWire = Sent<IntentOutcome, typeof OUTCOME_FIELDS> & {
	readonly snapshot: AppSnapshotWire;
};

export const CONTEXT_FIELDS = {
	kind: true,
	workspaceId: true,
	agentId: true,
} as const satisfies SentFields<NavigationContext>;
export type ContextWire = Sent<NavigationContext, typeof CONTEXT_FIELDS>;
export const TERMINAL_PALETTE_FIELDS = {
	background: true,
	foreground: true,
	cursor: true,
	cursorText: true,
	selectionBackground: true,
	selectionForeground: true,
	palette: true,
} as const satisfies SentFields<Theme>;
export type TerminalPaletteWire = Sent<Theme, typeof TERMINAL_PALETTE_FIELDS>;
/**
 * Main sends the worn theme's colours as both, whichever scheme it put the page
 * in.
 */
export interface TerminalThemeWire {
	readonly dark: TerminalPaletteWire;
	readonly light: TerminalPaletteWire;
}
export const WORKSPACE_STATE_FIELDS = {
	kind: true,
	reason: true,
	detail: true,
	step: true,
} as const satisfies SentFields<ModelWorkspace["state"]>;
export type WorkspaceStateWire = Sent<
	ModelWorkspace["state"],
	typeof WORKSPACE_STATE_FIELDS
>;

export const CLOSE_FIELDS = {
	kind: true,
	step: true,
	diagnostic: true,
	detail: true,
} as const satisfies SentFields<Close>;
export type CloseWire = Sent<Close, typeof CLOSE_FIELDS>;

export const AGENT_FIELDS = {
	id: true,
	workspaceId: true,
	profile: { id: true, kind: true, chosenModel: true },
	presentation: true,
	name: true,
	named: true,
	meta: true,
	parent: true,
	managed: true,
	ordinal: true,
	close: CLOSE_FIELDS,
	activity: true,
	asleep: true,
	standing: { kind: true },
	loop: true,
	goal: true,
	undelivered: true,
	draftEnds: true,
	automaticActions: true,
	failure: AGENT_FAILURE_FIELDS,
	launch: AGENT_LAUNCH_FIELDS,
} as const satisfies SentFields<ModelAgent>;

/** The path is `WorkspaceWire.root`, so it is not said twice. */
export const WORKSPACE_LOCATION_FIELDS = {
	kind: true,
	host: true,
} as const satisfies SentFields<WorkspaceLocation>;
export type WorkspaceLocationWire = Sent<
	WorkspaceLocation,
	typeof WORKSPACE_LOCATION_FIELDS
>;

export interface WorkspaceWire
	extends Sent<
			ModelWorkspace,
			Record<
				"id" | "label" | "root" | "key" | "canCreateAgent" | "layoutEnded",
				true
			> & {
				readonly location: typeof WORKSPACE_LOCATION_FIELDS;
				readonly state: typeof WORKSPACE_STATE_FIELDS;
				readonly close: typeof CLOSE_FIELDS;
			}
		>,
		/** Each absent while there is none. */
		Partial<Pick<ModelWorkspace, "faces">> {
	readonly agents: readonly AgentWire[];
	/**
	 * The same folder as a person writes it, `~/projects/widget`, for reading and
	 * nothing else: a page has no home directory to write it with. Until the
	 * machine has answered it is `root` unchanged.
	 */
	readonly displayRoot: string;
	/** Absent as `AgentWire.grants` is. */
	readonly terminalAccess?: Readonly<Record<PageId, HeldGrants<TerminalGrant>>>;
	/** Absent: it answers, or it is this computer. */
	readonly silence?: MachineSilence;
	/**
	 * The rows this one is grouped with: a repository and its worktrees share one.
	 * Git's answer (the main worktree's path) where git had one, else the
	 * Workspace's own key: the Sidebar has to know which drops are legal and the
	 * keys what a row moves among.
	 */
	readonly groupKey: string;
	/** `AppModel.lastAgentIn`. */
	readonly lastAgentId?: AgentId;
	/** `Workspace.managed`; absent is not. */
	readonly managed?: true;
	/** `Workspace.container`, as the state file keeps it; absent is none. */
	readonly container?: ContainerAttachmentWire;
	/** `Workspace.pinned`; absent is not. */
	readonly pinned?: true;
	/** Absent while there is none. */
	readonly touches?: PageTouches;
	/** Absent when idle and read, which the row draws as nothing at all. */
	readonly terminals?: TerminalActivityWire;
}

export interface TerminalActivityWire
	extends Sent<TerminalActivity, Record<"status", true>> {
	readonly unread?: AgentStatus;
}

export const CONTAINER_FIELDS = {
	ref: {
		by: true,
		name: true,
		project: true,
		service: true,
		configFile: true,
	},
	user: true,
	startedId: true,
} as const satisfies SentFields<ContainerAttachment>;
export type ContainerAttachmentWire = Sent<
	ContainerAttachment,
	typeof CONTAINER_FIELDS
>;

export type AppLoadState =
	| { readonly status: "loading" }
	| { readonly status: "ready"; readonly snapshot: AppSnapshotWire };

export interface CredentialQuestionWire {
	readonly id: string;
	readonly title: string;
	readonly question: string;
	readonly rows: readonly QuestionAnswerWire[];
	readonly input?: QuestionInput;
}

export const PROJECTION_CALLS = family("projection", {
	onSnapshot: state<AppSnapshotWire>({ phone: "hears", aside: "revision" }),
	onPromptCaches: state<PromptCachesWire>(),
});

/**
 * How the window's document asks for a change: an intent, answered with the
 * snapshot it left. The window's alone, for where its keyboard goes next is
 * part of it.
 */
export const INTENT_CALLS = family(
	"intent",
	{
		dispatch: call<(intent: PageIntent) => AppOutcomeWire>({
			afterSaid: true,
			heard: takes(["intent", pageIntent]),
		}),
	},
	"window",
);

/** Of a phone's page: what it asks for moves no keyboard. */
export const PHONE_INTENT_CALLS = family("phoneIntent", {
	dispatch: call<(intent: PageIntent) => AppOutcomeWire>({
		heard: takes(["intent", pageIntent]),
		phone: "acts",
	}),
});

export const APPEARANCE_CALLS = family("appearance", {
	onAppearance: state<AppAppearanceWire>({ phone: "hears" }),
});

export const AGENT_PROFILE_CALLS = family("agentProfiles", {
	onAgentProfiles: state<AgentProfilesWire>({ phone: "hears" }),
});
