/**
 * The App Shell, in the main process.
 *
 * Everything the main process holds meets here: the model that owns
 * Workspaces and Agents, the config file, the state file, the terminals,
 * browsers and Agents' processes, and the page that draws all of it. One rule
 * keeps this file from becoming a pile of async callbacks:
 *
 * **The model never performs an effect.** It emits one, tagged with a token,
 * and this file performs it and hands the result back. So every path into the
 * model is `dispatch` or `accept`, every path out is an effect, and a stale
 * answer to a superseded operation is rejected rather than applied to whatever
 * happens to be current.
 */

import type { ExtensionGround } from "./extensionHostWiring.js";
import { itemNow } from "../../model/itemRenames.js";
import { ISSUE_LINK_KEY } from "../orchestrator/invariant.js";
import { openAgentIds } from "./openIds.js";
import {
	namedFailureAt,
	failureStack,
	setRuntimeVersion,
	failureText,
} from "../../model/failure.js";
import { onceSoon } from "./onceSoon.js";
import type { PageId } from "../../model/pageId.js";
import { homeLocation } from "../runtime/machineHome.js";
import {
	drawnWorkspaceOrder,
	drawnWorkspaces,
} from "../../model/drawnOrder.js";
import { LET_GO_UNREAD } from "../storage/fileSaid.js";
import {
	machineIdOf,
	type MachineId,
	isThisMachine,
	rootHere,
} from "../../model/machineId.js";
import type { PreviousExit } from "../../ipc/settings.js";
import { raisedMark } from "../../model/raised.js";
import { SYSTEM_CLOCK } from "../../model/clock.js";
import { ownDirectory } from "../../model/profile.js";
import { AgentMoves } from "../agent/agentMoves.js";
import { describeKeys } from "../../model/keybindings.js";
import { drawnLine } from "../../model/notice.js";
import { LANDING_BOUND_MS } from "./heldKeys.js";
import { CommandLineHistory } from "./commandLineHistoryFile.js";
import { conversationAnswers } from "./conversationAnswers.js";
import { Grouping } from "../group/grouping.js";
import { startPerfProbe } from "../orchestrator/perfProbe.js";
import { startMainPerf } from "../perfRecorder.js";
import { startupTrace } from "../diagnostics/startupTrace.js";
import { afterFirstTerminal, terminalShown } from "./launchMilestones.js";
import { randomUUID } from "node:crypto";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { devhubProduct } from "../product.js";
import { NoticeJournal } from "../diagnostics/notices.js";
import { retiredConfigPaths } from "../../model/configPaths.js";
import {
	noticeAbout,
	noticeOf,
	Notices,
	settingsFileUnread,
	settingsLeftOut,
} from "./notices.js";
import { electron } from "../electron.js";
import { setHandoffWitness } from "./systemHandoff.js";
import { privacyRefusals } from "./privacyRefusals.js";
import { unfollowedFolders } from "./unfollowedFolders.js";
import {
	answerCalls,
	pageIpc,
	phoneIpc,
	reportMessageFailures,
} from "../pageIpc.js";
import {
	ORCHESTRATOR_BOARD_CALLS,
	type OrchestratorBoardWire,
} from "../../ipc/orchestratorBoard.js";
import { WINDOW_CALLS } from "../../ipc/window.js";
import {
	type AppSnapshotWire,
	AGENT_PROFILE_CALLS,
	PROJECTION_CALLS,
} from "../../ipc/appShell.js";
import { AppCoordinator, type Effect } from "../../model/coordinator.js";
import { formatDevhubLink } from "../../model/devhubLink.js";
import { locationKey, workspaceAt } from "../../model/location.js";
import {
	agentId as parseAgentId,
	workspaceId as parseWorkspaceId,
	type AgentId,
} from "../../model/ids.js";
import { isClosing } from "../../model/close.js";
import { SheetActs } from "./sheetActs.js";
import { OpenedFolders } from "./openedFolder.js";
import { Operations } from "./operations.js";
import { BY_PERSON, WorkspaceOpenings } from "./workspaceOpenings.js";
import {
	askFolderTrust,
	wireWorkspaceSettings,
} from "./workspaceSettingsWiring.js";
import { confirmationId as parseConfirmationId } from "../../model/intents.js";
import { Containers } from "./workspaceContainers.js";
import { machineOfAgent, workspaceMachines } from "./workspaceMachines.js";
import { startGate } from "../startGate.js";
import type { ControlHandlers } from "../cli/controlServer.js";
import { openInstalledExtensions } from "./installedExtensions.js";
import { sayLoginEnvironment } from "./startNotices.js";
import { answerWorkspaceOpenings } from "./workspaceOpeningCalls.js";
import { answerOrchestratorCalls } from "./orchestratorCalls.js";
import { PagePublication } from "./pagePublication.js";
import { wireSessionMeta } from "./sessionMetaWiring.js";
import { PagesShown } from "./pagesShown.js";
import { SaidNotices } from "./saidNotices.js";
import { UntrustedFolders } from "./untrustedFolders.js";
import { agentProgramMissing, resolveGit } from "./programs.js";
import { PickerLookups } from "./pickerLookups.js";
import { WorkspaceFiles } from "./workspaceFiles.js";
import { PICKER_CALLS } from "../../ipc/picker.js";
import { EnabledExtensions } from "./enabledExtensions.js";
import { EditorSettings } from "./editorSettings.js";
import { wireEditors } from "./editorWiring.js";
import { CredentialCards } from "./credentialCards.js";
import { SecretsWiring } from "./secretsWiring.js";
import { answerDraftCalls } from "./draftCalls.js";
import { KeptRecords } from "./keptRecords.js";
import { takeQueuedInjections } from "./queuedInjections.js";
import { LateServices, type StartedServices } from "./lateServices.js";
import { FinishedWork } from "./finishedWork.js";
import { FolderOpens } from "./folderOpens.js";
import { OrchestratorForks } from "./orchestratorForks.js";
import { ChildAgents } from "./childAgents.js";
import { OwnSessions } from "./ownSessions.js";
import { PastSessions } from "./pastSessions.js";
import { answerPickerCalls } from "./pickerCalls.js";
import { OpenSessions } from "./openSessions.js";
import { EndedTaskAgents } from "./endedTaskAgents.js";
import { QuickText } from "./quickText.js";
import { openWorkspace } from "./openNamed.js";
import { OrchestratorFeed } from "./orchestratorFeed.js";
import { OrchestratorHome } from "./orchestratorHome.js";
import { EscalationFolders } from "./escalationFolders.js";
import { RecentlyClosed } from "./recentlyClosed.js";
import { sessionListing } from "./sessionListing.js";
import { WorktreeResume } from "./worktreeResume.js";
import { ProfileUsability } from "./profileUsability.js";
import { Projection } from "./projection.js";
import { Pushes } from "./pushes.js";
import { DevhubCommands } from "./devhubCommands.js";
import { answerTerminalLinks, CliOpens } from "./cliOpens.js";
import { CliRequests } from "./cliRequests.js";
import { LinkedFiles } from "./linkedFiles.js";
import { CommandLine } from "./commandLine.js";
import { Panes, PERSON } from "./panes.js";
import { answerPhone } from "../web/phoneParts.js";
import { ExtensionWorkspaces } from "./extensionWorkspaces.js";
import { WindowLook } from "./windowLook.js";
import { ExtensionCommands } from "./extensionCommands.js";
import { wireExtensionHosts } from "./extensionHostWiring.js";
import { wireExtensionServices } from "./extensionServiceWiring.js";
import { SystemNotifications } from "./systemNotifications.js";
import { trustSettings } from "./trustSettings.js";
import { trustAwaited } from "./trustSheet.js";
import { wireFolderTrust, wireTrustSheet } from "./trustWiring.js";
import { answerNoticeCalls, PageNotices } from "./pageNotices.js";
import { AppCommands } from "./appCommands.js";
import { BrowserImport } from "./browserImport.js";
import { wireBrowsers } from "./browserWiring.js";
import { chordHost } from "./chordHost.js";
import { answerLinkCalls, DevhubLinks } from "./devhubLinks.js";
import { AgentBilling } from "./agentBilling.js";
import { ProfileUnavailable } from "./agentFailure.js";
import { customThemesOf } from "../../model/configTables/themes.js";
import { themeSelectionOf, type Config } from "../../model/config.js";
import type { TerminalGrant } from "../../model/grants.js";
import { GrantStore } from "../../model/grantStore.js";
import { endedCleanly, type BesidesModel } from "../../model/stateRecord.js";
import { StateFile } from "../storage/stateFile.js";
import { shellWindow, shellDocument } from "./shellWindow.js";
import type { BrowserHost } from "../browser/browserHost.js";
import { setLinkOpener } from "./externalLinks.js";
import { FailureAnswers } from "./failureAnswers.js";
import type { EditorHost } from "../editorHost/editorHost.js";
import { Questions } from "../questions/questions.js";
import { tmuxPtyServers } from "../pty/tmux/tmuxPtyServer.js";
import { owedLook, WindowAttention, platformDock } from "./windowAttention.js";
import { answerWindowCalls } from "./windowCalls.js";
import { tellWindowKey } from "./windowKey.js";
import { WorkspaceClosing } from "./workspaceClosing.js";
import { KeepAwake, platformPowerBlocker } from "./keepAwake.js";
import { injectionFailures } from "./agentFailureNotices.js";

/**
 * Which app-wide condition the repository watcher's diagnostic is.
 *
 * One source, so one name: every look publishes either a reason the last round
 * was incomplete or nothing at all, so a notice raised under this name is
 * replaced or retracted by the next look and by nothing else.
 */
const REPOSITORY_STATUS_CONDITION = "repository_status";
/** The Orchestrator in saving because a plan window is over `saving_threshold`. */
const ORCHESTRATOR_SAVING_CONDITION = "orchestrator_saving";
/** `settings.toml` refused, or entries of it left out: one notice while either holds. */
const SETTINGS_REFUSED = "settings_refused";
/** A machine's Tailscale sign-in while one stands; one DevHub has nothing to do with has none. */
function signInOf(machine: MachineId): TailscaleSignIn | undefined {
	return liveRuntime(machine)?.tailscaleSignIn();
}
import { appearanceMode } from "./appearanceMode.js";
import { AskedAgents } from "./askedAgent.js";
import { AGENT_ACTION_CALLS } from "../../ipc/agentActions.js";
import type { RegionKind } from "../../ipc/calls.js";
import { GROUPING_CALLS } from "../../ipc/group.js";
import { NOTICE_CALLS, type NoticeSettingsWire } from "../../ipc/notices.js";
import { ROW_CALLS } from "../../ipc/rows.js";
import { REPOSITORY_STATUS_CALLS } from "../../ipc/repositoryStatus.js";
import { USAGE_LIMIT_CALLS } from "../../ipc/usageLimits.js";
import { wireTerminals } from "./terminalWiring.js";
import type { DevhubOwner } from "../terminal/owner.js";
import { remoteProfileTag } from "../runtime/profileTag.js";
import { controlSocketPath } from "../cli/protocol.js";
import type { HostRoads } from "../cli/hostRoads.js";
import {
	sleepSettingsOf,
	goalSettingsOf,
	limitResumeSettingsOf,
	loopCapsOf,
} from "./agentConversations.js";
import { AgentEffects } from "./agentEffects.js";
import { wireAgents } from "./agentWiring.js";
import { EngineClient, electronEngineLauncher } from "../agentEngine/client.js";
import { engineInMain } from "../agentEngine/inMain.js";
import { LocalRuntime } from "../runtime/local.js";
import { SYSTEM_ENVIRONMENT } from "../runtime/machineScript.js";
import { PtyHostClient, electronPtyHostLauncher } from "../ptyHost/client.js";
import { TaskStore } from "../orchestrator/taskStore.js";
import { OrchestratorService } from "../orchestrator/orchestratorService.js";
import { installSessionFolders } from "../agent/conversation/claude/sessions.js";
import { installSecretResolver } from "../secrets/secretLaunch.js";
import type { AppError } from "../../model/appError.js";
import { sayLeftUnsent } from "../drafts/leftUnsent.js";
import { Listeners } from "../../model/listeners.js";
import { isBoardDraft } from "../../model/draft.js";
import {
	keepPictures,
	keepUnsent,
	pictureFolder,
	releaseFolders,
	releaseUnsent,
	UNSENT_KEPT_DAYS,
} from "../orchestrator/personPictures.js";
import { answerConversations } from "./conversationIpc.js";
import { SessionMetaKeeper } from "./sessionMetaKeeper.js";
import type { FolderTrust } from "../trust/folderTrust.js";
import { usageLimitsListener } from "./usageLimits.js";
import { savingNotice } from "../orchestrator/mode.js";
import { LAUNCH_MODE } from "../../model/orchestratorModes.js";
import { PollCadence } from "./pollCadence.js";
import { followPresence } from "./presence.js";
import { retryAction } from "./noticeBoard.js";
import {
	letGoOfMachines,
	liveRuntimes,
	runtimeById,
	onContainerStarted,
	runtimeFor,
	liveRuntime,
} from "../runtime/registry.js";
import type { ExtensionServices } from "../extensions/services.js";
import type { ExtensionHosts } from "../extensionHosts/hosts.js";
import type { WorkspaceSettings } from "../extensionHosts/workspaceSettings.js";
import { installExtensionHostIpc } from "../extensionHosts/electron.js";
import { AgentProfiles } from "./agentProfiles.js";
import { AgentActions } from "./agentActions.js";
import { memberConversations } from "./memberConversations.js";
import { taskCommands } from "./taskCommands.js";
import { quickReadings } from "./quickReadings.js";
import { GroupChatPages } from "./groupChatPages.js";
import { wireGroups } from "./groupWiring.js";
import { launchContext } from "./launchContext.js";
import { WindowTitle } from "./windowTitle.js";
import { Arrivals } from "./arrivals.js";
import { HandOver } from "./handOver.js";
import { PageIntents } from "./pageIntents.js";
import { PaneTerminals } from "./paneTerminals.js";
import { TaskManagerFeed } from "./taskManagerFeed.js";
import { TerminalSocket } from "./terminalSocket.js";
import {
	sayStartingState,
	startingState,
	type StartingState,
} from "./startingState.js";
import { stateWhole } from "../storage/stateStore.js";
import { online, tellRuntimeProfile } from "./runtimeProfile.js";
import { AgentSkills } from "./agentSkills.js";
import { UsageReadout } from "./usageReadout.js";
import { wireVoice } from "./voiceWiring.js";
import { TokenReports } from "./tokenReports.js";
import {
	type RemovedWorktreeRecord,
	removedWorktreeAt,
	rememberRemovedWorktree,
} from "../../model/removedWorktrees.js";
import {
	childEnvironment,
	childEnvironmentMade,
	childEnvironmentThere,
	establishedLoginEnvironment,
	establishChildEnvironment,
	type LoginEnvironment,
} from "./loginEnvironment.js";
import {
	onMachineSilenceChanged,
	onRuntimeConnected,
} from "../runtime/connectivity.js";
import type { TailscaleSignIn } from "../runtime/tailscaleCheck.js";
import { sweepAccounting } from "../terminal/sessionAccounting.js";
import { settingsFilePending } from "./settingsFilePending.js";
import { wireSweeper } from "./sweeperWiring.js";
import type { GitCommandOn } from "./git.js";
import { GitTrusts } from "./gitTrust.js";
import { canonicalOn, pathKindOn } from "./tellOpen.js";
import { onGitHubCallEnded } from "./githubHttp.js";
import { IssueAssignments } from "./issueAssignments.js";
import type { RunningSettings } from "./runningSettings.js";
import { SavedState } from "./savedState.js";
import { type ScratchDay, ScratchFollower } from "./scratchDay.js";
import { answerSecretCalls } from "./secretCalls.js";
import { shellThemeIfInstalled } from "./shellTheme.js";
import { themePublicationIfInstalled } from "./themePublication.js";
import {
	REPOSITORY_TROUBLES,
	RepositoryStatusWatcher,
} from "./repositoryStatus.js";
import { GitHubItemKeeper } from "./githubItemKeeper.js";
import { MachineHomes } from "./machineHomes.js";
import { MachineReach } from "./machineReach.js";
import { MachineRounds } from "./machineRounds.js";
import { CloseQuestions } from "./closeQuestions.js";
import { installMenu, refreshMenu } from "./menu.js";
import { tellPorts } from "./tell/tellPorts.js";
import { CliTell } from "./tell/cliTell.js";
import { tellActs } from "./tell/acts.js";
import { tellWorkspaces, tellDrawn } from "./tell/workspaces.js";
import { TellMemory } from "../cli/tell/memory.js";
import { ResumeFolders } from "../orchestrator/resumeFolders.js";
import { RunningKeymap } from "./runningKeymap.js";
import {
	installMainKeyboard,
	setArmingObserver,
	runCommand,
	type ChordHost,
} from "./keyboard.js";
import { KeyboardPlace } from "./keyboardPlace.js";
import { chordInputSourcePort } from "./inputSourceHelper.js";
import {
	publishSettingsSnapshot,
	type SettingsTrustHost,
	settingsWindow,
} from "./settingsWindow.js";
import { changed } from "../pageStates.js";
import { quitSignal, type RunningPart } from "./lifecycle.js";

/** How long the shutdown waits for the effects under way to end. */
const EFFECTS_AT_QUIT_MS = 1_000;

/** The longest the startup sweep waits for the first terminal (`launchMilestones.ts`). */
const SWEEP_WAIT_MS = 3_000;

/** Where DevHub keeps its state: the folder of the state file. */
const stateFolderOf = ({ store }: Pick<StartingState, "store">): string =>
	dirname(store.path);

export class AppController {
	private readonly coordinator: AppCoordinator;

	/** The model as the pages are handed it, and its telling (`projection.ts`). */
	private readonly projection: Projection;
	/** Every intent, and what it sets off (`operations.ts`). */
	private readonly operations: Operations;
	/** The Agents asked for, and what the launch of each is for (`askedAgent.ts`). */
	private readonly askedAgents: AskedAgents;

	/** The effects on an Agent (`agentEffects.ts`). */
	private readonly agentEffects: AgentEffects;
	/** Every question put to the person (`questions/questions.ts`). */
	private readonly questions = new Questions({
		window: () => shellWindow().modals,
	});

	/**
	 * The settings DevHub is running on, now: always a `Config`, the defaults
	 * or the last accepted settings while the file cannot be used. Asked of
	 * the one object that owns them (`runningSettings.ts`), never kept here.
	 */
	private get config(): Config {
		return this.settings.config;
	}

	/** The `git` of a machine, or why it has none (`programs.ts`). */
	private readonly gitCommand: GitCommandOn = (runtime) =>
		resolveGit(this.config, runtime, (on) => this.gitTrusts.on(on));

	/** What `state.json` holds, and its writing (`savedState.ts`). */
	private readonly saved: SavedState;
	private get state(): Readonly<BesidesModel> {
		return this.saved.current;
	}
	/** What a question of the picker waits for (`pickerLookups.ts`). */
	private readonly pickerLookups = new PickerLookups();

	/** The terminals, the Agents, the Orchestrator: made last in the constructor (`lateServices.ts`). */
	private readonly services = new LateServices();

	/** The tmux socket the terminals are on, and moving off it (`terminalSocket.ts`). */
	readonly socket = new TerminalSocket({
		config: () => this.config,
		saved: () => this.saved,
		freshState: this.start.metadata.origin === "fresh",
		model: () => this.coordinator.model,
		services: this.services,
	});

	/** What is kept of an Agent beside `state.json`: drafts, held messages … (`keptRecords.ts`). */
	private readonly kept: KeptRecords;
	private readonly folderTrust: FolderTrust;
	/** `folderTrust`, as DevHub's git asks it (`gitTrust.ts`). */
	private readonly gitTrusts: GitTrusts;
	private readonly trustSheet = wireTrustSheet(this.questions, this.services);
	/**
	 * The name and metadata of the Agents that ran each CLI session, kept once they are
	 * stopped or closed, beside `state.json`. See `model/sessionMeta.ts`.
	 */
	private readonly sessionMeta: SessionMetaKeeper;
	/** The first save's sweep has read the open agents' sessions (`sessionsRead`). */
	private sessionsSwept = false;
	private stopHearingReconnections: (() => void) | undefined;
	private stopHearingSilences: (() => void) | undefined;
	/** What the pages are told without asking (`pushes.ts`). */
	readonly pushes = new Pushes();
	/** Which standing notes were said, across restarts (`saidNotices.ts`). */
	readonly saidNotices = new SaidNotices(this.userDataPath);
	/** What is said to the person, and the notification history (`notices.ts`). */
	readonly notices = new Notices({
		journal: new NoticeJournal(),
		said: this.saidNotices,
		unreadChanged: () => {
			this.projection.publish();
		},
		comeForward: (away) => {
			shellWindow().comeForward(away);
		},
	});

	/** Where home is on each machine a Workspace is open on (`machineHomes.ts`). */
	private readonly machineHomes = new MachineHomes({
		machines: () => workspaceMachines(this.coordinator.model),
		learned: () => {
			this.projection.publish();
		},
	});

	/** The Workspaces' containers (`workspaceContainers.ts`). */
	private readonly containers = new Containers({
		questions: this.questions,
		model: () => this.coordinator.model,
		dispatchOwn: (intent) => {
			this.operations.dispatchOwn(intent);
		},
		notices: this.notices,
		folderTrust: () => this.folderTrust,
		userDataPath: this.userDataPath,
	});

	/** Where the window's keyboard is (`keyboardPlace.ts`). */
	private readonly keyboard = new KeyboardPlace({
		model: () => this.coordinator.model,
		pages: () => this.pages,
		browsers: () => this.browsers,
		notices: this.notices,
		dispatch: (intent) => {
			this.operations.dispatchOwn(intent);
		},
		tell: (push, payload) => {
			this.pushes.tell(push, payload);
		},
	});

	/** The arrangement and the pages, as the window is told them (`pagePublication.ts`). */
	private readonly pages = new PagePublication({
		window: shellWindow,
		model: () => this.coordinator.model,
		snapshot: () => this.projection.snapshot(),
		appearance: () => this.config.appearance,
		notices: this.notices,
		keyboardInSidebar: () => this.keyboard.inSidebar,
		agentIds: () => openAgentIds(this.coordinator.model),
		workspaceLabels: () => this.projection.labels(),
		followWorkspaces: () => {
			this.followWorkspaces();
		},
		settled: () => {
			this.pageNotices.moved();
			this.untrustedFolders.viewMoved();
		},
		showBrowserTab: (workspaceId, tab) =>
			this.pagesShown.pageInPane(workspaceId, "browser", tab, true),
		browsers: () => this.browsers,
		editors: () => this.editors,
		ptyHost: () => this.services.ptyHost,
	});

	/** The keys as the settings bind them (`runningKeymap.ts`). */
	private readonly keymap = new RunningKeymap(this.settings);

	/** The extensions as the shell has them (`enabledExtensions.ts`). */
	readonly extensions = new EnabledExtensions({
		notices: this.notices,
		hosts: () => this.extensionHosts,
		rulesChanged: () => this.workspaceSettingsStore.rulesChanged(),
		publishEditorSettings: () => {
			this.editors.publishSettings();
		},
		follow: () => {
			this.applyChordLayout();
			this.pages.publishTabs();
			// The task entries the action areas offer.
			changed(PROJECTION_CALLS.onSnapshot);
		},
		installed: (heard) =>
			openInstalledExtensions(
				{
					userDataPath: this.userDataPath,
					settings: this.settings,
					notices: this.notices,
				},
				heard,
			),
	});

	/** The settings the Editor pages resolve with, and those set for this run (`editorSettings.ts`). */
	private readonly editorSettings = new EditorSettings({
		settings: this.settings,
		extensions: this.extensions,
		files: () => this.workspaceSettingsStore,
		tellPages: () => {
			this.editors.publishSettings();
		},
		tellHosts: (run) => {
			this.extensionHosts.runSettingsChanged(run);
		},
	});

	/** What is shown in a Workspace, and where (`pagesShown.ts`). */
	private readonly pagesShown = new PagesShown({
		model: () => this.coordinator.model,
		notices: this.notices,
		keyboard: this.keyboard,
		extensions: this.extensions,
		browsers: () => this.browsers,
		folderTrust: () => this.folderTrust,
		layout: () => this.panes.layout(),
		panes: () => this.panes.service(),
		repositories: () => this.repositoryStatus.last,
		dispatch: (intent) => this.operations.dispatch(intent),
		tell: (push, payload) => {
			this.pushes.tell(push, payload);
		},
	});

	/** The Workspaces as an extension has them (`extensionWorkspaces.ts`). */
	private readonly extensionWorkspaces = new ExtensionWorkspaces({
		model: () => this.coordinator.model,
		labels: () => this.projection.labels(),
		memberWords: () => this.services.orchestrator.memberWords,
		pagesShown: this.pagesShown,
	});

	/** The グループ tabs of the Workspaces' pages (`groupChatPages.ts`). */
	private readonly groupPages = new GroupChatPages({
		model: () => this.coordinator.model,
		services: this.services,
		dispatch: (intent) => this.operations.dispatch(intent),
	});

	/** Agents put together as a group (`group/grouping.ts`). */
	private readonly grouping = new Grouping({
		model: () => this.coordinator.model,
		groups: () => this.services.groups,
		show: (workspaceId) =>
			this.pagesShown.showWorkspacePageForNow(workspaceId, "group"),
		questions: this.questions,
		notices: this.notices,
	});

	/** What a close or a restart asks first (`closeQuestions.ts`). */
	private readonly closeQuestions = new CloseQuestions({
		model: () => this.coordinator.model,
		repositories: () => this.repositoryStatus,
		homeOf: this.machineHomes.homeOf,
		dispatch: (intent) => this.operations.dispatch(intent),
		profiles: () => this.agentProfiles,
		outcomeOf: (settled) => this.projection.outcomeOf(settled),
	});

	/** The person went to a Workspace (`arrivals.ts`). */
	private readonly arrivals = new Arrivals({
		model: () => this.coordinator.model,
		machines: () => this.machineReach,
		repositories: () => this.repositoryStatus,
	});

	/** What the person puts under the orchestrator, from the window (`handOver.ts`). */
	private readonly handOver = new HandOver({
		model: () => this.coordinator.model,
		services: this.services,
		repositories: () => this.repositoryStatus,
		dispatch: (intent) => this.operations.dispatch(intent),
		agentCalled: (agentId) => this.agentCalled(agentId),
		notices: this.notices,
	});

	/** What a page asks to be done (`pageIntents.ts`). */
	private readonly pageIntents = new PageIntents({
		keyboard: this.keyboard,
		operations: () => this.operations,
		projection: () => this.projection,
		handOver: this.handOver,
		arrivals: this.arrivals,
		held: (session, focus) => this.askedAgents.held(session, focus),
	});

	/** The store, the logins, the SSH keys and who is told of a change (`secretsWiring.ts`). */
	readonly secrets = new SecretsWiring({
		stateFolder: stateFolderOf(this.start),
		userDataPath: this.userDataPath,
		config: () => this.config,
		settings: this.settings,
		snapshotKeys: () => this.saved.snapshotKeys,
		stateWhole: stateWhole(this.start.metadata),
		launchEnvironment: childEnvironment,
		model: () => this.coordinator.model,
		notices: this.notices,
		questions: this.questions,
		questionsChanged: () => {
			this.credentialCards.questionsChanged();
		},
		grants: (agentId) => this.browsers.agents.grants(agentId),
		localPtys: async () => this.services.terminals.localPtys(),
		openLink: (url) => this.pagesShown.openLink(url, undefined),
	});

	/** The questions about a secret, as cards and notices (`credentialCards.ts`). */
	private readonly credentialCards = new CredentialCards({
		model: () => this.coordinator.model,
		secrets: this.secrets,
		questions: this.questions,
		notices: this.notices,
		publishSnapshot: () => {
			this.projection.publish();
		},
		observeTasks: () => {
			this.services.orchestrator.observe();
		},
	});

	/** The open Workspaces, as the command line reports them (`tell/workspaces.ts`). */
	private readonly tellWorkspaces = tellWorkspaces({
		model: () => this.coordinator.model,
		repositoryStatus: () => this.repositoryStatus,
	});

	/** What a command line does to them: the window's own intents (`tell/acts.ts`). */
	private readonly acts = tellActs({
		model: () => this.coordinator.model,
		repositoryStatus: () => this.repositoryStatus,
		closing: () => this.workspaceClosing,
		dispatch: (intent) => this.operations.dispatch(intent),
		bringToFront: () => {
			this.bringToFront();
		},
	});

	/** What failed of the person's that no page asked about, for each phone to say. */
	readonly phoneFailures = new Listeners<(failure: AppError) => void>();
	/** The board last published: what is done, and the task the title names. */
	private lastBoard: OrchestratorBoardWire | undefined;

	/** What the window is called (`windowTitle.ts`). */
	private readonly windowTitle = new WindowTitle({
		snapshot: () => this.coordinator.snapshot(),
		board: () => this.lastBoard,
		repositories: () => this.repositoryStatus.last,
	});

	/** A worktree is gone, whoever removed it: what was in it is still found. */
	private readonly worktreeRemoved = (removed: RemovedWorktreeRecord): void => {
		this.saved.changeNow("removed_worktrees", (was) =>
			rememberRemovedWorktree(was, removed),
		);
	};

	/** What is stopped, closed and removed once work is over (`finishedWork.ts`). */
	private readonly finishedWork = new FinishedWork({
		model: () => this.coordinator.model,
		repositories: () => this.repositoryStatus.last,
		orchestrator: () => this.services.orchestrator,
		requireOrchestrator: () => this.services.orchestrator,
		tasks: () => this.services.tasks,
		unsaved: (workspaceId) => this.editors.unsaved(workspaceId),
		openedBy: (pane) => this.panes.service().rights.openedBy(pane),
		gitCommand: this.gitCommand,
		acts: this.acts,
		releaseWorkspace: (workspaceId) => {
			this.handOver.releaseWorkspace(
				openWorkspace(this.coordinator.model, workspaceId).id,
			);
		},
		saveModel: () => this.saved.saveModel(),
		tasksLost: () => this.services.tasks.lost === true,
		questions: this.questions,
		notices: this.notices,
		worktreeRemoved: this.worktreeRemoved,
	});

	/** What was closed lately, and bringing it back (`recentlyClosed.ts`). */
	private readonly recentlyClosed = new RecentlyClosed({
		model: () => this.coordinator.model,
		saved: () => this.saved,
		// An entry taken off the list is no change of the projection.
		listChanged: refreshMenu,
		notices: this.notices,
		homeOf: this.machineHomes.homeOf,
		leaving: (agentId) => this.openSessions.leaving(agentId),
		closing: (agent, session) => {
			// What the session is known by from now on: its name, its metadata.
			this.sessionMeta.closed(agent, session);
			// And the work it did, with the session to bring it back on.
			if (session !== undefined)
				this.coordinator.model.setAgentSession(agent.id, session);
			this.endedTaskAgents.closed(agent.id);
			if (session !== undefined)
				this.kept.drafts.closing(agent.id, {
					cli: agent.profile.kind,
					session,
				});
		},
		conversationGone: (gone) => {
			this.kept.drafts.conversationGone(gone);
		},
		dispatch: (intent) => this.operations.dispatch(intent),
		openFolder: async (location, worktree) =>
			(
				await this.folderOpens.ask({
					location,
					worktree,
					to: "agent",
					by: BY_PERSON,
				})
			).opened,
		configuredProfile: (profileId) => this.agentProfiles.configured(profileId),
		sessionsProfile: (place, profileId) =>
			this.agentProfiles.forSessions(place, profileId),
		openPage: (workspaceId, page, tab) =>
			this.panes.openAgain(workspaceId, page, tab),
		services: this.services,
		askForAgent: (start, context) => this.askedAgents.ask(start, context),
	});

	/** Closing a Workspace (`workspaceClosing.ts`). */
	private readonly workspaceClosing = new WorkspaceClosing({
		model: () => this.coordinator.model,
		services: this.services,
		recentlyClosed: this.recentlyClosed,
		containers: this.containers,
		notices: this.notices,
		repositories: () => this.repositoryStatus,
		unsaved: (workspaceId) => this.editors.unsaved(workspaceId),
		save: (workspaceId) => this.editors.saveUnsaved(workspaceId),
		gitCommand: this.gitCommand,
		worktreeRemoved: this.worktreeRemoved,
		accept: (event) => {
			this.operations.accept(event);
		},
	});

	/** What a listing of a CLI's earlier sessions knows of them (`sessionListing.ts`). */
	private readonly sessionListing = sessionListing({
		saved: () => this.saved,
		sessionMeta: () => this.sessionMeta,
		gitCommand: this.gitCommand,
	});

	/** Which session of its CLI each open Agent is in (`openSessions.ts`). */
	private readonly openSessions = new OpenSessions({
		model: () => this.coordinator.model,
		services: this.services,
	});

	/** Going on with a session of another worktree, there (`worktreeResume.ts`). */
	private readonly worktreeResume = new WorktreeResume({
		model: () => this.coordinator.model,
		notices: this.notices,
		sessionsProfile: (place, profileId) =>
			this.agentProfiles.forSessions(place, profileId),
		openWorktree: async (location, worktree, to) => {
			const asked = await this.folderOpens.ask({
				location,
				worktree,
				placement: "below-selection",
				to,
				// Not the person's going there: DevHub's own open.
				by: to === "nowhere" ? {} : BY_PERSON,
			});
			if (to !== "nowhere") this.openings.sayEnd(asked);
			return this.openings.launchPlace(await asked.opened);
		},
		askForAgent: (...asked) => this.askedAgents.ask(...asked),
		held: (...asked) => this.askedAgents.held(...asked),
		outcomeOf: (settled) => this.projection.outcomeOf(settled),
	});

	/** The profiles Agents are started from (`agentProfiles.ts`). */
	private readonly agentProfiles = new AgentProfiles({
		config: () => this.config,
		model: () => this.coordinator.model,
		session: (agentId) => this.services.agents.conversations.session(agentId),
		sessionModel: (session) =>
			this.sessionMeta.index.of({ cli: "claude", session })?.model,
		left: (profileId, kind) =>
			this.profileUsability.profileLeft(profileId, kind),
		searchPath: () => childEnvironment()["PATH"] ?? "",
		missing: agentProgramMissing,
		signInOf,
	});

	/** What the CLIs keep of the sessions that ran in a folder (`pastSessions.ts`). */
	private readonly pastSessions = new PastSessions({
		model: () => this.coordinator.model,
		profiles: this.agentProfiles,
		listing: this.sessionListing,
	});

	/**
	 * The one pace every blind poll waits on, stretched while nobody is
	 * looking (`pollCadence.ts`), told by `presence.ts` (`watchForWake`).
	 */
	private readonly pollCadence = new PollCadence();

	/** What is left of each CLI's plan, and what the API key spends (`usageReadout.ts`). */
	readonly usage = new UsageReadout({
		config: () => this.config,
		services: this.services,
		notices: this.notices,
		readable: (source) => this.secrets.resolver.readable(source),
		searchPath: () => childEnvironment()["PATH"] ?? "",
		clientVersion: () => electron.app.getVersion(),
		presence: this.pollCadence,
		redrawSettings: publishSettingsSnapshot,
	});

	/** Who used how many tokens (`tokenReports.ts`). */
	readonly tokenReports = new TokenReports({
		userDataPath: this.userDataPath,
		stateFolder: () => stateFolderOf(this.start),
		config: () => this.config,
		model: () => this.coordinator.model,
		services: this.services,
		usage: this.usage,
		sessionNow: (agentId) => this.openSessions.now(agentId),
		recordOf: (session) => this.sessionMeta.index.of(session),
		notices: this.notices,
	});

	/** Whether a profile can start a session now (`profileUsability.ts`). */
	private readonly profileUsability = new ProfileUsability({
		config: () => this.config,
		setAside: () => this.settings.setAside,
		configuredProfile: (profileId) => this.agentProfiles.configured(profileId),
		resolveHere: (profileId) =>
			this.agentProfiles.resolvedOn(homeLocation(), profileId),
		model: () => this.coordinator.model,
		notices: this.notices,
		usage: () => this.usage.limits.clis(),
		usageWaits: () => this.services.orchestrator.stops.usageWaits(),
		apiUsable: () => this.services.billing.apiFallback.apiUsable() === true,
	});

	/** The sessions DevHub starts for itself, while a call holds them and after (`ownSessions.ts`). */
	private readonly ownSessions = new OwnSessions({
		model: () => this.coordinator.model,
		closeAgent: (agentId) => this.acts.closeAgent(agentId),
		notices: this.notices,
		forget: (agentId) => {
			this.orchestratorForks.forget(agentId);
		},
	});

	/** What waits for an Agent waits by (`agent wait`, a `quick_text` session). */
	private readonly agentMoves = new AgentMoves();

	/** The Agents' children (`childAgents.ts`). */
	private readonly childAgents = new ChildAgents({
		model: () => this.coordinator.model,
		agents: () => this.services.agents,
		askForAgent: (start) => this.askedAgents.ask(start),
		dispatch: (intent) => this.operations.dispatch(intent),
		moves: this.agentMoves,
		ownSessions: this.ownSessions,
	});

	/** The short text steps DevHub asks for itself (`quickText.ts`). */
	private readonly quickText = new QuickText({
		model: () => this.coordinator.model,
		services: this.services,
		moves: this.agentMoves,
		profiles: this.agentProfiles,
		usability: this.profileUsability,
		ownSessions: this.ownSessions,
		askForAgent: (start) => this.askedAgents.ask(start),
		dispatch: (intent) => this.operations.dispatch(intent),
		sessions: () => this.sessionMeta.index,
		userDataPath: this.userDataPath,
	});

	/** The forks of the orchestrator's session (`orchestratorForks.ts`). */
	private readonly orchestratorForks = new OrchestratorForks({
		model: () => this.coordinator.model,
		config: () => this.config,
		agents: () => this.services.agents,
		askForAgent: (start, context, asked) =>
			this.askedAgents.ask(start, context, asked),
		dispatch: (intent) => this.operations.dispatch(intent),
		configuredProfile: (profileId) => this.agentProfiles.configured(profileId),
		profileUsability: this.profileUsability,
		modelOf: (agent) => this.sessionMeta.modelOf(agent),
		hold: (agentId) => {
			this.ownSessions.hold(agentId);
		},
		close: (agentId) => {
			this.ownSessions.close(agentId);
		},
	});

	/** The folder a stopped Agent goes on in, and what of it is in the way (`resumeFolders.ts`). */
	private readonly resumeFolders = new ResumeFolders({
		workspaces: this.tellWorkspaces,
		profiles: () => this.agentProfiles.wire(true).profiles,
		pathKind: pathKindOn,
		removedWorktree: ({ machine, root }) => {
			const gone = removedWorktreeAt(
				this.state.removed_worktrees,
				machine,
				root,
			);
			return gone === undefined
				? undefined
				: { clone: gone.repository, worktree: gone.path };
		},
	});

	/** The orchestrator's own Agent and its folder (`orchestratorHome.ts`). */
	private readonly orchestratorHome = new OrchestratorHome({
		services: this.services,
		model: () => this.coordinator.model,
		config: () => this.config,
		apply: (intent) => {
			this.operations.apply(intent);
		},
		questions: this.questions,
		notices: this.notices,
		acts: this.acts,
		openFolder: (wanted) => this.folderOpens.ask(wanted),
		startAgent: (workspaceId, start, place, context, asked) =>
			this.askedAgents.start(workspaceId, start, place, context, asked),
		syncOrchestrator: () => {
			this.orchestratorFeed.sync();
		},
		checkLinked: (machine, path) => this.linkedFiles.checkLinked(machine, path),
		showInEditor: (...file) => this.cliOpens.showInEditor(...file),
		publishLayoutState: () => {
			this.pages.publishLayoutState();
		},
	});

	/** The files kept with each escalation (`escalationFolders.ts`). */
	private readonly escalationFolders = new EscalationFolders({
		model: () => this.coordinator.model,
		userDataPath: this.userDataPath,
		orchestratorFolder: () => this.orchestratorHome.folder(),
	});

	/** The Workspaces asked for and not open yet (`workspaceOpenings.ts`). */
	private readonly openings = new WorkspaceOpenings({
		model: () => this.coordinator.model,
		dispatch: (intent, began) => this.operations.dispatch(intent, began),
		rowOf: (operation) => this.coordinator.rowOf(operation),
		repositoryOf: (id) => this.repositoryStatus.repositoryOf(id),
		directOf: (agentId) => this.directOf(agentId),
		keyboard: this.keyboard,
		dispatchOwn: (intent) => {
			this.operations.dispatchOwn(intent);
		},
		labelOf: (workspaceId) =>
			this.projection.labels().get(workspaceId) ?? workspaceId,
		report: (notice) => {
			this.notices.report(notice);
		},
	});

	/** The folder of each of them, found or made (`openedFolder.ts`). */
	private readonly openedFolders = new OpenedFolders({
		gitCommand: this.gitCommand,
		says: (operation, step) => {
			const workspaceId = this.coordinator.rowOf(operation);
			if (workspaceId !== undefined)
				this.operations.dispatchOwn({
					type: "workspace_opening_step",
					workspaceId,
					...(step === undefined ? {} : { step }),
				});
		},
		accept: (event) => {
			this.operations.accept(event);
		},
		closeAgent: (id) => {
			void this.services.agents.adapter.close(id);
		},
		mainWorktreeOf: (place) => {
			const clone = workspaceAt(this.coordinator.model.workspaces, {
				machine: machineIdOf(place),
				root: place.path,
			});
			return clone === undefined
				? undefined
				: this.repositoryStatus.repositoryOf(clone.id);
		},
		report: (notice) => {
			this.notices.report(notice);
		},
		open: (location) => this.folderOpens.open({ location }),
	});

	/** The ways a folder is opened (`folderOpens.ts`). */
	private readonly folderOpens = new FolderOpens({
		model: () => this.coordinator.model,
		openings: this.openings,
		keyboard: this.keyboard,
		notices: this.notices,
		askForAgent: (start) => this.askedAgents.ask(start),
		wentTo: (location) => {
			this.machineReach.wentTo(location);
		},
		gitCommand: this.gitCommand,
		worktrees: this.openedFolders,
		homeOf: this.machineHomes.homeOf,
	});

	/** What the person has DevHub say to an Agent (`agentActions.ts`). */
	private readonly agentActions = new AgentActions({
		config: () => this.config,
		model: () => this.coordinator.model,
		services: this.services,
		notices: this.notices,
		repositoryOf: (id) => this.repositoryStatus.of(id),
		look: (id) => this.repositoryStatus.looked(id),
		agentCalled: (id) => this.agentCalled(id),
		changed: () => {
			this.projection.publish();
		},
	});

	/** Assigning an Issue, from the sheet and from the command line (`issueAssignments.ts`). */
	private readonly issueAssignments = new IssueAssignments({
		config: () => this.config,
		model: () => this.coordinator.model,
		launchEnvironment: childEnvironment,
		gitCommand: this.gitCommand,
		dispatch: (intent) => this.operations.dispatch(intent),
		openFolder: (wanted) => this.folderOpens.ask(wanted),
		sayEnd: (asked) => {
			this.openings.sayEnd(asked);
		},
		itemNow: (item) =>
			itemNow(this.orchestratorFeed.githubItems.renamed(), item),
		worktrees: this.openedFolders,
		askForAgent: (...asked) => this.askedAgents.ask(...asked),
		sayToAgent: (agentId, kind, action, values, review) => {
			this.agentActions.say(agentId, kind, action, values, review);
		},
	});

	/** What an answer to a sheet set going (`sheetActs.ts`). */
	private readonly sheetActs = new SheetActs({
		// The person acts in one that has the keyboard, never in one waiting
		// for it.
		sheets: () =>
			shellWindow()
				.modals.shown()
				.filter((one) => one.waits === undefined),
		report: (notice) => {
			this.notices.report(notice);
		},
	});

	/** The `devhub` command on each machine (`devhubCommands.ts`). */
	private readonly devhubCommands = new DevhubCommands({
		notices: this.notices,
		userDataPath: this.userDataPath,
		roads: this.roads,
		holder: { owner: this.owner.id, machine: hostname() },
	});

	/** What a machine that does not answer is to the person (`machineReach.ts`). */
	private readonly machineReach = new MachineReach({
		model: () => this.coordinator.model,
		services: this.services,
		notices: this.notices,
		devhubCommands: this.devhubCommands,
		wakeAgents: (machine) => {
			this.rounds.wake(machine);
		},
		clock: SYSTEM_CLOCK,
	});

	/** What the person presses under a failure (`failureAnswers.ts`). */
	private readonly failureAnswers = new FailureAnswers({
		model: () => this.coordinator.model,
		services: this.services,
		notices: this.notices,
		machines: this.machineReach,
		openings: this.openings,
		closeQuestions: this.closeQuestions,
		closes: this.acts,
		dispatch: (intent) => this.operations.dispatch(intent),
		dispatchOwn: (intent) => {
			this.operations.dispatchOwn(intent);
		},
		session: async (id) =>
			(await this.openSessions.now(id)) ?? this.openSessions.recorded(id),
		terminals: {
			open: (workspaceId, terminal) =>
				this.pagesShown.openTerminalTab(workspaceId, terminal),
			term: async (workspaceId, words) => {
				await this.panes.service().runWords("term", words, {
					...PERSON,
					workspaceId,
				});
			},
		},
	});

	/** What `devhub` opens, and the files given to an Editor (`cliOpens.ts`). */
	readonly cliOpens = new CliOpens({
		model: () => this.coordinator.model,
		notices: this.notices,
		questions: this.questions,
		quit: quitSignal,
		trusted: async ({ machine, root }) =>
			(await this.folderTrust.trustOf(runtimeById(machine), root)).trusted,
		layout: () => this.panes.layout(),
		editors: () => this.editors,
		dispatch: (intent) => this.operations.dispatch(intent),
		bringToFront: () => {
			this.bringToFront();
		},
		openFolder: async (location) => {
			const asked = await this.folderOpens.ask({
				location,
				to: "workspace",
				by: BY_PERSON,
			});
			await asked.opened;
		},
		openLink: (url, target) => this.pagesShown.openLink(url, target),
		openFromConversation: (agentId, path, selection, over) =>
			this.linkedFiles.openFromConversation(agentId, path, selection, over),
		checkLinked: (machine, path) => this.linkedFiles.checkLinked(machine, path),
		conversationFolders: (agentId) =>
			this.linkedFiles.conversationFolders(agentId),
		agentMachine: (agentId) => this.linkedFiles.agentMachine(agentId),
		isOrchestratorAgent: (agentId) =>
			this.orchestratorHome.isOrchestratorAgent(agentId),
		showWorkspacePage: (workspaceId, page, options) =>
			this.pagesShown.showWorkspacePage(workspaceId, page, options),
	});

	/** Another browser's cookies and passwords brought in (`browserImport.ts`). */
	private readonly browserImport = new BrowserImport({
		config: () => this.config,
		questions: this.questions,
		notices: this.notices,
		secrets: this.secrets,
		keptCookies: () => this.browsers.keptCookies(),
	});

	/** What the Task Manager is shown and does (`taskManagerFeed.ts`). */
	readonly taskManager = new TaskManagerFeed({
		projection: () => this.projection,
		services: this.services,
		closeQuestions: this.closeQuestions,
		keyboard: this.keyboard,
		bringToFront: () => {
			this.bringToFront();
		},
	});

	/** The files a link or an extension names, opened (`linkedFiles.ts`). */
	private readonly linkedFiles = new LinkedFiles({
		model: () => this.coordinator.model,
		layout: () => this.panes.layout(),
		cliOpens: this.cliOpens,
		machineOfAgent: (agentId) =>
			machineOfAgent(this.coordinator.model, agentId),
		isOrchestratorAgent: (agentId) =>
			this.orchestratorHome.isOrchestratorAgent(agentId),
		orchestrator: () => this.services.orchestrator,
		offerFile: (workspaceId, path, line) =>
			this.extensionHosts.offerFile(workspaceId, path, line),
		showWorkspacePage: (workspaceId, page, options) =>
			this.pagesShown.showWorkspacePage(workspaceId, page, options),
	});

	/** An extension's command run from a key, an Editor, a task or a file tree (`extensionCommands.ts`). */
	private readonly extensionCommands = new ExtensionCommands({
		extensions: this.extensions,
		hosts: () => this.extensionHosts,
		pagesShown: this.pagesShown,
		notices: this.notices,
		model: () => this.coordinator.model,
		keys: () => this.keys,
		tasks: () => this.services.tasks,
		orchestrator: () => this.services.orchestrator,
		act: () => shellWindow().modals.act(),
	});

	/** What the window's pages say of themselves, as notices (`pageNotices.ts`). */
	readonly pageNotices = new PageNotices({
		inView: (page) => shellWindow().regionInView(page),
		model: () => this.coordinator.model,
		snapshot: () => this.projection.snapshot(),
		notices: this.notices,
		layout: () => this.panes.layout(),
		keysTo: (workspaceId) => this.pagesShown.keysTo(workspaceId),
		bringToFront: () => {
			this.bringToFront();
		},
	});

	/** What the folders nobody trusts go without, as notes (`untrustedFolders.ts`). */
	private readonly untrustedFolders = new UntrustedFolders({
		notices: this.notices,
		placeOf: (workspaceId) => {
			const workspace = this.coordinator.model.workspace(workspaceId);
			return workspace && locationKey(workspace.location);
		},
		editorInView: (workspaceId) => this.pages.editorSeen(workspaceId),
		ask: (workspaceId) =>
			askFolderTrust(
				this.workspaceSettingsStore,
				this.folderTrust,
				workspaceId,
				null,
			),
	});

	/** Its log, its `devhub` in PATH, its Inspector (`appCommands.ts`). */
	private readonly appCommands = new AppCommands({
		extensionsAwaiting: () => this.extensions.awaiting,
		notices: this.notices,
		userDataPath: this.userDataPath,
	});

	/** What DevHub looks like, told to whatever wears it (`windowLook.ts`). */
	readonly windowLook = new WindowLook({
		config: () => this.config,
		model: () => this.coordinator.model,
		notices: this.notices,
		editors: () => this.editors,
		extensionHosts: () => this.extensionHosts,
		publishLayoutState: () => {
			this.pages.publishLayoutState();
		},
	});

	/** The `devhub:` links copied and followed (`devhubLinks.ts`). */
	readonly devhubLinks = new DevhubLinks({
		model: () => this.coordinator.model,
		snapshot: () => this.projection.snapshot(),
		orchestrator: () => this.services.orchestrator,
		notices: this.notices,
		state: () => this.state,
		dispatch: (intent) => this.operations.dispatch(intent),
		openLinkedFile: (workspaceId, path, range) =>
			this.linkedFiles.openLinkedFile(workspaceId, path, range),
		sessionNow: (agentId) => this.openSessions.now(agentId),
		reopenEntry: (entry) => this.recentlyClosed.reopenEntry(entry),
		bringToFront: () => {
			this.bringToFront();
		},
	});

	/** The `devhub` command's small requests (`cliRequests.ts`). */
	readonly cliRequests = new CliRequests({
		config: () => this.config,
		model: () => this.coordinator.model,
		services: this.services,
		askedAgents: () => this.askedAgents,
		cliTell: () => this.cliTell,
		panes: () => this.panes,
		commands: this.devhubCommands,
		repositoryStatus: () => this.repositoryStatus,
		notices: this.notices,
		bringToFront: () => {
			this.bringToFront();
		},
	});

	/** What the system shows of DevHub outside its window (`systemNotifications.ts`). */
	private readonly systemNotifications = new SystemNotifications({
		config: () => this.config,
		model: () => this.coordinator.model,
		directOf: (agentId) => this.directOf(agentId),
		tasks: () => this.services.tasks,
		notices: this.notices,
		dispatchOwn: (intent) => {
			this.operations.dispatchOwn(intent);
		},
		openDevhubUrl: (url) => this.devhubLinks.openDevhubUrl(url),
		bringToFront: () => {
			this.bringToFront();
		},
	});

	/**
	 * The window's own way of saying "over here".
	 *
	 * A state, told everything that can change it — the projection moving and
	 * the window coming forward — and idempotent, so no site has to know
	 * whether it is the one that turns it on. See `windowAttention.ts`.
	 */
	private readonly attention = new WindowAttention(platformDock());
	private readonly keepAwake = new KeepAwake(platformPowerBlocker());
	/**
	 * What each terminal lets Agents do with it, by its pane's id
	 * (`model/terminalAccess.ts`): the store Agents' grants are kept in
	 * (`BrowserHost`), with a terminal as the holder.
	 */
	private readonly terminalAccess = new GrantStore<TerminalGrant, PageId>({
		defaults: () => this.config.terminal.agent_access,
		changed: () => {
			this.projection.publish();
		},
	});

	/** Every Workspace's tree of panes and its service (`panes.ts`). */
	private readonly panes = new Panes({
		model: () => this.coordinator.model,
		services: this.services,
		containers: this.containers,
		notices: this.notices,
		questions: this.questions,
		keyboard: this.keyboard,
		pagesShown: this.pagesShown,
		extensions: this.extensions,
		agentProfiles: this.agentProfiles,
		askedAgents: () => this.askedAgents,
		closeQuestions: this.closeQuestions,
		editors: () => this.editors,
		browsers: () => this.browsers,
		recentlyClosed: this.recentlyClosed,
		terminalAccess: this.terminalAccess,
		shellOf: (machine) =>
			this.config.terminal.shell ||
			(isThisMachine(machine) && establishedLoginEnvironment() !== undefined
				? childEnvironment()["SHELL"]
				: undefined),
		statePath: this.start.store.path,
		workspaces: this.tellWorkspaces,
		canonicalPath: canonicalOn,
		sessions: (workspaceId) => this.pastSessions.ofWorkspace(workspaceId),
		dispatchOwn: (intent) => {
			this.operations.dispatchOwn(intent);
		},
		endPaneWaits: (workspaceId, layout) => {
			this.cliOpens.endPaneWaits(workspaceId, layout);
		},
		pushes: this.pushes,
	});

	/** The command line, main's half (`commandLine.ts`). */
	private readonly commandLine = new CommandLine({
		model: () => this.coordinator.model,
		notices: this.notices,
		history: this.commandLineHistory,
		bindings: () => this.keyboard.readOut(this.keymap.bindings),
		keys: () => this.keys,
		extensions: this.extensions,
		extensionHosts: () => this.extensionHosts,
		extensionCommands: this.extensionCommands,
		agentProfiles: this.agentProfiles,
		closeQuestions: this.closeQuestions,
		members: () => this.services.orchestrator.members,
		panes: this.panes,
		pagesShown: this.pagesShown,
		editors: () => this.editors,
		pushes: this.pushes,
	});

	/** What a machine's terminals do to the panes they are in (`paneTerminals.ts`). */
	private readonly paneTerminals = new PaneTerminals({
		model: () => this.coordinator.model,
		layout: () => this.panes.layout(),
		places: () => this.panes.places(),
		names: () => this.panes.names,
		access: this.terminalAccess,
		notices: this.notices,
	});

	/** The rounds over Agents and terminals (`machineRounds.ts`). */
	private readonly rounds = new MachineRounds({
		model: () => this.coordinator.model,
		pace: this.pollCadence,
		idleSeconds: () => this.config.general.terminal_idle_seconds,
		dispatch: (intent) => this.operations.dispatch(intent),
		apply: (intent) => {
			this.operations.apply(intent);
		},
	});

	/** What GitHub says of an Issue or a pull request, whoever asked it. */
	private readonly gitHubItems = new GitHubItemKeeper();

	/** What the orchestrator's service is given of the rest of DevHub (`orchestratorFeed.ts`). */
	private readonly orchestratorFeed = new OrchestratorFeed({
		items: this.gitHubItems,
		services: this.services,
		model: () => this.coordinator.model,
		config: () => this.config,
		apply: (intent) => {
			this.operations.apply(intent);
		},
		dispatch: (intent) => this.operations.dispatch(intent),
		notices: this.notices,
		sessionMeta: () => this.sessionMeta,
		repositories: () => this.repositoryStatus.last,
		environment: childEnvironmentMade,
		pace: this.pollCadence,
		syncRoot: () => {
			this.orchestratorHome.syncRoot();
		},
	});

	/** The Agents of tasks that have stopped (`endedTaskAgents.ts`). */
	private readonly endedTaskAgents = new EndedTaskAgents({
		services: this.services,
		notices: this.notices,
		feed: this.orchestratorFeed,
		folders: this.resumeFolders,
		profiles: this.agentProfiles,
		sessionKept: (folder, profileId, session) =>
			this.pastSessions.kept(folder, profileId, session),
		resumeTaskAgent: (agentId) => this.cliTell.resumeTaskAgent(agentId),
		arrive: (intent) => {
			this.keyboard.arrive(intent);
		},
	});
	private stopWatchingConfig: (() => void) | undefined;
	/** The settings tree's files, read (`settings check --workspace` asks it too). */
	private readonly workspaceSettingsStore: WorkspaceSettings;

	constructor(
		/** This profile's user-data directory. */
		private readonly userDataPath: string,
		/**
		 * The settings DevHub is running on, and the only reader of the file.
		 * See `runningSettings.ts`.
		 */
		private readonly settings: RunningSettings,
		/** The state this run starts from (`startingState.ts`). */
		private readonly start: StartingState,
		/** The `:` lines run, one list for the window whatever each ran in. */
		private readonly commandLineHistory: CommandLineHistory,
		/** The sockets the hosts' `devhub` come to. */
		private readonly roads: HostRoads,
		private readonly owner: DevhubOwner,
	) {
		const { model } = start;
		const stateFile = new StateFile(start.store, start.state);
		this.saved = new SavedState(stateFile, {
			model: () => this.coordinator.model,
			snapshot: () => this.coordinator.snapshot(),
			notices: this.notices,
			accept: (event) => {
				this.operations.accept(event);
			},
			taken: () => {
				this.sessionMeta.sweep();
				// From this save on, a closed task record is judged (`holderOf`):
				// whether an open agent goes on with its session is read now.
				this.sessionsSwept = true;
				// Who works on what, under which session: kept past the agent. A GUI
				// agent an open task's record takes is the orchestrator's.
				this.orchestratorFeed.adoptTaskAgents(this.services.tasks);
				this.endedTaskAgents.refresh();
				this.endedTaskAgents.observe();
			},
		});
		onGitHubCallEnded(() => {
			this.orchestratorFeed.githubStatus.publishSoon();
		});
		// The appearance and the colour theme this run starts on were applied
		// from these same settings before the window was made
		// (`bootstrapShell`); `settingsAccepted` applies every change after.
		this.scratch = new ScratchFollower(this.config.scratch.daily, {
			home: homedir(),
			adopt: (day) => this.adoptScratchDay(day),
		});
		// Where a Workspace's close lands is the row after it as the Sidebar
		// draws it, and the Sidebar's order is read with the repository status
		// only main has — so the model is handed the same order the projection
		// is in.
		this.coordinator = new AppCoordinator(
			model,
			(snapshot) =>
				drawnWorkspaceOrder(
					snapshot,
					this.repositoryStatus.repositoryOf,
					this.directOf,
				),
			{
				workspaceId: () => parseWorkspaceId(randomUUID()),
				agentId: () => parseAgentId(randomUUID()),
				confirmationId: () => parseConfirmationId(randomUUID()),
			},
		);
		this.projection = new Projection({
			coordinator: this.coordinator,
			repositoryOf: this.repositoryStatus.repositoryOf,
			homeOf: this.machineHomes.homeOf,
			directOf: this.directOf,
			services: this.services,
			taskCommands: () => this.extensions.taskCommands(),
			unread: () => this.notices.board.unread(),
			machines: this.machineReach,
			cards: this.credentialCards,
			browserGrants: (agentId) => this.browsers.agents.held(agentId),
			terminalGrants: (paneId) => this.terminalAccess.held(paneId),
			keysByLine: () => this.keymap.keysByLine,
			settingsRevision: () => this.settings.revision,
			changed: (snapshot) => {
				this.projectionChanged(snapshot);
			},
			observeAgents: (agents, now) => {
				this.tellMemory.observe(agents, now);
				this.agentMoves.observe(agents);
			},
		});
		this.operations = new Operations({
			coordinator: this.coordinator,
			notices: this.notices,
			secrets: this.secrets,
			waitsForTrust: (agentId) =>
				trustAwaited(this.questions, agentId) !== undefined,
			moved: () => {
				this.projection.moved();
			},
			perform: (effect) => this.perform(effect),
		});
		this.askedAgents = new AskedAgents({
			coordinator: this.coordinator,
			dispatch: (intent, began) => this.operations.dispatch(intent, began),
			holder: (session) => this.openSessions.holder(session),
			tryAgain: (agentId) => this.failureAnswers.again(agentId),
			waitsForTrust: (agentId) =>
				trustAwaited(this.questions, agentId) !== undefined,
			questions: this.questions,
		});
		this.agentEffects = new AgentEffects({
			coordinator: this.coordinator,
			operations: this.operations,
			services: this.services,
			notices: this.notices,
			profiles: this.agentProfiles,
			openings: this.openings,
			recentlyClosed: this.recentlyClosed,
			rounds: this.rounds,
			machines: this.machineReach,
			answers: this.failureAnswers,
			secrets: this.secrets,
			save: () => {
				this.saved.saveModelSaid();
			},
			publishSnapshot: () => {
				this.projection.publish();
			},
		});
		// A task gone from the board is a place that has gone: Back and
		// Forward step over it, as they do a closed Agent.
		model.setOrchestratorViewExists(
			(view) =>
				view.kind !== "task" || this.services.tasks.task(view.id) !== undefined,
		);
		// A placement the document did not say landed in time, with keys
		// waiting for it: they were typed where the focus was, in order, so
		// nothing the person did failed and there is nothing for them to
		// do. Said in main's log, not to them. (A region slow to be drawn,
		// a Workspace opening, lands late with no key waiting: nothing.)
		shellWindow().onKeyboardNeverLanded((said) => {
			if (said.keys === 0) return;
			console.error(
				`[devhub] keyboard: placed on ${said.placement} (placement ${String(said.sequence)}; ${String(said.landed)} landed), not landed within ${String(LANDING_BOUND_MS)} ms: ${String(said.keys)} key(s) typed meanwhile went where the focus was, in order.`,
			);
		});
		shellWindow().onWaitsHere((words) => {
			this.systemNotifications.tellAway(words);
		});
		shellWindow().onContentFocused(() => {
			this.keyboard.leftForContent();
		});
		shellWindow().onRegionMoved(() => {
			this.arrivedAtFiles();
		});
		this.secrets.onChanged(() => {
			this.usage.secretsChanged();
		});
		this.browsers = wireBrowsers({
			stateFolder: stateFolderOf(start),
			settings: this.settings,
			secrets: this.secrets,
			questions: this.questions,
			coordinator: this.coordinator,
			operations: this.operations,
			projection: this.projection,
			services: this.services,
			pagesShown: this.pagesShown,
			panes: this.panes,
			recentlyClosed: this.recentlyClosed,
			notices: this.notices,
		});
		// A link one of DevHub's pages let go of (a `target=_blank`, a
		// navigation away) opens as a clicked one does.
		setLinkOpener((url) => this.pagesShown.linkLetGo(url));
		// Whatever DevHub hands to the system, and whatever Chromium asked
		// to, is said with its road (`systemHandoff.ts`).
		setHandoffWitness((handoff) => {
			this.notices.report({
				level: "info",
				summary:
					handoff.kind === "opened"
						? `DevHub の外で開きました: ${handoff.url}`
						: `ページが別のアプリを直接開こうとしたので止めました: ${handoff.url}`,
				detail: `経路: ${handoff.by}`,
				technical: `${handoff.kind} ${handoff.url} (${handoff.by})`,
			});
		});
		// macOS's privacy refusals of DevHub's file accesses, said with the
		// pane that allows them (`privacyRefusals.ts`, docs/mac-privacy.md);
		// looked at again whenever DevHub comes back to the front, which is
		// where the person comes from after allowing one.
		privacyRefusals.attach({
			report: (notice) => this.notices.report(notice),
			resolve: (key) => {
				this.notices.resolve(key);
			},
			openPane: (pane) => {
				runCommand(
					this.keys,
					pane === "files_and_folders"
						? "open_files_privacy_settings"
						: "open_full_disk_access_settings",
					[],
					"explicit",
				);
			},
		});
		// The folders here whose changes DevHub cannot follow, for as long as
		// that is so (`unfollowedFolders.ts`).
		unfollowedFolders.attach({
			report: (notice) => this.notices.report(notice),
			resolve: (key) => {
				this.notices.resolve(key);
			},
		});
		electron.app.on("browser-window-focus", () => {
			void privacyRefusals.recheck();
		});
		this.editors = wireEditors({
			askFolderTrust: (workspaceId, folder) =>
				askFolderTrust(
					this.workspaceSettingsStore,
					this.folderTrust,
					workspaceId,
					folder,
				),
			git: this.repositoryStatus.changes,
			stateFolder: stateFolderOf(start),
			settings: this.settings,
			editorSettings: this.editorSettings,
			keymap: this.keymap,
			coordinator: this.coordinator,
			extensions: this.extensions,
			extensionCommands: this.extensionCommands,
			panes: this.panes,
			pages: this.pages,
			pagesShown: this.pagesShown,
			windowLook: this.windowLook,
			questions: this.questions,
			notices: this.notices,
			unsavedChanged: () => {
				this.finishedWork.sweepWorkspacesSoon();
			},
		});
		this.keys = chordHost({
			model: () => this.coordinator.model,
			directOf: this.directOf,
			machines: this.machineReach,
			operations: this.operations,
			saved: this.saved,
			services: this.services,
			keymap: this.keymap,
			keyboard: this.keyboard,
			pushes: this.pushes,
			notices: this.notices,
			questions: this.questions,
			panes: this.panes,
			pagesShown: this.pagesShown,
			browsers: this.browsers,
			editors: this.editors,
			windowLook: this.windowLook,
			extensionCommands: this.extensionCommands,
			closeQuestions: this.closeQuestions,
			recentlyClosed: this.recentlyClosed,
			containers: this.containers,
			repositoryStatus: this.repositoryStatus,
			failureAnswers: this.failureAnswers,
			grouping: this.grouping,
			orchestratorHome: this.orchestratorHome,
			finishedWork: this.finishedWork,
			devhubLinks: this.devhubLinks,
			commandLine: this.commandLine,
			appCommands: this.appCommands,
			browserImport: this.browserImport,
			secrets: this.secrets,
			manageAgent: (agentId) => {
				this.handOver.manageAgent(agentId);
			},
		});
		this.folderTrust = wireFolderTrust({
			stateFolder: stateFolderOf(start),
			settings: this.settings,
			launchEnvironment: childEnvironment,
			questions: this.questions,
			notices: this.notices,
		});
		this.gitTrusts = new GitTrusts({
			trust: this.folderTrust,
			notices: this.notices,
		});
		const ground: ExtensionGround = {
			settings: this.settings,
			editorSettings: this.editorSettings,
			extensions: this.extensions,
			extensionWorkspaces: this.extensionWorkspaces,
			folderTrust: this.folderTrust,
			notices: this.notices,
		};
		this.workspaceSettingsStore = wireWorkspaceSettings({
			...ground,
			coordinator: this.coordinator,
			untrustedFolders: this.untrustedFolders,
			serversAgain: () => this.extensionHosts.serversAgain(),
		});
		this.editors.onFileChanged((workspaceId, path) => {
			void this.workspaceSettingsStore
				.fileChanged(workspaceId, path)
				.catch(this.notices.sayFailure("ワークスペースの設定を読み直す処理"));
		});
		this.extensionServices = wireExtensionServices({
			stateFolder: stateFolderOf(start),
			secrets: this.secrets,
			questions: this.questions,
			coordinator: this.coordinator,
			services: this.services,
			orchestratorHome: this.orchestratorHome,
			extensions: this.extensions,
			extensionWorkspaces: this.extensionWorkspaces,
			workspaceSettings: this.workspaceSettingsStore,
			windowLook: this.windowLook,
			browsers: this.browsers,
			panes: this.panes,
			containers: this.containers,
			pagesShown: this.pagesShown,
			linkedFiles: this.linkedFiles,
			devhubLinks: this.devhubLinks,
			gitCommand: this.gitCommand,
			notices: this.notices,
			extensionCommands: this.extensionCommands,
		});
		this.extensionHosts = wireExtensionHosts({
			...ground,
			stateFolder: stateFolderOf(start),
			workspaceSettings: this.workspaceSettingsStore,
			extensionServices: this.extensionServices,
		});
		themePublicationIfInstalled()?.addSink("the Editor pages", () => {
			this.windowLook.publishEditorLook();
			return Promise.resolve();
		});
		this.kept = new KeptRecords({
			stateFolder: stateFolderOf(start),
			stateWhole: stateWhole(this.start.metadata),
			heldAgents: () => this.saved.snapshotKeys.held,
			model: () => this.coordinator.model,
			sessionOf: (agentId) => this.sessionMeta.cliSessionOf(agentId),
			notices: this.notices,
		});
		takeQueuedInjections({
			path: join(stateFolderOf(start), "injections.json"),
			held: this.kept.heldMessages,
			accounted: this.kept.agentIds,
			model: () => this.coordinator.model,
			notices: this.notices,
			agentCalled: (agentId) => this.agentCalled(agentId),
		});
		this.sessionMeta = wireSessionMeta({
			file: start.sessionMeta,
			model: () => this.coordinator.model,
			openSessions: this.openSessions,
			profiles: this.agentProfiles,
			notices: this.notices,
			dispatch: (intent) => this.operations.dispatch(intent),
			agentCalled: (agentId) => this.agentCalled(agentId),
		});
		// The Agents DevHub started with were there before anybody could start
		// one on a session something is kept of: they are given none of it back.
		this.sessionMeta.seed(stateFile.agentsAtStart);
		// Before any conversation is opened, and after what says a resumed
		// session's model.
		this.agentProfiles.profileUnstarted();
		this.cliTell = new CliTell({
			model: () => this.coordinator.model,
			panes: this.panes,
			services: this.services,
			memory: this.tellMemory,
			asks: tellPorts({
				model: () => this.coordinator.model,
				services: this.services,
				settings: this.settings,
				workspaceSettings: this.workspaceSettingsStore,
				userDataPath: this.userDataPath,
				workspaces: this.tellWorkspaces,
				drawn: tellDrawn({
					model: () => this.coordinator.model,
					directOf: this.directOf,
				}),
				moves: this.agentMoves,
				acts: this.acts,
				feed: this.orchestratorFeed,
				forks: this.orchestratorForks,
				children: this.childAgents,
				home: this.orchestratorHome,
				escalationFolders: this.escalationFolders,
				endedTaskAgents: this.endedTaskAgents,
				profiles: this.agentProfiles,
				past: this.pastSessions,
				meta: this.sessionMeta,
				goOn: this.worktreeResume,
				folderOpens: this.folderOpens,
				openedFolders: this.openedFolders,
				askedAgents: this.askedAgents,
				issueAssignments: this.issueAssignments,
				resumeFolders: this.resumeFolders,
				gitCommand: this.gitCommand,
				keys: () => this.keys,
				links: this.devhubLinks,
				usage: this.usage,
				tokenReports: this.tokenReports,
				secrets: this.secrets,
				extensions: this.extensions,
				notifications: this.systemNotifications,
				panes: this.panes,
				browsers: this.browsers,
				questions: this.questions,
			}),
		});
		// Before what is made on it: the terminals are on the socket it names.
		this.socket.adoptConfigured();
		this.makeServices();
		this.registerIpc();
		this.watchConfig();
	}

	//#region lifecycle

	/** Whether the previous run ended cleanly, for the Settings diagnostics. */
	previousExit(): PreviousExit {
		return this.start.previousExit;
	}

	/**
	 * Make the terminal and Agent runtimes, and what goes with them
	 * (`LateServices`): each whole, handed over in one turn, with nothing
	 * started.
	 *
	 * They are built from the config and the state, because both
	 * are inputs: which tmux and shell to use, and which socket is in effect,
	 * come from those two files. Agents are built on the terminal runtime,
	 * because an Agent *is* a tmux session — there is one socket, one marker
	 * protocol and one client for both.
	 */
	private makeServices(): void {
		onContainerStarted((started) => {
			this.containers.rememberContainerStarted(started);
		});
		// Nothing is resolved here. Which `tmux` and which shell a
		// Workspace's terminals run is a question about that Workspace's
		// machine, so it is asked on that machine, once, when its adapter is
		// built (`terminalRuntimes.ts`) — and the Settings window asks its own
		// for this Mac, which is what that window is about.
		const ptyHost = new PtyHostClient({
			launch: electronPtyHostLauncher,
			drawn: terminalShown,
		});
		// What the state names, read again each time it is asked.
		const accounted = () =>
			sweepAccounting(
				this.coordinator.model.workspaces,
				this.saved.snapshotKeys.held,
				stateWhole(this.start.metadata),
			);
		const { id: owner, unread, doubted } = this.owner;
		for (const said of [unread, doubted])
			if (said !== undefined) console.error(`[devhub] ${said}`);
		this.notices.stands("devhub-owner", unread, {
			summary:
				"DevHub の識別情報を読み取れなかったため、作り直しました。以前のターミナルとエージェントのセッションは、動いたまま残っています。",
		});
		this.notices.stands("devhub-owner-doubted", doubted, {
			summary:
				"このマシンの識別情報を読み取れなかったため、今回は SSH 先に残っているセッションを片付けません。",
			detail:
				"エージェントとターミナルはいつもどおり使えます。次に起動したときに読み取れれば、DevHub が片付けます。",
		});
		const terminals = wireTerminals({
			ptyHost,
			settings: this.settings,
			effectiveSocketName: this.socket.effective,
			// Not for talking to: it is what tags the directory DevHub owns on
			// every *other* machine, so that two profiles reaching one host stay
			// apart. See `remoteCliBinDirectory`.
			controlSocketPath: controlSocketPath(this.userDataPath),
			owner,
			// What the sweep accounts for: a session from before owners in
			// one of these is this DevHub's.
			named: accounted,
			installDevhubCommand: (host) =>
				this.devhubCommands.installDevhubCommand(host),
			reportAnomaly: (failure, what) => this.notices.sayFailure(what)(failure),
			model: () => this.coordinator.model,
			made: (target) => this.paneTerminals.made(target),
			onServerLost: (machine) => {
				this.paneTerminals.serverLost(machine);
			},
			onPtyEvent: (machine, event) => {
				this.paneTerminals.heard(machine, event);
			},
		});
		const terminalRuntimes = terminals.runtimes;
		// The theme, before any tmux server is brought up: a server is started
		// with it, and told again on every change after (`themePublication.ts`).
		this.windowLook.publishTerminalTheme();
		themePublicationIfInstalled()?.addSink("tmux", () =>
			terminalRuntimes.publishSettings(),
		);
		const skills = new AgentSkills({
			userDataPath: this.userDataPath,
			config: () => this.config,
			notices: this.notices,
			devhubCommands: this.devhubCommands,
			forks: this.orchestratorForks,
			home: this.orchestratorHome,
		});
		this.profileUsability.publishUnusableProfiles(this.config);
		const { orchestrator, tasks } = this.makeOrchestrator();
		const groups = wireGroups({
			stateFolder: stateFolderOf(this.start),
			config: () => this.config,
			model: () => this.coordinator.model,
			services: this.services,
			kept: this.kept,
			pages: this.groupPages,
			network: orchestrator.network,
			notices: this.notices,
		});
		const tokenUsage = this.tokenReports.start();
		const engine = new EngineClient({
			launch: electronEngineLauncher,
			here: engineInMain(
				() => new LocalRuntime(() => Promise.resolve(SYSTEM_ENVIRONMENT)),
			),
			settings: () => ({
				limitResume: limitResumeSettingsOf(this.settings.config),
				sleep: sleepSettingsOf(this.settings.config),
				goal: goalSettingsOf(this.settings.config),
				loop: loopCapsOf(this.settings.config),
			}),
		});
		const billing = new AgentBilling({
			config: () => this.config,
			notices: this.notices,
			stateFolder: stateFolderOf(this.start),
			agentIds: this.kept.agentIds,
			agentDisplayName: (agentId) => this.agentCalled(agentId),
			conversation: (agentId) => this.services.agents.conversations.of(agentId),
			keyProbe: this.usage.keys,
			apiSpend: this.usage.spend,
			asideUsed: (agentId, used, api) => {
				void this.tokenReports.asideUsed(agentId, used, api);
			},
			usageLimits: this.usage.limits,
			usageLimitsChanged: (limits) => {
				this.usage.changed(limits);
			},
			secretResolver: () => this.secrets.resolver,
			secretMissing: (ref) => {
				this.secrets.desk.missing(ref);
			},
			launchEnvironment: childEnvironment,
			machineRuntime: runtimeById,
			changed: () => {
				this.projection.publish();
			},
		});
		// How every program started with a profile gets its secrets
		// (`secretLaunch.ts`).
		installSecretResolver(this.secrets.resolver);
		installSessionFolders(billing.claudeAccounts);
		const agents = wireAgents({
			claudeAccount: (agent) => billing.claudeAccount(agent),
			claudeLaunchEnv: (agent, session) =>
				billing.claudeLaunchEnv(agent, session),
			carriedInto: (on) => this.recentlyClosed.carriedInto(on),
			startsOnApi: (agent) => billing.startsOnApi(agent),
			claudeBackend: (at) => billing.claudeBackend(at),
			claudeAccountEnv: (agent) => billing.claudeAccountEnv(agent),
			claudeStarted: (agentId) => billing.claudeStarted(agentId),
			claudeMayWrite: (agentId, runs) => billing.mayWrite(agentId, runs),
			claudeBeside: (agent) => billing.claudeBeside(agent),
			goalJudge: {
				ready: async () => {
					this.quickText.ready();
				},
				ask: (prompt) => this.quickText.reply(prompt),
			},
			// Whose sign-in an Agent is on is read of the login shell's
			// environment (`CLAUDE_CONFIG_DIR`). A round before it is left
			// out: the next one looks again.
			observeBilling: (round) => {
				if (childEnvironmentThere()) billing.observeBilling(round);
			},
			engine,
			devhubSkill: (machine) => skills.devhub(machine),
			orchestratorSkill: (agentId) => skills.orchestrator(agentId),
			sessionContext: (agentId) =>
				launchContext(
					{
						model: () => this.coordinator.model,
						home: this.orchestratorHome,
						forks: this.orchestratorForks,
						asked: this.askedAgents,
						services: this.services,
					},
					agentId,
				),
			// DevHub's ssh-agent and askpass, for an Agent on this machine.
			sshEnvironment: (at) =>
				isThisMachine(at.machine)
					? this.secrets.ssh.agentEnvironment(at.agentId)
					: undefined,
			recordedSession: (agentId) => this.openSessions.recorded(agentId),
			earlierRuns: (agentId, session) =>
				this.services.tasks.earlierRuns(agentId, session),
			setProfile: (agentId, profile) => {
				this.operations.apply({
					type: "set_agent_profile",
					agentId,
					profile,
				});
			},
			ptys: tmuxPtyServers((machine) => terminalRuntimes.for(machine)),
			model: () => this.coordinator.model,
			machineRuntime: (machine) => runtimeById(machine),
			report: (said) => {
				this.notices.report(said);
			},
			clientVersion: electron.app.getVersion(),
			profileTag: remoteProfileTag(controlSocketPath(this.userDataPath)),
			owner,
			settings: this.settings,
			heldMessages: this.kept.heldMessages,
			folderTrust: this.folderTrust,
			listingContext: this.sessionListing,
			signInOf,
			startChanged: (at) => {
				void this.rounds.reconcile(at.machine);
			},
			observed: (observation) => {
				this.operations.dispatchOwn({
					type: "agents_observed",
					observations: [observation],
				});
			},
			ptysHeard: (machine) => terminals.machines.heard(machine),
			ptysListed: (machine, ids) => {
				terminals.machines.listed(machine, ids);
			},
			locateProfile: async (machine, profile) => {
				const resolved = await runtimeById(machine).resolveProgram(
					profile.command,
					childEnvironment()["PATH"] ?? "",
				);
				if (resolved.kind === "unavailable") {
					const { message, shown } = agentProgramMissing(resolved);
					throw new ProfileUnavailable(message, shown);
				}
				return profile.withCommand(resolved.value);
			},
		});
		const { registry } = agents.conversations;
		registry.onFacts((agentId) => {
			this.agentMoves.moved(agentId);
			const facts = registry.get(agentId)?.facts();
			this.kept.drafts.asks(
				agentId,
				facts?.journalRead === true ? facts.asking : undefined,
			);
		});
		const voice = wireVoice({
			userDataPath: this.userDataPath,
			settings: this.settings,
		});
		answerConversations(
			conversationAnswers({
				model: () => this.coordinator.model,
				projection: this.projection,
				settings: this.settings,
				conversations: agents.conversations,
				engine,
				drafts: this.kept.drafts,
				notices: this.notices,
				sessionMeta: this.sessionMeta,
				closeQuestions: this.closeQuestions,
				agentProfiles: this.agentProfiles,
				worktreeResume: this.worktreeResume,
				held: (session, focus) => this.askedAgents.held(session, focus),
				holder: (session) => this.openSessions.holder(session),
				linkedFiles: this.linkedFiles,
				billing,
				directTalk: orchestrator.directTalk,
			}),
		);
		// The Sidebar's usage-limits readout, from what the GUI Agents report
		// as well as from the background readers (`startUsageReaders`).
		const usageLimits = usageLimitsListener(
			this.usage.limits,
			(agentId) => this.coordinator.model.agent(agentId)?.profile.kind,
			(limits) => this.usage.changed(limits),
			(agentId, windows) => {
				const agent = this.coordinator.model.agent(agentId);
				const machine = machineOfAgent(this.coordinator.model, agentId);
				// Which account one on another machine is signed in to is not
				// known: taken as the readout's.
				return (
					agent?.profile.kind !== "claude" ||
					machine === undefined ||
					!isThisMachine(machine) ||
					billing.reported({ agentId, profile: agent.profile.id }, windows)
				);
			},
		);
		engine.onUsage((agentId, usage) =>
			usageLimits(agentId, 0, { type: "usage", usage }),
		);
		engine.onUsed((agentId, requests) =>
			this.tokenReports.heard(agentId, requests),
		);
		// The session each GUI Agent's CLI names, when it names it.
		engine.onSession((agentId, session) => {
			const agent = this.coordinator.model.agent(agentId);
			if (agent !== undefined) this.sessionMeta.sessionNamed(agent, session);
		});
		// Everything restored from the state file describes the previous run,
		// and the sessions on the socket are what is left of it. Nothing has to
		// be told which session belongs where: each carries its own workspace
		// and Agent id in its markers, so restoring a row is finding its
		// session again. What is left over is swept once, here, because a
		// session no row can show is a process nobody can reach — on every
		// machine DevHub has ever owned sessions on, which is more than the
		// machines it still has Workspaces on. See `sessionSweep.ts`.
		const sweeper = wireSweeper({
			userDataPath: this.userDataPath,
			terminals: terminalRuntimes,
			model: () => this.coordinator.model,
			accounted,
			saved: this.saved,
			notices: this.notices,
			doubted,
		});
		// All of them are made: from here whoever needs one has it, and what
		// they start with may ask any of the others.
		this.services.make({
			terminals,
			ptyHost,
			agents,
			billing,
			engine,
			orchestrator,
			tasks,
			groups,
			tokenUsage,
			voice,
			sweeper,
		});
	}

	/**
	 * What the login shell answered, adopted into DevHub's own process and
	 * fixed for its children (`childEnvironment`): what DevHub can find and what
	 * a shell inside it can find cannot disagree. Every program DevHub starts,
	 * starts from here on.
	 */
	adoptEnvironment(login: LoginEnvironment): void {
		establishChildEnvironment(login);
		sayLoginEnvironment(this.notices, login);
	}

	/** The terminals' process, and the ssh-agent sockets of the Agents that ran on. */
	startTerminals(): void {
		// Started now, while the pages load: every launch with a Workspace
		// open attaches a terminal through it first thing.
		this.services.ptyHost.warm();
		// The ssh-agent sockets of the Agents on this machine that ran on
		// through the last quit listen again (`SshSecrets.resume`).
		this.secrets.ssh.resume(
			this.coordinator.model.workspaces
				.filter((workspace) => isThisMachine(workspace.machine))
				.flatMap((workspace) => workspace.agents.map((agent) => agent.id)),
		);
	}

	/**
	 * What this run owns, on disk before anything is swept: a machine that
	 * answers is one this run owns sessions on, and a crash between the sweep
	 * and the first save must not be what makes DevHub forget where they are.
	 */
	async recordRun(): Promise<void> {
		this.childAgents.leftByLastRun();
		this.ownSessions.start();
		await this.saved.write();
	}

	/** Every machine followed from now on: its Agents, its terminals, its repositories. */
	watchMachines(): void {
		this.stopHearingReconnections = onRuntimeConnected((machine) => {
			this.services.sweeper.machineCameBack(machine);
			this.extensionHosts.reconnectDropped();
			// Its Agents are followed again and its terminals listed now, not
			// at the next tick of rounds that had slowed down.
			this.failureAnswers.followAgainOn(machine);
			this.rounds.wake(machine);
		});
		// What is drawn from a machine says whether it is current
		// (`WorkspaceWire.silence`).
		this.stopHearingSilences = onMachineSilenceChanged((machine) => {
			this.machineReach.moved(machine);
			this.projection.publish();
		});
		this.rounds.start(this.services.terminals, this.services.agents);
		this.repositoryStatus.start();
		this.watchForWake();
		this.scratch.start();
	}

	/**
	 * What an earlier run left, swept once the first terminal is drawn
	 * (`launchMilestones.ts`): it asks the same tmux server that terminal does,
	 * and is on nobody's way to a window. It only closes what nothing accounts
	 * for, so a terminal attaching meanwhile (to its Workspace's session) is
	 * never what it closes; and on a launch that remembers an SSH host it asks
	 * that host too, which is a connection. A remembered host no Workspace is
	 * on is not connected to (`sessionSweep.ts`).
	 */
	sweepOnceDrawn(): void {
		afterFirstTerminal(() => {
			void this.services.sweeper.sweepAll().then(
				() => {
					startupTrace("main:swept");
				},
				(error: unknown) => {
					console.error(
						"[devhub] sweep: failed at startup",
						failureStack(error),
					);
					this.notices.sayFailure(
						"どのエージェントにも属さないセッションを閉じる処理",
					)(error);
				},
			);
			this.releaseUnsentPictures();
		}, SWEEP_WAIT_MS);
	}

	/** What was written to a task that has ended, told to the person: here and on each phone. */
	private sayLeftUnsent(): void {
		sayLeftUnsent({
			drafts: this.kept.drafts,
			tasks: () => this.lastBoard?.tasks,
			keepPictures: (task, pictures) =>
				keepUnsent(ownDirectory(this.userDataPath), task, pictures),
			say: (said, key) => {
				this.notices.report(noticeOf(said, { key, kind: "left-unsent" }));
				this.phoneFailures.tell(said);
			},
		});
	}

	/** The person's pictures never sent, past the time they were kept for. */
	private releaseUnsentPictures(): void {
		try {
			const removed = releaseUnsent(
				ownDirectory(this.userDataPath),
				Date.now(),
			);
			if (removed.length > 0)
				console.info(
					`[devhub] removed ${String(removed.length)} picture(s) left unsent more than ${String(UNSENT_KEPT_DAYS)} days ago: ${removed.join(", ")}`,
				);
		} catch (error: unknown) {
			// They are there one more run, and the next start asks again.
			console.error(
				`[devhub] pictures left unsent could not be removed: ${failureText(error)}`,
			);
		}
	}

	/**
	 * Keeps Scratch on today's folder under the `[scratch] daily` this run is
	 * on: at each local midnight, on a wake, and when settings with a
	 * different `daily` are accepted (`settingsAccepted`). Only the identity moves:
	 * yesterday's folder stays open as an ordinary row with its Agents and its
	 * Editor exactly as they were. The launch itself was reconciled before
	 * the model existed (`startingState`).
	 */
	private readonly scratch: ScratchFollower;

	/** Make `today` Scratch. See `AppModel.adoptScratchDay`. */
	private async adoptScratchDay(today: ScratchDay): Promise<void> {
		await this.operations.dispatch({
			type: "adopt_scratch_day",
			workspaceId: today.workspace.id,
			location: today.workspace.location,
		});
		if (today.failure !== undefined) {
			await this.operations.dispatch({
				type: "workspace_root_unreadable",
				workspaceId: this.coordinator.model.scratchWorkspaceId,
				reason: "root_inaccessible",
			});
			this.notices.report(noticeAbout("workspace_unavailable", today.failure));
		}
	}

	/**
	 * What a sleep does to every connection, answered in one place.
	 *
	 * A suspended Mac leaves an ssh ControlMaster holding a socket whose other
	 * end may be long gone, so each machine is asked whether it still answers
	 * (`Runtime.resumed`). Told to every runtime rather than to the ones
	 * this file thinks are remote, because which of them have a connection to
	 * ask over is theirs to know; and followed by one wake, so the answer
	 * arrives at the next round instead of at the next tick.
	 */
	private watchForWake(): void {
		const wake = (): void => {
			for (const runtime of liveRuntimes()) runtime.resumed();
			this.extensionHosts.reconnectDropped();
			this.rounds.wake();
			// A nightly switch to off whose hour passed in the sleep, and what the
			// sleep cut off.
			this.services.orchestrator.modes.wake();
			// A Mac asleep across midnight wakes to a timer aimed at a moment
			// that has passed, or at one in a timezone it has left. Not caught
			// here: a failure goes to the main process's root like any other.
			void this.scratch.resumed();
		};
		electron.powerMonitor.on("resume", wake);
		// Focus, visibility, idleness and battery: how slow the blind polls run.
		const stopPresence = followPresence(this.pollCadence);
		this.stopWatchingWake = (): void => {
			electron.powerMonitor.off("resume", wake);
			stopPresence();
		};
	}

	private stopWatchingWake: (() => void) | undefined;

	/**
	 * Wire the menu bar to the same model everything else uses.
	 *
	 * An item that is one of DevHub's commands runs it through the path its
	 * key takes (`runCommand`), so File ▸ Close Workspace is `close_workspace`
	 * and cannot go around the worktree rule its key keeps.
	 */
	installMenuBar(): void {
		installMenu({
			ground: () => this.keys.ground(),
			focusedWindow: () => (settingsWindow.isFocused() ? "settings" : "shell"),
			runCommand: (id) => {
				runCommand(this.keys, id, [], "explicit");
			},
			extensionsAwaiting: () => this.extensions.awaiting,
		});
	}

	/** From here on a key reaches DevHub's commands. */
	installChords(): void {
		installMainKeyboard(chordInputSourcePort(), this.keys);
		setArmingObserver((armed) => {
			this.pushes.tell(
				WINDOW_CALLS.onChordKeys,
				armed && { keys: describeKeys(armed.keys), digits: armed.digits },
			);
		});
		this.applyChordLayout();
		this.keyboard.installGestures();
	}

	/**
	 * The keys the settings bind now, in effect: to main's own keys, and to
	 * the Editors, whose file layer of settings is the same file's. At the
	 * start and on every change of the settings: a keyboard that needed a
	 * restart would be the one setting in DevHub that did.
	 */
	private applyChordLayout(): void {
		this.keymap.apply();
		this.editors.publishKeybindings();
		this.editors.publishSettings();
	}

	//#endregion

	//#region the window's focus

	windowFocusChanged(focused: boolean): void {
		// Coming back to the window is a reason to look at the repositories
		// again, and the trigger DevHub was missing: a person leaves for a
		// terminal, commits, switches a branch, comes back — and until the poll's
		// minute was up the Sidebar showed them what it looked like before they
		// left. This is what VS Code's git extension does on
		// `window.onDidChangeWindowState`, and what the GitHub Pull Requests
		// extension does with its own queries. The watcher decides whether it is
		// worth a round; blur is not a trigger for anything.
		if (focused) {
			this.repositoryStatus.focused();
			this.arrivedAtFiles();
		}
		// Dispatched rather than awaited: nothing about a focus change has an
		// effect to wait for, and this is called from a window event that has
		// nowhere to put a rejected promise. A throw here is a trouble in the model
		// and belongs on the console with its stack, not swallowed.
		this.operations.apply({ type: "window_focus_changed", focused });
	}

	/** The person came to the Workspace on screen: its files on a machine that is polled are looked at. */
	private arrivedAtFiles(): void {
		const selected = this.coordinator.model.selectedWorkspaceId();
		if (selected !== undefined) this.editors.arrived(selected);
	}

	//#endregion

	//#region DevHub ready, and shutting down

	/**
	 * What the window draws is read: it is drawn, and its document is
	 * answered from it, while the login shell is still asked.
	 */
	openWindow(): void {
		// The enabled extensions, read once everything that shows them is there.
		this.extensions.changed();
		this.coordinator.markReady();
		this.projection.publish();
		shellWindow().answers();
	}

	/** Whether an Editor's Workspace has its files on this machine. */
	filesHere(editor: unknown): boolean {
		const workspace = this.coordinator.model.workspace(
			shellWindow().regions.get(editor, "editor").workspaceId,
		);
		return rootHere(workspace) !== undefined;
	}

	/** The open Workspaces' extension hosts, from now on. */
	startExtensionHosts(): void {
		this.extensionHosts.start();
	}

	/**
	 * The controller's part of the shutdown (`lifecycle.ts`), in order.
	 *
	 * `stopping`, with the pages still served: first every producer of new
	 * work stops — the pollers, the sweeps, the rounds, the Orchestrator's
	 * passes and timers — so nothing new starts while the rest runs. Then
	 * what must be kept is written: the clean-shutdown flag and the state, the
	 * Editor pages' last changes (asked of the pages, which is why they are
	 * still served), the token usage. Then the effects already under way are
	 * given a moment to end, and the ones that do not are named.
	 *
	 * `stopped`, with the pages closed: the runtimes are let go of. Terminals
	 * are deliberately *not* closed: a DevHub terminal is a tmux session that
	 * outlives the app, and quitting detaches the clients rather than killing
	 * the work. Whatever was still in flight against a runtime fails now,
	 * because it is gone; with the pages closed that is said on the log, not
	 * drawn (`Notices.report`), and the model's moves it causes are not carried
	 * out (`drain`).
	 */
	shutdownPlan(): Required<Omit<RunningPart, "doors">> {
		return {
			stopping: [
				{ name: "作業の停止", run: () => this.stopProducers() },
				{
					// The flag is written first, and on purpose: it records that the
					// person asked to quit, which is true whether or not the teardown
					// below manages to finish. Writing it afterwards would report a
					// crash every time a runtime was slow to let go.
					name: "正常終了フラグの書き込み",
					run: async () => {
						this.saved.change("shutdown", endedCleanly);
						await this.saved.write();
					},
				},
				{
					// Hot exit: each Editor page's last changes (`docs/editor.md`).
					name: "エディタのページの変更の書き込み",
					run: async () => {
						await this.editors.flushPages();
						this.editors.flush();
					},
				},
				{
					// Its page closes it once its last changes are saved.
					name: "設定ウインドウの変更の書き込み",
					run: () => settingsWindow.closed(),
				},
				{
					name: "実行中の処理の完了待ち",
					run: () => this.operations.effectsEnded(EFFECTS_AT_QUIT_MS),
				},
				{
					// After the effects, not before: one that ended while they were
					// waited for moved the model, and its `persist_state` may still
					// be writing. This is the model as the effects left it, written
					// through the same coalescer, so it comes after any such write.
					name: "状態の書き込み",
					run: () => this.saved.saveModel(),
				},
			],
			stopped: [
				{
					// Quitting detaches clients and leaves every session — an Agent's
					// as much as a terminal's. That is the point of putting them on
					// the same runtime: coming back finds the same work still running.
					name: "ターミナルの切り離し",
					run: () => {
						this.services.terminals.service.dispose();
						this.services.ptyHost.dispose();
					},
				},
				{
					// The conversations stop being followed; their hosts run on in
					// tmux, and the next DevHub replays them from their journals.
					name: "会話の追跡の停止",
					run: () => {
						this.services.engine.dispose();
					},
				},
				{
					name: "拡張機能ホストの終了",
					run: () => {
						this.extensionHosts.dispose();
					},
				},
				{
					// After what runs on them, and not among the first steps: until
					// here an effect under way there, or a file being saved, may
					// still end. What has not is ended, a connection that waits on
					// a sign-in among it: it would outlive DevHub.
					name: "ホストでの処理の終了",
					run: letGoOfMachines,
				},
				{
					name: "SSH エージェントの終了",
					run: () => {
						this.secrets.close();
					},
				},
			],
		};
	}

	/** Every producer of new work, stopped: the first thing a quit does. */
	private stopProducers(): void {
		onGitHubCallEnded(undefined);
		// From here a terminal ending is DevHub going, not a person's exit.
		this.stopWatchingConfig?.();
		this.stopHearingReconnections?.();
		this.stopHearingSilences?.();
		this.services.sweeper.stop();
		this.machineReach.stop();
		// Its passes, timers and forks; its task store's waiting change is
		// written as it goes.
		this.services.orchestrator.dispose();
		// From here every change to the tasks is written as it is made, not
		// on the store's delayed timer: the exit may come before it fires.
		this.services.tasks.writeThrough();
		this.rounds.stop();
		this.stopWatchingWake?.();
		this.scratch.stop();
		this.repositoryStatus.stop();
		this.orchestratorFeed.stop();
		this.usage.stop();
		this.ownSessions.stop();
	}

	//#endregion

	//#region the command line and the phone, and the pages told of the model

	/** What answers a `devhub` command. */
	controlHandlers(): ControlHandlers {
		return {
			activate: (...asked) => this.cliOpens.activate(...asked),
			open: (...asked) => this.cliOpens.open(...asked),
			waitEnded: (marker, machine) =>
				this.cliOpens.waitEnded({ marker, machine }),
			addAgent: (...asked) => this.cliRequests.addAgent(...asked),
			version: () => this.cliRequests.version(),
			metrics: () => this.cliRequests.metrics(),
			clipboardWrite: (text) => this.cliRequests.clipboardWrite(text),
			clipboardRead: (machine) => this.cliRequests.clipboardRead(machine),
			toolchain: (...asked) => this.cliRequests.toolchain(...asked),
			tell: (...asked) => this.cliTell.tell(...asked),
			taskOf: (...asked) => this.cliTell.taskOf(...asked),
		};
	}

	/** The person's 「再試行」 on an API key that could not be read. */
	readApiKeyAgain(): Promise<void> {
		return this.services.billing.readKeyAgain();
	}

	/** `DirectOf`: the orchestrator's answer; none running, nobody is. */
	private readonly directOf = (agentId: AgentId): boolean =>
		this.services.orchestrator.directTalk.isDirectTalk(agentId) === true;

	/** What the phone's page asks is answered from here on: what its server is given for it (`web/phoneParts.ts`). */
	answerPhone(): ReturnType<typeof answerPhone> {
		return answerPhone(phoneIpc(), {
			links: this.devhubLinks,
			keys: () => this.keys,
			conversations: this.services.agents.conversations,
			engine: this.services.engine,
			drafts: this.kept.drafts,
			config: () => this.config,
		});
	}

	/** `general.notice_seconds`, for the page that draws the notices. */
	private noticeSettings(): NoticeSettingsWire {
		return { hideAfterSeconds: this.config.general.notice_seconds };
	}

	/**
	 * What has to be true again whenever the projection changes.
	 *
	 * The menu describes the model, so it is rebuilt, and so on below. Each is
	 * idempotent, and each is here rather than at each place a snapshot is
	 * sent, so none can be forgotten at one of them. What reads the pages'
	 * snapshot is handed the one this change is; the menu is told only that
	 * something moved, and asks what a command is resolved by.
	 */
	private projectionChanged(snapshot: AppSnapshotWire): void {
		refreshMenu();
		this.arrivals.follow();
		this.orchestratorFeed.syncSoon();
		this.groupPages.syncSoon();
		// Which Workspaces nothing holds any more, and which of the
		// orchestrator's are done, are facts about the projection: read again
		// at every change, never at one close path.
		this.finishedWork.sweepWorkspacesSoon();
		// An Agent nobody has read yet is the window asking to be looked at,
		// and it is a fact about the projection like the menu and the title —
		// so it is answered here, where everything that follows the projection
		// is answered, rather than by a page that can only be seen when there
		// is no view over it. See `windowAttention.ts`.
		this.attention.observe(owedLook(this.coordinator.model, this.directOf));
		// The title bar's Keep awake switch, onto the power save blocker.
		this.keepAwake.observe(this.coordinator.model.keepAwake);
		this.systemNotifications.agentNotifier.observe();
		this.notices.standing(
			"agent-injections",
			injectionFailures(this.coordinator.model),
		);
		// A terminal that left the trees, whichever way, holds no grants.
		this.paneTerminals.forgetEnded();
		// Nor is anything asked about what is not there any more.
		const { model } = this.coordinator;
		this.questions.workspacesAre((id) => model.workspace(id) !== undefined);
		shellWindow().modals.subjectsAre({
			agent: (id) => model.agents.some((agent) => agent.id === id),
			workspace: (id) => model.workspace(id) !== undefined,
		});
		// The arrangement is a function of the projection like everything else
		// here, so it is said here rather than at each place a selection moves.
		this.pages.publishLayoutState(snapshot);
		// The window's name says which Workspace, and what in it, so it moves
		// whenever the projection does — here rather than at each place that
		// changes a selection, for the same reason the menu is rebuilt here.
		this.windowTitle.refresh();
		// A workspace that has just appeared, closed, or been given an Issue is
		// the only thing here the watcher cares about; it compares before it
		// looks, so this is a nudge and not a poll.
		this.repositoryStatus.observe();
		// A machine that has just gained its first Agent needs a loop, and one
		// that has lost its last needs its loop stopped. `follow` is idempotent
		// and compares before it acts, so this is a nudge like the line above it.
		this.rounds.follow();
		this.machineReach.releaseIdle();
		this.kept.follow();
		this.tellWrittenSoon();
		this.services.billing.agentsChanged();
		// An Agent gone idle, or a box ticked, is when an automatic action may
		// be due.
		this.agentActions.runDue();
	}

	/**
	 * Which Agents something is written to, told to the model as that changes:
	 * once this turn of the loop is over, as a draft may be on its way from one
	 * place to another when it says it changed (`Drafts.reopened`).
	 */
	private readonly tellWrittenSoon = onceSoon(() => {
		const agentIds = this.kept.drafts.agentsWritten();
		if (
			this.coordinator.model.agents.some(
				(agent) => agent.written !== agentIds.has(agent.id),
			)
		)
			this.operations.dispatchOwn({ type: "agents_written", agentIds });
	});

	/**
	 * What follows which Workspaces are open: their settings, their extension
	 * hosts, and a Workspace for the Orchestrator's row
	 * (`PagePublicationPorts.followWorkspaces`).
	 */
	private followWorkspaces(): void {
		// Every open Workspace's extension hosts run; its parts and language
		// servers follow whether it is the one on screen.
		const selectedWorkspace = this.coordinator.model.selectedWorkspaceId();
		const openWorkspaces = this.coordinator.model.workspaces
			.filter((workspace) => !isClosing(workspace))
			.map((workspace) => workspace.id);
		this.workspaceSettingsStore.keepOnly(openWorkspaces);
		this.editorSettings.keepOnly(openWorkspaces);
		this.extensionHosts.sync(
			openWorkspaces,
			new Set(openWorkspaces.filter((id) => id === selectedWorkspace)),
		);
		if (this.coordinator.readiness === "ready")
			this.orchestratorHome.wantWorkspace();
	}

	/**
	 * The Workspaces' browsers (`main/browser/`): what `Cmd+Q Cmd+T` and the
	 * on/off switch act on.
	 */
	private readonly browsers: BrowserHost;
	/** The page host's エディタ tab (`editorHost/editorHost.ts`). */
	private readonly editors: EditorHost;
	/** What each command does, by its keys or its name (`chordHost.ts`). */
	private readonly keys: ChordHost;
	/** The Editor pages' extension hosts (`extensionHosts/hosts.ts`). */
	private readonly extensionHosts: ExtensionHosts;
	/** What extensions ask of DevHub, and what they keep (`extensions/services.ts`). */
	private readonly extensionServices: ExtensionServices;

	/** Each Workspace's branch, Issue and pull request as last read (`repositoryStatus.ts`). */
	private readonly repositoryStatus = new RepositoryStatusWatcher({
		pace: this.pollCadence,
		items: this.gitHubItems,
		gitCommand: this.gitCommand,
		environment: childEnvironment,
		// Every open Workspace, wherever its folder is. git, the HEAD watcher
		// and the worktree probe all go through the Workspace's own runtime now,
		// so a checkout on another machine is read the same way as one here —
		// the same row, with the same branch, Issue and pull request on it.
		workspaces: () => this.coordinator.model.workspaces,
		runtimeOf: (workspace) => runtimeFor(workspace.location),
		order: () =>
			drawnWorkspaces(
				this.coordinator.snapshot(),
				this.repositoryStatus.repositoryOf,
			).map((workspace) => workspace.id),
		// Sending the snapshot again is how the new order reaches everything
		// that reads it at once.
		reordered: () => {
			changed(PROJECTION_CALLS.onSnapshot);
		},
		selected: () => this.coordinator.model.selectedWorkspaceId(),
		publish: (_status, troubles) => {
			changed(REPOSITORY_STATUS_CALLS.onRepositoryStatus);
			// The title names the Workspace's Issue, which is this projection's:
			// a branch switched, and so an Issue changed, renames the window.
			this.windowTitle.refresh();
			// Why the rows may be behind, where no row says so. Conditions, not
			// failed actions: nobody asked for the look that did not finish, and
			// why it did not is still true after the person's next click.
			for (const about of REPOSITORY_TROUBLES) {
				const key = `${REPOSITORY_STATUS_CONDITION}:${about}`;
				const trouble = troubles.find((one) => one.about === about);
				if (trouble === undefined) this.notices.resolve(key);
				else {
					const { about: _, ...said } = trouble;
					this.notices.report({
						key,
						kind: REPOSITORY_STATUS_CONDITION,
						...said,
					});
				}
			}
			// Review comments arriving and CI failing are news from here.
			this.agentActions.runDue();
			// A pull request moved: the invariant's facts may have.
			this.services.orchestrator.observe();
		},
	});

	/** An Agent as the person knows it: its name, or its id once it has gone. */
	private agentCalled(agentId: AgentId): string {
		return this.coordinator.model.agentCalled(agentId);
	}

	//#endregion

	//#region effects

	/** An effect of the model's, at once, or at the end of the start for one that may start a program. */
	private perform(effect: Effect): Promise<void> {
		const { promise, resolve } = Promise.withResolvers<void>();
		return startGate.hold({ effect: effect.kind }, () => {
			resolve(this.carryOut(effect));
		})
			? promise
			: this.carryOut(effect);
	}

	/** Each effect, whole, to the one part that carries it out. */
	private async carryOut(effect: Effect): Promise<void> {
		switch (effect.kind) {
			case "detach":
				console.log(`[devhub] quit: detach (${effect.reason})`);
				electron.app.quit();
				return;
			case "persist_state":
				return this.saved.persist(effect);
			case "resolve_workspace_path":
				return this.openedFolders.find(effect);
			case "leave_opening":
				return this.openedFolders.leave(effect);
			case "workspace_moved":
				this.editors.workspaceMoved(effect.from, effect.to);
				this.extensionServices
					.workspaceMoved(effect.from, effect.to)
					.catch(this.notices.sayFailure("拡張機能のデータの引き継ぎ"));
				return;
			case "resolve_agent_profile":
				return this.agentEffects.resolveProfile(effect);
			case "launch_agent":
				return this.agentEffects.launch(effect);
			case "close_agent":
				return this.agentEffects.close(effect);
			case "restart_agent":
				return this.agentEffects.restart(effect);
			case "reconcile_agent":
			case "reconcile_agents":
				return this.agentEffects.reconcile(effect);
			case "inspect_workspace":
				return this.workspaceClosing.inspect(effect);
			case "close_workspace":
				return this.workspaceClosing.close(effect);
		}
	}

	//#endregion

	//#region the devhub command line

	// --- the Orchestrator row (`docs/orchestrator.md`) -------------------------

	/** The Orchestrator and its tasks, as they were kept; `beginOrchestrating` sets it going. */
	private makeOrchestrator(): Pick<StartedServices, "orchestrator" | "tasks"> {
		const { store, refused, migrated } = TaskStore.load(
			ownDirectory(this.userDataPath),
		);
		if (refused !== undefined) {
			console.error(`[devhub] ${drawnLine(refused)}`);
			const key = "tasks:unread";
			// What did not read stands until the person lets go of it.
			this.notices.report(
				store.unread().length === 0
					? refused
					: {
							...refused,
							key,
							actions: [
								{
									label: LET_GO_UNREAD,
									run: () => {
										store.letGoUnread();
										this.notices.resolve(key);
									},
								},
							],
						},
			);
		}
		// A line each: what a conversion changed, and every thing it dropped.
		for (const line of migrated ?? []) console.warn(`[devhub] tasks: ${line}`);
		const orchestrator = new OrchestratorService({
			store,
			// DevHub's own failures: level-triggered on the アプリ内通知, with
			// 再試行 where it can be tried again.
			report: (key, failure) => {
				const { retry, ...words } = failure;
				this.notices.report({
					key,
					kind: "orchestrator",
					...words,
					...(retry === undefined ? {} : { actions: [retryAction(retry)] }),
				});
			},
			resolve: (key) => {
				this.notices.resolve(key);
			},
			// A trouble: on the desktop at once, as an escalation shown is;
			// its click opens its task.
			troubleRaised: (report) => {
				this.systemNotifications.tellPerson(
					{
						title: `${raisedMark({ kind: "trouble", id: report.id })}${report.blocking ? "（タスクを止めている）" : ""}`,
						body: report.title,
					},
					() => {
						this.devhubLinks
							.openDevhubUrl(
								formatDevhubLink(
									report.taskId === 0
										? { kind: "orchestrator" }
										: { kind: "task", id: report.taskId },
								),
							)
							.catch((error: unknown) => {
								this.notices.noteFailure(error);
							});
					},
				);
			},
			// The model's Workspaces, read directly: no snapshot per lookup.
			workspaceAt: (place) =>
				workspaceAt(this.coordinator.model.workspaces, place)?.id,
			answering: () => this.kept.drafts.answering(),
			agents: () => this.coordinator.model.agents,
			agent: (id) => this.coordinator.model.agent(id),
			workspaceLabel: (id) => this.coordinator.model.workspaceLabel(id),
			workspaceToken: (id) => this.orchestratorFeed.workspaceToken(id),
			workspacePull: (id) => this.orchestratorFeed.workspacePull(id),
			browserAsk: (agentId) => this.browsers.agents.askOf(agentId),
			credentialQuestions: (agentId) => this.credentialCards.asks(agentId),
			sessionsRead: () => this.sessionsSwept,
			online,
			startsAwaitingTrust: () => this.askedAgents.awaitingTrust(),
			settings: () => this.config.orchestrator,
			mode: LAUNCH_MODE,
			now: Date.now,
			// An automatic switch says why, quietly: a notice that hides by
			// itself and stays in the notification history, taken down when saving
			// ends or the person chooses.
			modeChanged: (change, auto) => {
				const notice = savingNotice(change, Date.now());
				if (auto === undefined || notice === undefined)
					this.notices.resolve(ORCHESTRATOR_SAVING_CONDITION);
				else
					this.notices.report({
						key: ORCHESTRATOR_SAVING_CONDITION,
						...notice,
					});
			},
			forks: this.orchestratorForks.forService(),
			finishTaskWork: (work) => this.finishedWork.finishTaskWork(work),
			taskWorktrees: (id) => this.finishedWork.cleanupWorktrees(id),
			readLeftovers: (work) => this.finishedWork.readTaskLeftovers(work),
			// The person's answer to a `browser_handover`: the member's
			// `browser ask` declined with their words.
			declineCredentialQuestion: (asked) =>
				this.secrets.credentials.refuse(asked),
			declineBrowserAsk: (agentId, since, words) =>
				this.browsers.agents.declineAsk(agentId, since, words),
			declining: (agentId, request) => {
				this.coordinator.model.declineAgentQuestion(agentId, request);
			},
			...memberConversations({
				services: this.services,
				agentIds: () => openAgentIds(this.coordinator.model),
				config: () => this.config,
			}),
			agentItemRenamed: (agentId, url) => {
				void this.acts
					.setAgentMeta(agentId, ISSUE_LINK_KEY, url)
					.catch(
						this.notices.sayFailure(
							"エージェントを始めた Issue の新しい名前を控える処理",
						),
					);
			},
			closeAgent: async (agentId) => {
				await this.acts.closeAgent(agentId);
			},
			retryAgent: (agentId) => this.failureAnswers.retryStopped(agentId),
			// The person's pictures with their words, kept once in the folder
			// of what they are about (`orchestrator/personPictures.ts`).
			keepPictures: (subject, prefix, pictures) => {
				return keepPictures(
					pictureFolder(ownDirectory(this.userDataPath), subject),
					prefix,
					pictures,
				);
			},
			// A closed task's and a let-go escalation's folders go with them.
			releaseFolders: (held) => {
				const removed = releaseFolders(ownDirectory(this.userDataPath), held);
				if (removed.length > 0)
					console.log(
						`[devhub] orchestrator: let go of ${String(removed.length)} folder(s) of closed tasks and escalations: ${removed.join(", ")}`,
					);
			},
			readCard: (item) => this.orchestratorFeed.githubItems.readNow(item),
			writeBlockedBy: (changes) =>
				this.orchestratorFeed.githubItems.writeBlockedBy(changes),
			blockedByProblem: () =>
				this.orchestratorFeed.githubItems.blockedByProblem(),
			cardReadAt: (key) => this.orchestratorFeed.githubItems.readAt(key),
			invariant: () => ({
				items: this.orchestratorFeed.githubItems.items(),
				cards: this.orchestratorFeed.githubItems.onDemandItems(),
				renamed: this.orchestratorFeed.githubItems.renamed(),
				...(() => {
					const due = this.orchestratorFeed.githubItems.due();
					return due === undefined ? {} : { due };
				})(),
			}),
			publish: (board) => {
				changed(ORCHESTRATOR_BOARD_CALLS.onOrchestratorBoard);
				this.systemNotifications.escalationNotifier.observe();
				// What is done may have moved: closed when safe, else 要整理.
				this.lastBoard = board;
				this.finishedWork.boardPublished();
				this.sayLeftUnsent();
				// The escalation being read may have been retitled.
				this.windowTitle.refresh();
				// An escalation gone from it may be all Back had left to go to.
				changed(PROJECTION_CALLS.onSnapshot);
			},
			after: SYSTEM_CLOCK.after,
			log: (line) => console.log(line),
			attachmentCount: (id) => this.escalationFolders.fileCount(id),
			...quickReadings(this.quickText),
			purposesActive: () => this.profileUsability.purposesActive(),
			changeWorkflowPlacement: (issue, project, change) =>
				this.orchestratorFeed.githubItems.changeWorkflowPlacement(
					issue,
					project,
					change,
				),
			// A start held for a slot, carried out by the command's own path
			// (`TellService.runStart`), as its caller asked it.
			runStart: async (_task, start) => {
				return (await this.cliTell.runStart(start)).message;
			},
			resumeMember: (resume) => this.cliTell.resumeMember(resume),
			...taskCommands({
				services: this.services,
				gitCommand: this.gitCommand,
			}),
			// Another build is told to the leader at its start: the version alone
			// is the same from build to build. A source run has no build to name.
			devhubVersion: () => {
				const { commit } = devhubProduct();
				return commit === undefined
					? undefined
					: `${electron.app.getVersion()}+${commit.slice(0, 10)}`;
			},
		});
		return { orchestrator, tasks: store };
	}

	/** What the Orchestrator does first, once every service is there to ask. */
	beginOrchestrating(): void {
		const { orchestrator, tasks } = this.services;
		orchestrator.begin();
		orchestrator.modes.observeUsage(this.usage.limits.wire().clis);
		// Dev only (`DEVHUB_ORCH_PERF=1`): main's event-loop lag and the
		// orchestrator's time per projection, on the log.
		startPerfProbe((line) => console.log(line));
		this.orchestratorFeed.sync();
		this.orchestratorFeed.adoptTaskAgents(tasks);
		this.endedTaskAgents.refresh();
		this.orchestratorFeed.releaseTerminalAgents(tasks);
	}

	/** Settings ▸ Trust: what is remembered, and revoking it. */
	trustSettings(): SettingsTrustHost {
		return trustSettings(
			this.folderTrust,
			this.workspaceSettingsStore,
			() => this.coordinator.model,
			this.browsers.sitePermissions,
			this.gitTrusts,
			() => {
				shellWindow().comeForward(undefined);
			},
		);
	}

	/** What `--tell` keeps between calls: who has read what, since when. */
	private readonly tellMemory = new TellMemory();

	/** What answers `devhub --tell`, made once every part it is handed is there. */
	readonly cliTell: CliTell;

	/**
	 * Put DevHub in front of whatever the person was looking at.
	 *
	 * They typed a command asking to see something; the app answering from
	 * behind a terminal window has not answered.
	 *
	 * The raising itself is `ShellWindow.raise`, which is the one place DevHub
	 * comes forward, so that a command line is distinguishable from the many
	 * things that merely want the keyboard moved. It runs after the reveal the
	 * command asked for, and the window's own `focus` event places the
	 * keyboard once macOS has made the window key.
	 */
	private bringToFront(): void {
		shellWindow().raise();
	}

	//#endregion

	//#region config

	/**
	 * Follow the running settings. What they are now is always
	 * `this.settings.config`; this is what DevHub does when they change, and
	 * what it says when an edit to the file is refused — which changes nothing
	 * it runs on and is said once, as the one notice.
	 */
	private watchConfig(): void {
		const unsubscribe = this.settings.subscribe({
			accepted: (config) => {
				// Entries of the file still left out still stand: said again by
				// `leftOut` only when they change.
				if (this.settings.leftOut().length === 0)
					this.notices.resolve(SETTINGS_REFUSED);
				this.settingsAccepted(config);
				this.services.voice.settingsChanged();
				// An extension enabled, disabled, granted or set: the broker hears it.
				this.extensions.changed();
				publishSettingsSnapshot();
			},
			refused: (notice) => {
				this.notices.report(noticeOf(notice, { key: SETTINGS_REFUSED }));
				publishSettingsSnapshot();
				// The hosts say the refusal beside their servers while it stands.
				this.extensionHosts.reconfigure();
			},
			leftOut: (leftOut) => {
				this.notices.report(settingsLeftOut(SETTINGS_REFUSED, leftOut));
			},
			pending: (change) => {
				settingsFilePending(
					this.notices,
					this.settings.file,
					change,
					(revision) => this.settings.acceptPending(revision),
				);
				// The Settings window shows the change that waits, too.
				publishSettingsSnapshot();
			},
		});
		const stopWatching = this.settings.watch();
		this.stopWatchingConfig = () => {
			stopWatching();
			unsubscribe();
		};
	}

	/**
	 * Settings were accepted, and this run is on them from now on.
	 *
	 * The one way in, whether they came from the Settings window or from an
	 * edit to the file: two paths used to say this, each doing part of it, so
	 * an edit to the file left Scratch and the OS appearance where they were
	 * and a Settings save left the Agent actions and the profile's socket.
	 */
	private settingsAccepted(config: Config): void {
		// First: a grant the settings no longer give is gone from every Agent,
		// with what it held by it. A terminal's are read at each act, and again
		// after the person's answer (`PaneRights`): it holds nothing by one.
		this.browsers.agents.settingsChanged(openAgentIds(this.coordinator.model));
		// A new `[scratch] daily` names a different folder for today, and that
		// folder is Scratch from now on; the old one stays as an ordinary row.
		// Not caught here: a failure goes to the main process's root.
		void this.scratch.settingsAccepted(config.scratch.daily);
		// `[[orchestrator.timers]]` and `[orchestrator.github]` move with them.
		this.services.orchestrator.timers.sync();
		this.services.terminals.runtimes.settingsChanged();
		this.services.orchestrator.modes.settingsChanged();
		this.orchestratorFeed.followGitHub();
		this.applyChordLayout();
		// The key hints read the bindings with the snapshot.
		changed(PROJECTION_CALLS.onSnapshot);
		// Before the pages are told, because this one is not a message to a page:
		// it changes what the OS appearance is for the whole process, and every
		// page and the shell's own chrome follow from that.
		appearanceMode().apply(config.appearance.mode);
		// The theme the settings name now. A change recolours the window, the
		// pages and the panes (`bootstrapShell` listens).
		const theme = shellThemeIfInstalled();
		theme?.configure(themeSelectionOf(config), customThemesOf(config));
		for (const problem of theme?.takeProblems() ?? []) {
			this.notices.noteFailure(
				namedFailureAt("color_theme_unavailable", problem),
			);
		}
		this.windowLook.publishAppearance();
		changed(NOTICE_CALLS.onNoticeSettings);
		changed(AGENT_PROFILE_CALLS.onAgentProfiles);
		this.profileUsability.publishUnusableProfiles(config);
		this.secrets.settingsChanged();
		changed(AGENT_ACTION_CALLS.onAgentActions);
		// Read when a conversation changes; one that stands idle, or stopped at a
		// usage limit, would not notice a setting turned on until too late.
		this.services.engine.settingsChanged();
		// `[claude] api_switch` turned on shows the Usage popup's API part, and
		// off takes it away: redrawn now, the spend read at once when unknown.
		changed(USAGE_LIMIT_CALLS.onUsageLimits);
	}

	//#endregion

	//#region the page

	private registerIpc(): void {
		// The perf record's main half: every request answered from here on.
		startMainPerf();
		// Every handler's failure crosses to the page as a named one
		// (`pageIpc`'s `requestFailure`), whoever registered it.
		const ipc = pageIpc();
		// A page's message that failed (nobody to answer it): the person is told.
		reportMessageFailures((failure) => {
			this.notices.report(noticeOf(failure.wire));
		});
		this.browsers.install(ipc);
		this.editors.install(ipc, shellDocument);
		// The requests of a region name its instance (`regionInstances.ts`).
		const region = (id: unknown, kind: RegionKind) =>
			shellWindow().regions.get(id, kind);
		installExtensionHostIpc(this.extensionHosts, ipc, region);

		this.groupPages.answer(ipc, region);
		answerWindowCalls(ipc, region, {
			projection: this.projection,
			model: () => this.coordinator.model,
			notices: this.notices,
			questions: this.questions,
			keyboard: this.keyboard,
			editors: this.editors,
		});
		tellWindowKey(ipc);
		answerCalls(ipc, GROUPING_CALLS, this.grouping.calls, shellDocument);
		// Words written on for a task that has ended are said as they come.
		this.kept.drafts.onChanged((of) => {
			if (isBoardDraft(of)) this.sayLeftUnsent();
			else this.tellWrittenSoon();
		});
		answerDraftCalls(ipc, {
			drafts: this.kept.drafts,
			pushes: this.pushes,
			notices: this.notices,
		});
		this.panes.answer(ipc);
		this.windowLook.answer(ipc);
		answerCalls(ipc, AGENT_PROFILE_CALLS, {
			onAgentProfiles: () => this.agentProfiles.wire(),
		});
		answerCalls(ipc, REPOSITORY_STATUS_CALLS, {
			onRepositoryStatus: () => this.repositoryStatus.last,
			lookedAtWorkspace: (workspaceId) =>
				this.repositoryStatus.looked(workspaceId),
		});
		answerCalls(ipc, USAGE_LIMIT_CALLS, {
			onUsageLimits: () => this.usage.wire(),
		});
		this.pageIntents.answer(ipc, phoneIpc());
		answerWorkspaceOpenings(ipc, {
			folders: this.folderOpens,
			projection: this.projection,
			issues: this.issueAssignments,
			operations: this.operations,
			lookups: this.pickerLookups,
			sheetActs: this.sheetActs,
			openings: this.openings,
			notices: this.notices,
			model: () => this.coordinator.model,
			config: () => this.config,
			launchEnvironment: childEnvironment,
			gitCommand: this.gitCommand,
			homeOf: this.machineHomes.homeOf,
			tell: (push, payload) => {
				this.pushes.tell(push, payload);
			},
		});

		answerOrchestratorCalls(ipc, {
			model: () => this.coordinator.model,
			services: this.services,
			browsers: this.browsers,
			drafts: this.kept.drafts,
			notices: this.notices,
			operations: this.operations,
			questions: this.questions,
			endedTaskAgents: this.endedTaskAgents,
			orchestratorHome: this.orchestratorHome,
			finishedWork: this.finishedWork,
			extensionCommands: this.extensionCommands,
			githubStatus: this.orchestratorFeed.githubStatus,
			bringToFront: () => {
				this.bringToFront();
			},
		});

		answerSecretCalls(ipc, {
			secrets: this.secrets,
			questions: this.questions,
			services: this.services,
			notices: this.notices,
		});
		// The Smart Buttons. A refusal reaches the page as words, because a
		// button that quietly does nothing is the one outcome nobody can act on.
		answerCalls(ipc, AGENT_ACTION_CALLS, {
			onAgentActions: () => this.agentActions.wire(),
			runAgentAction: async (agentId, actionId) => {
				await this.agentActions.run(
					agentId,
					actionId,
					shellWindow().modals.act(),
				);
				return this.projection.done();
			},
			answerAgentFailure: (agentId, remedy) =>
				this.failureAnswers.answer(agentId, remedy),
		});
		answerCalls(ipc, ROW_CALLS, {
			// The one path — see `closeWorkspaceOrWorktree`. It answers nothing
			// because what happens next may be a question on the modal layer, and
			// the projection is what says how it ended.
			closeWorkspace: (workspaceId) =>
				this.closeQuestions.closeWorkspaceOrWorktree(workspaceId),
			openCliInTerminal: async (agentId) => {
				await this.failureAnswers.openCliInTerminal(agentId);
			},
			attachContainer: async (workspaceId) => {
				await this.containers.chooseWorkspaceContainer(workspaceId);
			},
		});
		answerPickerCalls(ipc, {
			projection: this.projection,
			services: this.services,
			closeQuestions: this.closeQuestions,
			trustSheet: this.trustSheet,
			browserImport: this.browserImport,
			pickerLookups: this.pickerLookups,
			windowLook: this.windowLook,
			agentProfiles: this.agentProfiles,
			pastSessions: this.pastSessions,
			workspaceFiles: new WorkspaceFiles({
				model: () => this.coordinator.model,
				tell: (event) => {
					this.pushes.tell(PICKER_CALLS.onWorkspaceFiles, event);
				},
			}),
			worktreeResume: this.worktreeResume,
		});
		answerTerminalLinks(ipc, this.cliOpens, () => this.repositoryStatus.last);
		answerLinkCalls(ipc, {
			links: this.devhubLinks,
			files: this.linkedFiles,
			openLink: (url, target, where) =>
				this.pagesShown.openLink(url, target, where),
			openFileInBrowser: (path, where, target) =>
				this.pagesShown.openFileInBrowser(path, where, target),
			openOrchestratorFile: (path, range) =>
				this.orchestratorHome.openFile(path, range),
			orchestrator: () => this.services.orchestrator,
			launchEnvironment: childEnvironment,
		});

		this.pageNotices.answer(ipc);
		answerNoticeCalls(ipc, this.notices.board, () => this.noticeSettings());
		this.commandLine.answer(ipc);
	}

	//#endregion
}

let current: AppController | undefined;

export async function createAppController(
	userDataPath: string,
	/** The settings DevHub runs on, loaded before the window (`bootstrapShell`). */
	settings: RunningSettings,
	roads: HostRoads,
	owner: DevhubOwner,
): Promise<AppController> {
	if (current) {
		throw new Error("the App Shell controller already exists");
	}
	setRuntimeVersion(electron.app.getVersion());
	tellRuntimeProfile(userDataPath, () => current?.secrets.ssh);
	const start = await startingState(
		userDataPath,
		settings.config,
		owner.before,
	);

	const commandLineHistory = new CommandLineHistory(userDataPath);
	const created = new AppController(
		userDataPath,
		settings,
		start,
		commandLineHistory,
		roads,
		owner,
	);
	current = created;
	// A host's `devhub` that runs on from the last run waits for the start as
	// this machine's does, rather than finding nobody there. A socket that
	// cannot be made is said where the host's command is installed.
	for (const { machine } of start.model.workspaces)
		if (!isThisMachine(machine))
			void roads.socketOf(machine).catch(() => undefined);
	current.notices.fileSaid(commandLineHistory.refused);
	current.notices.fileSaid(current.saidNotices.refused);
	// The one notice about a settings file this run could not use, or not all
	// of. Nothing else says it: everything runs on the defaults in the meantime.
	if (settings.launchRefusal !== undefined) {
		current.notices.report(
			noticeOf(settings.launchRefusal, { key: SETTINGS_REFUSED }),
		);
	}
	const leftOut = settings.leftOut();
	if (leftOut.length > 0)
		current.notices.report(settingsLeftOut(SETTINGS_REFUSED, leftOut));
	else if (settings.launchRefusal === undefined)
		current.notices.resolve(SETTINGS_REFUSED);
	const unread = settings.unreadFiles();
	for (const path of retiredConfigPaths(dirname(settings.file))) {
		const note = settingsFileUnread(path);
		if (unread.includes(path)) current.notices.report(note);
		else current.notices.resolve(note.key);
	}
	sayStartingState(start, current.notices, current.secrets);
	void current.secrets.sweepSnapshots();
	return current;
}

export function appController(): AppController {
	if (!current) {
		throw new Error("the App Shell controller has not been created yet");
	}
	return current;
}
