/**
 * The App Shell, in the main process: where everything it holds meets and is
 * wired together.
 *
 * **The model never performs an effect.** It emits one, tagged with a token;
 * this file hands it to the part that carries it out (`carryOut`), and the
 * result goes back (`model/coordinator.ts`).
 */

import {
	type ExtensionGround,
	wireExtensionHosts,
} from "./extensionHostWiring.js";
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
import {
	type AgentId,
	mintId,
	type PtyId,
	type WorkspaceId,
} from "../../model/ids.js";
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
import { isClosing } from "../../model/close.js";
import { SheetActs } from "./sheetActs.js";
import { OpenedFolders } from "./openedFolder.js";
import { Operations } from "./operations.js";
import { BY_PERSON, WorkspaceOpenings } from "./workspaceOpenings.js";
import {
	askFolderTrust,
	wireWorkspaceSettings,
} from "./workspaceSettingsWiring.js";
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
import { SideConversations } from "./sideConversations.js";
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
 * What the repository watcher says of its last look: each look replaces or
 * retracts it.
 */
const REPOSITORY_STATUS_CONDITION = "repository_status";
const ORCHESTRATOR_SAVING_CONDITION = "orchestrator_saving";
/** `settings.toml` refused, or entries of it left out: one notice while either holds. */
const SETTINGS_REFUSED = "settings_refused";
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

const stateFolderOf = ({ store }: Pick<StartingState, "store">): string =>
	dirname(store.path);

export class AppController {
	private readonly coordinator: AppCoordinator;

	private readonly projection: Projection;
	private readonly operations: Operations;
	private readonly askedAgents: AskedAgents;

	private readonly agentEffects: AgentEffects;
	private readonly questions = new Questions({
		window: () => shellWindow().modals,
	});

	private get config(): Config {
		return this.settings.config;
	}

	private readonly gitCommand: GitCommandOn = (runtime) =>
		resolveGit(this.config, runtime, (on) => this.gitTrusts.on(on));

	private readonly saved: SavedState;
	private get state(): Readonly<BesidesModel> {
		return this.saved.current;
	}
	private readonly pickerLookups = new PickerLookups();

	private readonly services = new LateServices();

	readonly socket = new TerminalSocket({
		config: () => this.config,
		saved: () => this.saved,
		freshState: this.start.metadata.origin === "fresh",
		model: () => this.coordinator.model,
		services: this.services,
	});

	private readonly kept: KeptRecords;
	private readonly folderTrust: FolderTrust;
	private readonly gitTrusts: GitTrusts;
	private readonly trustSheet = wireTrustSheet(this.questions, this.services);
	private readonly sessionMeta: SessionMetaKeeper;
	private sessionsSwept = false;
	private stopHearingReconnections: (() => void) | undefined;
	private stopHearingSilences: (() => void) | undefined;
	readonly pushes = new Pushes();
	readonly saidNotices = new SaidNotices(this.userDataPath);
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

	private readonly machineHomes = new MachineHomes({
		machines: () => workspaceMachines(this.coordinator.model),
		learned: () => {
			this.projection.publish();
		},
	});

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
		showBrowserTab: (workspaceId, id) =>
			this.pagesShown.pageInPane(
				workspaceId,
				{ id, content: { kind: "browser" } },
				true,
			),
		browsers: () => this.browsers,
		editors: () => this.editors,
		ptyHost: () => this.services.ptyHost,
	});

	private readonly keymap = new RunningKeymap(this.settings);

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

	private readonly extensionWorkspaces = new ExtensionWorkspaces({
		model: () => this.coordinator.model,
		labels: () => this.projection.labels(),
		memberWords: () => this.services.orchestrator.memberWords,
		pagesShown: this.pagesShown,
	});

	private readonly groupPages = new GroupChatPages({
		model: () => this.coordinator.model,
		services: this.services,
		dispatch: (intent) => this.operations.dispatch(intent),
	});

	private readonly grouping = new Grouping({
		model: () => this.coordinator.model,
		groups: () => this.services.groups,
		show: (workspaceId) =>
			this.pagesShown.showWorkspacePageForNow(workspaceId, "group"),
		questions: this.questions,
		notices: this.notices,
	});

	private readonly closeQuestions = new CloseQuestions({
		model: () => this.coordinator.model,
		repositories: () => this.repositoryStatus,
		homeOf: this.machineHomes.homeOf,
		dispatch: (intent) => this.operations.dispatch(intent),
		profiles: () => this.agentProfiles,
		outcomeOf: (settled) => this.projection.outcomeOf(settled),
	});

	private readonly arrivals = new Arrivals({
		model: () => this.coordinator.model,
		machines: () => this.machineReach,
		repositories: () => this.repositoryStatus,
	});

	private readonly handOver = new HandOver({
		model: () => this.coordinator.model,
		services: this.services,
		repositories: () => this.repositoryStatus,
		dispatch: (intent) => this.operations.dispatch(intent),
		agentCalled: (agentId) => this.agentCalled(agentId),
		notices: this.notices,
	});

	private readonly pageIntents = new PageIntents({
		keyboard: this.keyboard,
		operations: () => this.operations,
		projection: () => this.projection,
		handOver: this.handOver,
		arrivals: this.arrivals,
		held: (sessionId, focus) => this.askedAgents.held(sessionId, focus),
	});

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

	private readonly tellWorkspaces = tellWorkspaces({
		model: () => this.coordinator.model,
		repositoryStatus: () => this.repositoryStatus,
	});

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
	private lastBoard: OrchestratorBoardWire | undefined;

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

	private readonly finishedWork = new FinishedWork({
		model: () => this.coordinator.model,
		repositories: () => this.repositoryStatus.last,
		orchestrator: () => this.services.orchestrator,
		requireOrchestrator: () => this.services.orchestrator,
		tasks: () => this.services.tasks,
		unsaved: (workspaceId) => this.editors.unsaved(workspaceId),
		openedBy: (ptyId) => {
			const page = this.coordinator.model.terminalPage(ptyId);
			return page && this.panes.service().rights.openedBy(page.id);
		},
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

	private readonly recentlyClosed = new RecentlyClosed({
		model: () => this.coordinator.model,
		saved: () => this.saved,
		// An entry taken off the list is no change of the projection.
		listChanged: refreshMenu,
		notices: this.notices,
		homeOf: this.machineHomes.homeOf,
		leaving: (agentId) => this.openSessions.leaving(agentId),
		closing: (agent, sessionId) => {
			this.sessionMeta.closed(agent, sessionId);
			if (sessionId !== undefined)
				this.coordinator.model.setAgentSession(agent.id, sessionId);
			this.endedTaskAgents.closed(agent.id);
			if (sessionId !== undefined)
				this.kept.drafts.closing(agent.id, {
					cli: agent.profile.kind,
					session: sessionId,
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

	private readonly sessionListing = sessionListing({
		saved: () => this.saved,
		sessionMeta: () => this.sessionMeta,
		gitCommand: this.gitCommand,
	});

	private readonly openSessions = new OpenSessions({
		model: () => this.coordinator.model,
		services: this.services,
	});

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
				by: to === "nowhere" ? {} : BY_PERSON,
			});
			if (to !== "nowhere") this.openings.sayEnd(asked);
			return this.openings.launchPlace(await asked.opened);
		},
		askForAgent: (...asked) => this.askedAgents.ask(...asked),
		held: (...asked) => this.askedAgents.held(...asked),
		outcomeOf: (settled) => this.projection.outcomeOf(settled),
	});

	private readonly agentProfiles = new AgentProfiles({
		config: () => this.config,
		model: () => this.coordinator.model,
		session: (agentId) => this.services.agents.conversations.session(agentId),
		sessionRunsOver: (session) => this.sessionMeta.index.of(session),
		left: (profileId, kind) =>
			this.profileUsability.profileLeft(profileId, kind),
		searchPath: () => childEnvironment()["PATH"] ?? "",
		missing: agentProgramMissing,
		signInOf,
	});

	private readonly pastSessions = new PastSessions({
		model: () => this.coordinator.model,
		profiles: this.agentProfiles,
		listing: this.sessionListing,
	});

	private readonly pollCadence = new PollCadence();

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

	private readonly ownSessions = new OwnSessions({
		model: () => this.coordinator.model,
		closeAgent: (agentId) => this.acts.closeAgent(agentId),
		notices: this.notices,
		forget: (agentId) => {
			this.orchestratorForks.forget(agentId);
		},
	});

	private readonly agentMoves = new AgentMoves();

	private readonly childAgents = new ChildAgents({
		model: () => this.coordinator.model,
		agents: () => this.services.agents,
		askForAgent: (start) => this.askedAgents.ask(start),
		dispatch: (intent) => this.operations.dispatch(intent),
		moves: this.agentMoves,
		ownSessions: this.ownSessions,
	});

	private readonly sides = new SideConversations({
		model: () => this.coordinator.model,
		agents: () => this.services.agents,
		askForAgent: (start) => this.askedAgents.ask(start),
		dispatch: (intent) => this.operations.dispatch(intent),
		moves: this.agentMoves,
		ownSessions: this.ownSessions,
		runsOver: (agent) => this.sessionMeta.runsOver(agent),
	});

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

	private readonly orchestratorForks = new OrchestratorForks({
		model: () => this.coordinator.model,
		config: () => this.config,
		agents: () => this.services.agents,
		askForAgent: (start, context, asked) =>
			this.askedAgents.ask(start, context, asked),
		dispatch: (intent) => this.operations.dispatch(intent),
		configuredProfile: (profileId) => this.agentProfiles.configured(profileId),
		profileUsability: this.profileUsability,
		runsOver: (agent) => this.sessionMeta.runsOver(agent),
		hold: (agentId) => {
			this.ownSessions.hold(agentId);
		},
		close: (agentId) => {
			this.ownSessions.close(agentId);
		},
	});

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

	private readonly orchestratorHome = new OrchestratorHome({
		services: this.services,
		model: () => this.coordinator.model,
		config: () => this.config,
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

	private readonly escalationFolders = new EscalationFolders({
		model: () => this.coordinator.model,
		userDataPath: this.userDataPath,
		orchestratorFolder: () => this.orchestratorHome.folder(),
	});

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

	private readonly openedFolders = new OpenedFolders({
		gitCommand: this.gitCommand,
		says: (operation, step) => {
			const workspaceId = this.coordinator.rowOf(operation);
			if (workspaceId !== undefined)
				this.operations.dispatchOwn({
					kind: "workspace_opening_step",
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

	private readonly devhubCommands = new DevhubCommands({
		notices: this.notices,
		userDataPath: this.userDataPath,
		roads: this.roads,
		holder: { owner: this.owner.id, machine: hostname() },
	});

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

	private readonly browserImport = new BrowserImport({
		config: () => this.config,
		questions: this.questions,
		notices: this.notices,
		secrets: this.secrets,
		keptCookies: () => this.browsers.keptCookies(),
	});

	readonly taskManager = new TaskManagerFeed({
		projection: () => this.projection,
		services: this.services,
		closeQuestions: this.closeQuestions,
		keyboard: this.keyboard,
		bringToFront: () => {
			this.bringToFront();
		},
	});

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

	private readonly appCommands = new AppCommands({
		extensionsAwaiting: () => this.extensions.awaiting,
		notices: this.notices,
		userDataPath: this.userDataPath,
	});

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

	readonly devhubLinks = new DevhubLinks({
		model: () => this.coordinator.model,
		snapshot: () => this.projection.snapshot(),
		orchestrator: () => this.services.orchestrator,
		tasks: () => this.services.tasks,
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
		agentNow: (name) => this.devhubLinks.agentNow(name),
		bringToFront: () => {
			this.bringToFront();
		},
	});

	private readonly attention = new WindowAttention(platformDock());
	private readonly keepAwake = new KeepAwake(platformPowerBlocker());
	private readonly terminalAccess = new GrantStore<TerminalGrant, PtyId>({
		defaults: () => this.config.terminal.agent_access,
		changed: () => {
			this.projection.publish();
		},
	});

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
		endPageWaits: (workspaceId, layout) => {
			this.cliOpens.endPageWaits(workspaceId, layout);
		},
		pushes: this.pushes,
	});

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

	private readonly paneTerminals = new PaneTerminals({
		model: () => this.coordinator.model,
		layout: () => this.panes.layout(),
		places: () => this.panes.places(),
		names: () => this.panes.names,
		access: this.terminalAccess,
		notices: this.notices,
	});

	private readonly rounds = new MachineRounds({
		model: () => this.coordinator.model,
		pace: this.pollCadence,
		idleSeconds: () => this.config.general.terminal_idle_seconds,
		dispatch: (intent) => this.operations.dispatch(intent),
		apply: (intent) => {
			this.operations.apply(intent);
		},
	});

	private readonly gitHubItems = new GitHubItemKeeper();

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
		orchestratorRoot: () => this.orchestratorHome.root(),
	});

	private readonly endedTaskAgents = new EndedTaskAgents({
		services: this.services,
		notices: this.notices,
		feed: this.orchestratorFeed,
		folders: this.resumeFolders,
		profiles: this.agentProfiles,
		sessionKept: (folder, profileId, sessionId) =>
			this.pastSessions.kept(folder, profileId, sessionId),
		resumeTaskAgent: (agentId) => this.cliTell.resumeTaskAgent(agentId),
		arrive: (intent) => {
			this.keyboard.arrive(intent);
		},
	});
	private stopWatchingConfig: (() => void) | undefined;
	private readonly workspaceSettingsStore: WorkspaceSettings;

	constructor(
		private readonly userDataPath: string,
		private readonly settings: RunningSettings,
		private readonly start: StartingState,
		private readonly commandLineHistory: CommandLineHistory,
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
				// From this save on, a closed task record is judged (`holderOf`).
				this.sessionsSwept = true;
				this.orchestratorFeed.adoptTaskAgents(this.services.tasks);
				this.endedTaskAgents.refresh();
				this.endedTaskAgents.observe();
				if (this.devhubLinks.followAgents()) this.projection.publish();
			},
		});
		onGitHubCallEnded(() => {
			this.orchestratorFeed.githubStatus.publishSoon();
		});
		// The appearance and the colour theme this run starts on were applied
		// from these same settings before the window was made
		// (`bootstrapShell`).
		this.scratch = new ScratchFollower(this.config.scratch.daily, {
			home: homedir(),
			adopt: (day) => this.adoptScratchDay(day),
		});
		this.coordinator = new AppCoordinator(
			model,
			(snapshot) =>
				drawnWorkspaceOrder(
					snapshot,
					this.repositoryStatus.repositoryOf,
					this.directOf,
				),
			{
				workspaceId: () => mintId(),
				agentId: () => mintId(),
				confirmationId: () => mintId(),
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
			terminalGrants: (ptyId) => this.terminalAccess.held(ptyId),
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
		const waitsForTrust = (agentId: AgentId) =>
			trustAwaited(this.questions, agentId) !== undefined;
		this.operations = new Operations({
			coordinator: this.coordinator,
			notices: this.notices,
			secrets: this.secrets,
			waitsForTrust,
			moved: () => {
				this.projection.moved();
			},
			perform: (effect) => this.perform(effect),
		});
		this.askedAgents = new AskedAgents({
			coordinator: this.coordinator,
			dispatch: (intent, began) => this.operations.dispatch(intent, began),
			holder: (sessionId) => this.openSessions.holder(sessionId),
			tryAgain: (agentId) => this.failureAnswers.again(agentId),
			waitsForTrust,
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
		model.setOrchestratorViewExists(
			(view) =>
				view.kind !== "task" || this.services.tasks.task(view.id) !== undefined,
		);
		// Nothing the person did failed: the keys were typed where the focus was, in
		// order. So it is said in main's log, not to them.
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
		setLinkOpener((url) => this.pagesShown.linkLetGo(url));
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
				agentPictures: this.kept.agentPictures,
				questions: this.questions,
			}),
		});
		this.socket.adoptConfigured();
		this.makeServices();
		this.registerIpc();
		this.watchConfig();
	}

	//#region lifecycle

	previousExit(): PreviousExit {
		return this.start.previousExit;
	}

	/** Make what `LateServices` holds, each whole and with nothing started. */
	private makeServices(): void {
		onContainerStarted((started) => {
			this.containers.rememberContainerStarted(started);
		});
		const ptyHost = new PtyHostClient({
			launch: electronPtyHostLauncher,
			drawn: terminalShown,
		});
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
			// Only to tag the directory DevHub owns on every *other* machine
			// (`remoteCliBinDirectory`).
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
		// Before any tmux server is brought up: a server is started with it.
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
		installSecretResolver(this.secrets.resolver);
		installSessionFolders(billing.claudeAccounts);
		const agents = wireAgents({
			claudeAccount: (agent) => billing.claudeAccount(agent),
			claudeLaunchEnv: (agent, sessionId) =>
				billing.claudeLaunchEnv(agent, sessionId),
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
			sshEnvironment: (at) =>
				isThisMachine(at.machine)
					? this.secrets.ssh.agentEnvironment(at.agentId)
					: undefined,
			recordedSession: (agentId) => this.openSessions.recorded(agentId),
			earlierRuns: (agentId, sessionId) =>
				this.services.tasks.earlierRuns(agentId, sessionId),
			setProfile: (agentId, profile) => {
				this.operations.apply({
					kind: "set_agent_profile",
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
					kind: "agents_observed",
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
				sides: this.sides,
				drafts: this.kept.drafts,
				notices: this.notices,
				sessionMeta: this.sessionMeta,
				closeQuestions: this.closeQuestions,
				agentProfiles: this.agentProfiles,
				worktreeResume: this.worktreeResume,
				held: (sessionId, focus) => this.askedAgents.held(sessionId, focus),
				holder: (sessionId) => this.openSessions.holder(sessionId),
				linkedFiles: this.linkedFiles,
				billing,
				directTalk: orchestrator.directTalk,
			}),
		);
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
					billing.reported({ agentId, profileId: agent.profile.id }, windows)
				);
			},
		);
		engine.onUsage((agentId, usage) =>
			usageLimits(agentId, 0, { kind: "usage", usage }),
		);
		engine.onUsed((agentId, requests) =>
			this.tokenReports.heard(agentId, requests),
		);
		engine.onSession((agentId, sessionId) => {
			const agent = this.coordinator.model.agent(agentId);
			if (agent !== undefined) this.sessionMeta.sessionNamed(agent, sessionId);
		});
		const sweeper = wireSweeper({
			userDataPath: this.userDataPath,
			terminals: terminalRuntimes,
			model: () => this.coordinator.model,
			accounted,
			saved: this.saved,
			notices: this.notices,
			doubted,
		});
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

	adoptEnvironment(login: LoginEnvironment): void {
		establishChildEnvironment(login);
		sayLoginEnvironment(this.notices, login);
	}

	startTerminals(): void {
		// Started now, while the pages load: every launch with a Workspace
		// open attaches a terminal through it first thing.
		this.services.ptyHost.warm();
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
		this.sides.goOn();
		this.ownSessions.start();
		await this.saved.write();
	}

	watchMachines(): void {
		this.stopHearingReconnections = onRuntimeConnected((machine) => {
			this.services.sweeper.machineCameBack(machine);
			this.extensionHosts.reconnectDropped();
			this.failureAnswers.followAgainOn(machine);
			this.rounds.wake(machine);
		});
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
	 * It only closes what nothing accounts for, so a terminal attaching meanwhile
	 * (to its Workspace's session) is never what it closes.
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

	private sayLeftUnsent(): void {
		sayLeftUnsent({
			drafts: this.kept.drafts,
			tasks: () => this.lastBoard?.tasks,
			numberOf: (id) =>
				this.services.orchestrator.closed({ kind: "task", id })?.number,
			keepPictures: (task, pictures) =>
				keepUnsent(ownDirectory(this.userDataPath), task, pictures),
			say: (said, key) => {
				this.notices.report(noticeOf(said, { key, kind: "left-unsent" }));
				this.phoneFailures.tell(said);
			},
		});
	}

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

	private readonly scratch: ScratchFollower;

	private async adoptScratchDay(today: ScratchDay): Promise<void> {
		await this.operations.dispatch({
			kind: "adopt_scratch_day",
			workspaceId: today.workspace.id,
			location: today.workspace.location,
		});
		if (today.failure !== undefined) {
			await this.operations.dispatch({
				kind: "workspace_root_unreadable",
				workspaceId: this.coordinator.model.scratchWorkspaceId,
				reason: "root_inaccessible",
			});
			this.notices.report(noticeAbout("workspace_unavailable", today.failure));
		}
	}

	private watchForWake(): void {
		const wake = (): void => {
			for (const runtime of liveRuntimes()) runtime.resumed();
			this.extensionHosts.reconnectDropped();
			this.rounds.wake();
			this.services.orchestrator.modes.wake();
			// Not caught here: a failure goes to the main process's root like any
			// other.
			void this.scratch.resumed();
		};
		electron.powerMonitor.on("resume", wake);
		const stopPresence = followPresence(this.pollCadence);
		this.stopWatchingWake = (): void => {
			electron.powerMonitor.off("resume", wake);
			stopPresence();
		};
	}

	private stopWatchingWake: (() => void) | undefined;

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
	 * The keys the settings bind now, in effect: to main's own keys, and to the
	 * Editors, whose file layer of settings is the same file's.
	 */
	private applyChordLayout(): void {
		this.keymap.apply();
		this.editors.publishKeybindings();
		this.editors.publishSettings();
	}

	//#endregion

	//#region the window's focus

	windowFocusChanged(focused: boolean): void {
		if (focused) {
			this.repositoryStatus.focused();
			this.arrivedAtFiles();
		}
		// Not awaited: nothing about a focus change has an effect to wait for, and a
		// window event has nowhere to put a rejected promise.
		this.operations.apply({ kind: "window_focus_changed", focused });
	}

	private arrivedAtFiles(): void {
		const selected = this.coordinator.model.selectedWorkspaceId();
		if (selected !== undefined) this.editors.arrived(selected);
	}

	//#endregion

	//#region DevHub ready, and shutting down

	openWindow(): void {
		// The enabled extensions, read once everything that shows them is there.
		this.extensions.changed();
		this.coordinator.markReady();
		this.projection.publish();
		shellWindow().answers();
	}

	filesHere(editor: unknown): boolean {
		const workspace = this.coordinator.model.workspace(
			shellWindow().regions.get(editor, "editor").workspaceId,
		);
		return rootHere(workspace) !== undefined;
	}

	startExtensionHosts(): void {
		this.extensionHosts.start();
	}

	/** `docs/process-model.md`, "Quitting". */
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
					name: "エディタのページの変更の書き込み",
					run: async () => {
						await this.editors.flushPages();
						this.editors.flush();
					},
				},
				{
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
					name: "ターミナルの切り離し",
					run: () => {
						this.services.terminals.service.dispose();
						this.services.ptyHost.dispose();
					},
				},
				{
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
					// After what runs on them, and not among the first steps: until here an
					// effect under way there, or a file being saved, may still end.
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

	private stopProducers(): void {
		onGitHubCallEnded(undefined);
		this.stopWatchingConfig?.();
		this.stopHearingReconnections?.();
		this.stopHearingSilences?.();
		this.services.sweeper.stop();
		this.machineReach.stop();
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

	readApiKeyAgain(): Promise<void> {
		return this.services.billing.readKeyAgain();
	}

	private readonly directOf = (agentId: AgentId): boolean =>
		this.services.orchestrator.directTalk.isDirectTalk(agentId) === true;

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

	private noticeSettings(): NoticeSettingsWire {
		return { hideAfterSeconds: this.config.general.notice_seconds };
	}

	/**
	 * What has to be true again whenever the projection changes.
	 *
	 * Each is idempotent, and each is here rather than at each place a snapshot is
	 * sent, so none can be forgotten at one of them.
	 */
	private projectionChanged(snapshot: AppSnapshotWire): void {
		refreshMenu();
		this.arrivals.follow();
		this.orchestratorFeed.syncSoon();
		this.groupPages.syncSoon();
		this.finishedWork.sweepWorkspacesSoon();
		this.attention.observe(owedLook(this.coordinator.model, this.directOf));
		this.keepAwake.observe(this.coordinator.model.keepAwake);
		this.systemNotifications.agentNotifier.observe();
		this.notices.standing(
			"agent-injections",
			injectionFailures(this.coordinator.model),
		);
		this.paneTerminals.forgetEnded();
		const { model } = this.coordinator;
		const there = (id: WorkspaceId) => model.workspace(id) !== undefined;
		this.questions.workspacesAre(there);
		shellWindow().modals.subjectsAre({
			agent: (id) => model.agents.some((agent) => agent.id === id),
			workspace: there,
		});
		this.pages.publishLayoutState(snapshot);
		this.windowTitle.refresh();
		this.repositoryStatus.observe();
		this.rounds.follow();
		this.machineReach.releaseIdle();
		this.kept.follow();
		this.tellWrittenSoon();
		this.services.billing.agentsChanged();
		this.agentActions.runDue();
	}

	/**
	 * Once this turn of the loop is over, as a draft may be on its way from one
	 * place to another when it says it changed (`Drafts.reopened`).
	 */
	private readonly tellWrittenSoon = onceSoon(() => {
		const agentIds = this.kept.drafts.agentsWritten();
		if (
			this.coordinator.model.agents.some(
				(agent) => agent.written !== agentIds.has(agent.id),
			)
		)
			this.operations.dispatchOwn({ kind: "agents_written", agentIds });
	});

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

	private readonly browsers: BrowserHost;
	private readonly editors: EditorHost;
	private readonly keys: ChordHost;
	private readonly extensionHosts: ExtensionHosts;
	private readonly extensionServices: ExtensionServices;

	private readonly repositoryStatus = new RepositoryStatusWatcher({
		pace: this.pollCadence,
		items: this.gitHubItems,
		gitCommand: this.gitCommand,
		environment: childEnvironment,
		workspaces: () => this.coordinator.model.workspaces,
		runtimeOf: (workspace) => runtimeFor(workspace.location),
		order: () =>
			drawnWorkspaces(
				this.coordinator.snapshot(),
				this.repositoryStatus.repositoryOf,
			).map((workspace) => workspace.id),
		reordered: () => {
			changed(PROJECTION_CALLS.onSnapshot);
		},
		selected: () => this.coordinator.model.selectedWorkspaceId(),
		publish: (_status, troubles) => {
			changed(REPOSITORY_STATUS_CALLS.onRepositoryStatus);
			// The title names the Workspace's Issue, which this status has.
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
			this.agentActions.runDue();
			// A pull request moved: the invariant's facts may have.
			this.services.orchestrator.observe();
		},
	});

	private agentCalled(agentId: AgentId): string {
		return this.coordinator.model.agentCalled(agentId);
	}

	//#endregion

	//#region effects

	/** An effect of the model's, at once, or at the end of the start for one that may start a program. */
	private perform(effect: Effect): Promise<void> {
		const { promise, resolve } = Promise.withResolvers<void>();
		return startGate.hold({ kind: "effect", effect: effect.kind }, () => {
			resolve(this.carryOut(effect));
		})
			? promise
			: this.carryOut(effect);
	}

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
			troubleRaised: (report) => {
				const task =
					report.taskId === undefined ? undefined : store.task(report.taskId);
				this.systemNotifications.tellPerson(
					{
						title: `${raisedMark({ kind: "trouble", number: report.number })}${report.blocking ? "（タスクを止めている）" : ""}`,
						body: report.title,
					},
					() => {
						this.devhubLinks
							.openDevhubUrl(
								formatDevhubLink(
									task === undefined
										? { kind: "orchestrator" }
										: { kind: "task", number: task.number },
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
			declineCredentialQuestion: (asked) =>
				this.secrets.credentials.refuse(asked),
			declineBrowserAsk: (agentId, since, words) =>
				this.browsers.agents.declineAsk(agentId, since, words),
			declining: (agentId, requestId) => {
				this.coordinator.model.declineAgentQuestion(agentId, requestId);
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
			keepPictures: (subject, prefix, pictures) => {
				return keepPictures(
					pictureFolder(ownDirectory(this.userDataPath), subject),
					prefix,
					pictures,
				);
			},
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
			runStart: async (_task, start) => {
				return (await this.cliTell.runStart(start)).message;
			},
			resumeMember: (resume) => this.cliTell.resumeMember(resume),
			...taskCommands({
				services: this.services,
				gitCommand: this.gitCommand,
			}),
			// The version alone is the same from build to build.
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
		startPerfProbe((line) => console.log(line));
		this.orchestratorFeed.sync();
		this.orchestratorFeed.adoptTaskAgents(tasks);
		this.endedTaskAgents.refresh();
		this.orchestratorFeed.releaseTerminalAgents(tasks);
	}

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

	private readonly tellMemory = new TellMemory();

	readonly cliTell: CliTell;

	private bringToFront(): void {
		shellWindow().raise();
	}

	//#endregion

	//#region config

	/**
	 * What DevHub does when they change, and what it says when an edit to the
	 * file is refused, which changes nothing it runs on.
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
	 * The one way in, whether they came from the Settings window or from an edit
	 * to the file.
	 */
	private settingsAccepted(config: Config): void {
		// First: a grant the settings no longer give is gone from every Agent,
		// with what it held by it. A terminal's are read at each act, and again
		// after the person's answer (`PaneRights`): it holds nothing by one.
		this.browsers.agents.settingsChanged(openAgentIds(this.coordinator.model));
		// Not caught here: a failure goes to the main process's root.
		void this.scratch.settingsAccepted(config.scratch.daily);
		this.services.orchestrator.timers.sync();
		this.services.terminals.runtimes.settingsChanged();
		this.services.orchestrator.modes.settingsChanged();
		this.orchestratorFeed.followGitHub();
		this.applyChordLayout();
		// The key hints read the bindings with the snapshot.
		changed(PROJECTION_CALLS.onSnapshot);
		// Before the pages are told: it changes what the OS appearance is for the
		// whole process, and every page and the shell's own chrome follow from that.
		appearanceMode().apply(config.appearance.mode);
		// A change recolours the window, the pages and the panes (`bootstrapShell`
		// listens).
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
		startMainPerf();
		const ipc = pageIpc();
		reportMessageFailures((failure) => {
			this.notices.report(noticeOf(failure.wire));
		});
		this.browsers.install(ipc);
		this.editors.install(ipc, shellDocument);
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
