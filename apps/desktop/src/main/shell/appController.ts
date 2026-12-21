/**
 * The App Shell, in the main process.
 *
 * Everything DevHub is outside VS Code meets here: the model that owns
 * Workspaces and Agents, the config file, the state file, the workbench views,
 * and the page that draws all of it. The shape is the Tauri app's, with the
 * transport swapped — and one rule from that design is what keeps this file
 * from becoming a pile of async callbacks:
 *
 * **The model never performs an effect.** It emits one, tagged with a token,
 * and this file performs it and hands the result back. So every path into the
 * model is `dispatch` or `accept`, every path out is an effect, and a stale
 * answer to a superseded operation is rejected rather than applied to whatever
 * happens to be current.
 */

import { LANDING_BOUND_MS } from "./heldKeys.js";
import { placeDroppedFiles } from "./droppedFiles.js";
import { HOST_NOT_REPLACED_ADVICE } from "../../model/agentFailureWords.js";
import { MODES } from "../../model/orchestratorModes.js";
import { troubleMark } from "../../model/troubles.js";
import type { ImportChoice, ImportKind } from "../../model/cookieSites.js";
import { settingsPath } from "../../model/menuPath.js";
import { type CommandRun, lastErrorLine } from "../../model/gateConditions.js";
import {
	historyPath,
	readHistory,
	writeHistory,
} from "./commandLineHistoryFile.js";
import { editorSetting } from "../../model/editorSettings.js";
import { checkValue } from "../../model/schema.js";
import {
	LANGUAGE_ID,
	languagePath,
	type FileValues,
	type SettingDeclaration,
} from "../../model/settingLayers.js";
import type {
	BrowserTabRef,
	CommandLineEntryWire,
	CommandLineNowWire,
	EditorSettingsWire,
} from "../../ipc/contract.js";
import { pushHistory } from "../../model/lineHistory.js";
import { GroupService } from "../group/groupService.js";
import { groupsOnDisk } from "../group/groupStore.js";
import { createDraftOwnerWatch } from "../orchestrator/draftOwner.js";
import { startPerfProbe } from "../orchestrator/perfProbe.js";
import {
	activityExcerpt,
	transcriptExcerpt,
} from "../../model/devhubEscalation.js";
import {
	formatContext,
	memberContext,
	type SessionContext,
} from "../orchestrator/sessionContext.js";
import { mainKeyTrace } from "../diagnostics/mainKeyTrace.js";
import { AgentCreations } from "./agentCreations.js";
import { formatKeyTrace, type KeyTraceEntry } from "../../model/keyTrace.js";
import { formatPerfReport, type PagePerf } from "../../model/perfRecord.js";
import { mainPerf, startMainPerf } from "../perfRecorder.js";
import { startupTrace } from "../diagnostics/startupTrace.js";
import {
	exitWithError,
	STARTUP_FAILED_TITLE,
	STATE_REFUSED_TITLE,
	StartupRefusal,
} from "../diagnostics/mainErrors.js";
import { afterFirstTerminal } from "./launchMilestones.js";
import { APP_ROOT } from "./appRoot.js";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, readdirSync, realpathSync, unlinkSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { basename, dirname, join, posix } from "node:path";
import { devhubProduct } from "../product.js";
import { activityCounters, COUNTER } from "../diagnostics/counters.js";
import { noteMainActivity } from "../diagnostics/eventLoopLag.js";
import { SaveCoalescer } from "./saveCoalescer.js";
import { PaneActivityTracker } from "../terminal/paneActivity.js";
import {
	FailureOnce,
	terminalActivityHost,
	terminalObservations,
} from "./terminalActivityLoop.js";
import {
	metricsReport,
	type TerminalLauncherStatus,
} from "../diagnostics/metrics.js";
import { NoticeJournal } from "../diagnostics/notices.js";
import { reconcileRounds } from "../diagnostics/rounds.js";
import { electron } from "../electron.js";
import { openOutside, setHandoffWitness } from "./systemHandoff.js";
import { privacyRefusals } from "./privacyRefusals.js";
import {
	PRIVACY_PANE_NAMES,
	PRIVACY_PANE_URLS,
	type PrivacyPane,
} from "../../model/macPrivacy.js";
import { pageIpc, pageIpcHandler, reportMessageFailures } from "../pageIpc.js";
import {
	CHANNELS,
	type AgentActionWire,
	type GroupAction,
	type ChordHelpRowWire,
	type NoticeSettingsWire,
	type AssignmentBranchWire,
	type LinkTarget,
	type TerminalLinkWire,
	type IssueAssignment,
	type IssueFolderRequest,
	type WorkspacePlaceWire,
	type BranchListWire,
	type PastSessionWire,
	type ResumeElsewhereWire,
	type ModalRequest,
	type QuickPickRequestWire,
	type RepositoryStatusWire,
	EMPTY_BOARD,
	type ContextMenuRequestWire,
	type ContentFocusWire,
	type KeyboardCheckWire,
	type UsageLimitsWire,
	type WorkspacePickerEvent,
	type ClosedLinkWire,
	type EndedConversationWire,
	type ItemKindWire,
} from "../../ipc/contract.js";
import { closedLine, closedLink } from "../../model/archive.js";
import {
	type AgentLaunchWire,
	type AgentProfiles,
	type AppAppearance,
	type AppErrorWire,
	type AppIntentWire,
	type AgentWire,
	type AppOutcomeWire,
	type AppSnapshotWire,
	type CloseDiagnosticWire,
	type ReplayWire,
	sidebarOrder,
	sidebarWorkspaces,
	APP_ERROR_NOTICE,
} from "../../ipc/appShell.js";
import { placeWorkspaceBelow } from "../../model/workspaceOrder.js";
import { AppCoordinator, type Effect } from "../../model/coordinator.js";
import {
	terminalRefusal,
	turnReadable,
	wordsAfterTold,
} from "../../model/turns.js";
import {
	CLOSE_BUDGET_MS,
	CloseTimeout,
	sessionsLeftRunning,
	sessionsLeftRunningDetail,
	withCloseDeadline,
} from "./cleanupDeadline.js";
import { canonicalise, type ResolvedPath } from "../cli/canonical.js";
import { checkLinkedFile, notThereDetail } from "./fileGone.js";
import {
	resolveInFolders,
	resolvePathCandidates,
} from "../agent/conversation/pathLinks.js";
import {
	embedSignature,
	readEmbedFile,
} from "../agent/conversation/embedFiles.js";
import type { FileSelection } from "../cli/fileSelection.js";
import { WaitSelectionReturns } from "../cli/waitReturn.js";
import type { ToolchainConnection } from "../cli/controlServer.js";
import type {
	ControlActivateRequest,
	ControlOpenRequest,
	ControlPosition,
	ControlRequest,
} from "../cli/protocol.js";
import { runToolchain, toolchainTargetFor } from "../cli/toolchainRun.js";
import { workspaceRootFor } from "../cli/resolve.js";
import {
	formatDevhubLink,
	isDevhubLink,
	linkToTarget,
	markdownDevhubLink,
	parseDevhubLink,
	parseExternalDevhubUrl,
	resolveDevhubLink,
	targetName,
	type DevhubLink,
	type DevhubLinkKind,
	type LinkPlaces,
} from "../../model/devhubLink.js";
import {
	linkPlaces,
	navigateLink,
	type LinkNavigationPorts,
} from "../../model/devhubLinkNavigation.js";
import { fileSelection } from "../agent/conversation/pathLinks.js";
import {
	askingAgent,
	routeAgentOpen,
	routeOpen,
	type OpenDestination,
	type OpenReason,
	type RoutableWorkspace,
} from "../cli/route.js";
import {
	AgentProfile,
	type AgentPresentation,
	agentPresentation,
	agentsInspection,
	unsavedEditors,
	agentProfileId,
	abbreviateHome,
	displayPath,
	locationKey,
	plaintextSecretsProblem,
	reservedProfileProblem,
	agentId as parseAgentId,
	workspaceId as parseWorkspaceId,
	workspaceLocation,
	sessionId,
	type Agent,
	type AgentId,
	type AgentProfileKind,
	type AgentReconciliation,
	type CloseStep,
	type CloseInspectionInputs,
	containerAttachment,
	sameContainerRef,
	type ContainerAttachment,
	type ContainerRef,
	type Workspace,
	type WorkspaceId,
	type WorkspaceLocation,
	ORCHESTRATOR_LAUNCH_ID,
	interruptsNothing,
} from "../../model/domain.js";
import { readSshHosts } from "./sshHosts.js";
import {
	operationId as parseOperationId,
	type OperationId,
	confirmationId as parseConfirmationId,
	intentId as parseIntentId,
	requestedAtPath,
	requestedLocation,
	whereRequested,
	type RequestedWorkspaceLocation,
	type AgentProfileResolution,
	type IntentOutcome,
	type OperationToken,
	type ProviderEvent,
	type IntentFocus,
	type UserIntent,
	type WorktreeDisposition,
} from "../../model/intents.js";
import { closingDeletesWorktree } from "../../model/worktrees.js";
import { orchestratorItems } from "../../ipc/orchestratorLanes.js";
import {
	containerRefName,
	type ContainerStarted,
	type DockerOnMachine,
} from "../runtime/container.js";
import {
	applyShutdownAction,
	devContainerConfigsIn,
	reopenInContainer,
} from "../runtime/devcontainer.js";
import { containerBuildLogPath } from "../runtime/buildLog.js";
import { PortFailure, portFailure } from "../terminal/ports.js";
import {
	choiceDetail,
	containerRunWindow,
	containerTerminalWindow,
	listAttachable,
	refFor,
	verifiedAttachment,
} from "./containers.js";
import { AutoCloser, type DoneWorkspace } from "../orchestrator/autoClose.js";
import { UnheldCloser, unheldWorkspaces } from "./unheldWorkspaces.js";
import {
	agentSubject,
	portRefusal,
	ProfileUnavailable,
	refusalWire,
	type OperationRefusal,
	type RefusedOperation,
} from "./agentFailure.js";
import {
	AppModel,
	type NavigationSelection,
	type RosterAgent,
} from "../../model/appModel.js";
import { activeProfile } from "../../model/profile.js";
import {
	customThemesOf,
	secretReferencesOf,
	themeSelectionOf,
	type Config,
} from "../../model/config.js";
import {
	defaultGrants,
	grantCommand,
	grantLabel,
	isAgentGrant,
	isBrowserGrant,
	PHONE_BROWSER_GRANTS,
} from "../../model/browserAccess.js";
import {
	TERMINAL_ACCESSES,
	type TerminalAccess,
} from "../../model/terminalModes.js";
import {
	applySnapshot,
	hydrateModel,
	startState,
	heldAgentIds,
	droppedHeldAgents,
	droppedHeldNotice,
	JsonStateStore,
	markCleanShutdown,
	StateError,
	type PersistedAppState,
	type SnapshotKeyReport,
	type StateLoad,
} from "../../model/persistence.js";
import {
	agentProfilesWire,
	appearanceWire,
	errorWire,
	errorWireAt,
	intentFromWire,
	outcomeWire,
	replayWire,
	setRuntimeVersion,
	snapshotWire,
	drawnWorkspaceOrder,
	NamedFailure,
	namedFailure,
	namedFailureAt,
	fileNotFound,
	withDetail,
	withSummary,
	failureText,
} from "../../model/wire.js";
import { settingsConditionText } from "../../model/settingsProblems.js";
import {
	shellWindow,
	shellWindowIfCreated,
	shellDocument,
	toDocument,
	type ContentFocus,
} from "./shellWindow.js";
import { pagesClosed, runtimesLetGo, type ShutdownStep } from "./lifecycle.js";
import {
	DISCARD_KEEPS,
	pageRegionOfKey,
	type KeyboardHalf,
	type SurfaceArrangement,
	type TreeEntry,
} from "../../model/windowLayout.js";
import type {
	BrokerExtension,
	ExtensionInfoWire,
} from "../../ipc/extensionBroker.js";
import {
	extensionCommandWire,
	extensionSettingDeclarations,
	extensionSettingValues,
	extensionTreeRules,
	type TaskCommandContextWire,
	type FileTreeCommandContextWire,
	type FileTreeCommandsWire,
	type TaskCommandsWire,
} from "../../ipc/extensionManifest.js";
import { extensionNotRunning } from "../../ipc/extensions.js";
import {
	taskCommandContext,
	taskCommandOffers,
	taskEntryHolds,
	workspaceOfTaskAgent,
} from "../../model/taskCommands.js";
import { BrowserHost } from "../browser/browserHost.js";
import {
	chromiumProfiles,
	isImportPlatform,
	readCookieStore,
	readLoginStore,
} from "../browser/chromiumStore.js";
import { saveImportedLogins } from "../secrets/loginImport.js";
import { cookieKeys } from "../browser/cookieKeys.js";
import {
	importFromBrowser as runBrowserImport,
	sourceLabel,
} from "../browser/cookieImport.js";
import { isLinkTarget, linkWorkspace } from "./linkRoute.js";
import { localKindOf, openFileInBrowser } from "./fileInBrowser.js";
import { outsideLink } from "./outsideLinks.js";
import {
	BROWSER_OPENER_LABELS,
	isBrowserOpener,
	type BrowserOpener,
} from "../../model/fileOpeners.js";
import { setLinkOpener } from "./externalLinks.js";
import { followForExtension } from "./openFromUrl.js";
import { askRequest, EditorHost } from "../editorHost/editorHost.js";
import {
	type AgentStart,
	isPaneCommandName,
	PANE_COMMAND,
} from "../../model/paneCommands.js";
import {
	decodeOwnersFile,
	NO_OWNERS,
	PaneOwners,
	type OwnersFile,
} from "../pane/owners.js";
import {
	PaneService,
	type PaneAnswer,
	type PaneCaller,
} from "../pane/paneService.js";
import { TreeLayout, type TreeLayoutHost } from "../pane/treeLayout.js";
import type { NewEditorWindow, PaneProgram } from "../pane/ports.js";
import {
	agentPages,
	type AgentSession,
	type UnreadSessions,
} from "../pane/agentPages.js";
import { extensionPages } from "../pane/extensionPages.js";
import { groupPages } from "../pane/groupPages.js";
import { browserPages } from "../pane/browserPages.js";
import { editorPages } from "../pane/editorPages.js";
import { machineStreamKey } from "../terminal/machineWatch.js";
import {
	broadcastReceivers,
	leaves,
	paneIdsOf,
	pageOf,
	pageTouchKey,
	pageKindWords,
	type PageKind,
	type WorkspaceLayout,
	LockedRefusal,
} from "../../model/layoutTree.js";
import { PageNoticeRelay, type PageNoticeDocument } from "./pageNoticeRelay.js";
import { terminalPages } from "../pane/terminalPages.js";
import {
	linkTargetOfSurface,
	pageOfSurface,
	pageSurfaceKey,
} from "../../ipc/terminal.js";
import { pageLabel } from "../../model/pageLabel.js";
import { TmuxPtyServer, tmuxPtyServers } from "../pty/tmux/tmuxPtyServer.js";
import type { PtyInfo } from "../pty/ptyServer.js";
import { ptyName } from "../pty/tmux/names.js";
import { WindowAttention, platformDock } from "./windowAttention.js";
import { KeepAwake, platformPowerBlocker } from "./keepAwake.js";
import { AgentNotifier, type AgentNotification } from "./agentNotifications.js";
import { AgentFailureNotices } from "./agentFailureNotices.js";
import {
	agentFailureNotice,
	isAgentFailureRemedy,
	type AgentFailureRemedy,
} from "../../model/agentFailureNotice.js";
import {
	EscalationNotifier,
	type EscalationNotification,
} from "./escalationNotifications.js";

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
/**
 * Copy Link's notice: a condition, so it is the quiet kind and one
 * slot — copying again replaces it — taken down after `LINK_COPIED_MS`.
 */
const LINK_COPIED_CONDITION = "link_copied";

/** The notice of a `show_page` whose extension is not installed or allowed. */
const extensionSettingsSource = (repository: string): string =>
	`extension-install:${repository}`;
const LINK_COPIED_MS = 3_000;
/**
 * A save of `state.json` that failed: one notice while saves fail, ended by
 * the next that lands (`saveState`).
 */
const STATE_NOT_SAVED = "state_not_saved";
/** A keyboard placement that did not hold (`keyboardChecked`). */
const KEYBOARD_MISSED = "keyboard_missed";
/** `settings.toml` refused: one notice until an edit is accepted. */
const SETTINGS_REFUSED = "settings_refused";

/** Why a link from outside names nothing open, by what it names. */
const LINK_NOT_FOUND: Readonly<Record<DevhubLinkKind, string>> = {
	agent: "このエージェントは開いていません。",
	workspace: "このワークスペースは開いていません。",
	file: "このファイルを含むワークスペースが開いていません。",
	task: "このタスクはありません。",
	escalation: "このエスカレーションはありません。",
	orchestrator: "Orchestrator がありません。",
	session: "このセッションを実行しているエージェントはありません。",
};

/** A link from outside that leads nowhere: one notice, and why. */
/**
 * A machine's Tailscale sign-in while one stands: an SSH machine's own
 * (`SshRuntime.tailscaleSignIn`), and none for any other.
 */
function signInOf(machine: RuntimeId): TailscaleSignIn | undefined {
	const runtime = liveRuntimes().find((each) => each.id === machine);
	return runtime instanceof SshRuntime ? runtime.tailscaleSignIn() : undefined;
}

function linkUnavailable(detail: string): NamedFailure {
	return new NamedFailure(withDetail(errorWireAt("link_unavailable"), detail));
}

/** A URL as a notice quotes it: whole, unless it is very long. */
function shortened(url: string): string {
	const one = url.trim();
	return one.length <= 200 ? one : `${one.slice(0, 200)}…`;
}
import { crash, isInvariantViolation } from "./invariant.js";
import { InvariantViolation } from "../../model/invariant.js";
import { HostLinkFailure } from "../agent/conversation/hostLink.js";
import { ConversationStopped } from "../agent/conversation/failures.js";
import { appearanceMode } from "./appearanceMode.js";
import { logDirectoryFor, mainLogPath } from "../diagnostics/mainLog.js";
import { captureCpuProfile } from "../diagnostics/cpuProfile.js";
import { shellTitleFor } from "./shellTitle.js";
import type { ShellPalette } from "../../ipc/palette.js";
import { agents, inspectWorkspaceResources, terminals } from "./adapters.js";
import { wireTerminals, type TerminalWiring } from "./terminalWiring.js";
import { devhubOwner, OWNER_FILE } from "../terminal/owner.js";
import { REPOSITORY_LOOKUP_DEADLINE_MS } from "../runtime/cadence.js";
import {
	CancellationToken,
	socketName,
	type TerminalPreflight,
} from "../terminal/ports.js";
import { remoteProfileTag } from "../terminal/launcher.js";
import { controlSocketPath, type OpenAnswer } from "../cli/protocol.js";
import { PaneWaits } from "../pane/paneWaits.js";
import { TerminalAccessStore } from "../pane/terminalAccess.js";
import { OperationDeadline } from "../terminal/command.js";
import {
	agentShellEnvironment,
	cacheKeepSettingsOf,
	limitResumeSettingsOf,
	wireAgents,
	type AgentWiring,
} from "./agentWiring.js";
import { EngineClient, electronEngineLauncher } from "../agentEngine/client.js";
import { enginePagePorts } from "../agentEngine/pagePorts.js";
import { PtyHostClient, electronPtyHostLauncher } from "../ptyHost/client.js";
import { TaskStore } from "../orchestrator/taskStore.js";
import {
	adoption,
	isWorkAgent,
	openWorkRecords,
	terminalRelease,
	type AgentSeen,
} from "./workAgents.js";
import { restartOrchestrator } from "../orchestrator/restart.js";
import { checkTaskWorktrees, readLeftovers } from "./taskWorktrees.js";
import {
	OrchestratorService,
	escalationWire,
	type LiveAgent,
} from "../orchestrator/orchestratorService.js";
import {
	offeredProfiles,
	type PaidRoute,
	type PurposePass,
	purposeUsability,
} from "../../model/purposeUsability.js";
import {
	API_BILLING_RECORDS,
	ClaudeBilling,
	apiBillingOf,
	apiKeySource,
	type ApiBillingRecord,
	type ApiPeriod,
	accountWindows,
	windowsAtSwitch,
	windowsBelowSwitch,
} from "../agent/claudeBilling.js";
import { sdkBridgeScript } from "../agent/conversation/claude/sdkBackend.js";
import { claudeWindow } from "../agent/conversation/claude/decode.js";
import {
	KEY_PROBE_TTL_MS,
	KeyProbe,
	addKeyHint,
} from "../agent/apiKeySource.js";
import { ApiSpend, apiAllowance } from "../agent/apiSpend.js";
import { ApiKeyPool } from "../agent/apiKeyPool.js";
import {
	ACCOUNT_RECORDS,
	ClaudeAccounts,
	type AccountRecord,
	type ClaudeAccount,
} from "../agent/claudeAccounts.js";
import { localSessionFiles } from "../agent/claudeSessionFiles.js";
import { apiUsageLine } from "../agent/apiUsageLine.js";
import {
	platformSecretStore,
	storeSecret,
	type SecretStore,
} from "../secrets/secretStore.js";
import {
	MIGRATED_NAMESPACE,
	parseDevhubRef,
	SAVE_CLIPBOARD_AS_SECRET,
	type DevhubRef,
} from "../../model/secretRef.js";
import {
	installSecretResolver,
	placeSecret,
	profileProcess,
	withSecretReader,
} from "../secrets/secretLaunch.js";
import { SecretResolver } from "../secrets/resolver.js";
import { OpSource } from "../secrets/sources/op.js";
import { resolveExecutable } from "./runtimes.js";
import {
	migrateSecrets,
	migrationWords,
	type MigrationReport,
} from "../secrets/migrate.js";
import { Credentials } from "../secrets/credentials.js";
import { LoginBook } from "../secrets/logins.js";
import { chooseAgentDirectory, SshSecrets } from "../secrets/ssh/sshSecrets.js";
import { AuditLog } from "../browser/audit.js";

import {
	BARE_INSTRUCTIONS,
	isOneShotKind,
	oneShotArgs,
	oneShotReply,
	type OneShotKind,
} from "../agent/conversation/bare.js";
import { runOneShot } from "../orchestrator/oneShot.js";
import { NO_META, withMeta } from "../../model/agentMeta.js";
import { isSessionId } from "../../model/sessionMeta.js";

/** The person, at their own keyboard: the `:` line and their key bindings. */
const PERSON: PaneCaller = { actor: { kind: "person" } };
/**
 * The person's own hand in the window: a key, a `:` line, a press on the
 * tree's UI. A close that would lose something asks them.
 */
const PERSON_OWN: PaneCaller = { actor: { kind: "person" }, own: true };

/**
 * A small JSON value kept in a file of its own (`storage/jsonFile.ts`):
 * `fallback` when it is not there, and when it does not read, set aside with
 * `refused` told why.
 */
function jsonFile<T>(
	path: string,
	fallback: T,
	decode: (value: unknown) => T,
	lost: string,
	refused: (sentence: string) => void,
): { load(): T; save(value: T): void } {
	return {
		load: () => {
			const read = readJsonFile(path, decode, lost);
			if (read.refused !== undefined) refused(read.refused);
			return read.value ?? fallback;
		},
		save: (value) => {
			try {
				writeFileAtomic(path, JSON.stringify(value));
			} catch (error: unknown) {
				console.error(`[devhub] could not write ${path}: ${String(error)}`);
			}
		},
	};
}
import {
	JsonShapeRefused,
	readJsonFile,
	writeFileAtomic,
} from "../storage/jsonFile.js";
import {
	QUICK_ASK_TIMEOUT_MS,
	quickAsk,
	relatedIds,
	relatedPrompt,
} from "../orchestrator/quickAsk.js";
import { leaderTurnOf } from "../orchestrator/leaderWords.js";
import {
	OWN_SESSION_KEY,
	OWN_SESSION_REAP_MS,
	ownSessionsToClose,
	startOwnSession,
	type OwnSessionRole,
} from "../orchestrator/ownSessions.js";
import {
	NoRouterSession,
	PurposesExhausted,
	forkActivity,
	deliveryArgs,
	isGateCheck,
	forksSession,
	forkTurnOf,
} from "../orchestrator/forks.js";
import {
	ensureOrchestratorRoot,
	expandOrchestratorRoot,
} from "../orchestrator/root.js";
import { importEscalationFiles } from "../orchestrator/escalationFiles.js";
import {
	placeEscalationAttachments,
	type AttachmentFile,
} from "../orchestrator/attachments.js";
import {
	keepPictures,
	pictureFolder,
	pictureUploads,
	releaseFolders,
} from "../orchestrator/personPictures.js";
import { type Taken, workspaceToken } from "../orchestrator/events.js";
import { GitHubItemSource } from "../orchestrator/githubItems.js";
import {
	ISSUE_LINK_KEY,
	startRefusal,
	type InvariantAgent,
	type PullFacts,
} from "../orchestrator/invariant.js";
import {
	registerConversationIpc,
	type ConversationWork,
} from "./conversationIpc.js";
import { CallRefused, type WebCallTargets } from "../web/webCalls.js";
import {
	WebConversations,
	type EnginePortEnd,
} from "../web/webConversations.js";
import {
	MICROPHONE_SETTINGS_URL,
	registerVoiceIpc,
} from "../voice/voiceIpc.js";
import {
	locateWhisper,
	overrideModel,
	whisperCandidates,
} from "../voice/whisper.js";
import { VoiceSetup } from "../voice/voiceSetup.js";
import { voiceModelDirectory, voiceModelPins } from "../voice/voiceModels.js";
import { AgentDrafts } from "../agent/conversation/drafts.js";
import { DIRECT_TALK } from "../../model/directTalk.js";
import {
	INJECTION_RECORDS,
	unfinishedSends,
	type InjectionRecord,
} from "../agent/injection.js";
import {
	HELD_RECORDS,
	type HeldRecord,
} from "../agent/conversation/heldMessages.js";
import { AgentRecords } from "../agent/conversation/agentRecords.js";
import { SessionMetaFile } from "../agent/conversation/sessionMetaFile.js";
import { SessionMetaKeeper, type KnownSession } from "./sessionMetaKeeper.js";
import { FolderTrust, FolderTrustRefused } from "../agent/folderTrust.js";
import { readFolderIdentity, readWorkTree } from "../agent/folderIdentity.js";
import { machineProbe } from "../agent/mcpProbe.js";
import { localMachineLabel, type TrustAnswerWire } from "../../ipc/trust.js";
import { TrustBroker } from "./trustBroker.js";
import { type Deadline, operationDeadline } from "./operationDeadline.js";
import {
	LIMIT_RESUME_RECORDS,
	type LimitResumeRecord,
} from "../agent/conversation/limitResume.js";
import {
	UsageLimits,
	usageLimitsListener,
	usageReadingListener,
} from "./usageLimits.js";
import {
	spawnLineProcess,
	startUsageReaders,
	type UsageActivity,
	type UsageReaders,
} from "./usageReaders.js";
import { isOrchestratorMode, savingNotice } from "../orchestrator/mode.js";
import {
	REQUEST_LIMIT,
	followOf,
	type LiveTaskAgent,
	type Task,
	type TaskAgent,
} from "../../model/tasks.js";
import { agentHostFiles } from "../agent/conversation/hostCommand.js";
import { AgentReconcilers, type ReconcileHost } from "./agentReconciler.js";
import { PollCadence } from "./pollCadence.js";
import {
	editorPagesWanted,
	liveWorkspaces,
	touched,
	treesInWindow,
} from "./livePages.js";
import { followPresence } from "./presence.js";
import {
	NoticeBoard,
	retryAction,
	type Notice,
	type NoticeAction,
	type NoticeLevel,
} from "./noticeBoard.js";
import { MachineConditions } from "./machineConditions.js";
import {
	disposeRuntime,
	liveRuntimes,
	localRuntime,
	runtimeById,
	runtimeForRequested,
	dockerFor,
	onContainerStarted,
	runtimeFor,
	toolchainFor,
	heldToolchainFor,
	runtimeIdFor,
	runtimeMachine,
	setRuntimeProfile,
} from "../runtime/registry.js";
import type { RunningExtensions } from "../extensions/running.js";
import type { ExtensionService } from "../extensions/service.js";
import { ExtensionSecrets } from "../extensions/secrets.js";
import { ExtensionServices } from "../extensions/services.js";
import { ExtensionStorage } from "../extensions/storage.js";
import {
	convertReviewFile,
	REVIEW_EXTENSION,
	REVIEW_IMPORT_KEY,
	settleReviewImports,
} from "../extensions/reviewMigration.js";
import type { WorkspaceInfoWire } from "../../ipc/extensionBroker.js";
import { ExtensionHosts } from "../extensionHosts/hosts.js";
import { languageServersWire } from "../extensionHosts/servers.js";
import {
	RPC_ERRORS,
	RpcError,
	type LspServerConfigWire,
} from "../../ipc/extensionHost.js";
import { trustChain } from "../extensionHosts/trustChain.js";
import { LanguageServerPackages } from "../languageServers/packages.js";
import { WorkspaceSettings } from "../extensionHosts/workspaceSettings.js";
import { npmFromNodeTarball, type NpmProgram } from "../languageServers/npm.js";
import {
	electronRunnerPage,
	UI_RUNNER_DIRECTORY,
	UiRunner,
	uiPartStart,
} from "../extensions/uiRunner.js";
import {
	electronChannel,
	electronUiHost,
	appHostScript,
	hostProgramOn,
	installExtensionHostIpc,
} from "../extensionHosts/electron.js";
import {
	bundledHostTool,
	toolInstallDirectory,
	type HostTool,
} from "../runtime/toolDelivery.js";
import { bundledToolDelivery } from "../runtime/bundledTool.js";
import {
	machineNote,
	machinePrefix,
	type Runtime,
	type RuntimeId,
	type TerminalLauncher,
} from "../runtime/runtime.js";
import { resolveAgentProfile } from "./agentProfileCommand.js";
import { ClaudeAdapter } from "../agent/conversation/claude/adapter.js";
import {
	carryClaudeSession,
	claudeHistory,
	claudeSessionPresent,
	sessionPresent,
	listPastSessions,
	listsSessions,
	previewPastSession,
	resumeArgs,
	resumedSession,
	withSession,
	type ListingContext,
	type RepositoryWorktrees,
} from "../agent/conversation/resume.js";
import { repositoryWorktrees, resumeFolder } from "./sessionWorktree.js";
import {
	obstacleSaid,
	ResumeRefused,
	type ResumeObstacle,
} from "../../model/resumeObstacle.js";
import {
	type AgentProfileChoice,
	profileLeftWords,
} from "../../model/profileChoices.js";
import {
	removedWorktreeAt,
	rememberRemovedWorktree,
	removedWorktreesOf,
} from "../../model/removedWorktrees.js";
import {
	FOLLOWED_KINDS,
	isFollowedKind,
	rememberSessionName,
	sessionNameOf,
	type SessionNameKind,
} from "../../model/sessionNames.js";
import {
	agentEntriesOf,
	closedEntryDetail,
	closedEntryLabel,
	aliasedAgent,
	closedAgentLink,
	closeRemembers,
	placeKey,
	placeLabel,
	rememberAlias,
	rememberClosed,
	restoreEntry,
	resumableSession,
	withoutEntry,
	type ClosedAgentRecord,
	type ClosedEntryRecord,
	type ClosedPlaceRecord,
	type ClosedWorktreeRecord,
} from "../../model/recentlyClosed.js";
import {
	historyPressed,
	notificationRows,
} from "../../model/notificationHistory.js";
import {
	cliDefaultsOf,
	isCliName,
	withCliDefaults,
} from "../../model/cliDefaults.js";
import { completionRefusal, refusalOf } from "./completionRefusal.js";
import {
	executableMissingMessage,
	type SettingsUnavailableRuntimeWire,
} from "../../ipc/settings.js";
import {
	childEnvironment,
	establishChildEnvironment,
	loginEnvironmentStatus,
	loginEnvironmentSummary,
	resolveLoginEnvironment,
	type LoginEnvironment,
} from "./loginEnvironment.js";
import { onRuntimeConnected } from "../runtime/connectivity.js";
import { SshRuntime } from "../runtime/ssh.js";
import {
	onTailscaleSignInChanged,
	type TailscaleSignIn,
	untilSignInStands,
} from "../runtime/tailscaleCheck.js";
import { bundledSshBuild, bundledSshPath } from "../runtime/bundledSsh.js";
import { onSshNotice } from "../runtime/sshClient.js";
import { TailscaleSignInNotices } from "./tailscaleSignInNotice.js";
import { operatedBrowserNotices } from "../browser/operatedNotices.js";
import { SessionSweeper, sweepAccounting } from "./sessionSweep.js";
import { changeSocket, machineName } from "./socketChange.js";
import {
	announceSnapshotKeys,
	heldSource,
	sweepSnapshotSecrets,
	type SnapshotKeySink,
} from "./snapshotKeys.js";
import {
	collectParentDirectories,
	startWorkspacePicker,
} from "./workspacePicker.js";
import {
	cloneParentChoices,
	cloneProject,
	createProject,
	defaultProjectDirectory,
	ensureWorkspaceFolder,
	expandHome,
} from "./projects.js";
import {
	ensureWorktree,
	listBranchCandidates,
	repositoryName,
	issueBranchPlan,
	fetchBranchFrom,
	fetchOriginFirst,
	findBranch,
	runGit,
	prepareIssueCheckout,
	remoteForRepository,
	listBranches,
	workspaceFailure,
	worktreeForBranch,
	type GitCommand,
} from "./git.js";
import { checkoutAt, placeToOpen } from "./tellOpen.js";
import {
	disposeWorktreeFolder,
	folderIsDirectory,
	readWorktreeFolder,
} from "./worktreeFolder.js";
import { deletionConfirm, holdsWork } from "./taskDeletion.js";
import { cloneForAssignment, findClones } from "./issues.js";
import {
	postGraphQl,
	readGitHubLogin,
	readGitHubToken,
	readIssueLinkedBranch,
	readItemKinds,
	readPullRequestHead,
} from "./github.js";
import {
	GitHubUnavailable,
	onGitHubCallsTurned,
	readGitHubApis,
} from "./githubHttp.js";
import { gitHubRest } from "./githubRest.js";
import {
	gitHubItemUrl,
	issueFromBranch,
	branchNamesIssue,
	parseGitHubItemUrl,
} from "../../model/github.js";
import {
	declineQuestions,
	extraUsageRemains,
	requestId,
	type Usage,
} from "../../model/conversation.js";
import type { GitHubItem } from "../../model/github.js";
import {
	itemReferencesOf,
	knownRepositories,
	type IssueContext,
} from "../../model/issueReferences.js";
import { issuePromptReview, toDomainProfile } from "./issueAssignment.js";
import {
	renderAgentAction,
	smartButtonValues,
} from "../../model/agentActions.js";
import type {
	ConfiguredAgentAction,
	ConfiguredAgentProfile,
} from "../../model/config.js";
import {
	orchestratorLaunchProfile,
	PURPOSES,
	pickPurposeProfile,
	PURPOSE_FALLBACK,
	type QuickStep,
	workingPurposes,
	type OrchestratorPurposes,
	type Purpose,
	type PurposePick,
	type Unusable,
} from "../../model/orchestratorSettings.js";
import { MAX_CLIPBOARD_BYTES } from "../cli/protocol.js";
import { AutomaticActions } from "../../model/automaticActions.js";
import { watchSettingsFile, type RunningSettings } from "./runningSettings.js";
import { type ScratchDay, ScratchFollower, scratchDay } from "./scratchDay.js";
import { shellThemeIfInstalled } from "./shellTheme.js";
import { themePublicationIfInstalled } from "./themePublication.js";
import { ThemePreview } from "./themePreview.js";
import { publishedThemeOf } from "../../model/publishedTheme.js";
import { RepositoryStatusWatcher } from "./repositoryStatus.js";
import { writeClipboardImage } from "./clipboardImage.js";
import {
	saveSlideImages,
	saveSlidesPdf,
	type SlideExportHost,
} from "./slideExport.js";
import { popupContextMenu } from "./contextMenu.js";
import { installMenu, refreshMenu } from "./menu.js";
import {
	configSkillAnswer,
	devhubSkillAnswer,
	devhubSkillPaths,
	DEVHUB_SKILLS,
	writeDevhubSkill,
	type DevhubSkill,
} from "../agent/devhubSkill.js";
import {
	isOrchestratorAgent,
	charterDirectory,
	orchestratorLaunchSkill,
	orchestratorSkillAnswer,
	sweepCharters,
	orchestratorSkillPaths,
	writeOrchestratorSkill,
	type OrchestratorSkill,
} from "../orchestrator/orchestratorSkill.js";
import {
	cliBinaryPath,
	installLauncher,
	launchCommandFor,
	launcherScript,
	type InstallRequest,
} from "../cli/install.js";
import type { TellCommand } from "../cli/tell/command.js";
import {
	callerKey,
	escalationRequest,
	tellCaller,
	tellReview,
	TellMemory,
	TellService,
	type IssueAssignRequest,
	type PreparedIssue,
	type TellAnswer,
	type TellCloseAnswers,
	type TellClosed,
	type TellPorts,
	type TellProfile,
	type TellSwitchedProfile,
	type TellWorkspace,
} from "../cli/tell/service.js";
import {
	restartAsTheMenuDoes,
	stopAsTheRowDoes,
	closeAsTheWindowDoes,
} from "../cli/tell/windowActs.js";
import {
	installKeyboard,
	setArmingObserver,
	runCommand,
	runCommandSettled,
	setKeymap,
	type ChordHost,
} from "./keyboard.js";
import {
	editorKeybindingsWire,
	extensionCommandOf,
	boundLines,
	keysForCommand,
	keysByLine,
	type KeysByLine,
	MainKeymap,
	USER_COMMANDS_REPOSITORY,
	type ExtensionCommand,
} from "../../model/keybindings.js";
import { hostPlatform } from "../../model/keyNotation.js";
import {
	resolveChord,
	selectedWorkspace,
	type WorkspacePage,
} from "./chords.js";
import {
	commandLineEntries,
	commandLineTable,
	lineWords,
} from "../../model/commandLineEntries.js";
import {
	helpText,
	readLine,
	type LineAnswer,
} from "../../model/commandLine.js";
import {
	historyOwner,
	isDestinationSurface,
	swipeDirection,
} from "./historyKeys.js";
import type { NavigationDirection } from "../../model/navigationHistory.js";
import { chordInputSourcePort } from "./inputSourceHelper.js";
import {
	COMMANDS,
	commandById,
	isBoundCommandId,
	isCommandId,
	agentProfileOf,
	isExtensionRowId,
	isPageCommandId,
	pageCommandRepository,
	parseExtensionRowId,
	type CommandNeeds,
} from "../../model/commands.js";
import {
	openSettingsWindow,
	publishSettingsSnapshot,
	settingsWindowContents,
	settingsWindowIsFocused,
	type SettingsTrustHost,
} from "./settingsWindow.js";
import {
	openTaskManagerWindow,
	taskManagerWindowContents,
	taskManagerWindowIsFocused,
} from "./taskManagerWindow.js";
import {
	openTokenManagerWindow,
	tokenManagerWindowContents,
	tokenManagerWindowIsFocused,
} from "./tokenManagerWindow.js";
import { takeTaskReading } from "./taskManagerReading.js";
import {
	startTokenUsage,
	type TokenUsage,
} from "../tokenUsage/tokenUsageWiring.js";
import type { TokenReportContext } from "../tokenUsage/tokenUsageService.js";
import type { SessionOwner } from "../../model/tokenReport.js";
import { withGrant } from "../../model/orchestratorPermissions.js";
import type { TokenQueryWire, TokenReportWire } from "../../ipc/tokenUsage.js";
import {
	modelKindProblem,
	modelOf,
	switchedModel,
	type StartModel,
	withModel,
} from "../../model/agentModel.js";
import type {
	TaskRevealWire,
	TaskSnapshotWire,
} from "../../ipc/taskManager.js";

/**
 * The `devhub` launcher this DevHub writes (`cli/install.ts`): the one the
 * install command puts on the PATH and the one the `/devhub` skill names.
 *
 * It execs the `devhub` binary this app's build left for this machine
 * (`out/cli/<os>-<arch>/devhub`, Go, `docs/devhub-cli.md`), in a checkout and
 * in a bundle alike. How this DevHub is started is written down by the DevHub
 * that is running: a bundle the Finder can open, or the checkout's own dev.sh
 * (`launchCommandFor`).
 */
function launcherRequest(userDataPath: string): InstallRequest {
	return {
		cliBinary: cliBinaryPath(APP_ROOT),
		socketPath: controlSocketPath(userDataPath),
		commandName: activeProfile().cliCommandName,
		profile: activeProfile().profile,
		launchCommand: launchCommandFor(APP_ROOT),
		home: homedir(),
		pathValue: childEnvironment()["PATH"] ?? "",
	};
}

/**
 * How long a close waits to be told which session an Agent's CLI is in, so it
 * can be reopened (`model/recentlyClosed.ts`). Short: it is asked only so the
 * close can be undone, and an Agent whose session was not told in time is
 * still closed — it is only not resumable.
 */
const SESSION_AT_CLOSE_TIMEOUT_MS = 3_000;

/**
 * A closed Agent or Workspace that cannot come back, and why — said, and the
 * entry dropped (`model/recentlyClosed.ts`).
 */
class ReopenRefused extends Error {}

/**
 * The same promise, with "it never answered" as one of its answers.
 *
 * The timer is cleared on either outcome and never keeps the process alive, so
 * an open that succeeds costs one timer and nothing else.
 */
function withDeadline<T>(
	work: Promise<T>,
	timeoutMs: number,
	message: string,
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => {
			reject(new Error(message));
		}, timeoutMs);
		(timer as unknown as { unref?: () => void }).unref?.();
		work.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error: unknown) => {
				clearTimeout(timer);
				reject(error instanceof Error ? error : new Error(String(error)));
			},
		);
	});
}

/**
 * How long the page waits for a deferred operation before it is a failure.
 *
 * *Derived* from the cleanup budget, not chosen beside it. It was 60s against
 * four steps of 20s each, so two unresponsive steps plus any real work ran
 * past it: `awaitOutcome`'s timer fired first and reported a generic
 * `operation_timed_out`, throwing away the per-step diagnostics —
 * `close_editor_unresponsive`, `close_terminal_unknown` — that were computed
 * for exactly that scenario and are the only ones that say *what* did not
 * answer. The margin is for the work either side of the steps.
 */
const OPERATION_TIMEOUT_MS = CLOSE_BUDGET_MS + 20_000;

/**
 * What the help overlay says a command wants, one phrase per `CommandNeeds`.
 *
 * A total table rather than a chain of conditionals, so a need added to the
 * registry is a compile error here instead of a row that quietly says the
 * wrong thing.
 */
const NEEDS_PHRASE: Readonly<Record<Exclude<CommandNeeds, "nothing">, string>> =
	{
		workspace: "ワークスペースを選択しているとき",
		agent: "エージェントを選択しているとき",
	};

/** More rounds than any real chain needs, and fewer than a cycle survives. */
const MAX_DRAIN_ROUNDS = 512;

/** What the command line names now, and what its lines act on (`commandLineNow`). */
interface CommandLineNow {
	readonly entries: readonly CommandLineEntryWire[];
	readonly workspaceId: WorkspaceId | undefined;
	readonly taskId: number | undefined;
	/** The selected Agent, whose profile an `agent_profile:` entry switches. */
	readonly agentId: string | undefined;
}

/** How long the shutdown waits for the effects under way to end. */
const EFFECTS_AT_QUIT_MS = 1_000;

/**
 * Where a Workspace a folder open makes goes in the Sidebar.
 *
 * `below-selection` is for the flows a person runs from DevHub itself to add
 * a Workspace next to what they are in — the folder picker (`Cmd+Q F`, Add
 * Workspace… in the command line and the menu), an SSH folder, New Project, Clone:
 * directly under the Workspace the selection is in (`placeWorkspaceBelow`).
 * `automatic` is everything else — `devhub <folder>` from a terminal, VS
 * Code's own opens, Reopen Closed, an Issue's worktree — which is not said
 * from a row and keeps the order's own rule (`orderWorkspaces`).
 */
type WorkspacePlacement = "automatic" | "below-selection";

/**
 * How long `--metrics` waits for tmux to list its clients.
 *
 * A reading is something a person takes while wondering what DevHub is doing,
 * so it must come back even when tmux is the thing that is wedged. Short, and
 * the failure is a failure — a reading that quietly left the client count out
 * would read as "no clients", which is the answer this number exists to
 * distinguish from.
 */
const METRICS_CLIENT_TIMEOUT_MS = 2_000;

interface PendingRequest {
	readonly promise: Promise<IntentOutcome>;
	readonly settle: (outcome: IntentOutcome) => void;
	readonly fail: (error: unknown) => void;
	readonly deadline: Deadline;
}

/** The machines' loops, which exist once their wiring does (`AppController.loops`). */
interface RunningLoops {
	/** One per machine with an Agent on it: the reconcile rounds. */
	readonly agents: AgentReconcilers;
	/** One per machine with a Workspace on it: its terminals' activity. */
	readonly terminals: AgentReconcilers;
}

/** The longest the startup sweep waits for the first terminal (`launchMilestones.ts`). */
const SWEEP_WAIT_MS = 3_000;

/**
 * The kinds drawn on their Workspace's port (its region instance): an
 * extension's page, the group chat, a browser tab, and the Editor, whose
 * server's word may open its extension's page over the status bar
 * (`statusPage`, `shell/pageHost/PageHostPages.tsx` `StatusPageCard`).
 */
const ON_THE_PORT: ReadonlySet<PageKind> = new Set([
	"page",
	"group",
	"browser",
	"editor",
]);

/**
 * Whether anybody may be looking at the usage readout: some DevHub window is
 * shown and not minimised, and the machine is in use (not idle for five
 * minutes, not locked). `unknown` (no idle source, as under Xvfb) is in use.
 */
function usageActivity(): UsageActivity {
	const shown = electron.BrowserWindow.getAllWindows().some(
		(window) => window.isVisible() && !window.isMinimized(),
	);
	if (!shown) return "quiet";
	const idle = electron.powerMonitor.getSystemIdleState(300);
	return idle === "idle" || idle === "locked" ? "quiet" : "active";
}

export class AppController {
	private readonly coordinator: AppCoordinator;
	private cursor = 0;
	private draining = false;

	/**
	 * Where each `--wait` open came from, so closing it can go back there.
	 * Empty except while a `devhub --wait` is in flight; see `waitReturn.ts`.
	 */
	private readonly waitReturns = new WaitSelectionReturns();
	/** The `devhub <file>` commands waiting on a window opened over their terminal. */
	private readonly paneWaits = new PaneWaits();

	/**
	 * The settings DevHub is running on, now: always a `Config`, the defaults
	 * or the last accepted settings while the file cannot be used. Asked of
	 * the one object that owns them (`runningSettings.ts`), never kept here.
	 */
	private get config(): Config {
		return this.settings.config;
	}
	/**
	 * The lookup a question on screen is waiting for, if there is one.
	 *
	 * One, not a map, and that is a fact about the picker rather than a
	 * simplification: a lookup is started by a question on screen, and there is
	 * one question on screen. So "the lookup" always names exactly one thing,
	 * a second one beginning means the first is not wanted, and there is no
	 * identifier for the page to keep and get wrong.
	 */
	private pickerLookup: CancellationToken | undefined;
	private state: PersistedAppState;
	private appearanceSequence = 0;
	private profileSequence = 0;
	private cancelPicker: (() => void) | undefined;
	/** Page requests still waiting on a deferred chain, by operation identity. */
	private readonly pendingRequests = new Map<OperationId, PendingRequest>();
	private terminalsWiring: TerminalWiring | undefined;
	private paneServiceValue: PaneService | undefined;
	private terminalLayoutValue: TreeLayout | undefined;
	/** Theme: Preview… (`themePreview.ts`). */
	private readonly themePreview = new ThemePreview({
		theme: () => shellThemeIfInstalled(),
		choose: (rows, current) =>
			shellWindow().modals.choose({ kind: "theme-preview", rows, current }),
		report: (problem) => {
			this.noteFailure(
				new NamedFailure(
					withDetail(errorWireAt("color_theme_unavailable"), problem),
				),
			);
		},
	});
	/** This profile's user-data directory, from `startRuntimes`. */
	private userDataPath: string | undefined;
	/** Voice input: on or off, and its model (`voice/voiceSetup.ts`). */
	private voiceSetup: VoiceSetup | undefined;
	/** The launcher installation, asked for once per machine. */
	private readonly launchers = new Map<RuntimeId, Promise<TerminalLauncher>>();
	/** What became of each of those, for `devhub --metrics`. */
	private readonly launcherStatus = new Map<
		RuntimeId,
		TerminalLauncherStatus
	>();
	private agentWiring: AgentWiring | undefined;
	/** Who used how many tokens (`main/tokenUsage/`); from `startRuntimes`. */
	private tokenUsage: TokenUsage | undefined;
	/**
	 * Where the GUI Agents' conversations run (`agentEngine/`): a utility
	 * process. `DEVHUB_CONVERSATIONS_IN_MAIN=1` runs them in main instead.
	 */
	private conversationEngine: EngineClient | undefined;
	/**
	 * Where the terminal surfaces' tmux control clients run (`ptyHost/`): a
	 * utility process the pages reach over ports of their own. The only
	 * place they run; "Restart Terminals" starts it afresh (`restart`).
	 */
	/**
	 * The last keys and where each went (`devhub --tell debug keys`): every
	 * page's ring, the pty host's and main's, merged by time.
	 */
	async perfReport(): Promise<string> {
		const pages: PagePerf[] = [];
		const window = shellWindowIfCreated()?.window;
		const shell =
			window === undefined || window.isDestroyed()
				? undefined
				: window.webContents;
		if (shell !== undefined)
			try {
				const got = (await Promise.race([
					shell.executeJavaScript(
						"window.__devhubPerf ? window.__devhubPerf() : null",
					),
					new Promise((resolve) => setTimeout(() => resolve(null), 1000)),
				])) as PagePerf | null;
				if (got !== null) pages.push(got);
			} catch {
				// a page that cannot answer has nothing to add
			}
		return formatPerfReport(pages, mainPerf());
	}

	async keyTrace(): Promise<string> {
		const entries: KeyTraceEntry[] = [...mainKeyTrace.entries()];
		entries.push(...((await this.ptyHost?.keyTrace()) ?? []));
		for (const contents of electron.webContents.getAllWebContents()) {
			if (contents.isDestroyed()) continue;
			const url = contents.getURL();
			const label = url.replace(/^.*\/shell\//, "").replace(/#.*$/, "");
			try {
				const got = (await Promise.race([
					contents.executeJavaScript(
						"window.__devhubKeyTrace ? window.__devhubKeyTrace() : []",
					),
					new Promise((resolve) => setTimeout(() => resolve([]), 1000)),
				])) as KeyTraceEntry[];
				for (const e of got) entries.push({ ...e, at: `${e.at}:${label}` });
			} catch {
				// a page that cannot answer has nothing to add
			}
		}
		const text = formatKeyTrace(entries);
		return text === ""
			? "まだキー入力はありません。"
			: `最近のキー入力と送り先（古い順。印字可能なキーは名前を表示しません）:\n${text}`;
	}

	private ptyHost: PtyHostClient | undefined;
	/** Each GUI Agent's unsent draft, beside `state.json`. See `drafts.ts`. */
	private readonly drafts: AgentDrafts;
	/** What each Agent's automatic actions have already sent. See `runAutomaticActions`. */
	private readonly automaticActions = new AutomaticActions();
	/** What each GUI Agent decided about the usage limit it stopped at (`limitResume.ts`). */
	private readonly limitResumes: AgentRecords<LimitResumeRecord>;
	/** The person's messages each GUI Agent holds, beside `state.json`. See `heldMessages.ts`. */
	private readonly heldMessages: AgentRecords<readonly HeldRecord[]>;
	/** What DevHub queued to say to each Agent, beside `state.json`. See `agent/injection.ts`. */
	private readonly injections: AgentRecords<readonly InjectionRecord[]>;
	private readonly folderTrust: FolderTrust;
	private readonly trustBroker: TrustBroker;
	/**
	 * The metadata of the Agents that ran each CLI session, kept once they are
	 * stopped or closed, beside `state.json`. See `model/sessionMeta.ts`.
	 */
	private readonly sessionMeta: SessionMetaKeeper;
	/** The state file's Agents were told to `sessionMeta` as seen. */
	private sessionMetaSeeded = false;
	/** The first save's sweep has read the open agents' sessions (`sessionsRead`). */
	private sessionsSwept = false;
	/** The sweep of DevHub's own stray sessions, and the machines it owes. */
	private sessionSweeper: SessionSweeper | undefined;
	private stopHearingReconnections: (() => void) | undefined;
	/**
	 * What became of the login-shell environment import, and the environment it
	 * produced. Both are answered once, at `startRuntimes`, and every executable
	 * lookup and every child DevHub starts uses that one answer — see
	 * `loginEnvironment.ts`. The Settings window shows the first so a failed
	 * import is a sentence somebody can read rather than a PATH that is
	 * mysteriously short.
	 */
	private loginEnvironment: LoginEnvironment = { kind: "disabled" };
	/** `childEnvironment()`: read at each use, never captured before the import. */
	private get launchEnvironment(): Readonly<Record<string, string>> {
		return childEnvironment();
	}
	/**
	 * The one thing that keeps every Agent's status and existence true.
	 *
	 * Nothing else asks the provider on its own: a status that only moved when
	 * a view happened to attach is a status that stays on "Starting runtime"
	 * for an Agent that started, and an exit nobody asked about is a row for a
	 * process that is gone.
	 */
	/**
	 * Which machines are not answering, as a condition rather than an event.
	 *
	 * A machine-wide round runs once a cadence tick for as long as that machine
	 * has Agents, so its failure is not something that *happened* — it is
	 * something that is *true*, and it is published once per episode with the
	 * hysteresis in `machineConditions.ts`. It used to be an app-wide failure
	 * raised every round: the person's next click retired it (that is what a
	 * failure's lifetime is), the next round put it back, and the notice took
	 * layout room, so an unreachable host made the whole workbench shake.
	 */
	/**
	 * Every notice this process publishes, written down once.
	 *
	 * Here rather than inside each raising site because the question it answers
	 * — "did this go up and down a hundred times, and who kept raising it" —
	 * is about the *sequence* of notices and no single site can see one. See
	 * `diagnostics/notices.ts`.
	 */
	private readonly notices = new NoticeJournal();
	/**
	 * The window's own way of saying "over here".
	 *
	 * A state, told everything that can change it — the projection moving and
	 * the window coming forward — and idempotent, so no site has to know
	 * whether it is the one that turns it on. See `windowAttention.ts`.
	 */
	private readonly attention = new WindowAttention(platformDock());
	private readonly keepAwake = new KeepAwake(platformPowerBlocker());
	/** What each Workspace's Agents may do with its terminals (`model/terminalModes.ts`). */
	private readonly terminalAccess = new TerminalAccessStore({
		configured: () => this.config.terminal.agentAccess,
		changed: () => {
			this.publishSnapshot();
		},
	});

	private shellFocused = false;
	private readonly liveNotifications = new Set<Electron.Notification>();

	/**
	 * Notifies when an Agent of the person's finishes or needs them. See
	 * `agentNotifications.ts`.
	 */
	/**
	 * A message an Agent could not be sent, as a toast while the snapshot
	 * says it. See `agentFailureNotices.ts`.
	 */
	private readonly agentFailures = new AgentFailureNotices({
		report: (notice) => this.report(notice),
		resolve: (key) => this.resolve(key),
	});

	/**
	 * A remedy pressed on an Agent's failure notice, in its page
	 * (`model/agentFailureNotice.ts`): carried out when the failure the
	 * Agent has now still offers it. A press that crossed the failure's
	 * end, or its change to another, does nothing: what it answered is
	 * gone. Its own failure rejects, said by the page that pressed it.
	 */
	private async answerAgentFailure(
		agentId: string,
		remedy: AgentFailureRemedy,
	): Promise<void> {
		const agent = this.snapshot()
			.workspaces.flatMap((workspace) => workspace.agents)
			.find((one) => one.id === agentId);
		if (agent?.failure === undefined) return;
		const offered = agentFailureNotice(agent, agent.failure).remedies;
		if (!offered.some((one) => one.remedy === remedy)) return;
		const id = agentId as AgentId;
		switch (remedy) {
			case "follow_again": {
				const conversation = await this.conversationsOrThrow().of(id);
				await conversation.followAgain();
				return;
			}
			case "start_again":
				await this.startAgentAgain(id);
				return;
			case "restart":
				await this.requestRestartAgent(agentId);
				return;
			case "open_terminal":
				// The one new Agent that is a terminal though its kind has a GUI:
				// the CLI's own screen to sign in on, which no page asks for.
				await this.dispatchAwaiting({
					type: "create_agent",
					workspaceId: parseWorkspaceId(agent.workspaceId),
					profileId: agentProfileId(agent.profileId),
					agentPresentation: "tui",
				});
				return;
			case "continue_in_terminal": {
				// Before the CLI names a session (its first turn) there is
				// nothing to resume: the terminal Agent starts a new one.
				const session = await this.conversationsOrThrow().session(id);
				await this.continueAgentIn(id, "tui", session);
				return;
			}
		}
	}

	private conversationsOrThrow() {
		if (this.agentWiring === undefined)
			throw new Error("DevHub's Agents are not wired yet.");
		return this.agentWiring.conversations;
	}

	private readonly agentNotifier = new AgentNotifier({
		settings: () => this.notifierSettings(),
		windowFocused: () => this.shellFocused,
		snapshot: () => this.snapshot(),
		notify: (notification) => {
			this.showAgentNotification(notification);
		},
		setTimer: (fn, ms) => setTimeout(fn, ms),
		clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
	});

	/**
	 * Notifies each time an escalation reaches the person. See
	 * `escalationNotifications.ts`.
	 */
	private readonly escalationNotifier = new EscalationNotifier({
		settings: () => this.notifierSettings(),
		windowFocused: () => this.shellFocused,
		snapshot: () => this.snapshot(),
		board: () => this.orchestrator?.wire() ?? EMPTY_BOARD,
		notify: (notification) => {
			this.showEscalationNotification(notification);
		},
		setTimer: (fn, ms) => setTimeout(fn, ms),
		clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
	});

	private notifierSettings(): { enabled: boolean; sound: boolean } {
		return {
			enabled: this.config.general.notify_on_idle,
			sound: this.config.general.notify_sound,
		};
	}

	private showAgentNotification(info: AgentNotification): void {
		this.showNotification(info, () => {
			this.dispatchOwn({
				type: "select_context",
				context: { kind: "agent", agentId: parseAgentId(info.agentId) },
			});
		});
	}

	/** Its click opens the escalation as its `devhub:` link does: the graph's and popover's move. */
	private showEscalationNotification(info: EscalationNotification): void {
		const link = formatDevhubLink({
			kind: "escalation",
			id: info.escalationId,
		});
		this.showNotification(info, () => {
			this.openDevhubUrl(link).catch((error: unknown) => {
				this.noteFailure(error);
			});
		});
	}

	/**
	 * An OS notification whose click brings the window to the front, then
	 * `open`s. Every one DevHub sends goes through here. The system keeps
	 * them; DevHub's notification history is its toasts
	 * (`model/notificationHistory.ts`), not these.
	 */
	private showNotification(
		info: {
			readonly title: string;
			readonly body: string;
			/** Absent: the system's own choice, as `devhub notify` has. */
			readonly sound?: boolean;
		},
		open: () => void,
	): void {
		const { Notification } = electron;
		if (!Notification.isSupported()) return;
		const notification = new Notification({
			title: info.title,
			body: info.body,
			...(info.sound === undefined ? {} : { silent: !info.sound }),
			...(info.sound === true ? { sound: "Glass" } : {}),
		});
		this.liveNotifications.add(notification);
		const done = (): void => {
			this.liveNotifications.delete(notification);
		};
		notification.on("click", () => {
			done();
			this.bringToFront();
			open();
		});
		notification.on("close", done);
		notification.on("failed", done);
		notification.show();
	}
	private readonly machineConditions = new MachineConditions({
		publish: (source, summary) => {
			this.stands(source, summary, {
				summary: `${source.slice(source.indexOf(":") + 1)} から応答がありません。`,
				detail: "ネットワークと、マシンが起動していることを確認してください。",
			});
		},
	});
	/**
	 * The one pace every blind poll waits on, stretched while nobody is
	 * looking (`pollCadence.ts`), told by `presence.ts` (`watchForWake`).
	 */
	private readonly pollCadence = new PollCadence();
	/**
	 * The loops that keep the model true of the machines: one Agent loop per
	 * machine with an Agent on it, and one terminal-activity loop per machine
	 * with a Workspace on it (`terminalActivityLoop.ts`).
	 *
	 * They exist only once what their rounds ask through does: `startRuntimes`
	 * makes them, in the step that has the terminal wiring and the Agent
	 * wiring in hand (`startLoops`), and nothing before it can start one. A
	 * round is a question to the Agent adapter and the terminal runtimes, so
	 * a loop that could exist before them could only ask too early
	 * (`AppController.reconcile`'s invariant) or skip the question. Until then
	 * there is nothing to follow: `startLoops` follows the model as it is then,
	 * and every projection change after follows it again.
	 */
	private loops: RunningLoops | undefined;
	/** Each machine's output clock, round to round (`PaneActivityTracker`). */
	private readonly paneTrackers = new Map<RuntimeId, PaneActivityTracker>();
	/**
	 * Each machine's last terminal listing, with what its PTY stream had said
	 * when it was taken (`MachineWatch.heard`): read again by the next rounds
	 * for as long as the stream has said nothing since.
	 */
	private readonly terminalListings = new Map<
		RuntimeId,
		{ readonly heard: number; readonly reading: readonly PtyInfo[] }
	>();
	private readonly terminalActivityFailures = new FailureOnce();
	private stopWatchingConfig: (() => void) | undefined;
	/** `editor-settings.toml`'s watch, stopped with the config's. */
	private stopWatchingEditorSettings: (() => void) | undefined;
	/** The settings tree's files, read (`settings check --workspace` asks it too). */
	private readonly workspaceSettingsStore: WorkspaceSettings;

	constructor(
		/**
		 * The settings DevHub is running on, and the only reader of the file.
		 * See `runningSettings.ts`.
		 */
		private readonly settings: RunningSettings,
		private readonly stateStore: JsonStateStore,
		model: AppModel,
		state: PersistedAppState,
		/**
		 * How the *previous* run ended, captured before this one marked itself
		 * started — after that the flag describes this run, not the last one.
		 */
		private readonly previousExitValue: "clean" | "unclean" | "unknown",
		/** Whether this run started from a state file that did not exist. */
		private readonly freshState: boolean,
	) {
		this.state = state;
		// A GitHub request failing (or succeeding after one did) is on the
		// board's GitHub card at once: the board is published for it, at most
		// once a second, rather than waiting for something else to publish.
		onGitHubCallsTurned(() => {
			if (this.githubCallsPublish !== undefined) return;
			this.githubCallsPublish = setTimeout(() => {
				this.githubCallsPublish = undefined;
				this.orchestrator?.publish();
			}, 1000);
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
		this.coordinator = new AppCoordinator(model, (snapshot) =>
			drawnWorkspaceOrder(snapshot, this.repositoryOf, this.directOf),
		);
		// A task gone from the board is a place that has gone: Back and
		// Forward step over it, as they do a closed Agent.
		model.setOrchestratorViewExists(
			(view) =>
				view.kind !== "task" || this.orchestrator?.task(view.id) !== undefined,
		);
		// A click into one of the content area's views is the person choosing
		// that pane; the model is told, so the chords start from it.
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
		shellWindow().onContentFocused((pane) => {
			this.paneFocused(pane);
		});
		// The Workspaces' browsers (`docs/browser.md`): their pages are laid
		// into the page host by the window; what they say is the right
		// area's page's.
		this.browsers = new BrowserHost({
			userData: dirname(stateStore.path),
			credentials: () => this.credentials,
			shell: () => {
				const shell = shellWindowIfCreated();
				if (shell === undefined || shell.window.isDestroyed()) return undefined;
				return {
					window: shell.window,
					contents: shell.window.webContents,
					document: shell.document,
					pageHost: (workspaceId) => shell.regions.of("pageHost", workspaceId),
					pageHostInstance: (id) => shell.regions.get(id, "pageHost"),
					pageHostWorkspaces: () => shell.pageHostWorkspaces(),
					mayMoveKeyboard: () => shell.mayMoveKeyboard(),
					giveDocumentKeys: () => {
						shell.giveDocumentKeys();
					},
				};
			},
			showTab: (workspaceId, tab, focus) => {
				this.pageInPane(
					parseWorkspaceId(workspaceId),
					"browser",
					String(tab),
					focus,
				).catch((failure: unknown) => {
					// The tab closed before its turn came (a link's tab whose
					// page went to another app, `handOut`): nothing is left to
					// show, and its close put the next one in front.
					if (
						!(this.browsers?.tabPages(workspaceId) ?? []).some(
							(one) => one.id === String(tab),
						)
					)
						return;
					this.report(
						this.noticeOf(errorWire(failure, "ブラウザのタブの表示")),
					);
				});
			},
			showBeside: (workspaceId, tab, agentId) => {
				this.browserShownBeside(
					parseWorkspaceId(workspaceId),
					String(tab),
					agentId,
				).catch((failure: unknown) => {
					this.report(
						this.noticeOf(errorWire(failure, "ブラウザのタブの表示")),
					);
				});
			},
			tabsChanged: async (workspaceId) => {
				const layout = this.terminalLayoutValue;
				if (
					layout === undefined ||
					!leaves(layout.current(workspaceId) ?? { tabs: [], active: 0 }).some(
						(one) => one.of === "browser",
					)
				)
					return;
				await layout.list(workspaceId).then(
					() => undefined,
					(failure: unknown) => {
						this.report(
							this.noticeOf(errorWire(failure, "ブラウザのペーンの更新")),
						);
					},
				);
			},
			touched: (workspaceId, tab, agentId) => {
				this.dispatchOwn({
					type: "page_touched",
					workspaceId: parseWorkspaceId(workspaceId),
					of: "browser",
					page: String(tab),
					agentId: parseAgentId(agentId),
				});
			},
			handedOver: (workspaceId) => {
				this.dispatchOwn({
					type: "pages_handed_over",
					workspaceId: parseWorkspaceId(workspaceId),
					of: "browser",
				});
			},
			operator: (workspaceId, tab) =>
				this.coordinator.model.toucherOf(
					parseWorkspaceId(workspaceId),
					"browser",
					String(tab),
				),
			defaultGrants: () =>
				defaultGrants(
					this.config.browser.agentAccess,
					this.config.secrets.agent_access,
				),
			grantsChanged: () => {
				this.publishSnapshot();
			},
			workspaceExists: (workspaceId) =>
				this.coordinator.model.workspace(parseWorkspaceId(workspaceId)) !==
				undefined,
			agentName: (agentId) =>
				this.coordinator.model.agent(parseAgentId(agentId))?.displayName ??
				agentId,
			workspaceOfAgent: (agentId) =>
				this.coordinator.model.workspaceForAgent(parseAgentId(agentId))?.id,
			workspaceFolder: (workspaceId) => {
				const workspace = this.coordinator.model.workspace(
					parseWorkspaceId(workspaceId),
				);
				return workspace?.location.kind === "local"
					? workspace.root
					: undefined;
			},
			askPerson: (ask, gone) => this.panes().question(ask, gone),
			say: (notice) => {
				this.report(notice);
			},
			unsay: (key) => {
				this.resolve(key);
			},
			failed: (error, doing) => {
				this.report(
					this.noticeOf(
						// `doing` is the browser's own word for it: with the cause.
						errorWire(
							doing === undefined
								? error
								: new Error(`${doing}: ${failureText(error)}`),
							"ブラウザの操作",
						),
					),
				);
			},
			commentTarget: (workspaceId) => {
				const model = this.coordinator.model;
				const id = parseWorkspaceId(workspaceId);
				const members = model.workspace(id)?.agents ?? [];
				const agentId =
					model.lastAgentIn(id) ??
					(members.length === 1 ? members[0]!.id : undefined);
				if (agentId === undefined) return undefined;
				return {
					agentId,
					name: model.agent(agentId)?.displayName ?? agentId,
				};
			},
			deliverComments: (agentId, text, pictures, done) => {
				const queued = agents()?.queueInjection(
					parseAgentId(agentId),
					text,
					"browser-comments",
					false,
					false,
					undefined,
					pictures,
					(result) => done(result.kind !== "failed"),
				);
				if (queued === undefined)
					throw new Error(
						"DevHub のエージェントはまだ動いていません。少ししてからやり直してください。",
					);
			},
		});
		// An Agent's `browser ask` starting or ending is what a task's
		// `browser_handover` reflects: the orchestrator looks again then
		// (docs/orchestrator.md, "Handing the browser to the person").
		const asks = new Map<string, string | undefined>();
		this.browsers.onChanged((workspaceId, chrome) => {
			if (asks.get(workspaceId) === chrome.ask) return;
			asks.set(workspaceId, chrome.ask);
			this.orchestrator?.observe();
		});
		if (this.browsers.refused !== undefined)
			this.report(
				this.noticeOf(
					withDetail(
						errorWireAt("persistence_degraded"),
						this.browsers.refused,
					),
				),
			);
		const browsers = this.browsers;
		shellWindow().setPages(browsers.views);
		shellWindow().onDocumentRestarted(() => browsers.documentRestarted());
		// A link one of DevHub's pages let go of (a `target=_blank`, a
		// navigation away) opens as a clicked one does.
		setLinkOpener((url) => this.openLinkSaid(url));
		// Whatever DevHub hands to the system, and whatever Chromium asked
		// to, is said with its road (`systemHandoff.ts`, #365).
		setHandoffWitness((handoff) => {
			this.report({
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
			report: (notice) => {
				this.report(notice);
			},
			resolve: (key) => {
				this.resolve(key);
			},
			openPane: (pane) => {
				const host = this.chordHost;
				if (host === undefined)
					throw new Error(
						"a privacy notice's button was pressed before the keys are wired",
					);
				runCommand(
					host,
					pane === "files_and_folders"
						? "open_files_privacy_settings"
						: "open_full_disk_access_settings",
					[],
					"explicit",
				);
			},
		});
		electron.app.on("browser-window-focus", () => {
			void privacyRefusals.recheck();
		});
		// The page host's エディタ tab (`docs/editor.md`).
		this.editors = new EditorHost({
			userData: dirname(stateStore.path),
			workspace: (workspaceId) => {
				const workspace = this.coordinator.model.workspace(
					parseWorkspaceId(workspaceId),
				);
				if (workspace === undefined) return undefined;
				const machine = runtimeIdFor(workspace.location);
				const container = workspace.container;
				return {
					root: workspace.root,
					machine,
					runtime: runtimeById(machine),
					...(container === undefined
						? {}
						: { container: containerRefName(container.ref) }),
				};
			},
			runtime: (workspaceId) => {
				const workspace = this.coordinator.model.workspace(
					parseWorkspaceId(workspaceId),
				);
				return workspace === undefined
					? undefined
					: runtimeFor(workspace.location);
			},
			toolchain: (workspaceId) => {
				const workspace = this.coordinator.model.workspace(
					parseWorkspaceId(workspaceId),
				);
				return workspace === undefined ? undefined : toolchainFor(workspace);
			},
			instance: (id) => shellWindow().regions.get(id, "editor"),
			editorPages: () => shellWindowIfCreated()?.regions.list("editor") ?? [],
			publishTheme: (wire) => {
				toDocument(CHANNELS.editorThemeChanged, wire);
			},
			keybindings: () =>
				editorKeybindingsWire(this.config.keybindings, this.mainKeymap),
			publishKeybindings: (wire) => {
				toDocument(CHANNELS.editorKeybindingsChanged, wire);
			},
			runBoundCommand: (workspaceId, command, args) =>
				this.runCommandFromEditor(workspaceId, command, args),
			// The Editor's window commands (`editor/session/windows.ts`): the
			// person's, in its own Workspace.
			runPane: async (workspaceId, words, byKey) => {
				await this.lockMarked(
					byKey,
					this.panes().runWords(
						PANE_COMMAND,
						[...words, "--workspace", workspaceId],
						PERSON_OWN,
					),
				);
			},
			theme: () => themePublicationIfInstalled()?.current(),
			font: () => this.editorFont(),
			readClipboard: () => electron.clipboard.readText(),
			extensionCommands: () =>
				this.enabledExtensionsValue.flatMap((extension) => {
					const wire = extensionCommandWire(extension);
					return wire?.ex === undefined
						? []
						: [{ repository: wire.repository, name: wire.name, ex: wire.ex }];
				}),
			settings: () => this.editorSettingsWire(),
			publishSettings: (wire) => {
				toDocument(CHANNELS.editorSettingsChanged, wire);
			},
			setRunSetting: (key, value, language) => {
				this.setRunSetting(key, value, language);
			},
			persistSetting: (key, value, language) =>
				this.persistEditorSetting(key, value, language),
			ask: (request) =>
				shellWindowIfCreated()?.modals.ask(request) ?? Promise.resolve(-1),
			pageWanted: () => {
				this.followPages();
			},
			windowsChanged: (workspaceId) => {
				void this.terminalLayout()
					.list(workspaceId)
					.catch((failure: unknown) =>
						this.report(
							this.noticeOf(errorWire(failure, "エディタのウィンドウの更新")),
						),
					);
			},
			report: (notice) => this.report(notice),
			resolve: (key) => {
				this.resolve(key);
			},
			openLink: async (url, workspaceId) => {
				// A `devhub:` link is a place inside DevHub, never the
				// system's to open (`model/devhubLink.ts`).
				if (isDevhubLink(url))
					throw new Error(`${url} は DevHub の外で開くリンクではありません`);
				await this.openLink(url, { workspaceId, page: workspaceId });
			},
			openFileInBrowser: (workspaceId, path, where) =>
				this.openFileInBrowser(path, where, { workspaceId }),
			trash: (path) => electron.shell.trashItem(path),
			revealInFinder: (path) => {
				electron.shell.showItemInFolder(path);
			},
			fileTreeEntries: () => this.fileTreeCommandsWire(),
			runFileTreeEntry: (workspaceId, repository, id, context) =>
				this.runFileTreeCommand(workspaceId, repository, id, context),
		});
		const uiRunner = new UiRunner({
			open: () => electronRunnerPage(UI_RUNNER_DIRECTORY),
			now: () => Date.now(),
			log: (line) => console.warn(`[ui part runner] ${line}`),
		});
		this.uiRunner = uiRunner;
		const languageServerPackages = new LanguageServerPackages({
			root: join(dirname(stateStore.path), "language-servers"),
			fetcher: (url, init) =>
				electron.net.fetch(
					url,
					init === undefined ? undefined : { headers: { ...init.headers } },
				),
			npm: () =>
				npmProgramHere(join(dirname(stateStore.path), "language-servers")),
			now: () => new Date(),
			log: (line) => console.warn(`[language servers] ${line}`),
		});
		// mason-registry's latest release is asked for at start only when the
		// settings name a package; otherwise at the first need.
		if (
			Object.values(this.config.editor.languageServers).some(
				(server) => server.package !== undefined,
			)
		)
			languageServerPackages.feed.startNow();
		// The settings tree: the person's
		// `editor-settings.toml` under each Workspace's own files; its
		// servers' and its extensions'.
		const editorSettingsFile = this.settings.editorSettingsFile;
		const workspaceSettingsStore = new WorkspaceSettings({
			user: async () => {
				try {
					return await readFile(editorSettingsFile, "utf8");
				} catch (failure: unknown) {
					if ((failure as NodeJS.ErrnoException).code === "ENOENT")
						return undefined;
					throw failure;
				}
			},
			// `--persist` of an extension's setting: the file itself (through
			// a link, its target), as an editor writes it.
			writeUser: (text) => writeFile(editorSettingsFile, text, "utf8"),
			place: (workspaceId) => {
				const workspace = this.coordinator.model.workspace(
					parseWorkspaceId(workspaceId),
				);
				if (workspace === undefined) return Promise.resolve(undefined);
				const folder = this.workspaceInfoWire(workspace).folder;
				const machine = runtimeFor(workspace.location);
				if (workspace.container === undefined)
					return Promise.resolve({ folder, machine });
				// Its servers run in the container: a program is that one's
				// path. Looked up, never opened, by a settings read.
				return heldToolchainFor(workspace).then((toolchain) => {
					const there = toolchain?.paths.toToolchain(folder);
					return {
						folder,
						machine,
						toolchain:
							toolchain === undefined
								? {
										unknown: `${machinePrefix(machine.where).trimEnd()}コンテナが開いていないため、その中のプログラムの場所は調べられません`,
									}
								: there === undefined
									? {
											unknown: `${folder} はコンテナにマウントされていません${machineNote(toolchain.where)}`,
										}
									: {
											runtime: toolchain,
											folder: there,
											paths: toolchain.paths,
										},
					};
				});
			},
			trusted: (place) =>
				this.folderTrust.trusted(place.machine, place.machine.id, place.folder),
			programsCovered: (place, targets, delivered) => {
				const machine = place?.machine ?? localRuntime();
				return this.folderTrust.programsCovered(
					machine,
					machine.id,
					place?.folder,
					targets,
					place?.toolchain === undefined || "unknown" in place.toolchain
						? undefined
						: place.toolchain,
					delivered,
				);
			},
			// What the extensions declare. None runs before they are loaded
			// (`rulesChanged` follows, in `extensionsChanged`); a lock that
			// cannot be read throws, and the store keeps what it last read.
			extensionRules: () =>
				this.#running === undefined
					? { personOnly: [], declared: [] }
					: extensionTreeRules(
							this.#running
								.config()
								.extensions.map((extension) => extension.manifest),
						),
			// settings.toml's own servers': read each time, whatever the lock.
			settingsPersonOnly: () =>
				Object.values(this.settings.config.editor.languageServers).flatMap(
					(server) => server.personOnly,
				),
			log: (line) => console.warn(`[workspace settings] ${line}`),
			// A standing condition per scope: up while it holds, down when mended.
			said: (scope, problems) => {
				const key = `settings-tree:${scope?.workspace ?? ""}`;
				const text = settingsConditionText(scope?.folder, problems);
				if (text === undefined) this.resolve(key);
				else
					this.report({
						key,
						summary: text,
						actions: [this.openSettingsAction],
					});
			},
		});
		this.workspaceSettingsStore = workspaceSettingsStore;
		workspaceSettingsStore.onDidChange((workspaceId, settings, restart) =>
			this.extensionHosts?.workspaceSettingsChanged(
				workspaceId,
				settings,
				restart,
			),
		);
		workspaceSettingsStore.onDidChangePerson((settings) =>
			this.extensionHosts?.personSettingsChanged(settings),
		);
		// The extensions' settings' file layer of every Editor page: each
		// tree as read, a first read too.
		workspaceSettingsStore.onDidRead((workspaceId, settings) => {
			const before = this.settingsTrees.get(workspaceId);
			this.settingsTrees.set(workspaceId, settings);
			if (JSON.stringify(before) !== JSON.stringify(settings))
				this.editors?.publishSettings();
		});
		// Watched as `settings.toml` is (`watchSettingsFile`).
		this.stopWatchingEditorSettings = watchSettingsFile(
			editorSettingsFile,
			() => workspaceSettingsStore.checkUser(),
		);
		const extensionStorage = new ExtensionStorage(
			join(dirname(stateStore.path), "extensions", "storage"),
			(repository, workspace, key) => {
				if (
					repository === REVIEW_EXTENSION &&
					key === REVIEW_IMPORT_KEY &&
					workspace !== undefined
				)
					void settleReviewImports(reviewMigration, workspace);
			},
		);
		// The Review tab's `review.json`, converted once (`docs/review.md`):
		// no part reads or writes storage until it is.
		const reviewMigration = {
			userData: dirname(stateStore.path),
			storage: extensionStorage,
			git: async (machine: string, folder: string, args: readonly string[]) =>
				runGit(await this.gitCommand(runtimeById(machine as RuntimeId)), args, {
					cwd: folder,
				}),
			log: (line: string) => console.error(`[review] ${line}`),
			said: (text: string) =>
				this.report(
					this.noticeOf(withDetail(errorWireAt("persistence_degraded"), text)),
				),
		};
		const reviewConverted = convertReviewFile(reviewMigration).then(
			// Not waited for: it runs git on each folder's machine, which may
			// be out of reach.
			() => void settleReviewImports(reviewMigration),
			(failure: unknown) =>
				reviewMigration.said(
					`review.json を Review 拡張の保存先に変換できませんでした (${failureText(failure)})。ファイルは残し、次の起動でまた変換します`,
				),
		);
		const extensionServices = new ExtensionServices({
			settings: workspaceSettingsStore,
			secrets: new ExtensionSecrets(this.secretResolver, this.secrets, () =>
				this.secretsChanged(),
			),
			storage: {
				get: async (...args) => {
					await reviewConverted;
					return extensionStorage.get(...args);
				},
				set: async (...args) => {
					await reviewConverted;
					return extensionStorage.set(...args);
				},
			},
			workspaces: () => this.extensionWorkspaces(),
			places: async (workspaceId) => {
				const workspace = this.coordinator.model.workspace(
					parseWorkspaceId(workspaceId),
				);
				if (workspace === undefined)
					throw new Error(`ワークスペース ${workspaceId} はもう開いていません`);
				return {
					info: this.workspaceInfoWire(workspace),
					machine: runtimeFor(workspace.location),
					toolchain: await toolchainFor(workspace),
				};
			},
			theme: () => themePublicationIfInstalled()?.current(),
			font: () => this.editorFont(),
			nameOf: (repository) =>
				this.runningExtensions()
					.config()
					.extensions.find((one) => one.repository === repository)?.manifest
					.name ?? repository,
			showPage: (workspaceId, repository) =>
				this.pageShown(parseWorkspaceId(workspaceId), repository),
			// What an extension says is an event of its own: drawn, and gone
			// with its toast.
			notify: (_repository, name, kind, text) => {
				// The extension's words are the sentence; whose they are is
				// under it. An info is one line: the words alone.
				this.report(
					kind === "error"
						? { summary: text, detail: `拡張機能 ${name} からの通知です。` }
						: { summary: text, level: "info" },
				);
			},
			ask: (request) =>
				shellWindowIfCreated()?.modals.ask(request) ?? Promise.resolve(-1),
			agentBeside: (workspaceId) => this.agentBesideIn(workspaceId),
			agentsOf: (workspaceId) =>
				(
					this.coordinator.model.workspace(parseWorkspaceId(workspaceId))
						?.agents ?? []
				).map((agent) => ({ id: agent.id, name: agent.displayName })),
			workspaceOfAgent: (agentId) => {
				const id = parseAgentId(agentId);
				if (this.isOrchestratorAgent(id)) return undefined;
				return this.coordinator.model.workspaceForAgent(id)?.id;
			},
			sendToAgent: (agentId, text) => {
				// A task's agent: the task's primary member, by the master's
				// words' one path (`sendFromExtension`), whichever agent of it
				// the page had beside it.
				if (this.orchestrator?.sendFromExtension(agentId, text) === true)
					return;
				if (
					agents()?.queueInjection(
						parseAgentId(agentId),
						text,
						"extension",
						false,
					) === undefined
				)
					throw new Error(
						"DevHub のエージェントはまだ動いていません。少ししてからやり直してください。",
					);
			},
			openInEditor: (workspaceId, path, at, reveal, split) =>
				this.openForExtension(
					parseWorkspaceId(workspaceId),
					path,
					at,
					reveal,
					split,
				),
			writeClipboard: (text) => electron.clipboard.writeText(text),
			readClipboard: () => electron.clipboard.readText(),
			openExternal: (url) => openOutside(url, "an extension's browser.open"),
			pickElement: (workspaceId, title) => {
				if (this.browsers === undefined)
					throw new Error(
						"DevHub のブラウザはまだ動いていません。少ししてからやり直してください。",
					);
				return this.browsers.comments.pickFor(workspaceId, title);
			},
			openDevhubLink: (url) =>
				followForExtension(
					url,
					(link) => this.openDevhubUrl(link),
					(error) => {
						this.noteFailure(error);
					},
				),
			runTerminal: (workspaceId, argv, options) =>
				this.runExtensionTerminal(workspaceId, argv, options),
			runPane: (words) => this.panes().runWords("pane", words, PERSON),
			attachContainer: (workspaceId, ref) =>
				this.attachContainerRef(workspaceId, ref),
		});
		this.extensionHosts = new ExtensionHosts({
			channel: electronChannel,
			launchUiHost: electronUiHost,
			extensions: {
				config: () => this.runningExtensions().config(),
				deliver: (repository, place) =>
					this.runningExtensions().deliver(repository, place),
				runUi: async (repository, port) => {
					const extension = this.runningExtensions()
						.config()
						.extensions.find((one) => one.repository === repository);
					if (extension === undefined) {
						throw new Error(`${repository} は動かせる拡張ではありません`);
					}
					await uiRunner.run(await uiPartStart(extension), port);
				},
				service: (params) => extensionServices.call(params),
				paths: (workspace, paths, to) =>
					extensionServices.paths(workspace, paths, to),
				uiHostGone: (reason) => uiRunner.endAll(reason),
			},
			places: async (workspaceId) => {
				const workspace = this.coordinator.model.workspace(
					parseWorkspaceId(workspaceId),
				);
				if (workspace === undefined)
					throw new Error(`ワークスペース ${workspaceId} はもう開いていません`);
				return {
					info: this.workspaceInfoWire(workspace),
					machine: runtimeFor(workspace.location),
					toolchain: await toolchainFor(workspace),
				};
			},
			hostProgram: hostProgramOn(localRuntime().id),
			hostDigest: () => appHostScript().then((script) => script.sha256),
			uiNode: () => localRuntime().nodeProgram(),
			packages: languageServerPackages,
			workspaceSettings: (workspaceId) =>
				workspaceSettingsStore.state(workspaceId),
			personSettings: () => workspaceSettingsStore.personState(),
			runSettings: () => this.runSettingValues(),
			setRunSetting: (key, value, language) => {
				this.setRunSetting(key, value, language);
			},
			programsCovered: (workspaceId, targets, where, delivered) =>
				workspaceSettingsStore.programsCovered(
					workspaceId,
					targets,
					where,
					delivered,
				),
			serverProblems: (workspaceId, source, problems) =>
				workspaceSettingsStore.serverProblems(workspaceId, source, problems),
			devhubVersion: electron.app.getVersion(),
			languageServers: (_workspace, roles, place, installed) =>
				languageServersWire(
					this.config.editor,
					roles,
					place,
					languageServerPackages,
					installed,
					this.settledInstalls,
				),
			// Said beside every server while it stands: the servers are those
			// of what DevHub runs on instead.
			settingsRefusal: () => this.settings.refusal,
			now: () => Date.now(),
			log: (line) => console.warn(`[extension hosts] ${line}`),
			failed: (_workspace, message) =>
				this.report(
					this.noticeOf(errorWire(new Error(message), "拡張機能の処理")),
				),
			// A standing notice per Workspace, not an error folded into another's.
			settingsUnread: (workspace, message) => {
				this.stands(`settings-unread:${workspace ?? ""}`, message, {
					summary:
						"ワークスペースの設定を読み取れなかったため、言語サーバーは前の設定のまま動いています。",
					detail: "設定ファイルを直すと、読み直します。",
				});
			},
		});
		themePublicationIfInstalled()?.addSink("the Editor pages", () => {
			this.publishEditorLook();
			return Promise.resolve();
		});
		if (this.editors.refused !== undefined)
			this.report(
				this.noticeOf(
					withDetail(errorWireAt("persistence_degraded"), this.editors.refused),
				),
			);
		// Loaded before any page exists, so a file that would not read is said
		// with the other startup failures. Pruned to the Agents the model has:
		// a draft goes when its Agent does.
		const drafts = AgentDrafts.load(
			join(dirname(stateStore.path), "drafts.json"),
			() => this.modelAgentIds(),
		);
		this.drafts = drafts.drafts;
		if (drafts.refused !== undefined) {
			this.report(
				this.noticeOf(
					withDetail(errorWireAt("persistence_degraded"), drafts.refused),
				),
			);
		}
		const limitResumes = AgentRecords.load(
			join(dirname(stateStore.path), "limit-resumes.json"),
			LIMIT_RESUME_RECORDS,
			() => this.modelAgentIds(),
		);
		this.limitResumes = limitResumes.records;
		if (limitResumes.refused !== undefined) {
			this.report(
				this.noticeOf(
					withDetail(errorWireAt("persistence_degraded"), limitResumes.refused),
				),
			);
		}
		const heldMessages = AgentRecords.load(
			join(dirname(stateStore.path), "held-messages.json"),
			HELD_RECORDS,
			() => this.modelAgentIds(),
		);
		this.heldMessages = heldMessages.records;
		if (heldMessages.refused !== undefined) {
			this.report(
				this.noticeOf(
					withDetail(errorWireAt("persistence_degraded"), heldMessages.refused),
				),
			);
		}
		const injections = AgentRecords.load(
			join(dirname(stateStore.path), "injections.json"),
			INJECTION_RECORDS,
			() => this.modelAgentIds(),
		);
		this.injections = injections.records;
		if (injections.refused !== undefined) {
			this.report(
				this.noticeOf(
					withDetail(errorWireAt("persistence_degraded"), injections.refused),
				),
			);
		}
		// What a DevHub that quit was sending may or may not have arrived: it
		// is not sent again, but said with its words (`unfinishedSends`).
		for (const { agentId, text } of unfinishedSends(this.injections)) {
			this.report({
				summary: `${this.agentCalled(agentId)} への送信中に DevHub が終了したため、メッセージが届いていない可能性があります。`,
				detail: `届いていなければ、もう一度送ってください。\n${text}`,
			});
		}
		// The one trust question, on the modal layer of the window: every
		// Agent waiting to start asks through it, together
		// (`trustBroker.ts`). There is no window-less fallback: the window
		// is made before the controller, and a question with nowhere to be
		// asked is refused with that said.
		let trustSheet: string | undefined;
		const trustBroker: TrustBroker = new TrustBroker(
			{
				open: (review) => {
					const shell = shellWindowIfCreated();
					if (shell === undefined) {
						throw new FolderTrustRefused(
							"DevHub のウインドウが開いていないため、このフォルダを信頼するか確認できません。ウインドウを開いてからエージェントをもう一度開いてください。",
						);
					}
					trustSheet = shell.modals.openWatched(
						{ kind: "trust-review", review },
						() => {
							trustSheet = undefined;
							trustBroker.cancelled(review.batchId);
						},
					);
					// A task whose start now waits on it says so (`trustWait`).
					queueMicrotask(() => this.orchestrator?.publish());
				},
				update: (review) => {
					if (trustSheet === undefined) {
						throw new Error("the trust question has no sheet to update");
					}
					shellWindow().modals.updateModal(trustSheet, {
						kind: "trust-review",
						review,
					});
				},
				close: () => {
					if (trustSheet !== undefined) {
						shellWindowIfCreated()?.modals.closeModal(trustSheet);
					}
					queueMicrotask(() => this.orchestrator?.publish());
				},
			},
			() => randomUUID(),
		);
		this.trustBroker = trustBroker;
		const folderTrust = FolderTrust.load(
			join(dirname(stateStore.path), "folder-trust.json"),
			{
				ask: (request) => trustBroker.ask(request),
				identify: async (runtime, _machine, root) =>
					readFolderIdentity(await this.gitOn(runtime), root),
				workTree: async (runtime, _machine, directory) =>
					readWorkTree(await this.gitOn(runtime), directory),
				probe: (runtime, machine) =>
					machineProbe(runtime, machine, {
						searchPath: this.launchEnvironment["PATH"] ?? "",
						fetchJson: async (url) => {
							const response = await electron.net.fetch(url);
							if (!response.ok)
								throw new Error(`${url} answered ${String(response.status)}`);
							return (await response.json()) as unknown;
						},
					}),
			},
		);
		this.folderTrust = folderTrust.trust;
		// What a Workspace's own files may set, and which programs its
		// servers may run, follow trust (`trustChain`).
		this.folderTrust.onChanged(
			trustChain({
				hosts: () => this.extensionHosts,
				settings: () => this.workspaceSettingsStore,
				failed: (line) => console.error(`[folder trust] ${line}`),
			}),
		);
		for (const line of folderTrust.dropped)
			console.warn(`[devhub] folder trust: ${line}`);
		if (folderTrust.refused !== undefined) {
			this.report(
				this.noticeOf(
					withDetail(errorWireAt("persistence_degraded"), folderTrust.refused),
				),
			);
		}
		const sessionMeta = SessionMetaFile.load(
			join(dirname(stateStore.path), "session-meta.json"),
		);
		this.sessionMeta = new SessionMetaKeeper(sessionMeta.index, {
			agents: () =>
				this.coordinator.model.workspaces.flatMap(
					(workspace) => workspace.agents,
				),
			sessionOf: (agentId) => this.sessionAtClose(parseAgentId(agentId)),
			restore: (agentId, meta, managed) => {
				this.restoreSessionMeta(parseAgentId(agentId), meta, managed);
			},
			profileArgs: (profileId) => this.configuredProfile(profileId)?.args,
		});
		if (sessionMeta.refused !== undefined) {
			this.report(
				this.noticeOf(
					withDetail(errorWireAt("persistence_degraded"), sessionMeta.refused),
				),
			);
		}
		this.registerIpc();
		this.watchConfig();
	}

	//#region lifecycle

	/** Whether the previous run ended cleanly, for the Settings diagnostics. */
	previousExit(): "clean" | "unclean" | "unknown" {
		return this.previousExitValue;
	}

	/** The environment every executable lookup and every child DevHub starts uses. */
	launchEnvironmentValue(): Readonly<Record<string, string | undefined>> {
		return this.launchEnvironment;
	}

	/** What became of the login-shell import that built it. */
	loginEnvironmentValue(): LoginEnvironment {
		return this.loginEnvironment;
	}

	/**
	 * Why an executable could not be found, in terms that name the cause.
	 *
	 * Two facts decide this, and they are learned in different places. One is
	 * that the lookup failed. The other is that the PATH it searched is the
	 * short one DevHub was started with, because the login shell did not answer
	 * in time — a profile slower than `LOGIN_ENVIRONMENT_TIMEOUT_MS` is slow
	 * rather than broken, so this happens on some launches and not others.
	 *
	 * Kept apart they are two small mysteries: an Agent that is "unavailable"
	 * today and fine tomorrow, and a sentence about the environment in a
	 * Settings window nobody had a reason to open. The second fact is the cause
	 * of the first, so it is said in the same breath — and said here, once,
	 * rather than at each place that reports a lookup.
	 */
	private executableMissingMessage(
		resolved: SettingsUnavailableRuntimeWire,
	): string {
		return executableMissingMessage(
			resolved,
			this.loginEnvironment.kind === "failed"
				? loginEnvironmentSummary(this.loginEnvironment)
				: undefined,
		);
	}

	/**
	 * Bring up the terminal and Agent runtimes.
	 *
	 * They are built after the config and the state are loaded, because both
	 * are inputs: which tmux and shell to use, and which socket is in effect,
	 * come from those two files. Agents are built on the terminal runtime,
	 * because an Agent *is* a tmux session — there is one socket, one marker
	 * protocol and one client for both.
	 */
	/**
	 * `loginEnvironment`: the login shell already asked (`bootstrapShell`
	 * starts it as soon as the settings are read, so the shell's start-up
	 * runs while the controller is built); asked here when not given.
	 */
	async startRuntimes(
		userDataPath: string,
		loginEnvironment?: Promise<LoginEnvironment>,
	): Promise<void> {
		this.userDataPath = userDataPath;
		// The command line's history, kept across restarts: one that cannot
		// be read is said and the lines typed now start a new one.
		try {
			this.commandLineHistory = readHistory(historyPath(userDataPath));
			toDocument(CHANNELS.commandLineHistoryChanged, this.commandLineHistory);
		} catch (error) {
			console.error(
				`[devhub] the command line's history could not be read: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		onContainerStarted((started) => {
			this.rememberContainerStarted(started);
		});
		const config = this.config;
		// On a state file that has never existed, the configured socket *is* the
		// effective one: there are no sessions to migrate, so adopting it is the
		// whole of the change. Once a run has owned sessions on a socket, the
		// configured name becomes a request Settings has to apply, because
		// switching silently would abandon them.
		//
		// A non-default profile is the exception, and for the same reason its
		// settings cannot name a socket: its whole purpose is to be a DevHub
		// that shares no tmux server with the other one, so its socket is
		// adopted whether or not this is a first run.
		const profile = activeProfile();
		const configuredSocket = profile.isDefault
			? config.runtimes.tmux_socket_name
			: profile.tmuxSocketName;
		if (
			(this.freshState || !profile.isDefault) &&
			this.state.tmux.transition.kind === "stable" &&
			this.state.tmux.effective_socket_name !== configuredSocket
		) {
			this.state.tmux.effective_socket_name = configuredSocket;
			await this.saveState();
		}
		// The environment is resolved before anything is looked up in it, and
		// once. A DevHub launched from Finder inherits launchd's four-entry PATH,
		// so without this the lookup below would not find the user's tmux, and
		// the terminals and agents launched with it would not find their tools
		// either. One environment, one resolution: what
		// DevHub can find and what a shell inside it can find cannot disagree.
		startupTrace("main:login-env-wait");
		this.loginEnvironment = await (loginEnvironment ??
			resolveLoginEnvironment({
				enabled: config.general.import_login_environment,
			}));
		startupTrace("main:login-env");
		// It lands in DevHub's own process, which is what makes "one
		// environment" true of VS Code's side as well: the workbench windows,
		// the extension host and the `git` an extension runs are children of
		// this process and of nothing DevHub hands out. `startRuntimes` is
		// awaited from `bootstrapShell`, which the entry point awaits before
		// `CodeApplication.startup()`, so none of them exists yet.
		establishChildEnvironment(this.loginEnvironment);
		// An import that did not happen is a PATH without the person's tools
		// for everything DevHub runs (`gh`, `git`, an Agent's commands, a
		// language server), so it is said where the person looks, with what
		// DevHub fell back to — not only in a Settings window nobody had a
		// reason to open. A later run that imports clears it.
		this.stands(
			"login-environment",
			this.loginEnvironment.kind === "failed"
				? loginEnvironmentSummary(this.loginEnvironment)
				: undefined,
			{
				summary: loginEnvironmentStatus(this.loginEnvironment),
				detail:
					"シェルの設定ファイルを直してから DevHub を再起動してください。取り込むかどうかは 設定 ▸ 一般 ▸ 環境 の「ログインシェル」で切り替えられます。",
				actions: [this.openSettingsAction],
			},
		);
		// Nothing is resolved here any more. Which `tmux` and which shell a
		// Workspace's terminals run is a question about that Workspace's
		// machine, so it is asked on that machine, once, when its adapter is
		// built (`terminalRuntimes.ts`) — and the Settings window asks its own
		// for this Mac, which is what that window is about.
		this.ptyHost = new PtyHostClient({ launch: electronPtyHostLauncher });
		// Started now, while the pages load: every launch with a Workspace
		// open attaches a terminal through it first thing.
		this.ptyHost.warm();
		this.terminalsWiring = wireTerminals({
			ptyHost: this.ptyHost,
			settings: this.settings,
			effectiveSocketName: this.state.tmux.effective_socket_name,
			// Not for talking to: it is what tags the directory DevHub owns on
			// every *other* machine, so that two profiles reaching one host stay
			// apart. See `remoteCliBinDirectory`.
			controlSocketPath: controlSocketPath(userDataPath),
			owner: devhubOwner(join(userDataPath, OWNER_FILE), (sentence) => {
				console.error(`[devhub] ${sentence}`);
				this.stands("devhub-owner", sentence, {
					summary:
						"DevHub の識別情報を読み取れなかったため、作り直しました。以前のターミナルとエージェントのセッションは、動いたまま残っています。",
				});
			}),
			// What the state names, as the sweep reads it: a session from
			// before owners in one of these is this DevHub's.
			named: () =>
				sweepAccounting(
					this.coordinator.model.workspaces,
					this.coordinator.launchingAgents(),
					heldAgentIds(this.state),
				),
			installDevhubCommand: (host) => this.installDevhubCommand(host),
			reportAnomaly: (failure, what) =>
				this.report(this.noticeOf(errorWire(failure, what))),
			model: () => this.coordinator.model,
			// A pane's terminal laid out before its PTY is made (`placed`).
			made: (target) =>
				target.kind === "page"
					? this.terminalLayout().made("terminal", target.pageId)
					: Promise.resolve(false),
			onServerLost: (machine, reason) => {
				this.terminalLayout().serverLost(
					this.coordinator.model.workspaces
						.filter((workspace) => runtimeIdFor(workspace.location) === machine)
						.map((workspace) => workspace.id),
					reason,
				);
			},
			onPtyEvent: (machine, event) => {
				const onMachine = this.coordinator.model.workspaces
					.filter((workspace) => runtimeIdFor(workspace.location) === machine)
					.map((workspace) => workspace.id);
				if (event.kind === "changed") {
					// Its program, title or folder changed: its pane is called anew.
					this.terminalLayout().relabel(
						onMachine,
						"terminal",
						event.id,
						pageLabel(event.facts),
					);
					return;
				}
				if (event.kind !== "exited") return;
				// A pane's program ended: the layout that holds it takes it
				// out at once (one kept after its program stays, ended).
				this.terminalLayout().exited(
					onMachine,
					"terminal",
					event.id,
					(failure) => {
						this.report(
							this.noticeOf(
								errorWire(failure, "終了したターミナルを閉じる処理"),
							),
						);
					},
				);
			},
		});
		const terminalsWiring = this.terminalsWiring;
		const terminalRuntimes = terminalsWiring.runtimes;
		// The theme, before any tmux server is brought up: a server is started
		// with it, and told again on every change after (`themePublication.ts`).
		this.publishTerminalTheme();
		themePublicationIfInstalled()?.addSink("tmux", () =>
			terminalRuntimes.publishThemeEnvironment(),
		);
		const skill = this.writeAgentSkill(userDataPath);
		const orchestratorSkill = this.writeOrchestratorSkill(userDataPath);
		this.sweepOrchestratorCharters(userDataPath);
		this.publishUnusableProfiles(this.config);
		this.startOrchestratorService(userDataPath);
		this.startGroups();
		this.tokenUsage = this.startTokenUsage(userDataPath);
		const engine =
			process.env["DEVHUB_CONVERSATIONS_IN_MAIN"] === "1"
				? undefined
				: new EngineClient({
						launch: electronEngineLauncher,
						settings: () => ({
							limitResume: limitResumeSettingsOf(this.settings.config),
							cacheKeep: cacheKeepSettingsOf(this.settings.config),
						}),
					});
		this.conversationEngine = engine;
		const apiBilling = AgentRecords.load(
			join(dirname(this.stateStore.path), "claude-backend.json"),
			API_BILLING_RECORDS,
			() => this.modelAgentIds(),
		);
		this.apiBilling = apiBilling.records;
		if (apiBilling.refused !== undefined) {
			this.report(
				this.noticeOf(
					withDetail(errorWireAt("persistence_degraded"), apiBilling.refused),
				),
			);
		}
		const accountRecords = this.loadAccountRecords(
			join(dirname(this.stateStore.path), "claude-accounts.json"),
		);
		this.accountRecords = accountRecords.records;
		if (accountRecords.refused !== undefined) {
			this.report(
				this.noticeOf(
					withDetail(
						errorWireAt("persistence_degraded"),
						accountRecords.refused,
					),
				),
			);
		}
		const restartAgent = async (agentId: string) => {
			await (
				await this.requireAgentWiring().conversations.of(agentId as AgentId)
			).restart();
		};
		const goOnAgent = async (agentId: string) => {
			await (
				await this.requireAgentWiring().conversations.of(agentId as AgentId)
			).command({
				kind: "send",
				text: this.config.agents.resume_after_limit_message,
				images: [],
				origin: "after-limit",
			});
		};
		const switchNotice = (text: string) =>
			this.report(
				this.noticeOf(withDetail(errorWireAt("api_billing_switched"), text)),
			);
		this.claudeAccounts = new ClaudeAccounts({
			accounts: () => this.resolvedClaudeAccounts(),
			weeklyPercent: () => this.config.claude.api_switch_weekly_percent,
			records: accountRecords.records,
			files: localSessionFiles,
			restart: restartAgent,
			goOn: goOnAgent,
			now: () => Date.now(),
			log: (line) => console.log(`[devhub] ${line}`),
			notice: switchNotice,
			changed: () => this.publishSnapshot(),
		});
		this.apiKeys = new ApiKeyPool({
			claude: () => this.config.claude,
			readable: (source) => this.keyProbe.readable(source),
			now: () => Date.now(),
			log: (line) => console.log(`[devhub] ${line}`),
		});
		const claudeAccounts = this.claudeAccounts;
		const apiKeys = this.apiKeys;
		const keyHint = () =>
			addKeyHint(apiKeys.source() ?? apiKeySource(this.config.claude.api_keys));
		this.apiFallback = new ClaudeBilling({
			settings: () => ({
				enabled: this.config.claude.api_switch,
				source: apiKeys.source(),
				apiBeforeExtraUsage: this.config.claude.api_before_extra_usage,
				fiveHour: this.config.claude.api_switch_five_hour,
				...(keyHint() === undefined ? {} : { keyHint: keyHint()! }),
			}),
			keyReadable: (source) => this.keyProbe.readable(source),
			keyRefused: () => {
				this.keyProbe.invalidate();
			},
			records: apiBilling.records,
			periods: jsonFile<readonly ApiPeriod[]>(
				join(dirname(this.stateStore.path), "api-periods.json"),
				[],
				(value) => {
					if (!Array.isArray(value))
						throw new JsonShapeRefused("API の期間のリストではありません");
					return value as readonly ApiPeriod[];
				},
				"API の期間は空から始めます",
				(sentence) => {
					this.report(
						this.noticeOf(
							withDetail(errorWireAt("persistence_degraded"), sentence),
						),
					);
				},
			),
			restart: async (agentId) => {
				await (
					await this.requireAgentWiring().conversations.of(agentId as AgentId)
				).restart();
			},
			goOn: async (agentId) => {
				await (
					await this.requireAgentWiring().conversations.of(agentId as AgentId)
				).command({
					kind: "send",
					text: this.config.agents.resume_after_limit_message,
					images: [],
					origin: "after-limit",
				});
			},
			subscriptionBack: (since) => this.claudeSubscriptionBack(since),
			// The hard monthly limit on DevHub's tracked spend: 0, reached, or
			// no credit left, no API.
			apiAllowance: () =>
				apiAllowance(
					this.config.claude.api_monthly_limit_usd,
					this.apiSpend.current(),
				),
			creditExhausted: () => {
				if (this.apiSpend.exhausted) return;
				this.apiSpend.creditExhausted();
				console.log(
					"[devhub] [claude-billing] the API refused a request: the credit balance is too low",
				);
				this.usageLimitsChanged(this.usageLimits.wire());
			},
			extraUsageRemains: () =>
				extraUsageRemains(
					this.usageLimits.wire().clis.find((one) => one.cli === "claude")
						?.extraUsage,
				),
			now: () => Date.now(),
			log: (line) => console.log(`[devhub] ${line}`),
			notice: (text) =>
				this.report(
					this.noticeOf(withDetail(errorWireAt("api_billing_switched"), text)),
				),
			changed: () => this.publishSnapshot(),
		});
		const apiFallback = this.apiFallback;
		/** Agents being moved to the next API key now. */
		const keySwitching = new Set<string>();
		// How every program started with a profile gets its secrets
		// (`secretLaunch.ts`).
		installSecretResolver(this.secretResolver);
		// The ssh-agent sockets of the Agents on this machine that ran on
		// through the last quit listen again (`SshSecrets.resume`).
		this.sshSecrets?.resume(
			this.coordinator.model.workspaces
				.filter((workspace) => runtimeIdFor(workspace.location) === "local")
				.flatMap((workspace) => workspace.agents.map((agent) => agent.id)),
		);
		this.agentWiring = wireAgents({
			claudeAccount: (agentId, profile) =>
				claudeAccounts.manages({ machine: "local", profile })
					? claudeAccounts.accountOf(agentId, profile)
					: undefined,
			claudeLaunchEnv: (agentId, profile, session) =>
				claudeAccounts.launchEnv(
					{
						agentId,
						machine: "local",
						profile,
						name: this.accountAgentName(agentId),
					},
					session,
				),
			startsOnApi: (agentId) => {
				this.noteClaudeWindows();
				// An account with room comes before the API key.
				if (claudeAccounts.enabled && !claudeAccounts.allOut()) return false;
				if (!apiFallback.exhausted()) return false;
				apiFallback.startedOnApi(agentId);
				return true;
			},
			claudeBackend: async (agentId) => {
				// On API only while its key can be read now: otherwise it starts
				// on the CLI, with the one notice (`launchesOnApi`).
				if (
					apiKeys.source() === undefined ||
					!apiFallback.launchesOnApi(agentId)
				)
					return undefined;
				const key = apiKeys.launch(agentId);
				if (key === undefined) return undefined;
				// Resolved now and handed over in a file the bridge reads and
				// deletes (`sdkBridgeMain.ts`): one that cannot be read starts
				// the CLI instead, and the probe asks again.
				let keyFile: string;
				try {
					const value = await this.secretResolver.resolve(
						key,
						`${this.agentDisplayName(agentId)} の API キー`,
					);
					keyFile = await placeSecret(
						localRuntime(),
						`${agentId}.ANTHROPIC_API_KEY`,
						value,
					);
				} catch (error: unknown) {
					this.keyProbe.invalidate();
					apiFallback.keyRefused(agentId);
					console.log(
						`[devhub] [claude-billing] ${agentId} starts on the CLI: ${failureText(error)}`,
					);
					return undefined;
				}
				const fallback = this.backendFallbackPath(agentId);
				return {
					electron: process.execPath,
					script: sdkBridgeScript(APP_ROOT),
					keyFile,
					...(fallback === undefined ? {} : { fallback }),
				};
			},
			observeBilling: (agent) => {
				this.noteClaudeWindows();
				// Its bridge could not read the key and runs the CLI instead.
				const fallback = this.backendFallbackPath(agent.agentId);
				if (fallback !== undefined && existsSync(fallback)) {
					try {
						unlinkSync(fallback);
					} catch {
						// Gone already: it was seen.
					}
					apiFallback.keyRefused(agent.agentId);
				}
				if (apiFallback.onApi(agent.agentId)) {
					// No credit on its key: the next key of the pool, if any.
					if (agent.creditStop === true && !keySwitching.has(agent.agentId)) {
						if (apiKeys.refused(agent.agentId) === "next") {
							keySwitching.add(agent.agentId);
							void (async () => {
								try {
									await restartAgent(agent.agentId);
									switchNotice(
										`${agent.name} は次の API キー（「${apiKeys.labelOf(agent.agentId) ?? "?"}」）で続行します: 前のキーのクレジットが残っていません。`,
									);
									await goOnAgent(agent.agentId);
								} catch (error: unknown) {
									console.log(
										`[devhub] [api-keys] ${agent.agentId} could not be moved to the next key: ${error instanceof Error ? error.message : String(error)}`,
									);
								} finally {
									keySwitching.delete(agent.agentId);
								}
							})();
							return;
						}
					}
					if (keySwitching.has(agent.agentId)) return;
					apiFallback.observe(agent);
					return;
				}
				if (
					agent.profile !== undefined &&
					!claudeAccounts.observe({ ...agent, profile: agent.profile })
				)
					return;
				apiFallback.observe(agent);
			},
			...(engine === undefined ? {} : { engine }),
			// This Mac's skill is written at startup; another machine's is
			// written there with its `devhub` command, when its terminal
			// launcher is installed (`RemoteShellRuntime.terminalLauncher`).
			devhubSkill: async (machine) =>
				machine === "local"
					? skill
					: (
							await this.terminalLauncherFor(runtimeById(machine)).catch(
								() => undefined,
							)
						)?.skill,
			// The orchestrator alone, and only here: its root is a folder on
			// this Mac (`orchestrator start`).
			// …and its forks (`orchestrator/forks.ts`), so a fork's tools and
			// system prompt are the orchestrator's: its prompt cache is theirs.
			// One charter for all of them (`orchestratorCharter.ts`).
			orchestratorSkill: (machine, agentId) => {
				if (machine !== "local" || orchestratorSkill === undefined)
					return undefined;
				if (
					!this.isOrchestratorFork(agentId) &&
					!this.isOrchestratorAgent(agentId)
				)
					return undefined;
				return orchestratorLaunchSkill(
					{
						...orchestratorSkill,
						...(this.orchestratorFreshRole(agentId) === undefined
							? {}
							: { role: this.orchestratorFreshRole(agentId)! }),
						...(this.config.orchestrator.worker_guide === undefined
							? {}
							: { workerGuide: this.config.orchestrator.worker_guide }),
					},
					userDataPath,
				);
			},
			sessionContext: (agentId) => this.sessionContextOf(agentId),
			// DevHub's ssh-agent and askpass, for an Agent on this machine.
			sshEnvironment: (machine, agentId) =>
				machine === "local"
					? this.sshSecrets?.agentEnvironment(agentId)
					: undefined,
			recordedSession: (agentId) => this.recordedSessionOf(agentId),
			ptys: tmuxPtyServers((machine) =>
				terminalRuntimes.for(runtimeById(machine)),
			),
			model: () => this.coordinator.model,
			machineOf: (workspaceId) => this.machineOf(workspaceId),
			machineRuntime: (machine) => runtimeById(machine),
			report: (said) => {
				this.report(said);
			},
			clientVersion: electron.app.getVersion(),
			profileTag: remoteProfileTag(controlSocketPath(userDataPath)),
			settings: this.settings,
			limitResumes: this.limitResumes,
			heldMessages: this.heldMessages,
			injections: this.injections,
			folderTrust: this.folderTrust,
			listingContext: (runtime, root, kind) =>
				this.listingContext(runtime, root, kind),
			signInOf,
			startChanged: (_agentId, machine) => {
				void this.reconcileAgentsOn(machine);
			},
			ptysHeard: (machine) => this.terminalsWiring?.machines.heard(machine),
			ptysListed: (machine, ids) => {
				this.terminalsWiring?.machines.listed(machine, ids);
			},
			locateProfile: async (machine, profile) => {
				if (posix.isAbsolute(profile.command)) return profile;
				const resolved = await runtimeById(machine).resolveProgram(
					profile.command,
					this.launchEnvironment["PATH"] ?? "",
				);
				if (resolved.kind === "unavailable")
					throw new ProfileUnavailable(this.executableMissingMessage(resolved));
				return profile.withCommand(resolved.value);
			},
		});
		const agentWiring = this.agentWiring;
		// Dictation into the GUI Agent composer: the bundled recogniser, if
		// this build has one, the model voice input downloads once it is
		// turned on, and macOS's microphone permission.
		const programs = locateWhisper(whisperCandidates(APP_ROOT, process.env));
		const modelDirectory = voiceModelDirectory(userDataPath);
		const home = homedir();
		this.voiceSetup = new VoiceSetup({
			pins: voiceModelPins(devhubProduct().whisperModels),
			directory: modelDirectory,
			displayDirectory: modelDirectory.startsWith(`${home}/`)
				? `~${modelDirectory.slice(home.length)}`
				: modelDirectory,
			recogniser: programs !== undefined,
			override: (pin) => overrideModel(programs, pin.file),
			settings: {
				read: () => this.config.voice,
				write: async (voice) => {
					const loaded = this.settings.editing();
					await this.settings.save(loaded.revision, {
						...loaded.config,
						voice,
					});
					// Written here, not by the Settings window: it is told.
					publishSettingsSnapshot();
				},
			},
			ask: async (consent) =>
				(await shellWindow().modals.choose({
					kind: "voice-consent",
					consent,
				})) === 0,
			// Chromium's network stack: the Mac's proxy settings and certificates.
			fetch: (url, init) =>
				electron.net.fetch(url, {
					headers: init.headers,
					signal: init.signal,
				}),
		});
		registerVoiceIpc({
			pageIpc: pageIpc(),
			pages: () => [shellDocument()],
			settingsPage: settingsWindowContents,
			programs,
			setup: this.voiceSetup,
			microphone: {
				status: () =>
					electron.systemPreferences.getMediaAccessStatus("microphone"),
				ask: () => electron.systemPreferences.askForMediaAccess("microphone"),
			},
		});
		this.conversationWork = registerConversationIpc({
			pageIpc: pageIpc(),
			// `/resume` gives an Agent with no name of its own the name the
			// session it goes on with was given.
			conversations: {
				...agentWiring.conversations,
				resume: async (agentId, session) => {
					await agentWiring.conversations.resume(agentId, session);
					await this.sessionResumedIn(agentId, session);
				},
			},
			drafts: this.drafts,
			...(engine === undefined ? {} : { pagePorts: enginePagePorts(engine) }),
			page: () => shellDocument(),
			// A continue of an Agent that is not idle is a question first
			// (`Coordinator.askAbout`), and the button that asked cannot draw
			// it: it goes to the one sheet a stop's question goes to.
			continueIn: (agentId, presentation, session) =>
				this.continueAgentIn(agentId, presentation, session),
			// `/restart`: the question, when there is one, goes to the same
			// sheet as the Sidebar's Restart Session and the chord's.
			restart: (agentId) => this.requestRestartAgent(agentId),
			// The profile picker: the same restart from another profile of
			// its CLI, asked about on the same sheet.
			profileChoices: (agentId) => this.agentProfileChoices(agentId),
			switchProfile: (agentId, profileId) =>
				this.requestSwitchProfile(agentId, profileId),
			// `/resume` on another worktree's session: there, in a new Agent.
			resumeElsewhere: (agentId, session) =>
				this.resumeAgentSessionElsewhere(agentId, session),
			terminalSession: (agentId) => agentWiring.terminalSession(agentId),
			// 「API で続ける」/「待つ」 on an Agent Claude's 5-hour limit stopped.
			answerApiAsk: (agentId, choice) => {
				this.apiFallback?.answer(agentId, choice);
				this.publishSnapshot();
			},
			resolvePaths: (agentId, cwd, paths) =>
				resolveInFolders(
					runtimeById(this.agentMachine(agentId)),
					cwd,
					this.conversationFolders(agentId),
					paths,
				),
			readEmbedFile: (agentId, path) =>
				readEmbedFile(runtimeById(this.agentMachine(agentId)), path),
			embedSignature: (agentId, path) =>
				embedSignature(runtimeById(this.agentMachine(agentId)), path),
			openFile: (agentId, path, selection, over) =>
				this.openFromConversation(agentId, path, selection, over),
			cliDefaults: (agentId) => {
				const kind = this.coordinator.model.agent(agentId)?.profile.kind;
				if (kind === undefined || !isCliName(kind)) return undefined;
				return cliDefaultsOf(
					kind,
					this.agentProfileArgs(agentId),
					this.config.agents[kind],
				);
			},
			// A default is DevHub's: `[agents.<cli>]` in `settings.toml`.
			setCliDefault: async (agentId, which, value) => {
				const kind = this.coordinator.model.agent(agentId)?.profile.kind;
				if (kind === undefined || !isCliName(kind))
					throw new Error(
						"DevHub から既定を設定できるのは Claude Code か Codex のエージェントだけです",
					);
				const loaded = this.settings.editing();
				await this.settings.save(loaded.revision, {
					...loaded.config,
					agents: {
						...loaded.config.agents,
						[kind]: { ...loaded.config.agents[kind], [which]: value },
					},
				});
				publishSettingsSnapshot();
			},
			// The person's own words to an Agent: the orchestrator watches them.
			personSent: (agentId) => this.orchestrator?.personSent(agentId),
		});
		// The Sidebar's usage-limits readout, from what the GUI Agents report
		// as well as from the background readers (`startUsageReaders`).
		const usageLimits = usageLimitsListener(
			this.usageLimits,
			(agentId) => this.coordinator.model.agent(agentId)?.profile.kind,
			(limits) => this.usageLimitsChanged(limits),
		);
		const usageOf = (agentId: AgentId, usage: Usage) =>
			usageLimits(agentId, 0, { type: "usage", usage });
		this.agentWiring.conversations.registry.onUsage(usageOf);
		engine?.onUsage(usageOf);
		// The session each GUI Agent's CLI names, when it names it.
		const sessionNamed = (agentId: AgentId, session: string) => {
			this.sessionNamed(agentId, session);
		};
		this.agentWiring.conversations.registry.onSession(sessionNamed);
		engine?.onSession(sessionNamed);
		// Everything restored from the state file describes the previous run,
		// and the sessions on the socket are what is left of it. Nothing has to
		// be told which session belongs where: each carries its own workspace
		// and Agent id in its markers, so restoring a row is finding its
		// session again. What is left over is swept once, here, because a
		// session no row can show is a process nobody can reach — on every
		// machine DevHub has ever owned sessions on, which is more than the
		// machines it still has Workspaces on. See `sessionSweep.ts`.
		this.sessionSweeper = new SessionSweeper({
			adapterFor: (machine) => terminalRuntimes.for(runtimeById(machine)),
			opensQuietly: async (machine) => {
				const runtime = runtimeById(machine);
				return runtime instanceof SshRuntime ? runtime.openQuietly() : true;
			},
			hostFilesFor: (machine) =>
				agentHostFiles(
					runtimeById(machine),
					remoteProfileTag(controlSocketPath(userDataPath)),
				),
			accounted: () =>
				sweepAccounting(
					this.coordinator.model.workspaces,
					this.coordinator.launchingAgents(),
					heldAgentIds(this.state),
				),
			workspaceMachines: () => this.workspaceMachines(),
			remembered: () => this.state.session_machines,
			forget: (machine) => {
				this.state.session_machines = this.state.session_machines.filter(
					(remembered) => remembered !== machine,
				);
				void this.saveState();
			},
			// One standing notice per machine, gone once a sweep of it
			// finishes: a host that stays away is said once, not per try.
			// Another DevHub's sessions (a second Mac on the host, another
			// profile) are its own business: said on the log. One from before
			// owners that this model does not name is a leftover nobody will
			// close: said to the person, with how to end it.
			strays: (machine, sessions, personCommand) => {
				if (sessions.length > 0)
					console.info(
						`[devhub] sweep: ${machine}: left running ${String(sessions.length)} session(s) this DevHub did not make and does not name: ${sessions.map((one) => `${one.record.sessionName} (${one.owner === undefined ? "from before owners" : `owner ${one.owner}`})`).join(", ")}`,
					);
				const leftovers = sessions.filter((one) => one.owner === undefined);
				if (leftovers.length === 0) this.resolve(`strays:${machine}`);
				else {
					// Which sessions, and how to look at one or end it from a
					// terminal, are the technical detail: not a sentence.
					const names = leftovers.map((one) => one.record.sessionName);
					const first = `=${names[0]!}`;
					this.report({
						key: `strays:${machine}`,
						// A fact to know: nothing failed.
						level: "info",
						summary: `${machine} に、どのワークスペースにも属さない以前のセッションが ${String(leftovers.length)} 個残っています。`,
						detail:
							"中で動いているものがあるかもしれないため、DevHub は閉じません。不要なら、そのマシンのターミナルで終了してください。",
						technical: [
							names.join(", "),
							personCommand(["attach-session", "-t", first]),
							personCommand(["kill-session", "-t", first]),
						].join("\n"),
					});
				}
			},
			postponed: (machine, reason) => {
				this.stands(`sweep:${machine}`, reason, {
					summary: `${machine} に接続できないため、不要になったセッションを閉じられませんでした。`,
					detail: `${machine} に次に接続できたときに、DevHub が閉じます。`,
				});
			},
		});
		// Before the sweep, not after: a machine that answers is one this run
		// owns sessions on, and a crash between the sweep and the first save
		// must not be what makes DevHub forget where they are.
		startupTrace("main:wired");
		// No call that starts one of DevHub's own sessions outlives a
		// restart: every such row the state brought back is closed, and from
		// then on every one whose close did not finish.
		this.reapOwnSessions("startup");
		this.ownSessionReaper ??= setInterval(() => {
			this.reapOwnSessions("pass");
		}, OWN_SESSION_REAP_MS);
		await this.saveState();
		this.stopHearingReconnections = onRuntimeConnected((machine) => {
			this.machineConditions.connected(machine);
			this.sessionSweeper?.machineCameBack(machine);
		});
		// The sweep is on nobody's way to a window, and the pages wait for
		// `startRuntimes`: it runs on while they load. It only closes what
		// nothing accounts for, so a terminal attaching meanwhile (to its
		// Workspace's session) is never what it closes; and on a launch that
		// remembers an SSH host it asks that host too, which is a connection.
		// It asks the same tmux server the first terminal does, so it waits
		// for that terminal to be drawn (`launchMilestones.ts`). A remembered
		// host no Workspace is on is not connected to (`sessionSweep.ts`).
		const sweeper = this.sessionSweeper;
		afterFirstTerminal(() => {
			void sweeper.sweepAll().then(
				() => {
					startupTrace("main:swept");
				},
				(error: unknown) => {
					console.error("[devhub] sweep: failed at startup", error);
					this.report(
						this.noticeOf(
							errorWire(
								error,
								"どのエージェントにも属さないセッションを閉じる処理",
							),
						),
					);
				},
			);
		}, SWEEP_WAIT_MS);
		this.startLoops(terminalsWiring, agentWiring);
		this.repositoryStatus.start();
		this.watchForWake();
		this.scratch.start();
	}

	/**
	 * The `/devhub` skill and its launcher, rewritten for this run (see
	 * `agent/devhubSkill.ts`). A skill that cannot be written is said on the
	 * toast and skipped: the Agents start without it.
	 */
	private writeAgentSkill(userDataPath: string): DevhubSkill | undefined {
		const skill = devhubSkillPaths(userDataPath);
		try {
			writeDevhubSkill(skill, launcherScript(launcherRequest(userDataPath)));
			return skill;
		} catch (error) {
			this.report(
				this.noticeOf(
					errorWire(error, "エージェント用スキル /devhub の書き込み"),
					{ retry: () => this.writeAgentSkill(userDataPath) },
				),
			);
			return undefined;
		}
	}

	/**
	 * The `/devhub-orchestrator` skill, rewritten for this run beside
	 * `/devhub` and naming the same launcher (`orchestrator/orchestratorSkill.ts`).
	 * One that cannot be written is said on the toast and skipped.
	 */
	private writeOrchestratorSkill(
		userDataPath: string,
	): OrchestratorSkill | undefined {
		const skill = orchestratorSkillPaths(userDataPath);
		try {
			writeOrchestratorSkill(skill);
			return skill;
		} catch (error) {
			this.report(
				this.noticeOf(
					errorWire(
						error,
						"エージェント用スキル /devhub-orchestrator の書き込み",
					),
					{ retry: () => this.writeOrchestratorSkill(userDataPath) },
				),
			);
			return undefined;
		}
	}

	/**
	 * Remove the orchestrator's charter files no running program was started
	 * with (`sweepCharters`), before any launch: a launch writes its own again.
	 * Every process's command line is read from `ps`; one that cannot be read
	 * sweeps nothing, and says so, as does a file that cannot be removed.
	 */
	private sweepOrchestratorCharters(userDataPath: string): void {
		const what = "どのセッションも使っていない Orchestrator 憲章を削除する処理";
		const since = Date.now();
		// Swept again from the start: a fresh `ps`, and a file removed only
		// if no program was started with it.
		const retry = (): void => {
			this.sweepOrchestratorCharters(userDataPath);
		};
		execFile(
			"/bin/ps",
			["-ww", "-axo", "args="],
			{ maxBuffer: 64 * 1024 * 1024, timeout: 10_000 },
			(error, stdout) => {
				if (error !== null) {
					this.report(this.noticeOf(errorWire(error, what), { retry }));
					return;
				}
				try {
					const { failed } = sweepCharters(
						charterDirectory(userDataPath),
						String(stdout),
						since,
					);
					if (failed.length > 0)
						this.report(
							this.noticeOf(errorWire(new Error(failed.join("; ")), what), {
								retry,
							}),
						);
				} catch (failure: unknown) {
					this.report(this.noticeOf(errorWire(failure, what), { retry }));
				}
			},
		);
	}

	/** Every Agent the model has, by id. */
	private modelAgentIds(): ReadonlySet<string> {
		return new Set(
			this.coordinator.model.workspaces.flatMap((workspace) =>
				workspace.agents.map((agent) => agent.id),
			),
		);
	}

	/**
	 * `claude-accounts.json`. The Agents being launched count: a new Agent's
	 * account is chosen when its CLI starts, before it has a row.
	 */
	private loadAccountRecords(path: string) {
		return AgentRecords.load(path, ACCOUNT_RECORDS, () =>
			this.modelOrLaunchingAgentIds(),
		);
	}

	/** An Agent's name for an account notice; one with no row yet has none. */
	private accountAgentName(agentId: string): string {
		return this.modelAgentIds().has(agentId)
			? this.agentDisplayName(agentId)
			: "新しいエージェント";
	}

	/** `modelAgentIds`, and the Agents being launched, which have no row yet. */
	private modelOrLaunchingAgentIds(): ReadonlySet<string> {
		return new Set([
			...this.modelAgentIds(),
			...this.coordinator.launchingAgents(),
		]);
	}

	/**
	 * Keeps Scratch on today's folder under the `[scratch] daily` this run is
	 * on: at each local midnight, on a wake, and when settings with a
	 * different `daily` are accepted (`settingsAccepted`). Only the identity moves:
	 * yesterday's folder stays open as an ordinary row with its Agents and its
	 * workbench exactly as they were. The launch itself was reconciled before
	 * the model existed (`createAppController`).
	 */
	private readonly scratch: ScratchFollower;

	/** Make `today` Scratch. See `AppModel.adoptScratchDay`. */
	private async adoptScratchDay(today: ScratchDay): Promise<void> {
		await this.dispatchAwaiting({
			type: "adopt_scratch_day",
			workspaceId: today.workspace.id,
			location: today.workspace.location,
			selectedPath: today.workspace.selectedPath,
		});
		if (today.failure !== undefined) {
			await this.dispatchAwaiting({
				type: "workspace_root_unreadable",
				workspaceId: this.coordinator.model.scratchWorkspaceId,
				reason: "root_inaccessible",
			});
			this.report(
				this.noticeOf(
					withDetail(errorWireAt("workspace_unavailable"), today.failure),
				),
			);
		}
	}

	/**
	 * What a sleep does to every connection, answered in one place.
	 *
	 * A suspended Mac leaves an ssh ControlMaster holding a socket whose other
	 * end is long gone, and OpenSSH keeps it for `ControlPersist` — so without
	 * this, waking up buys minutes of rounds that cannot work, against a host
	 * that is in fact reachable. Told to every runtime rather than to the ones
	 * this file thinks are remote (`Runtime.resumed`), because which of them
	 * have a connection to rebuild is theirs to know; and followed by one wake,
	 * so the answer arrives at the next round instead of at the next tick.
	 */
	private watchForWake(): void {
		const wake = (): void => {
			for (const runtime of liveRuntimes()) runtime.resumed();
			this.extensionHosts?.resumed();
			this.loops?.agents.wake();
			// A nightly switch to off whose hour passed in the sleep.
			this.orchestrator?.wake();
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
			snapshot: () => this.snapshot(),
			focusedWindow: () => (settingsWindowIsFocused() ? "settings" : "shell"),
			runCommand: (id) => {
				const host = this.chordHost;
				if (host === undefined)
					throw new Error("the menu runs a command before the keys are wired");
				runCommand(host, id, [], "explicit");
			},
			extensionsAwaiting: () => this.extensionsAwaitingValue,
		});
	}

	/**
	 * A pane of macOS's privacy settings (Files and Folders, Full Disk
	 * Access), in System Settings: the button of a refusal's notice
	 * (`privacyRefusals.ts`). There is no such pane off the Mac, and that
	 * is said.
	 */
	private async openPrivacySettings(pane: PrivacyPane): Promise<void> {
		if (process.platform !== "darwin") {
			this.report({
				level: "info",
				summary: `「${PRIVACY_PANE_NAMES[pane]}」の設定は macOS にだけあります。`,
			});
			return;
		}
		await openOutside(
			PRIVACY_PANE_URLS[pane],
			`「${PRIVACY_PANE_NAMES[pane]}」の設定を開く`,
		);
	}

	/**
	 * `DevHub: Open Log`: main's log (`diagnostics/mainLog.ts`), in whatever
	 * the Mac opens a `.log` file with — Console, unless the person chose
	 * another app.
	 *
	 * Not in a workbench: the log is most wanted when a workbench is the thing
	 * misbehaving (or asleep, and opening one would wake it and write more of
	 * the log being read), a five-megabyte file is not a thing to put in an
	 * editor's history, and Console follows the file as it grows. Settings'
	 * log folder button opens the folder it is in.
	 */
	private async openLog(): Promise<void> {
		const userDataPath = this.userDataPath;
		if (userDataPath === undefined) return;
		const file = mainLogPath(userDataPath);
		// Said before it is opened, so the file exists and ends with this.
		console.log(`[devhub] log: opening ${file}`);
		const failure = await electron.shell.openPath(file);
		if (failure.length === 0) return;
		this.report(
			this.noticeOf(
				withDetail(
					withSummary(
						errorWireAt("file_not_found"),
						"ログを開けませんでした。",
					),
					`${file}: ${failure}`,
				),
				{ retry: () => this.openLog() },
			),
		);
	}

	/**
	 * The import's sheet while it stands: the sites it offered for each
	 * kind, and the answer it waits for (`answerCookieImport`).
	 */
	private cookieSheet:
		| {
				readonly sheet: string;
				readonly importId: string;
				readonly offered: Readonly<Record<ImportKind, ReadonlySet<string>>>;
				readonly settle: (choice: ImportChoice | undefined) => void;
		  }
		| undefined;

	/**
	 * `import_from_browser`: the person's Chrome or Edge cookies into the
	 * kept profile, and its saved passwords into DevHub's login entries
	 * (`devhub://web`), each for the sites they pick it for
	 * (`browser/cookieImport.ts`).
	 * Decrypted values stay in this process, from the store to the profile
	 * and to DevHub's secret store.
	 */
	private async importFromBrowser(): Promise<void> {
		const browsers = this.browsers;
		const platform = process.platform;
		if (!isImportPlatform(platform)) {
			this.report({
				summary:
					"Cookie とパスワードの取り込みは macOS と Linux でだけ使えます。",
			});
			return;
		}
		if (browsers === undefined) {
			this.report({
				summary:
					"DevHub のブラウザがまだ準備できていないため、Cookie とパスワードを取り込めません。",
				detail: "少ししてから、もう一度実行してください。",
			});
			return;
		}
		const cookies = browsers.keptCookies();
		await runBrowserImport({
			platform,
			profiles: () => chromiumProfiles(platform, homedir(), process.env),
			chooseProfile: async (profiles) => {
				const chosen = await shellWindow().modals.ask({
					title: "ブラウザの Cookie とパスワードを取り込む",
					question: "どのプロファイルから取り込みますか？",
					rows: profiles.map((profile) => ({
						label: sourceLabel(profile),
						detail:
							profile.account === undefined
								? profile.directory
								: `${profile.account} · ${profile.directory}`,
					})),
				});
				return typeof chosen === "number" ? profiles[chosen] : undefined;
			},
			readStore: (file) => readCookieStore(file),
			readLogins: (file) => readLoginStore(file),
			chooseSites: ({ source, rows: sites, keyNote }) =>
				new Promise((resolve) => {
					const importId = randomUUID();
					const sheet = shellWindow().modals.openWatched(
						{ kind: "cookie-import", importId, source, sites, keyNote },
						() => {
							if (this.cookieSheet?.importId === importId)
								this.cookieSheet = undefined;
							resolve(undefined);
						},
					);
					this.cookieSheet = {
						sheet,
						importId,
						offered: {
							cookies: new Set(
								sites.filter((row) => row.cookies > 0).map((row) => row.site),
							),
							passwords: new Set(
								sites.filter((row) => row.passwords > 0).map((row) => row.site),
							),
						},
						settle: resolve,
					};
				}),
			keys: (profile) => cookieKeys(profile.browser, platform),
			setCookie: (details) => cookies.set(details),
			flush: () => cookies.flushStore(),
			saveLogins: async (namespace, logins, hint) => {
				const tally = await saveImportedLogins(
					this.credentials.book,
					this.secrets,
					namespace,
					logins,
					hint,
				);
				// Remembered approvals and kept values are of what was.
				if (tally.added + tally.replaced > 0) this.secretsChanged();
				return tally;
			},
			credentialSources: () => this.config.credentials.sources,
			nowSeconds: () => Date.now() / 1000,
			say: (notice) => {
				this.report(notice);
			},
		});
	}

	/**
	 * The import sheet's answer: for each kind, the sites to import it of,
	 * each one the sheet offered that kind for.
	 */
	private answerCookieImport(importId: unknown, choice: unknown): void {
		const open = this.cookieSheet;
		if (open === undefined || open.importId !== importId) {
			throw new Error("there is no cookie import sheet with that id");
		}
		const offered = (kind: ImportKind): string[] | undefined => {
			const sites: unknown =
				typeof choice === "object" && choice !== null
					? (choice as Record<string, unknown>)[kind]
					: undefined;
			return Array.isArray(sites) &&
				sites.every(
					(site): site is string =>
						typeof site === "string" && open.offered[kind].has(site),
				)
				? sites
				: undefined;
		};
		const cookies = offered("cookies");
		const passwords = offered("passwords");
		if (cookies === undefined || passwords === undefined) {
			throw new Error(
				"answerCookieImport takes { cookies, passwords }: for each, sites the sheet offered that kind for",
			);
		}
		this.cookieSheet = undefined;
		// Answered first, so the close that follows settles nothing.
		open.settle({ cookies, passwords });
		shellWindowIfCreated()?.modals.closeModal(open.sheet);
	}

	/**
	 * A question of the person's own act, in the window's quick pick
	 * (`docs/native-picker.md`), never a native box: the row chosen, -1 when
	 * none was (Escape, a click outside, the sheet replaced). Asked with the
	 * row that changes nothing first, so Return as it opens is no harm. With
	 * no window to ask in, nothing is done and that is thrown, for the
	 * caller's report to say.
	 */
	private async askInWindow(request: QuickPickRequestWire): Promise<number> {
		const shell = shellWindowIfCreated();
		if (shell === undefined)
			throw new Error(
				`「${request.title}」を聞くウィンドウがないため、何もしていません。`,
			);
		const answer = await shell.modals.ask(request);
		return typeof answer === "number" ? answer : -1;
	}

	/**
	 * `DevHub: Install 'devhub' command in PATH`: write the launcher
	 * (`cli/install.ts`) and say where it went, or why it went nowhere.
	 *
	 * DevHub's own command rather than a workbench's, because the launcher is
	 * DevHub's and DevHub has no workbench to run a command in. The answer is
	 * a notice, modeless: it is the one sentence the person asked for, and it
	 * may tell them to change their PATH, which they do afterwards.
	 */
	private async installCli(): Promise<void> {
		const userDataPath = this.userDataPath;
		if (userDataPath === undefined) return;
		let message: string;
		try {
			message = installLauncher(launcherRequest(userDataPath)).message;
		} catch (error) {
			this.report(
				this.noticeOf(
					withDetail(
						withSummary(
							errorWireAt("unexpected_failure"),
							`${activeProfile().cliCommandName} コマンドをインストールできませんでした。`,
						),
						failureText(error),
					),
					{ retry: () => this.installCli() },
				),
			);
			return;
		}
		console.log(`[devhub] cli: ${message}`);
		this.report({
			level: "info",
			summary: `'${activeProfile().cliCommandName}' コマンドを PATH にインストール`,
			detail: message,
		});
	}

	/**
	 * `save_clipboard_as_secret`: what `pbpaste | devhub --tell secrets set
	 * <reference>` does, from the window. The reference is asked (again,
	 * saying why, until it is one of DevHub's store or the person cancels);
	 * the value is the clipboard's text, stored through `storeSecret`, so it
	 * is never typed into a field or drawn.
	 */
	private async saveClipboardAsSecret(): Promise<void> {
		const modals = shellWindowIfCreated()?.modals;
		if (modals === undefined) return;
		let typed = `devhub://${MIGRATED_NAMESPACE}/`;
		let problem: string | undefined;
		let ref: DevhubRef | undefined;
		while (ref === undefined) {
			const answer = await modals.ask({
				title: SAVE_CLIPBOARD_AS_SECRET,
				question:
					"コピーしてあるキーを保存する参照 devhub://<名前空間>/<名前>。値は表示しません",
				rows: [],
				input: {
					default: typed,
					...(problem === undefined ? {} : { problem }),
				},
			});
			if (typeof answer !== "string") return;
			typed = answer.trim();
			const parsed = parseDevhubRef(typed);
			if ("problem" in parsed) problem = parsed.problem;
			else ref = parsed;
		}
		const value = await electron.clipboard.readText();
		if (value === "") {
			this.report({
				level: "error",
				summary: `クリップボードが空のため、${ref.uri} には何も保存していません。`,
				detail: "保存するキーをコピーしてから、もう一度実行してください。",
			});
			return;
		}
		const message = await storeSecret(this.secrets, ref, value);
		this.secretsChanged();
		this.report({ level: "info", summary: message });
	}

	/**
	 * Open the Web Inspector on whatever the keyboard is in.
	 *
	 * One DevHub window holds its document and the browsers' pages in it, and
	 * Settings is a window of its own. "The page" therefore names nothing on
	 * its own, so this asks
	 * the same question the focus rule asks and gets the same answer: Settings
	 * when Settings has the keyboard, and otherwise whatever `focusTarget` says
	 * is on screen. Two rules would drift; there is one, and the Inspector opens
	 * on the thing the person is looking at.
	 *
	 * Detached, because a panel docked inside a workbench view would be laid out
	 * inside the rectangle DevHub positions, and the surface would appear to
	 * shrink for reasons nothing on screen explains.
	 */
	private openDeveloperTools(): void {
		const contents = settingsWindowIsFocused()
			? settingsWindowContents()
			: taskManagerWindowIsFocused()
				? taskManagerWindowContents()
				: tokenManagerWindowIsFocused()
					? tokenManagerWindowContents()
					: shellDocument();
		if (!contents || contents.isDestroyed()) return;
		contents.openDevTools({ mode: "detach" });
	}

	/**
	 * Wire the Command-Q chords to the same commands the menu bar raises.
	 *
	 * Every one of these is a line the menu already has, on purpose: a chord is
	 * a second way to reach a command, never a second implementation of it.
	 * See `chords.ts` for the table and `keyboard.ts` for where it is caught.
	 */
	installChords(): void {
		// The input source a chord switches, and the root surface it says a
		// failure on. See `chordInputSource.ts`.
		const inputSource = chordInputSourcePort(APP_ROOT);
		const report = (failure: unknown) => {
			this.report(this.noticeOf(errorWire(failure, "キー操作")));
		};
		const chordHost: ChordHost = {
			snapshot: () => this.chordSnapshot(),
			selectContext: (context, reason) => {
				this.arrive(
					intentFromWire({
						type: "select_context",
						context,
						...(reason === undefined ? {} : { reason }),
					}),
				);
			},
			interacted: (surface) => {
				if (isDestinationSurface(surface)) this.noteInteraction();
			},
			held: (contents, input) => shellWindow().holdKey(contents, input),
			surfaceOf: (contents) =>
				contents === shellDocument()
					? { region: shellWindow().focusedRegion() }
					: {
							url: contents.getURL(),
							...(this.browsers?.isTabPage(contents) === true
								? { browserTab: true as const }
								: {}),
						},
			runPaneCommand: (name, args) => {
				// The keys typed after this one are for where it puts the
				// keyboard: they wait for that, or for its end (`heldKeys.ts`).
				const ended = shellWindow().keyCommandBegan();
				const answer = this.panes().runWords(name, args, PERSON_OWN);
				void answer.then(ended, ended);
				this.runPaneLine(answer, true);
			},
			renameTab: () => {
				this.renameTab();
			},
			showWorkspacePage: (workspaceId, page) => {
				this.showWorkspacePageSaid(parseWorkspaceId(workspaceId), page);
			},
			showPage: (workspaceId, repository) => {
				this.showPage(parseWorkspaceId(workspaceId), repository);
			},
			browserTakeOver: (workspaceId) => {
				this.browsers?.toggleTakeOver(workspaceId);
			},
			toggleMarkdownPreview: (workspaceId) => {
				const id = parseWorkspaceId(workspaceId);
				this.showWorkspacePage(id, "editor", { focus: true })
					.then(() => {
						this.editors?.toggleMarkdownPreview(id);
					})
					.catch((failure: unknown) => {
						this.report(
							this.noticeOf(errorWire(failure, "Markdown プレビューの処理")),
						);
					});
			},
			openEditorFileInBrowser: (workspaceId, where) => {
				const open = (): void => {
					try {
						this.editors?.openInBrowser(workspaceId, where);
					} catch (failure: unknown) {
						this.report(
							this.noticeOf(errorWire(failure, BROWSER_OPENER_LABELS[where]), {
								retry: open,
							}),
						);
					}
				};
				open();
			},
			browserCommand: (workspaceId, command) =>
				this.browsers?.command(workspaceId, command) ?? false,
			toggleAgentGrant: (agentId, grant) => {
				if (this.browsers === undefined) report(new Error(BROWSERS_NOT_YET));
				else this.browsers.toggleGrant(agentId, grant);
			},
			toggleTerminalAgents: (workspaceId) => {
				this.terminalAccess.toggle(workspaceId);
			},
			setTerminalAccess: (workspaceId, access) => {
				this.terminalAccess.set(workspaceId, access);
			},
			togglePlace: (place) => {
				// A selection change like any other, to a place only the model
				// remembers — so it arrives exactly the way `selectContext` does.
				this.arrive({ type: "toggle_place", place });
			},
			openWorkspacePicker: () => {
				this.send(CHANNELS.menuCommand, "open_workspace_picker");
			},
			openTabPicker: () => {
				shellWindow().modals.openModal({ kind: "tab-picker" });
			},
			openAgentPicker: (workspaceId) => {
				// The same door the sidebar's `+` goes through: it asks main to
				// open this modal, and this *is* main.
				shellWindow().modals.openModal({ kind: "agent-picker", workspaceId });
			},
			openIssuePicker: () => {
				shellWindow().modals.openModal({ kind: "issue-assignment" });
			},
			openAgentActions: (agentId) => {
				shellWindow().modals.openModal({ kind: "agent-actions", agentId });
			},
			renameAgent: (agentId) => {
				shellWindow().modals.openModal({ kind: "agent-rename", agentId });
			},
			markAgentUnread: (agentId) => {
				// The same intent the row menu dispatches, through the same
				// door: a chord is another way to raise a command DevHub has.
				this.dispatchOwn(
					intentFromWire({ type: "mark_agent_unread", agentId }),
				);
			},
			manageAgent: (agentId) => {
				this.manageAgent(agentId);
			},
			manageWorkspace: (workspaceId) => {
				// The row menu's Manage with Orchestrator.
				this.dispatchOwn(
					intentFromWire({
						type: "set_workspace_managed",
						workspaceId,
						managed: true,
					}),
				);
			},
			focusSidebar: () => {
				// Two halves, and both are needed: main moves the keyboard into
				// the Sidebar's view, because no page can focus another page,
				// and the Sidebar's page puts it on the row that is selected,
				// because no one but that page knows which row that is.
				this.keyboardInSidebar = true;
				this.publishLayoutState();
				shellWindow().focusSurface();
				this.send(CHANNELS.menuCommand, "focus_sidebar");
			},
			toggleSidebar: () => {
				// A change to the model like the resize beside it, so the page
				// re-renders narrower and the rectangle it reports for the
				// workbench is the freed width. Nothing here lays anything out.
				this.dispatchOwn({ type: "toggle_sidebar" });
			},
			runExtensionCommand: (command, args) => {
				this.runBoundExtensionCommand(command, args);
			},
			reportKeyFailure: (text) => {
				this.report(this.noticeOf(errorWire(new Error(text), "キー操作")));
			},
			reportFailure: report,
			terminalZoom: (direction) => {
				// A question that is up holds the keyboard, so this is all but
				// unreachable while one is — and "all but" is not a rule. The
				// keys go through main because main is in front of every
				// surface, and being in front of a modal and acting anyway is
				// the one thing that would make it a modal in name only.
				if (shellWindow().modals.openModals().length > 0) return false;
				this.dispatchOwn({ type: "terminal_zoom", direction });
				// The document zooms the regions that draw the Agent panes, and
				// only those (CSS `zoom` on the conversations and the terminals,
				// from the appearance's `terminalZoom`): `webContents.setZoomFactor`
				// would zoom the whole document.
				// The appearance projection carries the zoom too
				// (`terminalZoom`), which the model's own revision does not.
				this.publishAppearance();
				return true;
			},
			dismissAlert: () => {
				// The page that draws app-scoped notices, and nowhere else.
				// Every failure main raises goes to that one page, so there is
				// one alert to put away however it got there — and the chord has
				// to reach the page that has it rather than every page that
				// might. The Settings window's own refusal is not this: its
				// Dismiss button is ordinary DOM in a window where Tab works, so
				// it was never out of the keyboard's reach.
				this.board.dismissNewest();
			},
			// A close typed from the keyboard is a move like every other chord
			// that goes somewhere: it ends on the row the model repairs the
			// selection to (`AppModel.repairSelection`), and the keyboard ends
			// there with it — out of the Sidebar too. It is taken out now, not
			// when the close lands: a close that asks first is answered on the
			// sheet, which puts the keys on the surface whatever it is asked
			// from, and one that does not ask would otherwise leave them on a
			// row that has gone.
			closeAgent: (agentId) => {
				this.placeKeyboardOnSurface();
				this.requestCloseAgent(agentId);
			},
			restartAgent: (agentId) => {
				void this.requestRestartAgent(agentId);
			},
			closeWorkspace: (workspaceId) => {
				this.placeKeyboardOnSurface();
				this.closeWorkspaceOrWorktree(workspaceId);
			},
			reopenClosed: () => {
				this.placeKeyboardOnSurface();
				void this.reopenClosed().catch(report);
			},
			attachContainer: (workspaceId) => {
				void this.chooseWorkspaceContainer(workspaceId).catch(report);
			},
			terminalScrollMode: (workspaceId) => {
				void this.terminalScrollMode(workspaceId).catch(report);
			},
			openContainerTerminal: (workspaceId) => {
				void this.openContainerTerminal(workspaceId).catch((error: unknown) => {
					this.publishContainerFailure(error);
				});
			},
			detachContainer: (workspaceId) => {
				this.dispatchOwn(
					intentFromWire({ type: "set_workspace_container", workspaceId }),
				);
			},
			reopenInContainer: (workspaceId) => {
				void this.reopenWorkspaceInContainer(workspaceId).catch(report);
			},
			openRecentlyClosed: () => {
				void this.openRecentlyClosed().catch(report);
			},
			openNotificationHistory: () => {
				void this.openNotificationHistory().catch(report);
			},
			clearNotificationHistory: () => {
				this.board.clear();
			},
			reorderEntries: (order, workspaceId) => {
				// The same intents the Sidebar's own drag raises, through the same
				// door: a chord is another way to raise a command DevHub has.
				this.dispatchOwn(
					intentFromWire(
						workspaceId === undefined
							? { type: "reorder_workspaces", order }
							: { type: "reorder_agents", workspaceId, order },
					),
				);
			},
			refreshRepositories: () => {
				this.repositoryStatus.look();
			},
			openChordHelp: () => {
				shellWindow().modals.openModal({
					kind: "chord-help",
					rows: this.chordHelpRows(),
				});
			},
			openSettings: () => {
				// At Settings ▸ Extensions while one waits on Install or Allow
				// there, as Settings… in the menu says (`settingsLabel`).
				openSettingsWindow(
					this.extensionsAwaitingValue === 0 ? undefined : "Extensions",
				);
			},
			openLog: () => {
				void this.openLog().catch(report);
			},
			openPrivacySettings: (pane) => {
				void this.openPrivacySettings(pane).catch(report);
			},
			previewColorTheme: () => {
				this.openThemePreview();
			},
			openTaskManager: () => {
				openTaskManagerWindow();
			},
			openTokenManager: () => {
				openTokenManagerWindow();
			},
			installCli: () => {
				void this.installCli().catch(report);
			},
			importFromBrowser: () => {
				void this.importFromBrowser().catch(report);
			},
			saveClipboardAsSecret: () => {
				void this.saveClipboardAsSecret().catch(report);
			},
			migrateSecrets: () => {
				void this.migrateSecrets()
					.then((done) => {
						const words = migrationWords(done);
						const changed = done.moved.length + done.rewritten.length > 0;
						const left = done.left.length > 0;
						this.report({
							level: left ? "error" : "info",
							summary: changed
								? `シークレットを参照に移しました${left ? "。移せなかったものがあります" : ""}。`
								: left
									? "シークレットを参照に移せなかったものがあります。"
									: words,
							...(changed || left ? { detail: words } : {}),
						});
					})
					.catch(report);
			},
			restartTerminals: () => {
				this.terminalsWiring?.service.restart();
			},
			continueAgent: (agentId) => {
				void this.continueAgentElsewhere(parseAgentId(agentId)).catch(report);
			},
			toggleDirectTalk: (agentId) => {
				try {
					const orchestrator = this.requireOrchestrator();
					orchestrator.setDirectTalk(
						agentId,
						!orchestrator.isDirectTalk(agentId),
					);
				} catch (error: unknown) {
					report(error);
				}
			},
			retryWorkspace: (workspaceId) => {
				this.dispatchOwn(
					intentFromWire({ type: "retry_workspace", workspaceId }),
				);
			},
			locateWorkspace: (workspaceId) => {
				void this.pickFolder()
					.then((path) => {
						if (path !== undefined)
							this.dispatchOwn(
								intentFromWire({
									type: "locate_workspace",
									workspaceId,
									path,
								}),
							);
					})
					.catch(report);
			},
			keepAwake: (on) => {
				this.dispatchOwn(intentFromWire({ type: "keep_awake", on }));
			},
			openDeveloperTools: () => {
				this.openDeveloperTools();
			},
			openHelp: () => {
				openOutside(`${devhubProduct().homepage}#readme`, "ヘルプ").catch(
					report,
				);
			},
			quit: () => {
				electron.app.quit();
			},
			startOrchestrator: () => this.startOrchestratorFromWindow(),
			recheckOrchestrator: () => {
				try {
					this.requireOrchestrator().recheck();
				} catch (error: unknown) {
					report(error);
				}
			},
			deleteTask: (taskId, worktree) => {
				void this.deleteTaskFromWindow(taskId, worktree).catch(report);
			},
			setOrchestratorMode: (mode) => {
				this.orchestrator?.setMode(mode);
			},
			focusStatusBar: () => {
				this.send(CHANNELS.focusStatusBar, undefined);
			},
			resumePicker: () => {
				this.send(CHANNELS.resumePicker, undefined);
			},
			pickOrchestratorMode: () => {
				void shellWindow()
					.modals.ask({
						title: "Orchestrator",
						question: "Orchestrator のモードは？",
						rows: MODES.map((one) => ({
							label: one.label,
							english: `${one.label} mode`,
							detail: one.hint,
						})),
					})
					.then((chosen) => {
						const mode =
							typeof chosen === "number" ? MODES[chosen]?.mode : undefined;
						if (mode !== undefined) this.orchestrator?.setMode(mode);
					})
					.catch(report);
			},
			restartOrchestrator: (clean) => {
				void this.restartOrchestratorFromWindow(clean).catch(report);
			},
			// The screen first (a deliberate move, as the row's click is),
			// then the composer on it.
			openOrchestratorRequest: () => {
				void this.dispatchAwaiting(
					intentFromWire({
						type: "select_context",
						context: { kind: "orchestrator" },
						reason: "explicit",
					}),
				)
					.then(() => {
						this.send(CHANNELS.openOrchestratorRequest, undefined);
					})
					.catch(report);
			},
			// The same way: the screen, then the memory editor on it.
			openOrchestratorMemory: () => {
				void this.dispatchAwaiting(
					intentFromWire({
						type: "select_context",
						context: { kind: "orchestrator" },
						reason: "explicit",
					}),
				)
					.then(() => {
						this.send(CHANNELS.openOrchestratorMemory, undefined);
					})
					.catch(report);
			},
			navigateHistory: (direction) => this.navigateHistory(direction),
			copyLink: (link, markdown) => {
				this.copyDevhubLink(link, markdown).catch(report);
			},
			openCommandLine: () => {
				this.openCommandLine();
			},
		};
		this.chordHost = chordHost;
		installKeyboard(inputSource, report, chordHost);
		setArmingObserver((armed) => {
			this.send(CHANNELS.chordArmedChanged, armed);
		});
		this.applyChordLayout();
		this.installHistoryGestures();
	}

	/**
	 * Back or Forward through the places the window has shown, raised by main.
	 *
	 * A move like any chord's (`arrive`): the keyboard goes to what it lands
	 * on. Declined while a question is up, on the zoom's terms — a modal holds
	 * the keyboard, and walking away from the place it asks about would be
	 * answering it by leaving. With nowhere to go the model does nothing, and
	 * the key is still taken: it was a Back, on a page where Back means this.
	 */
	private navigateHistory(direction: NavigationDirection): boolean {
		if (shellWindow().modals.openModals().length > 0) return false;
		if (this.closeLightboxInstead()) return true;
		this.arrive({ type: "navigate_history", direction });
		return true;
	}

	/**
	 * Back and Forward asked of the window itself, with no key of the table:
	 * the trackpad's `swipe` on macOS (a browser's Back and Forward keys are
	 * the table's, `browser_back` and `browser_forward`). Whose history each walks is `historyOwner`'s to say, from
	 * where the keyboard is (`ShellWindow.focusedRegion`): a swipe does not
	 * say which region it was over, and that is the closest thing to "the
	 * area the person is in" main has. A browser pane's is its tab's own
	 * (`BrowserHost.history`, which the toolbar's Back and the key over the
	 * page call too); the app's regions' is the window's.
	 *
	 * The mouse's side buttons are answered where the pointer is: over the
	 * document, in its DOM (`shell/historyButtons.ts`); over a browser tab's
	 * page, by its browser (`workspaceBrowser.ts`). Electron's `app-command`
	 * for them is left alone, so one press is never two moves.
	 */
	private installHistoryGestures(): void {
		const shell = shellWindowIfCreated();
		if (!shell) return;
		const inPage = (direction: NavigationDirection): void => {
			const workspaceId = this.coordinator.model.selectedWorkspaceId();
			if (workspaceId !== undefined)
				this.browsers?.history(workspaceId, direction);
		};
		shell.window.on("swipe", (_event, swiped) => {
			const direction = swipeDirection(swiped);
			if (direction === undefined) return;
			const owner = historyOwner({ region: shell.focusedRegion() });
			if (owner === "page") inPage(direction);
			else if (owner === "window") this.navigateHistory(direction);
		});
	}

	/**
	 * Hand the chord layer the table the configuration says it should have.
	 *
	 * Called once at start and again on every configuration change, because the
	 * file is already re-read when it changes and a keyboard that needed a
	 * restart would be the one setting in DevHub that did.
	 *
	 * A `[[keybindings]]` table that would not validate never gets here: the store
	 * refuses the whole file and keeps the last one that parsed, which is why
	 * `resolveBindings` can skip a bad entry rather than having an opinion about
	 * it.
	 */
	private applyChordLayout(): void {
		this.mainKeymap = new MainKeymap(this.config.keybindings, hostPlatform());
		this.keysByLine = keysByLine(this.mainKeymap.bindings);
		setKeymap(this.mainKeymap);
		this.editors?.publishKeybindings();
		// The file's layer of the Editor's settings is this file's.
		this.editors?.publishSettings();
	}

	/** The table main's layer resolves now (`model/keybindings.ts`). */
	private mainKeymap = new MainKeymap([], hostPlatform());

	/** `mainKeymap`'s keys by the line each runs: what the document's key hints read. */
	private keysByLine: KeysByLine = keysByLine(this.mainKeymap.bindings);

	/**
	 * The settings set for this run (`:setglobal`, `:setlanguage`, an
	 * extension's `settings.set`), DevHub's and the extensions' alike, by
	 * key: global, and per language. The layer over the files'.
	 */
	private readonly runSettings = {
		global: new Map<string, boolean | number | string>(),
		languages: new Map<string, Map<string, boolean | number | string>>(),
	};

	/**
	 * The settings trees as last read (`WorkspaceSettings.onDidRead`), by
	 * Workspace id, `null` the person's: the file layer of the extensions'
	 * settings, a Workspace's page reading its own.
	 */
	private readonly settingsTrees = new Map<
		string | null,
		{ readonly [key: string]: unknown }
	>();

	/** The extensions' settings now, as declarations (each enabled extension's manifest). */
	private extensionSettingDeclarations(): SettingDeclaration[] {
		return extensionSettingDeclarations(
			this.enabledExtensionsValue.map((extension) => extension.manifest),
		);
	}

	/** A setting by key: DevHub's own, or an enabled extension's. */
	private settingDeclaration(key: string): SettingDeclaration | undefined {
		return (
			editorSetting(key) ??
			this.extensionSettingDeclarations().find((one) => one.key === key)
		);
	}

	/** The run-time layer as the pages and the broker are told it. */
	private runSettingValues(): FileValues {
		return {
			global: Object.fromEntries(this.runSettings.global),
			languages: Object.fromEntries(
				[...this.runSettings.languages].map(([language, values]) => [
					language,
					Object.fromEntries(values),
				]),
			),
		};
	}

	/** The settings' layers the Editor pages resolve with (`OptionStore.setLayers`). */
	private editorSettingsWire(): EditorSettingsWire {
		const manifests = this.enabledExtensionsValue.map(
			(extension) => extension.manifest,
		);
		const person = extensionSettingValues(
			manifests,
			this.settingsTrees.get(null) ?? {},
		);
		const languages: Record<
			string,
			Record<string, boolean | number | string>
		> = {};
		for (const from of [this.config.editor.languages, person.languages])
			for (const [language, values] of Object.entries(from))
				languages[language] = { ...(languages[language] ?? {}), ...values };
		const workspaces: Record<string, FileValues> = {};
		for (const [workspace, tree] of this.settingsTrees)
			if (workspace !== null)
				workspaces[workspace] = extensionSettingValues(manifests, tree);
		return {
			declarations: extensionSettingDeclarations(manifests),
			file: {
				global: { ...this.config.editor.settings, ...person.global },
				languages,
			},
			workspaces,
			run: this.runSettingValues(),
		};
	}

	/** The run-time layer changed: every page, and the broker (its parts' settings), follow. */
	private publishRunSettings(): void {
		this.editors?.publishSettings();
		this.extensionHosts?.runSettingsChanged(this.runSettingValues());
	}

	/**
	 * Why `value` cannot be `key`'s at the global scope or (`language`) that
	 * language's; `undefined` when it can.
	 */
	private settingRefusal(
		key: string,
		value: boolean | number | string | null,
		language: string | null,
	): string | undefined {
		const setting = this.settingDeclaration(key);
		if (setting === undefined) return `${key} という設定はありません`;
		const scope = language === null ? "global" : "language";
		if (!(setting.scopes as readonly string[]).includes(scope))
			return `${key} は ${scope} の範囲に値を持ちません（持てる範囲: ${setting.scopes.join(", ")}）`;
		if (language !== null && !LANGUAGE_ID.test(language))
			return `${JSON.stringify(language)} は言語 id ではありません`;
		if (value === null) return undefined;
		const checked = checkValue(setting.schema, value);
		return "error" in checked ? `${key}: ${checked.error}` : undefined;
	}

	/**
	 * A run-time value of a setting (`null`: dropped), global or
	 * (`language`) that language's: told to every page and to the broker.
	 */
	setRunSetting(
		key: string,
		value: boolean | number | string | null,
		language: string | null,
	): void {
		const why = this.settingRefusal(key, value, language);
		if (why !== undefined) throw new Error(why);
		const values =
			language === null
				? this.runSettings.global
				: (this.runSettings.languages.get(language) ??
					new Map<string, boolean | number | string>());
		if (value === null) values.delete(key);
		else values.set(key, value);
		if (language !== null) {
			if (values.size === 0) this.runSettings.languages.delete(language);
			else this.runSettings.languages.set(language, values);
		}
		this.publishRunSettings();
	}

	/**
	 * `--persist`: the setting written to its file by the save the Settings
	 * window makes, comments and the rest of the file kept: DevHub's to
	 * `settings.toml` (`RunningSettings.save`), an extension's to the
	 * person's `editor-settings.toml` (`WorkspaceSettings.setPerson`); its
	 * plain key, or (`language`) that language's section. Its run-time value
	 * there is dropped so the file's is in effect; `null` removes the key.
	 */
	private async persistEditorSetting(
		key: string,
		value: boolean | number | string | null,
		language: string | null,
	): Promise<void> {
		const why = this.settingRefusal(key, value, language);
		if (why !== undefined) throw new Error(why);
		if (editorSetting(key) !== undefined) {
			const loaded = this.settings.editing();
			const editor = loaded.config.editor;
			const write = (
				from: Readonly<Record<string, boolean | number | string>>,
			) => {
				const next = { ...from };
				if (value === null) delete next[key];
				else next[key] = value;
				return next;
			};
			const languages = { ...editor.languages };
			if (language !== null) {
				const next = write(languages[language] ?? {});
				if (Object.keys(next).length === 0) delete languages[language];
				else languages[language] = next;
			}
			await this.settings.save(loaded.revision, {
				...loaded.config,
				editor: {
					...editor,
					settings:
						language === null ? write(editor.settings) : editor.settings,
					languages,
				},
			});
		} else {
			await this.workspaceSettingsStore.setPerson(
				language === null ? key : languagePath(language, key).join("."),
				value ?? undefined,
			);
		}
		if (language === null) this.runSettings.global.delete(key);
		else this.runSettings.languages.get(language)?.delete(key);
		publishSettingsSnapshot();
		this.publishRunSettings();
	}

	/**
	 * A command a key bound in an Editor names that is not the Editor's own:
	 * an extension's or the person's through the broker for that Editor's
	 * Workspace, awaited (the Editor holds the keys typed meanwhile, as for
	 * any result it waits for), or DevHub's. A failure rejects, and the
	 * Editor says it. `workspaceId` is none for an engine of the document's
	 * own with no Workspace in view: an extension's command is refused then.
	 */
	private async runCommandFromEditor(
		workspaceId: string | undefined,
		command: string,
		args: readonly string[],
	): Promise<void> {
		const extension = extensionCommandOf(command);
		if (extension !== undefined) {
			if (workspaceId === undefined)
				throw new Error(`${command}: 表示中のワークスペースがありません`);
			const hosts = this.extensionHosts;
			if (hosts === undefined)
				throw new Error(
					"拡張のホストはまだ動いていません。少ししてからやり直してください。",
				);
			await hosts.runCommand(
				parseWorkspaceId(workspaceId),
				extension.repository,
				extension.id,
				undefined,
				args,
			);
			return;
		}
		if (!isBoundCommandId(command))
			throw new Error(`${command} は DevHub のコマンドではありません`);
		if (args.length > 0) throw new Error(`${command} は引数を取りません`);
		// An extension's page (`:{Ex}` alone): in the Editor's own Workspace.
		if (isPageCommandId(command) && workspaceId !== undefined) {
			await this.pageShown(
				parseWorkspaceId(workspaceId),
				pageCommandRepository(command),
			);
			return;
		}
		if (this.chordHost !== undefined) runCommand(this.chordHost, command);
	}

	/**
	 * An extension's command, or the person's own (`ext:o/r:id`,
	 * `user:id`), from a key or the Editor: for the Workspace in view, through
	 * the broker, as the command line runs it. Every failure is said.
	 */
	private runBoundExtensionCommand(
		command: ExtensionCommand,
		args: readonly string[],
	): void {
		const fail = (failure: unknown): void => {
			this.report(this.commandFailure(failure, "キー操作"));
		};
		const snapshot = this.chordSnapshot();
		const inView =
			snapshot === undefined
				? undefined
				: resolveChord("show_editor", snapshot);
		if (inView?.kind !== "show-workspace-page") {
			fail(
				new Error(
					`${command.repository} ${command.id}: 表示中のワークスペースがありません`,
				),
			);
			return;
		}
		const hosts = this.extensionHosts;
		if (hosts === undefined) {
			fail(
				new Error(
					"拡張のホストはまだ動いていません。少ししてからやり直してください。",
				),
			);
			return;
		}
		hosts
			.runCommand(
				parseWorkspaceId(inView.workspaceId),
				command.repository,
				command.id,
				undefined,
				args,
			)
			.catch(fail);
	}

	/** Every enabled extension: the command line's entries and the Editor pages' ex commands come from it. */
	private enabledExtensionsValue: readonly BrokerExtension[] = [];

	/** The context a task entry runs with on `taskId` (`taskCommandContext`). */
	private taskContext(taskId: number): TaskCommandContextWire {
		const orchestrator = this.orchestrator;
		const task = orchestrator?.task(taskId);
		if (orchestrator === undefined || task === undefined)
			throw new Error(`タスク #${String(taskId)} はありません`);
		const { workspaces } = this.snapshot();
		return taskCommandContext(orchestrator.taskWire(task), (agent) =>
			workspaceOfTaskAgent(agent, workspaces),
		);
	}

	/**
	 * A task entry (`command.task`) of `repository` on the task: its
	 * subcommand through the broker with the task's context, in the task's
	 * Workspace (else the one in view). An entry not offered on the task (its
	 * `when` does not hold, or none such) is refused, never run.
	 */
	async runTaskCommand(
		taskId: number,
		repository: string,
		id: string,
	): Promise<void> {
		const context = this.taskContext(taskId);
		const entry = this.enabledExtensionsValue
			.find((one) => one.repository === repository)
			?.manifest.command?.task.find((one) => one.id === id);
		if (entry === undefined)
			throw new Error(
				`${repository} にタスクの項目 ${id} はありません (入っていないか、オフか、そういう項目がありません)`,
			);
		if (!taskEntryHolds(entry, context))
			throw new Error(
				`${entry.title} はタスク #${String(taskId)} では使えません: ${entry.when?.taskHas === "pr" ? "pull request" : "開いているワークスペース"}がありません`,
			);
		const workspace =
			context.task.workspace ?? this.coordinator.model.selectedWorkspaceId();
		if (workspace === undefined)
			throw new Error(
				`${entry.title} には動かすワークスペースが要りますが、タスク #${String(taskId)} には開いているものがありません`,
			);
		const hosts = this.extensionHosts;
		if (hosts === undefined)
			throw new Error(
				"拡張のホストはまだ動いていません。少ししてからやり直してください。",
			);
		await hosts.runCommand(workspace, repository, id, context);
	}

	/**
	 * A file tree entry (`command.fileTree`) of `repository`, chosen in
	 * `workspaceId`'s tree: its subcommand through the broker with the
	 * paths. An entry no enabled extension has is refused, never run.
	 */
	private async runFileTreeCommand(
		workspaceId: string,
		repository: string,
		id: string,
		context: FileTreeCommandContextWire,
	): Promise<void> {
		const entry = this.enabledExtensionsValue
			.find((one) => one.repository === repository)
			?.manifest.command?.fileTree.find((one) => one.id === id);
		if (entry === undefined)
			throw new Error(
				`${repository} にファイルツリーの項目 ${id} はありません (入っていないか、オフか、そういう項目がありません)`,
			);
		const hosts = this.extensionHosts;
		if (hosts === undefined)
			throw new Error(
				"拡張のホストはまだ動いていません。少ししてからやり直してください。",
			);
		await hosts.runCommand(workspaceId, repository, id, context);
	}

	/** The enabled extensions' file tree entries, in the configuration's order. */
	private fileTreeCommandsWire(): readonly FileTreeCommandsWire[] {
		return this.enabledExtensionsValue.flatMap((extension) => {
			const entries = extension.manifest.command?.fileTree ?? [];
			return entries.length === 0
				? []
				: [{ repository: extension.repository, entries }];
		});
	}

	/** The enabled extensions' task entries, in the configuration's order. */
	private taskCommandsWire(): readonly TaskCommandsWire[] {
		return this.enabledExtensionsValue.flatMap((extension) => {
			const entries = extension.manifest.command?.task ?? [];
			return entries.length === 0
				? []
				: [{ repository: extension.repository, entries }];
		});
	}

	/**
	 * Every enabled extension with a page, in the configuration's order:
	 * read again when the extensions change (`extensionsChanged`), never per
	 * publish (it reads the lock and the manifests).
	 */
	private pageExtensionsValue: readonly BrokerExtension[] = [];

	private readPageExtensions(): void {
		if (this.#running === undefined) return;
		try {
			const { extensions } = this.#running.config();
			this.pageExtensionsValue = extensions.filter(
				(extension) => extension.manifest.page !== undefined,
			);
			this.enabledExtensionsValue = extensions;
			// Their settings are declarations the pages read.
			this.editors?.publishSettings();
		} catch (failure: unknown) {
			this.enabledExtensionsValue = [];
			this.editors?.publishSettings();
			// A lock that cannot be read: no page, and why is said (the
			// broker says the same of every extension).
			this.pageExtensionsValue = [];
			console.warn(
				`[extensions] no page can be shown: ${failure instanceof Error ? failure.message : String(failure)}`,
			);
		}
	}

	/**
	 * The extensions changed (settings, an install): the broker hears it,
	 * and the side pages' tabs and chords follow.
	 */
	/**
	 * How many configured extensions wait on Install or Allow, as of the
	 * last change of the settings or the lock: the menu's Settings… says so.
	 */
	private extensionsAwaitingValue = 0;

	/**
	 * Settings ▸ Extensions installed or allowed one (`ExtensionService`'s
	 * `changed`): the broker, the pages and the menu follow.
	 */
	extensionsInstalled(): void {
		this.extensionsChanged();
	}

	/** An extension's parts as the broker has them (Settings ▸ Extensions). */
	extensionInfo(repository: string): Promise<ExtensionInfoWire | undefined> {
		return this.extensionHosts?.info(repository) ?? Promise.resolve(undefined);
	}

	/** Settings ▸ Extensions' Retry. */
	async retryExtension(repository: string): Promise<void> {
		const hosts = this.extensionHosts;
		if (hosts === undefined) {
			throw new Error(
				`拡張がまだ動いていないので、${repository} を再起動できません。少ししてからやり直してください`,
			);
		}
		await hosts.retry(repository);
	}

	private extensionsChanged(): void {
		this.extensionHosts?.reconfigure();
		this.workspaceSettingsStore
			.rulesChanged()
			.catch(
				this.sayFailure("拡張機能の変更後にワークスペース設定を読み直す処理"),
			);
		this.readPageExtensions();
		this.extensionsAwaitingValue = this.extensionServiceValue?.awaiting() ?? 0;
		refreshMenu();
		// An extension that runs now: its "not installed" notice goes.
		for (const extension of this.pageExtensionsValue)
			this.resolve(extensionSettingsSource(extension.repository));
		this.applyChordLayout();
		for (const id of this.pageHosts) this.browsers?.publish(id);
		// The task entries the action areas offer.
		this.sendSnapshot(this.snapshot());
	}

	/** A settings server's package install that ended after its host was answered (`languageServersWire`). */
	private readonly settledInstalls = new Map<string, LspServerConfigWire>();

	/**
	 * Every chord there is, for the help overlay.
	 *
	 * Built from the registry and from the table actually in effect, so a person
	 * who rebound a key reads their own keyboard rather than DevHub's shipped
	 * one — and a command added later appears here without anybody remembering
	 * to add it.
	 */
	private chordHelpRows(): readonly ChordHelpRowWire[] {
		const bindings = this.mainKeymap.bindings;
		const commands = COMMANDS.map((command) => ({
			commandId: command.id,
			label: command.label,
			chords: keysForCommand(bindings, command.id),
			...(command.needs === "nothing"
				? {}
				: {
						needs: NEEDS_PHRASE[command.needs],
					}),
		})).filter((row) => row.chords.length > 0);
		// The pane keys and the person's own lines: named by the line itself.
		const lines = boundLines(bindings, isCommandId).map((row) => ({
			commandId: row.line,
			label: `:${row.line}`,
			chords: row.keys,
		}));
		return [...commands, ...lines];
	}

	//#region the page host: the Workspace's terminal and browser

	/**
	 * `pane` and `term` (`main/pane/paneService.ts`): one service for the
	 * `:` line, key bindings and `devhub --tell`: the layout DevHub's tree
	 * (`pane/treeLayout.ts`), the programs through the machine's PTY server;
	 * who opened which pane kept beside the state.
	 */
	/**
	 * Every Workspace's terminal layout (`pane/treeLayout.ts`): the tree in
	 * the app model, its panes the PTYs of the Workspace's machine.
	 */
	private terminalLayout(): TreeLayout {
		if (this.terminalLayoutValue !== undefined) return this.terminalLayoutValue;
		const workspaceOf = (workspaceId: string) => {
			const workspace = this.coordinator.model.workspace(
				parseWorkspaceId(workspaceId),
			);
			if (!workspace)
				throw new Error(`ワークスペース ${workspaceId} はもう開いていません`);
			return workspace;
		};
		const terminals = terminalPages({
			root: (workspaceId) => workspaceOf(workspaceId).root,
			containerShell: (workspaceId, folder) =>
				this.containerShell(workspaceId, folder),
			watch: (workspaceId) => {
				const machine = runtimeIdFor(workspaceOf(workspaceId).location);
				this.terminalsWiring?.machines
					.watch(machine)
					.catch((failure: unknown) => {
						this.report(
							this.noticeOf(errorWire(failure, "ターミナルの状態の監視")),
						);
					});
			},
			ptys: async (workspaceId) => {
				const wiring = this.terminalsWiring;
				if (!wiring)
					throw new Error(
						"DevHub のターミナルはまだ動いていません。少ししてからやり直してください。",
					);
				return new TmuxPtyServer(
					await wiring.runtimes.for(
						runtimeById(runtimeIdFor(workspaceOf(workspaceId).location)),
					),
				);
			},
		});
		const host: TreeLayoutHost = {
			layout: (workspaceId) =>
				this.coordinator.model.terminalLayout(parseWorkspaceId(workspaceId)),
			setLayout: (workspaceId, layout, ended) => {
				this.dispatchOwn({
					type: "terminal_layout_set",
					workspaceId: parseWorkspaceId(workspaceId),
					layout,
					...(ended === undefined ? {} : { ended }),
				});
				this.endPaneWaits(workspaceId, layout);
			},
			ended: (workspaceId) =>
				this.coordinator.model.terminalEnded(parseWorkspaceId(workspaceId)),
			setLabels: (workspaceId, labels) => {
				this.dispatchOwn({
					type: "terminal_labels_set",
					workspaceId: parseWorkspaceId(workspaceId),
					labels,
				});
			},
			anomaly: (message) => {
				this.report(
					this.noticeOf(
						errorWire(new Error(message), "ターミナルのペーンの操作"),
					),
				);
			},
			// A result of what DevHub did to the panes, not a failure.
			tell: (message) => {
				this.report({ summary: message, level: "info" });
			},
		};
		const agentsOf = agentPages({
			agents: (workspaceId) => {
				const model = this.coordinator.model;
				const workspace = model.workspace(parseWorkspaceId(workspaceId));
				return (workspace?.agents ?? [])
					.filter((agent) => agent.id !== model.orchestratorAgentId)
					.map((agent) => ({
						id: agent.id,
						label: model.agentLabel(agent.id),
						status: agent.status,
						interruptsNothing: interruptsNothing(agent),
						profile: agent.profile.id,
					}));
			},
			stop: (agentId) => {
				this.dispatchOwn({
					type: "stop_agent",
					agentId: parseAgentId(agentId),
					force: true,
				});
			},
			profiles: () =>
				this.agentProfiles().profiles.map((profile) => ({
					id: profile.id,
					label: profile.displayName,
				})),
			sessions: (workspaceId) => this.workspaceSessions(workspaceId),
			start: (workspaceId, start) => this.startAgent(workspaceId, start, true),
		});
		const pages = extensionPages({
			pages: () =>
				this.pageExtensionsValue.flatMap((extension) =>
					extension.manifest.page === undefined
						? []
						: [
								{
									id: extension.repository,
									label: extension.manifest.page.title,
								},
							],
				),
		});
		this.terminalLayoutValue = new TreeLayout(host, [
			terminals,
			agentsOf,
			pages,
			groupPages(),
			editorPages({
				windows: (workspaceId) => this.editorHost().windows(workspaceId),
				open: (workspaceId, request) =>
					this.editorHost().openWindow(workspaceId, request),
				close: (workspaceId, windows, force) =>
					this.editorHost().closeWindows(workspaceId, windows, force),
			}),
			browserPages({
				tabPages: (workspaceId) => this.browsers?.tabPages(workspaceId) ?? [],
				newTab: (workspaceId, url) => {
					if (this.browsers === undefined)
						throw new Error(
							"DevHub のブラウザはまだ動いていません。少ししてからやり直してください。",
						);
					return this.browsers.newTab(workspaceId, url);
				},
				tabUrl: (workspaceId, tab) =>
					this.browsers?.tabUrl(workspaceId, Number(tab)),
			}),
		]);
		return this.terminalLayoutValue;
	}

	private panes(): PaneService {
		if (this.paneServiceValue !== undefined) return this.paneServiceValue;
		const runtimeOf = async (workspaceId: string) => {
			const workspace = this.coordinator.model.workspace(
				parseWorkspaceId(workspaceId),
			);
			if (!workspace)
				throw new Error(`ワークスペース ${workspaceId} はもう開いていません`);
			const wiring = this.terminalsWiring;
			if (!wiring)
				throw new Error(
					"DevHub のターミナルはまだ動いていません。少ししてからやり直してください。",
				);
			return wiring.runtimes.for(runtimeById(runtimeIdFor(workspace.location)));
		};
		const store = jsonFile<OwnersFile>(
			join(dirname(this.stateStore.path), "pane-owners.json"),
			NO_OWNERS,
			decodeOwnersFile,
			"どのペインもマスターのものとして扱います",
			(sentence) => {
				this.report(
					this.noticeOf(
						withDetail(errorWireAt("persistence_degraded"), sentence),
					),
				);
			},
		);
		const service = new PaneService({
			layout: this.terminalLayout(),
			ptys: async (workspaceId) =>
				new TmuxPtyServer(await runtimeOf(workspaceId)),
			owners: new PaneOwners({ read: store.load, write: store.save }),
			workspaces: () => this.tellWorkspaces(),
			viewedWorkspace: () => this.coordinator.model.selectedWorkspaceId(),
			agentName: (agentId) =>
				this.coordinator.model.workspaces
					.flatMap((workspace) => workspace.agents)
					.find((agent) => agent.id === agentId)?.displayName,
			touched: (workspaceId, pane, agentId) => {
				this.dispatchOwn({
					type: "page_touched",
					workspaceId: parseWorkspaceId(workspaceId),
					of: pane.of,
					page: pane.page,
					agentId: parseAgentId(agentId),
				});
			},
			terminalAccess: (workspaceId) => this.terminalAccess.access(workspaceId),
			anomaly: (message) => {
				console.log(`[devhub] ${message}`);
				this.stands("pane-caller", message, {
					summary: "ペーンを操作したエージェントを特定できませんでした。",
				});
			},
			showPage: (workspaceId, page, focus) =>
				this.showWorkspacePage(parseWorkspaceId(workspaceId), page, {
					focus,
				}),
			ask: (question) => {
				const modals = shellWindowIfCreated()?.modals;
				if (modals === undefined) throw new Error("聞くウィンドウがありません");
				let request = {
					title: question.title,
					question: question.question,
					rows: question.rows,
					...(question.sessionPreview === true ? { sessionPreview: true } : {}),
				};
				const asked = modals.askOpen(request);
				let standing = true;
				return {
					answer: asked.answer.then((row) => {
						standing = false;
						return typeof row === "number" ? row : -1;
					}),
					close: () => {
						modals.closeModal(asked.id);
					},
					more: (rows) => {
						// Answered or closed already: there is no sheet to add to.
						if (!standing) return;
						request = { ...request, rows: [...request.rows, ...rows] };
						modals.updateModal(asked.id, { kind: "quick-pick", ...request });
					},
				};
			},
		});
		this.paneServiceValue = service;
		return service;
	}

	/**
	 * Name the tab on screen in the viewed Workspace's panes (`Cmd+Q ,`
	 * there): the name asked, then the one `pane tab rename` line, which is
	 * also how it is said without a question.
	 */
	private renameTab(): void {
		const modals = shellWindowIfCreated()?.modals;
		if (modals === undefined) return;
		const workspaceId = this.coordinator.model.selectedWorkspaceId();
		const layout =
			workspaceId === undefined
				? undefined
				: this.coordinator.model.terminalLayout(workspaceId);
		const tab = layout?.tabs[layout.active];
		if (tab === undefined) return;
		void modals
			.ask({
				title: "タブの名前",
				question: "空にすると、ペーンの名前に戻ります",
				rows: [],
				input: { default: tab.name ?? "" },
			})
			.then((answer) => {
				if (typeof answer !== "string") return;
				this.runPaneLine(
					this.panes().runWords(
						"pane",
						["tab", "rename", ...answer.split(/\s+/u).filter(Boolean)],
						PERSON,
					),
				);
			});
	}

	/**
	 * A `pane` / `term` line the person ran from the `:` line or a key:
	 * what was asked for is shown (`pane list`, `term capture`), a failure
	 * said, as any of DevHub's commands' are. That a change was made is
	 * not said: the person sees it on screen (`PaneAnswer.output`).
	 */
	/**
	 * What a locked tab refuses a key or a press: no sentence, its lock
	 * mark in the strip is emphasised for a moment. Typed (`unspoken`
	 * false: a `:` line, an Ex command) the refusal stays the words, where
	 * they were typed.
	 */
	private async lockMarked(
		unspoken: boolean,
		answer: Promise<unknown>,
	): Promise<void> {
		try {
			await answer;
		} catch (failure: unknown) {
			if (!unspoken || !(failure instanceof LockedRefusal)) throw failure;
			toDocument(CHANNELS.lockRefused);
		}
	}

	/** `byKey`: a key asked, so a locked tab's refusal is its mark's (`lockMarked`). */
	private runPaneLine(answer: Promise<PaneAnswer>, byKey = false): void {
		this.inPanes(answer)
			.then(({ message, output }) => {
				if (output) this.report({ summary: message, level: "info" });
			})
			.catch((failure: unknown) => {
				if (failure instanceof LockedRefusal) {
					// A key: the lock's mark. Typed: the refusal's own sentence,
					// which is no failure of the command line's.
					if (byKey) toDocument(CHANNELS.lockRefused);
					else this.report({ summary: failure.message, level: "info" });
					return;
				}
				this.report(this.noticeOf(errorWire(failure, "コマンドの実行")));
			});
	}

	/**
	 * A change the person made to the panes (a key, a `:` line, a press on
	 * the tree's own UI) is a move like every chord that goes somewhere
	 * (`arrive`): the keyboard ends in the panes, out of the Sidebar too,
	 * also when the pane asked for had the tree's focus already. A line
	 * that only reads (`pane list`) moves nothing.
	 */
	private async inPanes(answer: Promise<PaneAnswer>): Promise<PaneAnswer> {
		const answered = await answer;
		if (!answered.output && this.keyboardInSidebar)
			this.placeKeyboardOnSurface();
		return answered;
	}

	private workspaceOfAgent(agentId: AgentId): WorkspaceId {
		const workspace = this.coordinator.model.workspaceForAgent(agentId);
		if (!workspace) throw new Error(`エージェント ${agentId} はいません`);
		return workspace.id;
	}

	/**
	 * `show_page:<owner/repo>`: the extension's page, a pane of the
	 * Workspace's tree right of the focused one (`TreeLayout.show`). A chord
	 * whose extension has no page (not installed, disabled, no page) is
	 * said, not swallowed.
	 */
	private showPage(workspaceId: WorkspaceId, repository: string): void {
		if (this.pointToExtensionSettings(repository)) return;
		this.pageShown(workspaceId, repository).catch((failure: unknown) => {
			this.report(
				this.noticeOf(errorWire(failure, "拡張機能のページの表示"), {
					retry: () => {
						this.showPage(workspaceId, repository);
					},
				}),
			);
		});
	}

	/**
	 * A Workspace's page shown and focused, from a chord: a failure is said
	 * with 「再試行」, which shows it again (showing it twice is showing it
	 * once).
	 */
	private showWorkspacePageSaid(
		workspaceId: WorkspaceId,
		page: WorkspacePage,
	): void {
		this.showWorkspacePage(workspaceId, page, { focus: true }).catch(
			(failure: unknown) => {
				this.report(
					this.noticeOf(errorWire(failure, "ページの表示"), {
						retry: () => {
							this.showWorkspacePageSaid(workspaceId, page);
						},
					}),
				);
			},
		);
	}

	/**
	 * A link one of DevHub's pages let go of, opened as a clicked one is; a
	 * failure is said with 「再試行」, which opens it again.
	 */
	private openLinkSaid(url: string): Promise<void> {
		return this.openLink(url, undefined).catch((error: unknown) => {
			this.report(
				this.noticeOf(errorWire(error, "リンクを開く処理"), {
					retry: () => this.openLinkSaid(url),
				}),
			);
		});
	}

	/** The notification history opened; a failure said with 「再試行」. */
	private openNotificationHistorySaid(): void {
		void this.openNotificationHistory().catch((error: unknown) => {
			this.report(
				this.noticeOf(errorWire(error, "通知履歴の表示"), {
					retry: () => {
						this.openNotificationHistorySaid();
					},
				}),
			);
		});
	}

	/**
	 * The configured, enabled extensions that do not run and why: the
	 * command line names each (`commandLineEntries`), never leaves it out.
	 * A lock that cannot be read is said by the running extensions and the
	 * settings window, so here there is none to name.
	 */
	private extensionsNotRunning(): readonly {
		readonly repository: string;
		readonly why: string;
	}[] {
		try {
			return this.extensionServiceValue?.notRunning() ?? [];
		} catch {
			return [];
		}
	}

	/**
	 * `show_page` of an extension the settings name that does not run
	 * because it is not installed, not allowed or damaged: said as that,
	 * with a button to Settings ▸ Extensions, where its Install or Allow is.
	 * `false` when it is not such an extension.
	 */
	private pointToExtensionSettings(repository: string): boolean {
		if (this.pageExtensionsValue.some((one) => one.repository === repository))
			return false;
		let local: ReturnType<ExtensionService["local"]>;
		try {
			local = this.extensionServiceValue?.local(repository);
		} catch {
			// A lock that cannot be read: the window says it.
			local = undefined;
		}
		const why = local === undefined ? undefined : extensionNotRunning(local);
		if (why === undefined) return false;
		const source = extensionSettingsSource(repository);
		// Pressed again: said again, not swallowed as the same condition.
		this.resolve(source);
		this.report({
			key: source,
			summary: `${why}。${settingsPath("拡張機能")} でインストールして許可すると使えます。`,
			actions: [
				{
					label: "拡張機能を開く",
					run: () => {
						this.resolve(source);
						openSettingsWindow("Extensions");
					},
				},
			],
		});
		return true;
	}

	/**
	 * The page shown, as `showPage` does; a refusal (no page) is the
	 * rejection. An extension's `pages.show` too.
	 */
	private async pageShown(
		workspaceId: WorkspaceId,
		repository: string,
	): Promise<void> {
		const extension = this.pageExtensionsValue.find(
			(one) => one.repository === repository,
		);
		const page = extension?.manifest.page;
		if (page === undefined) {
			throw new Error(
				`${repository} には表示するページがありません (入っていないか、オフか、ページがありません)`,
			);
		}
		await this.pageInPane(workspaceId, "page", repository, true);
	}

	/**
	 * One of a Workspace's pages shown in its tree: where it is drawn,
	 * else right of the focused pane (`TreeLayout.show`); with the keys and
	 * the Workspace in view on `focus`.
	 */
	private editorHost(): EditorHost {
		if (this.editors === undefined)
			throw new Error(
				"DevHub のエディタのホストはまだ動いていません。少ししてからやり直してください。",
			);
		return this.editors;
	}

	/** Whether a Workspace's tree has a pane showing its Editor. */
	private editorPaned(workspaceId: string): boolean {
		const layout = this.terminalLayoutValue?.current(workspaceId);
		return (
			layout !== undefined &&
			leaves(layout).some((pane) => pane.of === "editor")
		);
	}

	private async pageInPane(
		workspaceId: WorkspaceId,
		of: PageKind,
		page: string,
		focus: boolean,
	): Promise<void> {
		await this.terminalLayout().show(workspaceId, of, page, { focus });
		const model = this.coordinator.model;
		if (focus && model.selectedWorkspaceId() !== workspaceId)
			await this.dispatchAwaiting({
				type: "select_context",
				context: { kind: "workspace", workspaceId },
				reason: "explicit",
			});
		// Asked for with the keys: placed there again even when its pane had
		// them already, so they leave wherever in the pane they were (a
		// browser's toolbar, whose Back was pressed) for the page.
		if (focus) this.placeKeyboardOnSurface();
	}

	/**
	 * A page shown on an Agent's behalf opens beside the Agent's pane and
	 * never takes the keys (`docs/decisions/layout.md`): an Agent started
	 * using the browser, and the tab of its pane holds no browser view, so
	 * one opens right of its pane at the Agent's web tab. With a view there
	 * nothing is done (the web tab is in its strip), nor for an Agent that
	 * has no pane.
	 */
	private async browserShownBeside(
		workspaceId: WorkspaceId,
		tab: string,
		agentId: string,
	): Promise<void> {
		const tree = this.terminalLayout();
		const pane = await tree.holder(
			workspaceId,
			"agent",
			(page) => page.id === agentId,
		);
		const layout = this.coordinator.model.terminalLayout(workspaceId);
		if (pane === undefined || layout === undefined) return;
		const around = layout.tabs.find((one) =>
			paneIdsOf(one.root).includes(pane),
		);
		if (
			around === undefined ||
			leaves({ tabs: [around], active: 0 }).some((one) => one.of === "browser")
		)
			return;
		// (Beside a pane of a locked tab it is made in an ordinary tab.)
		await tree.split(workspaceId, pane, "right", {
			focus: false,
			what: { kind: "existing", of: "browser", page: tab },
		});
	}

	/**
	 * A link clicked anywhere in DevHub (`docs/browser.md`): a web page opens
	 * in a Workspace's own browser, on screen — the Workspace `linkWorkspace`
	 * reads from where it came from (`target`), else Scratch. Any other
	 * scheme (`mailto:`…) goes to the system's handler.
	 */
	private async openLink(
		url: string,
		target: LinkTarget | undefined,
		where: BrowserOpener = "builtin",
	): Promise<void> {
		// The one rule for a URL opened outside a page (`outsideLinks.ts`).
		const link = outsideLink(url);
		if (link.kind === "refused") throw new Error(link.why);
		// システムブラウザで開く: the web only; mail and another app's
		// scheme have their own roads below.
		if (where === "system") {
			if (link.kind !== "web")
				throw new Error(
					`${url} はウェブのページではないため、システムブラウザでは開きません。`,
				);
			await openOutside(url, "システムブラウザで開く (a link)");
			return;
		}
		if (link.kind === "mail") {
			await openOutside(url, "a mail link");
			return;
		}
		const browsers = this.browsers;
		if (browsers === undefined) {
			if (link.kind === "ask")
				throw new Error(
					`${link.scheme} のリンクは、DevHub のブラウザが起動してから確認して開きます。`,
				);
			await openOutside(url, "a link clicked before DevHub's browser was up");
			return;
		}
		const workspaceId = linkWorkspace(
			this.coordinator.model,
			this.lastRepositoryStatus.workspaces,
			url,
			target ?? {},
		);
		// Shown at its tab's pane, the Workspace selected (`BrowserHost.showFront`);
		// another app's link: the person is asked in the browser's pane.
		if (link.kind === "ask") await browsers.askExternal(workspaceId, url);
		else await browsers.openLink(workspaceId, url);
	}

	/**
	 * 内蔵ブラウザで開く / システムブラウザで開く on an HTML file
	 * (`model/fileOpeners.ts`, `fileInBrowser.ts`): a link's menu, or the
	 * command line on the Editor's file. `target` says whose file it is and whose
	 * browser it opens in: an Agent's (its Workspace's), a Workspace's, or —
	 * neither, the Orchestrator's files on this Mac — the Orchestrator row's
	 * Workspace's. A file of a Workspace on another machine is refused.
	 */
	private async openFileInBrowser(
		path: string,
		where: BrowserOpener,
		target: LinkTarget,
	): Promise<void> {
		const model = this.coordinator.model;
		const asker =
			target.agentId === undefined ? undefined : parseAgentId(target.agentId);
		const workspace =
			target.workspaceId !== undefined
				? model.workspace(parseWorkspaceId(target.workspaceId))
				: asker !== undefined
					? model.workspaceForAgent(asker)
					: undefined;
		if (
			(target.workspaceId !== undefined || asker !== undefined) &&
			workspace === undefined
		)
			throw new Error("このファイルのワークスペースはもう開いていません。");
		const workspaceId =
			workspace?.id ??
			model.orchestratorWorkspaceId ??
			model.scratchWorkspaceId;
		// The folder it is opened from: the trust it opens under
		// (`fileInBrowser.ts`).
		const from =
			workspace ??
			(workspaceId === undefined ? undefined : model.workspace(workspaceId));
		await openFileInBrowser(
			path,
			where,
			workspace === undefined || runtimeIdFor(workspace.location) === "local",
			{
				kindOf: localKindOf,
				folder:
					from !== undefined && from.location.kind === "local"
						? from.location.path
						: undefined,
				trusted: (folder) =>
					this.folderTrust.trusted(localRuntime(), "local", folder),
				openExternal: (url) =>
					openOutside(url, "システムブラウザで開く (an HTML file)"),
				openInBuiltin: async (url, root) => {
					const browsers = this.browsers;
					if (browsers === undefined)
						throw new Error(
							"DevHub のブラウザはまだ動いていません。少ししてからやり直してください。",
						);
					await this.showWorkspacePage(workspaceId, "browser", {
						focus: true,
						...(asker === undefined ? {} : { asker }),
					});
					await browsers.openFile(workspaceId, url, root);
				},
			},
		);
	}

	/**
	 * A Workspace's Editor shown in its tree: its window with the keyboard
	 * in the tab on screen, else its first in reading order; with none, a
	 * new window right of the pane with the keys (`livePages.ts`).
	 */
	private async editorWindowShown(
		workspaceId: WorkspaceId,
		focus: boolean,
		/**
		 * The person's own press (a link), not an Agent's asking: where the
		 * tab is locked it opens over the pane with the keys, not in
		 * another tab.
		 */
		over = false,
	): Promise<void> {
		const tree = this.terminalLayout();
		// Where it goes is read from the tree: as the requests before this
		// one leave it.
		await tree.settled(workspaceId);
		const layout = tree.current(workspaceId);
		const tab = layout?.tabs[layout.active];
		const windows =
			layout === undefined
				? []
				: leaves(layout).filter((pane) => pane.of === "editor");
		const shown =
			windows.find((pane) => pane.id === tab?.focused) ?? windows[0];
		if (shown !== undefined) {
			await tree.show(workspaceId, "editor", pageOf(shown), { focus });
			return;
		}
		const beside = tab?.focused;
		const what = { kind: "new", of: "editor", editor: {} } as const;
		if (beside === undefined) await tree.newTab(workspaceId, { focus, what });
		else
			await tree.split(workspaceId, beside, "right", {
				focus,
				what,
				...(over ? { orOver: true } : {}),
			});
	}

	/**
	 * Show one of `workspaceId`'s pages, on screen with the Workspace
	 * selected: its tree (`terminal`), its browser's tab in front at its
	 * pane (a new tab when it has none), its Editor at its pane
	 * (`TreeLayout.show`). Every way a page is shown for the person comes
	 * here: a file opened (`devhub <file>`, a link, the review, an
	 * extension's `editor.open` with `reveal`), a chord, `pane show`.
	 *
	 * The one Workspace shown elsewhere is the Orchestrator row's: its
	 * terminal and its Editor, unless a helper Agent of it asks, are the
	 * board's Terminal and Editor tabs, and the screen stays the
	 * Orchestrator's (`docs/orchestrator.md`).
	 */
	private async showWorkspacePage(
		workspaceId: WorkspaceId,
		page: WorkspacePage,
		options: {
			readonly focus: boolean;
			readonly asker?: AgentId;
			readonly reason?: "explicit";
		},
	): Promise<void> {
		const model = this.coordinator.model;
		if (page === "editor") {
			await this.editorWindowShown(
				workspaceId,
				options.focus,
				options.asker === undefined,
			);
			if (options.focus && model.selectedWorkspaceId() !== workspaceId)
				await this.dispatchAwaiting({
					type: "select_context",
					context: { kind: "workspace", workspaceId },
					reason: "explicit",
				});
			// The keys are placed by main, as for every other page: the
			// Editor's own focus never takes them from another region (the
			// Sidebar, a terminal; `EditorController.mayTakeKeys`).
			if (options.focus) this.placeKeyboardOnSurface();
			return;
		}
		if (page === "browser") {
			const browsers = this.browsers;
			if (browsers === undefined)
				throw new Error(
					"DevHub のブラウザはまだ動いていません。少ししてからやり直してください。",
				);
			const tab =
				browsers.frontTab(workspaceId) ?? (await browsers.newTab(workspaceId));
			await this.pageInPane(workspaceId, "browser", String(tab), options.focus);
			return;
		}
		if (options.focus && model.selectedWorkspaceId() !== workspaceId)
			await this.dispatchAwaiting({
				type: "select_context",
				context: { kind: "workspace", workspaceId },
				...(options.reason === undefined ? {} : { reason: options.reason }),
			});
		if (options.focus) this.placeKeyboardOnSurface();
	}

	/**
	 * One of the content area's views took the keyboard by itself — a click.
	 * A focus main placed itself arrives here too, and changes nothing.
	 */
	private paneFocused(_pane: ContentFocus): void {
		// The keys are in the content now, whatever put them there (a click,
		// a file the Editor opened): not in the Sidebar any more, and the
		// next move in the tree takes them along.
		const left = this.keyboardInSidebar;
		this.keyboardInSidebar = false;
		if (left) this.publishLayoutState();
	}

	//#endregion

	/**
	 * A move made from the keyboard: make it, and take the keyboard there.
	 *
	 * The one rule for every chord that goes somewhere. The keyboard ends in
	 * what the move selected — the Sidebar is left too, because a chord typed
	 * there is not the Sidebar's own Return, which is the one keyboard
	 * selection that stays in the list.
	 *
	 * Placed once more after the move even when the move changed nothing.
	 * `Cmd+Q 0` on Scratch from the Sidebar selects what is already selected,
	 * and is still somebody asking to be in Scratch.
	 */
	private arrive(intent: UserIntent): void {
		this.keyboardInSidebar = false;
		this.dispatchOwn(intent);
		this.placeKeyboardOnSurface();
	}

	/**
	 * Put the keyboard on whatever the selection has on screen.
	 *
	 * One sentence now, where it used to be two. An Agent's pane was drawn by
	 * the App Shell page, so "focus the Agent" could not be a focus call at
	 * all — it was a message asking that page to go and find the pane in its
	 * own DOM, which is the whole of what `shell/focusHome.ts` was. The Agents
	 * are a child of the window like the editor now, so both halves are the
	 * window's one answer: the arrangement already says which child the keys
	 * belong to (`keyboardChild`), and this is asking it again.
	 *
	 * Both callers are "the keyboard should go back to the surface now" —
	 * swapping the halves of a split, and Escape out of the Sidebar — and they
	 * ask it here rather than each deciding, because two answers to one question
	 * is how the split ended up focusing the wrong pane once already.
	 */
	/**
	 * A placement the document said landed, checked once the focus settled
	 * (`shell/window/keyboard.ts`): a miss is logged with what the document
	 * saw and stands as a notice until a check holds, its 「もう一度」
	 * placing it again.
	 */
	private keyboardChecked(check: KeyboardCheckWire): void {
		if (check.kind === "held") {
			this.resolve(KEYBOARD_MISSED);
			return;
		}
		const said = `placement ${String(check.sequence)} on ${check.region} landed, but ${String(check.afterMs)} ms later the focus is on ${check.active} (document focused: ${String(check.documentFocused)}; the region's input: ${check.home ?? "none"})`;
		console.error(`[devhub] keyboard: ${said}.`);
		this.report({
			key: KEYBOARD_MISSED,
			summary: "キーがペーンに届いていません。",
			detail: "「もう一度」で、選んでいるペーンにキーを置き直します。",
			technical: said,
			actions: [
				{
					label: "もう一度",
					run: () => {
						this.placeKeyboardOnSurface();
					},
				},
			],
		});
	}

	private placeKeyboardOnSurface(): void {
		// The arrangement said "the Sidebar" a moment ago and says something
		// else now, so the window is told the new one before it is asked to
		// act on it. Said only then: otherwise the arrangement is the one the
		// last change of the projection said.
		const left = this.keyboardInSidebar;
		this.keyboardInSidebar = false;
		if (left) this.publishLayoutState();
		shellWindow().focusSurface();
	}

	/**
	 * Whether the person asked for the Sidebar, rather than for what is on
	 * screen.
	 *
	 * The one fact about the keyboard that is not a function of the model.
	 * Everything else — the workbench, the Agent beside it, which half of a
	 * split — is read off the selection, and this is not: selecting a
	 * Workspace while standing in the Sidebar is a perfectly ordinary thing to
	 * do and does not mean "and now leave". So it is a fact of its own, set by
	 * the one command that means it and cleared by the two that mean the
	 * opposite, and `publishLayoutState` is where it joins the rest.
	 */
	private keyboardInSidebar = false;

	/** The keyboard's host, which `devhub --tell run` runs a command through. */
	private chordHost: ChordHost | undefined;

	/**
	 * The command line's history: the `:` lines typed, oldest first, one for
	 * the window whatever each ran in (`editor/page/commandHistory.ts`).
	 * Memory only.
	 */
	private commandLineHistory: readonly string[] = [];

	/**
	 * `Cmd+Q :` — the command line (`docs/keybindings.md` "The command
	 * line"), opened by the document in what has the keys: in an Editor as
	 * its `:` opens it, anywhere else with no Editor (`editor/page/lineLayer.ts`).
	 * The key that opened it from another of DevHub's windows (Settings)
	 * brings this one to the front, or the keys would go on to that window
	 * (`ShellWindow.raise`).
	 */
	private openCommandLine(): void {
		if (!shellWindow().window.isFocused()) shellWindow().raise();
		// Opened from a page that has the keys: the line is the document's,
		// which asks for them as it opens; what is typed meanwhile waits.
		shellWindow().documentToTakeKeys();
		toDocument(CHANNELS.openCommandLine);
	}

	/** What the command line names now, for any line of the document (`commandLineNow`). */
	private async commandLineWire(): Promise<CommandLineNowWire> {
		const now = await this.commandLineNow();
		return {
			entries: now?.entries ?? [],
			extensionEditorCommands: this.enabledExtensionsValue.flatMap(
				(extension) => {
					const wire = extensionCommandWire(extension);
					return wire?.ex === undefined
						? []
						: [{ repository: wire.repository, name: wire.name, ex: wire.ex }];
				},
			),
		};
	}

	/** A `:` line typed, wherever it ran: last in the history, and every line opened after reads it. */
	private commandLineTyped(line: string): void {
		this.commandLineHistory = pushHistory(this.commandLineHistory, line);
		if (this.userDataPath !== undefined)
			try {
				writeHistory(historyPath(this.userDataPath), this.commandLineHistory);
			} catch (error) {
				console.error(
					`[devhub] the command line's history could not be written: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		toDocument(CHANNELS.commandLineHistoryChanged, this.commandLineHistory);
	}

	/**
	 * What the command line names now: every command, by the name a key
	 * binds it with — the registry (those that would do nothing now
	 * disabled), the extensions' and the person's commands, the keys in
	 * effect — and the Workspace and task its lines act on. Availability is the chord
	 * resolver itself, asked about the snapshot the line opens on.
	 */
	private async commandLineNow(): Promise<CommandLineNow | undefined> {
		const snapshot = this.chordSnapshot();
		if (!snapshot) return undefined;
		// The extensions' commands run for the Workspace in view, with or
		// without an Agent.
		const inView = resolveChord("show_editor", snapshot);
		const workspaceId =
			inView?.kind === "show-workspace-page"
				? parseWorkspaceId(inView.workspaceId)
				: undefined;
		// The task entries run on the task of the Agent in view.
		const besideAgent =
			workspaceId === undefined ? undefined : this.agentBesideIn(workspaceId);
		const taskId =
			besideAgent === undefined
				? undefined
				: this.orchestrator?.taskOfAgent(besideAgent.id)?.id;
		let user: NonNullable<Parameters<typeof commandLineEntries>[0]["user"]> =
			[];
		// The person's commands are asked of their commands.ts only when it
		// runs: with none there is nothing to ask, and one that cannot run is
		// said once by the running extensions, not on every line.
		const userRuns = this.runningExtensions()
			.config()
			.extensions.some(
				(extension) => extension.repository === USER_COMMANDS_REPOSITORY,
			);
		if (
			userRuns &&
			workspaceId !== undefined &&
			this.extensionHosts !== undefined
		) {
			try {
				user = await this.extensionHosts.listCommands(
					workspaceId,
					USER_COMMANDS_REPOSITORY,
				);
			} catch (failure: unknown) {
				// The line opens without them; why is said.
				this.report(
					this.noticeOf(errorWire(failure, "自分のコマンドの読み込み")),
				);
			}
		}
		// The selected Agent, as Restart Session finds it: the profiles of its
		// CLI it can be switched to (read from the settings, nothing asked).
		const restart = resolveChord("restart_agent", snapshot);
		const agentId =
			restart?.kind === "restart-agent" ? restart.agentId : undefined;
		const profiles =
			agentId === undefined
				? []
				: this.agentProfileChoices(agentId).filter((one) => !one.current);
		const entries = commandLineEntries({
			bindings: this.mainKeymap.bindings,
			available: (id) => resolveChord(id, snapshot) !== undefined,
			profiles,
			pages: this.pageExtensionsValue.flatMap((extension) =>
				extension.manifest.page === undefined
					? []
					: [
							{
								repository: extension.repository,
								title: extension.manifest.page.title,
							},
						],
			),
			notRunning: this.extensionsNotRunning(),
			...(taskId === undefined
				? {}
				: {
						task: {
							id: taskId,
							offers: taskCommandOffers(
								this.taskCommandsWire(),
								this.taskContext(taskId),
							),
						},
					}),
			extensions:
				workspaceId === undefined
					? []
					: this.enabledExtensionsValue.map((extension) => ({
							repository: extension.repository,
							title: extension.manifest.title,
							palette: extension.manifest.command?.palette ?? [],
						})),
			user,
		});
		return { entries, workspaceId, taskId, agentId };
	}

	/**
	 * A command line naming DevHub's command, read by the interpreter
	 * (`readLine`) and run through the path its key takes, from any line:
	 * what it says back (`LineAnswer`: refused and
	 * why, or the command's `--help`), or nothing when it ran. A failure while it runs is said as a notice.
	 */
	private async runCommandLineText(
		host: ChordHost,
		now: CommandLineNow,
		line: string,
	): Promise<LineAnswer | undefined> {
		const fail = (failure: unknown): void => {
			this.report(this.commandFailure(failure, "コマンドの実行"));
		};
		const read = readLine(commandLineTable(now.entries), line);
		if (read.kind === "refused") return { kind: "refused", why: read.message };
		if (read.kind === "help")
			return {
				kind: "help",
				command: `:${read.command.name} --help`,
				text: helpText(read.command),
			};
		const name = read.invocation.command.name;
		if (isPaneCommandName(name)) {
			// As typed: the line's own quoting is kept (a binding's args and
			// `devhub --tell` give the same command its words).
			this.runPaneLine(this.panes().run(read.invocation, PERSON_OWN));
			return undefined;
		}
		const profile = agentProfileOf(name);
		if (profile !== undefined) {
			if (now.agentId !== undefined)
				this.requestSwitchProfile(now.agentId, profile).catch(fail);
			return undefined;
		}
		if (isExtensionRowId(name)) {
			const extensionRow = parseExtensionRowId(name);
			// One that does not run: why, and the way to Settings ▸ Extensions.
			if (
				extensionRow.action.kind === "info" &&
				this.pointToExtensionSettings(extensionRow.repository)
			)
				return undefined;
			if (extensionRow.action.kind === "forget") {
				// `devhub --tell extensions forget`'s act, the person's.
				const forgotten = this.extensionService().forget(
					extensionRow.repository,
				);
				if (forgotten) this.extensionsChanged();
				return forgotten
					? undefined
					: {
							kind: "refused",
							why: `${extensionRow.repository} の承認は記録されていません`,
						};
			}
			if (extensionRow.action.kind === "task") {
				if (now.taskId !== undefined)
					this.runTaskCommand(
						now.taskId,
						extensionRow.repository,
						extensionRow.action.id,
					).catch(fail);
				return undefined;
			}
			if (now.workspaceId !== undefined)
				this.runExtensionRow(now.workspaceId, extensionRow);
			return undefined;
		}
		const ran = runCommandSettled(
			host,
			name,
			lineWords(read.invocation.text),
			"explicit",
		);
		if (ran.outcome !== "done") return nothingNow(name);
		// What settles later (the Orchestrator's start) is waited for: its
		// failure is the line's, said where it was run.
		await ran.settled;
		return undefined;
	}

	/** A line naming DevHub's command (`CommandLineBridge.runCommandLine`), in an Editor or not. */
	private async runCommandLineFrom(line: string): Promise<LineAnswer | null> {
		const host = this.chordHost;
		if (host === undefined)
			return {
				kind: "refused",
				why: "キーボードのホストはまだ動いていません。少ししてからやり直してください。",
			};
		const now = await this.commandLineNow();
		if (now === undefined)
			return {
				kind: "refused",
				why: "実行する対象が画面にありません",
			};
		return (await this.runCommandLineText(host, now, line)) ?? null;
	}

	/**
	 * An extension's info or log, on the command line, for the Workspace in
	 * view: in the Editor. A failure is said, never swallowed.
	 */
	private runExtensionRow(
		workspaceId: WorkspaceId,
		row: ReturnType<typeof parseExtensionRowId>,
	): void {
		const fail = (failure: unknown): void => {
			this.report(this.commandFailure(failure, "コマンドの実行"));
		};
		if (row.action.kind === "task" || row.action.kind === "forget") {
			fail(new Error(`${row.action.kind} is not a Workspace's row`));
			return;
		}
		const kind = row.action.kind;
		// A command's output: the Editor is shown with it below its current
		// window, the keys staying where they were (`docs/editor.md`
		// "Command output").
		this.showWorkspacePage(workspaceId, "editor", { focus: false })
			.then(() => {
				this.editors?.showExtension(workspaceId, row.repository, kind);
			})
			.catch(fail);
	}

	/**
	 * Stop an Agent, asking first, exactly as its own row does.
	 *
	 * The row dispatches `stop_agent` and draws the confirmation the model asks
	 * for; a chord cannot draw anything, so it opens the same confirmation on
	 * the modal layer with the same token. One question, one wording, one
	 * `confirm_stop_agent` — the chord is another way to press the row's button
	 * and not a second way to stop an Agent.
	 */
	private requestCloseAgent(agentId: string): void {
		void this.dispatchFromPage({ type: "stop_agent", agentId }).then(
			(outcome) => {
				// An idle Agent is stopped without a question — the model decides
				// that, from `interruptsNothing` — and then there is no confirmation in
				// the outcome and nothing to open.
				this.raiseCloseConfirmation(outcome, agentId);
			},
		);
	}

	/**
	 * Restart an Agent's session, asking first exactly as the Sidebar's
	 * Restart Session does: `/restart` and the chord cannot draw the question,
	 * so it goes on the modal layer with the same token (`requestCloseAgent`).
	 */
	private async requestRestartAgent(agentId: string): Promise<void> {
		this.raiseCloseConfirmation(
			await this.dispatchFromPage({ type: "restart_agent", agentId }),
			agentId,
		);
	}

	/**
	 * Getting rid of a workspace, whatever kind of workspace it is.
	 *
	 * **One path**, and this is it: the `Cmd+Q Shift+W` chord, `Cmd+Q X` on a
	 * workspace row, File ▸ Close Workspace, the sidebar's own close button and
	 * the Unavailable pane's all arrive here, because "close this" has to mean
	 * one thing. It used to mean several — the sidebar had a close button and a
	 * separate trash button and the chord only knew about the first; later the
	 * menu item and the surface pane dispatched the raw lifecycle intent — so
	 * whether a worktree survived depended on which control you happened to
	 * press.
	 *
	 * A close that failed is not a different act and has no separate entry: it
	 * is this same close, asked for again. What the model does with it is the
	 * model's, from state the model already holds.
	 *
	 * A worktree is a folder git made so that work could happen somewhere.
	 * Closing the workspace and leaving the folder behind is how a machine fills
	 * up with checkouts nobody can account for, so closing a worktree deletes
	 * it. What is *asked* is decided by whether there is anything in it to lose:
	 *
	 * - Not a worktree: the ordinary close, unchanged.
	 * - A clean worktree: removed without a question. git can rebuild it in a
	 *   second, and a question whose answer is always yes is what teaches people
	 *   to dismiss the ones that matter. Not `--force`, so if DevHub's "clean"
	 *   was a stale poll git refuses and nothing has happened.
	 * - A dirty worktree, or one DevHub could not read: the three-way question.
	 *   Not knowing is not clean, and the question is the safe branch.
	 *
	 * # When two things are worth asking about
	 *
	 * The folder and the work inside it are two different losses, and either
	 * can apply on its own, so they are two questions in one fixed order: the
	 * **folder first**, then the **close**. The folder question is the one that
	 * cannot be undone and the one whose answer decides whether there is
	 * anything left to close, so asking it second would be asking about a
	 * checkout that may be about to be deleted anyway.
	 *
	 * Neither is asked when there is nothing to lose: a clean worktree is
	 * removed without a word, and a workspace whose Agents are all idle closes
	 * without one — see `agentsInspection`. So the common case still asks
	 * nothing at all, and the two-sheet case is exactly the case where two
	 * different things were at stake.
	 */
	private closeWorkspaceOrWorktree(workspaceId: string): void {
		const workspace = this.coordinator.model.workspaces.find(
			(candidate) => candidate.id === workspaceId,
		);
		if (!workspace) return;
		// The orchestrator holds it too: the person only lets go of it
		// (`Coordinator.closeWorkspace`), so there is no folder to ask about.
		if (workspace.pinned && workspace.managed) {
			this.requestCloseWorkspace(workspaceId, "keep");
			return;
		}
		const repository = this.lastRepositoryStatus.workspaces.find(
			(entry) => entry.workspaceId === workspaceId,
		);
		// The same predicate the sidebar's button reads to decide what to call
		// itself, so the label and the act cannot disagree.
		if (!closingDeletesWorktree(repository, workspace.root)) {
			this.requestCloseWorkspace(workspaceId, "keep");
			return;
		}
		if (repository?.dirty === false) {
			this.requestCloseWorkspace(workspaceId, "remove");
			return;
		}
		shellWindow().modals.openModal({
			kind: "worktree-close",
			workspaceId,
			label:
				this.snapshot()?.workspaces.find((one) => one.id === workspaceId)
					?.label ?? workspace.root,
			// As every surface names a folder: from the home, not the disk's root.
			root: abbreviateHome(workspace.root, this.homeOf(workspace.location)),
			...(repository?.branch === undefined
				? {}
				: { branch: repository.branch }),
			...(repository?.dirty === undefined ? {} : { dirty: repository.dirty }),
		});
	}

	/**
	 * Put a question main raised on screen, if there is one to put there.
	 *
	 * Every way of closing something ends in an outcome, and an outcome that
	 * says `confirmation_required` is a question nobody has been asked yet. It
	 * goes to the one sheet that asks it — the same one a close started from
	 * the page opens — so a close cannot quietly stop halfway. The alternative
	 * was what this replaces: an outcome nobody read, and a row that stayed.
	 */
	private raiseCloseConfirmation(
		outcome: AppOutcomeWire,
		agentId?: string,
	): AppOutcomeWire {
		if (outcome.kind === "confirmation_required") {
			shellWindow().modals.openModal({
				kind: "close-confirmation",
				confirmationId: outcome.confirmationId,
				purpose: outcome.purpose,
				...(agentId === undefined ? {} : { agentId }),
			});
		}
		return outcome;
	}

	/**
	 * Ask to close a workspace, from a command with nobody waiting on it.
	 *
	 * The menu item and the `Cmd+Q Shift+W` chord are the same command, so they
	 * are the same line: one intent, and a failure that goes to the error
	 * surface the way every other unwatched failure does.
	 *
	 * A close that has something to ask about is *asked*, through
	 * `raiseCloseConfirmation`. This used to drop the `confirmation_required`
	 * outcome on the floor, so closing a workspace with an Agent in it — or an
	 * unsaved editor — did nothing at all and said nothing about why.
	 */
	private requestCloseWorkspace(
		workspaceId: string,
		worktree: WorktreeDisposition,
	): void {
		// One intent, whatever state the workspace is in. Choosing between a
		// fresh close and a retry used to happen here, from the workspace's own
		// state — a branch in a caller, which every other caller then had to
		// grow its own copy of or send the wrong one. A close that failed is
		// the same close, asked for again (`Coordinator.closeWorkspace`).
		void this.dispatchAwaiting({
			type: "request_close_workspace",
			workspaceId: parseWorkspaceId(workspaceId),
			worktree,
			byPerson: true,
		}).then((settled) => {
			this.raiseCloseConfirmation(this.outcomeOf(settled));
		});
	}

	get terminalRuntime(): TerminalWiring | undefined {
		return this.terminalsWiring;
	}

	/**
	 * What the socket a person is asking DevHub to move to looks like.
	 *
	 * Read-only, and the same probe the runtime uses for its own health, so the
	 * question the confirmation asks is the situation the migration will meet.
	 */
	async preflightTerminalSocket(name: string): Promise<TerminalPreflight> {
		const wiring = this.terminalsWiring;
		if (!wiring)
			throw new Error(
				"ターミナルのランタイムはまだ動いていません。少ししてからやり直してください。",
			);
		return (await wiring.local()).preflight(socketName(name));
	}

	/**
	 * Move DevHub's terminal sessions onto another socket.
	 *
	 * The order is the whole correctness argument. Every attached client is
	 * detached first, because a client of a session that is about to be killed
	 * is a client reading a closed pipe. Then one transition permit is held
	 * across the entire migration, so no ordinary operation can create a session
	 * on the socket being left behind — which is why the calls inside are the
	 * ungated `transition*` variants: taking the gate again under a permit we
	 * are already holding would deadlock, by design.
	 *
	 * Nothing here is caught. A migration that fails part-way must surface as a
	 * failure with the effective socket unchanged, not as an app that quietly
	 * believes it moved.
	 */
	/**
	 * Run something a question is waiting for, bounded and abandonable.
	 *
	 * Every lookup the picker starts goes through here, and that is the point:
	 * the rule is one deadline, one token, one sentence when it expires, and a
	 * rule stated once cannot be applied differently by the next handler that
	 * needs it. Each of these has parts with timeouts of their own — a source
	 * walk, a `git`, a `gh` — and none of those say anything about the sum,
	 * which is the number the person is actually waiting out.
	 *
	 * Starting one ends the one before it. There is one question on screen, so a
	 * second lookup means the answer to the first is not wanted: that is what
	 * makes typing a new query cancel the old search without the page having to
	 * say so.
	 *
	 * `what` is the subject of the sentence a person reads when it expires, so
	 * it is written as a noun phrase — "example/widget", "the folders a clone
	 * could go into" — and never as a verb or a channel name.
	 */
	private async boundedLookup<T>(
		what: string,
		run: (cancel: CancellationToken) => Promise<T>,
	): Promise<T> {
		this.pickerLookup?.cancel();
		const cancel = new CancellationToken();
		this.pickerLookup = cancel;
		try {
			return await this.deadlinedLookup(what, run, cancel);
		} finally {
			if (this.pickerLookup === cancel) this.pickerLookup = undefined;
		}
	}

	/**
	 * A lookup with the deadline `boundedLookup` puts on the sheet's, without
	 * taking the sheet's place: the command line's own lookup must not cancel
	 * a person's open Assign Issue sheet, nor wait on an SSH host forever.
	 */
	private async deadlinedLookup<T>(
		what: string,
		run: (cancel: CancellationToken) => Promise<T>,
		cancel: CancellationToken = new CancellationToken(),
	): Promise<T> {
		// Which of the two ways this could end, because they are not the same
		// thing to say. A deadline is DevHub giving up and owes the person a
		// sentence; a person pressing Escape is not a failure and owes them
		// nothing, least of all a refusal for a question they withdrew.
		let expired = false;
		const timer = setTimeout(() => {
			expired = true;
			cancel.cancel();
		}, REPOSITORY_LOOKUP_DEADLINE_MS);
		try {
			return await run(cancel);
		} catch (error: unknown) {
			if (expired) {
				throw workspaceFailure(
					`${what} が ${String(
						REPOSITORY_LOOKUP_DEADLINE_MS / 1000,
					)} 秒以内に見つかりませんでした。DevHub の問い合わせ先（ワークスペースのソースか git）が応答しませんでした。`,
				);
			}
			if (cancel.isCancelled) {
				// Nobody is reading this: the page stopped waiting, which is why
				// the lookup stopped. It is thrown rather than answered with an
				// empty list so that a caller who somehow is still listening
				// cannot mistake "withdrawn" for "there is nothing".
				throw workspaceFailure("検索はキャンセルされました。");
			}
			throw namedFailure(error);
		} finally {
			clearTimeout(timer);
		}
	}

	async changeTerminalSocket(name: string): Promise<void> {
		const wiring = this.terminalsWiring;
		if (!wiring)
			throw new Error(
				"ターミナルのランタイムはまだ動いていません。少ししてからやり直してください。",
			);
		await changeSocket(
			{
				current: this.state.tmux.effective_socket_name,
				letGo: () => {
					wiring.service.surfaces.detachAll();
				},
				machines: () => this.workspaceMachines(),
				runtimeFor: (machine) => wiring.runtimes.for(runtimeById(machine)),
				adopt: async (next) => {
					await wiring.runtimes.setEffectiveSocket(next);
					this.state.tmux.effective_socket_name = next;
					await this.saveState();
				},
			},
			name,
		);
	}

	windowFocusChanged(focused: boolean): void {
		this.shellFocused = focused;
		// Coming back to the window is a reason to look at the repositories
		// again, and the trigger DevHub was missing: a person leaves for a
		// terminal, commits, switches a branch, comes back — and until the poll's
		// minute was up the Sidebar showed them what it looked like before they
		// left. This is what VS Code's git extension does on
		// `window.onDidChangeWindowState`, and what the GitHub Pull Requests
		// extension does with its own queries. The watcher decides whether it is
		// worth a round; blur is not a trigger for anything.
		if (focused) this.repositoryStatus.focused();
		// Dispatched rather than awaited: nothing about a focus change has an
		// effect to wait for, and this is called from a window event that has
		// nowhere to put a rejected promise. A throw here is a trouble in the model
		// and belongs on the console with its stack, not swallowed.
		this.coordinator.dispatchUser({
			intentId: parseIntentId(randomUUID()),
			operationId: this.freshOperationId(),
			intent: { type: "window_focus_changed", focused },
		});
		this.drain();
	}

	/**
	 * One round of the reconciler, about one machine.
	 *
	 * The machine is carried by the intent rather than worked out downstream,
	 * because a round *is* one question to one tmux server: the loop that asked
	 * is the loop that knows which one, and the answer is only ever complete
	 * for that machine.
	 */
	private async reconcileAgentsOn(machine: RuntimeId): Promise<void> {
		await this.dispatchAwaiting({ type: "reconcile_agents", machine });
	}

	/**
	 * Let go of a machine no Workspace is on any more.
	 *
	 * Both halves together, because they are one machine: the connection and
	 * the tmux adapter that speaks over it. Keeping either would be a
	 * multiplexed ssh master held open for a host nothing is asking about, and
	 * a `devhub --metrics` reading for a machine that has gone.
	 *
	 * The sessions over there are untouched. Reopening a Workspace on that host
	 * builds both again and finds them by their markers, which is the same
	 * thing a restart does.
	 */
	private releaseIdleMachines(): void {
		const live = new Set(this.workspaceMachines());
		for (const runtime of liveRuntimes()) {
			if (runtime.id === "local" || live.has(runtime.id)) continue;
			this.terminalsWiring?.runtimes.forget(runtime.id);
			// Nothing will ask this machine again, so nothing could ever retract
			// a condition about it: it goes now, with the machine.
			this.machineConditions.forget(runtime.id);
			this.launchers.delete(runtime.id);
			this.launcherStatus.delete(runtime.id);
			// A machine DevHub could not let go of is a machine it may still have
			// a connection and sessions on, which is worth more than a log line.
			void disposeRuntime(runtime.id);
		}
	}

	/**
	 * Write the state file, with the machines DevHub owns sessions on brought
	 * up to date.
	 *
	 * Every save goes through here, because "this DevHub has owned sessions on
	 * that machine" becomes true the moment a Workspace is open on it and there
	 * is no later moment at which anything else would notice. The list only
	 * grows here; the sweep is the one thing that shortens it, and only for a
	 * machine it found clean and unused.
	 */
	/**
	 * `saveState` from a change made in passing: a failure is said under
	 * `STATE_NOT_SAVED` with 「再試行」, which saves the state as it is then
	 * (a whole file, written again).
	 */
	private saveStateSaid(): void {
		this.saveState().catch((error: unknown) => {
			this.report(
				this.noticeOf(
					withDetail(
						errorWireAt("persistence_degraded"),
						this.persistenceReason(error),
					),
					{
						key: STATE_NOT_SAVED,
						retry: () => {
							this.saveStateSaid();
						},
					},
				),
			);
		});
	}

	private async saveState(): Promise<void> {
		const remembered = new Set(this.state.session_machines);
		for (const machine of this.workspaceMachines()) remembered.add(machine);
		this.state.session_machines = [...remembered];
		await this.stateStore.saveState(this.state);
		// Saved: a save that failed before (`STATE_NOT_SAVED`) is over.
		this.resolve(STATE_NOT_SAVED);
	}

	//#region sessions across worktrees, and the names they were given

	/**
	 * What a listing of `root`'s earlier sessions knows beyond the CLI's own
	 * store: the repository's worktrees, so another branch's sessions are
	 * listed with it, and the names people gave the Agents that ran them.
	 * A folder git says is in no repository lists its own; a git that cannot
	 * be asked (none on the machine, a refusal, a timeout) refuses the
	 * listing with its reason, in every list that reads through here, rather
	 * than leaving the other worktrees' sessions out without a word.
	 */
	private async listingContext(
		runtime: Runtime,
		root: string,
		kind: AgentProfileKind,
	): Promise<ListingContext> {
		let repository: RepositoryWorktrees | undefined;
		try {
			repository = await repositoryWorktrees(
				await this.gitCommand(runtime),
				await runtime.realpath(root),
				(clone) =>
					removedWorktreesOf(this.state.removed_worktrees, runtime.id, clone),
			);
		} catch (error: unknown) {
			console.warn(`[sessions] ${failureText(error)}`);
			throw error;
		}
		const names = isFollowedKind(kind)
			? this.sessionNames(kind)
			: new Map<string, string>();
		const known = isFollowedKind(kind)
			? this.sessionMeta.known(kind)
			: new Map<string, KnownSession>();
		return {
			...(repository === undefined ? {} : { repository }),
			nameOf: (session) => names.get(session),
			metaOf: (session) => known.get(session),
		};
	}

	/**
	 * Every session of `kind`'s CLI a person-given name is known for: those
	 * written down (`state.session_names`), and the sessions the named Agents
	 * running now were started on, which win.
	 */
	private sessionNames(kind: SessionNameKind): Map<string, string> {
		const names = new Map<string, string>();
		for (const record of this.state.session_names.toReversed()) {
			if (record.kind === kind) names.set(record.session, record.name);
		}
		for (const workspace of this.coordinator.model.workspaces) {
			for (const agent of workspace.agents) {
				if (!agent.named || agent.profile.kind !== kind) continue;
				const session = resumedSession(kind, agent.profile.args);
				if (session !== undefined) names.set(session, agent.displayName);
			}
		}
		return names;
	}

	/**
	 * The name to give back to an Agent started on `session`: the one
	 * `session_names` has, else a person-given one the meta index kept.
	 */
	private givenSessionName(
		kind: SessionNameKind,
		session: string,
	): string | undefined {
		const indexed = this.sessionMeta.index.of(kind, session);
		return (
			sessionNameOf(this.state.session_names, kind, session) ??
			(indexed?.named === true ? indexed.name : undefined)
		);
	}

	/**
	 * Set `meta`'s pairs and the managed flag on an Agent, after this save
	 * (each is an intent).
	 */
	private restoreSessionMeta(
		agentId: AgentId,
		meta: Readonly<Record<string, string>>,
		managed: boolean,
	): void {
		queueMicrotask(() => {
			void (async () => {
				const terminal = this.coordinator.model.workspaces
					.flatMap((workspace) => workspace.agents)
					.some((agent) => agent.id === agentId && !turnReadable(agent));
				if (managed && terminal)
					console.log(
						`[devhub] Agent ${agentId}: its session was managed, and it goes on as a terminal: not put back under the orchestrator's management (DevHub cannot read what a terminal's turns did)`,
					);
				else if (managed)
					// Its own failure: the metadata is given back all the same.
					await this.dispatchAwaiting({
						type: "set_agent_managed",
						agentId,
						managed: true,
					}).catch(
						this.sayFailure(
							`${this.agentCalled(agentId)} をオーケストレーターの管理下に戻す処理`,
						),
					);
				for (const [key, value] of Object.entries(meta)) {
					await this.dispatchAwaiting({
						type: "set_agent_meta",
						agentId,
						key,
						value,
					});
				}
			})().catch(
				this.sayFailure(
					`${this.agentCalled(agentId)} にセッションのメタデータを戻す処理`,
				),
			);
		});
	}

	/** Write down that `session` was the named Agent `name`'s. Saved with the next save. */
	private rememberSessionName(
		kind: AgentProfileKind,
		session: string,
		name: string,
	): void {
		if (!isFollowedKind(kind)) return;
		this.state.session_names = rememberSessionName(this.state.session_names, {
			kind,
			session,
			name,
			at: Date.now(),
		});
	}

	/** The Agents the name sweep has seen, and the name it wrote down for each. */
	private sweptAgents: Map<AgentId, string | undefined> | undefined;

	/**
	 * Keep `session_names` in step with the Agents, on every save.
	 *
	 * Two things, both about Agents the sweep has not seen as they are now:
	 *
	 * - **A named Agent** has its session written down under its name: the
	 *   one its CLI named (`sessionNamed`), else the one its record resumed
	 *   (`resumedSession`), else a terminal Agent's, read from its processes
	 *   once per name. A GUI Agent whose CLI has named none yet is not asked:
	 *   `sessionNamed` writes it down when its CLI names one. Its close
	 *   writes it down again (`closedAgentOf`), which catches the rest.
	 *   Nothing here asks a GUI Agent's conversation anything.
	 * - **An Agent started on a session that had a name** — from New Agent's
	 *   earlier sessions, `/resume` in another worktree, `devhub` — is given
	 *   that name back, as Reopen Closed gives it back. Only an Agent started
	 *   since DevHub did: one that was already running when it started has
	 *   been seen by whoever renamed it or reset its name (`persist` counts
	 *   the Agents of the state file as seen before its first sweep).
	 */
	private sweepSessionNames(): void {
		const agents = this.coordinator.model.workspaces.flatMap(
			(workspace) => workspace.agents,
		);
		const swept = (this.sweptAgents ??= new Map());
		for (const agent of agents) {
			const kind = agent.profile.kind;
			if (!isFollowedKind(kind)) continue;
			const resumed = resumedSession(kind, agent.profile.args);
			const seen = swept.has(agent.id);
			if (!seen && !agent.named && resumed !== undefined) {
				const name = this.givenSessionName(kind, resumed);
				if (name !== undefined) {
					swept.set(agent.id, name);
					const agentId = agent.id;
					// After this save: a rename is an intent of its own.
					queueMicrotask(() => {
						void this.dispatchAwaiting({
							type: "rename_agent",
							agentId,
							displayName: name,
						}).catch(
							this.sayFailure(
								`${this.agentCalled(agentId)} にセッション名 ${name} を戻す処理`,
							),
						);
					});
					continue;
				}
			}
			const name = agent.named ? agent.displayName : undefined;
			if (seen && swept.get(agent.id) === name) continue;
			swept.set(agent.id, name);
			if (name === undefined) continue;
			const known = this.sessionMeta.sessionKnown(agent.id) ?? resumed;
			if (known !== undefined) {
				this.rememberSessionName(kind, known, name);
				continue;
			}
			// Its CLI has named no session yet: `sessionNamed` writes the
			// name down when it does.
			if (agent.presentation === "gui") continue;
			const agentId = agent.id;
			void this.sessionAtClose(agentId).then((session) => {
				// None read: its close asks again (`closedAgentOf`).
				if (session === undefined) return;
				const now = this.coordinator.model.agent(agentId);
				if (now?.named !== true) return;
				const before = this.state.session_names;
				this.rememberSessionName(kind, session, now.displayName);
				if (this.state.session_names !== before) {
					this.saveStateSaid();
				}
			});
		}
		for (const agentId of [...swept.keys()]) {
			if (!agents.some((agent) => agent.id === agentId)) swept.delete(agentId);
		}
	}

	/**
	 * A GUI Agent's CLI named its session `session` — its first, or another
	 * after `/resume` (`ConversationRegistry.onSession`,
	 * `EngineClient.onSession`): the session-meta keeper knows it from now
	 * on and writes the Agent's pairs down under it, and a named Agent's name
	 * is written down for it. Once per session named; the save path never
	 * asks for it (`sweepSessionNames`).
	 */
	private sessionNamed(agentId: AgentId, session: string): void {
		const agent = this.coordinator.model.agent(agentId);
		if (agent === undefined) return;
		const kind = agent.profile.kind;
		if (!isFollowedKind(kind)) return;
		if (!this.sessionMeta.sessionNamed(agent, session)) return;
		if (!agent.named) return;
		const before = this.state.session_names;
		this.rememberSessionName(kind, session, agent.displayName);
		if (this.state.session_names !== before) this.saveStateSaid();
	}

	/**
	 * After `/resume` in a GUI Agent: an Agent with no name of its own takes
	 * the name the session was given.
	 */
	private async sessionResumedIn(
		agentId: AgentId,
		session: string,
	): Promise<void> {
		const agent = this.coordinator.model.agent(agentId);
		const kind = agent?.profile.kind;
		if (agent === undefined) return;
		if (!isFollowedKind(kind)) return;
		const kept = this.sessionMeta.resumedIn(agent, session);
		if (kept !== undefined)
			this.restoreSessionMeta(agentId, kept.meta, kept.managed);
		if (agent.named) return;
		const name = this.givenSessionName(kind, session);
		if (name === undefined) return;
		await this.dispatchAwaiting({
			type: "rename_agent",
			agentId,
			displayName: name,
		});
	}

	/**
	 * Go on with a session of another worktree of the repository at `place`,
	 * in that worktree: see `sessionWorktree.ts`. The Workspace is opened (or
	 * focused) under the selection's, the session carried where its CLI will
	 * look for it, and an Agent of the profile started there on it.
	 */
	private async resumeSessionElsewhere(
		request: ResumeElsewhereWire,
		focus?: IntentFocus,
		model?: StartModel,
	): Promise<AppOutcomeWire> {
		if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(request.session)) {
			throw workspaceFailure(
				`${request.session} はセッション ID ではありません。`,
			);
		}
		const location = workspaceLocation(request.place);
		const runtime = runtimeFor(location);
		// Asked before a worktree is made or a Workspace opened: a session
		// its CLI no longer keeps has nothing to go on with there.
		await this.sessionKept(request);
		const root = await resumeFolder(
			await this.gitCommand(runtime),
			request.place.path,
			request.worktree,
		);
		const target: WorkspacePlaceWire = { ...request.place, path: root };
		const { profile } = await this.sessionsProfile(target, request.profileId);
		if (profile.kind === "claude" && request.cwd !== undefined) {
			await carryClaudeSession(
				runtime,
				profile,
				request.cwd,
				root,
				request.session,
			);
		}
		const opening = requestedLocation(target);
		let workspaceId: WorkspaceId;
		if (focus === "none") {
			workspaceId = await this.openFolderUnfocused(opening, "below-selection");
		} else {
			await this.openFolder(opening, undefined, "below-selection", "for-agent");
			workspaceId = this.openedWorkspaceId(opening);
		}
		const settled = await this.dispatchAwaiting({
			type: "create_agent",
			workspaceId,
			profileId: agentProfileId(request.profileId),
			resume: sessionId(request.session),
			...(focus === undefined ? {} : { focus }),
			...(model === undefined ? {} : { model }),
		});
		return this.outcomeOf(settled);
	}

	/**
	 * Refuse (`ResumeRefused`) when the CLI no longer keeps the session where
	 * it ran, asked of its store by the id (`sessionPresent`).
	 */
	private async sessionKept(request: ResumeElsewhereWire): Promise<void> {
		if (request.cwd === undefined) return;
		const { runtime, profile } = await this.sessionsProfile(
			request.place,
			request.profileId,
		);
		if (await sessionPresent(runtime, profile, request.cwd, request.session))
			return;
		throw new ResumeRefused({
			kind: "session_gone",
			cli: profile.displayName,
			folder: request.cwd,
		});
	}

	/**
	 * A person's resume of a session of another worktree (the New Agent
	 * sheet's row, `/resume`): `resumeSessionElsewhere`, and a refusal said.
	 *
	 * A removed worktree is made again (`resumeFolder`), so what refuses it
	 * is the CLI no longer keeping the session: that has opened and drawn
	 * nothing, so nothing is taken back, and the notice says so.
	 * Undefined: it was refused, and said.
	 */
	private async resumeElsewhereAnswered(
		request: ResumeElsewhereWire,
	): Promise<AppOutcomeWire | undefined> {
		try {
			return await this.resumeSessionElsewhere(request);
		} catch (error: unknown) {
			if (!(error instanceof ResumeRefused)) throw error;
			this.report({
				summary: errorWireAt("conversation_not_resumable").summary,
				detail: obstacleSaid(error.obstacle),
				technical: `session ${request.session} (${request.profileId}) ran in ${request.cwd ?? request.worktree.root}; worktree ${request.worktree.root}, branch ${request.worktree.branch ?? "(none recorded)"}; refused: ${error.obstacle.kind}: ${error.message}`,
			});
			return undefined;
		}
	}

	/**
	 * A task's stopped agent, resumed by the person from its pill: `agent
	 * resume <id>`'s path, then shown. A refusal for what the resume needs
	 * (`ResumeRefused`) opened and drew nothing: it is one notice in the
	 * person's words (`obstacleSaid`; the CLI's own sentence is the journal's),
	 * and the board reads the obstacles again so the pill stops offering it.
	 * What is not in the way is torn down first (`agent resume`: a broken row
	 * on the session is stopped), then the CLI started afresh on the id.
	 * Undefined: refused, and said.
	 */
	private async resumeTaskAgent(agentId: string): Promise<string | undefined> {
		let answer: TellAnswer;
		try {
			answer = await this.tellFromCli(
				{ verb: "agent-resume", session: agentId, byPerson: true },
				undefined,
			);
		} catch (error: unknown) {
			// What a machine or the CLI answered on the way (its sessions not
			// read, a launch the CLI refused) is the person's news in its own
			// named words, never a bare error.
			if (error instanceof NamedFailure) {
				this.report(this.noticeOf(error.wire));
				return undefined;
			}
			if (!(error instanceof ResumeRefused)) throw error;
			this.report({
				summary: errorWireAt("conversation_not_resumable").summary,
				detail: obstacleSaid(error.obstacle),
				technical: error.message,
			});
			return undefined;
		}
		const running = (answer.data as { agentId?: unknown } | undefined)?.agentId;
		if (typeof running !== "string") throw new Error(answer.message);
		this.arrive(
			intentFromWire({
				type: "select_context",
				context: { kind: "agent", agentId: running },
				reason: "explicit",
			}),
		);
		return running;
	}

	/**
	 * An ended task agent's conversation, read from its CLI's stored session
	 * without starting the CLI (statiolake/project-items#268): Claude's
	 * session file, folded by the adapter that would draw it resumed, as
	 * the events a live conversation sends. What DevHub cannot read so is
	 * said, never drawn as an empty conversation: Codex's past comes only
	 * from its app server, which is the CLI.
	 */
	private async endedConversation(
		agentId: string,
	): Promise<EndedConversationWire> {
		const found = this.requireOrchestrator().resumeTarget(agentId);
		if (found === undefined)
			throw new Error(`${agentId} はどのタスクのエージェントでもありません`);
		if (found.live !== undefined)
			throw new Error(
				`${found.agent.name} は動いています。そのページで見てください`,
			);
		const { agent } = found;
		const session = agent.sessions.at(-1);
		if (session === undefined)
			return {
				kind: "unreadable",
				why: `${agent.name} には会話が残っていません。`,
			};
		if (agent.kind !== "claude")
			return {
				kind: "unreadable",
				why: `${agent.kind === "codex" ? "Codex" : (agent.kind ?? "この CLI")} の会話は CLI を起動しないと読めません。再開すると表示されます。`,
			};
		if (agent.profileId === undefined || agent.folder === undefined)
			throw new Error(
				`${agent.name} にはセッションを読むためのプロファイルもフォルダも残っていません`,
			);
		const place = tellPlace(agent.folder, agent.machine ?? "local");
		const { runtime, profile } = await this.sessionsProfile(
			place,
			agent.profileId,
		);
		const history = await claudeHistory(
			runtime,
			profile,
			agent.folder,
			session,
		);
		const adapter = new ClaudeAdapter(`ended-${agentId}`);
		const events = [
			JSON.stringify({ type: "devhub_resume", session }),
			...history,
		].flatMap((line) => adapter.received(line).events);
		return { kind: "events", events };
	}

	/**
	 * The task records brought up to date with the work agents open now
	 * (`OrchestratorService.observeWork`); those it marked stopped are asked
	 * once what their CLI keeps and what their folder is (`askedAtStop`).
	 */
	private observeWork(live: readonly LiveTaskAgent[]): void {
		const stopped = this.orchestrator?.observeWork(live, this.openAgentIds());
		if (stopped !== undefined && stopped.length > 0)
			void this.askedAtStop(stopped);
	}

	/**
	 * What stands in the way of going on with each just-stopped task agent,
	 * asked once now and written on its record, the facts the board's pill
	 * reads: whether its CLI keeps the session it ran, asked of the CLI's
	 * store by the id (`sessionPresent`) — a CLI that stopped before it wrote
	 * its session down keeps none — (`TaskAgent.sessionGone`), and what its
	 * folder is (`TellService.folderObstacle`: a file, or gone with no one
	 * clone to make it again; `TaskAgent.folderGone`). They change after
	 * that only by what the person does outside DevHub, so they are asked
	 * again only by a resume; a worktree DevHub removes is on its own record
	 * (`removed_worktrees`), which the board reads in memory. Not read (a
	 * machine that does not answer): the record says nothing, the resume
	 * asks, and the log says why.
	 */
	private async askedAtStop(stopped: readonly TaskAgent[]): Promise<void> {
		const service = new TellService(
			this.tellPorts(),
			undefined,
			this.tellMemory,
		);
		await Promise.all(
			stopped.map(async (agent) => {
				const session = agent.sessions.at(-1);
				if (
					session === undefined ||
					!isFollowedKind(agent.kind) ||
					agent.folder === undefined ||
					agent.machine === undefined
				)
					return;
				const folder = agent.folder;
				const machine = agent.machine;
				await Promise.all([
					(async () => {
						try {
							this.orchestrator?.folderGone(
								agent.agentId,
								folder,
								await service.folderObstacle(folder, machine),
							);
						} catch (error: unknown) {
							console.warn(
								`[resume] could not ask what ${agent.name} (${agent.agentId})'s folder ${folder} is: ${failureText(error)}`,
							);
						}
					})(),
					(async () => {
						if (
							agent.profileId === undefined ||
							this.configuredProfile(agent.profileId) === undefined
						)
							return;
						try {
							const { runtime, profile } = await this.sessionsProfile(
								tellPlace(folder, machine),
								agent.profileId,
							);
							if (await sessionPresent(runtime, profile, folder, session))
								return;
							this.orchestrator?.sessionGone(agent.agentId, session);
						} catch (error: unknown) {
							console.warn(
								`[resume] could not ask whether ${agent.name} (${agent.agentId})'s CLI keeps session ${session}: ${failureText(error)}`,
							);
						}
					})(),
				]);
			}),
		);
		this.refreshResumeObstacles();
	}

	/**
	 * Read again what is in the way of resuming each task's stopped agent
	 * and put it on the board (`OrchestratorService.setResumeObstacles`): on
	 * launch, on every save of the state, and when a record of one changed
	 * (its stop asked, a resume refused). From each record and what main
	 * holds in memory (`TellService.taskAgentObstacle`): nothing is asked of
	 * the filesystem or a CLI's store here — that is done when it stops and
	 * when it is resumed (`askedAtStop`, `agent resume`).
	 */
	refreshResumeObstacles(): void {
		const orchestrator = this.orchestrator;
		if (orchestrator === undefined) return;
		const service = new TellService(
			this.tellPorts(),
			undefined,
			this.tellMemory,
		);
		const records = new Map(
			(this.taskStore?.tasks() ?? []).flatMap((task) =>
				task.agents.map((one) => [one.agentId, one] as const),
			),
		);
		const found = new Map<string, ResumeObstacle>();
		for (const agent of orchestrator
			.taskWires()
			.flatMap((task) => task.agents)) {
			if (agent.live || !(agent.resumable || agent.obstacle !== undefined))
				continue;
			const record = records.get(agent.agentId);
			const obstacle = service.taskAgentObstacle({
				name: agent.name,
				kind: agent.kind,
				session: agent.session,
				sessionGone:
					record?.sessionGone !== undefined &&
					record.sessionGone === record.sessions.at(-1),
				folderGone: record?.folderGone,
				folder: agent.folder,
				machine: agent.machine,
				profileId: agent.profileId,
			});
			if (obstacle !== undefined) found.set(agent.agentId, obstacle);
		}
		orchestrator.setResumeObstacles(found);
	}

	/** `/resume` in a GUI Agent, on a session of another worktree. */
	private async resumeAgentSessionElsewhere(
		agentId: AgentId,
		session: PastSessionWire,
	): Promise<void> {
		const agent = this.coordinator.model.agent(agentId);
		const workspace = this.coordinator.model.workspaceForAgent(agentId);
		if (agent === undefined || workspace === undefined || !session.worktree) {
			throw new Error(`動いているエージェント ${agentId} はいません`);
		}
		await this.resumeElsewhereAnswered({
			place: workspacePlaceOf(workspace),
			profileId: agent.profile.id,
			session: session.id,
			worktree: session.worktree,
			...(session.cwd === undefined ? {} : { cwd: session.cwd }),
		});
	}

	/**
	 * The branches of the repository the selection's Workspace is in, for the
	 * workspace picker: nothing for Scratch, a folder git does not know, or a
	 * git that cannot be asked.
	 */
	private async selectionBranches(): Promise<BranchListWire | undefined> {
		const model = this.coordinator.model;
		const anchor = this.placementAnchor();
		const workspace =
			anchor === undefined ? undefined : model.workspace(anchor);
		if (workspace === undefined) return undefined;
		const place = workspacePlaceOf(workspace);
		try {
			const runtime = runtimeFor(workspaceLocation(place));
			const command = await this.gitCommand(runtime);
			const branches = await listBranchCandidates(command, place.path);
			const repository = await repositoryWorktrees(command, place.path);
			const open = new Set(
				model.workspaces.map((each) => locationKey(each.location)),
			);
			// A Workspace's root is its real path; git lists the path it was given.
			const real = new Map(
				await Promise.all(
					branches.flatMap((branch) =>
						branch.worktree === undefined
							? []
							: [
									runtime
										.realpath(branch.worktree)
										.catch(() => branch.worktree!)
										.then((path) => [branch.worktree!, path] as const),
								],
					),
				),
			);
			const keyOf = (path: string) =>
				locationKey(
					workspaceLocation({ ...place, path: real.get(path) ?? path }),
				);
			return {
				place,
				repository: repositoryName(
					repository?.worktrees[0]?.path ?? place.path,
				),
				branches: branches.map((branch) => ({
					name: branch.name,
					...(branch.remote === undefined ? {} : { remote: branch.remote }),
					committedAt: branch.committedAt * 1000,
					...(branch.worktree === undefined
						? {}
						: { worktree: branch.worktree }),
					open:
						branch.worktree !== undefined && open.has(keyOf(branch.worktree)),
				})),
			};
		} catch (error: unknown) {
			console.warn(
				`[devhub] the branches of ${place.path} could not be listed: ${failureText(error)}`,
			);
			return undefined;
		}
	}

	/**
	 * A branch row of the workspace picker: its worktree opened (or focused),
	 * or made for it first — `ensureWorktree` with the branch as the work —
	 * and placed under the selection's Workspace like every opening from here.
	 * `create`: the New Branch row, a branch to start when it is nowhere yet.
	 */
	private async openBranchWorkspace(
		place: WorkspacePlaceWire,
		branch: string,
		create: boolean,
		withAgent: AgentLaunchWire | undefined,
	): Promise<AppOutcomeWire> {
		const location = workspaceLocation(place);
		this.personWentTo(location);
		const path = await ensureWorktree(
			await this.gitCommand(runtimeFor(location)),
			place.path,
			{ kind: "branch", create },
			branch,
		);
		return this.openFolder(
			requestedLocation({ ...place, path }),
			withAgent,
			"below-selection",
		);
	}

	//#endregion

	//#region recently closed

	/**
	 * Reopens run one at a time, in the order asked: two quick presses bring
	 * back the newest and then the one before it, rather than racing each
	 * other for the same entry.
	 */
	private reopening: Promise<void> = Promise.resolve();

	/** The page's snapshot with what main alone knows that chords read. */
	private chordSnapshot(): AppSnapshotWire {
		const snapshot = this.snapshot();
		// The Workspace the chords act on (`resolveChord`'s).
		const workspaceId = selectedWorkspace(snapshot)?.id;
		const browserPage =
			workspaceId === undefined
				? undefined
				: this.browsers?.pageFacts(workspaceId);
		return {
			...snapshot,
			recentlyClosed: this.state.recently_closed.length,
			...(browserPage === undefined ? {} : { browserPage }),
			// The Orchestrator's row is its Workspace's locked tab: its keys
			// are its panes' too.
			...((snapshot.selection.context.kind === "workspace" ||
				(snapshot.selection.context.kind === "orchestrator" &&
					snapshot.orchestratorWorkspaceId !== undefined)) &&
			!this.keyboardInSidebar
				? { keysInPanes: true as const }
				: {}),
		};
	}

	/** Where a Workspace is, as a closed entry remembers it. */
	private closedPlaceOf(workspace: Workspace): ClosedPlaceRecord {
		const location = workspace.location;
		return location.kind === "local"
			? { kind: "local", path: location.path }
			: { kind: "ssh", host: location.host, path: location.path };
	}

	/**
	 * The CLI session DevHub has on record for open Agent `agentId`: the one
	 * the session-meta keeper knows it runs, else the last its task's record
	 * names (what `agent resume` goes on with). Undefined: none recorded.
	 */
	private recordedSessionOf(agentId: AgentId): string | undefined {
		return (
			this.sessionMeta.sessionKnown(agentId) ??
			this.taskStore
				?.tasks()
				.flatMap((task) => task.agents)
				.findLast((one) => one.agentId === agentId)
				?.sessions.at(-1)
		);
	}

	/**
	 * The session an Agent's CLI is in, asked while it is still running: a
	 * GUI Agent's conversation knows it, a terminal Agent's is read from its
	 * processes. Best effort and bounded — a close is never held up for long
	 * by a question asked only so it can be undone — and nothing when it
	 * cannot be told, which reopening then says.
	 */
	private async sessionAtClose(agentId: AgentId): Promise<string | undefined> {
		const wiring = this.agentWiring;
		const agent = this.coordinator.model.agent(agentId);
		if (wiring === undefined || agent === undefined) return undefined;
		if (!isFollowedKind(agent.profile.kind)) {
			return undefined;
		}
		try {
			const session = await withDeadline(
				agent.presentation === "gui"
					? wiring.conversations.session(agentId)
					: wiring.terminalSession(agentId),
				SESSION_AT_CLOSE_TIMEOUT_MS,
				"セッションに時間内に伝えられませんでした",
			);
			return session === undefined ? undefined : sessionId(session);
		} catch (error: unknown) {
			console.warn(
				`[devhub] closing Agent ${agentId}: its session could not be told, so it cannot be reopened: ${failureText(error)}`,
			);
			return undefined;
		}
	}

	private async closedAgentOf(agentId: AgentId): Promise<ClosedAgentRecord> {
		const agent = this.coordinator.model.agent(agentId);
		if (agent === undefined) throw new Error(`no Agent ${agentId} is open`);
		const session = await this.sessionAtClose(agentId);
		// A named Agent's session keeps its name for the resume lists.
		if (agent.named && session !== undefined) {
			this.rememberSessionName(agent.profile.kind, session, agent.displayName);
		}
		// And its metadata, for 'session list --meta' and whoever goes on with it.
		this.sessionMeta.closed(agent, session);
		// And the work it did, with the session to bring it back on: its
		// task's entry, brought up to date with what it ran before it goes.
		const closing = this.liveWorkAgents().find(
			(one) => one.agentId === agentId,
		);
		if (closing !== undefined)
			this.observeWork([
				...this.liveWorkAgents().filter((one) => one.agentId !== agentId),
				{ ...closing, ...(session === undefined ? {} : { session }) },
			]);
		return {
			profile_id: agent.profile.id,
			profile_kind: agent.profile.kind,
			display_name: agent.displayName,
			...(agent.named ? { named: true } : {}),
			presentation: agent.presentation,
			...(session === undefined ? {} : { session }),
			// What a `devhub:agent` link names it by, to reopen it from one.
			agent_id: agentId,
		};
	}

	/** What reopening this Agent needs, or nothing when it is not open. */
	private async closedAgentEntry(
		agentId: AgentId,
	): Promise<ClosedEntryRecord | undefined> {
		const workspace = this.coordinator.model.workspaceForAgent(agentId);
		if (workspace === undefined) return undefined;
		return {
			kind: "agent",
			closed_at: Date.now(),
			place: this.closedPlaceOf(workspace),
			agent: await this.closedAgentOf(agentId),
		};
	}

	/** What reopening this Workspace needs, its running Agents included. */
	private async closedWorkspaceEntry(
		workspaceId: WorkspaceId,
		worktree?: ClosedWorktreeRecord,
	): Promise<ClosedEntryRecord | undefined> {
		const workspace = this.coordinator.model.workspace(workspaceId);
		if (
			workspace === undefined ||
			workspaceId === this.coordinator.model.scratchWorkspaceId
		) {
			return undefined;
		}
		return {
			kind: "workspace",
			closed_at: Date.now(),
			place: this.closedPlaceOf(workspace),
			agents: await Promise.all(
				workspace.agents.map((agent) => this.closedAgentOf(agent.id)),
			),
			...(worktree === undefined ? {} : { worktree }),
		};
	}

	/**
	 * Put one more closed thing on the stack. Not saved here: every close
	 * ends in a persist, which writes `this.state` — this list with it.
	 */
	private rememberClosedEntry(entry: ClosedEntryRecord): void {
		this.state.recently_closed = rememberClosed(
			this.state.recently_closed,
			entry,
		);
	}

	private setRecentlyClosed(stack: ClosedEntryRecord[]): void {
		this.state.recently_closed = stack;
		this.saveStateSaid();
	}

	/** `Cmd+Q Shift+T`: the newest entry; pressed again, the one before it. */
	reopenClosed(): Promise<void> {
		return this.queueReopen(() => this.state.recently_closed[0]);
	}

	/**
	 * `DevHub: Attach Container…`: the running containers on the Workspace's
	 * machine in the quick pick, those that mount its folder choosable and
	 * the others listed with the reason, and the chosen one attached
	 * (`main/shell/containers.ts`). A failure to list or attach is said, never
	 * an empty pick.
	 */
	async chooseWorkspaceContainer(workspaceId: string): Promise<void> {
		const workspace = this.containerWorkspace(workspaceId);
		if (workspace === undefined) return;
		const { location } = workspace;
		try {
			const docker = await dockerFor(location);
			const home = await runtimeFor(location).home();
			const choices = await listAttachable(docker, {
				folder: location.path,
				home,
				current: workspace.container,
			});
			if (choices.length === 0) {
				throw portFailure("unavailable", {
					detail: `${this.machineCalled(docker.machine)} に実行中のコンテナがありません。コンテナを起動してから、もう一度実行してください。`,
				});
			}
			const chosen = await shellWindow().modals.ask({
				title: "コンテナに接続",
				question: `${abbreviateHome(location.path, home)} のツールチェーンにするコンテナは？`,
				rows: choices.map((choice) => ({
					label: choice.name,
					detail: choiceDetail(choice),
					...(choice.unavailable === undefined
						? {}
						: { unavailable: choice.unavailable }),
				})),
			});
			const choice = typeof chosen === "number" ? choices[chosen] : undefined;
			if (choice === undefined) return;
			const ref = await refFor(docker, choice, location.path);
			await this.setContainer(workspace.id, {
				docker,
				location,
				home,
				ref,
			});
		} catch (error: unknown) {
			this.publishContainerFailure(error);
		}
	}

	/**
	 * `DevHub: Reopen in Container`: the folder's dev container from its
	 * `devcontainer.json` (`main/runtime/devcontainer.ts`), chosen in the
	 * quick pick when the folder has several. Found by its labels and started,
	 * or built by `devcontainer up` after the person said yes, with a standing
	 * condition naming the build log while it builds; then attached through
	 * the one path every attachment takes (`verifiedAttachment`).
	 */
	async reopenWorkspaceInContainer(workspaceId: string): Promise<void> {
		const workspace = this.containerWorkspace(workspaceId);
		if (workspace === undefined) return;
		const { location } = workspace;
		const userData = this.userDataPath;
		if (userData === undefined) {
			throw new Error(
				"Reopen in Container を頼まれましたが、ランタイムはまだ動いていません。少ししてからやり直してください。",
			);
		}
		const condition = `devcontainer-build:${workspace.id}`;
		try {
			const machine = runtimeFor(location);
			const docker = await dockerFor(location);
			const home = await machine.home();
			const folder = abbreviateHome(location.path, home);
			const configs = await devContainerConfigsIn(machine, location.path);
			if (configs.length === 0) {
				throw portFailure("unavailable", {
					detail: `${folder} には devcontainer.json（.devcontainer/devcontainer.json、.devcontainer.json、.devcontainer/<name>/devcontainer.json）がありません。代わりに「DevHub: コンテナに接続…」で実行中のコンテナに接続してください。`,
				});
			}
			const chosen =
				configs.length === 1
					? 0
					: await shellWindow().modals.ask({
							title: "コンテナで開き直す",
							question: `${folder} のどの定義を使いますか？`,
							rows: configs.map((config) => ({
								label: abbreviateHome(config, home),
								detail: "",
							})),
						});
			const configFile =
				typeof chosen === "number" ? configs[chosen] : undefined;
			if (configFile === undefined) return;
			const outcome = await reopenInContainer({
				machine,
				docker,
				folder: location.path,
				configFile,
				logPath: containerBuildLogPath(userData, {
					machine: machine.id,
					folder: location.path,
					configFile,
				}),
				current: workspace.container,
				confirmBuild: async (build) => {
					const answer = await shellWindow().modals.ask({
						title: "コンテナで開き直す",
						question: `${abbreviateHome(configFile, home)} の Dev Container が ${this.machineCalled(docker.machine)} にありません。ビルドしますか？ プルとビルドに数分かかることがあります。`,
						rows: [
							{
								label: "Dev Container をビルド",
								english: "Build Dev Container",
								detail: `${build.command} · ログ ${build.logPath}`,
							},
							{ label: "キャンセル", english: "Cancel", detail: "" },
						],
					});
					return answer === 0;
				},
				onBuild: (building) => {
					if (building)
						this.containerBuilds.set(
							condition,
							`${this.machineCalled(docker.machine)} で ${folder} の Dev Container をビルドしています…`,
						);
					else this.containerBuilds.delete(condition);
					this.sayContainerBuilds();
				},
			});
			if (outcome.kind === "declined") return;
			await this.setContainer(workspace.id, {
				docker,
				location,
				home,
				ref: outcome.ref,
				startedId: outcome.startedId,
			});
		} catch (error: unknown) {
			this.publishContainerFailure(error);
		} finally {
			// However it ended, nothing builds for it any more.
			if (this.containerBuilds.delete(condition)) this.sayContainerBuilds();
		}
	}

	/**
	 * The Dev Container builds under way, by their condition's key: what
	 * each says. Its notice is bound to it (`NoticeBoard.conditions`).
	 */
	private readonly containerBuilds = new Map<string, string>();

	/** The builds under way, as the notices bound to them. */
	private sayContainerBuilds(): void {
		this.board.conditions(
			"devcontainer-build",
			[...this.containerBuilds].map(([key, summary]) => ({ key, summary })),
		);
	}

	/**
	 * A container DevHub started while opening a Workspace's toolchain (the
	 * `docker start`): each Workspace on that machine and folder still
	 * attached by that ref remembers the id, so its close may apply the
	 * definition's `shutdownAction`.
	 */
	private rememberContainerStarted(started: ContainerStarted): void {
		for (const workspace of this.coordinator.model.workspaces) {
			const attached = workspace.container;
			if (
				attached === undefined ||
				runtimeIdFor(workspace.location) !== started.machine ||
				workspace.location.path !== started.folder ||
				!sameContainerRef(attached.ref, started.ref) ||
				attached.startedId === started.containerId
			)
				continue;
			this.dispatchOwn({
				type: "set_workspace_container",
				workspaceId: workspace.id,
				container: containerAttachment({
					ref: attached.ref,
					user: attached.user,
					startedId: started.containerId,
				}),
			});
		}
	}

	/**
	 * At the end of a Workspace's close: its container's `shutdownAction`,
	 * when DevHub started it and no other open Workspace uses it
	 * (`main/runtime/devcontainer.ts`). Not a close step: a `docker stop` that
	 * fails does not fail the close, and is said. Awaited before the close
	 * completes, because the completion may release the machine (an SSH
	 * host's connection) the stop runs on.
	 */
	private async shutDownContainer(
		workspaceId: WorkspaceId,
		location: WorkspaceLocation,
		attachment: ContainerAttachment,
	): Promise<void> {
		if (attachment.startedId === undefined) return;
		const machine = runtimeIdFor(location);
		const others = this.coordinator.model.workspaces.flatMap((workspace) =>
			workspace.id !== workspaceId &&
			workspace.container !== undefined &&
			runtimeIdFor(workspace.location) === machine
				? [{ folder: workspace.location.path, ref: workspace.container.ref }]
				: [],
		);
		try {
			const said = await applyShutdownAction(await dockerFor(location), {
				folder: location.path,
				attachment,
				others,
			});
			if (said !== undefined) console.log(`[devhub] ${said}`);
		} catch (error: unknown) {
			this.publishContainerFailure(error);
		}
	}

	/**
	 * `DevHub: Open Container Terminal`: a tab of the Workspace's tree with
	 * a terminal in its container (the terminal kind's one creation rule,
	 * `PaneContext`), shown with the keyboard. The container is found (and
	 * started when it was stopped) before the terminal is made, so a
	 * container that is gone is said here, not by a tab that opens and
	 * closes. Refuses, in words, a Workspace without one.
	 */
	async openContainerTerminal(workspaceId: string): Promise<void> {
		const id = parseWorkspaceId(workspaceId);
		await this.terminalLayout().newTab(id, {
			focus: true,
			what: {
				kind: "new",
				of: "terminal",
				terminal: { command: [], keep: false, container: true },
			},
		});
		await this.showWorkspacePage(id, "terminal", { focus: true });
	}

	/**
	 * `terminal_scroll_mode` (`<D-q>[`): the focused terminal of the tab on
	 * screen enters its scrollback mode; said when the keyboard is not in a
	 * terminal.
	 */
	async terminalScrollMode(workspaceId: string): Promise<void> {
		const id = parseWorkspaceId(workspaceId);
		const focused = ((await this.terminalLayout().list(id)) ?? []).find(
			(one) => one.tabActive && one.active,
		);
		if (focused?.of !== "terminal") {
			// An answer to the key, not a failure.
			this.report({
				summary: "さかのぼって読めるのは、ターミナルのペーンです。",
				level: "info",
			});
			return;
		}
		this.send(CHANNELS.terminalScrollMode, pageSurfaceKey(id, focused.page));
	}

	/**
	 * What runs on the machine to be in the Workspace's container's shell
	 * (`TerminalPagesHost.containerShell`): `docker exec -it` into the
	 * attached container (`main/shell/containers.ts`), at `folder` there, or
	 * the Workspace's folder as the container mounts it.
	 */
	private async containerShell(
		workspaceId: string,
		folder: string | undefined,
	): Promise<{
		readonly argv: readonly string[];
		readonly env: Readonly<Record<string, string>>;
		readonly title: string;
	}> {
		const workspace = this.containerWorkspace(workspaceId);
		if (workspace?.container === undefined) {
			throw new Error(
				"このワークスペースにはコンテナがありません (DevHub: Attach Container…)",
			);
		}
		const { location } = workspace;
		const docker = await dockerFor(location);
		const window = containerTerminalWindow({
			docker,
			environment: await docker.machine.environment(),
			toolchain: await toolchainFor(workspace),
			folder: location.path,
			...(folder === undefined ? {} : { inContainer: folder }),
			home: await runtimeFor(location).home(),
		});
		return { argv: window.argv, env: window.env, title: window.name };
	}

	/**
	 * A tab of its own in the Workspace's terminal running `window.argv`,
	 * with the keyboard, and the terminal shown (the container's terminal,
	 * an extension's command). The tab closes when the program ends.
	 */
	private async openTerminalTab(
		workspaceId: WorkspaceId,
		window: {
			readonly name: string;
			readonly argv: readonly string[];
			readonly cwd?: string;
			readonly env?: Readonly<Record<string, string>>;
		},
	): Promise<void> {
		await this.terminalLayout().newTab(workspaceId, {
			focus: true,
			what: {
				kind: "new",
				of: "terminal",
				terminal: {
					command: window.argv,
					...(window.cwd === undefined ? {} : { cwd: window.cwd }),
					...(window.env === undefined ? {} : { env: window.env }),
					keep: false,
					title: window.name,
				},
			},
		});
		await this.showWorkspacePage(workspaceId, "terminal", { focus: true });
	}

	/** The Agent beside `workspaceId`'s pages (`AppModel.agentBeside`): what `agents.beside` and the review's send go to. */
	private agentBesideIn(
		workspaceId: string,
	): { readonly id: string; readonly name: string } | undefined {
		const model = this.coordinator.model;
		const id = model.agentBeside(parseWorkspaceId(workspaceId));
		const agent = id === undefined ? undefined : model.agent(id);
		if (agent === undefined) return undefined;
		// A task's agent: what is sent to it goes to the task's primary
		// (`sendToAgent`), so the page names the primary — its open agent
		// when it runs here, else its name on this agent's handle.
		const recipient = this.orchestrator?.extensionRecipient(agent.id);
		if (recipient === undefined)
			return { id: agent.id, name: agent.displayName };
		const primary =
			recipient.id === undefined
				? undefined
				: model.agent(parseAgentId(recipient.id));
		if (
			primary !== undefined &&
			model.workspaceForAgent(primary.id)?.id === parseWorkspaceId(workspaceId)
		)
			return { id: primary.id, name: primary.displayName };
		return {
			id: agent.id,
			name: recipient.name ?? "リーダー (主担当なし)",
		};
	}

	/**
	 * The open Workspaces as an extension has them (`workspaces.list`,
	 * `workspaces.get`, a Workspace's storage): every one whose hosts run
	 * (`publishLayoutState`), Scratch and the Orchestrator row's included,
	 * since an extension's page opens in their trees and its `onOpen` is
	 * told their Workspace: one it is told of is one it can ask about.
	 */
	private extensionWorkspaces(): readonly WorkspaceInfoWire[] {
		return this.coordinator.model.workspaces
			.filter((one) => one.close.kind !== "running")
			.map((one) => this.workspaceInfoWire(one));
	}

	/** A Workspace's facts as an extension has them: the folder the machine's. */
	private workspaceInfoWire(workspace: Workspace): WorkspaceInfoWire {
		const location = workspace.location;
		return {
			id: workspace.id,
			label: this.workspaceLabels().get(workspace.id) ?? workspace.id,
			folder: location.path,
			machine:
				location.kind === "local"
					? { kind: "local" }
					: { kind: "ssh", host: location.host },
		};
	}

	/**
	 * `workspace.terminal.run`: a tab of the Workspace's terminal running
	 * `argv` on its machine, or in its container, its `title` the tab's
	 * until the program sets its own.
	 */
	private async runExtensionTerminal(
		workspaceId: string,
		argv: readonly string[],
		options: { readonly title?: string; readonly in: "machine" | "toolchain" },
	): Promise<void> {
		const workspace = this.coordinator.model.workspace(
			parseWorkspaceId(workspaceId),
		);
		if (workspace === undefined)
			throw new Error(`ワークスペース ${workspaceId} はもう開いていません`);
		if (this.terminalsWiring === undefined)
			throw new Error(
				"DevHub のターミナルはまだ動いていません。少ししてからやり直してください。",
			);
		const { location } = workspace;
		const name = options.title ?? argv[0] ?? "extension";
		const toolchain = await toolchainFor(workspace);
		const window =
			options.in === "toolchain" && workspace.container !== undefined
				? containerRunWindow({
						docker: await dockerFor(location),
						environment: await (
							await dockerFor(location)
						).machine.environment(),
						toolchain,
						folder: location.path,
						argv,
						name,
					})
				: { name, argv };
		await this.openTerminalTab(workspace.id, window);
	}

	/**
	 * `workspace.attachContainer(ref)` for an extension: the same
	 * attachment the quick pick makes, found and checked the same way.
	 */
	async attachContainerRef(
		workspaceId: string,
		ref: ContainerRef,
	): Promise<void> {
		const workspace = this.containerWorkspace(workspaceId);
		if (workspace === undefined) return;
		const { location } = workspace;
		try {
			await this.setContainer(workspace.id, {
				docker: await dockerFor(location),
				location,
				home: await runtimeFor(location).home(),
				ref,
			});
		} catch (error: unknown) {
			this.publishContainerFailure(error);
			throw error;
		}
	}

	private async setContainer(
		workspaceId: WorkspaceId,
		input: {
			readonly docker: DockerOnMachine;
			readonly location: WorkspaceLocation;
			readonly home: string | undefined;
			readonly ref: ContainerRef;
			/** The id DevHub started, kept while it is the container found. */
			readonly startedId?: string | undefined;
		},
	): Promise<void> {
		const container = await verifiedAttachment(input.docker, {
			folder: input.location.path,
			home: input.home,
			ref: input.ref,
			startedId: input.startedId,
		});
		this.dispatchOwn({
			type: "set_workspace_container",
			workspaceId,
			container,
		});
	}

	/** The Workspace a container may be attached to: not Scratch, not the Orchestrator's. */
	private containerWorkspace(workspaceId: string): Workspace | undefined {
		const id = parseWorkspaceId(workspaceId);
		const model = this.coordinator.model;
		if (id === model.scratchWorkspaceId || id === model.orchestratorWorkspaceId)
			return undefined;
		return model.workspace(id);
	}

	private publishContainerFailure(error: unknown): void {
		this.report(
			this.noticeOf(
				withDetail(
					errorWireAt("container_unavailable"),
					error instanceof PortFailure && error.detail !== undefined
						? error.detail
						: failureText(error),
				),
			),
		);
	}

	/**
	 * `Notification History…`, `Cmd+Q M` and the title bar's bell: every
	 * notice this run, newest first (`noticeBoard.ts`), every one seen as
	 * the list goes up. Choosing one puts that notice back on screen, with
	 * its words and its buttons; "clear all" empties the list
	 * (`model/notificationHistory.ts`).
	 */
	private async openNotificationHistory(confirmed?: {
		readonly id: number;
		readonly action: number;
	}): Promise<void> {
		const entries = this.board.history();
		const confirmedRow =
			confirmed === undefined
				? -1
				: entries.findIndex((one) => one.id === confirmed.id);
		const rows = notificationRows(entries, Date.now());
		this.board.readAll();
		const chosen = await shellWindow().modals.choose({
			kind: "notification-history",
			rows,
			...(shellWindow().layoutState().titleBar === "shown"
				? { atBell: true as const }
				: {}),
			...(confirmed === undefined || confirmedRow < 0
				? {}
				: { confirmed: { row: confirmedRow, action: confirmed.action } }),
		});
		// A button of an entry, pressed in the history as on the notice.
		const pressed = historyPressed(chosen);
		const entry = pressed === undefined ? undefined : entries[pressed.row];
		if (pressed === undefined || entry === undefined) return;
		// A button that leaves its entry as it was (詳細をコピー) leaves the
		// history up too, saying it was done where it was pressed.
		if (this.board.act(entry.id, pressed.action) === "kept")
			await this.openNotificationHistory({
				id: entry.id,
				action: pressed.action,
			});
	}

	/** `Recently Closed…`: the stack as a list, and the chosen one reopened. */
	private async openRecentlyClosed(): Promise<void> {
		const entries = [...this.state.recently_closed];
		const now = Date.now();
		const chosen = await shellWindow().modals.choose({
			kind: "recently-closed",
			rows: entries.map((entry) => ({
				title: closedEntryLabel(entry),
				detail: closedEntryDetail(entry, now),
			})),
		});
		const entry = entries[chosen];
		if (entry === undefined) return;
		// By identity: the stack may have moved while the sheet was up.
		await this.queueReopen(() =>
			this.state.recently_closed.includes(entry) ? entry : undefined,
		);
	}

	private queueReopen(
		which: () => ClosedEntryRecord | undefined,
	): Promise<void> {
		const run = this.reopening.then(async () => {
			const entry = which();
			if (entry !== undefined) await this.reopenEntry(entry);
		});
		this.reopening = run.catch(() => undefined);
		return run;
	}

	/**
	 * Take one entry off the stack and bring it back.
	 *
	 * The rules are `model/recentlyClosed.ts`'s. What cannot come back
	 * (`ReopenRefused`) is said and the entry dropped, so the next press goes
	 * further back. A failure before anything was opened — the machine did
	 * not answer — puts the entry back where it was, so pressing again tries
	 * again. Once DevHub has started bringing it back, a failure is said and
	 * the entry is gone: what it could bring back is back.
	 */
	private async reopenEntry(entry: ClosedEntryRecord): Promise<void> {
		const index = this.state.recently_closed.indexOf(entry);
		if (index < 0) return;
		this.setRecentlyClosed(withoutEntry(this.state.recently_closed, index));
		const progress = { opened: false };
		try {
			const notes =
				entry.kind === "workspace"
					? await this.reopenWorkspace(entry, progress)
					: await this.reopenAgent(entry, progress);
			if (notes.length > 0) {
				this.report(
					this.noticeOf(
						withDetail(
							errorWireAt("closed_not_reopened"),
							`${closedEntryLabel(entry)} を開き直しましたが、一部は戻りませんでした。${notes.join(" ")}`,
						),
					),
				);
			}
		} catch (error: unknown) {
			const label = closedEntryLabel(entry);
			if (error instanceof ReopenRefused) {
				this.report(
					this.noticeOf(
						withDetail(
							errorWireAt("closed_not_reopened"),
							`${label} はもう開き直せないため、最近閉じた項目から外しました。${error.message}`,
						),
					),
				);
				return;
			}
			if (!progress.opened) {
				this.setRecentlyClosed(
					restoreEntry(this.state.recently_closed, index, entry),
				);
			}
			// The cause is the program's: the technical detail. What is left to
			// do is the button, where there is something to try again.
			this.report({
				summary: errorWireAt("closed_not_reopened").summary,
				detail: progress.opened
					? `${label} は一部だけ開きました。`
					: `${label} は最近閉じた項目に残っています。`,
				technical: failureText(error),
				...(progress.opened
					? {}
					: {
							actions: [
								retryAction(() =>
									this.queueReopen(() =>
										this.state.recently_closed.includes(entry)
											? entry
											: undefined,
									),
								),
							],
						}),
			});
		}
	}

	/** The open Workspace on this place, if there is one. */
	private openWorkspaceAt(place: ClosedPlaceRecord): Workspace | undefined {
		const key = placeKey(place);
		return this.coordinator.model.workspaces.find(
			(workspace) => locationKey(workspace.location) === key,
		);
	}

	/**
	 * Open the place again, the way it was open: its folder on its machine. A
	 * folder that is no longer there is refused; a machine that does not answer is a failure
	 * that may pass.
	 */
	private async openClosedPlace(
		place: ClosedPlaceRecord,
		progress: { opened: boolean },
		worktree?: ClosedWorktreeRecord,
	): Promise<WorkspaceId> {
		let requested: WorkspacePlaceWire =
			place.kind === "local"
				? { kind: "local", path: place.path }
				: { kind: "ssh", host: place.host, path: place.path };
		let location: WorkspaceLocation;
		try {
			location = workspaceLocation(requested);
		} catch {
			throw new ReopenRefused("DevHub はその場所をもう読み取れません。");
		}
		const runtime = runtimeFor(location);
		const kind = await runtime.stat(location.path);
		if (kind === "absent" && worktree !== undefined) {
			// The worktree its close deleted, made again on its branch at the
			// path it had (`model/recentlyClosed.ts`).
			const made = await this.remakeClosedWorktree(
				requested,
				runtime,
				worktree,
			);
			requested = { ...requested, path: made };
		} else if (kind !== "directory") {
			throw new ReopenRefused(
				`${placeLabel(requested)} はもうフォルダではありません${kind === "absent" ? " : 削除されたか移動されました。" : "."}`,
			);
		}
		const opening = requestedLocation(requested);
		progress.opened = true;
		// Brought back with its Agents, or for one of them: its editor waits
		// to be asked for like any asleep one. The person asked for it back
		// (`Cmd+Q Shift+T`, Recently Closed, a link to a closed Agent): their
		// open, as every `openFolder` is.
		await this.openFolder(opening, undefined, "automatic", "for-agent");
		const workspaceId = this.openedWorkspaceId(opening);
		return workspaceId;
	}

	/**
	 * Make a closed worktree again on its branch (cut again from the default
	 * branch when it is gone: `resumeFolder`), at the path it had, and answer
	 * where it is. What can never work — the repository gone, the path taken
	 * by something else — is a refusal; anything else (a host that did not
	 * answer) is a failure the entry survives.
	 */
	private async remakeClosedWorktree(
		requested: WorkspacePlaceWire,
		runtime: ReturnType<typeof runtimeFor>,
		worktree: ClosedWorktreeRecord,
	): Promise<string> {
		if ((await runtime.stat(worktree.repository)) !== "directory") {
			throw new ReopenRefused(
				`閉じたときにワークツリーを削除しており、作り直すための元のリポジトリ（${worktree.repository}）もなくなっています。`,
			);
		}
		try {
			return await resumeFolder(
				await this.gitCommand(runtime),
				worktree.repository,
				{ root: requested.path, branch: worktree.branch },
			);
		} catch (error: unknown) {
			if (
				error instanceof NamedFailure &&
				error.wire.code === "workspace_unavailable"
			) {
				throw new ReopenRefused(
					`閉じたときにワークツリーを削除しており、${worktree.branch} で作り直せませんでした: ${failureText(error)}`,
				);
			}
			throw error;
		}
	}

	/**
	 * A Workspace: focused if it is open already — its Agents then put back
	 * on the stack, to be brought back one press at a time — and otherwise
	 * opened again with every Agent that can be resumed.
	 */
	private async reopenWorkspace(
		entry: Extract<ClosedEntryRecord, { kind: "workspace" }>,
		progress: { opened: boolean },
	): Promise<string[]> {
		const open = this.openWorkspaceAt(entry.place);
		if (open !== undefined) {
			progress.opened = true;
			await this.dispatchAwaiting({
				type: "select_context",
				context: { kind: "workspace", workspaceId: open.id },
			});
			let stack = this.state.recently_closed;
			for (const agent of agentEntriesOf(entry).reverse()) {
				stack = rememberClosed(stack, agent);
			}
			this.setRecentlyClosed(stack);
			return [];
		}
		const workspaceId = await this.openClosedPlace(
			entry.place,
			progress,
			entry.worktree,
		);
		const notes: string[] = [];
		let first: AgentId | undefined;
		for (const agent of entry.agents) {
			try {
				const created = await this.resumeClosedAgent(
					workspaceId,
					entry.place,
					agent,
				);
				first ??= created;
			} catch (error: unknown) {
				notes.push(
					error instanceof ReopenRefused
						? error.message
						: `「${agent.display_name}」を再び開始できませんでした: ${failureText(error)}`,
				);
			}
		}
		if (first !== undefined) {
			await this.dispatchAwaiting({
				type: "select_context",
				context: { kind: "agent", agentId: first },
			});
		}
		return notes;
	}

	/** An Agent: in its Workspace, opened again first if it was closed too. */
	private async reopenAgent(
		entry: Extract<ClosedEntryRecord, { kind: "agent" }>,
		progress: { opened: boolean },
	): Promise<string[]> {
		// Asked before anything is opened: an Agent that cannot come back
		// does not reopen its folder on the way to saying so.
		const resumable = resumableSession(entry.agent);
		if (resumable.kind === "none") throw new ReopenRefused(resumable.why);
		const open = this.openWorkspaceAt(entry.place);
		const workspaceId =
			open === undefined
				? await this.openClosedPlace(entry.place, progress)
				: open.id;
		progress.opened = true;
		await this.resumeClosedAgent(workspaceId, entry.place, entry.agent);
		return [];
	}

	/**
	 * Start a closed Agent again in `workspaceId`, resuming its session, with
	 * the name a person gave it. Refused — never started afresh — when it has
	 * no session, its profile is gone, or Claude no longer keeps the session.
	 */
	private async resumeClosedAgent(
		workspaceId: WorkspaceId,
		place: ClosedPlaceRecord,
		agent: ClosedAgentRecord,
	): Promise<AgentId> {
		const resumable = resumableSession(agent);
		if (resumable.kind === "none") throw new ReopenRefused(resumable.why);
		if (this.configuredProfile(agent.profile_id) === undefined) {
			throw new ReopenRefused(
				`「${agent.display_name}」はプロファイル「${agent.profile_id}」から開始されましたが、そのプロファイルはもう DevHub の設定にありません。`,
			);
		}
		const requested: WorkspacePlaceWire =
			place.kind === "local"
				? { kind: "local", path: place.path }
				: { kind: "ssh", host: place.host, path: place.path };
		// Asked of the CLI by the id, whatever its kind (`sessionPresent`).
		const workspace = this.coordinator.model.workspace(workspaceId);
		if (workspace !== undefined && isFollowedKind(agent.profile_kind)) {
			const { runtime, profile } = await this.sessionsProfile(
				requested,
				agent.profile_id,
			);
			if (
				!(await sessionPresent(
					runtime,
					profile,
					workspace.root,
					resumable.session,
				))
			) {
				throw new ReopenRefused(
					`「${agent.display_name}」: ${obstacleSaid({
						kind: "session_gone",
						cli: profile.displayName,
						folder: placeLabel(requested),
					})}`,
				);
			}
		}
		// A task's member reopened goes on as that task's: its entry takes
		// the new id only once it runs, so its launch is told now.
		const task = this.orchestrator
			?.tasks()
			.find(
				(one) =>
					one.done === undefined &&
					one.agents.some(
						(entry) =>
							entry.agentId === agent.agent_id ||
							entry.sessions.includes(resumable.session),
					),
			);
		const created = await this.creatingAgent(
			async () => {
				const before = this.modelAgentIds();
				await this.dispatchAwaiting({
					type: "create_agent",
					workspaceId,
					profileId: agentProfileId(agent.profile_id),
					agentPresentation: agent.presentation,
					resume: resumable.session,
				});
				return this.coordinator.model.workspaces
					.flatMap((workspace) => workspace.agents)
					.find((each) => !before.has(each.id));
			},
			task === undefined ? undefined : memberContext(task),
		);
		if (created === undefined) {
			throw new Error("DevHub はエージェントを始めませんでした。");
		}
		if (agent.named === true) {
			await this.dispatchAwaiting({
				type: "rename_agent",
				agentId: created.id,
				displayName: agent.display_name,
			});
		}
		// A link to the closed one leads to this one from now on.
		if (agent.agent_id !== undefined)
			this.rememberAgentAlias(agent.agent_id, created.id);
		return created.id;
	}

	/**
	 * `from` came back as `to` (`model/recentlyClosed.ts`, `agent_aliases`).
	 * Saved now rather than with the next close: the person may follow the
	 * link they reopened it by before anything else is saved.
	 */
	private rememberAgentAlias(from: string, to: string): void {
		this.state.agent_aliases = rememberAlias(
			this.state.agent_aliases,
			from,
			to,
		);
		this.saveStateSaid();
	}

	//#endregion

	/** The machine one Agent runs on: its Workspace's. */
	private machineOfAgent(
		agentId: ReturnType<typeof parseAgentId>,
	): RuntimeId | undefined {
		const workspace = this.coordinator.model.workspaceForAgent(agentId);
		return workspace ? runtimeIdFor(workspace.location) : undefined;
	}

	/** The machine a Workspace's folder — and therefore its Agents — is on. */
	private machineOf(workspaceId: WorkspaceId): RuntimeId | undefined {
		const workspace = this.coordinator.model.workspace(workspaceId);
		return workspace ? runtimeIdFor(workspace.location) : undefined;
	}

	/**
	 * Every machine a Workspace is open on, this one always among them.
	 *
	 * This one always, because the tmux anchor is on it and because DevHub
	 * itself runs there: a sweep or a socket migration that skipped it would leave the
	 * app's own sessions behind.
	 */
	private workspaceMachines(): readonly RuntimeId[] {
		const machines = new Set<RuntimeId>(["local"]);
		for (const workspace of this.coordinator.model.workspaces) {
			machines.add(runtimeIdFor(workspace.location));
		}
		return [...machines];
	}

	/**
	 * The machines' loops, made from the wiring their rounds ask through and
	 * following the model from the moment they exist (`loops`). Called once,
	 * by `startRuntimes`, with both wirings in hand: there is no loop to start
	 * before then, so no round can be asked before what answers it is there.
	 * The Agent wiring is not read by a round itself — `wireAgents` registers
	 * the adapter the round's effect asks (`adapters.ts`) — but it is what
	 * proves that registration has happened.
	 */
	private startLoops(terminals: TerminalWiring, _agents: AgentWiring): void {
		this.loops = {
			agents: new AgentReconcilers({
				pace: this.pollCadence,
				reconcile: (host) => this.reconcileAgentsOn(host.id),
				onFailure: (error) => {
					// The round already reported itself: an Agent operation that
					// failed is published where every operation failure is
					// published. What is left here is the round's own
					// bookkeeping, and it belongs in the log.
					console.error(error instanceof Error ? error.stack : error);
				},
			}),
			// At most once a second each (`terminalActivityLoop.ts`).
			terminals: new AgentReconcilers({
				pace: this.pollCadence,
				reconcile: (host) => this.observeTerminalsOn(host.id, terminals),
				onFailure: (error) => {
					console.error(error instanceof Error ? error.stack : error);
				},
				record: () => {
					activityCounters.record(COUNTER.terminalActivityRound);
				},
			}),
		};
		this.followLoops();
	}

	/**
	 * Make the running loops the ones the model asks for now: a machine that
	 * has just gained its first Agent (or Workspace) gets its loop, one that
	 * has lost its last has it stopped. Idempotent, and it compares before it
	 * acts. Before `startLoops` there are no loops to make true.
	 */
	private followLoops(): void {
		this.loops?.agents.follow(this.agentHosts());
		this.loops?.terminals.follow(this.terminalHosts());
	}

	/**
	 * The machines with at least one Agent on them right now.
	 *
	 * One loop each, at each machine's own cadence, each round about that
	 * machine's Agents only — which is what `reconcile_agents` carrying a
	 * machine buys. A host across an ocean does not slow this Mac's Agents
	 * down, and neither of the two loops can report the other's Agents as
	 * ended, because neither is ever shown the other's session list.
	 */
	private agentHosts(): readonly ReconcileHost[] {
		const hosts = new Map<RuntimeId, ReconcileHost>();
		for (const workspace of this.coordinator.model.workspaces) {
			if (workspace.agents.length === 0) continue;
			const runtime = runtimeFor(workspace.location);
			hosts.set(runtime.id, runtime);
		}
		return [...hosts.values()];
	}

	/**
	 * Every machine with a Workspace on it — the machines whose terminals the
	 * Sidebar reports on — each at no more than one round a second.
	 */
	private terminalHosts(): readonly ReconcileHost[] {
		const hosts = new Map<RuntimeId, ReconcileHost>();
		for (const workspace of this.coordinator.model.workspaces) {
			const runtime = runtimeFor(workspace.location);
			if (!hosts.has(runtime.id)) {
				hosts.set(runtime.id, terminalActivityHost(runtime));
			}
		}
		for (const id of this.paneTrackers.keys()) {
			if (!hosts.has(id)) this.paneTrackers.delete(id);
		}
		for (const id of this.terminalListings.keys()) {
			if (!hosts.has(id)) this.terminalListings.delete(id);
		}
		return [...hosts.values()];
	}

	/**
	 * One round of the terminal-activity loop, about one machine: its PTY
	 * listing's terminals, made into a reading for every Workspace on it.
	 *
	 * A machine that cannot be asked is skipped — the rows keep what they last
	 * showed — and said once per reason in the log, not raised as a notice:
	 * see `terminalActivityLoop.ts`.
	 */
	private async observeTerminalsOn(
		machine: RuntimeId,
		wiring: TerminalWiring,
	): Promise<void> {
		let runtime: Awaited<ReturnType<typeof wiring.runtimes.for>>;
		let reading: readonly PtyInfo[];
		try {
			runtime = await wiring.runtimes.for(runtimeById(machine));
			if (!runtime.adapterAvailable) return;
			// Asked only when the machine's stream has said something since the
			// last listing, or is not heard from: a terminal that wrote, started
			// or ended a program, or went, is said by it (`machineStream.ts`);
			// going quiet is the time passing, which the tracker reads.
			const heard = wiring.machines.heard(machine);
			const kept = this.terminalListings.get(machine);
			if (heard !== undefined && kept?.heard === heard) {
				reading = kept.reading;
			} else {
				const listing = await new TmuxPtyServer(runtime).list();
				reading = listing.ptys.filter((pty) => pty.kind === "terminal");
				if (heard === undefined) this.terminalListings.delete(machine);
				else this.terminalListings.set(machine, { heard, reading });
				wiring.machines.listed(
					machine,
					listing.ptys.map((pty) => pty.id),
				);
			}
		} catch (error) {
			// A round in flight once the shutdown lets go of the runtimes ends on
			// that (`lifecycle.ts`): said, not counted against the machine.
			// Before that the runtimes are there, and a failure is the
			// machine's as ever.
			if (runtimesLetGo()) {
				console.log(
					`[devhub] quit: a terminal activity round on ${machine} ended on: ${failureText(error)}`,
				);
				return;
			}
			if (this.terminalActivityFailures.failed(machine, failureText(error))) {
				console.error(
					`[devhub] terminal activity on ${machine}: ${failureText(error)}`,
				);
			}
			return;
		}
		this.terminalActivityFailures.succeeded(machine);
		noteMainActivity(`terminal activity round on ${machine}`);
		let tracker = this.paneTrackers.get(machine);
		if (tracker === undefined) {
			tracker = new PaneActivityTracker();
			this.paneTrackers.set(machine, tracker);
		}
		const verdicts = tracker.observe(
			reading,
			Date.now(),
			this.config.general.terminal_idle_seconds,
			runtime.configuredShell,
		);
		// Read the model after the round, as the Agent round does: a Workspace
		// that closed while tmux was being asked is not one to report on.
		const workspaces = this.coordinator.model.workspaces
			.filter((workspace) => this.machineOf(workspace.id) === machine)
			.map((workspace) => workspace.id);
		this.coordinator.dispatchUser({
			intentId: parseIntentId(randomUUID()),
			operationId: this.freshOperationId(),
			intent: {
				type: "terminal_activity_observed",
				workspaces: terminalObservations(verdicts, workspaces),
			},
		});
		this.drain();
	}

	markReady(): void {
		this.coordinator.markReady();
		this.coordinator.setEditorHostState({ kind: "ready" });
		this.publishSnapshot();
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
	 * drawn (`report`), and the model's moves it causes are not carried
	 * out (`drain`).
	 */
	shutdownPlan(): {
		readonly stopping: readonly ShutdownStep[];
		readonly stopped: readonly ShutdownStep[];
	} {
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
						markCleanShutdown(this.state);
						await this.saveState();
					},
				},
				{
					// Hot exit: each Editor page's last changes (`docs/editor.md`).
					name: "エディタのページの変更の書き込み",
					run: async () => {
						await this.editors?.flushPages();
						this.editors?.flush();
					},
				},
				{
					name: "トークン使用量の書き込み",
					run: async () => {
						await this.tokenUsage?.save();
					},
				},
				{
					name: "実行中の処理の完了待ち",
					run: () => this.effectsEnded(EFFECTS_AT_QUIT_MS),
				},
				{
					// After the effects, not before: one that ended while they were
					// waited for moved the model, and its `persist_state` may still
					// be writing. This is the model as the effects left it, written
					// through the same coalescer, so it comes after any such write.
					name: "状態の書き込み",
					run: () => this.persistSaves.request(),
				},
			],
			stopped: [
				{
					// Quitting detaches clients and leaves every session — an Agent's
					// as much as a terminal's. That is the point of putting them on
					// the same runtime: coming back finds the same work still running.
					name: "ターミナルの切り離し",
					run: () => {
						this.terminalsWiring?.service.dispose();
						this.ptyHost?.dispose();
					},
				},
				{
					// The conversations stop being followed; their hosts run on in
					// tmux, and the next DevHub replays them from their journals.
					name: "会話の追跡の停止",
					run: () => {
						this.conversationEngine?.dispose();
					},
				},
				{
					name: "拡張機能ホストの終了",
					run: () => {
						this.extensionHosts?.dispose();
						this.uiRunner?.dispose();
					},
				},
				{
					// The Agents' ssh-agent sockets: each listens again at the
					// next start (`SshSecrets.resume`).
					name: "SSH エージェントの終了",
					run: () => {
						this.#sshSecrets?.close();
					},
				},
			],
		};
	}

	/** Every producer of new work, stopped: the first thing a quit does. */
	private stopProducers(): void {
		onGitHubCallsTurned(undefined);
		clearTimeout(this.githubCallsPublish);
		// From here a terminal ending is DevHub going, not a person's exit.
		this.stopWatchingConfig?.();
		this.stopWatchingEditorSettings?.();
		this.stopHearingReconnections?.();
		this.sessionSweeper?.stop();
		this.stopHearingSignIns();
		this.stopHearingSsh();
		// A connection waiting on a Tailscale sign-in would outlive DevHub.
		for (const runtime of liveRuntimes()) {
			if (runtime instanceof SshRuntime) runtime.letGoOfOpening();
		}
		// Its passes, timers and forks; its task store's waiting change is
		// written as it goes.
		this.orchestrator?.dispose();
		// From here every change to the tasks is written as it is made, not
		// on the store's delayed timer: the exit may come before it fires.
		this.taskStore?.writeThrough();
		this.loops?.agents.stop();
		this.loops?.terminals.stop();
		this.stopWatchingWake?.();
		this.scratch.stop();
		this.repositoryStatus.stop();
		this.githubItems.stop();
		this.usageReaders?.stop();
		if (this.keyProbeTimer !== undefined) clearInterval(this.keyProbeTimer);
		if (this.ownSessionReaper !== undefined)
			clearInterval(this.ownSessionReaper);
	}

	/** The effects `drain` started that have not ended, by kind. */
	private readonly effectsInFlight = new Map<Promise<void>, Effect["kind"]>();

	/**
	 * Wait, at most `withinMs`, until no effect is under way, and name the ones
	 * still running then: they are left running, and fail when the runtimes go.
	 *
	 * Until none is, not for the ones under way when it began: an effect that
	 * ends moves the model, and the effects that move starts (a
	 * `persist_state` among them) are waited for as well.
	 */
	private async effectsEnded(withinMs: number): Promise<void> {
		if (this.effectsInFlight.size === 0) return;
		let timer: NodeJS.Timeout | undefined;
		let late = false;
		const deadline = new Promise<void>((resolve) => {
			timer = setTimeout(() => {
				late = true;
				resolve();
			}, withinMs);
		});
		while (this.effectsInFlight.size > 0 && !late)
			await Promise.race([
				Promise.allSettled([...this.effectsInFlight.keys()]),
				deadline,
			]);
		clearTimeout(timer);
		if (!late) return;
		const kinds = new Map<string, number>();
		for (const kind of this.effectsInFlight.values())
			kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
		console.warn(
			`[devhub] quit: ${[...kinds].map(([kind, count]) => `${kind} ×${String(count)}`).join(", ")} still under way after ${String(withinMs)} ms; left to end with the runtimes`,
		);
	}

	//#endregion

	//#region the Task Manager

	/**
	 * One Task Manager reading (`taskManagerReading.ts`): the model's
	 * Workspaces and Agents in the Sidebar's order, each workbench's phase and
	 * renderer, DevHub's own pages, and this Mac's tmux.
	 */
	taskManagerSnapshot(): Promise<TaskSnapshotWire> {
		const shell = shellWindow();
		const ordered = sidebarOrder(sidebarWorkspaces(this.snapshot()));
		return takeTaskReading({
			workspaces: () =>
				ordered.map((workspace) => {
					return {
						id: workspace.id,
						label: workspace.label,
						detail: workspace.displayRoot,
						agents: workspace.agents.map((agent) => ({
							id: agent.id,
							label: agent.displayName,
							detail: `${agent.profileKind} · ${agent.presentation === "gui" ? "GUI" : "terminal"}`,
						})),
					};
				}),
			pages: () => [
				{
					pid: shell.window.webContents.getOSProcessId(),
					name: "ウインドウのページ",
				},
				...[
					{ contents: settingsWindowContents(), name: "設定" },
					{ contents: taskManagerWindowContents(), name: "Task Manager" },
					{
						contents: tokenManagerWindowContents(),
						name: "Token Manager",
					},
				].flatMap(({ contents, name }) =>
					contents ? [{ pid: contents.getOSProcessId(), name }] : [],
				),
			],
			pty: async () => {
				const wiring = this.terminalsWiring;
				if (!wiring) return { server: undefined, clients: [], ptys: [] };
				return new TmuxPtyServer(await wiring.local()).processes();
			},
		});
	}

	/** The Task Manager's Stop: the Agent's own stop, with its question. */
	stopAgentFromTaskManager(agentId: string): void {
		this.bringToFront();
		this.requestCloseAgent(agentId);
	}

	/**
	 * Who used how many tokens (`main/tokenUsage/`): the Token Manager
	 * window, and `devhub --tell usage --by …`.
	 */
	tokenReport(
		query: TokenQueryWire,
		options?: { readonly remote?: "due" | "now"; readonly deadlineMs?: number },
	): Promise<TokenReportWire> {
		const usage = this.tokenUsage;
		if (usage === undefined)
			return Promise.reject(
				new Error("トークン使用量は DevHub が起動してから読みます"),
			);
		return usage.report(query, options);
	}

	private startTokenUsage(userDataPath: string): TokenUsage {
		const labels = () => this.workspaceLabels();
		const roleOf = (agentId: string, managed: boolean): SessionOwner["role"] =>
			agentId === this.orchestrator?.orchestratorAgentId
				? "orchestrator"
				: managed
					? "worker"
					: "unmanaged";
		return startTokenUsage({
			userDataPath,
			profiles: () => this.config.agentProfiles,
			machines: () => {
				const machines = new Map<string, Runtime>([
					[
						"local",
						runtimeFor(workspaceLocation({ kind: "local", path: homedir() })),
					],
				]);
				for (const workspace of this.coordinator.model.workspaces) {
					const id = runtimeIdFor(workspace.location);
					if (machines.has(id)) continue;
					try {
						machines.set(id, runtimeFor(workspace.location));
					} catch {
						// Its runtime is not up yet: read at a later reading.
					}
				}
				return [...machines].map(([id, runtime]) => ({ id, runtime }));
			},
			agents: () => {
				const named = labels();
				return this.coordinator.model.workspaces.flatMap((workspace) =>
					workspace.agents.flatMap((agent) => {
						const cli = agent.profile.kind;
						if (cli !== "claude" && cli !== "codex") return [];
						return [
							{
								id: agent.id,
								cli,
								owner: {
									agentId: agent.id,
									name: agent.displayName,
									profile: agent.profile.displayName,
									machine: runtimeIdFor(workspace.location),
									workspaceId: workspace.id,
									workspaceLabel:
										named.get(workspace.id) ?? basename(workspace.root),
									role: roleOf(agent.id, agent.managed),
								} satisfies SessionOwner,
							},
						];
					}),
				);
			},
			sessionOf: (agentId) => this.sessionAtClose(parseAgentId(agentId)),
			context: () => this.tokenReportContext(),
		});
	}

	/** Each Workspace's name, as the Sidebar says it. */
	private workspaceLabels(): ReadonlyMap<string, string> {
		return new Map(
			this.snapshot().workspaces.map(
				(workspace) => [workspace.id, workspace.label] as const,
			),
		);
	}

	/** When each running tool call was first seen running (`activity`). */
	private toolSeen = new Map<string, number>();

	/**
	 * One short text step, `quick_text` or the screener: the reply of the
	 * first usable profile of the step's chain (`PURPOSE_FALLBACK`);
	 * undefined: none usable. A bare profile answers as its CLI's one-shot
	 * mode (`oneShotText`, statiolake/project-items#361); any other, as a
	 * fresh GUI session (`quickAsk.ts`).
	 */
	private async quickText(
		prompt: string,
		step: QuickStep = "quick_text",
	): Promise<string | undefined> {
		const pick = pickPurposeProfile(
			this.config.orchestrator.purposes,
			step,
			(id, pass) => this.profileUnusable(id, pass),
			PURPOSE_FALLBACK[step],
		);
		if (pick.kind !== "profile") return undefined;
		const profile = this.configuredProfile(pick.profile);
		if (profile === undefined) return undefined;
		if (profile.bare === true)
			return this.oneShotText(prompt, step, profile, pick.route);
		return quickAsk(
			{
				start: (question) =>
					this.creatingAgent(() =>
						this.startQuickSession(question, step, profile),
					),
				transcript: async (agentId) => {
					const wiring = this.agentWiring;
					if (wiring === undefined)
						throw new Error(
							"DevHub のエージェントはまだ動いていません。少ししてからやり直してください。",
						);
					return (
						await (
							await wiring.conversations.of(parseAgentId(agentId))
						).snapshot()
					).transcript;
				},
				close: (agentId) => {
					this.closeOwnSession(agentId);
				},
			},
			prompt,
		);
	}

	/**
	 * A bare profile's step as its CLI's one-shot mode (`oneShot.ts`,
	 * `bare.ts`'s `oneShotArgs`): on this Mac, the profile resolved as a
	 * launch resolves it (its command looked up, `[agents.<cli>]`'s
	 * defaults), its environment and secrets as every program of it gets
	 * them (`profileProcess`; a key never in argv), on the account it would
	 * start on (`ClaudeAccounts.oneShotEnv`), in DevHub's own folder for
	 * these runs. Its session is kept with `purpose=<step>` (and the
	 * orchestrator as its `parent`) in `session-meta.json`, for `--tell
	 * session list` and the Token Manager. Claude's API route (its key past
	 * the plan) is the SDK backend's, which a one-shot run is not: refused.
	 */
	private async oneShotText(
		prompt: string,
		step: QuickStep,
		configured: ConfiguredAgentProfile,
		route: PaidRoute | undefined,
	): Promise<string> {
		const name = `${step} (${configured.id})`;
		if (!isOneShotKind(configured.kind))
			throw new Error(
				`${name}: a bare ${configured.kind} profile has no one-shot mode DevHub runs (Claude's -p and Codex's exec only)`,
			);
		if (route === "api")
			throw new Error(
				`${name}: its plan is out and only the API key is left, which a bare profile's one-shot run does not use (it runs on the CLI's own sign-in). Add a profile with room to [orchestrator.purposes] ${step}`,
			);
		const userData = this.userDataPath;
		if (userData === undefined)
			throw new Error(`${name}: DevHub has not started yet`);
		const local = workspaceLocation({ kind: "local", path: homedir() });
		const resolved = await this.profileOn(local, configured.id, [], undefined);
		if (resolved.kind === "failed")
			throw new Error(`${name}: ${resolved.detail}`);
		const profile = resolved.profile;
		const runtime = runtimeFor(local);
		const started = await profileProcess(profile, () => runtime);
		const shell = await agentShellEnvironment(profile.kind, () => runtime);
		const account =
			profile.kind === "claude"
				? this.claudeAccounts?.oneShotEnv(configured.id)
				: undefined;
		const folder = join(userData, "one-shot");
		await mkdir(folder, { recursive: true });
		const instructions = join(folder, "bare-instructions.md");
		// Codex's `exec` reads its base instructions from a file: written
		// whole and renamed over, so a run beside this one never reads it
		// half-written.
		if (configured.kind === "codex")
			writeFileAtomic(instructions, BARE_INSTRUCTIONS);
		const [file, ...args] = withSecretReader(
			[
				profile.command,
				...oneShotArgs(configured.kind, profile.args, instructions),
			],
			started.secrets,
		);
		// This Mac's launch environment, as every program DevHub starts here
		// has it (`LocalRuntime.environment`).
		const inherited = await runtime.environment();
		const began = Date.now();
		const took = () => `${((Date.now() - began) / 1000).toFixed(1)} s`;
		try {
			const exit = await runOneShot({
				file: file!,
				args,
				env: { ...inherited, ...shell, ...started.env, ...account },
				cwd: folder,
				input: prompt,
				timeoutMs: QUICK_ASK_TIMEOUT_MS,
			});
			const reply = oneShotReply(configured.kind, exit);
			if (reply.session !== undefined)
				this.keepOneShotSession(configured.kind, reply.session, step);
			console.log(
				`[devhub] ${name}: answered in ${took()}${reply.session === undefined ? "" : ` (session ${reply.session})`}`,
			);
			return reply.text;
		} catch (error: unknown) {
			const why = error instanceof Error ? error.message : String(error);
			console.warn(`[devhub] ${name}: failed after ${took()}: ${why}`);
			throw new Error(`${name} の一発の実行が失敗しました: ${why}`, {
				cause: error,
			});
		}
	}

	/** A one-shot run's session, kept as one of DevHub's own (`purpose=<step>`). */
	private keepOneShotSession(
		kind: OneShotKind,
		session: string,
		step: QuickStep,
	): void {
		if (!isSessionId(session)) {
			console.warn(
				`[devhub] ${step}: its ${kind} session ${JSON.stringify(session)} is not a session id: not kept`,
			);
			return;
		}
		const parent = this.orchestrator?.orchestratorAgentId;
		const meta = withMeta(
			withMeta(NO_META, OWN_SESSION_KEY, step),
			"parent",
			parent,
		);
		this.sessionMeta.index.remember(kind, session, meta, {
			name: step,
			named: false,
		});
	}

	/**
	 * Close one of DevHub's own sessions (`orchestrator/ownSessions.ts`): a
	 * `quick_text` step's, the screener's, a gate check's or a delivery's
	 * fork. Its row goes; what DevHub kept about it as a fork goes with it.
	 * A close that fails is said, with the session's name.
	 */
	private closeOwnSession(agentId: string): void {
		// No call holds it from here: a close that fails leaves a row the
		// reaping pass closes again (`ownSessionsToClose`).
		this.ownSessionsHeld.delete(agentId);
		const forget = () => {
			this.orchestratorForkIds.delete(agentId);
			this.orchestratorForkSources.delete(agentId);
			this.orchestratorFreshIds.delete(agentId);
			this.ownSessionFailures.delete(agentId);
		};
		const agent = this.coordinator.model.agent(parseAgentId(agentId));
		if (agent === undefined) {
			forget();
			return;
		}
		void stopAsTheRowDoes(agent, (intent) => this.dispatchAwaiting(intent))
			.then(forget)
			.catch((error: unknown) => {
				// Said once per session and cause, logged every time: the row
				// itself shows the failed stop, and the next reaping pass tries
				// again.
				const why = error instanceof Error ? error.message : String(error);
				console.warn(
					`[devhub] own session ${agent.displayName} (${agentId}) did not close: ${why} — tried again within ${String(OWN_SESSION_REAP_MS / 1000)} s`,
				);
				if (this.ownSessionFailures.get(agentId) === why) return;
				this.ownSessionFailures.set(agentId, why);
				this.sayFailure(
					`DevHub 自身のセッション ${agent.displayName} を閉じる処理 (閉じられるまで DevHub が ${String(OWN_SESSION_REAP_MS / 1000)} 秒ごとにやり直します)`,
				)(error);
			});
	}

	/** The ids of DevHub's own sessions whose calls are running (`OwnSessionPorts.hold`). */
	private readonly ownSessionsHeld = new Set<string>();

	/** The last failure said of closing each own session, so a retry that fails alike is not said again. */
	private readonly ownSessionFailures = new Map<string, string>();

	private ownSessionReaper: ReturnType<typeof setInterval> | undefined;

	/**
	 * Close every row of DevHub's own that no call holds
	 * (`ownSessionsToClose`, statiolake/project-items#358): at startup, the
	 * ones the state file brought back; after, each one whose close failed.
	 * `why` names the pass, for the log.
	 */
	private reapOwnSessions(why: "startup" | "pass"): void {
		for (const agent of ownSessionsToClose(
			this.coordinator.model.workspaces.flatMap((one) => one.agents),
			this.ownSessionsHeld,
		)) {
			console.warn(
				`[devhub] own session ${agent.displayName} (${String(agent.id)}, ${OWN_SESSION_KEY}=${agent.meta?.[OWN_SESSION_KEY] ?? ""}) held by no call (${why === "startup" ? "left from the last run" : "its close did not finish"}): closing`,
			);
			this.closeOwnSession(String(agent.id));
		}
	}

	/**
	 * A short text step's own session on a profile that is not bare: a GUI
	 * agent in the orchestrator's Workspace on `profile` — a helper under the Orchestrator row
	 * while it runs (as the gate checker is), its session kept with
	 * `purpose=<step>` (and the orchestrator as its `parent`) once it is
	 * closed, for `--tell session list` and the Token Manager — with `prompt`
	 * queued as its first message. Its id.
	 */
	private async startQuickSession(
		prompt: string,
		step: QuickStep,
		profile: ConfiguredAgentProfile,
	): Promise<string> {
		const model = this.coordinator.model;
		const workspaceId = model.orchestratorWorkspaceId;
		const workspace =
			workspaceId === undefined ? undefined : model.workspace(workspaceId);
		if (workspace === undefined)
			throw new Error(
				`リーダーのワークスペースが開いていません。${step} のセッションはそこで動きます`,
			);
		return startOwnSession({
			create: async () => {
				const before = this.modelOrLaunchingAgentIds();
				await this.dispatchAwaiting({
					type: "create_agent",
					workspaceId: workspace.id,
					profileId: agentProfileId(profile.id),
					focus: "none",
					agentPresentation: "gui",
				});
				const created = this.coordinator.model.workspaces
					.flatMap((one) => one.agents)
					.find((agent) => !before.has(agent.id));
				if (created === undefined)
					throw new Error(`DevHub は ${step} のセッションを始めませんでした`);
				return String(created.id);
			},
			hold: (id) => this.ownSessionsHeld.add(id),
			mark: (id) => this.markOwnSession(id, step),
			setup: async (created) => {
				const id = parseAgentId(created);
				await this.dispatchAwaiting({
					type: "rename_agent",
					agentId: id,
					displayName: step,
				});
				const orchestratorId = this.orchestrator?.orchestratorAgentId;
				if (orchestratorId !== undefined)
					await this.dispatchAwaiting({
						type: "set_agent_meta",
						agentId: id,
						key: "parent",
						value: orchestratorId,
					});
				if (
					agents()?.queueInjection(id, prompt, "orchestrator", false) ===
					undefined
				)
					throw new Error(
						"DevHub のエージェントはまだ動いていません。少ししてからやり直してください。",
					);
			},
			close: (id) => {
				this.closeOwnSession(id);
			},
		});
	}

	/** Mark `agentId` as DevHub's own session, with its role (`OWN_SESSION_KEY`). */
	private async markOwnSession(
		agentId: string,
		role: OwnSessionRole,
	): Promise<void> {
		await this.dispatchAwaiting({
			type: "set_agent_meta",
			agentId: parseAgentId(agentId),
			key: OWN_SESSION_KEY,
			value: role,
		});
	}

	/** What a token report needs of the app besides the index. */
	private tokenReportContext(): TokenReportContext {
		// The open tasks: DevHub keeps no other.
		const tasks = this.orchestrator?.tasks() ?? [];
		const orchestratorId = this.orchestrator?.orchestratorAgentId;
		const named = this.workspaceLabels();
		const claude = this.usageLimits
			.report()
			.clis.find((one) => one.cli === "claude");
		// The account's own windows, by the name the decoder gives them: a
		// per-model week is as long as the account's, and a plan without a
		// five-hour limit (Ultra) has no reset for it.
		const resetOf = (key: "five_hour" | "seven_day") =>
			claude?.windows?.find(
				(window) => window.window === claudeWindow(key).window,
			)?.resetsAt;
		const fiveHour = resetOf("five_hour");
		const week = resetOf("seven_day");
		const fallback = this.apiFallback;
		const claudeSettings = this.config.claude;
		const showsApi =
			claudeSettings.api_switch || claudeSettings.api_monthly_limit_usd > 0;
		return {
			...(claude?.extraUsage === undefined
				? {}
				: { extraUsage: claude.extraUsage }),
			...(showsApi
				? {
						apiCredit: this.apiSpend.current(),
						apiBilled: (machine: string, session: string, at: number) =>
							fallback?.billedAt(machine, session, at) ?? false,
					}
				: {}),
			tasks: tasks.map((task) => ({
				id: task.id,
				title: task.title,
				...(task.done === undefined ? {} : { done: true }),
				agents: task.agents.map((entry) => ({
					agentId: entry.agentId,
					sessions: entry.sessions,
					boundAt: entry.boundAt,
					...(entry.stoppedAt === undefined
						? {}
						: { stoppedAt: entry.stoppedAt }),
				})),
			})),
			workspaces: this.coordinator.model.workspaces.map((workspace) => ({
				id: workspace.id,
				label: named.get(workspace.id) ?? basename(workspace.root),
				machine: runtimeIdFor(workspace.location),
				root: workspace.root,
			})),
			windows: {
				...(fiveHour === undefined ? {} : { fiveHourResetsAt: fiveHour }),
				...(week === undefined ? {} : { weekResetsAt: week }),
			},
			// A session no Agent was seen running: a task's binding recorded
			// it, or DevHub wrote its Agent's metadata down.
			ownerOf: (machine, cli, session) => {
				for (const task of tasks)
					for (const entry of task.agents)
						if (
							entry.sessions.includes(session) &&
							(entry.machine ?? "local") === machine
						)
							return {
								agentId: entry.agentId,
								name: entry.name,
								machine,
								role:
									entry.agentId === orchestratorId ? "orchestrator" : "worker",
							};
				if (cli !== "claude" && cli !== "codex") return undefined;
				const record = this.sessionMeta.index.of(cli, session);
				if (record?.name === undefined) return undefined;
				return {
					name: record.name,
					machine,
					role: record.managed === true ? "worker" : "unmanaged",
				};
			},
		};
	}

	/** The Task Manager's Reveal: select it, and bring the window forward. */
	revealFromTaskManager(target: TaskRevealWire): void {
		this.arrive(
			intentFromWire({
				type: "select_context",
				context:
					target.kind === "agent"
						? { kind: "agent", agentId: target.agentId }
						: { kind: "workspace", workspaceId: target.workspaceId },
			}),
		);
		this.bringToFront();
	}

	//#endregion

	//#region projections

	snapshot(): AppSnapshotWire {
		return this.projected(
			snapshotWire(
				this.coordinator.snapshot(),
				this.coordinator.readiness,
				this.repositoryOf,
				this.homeOf,
				this.directOf,
			),
		);
	}

	/**
	 * The model's snapshot with what main adds to it: the extensions' task
	 * entries and each Agent's account and billing. Every snapshot a page is
	 * handed goes through here — the pushed one, a dispatch's outcome and a
	 * replay's — since a page draws the last one it got: one without these
	 * would take them off the page until the next push.
	 */
	/** A model outcome as a page is handed it: its snapshot `projected`. */
	private outcomeOf(outcome: IntentOutcome): AppOutcomeWire {
		const wire = outcomeWire(
			outcome,
			this.coordinator.readiness,
			this.repositoryOf,
			this.homeOf,
			this.directOf,
		);
		return { ...wire, snapshot: this.projected(wire.snapshot) };
	}

	private projected(model: AppSnapshotWire): AppSnapshotWire {
		const taskCommands = this.taskCommandsWire();
		const unreadNotifications = this.board.unread();
		const wire = {
			...model,
			...(taskCommands.length === 0 ? {} : { taskCommands }),
			...(unreadNotifications === 0 ? {} : { unreadNotifications }),
			keysByLine: this.keysByLine,
		};
		const fallback = this.apiFallback;
		const accounts = this.claudeAccounts;
		const movedTo = (agentId: string): string | undefined => {
			const profile = this.agentProfileId(agentId);
			return profile === undefined
				? undefined
				: accounts?.movedTo(agentId, profile);
		};
		// Billed to an API key for as long as the session is, whether DevHub
		// switched it (`api_switch`) or its profile hands it a key: the one
		// decision (`apiBillingOf`), level-triggered, never a turn's.
		const via = (agentId: string) =>
			apiBillingOf(
				fallback?.onApi(agentId) ?? false,
				this.agentProfile(agentId),
			);
		const billed = (agent: AgentWire): AgentWire => {
			const ask = fallback?.askOf(agent.id);
			const billingVia = via(agent.id);
			const account = movedTo(agent.id);
			if (
				billingVia === undefined &&
				ask === undefined &&
				account === undefined
			)
				return agent;
			return {
				...agent,
				...(account === undefined ? {} : { account }),
				...(billingVia === undefined
					? {}
					: { billing: "api" as const, billingVia }),
				...(ask === undefined
					? {}
					: {
							apiAsk: {
								...(ask.resetsAt === undefined
									? {}
									: { resetsAt: ask.resetsAt }),
								agents: ask.agents,
								...(ask.noKey === undefined
									? {}
									: {
											noKey: {
												...(ask.noKey.hint === undefined
													? {}
													: { hint: ask.noKey.hint }),
											},
										}),
							},
						}),
			};
		};
		return {
			...wire,
			workspaces: wire.workspaces.map((workspace) => ({
				...workspace,
				// Each Agent's own grants (`BrowserHost.grants`).
				agents: workspace.agents.map((agent) => ({
					...billed(agent),
					grants:
						this.browsers?.grants(agent.id) ??
						defaultGrants(
							this.config.browser.agentAccess,
							this.config.secrets.agent_access,
						),
				})),
				agentAccess: {
					terminal: this.terminalAccess.access(workspace.id),
				},
			})),
		};
	}

	#secrets: SecretStore | undefined;
	/** DevHub's secret store (`secrets/secretStore.ts`): the Keychain on macOS, 0600 files beside the state elsewhere. */
	get secrets(): SecretStore {
		this.#secrets ??= platformSecretStore(dirname(this.stateStore.path));
		return this.#secrets;
	}

	#secretResolver: SecretResolver | undefined;
	/**
	 * The one place a secret reference is read (`secrets/resolver.ts`): every
	 * program's `secret_env`, the API key, an extension's slot.
	 */
	get secretResolver(): SecretResolver {
		this.#secretResolver ??= new SecretResolver({
			store: this.secrets,
			rememberUntilQuit: () => this.config.secrets.remember_until_quit,
			// The person's `op`, looked up as their git is: `[runtimes] op` on
			// the login PATH, at each use (a setting changed is used at once).
			op: new OpSource({
				program: () =>
					resolveExecutable(
						this.config.runtimes.op,
						this.launchEnvironment["PATH"] ?? "",
					),
			}),
		});
		return this.#secretResolver;
	}

	#credentials: Credentials | undefined;
	/**
	 * Logins an Agent's browser fills (`secrets/credentials.ts`): DevHub's
	 * own entries in `logins.json`, their passwords in the store, each fill
	 * approved by the person in the window (then Touch ID where there is
	 * one), logged in `credentials-audit.jsonl`.
	 */
	get credentials(): Credentials {
		const state = dirname(this.stateStore.path);
		this.#credentials ??= new Credentials({
			book: new LoginBook(join(state, "logins.json")),
			resolver: this.secretResolver,
			sources: () => this.config.credentials.sources,
			forAgents: () => this.config.secrets.for_agents,
			rememberUntilQuit: () => this.config.secrets.remember_until_quit,
			approver: {
				ask: (question, gone) => this.panes().question(question, gone),
				touchId: () =>
					process.platform === "darwin" &&
					electron.systemPreferences.canPromptTouchID(),
				promptTouchId: (reason) =>
					electron.systemPreferences.promptTouchID(reason).then(
						() => true,
						() => false,
					),
			},
			audit: new AuditLog(join(state, "credentials-audit.jsonl")),
		});
		return this.#credentials;
	}

	#sshSecrets: SshSecrets | undefined;
	/**
	 * DevHub's SSH secrets (`secrets/ssh/sshSecrets.ts`): `[[ssh.keys]]` in
	 * its own ssh-agent, a socket per Agent and one for its own ssh, passed
	 * through to the person's agent (`SSH_AUTH_SOCK` as the login gave it;
	 * for its own ssh, `[ssh] agent` when set);
	 * and the askpass that answers ssh's password and passphrase prompts.
	 * Undefined before the user-data directory is known.
	 */
	get sshSecrets(): SshSecrets | undefined {
		const userData = this.userDataPath;
		if (userData === undefined) return undefined;
		if (this.#sshSecrets === undefined) {
			const home = homedir();
			this.#sshSecrets = new SshSecrets({
				credentials: this.credentials,
				keys: () => this.config.ssh.keys,
				sources: () => this.config.credentials.sources,
				grants: (agentId) => this.browsers?.grants(agentId) ?? [],
				toggle: (grant) =>
					commandById(grantCommand(grant))?.label ?? grantLabel(grant),
				agent: (agentId) => {
					let id: AgentId;
					try {
						id = parseAgentId(agentId);
					} catch {
						return undefined;
					}
					const agent = this.coordinator.model.agent(id);
					const workspace = this.coordinator.model.workspaceForAgent(id);
					return agent === undefined || workspace === undefined
						? undefined
						: { name: agent.displayName, workspaceId: workspace.id };
				},
				upstream: () => {
					const socket = this.launchEnvironment["SSH_AUTH_SOCK"];
					return socket === undefined || socket === "" ? undefined : socket;
				},
				agentSocket: () => this.config.ssh.agent,
				directory: chooseAgentDirectory(userData, home),
				devhub: cliBinaryPath(APP_ROOT),
				controlSocket: controlSocketPath(userData),
				home,
			});
		}
		return this.#sshSecrets;
	}

	/**
	 * `secrets migrate` (`secrets/migrate.ts`): the store's and the settings
	 * file's old forms moved to references, the settings read again after.
	 */
	async migrateSecrets(): Promise<MigrationReport> {
		const file = this.settings.file;
		const report = await migrateSecrets(this.secrets, {
			read: async () => {
				try {
					return await readFile(file, "utf8");
				} catch (error: unknown) {
					if ((error as NodeJS.ErrnoException).code === "ENOENT")
						return undefined;
					throw error;
				}
			},
			write: (text) => writeFile(file, text, "utf8"),
		});
		if (report.rewritten.length > 0) await this.settings.check();
		if (report.moved.length > 0) this.secretsChanged();
		return report;
	}

	/**
	 * This month's API spend as DevHub tracks it (`apiSpend.ts`): the requests
	 * of the sessions its Agents ran on API (the periods in `api-periods.json`)
	 * at list price. Each sum starts the next reading of the transcripts.
	 */
	private readonly apiSpend = new ApiSpend({
		limit: () => this.config.claude.api_monthly_limit_usd,
		spend: (from, now) =>
			this.tokenUsage?.apiBilledCost(
				from,
				now,
				(machine, session, at) =>
					this.apiFallback?.billedAt(machine, session, at) ?? false,
			) ?? 0,
	});

	/** The Usage readout's API part, and Settings, redraw: a key came or went. */
	private keyAnswerChanged(): void {
		queueMicrotask(() => {
			this.usageLimitsChanged(this.usageLimits.wire());
			publishSettingsSnapshot();
		});
	}

	/**
	 * `secrets set|delete` succeeded: the key probe looks again now, "no
	 * credit left" is re-checked (a new key may be another organization's),
	 * and the Usage readout and Settings redraw.
	 */
	secretsChanged(): void {
		this.secretResolver.forget();
		this.#credentials?.forget();
		this.#sshSecrets?.forget();
		this.keyProbe.invalidate();
		this.apiSpend.recheck();
		this.keyAnswerChanged();
		void this.sweepSnapshotSecrets();
	}

	/** Where a start's words on snapshot keys go (`snapshotKeys.ts`). */
	readonly snapshotKeySink: SnapshotKeySink = {
		migrated: (text) =>
			this.report(
				this.noticeOf(withDetail(errorWireAt("state_migrated"), text)),
			),
		condition: (source, text) => {
			// A key held back or one nothing reads: the module's words name
			// commands and ids, so they are the technical detail.
			this.stands(source, text, {
				summary:
					"DevHub のシークレットストアに、今の設定では使われない API キーがあります。",
				detail:
					"使う場合は、設定でプロファイルのシークレットに指定してください。",
				actions: [this.openSettingsAction],
			});
		},
		log: (level, text) =>
			level === "error"
				? console.error(`[devhub] ${text}`)
				: console.info(`[devhub] ${text}`),
	};

	/** The keys nothing reads that a standing notice says now. */
	private snapshotUnread: ReadonlySet<string> = new Set();

	/**
	 * Remove the secret store's names for snapshot keys nothing names any
	 * more, and say the ones kept that nothing reads (`sweepSnapshotSecrets`):
	 * at the start, after a `secrets set|delete`, and when the settings
	 * change. A store that cannot be listed is said in the log.
	 */
	async sweepSnapshotSecrets(): Promise<void> {
		try {
			this.snapshotUnread = await sweepSnapshotSecrets(
				this.secrets,
				this.state,
				secretReferencesOf(this.config).map(({ ref }) => ref),
				this.snapshotKeySink,
				this.snapshotUnread,
			);
		} catch (error: unknown) {
			console.error(
				`[devhub] could not sweep the secret store's snapshot keys: ${failureText(error)}`,
			);
		}
	}

	/**
	 * Ask the probe every `KEY_PROBE_TTL_MS` while the API switch is on, so a
	 * key added or removed by hand (the Keychain, the file) redraws the API part
	 * within the probe's window, without `secrets set`.
	 */
	private keyProbeTimer: ReturnType<typeof setInterval> | undefined;
	private startKeyProbeTimer(): void {
		this.keyProbeTimer ??= setInterval(() => {
			if (!this.config.claude.api_switch) return;
			this.claudeApiKeyRegistered();
		}, KEY_PROBE_TTL_MS);
		this.keyProbeTimer.unref?.();
	}

	/** The readout with Claude's API part (`apiUsageLine.ts`), while `api_switch` is on. */
	private usageLimitsWire(limits: UsageLimitsWire): UsageLimitsWire {
		const claude = this.config.claude;
		if (!claude.api_switch) return limits;
		const credit = this.apiSpend.current();
		const api = apiUsageLine({
			apiSwitch: claude.api_switch,
			keyRegistered: this.claudeApiKeyRegistered(),
			apiKey: claude.api_keys[0],
			limitUsd: claude.api_monthly_limit_usd,
			credit,
			platform: process.platform,
		});
		if (api === undefined) return limits;
		const has = limits.clis.some((one) => one.cli === "claude");
		return {
			...limits,
			clis: has
				? limits.clis.map((one) =>
						one.cli === "claude" ? { ...one, api } : one,
					)
				: [...limits.clis, { cli: "claude", api }],
		};
	}

	/** Which backend each Claude Agent is on (`claudeBilling.ts`); made with the Agents' wiring. */
	private apiFallback: ClaudeBilling | undefined;
	private accountRecords: AgentRecords<AccountRecord> | undefined;
	/** Which Claude account each Agent is on (`claudeAccounts.ts`); made with the Agents' wiring. */
	private claudeAccounts: ClaudeAccounts | undefined;
	/** The API keys of `[claude] api_keys` (`apiKeyPool.ts`). */
	private apiKeys: ApiKeyPool | undefined;

	/**
	 * `[claude] accounts`, resolved: each listed Claude profile with its
	 * `CLAUDE_CONFIG_DIR` (the profile's, else DevHub's environment's, else
	 * `~/.claude`), `~/` expanded on this Mac.
	 */
	private resolvedClaudeAccounts(): readonly ClaudeAccount[] {
		const home = homedir();
		const expand = (path: string) =>
			path === "~"
				? home
				: path.startsWith("~/")
					? join(home, path.slice(2))
					: path;
		return this.config.claude.accounts.flatMap((id) => {
			const profile = this.config.agentProfiles.find((one) => one.id === id);
			if (profile?.kind !== "claude") return [];
			const dir =
				profile.env["CLAUDE_CONFIG_DIR"] ??
				this.launchEnvironment["CLAUDE_CONFIG_DIR"] ??
				"~/.claude";
			return [{ id, name: profile.display_name, configDir: expand(dir) }];
		});
	}

	/** The profile an Agent was started with, when it is known. */
	private agentProfileId(agentId: string): string | undefined {
		for (const workspace of this.coordinator.model.workspaces)
			for (const agent of workspace.agents)
				if (agent.id === agentId) return agent.profile.id;
		return undefined;
	}

	/** The profile an Agent was launched with (its copy, kept from the launch). */
	private agentProfile(agentId: string): AgentProfile | undefined {
		for (const workspace of this.coordinator.model.workspaces)
			for (const agent of workspace.agents)
				if (agent.id === agentId) return agent.profile;
		return undefined;
	}

	/** An Agent's name as its row says it, for a notice; its id when it is not known. */
	private agentDisplayName(agentId: string): string {
		for (const workspace of this.coordinator.model.workspaces)
			for (const agent of workspace.agents)
				if (agent.id === agentId) return agent.displayName;
		return agentId;
	}
	/** Whether Claude's API key can be read now: cheap, cached briefly, never the key. */
	private readonly keyProbe = new KeyProbe(
		(source) => this.secretResolver.readable(source),
		Date.now,
		() => this.keyAnswerChanged(),
	);

	/**
	 * Whether `[claude]` names an API key and one can be read now; undefined:
	 * none is named. Yes or no only, for Settings and `devhub --tell usage`.
	 */
	claudeApiKeyRegistered(): boolean | undefined {
		const source = apiKeySource(this.config.claude.api_keys);
		return source === undefined ? undefined : this.keyProbe.readable(source);
	}

	/** The file the SDK bridge of `agentId` writes when it fell back to the CLI. */
	private backendFallbackPath(agentId: string): string | undefined {
		const userData = this.userDataPath;
		return userData === undefined
			? undefined
			: join(userData, "claude-backend-fallback", agentId);
	}
	private apiBilling: AgentRecords<ApiBillingRecord> | undefined;

	private requireAgentWiring(): AgentWiring {
		if (this.agentWiring === undefined)
			throw new Error("the Agents are not wired yet");
		return this.agentWiring;
	}

	/** Whether the usage reader reads Claude's subscription back: every window below 100%, seen after `since`. */
	private claudeSubscriptionBack(since: number): boolean {
		const claude = this.usageLimits
			.report()
			.clis.find((one) => one.cli === "claude");
		return windowsBelowSwitch(
			claude?.windows ?? [],
			this.config.claude.api_switch_weekly_percent,
			since,
		);
	}

	/**
	 * Claude's subscription read at its switch point by a window now (the
	 * 5-hour window full, the weekly at `api_switch_weekly_percent`): noted,
	 * for idle Agents and new sessions to go on the API key.
	 */
	private noteClaudeWindows(): void {
		const claude = this.usageLimits
			.wire()
			.clis.find((one) => one.cli === "claude");
		for (const { resetsAt, which } of windowsAtSwitch(
			claude?.windows ?? [],
			this.config.claude.api_switch_weekly_percent,
			Date.now(),
		))
			this.apiFallback?.noteExhausted(resetsAt, which);
	}

	/**
	 * Which repository each workspace is a checkout of, for the projection.
	 *
	 * The last poll's answer, which is the same one the sidebar's button and
	 * `closeWorkspaceOrWorktree` read — the order on screen and the order the
	 * chords step through are then the same list, because they *are* the same
	 * list. See `model/workspaceOrder.ts`.
	 */
	private orderedWorkspaceIds(): readonly string[] {
		return this.snapshot().workspaces.map((workspace) => workspace.id);
	}

	private readonly repositoryOf = (workspaceId: string): string | undefined =>
		this.lastRepositoryStatus.workspaces.find(
			(entry) => entry.workspaceId === workspaceId,
		)?.mainWorktree;

	/**
	 * Each machine's home directory, as that machine has answered it.
	 *
	 * The projection needs it to write a row's path the way a person writes it
	 * (`WorkspaceWire.displayRoot`), and only main can ask: a home is a fact
	 * about a machine, and a Workspace on a NAS is under *its* `$HOME`, which
	 * this Mac's has no prefix in common with.
	 *
	 * It is a cache and not a lookup because `Runtime.home()` is a round trip on
	 * a host and the projection is synchronous and runs on every change. This
	 * machine is in it from the start — `homedir()` costs nothing and is never
	 * wrong — and a host is filled in the first time a row on it is projected,
	 * with a republish when the answer lands. Until then the row shows its true
	 * path, which is never a lie, only longer.
	 */
	private readonly homes = new Map<RuntimeId, string>([["local", homedir()]]);

	/** Hosts already being asked, so one slow answer is not asked for twice. */
	private readonly homesAsked = new Set<RuntimeId>();

	/** `DirectOf`: the orchestrator's answer; none running, nobody is. */
	private readonly directOf = (agentId: string): boolean =>
		this.orchestrator?.isDirectTalk(agentId) === true;

	private readonly homeOf = (
		location: WorkspaceLocation,
	): string | undefined => {
		const machine = runtimeIdFor(location);
		const known = this.homes.get(machine);
		if (known !== undefined) return known;
		this.learnHome(machine, location);
		return undefined;
	};

	/**
	 * Ask a machine where its home is, once, and republish when it says.
	 *
	 * A failure is not raised. Nothing is broken if this never answers — the row
	 * shows the path it already had — and a host that is unreachable is being
	 * reported by everything that actually needs it: the Agents on it, the git
	 * poll, the terminal. A second toast about the shape of a path would be
	 * noise about the one thing here that does not matter.
	 */
	private learnHome(machine: RuntimeId, location: WorkspaceLocation): void {
		if (this.homesAsked.has(machine)) return;
		this.homesAsked.add(machine);
		void runtimeFor(location)
			.home()
			.then((home) => {
				this.homes.set(machine, home);
				this.publishSnapshot();
			})
			.catch(() => {
				// Ask again next time this machine is reachable.
				this.homesAsked.delete(machine);
			});
	}

	/**
	 * What the window looks like, and the Agent panes' zoom beside it.
	 *
	 * The size is the setting's, untouched, and the zoom a scale of the
	 * whole page (`terminalZoom`) that the terminal pages and the
	 * conversations apply to themselves. A zoom that changed the font size
	 * alone left every other length on those pages — a row's leading, a
	 * float's padding, a badge's line, a border — where it was, so a zoomed
	 * pane looked cramped rather than bigger (`model/terminalZoom.ts`).
	 */
	/**
	 * The Editor's font: DevHub's monospace family, size and line height, the
	 * terminal panes' own. The Editor pages, an extension page's views and
	 * `ui.theme()` all wear this one.
	 */
	private editorFont(): {
		readonly family: string;
		readonly size: number;
		readonly lineHeight: number;
	} {
		const appearance = this.appearance();
		return {
			family: appearance.terminalFontFamily,
			size: appearance.terminalFontSize,
			lineHeight: appearance.terminalLineHeight,
		};
	}

	/**
	 * The Editor's look (its theme or font) changed: the Editor pages and the
	 * page hosts, and the extensions' `ui.onDidChangeTheme`.
	 */
	private publishEditorLook(): void {
		this.editors?.publishTheme();
		this.extensionHosts?.themeChanged();
	}

	appearance(): AppAppearance {
		const config = this.config;
		this.appearanceSequence += 1;
		return appearanceWire(
			config.appearance,
			this.appearanceSequence,
			// The colour theme's terminal colours. A controller built
			// without a theme (in a test) has DevHub's own.
			shellThemeIfInstalled()?.terminalPalette(),
			config.terminal.macOptionIsMeta,
			this.coordinator.model.terminalZoomPercent,
		);
	}

	/**
	 * The profiles the person's pickers and menus offer: a `hidden` one is
	 * left out (it is for `[orchestrator.purposes]` and the orchestrator's own
	 * starts). `all`: every one, for `devhub --tell profile list`.
	 */
	agentProfiles(all = false): AgentProfiles {
		this.profileSequence += 1;
		const config = this.config;
		return agentProfilesWire(
			(all ? config.agentProfiles : offeredProfiles(config.agentProfiles)).map(
				(profile) => toDomainProfile(profile),
			),
			this.profileSequence,
		);
	}

	/** Push one projection to every page that draws from the model. */
	/** The pages with a lightbox open on them (`CHANNELS.lightboxOpen`). */
	private readonly lightboxPages = new Map<
		number,
		{ isDestroyed(): boolean; send(channel: string): void }
	>();

	/**
	 * Close the lightbox open on a page, if one is, in place of a Back or a
	 * Forward: the person pressing Back over a picture opened large means
	 * the picture, not the popover or the page under it (「戻るとポップアップ
	 * も消えて分かりづらい」). Whether there was one.
	 */
	private closeLightboxInstead(): boolean {
		let closed = false;
		for (const [id, contents] of this.lightboxPages) {
			if (contents.isDestroyed()) {
				this.lightboxPages.delete(id);
				continue;
			}
			contents.send(CHANNELS.closeLightbox);
			closed = true;
		}
		return closed;
	}

	private send(channel: string, payload: unknown): void {
		// No page is drawn on once they are closed (`lifecycle.ts`).
		if (pagesClosed()) return;
		toDocument(channel, payload);
		for (const listener of this.webListeners) listener(channel, payload);
	}

	/** The phone's pages (`web/webServer.ts`): told every projection push, as the window's pages are. */
	private readonly webListeners = new Set<
		(channel: string, payload: unknown) => void
	>();

	/** Hear what the window's pages are told, for the phone's (`WebServerOptions.onPush`). */
	onWebPush(listener: (channel: string, payload: unknown) => void): () => void {
		this.webListeners.add(listener);
		return () => {
			this.webListeners.delete(listener);
		};
	}

	/** The conversations' work, by channel (`registerConversationIpc`), once the Agents are wired. */
	private conversationWork: ConversationWork | undefined;

	/** The phone's followed conversations, made once the Agents are wired. */
	private webFollowed: WebConversations | undefined;

	/** What the phone's page reaches (`web/webCalls.ts`). */
	webCallTargets(): WebCallTargets {
		return {
			handler: (channel) =>
				pageIpcHandler(channel) as
					| ((event: never, ...args: unknown[]) => unknown)
					| undefined,
			conversationWork: () => this.conversationWork,
			devhubLinkText: (link, markdown) => this.devhubLinkText(link, markdown),
			runCommand: async (id) => {
				const host = this.chordHost;
				if (host === undefined)
					throw new CallRefused(503, "DevHub はまだ起動中です。");
				const ran = runCommandSettled(host, id, [], "explicit");
				if (ran.outcome !== "done") return nothingNow(id);
				await ran.settled;
				return null;
			},
			escalationDrafts: (stream, ids) => {
				if (ids.length === 0) {
					if (!this.escalationDrafts.delete(`phone:${stream}`)) return;
				} else this.escalationDrafts.set(`phone:${stream}`, ids);
				this.holdEscalationDrafts();
			},
		};
	}

	/**
	 * The escalations each page has an unsent answer for: the window's
	 * (`window`) and each phone's, by its stream. The Orchestrator holds
	 * them all (`setTyping`).
	 */
	private readonly escalationDrafts = new Map<string, readonly number[]>();

	private holdEscalationDrafts(): void {
		const held = new Set<number>();
		for (const ids of this.escalationDrafts.values())
			for (const id of ids) held.add(id);
		this.orchestrator?.setTyping([...held]);
	}

	/**
	 * The GUI conversations as the phone follows them (`webConversations.ts`):
	 * through main's own port to the engine when it runs them.
	 */
	webConversations(): WebConversations | undefined {
		if (this.webFollowed !== undefined) return this.webFollowed;
		const wiring = this.agentWiring;
		if (wiring === undefined) return undefined;
		const engine = this.conversationEngine;
		this.webFollowed = new WebConversations({
			of: (agentId) => wiring.conversations.of(agentId),
			onEvent: (listener) => {
				wiring.conversations.registry.onEvent(listener);
			},
			draft: (agentId) => this.drafts.get(agentId),
			engine:
				engine === undefined
					? undefined
					: {
							openPort: () => {
								const { port1, port2 } = new electron.MessageChannelMain();
								engine.attachPage(port1);
								return port2 as unknown as EnginePortEnd;
							},
							onReplaced: (listener) => {
								engine.onRestarted(listener);
								engine.onGaveUp(listener);
							},
						},
		});
		return this.webFollowed;
	}

	/**
	 * Push to the window's document, and not to the phone's pages: what
	 * only the window draws (its notices).
	 */
	private sendToDisplay(channel: string, payload: unknown): void {
		// No page is drawn on once they are closed (`lifecycle.ts`); a failure
		// is said on the log by `report` instead.
		if (pagesClosed()) return;
		toDocument(channel, payload);
	}

	/**
	 * Every notice DevHub raises, and the notification history: main's, the
	 * one list (`noticeBoard.ts`). The `toasts` page draws what is on screen
	 * from it, and the bell counts what is unread in it.
	 */
	private readonly board = new NoticeBoard({
		changed: () => {
			this.noticesChanged();
		},
		journal: this.notices,
		copy: (text) => {
			electron.clipboard.writeText(text);
		},
	});

	/** The documents whose page notices are heard: each one's end is followed once. */
	private readonly pageNoticeDocuments = new Set<number>();

	/** The pages' notices, said on the board (`pageNoticeRelay.ts`). */
	private readonly pageNotices = new PageNoticeRelay<PageNoticeDocument>({
		report: (notice) => this.report(notice),
		resolve: (key) => {
			this.resolve(key);
		},
		name: (_document, page) => this.pageNoticeName(page),
		reveal: (_document, page) => this.revealNoticePage(page),
	});

	/**
	 * A page's name as a notice about it says it (`pageNoticeRelay.ts`),
	 * from its key (`StatusPage`, `regionKey`): one DevHub has no page of is
	 * a defect, and throws.
	 */
	private pageNoticeName(page: string): string {
		const workspaces = this.snapshot().workspaces;
		const labelOf = (id: string): string =>
			workspaces.find((one) => one.id === id)?.label ?? id;
		const region = pageRegionOfKey(page);
		if (region !== undefined) {
			const workspace = labelOf(region.workspaceId);
			if (region.of === "agent") {
				const agent = this.coordinator.model.agent(parseAgentId(region.page));
				if (agent !== undefined) return `${agent.displayName} (${workspace})`;
			}
			return `${workspace} の${pageKindWords(region.of)}`;
		}
		const status = /^status:([^:]+):(.+)$/u.exec(page);
		if (status !== null)
			return `${labelOf(status[1] ?? "")} の ${status[2] ?? ""}`;
		throw new Error(`a page notice is about ${page}, which is no page`);
	}

	/**
	 * 「そのページを表示」: the page in front, with the keys — the pane of
	 * its Workspace's tree that holds it (a browser's region is its view's
	 * pane, any other its page's), its tab and its Workspace in front.
	 */
	private async revealNoticePage(page: string): Promise<void> {
		this.bringToFront();
		const region = pageRegionOfKey(page);
		// An extension's status card is in front with the window: it is open
		// while it declares anything.
		if (region === undefined) return;
		const workspaceId = parseWorkspaceId(region.workspaceId);
		const layout = this.terminalLayout().current(workspaceId);
		const pane = (layout === undefined ? [] : leaves(layout)).find((one) =>
			region.of === "browser"
				? one.id === region.page
				: one.of === region.of && pageOf(one) === region.page,
		);
		if (pane === undefined)
			throw new Error(
				`${pageKindWords(region.of)}はもうこのワークスペースのペーンにありません。`,
			);
		await this.terminalLayout().focus(workspaceId, pane.id);
		if (this.coordinator.model.selectedWorkspaceId() !== workspaceId)
			await this.dispatchAwaiting({
				type: "select_context",
				context: { kind: "workspace", workspaceId },
				reason: "explicit",
			});
		this.placeKeyboardOnSurface();
	}

	/**
	 * Say something to the person: a failure, or a fact that stands until
	 * `resolve(key)` (see `noticeBoard.ts` for the rules). Every notice main
	 * raises is raised here, whatever raised it: a loop, a request, a page's
	 * own failure (`raiseFailure`), the orchestrator.
	 *
	 * With the pages closed (`lifecycle.ts`) there is nobody to draw a
	 * notice for: what failed is said on the log, as what it is. Once the
	 * shutdown lets go of the runtimes, that is work that was in flight on
	 * them; before (a shutdown past its deadline closes the pages without
	 * letting go of anything), it is a failure like any other.
	 */
	report(notice: Notice): number {
		if (pagesClosed()) {
			const said = `${notice.key ?? "event"}: ${notice.detail ?? notice.summary}`;
			if (runtimesLetGo())
				console.log(
					`[devhub] quit: after DevHub closed its pages, not drawn: ${said}`,
				);
			else
				console.error(
					`[devhub] quit: a failure after DevHub closed its pages, not drawn: ${said}`,
				);
		}
		return this.board.report(notice);
	}

	/** What was reported under `key` no longer holds. */
	resolve(key: string): void {
		this.board.resolve(key);
	}

	/**
	 * A condition another module says in its own words (`said`; none once it
	 * no longer holds): standing under `key` as the sentence given here, in
	 * the person's terms. The module's words are the program's: the technical
	 * detail (`noticeBoard.ts`, rule 7).
	 */
	private stands(
		key: string,
		said: string | undefined,
		notice: {
			readonly summary: string;
			readonly detail?: string;
			readonly level?: NoticeLevel;
			readonly actions?: readonly NoticeAction[];
		},
	): void {
		if (said === undefined) this.resolve(key);
		else this.report({ key, ...notice, technical: said });
	}

	/** 「設定を開く」, for a condition a setting is the cause of. */
	private readonly openSettingsAction: NoticeAction = {
		label: "設定を開く",
		run: () => {
			openSettingsWindow();
		},
	};

	/**
	 * A failure in DevHub's own words (`AppErrorWire`), as a notice: its
	 * sentence, and by its code (`APP_ERROR_NOTICE`) its level, whether the
	 * raiser's detail is a sentence for the person or the program's own words,
	 * the thing to do, and the buttons. The notice's own answer (trying
	 * again) is the last button.
	 */
	noticeOf(
		error: AppErrorWire,
		more: {
			readonly key?: string;
			readonly actions?: readonly NoticeAction[];
			/** The failed operation, run again by 「再試行」 (`retryAction`). */
			readonly retry?: () => unknown;
		} = {},
	): Notice {
		const how = APP_ERROR_NOTICE[error.code] ?? {};
		const said = error.detail ?? undefined;
		const key = more.key === undefined ? {} : { key: more.key };
		const offered: NoticeAction[] = error.actions.map((action) =>
			action === "open_settings"
				? {
						label: "設定を開く",
						run: () => {
							openSettingsWindow();
						},
					}
				: {
						label: "マイクの設定を開く",
						run: () =>
							openOutside(MICROPHONE_SETTINGS_URL, "マイクの設定を開く"),
					},
		);
		const detail = [how.raw === true ? undefined : said, how.advice]
			.filter((part) => part !== undefined && part !== "")
			.join("\n");
		return {
			...key,
			summary: error.summary,
			...(how.level === undefined ? {} : { level: how.level }),
			...(detail === "" ? {} : { detail }),
			...(how.raw === true && said !== undefined ? { technical: said } : {}),
			actions: [
				...offered,
				...(more.actions ?? []),
				...(more.retry === undefined ? [] : [retryAction(more.retry)]),
			],
		};
	}

	/**
	 * A command that did not run, as its notice. A refusal (the broker's
	 * answer: no such command, with the ones there are) is a sentence for the
	 * person and is the notice's detail; anything else is the program's own
	 * words, kept for the journal (`noticeOf`).
	 */
	private commandFailure(failure: unknown, what: string): Notice {
		if (failure instanceof RpcError && failure.code === RPC_ERRORS.refused)
			return {
				level: "error",
				summary: `${what}に失敗しました。`,
				detail: failure.message,
				actions: [],
			};
		return this.noticeOf(errorWire(failure, what));
	}

	/** Coalesced into one send a turn, and the bell's count with it. */
	private noticesPending = false;
	private unreadSaid = 0;

	private noticesChanged(): void {
		if (this.noticesPending) return;
		this.noticesPending = true;
		queueMicrotask(() => {
			this.noticesPending = false;
			this.sendToDisplay(CHANNELS.notices, this.board.toasts());
			const unread = this.board.unread();
			if (unread === this.unreadSaid) return;
			this.unreadSaid = unread;
			if (!pagesClosed()) this.publishSnapshot();
		});
	}

	/** Every machine's Tailscale sign-in, onto the notices. */
	private readonly tailscaleSignIns = new TailscaleSignInNotices({
		holders: () =>
			liveRuntimes().filter(
				(runtime): runtime is SshRuntime => runtime instanceof SshRuntime,
			),
		report: (notice) => this.report(notice),
		resolve: (key) => {
			this.resolve(key);
		},
		waiting: (notices) => {
			this.board.conditions("tailscale-sign-in", notices);
		},
		again: (key) => {
			this.board.again(key);
		},
		openExternal: (url) => openOutside(url, "the Tailscale sign-in notice"),
		// One notice per fact: the sign-in's says why the host is not
		// answering, and says what to do.
		standing: (machine) => this.machineConditions.forget(machine),
		// The machine's own "not answering", in its own slot: rounds raise it
		// only for a host with Agents on it, so the press raises it for one
		// with none, and the host's next connection takes it down.
		unreachable: (machine, failure) => {
			this.machineConditions.pressFailed(
				machine,
				`${machine} から DevHub に返事がありません。` +
					namedFailure(failure, "再サインイン").wire.summary,
			);
		},
	});
	private readonly stopHearingSignIns = onTailscaleSignInChanged((machine) => {
		this.tailscaleSignIns.reconcile();
		// The panes of the Agents there say the sign-in as it moves: its link
		// once there is one, its failure, and nothing once it is over.
		this.loops?.agents.wake(machine);
	});
	/**
	 * What DevHub's own ssh has to say before any host (`sshClient.ts`): a
	 * client that is not the pinned one, masters an earlier ssh left that
	 * would not stop, an option in the person's config it was built without.
	 */
	private readonly stopHearingSsh = onSshNotice((source, text) => {
		this.stands(source, text, {
			summary: source.startsWith("ssh-unsupported-option:")
				? "ssh の設定に、DevHub の ssh が対応していないオプションがあります。"
				: source.startsWith("ssh-sweep:")
					? "以前の DevHub が残した ssh の接続を終了できませんでした。"
					: "DevHub の ssh クライアントを使用できません。",
			detail: "リモートのマシンに接続できないことがあります。",
		});
	});

	/** `general.notice_seconds`, to the page that draws the notices. */
	private publishNoticeSettings(): void {
		this.sendToDisplay(CHANNELS.noticeSettings, {
			hideAfterSeconds: this.config.general.notice_seconds,
		} satisfies NoticeSettingsWire);
	}

	/**
	 * The projection, to every page that draws from it — unless it says what
	 * the last one said, its revision aside. A revision moves with changes
	 * the projection does not show, and six pages each decoding and drawing
	 * the same picture again is the whole of what sending it would do. A
	 * page that missed it asks (`getSnapshot`), as every page does when it
	 * starts.
	 */
	private sendSnapshot(snapshot: AppSnapshotWire): void {
		const content = JSON.stringify({ ...snapshot, revision: 0 });
		if (content === this.snapshotSent) return;
		this.snapshotSent = content;
		this.send(CHANNELS.snapshotChanged, snapshot);
	}

	/** What the last snapshot sent said, as JSON with its revision cleared. */
	private snapshotSent: string | undefined;

	private publishSnapshot(): void {
		const snapshot = this.snapshot();
		this.sendSnapshot(snapshot);
		this.projectionChanged(snapshot);
	}

	/**
	 * What has to be true again whenever the projection changes.
	 *
	 * The menu describes the model, so it is rebuilt, and so on below. Each is
	 * idempotent, and each is here rather than at each place a snapshot is
	 * sent, so none can be forgotten at one of them. Each reads the one
	 * snapshot this change is (`snapshot`), made once.
	 */
	private projectionChanged(snapshot: AppSnapshotWire = this.snapshot()): void {
		refreshMenu(snapshot);
		this.arrivedAtWorkspace();
		this.syncOrchestratorSoon();
		this.syncGroupsSoon();
		// Which Workspaces nothing holds any more, and which of the
		// orchestrator's are done, are facts about the projection: read again
		// at every change, never at one close path.
		this.sweepWorkspacesSoon();
		// An Agent nobody has read yet is the window asking to be looked at,
		// and it is a fact about the projection like the menu and the title —
		// so it is answered here, where everything that follows the projection
		// is answered, rather than by a page that can only be seen when there
		// is no view over it. See `windowAttention.ts`.
		this.attention.observe(snapshot);
		// The title bar's Keep awake switch, onto the power save blocker.
		this.keepAwake.observe(snapshot);
		this.agentNotifier.observe(snapshot);
		this.agentFailures.observe(
			snapshot.workspaces.flatMap((workspace) => workspace.agents),
		);
		// The arrangement is a function of the projection like everything else
		// here, so it is said here rather than at each place a selection moves.
		this.publishLayoutState(snapshot);
		// The window's name says which Workspace, and what in it, so it moves
		// whenever the projection does — here rather than at each place that
		// changes a selection, for the same reason the menu is rebuilt here.
		this.refreshWindowTitle();
		// A workspace that has just appeared, closed, or been given an Issue is
		// the only thing here the watcher cares about; it compares before it
		// looks, so this is a nudge and not a poll.
		this.repositoryStatus.observe();
		// A machine that has just gained its first Agent needs a loop, and one
		// that has lost its last needs its loop stopped. `follow` is idempotent
		// and compares before it acts, so this is a nudge like the line above it.
		this.followLoops();
		this.releaseIdleMachines();
		// A draft lives as long as its Agent: one that has just gone takes its
		// draft with it. `prune` compares before it writes.
		this.drafts.prune();
		this.limitResumes.prune();
		this.heldMessages.prune();
		this.injections.prune();
		this.apiBilling?.prune();
		this.accountRecords?.prune();
		this.apiFallback?.follow(this.modelAgentIds());
		// An Agent gone idle, or a box ticked, is when an automatic action may
		// be due.
		this.runAutomaticActions();
	}

	/**
	 * Say what this window is, now.
	 *
	 * Every part of the answer is read at the moment it is asked for: the model
	 * for the Workspace and the Agent's word, the window for what the workbench
	 * on screen calls itself. Nothing is cached, so there is no second copy to
	 * go stale, and calling this more often than necessary costs a string.
	 */
	private refreshWindowTitle(): void {
		// The title is drawn on the window, which is closed with the pages: a
		// GitHub round or an Orchestrator move still under way at the quit
		// publishes after it (`lifecycle.ts`).
		if (pagesClosed()) return;
		const shell = shellWindow();
		if (shell.window.isDestroyed()) return;
		const snapshot = this.coordinator.snapshot();
		const title = shellTitleFor({
			selection: snapshot.selection,
			workspaces: snapshot.workspaces,
			// The Editor does not say its file yet (`shellTitle.ts`).
			editorElement: undefined,
			orchestratorWorkspaceId: snapshot.orchestratorWorkspaceId,
			// The board's own list, in its plan order: the title is the first
			// task at work in it (`shellTitle.ts`), so it moves as the board does.
			orchestratorTasks: this.lastBoard?.inProgress,
			repositories: this.lastRepositoryStatus.workspaces,
		});
		// Asked for on every projection; said only when it moved.
		if (shell.window.getTitle() === title) return;
		shell.window.setTitle(title);
		// The same string, once, to both places that show it. DevHub's own
		// title bar is drawn by the page, and a page that composed the name a
		// second time would be a window whose bar and whose Mission Control
		// entry could disagree — about the very thing a title is for. The
		// window's own page is the one that letters it; one that has just
		// started reads it (`getWindowTitle`).
		toDocument(CHANNELS.windowTitleChanged, title);
	}

	/**
	 * Tell the window what the arrangement is.
	 *
	 * Everything the layout is a function of that is not the window's own size,
	 * read off the model in one breath so no half of it can be newer than the
	 * other. It replaces two channels that carried the same facts *up* from the
	 * page — a measured rectangle, and one word for what was in the content
	 * area — and it is better than both for the same reason: the page was
	 * reporting what it had drawn from the projection, and the projection is
	 * right here.
	 *
	 * A drag preview is the one number the page does own while it lasts: the
	 * pointer is in the page, and the model learns where the person stopped
	 * rather than where they are. See `CHANNELS.previewLayout`.
	 */
	publishLayoutState(snapshot: AppSnapshotWire = this.snapshot()): void {
		const shell = shellWindowIfCreated();
		if (!shell || shell.window.isDestroyed()) return;
		const appearance = this.config.appearance;
		const layout = snapshot.layout;
		// The projection names a workbench by its *surface key*, which is the
		// model's name for it; the window's children are folders, which is the
		// window's. This is where the two are joined, and joining them anywhere
		// else is how "the editor is on screen" and "no editor is on screen"
		// came to be two true answers to one question.
		const editorKey =
			layout.kind === "editor"
				? this.editorKeyForSurfaceKey(layout.editorKey)
				: undefined;
		// Every open Workspace's extension hosts run; its parts and language
		// servers follow whether it is the one on screen. Not before the
		// running extensions are there (`setRunningExtensions`): a host asks
		// main for its servers as it starts, and only once.
		const selectedWorkspace = this.coordinator.model.selectedWorkspaceId();
		const openWorkspaces = this.coordinator.model.workspaces
			.filter((workspace) => workspace.close.kind !== "running")
			.map((workspace) => workspace.id);
		this.workspaceSettingsStore.keepOnly(openWorkspaces);
		for (const workspace of [...this.settingsTrees.keys()])
			if (
				workspace !== null &&
				!(openWorkspaces as readonly string[]).includes(workspace)
			)
				this.settingsTrees.delete(workspace);
		if (this.#running !== undefined)
			this.extensionHosts?.sync(
				openWorkspaces,
				new Set(
					[selectedWorkspace].filter(
						(id): id is NonNullable<typeof id> => id !== undefined,
					),
				),
			);
		// Every Workspace's tree is said to the window; the pages of those
		// shown most recently are in it, the one on screen shown and every
		// other kept, hidden, so coming back to one is showing what is there;
		// every other Workspace's are discarded and made again when it is
		// shown (`livePages.ts`, `followPages`).
		this.wantOrchestratorWorkspace(snapshot);
		const trees = this.coordinator.model.workspaces.map((workspace) => {
			const tree = this.coordinator.model.terminalLayout(workspace.id);
			return {
				editorKey: workspace.key,
				workspaceId: workspace.id,
				...(tree === undefined ? {} : { layout: tree }),
			};
		});
		const shown = trees.find((tree) => tree.editorKey === editorKey);
		this.treeEntries = trees;
		// Each broadcasting tab's terminals, said to the pty host, where the
		// person's typing is written (`ptyHost/host.ts`): every Workspace's,
		// on screen or not, as its tree has them now.
		this.ptyHost?.setBroadcast(
			this.coordinator.model.workspaces.flatMap((workspace) => {
				const tree = this.coordinator.model.terminalLayout(workspace.id);
				if (tree === undefined) return [];
				const stream = machineStreamKey(runtimeIdFor(workspace.location));
				return broadcastReceivers(tree).map((set) =>
					set.map((id) => ({ id, stream })),
				);
			}),
		);
		const surface: SurfaceArrangement =
			snapshot.readiness !== "ready"
				? { kind: "none" }
				: layout.kind === "orchestrator"
					? { kind: "agent" }
					: editorKey === undefined
						? { kind: "none" }
						: { kind: "editor", editorKey };
		const model = this.coordinator.model;
		// The Workspace on screen is the most recently used: its pages, and
		// those of the few shown before it, are in the window
		// (`livePages.ts`).
		const onScreen =
			snapshot.readiness === "ready" && shown !== undefined
				? shown.workspaceId
				: undefined;
		if (onScreen !== undefined)
			this.shownRecency = touched(this.shownRecency, onScreen);
		this.treeOnScreen = new Set(onScreen === undefined ? [] : [onScreen]);
		// Its Editor is on screen when its tree on screen has a window of it.
		this.editorOnScreen = new Set(
			onScreen !== undefined &&
			shown?.layout !== undefined &&
			leaves(shown.layout).some((place) => place.of === "editor")
				? [onScreen]
				: [],
		);
		for (const id of this.editorOnScreen) this.editorEverShown.add(id);
		// A Workspace closed (a done task's worktree among them) holds nothing.
		const open = new Set<string>(model.workspaces.map((one) => one.id));
		this.shownRecency = this.shownRecency.filter((id) => open.has(id));
		for (const id of [...this.editorEverShown]) {
			if (open.has(id)) continue;
			this.editorEverShown.delete(id);
			this.editorLive.delete(id);
			// Closed, its modified buffers asked about: hot exit keeps none.
			this.editors?.workspaceClosed(id);
		}
		this.followPages();
		// Each page host's page says its tab as the model has it.
		for (const id of this.pageHosts) this.browsers?.publish(id);
		this.browsers?.prune(
			new Set(model.workspaces.map((one) => one.id)),
			this.modelAgentIds(),
		);
		// Every Agent is drawn at its pane in its Workspace's tree
		// (`PageApp.tsx`), the leader in the Orchestrator row's locked tab.
		const keyboard: KeyboardHalf = this.keyboardInSidebar
			? "sidebar"
			: surface.kind === "editor"
				? "editor"
				: "agents";
		shell.setLayoutState({
			// The window was built with one of the two chromes and the setting
			// can have moved since; the setting wins, because it is what the
			// page is drawing. Anything the config does not recognise is the
			// chrome the window has, which is the one on screen.
			titleBar: appearance.titleBar === "hidden" ? "hidden" : "shown",
			density:
				appearance.sidebarDensity === "comfortable" ? "comfortable" : "compact",
			sidebar: {
				width: snapshot.sidebar.width,
				collapsed: snapshot.sidebar.collapsed,
			},
			surface,
			keyboard,
		});
		// Whether a browser's page is on screen may have moved with it: what
		// is drawn over the page follows (`BrowserHost.screenChanged`).
		this.browsers?.screenChanged();
		// Which pages Agents operate is the model's (`touches`): the browsers
		// follow it when it moved, every Workspace's.
		const operations = JSON.stringify(
			snapshot.workspaces.map((workspace) =>
				Object.entries(workspace.touches ?? {}).filter(([key]) =>
					key.startsWith(pageTouchKey("browser", "")),
				),
			),
		);
		if (operations !== this.operationsSaid) {
			this.operationsSaid = operations;
			this.browsers?.operationsChanged();
		}
		// A browser operated is a notice while it is so, drawn while it is
		// off screen: said whole, here, where both what is operated and what
		// is on screen have just been settled.
		const labels = this.workspaceLabels();
		this.board.conditions(
			"browser-operated",
			operatedBrowserNotices({
				browsers: (this.browsers?.operatedTabs() ?? []).map((one) => ({
					workspaceId: one.workspaceId,
					label: labels.get(one.workspaceId) ?? one.workspaceId,
					operated: one.tabs,
				})),
				shown: (workspaceId, tab) => shell.browserInView(workspaceId, tab),
				open: (workspaceId, tab) => {
					this.pageInPane(
						parseWorkspaceId(workspaceId),
						"browser",
						String(tab),
						true,
					).catch((failure: unknown) => {
						this.report(
							this.noticeOf(errorWire(failure, "ブラウザのタブの表示")),
						);
					});
				},
				takeOver: (workspaceId) => {
					this.browsers?.takeOver(workspaceId);
				},
			}),
		);
	}

	/** The browsers' operated pages as they were last followed (`publishLayoutState`). */
	private operationsSaid = "";

	/**
	 * The Workspaces' browsers (`main/browser/`), once their host is up:
	 * what `Cmd+Q Cmd+T` and the on/off switch act on.
	 */
	private browsers: BrowserHost | undefined;
	/** The page host's エディタ tab (`editorHost/editorHost.ts`). */
	private editors: EditorHost | undefined;
	/** The Editor pages' extension hosts (`extensionHosts/hosts.ts`). */
	private extensionHosts: ExtensionHosts | undefined;
	/** The `ui` parts' runner (`extensions/uiRunner.ts`). */
	private uiRunner: UiRunner | undefined;
	#running: RunningExtensions | undefined;

	/**
	 * What runs extensions (`main/extensions/running.ts`), made by the
	 * bootstrap with the lock the settings window shares: the broker is told
	 * at once.
	 */
	setRunningExtensions(running: RunningExtensions): void {
		this.#running = running;
		this.extensionsChanged();
		// The open Workspaces' hosts, which wait for them (`publishLayoutState`).
		this.publishLayoutState();
	}

	/** Why an installed extension does not run, as a standing notice (`RunningExtensionsOptions.said`). */
	extensionNotRunning(repository: string, why: string | undefined): void {
		const key = `extension-not-running:${repository}`;
		this.stands(key, why, {
			summary: `拡張機能 ${repository} を実行できません。`,
			detail: "設定の「拡張機能」で状態を確認してください。",
			actions: [
				{
					label: "拡張機能を開く",
					run: () => {
						openSettingsWindow("Extensions");
					},
				},
			],
		});
	}

	private extensionServiceValue: ExtensionService | undefined;

	/** The settings window's and `devhub --tell extensions`' view of the extensions. */
	setExtensionService(service: ExtensionService): void {
		this.extensionServiceValue = service;
		this.extensionsAwaitingValue = service.awaiting();
		refreshMenu();
	}

	private extensionService(): ExtensionService {
		if (this.extensionServiceValue === undefined) {
			throw new Error(
				"拡張はまだ動いていません。少ししてからやり直してください。",
			);
		}
		return this.extensionServiceValue;
	}

	private runningExtensions(): RunningExtensions {
		if (this.#running === undefined) {
			throw new Error(
				"拡張はまだ動いていません。少ししてからやり直してください。",
			);
		}
		return this.#running;
	}
	/**
	 * The Workspaces whose tree was on screen, most recent first: whose
	 * pages are in the window is decided from it (`livePages.ts`).
	 */
	private shownRecency: readonly string[] = [];
	/** The Workspace whose tree is on screen now, if any. */
	private treeOnScreen: ReadonlySet<string> = new Set();
	/** Every Workspace's tree as the model holds it, last said (`followPages`). */
	private treeEntries: readonly TreeEntry[] = [];
	/** The Workspaces whose エディタ is on screen now. */
	private editorOnScreen: ReadonlySet<string> = new Set();
	/** The Workspaces whose エディタ has been shown: told when each closes. */
	private readonly editorEverShown = new Set<string>();
	/** The Workspaces that have an Editor page now. */
	private readonly editorLive = new Set<string>();
	/** The pages being flushed to be discarded (`EditorHost.retire`). */
	private readonly editorRetiring = new Set<string>();
	/** The Workspaces whose page host is in the window: each has its port. */
	private readonly pageHosts = new Set<string>();

	/**
	 * Put in the window the pages `livePages.ts` keeps, and take out the
	 * rest. An Editor page wanted is made (again); one no longer wanted is
	 * flushed and, once it has sent everything, discarded — unless it was
	 * wanted again meanwhile — and its Workspace's tree's pages go with it,
	 * not before (its windows are panes of that tree). A page host is in the
	 * window while its tree is and places a kind drawn on its port, and
	 * while an extension's page of it is (`DISCARD_KEEPS`).
	 */
	private followPages(): void {
		const shell = shellWindowIfCreated();
		if (shell === undefined) return;
		const live = liveWorkspaces(this.shownRecency, this.treeOnScreen);
		const wanted = this.editorPagesWanted(live);
		for (const id of wanted) this.editorLive.add(id);
		for (const id of this.editorLive) {
			if (wanted.has(id) || this.editorRetiring.has(id)) continue;
			const editors = this.editors;
			if (editors === undefined) continue;
			this.editorRetiring.add(id);
			void editors.retire(id).then((flushed) => {
				this.editorRetiring.delete(id);
				if (!flushed) return;
				const still = this.editorPagesWanted(
					liveWorkspaces(this.shownRecency, this.treeOnScreen),
				);
				if (still.has(id) || !this.editorLive.has(id)) return;
				editors.discarding(id);
				this.editorLive.delete(id);
				this.followPages();
			});
		}
		shell.syncEditorViews([...this.editorLive]);
		const inWindow = treesInWindow(live, this.editorLive);
		shell.syncTrees(
			this.treeEntries.map((tree) =>
				inWindow.has(tree.workspaceId)
					? tree
					: { ...tree, discarded: true as const },
			),
		);
		// A tree that places a kind drawn on the Workspace's port (an
		// extension's page, the group chat, a browser tab, an Editor for the
		// page its status bar may open): that port is the Workspace's region
		// instance (`shell/pageHost/pageHostBridge.tsx`).
		const hosts = new Set<string>();
		for (const tree of this.treeEntries) {
			const places =
				tree.layout === undefined
					? []
					: leaves(tree.layout).map((place) => place.of);
			const id = tree.workspaceId;
			if (
				(inWindow.has(id) && places.some((of) => ON_THE_PORT.has(of))) ||
				(this.pageHosts.has(id) && places.some((of) => DISCARD_KEEPS.has(of)))
			)
				hosts.add(id);
		}
		this.pageHosts.clear();
		for (const id of hosts) this.pageHosts.add(id);
		shell.syncPageHosts([...this.pageHosts]);
	}

	/**
	 * The Workspaces whose Editor page is wanted (`editorPagesWanted`): every
	 * one the tree waits on about its windows (`EditorHost.asking`) among them.
	 */
	private editorPagesWanted(live: ReadonlySet<string>): ReadonlySet<string> {
		const asking = new Set<string>();
		for (const id of this.coordinator.model.workspaces.map((one) => one.id))
			if (this.editors?.asking(id) === true) asking.add(id);
		return editorPagesWanted(
			live,
			this.editorLive,
			this.editorOnScreen,
			asking,
		);
	}

	/**
	 * The Orchestrator row with no Workspace open at its folder: one is
	 * opened for it, unselected (`openOrchestratorWorkspace`), and the row
	 * is that Workspace's locked tab once it is there
	 * (`AppModel.keepOrchestratorTab`). Until then the board and Start are
	 * drawn alone.
	 */
	private wantOrchestratorWorkspace(snapshot: AppSnapshotWire): void {
		if (snapshot.readiness !== "ready") return;
		if (snapshot.layout.kind !== "orchestrator") {
			this.orchestratorWorkspaceRefused = undefined;
			return;
		}
		void this.openOrchestratorWorkspace().catch(() => undefined);
	}

	/** The open in flight, so asking twice opens once. */
	private orchestratorWorkspaceOpening: Promise<WorkspaceId> | undefined;
	/** A root that would not open: not tried again until the tab is left. */
	private orchestratorWorkspaceRefused: string | undefined;

	/**
	 * The Orchestrator row's Workspace, opened (unselected) at the
	 * orchestrator's folder when none is open — the folder made if it is the
	 * setting's and missing, as the window's Start makes it. It is the
	 * Workspace the row is anyway (`AppModel.orchestratorWorkspaceId`), so its
	 * terminals are the orchestrator's own and live as long as their PTYs do.
	 */
	private async openOrchestratorWorkspace(): Promise<WorkspaceId> {
		const model = this.coordinator.model;
		const open = model.orchestratorWorkspaceId;
		if (open !== undefined) return open;
		if (this.orchestratorWorkspaceOpening !== undefined)
			return this.orchestratorWorkspaceOpening;
		const root =
			this.orchestratorFolder() ??
			expandOrchestratorRoot(this.config.orchestrator.root);
		if (this.orchestratorWorkspaceRefused === root)
			throw new Error(`the orchestrator's folder ${root} would not open`);
		const opening = (async () => {
			const path = ensureOrchestratorRoot(root, { create: true });
			return this.openFolderUnfocused(
				requestedLocation({ kind: "local", path }),
			);
		})();
		this.orchestratorWorkspaceOpening = opening;
		try {
			return await opening;
		} catch (error: unknown) {
			this.orchestratorWorkspaceRefused = root;
			this.report(
				this.noticeOf(
					errorWire(error, `Orchestrator のフォルダ ${root} を開く処理`),
				),
			);
			throw error;
		} finally {
			this.orchestratorWorkspaceOpening = undefined;
			this.publishLayoutState();
		}
	}

	/**
	 * Every page learns the appearance again: a setting changed, or the
	 * colour theme's terminal colours did.
	 */
	publishAppearance(): void {
		this.publishTerminalTheme();
		// The Editor's font is DevHub's monospace one.
		this.publishEditorLook();
		this.send(CHANNELS.appearanceChanged, this.appearance());
		// The title bar and the sidebar's density are two of the numbers the
		// layout is made of: changing either moves every child in the window.
		this.publishLayoutState();
	}

	/**
	 * Theme: Preview…, from the palette or from Settings: the main window is
	 * brought forward, since that is what is being recoloured.
	 */
	openThemePreview(): void {
		shellWindow().raiseFromAppActivation();
		void this.themePreview.open().catch((error: unknown) => {
			this.noteFailure(
				new NamedFailure(
					withDetail(
						errorWireAt("color_theme_unavailable"),
						failureText(error),
					),
				),
			);
		});
	}

	/**
	 * Tell the programs in DevHub's terminals the theme (`themePublication.ts`):
	 * its name, and the palette DevHub's own terminals are given under it,
	 * for the appearance worn now. Published
	 * whenever the appearance is, which is every change of theme, of
	 * appearance and of settings; an unchanged value goes nowhere.
	 */
	publishTerminalTheme(): void {
		const publication = themePublicationIfInstalled();
		const theme = shellThemeIfInstalled();
		if (!publication || !theme) return;
		publication.publish(
			publishedThemeOf({
				theme: theme.wornTheme(),
				terminal: theme.terminalPalette(),
				temporary: theme.temporaryTheme() !== undefined,
			}),
		);
	}

	/**
	 * Tell the window's document, and the phone's pages, what the Workbench
	 * now looks like.
	 */
	publishTheme(palette: ShellPalette): void {
		// The system's appearance can change as DevHub quits; nothing is
		// drawn once the pages are closed (`lifecycle.ts`).
		if (pagesClosed()) return;
		toDocument(CHANNELS.themeChanged, palette);
		this.browsers?.themeChanged(palette);
		for (const listener of this.webListeners)
			listener(CHANNELS.themeChanged, palette);
	}

	/** The Sidebar's usage-limits readout. See `usageLimits.ts`. */
	private readonly usageLimits = new UsageLimits();

	/** The readout moved: the Sidebar, and the orchestrator's mode. */
	private usageLimitsChanged(limits: UsageLimitsWire): void {
		this.send(CHANNELS.usageLimitsChanged, this.usageLimitsWire(limits));
		// Full switches to saving over `saving_threshold`, and back.
		this.orchestrator?.observeUsage(limits);
	}

	/** The background readers of each CLI's plan limits, once started. */
	private usageReaders: UsageReaders | undefined;

	/**
	 * Start reading each CLI's plan limits in the background, once the window
	 * is up: one process per CLI with a profile, the first profile of its kind
	 * (`usageReaders.ts`). A failure is said once on the root surface. A
	 * settings file that would not parse has no profiles, and is already said.
	 */
	startUsageReaders(): void {
		this.startKeyProbeTimer();
		const config = this.config;
		this.usageReaders = startUsageReaders({
			profiles: config.agentProfiles,
			runtime: localRuntime(),
			searchPath: this.launchEnvironment["PATH"] ?? "",
			clientVersion: electron.app.getVersion(),
			spawn: spawnLineProcess,
			activity: usageActivity,
			agentReadAt: (cli) => this.usageLimits.agentReadAt(cli),
			...usageReadingListener(this.usageLimits, (limits) =>
				this.usageLimitsChanged(limits),
			),
			report: (failure) => {
				this.report(
					this.noticeOf(errorWire(failure, "CLI の使用量上限の読み取り")),
				);
			},
		});
		// Each listed Claude account read on its own (`[claude] accounts`):
		// what decides when an Agent moves to the next. Not drawn in the
		// Sidebar, which keeps reading the first profile as before.
		const accounts = this.claudeAccounts;
		if (accounts?.enabled === true) {
			const readers = config.claude.accounts.flatMap((id) => {
				const profile = config.agentProfiles.find((one) => one.id === id);
				if (profile === undefined) return [];
				return [
					startUsageReaders({
						profiles: [profile],
						runtime: localRuntime(),
						searchPath: this.launchEnvironment["PATH"] ?? "",
						clientVersion: electron.app.getVersion(),
						spawn: spawnLineProcess,
						activity: usageActivity,
						deliver: (_cli, reading) => {
							if (reading.kind === "windows")
								accounts.reading(id, reading.windows);
						},
						note: () => undefined,
						problem: () => undefined,
						report: () => undefined,
						log: (line) => {
							console.log(
								line.replace(
									"usage reader claude",
									`usage reader claude (${id})`,
								),
							);
						},
					}),
				];
			});
			const main = this.usageReaders;
			this.usageReaders = {
				stop: () => {
					main.stop();
					for (const reader of readers) reader.stop();
				},
				wake: () => {
					main.wake();
					for (const reader of readers) reader.wake();
				},
			};
		}
		// Somebody may be looking again: a wait stretched while DevHub was
		// quiet ends (`usageReaders.ts`, "Nobody looking").
		const wake = () => this.usageReaders?.wake();
		electron.app.on("browser-window-focus", wake);
		electron.powerMonitor.on("resume", wake);
		electron.powerMonitor.on("unlock-screen", wake);
	}

	/**
	 * The branch and Issue projection, and the watcher that keeps it true.
	 *
	 * Held here because the last one sent is the answer a page gets when it
	 * asks — a window opened between two rounds must not have to wait a minute
	 * to draw a branch name.
	 */
	private lastRepositoryStatus: RepositoryStatusWire = {
		sequence: 0,
		workspaces: [],
	};

	private readonly repositoryStatus = new RepositoryStatusWatcher({
		pace: this.pollCadence,
		gitCommand: (runtime) => this.gitCommand(runtime),
		environment: () => this.launchEnvironment,
		// Every open Workspace, wherever its folder is. git, the HEAD watcher
		// and the worktree probe all go through the Workspace's own runtime now,
		// so a checkout on another machine is read the same way as one here —
		// the same row, with the same branch, Issue and pull request on it.
		workspaces: () =>
			this.coordinator.model.workspaces.map((workspace) => ({
				id: workspace.id,
				root: workspace.root,
				runtime: runtimeFor(workspace.location),
			})),
		publish: (status) => {
			// The order the rows are in is git's answer to "which repository is
			// this a checkout of", so a round that changes that answer changes the
			// list — and the list is the projection's, not the sidebar's. Sending
			// the snapshot again is how the new order reaches everything that
			// reads it at once; sending it only when the order actually moved
			// keeps a poll that learned nothing from redrawing anything.
			const before = this.orderedWorkspaceIds();
			this.lastRepositoryStatus = status;
			this.send(CHANNELS.repositoryStatusChanged, status);
			// The title names the Workspace's Issue, which is this projection's:
			// a branch switched, and so an Issue changed, renames the window.
			if (shellWindowIfCreated() !== undefined) this.refreshWindowTitle();
			// Why what the rows say may be out of date, said where the
			// application says everything else it has to say. It is a
			// *condition*, not a failed action: nobody asked for the look that
			// did not finish, and the reason it did not — `gh` missing, a
			// network that dropped — is still true after the person's next
			// click. The watcher has always documented exactly this ("it is
			// gone when a later round succeeds, and by no other rule"), and a
			// condition is the shape that rule already has: a round that
			// succeeds publishes no diagnostic, and the source retracting it is
			// the only thing besides the person that takes it away.
			//
			// It used to be raised in the App Shell page, from the projection
			// it had just received. The page that draws notices has no
			// projection now — it does not need one — so the source says it
			// itself, which is where every other condition is already said.
			this.stands(REPOSITORY_STATUS_CONDITION, status.diagnostic, {
				summary: "Issue とプルリクエストの状態を GitHub から取得できません。",
				detail:
					"GitHub CLI（gh）がインストールされ、サインイン済みであることを確認してください。",
			});
			// Review comments arriving and CI failing are news from here.
			this.runAutomaticActions();
			// A pull request moved: the invariant's facts may have.
			this.orchestrator?.observe();
			const after = this.orderedWorkspaceIds();
			if (before.join("\0") !== after.join("\0")) {
				this.sendSnapshot(this.snapshot());
			}
		},
	});

	private publishProfiles(): void {
		this.send(CHANNELS.agentProfilesChanged, this.agentProfiles());
	}

	/** The profiles a notice says are unusable now, by id (`publishUnusableProfiles`). */
	private unusableProfiles = new Set<string>();

	/**
	 * A notice for each profile the settings give a key as plain text, which
	 * DevHub will not start (`plaintextSecretsProblem`) — the orchestrator's
	 * own (`[orchestrator] env`) among them — standing for as long
	 * as the settings say so: the file loads, the other profiles and settings
	 * work, and this one says why it does not.
	 */
	private publishUnusableProfiles(config: Config): void {
		const now = new Set<string>();
		for (const profile of [
			...config.agentProfiles,
			orchestratorLaunchProfile(config.orchestrator, config.agentProfiles),
		]) {
			const problem = plaintextSecretsProblem(
				{ id: profile.id, displayName: profile.display_name },
				{ env: Object.entries(profile.env), args: profile.args },
			);
			if (problem === undefined) continue;
			now.add(profile.id);
			this.report({
				key: `profile-plaintext:${profile.id}`,
				summary: `プロファイル ${profile.display_name} は、API キーが設定に平文で書かれているため起動できません。`,
				detail:
					"キーを DevHub のシークレットストアに移し、プロファイルのシークレットに指定してください。",
				technical: problem,
				actions: [this.openSettingsAction],
			});
		}
		for (const id of this.unusableProfiles) {
			if (!now.has(id)) this.resolve(`profile-plaintext:${id}`);
		}
		this.unusableProfiles = now;
		// The file's profile under the orchestrator's own id, which DevHub
		// runs without (`withoutReservedProfile`).
		const setAside = this.settings.setAside;
		if (setAside === undefined) this.resolve("profile-reserved-id");
		else
			this.report({
				key: "profile-reserved-id",
				summary: `プロファイル ${setAside.profile.display_name} は、DevHub が予約している ID のため使われていません。`,
				detail: "設定で別の ID を付けてください。ほかの設定は有効です。",
				technical: reservedProfileProblem({
					displayName: setAside.profile.display_name,
					purposes: setAside.purposes,
					account: setAside.account,
				}),
				actions: [this.openSettingsAction],
			});
	}

	/**
	 * The actions that exist, in the order they are arranged.
	 *
	 * The trigger travels with each one rather than being worked out from its
	 * id: a person may have three commit buttons and none of them is called
	 * `commit_changes`.
	 */
	private agentActionsWire(): readonly AgentActionWire[] {
		return this.config.agentActions
			.filter((action) => action.enabled)
			.map((action) => ({
				trigger: action.trigger,
				id: action.id,
				displayName: action.display_name,
				button: action.button,
			}));
	}

	private publishActions(): void {
		this.send(CHANNELS.agentActionsChanged, this.agentActionsWire());
	}

	/**
	 * A DevHub page whose renderer died or hung, reloaded (`pageRecovery.ts`):
	 * a DevHub bug, said once per page per run.
	 */
	pageReloaded(page: string, what: string): void {
		if (this.pagesReloaded.has(page)) {
			console.error(`[devhub] page '${page}' again: ${what}`);
			return;
		}
		this.pagesReloaded.add(page);
		// A result, and nothing to do: which page and why are the program's.
		this.report({
			summary: "DevHub の画面が止まったため、読み込み直しました。",
			level: "info",
			technical: `${page}: ${what}`,
		});
	}

	private readonly pagesReloaded = new Set<string>();

	/**
	 * What a `.catch` on work nobody awaits says: the failure of `what`, on
	 * the toast. Never dropped, never only on the log.
	 */
	private sayFailure(what: string): (error: unknown) => void {
		return (error) => {
			this.report(this.noticeOf(errorWire(error, what)));
		};
	}

	/** A machine as a sentence names it: this Mac, or the host (`Runtime.where`). */
	private machineCalled(machine: { readonly where: string }): string {
		return machine.where === ""
			? "この Mac"
			: machine.where.replace(/^ on /u, "");
	}

	/** An Agent as the person knows it: its name, or its id once it has gone. */
	private agentCalled(agentId: string): string {
		return (
			this.coordinator.model.agent(parseAgentId(agentId))?.displayName ??
			agentId
		);
	}

	/** Where the selection was last, for `arrivedAtWorkspace`. */
	private selectedContextSeen: string | undefined;

	/**
	 * The Workspace the selection is on: the one chosen, or the one the
	 * chosen Agent is in.
	 */
	private selectedWorkspace() {
		const { model } = this.coordinator;
		const context = model.selection.context;
		switch (context.kind) {
			case "workspace":
				return model.workspace(context.workspaceId);
			case "agent":
				return model.workspaceForAgent(context.agentId);
			case "orchestrator": {
				const own = model.orchestratorWorkspaceId;
				return own === undefined ? undefined : model.workspace(own);
			}
		}
	}

	/**
	 * The selection moved onto a Workspace or one of its Agents — by a
	 * click, a chord, the command line or an open — so whatever stands on
	 * its machine is the person's to see (`personWentTo`). On a move, not on
	 * every projection.
	 */
	private arrivedAtWorkspace(): void {
		const context = this.coordinator.model.selection.context;
		const key =
			context.kind === "workspace"
				? `workspace:${context.workspaceId}`
				: context.kind === "agent"
					? `agent:${context.agentId}`
					: undefined;
		if (key === this.selectedContextSeen) return;
		this.selectedContextSeen = key;
		const workspace = this.selectedWorkspace();
		if (workspace !== undefined) this.personWentTo(workspace.location);
	}

	/**
	 * The person opened or chose a Workspace on this machine: a Tailscale
	 * sign-in standing there is back on screen, though it was put away.
	 */
	private personWentTo(location: {
		readonly kind: string;
		readonly host?: string;
	}): void {
		if (location.kind !== "ssh" || location.host === undefined) return;
		this.tailscaleSignIns.again(`ssh:${location.host}`);
	}

	/**
	 * A request the person made from the picker, whose failure's 再試行 asks
	 * it again — the same open, same place, same agent. Offered on the notice
	 * main drew the failure as (`saidAs`); one main did not draw is the
	 * page's to say, and is said without. A failure the retry meets is drawn
	 * like the first, with its own 再試行; one nothing drew is said here, so a
	 * retry never fails in silence.
	 */
	private async askedAgain<T>(request: () => Promise<T>): Promise<T> {
		try {
			return await request();
		} catch (error: unknown) {
			const said =
				typeof error === "object" && error !== null
					? this.saidAs.get(error)
					: undefined;
			if (said !== undefined)
				this.board.offer(
					said,
					retryAction(() =>
						this.askedAgain(request).catch((again: unknown) => {
							const failure = namedFailure(again, "開く操作の再試行");
							if (failure.wire.reported !== true)
								this.report(this.noticeOf(failure.wire));
						}),
					),
				);
			throw error;
		}
	}

	/**
	 * The notice each refusal main drew was drawn as, by the rejection the
	 * request waiting on it is answered with: where `askedAgain` hangs its
	 * 再試行.
	 */
	private readonly saidAs = new WeakMap<object, number>();

	/**
	 * The main process's root boundary: a failure nothing caught.
	 *
	 * Reported like any other failure, because to the person there is no
	 * difference — something DevHub was doing did not happen. What makes it
	 * worth a door of its own is that until there was one, main's unhandled
	 * rejections went to a stderr warning and nowhere else. See
	 * `mainFailureRoot.ts`.
	 */
	raiseUnhandled(reason: unknown): void {
		this.report(
			this.noticeOf(errorWire(reason, "DevHub のバックグラウンド処理")),
		);
	}

	/**
	 * Refuse an operation, and say why *where its subject is*.
	 *
	 * `operation_failed` is the coordinator's whole vocabulary for "this did
	 * not happen": it consumes the token so nothing is left pending, and it
	 * carries no reason, because the reason is not the model's to know. Sent on
	 * its own it produces a row that quietly never appears — which is how
	 * "I picked Codex and nothing happened" became unanswerable.
	 *
	 * So the two go together, always, through this one call: the reason to a
	 * surface, the token back to the coordinator. A caller that accepts
	 * `operation_failed` directly is a caller that has decided the person does
	 * not need to know, and none of them has.
	 *
	 * **Which surface is the subject's, and the subject is known here.** A
	 * failure about one Agent — its session is gone, the runtime cannot be
	 * reached for it — belongs in that Agent's own pane, where the thing it is
	 * about is on screen; a failure about one workspace belongs in that
	 * workspace's surface. Only a failure with no subject to stand on — the
	 * tmux server unreachable for everything, the control socket, the settings
	 * file — is the application speaking, and only those are app-wide alerts.
	 *
	 * This used to publish `agent_runtime_unavailable` for every refusal there
	 * is, so a missing profile, a closed workspace and a tmux that would not
	 * answer all produced one banner across the whole window, all three
	 * blaming a runtime, none of them naming what they were about.
	 */
	private failOperation(
		token: OperationToken,
		failure: OperationRefusal,
	): void {
		const said = this.reportFailure(failure);
		this.accept(
			{
				type: "operation_failed",
				token,
				failure: refusalWire(failure),
			},
			said,
		);
	}

	/**
	 * Deliver a failure to its subject's surface. The one router; exhaustive.
	 *
	 * The renderer decides nothing. A page that had to work out whether a
	 * failure was about an Agent would be a second copy of a rule main already
	 * knows the answer to, and the two would disagree the first time a new
	 * raising site forgot one of them.
	 */
	/** The notice it was drawn as, when it was drawn as one. */
	private reportFailure(failure: RefusedOperation): number | undefined {
		switch (failure.subject) {
			case "agent":
				// Into the Agent's own state, so the pane draws it and the row
				// notes it — and so the next reconcile that reads the Agent
				// retires it, with nothing to dismiss.
				this.coordinator.model.markAgentFailed(failure.id, {
					code: failure.code,
					...(failure.detail === undefined ? {} : { detail: failure.detail }),
				});
				this.publishSnapshot();
				return undefined;
			case "workspace":
				this.coordinator.model.markWorkspaceUnavailable(
					failure.id,
					failure.code,
				);
				this.publishSnapshot();
				return undefined;
			case "machine":
				// A host waiting on a Tailscale sign-in, or whose sign-in did
				// not finish, has its own notice, which says why and what to do.
				if (this.tailscaleSignIns.stands(failure.id)) return undefined;
				// Not a toast per round. The condition goes up once for the
				// episode and comes down when the machine has been answering
				// again for long enough to believe — one place, one rule.
				this.machineConditions.failed(
					failure.id,
					// The machine is named, because that is the whole of what the
					// person can act on: "the agent runtime is unavailable" sent
					// them to look at a tmux, and the tmux was fine — the host was
					// not answering. The detail is DevHub's own words about its own
					// configuration and never the provider's (see `PortFailure`).
					failure.detail === undefined
						? `${failure.id} から応答がありません。`
						: `${failure.id} から応答がありません。${failure.detail}`,
				);
				return undefined;
			case "app":
				return this.report(this.noticeOf(refusalWire(failure)));
		}
	}

	//#endregion

	//#region the coordinator

	private freshOperationId(): ReturnType<typeof parseOperationId> {
		return parseOperationId(randomUUID());
	}

	/** Dispatch an intent DevHub itself raised, not one the page sent. */
	private dispatchOwn(intent: UserIntent): IntentOutcome | undefined {
		try {
			const outcome = this.coordinator.dispatchUser({
				intentId: parseIntentId(randomUUID()),
				operationId: this.freshOperationId(),
				intent,
			});
			this.drain();
			return outcome;
		} catch (error) {
			this.drain();
			// Which intent is the program's word: on the log.
			console.error(`[devhub] own intent ${intent.type} failed`);
			this.report(this.noticeOf(errorWire(error, "DevHub の内部処理")));
			return undefined;
		}
	}

	/**
	 * Feed a provider event back. `said` is the notice its failure was already
	 * drawn as (`failOperation`), which the request's rejection carries to
	 * `askedAgain`.
	 */
	private accept(event: ProviderEvent, said?: number): void {
		const id = event.token.operationId;
		try {
			const outcome = this.coordinator.acceptProviderEvent({
				eventId: parseOperationId(randomUUID()) as never,
				event,
			});
			this.settle(id, outcome);
		} catch (error) {
			// Where the refusal is drawn, and what the request waiting on it is
			// refused with, is `completionRefusal`'s decision for every
			// completion alike.
			const refusal = completionRefusal(event, error);
			if (refusal.kind === "crash") {
				crash(error);
				this.reject(id, error);
			} else {
				const drawn =
					refusal.publish === undefined
						? said
						: this.report(this.noticeOf(refusal.publish));
				if (
					drawn !== undefined &&
					typeof refusal.rejection === "object" &&
					refusal.rejection !== null
				)
					this.saidAs.set(refusal.rejection, drawn);
				this.reject(id, refusal.rejection);
			}
		}
		this.drain();
	}

	/**
	 * Wait for a deferred operation to reach an answer.
	 *
	 * A request from the page is one act — "close this workspace" — but the model
	 * answers it with a chain: inspect, then maybe a confirmation, then cleanup,
	 * then a save. Every link keeps the same operation identity, so the page's
	 * call resolves to whatever that identity finally produced. Without this the
	 * page would be told "deferred" and never hear the confirmation it has to
	 * show, which is exactly a failure that never reaches anyone.
	 */
	private awaitOutcome(outcome: IntentOutcome): Promise<IntentOutcome> {
		if (outcome.kind !== "deferred") {
			return Promise.resolve(outcome);
		}
		const existing = this.pendingRequests.get(outcome.operationId);
		if (existing) {
			return existing.promise;
		}
		let settle: (value: IntentOutcome) => void = () => undefined;
		let fail: (error: unknown) => void = () => undefined;
		const promise = new Promise<IntentOutcome>((resolve, reject) => {
			settle = resolve;
			fail = reject;
		});
		// An operation nothing ever completes would leave the page waiting on a
		// promise forever. A bounded wait turns that into a visible failure —
		// but not while an Agent's launch waits on the person's trust answer
		// (`operationDeadline.ts`): that ends when they answer.
		const id = outcome.operationId;
		const deadline = operationDeadline(
			OPERATION_TIMEOUT_MS,
			() => this.waitingOnTrust(id),
			() => {
				this.reject(id, new NamedFailure(errorWireAt("operation_timed_out")));
			},
		);
		this.pendingRequests.set(id, {
			promise,
			settle,
			fail,
			deadline,
		});
		return promise;
	}

	/**
	 * Whether operation `id` is an Agent's launch held by the trust question
	 * (`trustBroker.ts`): a question stands, and launches are what it holds.
	 * Which launch a question holds is not tracked — two Agents in one folder
	 * share one in-flight check — so every launch under way counts.
	 */
	private waitingOnTrust(id: OperationId): boolean {
		return (
			this.trustBroker.current() !== undefined &&
			this.coordinator.isLaunching(id)
		);
	}

	private settle(id: OperationId, outcome: IntentOutcome): void {
		const pending = this.pendingRequests.get(id);
		if (!pending) return;
		if (outcome.kind === "deferred") {
			if (outcome.operationId === id) {
				// Still the same operation, one link further along.
				return;
			}
			this.pendingRequests.delete(id);
			this.pendingRequests.set(outcome.operationId, pending);
			return;
		}
		this.pendingRequests.delete(id);
		pending.deadline.cancel();
		pending.settle(outcome);
	}

	private reject(id: OperationId, error: unknown): void {
		const pending = this.pendingRequests.get(id);
		if (!pending) return;
		this.pendingRequests.delete(id);
		pending.deadline.cancel();
		pending.fail(error);
	}

	/**
	 * Move everything the coordinator has emitted since the last drain: push the
	 * newest snapshot, surface errors, and start the effects.
	 *
	 * Re-entrancy is the reason for the guard: performing an effect feeds a
	 * completion back in, which emits more events. The outer drain owns the
	 * cursor and the inner call just returns.
	 */
	/**
	 * `drain` once the pages are closed: the events are taken, so the cursor
	 * stays where the coordinator is, and said — an effect not carried out, a
	 * failure not drawn — instead of performed or published.
	 */
	private drainAfterPagesClosed(): void {
		const subscription = this.coordinator.eventsFrom(this.cursor);
		this.cursor = subscription.cursor;
		for (const { event } of subscription.events) {
			if (event.kind === "effect" && event.effect.kind === "persist_state")
				// The state was written as the effects left it before the pages
				// closed ("write the state"): a change after that is one the quit
				// does not keep. Said as the loss it may be, not as routine.
				console.warn(
					"[devhub] quit: the model moved after DevHub closed its pages; that change is not written to state.json",
				);
			else if (event.kind === "effect" && event.effect.kind !== "noop")
				console.log(
					`[devhub] quit: ${event.effect.kind} after DevHub closed its pages: not carried out`,
				);
			else if (event.kind === "error")
				this.report(this.noticeOf(event.error.wire));
		}
	}

	private drain(): void {
		if (this.draining) return;
		// With the pages closed (`lifecycle.ts`) the model's moves are neither
		// drawn nor carried out: the runtimes the effects would run on are being
		// let go of, and there is no page to draw on. What moved is said.
		if (pagesClosed()) {
			this.drainAfterPagesClosed();
			return;
		}
		this.draining = true;
		try {
			// One dispatch settles in a handful of rounds. A chain that does not
			// is a cycle, and a cycle here spins the main thread — the app stops
			// answering anything, including its own window. Failing loudly at a
			// bound turns that into a stack trace at the moment it starts.
			for (let round = 0; ; round += 1) {
				if (round > MAX_DRAIN_ROUNDS) {
					throw new Error(
						"the coordinator did not settle: an effect chain is cycling",
					);
				}
				const subscription = this.coordinator.eventsFrom(this.cursor);
				if (subscription.events.length === 0) break;
				this.cursor = subscription.cursor;
				let moved = false;
				const effects: Effect[] = [];
				for (const { event } of subscription.events) {
					switch (event.kind) {
						case "snapshot":
							moved = true;
							break;
						case "error":
							this.report(this.noticeOf(event.error.wire));
							break;
						case "effect":
							effects.push(event.effect);
							break;
						case "operation_completed":
							// A chain that ends without a provider event of its own —
							// a reconcile superseded by a newer one — still ends. The
							// request that started it is answered here rather than left
							// to time out. A chain that carries on under the same
							// identity is not over, and is left alone.
							if (!this.coordinator.hasPending(event.token.operationId)) {
								this.settle(event.token.operationId, {
									kind: "noop",
									snapshot: this.coordinator.snapshot(),
								});
							}
							break;
						case "noop":
							break;
					}
				}
				// The projection as the round left it, made once: `snapshot()`,
				// not an event's own, since it adds what main alone knows of an
				// Agent (API billing, its Claude account).
				const latest = moved ? this.snapshot() : undefined;
				if (latest) {
					noteMainActivity("snapshot publish");
					this.sendSnapshot(latest);
					this.projectionChanged(latest);
					this.tellMemory.observe(
						latest.workspaces.flatMap((workspace) => workspace.agents),
						Date.now(),
					);
				}
				for (const effect of effects) {
					// Effects are performed with nobody waiting on them, so the
					// same rule applies: a failure goes to the error surface, never
					// to `unhandledRejection`. The shutdown waits a moment for
					// those under way (`effectsEnded`). Effects run in loops, so
					// a kind that fails is one notice while it fails, under its
					// own key, and the next of its kind that succeeds ends it.
					const key = `effect:${effect.kind}`;
					const performed = this.perform(effect).then(
						() => {
							this.resolve(key);
						},
						(error: unknown) => {
							// An effect that failed because the world did is news,
							// and goes to the error surface. An effect that failed
							// because DevHub's own assumption broke is not, and no
							// amount of drawing it would help. See `invariant.ts`.
							if (isInvariantViolation(error)) {
								crash(error);
								return;
							}
							// Which effect is the program's word: on the log.
							console.error(`[devhub] effect ${effect.kind} failed`);
							this.report(
								this.noticeOf(errorWire(error, "DevHub の内部処理"), {
									key,
								}),
							);
						},
					);

					this.effectsInFlight.set(performed, effect.kind);
					void performed.finally(() => {
						this.effectsInFlight.delete(performed);
					});
				}
			}
		} finally {
			this.draining = false;
		}
	}

	//#endregion

	//#region effects

	private async perform(effect: Effect): Promise<void> {
		switch (effect.kind) {
			case "noop":
				return;
			case "detach":
				console.log(`[devhub] quit: detach (${effect.reason})`);
				electron.app.quit();
				return;
			case "persist_state":
				await this.persist(effect.token);
				return;
			case "resolve_workspace_path":
				await this.resolvePath(effect.token, effect.location);
				return;
			case "generate_workspace_id":
				this.accept({
					type: "workspace_id_generated",
					token: effect.token,
					workspaceId: parseWorkspaceId(randomUUID()),
				});
				return;
			case "generate_agent_id":
				this.accept({
					type: "agent_id_generated",
					token: effect.token,
					workspaceId: effect.workspaceId,
					agentId: parseAgentId(randomUUID()),
				});
				return;
			case "generate_confirmation_id":
				this.accept({
					type: "confirmation_id_generated",
					token: effect.token,
					confirmationId: parseConfirmationId(randomUUID()),
				});
				return;
			case "resolve_agent_profile":
				await this.resolveProfile(
					effect.token,
					effect.workspaceId,
					effect.profileId,
					effect.extraArgs,
					effect.resume,
					effect.model,
				);
				return;
			case "inspect_workspace":
				await this.inspect(effect.token, effect.workspaceId);
				return;
			case "launch_agent":
				noteMainActivity("agent launch");
				await this.launchAgent(
					effect.token,
					effect.workspaceId,
					effect.agentId,
					effect.profile,
					effect.agentPresentation,
					effect.name,
				);
				return;
			case "stop_agent":
			case "terminate_agent":
				await this.stopAgent(
					effect.token,
					effect.agentId,
					effect.kind,
					effect.kind === "stop_agent" && effect.replaced !== true,
				);
				return;
			case "restart_agent":
				// The profile chosen now is the account it runs on: an account
				// it was moved to under the old profile is not carried over.
				if (effect.switchesProfile === true)
					this.claudeAccounts?.forget(effect.agentId);
				await this.restartAgent(effect.token, effect.agentId);
				return;
			case "reconcile_agent":
			case "reconcile_agents":
				await this.reconcile(
					effect.token,
					effect.kind === "reconcile_agent" ? effect.agentId : undefined,
					effect.kind === "reconcile_agents" ? effect.machine : undefined,
				);
				return;
			case "close_workspace":
				await this.closeWorkspaceResources(
					effect.token,
					effect.workspaceId,
					effect.worktree,
				);
				return;
		}
	}

	/**
	 * What to tell the person about a save that did not happen.
	 *
	 * The store's own failures already name the file and the reason; anything
	 * else is a trouble in the projection, and saying which file it was going to
	 * and what threw is still more than the reader had before.
	 */
	private persistenceReason(error: unknown): string {
		if (error instanceof StateError) {
			return error.describe(this.stateStore.path);
		}
		return `${this.stateStore.path}: ${failureText(error)}`;
	}

	/**
	 * The model's saves, one running and one waiting at most: a burst of
	 * revisions (a busy Agent round) is one save after the one in progress,
	 * not one save each. See `saveCoalescer.ts`.
	 */
	private readonly persistSaves = new SaveCoalescer(() => this.persistNow());

	private async persistNow(): Promise<void> {
		noteMainActivity("state save");
		// The Agents DevHub started with were seen before anybody could
		// start one on a named session: they are not given a name back.
		this.sweptAgents ??= new Map(
			this.state.workspaces.flatMap((workspace) =>
				workspace.agents.map(
					(agent) => [parseAgentId(agent.agent_id), undefined] as const,
				),
			),
		);
		if (!this.sessionMetaSeeded) {
			this.sessionMetaSeeded = true;
			this.sessionMeta.seed(
				this.state.workspaces.flatMap((workspace) =>
					workspace.agents.map((agent) => agent.agent_id),
				),
			);
		}
		const next = applySnapshot(this.state, this.coordinator.snapshot());
		// A held Agent's record goes with its Workspace: said, once.
		const dropped = droppedHeldAgents(this.state, next);
		this.state = next;
		if (dropped.length > 0) {
			const text = droppedHeldNotice(dropped);
			console.warn(`[devhub] ${text}`);
			this.report(
				this.noticeOf(withDetail(errorWireAt("state_migrated"), text)),
			);
			for (const agentId of dropped) this.resolve(heldSource(agentId));
		}
		this.sweepSessionNames();
		this.sessionMeta.sweep();
		// From this save on, a closed task record is judged (`holderOf`):
		// whether an open agent goes on with its session is read now.
		this.sessionsSwept = true;
		// Who works on what, under which session: kept past the agent. A GUI
		// agent an open task's record takes is the orchestrator's.
		if (this.taskStore !== undefined) this.adoptTaskAgents(this.taskStore);
		this.refreshResumeObstacles();
		this.observeWork(this.liveWorkAgents());
		await this.saveState();
	}

	private async persist(token: OperationToken): Promise<void> {
		try {
			await this.persistSaves.request();
		} catch (error) {
			// A save that did not happen is reported as degraded, so the model can
			// roll back a close that depended on it rather than believing it landed
			// — and the reason it did not happen goes with it, because a save that
			// says only "changes could not be saved" tells the reader neither
			// which file nor what went wrong with it.
			//
			// It is *not* also published here. Reporting it twice put two
			// different sentences for one failure on the page — this one, and the
			// coordinator's — and the page then had to pick, which it did by
			// showing whichever arrived last.
			this.accept({
				type: "state_persistence_failed",
				token,
				reason: this.persistenceReason(error),
			});
			return;
		}
		this.accept({ type: "state_persisted", token });
	}

	private async resolvePath(
		token: OperationToken,
		requested: RequestedWorkspaceLocation,
	): Promise<void> {
		const path = requested.path;
		// The machine the folder is on, which is the only machine that can say
		// anything true about it. An ssh place used to skip resolution
		// altogether and become a Workspace with the path as typed; on a host
		// whose `$HOME` is a symlink that root is not the folder's canonical
		// name, and the PTY server's rule — a root that canonicalises
		// elsewhere is a different directory (`checkPtyRoot`) — refused every
		// PTY DevHub tried to start over there.
		// By machine and not by place, and inside the `try`. `runtimeFor` wants a
		// `WorkspaceLocation`, and the whole point of this step is that there is
		// not one yet: the path is still whatever somebody typed, `~` and all,
		// and building a location out of it threw `INVALID_PATH` where nothing
		// was catching — an open that ended in silence.
		try {
			const runtime = runtimeForRequested(requested);
			// `~` is the *far* machine's home for a far place. Expanding it here
			// would name a folder on this Mac and then ask a host about it.
			const expanded =
				path === "~"
					? await runtime.home()
					: path.startsWith("~/")
						? posix.join(await runtime.home(), path.slice(2))
						: path;
			const canonical = await runtime.realpath(expanded);
			if ((await runtime.stat(canonical)) !== "directory") {
				throw new Error(`not a directory: ${canonical}`);
			}
			this.accept({
				type: "workspace_path_resolved",
				token,
				// The machine is what `requested` already said; only the path has
				// changed, from what somebody typed into what it resolved to. A
				// container keeps its host folder untouched that way, and takes the
				// canonical path as the one inside.
				location: workspaceLocation(requestedAtPath(requested, canonical)),
				selectedPath: displayPath(canonical),
			});
		} catch (error) {
			// The `try` raises its own "not a directory: ..." — picking a file
			// where a folder was expected — and that sentence is the whole
			// answer. Discarding it left the generic "nothing happened" that
			// `failOperation` exists to stop.
			this.failOperation(token, {
				subject: "app",
				code: "workspace_unavailable",
				detail: `${whereRequested(requested)}${path} をワークスペースとして開けませんでした: ${failureText(error)}`,
			});
		}
	}

	/**
	 * Carry out the answer to the three-way worktree question.
	 *
	 * The sheet asked which of three things should happen to the folder, and
	 * this is where two of them are said — the third is Cancel, which is the
	 * sheet dismissing itself and never gets here. The page reports *which
	 * answer*, not what to do about it: `--force` is what makes removing a
	 * worktree with uncommitted work possible at all, and that it is allowed is
	 * exactly what the person was asked, so it is named here, from the answer,
	 * and is not a flag the renderer passes.
	 *
	 * Neither answer removes anything *now*. The folder question is the first
	 * of a close's questions, and a close does nothing destructive until every
	 * question it has is answered — so the answer travels with the close and
	 * the removal happens as its `worktree` step, after the workbench has been
	 * asked about unsaved work and agreed to go.
	 */
	private async answerWorktreeClose(
		workspaceId: string,
		answer: "close" | "delete",
	): Promise<AppOutcomeWire> {
		const settled = await this.dispatchAwaiting({
			type: "request_close_workspace",
			workspaceId: parseWorkspaceId(workspaceId),
			worktree: answer === "delete" ? "remove-anyway" : "keep",
			byPerson: true,
		});
		return this.raiseCloseConfirmation(this.outcomeOf(settled));
	}

	/**
	 * Say one of the configured actions to an Agent that is already running.
	 *
	 * The same machinery as the Issue flow's first message and deliberately so:
	 * the wording is the person's, the variables are filled in here, the skill
	 * notation is translated for whichever agent is being spoken to, and the
	 * text is queued for the idle detector rather than typed at a terminal that
	 * may be mid-output. What differs is only what fired it.
	 *
	 * Every way this can fail is a refusal with words, because the alternative
	 * is a button that does nothing and says nothing. An agent that has gone, an
	 * id the config does not mention — a person editing `agent_actions` by hand
	 * can produce that — and a workspace whose branch cannot be read all say so
	 * where the button was pressed.
	 */
	private async runAgentAction(
		agentId: string,
		actionId: string,
	): Promise<AppOutcomeWire> {
		const agent = this.coordinator.model.workspaces
			.flatMap((workspace) => workspace.agents)
			.find((candidate) => candidate.id === agentId);
		if (!agent) throw workspaceFailure("そのエージェントは動いていません。");
		const action = this.config.agentActions.find(
			(candidate) => candidate.id === actionId && candidate.enabled,
		);
		if (!action) {
			throw workspaceFailure(
				`設定に \`${actionId}\` という Agent Action はありません。`,
			);
		}
		// Sent by hand, it answers whatever its trigger stands for now, so an
		// automatic action does not send it a second time.
		this.automaticActions.answered(agent.id, action.trigger);
		// The values come from the same projection the Smart Buttons were drawn
		// from — so the message names the branch and the pull request the person
		// was looking at when they pressed it.
		this.sayToAgent(
			agent.id,
			agent.profile.kind,
			action,
			smartButtonValues(
				this.lastRepositoryStatus.workspaces.find(
					(entry) => entry.workspaceId === agent.workspaceId,
				),
			),
		);
		// Queueing changed the Agent's `injection`, which is what the buttons read
		// to say a message is waiting — so the page is handed the snapshot that
		// says so, rather than finding out on the next poll.
		return this.outcomeOf({
			kind: "updated",
			snapshot: this.coordinator.model.snapshot(),
		});
	}

	/**
	 * Send whatever automatic actions are due (`model/automaticActions.ts`).
	 *
	 * Read on the two clocks its conditions move on — the projection (an
	 * Agent's status, a box ticked) and the repository status (a pull
	 * request's comments and CI) — and sent the way a Smart Button sends, so
	 * an automatic action is exactly the button pressed at the moment it
	 * appeared. One that cannot be sent says why, app-wide: nobody pressed
	 * anything for it to be refused under.
	 */
	private runAutomaticActions(): void {
		const actions = this.config.agentActions
			.filter((action) => action.enabled)
			.map((action) => ({ id: action.id, trigger: action.trigger }));
		const firings = this.automaticActions.observe(
			this.coordinator.model.workspaces.flatMap((workspace) =>
				workspace.agents.map((agent) => ({
					agentId: agent.id,
					status: agent.status,
					queued: agent.injection.queued,
					automaticActions: agent.automaticActions,
					repository: this.lastRepositoryStatus.workspaces.find(
						(entry) => entry.workspaceId === agent.workspaceId,
					),
				})),
			),
			actions,
		);
		for (const firing of firings) {
			console.log(
				`[devhub] automatic action ${firing.actionId} for ${firing.agentId} (${firing.trigger})`,
			);
			void this.runAgentAction(firing.agentId, firing.actionId).then(
				() => {
					this.publishSnapshot();
				},
				(error: unknown) => {
					this.report(
						this.noticeOf(
							errorWire(
								error,
								`${this.agentCalled(firing.agentId)} の自動アクション`,
							),
						),
					);
				},
			);
		}
	}

	/**
	 * Compose one action for one Agent and put it where it will be sent.
	 *
	 * Every template DevHub says goes through here — the Issue flow's first
	 * message and the Smart Buttons alike — because they are one act
	 * with one difference: what fired it. Rendering, the review decision, and
	 * the sheet are therefore written once. A second caller that queued its own
	 * text directly would be a second answer to "does this get looked at first",
	 * and one of the two answers would eventually be the wrong one.
	 *
	 * `confirm_before_send` is the action's, not the caller's. A short, standing
	 * instruction like "commit what is here" is right every time and can be
	 * turned off; anything a person wants to glance at first stays on, which is
	 * the default because a sheet nobody wanted costs a keystroke and a sentence
	 * nobody read costs a turn of somebody's agent. The one caller that says
	 * otherwise is `devhub --tell`: a command line is the decision, and a sheet
	 * drawn over the person's window for it would be a question nobody there
	 * asked (`review: false`).
	 */
	private sayToAgent(
		agentId: ReturnType<typeof parseAgentId>,
		kind: AgentProfileKind,
		action: ConfiguredAgentAction,
		values: Readonly<Record<string, string>>,
		review: boolean = action.confirm_before_send,
	): void {
		const text = renderAgentAction(action, values, kind);
		const injectionId = agents()?.queueInjection(
			agentId,
			text,
			"injection",
			review,
		);
		if (injectionId === undefined || !review) return;
		// The sheet goes up *now*, over an Agent that is still starting behind
		// it. That simultaneity is the point: the person reads and edits while
		// the program boots, and whichever of the two finishes last is what the
		// send waits on.
		shellWindow().modals.openModal({
			kind: "injection-review",
			agentId,
			injectionId,
			actionName: action.display_name,
			text,
		});
	}

	/**
	 * Tell the Agent that was just started what it is for.
	 *
	 * The wording is a setting — `agent_actions`, see `model/agentActions.ts` —
	 * so this fills in the Issue and translates the skill notation for whichever
	 * agent it is being said to, and leaves the text where the idle detector
	 * will find it. It is queued rather than sent because the Agent's program is
	 * still starting: keys typed into a terminal that has not drawn its prompt
	 * land in nothing.
	 *
	 * A message that cannot be composed is not an error worth stopping for. The
	 * workspace is open and the Agent is running, which is the whole of what the
	 * flow was for; the person types the URL themselves and nothing is lost.
	 *
	 * Queued, not sent: the Agent's program has not drawn its prompt yet, and
	 * keys typed into a terminal that is still starting land in nothing. When it
	 * goes is `agent/injection.ts`'s decision — it waits for a settled idle
	 * screen — and this side only ever says what.
	 */
	private queueIssuePrompt(
		before: ReadonlySet<string>,
		item: GitHubItem,
		actionId: string | undefined,
		how: IssuePromptHow = {},
	): void {
		const started = this.coordinator.model.workspaces
			.flatMap((workspace) => workspace.agents)
			.find((agent) => !before.has(agent.id));
		if (!started) return;
		// The action the person chose in the flow, and nothing else. No action
		// means they have none configured, which is a decision — the agent starts
		// and DevHub says nothing — rather than a gap to fill with a default.
		if (actionId === undefined) return;
		const action = this.config.agentActions.find(
			(candidate) => candidate.id === actionId && candidate.enabled,
		);
		if (action === undefined) return;
		// One pair of names for either kind. A person's actions are their own
		// wording, written before pull requests were accepted at all, and a
		// second pair meaning the same thing would make every template that
		// wanted to work for both say everything twice. `{{ISSUE_URL}}` is
		// the URL of the thing that was assigned, whichever it was.
		const values = {
			ISSUE_URL: gitHubItemUrl(item),
			ISSUE_NO: String(item.number),
		};
		this.sayToAgent(
			started.id,
			started.profile.kind,
			action,
			values,
			issuePromptReview(action, how),
		);
	}

	/**
	 * The profile an Agent is launched with: `resolveAgentProfile` on the
	 * Workspace's machine, which is where its Agent will run.
	 *
	 * The command is looked up before the launch, and the Agent is started from
	 * the absolute path that lookup returns. Passing the bare name to tmux
	 * instead would hand the search to a *different* PATH than the one DevHub
	 * resolved its own runtimes in — which is how a profile whose program is
	 * plainly on the person's PATH failed to start while tmux, found by the
	 * same kind of name, worked. And a name that resolves to nothing is said
	 * out loud rather than becoming a session that dies on `exec` a moment
	 * later, with nothing left to read.
	 *
	 * Every refusal here is this launch's, carried by the completion as a
	 * result like a launch's own: the Workspace is not marked, so a profile
	 * whose program is missing does not take the Workspace's other launches
	 * down with it, and the request reads it as the profile's failure.
	 */
	private async resolveProfile(
		token: OperationToken,
		workspaceId: WorkspaceId,
		profileId: string,
		extraArgs: readonly string[],
		resume: string | undefined,
		model?: StartModel,
	): Promise<void> {
		this.accept({
			type: "profile_resolution_completed",
			token,
			workspaceId,
			result: await this.profileResolution(
				workspaceId,
				profileId,
				extraArgs,
				resume,
				model,
			),
		});
	}

	private async profileResolution(
		workspaceId: WorkspaceId,
		profileId: string,
		extraArgs: readonly string[],
		resume: string | undefined,
		model?: StartModel,
	): Promise<AgentProfileResolution> {
		const workspace = this.coordinator.model.workspace(workspaceId);
		if (!workspace) {
			return {
				kind: "failed",
				code: "workspace_unavailable",
				detail: "このエージェントが属するワークスペースはもう開いていません。",
			};
		}
		return this.profileOn(
			workspace.location,
			profileId,
			extraArgs,
			resume,
			model,
		);
	}

	/**
	 * The profile as a launch on `location`'s machine runs it: the command
	 * resolved there, with the session it resumes, if it resumes one.
	 */
	private async profileOn(
		location: WorkspaceLocation,
		profileId: string,
		extraArgs: readonly string[],
		resume: string | undefined,
		started?: StartModel,
	): Promise<
		| Extract<AgentProfileResolution, { kind: "resolved" }>
		| {
				readonly kind: "failed";
				readonly code: "agent_profile_unavailable";
				readonly detail: string;
		  }
	> {
		const configured = this.configuredProfile(profileId);
		if (!configured) {
			return {
				kind: "failed",
				code: "agent_profile_unavailable",
				detail: `「${profileId}」というエージェントプロファイルはありません。`,
			};
		}
		if (resume !== undefined && !isFollowedKind(configured.kind)) {
			return {
				kind: "failed",
				code: "agent_profile_unavailable",
				detail: `「${configured.display_name}」は ${configured.kind} プロファイルで、再開できるセッションがありません。`,
			};
		}
		let model = started?.name;
		const kindProblem =
			model === undefined
				? undefined
				: modelKindProblem(configured.kind, configured.id);
		// What this start chose (`--model`), not one it carries on — a resumed
		// session's, the task's, the orchestrator's for its forks: the one the
		// Agent was given (`AgentProfile.chosenModel`).
		const chosenModel = started?.chosen === true ? started.name : undefined;
		// A resumed session goes on on the model it ran on, when it was given
		// one over its profile's (`session-meta.json`): every way back to it —
		// the picker, `agent resume`, Reopen Closed, Continue in GUI — keeps it.
		if (
			model === undefined &&
			resume !== undefined &&
			configured.kind === "claude"
		)
			model = this.sessionMeta.index.of("claude", resume)?.model;
		if (kindProblem !== undefined) {
			return {
				kind: "failed",
				code: "agent_profile_unavailable",
				detail: kindProblem,
			};
		}
		// A resumed launch picks its session in place of any the profile's own
		// arguments pick (`withSession`), so its record says exactly one; a
		// launch that chose a model, its model in place of the profile's
		// (`withModel`).
		const given = [...configured.args, ...extraArgs];
		const chosen = model === undefined ? given : withModel(given, model);
		const args = this.startArgs(
			configured.kind,
			chosen,
			resume !== undefined,
			configured.advisor,
		);
		const asked = {
			...configured,
			args:
				resume === undefined
					? args
					: withSession(
							configured.kind,
							args,
							resumeArgs(configured.kind, resume),
						),
		};
		const runtime = runtimeFor(location);
		// The lookup is a command on the machine: one held for a Tailscale
		// sign-in does not answer it until the person signs in, and the Agent
		// they opened is on screen meanwhile, saying so. Its command is looked
		// up on the machine once it is there, by its start (`locateProfile`).
		const race = await untilSignInStands(
			runtime.id,
			signInOf,
			resolveAgentProfile(
				runtime,
				asked,
				[],
				this.launchEnvironment["PATH"] ?? "",
			),
		);
		if (race.kind === "held") {
			return {
				kind: "resolved",
				profile: toDomainProfile(asked, chosenModel),
			};
		}
		const resolved = race.value;
		if (resolved.kind === "unavailable") {
			return {
				kind: "failed",
				code: "agent_profile_unavailable",
				detail: this.executableMissingMessage(resolved),
			};
		}
		return {
			kind: "resolved",
			profile: toDomainProfile(resolved.profile, chosenModel),
		};
	}

	/**
	 * The command a launch from `profileId` in `place` would run, for reading
	 * the sessions its CLI keeps there — refused the way that launch is,
	 * because it is the same refusal: the profile cannot be run there.
	 */
	/**
	 * The earlier sessions of every profile whose CLI keeps them, that ran
	 * in the Workspace's folder and can be gone on with there, newest first:
	 * the picker's rows that resume (`agentPages`, `resumable`). The agent
	 * picker's own listing, per profile; a profile whose listing cannot be
	 * read fails the whole reading with its reason.
	 */
	private async workspaceSessions(workspaceId: string): Promise<{
		readonly sessions: readonly AgentSession[];
		readonly unread: readonly UnreadSessions[];
	}> {
		const workspace = this.coordinator.model.workspace(
			parseWorkspaceId(workspaceId),
		);
		if (workspace === undefined) return { sessions: [], unread: [] };
		const place: WorkspacePlaceWire =
			workspace.location.kind === "ssh"
				? { kind: "ssh", host: workspace.location.host, path: workspace.root }
				: { kind: "local", path: workspace.root };
		const profiles = this.agentProfiles().profiles.filter((profile) =>
			listsSessions(profile.kind),
		);
		const listed = await Promise.allSettled(
			profiles.map(async (shown) => {
				const { runtime, profile } = await this.sessionsProfile(
					place,
					shown.id,
				);
				const sessions = await listPastSessions(
					runtime,
					profile,
					place.path,
					"here",
					await this.listingContext(runtime, place.path, profile.kind),
				);
				return sessions
					.filter(
						(session) =>
							session.resumableHere && session.worktree === undefined,
					)
					.map((session) => ({
						at: session.updatedAt ?? 0,
						one: {
							profile: shown.id,
							title: session.agentName ?? session.title,
							detail: [
								shown.displayName,
								...(session.branch === undefined ? [] : [session.branch]),
							].join(" · "),
							row: {
								place,
								profileId: shown.id,
								cli: shown.displayName,
								session: session.id,
								...(session.cwd === undefined ? {} : { cwd: session.cwd }),
								...(session.updatedAt === undefined
									? {}
									: { updatedAt: session.updatedAt }),
							},
						} satisfies AgentSession,
					}));
			}),
		);
		return {
			sessions: listed
				.flatMap((one) => (one.status === "fulfilled" ? one.value : []))
				.sort((a, b) => b.at - a.at)
				.map((each) => each.one),
			unread: listed.flatMap((one, index) =>
				one.status === "rejected"
					? [
							{
								profile: profiles[index]!.id,
								cli: profiles[index]!.displayName,
								reason: failureText(one.reason),
							},
						]
					: [],
			),
		};
	}

	private async sessionsProfile(place: WorkspacePlaceWire, profileId: string) {
		const location = workspaceLocation(place);
		const resolution = await this.profileOn(location, profileId, [], undefined);
		if (resolution.kind === "failed") {
			throw namedFailureAt(resolution.code, resolution.detail);
		}
		return { runtime: runtimeFor(location), profile: resolution.profile };
	}

	private async inspect(
		token: OperationToken,
		workspaceId: WorkspaceId,
	): Promise<void> {
		const inspection = await this.closeInspection(workspaceId);
		this.accept({
			type: "workspace_inspection_completed",
			token,
			workspaceId,
			inspection,
		});
	}

	/**
	 * What a close of this Workspace would ask about: the close sheet's rows.
	 * The coordinator's inspection and `--tell workspace close` both read it.
	 */
	private async closeInspection(
		workspaceId: WorkspaceId,
	): Promise<CloseInspectionInputs> {
		const workspace = this.coordinator.model.workspace(workspaceId);
		return inspectWorkspaceResources(
			workspaceId,
			// Only the Agents that stopping would interrupt: an idle one is not a
			// reason to ask anything, and the close stops it on the way out. The
			// rule is `agentsInspection`'s, and it is the same one `Cmd+Q X` on a
			// single Agent reads.
			agentsInspection(workspace?.agents ?? []),
			// The Editor page's modified buffers (`docs/editor.md`, "Closing
			// with unsaved buffers").
			unsavedEditors(this.editors?.unsaved(workspaceId) ?? []),
		);
	}

	private async launchAgent(
		token: OperationToken,
		workspaceId: WorkspaceId,
		agentId: ReturnType<typeof parseAgentId>,
		profile: AgentProfile,
		presentation: AgentPresentation,
		name: string,
	): Promise<void> {
		const adapter = agents();
		const workspace = this.coordinator.model.workspace(workspaceId);
		if (!adapter || !workspace) {
			// Nothing can launch an Agent, so nothing pretends one launched —
			// and the person is told which of the two was missing.
			this.failOperation(
				token,
				adapter
					? {
							subject: "agent",
							id: agentId,
							code: "workspace_unavailable",
							detail:
								"このエージェントが属するワークスペースはもう開いていません。",
						}
					: {
							subject: "agent",
							id: agentId,
							code: "agent_runtime_unavailable",
							detail:
								"エージェントのランタイムが動いていないため、エージェントを開始できません。",
						},
			);
			return;
		}
		const result = await adapter.launch(
			workspaceId,
			agentId,
			profile,
			presentation,
			workspace.root,
			name,
		);
		this.accept({
			type: "agent_launch_completed",
			token,
			workspaceId,
			agentId,
			result,
		});
	}

	private async stopAgent(
		token: OperationToken,
		agentId: ReturnType<typeof parseAgentId>,
		kind: "stop_agent" | "terminate_agent",
		/** A person closing it, to be reopened (`model/recentlyClosed.ts`). */
		closing: boolean,
	): Promise<void> {
		const adapter = agents();
		if (!adapter) {
			this.failOperation(token, {
				subject: "agent",
				id: agentId,
				code: "agent_runtime_unavailable",
				detail:
					"エージェントのランタイムが動いていないため、エージェントを停止できません。",
			});
			return;
		}
		// What reopening it needs, read while its CLI is still there to say
		// which session it is in.
		const closed = closing ? await this.closedAgentEntry(agentId) : undefined;
		const result =
			kind === "stop_agent"
				? await adapter.stop(agentId)
				: await adapter.terminate(agentId);
		// Before the completion, whose persist writes it down with the rest.
		if (closed !== undefined && result.kind === "stopped") {
			this.rememberClosedEntry(closed);
		}
		this.accept(
			kind === "stop_agent"
				? { type: "agent_stop_completed", token, agentId, result }
				: { type: "agent_termination_completed", token, agentId, result },
		);
	}

	/**
	 * Start a GUI Agent's CLI again on its session: done once the new CLI is
	 * ready. The conversation's refusal or failure, and a host that could not
	 * start it again, are the person's news, drawn once here and answered to
	 * whoever asked; anything else is DevHub's own trouble and goes to the root.
	 */
	private async restartAgent(
		token: OperationToken,
		agentId: ReturnType<typeof parseAgentId>,
	): Promise<void> {
		const wiring = this.agentWiring;
		if (wiring === undefined) {
			throw new InvariantViolation(
				"a restart was dispatched before the Agent adapter was wired",
			);
		}
		if (this.coordinator.model.agent(agentId)?.presentation === "tui") {
			await this.restartTerminalAgent(token, agentId, wiring);
			return;
		}
		try {
			await (await wiring.conversations.of(agentId)).restart();
		} catch (error: unknown) {
			// A host that could not start it again in place: what happened and
			// what to do in the person's words, the host's own in the journal
			// and 「詳細をコピー」. Where no host could be started in its place
			// either (`not_replaced`), that was said where it happened
			// (`AgentWiring`), for every caller alike: no second notice here.
			const said =
				error instanceof HostLinkFailure && error.code === "not_replaced";
			const failure =
				error instanceof HostLinkFailure
					? new ConversationStopped(
							said
								? error.message
								: `DevHub は CLI を起動し直せませんでした。${HOST_NOT_REPLACED_ADVICE}`,
						).wire
					: error instanceof NamedFailure
						? error.wire
						: undefined;
			if (failure === undefined) throw error;
			if (!said)
				this.report({
					...this.noticeOf(failure),
					...(error instanceof HostLinkFailure
						? { technical: error.message }
						: {}),
				});
			this.accept({ type: "operation_failed", token, failure });
			return;
		}
		this.accept({ type: "agent_restart_completed", token, agentId });
	}

	/**
	 * Start a terminal Agent's CLI again in its own pane, on the session it is
	 * in (`AgentWiring.restartTerminal`): done once tmux has respawned the
	 * pane. A session that cannot be told is the conversation's own refusal,
	 * said as it is; a pane tmux would not respawn is the port's, said the way
	 * a launch's is.
	 */
	private async restartTerminalAgent(
		token: OperationToken,
		agentId: ReturnType<typeof parseAgentId>,
		wiring: AgentWiring,
	): Promise<void> {
		try {
			await wiring.restartTerminal(agentId);
		} catch (error: unknown) {
			if (error instanceof NamedFailure) {
				this.report(this.noticeOf(error.wire));
				this.accept({ type: "operation_failed", token, failure: error.wire });
				return;
			}
			const refusal = portRefusal(error);
			const detail =
				refusal.detail ??
				`DevHub は CLI を再び起動できませんでした: ${failureText(error)}`;
			this.failOperation(
				token,
				agentSubject(agentId, { code: refusal.code, detail }),
			);
			return;
		}
		this.accept({ type: "agent_restart_completed", token, agentId });
	}

	private async reconcile(
		token: OperationToken,
		agentId: ReturnType<typeof parseAgentId> | undefined,
		machine: RuntimeId | undefined,
	): Promise<void> {
		const adapter = agents();
		if (!adapter) {
			// Not `agent_runtime_unavailable`, and above all not the *machine's*
			// failure. `agentSubject` with no Agent blames the machine, so a round
			// dispatched before `wireAgents` had run said "DevHub is not getting an
			// answer from local" about a tmux that was answering perfectly — and
			// said it again on every round. DevHub's own adapter not being there
			// is DevHub's bug, and a trouble is not a notice. See `invariant.ts`, and
			// `startLoops`: the loops that ask for rounds are made from the
			// wiring, so none exists before it.
			throw new InvariantViolation(
				"a reconcile round was dispatched before the Agent adapter was wired",
			);
		}
		// One Agent's round is about the machine that Agent is on; a whole
		// machine's round says which in the effect. Neither is a search: an
		// Agent whose Workspace has gone has no machine, and it has no session
		// to ask about either, so the round is over before it starts.
		const asked =
			machine ??
			(agentId === undefined ? undefined : this.machineOfAgent(agentId));
		if (asked === undefined) {
			this.failOperation(
				token,
				agentSubject(agentId, {
					code: "agent_runtime_unavailable",
					detail:
						"このエージェントが属するワークスペースはもう開いていないため、問い合わせるマシンがありません。",
				}),
			);
			return;
		}
		let reconciliation: AgentReconciliation;
		try {
			reconciliation = await adapter.reconcile(asked, agentId);
		} catch (error) {
			// A provider that would not answer is a failure of the Agent port, and
			// the model has to be told so: an effect nobody completes leaves the
			// operation open until its deadline and reports the deadline instead of
			// the outage. The reason goes to the log; the page is told which port
			// failed, in that port's own words, by the one path that reports
			// operation failures.
			console.error(error instanceof Error ? error.stack : error);
			this.failOperation(
				token,
				agentSubject(agentId, portRefusal(error), asked),
			);
			return;
		}
		// The machine answered. Which round asked does not matter: an answer is
		// an answer, and the condition is about the machine, not about the
		// round. Whether it is enough of an answer to take a notice down is
		// `machineConditions`' decision and nobody else's.
		this.machineConditions.succeeded(asked);
		noteMainActivity(`agent round on ${asked}`);
		if (agentId === undefined) {
			this.accept({ type: "agents_reconciled", token, reconciliation });
			return;
		}
		if (reconciliation.exited.includes(agentId)) {
			this.accept({ type: "agent_exited", token, agentId });
			return;
		}
		const observation = reconciliation.observations.find(
			(candidate) => candidate.agentId === agentId,
		);
		if (!observation) {
			this.failOperation(token, {
				subject: "agent",
				id: agentId,
				code: "tmux_command_failed",
				detail:
					"エージェントのランタイムは、このエージェントについて何も返しませんでした。",
			});
			return;
		}
		this.accept({
			type: "agent_status_changed",
			token,
			agentId,
			status: observation.status,
			runtimeHealth: observation.runtimeHealth,
		});
	}

	/**
	 * Run the whole close, in order, and answer with one outcome.
	 *
	 * The rule is `Coordinator.closeWorkspace`'s; this is the environment half
	 * of it. Two things are load-bearing here.
	 *
	 * **Every step treats "already gone" as success.** A `kill-session`
	 * on a session somebody killed from outside, a whole tmux server that is not
	 * there, a view whose renderer already died, a worktree directory that has
	 * been deleted by hand — all of them are the state the step was trying to
	 * reach. That is what makes repeating the close after a failure correct: it
	 * runs the same steps and finds the finished ones done. Nothing is
	 * remembered between attempts, deliberately.
	 *
	 * A step that genuinely fails stops the close there and names itself. Each
	 * has one deadline (`withCloseDeadline`), so a process that has stopped
	 * answering cannot hang the close for ever.
	 */
	private async closeWorkspaceResources(
		token: OperationToken,
		workspaceId: WorkspaceId,
		worktree: WorktreeDisposition,
	): Promise<void> {
		let step: CloseStep = "editor";
		// What the close could not stop, because the machine it is on did not
		// answer. Collected rather than thrown; see `closeSessionsOnMachine`.
		const leftRunning: string[] = [];
		// Where the editor was, read before anything is closed: closing the
		// Workspace is its editor leaving any container it was in.
		const closing = this.coordinator.model.workspace(workspaceId);
		// Its container, as attached when the close began: what the close's
		// `shutdownAction` is about.
		const container =
			closing?.container === undefined
				? undefined
				: { location: closing.location, attachment: closing.container };
		let reopenable: ClosedEntryRecord | undefined;
		try {
			// What reopening it needs, its Agents' sessions included, read
			// while they are still running. A worktree this close deletes is
			// remembered as its branch, read now while git still knows it,
			// and made again by the reopen (`closeRemembers`).
			const remembers = closeRemembers(
				worktree,
				this.lastRepositoryStatus.workspaces.find(
					(entry) => entry.workspaceId === workspaceId,
				),
			);
			reopenable = remembers.remember
				? await this.closedWorkspaceEntry(workspaceId, remembers.worktree)
				: undefined;

			step = "agents";
			const agentAdapter = agents();
			if (agentAdapter) {
				await this.closeSessionsOnMachine(
					step,
					workspaceId,
					() => agentAdapter.closeWorkspaceAgents(workspaceId),
					leftRunning,
				);
			}
			// With no Agent runtime there are no Agents, so this step is already
			// true — the model's own Agent list is emptied by the transition.

			step = "terminal";
			const terminalAdapter = terminals();
			if (terminalAdapter) {
				await this.closeSessionsOnMachine(
					step,
					workspaceId,
					() => terminalAdapter.closeWorkspaceTerminals(workspaceId),
					leftRunning,
				);
			}

			step = "worktree";
			await withCloseDeadline(
				step,
				this.disposeWorktree(workspaceId, worktree),
			);
		} catch (error) {
			// Every way a step can end is a completion. A step that threw and a
			// step that never answered both land here as a close that failed at a
			// named step, because the alternative — a row that greys out,
			// breathes, refuses every operation and never stops, with nothing on
			// screen saying why — is the trouble this exists to prevent.
			// What the tool said, and only what the tool said. `NamedFailure` is
			// how git's last stderr line, the errno sentences and a machine's
			// refusals reach here, and passing its words through is the
			// difference between "A cleanup step did not finish" and "fatal: '…'
			// contains modified or untracked files, use --force to delete it".
			// Nothing is composed here; a failure with no words of its own
			// carries none.
			this.failClose(
				token,
				workspaceId,
				step,
				error instanceof CloseTimeout ? error.diagnostic : "cleanup_failed",
				error instanceof NamedFailure ? failureText(error) : undefined,
			);
			return;
		}
		// Once, and after the close rather than during it, because it is a note
		// about a close that finished — not a step that failed. It goes down the
		// same path every other failure the person sees goes down, so there is
		// one alert to read and one to dismiss.
		if (leftRunning.length > 0) {
			this.report(
				this.noticeOf(
					withDetail(
						errorWireAt("workspace_sessions_left_running"),
						sessionsLeftRunningDetail(leftRunning),
					),
				),
			);
		}
		// Before the completion, whose persist writes it down with the rest.
		if (reopenable !== undefined) this.rememberClosedEntry(reopenable);
		if (container !== undefined) {
			await this.shutDownContainer(
				workspaceId,
				container.location,
				container.attachment,
			);
		}
		this.accept({
			type: "workspace_close_completed",
			token,
			workspaceId,
			result: { kind: "closed" },
		});
	}

	/**
	 * A close step that stops sessions on the workspace's machine.
	 *
	 * The two of them — Agents and terminals — are the steps whose subject is
	 * on another computer, and they are the two that used to strand a row. A
	 * close would stop at `terminal` with `DevHub cannot reach <host>`, and the
	 * workspace stayed in the list, greyed out, refusing every operation,
	 * for ever: repeating the close asked the same unreachable machine the same
	 * question.
	 *
	 * The rule is the owner's — *as few resources as possible left behind, but
	 * the close always completes*. A machine that does not answer cannot have
	 * anything stopped on it, and waiting does not change that; so the close
	 * goes on, DevHub forgets the workspace, and the sessions are named out
	 * loud instead of being lost silently — see `sessionsLeftRunning` for what
	 * is and is not promised about them afterwards.
	 *
	 * Only "the machine did not answer" is continued past. A tmux that answered
	 * and refused, or a step that ran out of its deadline while the host was
	 * up, is a failure about DevHub's own work and still stops the close —
	 * those are the ones a person can act on by trying again.
	 */
	private async closeSessionsOnMachine(
		step: CloseStep,
		workspaceId: WorkspaceId,
		work: () => Promise<unknown>,
		leftRunning: string[],
	): Promise<void> {
		try {
			await withCloseDeadline(step, work());
		} catch (error: unknown) {
			// A workspace the model no longer has is one nothing can be reported
			// about — there is no machine to name — so that failure stays a
			// failure rather than becoming a note with a hole in it.
			const machine = this.machineOf(workspaceId);
			const left =
				machine === undefined
					? undefined
					: sessionsLeftRunning(
							step,
							this.machineCalled(runtimeById(machine)),
							error,
						);
			if (left === undefined) throw error;
			console.error(
				`[devhub] close: ${left} could not be stopped — ${failureText(error)}`,
			);
			leftRunning.push(left);
		}
	}

	private failClose(
		token: OperationToken,
		workspaceId: WorkspaceId,
		step: CloseStep,
		diagnostic: CloseDiagnosticWire,
		detail?: string,
	): void {
		this.accept({
			type: "workspace_close_completed",
			token,
			workspaceId,
			result: {
				kind: "failed",
				step,
				diagnostic,
				...(detail === undefined ? {} : { detail }),
			},
		});
	}

	/**
	 * Do what the person said about the folder, if they said anything.
	 *
	 * The answer arrived with the close. `remove-anyway` is the only thing that
	 * forces, and it is only ever reached through the question that named what
	 * would be destroyed; `remove` lets git refuse, because DevHub's idea of
	 * "clean" is a poll up to a minute old and git is the authority.
	 *
	 * A directory that is already gone is the state this is trying to reach, so
	 * it is not a failure — but git's administrative record for it is still
	 * there, and leaving that behind is what makes the next `worktree add` on
	 * the same path refuse. So the folder being absent means prune, not skip.
	 *
	 * **The branch is not touched.** A worktree is a *place*; a branch is
	 * *work*. Removing the place must not destroy the work — it may be pushed,
	 * may have a pull request open against it, and is the whole of what links a
	 * workspace to its Issue. Somebody who wants it gone runs `git branch -d`,
	 * where git refuses if it is unmerged.
	 */
	private async disposeWorktree(
		workspaceId: WorkspaceId,
		disposition: WorktreeDisposition,
	): Promise<void> {
		if (disposition === "keep") return;
		const workspace = this.coordinator.model.workspace(workspaceId);
		if (!workspace) return;
		const repository = this.lastRepositoryStatus.workspaces.find(
			(entry) => entry.workspaceId === workspaceId,
		);
		// The folder's own claim, read before anything is removed. It is asked
		// first because it is the claim that survives: `git worktree remove` can
		// delete its administrative record and then fail, after which git's list
		// says nothing and only the `.git` file still knows. It is also what the
		// fallback below is allowed to delete, and a folder that stopped being
		// readable throws from here rather than being mistaken for one that is
		// already gone.
		const git = {
			runtime: runtimeFor(workspace.location),
			root: workspace.root,
		};
		const folder = await readWorktreeFolder(git.runtime, git.root);
		const gitSaysWorktree =
			repository?.mainWorktree !== undefined &&
			repository.worktree === git.root &&
			repository.worktree !== repository.mainWorktree;
		const mainWorktree = gitSaysWorktree
			? repository.mainWorktree
			: folder?.mainWorktree;
		if (mainWorktree === undefined) {
			// The repository itself, a folder DevHub has not read yet, or a
			// subdirectory of a checkout rather than the checkout. Removing a
			// repository is not what this is for, removing the checkout
			// somebody's row happens to sit inside is not either, and guessing is
			// not either.
			throw workspaceFailure(
				"このワークスペースは、DevHub から見えるリポジトリのワークツリーではありません。",
			);
		}
		await disposeWorktreeFolder(
			// The repository's own machine. Everything the disposal does — the
			// probe, `git worktree remove`, the prune, the folder removal — goes
			// through the runtime on this command, so a worktree of a repository
			// on a host is removed there and not looked for here.
			await this.gitCommand(git.runtime),
			mainWorktree,
			git.root,
			disposition === "remove-anyway",
		);
		// git has forgotten the worktree now: which clone it was of, and on
		// which branch, is written down for the listings of its sessions
		// (`model/removedWorktrees.ts`).
		const branch = repository?.branch ?? undefined;
		this.state.removed_worktrees = rememberRemovedWorktree(
			this.state.removed_worktrees,
			{
				machine: runtimeIdFor(workspace.location),
				repository: mainWorktree,
				path: git.root,
				...(typeof branch === "string" && branch !== "" ? { branch } : {}),
			},
		);
		this.saveStateSaid();
	}

	//#endregion

	//#region workbench views

	/**
	 * The open itself, from the wait for VS Code to the view on the window.
	 *
	 * The first thing it does is wait: the shell is up long before the DI
	 * container is, and a workbench asked for in that window is early, not
	 * impossible. Everything after the wait is the same whenever it was asked.
	 */
	/**
	 * The place a workbench key names, or nothing when no Workspace is there.
	 *
	 * Read out of the model rather than remembered beside the map, because the
	 * model is where a Workspace's place lives and a second copy is a second
	 * thing that can be stale.
	 */
	private workspaceForEditorKey(editorKey: string): Workspace | undefined {
		return this.coordinator.model.workspaces.find(
			(workspace) => workspace.key === editorKey,
		);
	}

	/**
	 * The `devhub` command on this machine, installed if need be.
	 *
	 * One answer per machine, remembered, because installing it is files written
	 * over a network and a socket forwarded, and a second ask for the same host
	 * must not redo either. It is not remembered *across* a failure: a host that
	 * was unreachable when first asked is asked again by the second, which is
	 * how it recovers without a restart.
	 *
	 * However it ends, it ends in `launcherStatus`, which is what `devhub
	 * --metrics` prints, so "where can a pane reach DevHub" is one reading.
	 */
	private terminalLauncherFor(runtime: Runtime): Promise<TerminalLauncher> {
		const existing = this.launchers.get(runtime.id);
		if (existing) return existing;
		const installed = this.installTerminalLauncher(runtime);
		this.launchers.set(runtime.id, installed);
		void installed.then(
			(launcher) => {
				this.launcherStatus.set(runtime.id, {
					machine: runtime.id,
					installed: true,
					reason: launcher.unreachable,
				});
			},
			(error: unknown) => {
				this.launcherStatus.set(runtime.id, {
					machine: runtime.id,
					installed: false,
					reason: failureText(error),
				});
				if (this.launchers.get(runtime.id) === installed) {
					this.launchers.delete(runtime.id);
				}
			},
		);
		return installed;
	}

	/**
	 * Put the `devhub` command on a machine whose terminals are about to be
	 * reached, and say so when it could not be.
	 *
	 * Its terminals are not refused for it: a pane without `devhub` is still a
	 * shell on that machine. But it is never silent — the log gets the stack,
	 * `devhub --metrics` the reason (`terminalLauncherFor`), and the person the
	 * app's alert — because a pane where `devhub` is "command not found" for no
	 * stated reason is the failure nobody goes looking for.
	 */
	private async installDevhubCommand(runtime: Runtime): Promise<void> {
		let reason: string | undefined;
		try {
			reason = (await this.terminalLauncherFor(runtime)).unreachable;
		} catch (error: unknown) {
			console.error(
				`[devhub] the devhub command on ${runtime.id} could not be installed`,
				error instanceof Error ? error.stack : error,
			);
			reason = failureText(error);
		}
		if (reason === undefined) return;
		console.error(`[devhub] the devhub command on ${runtime.id}: ${reason}`);
		this.report(
			this.noticeOf(
				withSummary(
					withDetail(
						errorWireAt("terminal_launcher_unavailable"),
						`${runtime.id}: ${reason}`,
					),
					`${this.machineCalled(runtime)} のターミナルでは devhub コマンドを使用できません。`,
				),
			),
		);
	}

	/**
	 * Ask one machine for its `devhub` command.
	 *
	 * `async` so that everything here — a user-data directory that is not there
	 * yet, a bundle the build did not produce — fails the returned promise
	 * rather than the caller's stack. One failure path is what lets
	 * `terminalLauncherFor` record every outcome in one place.
	 */
	private async installTerminalLauncher(
		runtime: Pick<Runtime, "id" | "terminalLauncher">,
	): Promise<TerminalLauncher> {
		const userDataPath = this.userDataPath;
		if (userDataPath === undefined) {
			throw new Error(
				"a `devhub` command was asked for before the runtimes were started",
			);
		}
		return runtime.terminalLauncher({
			controlSocketPath: controlSocketPath(userDataPath),
			onStatusChange: (reason) => {
				if (!this.launchers.has(runtime.id)) return;
				this.launcherStatus.set(runtime.id, {
					machine: runtime.id,
					installed: true,
					reason,
				});
			},
			skillTexts: (cli) =>
				Object.fromEntries(
					Object.entries(DEVHUB_SKILLS).map(([name, one]) => [
						name,
						one.text(cli),
					]),
				),
		});
	}

	private editorKeyForSurfaceKey(surfaceKey: string): string | undefined {
		const prefix = "workspace-editor:";
		if (!surfaceKey.startsWith(prefix)) return undefined;
		const id = surfaceKey.slice(prefix.length) as WorkspaceId;
		return this.coordinator.model.workspace(id)?.key;
	}

	/**
	 * Open a folder on the page's behalf, and answer with the outcome.
	 *
	 * `withAgent` is the profile the person asked to start in it — the picker's
	 * Command gesture — and how they asked for it to be shown, and it is carried here rather than made a second call
	 * because it is one act: a folder opened for an agent that then failed to
	 * start would leave them looking at a workspace they did not ask for on its
	 * own. Every way of opening ends up here, so the gesture means the same
	 * thing on a folder that already existed, one a source offered to make, one
	 * just created and one just cloned.
	 *
	 * `opening` is why: `explicit` — somebody opened this Workspace (the
	 * Workspace picker, `Cmd+Q F`, a folder from the command line) — starts or
	 * wakes its editor at once when that is what its editor area shows, and
	 * is a place for Back and Forward. `for-agent` — a flow opening it on the
	 * way to an Agent (a resumed session, an Issue's worktree, `devhub --tell`,
	 * a reopened Agent) — starts nothing: the editor area shows its placeholder
	 * until somebody asks (`docs/window-and-pages.md`). An Agent asked for
	 * here (`withAgent`) makes it `for-agent` too.
	 *
	 * Who: always the person. This is the window's open — the picker, prefix
	 * `f` and `i`, a folder from the command line, a session resumed from the
	 * agent picker or `/resume`, a reopen — so the Workspace is theirs, listed
	 * among their rows (`Workspace.pinned`, `open_folder`'s `byPerson`),
	 * whichever `opening` it is. What `devhub --tell` opens (`workspace
	 * open`, `issue assign`) goes through `openFolderUnfocused` instead,
	 * pinned there only when it is the person's (not the orchestrator's
	 * side's).
	 */
	private async openFolder(
		location: RequestedWorkspaceLocation,
		withAgent?: AgentLaunchWire,
		placement: WorkspacePlacement = "automatic",
		opening: "explicit" | "for-agent" = "explicit",
	): Promise<AppOutcomeWire> {
		// Opening a folder is going there, keyboard and all: the selection it
		// makes is where the keys land, the Sidebar it may have been asked
		// from included. See `arrive`.
		this.keyboardInSidebar = false;
		this.personWentTo(location);
		const anchor =
			placement === "below-selection" ? this.placementAnchor() : undefined;
		const openBefore = new Set(
			this.coordinator.model.workspaces.map((workspace) => workspace.id),
		);
		// An explicit open of the folder alone is a place for Back and Forward
		// the moment it is selected. One opened for an Agent is not: the Agent
		// it then makes is the place (`AppModel.addAgent`).
		const opened = await this.dispatchAwaiting({
			type: "open_folder",
			location,
			byPerson: true,
			...(opening === "explicit" && withAgent === undefined
				? { reason: "explicit" as const }
				: {}),
		});
		if (anchor !== undefined) {
			const workspaceId = this.openedWorkspaceId(location);
			// Only a row this open made. A folder that was open already is
			// selected where it stands: it was put there by somebody.
			if (!openBefore.has(workspaceId)) this.placeBelow(workspaceId, anchor);
		}
		if (withAgent === undefined) {
			return this.outcomeOf(opened);
		}
		const settled = await this.dispatchAwaiting({
			type: "create_agent",
			workspaceId: this.openedWorkspaceId(location),
			profileId: agentProfileId(withAgent.profileId),
			// The person answered "which profile", not "where to put it". The
			// Agent gets the plain arrangement, the same one `devhub --agent`
			// gets, and the modifier they used to get here has already been spent
			// saying they wanted an agent at all.
		});
		return this.outcomeOf(settled);
	}

	/**
	 * Open a folder for `devhub --tell`: the Workspace is made (or found) and
	 * appears in the Sidebar, and nothing else happens — no selection, so
	 * nothing shown, no keyboard moved and no workbench asked for (it starts
	 * in the background, as any Workspace not on screen does). Answers which
	 * Workspace it is: a new one, or the open one whose folder this is.
	 */

	private async openFolderUnfocused(
		location: RequestedWorkspaceLocation,
		placement: WorkspacePlacement = "automatic",
		/**
		 * `managed`: the orchestrator's side asked (`Workspace.managed`).
		 * `byPerson`: the person asked, from a shell or an Agent of theirs
		 * (`Workspace.pinned`). Neither: DevHub's own open.
		 */
		who: { readonly managed?: true; readonly byPerson?: true } = {},
	): Promise<WorkspaceId> {
		const anchor =
			placement === "below-selection" ? this.placementAnchor() : undefined;
		const before = new Set(
			this.coordinator.model.workspaces.map((workspace) => workspace.id),
		);
		await this.dispatchAwaiting({
			type: "open_folder",
			location,
			focus: "none",
			...who,
		});
		const sameMachine = (workspace: Workspace): boolean =>
			workspace.location.kind === location.kind &&
			(workspace.location.kind !== "ssh" ||
				(location.kind === "ssh" && workspace.location.host === location.host));
		const made = this.coordinator.model.workspaces.find(
			(workspace) => !before.has(workspace.id) && sameMachine(workspace),
		);
		if (made !== undefined) {
			if (anchor !== undefined) this.placeBelow(made.id, anchor);
			return made.id;
		}
		const real = await runtimeFor(workspaceLocation(location))
			.realpath(location.path)
			.catch(() => location.path);
		const strip = (path: string) =>
			path.length > 1 ? path.replace(/\/+$/u, "") : path;
		const open = this.coordinator.model.workspaces.find(
			(workspace) =>
				sameMachine(workspace) &&
				(strip(workspace.root) === strip(real) ||
					strip(workspace.root) === strip(location.path)),
		);
		if (open === undefined)
			throw new Error(`opening ${location.path} made no workspace`);
		return open.id;
	}

	/**
	 * The person did something in the place on screen, or went there on
	 * purpose: it enters Back and Forward's history. Asked first, so the
	 * thousandth keystroke in one place dispatches nothing.
	 */
	private noteInteraction(): void {
		if (!this.coordinator.model.interactionIsNew()) return;
		this.dispatchOwn({ type: "note_interaction" });
	}

	/**
	 * The Workspace a new row opened from the Sidebar's own flows goes under:
	 * the one the selection is in, its row or one of its Agents.
	 *
	 * Nothing for Scratch. It is not one of the ordered rows — it is pinned
	 * above them — and being in it is being in no Workspace in particular, so
	 * a folder opened from there lands where it always has.
	 */
	private placementAnchor(): WorkspaceId | undefined {
		const model = this.coordinator.model;
		const context = model.selection.context;
		const workspace =
			context.kind === "workspace"
				? model.workspace(context.workspaceId)
				: context.kind === "agent"
					? model.workspaceForAgent(context.agentId)
					: undefined;
		if (
			workspace === undefined ||
			workspace.id === model.scratchWorkspaceId ||
			workspace.id === model.orchestratorWorkspaceId
		) {
			return undefined;
		}
		return workspace.id;
	}

	/**
	 * Put a row just opened directly under `anchor`, as a drop there would
	 * (`placeWorkspaceBelow`), and write the order down the way a drop does.
	 */
	private placeBelow(workspaceId: WorkspaceId, anchor: WorkspaceId): void {
		const order = placeWorkspaceBelow(
			sidebarWorkspaces(this.snapshot()).rows,
			(row) => row.groupKey,
			workspaceId,
			anchor,
		);
		if (order === undefined) return;
		this.dispatchOwn(intentFromWire({ type: "reorder_workspaces", order }));
	}

	/**
	 * Which Workspace an `openFolder` just produced.
	 *
	 * The selection: opening a folder selects it, whether it was open already
	 * or has just been added. Matching the path back would be a second answer
	 * to a question already answered — the root is canonicalised on the way
	 * in, so it is not the string the call was given — and a second answer is
	 * one that can disagree.
	 */
	private openedWorkspaceId(target: RequestedWorkspaceLocation): WorkspaceId {
		const context = this.coordinator.model.selection.context;
		if (context.kind === "workspace") return context.workspaceId;
		// The model and this call disagree about what just took place; going on
		// would attach whatever comes next to whatever else was selected.
		throw new Error(`opening ${target.path} did not select a workspace`);
	}

	/**
	 * Dispatch, and take hold of the answer before the chain is allowed to run.
	 *
	 * The order is the whole point. Some effects complete synchronously inside
	 * the drain — generating a confirmation id is one — so a chain can be over
	 * before `drain()` returns. Registering the waiter afterwards means
	 * registering it for an operation that already ended: nothing will ever
	 * settle it, and the caller waits out its own deadline and is told the
	 * request did not finish. That is how asking to stop an Agent produced a
	 * timeout instead of a confirmation.
	 */
	private dispatchAwaiting(intent: UserIntent): Promise<IntentOutcome> {
		return this.dispatchSettled(intent).catch((error: unknown) => {
			throw namedFailure(error, "操作");
		});
	}

	/** `dispatchAwaiting`, with the failure unconverted, for a caller that converts it itself. */
	private async dispatchSettled(intent: UserIntent): Promise<IntentOutcome> {
		let outcome: IntentOutcome;
		try {
			outcome = this.coordinator.dispatchUser({
				intentId: parseIntentId(randomUUID()),
				operationId: this.freshOperationId(),
				intent,
			});
		} catch (error) {
			this.drain();
			// Refused on the spot: drawn once, here, and handed to the caller
			// marked as drawn — the same rule a refused completion follows.
			const refusal = refusalOf(error, false);
			if (refusal.kind === "crash") throw error;
			if (refusal.publish) this.report(this.noticeOf(refusal.publish));
			throw refusal.rejection;
		}
		const answer = this.awaitOutcome(outcome);
		this.drain();
		return answer;
	}

	/** Scratch: today's daily-folder Workspace. See `AppModel.scratchWorkspaceId`. */
	private scratchWorkspace(): Workspace {
		const model = this.coordinator.model;
		const scratch = model.workspace(model.scratchWorkspaceId);
		if (!scratch)
			throw new Error("Scratch is not one of the model's workspaces");
		return scratch;
	}

	//#endregion

	//#region the devhub command line

	/**
	 * A request that came from outside DevHub and failed, said out loud.
	 *
	 * The `devhub` command has a terminal to be refused in, and the App Shell
	 * page has the request it made. Finder has neither: it hands DevHub a path
	 * and stops listening. So the failure has nowhere to go but the one place
	 * DevHub shows failures that belong to the application rather than to a
	 * workspace or an Agent — the same `report` every other rootless
	 * failure ends at. Without it, "Open With ▸ DevHub" on a file DevHub cannot
	 * open does nothing at all, and nothing is the one report nobody can act on.
	 */
	noteFailure(error: unknown): void {
		this.report(
			this.noticeOf(errorWire(error, "DevHub に渡されたものを開く処理")),
		);
	}

	/**
	 * Copy Link (`Cmd+Q Y`, the row menu): the `devhub:` link to a
	 * place on this Mac's clipboard — canonical, by id, so it goes on naming
	 * the same place, or as Markdown with the place's name — and a short
	 * notice saying what was copied. The notice is a quiet one (a condition
	 * that takes itself down: `LINK_COPIED_MS`), not a failure.
	 */
	async copyDevhubLink(text: string, markdown: boolean): Promise<void> {
		await this.copyText(this.devhubLinkText(text, markdown));
	}

	/** What Copy Link (or Copy Markdown Link) puts on a clipboard for a `devhub:` link: the window's, or a phone's. */
	devhubLinkText(text: string, markdown: boolean): string {
		const parsed = parseDevhubLink(text);
		if (!parsed.ok)
			throw new Error(
				`${text} は devhub: リンクとして読めません: ${parsed.problem}`,
			);
		const found = resolveDevhubLink(parsed.link, this.devhubLinkPlaces());
		const link = found.found ? linkToTarget(found.target) : parsed.link;
		return markdown
			? markdownDevhubLink(found.found ? targetName(found.target) : "", link)
			: formatDevhubLink(link);
	}

	/**
	 * `text` on this Mac's clipboard as it is, and Copy Link's notice saying
	 * so: a link's menu's Copy Link or Copy Path on a URL or a file
	 * (`shell/conversation/linkMenu.ts`), and `copyDevhubLink`'s copy.
	 */
	async copyText(text: string): Promise<void> {
		await electron.clipboard.writeText(text);
		clearTimeout(this.linkCopiedTimer);
		// Copied again: a new toast, not the old one's words changed.
		this.resolve(LINK_COPIED_CONDITION);
		this.report({
			key: LINK_COPIED_CONDITION,
			summary: `コピーしました: ${text}`,
			level: "info",
		});
		this.linkCopiedTimer = setTimeout(() => {
			this.resolve(LINK_COPIED_CONDITION);
		}, LINK_COPIED_MS);
	}

	private linkCopiedTimer: ReturnType<typeof setTimeout> | undefined;

	/** What a link is resolved against in main: the projection and the board. */
	private devhubLinkPlaces(): LinkPlaces {
		return linkPlaces(
			this.snapshot(),
			this.orchestrator?.wire() ?? EMPTY_BOARD,
		);
	}

	/** The moves a link makes, through main's own dispatch: the page's, here. */
	private linkNavigationPorts(): LinkNavigationPorts {
		return {
			dispatch: async (intent) => {
				await this.dispatchAwaiting(intentFromWire(intent));
				return undefined;
			},
			openLinkedFile: (workspaceId, path, range) =>
				this.openLinkedFile(workspaceId, path, range),
			sessionAgent: async (session) =>
				(await this.agentRunningSession(session)) ?? null,
		};
	}

	/**
	 * A `devhub:` link the system handed DevHub — a click in Slack, Notes or
	 * a browser, `open devhub:agent/…` (`main/shell/openFromUrl.ts`).
	 *
	 * The window comes to the front, then the link is followed the way a
	 * chip in DevHub is (`model/devhubLinkNavigation.ts`): the same intents,
	 * as an explicit move, so Back returns to where the window was. A link
	 * to an Agent that has been closed reopens it, resuming its session, when
	 * it can be (`openClosedAgentLink`). Anything else that leads nowhere is
	 * one notice, `link_unavailable`, saying why.
	 */
	async openDevhubUrl(url: string): Promise<void> {
		this.bringToFront();
		const parsed = parseExternalDevhubUrl(url);
		if (!parsed.ok)
			throw linkUnavailable(
				`${shortened(url)} は DevHub のリンクとして読めません: ${parsed.problem}`,
			);
		const link = parsed.link;
		const places = this.devhubLinkPlaces();
		const found = resolveDevhubLink(link, places);
		if (found.found) {
			await this.followLink(link, () =>
				navigateLink(found.target, this.linkNavigationPorts()),
			);
			return;
		}
		if (link.kind === "agent") {
			await this.openClosedAgentLink(link, places);
			return;
		}
		// A task or escalation that closed: what it was (the archive, #207).
		const closed =
			link.kind === "task" || link.kind === "escalation"
				? this.orchestrator?.closed(link.kind, link.id)
				: undefined;
		throw linkUnavailable(
			closed !== undefined
				? `${formatDevhubLink(link)}: ${closedLine(closed)} — 閉じたものは読むだけです`
				: `${formatDevhubLink(link)}: ${LINK_NOT_FOUND[link.kind]}`,
		);
	}

	/** A move a link makes, its failure said as the link's. */
	private async followLink(
		link: DevhubLink,
		move: () => Promise<void>,
	): Promise<void> {
		try {
			await move();
		} catch (error: unknown) {
			if (error instanceof NamedFailure) throw error;
			throw linkUnavailable(`${formatDevhubLink(link)}: ${failureText(error)}`);
		}
	}

	/**
	 * `devhub:agent/<id>` naming no open Agent.
	 *
	 * An Agent reopened since the link was written came back under a new id
	 * (`agent_aliases`): that one is selected. One that is closed and on
	 * Recently Closed is reopened at once, resuming its session — what the
	 * link asks for, and undone by closing it again — through the same
	 * reopen `Cmd+Q Shift+T` makes (`reopenEntry`), which says what it could
	 * not bring back; then it is selected. One closed with its Workspace
	 * brings the Workspace back, which is undoing that close. One that cannot
	 * be resumed, or that DevHub no longer remembers, is said to be gone.
	 */
	private async openClosedAgentLink(
		link: Extract<DevhubLink, { kind: "agent" }>,
		places: LinkPlaces,
	): Promise<void> {
		const ports = this.linkNavigationPorts();
		const selectIfOpen = async (id: string | undefined): Promise<boolean> => {
			if (id === undefined) return false;
			const open = resolveDevhubLink({ kind: "agent", agent: id }, places);
			if (!open.found) return false;
			await this.followLink(link, () => navigateLink(open.target, ports));
			return true;
		};
		const decided = closedAgentLink(link.agent, {
			aliases: this.state.agent_aliases,
			stack: this.state.recently_closed,
			isOpen: (id) =>
				this.coordinator.model.agent(parseAgentId(id)) !== undefined,
		});
		if (decided.kind === "successor") {
			await selectIfOpen(decided.agentId);
			return;
		}
		if (decided.kind === "gone")
			throw linkUnavailable(`${formatDevhubLink(link)}: ${decided.why}`);
		// Its session may be open already, in an Agent resumed by hand.
		if (await selectIfOpen(await this.agentRunningSession(decided.session)))
			return;
		const { entry, agent: closed } = decided;
		await this.queueReopen(() =>
			this.state.recently_closed.includes(entry) ? entry : undefined,
		);
		// The reopen said what went wrong, if anything did; what came back is
		// selected, as the link asked.
		const back = aliasedAgent(
			this.state.agent_aliases,
			closed.agent_id ?? link.agent,
		);
		if (
			back !== undefined &&
			this.coordinator.model.agent(parseAgentId(back)) !== undefined
		)
			await this.dispatchAwaiting(
				intentFromWire({
					type: "select_context",
					context: { kind: "agent", agentId: back },
					reason: "explicit",
				}),
			);
	}

	/**
	 * `devhub`, with nothing after it.
	 *
	 * Typed in one of DevHub's terminals, an empty Editor over it — what
	 * `devhub <file>` does with a file there (`overTerminal`), as an editor
	 * run with no file opens an empty buffer.
	 *
	 * Anywhere else there is nothing to open and nothing to choose, so nothing
	 * is chosen: the context the person left is the context they come back
	 * to. Every other command on this socket finishes by bringing DevHub
	 * forward, because a command that acts somewhere you cannot see has not
	 * acted; this one is that finish with nothing in front of it.
	 */
	async activateFromCli(request: ControlActivateRequest): Promise<OpenAnswer> {
		const machine = runtimeMachine(request.machine ?? "local");
		const over = await this.overTerminal(
			machine,
			request.tty,
			{ buffer: "new" },
			request.terminalMarkerPath,
		);
		if (over !== undefined)
			return {
				message:
					"空のエディタをこのターミナルの上に開きました。閉じるとターミナルに戻ります。",
				...over,
			};
		this.bringToFront();
		return { message: "DevHub を前面に出しました。" };
	}

	/**
	 * An Editor window over the DevHub terminal `tty` is, on `machine`, as an
	 * editor run in a terminal takes its screen: what `devhub` asked for from
	 * there. The command waits on `marker` until the window is closed
	 * (`PaneWaits`); the terminal comes back then. Undefined: `tty` is no
	 * terminal of DevHub's.
	 */
	private async overTerminal(
		machine: RuntimeId,
		tty: string | undefined,
		editor: NewEditorWindow,
		marker: string | undefined,
	): Promise<{ readonly waiting?: true } | undefined> {
		const terminal = await this.terminalPaneOf(machine, tty);
		if (terminal === undefined) return undefined;
		const window = await this.terminalLayout().push(
			terminal.workspaceId,
			terminal.pane,
			{ kind: "new", of: "editor", editor },
		);
		if (marker === undefined) return {};
		this.paneWaits.wait(terminal.workspaceId, window, { marker, machine });
		return { waiting: true };
	}

	/**
	 * `devhub <path>`.
	 *
	 * A folder is a Workspace: opening one that DevHub already knows selects
	 * the entry it has rather than making a second, because `open_folder` keys
	 * on the canonical root and that is the one rule for it.
	 *
	 * A file belongs to the open Workspace whose root is its nearest ancestor,
	 * and to Scratch — today's daily folder — when no open Workspace contains
	 * it. It is
	 * deliberately never "the window you last looked at": the same command has
	 * to mean the same thing from the same directory, whatever has the focus.
	 *
	 * Either way the thing that was opened is then *activated* — selected in
	 * the sidebar, with the Editor activity showing and the window in front —
	 * because a command that opens something you cannot see has not opened it.
	 */
	async openFromCli(request: ControlOpenRequest): Promise<OpenAnswer> {
		const { path, position, waitMarkerPath } = request;
		// A path is a path on one computer, and which one is a fact the
		// request carries rather than a default this reaches for: an absent
		// `machine` is every caller that runs on this Mac, and a `devhub` on a
		// host says which host it is. Checked here, once, so that everything
		// below is talking about one machine's disk.
		const machine = runtimeMachine(request.machine ?? "local");
		// Taken before anything is selected: this is the "before" a `--wait`
		// goes back to when its editor is closed.
		const before = this.coordinator.model.selection;
		// Resolved on the machine that owns the path, because that is where its
		// symlinks are. Doing it here would answer about this disk — a refusal
		// about a path that is fine over there, or a different folder that
		// happens to exist here under the same name.
		const target = await canonicalise(runtimeById(machine), path);
		if (target.isDirectory) {
			if (position) {
				throw new Error(
					`${target.path} はフォルダです。行と列はファイルに付けてください。`,
				);
			}
			// A folder has no editor to close, and DevHub has one window rather
			// than one per folder, so there is nothing here that `--wait` could
			// wait for. Saying so beats waiting forever on a tab that will
			// never exist.
			if (waitMarkerPath) {
				throw new Error(
					`${target.path} はフォルダです。--wait はエディタが閉じるのを待つので、ファイルを渡してください。`,
				);
			}
			await this.openFolder(
				requestedLocation(
					machine === "local"
						? { kind: "local", path: target.path }
						: {
								kind: "ssh",
								host: machine.slice("ssh:".length),
								path: target.path,
							},
				),
			);
			this.bringToFront();
			return { message: `${target.path} を DevHub で開きました。` };
		}

		// Typed in one of DevHub's terminals: an Editor window over that
		// terminal (`overTerminal`), with or without `--wait`.
		const over = await this.overTerminal(
			machine,
			request.tty,
			{
				file: {
					path: target.path,
					...(position === undefined
						? {}
						: { line: position.line, column: position.column }),
				},
			},
			waitMarkerPath ?? request.terminalMarkerPath,
		);
		if (over !== undefined)
			return {
				message: `${target.path}${at(position)} をこのターミナルの上に開きました。閉じるとターミナルに戻ります。`,
				...over,
			};

		// The rule itself is `routeOpen`, and it is the only thing that decides
		// this. `openRouted` is the carrying out of its answer.
		const destination = routeOpen(
			target.path,
			machine,
			this.routableWorkspaces(),
			request.origin,
			this.coordinator.model.selectedWorkspaceId(),
		);
		return {
			message: await this.openRouted(
				destination,
				machine,
				target,
				position,
				waitMarkerPath,
				before,
				undefined,
				// Run by an Agent in its pane: its act, which never takes the
				// person's keyboard or brings the window forward (#335). A
				// `--wait` is someone waiting on the person's edit (a commit
				// message): it is shown as ever.
				waitMarkerPath === undefined &&
					askingAgent(request.origin) !== undefined,
			),
		};
	}

	/**
	 * Whose surface a terminal's key names: the Workspace and machine it is
	 * on, the pane showing it (or over it), and the directory a relative
	 * path of its output is relative to. An Agent's terminal: the Agent's
	 * folder. A shell in a container has no folder the machine can read, and
	 * names none.
	 */
	private async terminalSurface(surfaceKey: string): Promise<
		| {
				readonly workspace: Workspace;
				readonly machine: RuntimeId;
				readonly pane: string | undefined;
				readonly cwd: string | undefined;
				readonly agentId?: AgentId;
		  }
		| undefined
	> {
		const model = this.coordinator.model;
		const target = linkTargetOfSurface(surfaceKey);
		if (target === undefined) return undefined;
		if ("agentId" in target) {
			const agentId = parseAgentId(target.agentId);
			const workspace = model.workspaceForAgent(agentId);
			if (workspace === undefined) return undefined;
			return {
				workspace,
				machine: this.agentMachine(agentId),
				pane: await this.terminalLayout().holder(
					workspace.id,
					"agent",
					(page) => page.id === agentId,
				),
				cwd: this.conversationFolders(agentId)[0],
				agentId,
			};
		}
		const page = pageOfSurface(surfaceKey);
		const workspace =
			page === undefined
				? undefined
				: model.workspace(parseWorkspaceId(page.workspaceId));
		if (page === undefined || workspace === undefined) return undefined;
		let program: PaneProgram | undefined;
		const pane = await this.terminalLayout().holder(
			workspace.id,
			"terminal",
			(page) => {
				if (page.id !== page.id) return false;
				program = page.program;
				return true;
			},
		);
		if (program?.container === true) return undefined;
		return {
			workspace,
			machine: runtimeIdFor(workspace.location),
			pane,
			cwd:
				program?.cwd === undefined || program.cwd === ""
					? workspace.root
					: program.cwd,
		};
	}

	/**
	 * What an Issue reference in a terminal's output is resolved against
	 * (`TerminalSurfaceBridge.terminalIssueContext`).
	 */
	private async terminalIssueContext(
		surfaceKey: string,
	): Promise<IssueContext> {
		const rows = this.lastRepositoryStatus.workspaces;
		const workspace = (await this.terminalSurface(surfaceKey))?.workspace.id;
		return {
			current: rows.find((row) => row.workspaceId === workspace)
				?.issueRepository,
			known: knownRepositories(rows),
		};
	}

	/** The file `path` of a terminal's output names, if it names one. */
	private async terminalFile(
		surfaceKey: string,
		path: string,
	): Promise<
		| {
				readonly surface: NonNullable<
					Awaited<ReturnType<AppController["terminalSurface"]>>
				>;
				readonly file: string;
		  }
		| undefined
	> {
		const surface = await this.terminalSurface(surfaceKey);
		if (surface === undefined) return undefined;
		const [file] = await resolvePathCandidates(
			runtimeById(surface.machine),
			surface.cwd,
			[path],
		);
		return file === null || file === undefined ? undefined : { surface, file };
	}

	/**
	 * A link of a terminal's output followed (`TerminalSurfaceBridge`): a
	 * file by the ordinary opens rule, or, `over`, as a glance over the
	 * terminal's own pane: an Editor window for a file, a browser view for
	 * a web page.
	 */
	private async openTerminalLink(
		surfaceKey: string,
		link: TerminalLinkWire,
		over: boolean,
	): Promise<void> {
		if (link.kind === "url") {
			const surface = await this.terminalSurface(surfaceKey);
			const page = outsideLink(link.url);
			if (!over || surface?.pane === undefined || page.kind !== "web") {
				await this.openLink(link.url, linkTargetOfSurface(surfaceKey));
				return;
			}
			await this.terminalLayout().push(surface.workspace.id, surface.pane, {
				kind: "new",
				of: "browser",
				browser: { url: link.url },
			});
			return;
		}
		const found = await this.terminalFile(surfaceKey, link.path);
		if (found === undefined)
			throw fileNotFound(
				link.path,
				`${link.path} は、このターミナルのフォルダから見てファイルではありません。`,
			);
		const { surface, file } = found;
		const selection = fileSelection(link.range);
		if (surface.agentId !== undefined) {
			await this.openFromConversation(surface.agentId, file, selection, over);
			return;
		}
		if (over && surface.pane !== undefined) {
			await this.terminalLayout().push(surface.workspace.id, surface.pane, {
				kind: "new",
				of: "editor",
				editor: {
					file: {
						path: file,
						...(selection === undefined
							? {}
							: { line: selection.line, column: selection.column }),
					},
				},
			});
			return;
		}
		const target = await this.checkLinked(surface.machine, file);
		await this.openRouted(
			routeOpen(
				target.path,
				surface.machine,
				this.routableWorkspaces(),
				undefined,
				surface.workspace.id,
			),
			surface.machine,
			target,
			selection,
			undefined,
			this.coordinator.model.selection,
		);
	}

	/**
	 * The pane of the terminal `tty` is, on `machine`: the one showing it,
	 * or the one it is under. The rule `pane … self` reads a caller by.
	 */
	private async terminalPaneOf(
		machine: RuntimeId,
		tty: string | undefined,
	): Promise<
		{ readonly workspaceId: string; readonly pane: string } | undefined
	> {
		if (tty === undefined || tty === "") return undefined;
		for (const workspace of this.coordinator.model.workspaces) {
			if (runtimeIdFor(workspace.location) !== machine) continue;
			const pane = await this.terminalLayout().holder(
				workspace.id,
				"terminal",
				(page) => page.program?.tty === tty,
			);
			if (pane !== undefined) return { workspaceId: workspace.id, pane };
		}
		return undefined;
	}

	/** The commands whose pane is gone wait no longer: their markers are removed. */
	private endPaneWaits(
		workspaceId: string,
		layout: WorkspaceLayout | undefined,
	): void {
		for (const { marker, machine } of this.paneWaits.changed(
			workspaceId,
			layout,
		))
			runtimeById(runtimeMachine(machine))
				.removeTree(marker)
				.catch((error: unknown) => {
					this.report(
						this.noticeOf(errorWire(error, "エディタを待つコマンドの終了")),
					);
				});
	}

	/**
	 * A file link in a GUI Agent's conversation, clicked: the file, on the
	 * Agent's machine, opened where `routeAgentOpen` says — the Workspace
	 * that contains it, else beside the Agent in its own — at `selection`.
	 *
	 * A file that has gone since the link was drawn is refused rather than
	 * opened as a new, empty editor the way `devhub <new file>` is: the person
	 * followed a link to something that was there, and an empty editor would
	 * say it still is.
	 */
	async openFromConversation(
		agentId: AgentId,
		path: string,
		selection: FileSelection | undefined,
		over = false,
	): Promise<void> {
		const machine = this.agentMachine(agentId);
		const workspace = this.coordinator.model.workspaceForAgent(agentId);
		if (!workspace) throw new Error(`no Agent ${agentId} is open`);
		const runtime = runtimeById(machine);
		const target = await this.checkLinked(machine, path);
		if (!target.exists) {
			throw fileNotFound(
				path,
				await notThereDetail(runtime, path, {
					base: workspace.root,
					roots: this.rootsOn(machine),
				}),
			);
		}
		if (target.isDirectory) {
			throw fileNotFound(
				target.path,
				`${target.path} はフォルダです。開けるファイルではありません。`,
			);
		}
		// A glance (Alt+click): an Editor window over the Agent's own pane,
		// which shows the conversation again when the window closes. An
		// Agent with no pane of the tree's opens the ordinary way.
		if (over && runtimeIdFor(workspace.location) === machine) {
			const pane = await this.terminalLayout().holder(
				workspace.id,
				"agent",
				(page) => page.id === agentId,
			);
			if (pane !== undefined) {
				await this.terminalLayout().push(workspace.id, pane, {
					kind: "new",
					of: "editor",
					editor: {
						file: {
							path: target.path,
							...(selection === undefined
								? {}
								: { line: selection.line, column: selection.column }),
						},
					},
				});
				return;
			}
		}
		// A file of the Agent's own Workspace goes first to the extension
		// that holds file links (the Review extension, `docs/review.md`),
		// which takes it or passes it on to the Editor.
		if (
			!this.isOrchestratorAgent(agentId) &&
			workspaceRootFor(target.path, [workspace.root]) !== undefined &&
			(await this.extensionHosts?.offerFile(
				workspace.id,
				target.path,
				selection?.line,
			)) === true
		)
			return;
		const destination = routeAgentOpen(
			target.path,
			machine,
			this.routableWorkspaces(),
			{ workspaceId: workspace.id, agentId },
		);
		await this.openRouted(
			destination,
			machine,
			target,
			selection,
			undefined,
			this.coordinator.model.selection,
		);
	}

	/**
	 * The arguments a session of a `kind` profile starts with: `args` and,
	 * for Claude and Codex, what they leave out of `[agents.<cli>]`
	 * (`withCliDefaults`), so every session is on a model, an effort and a
	 * permission mode DevHub names. A resumed session keeps the model it ran
	 * on, so only its effort and mode are filled in.
	 */
	private startArgs(
		kind: string,
		args: readonly string[],
		resumes: boolean,
		advisor: string | undefined,
	): readonly string[] {
		if (!isCliName(kind)) return args;
		const start = this.config.agents[kind];
		return withCliDefaults(kind, args, {
			...(resumes ? { effort: start.effort, mode: start.mode } : start),
			...(advisor === undefined ? {} : { advisor }),
		});
	}

	/**
	 * The arguments of the profile an Agent was started from, as configured:
	 * what new sessions of it name before `[agents.<cli>]` fills the rest.
	 */
	private agentProfileArgs(agentId: AgentId): readonly string[] {
		const agent = this.coordinator.model.agent(agentId);
		if (agent === undefined) throw new Error(`no Agent ${agentId} is open`);
		const configured = this.configuredProfile(agent.profile.id);
		if (configured === undefined)
			throw new Error(
				`このエージェントを始めたプロファイル ${agent.profile.id} はもう設定にありません`,
			);
		return configured.args;
	}

	/**
	 * The profiles Agent `agentId` can be switched to: every configured
	 * profile of its CLI, its own first marked current, each with what it is
	 * for and what its CLI's plan has left as last read (`profileLeft`, as
	 * `profile list` says it; nothing is asked for this). Another CLI's are
	 * not offered: a session goes on only under the CLI that keeps it.
	 */
	agentProfileChoices(agentId: string): readonly AgentProfileChoice[] {
		const agent = this.cliAgent(agentId);
		// The Orchestrator runs from `[orchestrator]`, not from a profile.
		if (agent.profile.id === ORCHESTRATOR_LAUNCH_ID) return [];
		const kind = agent.profile.kind;
		const now = Date.now();
		return this.config.agentProfiles
			.filter(
				(profile) =>
					profile.kind === kind &&
					(profile.bare === true) === agent.profile.bare &&
					(profile.hidden !== true || profile.id === agent.profile.id),
			)
			.map((profile) => {
				const left = this.profileLeft(profile.id, profile.kind);
				return {
					id: profile.id,
					label: profile.display_name,
					current: profile.id === agent.profile.id,
					...(profile.description === undefined
						? {}
						: { description: profile.description }),
					...((): { left?: string } => {
						const words = profileLeftWords(left, now);
						return words === undefined ? {} : { left: words };
					})(),
				};
			});
	}

	/**
	 * Switch Agent `agentId` to the profile `profileId` of the same CLI:
	 * its CLI started again on the same session from that profile, the
	 * Agent, its pane and its conversation kept (`restart_agent` with a
	 * profile). Everything that refuses it is said here, before anything is
	 * asked or touched: no such profile, a profile of another CLI (a new
	 * Agent is the way to that one), a bare profile for one that is not or
	 * the other way, and a session the new profile's CLI does not keep where
	 * the old one's does. Its session is asked of the CLI's store now, by
	 * its id, never on a draw.
	 */
	private async profileToSwitchTo(
		agentId: string,
		profileId: string,
	): Promise<{ readonly profile: AgentProfile } & TellSwitchedProfile> {
		const agent = this.cliAgent(agentId);
		if (agent.profile.id === ORCHESTRATOR_LAUNCH_ID)
			throw namedFailureAt(
				"agent_profile_unavailable",
				"Orchestrator はプロファイルではなく、設定の Orchestrator にあるモデル・Effort・環境で動くため、プロファイルは切り替えられません。",
			);
		const configured = this.configuredProfile(profileId);
		if (configured === undefined || profileId === ORCHESTRATOR_LAUNCH_ID)
			throw namedFailureAt(
				"agent_profile_unavailable",
				`「${profileId}」というエージェントプロファイルはありません。`,
			);
		if (configured.kind !== agent.profile.kind)
			throw namedFailureAt(
				"agent_profile_unavailable",
				obstacleSaid({
					kind: "profile_cli_mismatch",
					profile: configured.display_name,
					ran: agent.profile.kind,
					runs: configured.kind,
				}),
			);
		if ((configured.bare === true) !== agent.profile.bare)
			throw namedFailureAt(
				"agent_profile_unavailable",
				configured.bare === true
					? `「${configured.display_name}」はツールのない素のセッションのプロファイルで、「${agent.displayName}」の会話はツールを使うため切り替えられません。新しいエージェントを始めてください。`
					: `「${agent.displayName}」はツールのない素のセッションで、「${configured.display_name}」はツールを使うプロファイルのため切り替えられません。新しいエージェントを始めてください。`,
			);
		const workspace = this.coordinator.model.workspaceForAgent(agent.id);
		if (workspace === undefined)
			throw new Error(`the Workspace of ${agent.displayName} is not open`);
		const wiring = this.agentWiring;
		// The session it is in: the conversation's, or the pane's (else the
		// one on record, once the CLI has exited). None yet: it starts afresh.
		const session =
			wiring === undefined || !isFollowedKind(agent.profile.kind)
				? undefined
				: agent.presentation === "gui"
					? await wiring.conversations.session(agent.id)
					: await wiring
							.terminalSession(agent.id)
							.catch(() => this.recordedSessionOf(agent.id));
		// The new profile's model, never the one the session ran on: a
		// resumed Claude session keeps its transcript's model unless
		// `--model` names one, so the profile's own (else `[agents.claude]`'s)
		// is named. A model chosen for the Agent before (`--model`) was a
		// choice over the old profile's and is not carried over.
		const model = switchedModel(
			configured.kind,
			configured.args,
			this.config.agents.claude.model,
		);
		const resolved = await this.profileOn(
			workspace.location,
			profileId,
			[],
			session,
			model === undefined ? undefined : { name: model, chosen: false },
		);
		if (resolved.kind === "failed")
			throw namedFailureAt(resolved.code, resolved.detail);
		if (session !== undefined) {
			// Two profiles of one CLI can keep their sessions in two places
			// (a CODEX_HOME of its own): refused when the new one's store does
			// not have it and the old one's does. Neither having it says
			// nothing (an account's own folder): the CLI is asked at its start.
			const runtime = runtimeFor(workspace.location);
			const folder = workspace.root;
			if (
				!(await sessionPresent(runtime, resolved.profile, folder, session)) &&
				(await sessionPresent(runtime, agent.profile, folder, session))
			)
				throw namedFailureAt(
					"agent_profile_unavailable",
					`「${configured.display_name}」の ${configured.kind} はセッションを別の場所に保存していて、「${agent.displayName}」の会話がそこにないため切り替えられません。そのプロファイルで始めるには新しいエージェントを始めてください。`,
				);
		}
		const dropped = agent.profile.chosenModel;
		return {
			profile: resolved.profile,
			conversation:
				// Opened again by the ACP handshake (`session/resume`), where
				// the CLI offers it: the conversation says when it does not.
				agent.presentation === "gui" &&
				agent.profile.kind !== "claude" &&
				agent.profile.kind !== "codex"
					? "acp"
					: !isFollowedKind(agent.profile.kind)
						? "unfollowed"
						: session === undefined
							? "none"
							: "carried",
			...(model === undefined ? {} : { model }),
			...(dropped === undefined || dropped === model ? {} : { dropped }),
		};
	}

	/**
	 * The person's switch of profile (the agent page's profile picker, the
	 * command line's `agent_profile:<id>`): asked first, on the one sheet,
	 * when the Agent is busy, as Restart Session is.
	 */
	async requestSwitchProfile(
		agentId: string,
		profileId: string,
	): Promise<void> {
		const { profile } = await this.profileToSwitchTo(agentId, profileId);
		this.raiseCloseConfirmation(
			this.outcomeOf(
				await this.dispatchSettled({
					type: "restart_agent",
					agentId: parseAgentId(agentId),
					profile,
				}),
			),
			agentId,
		);
	}

	/**
	 * Carry an Agent on in the other presentation, resuming `session`. A
	 * continue of an Agent that is not idle is a question first
	 * (`Coordinator.askAbout`), and whatever asked cannot draw it: it goes to
	 * the one sheet a stop's question goes to.
	 */
	private async continueAgentIn(
		agentId: AgentId,
		presentation: AgentPresentation,
		session: string | undefined,
	): Promise<void> {
		if (presentation === "tui" && this.apiFallback?.onApi(agentId) === true)
			throw new Error(
				"このエージェントは API キー (Agent SDK のバックエンド) で動いていますが、Claude Code のターミナルはサブスクリプションで動き、いまは使い切っています。サブスクリプションが戻ればターミナルで続けられます。",
			);
		this.raiseCloseConfirmation(
			this.outcomeOf(
				await this.dispatchSettled({
					type: "continue_agent",
					agentId,
					presentation,
					session,
				}),
			),
			agentId,
		);
	}

	/**
	 * The Sidebar row menu's Continue in Terminal / Continue in GUI: the same
	 * act as the Agent pane's corner control used to be, in whichever direction
	 * leaves the Agent's own presentation (the session is found the way
	 * `conversationIpc` finds it).
	 */
	async continueAgentElsewhere(agentId: AgentId): Promise<void> {
		const wiring = this.agentWiring;
		const agent = this.coordinator.model.agent(agentId);
		if (wiring === undefined || agent === undefined)
			throw new Error(`no Agent ${agentId} is open`);
		if (agent.presentation === "gui") {
			await this.continueAgentIn(
				agentId,
				"tui",
				await wiring.conversations.session(agentId),
			);
		} else {
			await this.continueAgentIn(
				agentId,
				"gui",
				await wiring.terminalSession(agentId),
			);
		}
	}

	/** The machine an Agent runs on, which is its Workspace's. */
	private agentMachine(agentId: AgentId): RuntimeId {
		const machine = this.machineOfAgent(agentId);
		if (machine === undefined) throw new Error(`no Agent ${agentId} is open`);
		return machine;
	}

	/**
	 * Carry out where an open was routed: select what it lands in — beside
	 * the Agent that asked, when it was one — and hand the file to that
	 * Workspace's workbench. The sentence it answers with says where, and
	 * why.
	 */
	private async openRouted(
		destination: OpenDestination,
		machine: RuntimeId,
		target: ResolvedPath,
		position: FileSelection | undefined,
		waitMarkerPath: string | undefined,
		before: NavigationSelection,
		reason?: "explicit",
		byAgent = false,
	): Promise<string> {
		const focus = !byAgent;
		if (destination.kind === "scratch") {
			const scratch = this.scratchWorkspace();
			await this.showWorkspacePage(scratch.id, "editor", {
				focus,
				...(reason === undefined ? {} : { reason }),
			});
			this.handToEditor(scratch, target, position, waitMarkerPath, {
				focus,
			});
			this.rememberWaitReturn(waitMarkerPath, before);
			if (focus) this.bringToFront();
			return `${target.path}${at(position)} を Scratch (${scratch.root}) のエディタで開きました: ${because(destination.reason)}`;
		}

		const root = destination.workspace.root;
		// The Workspace's own machine, not the request's. They are the same for
		// the containing rule and can differ for the origin one — a pane on a
		// host naming its window is the case — and the window addressed has to
		// be the one the rule actually chose.
		const workspace = this.workspaceAt(
			root,
			runtimeMachine(destination.workspace.machine),
		);
		// It lands in the Workspace's Editor, at its pane, with the keys in it
		// (`showWorkspacePage`); an Agent of the Orchestrator row's Workspace
		// asking has it there rather than on the board's Editor tab.
		const besideAgent =
			destination.reason === "origin-agent" &&
			!this.isOrchestratorAgent(destination.agentId)
				? this.runningAgent(destination.agentId)
				: undefined;
		await this.showWorkspacePage(workspace.id, "editor", {
			focus,
			...(besideAgent === undefined ? {} : { asker: besideAgent.id }),
			...(reason === undefined ? {} : { reason }),
		});
		this.handToEditor(workspace, target, position, waitMarkerPath, {
			focus,
		});
		this.rememberWaitReturn(waitMarkerPath, before);
		if (focus) this.bringToFront();
		// The Orchestrator row's Workspace shows its Editor in the board's
		// Editor tab (`showWorkspacePage`), which is where `devhub <file>` in
		// its folder — from the Terminal tab's shell, the orchestrator, a link
		// on the board — lands: the screen stays the Orchestrator's. A
		// helper's pane asking still gets the エディタ tab beside it.
		if (
			besideAgent === undefined &&
			workspace.id === this.coordinator.model.orchestratorWorkspaceId
		)
			return `${target.path}${at(position)} を Orchestrator のエディタのタブ (${root}) で開きました: ${because(destination.reason)}`;
		// Named rather than left implicit: the page shown for it is a change
		// to the person's window, and the terminal that caused it is the one
		// place they will see why it happened.
		return `${target.path}${at(position)} を ${root} のワークスペースのエディタで開きました: ${because(destination.reason)}`;
	}

	/**
	 * `editor.open` for an extension: the file, checked like a link's,
	 * handed to the Workspace's Editor at `at`; the エディタ page is shown
	 * (`showWorkspacePage`) only when `reveal`. The person did not ask, so it is no navigation
	 * move.
	 */
	private async openForExtension(
		workspaceId: WorkspaceId,
		path: string,
		at: { readonly line: number; readonly column: number } | undefined,
		reveal: boolean,
		split?: "horizontal" | "vertical" | "tab",
	): Promise<void> {
		const workspace = this.coordinator.model.workspace(workspaceId);
		if (workspace === undefined)
			throw new Error("このファイルのワークスペースはもう開いていません");
		const machine = runtimeIdFor(workspace.location);
		const target = await this.checkLinked(machine, path);
		if (!target.exists)
			throw fileNotFound(
				path,
				await notThereDetail(runtimeById(machine), path, {
					base: workspace.root,
					roots: this.rootsOn(machine),
				}),
			);
		if (reveal)
			await this.showWorkspacePage(workspaceId, "editor", { focus: true });
		this.handToEditor(workspace, target, at, undefined, {
			...(split === undefined ? {} : { split }),
		});
	}

	/**
	 * Hand a file to the Workspace's Editor (`editorHost/opens.ts`), at the
	 * start of `position`: its page opens it, now or once it is ready.
	 * Whoever asks puts the Editor on screen (`showWorkspacePage`).
	 */
	private handToEditor(
		workspace: Workspace,
		target: ResolvedPath,
		position: FileSelection | undefined,
		waitMarkerPath: string | undefined,
		how: {
			readonly split?: "horizontal" | "vertical" | "tab";
			/** False: an Agent's open, which leaves the person's keys where they are. */
			readonly focus?: boolean;
		} = {},
	): void {
		const { split } = how;
		const editors = this.editors;
		if (!editors)
			throw new Error(
				"DevHub のエディタはまだ動いていません。少ししてからやり直してください。",
			);
		editors.open(
			workspace.id,
			{
				path: target.path,
				...(split === undefined ? {} : { split }),
				...(position === undefined
					? {}
					: { line: position.line, column: position.column }),
				wait: waitMarkerPath !== undefined,
				...(how.focus === false ? { focus: false as const } : {}),
			},
			waitMarkerPath,
		);
	}

	/**
	 * Record where a `--wait` open came from, and where it landed.
	 *
	 * Only for `--wait`: an open without one is not a modal session, and a
	 * person who ran plain `devhub <file>` asked to be where the file is and to
	 * stay there. The landing selection is read here, after the open, because
	 * it is what the pop is checked against — see `waitReturn.ts`.
	 */
	private rememberWaitReturn(
		waitMarkerPath: string | undefined,
		before: NavigationSelection,
	): void {
		if (waitMarkerPath === undefined) return;
		this.waitReturns.push(
			waitMarkerPath,
			before,
			this.coordinator.model.selection,
		);
	}

	/**
	 * The CLI says a `--wait` is over: go back to where its open came from.
	 *
	 * The rules are in `waitReturn.ts`; what is left here is the one thing the
	 * model has to answer — whether the workspace or Agent being returned to
	 * still exists. When it does not, nothing is restored, because the model
	 * already moved the selection by its own rule when the thing went away.
	 *
	 * Restoring is the same select-and-reveal an open does, so the keyboard
	 * lands where it lands for every other selection change (`reveal` ->
	 * `focusSurface`). DevHub is deliberately *not* brought to the front: the
	 * editor was closed by somebody already looking at it.
	 */
	async waitEndedFromCli(waitMarkerPath: string): Promise<string> {
		const back = this.waitReturns.take(
			waitMarkerPath,
			this.coordinator.model.selection,
		);
		if (back === undefined) {
			return "待ちが終わりました。DevHub はそのままです。";
		}
		if (!this.contextStillExists(back)) {
			return "待ちが終わりました。前に選んでいたものはもうありません。";
		}
		await this.dispatchAwaiting({
			type: "select_context",
			context: back.context,
		});
		return "待ちが終わりました。DevHub は元の場所に戻りました。";
	}

	private contextStillExists(selection: NavigationSelection): boolean {
		const context = selection.context;
		if (context.kind === "workspace") {
			return (
				this.coordinator.model.workspaces.some(
					(workspace) => workspace.id === context.workspaceId,
				) === true
			);
		}
		if (context.kind === "agent") {
			return this.coordinator.model.agent(context.agentId) !== undefined;
		}
		return true;
	}

	/**
	 * `devhub --version`.
	 *
	 * Two facts, one per line. They come from the running app rather than
	 * from the launcher, because a version read anywhere else is the version
	 * of something else. A source checkout has no commit and says so instead
	 * of printing a blank line.
	 */
	/**
	 * `devhub clipboard copy`, from this Mac or a host (`machine`), and the
	 * pane shims that run it (`docs/clipboard.md`).
	 */
	clipboardWriteFromCli(
		text: string,
		_machine: string | undefined,
	): Promise<void> {
		return this.writeClipboardText(text);
	}

	/** `devhub clipboard paste`: refused from a host with the setting off. */
	clipboardReadFromCli(machine: string | undefined): Promise<string> {
		return this.clipboardText(machine !== undefined && machine !== "local");
	}

	/**
	 * This Mac's clipboard as text, for a program that asked for it: on a
	 * host (`remote`) only while `[terminal] remote_clipboard_read` is on, and
	 * never more than the socket carries (`MAX_CLIPBOARD_BYTES`).
	 */
	private async clipboardText(remote: boolean): Promise<string> {
		if (remote && !this.config.terminal.remoteClipboardRead) {
			throw new Error(
				"ホストからこの Mac のクリップボードを読むのはオフです ([terminal] remote_clipboard_read = false)",
			);
		}
		const text = await electron.clipboard.readText();
		if (Buffer.byteLength(text, "utf8") > MAX_CLIPBOARD_BYTES) {
			throw new Error(
				"この Mac のクリップボードが 16 MiB を超えているので、貼り付けていません",
			);
		}
		return text;
	}

	/**
	 * Put text a program copied on this Mac's clipboard. Text that is there
	 * already is left as it is, with whatever else the clipboard holds beside
	 * it (its HTML, a picture): a paste that went round through a tmux buffer
	 * (`refresh-client -l`, `docs/clipboard.md`) comes back as the same text.
	 */
	private async writeClipboardText(text: string): Promise<void> {
		if ((await electron.clipboard.readText()) === text) return;
		await electron.clipboard.writeText(text);
	}

	versionFromCli(): Promise<string> {
		const { version, commit } = devhubProduct();
		return Promise.resolve(
			[
				`DevHub ${version ?? electron.app.getVersion()}`,
				commit ??
					"コミットなし: この DevHub はソースのチェックアウトからビルドしました",
			].join("\n"),
		);
	}

	/**
	 * `devhub --metrics`.
	 *
	 * The reading is taken here because this is the only object that has both
	 * halves of it: Electron's per-process CPU, which names a workbench
	 * renderer nothing but "renderer", and the model's idea of which workspace
	 * each view is showing. A reading assembled anywhere else would have to
	 * guess at one of the two.
	 *
	 * It reports; it changes nothing and it resets nothing. Two readings a
	 * known time apart are a rate, and that stays true however many people
	 * take one.
	 */
	async metricsFromCli(): Promise<string> {
		// The window's one document: every region DevHub draws is in it.
		const document = shellWindow().window.webContents;
		const views = [
			{
				pid: document.getOSProcessId(),
				id: document.id,
				surfaceKey: "chrome:shell",
				onScreen: true,
			},
		];
		const cpu = process.cpuUsage();
		// A terminal DevHub cannot reach has no clients to report, which is a
		// different sentence from "none are attached" only to a reader who has
		// one — and a reading taken before the runtime is up is the first of
		// those. Anything else the runtime says goes up: a socket that will not
		// answer is a fact about DevHub, and `--metrics` is where facts about
		// DevHub are read.
		const wiring = this.terminalsWiring;
		const localTmux = wiring ? await wiring.local() : undefined;
		const terminalClients = localTmux?.adapterAvailable
			? await localTmux.listClientsUnlocked(
					new CancellationToken(),
					OperationDeadline.in(METRICS_CLIENT_TIMEOUT_MS),
				)
			: [];
		return JSON.stringify(
			metricsReport({
				takenAt: Date.now(),
				uptimeMs: Math.round(process.uptime() * 1000),
				titleBar: shellWindow().titleBar,
				mainProcessCpu: {
					userMs: Math.round(cpu.user / 1000),
					systemMs: Math.round(cpu.system / 1000),
				},
				processMetrics: electron.app.getAppMetrics(),
				views,
				counters: activityCounters.read(),
				terminalClients,
				runtimes: liveRuntimes().map((runtime) => runtime.reading()),
				terminalLauncher: [...this.launcherStatus.values()],
				pendingSweeps: this.sessionSweeper?.pending ?? [],
				repositoryRounds: this.repositoryStatus.rounds(),
				notices: this.notices.reading(),
				roundsLastMinute: (id) => reconcileRounds.lastMinute(id),
			}),
			null,
			2,
		);
	}

	/**
	 * `devhub --agent <profile> -- <args>`.
	 *
	 * The Workspace comes from the *current directory*, by the same ancestor
	 * walk a file uses. An Agent runs in a Workspace — it has a root, a
	 * terminal and a lifetime that belong to one — so a directory that is in no
	 * open Workspace is refused rather than quietly attached to something else.
	 */
	async addAgentFromCli(
		profileId: string,
		args: readonly string[],
		cwd: string,
	): Promise<string> {
		// The profile is checked here rather than left to the resolver, because
		// a name that is not in the config is a typo on a command line, not an
		// operation that failed — and the person needs to be told which names
		// there are, not that an operation could not be completed.
		const configured = this.config.agentProfiles;
		if (!configured.some((profile) => profile.id === profileId)) {
			const known = configured.map((profile) => profile.id).join(", ");
			throw new Error(
				`'${profileId}' というエージェントのプロファイルはありません。設定にあるプロファイル: ${known.length > 0 ? known : "なし"}。`,
			);
		}
		const here = await canonicalise(localRuntime(), cwd);
		// `devhub --agent` is the launcher in this Mac's PATH, so the directory
		// it was run in is a directory here — and a Workspace on a host whose
		// root spells the same thing is a different folder entirely.
		const root = workspaceRootFor(here.path, this.workspaceRoots("local"));
		if (root === undefined) {
			throw new Error(
				`${here.path} は開いている DevHub のワークスペースの中にありません。エージェントにはワークスペースが要るので、先に 'devhub <folder>' でフォルダを開いてください。`,
			);
		}
		const workspace = this.workspaceAt(root, "local");
		await this.dispatchAwaiting({
			type: "create_agent",
			workspaceId: workspace.id,
			profileId: agentProfileId(profileId),
			extraArgs: args,
			// `devhub agent` has no modifier to hold, so it gets the plain
			// arrangement: the Agent, on its own, which is what the person who
			// typed the command asked to see.
		});
		// Creating an Agent selects it, and the request above already said how it
		// should be shown — so there is nothing left for this to choose.
		this.bringToFront();
		const context = this.coordinator.model.selection.context;
		const agent =
			context.kind === "agent"
				? workspace.agents.find((candidate) => candidate.id === context.agentId)
				: undefined;
		return `${agent?.displayName ?? "エージェント"} が ${root} のワークスペースで動いています。`;
	}

	/**
	 * `devhub toolchain -- <cmd>` (`cli/toolchainRun.ts`): the command's
	 * Workspace is the one that contains its current directory on the machine
	 * it runs on, by the ancestor walk a file uses; outside every Workspace is
	 * refused. The directory is then named as the Workspace's toolchain names
	 * it (the container's, when one is attached), and one it does not see is
	 * refused rather than run in the wrong place.
	 */
	async toolchainFromCli(
		request: Extract<ControlRequest, { kind: "toolchain" }>,
		connection: ToolchainConnection,
	): Promise<number> {
		const machine = runtimeMachine(request.machine ?? "local");
		const here = await canonicalise(runtimeById(machine), request.cwd);
		const target = await toolchainTargetFor(
			here.path,
			this.workspaceRoots(machine),
			(root) => toolchainFor(this.workspaceAt(root, machine)),
		);
		return runToolchain(request, target, connection, () => {
			const { port1, port2 } = new electron.MessageChannelMain();
			return { port1, port2 };
		});
	}

	// --- the Orchestrator row (`docs/orchestrator.md`) -------------------------

	/** The board, the escalations and the events, once user data is known. */
	private orchestrator: OrchestratorService | undefined;

	/** The Workspaces' group chats (`main/group/groupService.ts`). */
	private groups: GroupService | undefined;

	/** The group chats, kept beside `state.json`, fed the agents as they stand. */
	private startGroups(): void {
		this.groups = new GroupService(
			{
				agents: () =>
					this.roster().map((agent) => ({
						id: agent.id,
						name: agent.displayName,
						workspaceId: agent.workspaceId,
						status: agent.status,
						presentation: turnReadable(agent) ? "gui" : "tui",
						orchestrators:
							agent.managed ||
							this.coordinator.model.orchestratorAgentId === agent.id ||
							this.isOrchestratorFork(agent.id),
						kind: agent.kind,
						...(agent.written === undefined ? {} : { written: agent.written }),
						...(agent.queued > 0 || agent.inFlight === true
							? { sending: true }
							: {}),
						...(agent.silentSince === undefined
							? {}
							: { silentSince: agent.silentSince }),
						...(agent.contextKey === undefined
							? {}
							: { contextKey: agent.contextKey }),
					})),
				workspaceName: (workspaceId) =>
					this.roster().find((one) => one.workspaceId === workspaceId)
						?.workspaceLabel ??
					(() => {
						const workspace = this.coordinator.model.workspace(
							parseWorkspaceId(workspaceId),
						);
						return workspace === undefined
							? undefined
							: posix.basename(String(workspace.root)) || workspaceId;
					})(),
				transcript: async (agentId) => {
					const wiring = this.agentWiring;
					if (wiring === undefined)
						throw new Error(
							"DevHub のエージェントはまだ動いていません。少ししてからやり直してください。",
						);
					return (
						await (
							await wiring.conversations.of(parseAgentId(agentId))
						).snapshot()
					).transcript;
				},
				queue: (agentId, text, delivered) => {
					const id = agents()?.queueInjection(
						parseAgentId(agentId),
						text,
						"group",
						false,
						false,
						undefined,
						undefined,
						delivered,
					);
					if (id === undefined)
						throw new Error(
							"DevHub のエージェントはまだ動いていません。少ししてからやり直してください。",
						);
					return id;
				},
				withdraw: (agentId, injectionId) => {
					agents()?.cancelInjection(parseAgentId(agentId), injectionId);
				},
				failed: (summary, detail) => {
					console.error(`[devhub] group chat: ${summary}: ${detail}`);
					// An event: each failure is its own, and the log keeps it. The
					// cause is the group's own words.
					this.report({ summary, technical: detail });
				},
				changed: (workspaceId) => {
					this.publishGroup(workspaceId);
				},
				budget: () => this.config.agents.group_budget,
				every: (ms, run) => {
					const timer = setInterval(run, ms);
					return { cancel: () => clearInterval(timer) };
				},
			},
			groupsOnDisk(
				dirname(this.stateStore.path),
				() =>
					new Set(
						this.coordinator.model.workspaces.map((one) => String(one.id)),
					),
			),
		);
	}

	/** Tell a page host's page its Workspace's group chat, if it has a page. */
	private publishGroup(workspaceId: string): void {
		const groups = this.groups;
		if (groups === undefined) return;
		const side = shellWindowIfCreated()?.regions.of("pageHost", workspaceId);
		if (side === undefined || side.isDestroyed()) return;
		side.send(CHANNELS.groupChanged, groups.wire(workspaceId));
	}

	/**
	 * The groups read the agents once per turn of the event loop, however
	 * many projections it sent; the グループ tab on screen is read.
	 */
	private syncGroupsSoon(): void {
		if (this.groupsSyncDue) return;
		this.groupsSyncDue = true;
		setImmediate(() => {
			this.groupsSyncDue = false;
			const groups = this.groups;
			if (groups === undefined) return;
			groups.observe();
			for (const workspaceId of groups.workspaces())
				this.publishGroup(workspaceId);
		});
	}

	private groupsSyncDue = false;

	/** What the person did on a グループ tab. */
	private async groupAct(
		workspaceId: string,
		action: GroupAction,
	): Promise<void> {
		const groups = this.groups;
		if (groups === undefined)
			throw new Error(
				"グループチャットはまだ動いていません。少ししてからやり直してください。",
			);
		switch (action.kind) {
			case "send":
				groups.send(workspaceId, action.text);
				return;
			case "join":
				groups.join(workspaceId, action.agentId);
				return;
			case "leave":
				groups.leave(workspaceId, action.agentId);
				return;
			case "rename":
				groups.rename(workspaceId, action.agentId, action.handle);
				return;
			case "skip":
				groups.skip(workspaceId);
				return;
			case "continue":
				groups.continueHeld(workspaceId, action.by);
				return;
			case "stop":
				groups.stopHeld(workspaceId);
				return;
			case "budget":
				groups.setBudget(workspaceId, action.budget);
				return;
			case "read":
				groups.read(workspaceId);
				return;
			case "open-agent":
				await this.dispatchAwaiting(
					intentFromWire({
						type: "select_context",
						context: { kind: "agent", agentId: action.agentId },
						reason: "explicit",
					}),
				);
				return;
		}
	}
	/** The board last published: what the done Workspaces are read off. */
	private lastBoard:
		| import("../../ipc/contract.js").OrchestratorBoardWire
		| undefined;
	/**
	 * The orchestrator's done Workspaces closed when safe, else marked 要整理
	 * (`autoClose.ts`): there is no 完了 lane.
	 */
	private readonly autoCloser = new AutoCloser({
		done: () => this.doneWorkspaces(),
		close: async (workspace) => {
			const model = this.coordinator.model.workspaces.find(
				(one) => one.id === workspace.id,
			);
			const repository = this.lastRepositoryStatus.workspaces.find(
				(entry) => entry.workspaceId === workspace.id,
			);
			const worktree =
				model !== undefined && closingDeletesWorktree(repository, model.root);
			// What goes with the worktree, said in the log: the agents'
			// leftovers, uncommitted and untracked.
			const discarded =
				worktree && model !== undefined
					? await this.gitCommand(runtimeFor(model.location))
							.then((git) =>
								runGit(git, ["status", "--porcelain"], { cwd: model.root }),
							)
							.then((out) =>
								out
									.split("\n")
									.filter((line) => line.trim().length > 0)
									.map((line) => line.slice(3)),
							)
							.catch(() => [])
					: [];
			const closed = await this.closeWorkspaceFromCli(workspace.id, {
				worktree: worktree ? "remove" : undefined,
				agents: undefined,
				terminals: "close",
				discardUnsaved: true,
			});
			return closed.kind === "closed"
				? { discarded }
				: { problem: closed.questions.map((one) => one.why).join("; ") };
		},
		release: (workspace) => {
			this.releaseWorkspace(this.workspaceIdOf(workspace.id));
		},
		reasons: (reasons) => this.orchestrator?.setTidy(reasons),
		note: (line, event) =>
			this.orchestrator?.noteLine(String(event["type"]), line, event),
		setTimer: (ms, run) => {
			const timer = setTimeout(run, ms);
			return { cancel: () => clearTimeout(timer) };
		},
	});

	/**
	 * The Workspaces nothing holds open, closed (`unheldWorkspaces.ts`): no
	 * agent left in them and not among the person's rows. A done one of the
	 * orchestrator's is the done sweep's (`autoCloser`), closed its way: one
	 * closer for each Workspace.
	 */
	private readonly unheldCloser = new UnheldCloser({
		unheld: () => {
			const done = new Set(this.doneWorkspaces().map((one) => one.id));
			return unheldWorkspaces(this.snapshot()).filter(
				(workspace) =>
					!done.has(workspace.id) &&
					this.coordinator.model.workspaces.find(
						(one) => one.id === workspace.id,
					)?.close.kind !== "running",
			);
		},
		close: async (workspace) => {
			// Its folder stays: nobody asked for a worktree to go.
			const closed = await this.closeWorkspaceFromCli(workspace.id, {
				worktree: "keep",
				agents: undefined,
				terminals: "close",
				discardUnsaved: false,
			});
			return closed.kind === "closed"
				? {}
				: { problem: closed.questions.map((one) => one.why).join("; ") };
		},
		note: (line, failed) => {
			console.log(line);
			if (failed)
				this.sayFailure("ワークスペースを閉じる処理")(new Error(line));
		},
		setTimer: (ms, run) => {
			const timer = setTimeout(run, ms);
			return { cancel: () => clearTimeout(timer) };
		},
	});

	/** After the projection that moved has gone out: see `projectionChanged`. */
	private sweepWorkspacesSoon(): void {
		if (this.workspaceSweepDue) return;
		this.workspaceSweepDue = true;
		setImmediate(() => {
			this.workspaceSweepDue = false;
			this.unheldCloser.observe();
			this.autoCloser.observe();
		});
	}

	private workspaceSweepDue = false;

	/**
	 * A close or a drop's cleanup (docs/orchestrator.md "Completion"): the
	 * task's worktrees — managed Workspaces that are a worktree and hold
	 * only the task's agents, never the person's own folders — checked
	 * first: one with uncommitted or untracked files or unpushed commits
	 * refuses it all (`LeftoverWork`, saying which and what) unless
	 * `discard`, when what is left is discarded with them (said in the
	 * steps; branches and their commits stay). Then the task's other
	 * agents stopped, then those Workspaces closed with their worktrees
	 * removed (their agents stopped with them). The steps done, in words;
	 * a step that fails throws.
	 */
	private async finishTaskWork(
		agentIds: readonly string[],
		discard: boolean,
		keepWorktrees = false,
	): Promise<readonly string[]> {
		const { live, worktrees, kept } = this.taskWorktrees(agentIds);
		// The person's 「タスクを削除」: every agent of it stopped, its
		// worktrees neither read nor removed (their Workspaces close by
		// themselves once nothing holds them, the folder kept).
		if (keepWorktrees) {
			const steps: string[] = [];
			for (const { agent } of live) {
				await stopAsTheRowDoes(this.cliAgent(agent.id), (intent) =>
					this.dispatchAwaiting(intent),
				);
				steps.push(`エージェント ${agent.id} を止めた`);
			}
			for (const workspace of worktrees.values())
				steps.push(`worktree ${workspace.root} は残した`);
			return steps;
		}
		// 1. Nothing is stopped while a worktree holds work, unless it is
		// discarded: each read from git now (`checkTaskWorktrees`), and the
		// close removes it by that reading.
		const read = await checkTaskWorktrees(
			await this.worktreesToRead(worktrees),
			discard,
		);
		const leftovers = [...read.values()].flatMap((one) => one.lines);
		const steps: string[] = [];
		if (leftovers.length > 0)
			steps.push(`残っていた作業を捨てる: ${leftovers.join("; ")}`);
		// 2. Its agents elsewhere stopped (those in its worktrees go with them).
		for (const { agent, workspace } of live) {
			if (worktrees.has(workspace.id)) continue;
			await stopAsTheRowDoes(this.cliAgent(agent.id), (intent) =>
				this.dispatchAwaiting(intent),
			);
			steps.push(`エージェント ${agent.id} を止めた`);
		}
		// 3. Its worktrees removed, their Workspaces closed.
		for (const workspace of worktrees.values()) {
			// Its agents as they are before the close stops them.
			const inside = workspace.agents.map((one) => one.id);
			const closed = await this.closeWorkspaceFromCli(
				workspace.id,
				{
					worktree: "remove",
					agents: "stop",
					terminals: "close",
					// Only what the leftovers listed is discarded: an editor
					// not saved stops the close, said.
					discardUnsaved: false,
				},
				read.get(workspace.root)?.dirty,
			);
			if (closed.kind !== "closed")
				throw new Error(
					`${workspace.root} を閉じられなかった: ${closed.questions.map((one) => one.why).join("; ")}${steps.length === 0 ? "" : ` (済み: ${steps.join("、")})`}`,
				);
			steps.push(
				`worktree ${workspace.root} を削除し、ワークスペースを閉じた${inside.length === 0 ? "" : ` (中のエージェント ${inside.join(", ")} も止めた)`}`,
			);
		}
		// 4. What it left: said, never passed over (statiolake/project-items#341).
		for (const { root, why } of kept.values())
			steps.push(`ワークスペース ${root} は残した (${why})`);
		return steps;
	}

	/** Worktrees `worktrees`, each with the git that reads it. */
	private async worktreesToRead(
		worktrees: ReadonlyMap<
			string,
			{
				readonly root: string;
				readonly location: Parameters<typeof runtimeFor>[0];
			}
		>,
	): Promise<{ root: string; git: GitCommand }[]> {
		const checked: { root: string; git: GitCommand }[] = [];
		for (const workspace of worktrees.values())
			checked.push({
				root: workspace.root,
				git: await this.gitCommand(runtimeFor(workspace.location)),
			});
		return checked;
	}

	/**
	 * What is left in the worktrees a task's cleanup would remove
	 * (`finishTaskWork`'s), read from git now, nothing done: how a cleanup
	 * held at leftovers is read again (the orchestrator's `readLeftovers`).
	 */
	private async readTaskLeftovers(
		agentIds: readonly string[],
	): Promise<readonly string[]> {
		const { worktrees } = this.taskWorktrees(agentIds);
		const read = await checkTaskWorktrees(
			await this.worktreesToRead(worktrees),
			true,
		);
		return [...read.values()].flatMap((one) => one.lines);
	}

	/**
	 * A task's agents as open now, and its worktrees: the managed
	 * Workspaces that are a worktree and hold only the task's agents, never
	 * the person's own folders.
	 */
	private taskWorktrees(agentIds: readonly string[]) {
		const model = this.coordinator.model;
		const ours = new Set(agentIds);
		const live = agentIds.flatMap((id) => {
			const agent = model.agent(parseAgentId(id));
			const workspace =
				agent === undefined ? undefined : model.workspaceForAgent(agent.id);
			return agent === undefined || workspace === undefined
				? []
				: [{ agent, workspace }];
		});
		const worktrees = new Map<string, (typeof live)[number]["workspace"]>();
		// The Workspaces its agents are in that are not removed, and why: said
		// in the cleanup's steps (statiolake/project-items#341).
		const kept = new Map<string, { root: string; why: string }>();
		for (const { workspace } of live) {
			const repository = this.lastRepositoryStatus.workspaces.find(
				(entry) => entry.workspaceId === workspace.id,
			);
			const why = !workspace.managed
				? "マスターのワークスペース"
				: workspace.id === model.scratchWorkspaceId ||
					  workspace.id === model.orchestratorWorkspaceId
					? "DevHub のワークスペース"
					: !closingDeletesWorktree(repository, workspace.root)
						? "worktree ではない"
						: !workspace.agents.every((one) => ours.has(one.id))
							? "ほかのエージェントもいる"
							: undefined;
			if (why === undefined) worktrees.set(workspace.id, workspace);
			else kept.set(workspace.id, { root: workspace.root, why });
		}
		return { live, worktrees, kept };
	}

	/**
	 * A task's worktrees, as its deletion reads them (`taskDeletion.ts`):
	 * those its cleanup removes (`taskWorktrees`: managed Workspaces open
	 * now that are a worktree and hold only its agents), and the folders
	 * its agents ran in whose Workspace has closed since (a stopped member's,
	 * closed by the unheld sweep with the folder kept) — each only when the
	 * folder says itself it is a linked worktree (`readWorktreeFolder`), no
	 * Workspace is open on it, and no other open task's agent ran there.
	 * Nothing is read from git here. Folders not removed, with why.
	 */
	private async taskDeletionWorktrees(taskId: number): Promise<{
		readonly task: Task;
		readonly live: ReturnType<AppController["taskWorktrees"]>["live"];
		/** Open: removed by the cleanup, with their Workspaces. */
		readonly open: readonly {
			readonly root: string;
			readonly runtime: Runtime;
		}[];
		/** Closed: removed here, after the task is dropped. */
		readonly closed: readonly {
			readonly root: string;
			readonly mainWorktree: string;
			readonly runtime: Runtime;
			readonly machine: RuntimeId;
		}[];
		readonly kept: readonly { readonly root: string; readonly why: string }[];
	}> {
		const service = this.requireOrchestrator();
		const task = service.task(taskId);
		if (task === undefined || task.done !== undefined)
			throw new Error(
				`タスク %${String(taskId)} はありません (もう削除されたか、完了しています)。`,
			);
		const { live, worktrees, kept } = this.taskWorktrees(
			task.agents.map((one) => one.agentId),
		);
		const model = this.coordinator.model;
		const open = [...worktrees.values()].map((workspace) => ({
			root: workspace.root,
			runtime: runtimeFor(workspace.location),
		}));
		const keptOut = [...kept.values()];
		const seen = new Set<string>(
			[
				...worktrees.values(),
				...[...kept.keys()].flatMap((id) => {
					const one = model.workspaces.find((w) => w.id === id);
					return one === undefined ? [] : [one];
				}),
			].map(
				(workspace) => `${runtimeIdFor(workspace.location)} ${workspace.root}`,
			),
		);
		const others = service
			.tasks()
			.filter((one) => one.id !== task.id && one.done === undefined);
		const closed: {
			root: string;
			mainWorktree: string;
			runtime: Runtime;
			machine: RuntimeId;
		}[] = [];
		for (const agent of task.agents) {
			const folder = agent.folder;
			if (folder === undefined) continue;
			const machine = (agent.machine ?? "local") as RuntimeId;
			const key = `${machine} ${folder}`;
			if (seen.has(key)) continue;
			seen.add(key);
			if (
				model.workspaces.some(
					(workspace) =>
						workspace.root === folder &&
						runtimeIdFor(workspace.location) === machine,
				)
			) {
				keptOut.push({ root: folder, why: "ワークスペースが開いている" });
				continue;
			}
			const other = others.find((one) =>
				one.agents.some(
					(a) => a.folder === folder && (a.machine ?? "local") === machine,
				),
			);
			if (other !== undefined) {
				keptOut.push({
					root: folder,
					why: `ほかのタスク %${String(other.id)} でも使っている`,
				});
				continue;
			}
			let runtime: Runtime;
			try {
				runtime = runtimeById(machine);
				if (!(await folderIsDirectory(runtime, folder))) continue;
				const read = await readWorktreeFolder(runtime, folder);
				if (read === undefined) {
					keptOut.push({ root: folder, why: "worktree ではない" });
					continue;
				}
				closed.push({
					root: folder,
					mainWorktree: read.mainWorktree,
					runtime,
					machine,
				});
			} catch (error: unknown) {
				keptOut.push({
					root: folder,
					why: `読めなかった: ${failureText(error)}`,
				});
			}
		}
		return { task, live, open, closed, kept: keptOut };
	}

	/**
	 * The worktrees the board's right-click offers to delete with the task
	 * (「タスクとワークツリーを削除」 is offered only when there is one):
	 * their roots, open or closed (`taskDeletionWorktrees`).
	 */
	private async taskWorktreeRoots(taskId: number): Promise<readonly string[]> {
		const { open, closed } = await this.taskDeletionWorktrees(taskId);
		return [...open, ...closed].map((one) => one.root);
	}

	/**
	 * The person's 「タスクを削除」 / 「タスクとワークツリーを削除」
	 * (docs/orchestrator.md, "Deleting a task"): what goes asked first, in
	 * words (`deletionConfirm`), each worktree read from git now; work left
	 * in one to be removed refuses the plain deletion, and only the forced
	 * choice discards it. Then the task dropped through the orchestrator's
	 * one cleanup (`deleteTaskByPerson`: its agents stopped, its open
	 * worktrees removed or kept), then its closed worktrees removed with
	 * `git worktree remove` (`disposeWorktreeFolder`), each read again first.
	 * Branches are never deleted. A failure throws, in words, saying what
	 * was done already.
	 */
	private async deleteTaskFromWindow(
		taskId: number,
		removeWorktrees: boolean,
	): Promise<void> {
		const service = this.requireOrchestrator();
		const { task, live, open, closed, kept } =
			await this.taskDeletionWorktrees(taskId);
		const all = [...open, ...closed];
		if (removeWorktrees && all.length === 0)
			throw new Error(
				`%${String(taskId)}「${task.title}」には削除できるワークツリーがありません。`,
			);
		const read = new Map<string, Awaited<ReturnType<typeof readLeftovers>>>();
		if (removeWorktrees)
			for (const one of all)
				read.set(
					one.root,
					await readLeftovers(await this.gitCommand(one.runtime), one.root),
				);
		const confirm = deletionConfirm({
			task: { id: task.id, title: task.title },
			agents: live.map(
				({ agent }) =>
					task.agents.find((one) => one.agentId === String(agent.id))?.name ??
					String(agent.id),
			),
			removeWorktrees,
			worktrees: all.map((one) => {
				const leftovers = read.get(one.root);
				return {
					root: one.root,
					...(leftovers?.branch === undefined
						? {}
						: { branch: leftovers.branch }),
					changed: leftovers?.changed ?? 0,
					ahead: leftovers?.ahead ?? 0,
				};
			}),
			kept,
		});
		const answer = await this.askInWindow({
			title: "タスクの削除",
			question: `${confirm.message}\n\n${confirm.detail}`,
			rows: confirm.rows,
		});
		if (answer !== confirm.deleteId) return;
		const steps = [
			...(await service.deleteTaskByPerson(task.id, {
				keepWorktrees: !removeWorktrees,
				discard: confirm.discards,
			})),
		];
		if (removeWorktrees) {
			const failed: string[] = [];
			for (const one of closed) {
				try {
					// Read again: what was asked about may have moved since.
					const git = await this.gitCommand(one.runtime);
					const now = await readLeftovers(git, one.root);
					if (holdsWork(now) && !confirm.discards)
						throw new Error(`作業が残っている (${now.lines.join("; ")})`);
					await disposeWorktreeFolder(
						git,
						one.mainWorktree,
						one.root,
						now.dirty && confirm.discards,
					);
					this.state.removed_worktrees = rememberRemovedWorktree(
						this.state.removed_worktrees,
						{
							machine: one.machine,
							repository: one.mainWorktree,
							path: one.root,
							...(now.branch === undefined ? {} : { branch: now.branch }),
						},
					);
					this.saveStateSaid();
					steps.push(`worktree ${one.root} を削除した`);
				} catch (error: unknown) {
					failed.push(`${one.root}: ${failureText(error)}`);
				}
			}
			if (failed.length > 0)
				throw new Error(
					`%${String(task.id)}「${task.title}」は削除しましたが、ワークツリーを削除できませんでした: ${failed.join("; ")}${steps.length === 0 ? "" : ` (済み: ${steps.join("、")})`}`,
				);
		}
		console.log(
			`[devhub] task %${String(task.id)} deleted by the person: ${steps.join("; ")}`,
		);
	}

	/** The managed Workspaces nothing about is open (`laneOf`'s `closed`). */
	private doneWorkspaces(): readonly DoneWorkspace[] {
		const board = this.lastBoard;
		if (board === undefined) return [];
		const snapshot = this.snapshot();
		return orchestratorItems(snapshot, board).flatMap((item) => {
			if (item.kind !== "workspace" || item.lane !== "closed") return [];
			const workspace = item.workspace;
			if (workspace.id === snapshot.scratchWorkspaceId) return [];
			const agents = workspace.agents.filter(
				(agent) => agent.id !== snapshot.orchestratorAgentId,
			);
			const managed = agents.filter((agent) => agent.managed === true);
			const repository = this.lastRepositoryStatus.workspaces.find(
				(entry) => entry.workspaceId === workspace.id,
			);
			return [
				{
					id: workspace.id,
					label: workspace.label,
					pinned: workspace.pinned === true,
					personAgents: agents.length - managed.length,
					managedAgents: managed.length,
					busy: agents.some(
						(agent) =>
							agent.status === "working" ||
							agent.status === "background" ||
							agent.status === "waiting" ||
							agent.controlState.kind !== "running",
					),
					...(closingDeletesWorktree(repository, workspace.root)
						? {
								worktree: {
									...(repository?.branch === undefined
										? {}
										: { branch: repository.branch }),
									...(repository?.ahead === undefined
										? {}
										: { ahead: repository.ahead }),
								},
							}
						: {}),
				},
			];
		});
	}
	private orchestratorSyncing = false;
	/**
	 * While `startOrchestrator` makes its agent: the workspace, and the agents
	 * there were before, so the new one is launched with the orchestrator's
	 * skill before the row has been assigned to it.
	 */
	private orchestratorStarting:
		| { readonly workspaceId: string; readonly before: ReadonlySet<string> }
		| undefined;
	/**
	 * While `startOrchestrator` runs: the folder it opens, so the Workspace
	 * it opens there is the Orchestrator row's from the start, whatever
	 * `[orchestrator] root` says (`orchestratorRootPath`).
	 */
	private orchestratorStartingRoot: string | undefined;
	private orchestratorRootSyncing = false;
	/** `orchestratorRootPath`'s last answer, by what it was asked about. */
	private orchestratorRootCache:
		| { readonly from: string; readonly path: string }
		| undefined;

	/**
	 * The folder whose open Workspace is the Orchestrator row's while no
	 * orchestrator agent is assigned (`AppModel.orchestratorWorkspaceId`): the
	 * one an orchestrator is being started in, else `[orchestrator] root`,
	 * expanded and with its symlinks resolved as a Workspace's root is.
	 */
	private orchestratorRootPath(): string {
		const from = this.orchestratorStartingRoot ?? this.config.orchestrator.root;
		if (this.orchestratorRootCache?.from !== from) {
			const expanded = expandOrchestratorRoot(from);
			let path = expanded;
			try {
				path = realpathSync(expanded);
			} catch {
				// Not there yet: the window's Start makes it, at this path.
			}
			this.orchestratorRootCache = { from, path };
		}
		return this.orchestratorRootCache.path;
	}

	/** The model's orchestrator root follows `orchestratorRootPath`. */
	private syncOrchestratorRoot(): void {
		if (this.orchestratorRootSyncing) return;
		if (this.coordinator.model.orchestratorRoot === this.orchestratorRootPath())
			return;
		// After the projection that showed the difference, as `syncOrchestrator`.
		this.orchestratorRootSyncing = true;
		queueMicrotask(() => {
			this.orchestratorRootSyncing = false;
			const root = this.orchestratorRootPath();
			if (this.coordinator.model.orchestratorRoot === root) return;
			this.coordinator.dispatchUser({
				intentId: parseIntentId(randomUUID()),
				operationId: this.freshOperationId(),
				intent: { type: "orchestrator_root_resolved", root },
			});
			this.drain();
		});
	}

	/**
	 * What a session launched now is for, as `DEVHUB_CONTEXT`
	 * (`orchestrator/sessionContext.ts`): the router; a handler, from its
	 * delivery (said by its start while it is being made, then the running
	 * fork's); an agent being made, what its creator said
	 * (`creatingAgent`); else a member, from the open task it is bound to
	 * (a relaunch). Else none.
	 *
	 * Read while the agent launches, before it is in the model (its launch
	 * puts it there), so nothing here may look for it among the model's
	 * agents: the router and its forks were launched with no context and no
	 * charter that way (the sim's F5).
	 */
	private sessionContextOf(agentId: string): string | undefined {
		if (this.isOrchestratorAgent(agentId))
			return formatContext({ role: "router" });
		const created = this.agentCreations.of(agentId);
		if (this.isOrchestratorFork(agentId)) {
			const context =
				this.orchestrator?.forkContext(agentId) ?? created?.context;
			// Every delivery's start says what its fork is for.
			if (context === undefined)
				console.warn(
					`[devhub] orchestrator fork ${agentId} launches with no DEVHUB_CONTEXT: its delivery said none`,
				);
			return context === undefined ? undefined : formatContext(context);
		}
		if (created?.context !== undefined) return formatContext(created.context);
		const task = this.orchestrator
			?.tasks()
			.find(
				(one) =>
					one.done === undefined &&
					one.agents.some((a) => a.agentId === agentId),
			);
		return task === undefined ? undefined : formatContext(memberContext(task));
	}

	/** Whether `agentId` is (or is being started as) the orchestrator agent. */
	private isOrchestratorAgent(agentId: string): boolean {
		return isOrchestratorAgent(agentId, {
			assigned: this.orchestrator?.orchestratorAgentId,
			starting: this.orchestratorStarting,
			agentsIn: (workspaceId) => this.agentsLaunchingOrIn(workspaceId),
		});
	}

	/**
	 * The agents of a Workspace, those launching there included: one
	 * launching is in the model only once its launch is done.
	 */
	private agentsLaunchingOrIn(workspaceId: string): readonly string[] {
		return [
			...(this.coordinator.model.workspaces
				.find((workspace) => workspace.id === workspaceId)
				?.agents.map((agent) => agent.id) ?? []),
			...this.coordinator
				.launches()
				.filter((launch) => launch.workspaceId === workspaceId)
				.map((launch) => String(launch.agentId)),
		];
	}

	// --- forks of the orchestrator's session (`orchestrator/forks.ts`) ------

	/** The fork agents DevHub made, while their rows are open. */
	private readonly orchestratorForkIds = new Set<string>();
	/**
	 * While a fork is being created: its Workspace and the agents there were
	 * before, so the new one is launched with the orchestrator's skill.
	 */
	private orchestratorForkStarting:
		| {
				readonly workspaceId: string;
				readonly before: ReadonlySet<string>;
				/** A fresh session's charter (the gate checker's), not a fork. */
				readonly fresh: "gate" | undefined;
		  }
		| undefined;
	/**
	 * The fresh sessions DevHub started (the gate checkers):
	 * their charter is their role's, not the `fork` one.
	 */
	private readonly orchestratorFreshIds = new Map<string, "gate">();
	/** The charter role of `agentId` when it is (or is being started as) a fresh session. */
	private orchestratorFreshRole(agentId: string): "gate" | undefined {
		const known = this.orchestratorFreshIds.get(agentId);
		if (known !== undefined) return known;
		const starting = this.orchestratorForkStarting?.fresh;
		return starting !== undefined && this.isOrchestratorFork(agentId)
			? starting
			: undefined;
	}
	/**
	 * The agents whose launch waits on the person's trust answer now (the
	 * trust sheet is up): not in the model yet. Each with the task its start
	 * said it is for (`creatingAgent`) and its Workspace's folder.
	 */
	private startsAwaitingTrust(): readonly {
		readonly workspaceId: string;
		readonly agentId: string;
		readonly profileId: string;
		readonly name: string | undefined;
		readonly task?: number;
		readonly folder: string;
	}[] {
		if (this.trustBroker.current() === undefined) return [];
		return this.coordinator.launches().map((launch) => {
			const task = this.agentCreations.of(String(launch.agentId))?.context
				?.task;
			return {
				workspaceId: String(launch.workspaceId),
				agentId: String(launch.agentId),
				profileId: String(launch.profileId),
				name: launch.name,
				...(task === undefined ? {} : { task }),
				folder:
					this.coordinator.model.workspaces.find(
						(one) => one.id === launch.workspaceId,
					)?.root ?? String(launch.workspaceId),
			};
		});
	}

	/** One agent created at a time, each saying what it is for (`agentCreations.ts`). */
	private readonly agentCreations = new AgentCreations(() =>
		this.modelOrLaunchingAgentIds(),
	);

	/**
	 * Start an Agent as `agent new` names it, without selecting it: its id
	 * once it is in the model. `placed`: its place is being made in its
	 * Workspace's tree by whoever asked (`pane split --kind agent`).
	 */
	private startAgent(
		workspaceId: string,
		start: AgentStart & { readonly profile: string },
		placed: boolean,
		context?: SessionContext,
	): Promise<string> {
		return this.creatingAgent(async () => {
			const before = this.modelAgentIds();
			await this.dispatchAwaiting({
				type: "create_agent",
				workspaceId: this.workspaceIdOf(workspaceId),
				profileId: agentProfileId(start.profile),
				focus: "none",
				// `agent new --model`: chosen.
				...(start.model === undefined
					? {}
					: { model: { name: start.model, chosen: true } }),
				...(start.name === undefined ? {} : { name: start.name }),
				...(start.resume === undefined ? {} : { resume: start.resume }),
				...(placed ? { placed: true as const } : {}),
			});
			const created = this.coordinator.model.workspaces
				.flatMap((workspace) => workspace.agents)
				.find((agent) => !before.has(agent.id))?.id;
			if (created === undefined)
				throw new Error("DevHub はエージェントを始めませんでした。");
			return created;
		}, context);
	}

	private creatingAgent<T>(
		create: () => Promise<T>,
		context?: SessionContext,
	): Promise<T> {
		return this.agentCreations.run(create, context);
	}

	/** Each fork's source: the orchestrator's session it was made from. */
	private readonly orchestratorForkSources = new Map<string, string>();

	/** Whether `agentId` is (or is being started as) a fork of the orchestrator. */
	private isOrchestratorFork(agentId: string): boolean {
		if (this.orchestratorForkIds.has(agentId)) return true;
		const starting = this.orchestratorForkStarting;
		return (
			starting !== undefined &&
			!starting.before.has(agentId) &&
			this.agentsLaunchingOrIn(starting.workspaceId).includes(agentId)
		);
	}

	/**
	 * The session the orchestrator agent runs now: a GUI one's conversation
	 * says it; a terminal one's is found from its processes.
	 */
	private async orchestratorSession(agentId: string): Promise<string> {
		const wiring = this.agentWiring;
		const agent = this.cliAgent(agentId);
		if (wiring === undefined)
			throw new Error(
				"DevHub のエージェントはまだ動いていません。少ししてからやり直してください。",
			);
		if (agent.presentation === "gui") {
			const { transcript } = await (
				await wiring.conversations.of(agent.id)
			).snapshot();
			const session = transcript.session.sessionId;
			// A launch: the CLI names its session once it is sent something.
			if (session === undefined)
				throw new NoRouterSession("リーダーにはまだセッションがありません");
			return session;
		}
		return wiring.terminalSession(agent.id);
	}

	/** How the service forks the orchestrator's session for a delivery. */
	private orchestratorForkPorts(): NonNullable<
		ConstructorParameters<typeof OrchestratorService>[0]["forks"]
	> {
		return {
			problem: (agentId) => {
				const agent = this.coordinator.model.agent(parseAgentId(agentId));
				if (agent === undefined)
					return "リーダーのエージェントが開いていません";
				if (agent.profile.kind !== "claude")
					return `${agent.profile.kind} のリーダーには DevHub が fork できるセッションがありません (fork できるのは Claude の --fork-session だけです)`;
				const workspace = this.coordinator.model.workspaceForAgent(agent.id);
				if (workspace?.location.kind !== "local")
					return "リーダーはこの Mac で動いていません";
				return undefined;
			},
			start: (request) => {
				// A fork's first message carries the person's
				// grant (`orchestratorPermissions.ts`).
				return this.creatingAgent(
					() =>
						this.startOrchestratorFork({
							...request,
							text: withGrant(
								request.text,
								this.config.orchestrator.permissions,
							),
						}),
					request.context,
				);
			},
			finished: async (forkId) => {
				const wiring = this.agentWiring;
				if (wiring === undefined)
					throw new Error(
						"DevHub のエージェントはまだ動いていません。少ししてからやり直してください。",
					);
				const { transcript } = await (
					await wiring.conversations.of(parseAgentId(forkId))
				).snapshot();
				// A fork never goes on in the session it was made from.
				const source = this.orchestratorForkSources.get(forkId);
				if (
					source !== undefined &&
					transcript.session.sessionId !== undefined &&
					transcript.session.sessionId === source
				)
					throw new Error(
						`fork がリーダー自身のセッション ${source} で動きました (その写しではなく)`,
					);
				return forkTurnOf(transcript.entries);
			},
			// The fork's own turn, as its row says it: the call it runs, else its
			// last line.
			activity: async (forkId) => {
				const wiring = this.agentWiring;
				if (wiring === undefined) return undefined;
				const { transcript } = await (
					await wiring.conversations.of(parseAgentId(forkId))
				).snapshot();
				return forkActivity(transcript.entries);
			},
			close: (forkId) => {
				this.closeOwnSession(forkId);
			},
		};
	}

	/**
	 * A GUI agent in the orchestrator's Workspace, on its profile and model,
	 * forking its session (`forkArgs`): labelled, with `text` queued as its
	 * first message. Its id.
	 */
	private async startOrchestratorFork(request: {
		readonly orchestratorId: string;
		readonly label: string;
		readonly text: string;
		/** The person's pictures the delivery carries: the first message's image blocks. */
		readonly pictures: readonly string[];
		/** The purpose it runs on (`deliveryPurpose`: `gate_checker`); absent: the orchestrator's own. */
		readonly purpose?: string;
	}): Promise<string> {
		const orchestrator = this.cliAgent(request.orchestratorId);
		const workspace = this.coordinator.model.workspaceForAgent(orchestrator.id);
		if (workspace === undefined)
			throw new Error("リーダーのワークスペースが開いていません");
		// A purpose's profile brings its own kind, model, effort and env; the
		// orchestrator's own launch, `[orchestrator] model` / `effort`.
		// Picked now, at this start: a running handler is never moved.
		let picked: ConfiguredAgentProfile | undefined;
		if (
			request.purpose !== undefined &&
			PURPOSES.includes(request.purpose as Purpose)
		) {
			await this.refreshProfileUsability();
			const pick = this.pickPurpose(request.purpose as Purpose);
			if (pick.kind === "exhausted") {
				throw new PurposesExhausted(
					`no profile of ${request.purpose} (or its fallbacks) is usable: ${pick.skipped.map((one) => `${one.profile} (${one.unusable.why})`).join(", ")}`,
					pick.until,
					pick.skipped.map((one) => ({
						profile: one.profile,
						...one.unusable,
					})),
				);
			}
			if (pick.kind === "profile")
				picked = this.configuredProfile(pick.profile);
		}
		// A gate check is a fresh, short session on its own profile (any
		// kind); every other delivery forks the router on its own model.
		const fresh = isGateCheck(request.purpose) ? ("gate" as const) : undefined;
		const gate = fresh !== undefined;
		const profileId =
			picked === undefined
				? orchestrator.profile.id
				: agentProfileId(picked.id);
		if (profileId === undefined)
			throw new Error("リーダーはプロファイルから始めていません");
		// A fork resumes the router's session.
		const session = gate
			? undefined
			: await this.orchestratorSession(orchestrator.id);
		if (
			session !== undefined &&
			orchestrator.profile.kind === "claude" &&
			!(await claudeSessionPresent(
				localRuntime(),
				orchestrator.profile,
				workspace.root,
				session,
			))
		)
			throw new NoRouterSession(
				`リーダーのセッション ${session} のファイルが Claude にありません`,
			);
		// A purpose's profile: its own arguments say its model and effort.
		// Else `[orchestrator] model` / `effort` (the router's own), else the
		// model the router runs on.
		const model =
			picked !== undefined
				? undefined
				: (this.config.orchestrator.model ??
					this.sessionMeta.modelOf(orchestrator));
		const args =
			session === undefined
				? []
				: deliveryArgs(
						session,
						picked !== undefined ? undefined : this.config.orchestrator.effort,
						orchestrator.profile.kind === "codex" ? "codex" : "claude",
					);
		if (session !== undefined && !forksSession(args))
			throw new Error(
				"fork の引数がリーダー自身のセッションを再開してしまいます",
			);
		const before = this.modelOrLaunchingAgentIds();
		this.orchestratorForkStarting = {
			workspaceId: workspace.id,
			before,
			fresh,
		};
		return startOwnSession({
			create: async () => {
				let forkId: string | undefined;
				try {
					await this.dispatchAwaiting({
						type: "create_agent",
						workspaceId: workspace.id,
						profileId,
						extraArgs: args,
						focus: "none",
						agentPresentation: "gui",
						// The orchestrator's setting or its own session's: carried on,
						// not chosen for this fork.
						...(model === undefined
							? {}
							: { model: { name: model, chosen: false } }),
					});
					forkId = this.coordinator.model.workspaces
						.flatMap((one) => one.agents)
						.find((agent) => !before.has(agent.id))?.id;
					if (forkId !== undefined) {
						this.orchestratorForkIds.add(forkId);
						if (fresh !== undefined)
							this.orchestratorFreshIds.set(forkId, fresh);
						if (session !== undefined)
							this.orchestratorForkSources.set(forkId, session);
					}
				} finally {
					this.orchestratorForkStarting = undefined;
				}
				if (forkId === undefined)
					throw new Error("DevHub は fork を始めませんでした");
				return forkId;
			},
			hold: (forkId) => this.ownSessionsHeld.add(forkId),
			mark: (forkId) =>
				this.markOwnSession(forkId, gate ? "gate_checker" : "delivery"),
			setup: async (forkId) => {
				const id = parseAgentId(forkId);
				await this.dispatchAwaiting({
					type: "rename_agent",
					agentId: id,
					displayName: request.label,
				});
				await this.dispatchAwaiting({
					type: "set_agent_meta",
					agentId: id,
					key: "parent",
					value: orchestrator.id,
				});
				if (
					agents()?.queueInjection(
						id,
						request.text,
						"orchestrator",
						false,
						false,
						undefined,
						request.pictures,
					) === undefined
				)
					throw new Error(
						"DevHub のエージェントはまだ動いていません。少ししてからやり直してください。",
					);
			},
			close: (forkId) => {
				this.closeOwnSession(forkId);
			},
		});
	}

	/**
	 * The orchestrator's folder on this Mac: the running orchestrator's
	 * Workspace, else `[orchestrator] root` — the folder it would start in.
	 */
	private orchestratorFolder(): string | undefined {
		const agentId = this.orchestrator?.orchestratorAgentId;
		const workspace =
			agentId === undefined
				? undefined
				: this.coordinator.model.workspaceForAgent(parseAgentId(agentId));
		if (workspace !== undefined && workspace.location.kind === "local")
			return workspace.root;
		const root = this.config.orchestrator.root;
		return root === undefined ? undefined : expandOrchestratorRoot(root);
	}

	/**
	 * What an escalation's relative paths are relative to: its workspace,
	 * else its first agent's, else the orchestrator's folder.
	 */
	private escalationBase(agents: readonly string[]): string | undefined {
		const model = this.coordinator.model;
		const workspace = agents
			.map((id) => model.workspaceForAgent(parseAgentId(id)))
			.find((one) => one !== undefined && one.location.kind === "local");
		return workspace?.root ?? this.orchestratorFolder();
	}

	/**
	 * The body with the local images it names copied into the escalation's
	 * own folder and pointed at (`orchestrator/escalationFiles.ts`), from
	 * the open Workspaces or the orchestrator's folder only.
	 */
	private withEscalationFiles(
		markdown: string,
		id: number,
		agents: readonly string[],
		attachments: readonly AttachmentFile[] = [],
	): string {
		if (this.userDataPath === undefined) return markdown;
		const roots = this.coordinator.model.workspaces
			.filter((one) => one.location.kind === "local")
			.map((one) => one.root as string);
		const orchestratorRoot = this.orchestratorFolder();
		const storeRoot = join(this.userDataPath, "devhub", "escalations");
		// `--attach`: the bytes the command sent, from whichever machine it
		// ran on, placed where the body names them, else under it
		// (`orchestrator/attachments.ts`). First, so a name it holds is not
		// looked up among the Workspace's files.
		const placed = placeEscalationAttachments(
			markdown,
			join(storeRoot, String(id)),
			attachments,
		);
		return importEscalationFiles(placed, {
			storeRoot,
			id,
			baseDir: this.escalationBase(agents),
			allowedRoots:
				orchestratorRoot === undefined ? roots : [...roots, orchestratorRoot],
		}).markdown;
	}

	/** How many files escalation `id`'s folder holds (its attachments): none read. */
	private escalationFileCount(id: number): number {
		if (this.userDataPath === undefined) return 0;
		try {
			return readdirSync(
				join(this.userDataPath, "devhub", "escalations", String(id)),
			).length;
		} catch (error: unknown) {
			// No folder: nothing was attached.
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
			throw error;
		}
	}

	/**
	 * A `devhub:file` link, clicked (`model/devhubLink.ts`): the file, on the
	 * machine of the Workspace the page found holding it, opened in that
	 * Workspace's workbench the way \`devhub <file>\` opens one — an explicit
	 * move, so the Workspace is a place in Back and Forward at once. The
	 * Workspace must hold it: a link cannot open a file anywhere else.
	 */
	private async openLinkedFile(
		workspaceId: unknown,
		path: unknown,
		range: unknown,
	): Promise<void> {
		if (typeof path !== "string" || !path.startsWith("/"))
			throw new Error(`${JSON.stringify(path)} は開けるファイルではありません`);
		const workspace = this.coordinator.model.workspaces.find(
			(one) => one.id === workspaceId,
		);
		if (workspace === undefined)
			throw new Error("このファイルのワークスペースはもう開いていません");
		const machine = runtimeIdFor(workspace.location);
		const target = await this.checkLinked(machine, path);
		if (!target.exists)
			throw fileNotFound(
				path,
				await notThereDetail(runtimeById(machine), path, {
					base: workspace.root,
					roots: this.rootsOn(machine),
				}),
			);
		if (target.isDirectory)
			throw fileNotFound(
				target.path,
				`${target.path} はフォルダです。開けるファイルではありません。`,
			);
		const routable = this.routableWorkspaces().find(
			(one) => one.workspaceId === workspace.id,
		);
		if (
			routable === undefined ||
			workspaceRootFor(target.path, [routable.root]) === undefined
		)
			throw new Error(`${target.path} is not in ${workspace.root}`);
		// Beside one of the Workspace's Agents, the extension that holds
		// file links is asked first; it takes the link or passes it on to the
		// Editor.
		const context = this.coordinator.model.selection.context;
		if (
			context.kind === "agent" &&
			!this.isOrchestratorAgent(context.agentId) &&
			this.coordinator.model.workspaceForAgent(context.agentId)?.id ===
				workspace.id &&
			(await this.extensionHosts?.offerFile(
				workspace.id,
				target.path,
				fileSelection(range)?.line,
			)) === true
		)
			return;
		await this.openRouted(
			{ kind: "workspace", workspace: routable, reason: "containing" },
			machine,
			target,
			fileSelection(range),
			undefined,
			this.coordinator.model.selection,
			"explicit",
		);
	}

	/**
	 * The open Agent whose CLI is running `session` (its id, or a unique
	 * prefix of 4+ characters), if one is: what a `devhub:session` link shows.
	 */
	private async agentRunningSession(
		session: string,
	): Promise<string | undefined> {
		const agents = this.coordinator.model.workspaces.flatMap(
			(workspace) => workspace.agents,
		);
		const running = await Promise.all(
			agents.map(async (agent) => ({
				id: agent.id,
				session: await this.sessionAtClose(agent.id),
			})),
		);
		const exact = running.find((one) => one.session === session);
		if (exact !== undefined) return exact.id;
		if (session.length < 4) return undefined;
		const prefixed = running.filter((one) => one.session?.startsWith(session));
		return prefixed.length === 1 ? prefixed[0]!.id : undefined;
	}

	/**
	 * A file an escalation names that no open Workspace holds: opened in the
	 * Editor of the Orchestrator row's Workspace, opened first (unselected)
	 * when there is none, on its board (`showOrchestratorEditor`), as a deliberate
	 * move (a place in Back and Forward at once). On this Mac only: an escalation's paths are
	 * resolved here.
	 */
	private async openOrchestratorFile(
		path: unknown,
		range: unknown,
	): Promise<void> {
		if (typeof path !== "string" || !path.startsWith("/"))
			throw new Error(`${JSON.stringify(path)} は開けるファイルではありません`);
		const machine = runtimeMachine("local");
		const target = await this.checkLinked(machine, path);
		if (!target.exists)
			throw fileNotFound(
				path,
				await notThereDetail(runtimeById(machine), path, {
					roots: this.rootsOn(machine),
				}),
			);
		if (target.isDirectory)
			throw fileNotFound(
				target.path,
				`${target.path} はフォルダです。開けるファイルではありません。`,
			);
		const workspaceId = await this.openOrchestratorWorkspace();
		const workspace = this.coordinator.model.workspaces.find(
			(one) => one.id === workspaceId,
		);
		if (workspace === undefined)
			throw new Error("リーダーのフォルダはもう開いていません");
		await this.showWorkspacePage(workspaceId, "editor", {
			focus: true,
			reason: "explicit",
		});
		this.handToEditor(workspace, target, fileSelection(range), undefined);
		this.bringToFront();
	}

	private startOrchestratorService(userDataPath: string): void {
		const { store, refused, migrated } = TaskStore.load(
			join(userDataPath, "devhub"),
		);
		if (refused !== undefined) {
			console.error(`[devhub] ${refused}`);
			this.report(
				this.noticeOf(
					errorWire(new Error(refused), "Orchestrator のタスクの読み込み"),
				),
			);
		}
		// A line each: what a conversion changed, and every thing it dropped.
		for (const line of migrated ?? []) console.warn(`[devhub] tasks: ${line}`);
		this.orchestrator = new OrchestratorService({
			store,
			// DevHub's own failures: level-triggered on the アプリ内通知, with
			// 再試行 where it can be tried again.
			report: (key, failure) => {
				const retry = failure.retry;
				this.report({
					key,
					summary: failure.summary,
					...(failure.detail === undefined ? {} : { detail: failure.detail }),
					...(retry === undefined ? {} : { actions: [retryAction(retry)] }),
				});
			},
			resolve: (key) => {
				this.resolve(key);
			},
			// A trouble: on the desktop at once, as an escalation shown is;
			// its click opens its task.
			troubleRaised: (report) => {
				if (!this.notifierSettings().enabled) return;
				this.showNotification(
					{
						title: `${troubleMark(report.id)}${report.blocking ? " (タスクを止めている)" : ""}`,
						body: report.title,
						sound: this.notifierSettings().sound,
					},
					() => {
						this.openDevhubUrl(
							formatDevhubLink({ kind: "task", id: report.taskId }),
						).catch((error: unknown) => {
							this.noteFailure(error);
						});
					},
				);
			},
			// The model's Workspaces, read directly: no snapshot per lookup.
			workspaceAt: (machine, folder) =>
				this.coordinator.model.workspaces.find(
					(one) =>
						(one.location.kind === "ssh"
							? `ssh:${one.location.host}`
							: "local") === machine &&
						one.root.replace(/\/+$/u, "") === folder.replace(/\/+$/u, ""),
				)?.id,
			agents: () => this.liveAgents(),
			sessionsRead: () => this.sessionsSwept,
			startsAwaitingTrust: () => this.startsAwaitingTrust(),
			settings: () => this.config.orchestrator,
			startProblem: () => this.orchestratorStartProblem(),
			// No `mode`: off, as every launch starts (`mode.ts`).
			// An automatic switch says why, quietly: a notice that hides by
			// itself and stays in the notification history, taken down when saving
			// ends or the person chooses.
			modeChanged: (change, auto) => {
				const notice = savingNotice(change);
				if (auto === undefined || notice === undefined)
					this.resolve(ORCHESTRATOR_SAVING_CONDITION);
				else
					this.report({
						key: ORCHESTRATOR_SAVING_CONDITION,
						summary: notice,
						level: "info",
					});
			},
			forks: this.orchestratorForkPorts(),
			finishTaskWork: (task) =>
				this.finishTaskWork(
					task.agentIds,
					task.discard === true,
					task.keepWorktrees === true,
				),
			readLeftovers: (task) => this.readTaskLeftovers(task.agentIds),
			// The person's answer to a `browser_handover`: the member's
			// `browser ask` declined with their words.
			declineBrowserAsk: (agentId, since, words) =>
				this.browsers?.declineAsk(agentId, since, words) ?? false,
			// An orchestrated agent's question tool declined with the
			// orchestrator's words (statiolake/project-items#373).
			declineQuestion: async (agentId, request, words) => {
				const conversation = await this.tellPorts().conversation(agentId);
				if (conversation === undefined)
					throw new Error(`${agentId} has no conversation DevHub reads`);
				const open = conversation.requests().find((one) => one.id === request);
				const answer =
					open === undefined ? undefined : declineQuestions(open, words);
				if (answer === undefined) return false;
				await conversation.answer(request, answer);
				return true;
			},
			// A member stopped at a usage limit: the orchestrator resumes it
			// through `max_running`, so its own resume is called off.
			cancelLimitResume: (agentId) => {
				const agent = this.coordinator.model.agent(parseAgentId(agentId));
				if (agent === undefined || this.agentWiring === undefined) return;
				void this.agentWiring.conversations
					.of(agent.id)
					.then((conversation) => conversation.cancelLimitResume())
					.catch(
						this.sayFailure(
							`${agent.displayName} の使用上限後の再開を取り消す処理`,
						),
					);
			},
			closeAgent: async (agentId) => {
				await stopAsTheRowDoes(this.cliAgent(agentId), (intent) =>
					this.dispatchAwaiting(intent),
				);
			},
			// A stopped member's 「再試行」, as the agent's own failure notice
			// does it (`agentFailureNotice`): followed again where its machine
			// failed DevHub (`retryable`), else its CLI started again on the
			// session, going on with the stopped turn (`restart`). Nothing to
			// ask first: a stopped CLI runs nothing.
			retryAgent: async (agentId) => {
				const wiring = this.agentWiring;
				if (wiring === undefined)
					throw new Error(
						"DevHub のエージェントはまだ動いていません。少ししてからやり直してください。",
					);
				const conversation = await wiring.conversations.of(
					parseAgentId(agentId),
				);
				await (conversation.facts().observation.failure?.retryable === true
					? conversation.followAgain()
					: conversation.restart());
			},
			// A managed agent's permission prompt or question, answered on the board: the
			// same command the person's answer in its conversation sends.
			// The person's pictures with their words, kept once in the folder
			// of what they are about (`orchestrator/personPictures.ts`).
			keepPictures: (subject, prefix, pictures) => {
				if (this.userDataPath === undefined)
					throw new Error(
						"画像を置くフォルダはまだ動いていません。少ししてからやり直してください。",
					);
				return keepPictures(
					pictureFolder(join(this.userDataPath, "devhub"), subject),
					prefix,
					pictures,
				);
			},
			// A closed task's and a let-go escalation's folders go with them.
			releaseFolders: (held) => {
				if (this.userDataPath === undefined) return;
				const removed = releaseFolders(join(this.userDataPath, "devhub"), held);
				if (removed.length > 0)
					console.log(
						`[devhub] orchestrator: let go of ${String(removed.length)} folder(s) of closed tasks and escalations: ${removed.join(", ")}`,
					);
			},
			// Settled when the agent's CLI took the words, with the write's
			// receipt (or never will).
			deliver: (agentId, text, pictures, origin = "event") =>
				new Promise<Taken | false>((settle) => {
					const queued = agents()?.queueInjection(
						parseAgentId(agentId),
						text,
						origin,
						false,
						false,
						undefined,
						pictures,
						(result) => {
							settle(
								result.kind === "failed"
									? false
									: result.kind === "written"
										? { written: result.written }
										: {},
							);
						},
					);
					if (queued === undefined) {
						console.error(
							"[devhub] an orchestrator event could not be queued: the agents are not running yet",
						);
						settle(false);
					}
				}),
			readCard: (url) => this.githubItems.readNow(url),
			writeBlockedBy: (changes) => this.githubItems.writeBlockedBy(changes),
			blockedByProblem: () => this.githubItems.blockedByProblem(),
			invariant: () => ({
				items: this.githubItems.items(),
				cards: this.githubItems.onDemandItems(),
				agents: this.invariantAgents(),
				...(() => {
					const due = this.githubItems.due();
					return due === undefined ? {} : { due };
				})(),
			}),
			publish: (board) => {
				this.send(CHANNELS.orchestratorBoardChanged, board);
				this.escalationNotifier.observe(board);
				// What is done may have moved: closed when safe, else 要整理.
				this.lastBoard = board;
				this.autoCloser.observe();
				// The escalation being read may have been retitled.
				this.refreshWindowTitle();
				// An escalation gone from it may be all Back had left to go to.
				this.sendSnapshot(this.snapshot());
			},
			github: () => {
				const state = this.githubItems.state();
				const boards = state.projects;
				const now = Date.now();
				const apis = readGitHubApis(now);
				const rest = gitHubRest.state();
				return {
					state: state.mode,
					...(state.lastAt === undefined ? {} : { lastAt: state.lastAt }),
					...(state.lastOutcome === undefined
						? {}
						: { lastOutcome: state.lastOutcome }),
					...(state.nextAt === undefined || state.mode !== "active"
						? {}
						: { nextAt: state.nextAt }),
					...(state.restPoll === undefined ? {} : { restPoll: state.restPoll }),
					// Raw times: what is stale is judged when it is shown
					// (`model/githubBudget.ts`), not when this was published.
					apis: {
						rest: {
							...apis.rest,
							...(rest.pausedUntil === undefined
								? {}
								: {
										backoffUntil: rest.pausedUntil,
										...(rest.pausedWhy === undefined
											? {}
											: { backoffWhy: rest.pausedWhy }),
									}),
						},
						graphql: apis.graphql,
					},
					...(state.assigned === undefined ? {} : { assigned: state.assigned }),
					boards,
					...(state.problem === undefined ? {} : { problem: state.problem }),
					...(state.problemAt === undefined
						? {}
						: { problemAt: state.problemAt }),
					...(state.reading === undefined ? {} : { reading: state.reading }),
				};
			},
			setTimer: (ms, run) => {
				const timer = setTimeout(run, ms);
				return { cancel: () => clearTimeout(timer) };
			},
			log: (line) => console.log(line),
			// The person's instruction for a member at work: its turn
			// interrupted through its CLI's own interrupt (the Agent SDK's
			// `interrupt()`, Codex's `turn/interrupt`); the words follow once
			// it has ended (`OrchestratorService.#interruptFor`).
			interruptTurn: async (agentId) => {
				const wiring = this.agentWiring;
				if (wiring === undefined)
					throw new Error(
						"DevHub のエージェントはまだ動いていません。少ししてからやり直してください。",
					);
				const conversation = await wiring.conversations.of(
					parseAgentId(agentId),
				);
				await conversation.command({ kind: "interrupt" });
			},
			attachmentCount: (id) => this.escalationFileCount(id),
			// The screener: a one-shot step on its own purpose's profile.
			screener: (prompt) => this.quickText(prompt, "screener"),
			// A start held for a slot, carried out by the command's own path
			// (`TellService.runQueued`), as its caller asked it.
			purposesActive: () => this.purposesActive(),
			// The `quick_text` steps: which of many open escalations a worded
			// answer touches, a task's workflow state, the wait audit.
			// `quick_text` alone (no fallback).
			summarize: async (prompt) => {
				const reply = await this.quickText(prompt);
				if (reply === undefined)
					throw new Error("no usable quick_text profile");
				return reply;
			},
			// A report DevHub raised by itself, read before the person is
			// alerted (statiolake/project-items#342): the same `quick_text` step.
			troubleReading: (prompt) => this.quickText(prompt),
			// The master's answer read for a lesson for the leader's memory
			// (`model/leaderMemory.ts`): the same `quick_text` step.
			memoryReading: (prompt) => this.quickText(prompt),
			wordsReading: (prompt) => this.quickText(prompt),
			// An agent's report checked against the open ones before it is
			// filed (statiolake/project-items#343): the same `quick_text` step.
			troubleSame: (prompt) => this.quickText(prompt),
			// The main leader's last turn, read for words to the master (#183).
			leaderTurn: async (agentId) => {
				const conversation = await this.tellPorts().conversation(agentId);
				return conversation === undefined
					? undefined
					: leaderTurnOf(conversation.entries());
			},
			changeWorkflowPlacement: (url, project, change) =>
				this.githubItems.changeWorkflowPlacement(url, project, change),
			relatedEscalations: async (answer, candidates) => {
				const reply = await this.quickText(relatedPrompt(answer, candidates));
				return reply === undefined ? undefined : relatedIds(reply, candidates);
			},
			runStart: async (_task, start) => {
				const service = new TellService(
					this.tellPorts(),
					undefined,
					this.tellMemory,
				);
				return (await service.runStart(start)).message;
			},
			// `task.human_direct`: the person's last message, its `since=`
			// and its words.
			personMessage: async (agentId) => {
				const conversation = await this.tellPorts().conversation(agentId);
				const last = conversation
					?.entries()
					.findLast((one) => one.kind === "user" && one.origin === "person");
				return last?.kind === "user"
					? { since: last.id, text: last.text }
					: undefined;
			},
			// A burst of them, in order, from the one that started it on.
			// A 待機 task's cmd: condition, on its agent's machine (or here),
			// in that machine's environment (`Runtime.environment`: here the
			// login environment a terminal gets, there the host's) — not an
			// empty one, whose PATH finds none of the person's tools
			// (statiolake/project-items#315). How it ended, said: not found,
			// another exit, past its time, never ran.
			runWaitCommand: ({ command, machine, folder, timeoutMs }) => {
				const cancel = new CancellationToken();
				const id: RuntimeId =
					machine === "local" || machine?.startsWith("ssh:") === true
						? (machine as RuntimeId)
						: "local";
				const exit = runtimeById(id)
					.exec({
						argv: ["/bin/sh", "-c", command],
						...(folder === undefined ? {} : { cwd: folder }),
						// No env: the machine's own (`ExecRequest.env`). The
						// deadline runs from when the machine answered: its
						// connection is not the run's.
						deadline: OperationDeadline.in(timeoutMs),
						cancel,
						limits: WAIT_COMMAND_LIMITS,
					})
					.then(
						(result): CommandRun =>
							result.code === null
								? {
										kind: "not_run",
										reason: `シグナル ${result.signal ?? "?"} で止まった`,
									}
								: {
										kind: "exited",
										code: result.code,
										stderr: lastErrorLine(result.stderr.toString("utf8")),
									},
						(failure: unknown): CommandRun =>
							failure instanceof PortFailure && failure.code === "timed_out"
								? { kind: "timed_out" }
								: { kind: "not_run", reason: failureText(failure) },
					);
				return { exit, cancel: () => cancel.cancel() };
			},
			// An escalation's premise: its branches' heads, read with git in
			// the folder of the agent its task names (or not at all).
			branchHeads: async (taskId, branches) => {
				const agent =
					this.orchestrator?.task(taskId) === undefined
						? undefined
						: this.orchestrator.pickAgent(taskId)?.agent;
				if (agent?.folder === undefined) return {};
				const id: RuntimeId =
					agent.machine === "local" ||
					agent.machine?.startsWith("ssh:") === true
						? (agent.machine as RuntimeId)
						: "local";
				const heads: Record<string, string> = {};
				for (const branch of branches) {
					const result = await runtimeById(id)
						.exec({
							argv: [
								"git",
								"rev-parse",
								"--verify",
								"--quiet",
								`${branch}^{commit}`,
							],
							cwd: agent.folder,
							deadline: OperationDeadline.in(10_000),
							cancel: new CancellationToken(),
							limits: WAIT_COMMAND_LIMITS,
						})
						.catch(() => undefined);
					const head =
						result?.code === 0 ? result.stdout.toString("utf8").trim() : "";
					if (/^[0-9a-f]{40}$/iu.test(head)) heads[branch] = head;
				}
				return heads;
			},
			personMessages: async (agentId, from) => {
				const conversation = await this.tellPorts().conversation(agentId);
				const entries = conversation?.entries() ?? [];
				const start = entries.findIndex((one) => one.id === from);
				return (start < 0 ? entries.slice(-1) : entries.slice(start)).flatMap(
					(one) =>
						one.kind === "user" && one.origin === "person"
							? [{ since: one.id, text: one.text }]
							: [],
				);
			},
			// A change of version is told to the leader at its start.
			devhubVersion: () => {
				const { version, commit } = devhubProduct();
				return version ?? commit;
			},
			// A rule's escalation carries the transcript just before it.
			transcript: async (agentId) => {
				const conversation = await this.tellPorts().conversation(agentId);
				return transcriptExcerpt(conversation?.entries() ?? []);
			},
			// A rung's agent's words back, for a report the ladder ran out on (#205).
			lastWords: async (agentId, told) => {
				const conversation = await this.tellPorts().conversation(agentId);
				if (conversation === undefined) return "gone";
				return wordsAfterTold(conversation.entries(), told) ?? "not_found";
			},
			// What a working member is doing (tool lines and the CLI's
			// background tasks), for the check of whether it waits.
			activity: async (agentId) => {
				const wiring = this.agentWiring;
				if (wiring === undefined) return undefined;
				const conversation = await wiring.conversations.of(
					parseAgentId(agentId),
				);
				const { transcript } = await conversation.snapshot();
				const now = Date.now();
				const running = new Map<string, number>();
				for (const entry of transcript.entries)
					if (entry.kind === "tool" && entry.status === "running")
						running.set(entry.id, this.toolSeen.get(entry.id) ?? now);
				this.toolSeen = running;
				return activityExcerpt(
					transcript.entries,
					transcript.backgroundTasks,
					now,
					(entry) => {
						const since = running.get(entry.id);
						return since === undefined ? undefined : now - since;
					},
				);
			},
			// An answer delivered in its event is read: `agent wait --any`
			// (the orchestrator's `TellMemory`) stops reporting it.
			acknowledged: (agentId, id) => {
				this.tellMemory.markAnswerSeen(
					callerKey({ machine: "", agentId, workspaceId: undefined }),
					id,
				);
			},
		});
		this.orchestrator.observeUsage(this.usageLimits.wire());
		// Dev only (`DEVHUB_ORCH_PERF=1`): main's event-loop lag and the
		// orchestrator's time per projection, on the log.
		startPerfProbe((line) => console.log(line));
		this.syncOrchestrator();
		this.taskStore = store;
		this.adoptTaskAgents(store);
		this.refreshResumeObstacles();
		this.releaseTerminalAgents(store);
	}

	/**
	 * Every open agent once: the model's roster with the session the
	 * session-meta keeper knows each runs — the one roster the loop, the
	 * adoption of a task's agents and the agents followed as a task's are
	 * read off (`liveAgents`, `agentsSeen`, `liveWorkAgents`). Read from the
	 * model directly: never the whole snapshot (it is read on every
	 * projection, several times).
	 */
	private roster(): readonly (RosterAgent & { readonly session?: string })[] {
		return this.coordinator.model.agentRoster().map((agent) => {
			const session = this.sessionMeta.sessionKnown(agent.id);
			return session === undefined ? agent : { ...agent, session };
		});
	}

	/** Every open Agent as `workAgents.ts` reads it. */
	private agentsSeen(): (AgentSeen & { readonly name: string })[] {
		return this.roster().map((agent) => ({
			id: agent.id,
			name: agent.displayName,
			presentation: turnReadable(agent) ? ("gui" as const) : ("tui" as const),
			managed: agent.managed,
			session: agent.session,
		}));
	}

	/** Every Agent open now: whom a task's record may name (`recordTakes`). */
	private openAgentIds(): ReadonlySet<string> {
		return new Set(
			this.coordinator.model.workspaces.flatMap((workspace) =>
				workspace.agents.map((agent) => agent.id),
			),
		);
	}

	/** The orchestrator's task store, once it is loaded (launch). */
	private taskStore: TaskStore | undefined;

	/**
	 * The open Agents that are a task's work and not managed, put under the
	 * orchestrator's management (`adoption`), on launch and every save: a GUI
	 * agent an open task's record takes. A terminal never is
	 * (`turnReadable`): its task stands still until a GUI agent takes it,
	 * as the board shows it (`Suppression`: unreadable, 端末エージェント).
	 */
	private adoptTaskAgents(store: TaskStore): void {
		const adopt = adoption(
			this.agentsSeen(),
			openWorkRecords(store.tasks()),
			this.orchestrator?.orchestratorAgentId,
		);
		// A failure stands on the agent's row while the agent is still a
		// task's work and not managed (`OrchestratorService.adoptionFailed`):
		// level, not edge.
		this.orchestrator?.adoptionTried(new Set(adopt.map((agent) => agent.id)));
		for (const agent of adopt) {
			console.log(
				`[devhub] ${agent.name} (${agent.id}) is an open task's work but was not managed: put under the orchestrator's management`,
			);
			void this.dispatchAwaiting({
				type: "set_agent_managed",
				agentId: parseAgentId(agent.id),
				managed: true,
			}).then(
				() => this.orchestrator?.adoptionDone(agent.id),
				(error: unknown) => {
					// Tried again every save: said once a failure, in the log and
					// in `orchestrator events`; on its row while it lasts.
					const why = failureText(error);
					const fresh =
						this.orchestrator?.adoptionFailed(agent.id, why) ?? true;
					if (!fresh) return;
					const line = `[devhub] ${agent.name} (${agent.id}) could not be put under the orchestrator's management: ${why}`;
					console.warn(line);
					this.orchestrator?.noteLine("agent_adopt_failed", line, {
						agentId: agent.id,
						name: agent.name,
					});
				},
			);
		}
	}

	/**
	 * Terminal agents kept managed from before a terminal was refused the
	 * orchestrator (`turnReadable`): taken out of its management once, on
	 * launch, each said in the log and in `orchestrator events`. One a task
	 * holds stays as it is — its task waits, said on the board
	 * (`Suppression`: unreadable), until the person gives it to a GUI agent
	 * or unbinds it.
	 */
	private releaseTerminalAgents(store: TaskStore): void {
		const { release, held } = terminalRelease(
			this.agentsSeen(),
			openWorkRecords(store.tasks()),
		);
		for (const agent of held)
			console.log(
				`[devhub] ${agent.name} (${agent.id}) is a terminal bound to an open task: its task waits until a GUI agent takes it`,
			);
		for (const agent of release) {
			const line = `[devhub] ${agent.name} (${agent.id}) is a terminal kept under the orchestrator's management: taken out of it (DevHub cannot read what its turns did)`;
			console.log(line);
			this.orchestrator?.noteLine("terminal_released", line, {
				agentId: agent.id,
				name: agent.name,
			});
			void this.dispatchAwaiting({
				type: "set_agent_managed",
				agentId: parseAgentId(agent.id),
				managed: false,
			}).catch(
				this.sayFailure(
					`ターミナルの ${agent.name} をオーケストレーターの管理から外す処理`,
				),
			);
		}
	}

	private requireOrchestrator(): OrchestratorService {
		if (this.orchestrator === undefined)
			throw new Error(
				"DevHub はまだ起動中です。少ししてからやり直してください。",
			);
		return this.orchestrator;
	}

	/**
	 * The managed GUI agents of Claude, Codex and OpenCode open now, and
	 * every terminal of theirs, managed or not, as a task's agents are kept
	 * (`model/tasks.ts`): where they run, and the session the session-meta
	 * keeper knows each runs.
	 */
	private liveWorkAgents(): readonly LiveTaskAgent[] {
		const orchestrator = this.orchestrator?.orchestratorAgentId;
		const records = openWorkRecords(this.taskStore?.tasks() ?? []);
		const open = this.openAgentIds();
		return this.roster().flatMap((agent): LiveTaskAgent[] => {
			// A terminal a record takes too (`recordTakes`), managed or not:
			// one that goes on with a task's session (Continue in Terminal) is
			// that task's agent still, and holds it 待機 (`Suppression`:
			// unreadable) rather than the task seeing it stopped and resuming
			// the session a second time. Never bound anew.
			if (agent.id === orchestrator) return [];
			// A GUI agent the orchestrator follows (`followOf`, the one rule).
			if (
				agent.presentation === "gui" &&
				followOf(agent, orchestrator) !== "followed"
			)
				return [];
			if (
				agent.presentation !== "gui" &&
				!isWorkAgent(
					{
						id: agent.id,
						presentation: "tui",
						managed: agent.managed,
						session: agent.session,
					},
					records,
					open,
				)
			)
				return [];
			if (!FOLLOWED_KINDS.has(agent.kind)) return [];
			const branch = this.lastRepositoryStatus.workspaces.find(
				(one) => one.workspaceId === agent.workspaceId,
			)?.branch;
			const location = agent.location;
			const model = this.sessionMeta.modelOf(agent);
			return [
				{
					agentId: agent.id,
					name: agent.displayName,
					named: agent.named,
					profileId: agent.profile.id,
					kind: agent.kind,
					...(model === undefined ? {} : { model }),
					...(agent.runs === undefined ? {} : { runs: agent.runs }),
					presentation: agent.presentation === "gui" ? "gui" : "tui",
					machine: location.kind === "ssh" ? `ssh:${location.host}` : "local",
					folder: location.path,
					...(branch === undefined ? {} : { branch }),
					...(agent.session === undefined ? {} : { session: agent.session }),
				},
			];
		});
	}

	/** Every agent, as the board reads it. */
	private liveAgents(): readonly LiveAgent[] {
		return this.roster().map((agent) => {
			const ask = this.browsers?.askOf(agent.id);
			return {
				id: agent.id,
				name: agent.name,
				workspaceId: agent.workspaceId,
				workspaceLabel: agent.workspaceLabel,
				status: agent.status,
				stopping: agent.stopping,
				presentation: agent.presentation,
				managed: agent.managed,
				kind: agent.kind,
				...(agent.session === undefined ? {} : { session: agent.session }),
				...(agent.queued > 0 || agent.inFlight === true
					? { sending: true }
					: {}),
				...(agent.maintenance ? { maintenance: true } : {}),
				...(agent.contextKey === undefined
					? {}
					: { contextKey: agent.contextKey }),
				...(agent.permission === undefined
					? {}
					: { permission: agent.permission }),
				...(agent.question === undefined ? {} : { question: agent.question }),
				...(agent.written === undefined ? {} : { written: agent.written }),
				...(agent.cacheWrittenAt === undefined
					? {}
					: { cacheWrittenAt: agent.cacheWrittenAt }),
				...(agent.silentSince === undefined
					? {}
					: { silentSince: agent.silentSince }),
				...(agent.limitStop === undefined
					? {}
					: { limitStop: agent.limitStop }),
				...(agent.stop === undefined ? {} : { stop: agent.stop }),
				...(agent.lastTurn === undefined ? {} : { lastTurn: agent.lastTurn }),
				...(ask === undefined
					? {}
					: {
							browserAsk: {
								text: ask.text,
								since: ask.since,
								url: ask.url,
								title: ask.title,
							},
						}),
			};
		});
	}

	/**
	 * The model's Orchestrator row follows the store: the agent it names, while
	 * that agent is there. An orchestrator that has gone (stopped, exited) is
	 * released, so the row offers to start one again.
	 */
	/**
	 * `syncOrchestrator` once per turn of the event loop, however many
	 * projections the turn sent: a burst of them (agents' statuses moving
	 * together) is one projection to the orchestrator, read at its end.
	 */
	private syncOrchestratorSoon(): void {
		if (this.orchestratorSyncDue) return;
		this.orchestratorSyncDue = true;
		setImmediate(() => {
			this.orchestratorSyncDue = false;
			this.syncOrchestrator();
		});
	}

	private orchestratorSyncDue = false;

	private syncOrchestrator(): void {
		const service = this.orchestrator;
		if (service === undefined) return;
		this.syncOrchestratorRoot();
		const model = this.coordinator.model;
		const stored = service.orchestratorAgentId;
		const wanted = stored === undefined ? undefined : parseAgentId(stored);
		if (model.orchestratorAgentId !== wanted && !this.orchestratorSyncing) {
			// After the projection that showed the difference has gone out:
			// this runs inside one, and a dispatch from here would re-enter it.
			this.orchestratorSyncing = true;
			queueMicrotask(() => {
				this.orchestratorSyncing = false;
				const now = service.orchestratorAgentId;
				const agentId = now === undefined ? undefined : parseAgentId(now);
				if (this.coordinator.model.orchestratorAgentId === agentId) return;
				if (now === undefined && stored !== undefined) service.release();
				this.coordinator.dispatchUser({
					intentId: parseIntentId(randomUUID()),
					operationId: this.freshOperationId(),
					intent: {
						type: "orchestrator_assigned",
						...(agentId === undefined ? {} : { agentId }),
					},
				});
				this.drain();
			});
		}
		service.observe();
		this.observeLiveEvents();
	}

	/**
	 * The items the invariant is read off — every open Issue or pull request
	 * assigned to the viewer, and the ones agents are linked to — polled
	 * while an orchestrator runs. Shares the Workspace watcher's token and
	 * client.
	 */
	/** The board's publish a GitHub request's turn asked for, pending. */
	private githubCallsPublish: ReturnType<typeof setTimeout> | undefined;

	private readonly githubItems = new GitHubItemSource({
		settings: () => this.config.orchestrator.github,
		// Read by URL when the search does not give them: the open tasks'
		// Issues and pull requests — a merged or closed one marks the task as
		// maybe stale, and a 待機 task waiting on one hears of it.
		linked: () => this.orchestrator?.taskItemLinks() ?? [],
		token: async () => {
			const credentials = await readGitHubToken(this.launchEnvironment);
			return credentials.kind === "token"
				? { token: credentials.token }
				: {
						problem:
							credentials.kind === "unrunnable"
								? `GitHub の認証情報を得るための \`gh\` を実行できませんでした: ${credentials.reason}。`
								: "DevHub に GitHub の認証情報がありません。`gh auth login` を実行してください。",
					};
		},
		post: postGraphQl,
		// REST first: what moved is found by conditional requests (free while
		// nothing moves), sharing the Workspace watcher's client and budget.
		rest: gitHubRest,
		// What the invariant reads may have moved.
		polled: () => this.orchestrator?.githubPolled(),
		changed: () => this.orchestrator?.publish(),
		setTimer: (ms, run) => {
			const timer = setTimeout(run, ms);
			return { cancel: () => clearTimeout(timer) };
		},
		pace: this.pollCadence,
		log: (line) => console.log(line),
	});

	/**
	 * GitHub polling follows the orchestrator: active while one runs, in
	 * every mode (off pauses what DevHub does, not what it reads), idle
	 * (forgotten) without one.
	 */
	private followGitHub(): void {
		this.githubItems.follow(
			this.orchestrator?.orchestratorAgentId !== undefined,
		);
	}

	/**
	 * Every agent as the invariant reads it (`invariant.ts`): managed or not,
	 * its status, the item its meta `issue=` names, and its Workspace's pull
	 * request as the Sidebar has it.
	 */
	private invariantAgents(): readonly InvariantAgent[] {
		const snapshot = this.coordinator.snapshot();
		return snapshot.workspaces.flatMap((workspace) => {
			const row = this.lastRepositoryStatus.workspaces.find(
				(one) => one.workspaceId === workspace.id,
			);
			const pr = row?.pullRequest;
			const pull: PullFacts | undefined =
				pr === undefined
					? undefined
					: {
							number: pr.number,
							url: pr.url,
							title: pr.title,
							state: pr.state,
							review: pr.review ?? "none",
							unresolved: pr.conversations.unresolved,
							checks: pr.checks?.state ?? "none",
						};
			const ws =
				workspace.id === snapshot.scratchWorkspaceId
					? "scratch"
					: workspaceToken(workspace.label, workspace.id);
			return workspace.agents.map((agent) => ({
				id: agent.id,
				name: agent.displayName,
				ws,
				workspaceId: workspace.id,
				workspaceLabel: workspace.label,
				managed: agent.managed === true,
				// A maintenance turn is read at the status before it (the service).
				status: agent.status,
				stopping: agent.controlState.kind !== "running",
				...(agent.injection.queued > 0 || agent.injection.inFlight === true
					? { sending: true }
					: {}),
				...(agent.meta?.[ISSUE_LINK_KEY] === undefined
					? {}
					: { issue: agent.meta[ISSUE_LINK_KEY] }),
				...(pull === undefined ? {} : { pull }),
			}));
		});
	}

	/** GitHub polling follows the orchestrator, read off every projection. */
	private observeLiveEvents(): void {
		this.followGitHub();
	}

	/**
	 * A profile by id, as a launch reads it: one of the settings', or the
	 * orchestrator's own (`ORCHESTRATOR_LAUNCH_ID`), made from `[orchestrator]
	 * model`, `effort` and `env` (`orchestratorLaunchProfile`).
	 */
	private configuredProfile(
		profileId: string,
	): ConfiguredAgentProfile | undefined {
		if (profileId === ORCHESTRATOR_LAUNCH_ID)
			return orchestratorLaunchProfile(
				this.config.orchestrator,
				this.config.agentProfiles,
			);
		return this.config.agentProfiles.find(
			(profile) => profile.id === profileId,
		);
	}

	/**
	 * Why `profileId` cannot start a session now, by what DevHub already
	 * knows of its provider (its kind): its CLI not found or the profile not
	 * resolvable (`profileUsability`, refreshed at each handler start); a
	 * usage window at or over `[orchestrator] usage_limit_percent` (the
	 * Task Manager's readings: the background reader and the agents'
	 * `rate_limit_event` / `account/rateLimits/updated`), until its reset;
	 * an agent of it stopped at a usage limit, until the resume is due.
	 * In the `paid` pass, Claude's paid route past its plan (`purposeUsability`).
	 */
	private profileUnusable(
		profileId: string,
		pass: PurposePass,
	): Unusable | { readonly route: PaidRoute } | undefined {
		const profile = this.configuredProfile(profileId);
		if (profile === undefined)
			return { provider: "?", why: `no profile ${profileId}` };
		const provider = profile.kind;
		const now = Date.now();
		const problem = this.profileUsability.get(profileId);
		// An open agent of it stopped for want of a sign-in (`signedOut`).
		const signedOut = this.coordinator.model.workspaces
			.flatMap((workspace) => workspace.agents)
			.find(
				(agent) =>
					agent.profile.kind === provider && agent.stop?.kind === "sign_in",
			);
		const cli = this.usageLimits
			.wire()
			.clis.find((one) => one.cli === provider);
		const limitStops: number[] = [];
		for (const workspace of this.coordinator.model.workspaces)
			for (const agent of workspace.agents) {
				const stopped = this.limitResumes.get(agent.id);
				if (stopped?.at !== undefined && agent.profile.kind === provider)
					limitStops.push(stopped.at);
			}
		// The orchestrator's members stopped at a limit, whose own resume it
		// called off: stopped until their reset just the same.
		for (const wait of this.orchestrator?.usageWaits() ?? [])
			if (wait.cli === provider) limitStops.push(wait.until);
		return purposeUsability(
			{
				provider,
				...(problem === undefined ? {} : { problem }),
				cliNotFound: cli?.note === "cli_not_found",
				// Claude's account windows alone: a per-model week full stops
				// only that model, not every session of the profile.
				windows: accountWindows(provider, cli?.windows ?? []),
				limitStops,
				...(signedOut === undefined
					? {}
					: { signedOut: signedOut.displayName }),
				threshold: this.config.orchestrator.usage_limit_percent,
				now,
				// Claude Code goes on past a full window on extra usage, by itself.
				extraUsageRemains:
					provider === "claude" && extraUsageRemains(cli?.extraUsage),
				// Claude goes on with the API key where its subscription is out,
				// by billing's own test (`apiUsable`): `api_switch`, a key
				// readable and the monthly limit allowing it (a limit above $0,
				// DevHub's tracked spend below it, credit not exhausted).
				viaApi: provider === "claude" && this.apiFallback?.apiUsable() === true,
				apiBeforeExtraUsage: this.config.claude.api_before_extra_usage,
			},
			pass,
		);
	}

	/**
	 * What `profileId`'s CLI has left of its plan, from the usage readout
	 * as last read (`usageLimits`: the same windows `profileUnusable`
	 * reads, Claude's account windows alone), and why it cannot start a
	 * session now, as the purposes' pick says it: for `profile list`, so
	 * whoever chooses a profile reads both its strengths (`description`)
	 * and what it has left.
	 */
	private profileLeft(
		profileId: string,
		kind: string,
	): Pick<TellProfile, "left" | "limited"> {
		const cli = this.usageLimits.wire().clis.find((one) => one.cli === kind);
		const left: TellProfile["left"] =
			cli === undefined || cli.note === "cli_not_found"
				? undefined
				: cli.note === "no_plan_limits"
					? { kind: "none" }
					: {
							kind: "windows",
							windows: accountWindows(kind, cli.windows ?? []).map((one) => ({
								window: one.window,
								percent:
									one.usedPercent === undefined
										? null
										: Math.max(0, 100 - one.usedPercent),
								resetsAt: one.resetsAt ?? null,
							})),
						};
		const unusable = this.profileUnusable(profileId, "paid");
		return {
			...(left === undefined ? {} : { left }),
			...(unusable === undefined || "route" in unusable
				? {}
				: {
						limited: {
							why: unusable.why,
							...(unusable.until === undefined
								? {}
								: { until: unusable.until }),
						},
					}),
		};
	}

	/** Each profile's start problem (not installed, …), as last checked. */
	private readonly profileUsability = new Map<string, string>();
	/** Each purpose's profile as last picked, so a switch is logged once. */
	private readonly purposePicks = new Map<Purpose, string>();

	/**
	 * Check every profile can be resolved here (its CLI found): a purpose's,
	 * and every one the leader may choose for a member (`profile list`'s
	 * `not usable now`, which a member's start refuses).
	 */
	private async refreshProfileUsability(): Promise<void> {
		const ids = new Set([
			...Object.values(this.config.orchestrator.purposes).flatMap(
				(one) => one ?? [],
			),
			...this.config.agentProfiles.map((one) => one.id),
		]);
		for (const id of ids) {
			const resolved = await this.profileOn(
				workspaceLocation({ kind: "local", path: homedir() }),
				id,
				[],
				undefined,
			).catch((error: unknown) => ({
				kind: "failed" as const,
				detail: failureText(error),
			}));
			if (resolved.kind === "failed")
				this.profileUsability.set(id, `not usable: ${resolved.detail}`);
			else this.profileUsability.delete(id);
		}
	}

	/**
	 * `purpose`'s first usable profile now (`pickPurposeProfile`), each switch
	 * logged and put on the board (`purposesActive`).
	 */
	private pickPurpose(purpose: Purpose): PurposePick {
		const pick = pickPurposeProfile(
			this.workingPurposes(),
			purpose,
			(id, pass) => this.profileUnusable(id, pass),
		);
		const now =
			pick.kind === "profile"
				? `${pick.profile}${pick.purpose === purpose ? "" : ` (${pick.purpose})`}${pick.route === undefined ? "" : pick.route === "api" ? " (API 経由)" : " (Extra usage)"}`
				: pick.kind;
		if (this.purposePicks.get(purpose) !== now) {
			const skipped = pick.kind === "exhausted" ? pick.skipped : [];
			console.info(
				`[devhub] orchestrator purpose ${purpose}: ${this.purposePicks.get(purpose) ?? "-"} -> ${now}${skipped.length === 0 ? "" : ` (${skipped.map((one) => `${one.profile}: ${one.unusable.why}`).join("; ")})`}`,
			);
			this.purposePicks.set(purpose, now);
		}
		return pick;
	}

	/**
	 * Each purpose's active profile now, for the board's Orchestrator row:
	 * every purpose whose chain names a profile, with the one a new session
	 * would start on (a fallback's or a paid route said), or `exhausted`.
	 */
	purposesActive(): readonly {
		readonly purpose: Purpose;
		readonly profile: string;
	}[] {
		return PURPOSES.flatMap((purpose) => {
			const pick = pickPurposeProfile(
				this.config.orchestrator.purposes,
				purpose,
				(id, pass) => this.profileUnusable(id, pass),
			);
			if (pick.kind === "unset") return [];
			const profile =
				pick.kind === "profile"
					? `${pick.profile}${pick.purpose === purpose ? "" : ` (${pick.purpose})`}${pick.route === undefined ? "" : pick.route === "api" ? " (API 経由)" : " (Extra usage)"}`
					: "exhausted";
			return [{ purpose, profile }];
		});
	}

	/**
	 * `[orchestrator.purposes]` as the gate checker picks from: no bare
	 * profile (`workingPurposes`). Only `quickText` reads the purposes as
	 * configured.
	 */
	private workingPurposes(): OrchestratorPurposes {
		return workingPurposes(
			this.config.orchestrator.purposes,
			(id) => this.configuredProfile(id)?.bare === true,
		);
	}

	/** Why the window's Start cannot start one now; undefined when it can. */
	private orchestratorStartProblem(): string | undefined {
		return undefined;
	}

	/**
	 * The Orchestrator row's 再起動 / クリーン再起動 and the command line's
	 * (`orchestrator/restart.ts`): Restart Session on it, or — asked first —
	 * Stop Agent and a fresh one in its folder, `init` delivered. The handlers
	 * at work wait again for the restarted one either way.
	 */
	private async restartOrchestratorFromWindow(clean: boolean): Promise<void> {
		const service = this.requireOrchestrator();
		const ports = this.tellPorts();
		await restartOrchestrator(clean, {
			agentId: () => service.orchestratorAgentId,
			requeueLeaderTurns: () => service.requeueLeaderTurns(),
			carryAcrossRestart: () => {
				service.carryAcrossRestart();
			},
			confirmClean: async () =>
				(await this.askInWindow({
					title: "メインリーダーのクリーン再起動",
					question:
						"メインリーダーをクリーン再起動しますか？\n会話の履歴と Context は破棄され、新しいセッションで起動し直します（devhub.init から）。計画・タスク・エスカレーション・ゲート・判断ログはそのまま残ります。",
					rows: [
						{ label: "キャンセル", english: "Cancel" },
						{ label: "クリーン再起動", english: "Clean Restart" },
					],
				})) === 1,
			restartSession: async (agentId) => {
				await ports.restartAgent(agentId);
			},
			stop: async (agentId) => {
				const workspace = this.coordinator.model.workspaceForAgent(
					parseAgentId(agentId),
				);
				this.orchestratorRestartRoot =
					workspace?.location.kind === "local"
						? workspace.location.path
						: undefined;
				await ports.stopAgent(agentId);
			},
			start: async () => {
				const root =
					this.orchestratorRestartRoot ?? this.config.orchestrator.root;
				this.orchestratorRestartRoot = undefined;
				return this.startOrchestrator({ root, prompt: undefined });
			},
		});
	}

	/** The folder a clean restart starts the new orchestrator in. */
	private orchestratorRestartRoot: string | undefined;

	/** The Start button: `[orchestrator]` with the window's defaults under it. */
	private async startOrchestratorFromWindow(): Promise<void> {
		const problem = this.orchestratorStartProblem();
		if (problem !== undefined) throw new Error(problem);
		const settings = this.config.orchestrator;
		await this.startOrchestrator({
			root: settings.root,
			prompt: undefined,
			// The window's Start makes the folder (the default ~/orchestrator
			// included); a command line's --root has to exist already.
			createRoot: true,
		});
	}

	/**
	 * Start the orchestrator: `root` opened as a Workspace (in the Sidebar,
	 * nothing selected), an agent of `profile` started in it unfocused, marked
	 * `role=orchestrator`, assigned to the row, and told it has started
	 * (`init`, or `prompt` when one is given). Refused while one is running.
	 */
	private async startOrchestrator(request: {
		readonly root: string;
		readonly prompt: string | undefined;
		readonly createRoot?: boolean;
	}): Promise<string> {
		const service = this.requireOrchestrator();
		const running = service.orchestratorAgentId;
		if (running !== undefined)
			throw new Error(
				`リーダーはもう動いています (${running})。先に orchestrator stop で止めてください。`,
			);
		const root = ensureOrchestratorRoot(request.root, {
			create: request.createRoot === true,
		});
		// The Workspace opened there is the Orchestrator row's, never an
		// ordinary row, even before its agent is assigned: the model is told
		// the folder first, the window's Start having just made it.
		this.orchestratorStartingRoot = root;
		this.orchestratorRootCache = undefined;
		this.syncOrchestratorRoot();
		const ports = this.tellPorts();
		try {
			const workspaceId = await this.openFolderUnfocused(
				requestedLocation({ kind: "local", path: root }),
			);
			this.orchestratorStarting = {
				workspaceId,
				before: this.modelOrLaunchingAgentIds(),
			};
			// Always Claude Code, on `[orchestrator] model` / `effort` / `env`.
			const agentId = await ports.createAgent(
				workspaceId,
				ORCHESTRATOR_LAUNCH_ID,
			);
			await ports.setAgentMeta(agentId, "role", "orchestrator");
			// Starting one is asking it to work: off (as at launch) turns on,
			// as full; a mode already on is kept.
			if (service.mode === "off") service.setMode("full");
			service.assign(agentId, request.prompt);
			this.syncOrchestrator();
			return agentId;
		} finally {
			this.orchestratorStarting = undefined;
			this.orchestratorStartingRoot = undefined;
			this.orchestratorRootCache = undefined;
		}
	}

	/**
	 * `devhub --tell`: see `cli/tell/service.ts`. Every port below is a call the
	 * window itself makes, so an operation asked for on a command line is the
	 * operation a click would have been.
	 */
	tellFromCli(
		command: TellCommand,
		origin: string | undefined,
		machine?: string | undefined,
		as?: string | undefined,
		context?: string | undefined,
		/** The asking command went away (`ControlHandlers.tell`). */
		gone?: AbortSignal,
	): Promise<TellAnswer> {
		const service = new TellService(
			this.tellPorts(),
			undefined,
			this.tellMemory,
		);
		return Promise.resolve().then(() =>
			service.run(command, {
				...tellCaller(origin, machine, as, context),
				...(gone === undefined ? {} : { gone }),
			}),
		);
	}

	/** Settings ▸ Trust: what is remembered, and revoking it. */
	trustSettings(): SettingsTrustHost {
		return {
			grants: () => this.folderTrust.grants(),
			revoke: (id) => {
				this.folderTrust.revoke(id);
			},
			onChanged: (listener) => this.folderTrust.onChanged(listener),
			machines: () =>
				this.trustMachines().map(([id]) => ({
					id,
					label:
						id === "local"
							? localMachineLabel(hostname())
							: `${id.slice("ssh:".length)}（SSH）`,
				})),
			browse: async (machine, path) => {
				const runtime = this.trustMachine(machine);
				const real = await runtime.realpath(path ?? (await runtime.home()));
				if ((await runtime.stat(real)) !== "directory")
					throw new Error(
						`${machinePrefix(runtime.where)}${real} はフォルダではありません`,
					);
				const folders = (await runtime.readdir(real))
					.filter((entry) => entry.directory && !entry.name.startsWith("."))
					.map((entry) => entry.name)
					.sort((a, b) => a.localeCompare(b));
				const parent = posix.dirname(real);
				return { path: real, parent: parent === real ? null : parent, folders };
			},
			trustParent: (machine, path) =>
				this.folderTrust.trustParent(this.trustMachine(machine), machine, path),
		};
	}

	/** This Mac and every machine an open Workspace is on: where a parent grant can be added. */
	private trustMachines(): [RuntimeId, Runtime][] {
		const machines = new Map<RuntimeId, Runtime>([
			[
				"local",
				runtimeFor(workspaceLocation({ kind: "local", path: homedir() })),
			],
		]);
		for (const workspace of this.coordinator.model.workspaces) {
			const id = runtimeIdFor(workspace.location);
			if (machines.has(id)) continue;
			try {
				machines.set(id, runtimeFor(workspace.location));
			} catch {
				// Its runtime is not up yet: not offered until it is.
			}
		}
		return [...machines];
	}

	private trustMachine(machine: RuntimeId): Runtime {
		const found = this.trustMachines().find(([id]) => id === machine);
		if (found === undefined)
			throw new Error(
				`${machine} は DevHub が開いているマシンではないので、ここからそこのものを信頼できません`,
			);
		return found[1];
	}

	/** Git on `runtime`'s machine, as trust asks it; `undefined`: there is none. */
	private async gitOn(runtime: Runtime): Promise<GitCommand | undefined> {
		const git = await runtime.resolveProgram(
			this.config.runtimes.git,
			this.launchEnvironment["PATH"] ?? "",
		);
		return git.kind === "unavailable" ? undefined : { runtime, git: git.value };
	}

	/** What `--tell` keeps between calls: who has read what, since when. */
	private readonly tellMemory = new TellMemory();

	private tellPorts(): TellPorts {
		const newAgent = (before: ReadonlySet<string>): string | undefined =>
			this.coordinator.model.workspaces
				.flatMap((workspace) => workspace.agents)
				.find((agent) => !before.has(agent.id))?.id;
		const orchestrator = () => this.requireOrchestrator();
		return {
			workspaces: () => this.tellWorkspaces(),
			group: {
				ask: (callerId, handles) => {
					if (this.groups === undefined)
						throw new Error(
							"グループチャットはまだ動いていません。少ししてからやり直してください。",
						);
					return this.groups.ask(callerId, handles);
				},
				sendRefusal: (callerId, targetId) =>
					this.groups?.sendRefusal(callerId, targetId),
				show: (workspaceId) => {
					if (this.groups === undefined)
						throw new Error(
							"グループチャットはまだ動いていません。少ししてからやり直してください。",
						);
					return this.groups.wire(workspaceId);
				},
			},
			// The person answers in the window (`CHANNELS.answerEscalation`);
			// a command answers only for them, as DevHub's handler, within
			// `leaderTurnAnswerRefusal` (`orchestrator.answerFor`).
			orchestrator: {
				board: () => orchestrator().wire(),
				isFork: (agentId) => this.isOrchestratorFork(agentId),
				forkContext: (agentId) => this.orchestrator?.forkContext(agentId),
				leaderTurnActed: (acts) => this.orchestrator?.leaderTurnActed(acts),
				standing: (agentId) => orchestrator().standing(agentId),
				status: (target) => orchestrator().status(target),
				cardState: (url) => orchestrator().cardState(url),
				tasks: () => orchestrator().taskWires(),
				newTask: (request, madeIn) => {
					const o = orchestrator();
					return o.taskWire(o.newTask(request, madeIn));
				},
				routerContext: () => orchestrator().routerContext(),
				editTask: (id, edit) => {
					const o = orchestrator();
					return o.taskWire(o.editTask(id, edit));
				},
				setDeadline: (id, at) => {
					const o = orchestrator();
					return o.taskWire(o.setDeadline(id, at));
				},
				editEdges: (change) => {
					orchestrator().editEdges(change);
				},
				newGate: (request) => {
					const o = orchestrator();
					return o.gateWire(o.newGate(request));
				},
				dryRun: (fn) => orchestrator().dryRun(fn),
				readCards: async (request) =>
					(await this.orchestrator?.readCards(request)) ?? [],
				passGate: (id, note) => {
					const o = orchestrator();
					return o.gateWire(o.passGate(id, note));
				},
				editGate: (id, edit) => {
					const o = orchestrator();
					return o.gateWire(o.editGate(id, edit));
				},
				removeGate: (id) => {
					orchestrator().removeGate(id);
				},
				placementProblem: (request) => orchestrator().placementProblem(request),
				setPriorityOrder: (order) => orchestrator().setPriorityOrder(order),
				enterWorkflow: (id, state, project) =>
					orchestrator().enterWorkflow(id, state, project),
				runBackground: (task, start) => {
					orchestrator().runBackground(task, start);
				},
				instructMember: (task, text) =>
					orchestrator().instructMember(task, text),
				taskHeldBy: (agentId) => orchestrator().taskHeldBy(agentId),
				waitGate: (id, note) => {
					const o = orchestrator();
					return o.gateWire(o.waitGate(id, note));
				},
				linkPull: (id, pull) => {
					const o = orchestrator();
					return o.taskWire(o.linkPull(id, pull));
				},
				unlinkPull: (id, pull) => {
					const o = orchestrator();
					return o.taskWire(o.unlinkPull(id, pull));
				},
				bindTask: (id, agentIds, role) => {
					const o = orchestrator();
					return o.taskWire(o.bindTask(id, agentIds, role));
				},
				succeedTaskAgent: (id, was, agentId) => {
					const o = orchestrator();
					return o.taskWire(o.succeedTaskAgent(id, was, agentId));
				},
				choosePrimary: (id, agentId) => {
					const o = orchestrator();
					return o.taskWire(o.choosePrimary(id, agentId));
				},
				unbindTask: (id, agentId) => {
					const o = orchestrator();
					return o.taskWire(o.unbindTask(id, agentId));
				},
				beginStart: (task) => orchestrator().beginStart(task),
				gateMetHow: (id) => orchestrator().gateMetHow(id),
				closed: (kind, id) => orchestrator().closed(kind, id),
				stopFork: (key) => orchestrator().stopFork(key),
				finishTask: async (id, report) => {
					const o = orchestrator();
					const task = o.requireTask(id);
					const done = await o.finishTask(id, {
						...(report.title === undefined ? {} : { title: report.title }),
						markdown: this.withEscalationFiles(
							report.markdown,
							o.nextEscalationId(),
							[...task.agents].reverse().map((one) => one.agentId),
							report.attachments,
						),
						links: report.links,
						...(report.linkLabels === undefined
							? {}
							: { linkLabels: report.linkLabels }),
						...(report.agentId === undefined
							? {}
							: { agentId: report.agentId }),
						...(report.contact === undefined
							? {}
							: { contact: report.contact }),
						...(report.raisedBy === undefined
							? {}
							: { raisedBy: report.raisedBy }),
						...(report.visual === undefined ? {} : { visual: report.visual }),
					});
					return done.closed !== undefined
						? {
								closed: o.taskWire(done.closed),
								...(done.unconfirmed === undefined
									? {}
									: { unconfirmed: done.unconfirmed }),
							}
						: "already" in done
							? { already: done.already }
							: {
									escalation: escalationWire(done.escalation),
									...(done.note === undefined ? {} : { note: done.note }),
								};
				},
				dropTask: (id) => orchestrator().dropTask(id),
				cleanupTask: (id, discard) => orchestrator().cleanupTask(id, discard),
				pickAgent: (taskId, liveOnly) =>
					orchestrator().pickAgent(taskId, liveOnly),
				sessionGone: (agentId, session) => {
					orchestrator().sessionGone(agentId, session);
					this.refreshResumeObstacles();
				},
				folderGone: (agentId, folder, gone) => {
					orchestrator().folderGone(agentId, folder, gone);
					this.refreshResumeObstacles();
				},
				resumeTarget: (text) => {
					const o = orchestrator();
					const found = o.resumeTarget(text);
					return found === undefined
						? undefined
						: { ...found, task: o.taskWire(found.task) };
				},
				escalations: () => orchestrator().escalations().map(escalationWire),
				acknowledge: (id) => {
					orchestrator().acknowledge(id);
				},
				raise: (request) => {
					const o = orchestrator();
					const task = o.requireTask(request.taskId);
					return escalationWire(
						o.raise(
							escalationRequest(
								request,
								this.withEscalationFiles(
									request.markdown,
									o.nextEscalationId(),
									[...task.agents].reverse().map((one) => one.agentId),
									request.attachments,
								),
							),
						),
					);
				},
				tellLeader: (taskId, text) => {
					orchestrator().tellLeader(taskId, text);
				},
				raiseTrouble: (request) => orchestrator().raiseTrouble(request),
				separateTrouble: (id, moved) =>
					orchestrator().separateTrouble(id, moved),
				reviseTrouble: (id, change, by) =>
					orchestrator().reviseTrouble(id, change, by),
				resolveTrouble: (id, by, reason) =>
					orchestrator().resolveTrouble(id, by, reason),
				passTrouble: (id, by, reason) =>
					orchestrator().passTrouble(id, by, reason),
				reraiseEscalation: (id, raisedBy) =>
					escalationWire(orchestrator().reraiseEscalation(id, raisedBy)),
				screen: (id, verdict) =>
					escalationWire(orchestrator().screen(id, verdict)),
				decoy: (name, role, values) => orchestrator().decoy(name, role, values),
				decoyCounts: () => orchestrator().decoyCounts,
				answerFor: async (id, markdown, by) => {
					const done = await orchestrator().answerFor(id, markdown, by);
					return {
						escalation: escalationWire(done.escalation),
						outcome: done.outcome.kind,
						...(done.outcome.kind === "stale"
							? { stale: done.outcome.reasons }
							: {}),
					};
				},
				editEscalation: (id, change, by) => {
					const o = orchestrator();
					const { attachments, ...rest } = change;
					// A new body takes its pictures in as a raised one does:
					// into the escalation's own folder, where it names them.
					if (rest.markdown === undefined)
						return escalationWire(o.editEscalation(id, rest, by));
					const one = o.escalations().find((each) => each.id === id);
					if (one === undefined)
						return escalationWire(o.editEscalation(id, rest, by));
					const task = o.requireTask(one.taskId);
					return escalationWire(
						o.editEscalation(
							id,
							{
								...rest,
								place: (markdown) =>
									this.withEscalationFiles(
										markdown,
										id,
										[...task.agents].reverse().map((agent) => agent.agentId),
										attachments,
									),
							},
							by,
						),
					);
				},
				withdraw: (id, note) =>
					escalationWire(orchestrator().withdraw(id, note)),
				editMemory: (text, digest, by) => {
					orchestrator().editMemory(text, digest, by);
				},
				forwardQuestion: (agentId, request, note) =>
					orchestrator().forwardQuestion(agentId, request, note),
				planReview: () => ({
					...(orchestrator().lastReviewAt === undefined
						? {}
						: { lastAt: orchestrator().lastReviewAt! }),
					...(orchestrator().nextReviewAt === undefined
						? {}
						: { nextAt: orchestrator().nextReviewAt! }),
				}),
				configuredRoot: () => this.config.orchestrator.root,
				start: (request) => this.startOrchestrator(request),
				pause: () => {
					orchestrator().setMode("off");
				},
				resume: () => orchestrator().setMode("full"),
				mode: () => ({
					mode: orchestrator().mode,
					...(orchestrator().autoSaving === undefined
						? {}
						: { auto: orchestrator().autoSaving! }),
				}),
				setMode: (mode) => orchestrator().setMode(mode),
				recheck: () => orchestrator().recheck(),
				events: (last) => orchestrator().eventLog(last),
				forks: () => orchestrator().forkList(),
				dropFork: (key, words) => {
					orchestrator().dropFork(key, words);
				},
				dropWaitingForks: () => orchestrator().dropWaitingForks(),
				emit: (type, text) => orchestrator().emit(type, text),
				timers: () => orchestrator().timers.list(),
				// `focus orchestrator`: the one command here that takes the window.
				focus: async () => {
					await this.dispatchAwaiting(
						intentFromWire({
							type: "select_context",
							context: { kind: "orchestrator" },
							reason: "explicit",
						}),
					);
					this.bringToFront();
				},
			},
			// What `writeAgentSkill` wrote for this run, word for word.
			skill: (name) => {
				if (this.userDataPath === undefined)
					throw new Error(
						"DevHub はまだ起動中です。少ししてからやり直してください。",
					);
				return devhubSkillAnswer(this.userDataPath, name);
			},
			// What `writeOrchestratorSkill` wrote, for `skill --orchestrator`.
			orchestratorSkill: () => {
				if (this.userDataPath === undefined)
					throw new Error(
						"DevHub はまだ起動中です。少ししてからやり直してください。",
					);
				return orchestratorSkillAnswer(this.userDataPath);
			},
			// What `writeAgentSkill` wrote beside /devhub, for `skill --config`.
			configSkill: () => {
				if (this.userDataPath === undefined)
					throw new Error(
						"DevHub はまだ起動中です。少ししてからやり直してください。",
					);
				return configSkillAnswer(this.userDataPath);
			},
			settingsFile: () => this.settings.file,
			editorSettingsFile: () => this.settings.editorSettingsFile,
			settingsRules: () => this.workspaceSettingsStore.rules(),
			workspaceSettingsProblems: async (workspace) =>
				(await this.workspaceSettingsStore.inspect(workspace)).problems,
			// The agent picker's own list (`agentProfiles`), so a row there and a
			// line here cannot disagree about a profile's default mode.
			profiles: () =>
				this.agentProfiles(true).profiles.map((profile) => ({
					id: profile.id,
					name: profile.displayName,
					kind: profile.kind,
					presentation: profile.presentation,
					...(profile.model === undefined ? {} : { model: profile.model }),
					...((): {
						bare?: true;
						description?: string;
						hidden?: true;
						purposes?: string[];
					} => {
						const configured = this.config.agentProfiles.find(
							(one) => one.id === profile.id,
						);
						const purposes = PURPOSES.filter((purpose) =>
							(this.config.orchestrator.purposes[purpose] ?? []).includes(
								profile.id,
							),
						);
						return {
							...(configured?.bare === true ? { bare: true as const } : {}),
							...(configured?.description === undefined
								? {}
								: { description: configured.description }),
							...(configured?.hidden === true ? { hidden: true as const } : {}),
							...(purposes.length === 0 ? {} : { purposes: [...purposes] }),
						};
					})(),
					...this.profileLeft(profile.id, profile.kind),
				})),
			profileProblem: async (profileId, workspaceId) => {
				const location =
					workspaceId === undefined
						? workspaceLocation({ kind: "local", path: homedir() })
						: this.cliWorkspace(workspaceId).location;
				const resolved = await this.profileOn(
					location,
					profileId,
					[],
					undefined,
				);
				return resolved.kind === "failed" ? resolved.detail : undefined;
			},
			// The rows of Assign Issue's first question, in its order.
			issueActions: () =>
				this.config.agentActions
					.filter((action) => action.enabled && action.trigger === "issue")
					.map((action) => ({
						id: action.id,
						label: action.display_name,
						template: action.template,
					})),
			openWorkspace: async (path, machine, worktree, opener, folderName) => {
				// git for the worktree runs on the folder's machine (an SSH
				// Workspace's host), as every other git of it does.
				const target = await placeToOpen(
					path,
					machine,
					worktree,
					folderName,
					(place) => this.gitCommand(runtimeFor(workspaceLocation(place))),
				);
				// `devhub --tell workspace open`: nothing selected, shown or
				// focused. Under the Orchestrator row (managed) when the
				// orchestrator's side asked; else the person's — from their shell
				// or an Agent of their own — and listed among their rows (pinned),
				// or it would be open in no row at all.
				return this.openFolderUnfocused(
					requestedLocation(target),
					"automatic",
					openerOf(opener === "orchestrator" ? true : undefined),
				);
			},
			checkoutOf: (workspaceId) => {
				const workspace = this.coordinator.model.workspace(
					parseWorkspaceId(workspaceId),
				);
				if (workspace === undefined)
					return Promise.resolve({
						kind: "unknown",
						reason: `no workspace ${workspaceId} is open`,
					});
				return checkoutAt(workspace.root, () =>
					this.gitCommand(runtimeFor(workspace.location)),
				);
			},
			checkoutAt: (root, machine) =>
				checkoutAt(root, () =>
					this.gitCommand(
						runtimeFor(workspaceLocation(tellPlace(root, machine))),
					),
				),
			createAgent: (workspaceId, profileId, model, name, context) =>
				this.startAgent(
					workspaceId,
					{
						profile: profileId,
						...(model === undefined ? {} : { model }),
						...(name === undefined ? {} : { name }),
					},
					false,
					context,
				),
			startsAwaitingTrust: () => this.startsAwaitingTrust(),
			// The rename sheet's intent, and the model's own way back to its label.
			renameAgent: async (agentId, name) => {
				await this.dispatchAwaiting({
					type: "rename_agent",
					agentId: parseAgentId(agentId),
					displayName: name,
				});
			},
			resetAgentName: async (agentId) => {
				await this.dispatchAwaiting({
					type: "reset_agent_name",
					agentId: parseAgentId(agentId),
				});
			},
			manageAgent: async (agentId) => {
				await this.dispatchAwaiting({
					type: "set_agent_managed",
					agentId: parseAgentId(agentId),
					managed: true,
				});
			},
			manageWorkspace: async (workspaceId) => {
				await this.dispatchAwaiting({
					type: "set_workspace_managed",
					workspaceId: this.workspaceIdOf(workspaceId),
					managed: true,
				});
			},
			setAgentMeta: async (agentId, key, value) => {
				await this.dispatchAwaiting({
					type: "set_agent_meta",
					agentId: parseAgentId(agentId),
					key,
					...(value === undefined ? {} : { value }),
				});
			},
			queueText: (agentId, text, interrupts, pictures) => {
				const queued = agents()?.queueInjection(
					parseAgentId(agentId),
					text,
					"command",
					false,
					interrupts,
					undefined,
					pictures,
				);
				if (queued === undefined)
					throw new Error(
						"DevHub のエージェントはまだ動いていません。少ししてからやり直してください。",
					);
			},
			prepareIssue: (request) => this.prepareIssueFromCli(request),
			assignIssue: (request, prepared, context) =>
				this.assignIssueFromCli(request, prepared, context),
			conversation: async (agentId) => {
				const agent = this.coordinator.model.agent(parseAgentId(agentId));
				if (
					agent === undefined ||
					agent.presentation !== "gui" ||
					this.agentWiring === undefined
				)
					return undefined;
				const conversation = await this.agentWiring.conversations.of(agent.id);
				// Read once and again after each thing done to it: the transcript
				// is the conversation engine's, and a read is a request there.
				let { transcript } = await conversation.snapshot();
				const reread = async () => {
					({ transcript } = await conversation.snapshot());
				};
				return {
					entries: () => transcript.entries,
					requests: () => transcript.requests,
					turn: () => {
						const { state } = transcript;
						return state.phase === "ready" ? state.turn : state.phase;
					},
					failure: () => {
						const { state } = transcript;
						return state.phase === "broken"
							? `${state.failure.code}: ${state.failure.detail}`
							: undefined;
					},
					usage: () => transcript.usage,
					submit: async (text) => {
						await conversation.submit(text, []);
						await reread();
					},
					interrupt: async () => {
						await conversation.command({ kind: "interrupt" });
						await reread();
					},
					goals: () => transcript.session.goals,
					goalNow: () => transcript.goal,
					goal: async (request) => {
						await conversation.command({ kind: "goal", request });
						await reread();
					},
					answer: async (request, answer) => {
						await conversation.command({
							kind: "answer",
							request: requestId(request),
							answer,
						});
						await reread();
					},
				};
			},
			commands: () => {
				const snapshot = this.snapshot();
				return COMMANDS.filter(
					(command) =>
						command.id !== "forward_prefix" &&
						command.id !== "open_command_line",
				).map((command) => ({
					id: command.id,
					label: command.label,
					category: command.category,
					available: resolveChord(command.id, snapshot) !== undefined,
				}));
			},
			runCommand: (id) => {
				if (!isCommandId(id) || this.chordHost === undefined) return false;
				return runCommand(this.chordHost, id);
			},
			// `focus` is the command line going somewhere on purpose: the place
			// enters Back and Forward's history at once (`NavigationReason`).
			focusWorkspace: async (workspaceId) => {
				await this.dispatchAwaiting(
					intentFromWire({
						type: "select_context",
						context: { kind: "workspace", workspaceId },
						reason: "explicit",
					}),
				);
				this.bringToFront();
			},
			focusAgent: async (agentId) => {
				await this.dispatchAwaiting(
					intentFromWire({
						type: "select_context",
						context: { kind: "agent", agentId },
						reason: "explicit",
					}),
				);
				this.bringToFront();
			},
			// `devhub:` links (`model/devhubLink.ts`): what a link names, checked.
			fileKind: (machine, path) =>
				runtimeById(machine === "local" ? "local" : (machine as RuntimeId))
					.stat(path)
					.then((kind) =>
						kind === "absent"
							? "absent"
							: kind === "directory"
								? "directory"
								: "file",
					),
			sessionAgent: (session) => this.agentRunningSession(session),
			usage: () => {
				const registered = this.config.claude.api_switch
					? this.claudeApiKeyRegistered()
					: undefined;
				return {
					...this.usageLimits.report(),
					...(this.config.claude.api_switch
						? { claudeApiKey: registered === true }
						: {}),
				};
			},
			secrets: this.secrets,
			secretRefs: () => secretReferencesOf(this.config),
			migrateSecrets: () => this.migrateSecrets(),
			credentials: this.credentials,
			...(this.sshSecrets === undefined ? {} : { ssh: this.sshSecrets }),
			machine: (id) => runtimeById(runtimeMachine(id)),
			redactions: this.secretResolver.redactions,
			extensions: {
				status: (updates) => this.extensionService().status(updates),
				forget: (repository) => {
					const forgotten = this.extensionService().forget(repository);
					if (forgotten) this.extensionsChanged();
					return forgotten;
				},
			},
			secretsChanged: () => this.secretsChanged(),
			keyTrace: () => this.keyTrace(),
			perfReport: () => this.perfReport(),
			cpuProfile: async (seconds) => {
				const userDataPath = this.userDataPath;
				if (userDataPath === undefined)
					throw new Error(
						"DevHub のユーザーデータのフォルダはまだ動いていません。少ししてからやり直してください。",
					);
				return captureCpuProfile(logDirectoryFor(userDataPath), seconds);
			},
			tokens: (query) =>
				this.tokenReport(query, { remote: "now", deadlineMs: 20_000 }),
			notify: (text) => {
				if (!electron.Notification.isSupported())
					throw new Error("この Mac は通知を出しません。");
				this.showNotification({ title: "DevHub", body: text }, () => undefined);
			},
			panes: {
				// A caller that cannot see the window: what the person
				// declined is said to it as nothing done, which is how a
				// script knows.
				run: async (name, words, caller) => {
					const answer = await this.panes().runWords(name, words, caller);
					if (answer.declined === true) throw new Error(answer.message);
					return answer;
				},
			},
			terminalAccess: {
				access: (workspaceId) => this.terminalAccess.access(workspaceId),
				set: (workspaceId, access) => {
					this.terminalAccess.set(workspaceId, access);
				},
			},
			browser: {
				run: (agentId, command, caller) => {
					const browsers = this.browsers;
					if (browsers === undefined)
						throw new Error(
							"DevHub のブラウザはまだ動いていません。少ししてからやり直してください。",
						);
					return browsers.run(agentId, command, caller);
				},
				grants: (agentId) => {
					const browsers = this.browsers;
					if (browsers === undefined)
						throw new Error(
							"DevHub のブラウザはまだ動いていません。少ししてからやり直してください。",
						);
					return browsers.grants(agentId);
				},
				setGrant: (agentId, grant, on) => {
					const browsers = this.browsers;
					if (browsers === undefined)
						throw new Error(
							"DevHub のブラウザはまだ動いていません。少ししてからやり直してください。",
						);
					browsers.setGrant(agentId, grant, on);
				},
			},
			// The row's Stop Agent and the menu's Restart Session, with the
			// sheet's question taken as answered: see `tell/windowActs.ts`.
			stopAgent: (agentId) =>
				stopAsTheRowDoes(this.cliAgent(agentId), (intent) =>
					this.dispatchAwaiting(intent),
				),
			restartAgent: (agentId) =>
				restartAsTheMenuDoes(this.cliAgent(agentId), (intent) =>
					this.dispatchAwaiting(intent),
				),
			// The switch of profile: the same restart, from the profile.
			switchProfile: async (agentId, profileId) => {
				const { profile, ...switched } = await this.profileToSwitchTo(
					agentId,
					profileId,
				);
				const { busy } = await restartAsTheMenuDoes(
					this.cliAgent(agentId),
					(intent) => this.dispatchAwaiting(intent),
					profile,
				);
				return { busy, ...switched };
			},
			closeWorkspace: (workspaceId, answers) =>
				this.closeWorkspaceFromCli(workspaceId, answers),
			pastSessions: async (workspaceId, profileId) => {
				// The agent picker's listing (`listAgentSessions`), for this place.
				const place = workspacePlaceOf(this.cliWorkspace(workspaceId));
				const { runtime, profile } = await this.sessionsProfile(
					place,
					profileId,
				);
				return listPastSessions(
					runtime,
					profile,
					place.path,
					"here",
					await this.listingContext(runtime, place.path, profile.kind),
				);
			},
			resumeSession: (workspaceId, profileId, session, model, context) =>
				this.creatingAgent(async () => {
					const workspace = this.cliWorkspace(workspaceId);
					const before = this.modelAgentIds();
					// The agent picker's two ways on (`AgentProfilePicker`): another
					// worktree's session in that worktree, the rest here — always in
					// DevHub's conversation view, which is what can be read from here.
					if (session.worktree !== undefined) {
						await this.resumeSessionElsewhere(
							{
								place: workspacePlaceOf(workspace),
								profileId,
								session: session.id,
								worktree: session.worktree,
								...(session.cwd === undefined ? {} : { cwd: session.cwd }),
							},
							"none",
							model,
						);
					} else {
						await this.dispatchAwaiting({
							type: "create_agent",
							workspaceId: workspace.id,
							profileId: agentProfileId(profileId),
							agentPresentation: agentPresentation("gui"),
							resume: sessionId(session.id),
							focus: "none",
							...(model === undefined ? {} : { model }),
						});
					}
					const created = newAgent(before);
					if (created === undefined)
						throw new Error("DevHub はエージェントを始めませんでした。");
					return created;
				}, context),
			pastSessionsIn: async (folder, machine, profileId, scope) => {
				// The same listing, for a folder no workspace need have open.
				const place = tellPlace(folder, machine);
				const { runtime, profile } = await this.sessionsProfile(
					place,
					profileId,
				);
				return listPastSessions(
					runtime,
					profile,
					place.path,
					scope,
					await this.listingContext(runtime, place.path, profile.kind),
				);
			},
			sessionPresent: async (folder, machine, profileId, session) => {
				const { runtime, profile } = await this.sessionsProfile(
					tellPlace(folder, machine),
					profileId,
				);
				return sessionPresent(runtime, profile, folder, session);
			},
			switchedModel: (profileId) => {
				const configured = this.configuredProfile(profileId);
				return configured === undefined
					? undefined
					: switchedModel(
							configured.kind,
							configured.args,
							this.config.agents.claude.model,
						);
			},
			knownSession: (profileId, session) => {
				const kind = this.configuredProfile(profileId)?.kind;
				return (
					(isFollowedKind(kind)
						? this.sessionMeta.known(kind).get(session)
						: undefined) ?? {}
				);
			},
			resumeSessionIn: (folder, machine, profileId, session, model, context) =>
				this.creatingAgent(async () => {
					const place = tellPlace(folder, machine);
					const before = this.modelAgentIds();
					if (session.worktree !== undefined) {
						// Another worktree of the clone at `folder`: opened, or checked
						// out again, unfocused (`resumeSessionElsewhere`).
						await this.resumeSessionElsewhere(
							{
								place,
								profileId,
								session: session.id,
								worktree: session.worktree,
								...(session.cwd === undefined ? {} : { cwd: session.cwd }),
							},
							"none",
							model,
						);
					} else {
						// An Agent asking, not a person: the folder in the Sidebar,
						// nothing selected, shown or focused (as `workspace open`).
						const workspaceId = await this.openFolderUnfocused(
							requestedLocation(place),
						);
						await this.dispatchAwaiting({
							type: "create_agent",
							workspaceId,
							profileId: agentProfileId(profileId),
							agentPresentation: agentPresentation("gui"),
							resume: sessionId(session.id),
							focus: "none",
							...(model === undefined ? {} : { model }),
						});
					}
					const created = newAgent(before);
					if (created === undefined)
						throw new Error("DevHub はエージェントを始めませんでした。");
					return created;
				}, context),
			pathKind: (path, machine) =>
				runtimeFor(workspaceLocation(tellPlace(path, machine))).stat(path),
			removedWorktree: (folder, machine) => {
				const gone = removedWorktreeAt(
					this.state.removed_worktrees,
					machine,
					folder,
				);
				return gone === undefined
					? undefined
					: { clone: gone.repository, worktree: gone.path };
			},
			setSessionMeta: (profileId, session, key, value) => {
				const kind = this.configuredProfile(profileId)?.kind;
				if (kind === undefined)
					throw new Error(
						`'${profileId}' というエージェントのプロファイルはありません。`,
					);
				return this.sessionMeta.set(
					kind,
					session,
					key,
					value,
					isFollowedKind(kind)
						? sessionNameOf(this.state.session_names, kind, session)
						: undefined,
				);
			},
		};
	}

	/**
	 * `--tell workspace close`: Close Workspace by the window's own intents
	 * (`closeAsTheWindowDoes`), with the folder question decided by the same
	 * predicate `closeWorkspaceOrWorktree` reads. Nothing is drawn: no sheet
	 * is raised for the confirmation, and a question the workbench raises
	 * while it unloads is answered with its own cancel (the close then stops
	 * at its editor step, as a vetoed one does) instead of going on screen.
	 */
	private async closeWorkspaceFromCli(
		workspaceId: string,
		answers: TellCloseAnswers,
		/** Whether its worktree holds changes, as just read; absent: the last poll's. */
		dirty?: boolean,
	): Promise<TellClosed> {
		const workspace = this.cliWorkspace(workspaceId);
		const id = workspace.id;
		const repository = this.lastRepositoryStatus.workspaces.find(
			(entry) => entry.workspaceId === id,
		);
		const surfaceKey = `workspace-editor:${id}`;
		this.unattendedWorkbenches.add(surfaceKey);
		try {
			return await closeAsTheWindowDoes(
				{
					id,
					label:
						this.snapshot()?.workspaces.find((one) => one.id === id)?.label ??
						workspace.root,
					scratch: id === this.coordinator.model.scratchWorkspaceId,
					orchestrator: id === this.coordinator.model.orchestratorWorkspaceId,
					closing: workspace.close.kind === "running",
					worktree: closingDeletesWorktree(repository, workspace.root)
						? {
								root: workspace.root,
								branch: repository?.branch,
								dirty: dirty ?? repository?.dirty,
							}
						: undefined,
				},
				answers,
				{
					dispatch: (intent) => this.dispatchAwaiting(intent),
					inspect: () => this.closeInspection(id),
					failure: () => {
						const still = this.coordinator.model.workspace(id);
						if (still === undefined) return undefined;
						const close = still.close;
						return close.kind === "failed"
							? `クローズが ${close.step} の段階で止まりました（${close.diagnostic}${close.detail === undefined ? "" : `: ${close.detail}`}）。ワークスペースは開いたままで、それまでに行った処理はそのまま残ります。`
							: "クローズが完了せず、ワークスペースは開いたままです。";
					},
				},
			);
		} finally {
			this.unattendedWorkbenches.delete(surfaceKey);
		}
	}

	/**
	 * The workbenches a command line is closing, by surface key: a question
	 * one of them raises is nobody's to answer, so it is cancelled rather
	 * than drawn (`DevHubDialogMainService`).
	 */
	private readonly unattendedWorkbenches = new Set<string>();

	/** The model's Agent a CLI named by its id. */
	private cliAgent(id: string): Agent {
		const agent = this.coordinator.model.agent(parseAgentId(id));
		if (!agent) throw new Error(`エージェント ${id} はいません`);
		return agent;
	}

	/** The model's Workspace a CLI named by its id. */
	private cliWorkspace(id: string): Workspace {
		const workspace = this.coordinator.model.workspace(this.workspaceIdOf(id));
		if (!workspace) throw new Error(`no workspace ${id} is open`);
		return workspace;
	}

	/** The model's own id for a Workspace the CLI named by its string. */
	private workspaceIdOf(id: string): WorkspaceId {
		const workspace = this.coordinator.model.workspaces.find(
			(candidate) => candidate.id === id,
		);
		if (!workspace) throw new Error(`no workspace ${id} is open`);
		return workspace.id;
	}

	/**
	 * An Agent's model, the one its start chose, and its profile's own, for
	 * `--tell agent list` (absent: none), to say where its model came from.
	 */
	private agentModels(
		agentId: AgentId,
		profileId: string,
		model: string | undefined,
	): {
		readonly model?: string;
		readonly chosenModel?: string;
		readonly profileModel?: string;
	} {
		const configured = this.configuredProfile(profileId);
		const own =
			configured?.kind === "claude" ? modelOf(configured.args) : undefined;
		const chosen = this.coordinator.model.agent(agentId)?.profile.chosenModel;
		return {
			...(model === undefined ? {} : { model }),
			...(chosen === undefined ? {} : { chosenModel: chosen }),
			...(own === undefined ? {} : { profileModel: own }),
		};
	}

	/** The open Workspaces as `--tell workspace list` reports them. */
	private tellWorkspaces(): readonly TellWorkspace[] {
		const snapshot = this.snapshot();
		const context = this.coordinator.model.selection.context;
		const selected =
			context.kind === "workspace"
				? context.workspaceId
				: context.kind === "agent"
					? this.coordinator.model.workspaceForAgent(context.agentId)?.id
					: undefined;
		const rounds = this.repositoryStatus.rounds();
		return snapshot.workspaces.map((workspace) => {
			const repository = this.lastRepositoryStatus.workspaces.find(
				(entry) => entry.workspaceId === workspace.id,
			);
			const named =
				repository?.branch === undefined
					? undefined
					: issueFromBranch(repository.branch);
			// A tracker's Issue is numbered where the branch says; a bare number
			// where the checkout numbers its Issues.
			const issueRepository = named?.in ?? repository?.issueRepository;
			return {
				id: workspace.id,
				name: workspace.label,
				root: workspace.root,
				machine:
					workspace.location.kind === "ssh"
						? `ssh:${workspace.location.host}`
						: "local",
				scratch: workspace.id === snapshot.scratchWorkspaceId,
				orchestrator: workspace.id === snapshot.orchestratorWorkspaceId,
				managed: workspace.managed,
				selected: workspace.id === selected,
				branch: repository?.branch,
				worktreeOf:
					repository?.mainWorktree !== undefined &&
					repository.mainWorktree !== workspace.root
						? repository.mainWorktree
						: undefined,
				repositoryUrl: repository?.repositoryUrl,
				issue:
					named === undefined || issueRepository === undefined
						? undefined
						: `https://github.com/${issueRepository.owner}/${issueRepository.repository}/issues/${String(named.number)}`,
				// The row tooltip's facts, from the same projection it draws.
				review: tellReview(
					repository,
					rounds.find((round) => round.workspaceId === workspace.id)
						?.lastRepositoryRound.at,
					this.lastRepositoryStatus.diagnostic,
				),
				agents: workspace.agents.map((agent) => ({
					id: agent.id,
					name: agent.displayName,
					workspaceId: workspace.id,
					profileId: agent.profileId,
					kind: agent.profileKind,
					presentation: agent.presentation === "gui" ? "gui" : "tui",
					status: agent.status,
					unread: agent.unread,
					activity: agent.activity,
					...(agent.asleep === true ? { asleep: true as const } : {}),
					controlState: agent.controlState.kind,
					failure:
						agent.failure === undefined
							? undefined
							: { code: agent.failure.code, detail: agent.failure.detail },
					promptCache: agent.promptCache,
					meta: agent.meta ?? {},
					managed: agent.managed === true,
					...this.agentModels(
						parseAgentId(agent.id),
						agent.profileId,
						agent.model,
					),
				})),
			};
		});
	}

	/**
	 * `--tell issue assign`, its first half: everything that can be settled
	 * before an agent is started — the repository (its clone the one rule's,
	 * `cloneForAssignment`, on whichever machine it is), the fetch and the
	 * branch's folder. It runs when the command is typed, whether or not a
	 * slot is free; only the start of the agent (`assignIssueFromCli`) waits
	 * for one.
	 */
	private async prepareIssueFromCli(
		request: IssueAssignRequest,
	): Promise<PreparedIssue> {
		// Everything is named (`tell/service.ts` refuses a call that leaves a
		// choice open): no branch derived, no profile, mode or action taken
		// from the settings or the first of a list, and the clone is the one
		// rule's or a refusal. What the command line gets must not move when
		// the settings do.
		const config = this.config;
		const item = parseGitHubItemUrl(request.url);
		if (!item)
			throw new Error(
				"GitHub の Issue またはプルリクエストの URL ではありません。",
			);
		// The clone is the one rule's (`cloneForAssignment`), out of every
		// clone the Assign Issue sheet would list — the open Workspaces with
		// their machines, so one on an SSH host is seen — and it keeps its
		// machine from here to the folder and the agent.
		const open = this.coordinator.model.workspaces.map((workspace) => ({
			id: workspace.id,
			place: workspace.location,
		}));
		const clone = cloneForAssignment(
			request.repository,
			await this.deadlinedLookup(
				`${request.repository.owner}/${request.repository.repository}`,
				(cancel) =>
					findClones(
						config,
						(place) => this.gitCommand(runtimeFor(workspaceLocation(place))),
						request.repository,
						open.map((workspace) => workspace.place),
						cancel,
					),
			),
			open,
			request.workspace,
		);
		// `origin` is fetched once, first, inside: a fetch that fails stops
		// here with git's reason unless `--offline` said to go on from the copy
		// on disk — the window's "Start from the copy on this machine".
		const { place, origin } = await this.issueFolder(
			{
				issueUrl: request.url,
				place: clone,
				...(request.branch === undefined
					? {}
					: { branch: request.branch, inRoot: request.place === "root" }),
				...(request.offline ? { allowStaleBase: true } : {}),
			},
			request.worktreeName,
		);
		return { place, origin };
	}

	/**
	 * `--tell issue assign`, its second half: the Assign Issue sheet's steps
	 * after the folder is decided, with the person's choices given as
	 * arguments — open the folder, then the agent.
	 */
	private async assignIssueFromCli(
		request: IssueAssignRequest,
		prepared: PreparedIssue,
		context: SessionContext | undefined,
	): Promise<{
		readonly workspaceId: string;
		readonly agentId: string | undefined;
		readonly origin: "fetched" | "on-disk" | undefined;
	}> {
		const config = this.config;
		const { place: folder, origin } = prepared;
		if (request.editorOnly) {
			// The folder in the Sidebar, as `workspace open` puts it there.
			return {
				workspaceId: await this.openFolderUnfocused(
					requestedLocation(folder),
					"automatic",
					openerOf(request.managed),
				),
				agentId: undefined,
				origin,
			};
		}
		const profile = config.agentProfiles.find(
			(candidate) => candidate.id === request.profile,
		);
		if (profile === undefined)
			throw new Error(
				`'${String(request.profile)}' というエージェントのプロファイルはありません。`,
			);
		const action =
			request.action === undefined
				? undefined
				: config.agentActions.find(
						(candidate) =>
							candidate.enabled &&
							candidate.trigger === "issue" &&
							candidate.id === request.action,
					);
		if (request.action !== undefined && action === undefined)
			throw new Error(
				`'${request.action}' という Issue のアクションはありません。`,
			);
		const agent = await this.creatingAgent(async () => {
			const before = this.modelAgentIds();
			await this.assignIssue(
				{
					issueUrl: request.url,
					place: folder,
					profileId: profile.id,
					...(action === undefined ? {} : { actionId: action.id }),
					...(request.name === undefined ? {} : { name: request.name }),
				},
				{
					review: false,
					focus: "none",
					...(request.managed === undefined
						? {}
						: { managed: request.managed }),
					...(request.model === undefined ? {} : { model: request.model }),
				},
			);
			return this.coordinator.model.workspaces
				.flatMap((workspace) => workspace.agents)
				.find((candidate) => !before.has(candidate.id));
		}, context);
		return {
			workspaceId:
				agent?.workspaceId ??
				(await this.openFolderUnfocused(
					requestedLocation(folder),
					"automatic",
					openerOf(request.managed),
				)),
			agentId: agent?.id,
			origin,
		};
	}

	/**
	 * The roots of the open Workspaces **on one machine**.
	 *
	 * Machine-scoped for the same reason `terminalProfileFor` is: `/srv/app` on
	 * two computers is two folders, and a matcher handed both roots answers one
	 * of them with the other's Workspace. That is not a near miss — it is a
	 * file from this Mac opened into a window showing somebody's server, or the
	 * reverse, and neither of them says anything is wrong.
	 */
	/**
	 * Where a relative path in Agent `agentId`'s conversation is looked for
	 * after its directory, in order: its Workspace's folder; and for the
	 * orchestrator and its forks — whose words are about the members' files —
	 * each managed agent's folder on the same machine. The first that names
	 * a file is the one linked.
	 */
	private conversationFolders(agentId: string): readonly string[] {
		const model = this.coordinator.model;
		const own = model.workspaceForAgent(parseAgentId(agentId));
		const folders: string[] = [];
		const add = (folder: string | undefined) => {
			if (folder !== undefined && !folders.includes(folder))
				folders.push(folder);
		};
		add(own?.root);
		const orchestrator = this.orchestrator;
		if (
			orchestrator !== undefined &&
			(agentId === orchestrator.orchestratorAgentId ||
				orchestrator.isFork(agentId))
		) {
			const machine = this.agentMachine(parseAgentId(agentId));
			for (const workspace of model.workspaces)
				if (
					runtimeIdFor(workspace.location) === machine &&
					workspace.agents.some((agent) => agent.managed === true)
				)
					add(workspace.root);
		}
		return folders;
	}

	/**
	 * A linked file, looked at on `machine`: there or not — or, when the
	 * machine, its connection or the probe failed, said as that
	 * (`fileUncheckable`), never as "not found".
	 */
	private async checkLinked(
		machine: RuntimeId,
		path: string,
	): Promise<ResolvedPath> {
		return checkLinkedFile(
			runtimeById(machine),
			path,
			machine === "local"
				? "この Mac のファイルシステム"
				: `${machine.replace(/^ssh:/u, "")} への接続`,
		);
	}

	/** The open Workspaces' folders on `machine`. */
	private rootsOn(machine: RuntimeId): readonly string[] {
		return this.coordinator.model.workspaces
			.filter((workspace) => runtimeIdFor(workspace.location) === machine)
			.map((workspace) => workspace.root);
	}

	/** Every open Workspace, as the routing rule (`route.ts`) reads one. */
	private routableWorkspaces(): readonly RoutableWorkspace[] {
		return this.coordinator.model.workspaces.map((workspace) => ({
			workspaceId: workspace.id,
			root: workspace.root,
			machine: runtimeIdFor(workspace.location),
			agents: workspace.agents.map((agent) => agent.id),
		}));
	}

	/**
	 * The Agent `routeOpen` answered with, as the model holds it.
	 *
	 * It cannot miss: the rule answers with an id out of the very list this
	 * class handed it a moment ago, and nothing runs in between. If it ever did
	 * miss, the list asked and the list answered from would have to be two
	 * lists — and going on from there would be splitting somebody's window for
	 * an Agent that is not there.
	 */
	private runningAgent(id: string) {
		const agent = this.coordinator.model.agent(parseAgentId(id));
		if (!agent) {
			throw new Error(`no Agent ${id} is running`);
		}
		return agent;
	}

	/** The one Workspace rooted at a path on a machine — `workspaceRoots`' inverse. */
	private workspaceAt(root: string, machine: RuntimeId): Workspace {
		const workspace = this.coordinator.model.workspaces.find(
			(candidate) =>
				candidate.root === root && runtimeIdFor(candidate.location) === machine,
		);
		if (!workspace) {
			throw new Error(`${root} をルートとするワークスペースはありません`);
		}
		return workspace;
	}

	private workspaceRoots(machine: RuntimeId): readonly string[] {
		return this.coordinator.model.workspaces
			.filter((workspace) => runtimeIdFor(workspace.location) === machine)
			.map((workspace) => workspace.root);
	}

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
			accepted: (config, from) => {
				// Entries of the file still left out still stand: said again by
				// `refused` only when they change.
				if (this.settings.refusal === undefined) this.resolve(SETTINGS_REFUSED);
				this.settingsAccepted(config);
				this.voiceSetup?.settingsChanged();
				// An extension enabled, disabled, granted or set: the broker hears it.
				this.extensionsChanged();
				// The Settings window answers its own write with a snapshot.
				if (from === "file") publishSettingsSnapshot();
			},
			refused: (notice) => {
				this.report(this.noticeOf(notice, { key: SETTINGS_REFUSED }));
				publishSettingsSnapshot();
				// The hosts say the refusal beside their servers while it stands.
				this.extensionHosts?.reconfigure();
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
		// A new `[scratch] daily` names a different folder for today, and that
		// folder is Scratch from now on; the old one stays as an ordinary row.
		// Not caught here: a failure goes to the main process's root.
		void this.scratch.settingsAccepted(config.scratch.daily);
		// `[[orchestrator.timers]]` and `[orchestrator.github]` move with them.
		this.orchestrator?.timers.sync();
		this.orchestrator?.settingsChanged();
		this.followGitHub();
		this.applyChordLayout();
		// The key hints read the bindings with the snapshot.
		this.sendSnapshot(this.snapshot());
		// Before the pages are told, because this one is not a message to a page:
		// it changes what the OS appearance is for the whole process, and every
		// workbench and the shell's own chrome follow from that.
		appearanceMode().apply(config.appearance.mode);
		// The theme the settings name now. A change recolours the window, the
		// pages, the panes and every workbench (`bootstrapShell` listens).
		const theme = shellThemeIfInstalled();
		theme?.configure(themeSelectionOf(config), customThemesOf(config));
		for (const problem of theme?.takeProblems() ?? []) {
			this.noteFailure(
				new NamedFailure(
					withDetail(errorWireAt("color_theme_unavailable"), problem),
				),
			);
		}
		this.publishAppearance();
		this.publishNoticeSettings();
		this.publishProfiles();
		this.publishUnusableProfiles(config);
		// `[secrets] remember_until_quit` may have changed: nothing kept is used again.
		this.#secretResolver?.forget();
		this.#credentials?.forget();
		this.#sshSecrets?.forget();
		void this.sweepSnapshotSecrets();
		this.publishActions();
		// `[agents] auto_compact_*` is read when a conversation changes; an
		// idle one would not notice the setting turned on until too late.
		this.conversationEngine?.settingsChanged();
		this.agentWiring?.conversations.registry.reconsiderCacheKeeping();
		// `[claude] api_switch` turned on shows the Usage popup's API part, and
		// off takes it away: redrawn now, the spend read at once when unknown.
		this.send(
			CHANNELS.usageLimitsChanged,
			this.usageLimitsWire(this.usageLimits.wire()),
		);
	}

	//#endregion

	//#region the page

	/**
	 * The person started an operation — from the window, or with a `devhub`
	 * command they typed; where it came from does not matter.
	 *
	 * Starting one is one of the three things that retire a failure: they have
	 * moved on, and a report about the last thing is in the way of the next.
	 * The page that draws notices cannot see this for itself and does not want
	 * to: main sees every dispatch a page makes and every command typed, so
	 * main says so. `dispatchOwn` deliberately does not, because DevHub raising
	 * its own intent is not the person starting an action.
	 */
	/**
	 * The person handing an Agent over to the orchestrator from the window:
	 * an Agent row's Manage with Orchestrator, `Cmd+Q Shift+M` on the
	 * selected Agent. The flag moves (`set_agent_managed`: its Workspace goes
	 * under management with it), and the orchestrator is told so it adopts
	 * the Agent (`OrchestratorService.handedOver`). `agent manage` is the
	 * orchestrator's own word and tells it nothing. Never the orchestrator
	 * itself; a press that changes nothing tells nothing.
	 */
	/**
	 * An Agent row menu's (or chord's) Manage with Orchestrator: the person's
	 * act, so the orchestrator is told. A refusal (the orchestrator's own
	 * Agent, a terminal) is said on the toast: nothing else on screen moves.
	 */
	manageAgent(agentId: string): void {
		void this.handAgentOver(parseAgentId(agentId)).catch(
			this.sayFailure(
				`${this.agentCalled(agentId)} をオーケストレーターの管理下に置く処理`,
			),
		);
	}

	/** The orchestrator lets go of a Workspace; a refusal is said, not dropped. */
	releaseWorkspace(workspaceId: WorkspaceId): void {
		void this.dispatchAwaiting({
			type: "set_workspace_managed",
			workspaceId,
			managed: false,
		}).catch(
			this.sayFailure("ワークスペースをオーケストレーターの管理から外す処理"),
		);
	}

	private async handAgentOver(agentId: AgentId): Promise<IntentOutcome> {
		if (agentId === this.orchestrator?.orchestratorAgentId)
			throw namedFailure(
				new Error(
					"Orchestrator 自身は管理下に置けません。ほかのものを管理する側です。",
				),
			);
		const terminal = this.coordinator.model.workspaces
			.flatMap((workspace) => workspace.agents)
			.find((agent) => agent.id === agentId && !turnReadable(agent));
		if (terminal !== undefined)
			throw namedFailure(
				new Error(terminalRefusal(`${terminal.displayName} は管理できません`)),
			);
		const before = this.agentManaged(agentId);
		const settled = await this.dispatchAwaiting({
			type: "set_agent_managed",
			agentId,
			managed: true,
		});
		if (before === false) {
			const workspaceId = this.coordinator.model.workspaces.find((workspace) =>
				workspace.agents.some((agent) => agent.id === agentId),
			)?.id;
			const branch = this.lastRepositoryStatus.workspaces.find(
				(one) => one.workspaceId === workspaceId,
			)?.branch;
			void this.orchestrator
				?.handedOver(agentId, branch ?? undefined)
				.catch(
					this.sayFailure(
						`${this.agentCalled(agentId)} を引き受けたことをオーケストレーターに伝える処理`,
					),
				);
		}
		return settled;
	}

	/** Whether an open Agent is managed now; undefined when it is not open. */
	private agentManaged(agentId: AgentId): boolean | undefined {
		for (const workspace of this.coordinator.model.workspaces)
			for (const agent of workspace.agents)
				if (agent.id === agentId) return agent.managed === true;
		return undefined;
	}

	private async dispatchFromPage(wire: AppIntentWire): Promise<AppOutcomeWire> {
		// Not awaited: the sheet stands until the person answers it.
		if (wire.type === "open_notification_history") {
			this.openNotificationHistorySaid();
			return { kind: "noop", snapshot: this.snapshot() };
		}
		let intent: UserIntent;
		try {
			intent = intentFromWire(wire);
		} catch (error) {
			throw namedFailure(error);
		}
		const settled =
			intent.type === "set_agent_managed"
				? await this.handAgentOver(intent.agentId)
				: await this.dispatchAwaiting(intent);
		// Chosen again where it already was: the selection did not move
		// (`arrivedAtWorkspace`), and the person still went there.
		if (intent.type === "select_context") {
			const chosen = this.selectedWorkspace();
			if (chosen !== undefined) this.personWentTo(chosen.location);
		}

		// Selecting the Editor activity is the moment its view has to exist. It is
		// done here rather than in the model because a view is an effect on the
		// window, and the model does not have windows.
		return this.outcomeOf(settled);
	}

	/**
	 * Retry on the notice of an Agent whose machine is held for a Tailscale
	 * sign-in that failed, or whose start failed there
	 * (`model/agentFailureNotice.ts`): it signs in again where the last sign-in
	 * did not finish, starts again an Agent whose start failed, and asks the
	 * machine again — and the round it ends with says what stands now.
	 */
	private async startAgentAgain(agentId: AgentId): Promise<void> {
		const workspace = this.coordinator.model.workspaceForAgent(agentId);
		if (workspace === undefined)
			throw namedFailure(
				new Error(`エージェント ${agentId} は開いていません。`),
			);
		const machine = this.machineOf(workspace.id);
		if (machine === undefined)
			throw namedFailure(
				new Error(
					`${agentId} のワークスペースは DevHub の知るマシンにありません。`,
				),
			);
		const runtime = runtimeById(machine);
		if (
			runtime instanceof SshRuntime &&
			runtime.tailscaleSignIn()?.kind === "failed"
		) {
			// Not awaited: it waits on the person signing in, which the
			// machine's notice says meanwhile.
			runtime.retryTailscaleSignIn().catch((failure: unknown) => {
				this.machineConditions.pressFailed(
					machine,
					`${machine} から DevHub に返事がありません。` +
						namedFailure(failure, "再試行").wire.summary,
				);
			});
		}
		this.agentWiring?.retryStart(agentId);
		await this.dispatchAwaiting({ type: "reconcile_agent", agentId });
	}

	private async pickFolder(): Promise<string | undefined> {
		const window = shellWindowIfCreated()?.window;
		const options: Electron.OpenDialogOptions = {
			properties: ["openDirectory", "createDirectory"],
		};
		const picked =
			window === undefined || window.isDestroyed()
				? await electron.dialog.showOpenDialog(options)
				: await electron.dialog.showOpenDialog(window, options);
		return picked.canceled ? undefined : picked.filePaths[0];
	}

	/**
	 * Clone with the `git` this DevHub resolved, not whatever a `git` on some
	 * PATH turns out to be.
	 *
	 * The same lookup every runtime goes through, in the same environment the
	 * terminals and Agents get, so a clone can only fail for reasons the person
	 * can see — and "there is no git here" is one of them, said plainly.
	 */
	private async gitCommand(
		runtime: Runtime = localRuntime(),
	): Promise<GitCommand> {
		const git = await runtime.resolveProgram(
			this.config.runtimes.git,
			this.launchEnvironment["PATH"] ?? "",
		);
		if (git.kind === "unavailable") {
			throw new NamedFailure(
				withSummary(
					errorWireAt("workspace_unavailable"),
					this.executableMissingMessage(git),
				),
			);
		}
		return {
			runtime,
			git: git.value,
			// No environment: git runs in its machine's own
			// (`runtime.environment()`, see `GitCommand.runtime`). A host
			// resolves git to an absolute path too, so the shape of the
			// resolution says nothing about which machine's HOME to use.
		};
	}

	/**
	 * The folder an Issue is worked in: made or found, and nothing more.
	 *
	 * The worktree, if one was asked for — or the one the branch is already in,
	 * which `ensureWorktree` switches to rather than duplicating — or the clone
	 * as it stands. This comes before the agent question because the question
	 * is about a folder: its earlier sessions, read by path on its machine, are
	 * what a person assigning review comments wants. Opening it is not part of
	 * this: a Workspace opened here would be selected, its editor started and the
	 * keyboard taken from the question still being asked. The folder becomes a
	 * Workspace in `assignIssue`, once an agent is chosen for it, and a person
	 * who declines keeps only the worktree on disk.
	 */
	private async prepareIssueFolder(
		request: IssueFolderRequest,
	): Promise<WorkspacePlaceWire> {
		return (await this.issueFolder(request)).place;
	}

	/**
	 * `prepareIssueFolder`, with what became of the fetch: the command line
	 * says when it went on from the copy on disk.
	 *
	 * `origin` is fetched once, first, before anything is decided about the
	 * branch (`prepareIssueCheckout`) — unless the window's flow already did
	 * and hands the result in, which is then all there is. The clone as it
	 * stands asks nothing of the remote, so it fetches nothing.
	 */
	private async issueFolder(
		request: IssueFolderRequest,
		folderName?: string,
	): Promise<{
		readonly place: WorkspacePlaceWire;
		readonly origin: "fetched" | "on-disk" | undefined;
	}> {
		const item = parseGitHubItemUrl(request.issueUrl);
		if (!item) {
			throw workspaceFailure(
				"GitHub の Issue またはプルリクエストの URL ではありません。",
			);
		}
		const place = request.place;
		if (!request.branch) return { place, origin: request.origin };
		const checkout = await prepareIssueCheckout(
			await this.gitCommand(runtimeFor(workspaceLocation(place))),
			place.path,
			// Which work this is — an Issue, or a pull request whose branch
			// already exists — follows from the URL rather than from a second
			// field beside it, because two facts saying the same thing can
			// disagree. It also names the folder (`worktreeDirectory`).
			item,
			request.branch,
			{
				inRoot: request.inRoot === true,
				allowStaleBase: request.allowStaleBase,
				origin: request.origin,
				...(folderName === undefined ? {} : { folderName }),
			},
		);
		// A worktree of a repository on a host is beside it, on that host: git
		// made it there, and there is nowhere else it could be. So the place the
		// flow was working in decides the machine, and only the path moves.
		return {
			place: { ...place, path: checkout.path },
			origin: checkout.origin,
		};
	}

	/**
	 * Open the Issue's folder, start the agent chosen for it there, and tell it
	 * about the Issue — one act, because it is what choosing the agent means.
	 *
	 * Opening is going there, the same as opening any folder: the Workspace is
	 * selected (made, or the one already open for that folder) and the keyboard
	 * lands as `arrive` says. Which workspace it is comes from the selection
	 * rather than from matching the path back, because opening a folder *is*
	 * selecting it and the root is canonicalised on the way in.
	 *
	 * Nothing is written down about which Issue this workspace is for. The
	 * branch the flow made carries the number (`feature/128-…`), and the branch
	 * is the whole of the link — so a worktree made for the Issue shows it, and
	 * "in this workspace" on a branch that says nothing about an Issue shows
	 * nothing, which is the point: a record would have claimed the Issue while
	 * `master` was checked out.
	 */
	private async assignIssue(
		request: IssueAssignment,
		how: IssuePromptHow = {},
	): Promise<AppOutcomeWire> {
		const item = parseGitHubItemUrl(request.issueUrl);
		if (!item) {
			throw workspaceFailure(
				"GitHub の Issue またはプルリクエストの URL ではありません。",
			);
		}
		const opening = requestedLocation(request.place);
		if (request.editorOnly === true) {
			// "Just open the editor": the folder becomes the selected Workspace
			// with its editor, and no agent is started or told anything.
			return this.openFolder(opening);
		}
		// One agent per Issue: the Sidebar, the window's sheet and `issue
		// assign` all start here, so a second agent for work that already has
		// one is refused here and nowhere else — before anything is opened.
		const refusal = startRefusal(
			this.coordinator.model.workspaces.flatMap((workspace) =>
				workspace.agents.map((agent) => ({
					name: agent.displayName,
					...(agent.meta === undefined ? {} : { meta: agent.meta }),
				})),
			),
			item,
		);
		if (refusal !== undefined) throw workspaceFailure(refusal);
		const quiet = how.focus === "none";
		let workspaceId: WorkspaceId;
		if (quiet) {
			workspaceId = await this.openFolderUnfocused(
				opening,
				"automatic",
				openerOf(how.managed),
			);
		} else {
			// The window's own Assign Issue (prefix `i`): the person's open.
			await this.openFolder(opening, undefined, "automatic", "for-agent");
			workspaceId = this.openedWorkspaceId(opening);
		}
		// Not `openFolder(opening, withAgent)`: this flow has more to do around
		// the creation than that shortcut can express — the Agent goes beside the
		// editor when the person asked for that, it may resume a session, and the
		// Issue's prompt is queued against whichever Agent it produced — but
		// *which workspace opening produced* is the same fact, read the same way.
		const agentsBefore = new Set(
			this.coordinator.model.workspaces.flatMap((workspace) =>
				workspace.agents.map((agent) => agent.id),
			),
		);
		// The name the person gave it, as Rename… gives one: kept with its
		// session, shown wherever a given name is — the one its folder's trust
		// question names it by, and the one the orchestrator hears it by.
		const name = request.name?.trim();
		// A past session is resumed and then told about the Issue, through the
		// same queue a new Agent's first message goes through.
		const settled = await this.dispatchAwaiting({
			type: "create_agent",
			workspaceId,
			profileId: agentProfileId(request.profileId),
			...(request.resume === undefined
				? {}
				: { resume: sessionId(request.resume) }),
			...(quiet ? { focus: "none" as const } : {}),
			// `issue assign --model`: chosen.
			...(how.model === undefined
				? {}
				: { model: { name: how.model, chosen: true } }),
			...(name === undefined || name.length === 0 ? {} : { name }),
		});
		const started = (): Agent | undefined =>
			this.coordinator.model.workspaces
				.find((workspace) => workspace.id === workspaceId)
				?.agents.find((agent) => !agentsBefore.has(agent.id));
		const named = started();
		// The item linkage, the one rule (`orchestrator/invariant.ts`): the
		// agent an Issue or a pull request is assigned to is linked to it by
		// its meta `issue=` (the item's URL, either kind), written here and
		// nowhere else.
		if (named !== undefined)
			await this.dispatchAwaiting({
				type: "set_agent_meta",
				agentId: named.id,
				key: ISSUE_LINK_KEY,
				value: `https://github.com/${item.owner}/${item.repository}/${item.kind === "pull" ? "pull" : "issues"}/${String(item.number)}`,
			});
		this.queueIssuePrompt(agentsBefore, item, request.actionId, how);
		return this.outcomeOf(settled);
	}

	/**
	 * The branch this Issue or pull request already has, and what this clone can
	 * do with it.
	 *
	 * Two questions with one answer. GitHub is asked what the branch *is* — a
	 * pull request's head, an Issue's linked branch — and git is asked whether
	 * this checkout can have it: is there a remote it can be fetched from, is it
	 * here already, and is it already checked out somewhere.
	 *
	 * `origin` is not fetched here: the flow fetched it once, first
	 * (`fetchForAssignment`), and its refs are what this reads — a pull
	 * request's head, an Issue's linked branch, a branch named for the Issue.
	 * Only a fork's remote is fetched, best effort, for a pull request out of
	 * one. What is *not* softened is GitHub refusing to talk at all — no token,
	 * no such pull request — because then the flow is offering choices about
	 * something it never read.
	 */
	private async assignmentBranch(
		url: string,
		place: WorkspacePlaceWire,
		cancel?: CancellationToken,
	): Promise<AssignmentBranchWire> {
		// Every git question below runs where the repository is; only GitHub is
		// asked from here, because the token and the network are here.
		const directory = place.path;
		const item = parseGitHubItemUrl(url);
		if (!item) {
			throw workspaceFailure(
				"GitHub の Issue またはプルリクエストの URL ではありません。",
			);
		}
		const credentials = await readGitHubToken(this.launchEnvironment);
		if (credentials.kind !== "token") {
			throw workspaceFailure(
				credentials.kind === "unauthenticated"
					? "DevHub は GitHub にサインインしていません。`gh auth login` を実行してから再試行してください。"
					: `${item.owner}/${item.repository}#${String(item.number)} について GitHub に問い合わせできませんでした: ${credentials.reason}。`,
			);
		}
		const git = await this.gitCommand(runtimeFor(workspaceLocation(place)));
		if (item.kind === "pull") {
			const head = await readPullRequestHead(item, credentials.token);
			// A branch in somebody else's copy is reachable only through a remote
			// that is already there. DevHub does not add one: a flow that assigns
			// work is not the place to change the person's remotes, and the row it
			// would enable is one they can decline for a reason it can state.
			const sameRepository =
				head.owner.toLowerCase() === item.owner.toLowerCase() &&
				head.repository.toLowerCase() === item.repository.toLowerCase();
			const remote = sameRepository
				? "origin"
				: await remoteForRepository(
						git,
						directory,
						head.owner,
						head.repository,
					);
			// `origin` was fetched as the flow began; a fork's copy was not.
			if (remote !== undefined && remote !== "origin")
				await fetchBranchFrom(git, directory, remote, head.branch, cancel);
			const whereabouts = await this.branchWhereabouts(
				git,
				directory,
				head.branch,
				sameRepository ? undefined : `${head.owner}/${head.repository}`,
			);
			return head.state === undefined
				? whereabouts
				: { ...whereabouts, pullRequestState: head.state };
		}
		// GitHub's own record first — the branch its Create a branch button made
		// — and only then the convention, which is a guess about a name and is
		// consulted exactly because most Issues have no record to read.
		const linked = await readIssueLinkedBranch(item, credentials.token);
		// Both answers are looked for in refs the flow's first fetch brought up
		// to date, the linked one included: a branch GitHub's button made a
		// minute ago is on `origin`, and now in this clone's refs too.
		const branch =
			linked ?? (await this.branchNamedFor(git, directory, item, cancel));
		if (branch === undefined) return { reachable: false };
		// An Issue's branch that this clone cannot reach is no branch at all for
		// this question: a link to one that was deleted, or that lives in some
		// other copy, or a name nobody pushed. Unlike a pull request's head it is
		// nobody's work to protect, so the Issue is offered as not started — and
		// the new branch is made from the default branch — rather than offered
		// a branch that `git worktree add` can never check out.
		return issueBranchPlan(
			await this.branchWhereabouts(git, directory, branch, undefined),
		);
	}

	/**
	 * A branch on this machine or on `origin` that names the Issue.
	 *
	 * The fallback for an Issue GitHub has no linked branch for, and the same
	 * rule the Sidebar reads a branch by — so a worktree somebody made by hand,
	 * or on another machine, or in a DevHub session last week, is found by the
	 * name it already has rather than being made a second time under
	 * `feature/128-wip`.
	 */
	private async branchNamedFor(
		git: GitCommand,
		directory: string,
		item: GitHubItem,
		cancel?: CancellationToken,
	): Promise<string | undefined> {
		const branches = await listBranches(git, directory, cancel);
		// The flow works in a clone of the item's own repository, so a bare
		// number is the item's, and a branch naming another repository's Issue
		// of the same number (a tracker's) is not.
		return branches.find((branch) => branchNamesIssue(branch, item, item));
	}

	/** The same three git questions, whichever kind the branch came from. */
	private async branchWhereabouts(
		git: GitCommand,
		directory: string,
		branch: string,
		fork: string | undefined,
	): Promise<AssignmentBranchWire> {
		const found = await findBranch(git, directory, branch);
		const checkedOutAt = await worktreeForBranch(git, directory, branch);
		return {
			branch,
			fork,
			reachable: found !== undefined,
			checkedOutAt,
		};
	}

	private async clone(url: string, parentDirectory: string): Promise<string> {
		return cloneProject({
			url,
			parentDirectory,
			command: await this.gitCommand(),
		});
	}

	private registerIpc(): void {
		// The perf record's main half: every request answered from here on.
		startMainPerf();
		// Every handler's failure crosses to the page as a named one
		// (`pageIpc`'s `requestFailure`), whoever registered it.
		const ipc = pageIpc();
		// A page's message that failed (nobody to answer it): the person is told.
		reportMessageFailures((failure) => {
			this.report(this.noticeOf(failure.wire));
		});
		const handle = ipc.handle;
		const receive = ipc.on;
		this.browsers?.install(handle as never, receive as never);
		this.editors?.install(handle as never, receive as never);
		if (this.extensionHosts !== undefined) {
			installExtensionHostIpc(
				this.extensionHosts,
				receive as never,
				(id, kind) => shellWindow().regions.get(id, kind),
			);
		}

		// A page host's グループ tab: its Workspace's group chat. The
		// requests of a page host name its instance (`regionInstances.ts`).
		const sideOf = (instance: number): string =>
			shellWindow().regions.get(instance, "pageHost").workspaceId;
		handle(CHANNELS.getGroup, (_event, instance: number) => {
			if (this.groups === undefined)
				throw new Error(
					"グループチャットはまだ動いていません。少ししてからやり直してください。",
				);
			return this.groups.wire(sideOf(instance));
		});
		handle(CHANNELS.groupAct, (_event, instance: number, action: GroupAction) =>
			this.groupAct(sideOf(instance), action),
		);
		// A binding of an engine the document owns (the command line with no Editor,
		// a page host's code views): for the Workspace in view.
		handle(
			CHANNELS.runDocumentBoundCommand,
			async (_event, command: unknown, args: unknown) => {
				if (
					typeof command !== "string" ||
					!Array.isArray(args) ||
					!args.every((a) => typeof a === "string")
				)
					throw new Error("the document's command request is malformed");
				const snapshot = this.chordSnapshot();
				const inView =
					snapshot === undefined
						? undefined
						: resolveChord("show_editor", snapshot);
				await this.runCommandFromEditor(
					inView?.kind === "show-workspace-page"
						? inView.workspaceId
						: undefined,
					command,
					args as string[],
				);
			},
		);
		// The terminal page (`shell/pane/PaneApp.tsx`): on screen at its area,
		// and the person's pointer on its tabs, panes and borders.
		const paneWorkspace = (workspaceId: unknown): string => {
			if (typeof workspaceId !== "string")
				throw new Error("the terminal page's request names no Workspace");
			return parseWorkspaceId(workspaceId);
		};
		handle(
			CHANNELS.paneShown,
			async (_event, workspaceId: unknown, area: unknown) => {
				const { cols, rows, least, cell } = (area ?? {}) as Record<
					string,
					unknown
				>;
				const small = (least ?? {}) as Record<string, unknown>;
				const font = (cell ?? {}) as Record<string, unknown>;
				if (
					![cols, rows, small.cols].every(
						(one) => typeof one === "number" && Number.isInteger(one),
					) ||
					![font.width, font.height].every(
						(one) => typeof one === "number" && Number.isFinite(one) && one > 0,
					)
				)
					throw new Error("the terminal page's area is malformed");
				await this.terminalLayout().shown(paneWorkspace(workspaceId), {
					cols: cols as number,
					rows: rows as number,
					least: { cols: small.cols as number },
					cell: { width: font.width as number, height: font.height as number },
				});
			},
		);
		handle(
			CHANNELS.paneAct,
			async (_event, workspaceId: unknown, words: unknown) => {
				if (
					!Array.isArray(words) ||
					!words.every((one) => typeof one === "string")
				)
					throw new Error("the terminal page's words are malformed");
				// The pointer's move is a move like a key's: what is typed
				// after it waits for where it puts the keyboard, or for its
				// end (`heldKeys.ts`).
				const ended = shellWindow().keyCommandBegan();
				const answer = this.panes().runWords("pane", words as string[], {
					...PERSON_OWN,
					workspaceId: paneWorkspace(workspaceId),
				});
				void answer.then(ended, ended);
				await this.lockMarked(true, this.inPanes(answer));
			},
		);
		handle(
			CHANNELS.paneDivide,
			async (
				_event,
				workspaceId: unknown,
				tab: unknown,
				path: unknown,
				sizes: unknown,
			) => {
				const numbers = (value: unknown): value is number[] =>
					Array.isArray(value) && value.every((one) => typeof one === "number");
				if (typeof tab !== "number" || !numbers(path) || !numbers(sizes))
					throw new Error("the terminal page's border is malformed");
				await this.terminalLayout().divide(
					paneWorkspace(workspaceId),
					tab,
					path,
					sizes,
				);
			},
		);
		// Files from the OS dropped on an Agent's page: how they go in, asked
		// in the quick pick, and a copy into the Workspace's folder made here.
		handle(
			CHANNELS.placeDroppedFiles,
			(_event, workspaceId: unknown, paths: unknown, canAttach: unknown) => {
				if (
					(workspaceId !== null && typeof workspaceId !== "string") ||
					typeof canAttach !== "boolean"
				)
					throw new Error("the dropped files' request is malformed");
				return placeDroppedFiles(
					{
						ask: (request) => shellWindow().modals.ask(request),
						location: (id) =>
							this.snapshot().workspaces.find((one) => one.id === id)?.location,
						copy: (id, dropped) => this.editorHost().copyDropped(id, dropped),
					},
					workspaceId ?? undefined,
					paths as readonly string[],
					canAttach,
				);
			},
		);
		// An extension page in a page host asks the quick pick (a row's menu, `g?`).
		handle(
			CHANNELS.askPageHostPage,
			(_event, instance: number, request: unknown) => {
				sideOf(instance);
				return shellWindow().modals.ask(askRequest(request));
			},
		);
		// A view of an extension page says something to the person.
		handle(
			CHANNELS.tellPageHostPage,
			(_event, instance: number, said: unknown) => {
				sideOf(instance);
				const told = said as { summary?: unknown; level?: unknown } | null;
				if (
					typeof told !== "object" ||
					told === null ||
					typeof told.summary !== "string" ||
					(told.level !== "info" && told.level !== "error")
				)
					throw new Error("what the page said is malformed");
				this.report({ summary: told.summary, level: told.level });
			},
		);
		handle(CHANNELS.getSnapshot, () => this.snapshot());
		handle(CHANNELS.getAppearance, () => this.appearance());
		// Read back off the window rather than composed again: this is the
		// name the OS is showing, which is the only thing the bar may letter.
		handle(CHANNELS.getWindowTitle, () => shellWindow().window.getTitle());
		handle(CHANNELS.getAgentProfiles, () => this.agentProfiles());
		handle(CHANNELS.dispatch, (event, intent: AppIntentWire) => {
			// Back or Forward with a lightbox open closes the lightbox, and
			// nothing under it moves (`closeLightboxInstead`).
			if (intent.type === "navigate_history" && this.closeLightboxInstead())
				return { kind: "noop", snapshot: this.snapshot() };
			// An answer to a question — Go to's row, above all — is a move the
			// person made from the keyboard, and it lands where a chord's does:
			// in what it chose, not back in the Sidebar the question was asked
			// from. The sheet going away is what places the keyboard. A modal
			// holds the document's keyboard while it stands, so what the
			// document dispatches then is the modal's.
			if (
				event.sender === shellDocument() &&
				shellWindow().modals.openModals().length > 0
			) {
				this.keyboardInSidebar = false;
			}
			return this.dispatchFromPage(intent);
		});
		handle(CHANNELS.replay, (_event, cursor: number): ReplayWire => {
			const replay = replayWire(
				this.coordinator.replayFrom(cursor),
				this.coordinator.readiness,
				this.repositoryOf,
				this.homeOf,
				this.directOf,
			);
			return { ...replay, snapshot: this.projected(replay.snapshot) };
		});

		handle(CHANNELS.chooseWorkspaceFolder, () => this.pickFolder());
		handle(CHANNELS.startWorkspacePicker, (_event, query: string) => {
			this.cancelPicker?.();
			const config = this.config;
			const operationId = randomUUID();
			this.cancelPicker = startWorkspacePicker(
				config,
				query,
				operationId,
				(pickerEvent: WorkspacePickerEvent) => {
					this.send(CHANNELS.workspacePicker, pickerEvent);
				},
			);
			return operationId;
		});
		handle(CHANNELS.listSelectionBranches, () => this.selectionBranches());
		handle(
			CHANNELS.openBranchWorkspace,
			async (
				_event,
				place: WorkspacePlaceWire,
				branch: string,
				create: boolean,
				withAgent: AgentLaunchWire | undefined,
			) => {
				this.cancelPicker?.();
				this.cancelPicker = undefined;
				try {
					return await this.askedAgain(() =>
						this.openBranchWorkspace(place, branch, create === true, withAgent),
					);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(CHANNELS.cancelWorkspacePicker, () => {
			this.cancelPicker?.();
			this.cancelPicker = undefined;
		});
		// Picking a candidate is the same act as opening a folder, so it takes the
		// same path through the model: one way to add a Workspace, not two.
		handle(
			CHANNELS.selectWorkspacePicker,
			async (
				_event,
				path: string,
				create: boolean,
				withAgent: AgentLaunchWire | undefined,
			) => {
				this.cancelPicker?.();
				this.cancelPicker = undefined;
				// A date source offers today's folder before anything has made it —
				// see `ensureWorkspaceFolder`, which is the making, and is separate
				// from `createProject` because the two want opposite answers to "it
				// is already there".
				try {
					return await this.askedAgain(async () =>
						this.openFolder(
							requestedLocation({
								kind: "local",
								path: create
									? await ensureWorkspaceFolder(path)
									: expandHome(path),
							}),
							withAgent,
							"below-selection",
						),
					);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		// Creating and cloning end where picking does — `openFolder` — because
		// they differ only in how the directory came to exist.
		// The two SSH doors. Listing is read fresh at the moment the picker opens,
		// so a host added five minutes ago is there; opening goes through
		// `openFolder`, which is where every way of opening a Workspace meets.
		handle(CHANNELS.listSshHosts, async () => {
			try {
				return await readSshHosts();
			} catch (error: unknown) {
				throw namedFailure(error);
			}
		});
		handle(
			CHANNELS.openSshWorkspace,
			async (
				_event,
				host: string,
				path: string,
				withAgent: AgentLaunchWire | undefined,
			) => {
				this.cancelPicker?.();
				this.cancelPicker = undefined;
				try {
					return await this.askedAgain(() =>
						this.openFolder(
							requestedLocation({ kind: "ssh", host, path }),
							withAgent,
							"below-selection",
						),
					);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(CHANNELS.attachContainer, async (_event, workspaceId: string) => {
			try {
				await this.chooseWorkspaceContainer(workspaceId);
			} catch (error: unknown) {
				throw namedFailure(error);
			}
		});
		handle(CHANNELS.continueAgent, async (_event, agentId: string) => {
			try {
				await this.continueAgentElsewhere(parseAgentId(agentId));
			} catch (error: unknown) {
				throw namedFailure(error);
			}
		});
		handle(CHANNELS.projectDefaultDirectory, () =>
			defaultProjectDirectory(this.config),
		);
		// The folders a clone can go into: see `cloneParentChoices`.
		handle(CHANNELS.cloneParentDirectories, async () => {
			const config = this.config;
			// The same walk the workspace picker runs, so the same way of going
			// wrong: a source that is a command can hang, and the person is
			// looking at "Searching…" while it does. It is a lookup like the
			// others and is bounded like the others.
			const parents = await this.boundedLookup(
				"クローン先の候補フォルダ",
				(cancel) => collectParentDirectories(config, cancel),
			);
			return cloneParentChoices(config, parents);
		});
		// Who `gh` says this person is, asked when a sheet needs it rather than
		// kept: a login that was switched or logged out of should stop being
		// DevHub's answer the moment it stops being true.
		handle(CHANNELS.githubLogin, () => readGitHubLogin(this.launchEnvironment));
		// The branch this Issue or pull request already has, in this clone's
		// terms. A refusal travels as the structured error inside the message, so
		// the step that asked shows GitHub's own sentence and not the catch-all.
		handle(
			CHANNELS.assignmentBranch,
			(_event, url: string, place: WorkspacePlaceWire) =>
				// The longest wait in the flow before this was bounded: a `gh`
				// call, two GraphQL queries and up to two `git fetch`es, each of
				// which may take the network timeout — ten minutes — while a
				// person looks at a spinner. Bounded like every other lookup, and
				// for the same reason: the parts' own timeouts say nothing about
				// the sum, which is the number actually being waited out.
				this.boundedLookup(`${url} のブランチ`, (cancel) =>
					this.assignmentBranch(url, place, cancel),
				),
		);
		// The fetch an assignment begins with: once, before the branch is asked
		// about, and not under the lookup deadline — it is the one network step
		// that has to finish, and it gets git's own timeout. Escape still stops
		// it (`cancelPickerLookup`). A failure is `git_fetch_failed` with git's
		// reason, which the sheet turns into "use the copy on this machine".
		handle(
			CHANNELS.fetchForAssignment,
			async (_event, place: WorkspacePlaceWire) => {
				this.pickerLookup?.cancel();
				const cancel = new CancellationToken();
				this.pickerLookup = cancel;
				try {
					return await fetchOriginFirst(
						await this.gitCommand(runtimeFor(workspaceLocation(place))),
						place.path,
						{},
						cancel,
					);
				} catch (error: unknown) {
					if (cancel.isCancelled)
						throw namedFailure(
							workspaceFailure("取得はキャンセルされました。"),
						);
					throw namedFailure(error);
				} finally {
					if (this.pickerLookup === cancel) this.pickerLookup = undefined;
				}
			},
		);
		// A refusal travels the way every other one does — as the structured
		// error inside the message — so the sheet that asked shows the sentence
		// and not the catch-all.
		handle(
			CHANNELS.createProject,
			async (_event, path: string, withAgent: AgentLaunchWire | undefined) => {
				this.cancelPicker?.();
				this.cancelPicker = undefined;
				try {
					return this.openFolder(
						requestedLocation({
							kind: "local",
							path: await createProject(path),
						}),
						withAgent,
						"below-selection",
					);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(
			CHANNELS.cloneProject,
			async (
				_event,
				url: string,
				parentDirectory: string,
				withAgent: AgentLaunchWire | undefined,
			) => {
				this.cancelPicker?.();
				this.cancelPicker = undefined;
				try {
					return this.openFolder(
						requestedLocation({
							kind: "local",
							path: await this.clone(url, parentDirectory),
						}),
						withAgent,
						"below-selection",
					);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);

		// Assigning an Issue is four calls because it is four questions, and a
		// failure has to be answerable by re-asking the one that led to it.
		handle(CHANNELS.findIssueRepositories, async (_event, issueUrl: string) => {
			const config = this.config;
			// Either kind: which clones a repository has is a question about the
			// repository, and an Issue and a pull request name theirs the same way.
			const issue = parseGitHubItemUrl(issueUrl);
			if (!issue) {
				throw workspaceFailure(
					"GitHub の Issue またはプルリクエストの URL ではありません。",
				);
			}
			return this.boundedLookup(
				`${issue.owner}/${issue.repository}`,
				(cancel) =>
					findClones(
						config,
						(place) => this.gitCommand(runtimeFor(workspaceLocation(place))),
						issue,
						// Every open Workspace, with the machine it is on. A remote
						// one used to arrive as a bare path and be read by this Mac's
						// git, which answered about a directory of the same name here
						// or about nothing at all.
						this.coordinator.model.workspaces.map(
							(workspace) => workspace.location,
						),
						cancel,
					),
			);
		});

		// Escape, or the sheet going away. There is one lookup at a time, so
		// there is nothing to identify: this ends the one that is running, and
		// the `git` child dies with it rather than at the deadline.
		// Theme: Preview…'s cursor moved; ignored unless that sheet is open.
		handle(CHANNELS.previewColorTheme, (_event, name: unknown) => {
			if (typeof name === "string") this.themePreview.preview(name);
			return Promise.resolve();
		});
		handle(CHANNELS.cancelPickerLookup, () => {
			this.pickerLookup?.cancel();
			this.pickerLookup = undefined;
			return Promise.resolve();
		});
		// The agent picker's past sessions: the ones that ran in the place, read
		// on its machine with the command a launch there would run.
		handle(
			CHANNELS.listAgentSessions,
			async (_event, place: WorkspacePlaceWire, profileId: string) => {
				try {
					const { runtime, profile } = await this.sessionsProfile(
						place,
						profileId,
					);
					return await listPastSessions(
						runtime,
						profile,
						place.path,
						"here",
						await this.listingContext(runtime, place.path, profile.kind),
					);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(
			CHANNELS.resumeSessionElsewhere,
			async (_event, request: ResumeElsewhereWire) => {
				try {
					return (
						(await this.resumeElsewhereAnswered(request)) ?? {
							kind: "noop",
							snapshot: this.snapshot(),
						}
					);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(
			CHANNELS.previewAgentSession,
			async (
				_event,
				place: WorkspacePlaceWire,
				profileId: string,
				session: unknown,
				cwd: unknown,
			) => {
				try {
					if (typeof session !== "string" || typeof cwd !== "string")
						throw new Error("a preview names no session and directory");
					const { runtime, profile } = await this.sessionsProfile(
						place,
						profileId,
					);
					return await previewPastSession(runtime, profile, session, cwd);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(
			CHANNELS.cloneRepository,
			async (_event, url: string, parentDirectory: string) => {
				try {
					return await this.clone(url, parentDirectory);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(CHANNELS.listBranches, async (_event, place: WorkspacePlaceWire) => {
			try {
				return await listBranches(
					await this.gitCommand(runtimeFor(workspaceLocation(place))),
					place.path,
				);
			} catch (error: unknown) {
				throw namedFailure(error);
			}
		});
		handle(
			CHANNELS.prepareIssueFolder,
			async (_event, request: IssueFolderRequest) => {
				try {
					return await this.prepareIssueFolder(request);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(CHANNELS.assignIssue, async (_event, request: IssueAssignment) => {
			try {
				return await this.assignIssue(request);
			} catch (error: unknown) {
				throw namedFailure(error);
			}
		});

		handle(CHANNELS.getRepositoryStatus, () => this.lastRepositoryStatus);
		handle(
			CHANNELS.getOrchestratorBoard,
			() => this.orchestrator?.wire() ?? EMPTY_BOARD,
		);
		// The person's handling of a trouble: the window's alone.
		handle(CHANNELS.handleTrouble, (_event, id: unknown, how: unknown) => {
			try {
				if (typeof id !== "number" || (how !== "retry" && how !== "close"))
					throw new Error(
						"a trouble's handling names the report and how (retry, close)",
					);
				this.requireOrchestrator().handleTrouble(id, how);
			} catch (error: unknown) {
				throw namedFailure(error);
			}
		});
		// The person's answer to an escalation: the window's. `--tell` reaches
		// only `OrchestratorService.answerFor`, DevHub answering for them.
		handle(
			CHANNELS.answerEscalation,
			async (
				_event,
				id: unknown,
				markdown: unknown,
				choice: unknown,
				pictures: unknown,
			) => {
				try {
					if (
						typeof id !== "number" ||
						typeof markdown !== "string" ||
						(choice !== undefined &&
							choice !== null &&
							typeof choice !== "string")
					)
						throw new Error("an answer names an escalation and has words");
					await this.requireOrchestrator().answer(
						id,
						markdown,
						typeof choice === "string" ? choice : undefined,
						pictureUploads(pictures ?? undefined),
					);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		// The page that reports them owns the list: gone or reloaded, it is
		// emptied (`draftOwner.ts`).
		const watchDraftOwner = createDraftOwnerWatch(() => {
			this.escalationDrafts.set("window", []);
			this.holdEscalationDrafts();
		});
		handle(CHANNELS.setEscalationDrafts, (event, ids: unknown) => {
			try {
				watchDraftOwner(event.sender);
				if (!Array.isArray(ids) || !ids.every((id) => typeof id === "number"))
					throw new Error("drafts name escalations by number");
				this.requireOrchestrator();
				this.escalationDrafts.set("window", ids as number[]);
				this.holdEscalationDrafts();
			} catch (error: unknown) {
				throw namedFailure(error);
			}
		});
		// Direct talk, from an agent's banner: the person's act.
		// The status bar's choices, the window's and the phone's sheet: the
		// person's own act, as `devhub --tell terminal-access` is.
		handle(
			CHANNELS.setAgentAccess,
			(_event, workspaceId: unknown, change: unknown) => {
				try {
					if (
						typeof workspaceId !== "string" ||
						this.coordinator.model.workspace(parseWorkspaceId(workspaceId)) ===
							undefined
					)
						throw new Error("the workspace is not open");
					const asked = change as Record<string, unknown> | null;
					const agentId = asked?.["agentId"];
					const grant = asked?.["grant"];
					const on = asked?.["on"];
					const terminal = asked?.["terminal"];
					// A grant the phone does not set (sending or receiving files
					// unconfirmed, fills, secrets for programs) is the Mac's only.
					if (
						typeof agentId === "string" &&
						isAgentGrant(grant) &&
						!(isBrowserGrant(grant) && PHONE_BROWSER_GRANTS.includes(grant))
					)
						throw new Error(
							`「${grantLabel(grant)}」は、この Mac の DevHub でだけ切り替えられます (電話やウェブの画面からは変えられません)。Mac で、そのエージェントのページのステータスバーにある許可の項目から切り替えてください。`,
						);
					if (
						typeof agentId === "string" &&
						isBrowserGrant(grant) &&
						PHONE_BROWSER_GRANTS.includes(grant) &&
						typeof on === "boolean"
					) {
						// One of the Workspace's own Agents: a page names no other.
						if (
							this.coordinator.model.workspaceForAgent(parseAgentId(agentId))
								?.id !== workspaceId
						)
							throw new Error("the agent is not in the workspace");
						const browsers = this.browsers;
						if (browsers === undefined)
							throw new Error(
								"DevHub のブラウザはまだ動いていません。少ししてからやり直してください。",
							);
						browsers.setGrant(agentId, grant, on);
						return;
					}
					if (
						typeof terminal === "string" &&
						(TERMINAL_ACCESSES as readonly string[]).includes(terminal)
					) {
						this.terminalAccess.set(workspaceId, terminal as TerminalAccess);
						return;
					}
					throw new Error(
						"an access change names an agent's container grant (full_session, private) or the terminals' access",
					);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(CHANNELS.setAgentDirect, (_event, agentId: unknown, on: unknown) => {
			try {
				if (typeof agentId !== "string" || typeof on !== "boolean")
					throw new Error("direct talk names an agent and on or off");
				this.requireOrchestrator().setDirectTalk(agentId, on);
			} catch (error: unknown) {
				throw namedFailure(error);
			}
		});
		// From the board, where the composer is not in view: its words are not
		// sent (the person did not see them), and a notice says they are there,
		// so they are not forgotten.
		handle(CHANNELS.endDirectTalk, (_event, agentId: unknown) => {
			try {
				if (typeof agentId !== "string" || agentId === "")
					throw new Error("ending direct talk names an agent");
				this.requireOrchestrator().setDirectTalk(agentId, false);
				if (this.drafts.get(agentId).trim() === "") return;
				const name =
					this.coordinator.model.agent(parseAgentId(agentId))?.displayName ??
					agentId;
				this.report({
					level: "info",
					summary: `${name} との${DIRECT_TALK}を終了しました。入力欄に送っていない文が残っています。`,
					actions: [
						{
							label: "会話を表示",
							run: () =>
								this.dispatchAwaiting(
									intentFromWire({
										type: "select_context",
										context: { kind: "agent", agentId },
										reason: "explicit",
									}),
								).then(() => {
									this.bringToFront();
								}),
						},
					],
				});
			} catch (error: unknown) {
				throw namedFailure(error);
			}
		});
		// A task's stopped agent clicked: `agent resume <id>`'s path, as the
		// person's act (never refused for the run queue), then jumped to.
		handle(CHANNELS.resumeAgent, async (_event, agentId: unknown) => {
			try {
				if (typeof agentId !== "string" || agentId === "")
					throw new Error("resuming names an agent");
				return await this.resumeTaskAgent(agentId);
			} catch (error: unknown) {
				throw namedFailure(error);
			}
		});
		handle(CHANNELS.readEndedConversation, async (_event, agentId: unknown) => {
			try {
				if (typeof agentId !== "string" || agentId === "")
					throw new Error("reading an ended conversation names an agent");
				return await this.endedConversation(agentId);
			} catch (error: unknown) {
				throw namedFailure(error);
			}
		});
		handle(CHANNELS.startOrchestrator, async () => {
			try {
				await this.startOrchestratorFromWindow();
			} catch (error: unknown) {
				throw namedFailure(error);
			}
		});
		handle(CHANNELS.routeOrchestratorFork, (_event, key: unknown) => {
			if (typeof key !== "string" || !/^fork-\d+$/u.test(key))
				throw namedFailure(new Error("a fork is named fork-N"));
			this.requireOrchestrator().routeFork(key);
		});
		handle(CHANNELS.dropOrchestratorFork, async (_event, key: unknown) => {
			if (typeof key !== "string" || !/^fork-\d+$/u.test(key))
				throw namedFailure(new Error("a fork is named fork-N"));
			const orchestrator = this.requireOrchestrator();
			const fork = orchestrator.forkList().find((one) => one.key === key);
			let words = false;
			if (fork?.person === true) {
				// The person's own words go nowhere only when they say so.
				const answer = await this.askInWindow({
					title: "依頼の取り消し",
					question: `「${fork.label}」を取り消しますか？\nあなたの言葉 (回答・指示・依頼) が含まれています。取り消すとリーダーには届きません。`,
					rows: [
						{ label: "取り消さない", english: "Keep" },
						{ label: "取り消す", english: "Withdraw" },
					],
				});
				if (answer !== 1) return;
				words = true;
			}
			orchestrator.dropFork(key, words);
		});
		handle(
			CHANNELS.moveOrchestratorTask,
			(_event, task: unknown, anchor: unknown, before: unknown) => {
				if (
					typeof task !== "number" ||
					!Number.isSafeInteger(task) ||
					typeof anchor !== "number" ||
					!Number.isSafeInteger(anchor) ||
					typeof before !== "boolean"
				)
					throw namedFailure(
						new Error("a move needs two task numbers and a direction"),
					);
				try {
					this.requireOrchestrator().moveTaskFromGraph(task, anchor, before);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(
			CHANNELS.orchestratorTaskWorktrees,
			async (_event, task: unknown) => {
				if (!Number.isSafeInteger(task))
					throw namedFailure(new Error("a task is named by its number"));
				try {
					return await this.taskWorktreeRoots(task as number);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(
			CHANNELS.deleteOrchestratorTask,
			async (_event, task: unknown, worktree: unknown) => {
				if (!Number.isSafeInteger(task) || typeof worktree !== "boolean")
					throw namedFailure(
						new Error(
							"a deletion names a task by its number, and whether its worktrees go",
						),
					);
				try {
					await this.deleteTaskFromWindow(task as number, worktree);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(
			CHANNELS.setOrchestratorTaskPinned,
			(_event, task: unknown, pinned: unknown) => {
				if (!Number.isSafeInteger(task) || typeof pinned !== "boolean")
					throw namedFailure(
						new Error("a pin names a task by its number, and on or off"),
					);
				this.requireOrchestrator().setPinned(task as number, pinned);
			},
		);
		handle(
			CHANNELS.runTaskCommand,
			async (_event, task: unknown, repository: unknown, id: unknown) => {
				if (
					!Number.isSafeInteger(task) ||
					typeof repository !== "string" ||
					typeof id !== "string"
				)
					throw namedFailure(
						new Error(
							"a task entry names its task by number, its extension and its id",
						),
					);
				await this.runTaskCommand(task as number, repository, id);
			},
		);
		handle(CHANNELS.restartOrchestrator, async (_event, clean: unknown) => {
			await this.restartOrchestratorFromWindow(clean === true);
		});
		handle(CHANNELS.setOrchestratorMode, (_event, mode: unknown) => {
			if (!isOrchestratorMode(mode))
				throw namedFailure(
					new Error("モードは full、saving、off のどれかです"),
				);
			this.requireOrchestrator().setMode(mode);
		});
		handle(CHANNELS.recheckOrchestrator, () => {
			this.requireOrchestrator().recheck();
		});
		handle(CHANNELS.sendOrchestratorRequest, (_event, text: unknown) => {
			if (
				typeof text !== "string" ||
				text.trim() === "" ||
				text.length > REQUEST_LIMIT
			)
				throw namedFailure(
					new Error("a request is some text, at most 20,000 characters"),
				);
			this.requireOrchestrator().request(text.trim());
		});
		handle(
			CHANNELS.saveOrchestratorMemory,
			(_event, text: unknown, digest: unknown) => {
				if (
					typeof text !== "string" ||
					text.length > REQUEST_LIMIT ||
					typeof digest !== "string"
				)
					throw namedFailure(
						new Error(
							"the leader's memory is some text, at most 20,000 characters, and its digest",
						),
					);
				this.requireOrchestrator().editMemory(text, digest);
			},
		);
		handle(
			CHANNELS.sendOrchestratorInstruction,
			(_event, task: unknown, text: unknown, pictures: unknown) => {
				if (typeof task !== "number" || !Number.isInteger(task))
					throw namedFailure(
						new Error(`${String(task)} はタスクの id ではありません`),
					);
				if (typeof text !== "string" || text.length > REQUEST_LIMIT)
					throw namedFailure(
						new Error("an instruction is some text, at most 20,000 characters"),
					);
				try {
					this.requireOrchestrator().instruct(
						task,
						text,
						pictureUploads(pictures ?? undefined),
					);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		// An escalation's embeds: the conversation's own readers, on this Mac
		// (its pictures are copied here when it is raised: `escalationFiles.ts`).
		handle(
			CHANNELS.resolveEscalationPaths,
			(_event, cwd: unknown, paths: unknown) => {
				if (cwd !== undefined && typeof cwd !== "string")
					throw new Error(`${JSON.stringify(cwd)} is not a directory`);
				if (
					!Array.isArray(paths) ||
					!paths.every((path): path is string => typeof path === "string")
				)
					throw new Error(`${JSON.stringify(paths)} is not a list of paths`);
				return resolvePathCandidates(
					runtimeById("local"),
					cwd === undefined ? undefined : expandOrchestratorRoot(cwd),
					paths,
				);
			},
		);
		// What the references a page draws are: pull requests, Issues
		// (`readItemKinds`). Signed out, not known: the Sidebar says why.
		handle(CHANNELS.resolveItemKinds, async (_event, items: unknown) => {
			const asked = itemReferencesOf(items);
			const credentials = await readGitHubToken(this.launchEnvironment);
			if (credentials.kind === "unauthenticated")
				return asked.map((): ItemKindWire => "unknown");
			if (credentials.kind !== "token")
				throw new GitHubUnavailable(credentials.reason);
			return readItemKinds(asked, credentials.token);
		});
		handle(CHANNELS.readEscalationEmbed, (_event, path: unknown) =>
			readEmbedFile(runtimeById("local"), path),
		);
		handle(CHANNELS.escalationEmbedSignature, (_event, path: unknown) =>
			embedSignature(runtimeById("local"), path),
		);
		handle(
			CHANNELS.openOrchestratorFile,
			async (_event, path: unknown, range: unknown) => {
				try {
					await this.openOrchestratorFile(path, range);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(CHANNELS.getUsageLimits, () =>
			this.usageLimitsWire(this.usageLimits.wire()),
		);

		// Destructive. `force` says the page already asked and was told to go
		// ahead; without it git is left to refuse, which is what happens for the
		// removals that were never worth asking about.
		// The Smart Buttons. A refusal reaches the page as words, because a
		// button that quietly does nothing is the one outcome nobody can act on.
		handle(
			CHANNELS.runAgentAction,
			async (_event, agentId: string, actionId: string) => {
				try {
					return await this.runAgentAction(agentId, actionId);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(
			CHANNELS.answerAgentFailure,
			async (_event, agentId: unknown, remedy: unknown) => {
				try {
					if (typeof agentId !== "string" || !isAgentFailureRemedy(remedy))
						throw new Error(
							"an answer to an Agent's failure names the Agent and a remedy",
						);
					await this.answerAgentFailure(agentId, remedy);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(CHANNELS.closeWorkspace, (_event, workspaceId: string) => {
			// The one path — see `closeWorkspaceOrWorktree`. It answers nothing
			// because what happens next may be a question on the modal layer, and
			// the projection is what says how it ended.
			this.closeWorkspaceOrWorktree(workspaceId);
		});
		// The answer to the three-way worktree question main asked. The page
		// says which of the two answers it was told; `--force` is main's, and
		// so is what "delete" means. "Cancel" is the sheet dismissing itself
		// and never arrives here.
		// The trust question's answer: the rows checked. Anything that does
		// not match the question open throws, and is that page's failure.
		handle(
			CHANNELS.answerTrust,
			(_event, batchId: unknown, checked: unknown) => {
				if (
					typeof batchId !== "string" ||
					!Array.isArray(checked) ||
					!checked.every(
						(row: unknown) =>
							typeof row === "object" &&
							row !== null &&
							typeof (row as TrustAnswerWire).key === "string" &&
							((row as TrustAnswerWire).parent === undefined ||
								typeof (row as TrustAnswerWire).parent === "string"),
					)
				) {
					throw new Error(
						"answerTrust takes a batch id and a list of checked rows",
					);
				}
				this.trustBroker.answer(batchId, checked as TrustAnswerWire[]);
			},
		);
		handle(
			CHANNELS.answerCookieImport,
			(_event, importId: unknown, sites: unknown) => {
				this.answerCookieImport(importId, sites);
			},
		);
		handle(
			CHANNELS.answerWorktreeClose,
			async (_event, workspaceId: string, answer: "close" | "delete") => {
				try {
					return await this.answerWorktreeClose(workspaceId, answer);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		// The two ends of a reviewed message. Both hand the snapshot back, because
		// both change what the Agent's row says about its queue, and both refuse
		// with words when the intent is no longer there — an Agent that ended
		// while its sheet stood is exactly the case a silent success would hide.
		handle(
			CHANNELS.confirmInjection,
			(_event, agentId: string, injectionId: string, text: string) => {
				try {
					const id = parseAgentId(agentId);
					if (!agents()?.confirmInjection(id, injectionId, text)) {
						throw workspaceFailure(
							"そのメッセージはもう待機していません — 送信先のエージェントが終了しました。",
						);
					}
					return this.outcomeOf({
						kind: "updated",
						snapshot: this.coordinator.model.snapshot(),
					});
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(
			CHANNELS.cancelInjection,
			(_event, agentId: string, injectionId: string) => {
				try {
					agents()?.cancelInjection(parseAgentId(agentId), injectionId);
					// Cancelling something already gone is not a failure: the sheet is
					// being closed and closing it is what the person asked for.
					return this.outcomeOf({
						kind: "updated",
						snapshot: this.coordinator.model.snapshot(),
					});
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(CHANNELS.agentActions, () => this.agentActionsWire());
		handle(CHANNELS.openSettings, () => {
			openSettingsWindow();
		});
		handle(
			CHANNELS.terminalFileThere,
			async (_event, surfaceKey: unknown, path: unknown) => {
				if (typeof surfaceKey !== "string" || typeof path !== "string")
					throw namedFailure(new Error("a terminal's file link is malformed"));
				try {
					return (await this.terminalFile(surfaceKey, path)) !== undefined;
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(
			CHANNELS.terminalIssueContext,
			async (_event, surfaceKey: unknown) => {
				if (typeof surfaceKey !== "string")
					throw namedFailure(new Error("a terminal's surface is malformed"));
				try {
					return await this.terminalIssueContext(surfaceKey);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(
			CHANNELS.openTerminalLink,
			async (_event, surfaceKey: unknown, link: unknown, over: unknown) => {
				try {
					if (typeof surfaceKey !== "string" || !isTerminalLink(link))
						throw new Error("a terminal's link is malformed");
					await this.openTerminalLink(surfaceKey, link, over === true);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(
			CHANNELS.openLink,
			async (event, url: unknown, target: unknown, where: unknown) => {
				// A `devhub:` link is a place inside DevHub, never the system's to
				// open (`model/devhubLink.ts`); the page navigates it itself.
				if (typeof url !== "string" || isDevhubLink(url))
					throw namedFailure(
						new Error(`${String(url)} is not a link to open outside DevHub`),
					);
				if (target !== undefined && !isLinkTarget(target))
					throw namedFailure(
						new Error(`${JSON.stringify(target)} is not a link's Workspace`),
					);
				if (where !== undefined && !isBrowserOpener(where))
					throw namedFailure(
						new Error(`${JSON.stringify(where)} is not a browser to open in`),
					);
				try {
					await this.openLink(url, target, where);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		// A link menu's 内蔵ブラウザで開く / システムブラウザで開く on an HTML
		// file (`model/fileOpeners.ts`). Reads nothing of its event: the
		// phone reaches it too (`webCalls.ts`).
		handle(
			CHANNELS.openFileInBrowser,
			async (_event, path: unknown, where: unknown, target: unknown) => {
				if (typeof path !== "string" || !isBrowserOpener(where))
					throw namedFailure(
						new Error(
							`${JSON.stringify([path, where])} is not a file and a browser to open it in`,
						),
					);
				// None (`null` from the phone, which sends JSON): the
				// Orchestrator's files, on this Mac.
				if (target !== undefined && target !== null && !isLinkTarget(target))
					throw namedFailure(
						new Error(`${JSON.stringify(target)} is not a link's Workspace`),
					);
				try {
					await this.openFileInBrowser(
						path,
						where,
						isLinkTarget(target) ? target : {},
					);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		// A `devhub:file` link, clicked: the file opened in the workspace that
		// holds it, as an explicit move (`openLinkedFile`).
		handle(
			CHANNELS.openLinkedFile,
			async (_event, workspaceId: unknown, path: unknown, range: unknown) => {
				try {
					await this.openLinkedFile(workspaceId, path, range);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
			},
		);
		handle(CHANNELS.devhubSessionAgent, async (_event, session: unknown) =>
			typeof session === "string"
				? ((await this.agentRunningSession(session)) ?? null)
				: null,
		);
		// A link to a task or escalation closed: what it was (#207).
		handle(
			CHANNELS.devhubClosed,
			(_event, kind: unknown, id: unknown): ClosedLinkWire | null => {
				if (
					(kind !== "task" && kind !== "escalation") ||
					typeof id !== "number" ||
					!Number.isInteger(id)
				)
					return null;
				const one = this.orchestrator?.closed(kind, id);
				return one === undefined ? null : (closedLink(one) ?? null);
			},
		);
		// A copy inside a terminal pane. It is main's clipboard rather than
		// the renderer's because the write arrives from a PTY: the browser's
		// clipboard API refuses one while the document is unfocused, and tmux
		// does not wait for the window to be frontmost.
		handle(CHANNELS.writeClipboard, (_event, text: string) =>
			this.writeClipboardText(text),
		);
		handle(CHANNELS.writeClipboardImage, (_event, png: unknown) =>
			writeClipboardImage(png),
		);
		handle(CHANNELS.writeClipboardRich, (_event, content: unknown) => {
			const wire = content as Partial<Record<string, unknown>> | null;
			if (
				typeof wire?.["text"] !== "string" ||
				typeof wire["html"] !== "string"
			)
				throw new Error("コピーするものがテキストと HTML ではありません。");
			return electron.clipboard.write([
				new electron.ClipboardItem({
					"text/plain": wire["text"],
					"text/html": wire["html"],
				}),
			]);
		});
		// A deck from a GUI Agent's answer, saved where the person says, the
		// dialog a sheet over the window (`slideExport.ts`).
		const slideExport: SlideExportHost = {
			showSaveDialog: (options) =>
				electron.dialog.showSaveDialog(shellWindow().window, options),
			createWindow: (options) => new electron.BrowserWindow(options),
			writeFile: (path, bytes) => writeFile(path, bytes),
		};
		handle(CHANNELS.saveSlidesPdf, (_event, request: unknown) =>
			saveSlidesPdf(slideExport, request),
		);
		handle(CHANNELS.saveSlideImages, (_event, request: unknown) =>
			saveSlideImages(slideExport, request),
		);
		handle(CHANNELS.lightboxOpen, (event, open: boolean) => {
			if (open) this.lightboxPages.set(event.sender.id, event.sender);
			else this.lightboxPages.delete(event.sender.id);
		});
		// The document's focus moved to another region: the keys' surface,
		// and a pane the person put the keyboard in (`ShellWindow.regionFocused`).
		receive(CHANNELS.contentFocused, (event, focus: ContentFocusWire) => {
			if (event.sender !== shellDocument()) return;
			shellWindow().regionFocused(focus);
		});
		receive(CHANNELS.keyboardLanded, (event, sequence: number) => {
			if (event.sender !== shellDocument()) return;
			shellWindow().keyboardLanded(sequence);
		});
		// A landed placement that did not hold (#288): logged with where the
		// focus was, every time; one that missed again after the document
		// placed it again is the person's to know, with 「もう一度」.
		receive(CHANNELS.keyboardChecked, (event, check: KeyboardCheckWire) => {
			if (event.sender !== shellDocument()) return;
			this.keyboardChecked(check);
		});
		// The pointer rests on a link: its origin's connection made ahead of
		// the click, in the profile a click opens it in (the tab's own, for a
		// link in a tab's page). A link that would not open in DevHub's
		// browser (mail, another app's) connects nothing.
		receive(CHANNELS.linkRested, (event, url: unknown, inTab: unknown) => {
			if (event.sender !== shellDocument() || typeof url !== "string") return;
			if (outsideLink(url).kind !== "web") return;
			this.browsers?.preconnect(url, browserTabRef(inTab));
		});
		// The document asks what the window holds, as it starts, and where
		// the keyboard goes (`onWindowArrangement`, `onPlaceKeyboard`).
		handle(CHANNELS.getWindowArrangement, () => shellWindow().arrangement());
		handle(CHANNELS.getKeyboardPlacement, () => shellWindow().keyboardAsked());
		handle(CHANNELS.getModals, () => shellWindow().modals.openModals());

		handle(CHANNELS.focusSurface, () => {
			this.placeKeyboardOnSurface();
		});
		// One way in and one way out for every modal DevHub shows. Main owns the
		// set that is open because the overlay view is a fact about the window,
		// not about whichever page happened to ask.
		handle(CHANNELS.openModal, (_event, request: ModalRequest) =>
			shellWindow().modals.openModal(request),
		);
		// A failure that *began* on a page arrives here, and goes out on the
		// same channel every failure main raises goes out on. One display site,
		// one lifetime rule, whichever page the failure began on. One way, and
		// received-is-never-raised on the page side, is what keeps this from
		// being a loop — see `raiseFailure` in `ipc/contract.ts`.
		receive(CHANNELS.raiseFailure, (_event, error: AppErrorWire) => {
			this.report(this.noticeOf(error));
		});
		// A document's page notices, whole (`pageNoticeRelay.ts`): DevHub's
		// notices for as long as it declares them, gone with the document.
		receive(CHANNELS.pageNotices, (event, notices: unknown) => {
			const contents = event.sender;
			if (contents !== shellDocument()) return;
			if (!this.pageNoticeDocuments.has(contents.id)) {
				this.pageNoticeDocuments.add(contents.id);
				contents.once("destroyed", () => {
					this.pageNoticeDocuments.delete(contents.id);
					this.pageNotices.gone(contents);
				});
			}
			this.pageNotices.told(
				{
					id: contents.id,
					isDestroyed: () => contents.isDestroyed(),
					press: (press) => {
						contents.send(CHANNELS.pageNoticePress, press);
					},
				},
				notices,
			);
		});
		// A page main could not answer with its own model: DevHub did not
		// start (or no longer can), and says so and exits rather than drawing
		// a window of retries (`ProjectionBridge`, `diagnostics/mainErrors.ts`).
		receive(CHANNELS.failedToStart, (_event, error: AppErrorWire) => {
			exitWithError(
				STARTUP_FAILED_TITLE,
				[
					error.summary,
					error.detail ?? "",
					`${error.module} · ${error.code} · ${error.runtimeVersion}`,
				]
					.filter((line) => line !== "")
					.join("\n\n"),
			);
		});
		// A row's context menu (or a diagram's), as a native menu over the
		// window, at the point the document asked, in the window's coordinates.
		handle(
			CHANNELS.showContextMenu,
			(_event, request: ContextMenuRequestWire) =>
				popupContextMenu(shellWindow().window, request),
		);
		// The row menu's Copy Link: written and said here, as the chord's.
		handle(
			CHANNELS.copyDevhubLink,
			(_event, link: unknown, markdown: unknown) => {
				if (typeof link !== "string")
					throw new Error(`${String(link)} is not a devhub: link`);
				return this.copyDevhubLink(link, markdown === true);
			},
		);
		// A link's menu's Copy Link / Copy Path: written and said the same way.
		handle(CHANNELS.copyText, (_event, text: unknown) => {
			if (typeof text !== "string")
				throw new Error(`${String(text)} is not text to copy`);
			return this.copyText(text);
		});
		// The notices' gestures, by the id of the entry they are on
		// (`noticeBoard.ts`): a button pressed — on a toast, or in the
		// notification history — the toast put away or its time up, the
		// toast reached by the pointer or the keyboard.
		receive(CHANNELS.noticeAct, (event, id: unknown, index: unknown) => {
			if (event.sender !== shellDocument()) return;
			if (typeof id !== "number" || typeof index !== "number") return;
			this.board.act(id, index);
		});
		receive(CHANNELS.noticeHide, (event, id: unknown, reason: unknown) => {
			if (event.sender !== shellDocument()) return;
			if (typeof id !== "number") return;
			this.board.hide(id, reason === "timeout" ? "timeout" : "person");
		});
		receive(CHANNELS.noticeSeen, (event, id: unknown) => {
			if (event.sender !== shellDocument()) return;
			if (typeof id === "number") this.board.seen(id);
		});
		// The document's notices are listening, for the first time or
		// after a reload: what is on screen, and how long a toast stays up.
		// A notice raised before there was a page is drawn now.
		receive(CHANNELS.noticesListening, () => {
			this.publishNoticeSettings();
			this.sendToDisplay(CHANNELS.notices, this.board.toasts());
		});
		handle(
			CHANNELS.closeModal,
			(_event, id: string, response: number | string | undefined) => {
				shellWindow().modals.closeModal(id, response);
			},
		);
		// The command line: one set of ports for every line of the document.
		handle(CHANNELS.commandLineNow, () => this.commandLineWire());
		handle(
			CHANNELS.runCommandLine,
			async (_event, line: unknown, said: unknown) => {
				if (typeof line !== "string")
					throw new Error("the command line's line is malformed");
				let answer: LineAnswer | null;
				try {
					answer = await this.runCommandLineFrom(line);
				} catch (error: unknown) {
					throw namedFailure(error);
				}
				// Typed where output has no place: the answer asked for is a notice.
				if (said !== true || answer?.kind !== "help") return answer;
				// The command, and under it what it does and takes: an info with
				// a detail is the full notice with the info mark.
				this.report({
					summary: answer.command,
					detail: answer.text,
					level: "info",
				});
				return null;
			},
		);
		handle(CHANNELS.getCommandLineHistory, () => this.commandLineHistory);
		receive(CHANNELS.commandLineTyped, (event, line: unknown) => {
			if (event.sender !== shellDocument()) return;
			if (typeof line === "string") this.commandLineTyped(line);
		});
	}

	//#endregion
}

/** A command line naming a command with nothing to act on now: by its title, as its button says it. */
function nothingNow(name: string): LineAnswer {
	return {
		kind: "refused",
		why: `「${commandById(name)?.label ?? name}」は今は何もできません`,
	};
}

/** A browser choice made before DevHub's browsers run. */
const BROWSERS_NOT_YET =
	"DevHub のブラウザはまだ動いていません。少ししてからやり直してください。";

/** How a `--goto` position reads back in the sentence the command prints. */
/**
 * Why an open landed where it did, as the end of the sentence the CLI prints.
 *
 * A misrouted open is only visible if the answer says which of the three
 * clauses answered — in the terminal that asked, where somebody is actually
 * looking. Written here, once, so that the same reason cannot come out in two
 * wordings depending on which branch produced it.
 */
function because(reason: OpenReason): string {
	switch (reason) {
		case "origin":
			return "このターミナルのウィンドウです。";
		case "origin-agent":
			return "このターミナルのエージェントです。";
		case "active":
			return "画面に出ているワークスペースです。";
		case "containing":
			return "それを含む開いたワークスペースです。";
		case "no-containing-workspace":
			return "それを含む開いたワークスペースはありません。";
	}
}

function at(position: ControlPosition | undefined): string {
	return position === undefined
		? ""
		: ` at line ${position.line}, column ${position.column},`;
}

/**
 * How the Issue flow's first message goes out, where the caller decides it
 * rather than the action: `review` overrides its `confirm_before_send` (false
 * from `devhub --tell`, which draws no sheet).
 */
interface IssuePromptHow {
	readonly review?: boolean;
	/** `"none"` from `devhub --tell`: nothing is selected, shown or focused. */
	readonly focus?: IntentFocus;
	/** The orchestrator's side asked: a folder it opens is managed. */
	readonly managed?: true;
	/** `issue assign --model`: the model over the profile's own (`agentModel.ts`). */
	readonly model?: string;
}

let current: AppController | undefined;

/**
 * One of the tools DevHub installs on a host, from the app's own
 * `out/host-tools` (`scripts/fetch-binaries.mjs`): nothing is downloaded.
 */
function hostToolDelivery(tool: HostTool) {
	return bundledHostTool(
		tool,
		toolInstallDirectory(devhubProduct().serverDataFolderName, tool),
		join(APP_ROOT, "out", "host-tools"),
	);
}

/**
 * npm, for a language server package (`languageServers/npm.ts`): the one in
 * the Node DevHub delivers to hosts, run on this machine's DevHub Node.
 */
async function npmProgramHere(root: string): Promise<NpmProgram> {
	const node = await localRuntime().nodeProgram();
	if (node.kind === "unavailable")
		throw new Error(`npm を動かす DevHub の Node がありません: ${node.reason}`);
	const delivery = hostToolDelivery("node");
	const failures: string[] = [];
	for (const build of ["linux-x64-glibc-217", "linux-arm64"]) {
		try {
			const tarball = await delivery.tarball(build);
			const cli = await npmFromNodeTarball(
				root,
				`${delivery.version}-${tarball.verifiedSha256.slice(0, 12)}`,
				tarball.bytes,
			);
			return { node, cli };
		} catch (failure: unknown) {
			failures.push(
				failure instanceof Error ? failure.message : String(failure),
			);
		}
	}
	throw new Error(
		`パッケージを入れる npm がありません: ${failures.join("; ")}`,
	);
}

export async function createAppController(
	userDataPath: string,
	/** The settings DevHub runs on, loaded before the window (`bootstrapShell`). */
	settings: RunningSettings,
): Promise<AppController> {
	if (current) {
		throw new Error("the App Shell controller already exists");
	}
	setRuntimeVersion(electron.app.getVersion());
	// Which profile's directories a remote runtime binds its control socket
	// under. Told here, once, because `main/runtime/` must not need Electron at
	// import time: it is imported by the PTY test program too, and a module
	// that reaches for `app` makes every importer of it need an app.
	setRuntimeProfile({
		userDataDirectory: userDataPath,
		home: homedir(),
		// Where the tmux, the bash and the `devhub` DevHub puts on a host
		// come from: the app itself, which carries every Linux
		// architecture's. Facts about the build, not things a person
		// configures — and read here for the same reason the profile is
		// passed in at all.
		tmux: hostToolDelivery("tmux"),
		// The bash Claude Code runs in there.
		bash: hostToolDelivery("bash"),
		// The ripgrep the Editor's search runs there.
		rg: hostToolDelivery("rg"),
		// The Node the extension host runs on there.
		node: hostToolDelivery("node"),
		// The `devhub` command, from this app's own build of it.
		devhub: bundledToolDelivery(
			"devhub",
			toolInstallDirectory(devhubProduct().serverDataFolderName, "devhub"),
			join(APP_ROOT, "out", "cli"),
		),
		// The ssh every SSH Workspace runs: the app's own OpenSSH, at the
		// version this build pins. A build that pins none is refused at the
		// first ssh, saying so (`sshClient.ts`).
		ssh: {
			path: bundledSshPath(),
			version: devhubProduct().opensshVersion ?? "",
			build: bundledSshBuild(),
		},
		// `[[ssh.keys]]` and the askpass for every SSH Workspace's ssh
		// (`secrets/ssh/sshSecrets.ts`), asked at each ssh: the controller
		// is made below, before any runtime is.
		sshSecrets: {
			connection: (host, names, hostKeys) =>
				current?.sshSecrets?.connection(host, names, hostKeys) ?? {
					askpass: false,
					environment: {},
				},
		},
	});

	const config = settings.config;

	const stateStore = new JsonStateStore(
		join(userDataPath, "devhub", "state.json"),
	);
	const profiles = config.agentProfiles.map((profile) =>
		toDomainProfile(profile),
	);
	// Scratch is today's folder, worked out now rather than read from the file:
	// a file from yesterday names yesterday's folder as an ordinary Workspace,
	// and today's becomes Scratch.
	const today = await scratchDay(config.scratch.daily, new Date(), homedir());
	let load: StateLoad;
	let previousExit: "clean" | "unclean" | "unknown";
	let started: {
		readonly report: SnapshotKeyReport;
		readonly projected: AppModel;
	};
	try {
		load = await stateStore.loadState();
		const state = load.state;
		previousExit =
			state.shutdown.launch_generation === 0
				? "unknown"
				: state.shutdown.clean
					? "clean"
					: "unclean";
		// Before anything else is written, and written so that neither the file
		// nor its `.bak` keeps a key an Agent's snapshot gave once it is in the
		// secret store (`startState`): the store the controller uses too. The
		// model is the file accepted, and it is accepted before that first
		// write, so a file DevHub refuses is never written over.
		started = await startState(
			stateStore,
			state,
			platformSecretStore(dirname(stateStore.path)),
			(moved) => hydrateModel(moved, profiles, today.workspace),
		);
	} catch (error) {
		// A state file DevHub will not use — newer than this build, not a
		// private file, one that parses and names something the domain
		// refuses, one it cannot write — is the end of this start, with the
		// file and the reason, and the file as it was. Starting on an empty
		// model instead is every Workspace gone at the first saves. Anything
		// else is a trouble in the projection, and goes up as one.
		if (!(error instanceof StateError)) throw error;
		throw new StartupRefusal(
			STATE_REFUSED_TITLE,
			`${error.describe(stateStore.path)}\n\nDevHub はこのファイルに手を加えずに終了します。ファイルを直すか別の場所へ移してから、もう一度起動してください。`,
			{ cause: error },
		);
	}
	const state = load.state;
	const model = started.projected;
	const snapshotKeys = started.report;
	if (today.failure !== undefined) {
		model.markWorkspaceUnavailable(
			model.scratchWorkspaceId,
			"root_inaccessible",
		);
	}

	const created = new AppController(
		settings,
		stateStore,
		model,
		state,
		previousExit,
		load.metadata.origin === "fresh",
	);
	current = created;
	// The one notice about a settings file this run could not use. Nothing
	// else says it: everything runs on the defaults in the meantime.
	if (settings.launchRefusal !== undefined) {
		current.report(
			current.noticeOf(settings.launchRefusal, { key: SETTINGS_REFUSED }),
		);
	}
	// A file that would not parse was set aside (`JsonStateStore`), and there
	// is exactly one place to say so before there is a page to say it to.
	if (load.metadata.corruptionDetail !== undefined) {
		current.report(
			current.noticeOf(
				withDetail(
					errorWireAt("persistence_degraded"),
					load.metadata.corruptionDetail,
				),
			),
		);
	}
	if (today.failure !== undefined) {
		current.report(
			current.noticeOf(
				withDetail(errorWireAt("workspace_unavailable"), today.failure),
			),
		);
	}
	// What moving the file forward changed without the person, and the keys
	// moved out of it, in one notice; each Agent held for a key it could not
	// move, standing on its own. Said once: a second start finds no key in
	// the file to move. Never the key itself.
	announceSnapshotKeys(
		current.snapshotKeySink,
		snapshotKeys,
		load.metadata.migrationNotes,
		{
			label: current.secrets.label,
			session: ptyName,
			where: machineName,
		},
	);
	void current.sweepSnapshotSecrets();
	return current;
}

export function appController(): AppController {
	if (!current) {
		throw new Error("the App Shell controller has not been created yet");
	}
	return current;
}

export function appControllerIfCreated(): AppController | undefined {
	return current;
}

/** Where a Workspace is, in the shape a page names a place: its folder, on its machine. */
/** A `--tell` folder on a `TellWorkspace.machine` (`local`, `ssh:<host>`). */
function tellPlace(path: string, machine: string): WorkspacePlaceWire {
	return machine.startsWith("ssh:")
		? { kind: "ssh", host: machine.slice("ssh:".length), path }
		: { kind: "local", path };
}

function workspacePlaceOf(workspace: Workspace): WorkspacePlaceWire {
	const location = workspace.location;
	return location.kind === "ssh"
		? { kind: "ssh", host: location.host, path: location.path }
		: { kind: "local", path: location.path };
}

/** A wait's command: only whether it exited 0 is read. */
const WAIT_COMMAND_LIMITS = {
	stdoutBytes: 16 * 1024,
	stderrBytes: 16 * 1024,
	overflow: { kind: "truncate" },
} as const;

/**
 * Who a `devhub --tell` open is for, as `open_folder` says it: the
 * orchestrator's side's (`managed`) or else the person's (`byPerson`,
 * listed among their rows) — from their shell or an Agent of their own.
 */
function openerOf(managed: true | undefined): {
	readonly managed?: true;
	readonly byPerson?: true;
} {
	return managed === true ? { managed: true } : { byPerson: true };
}

/** A terminal's link as its surface sends it (`TerminalLinkWire`). */
function isTerminalLink(value: unknown): value is TerminalLinkWire {
	const wire = value as Partial<Record<string, unknown>> | null;
	return (
		(wire?.["kind"] === "url" && typeof wire["url"] === "string") ||
		(wire?.["kind"] === "file" && typeof wire["path"] === "string")
	);
}

/** A tab the document named (`linkRested`), or none when it named none or something else. */
function browserTabRef(value: unknown): BrowserTabRef | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const { workspaceId, tab } = value as Record<string, unknown>;
	return typeof workspaceId === "string" && Number.isInteger(tab)
		? { workspaceId, tab: tab as number }
		: undefined;
}
