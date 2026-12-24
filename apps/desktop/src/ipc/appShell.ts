/**
 * The App Shell wire contract: everything main projects and the page draws.
 *
 * What a page asks for is checked as it is declared (`pageIntent`); what main
 * says is TypeScript on both sides. The shapes are camelCase, and a union is
 * tagged by `kind`.
 *
 * A shape the model owns is not spelled again here: a list names the fields
 * of it that leave main, and both the type and the value come from the list
 * (`ipc/sent.ts`). What is spelled here is what only the wire has: a field
 * main adds, and one the projection (`model/wire.ts`) says in another way.
 */

import { session } from "./takes.js";
import type { DrawnAgent } from "../model/drawnAgent.js";
import type { QuestionAnswerWire } from "./quickPick.js";
import type { PageLook } from "../model/pageKinds.js";
import type { Theme } from "../model/themes/theme.js";
import { call, family, state } from "./calls.js";
import type { TaskCommandsWire } from "./extensionCommands.js";
import type { SentFields, Sent } from "./sent.js";
import {
	agent,
	by,
	flag,
	type PageGiven,
	kinds,
	kindsOf,
	listOf,
	made,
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
import type {
	AgentSnapshot as ModelAgent,
	AppSnapshot as ModelSnapshot,
	WorkspaceSnapshot as ModelWorkspace,
} from "../model/appModel.js";
import type { BrowserChromeWire } from "./pageHost.js";
import type { PromptCache } from "../model/usage.js";
import type { MachineSilence } from "../model/machineSilence.js";
import { type AgentId, agentProfileId } from "../model/ids.js";
import type { TitleBarMode } from "../model/configTables/appearance.js";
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
	confirmationId,
	type ConfirmationOutcomePurpose,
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

export const APP_SHELL_SCHEMA_VERSION = 1 as const;
export const MAX_SAFE_JS_INTEGER = 9007199254740991 as const;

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
/** Where the launch of an Agent that has not started stands. */
export const AGENT_LAUNCH_FIELDS = {
	kind: true,
	step: true,
	blank: true,
} as const satisfies SentFields<AgentLaunch>;
/**
 * What is known of an API key, said without it: it is there; none is; or it
 * could not be looked at (a locked Keychain), and may be there: `unread` says
 * why, complete on its own.
 */
export type KeyStateWire =
	| "registered"
	| "missing"
	| { readonly unread: string };

/**
 * What the person does about an API key that cannot be had, never the key:
 * register it at the reference `register` (`ShellBridge.registerSecret`),
 * which is offered only where none is there, or what `hint` says of why it
 * could not be read.
 */
export type KeyRemedyWire =
	| { readonly register: string; readonly hint?: undefined }
	| { readonly register?: undefined; readonly hint: string };

/**
 * Why an operation on one Agent was refused: drawn in that Agent's own pane
 * and on its own row, never as an app-wide alert (a failure is shown at its
 * subject). While a machine's Tailscale sign-in (`signIn`) waits, the
 * machine's own notice says it, with its link (`tailscaleSignInNotice.ts`);
 * once it failed, the Agent's toast offers Retry
 * (`FailureAnswers.startAgain`).
 */
export const AGENT_FAILURE_FIELDS = {
	code: true,
	reason: { message: true, shown: true },
	retryable: true,
	signIn: { state: true, host: true, url: true },
} as const satisfies SentFields<AgentFailure>;
export type AgentFailureStateWire = Sent<
	AgentFailure,
	typeof AGENT_FAILURE_FIELDS
>;

/** A Claude conversation's prompt cache. */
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
 * Each GUI Claude Agent's prompt cache, by the Agent's id, as DevHub worked it
 * out from its conversation's usage; an Agent with nothing to say about one is
 * not in it. A state of its own, not a part of the snapshot: it moves with
 * every request to the model, and all it draws is a line of a row's tooltip.
 */
export type PromptCachesWire = Readonly<Record<string, PromptCacheWire>>;

/**
 * An Agent as a page is sent it: the Agent's own (`AGENT_FIELDS`), and beside
 * it what main joins to it, each under a name of its own.
 */
export interface AgentWire extends Sent<ModelAgent, typeof AGENT_FIELDS> {
	/** How it is drawn, which is not its own to say (`drawnAgent`). */
	readonly drawn: DrawnAgent;
	/**
	 * What this Agent may do, checked (`model/grants.ts`): its
	 * browser grants and the ones beside them, with whose word each is, the fact `BrowserAgents` keeps,
	 * added to every snapshot a page is handed (`Projection`).
	 * Absent only in a snapshot that did not come through main (a test's).
	 */
	readonly grants?: HeldGrants<AgentGrant>;
	/**
	 * Direct talk: the person talks with it themselves
	 * (`DirectTalk.isDirectTalk`), so it is theirs to look at for now
	 * (`orchestratorsAgent`); absent is not.
	 */
	readonly direct?: true;
	/**
	 * The Agent's session is billed to an API key, for as long as it is, not
	 * only while a turn runs (`apiBillingOf`, `main/agent/claudeBilling.ts`);
	 * absent: the CLI on its subscription.
	 */
	readonly billing?: "api";
	/**
	 * Why, with `billing`: `"api_switch"`, the API key DevHub put it on while
	 * the subscription is out (`[claude] api_switch`); `"profile"`,
	 * its profile hands the CLI a key (`ANTHROPIC_API_KEY` in its `secrets`).
	 */
	readonly billingVia?: "api_switch" | "profile";
	/**
	 * The Claude account (a profile's name) the Agent was moved to when the
	 * one it started on ran out (`[claude] accounts`); absent: the account of
	 * its own profile.
	 */
	readonly account?: string;
	/**
	 * Claude's 5-hour limit stopped this Agent and DevHub asks whether to go
	 * on with the API key (`[claude] api_switch_five_hour = "ask"`): when it
	 * resets, and the names of every Agent the one answer covers.
	 */
	readonly apiAsk?: {
		readonly resetsAt?: number;
		readonly agents: readonly string[];
		/**
		 * No API key can be read: 「API で続ける」 is not offered, and this is
		 * what the person does about it.
		 */
		readonly noKey?: KeyRemedyWire;
	};
	/**
	 * DevHub's questions to the person about this Agent's use of a secret
	 * (`Credentials.questions`: a login filled, a command run with a secret,
	 * a use of ssh), oldest first: drawn as cards in its conversation and
	 * answered through `answerCredentialQuestion`. Absent: none.
	 */
	readonly credentialQuestions?: readonly CredentialQuestionWire[];
	/**
	 * The model a Claude Agent was started on, as its arguments name it
	 * (`--model`): its profile's own, or the one its launch chose over it
	 * (`model/agentModel.ts`). Absent when they name none.
	 */
	readonly model?: string;
	/**
	 * Its conversation stands at a turn that was cut, its program gone in the
	 * middle of it (`stoppedAt`): said on its row until the next turn.
	 */
	readonly turnCut?: true;
}

/**
 * No colour scheme here: the shell chrome takes its colours from the colour
 * theme DevHub wears, so "light or dark" is already answered by the theme the
 * person chose. This carried a `colorScheme` that was the constant `"light"`
 * however the app was actually painted — a field the page could read, believe
 * and be wrong about.
 */
export interface AppAppearanceWire {
	/**
	 * Which chrome this window was built with.
	 *
	 * The window itself is the same either way — a transparent native bar with
	 * the traffic lights inset — so this is not something the page could work
	 * out by looking: it is the whole instruction. With `shown` the page draws
	 * the bar and the Sidebar starts below it; with `hidden` there is no bar
	 * and the Sidebar keeps the lights' band clear itself. It is fixed for the
	 * life of the window (changing it takes a relaunch), and it rides here
	 * because the page already has one channel for "what does the chrome look
	 * like".
	 */
	readonly titleBar: TitleBarMode;
	readonly terminalFontFamily: string;
	/** `[appearance] terminal_font_size`, unzoomed: the zoom is `terminalZoom`. */
	readonly terminalFontSize: number;
	readonly terminalLineHeight: number;
	/**
	 * The Agent panes' zoom, as a page zoom factor (`1.5` is 150 %): DevHub's
	 * own state, never the settings file's (`model/terminalZoom.ts`). The
	 * document applies it as CSS `zoom` to the regions that draw the Agent
	 * panes (`ShellDocument.tsx`); nothing else is zoomed by it.
	 */
	readonly terminalZoom: number;
	/** `[appearance] terminal_font_thicken`. See `AppearanceConfig`. */
	readonly terminalFontThicken: boolean;
	/** A multiplier on wheel and trackpad scrolling. See `AppearanceConfig`. */
	readonly terminalScrollSensitivity: number;
	readonly terminalMargin: number;
	readonly terminalTheme: TerminalThemeWire;
	/**
	 * `[terminal] mac_option_is_meta`: `false`, `true` or `"left"`. It rides
	 * with the appearance because it is read by the same surfaces at the same
	 * moments — when a terminal is built, and live whenever settings change.
	 */
	readonly terminalMacOptionIsMeta: boolean | "left";
}
/** What the Orchestrator screen's left pane shows: a view, or a page over it. */
const ORCHESTRATOR_PLACE_FIELDS = {
	kind: true,
	popover: true,
	id: true,
} as const satisfies SentFields<OrchestratorView>;
export type OrchestratorPlaceWire = Sent<
	OrchestratorView,
	typeof ORCHESTRATOR_PLACE_FIELDS
>;

/**
 * The model's word on what the Orchestrator pane shows, in the snapshot: the
 * pane draws it (`usePaneView`). `arrived` says which way it came, for the
 * stack's motion: back slides in from the leading edge.
 */
export const ORCHESTRATOR_VIEW_FIELDS = {
	view: ORCHESTRATOR_PLACE_FIELDS,
	arrived: true,
} as const satisfies SentFields<ModelSnapshot["orchestratorView"]>;
export type OrchestratorViewStateWire = Sent<
	ModelSnapshot["orchestratorView"],
	typeof ORCHESTRATOR_VIEW_FIELDS
>;

const confirmation = made(confirmationId, "a question's id");

/**
 * What a page asks the model for: the model's own intents (`UserIntent`),
 * those a page may raise, with what each takes. Main's own (a rename back, a
 * container attached, a Workspace opened) are not among them, and a page that
 * asks for one is refused.
 */
export const pageIntent = kinds("type", {
	/**
	 * `reason: "explicit"`: somebody chose to go there — a click on its Sidebar
	 * row — so it is a place for Back and Forward at once. Absent is passing
	 * through (the Sidebar's keyboard), recorded only once something is done
	 * there (`NavigationReason`, `model/intents.ts`).
	 */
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
	/** Show the Sidebar as its icon rail, or give it its width back. */
	toggle_sidebar: {},
	/**
	 * The Orchestrator pane shows `view`, selecting the Orchestrator row if it
	 * is not. `reason: "explicit"` is a navigation — a card opened, a
	 * `devhub:task` link, a file opened — and pushes an entry; absent
	 * writes the entry in place (a tab, a task that left the board).
	 */
	show_orchestrator_view: {
		view: readBy(orchestratorPlace, "a view of the Orchestrator pane"),
		reason: optional(oneOf("explicit")),
	},
	/**
	 * A task's own way back to the board: Back, when Back leads there;
	 * otherwise a navigation there.
	 */
	leave_orchestrator_view: {},
	/**
	 * Where the top-level rows go, whole, as the person just arranged them.
	 *
	 * See `model/workspaceOrder.ts` for what may move where. It is the whole
	 * list and not "this one moved there" so that the model has nothing to work
	 * out, and cannot come to a different answer from the sidebar the person was
	 * looking at.
	 */
	reorder_workspaces: { order: listOf(workspace) },
	/** The same, one level down: every Agent of this workspace, in order. */
	reorder_agents: { workspaceId: workspace, order: listOf(agent) },
	/** The Keep awake switch (`main/shell/keepAwake.ts`). */
	keep_awake: { on: flag },
	/**
	 * Where the GUI Agents' Smart Buttons were dragged to: anchored to an
	 * edge of the composer, or free in whole pixels from the
	 * pane's right and bottom edges; absent puts them back in their default
	 * spot. See `model/smartButtons.ts`.
	 */
	place_smart_buttons: {
		spot: optional(readBy(smartButtonsSpot, "a spot of the Smart Buttons")),
	},
	/**
	 * `resume`: an earlier session of the profile's CLI to go on with, by the id
	 * `listAgentSessions` gave it. Absent starts afresh.
	 */
	create_agent: {
		workspaceId: workspace,
		profileId: made(agentProfileId, "an Agent profile's id"),
		resume: optional(session),
	},
	rename_agent: {
		agentId: agent,
		name: such(text, isAgentName, AGENT_NAME_RULE),
	},
	/**
	 * Under the orchestrator's management (`AgentWire.managed`): an Agent
	 * row's Manage with Orchestrator. Main tells the orchestrator
	 * (`person.manage_agent`); never the orchestrator itself. The person
	 * never takes one out: only DevHub does, not through the page.
	 */
	set_agent_managed: { agentId: agent, managed: oneOf(true) },
	/**
	 * Detach the container that is the Workspace's toolchain. One is attached
	 * by main, once it has found it (`main/shell/workspaceContainers.ts`).
	 */
	set_workspace_container: {
		workspaceId: workspace,
		container: optional(
			by(
				(_given): _given is never => false,
				"left out: main alone attaches one",
			),
		),
	},
	/** The same of a Workspace (`WorkspaceWire.managed`), and only ever into it. */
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
	 * Answer the question a close asked before it did anything.
	 *
	 * The page cannot *start* a close. A close has a question about the folder
	 * that only main can ask (`closeWorkspaceOrWorktree`), and every question a
	 * close has is answered before its first destructive step — so main owns
	 * the way in, and the page's half is answering. `save`: 保存して閉じる, the
	 * unsaved files are written first.
	 */
	confirm_close_workspace: {
		confirmationId: confirmation,
		save: optional(oneOf(true)),
	},
});
export type PageIntent = Taken<typeof pageIntent>;
/** The same as a page spells it, its ids plain text. */
export type AppIntentWire = PageGiven<PageIntent>;

export type AppOutcomeWire =
	| { readonly kind: "noop"; readonly snapshot: AppSnapshotWire }
	| { readonly kind: "updated"; readonly snapshot: AppSnapshotWire }
	| {
			readonly confirmationId: string;
			readonly kind: "confirmation_required";
			readonly purpose: ConfirmationPurposeWire;
			readonly snapshot: AppSnapshotWire;
	  }
	| {
			readonly kind: "deferred";
			readonly operationId: string;
			readonly snapshot: AppSnapshotWire;
	  }
	| { readonly kind: "detached"; readonly snapshot: AppSnapshotWire }
	| {
			readonly kind: "persistence_degraded";
			readonly snapshot: AppSnapshotWire;
	  };
export interface AppSnapshotWire
	extends Sent<
		ModelSnapshot,
		Record<"revision" | "scratchWorkspaceId" | "historyEntry", true> & {
			readonly sidebar: typeof SIDEBAR_FIELDS;
			readonly smartButtons: typeof SMART_BUTTONS_FIELDS;
		}
	> {
	/** The Workspace the content area holds; absent: none (`AppModel.showing`). */
	readonly showing?: string;
	readonly readiness: AppReadiness;
	readonly schemaVersion: 1;
	readonly selection: { readonly context: ContextWire };
	/**
	 * The agent the Orchestrator row shows, while one is assigned. It is
	 * drawn on that row, not under its Workspace.
	 */
	readonly orchestratorAgentId?: AgentId;
	/**
	 * The enabled extensions' task entries (`command.task`), in the
	 * configuration's order: a task's action area offers those whose `when`
	 * holds (`model/taskCommands.ts`). Absent: none.
	 */
	readonly taskCommands?: readonly TaskCommandsWire[];
	/**
	 * The Workspace that is the Orchestrator row's (the orchestrator's
	 * folder), as Scratch's is Scratch's: never one of the ordinary rows, its
	 * other agents drawn under the Orchestrator row. Absent while none is
	 * open. See `docs/orchestrator.md`.
	 */
	readonly orchestratorWorkspaceId?: string;
	/** The Keep awake switch is on: the Mac is kept from idle sleep. */
	readonly keepAwake?: true;
	/**
	 * How many toasts in the notification history hid before the person saw
	 * them (`model/notificationHistory.ts`): the title bar's bell. Main's,
	 * added to the model's snapshot (`projected`); absent: none.
	 */
	readonly unreadNotifications?: number;
	/**
	 * Every line a key runs, with the keys that run it, from the bindings in
	 * effect (`model/keybindings.ts`, `keysByLine`): what every key hint
	 * reads (`nameWithKeys`), so a rebound key is the key each one names.
	 * Main's, added to the model's snapshot (`projected`); absent: not said
	 * yet, and a hint is its name alone.
	 */
	readonly keysByLine?: Readonly<Record<string, readonly string[]>>;
	/**
	 * Which settings DevHub runs on: the revision of the file as it was last
	 * accepted. What a page read that follows from the settings is read again
	 * when it moves (`shell/model/settingsRevision.ts`). Main's, added to the
	 * model's snapshot (`projected`); absent: no file was accepted yet.
	 */
	readonly settingsRevision?: string;
	readonly workspaces: readonly WorkspaceWire[];
	/**
	 * Whether Back and Forward would go anywhere: what enables the title
	 * bar's arrows.
	 *
	 * Optional so that a snapshot written before history existed — every test
	 * fixture of the page — still reads, and reads as nowhere to go, which is
	 * also the truth of a window that has only ever shown one thing.
	 */
	readonly history?: Sent<ModelSnapshot["history"], typeof HISTORY_FIELDS>;
	/** What was selected before now, the latest first (`ModelSnapshot.visited`); absent: not said. */
	readonly visited?: readonly ContextWire[];
	/** The Orchestrator pane, as the model has it (`OrchestratorViewStateWire`). */
	readonly orchestratorView?: OrchestratorViewStateWire;
	/**
	 * How many closed Agents and Workspaces `Cmd+Q Shift+T` could reopen
	 * (`model/recentlyClosed.ts`). Main's, so only main's own snapshot for the
	 * chords and the command line says it; absent means not said, and the command
	 * is offered for main to decide.
	 */
	readonly recentlyClosed?: number;
	/**
	 * The keys are in the selected Workspace's tree, not the Sidebar: there
	 * `Cmd+Q X`, `,`, `N` and `P` are the pane's and the tab's. Main's, like
	 * `recentlyClosed`; absent is not.
	 */
	readonly keysInPanes?: true;
	/**
	 * The selected Workspace's browser, which its commands ask of
	 * (`model/browserCommands.ts`): main's, like `recentlyClosed`.
	 */
	readonly browser?: BrowserChromeWire;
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

/**
 * The question an act asks before it does anything. Its subject is *in* it,
 * not beside it: a question that cannot say what it is about is one that can
 * be answered about the wrong thing.
 */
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
} as const satisfies SentFields<ConfirmationOutcomePurpose>;
export type ConfirmationPurposeWire = Sent<
	ConfirmationOutcomePurpose,
	typeof CONFIRMATION_FIELDS
>;

/** What is selected. */
export const CONTEXT_FIELDS = {
	kind: true,
	workspaceId: true,
	agentId: true,
} as const satisfies SentFields<NavigationContext>;
export type ContextWire = Sent<NavigationContext, typeof CONTEXT_FIELDS>;
/** A theme's colours, as a terminal wears them. */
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
 * Both schemes travel together, for which one applies is the page's business.
 * Main sends the worn theme's colours as both: they are the colours of the one
 * theme DevHub is wearing, whichever scheme it put the page in.
 */
export interface TerminalThemeWire {
	readonly dark: TerminalPaletteWire;
	readonly light: TerminalPaletteWire;
}
/** Whether a Workspace's folder is there, and why not, or that it is not open. */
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

/** What the close of a Workspace or an Agent has to say, so its row can say it. */
export const CLOSE_FIELDS = {
	kind: true,
	step: true,
	diagnostic: true,
	detail: true,
} as const satisfies SentFields<Close>;
export type CloseWire = Sent<Close, typeof CLOSE_FIELDS>;

/** What a page is sent of an Agent, as the snapshot has it. */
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
	standing: { at: true },
	loop: true,
	goal: true,
	undelivered: true,
	draftEnds: true,
	automaticActions: true,
	failure: AGENT_FAILURE_FIELDS,
	launch: AGENT_LAUNCH_FIELDS,
} as const satisfies SentFields<ModelAgent>;

/**
 * Where a Workspace's folder is: which host a row is on. The path is
 * `WorkspaceWire.root`, so it is not said twice.
 */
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
			"id" | "label" | "root" | "key" | "canCreateAgent" | "terminalEnded",
			true
		> & {
			readonly location: typeof WORKSPACE_LOCATION_FIELDS;
			readonly state: typeof WORKSPACE_STATE_FIELDS;
			readonly close: typeof CLOSE_FIELDS;
		}
	> {
	readonly agents: readonly AgentWire[];
	/**
	 * The same folder, written the way a person writes it: `~/projects/widget`.
	 *
	 * A second field rather than an abbreviation made where it is drawn, because
	 * abbreviating needs a home directory and a page has none it could use. The
	 * home is *that machine's* — a Workspace on a NAS is under `/volume1/home/x`
	 * and this Mac's `/Users/…` is not a prefix of it — and main is the only
	 * side that can ask a machine anything. A page doing it with `os.homedir()`
	 * it does not have would be right about local rows and quietly wrong about
	 * every remote one.
	 *
	 * It is for reading and nothing else. `root` is still what identifies the
	 * Workspace, keys its sessions, is handed to git and is printed by the CLI.
	 * Until the machine has answered — a host DevHub has not reached yet — this
	 * is `root` unchanged, which is the true path either way.
	 */
	readonly displayRoot: string;
	/**
	 * What each of the Workspace's panes' terminal lets Agents do with it
	 * (`model/terminalAccess.ts`), by pane id: the fact main keeps (its
	 * `GrantStore` of terminals), added to every snapshot a page is handed
	 * (`Projection`). Absent only in a snapshot that did not
	 * come through main (a test's). Each Agent's grants are its own
	 * (`AgentWire.grants`).
	 */
	readonly terminalAccess?: Readonly<Record<string, HeldGrants<TerminalGrant>>>;
	/**
	 * Its machine does not answer (`Runtime.silence`): since when, and what
	 * DevHub does about it. Added as `terminalAccess` is. What is drawn from
	 * the machine is not current while this is here, and says so where it
	 * stands. Absent: it answers, or it is this computer.
	 */
	readonly silence?: MachineSilence;
	/**
	 * The rows this one is grouped with: a repository and its worktrees share
	 * one, and everything else is a group of one.
	 *
	 * It is git's answer (the main worktree's path) where git had one, and the
	 * workspace's own key where it did not. It travels on the row because two
	 * readers need it — the sidebar, to know which drops are legal, and the
	 * chords, to know what a row moves among — and the projection is the one
	 * place that has git's answer. A second reader working it out for itself is
	 * a second answer waiting to disagree with the order on screen.
	 */
	readonly groupKey: string;
	/**
	 * The Agent last selected in this workspace, if it is still running.
	 *
	 * What `Cmd+Q Cmd+J` comes back to. See `AppModel.lastAgentIn`.
	 */
	readonly lastAgentId?: AgentId;
	/**
	 * Under the orchestrator's management (`Workspace.managed`, the same flag
	 * as `AgentWire.managed`), so the Sidebar draws it under the Orchestrator
	 * row, in its lane, and it takes no digit. Absent is not.
	 */
	readonly managed?: true;
	/**
	 * The container attached as its toolchain (`Workspace.container`), as the
	 * state file keeps it; absent is none.
	 */
	readonly container?: ContainerAttachmentWire;
	/**
	 * The person opened it explicitly (`Workspace.pinned`: prefix `f` or `i`,
	 * or `devhub --tell` from the person's side):
	 * the only Workspaces drawn among their rows, even when it is managed.
	 * Absent is not.
	 */
	readonly pinned?: true;
	/**
	 * What each of its terminal panes is called, by id (`model/pageLabel.ts`):
	 * main's, from the PTY server, for a pane never drawn as for one on
	 * screen. Absent while it has none.
	 */
	readonly terminalLabels?: Readonly<Record<string, string>>;
	/**
	 * What its panes' pages that are drawn as other than their kind are drawn
	 * as (the file tree), by id. Absent while there is none.
	 */
	readonly pageLooks?: Readonly<Record<string, PageLook>>;
	/**
	 * The pages its Agents are acting on in their turns, by kind and id
	 * (`pageOfKind`): the Agent's id. The tab and the panes showing one
	 * wear that Agent's colour. Absent while there is none.
	 */
	readonly touches?: Readonly<Record<string, string>>;
	/**
	 * What the Workspace's own terminals are doing, in an Agent's terms:
	 * `working` while a command runs in any of its tmux panes, and `unread`
	 * (always `idle`) while one finished unseen. Absent when there is nothing
	 * to say — idle and read — which the row draws as nothing at all.
	 */
	readonly terminals?: TerminalActivityWire;
}

/** See `WorkspaceWire.terminals` and `model/terminalActivity.ts`. */
export interface TerminalActivityWire
	extends Sent<TerminalActivity, Record<"status", true>> {
	readonly unread?: AgentStatus;
}

/** A Workspace's container (`docs/container-workspaces.md`). */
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

/**
 * One question of DevHub's about a secret, as a page draws it
 * (`main/secrets/credentials.ts`, `CredentialQuestion`): its words are
 * DevHub's, and the answers are its rows.
 */
export interface CredentialQuestionWire {
	readonly id: string;
	readonly title: string;
	readonly question: string;
	readonly rows: readonly QuestionAnswerWire[];
	/**
	 * What the person types with the row whose word is `row`: the field's
	 * name, and the checkbox that keeps what was typed, when offered.
	 * Masked as typed; the other rows take nothing typed.
	 */
	readonly input?: {
		readonly row: string;
		readonly label: string;
		readonly remember?: string;
	};
}

/** The model as main projects it. How a page asks for a change is `INTENT_CALLS`. */
export const PROJECTION_CALLS = family("projection", {
	onSnapshot: state<AppSnapshotWire>({ phone: "hears", aside: "revision" }),
	/** The window's alone: a phone has no tooltips. */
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
		dispatch: call<(intent: AppIntentWire) => AppOutcomeWire, [PageIntent]>({
			heard: takes(["intent", pageIntent]),
		}),
	},
	"window",
);

/** The same of a phone's page: what it asks for moves no keyboard. */
export const PHONE_INTENT_CALLS = family("phoneIntent", {
	dispatch: call<(intent: AppIntentWire) => AppOutcomeWire, [PageIntent]>({
		heard: takes(["intent", pageIntent]),
		phone: "acts",
	}),
});

/** What the person wrote in their settings about how DevHub should look. */
export const APPEARANCE_CALLS = family("appearance", {
	onAppearance: state<AppAppearanceWire>({ phone: "hears" }),
});

/** The agents Settings knows how to start, and whether discovery could say. */
export const AGENT_PROFILE_CALLS = family("agentProfiles", {
	onAgentProfiles: state<AgentProfilesWire>({ phone: "hears" }),
});
