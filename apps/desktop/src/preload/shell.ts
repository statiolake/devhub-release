/**
 * The window's one bridge — `index.html`, the window's one document
 * (`docs/window-and-pages.md`). See `ShellBridge`.
 *
 * Every region of the window is drawn in one document, so this is the one
 * preload a DevHub window has: the members every region shares, flat, and
 * the page hosts' and the Editors' reached through their instance
 * (`RegionInstanceWire`). A request of theirs carries the instance; a push
 * main makes to one of them carries it first, and is handed only to the
 * listeners of that instance.
 */

import { contextBridge, ipcRenderer, webUtils } from "electron";
import {
	CHANNELS,
	type AgentsBridge,
	type ContentFocusWire,
	type KeyboardCheckWire,
	type EditorBridge,
	type EditorDirectoryChangeWire,
	type EditorFileChangeWire,
	type EditorListingWire,
	type EditorNoticeActionWire,
	type EditorFileReadWire,
	type EditorFileWrittenWire,
	type CommandLineBridge,
	type CommandLineNowWire,
	type EditorOpenWire,
	type EditorOpensWire,
	type EditorPaneAskWire,
	type EditorPathDoneWire,
	type EditorTreeDoneWire,
	type DropPlacementWire,
	type EditorSearchEventWire,
	type EditorShowExtensionWire,
	type EditorStartWire,
	type EditorKeybindingsWire,
	type EditorSettingsWire,
	type EditorThemeWire,
	type GroupAction,
	type GroupWire,
	type KeyboardPlacementWire,
	type BrowserStillWire,
	type BrowserTabRef,
	type BrowserTargetUrlWire,
	type MenuCommand,
	type NoticeSettingsWire,
	type OpenModal,
	type PastSessionWire,
	type PictureUpload,
	type SessionPreviewLineWire,
	type ShellBridge,
	type ShellOutcomeWire,
	type PageHostAction,
	type PageHostBridge,
	type PageHostWire,
	type PageNoticePressWire,
	type ToastWire,
	type WindowArrangementWire,
	type ClosedLinkWire,
	type EndedConversationWire,
} from "../ipc/contract.js";
import type { FileTreeCommandsWire } from "../ipc/extensionManifest.js";
import type { LineAnswer } from "../model/commandLine.js";
import type { AppOutcome } from "../ipc/appShell.js";
import type { EmbedFileWire } from "../ipc/conversation.js";
import type { TrustAnswerWire } from "../ipc/trust.js";
import type { BrowserOpener } from "../model/fileOpeners.js";
import type { IssueContext } from "../model/issueReferences.js";
import {
	EXTENSION_HOST_PORT_MESSAGE,
	type ExtensionHostEndWire,
	type ExtensionHostStateWire,
} from "../ipc/extensionHost.js";
import {
	agentActionsBridge,
	agentProfilesBridge,
	appearanceBridge,
	attachContainer,
	closeWorkspace,
	continueAgent,
	focusSurface,
	on,
	onCurrent,
	openLink,
	openModal,
	orchestratorBoardBridge,
	pageBridge,
	projectionBridge,
	repositoryStatusBridge,
	usageLimitsBridge,
	webFramesBridge,
	workspaceOpeningBridge,
	writeClipboard,
	writeClipboardImage,
} from "./bridge.js";
import { conversationApi } from "./conversation.js";
import { terminalApi } from "./terminal.js";
import { voiceApi } from "./voice.js";

/** A push main makes to one instance: its instance first, then the payload. */
function onFor<T>(
	instance: number,
	channel: string,
	listener: (payload: T) => void,
): () => void {
	const handler = (
		_event: Electron.IpcRendererEvent,
		to: number,
		payload: T,
	) => {
		if (to === instance) listener(payload);
	};
	ipcRenderer.on(channel, handler);
	return () => {
		ipcRenderer.removeListener(channel, handler);
	};
}

/** A request of one instance's: its instance first, then the arguments. */
function invokeFor<T>(
	instance: number,
	channel: string,
	...args: unknown[]
): Promise<T> {
	return ipcRenderer.invoke(channel, instance, ...args) as Promise<T>;
}

function sendFor(instance: number, channel: string, ...args: unknown[]): void {
	ipcRenderer.send(channel, instance, ...args);
}

/** The settings' global layers: as main has them, then each change. */
function onEditorSettings(listener: (layers: EditorSettingsWire) => void) {
	return onCurrent<EditorSettingsWire>(
		CHANNELS.getEditorSettings,
		CHANNELS.editorSettingsChanged,
		listener,
	);
}

/** The Editor's theme: none before main's first publication. */
function onEditorTheme(listener: (theme: EditorThemeWire) => void) {
	return onCurrent<EditorThemeWire | null>(
		CHANNELS.getEditorTheme,
		CHANNELS.editorThemeChanged,
		(theme) => {
			if (theme !== null) listener(theme);
		},
	);
}

/** The command line's ports: one for every line of the document. */
const commandLine: CommandLineBridge = {
	commandLineNow: () =>
		ipcRenderer.invoke(CHANNELS.commandLineNow) as Promise<CommandLineNowWire>,
	runCommandLine: (line, said) =>
		ipcRenderer.invoke(
			CHANNELS.runCommandLine,
			line,
			said === true,
		) as Promise<LineAnswer | null>,
	onCommandLineHistory: (listener) =>
		onCurrent<readonly string[]>(
			CHANNELS.getCommandLineHistory,
			CHANNELS.commandLineHistoryChanged,
			listener,
		),
	commandLineTyped: (line) => {
		ipcRenderer.send(CHANNELS.commandLineTyped, line);
	},
	onOpenCommandLine: (listener) =>
		on(CHANNELS.openCommandLine, () => {
			listener();
		}),
};

const showContextMenu: ShellBridge["showContextMenu"] = (request) =>
	ipcRenderer.invoke(CHANNELS.showContextMenu, request) as Promise<
		string | undefined
	>;

const frames = webFramesBridge();

function pageHostBridge(instance: number): PageHostBridge {
	return {
		getPageHost: () => invokeFor<PageHostWire>(instance, CHANNELS.getPageHost),
		onPageHost: (listener) =>
			onFor<PageHostWire>(instance, CHANNELS.pageHostChanged, listener),
		getGroup: () => invokeFor<GroupWire>(instance, CHANNELS.getGroup),
		onGroup: (listener) =>
			onFor<GroupWire>(instance, CHANNELS.groupChanged, listener),
		groupAct: (action: GroupAction) =>
			invokeFor<void>(instance, CHANNELS.groupAct, action),
		act: (action: PageHostAction) =>
			invokeFor<void>(instance, CHANNELS.pageHostAct, action),
		onFocusAddress: (listener) =>
			onFor<undefined>(instance, CHANNELS.pageHostFocusAddress, () =>
				listener(),
			),
		askPage: (request) =>
			invokeFor<number | string>(instance, CHANNELS.askPageHostPage, request),
		tellPage: (said) =>
			invokeFor<void>(instance, CHANNELS.tellPageHostPage, said),
		startPageHostPages: () => {
			sendFor(instance, CHANNELS.startPageHostPages);
		},
		writeClipboard,
		frames,
	};
}

function editorBridge(instance: number): EditorBridge {
	return {
		frames,
		getEditorStart: () =>
			invokeFor<EditorStartWire>(instance, CHANNELS.getEditorStart),
		runBoundCommand: (command, args) =>
			invokeFor<void>(instance, CHANNELS.runBoundCommand, command, args),
		runEditorPane: (words, byKey) =>
			invokeFor<void>(instance, CHANNELS.runEditorPane, words, byKey),
		commandLineNow: commandLine.commandLineNow,
		runCommandLine: commandLine.runCommandLine,
		onEditorSettings,
		setEditorSetting: (key, value, language) => {
			sendFor(instance, CHANNELS.setEditorSetting, key, value, language);
		},
		persistEditorSetting: (key, value, language) =>
			invokeFor<void>(
				instance,
				CHANNELS.persistEditorSetting,
				key,
				value,
				language,
			),
		saveEditorSession: (session) => {
			sendFor(instance, CHANNELS.saveEditorSession, session);
		},
		readClipboard: () =>
			ipcRenderer.invoke(CHANNELS.readClipboard) as Promise<string>,
		writeClipboard,
		showContextMenu,
		runShell: (id, requests) =>
			invokeFor<ShellOutcomeWire>(instance, CHANNELS.runShell, id, requests),
		cancelShell: (id) => {
			sendFor(instance, CHANNELS.cancelShell, id);
		},
		openEditorLink: (url) =>
			invokeFor<void>(instance, CHANNELS.openEditorLink, url),
		readEditorFile: (file, decoding, large, atMost) =>
			invokeFor<EditorFileReadWire>(
				instance,
				CHANNELS.readEditorFile,
				file,
				decoding,
				large === true,
				atMost,
			),
		getEditorContainer: () =>
			invokeFor<string | null>(instance, CHANNELS.getEditorContainer),
		writeEditorFile: (request) =>
			invokeFor<EditorFileWrittenWire>(
				instance,
				CHANNELS.writeEditorFile,
				request,
			),
		watchEditorFiles: (files) => {
			sendFor(instance, CHANNELS.watchEditorFiles, files);
		},
		onEditorFileChanged: (listener) =>
			onFor<EditorFileChangeWire>(
				instance,
				CHANNELS.editorFileChanged,
				listener,
			),
		searchEditorFiles: (request) => {
			sendFor(instance, CHANNELS.searchEditorFiles, request);
		},
		cancelEditorSearch: (id) => {
			sendFor(instance, CHANNELS.cancelEditorSearch, id);
		},
		onEditorSearch: (listener) =>
			onFor<EditorSearchEventWire>(
				instance,
				CHANNELS.editorSearchEvent,
				listener,
			),
		reportEditorNotice: (notice) => {
			sendFor(instance, CHANNELS.editorNotice, notice);
		},
		resolveEditorNotice: (key) => {
			sendFor(instance, CHANNELS.resolveEditorNotice, key);
		},
		onEditorNoticeAction: (listener) =>
			onFor<EditorNoticeActionWire>(
				instance,
				CHANNELS.editorNoticeAction,
				listener,
			),
		tellEditorModified: (names) => {
			sendFor(instance, CHANNELS.editorModified, names);
		},
		// Heard before the held opens are taken: main sends to an instance
		// only once it has taken them, so none falls between.
		onEditorOpen: async (listener) => {
			onFor<EditorOpenWire>(instance, CHANNELS.editorOpen, listener);
			const taken = await invokeFor<EditorOpensWire>(
				instance,
				CHANNELS.takeEditorOpens,
			);
			for (const open of taken.opens) listener(open);
			return taken.waited;
		},
		tellEditorClosed: (path) => {
			sendFor(instance, CHANNELS.editorClosed, path);
		},
		tellEditorWindows: (windows) => {
			sendFor(instance, CHANNELS.editorWindows, windows);
		},
		// As `onEditorOpen`: heard before the held asks are taken.
		onEditorPaneAsk: (listener) => {
			onFor<EditorPaneAskWire>(instance, CHANNELS.editorPaneAsk, listener);
			void invokeFor<readonly EditorPaneAskWire[]>(
				instance,
				CHANNELS.takeEditorPaneAsks,
			).then((held) => {
				for (const ask of held) listener(ask);
			});
		},
		answerEditorPane: (id, answer) => {
			sendFor(instance, CHANNELS.answerEditorPane, id, answer);
		},
		backupEditorBuffer: (backup) => {
			sendFor(instance, CHANNELS.backupEditorBuffer, backup);
		},
		discardEditorBackup: (number) => {
			sendFor(instance, CHANNELS.discardEditorBackup, number);
		},
		onEditorFlush: (listener) =>
			onFor<undefined>(instance, CHANNELS.flushEditor, () => listener()),
		onEditorShowExtension: (listener) => {
			onFor<EditorShowExtensionWire>(
				instance,
				CHANNELS.editorShowExtension,
				listener,
			);
		},
		onEditorToggleMarkdownPreview: (listener) => {
			onFor<undefined>(instance, CHANNELS.editorToggleMarkdownPreview, () =>
				listener(),
			);
		},
		onEditorOpenInBrowser: (listener) => {
			onFor<BrowserOpener>(instance, CHANNELS.editorOpenInBrowser, listener);
		},
		openEditorFileInBrowser: (path, where) =>
			invokeFor<void>(instance, CHANNELS.openEditorFileInBrowser, path, where),
		resolveEditorPaths: (cwd, paths) =>
			invokeFor<readonly (string | null)[]>(
				instance,
				CHANNELS.resolveEditorPaths,
				cwd,
				paths,
			),
		readEditorEmbed: (path) =>
			invokeFor<EmbedFileWire | null>(instance, CHANNELS.readEditorEmbed, path),
		editorEmbedSignature: (path) =>
			invokeFor<string | null>(instance, CHANNELS.editorEmbedSignature, path),
		editorFlushed: (views, settings, fileTree) => {
			sendFor(instance, CHANNELS.editorFlushed, views, settings, fileTree);
		},
		listEditorDirectory: (path) =>
			invokeFor<EditorListingWire>(
				instance,
				CHANNELS.listEditorDirectory,
				path,
			),
		createEditorPath: (path, directory) =>
			invokeFor<EditorPathDoneWire>(
				instance,
				CHANNELS.createEditorPath,
				path,
				directory,
			),
		renameEditorPath: (from, to) =>
			invokeFor<EditorPathDoneWire>(
				instance,
				CHANNELS.renameEditorPath,
				from,
				to,
			),
		deleteEditorPath: (path) =>
			invokeFor<EditorPathDoneWire>(instance, CHANNELS.deleteEditorPath, path),
		editorTreeOp: (op) =>
			invokeFor<EditorTreeDoneWire>(instance, CHANNELS.editorTreeOp, op),
		revealEditorPath: (path) =>
			invokeFor<EditorPathDoneWire>(instance, CHANNELS.revealEditorPath, path),
		editorFileTreeEntries: () =>
			invokeFor<readonly FileTreeCommandsWire[]>(
				instance,
				CHANNELS.editorFileTreeEntries,
			),
		runEditorFileTreeEntry: async (repository, id, root, paths) => {
			await invokeFor<null>(
				instance,
				CHANNELS.runEditorFileTreeEntry,
				repository,
				id,
				root,
				paths,
			);
		},
		watchEditorDirectories: (paths) => {
			sendFor(instance, CHANNELS.watchEditorDirectories, paths);
		},
		onEditorDirectoryChanged: (listener) =>
			onFor<EditorDirectoryChangeWire>(
				instance,
				CHANNELS.editorDirectoryChanged,
				listener,
			),
		askEditor: (request) =>
			invokeFor<number | string>(instance, CHANNELS.askEditor, request),
		startExtensionHosts: () => {
			sendFor(instance, CHANNELS.startExtensionHosts);
		},
		reconnectExtensionHosts: () => {
			sendFor(instance, CHANNELS.reconnectExtensionHosts);
		},
		onExtensionHostState: (listener) =>
			onFor<ExtensionHostStateWire>(
				instance,
				CHANNELS.extensionHostState,
				listener,
			),
	};
}

const api: ShellBridge = {
	...pageBridge(),
	tellPageNotices: (notices) => {
		ipcRenderer.send(CHANNELS.pageNotices, notices);
	},
	onPageNoticePress: (listener) =>
		on<PageNoticePressWire>(CHANNELS.pageNoticePress, listener),
	...projectionBridge(),
	...appearanceBridge(),
	...repositoryStatusBridge(),
	...orchestratorBoardBridge(),
	...usageLimitsBridge(),
	...agentProfilesBridge(),
	...agentActionsBridge(),
	...workspaceOpeningBridge(),

	// The window.
	getWindowTitle: () =>
		ipcRenderer.invoke(CHANNELS.getWindowTitle) as Promise<string>,
	onWindowTitle: (listener) =>
		on<string>(CHANNELS.windowTitleChanged, listener),
	getWindowArrangement: () =>
		ipcRenderer.invoke(
			CHANNELS.getWindowArrangement,
		) as Promise<WindowArrangementWire>,
	onWindowArrangement: (listener) =>
		onCurrent<WindowArrangementWire>(
			CHANNELS.getWindowArrangement,
			CHANNELS.windowArrangementChanged,
			listener,
		),
	onPlaceKeyboard: (listener) =>
		onCurrent<KeyboardPlacementWire>(
			CHANNELS.getKeyboardPlacement,
			CHANNELS.placeKeyboard,
			listener,
		),
	contentFocused: (focus: ContentFocusWire) => {
		ipcRenderer.send(CHANNELS.contentFocused, focus);
	},
	keyboardLanded: (sequence: number) => {
		ipcRenderer.send(CHANNELS.keyboardLanded, sequence);
	},
	keyboardChecked: (check: KeyboardCheckWire) => {
		ipcRenderer.send(CHANNELS.keyboardChecked, check);
	},
	linkRested: (url: string, inTab?: BrowserTabRef) => {
		ipcRenderer.send(CHANNELS.linkRested, url, inTab);
	},
	onMenuCommand: (listener) => on<MenuCommand>(CHANNELS.menuCommand, listener),
	onChordArmed: (listener) => on<boolean>(CHANNELS.chordArmedChanged, listener),
	onTerminalScrollMode: (listener) =>
		on<string>(CHANNELS.terminalScrollMode, listener),
	terminalFileThere: (surfaceKey, path) =>
		ipcRenderer.invoke(
			CHANNELS.terminalFileThere,
			surfaceKey,
			path,
		) as Promise<boolean>,
	terminalIssueContext: (surfaceKey) =>
		ipcRenderer.invoke(
			CHANNELS.terminalIssueContext,
			surfaceKey,
		) as Promise<IssueContext>,
	openTerminalLink: (surfaceKey, link, over) =>
		ipcRenderer.invoke(
			CHANNELS.openTerminalLink,
			surfaceKey,
			link,
			over,
		) as Promise<void>,
	focusSurface,

	// The shared requests.
	openModal,
	closeWorkspace,
	continueAgent,
	attachContainer,
	openLink,
	readClipboard: () =>
		ipcRenderer.invoke(CHANNELS.readClipboard) as Promise<string>,
	pathForFile: (file) => webUtils.getPathForFile(file),
	placeDroppedFiles: (workspaceId, paths, canAttach) =>
		ipcRenderer.invoke(
			CHANNELS.placeDroppedFiles,
			workspaceId,
			paths,
			canAttach,
		) as Promise<DropPlacementWire>,
	writeClipboard,
	writeClipboardImage,
	showContextMenu,
	writeClipboardRich: (content) =>
		ipcRenderer.invoke(CHANNELS.writeClipboardRich, content) as Promise<void>,
	copyDevhubLink: (link, markdown) =>
		ipcRenderer.invoke(
			CHANNELS.copyDevhubLink,
			link,
			markdown,
		) as Promise<void>,
	copyText: (text) =>
		ipcRenderer.invoke(CHANNELS.copyText, text) as Promise<void>,
	restartOrchestrator: (clean: boolean) =>
		ipcRenderer.invoke(CHANNELS.restartOrchestrator, clean) as Promise<void>,

	// The Agents and the conversations.
	lightboxOpen: (open: boolean) =>
		ipcRenderer.invoke(CHANNELS.lightboxOpen, open) as Promise<void>,
	onCloseLightbox: (listener) =>
		on<void>(CHANNELS.closeLightbox, () => {
			listener();
		}),
	answerEscalation: (
		id: number,
		markdown: string,
		choice?: string,
		pictures?: readonly PictureUpload[],
	) =>
		ipcRenderer.invoke(
			CHANNELS.answerEscalation,
			id,
			markdown,
			choice,
			pictures,
		) as Promise<void>,
	handleTrouble: (id, how) =>
		ipcRenderer.invoke(CHANNELS.handleTrouble, id, how) as Promise<void>,
	setEscalationDrafts: (ids) =>
		ipcRenderer.invoke(CHANNELS.setEscalationDrafts, ids) as Promise<void>,
	setAgentDirect: (agentId, direct) =>
		ipcRenderer.invoke(
			CHANNELS.setAgentDirect,
			agentId,
			direct,
		) as Promise<void>,
	endDirectTalk: (agentId) =>
		ipcRenderer.invoke(CHANNELS.endDirectTalk, agentId) as Promise<void>,
	setAgentAccess: (workspaceId, change) =>
		ipcRenderer.invoke(
			CHANNELS.setAgentAccess,
			workspaceId,
			change,
		) as Promise<void>,
	resumeAgent: (agentId) =>
		ipcRenderer.invoke(CHANNELS.resumeAgent, agentId) as Promise<
			string | undefined
		>,
	startOrchestrator: () =>
		ipcRenderer.invoke(CHANNELS.startOrchestrator) as Promise<void>,
	setOrchestratorMode: (mode) =>
		ipcRenderer.invoke(CHANNELS.setOrchestratorMode, mode) as Promise<void>,
	readEndedConversation: (agentId) =>
		ipcRenderer.invoke(
			CHANNELS.readEndedConversation,
			agentId,
		) as Promise<EndedConversationWire>,
	recheckOrchestrator: () =>
		ipcRenderer.invoke(CHANNELS.recheckOrchestrator) as Promise<void>,
	routeOrchestratorFork: (key) =>
		ipcRenderer.invoke(CHANNELS.routeOrchestratorFork, key) as Promise<void>,
	dropOrchestratorFork: (key) =>
		ipcRenderer.invoke(CHANNELS.dropOrchestratorFork, key) as Promise<void>,
	moveOrchestratorTask: (task, anchor, before) =>
		ipcRenderer.invoke(
			CHANNELS.moveOrchestratorTask,
			task,
			anchor,
			before,
		) as Promise<void>,
	setOrchestratorTaskPinned: (task, pinned) =>
		ipcRenderer.invoke(
			CHANNELS.setOrchestratorTaskPinned,
			task,
			pinned,
		) as Promise<void>,
	orchestratorTaskWorktrees: (task) =>
		ipcRenderer.invoke(CHANNELS.orchestratorTaskWorktrees, task) as Promise<
			readonly string[]
		>,
	deleteOrchestratorTask: (task, worktree) =>
		ipcRenderer.invoke(
			CHANNELS.deleteOrchestratorTask,
			task,
			worktree,
		) as Promise<void>,
	runTaskCommand: (task, repository, id) =>
		ipcRenderer.invoke(
			CHANNELS.runTaskCommand,
			task,
			repository,
			id,
		) as Promise<void>,
	sendOrchestratorRequest: (text) =>
		ipcRenderer.invoke(CHANNELS.sendOrchestratorRequest, text) as Promise<void>,
	sendOrchestratorInstruction: (task, text, pictures) =>
		ipcRenderer.invoke(
			CHANNELS.sendOrchestratorInstruction,
			task,
			text,
			pictures,
		) as Promise<void>,
	onFocusStatusBar: (listener) =>
		on<void>(CHANNELS.focusStatusBar, () => {
			listener();
		}),
	onResumePicker: (listener) =>
		on<void>(CHANNELS.resumePicker, () => {
			listener();
		}),
	onOpenOrchestratorRequest: (listener) =>
		on<void>(CHANNELS.openOrchestratorRequest, () => {
			listener();
		}),
	saveOrchestratorMemory: (text, digest) =>
		ipcRenderer.invoke(
			CHANNELS.saveOrchestratorMemory,
			text,
			digest,
		) as Promise<void>,
	onOpenOrchestratorMemory: (listener) =>
		on<void>(CHANNELS.openOrchestratorMemory, () => {
			listener();
		}),
	openOrchestratorFile: (path, range) =>
		ipcRenderer.invoke(
			CHANNELS.openOrchestratorFile,
			path,
			range,
		) as Promise<void>,
	openLinkedFile: (workspaceId, path, range) =>
		ipcRenderer.invoke(
			CHANNELS.openLinkedFile,
			workspaceId,
			path,
			range,
		) as Promise<void>,
	devhubSessionAgent: (session) =>
		ipcRenderer.invoke(CHANNELS.devhubSessionAgent, session) as Promise<
			string | null
		>,
	devhubClosed: (kind, id) =>
		ipcRenderer.invoke(
			CHANNELS.devhubClosed,
			kind,
			id,
		) as Promise<ClosedLinkWire | null>,
	openFileInBrowser: (path, where, target) =>
		ipcRenderer.invoke(
			CHANNELS.openFileInBrowser,
			path,
			where,
			target,
		) as Promise<void>,
	resolveEscalationPaths: (cwd, paths) =>
		ipcRenderer.invoke(CHANNELS.resolveEscalationPaths, cwd, paths) as Promise<
			readonly (string | null)[]
		>,
	resolveItemKinds: (items) =>
		ipcRenderer.invoke(CHANNELS.resolveItemKinds, items) as ReturnType<
			AgentsBridge["resolveItemKinds"]
		>,
	readEscalationEmbed: (path) =>
		ipcRenderer.invoke(CHANNELS.readEscalationEmbed, path) as ReturnType<
			AgentsBridge["readEscalationEmbed"]
		>,
	escalationEmbedSignature: (path) =>
		ipcRenderer.invoke(CHANNELS.escalationEmbedSignature, path) as Promise<
			string | null
		>,
	saveSlidesPdf: (request) =>
		ipcRenderer.invoke(CHANNELS.saveSlidesPdf, request) as Promise<
			string | undefined
		>,
	saveSlideImages: (request) =>
		ipcRenderer.invoke(CHANNELS.saveSlideImages, request) as Promise<
			readonly string[]
		>,
	terminal: terminalApi,
	conversation: conversationApi,
	voice: voiceApi,

	...commandLine,

	// The questions.
	onModals: (listener) =>
		onCurrent<readonly OpenModal[]>(
			CHANNELS.getModals,
			CHANNELS.modalsChanged,
			listener,
		),
	closeModal: (id: string, response?: number | string) =>
		ipcRenderer.invoke(CHANNELS.closeModal, id, response) as Promise<void>,
	confirmInjection: (agentId: string, injectionId: string, text: string) =>
		ipcRenderer.invoke(
			CHANNELS.confirmInjection,
			agentId,
			injectionId,
			text,
		) as Promise<AppOutcome>,
	cancelInjection: (agentId: string, injectionId: string) =>
		ipcRenderer.invoke(
			CHANNELS.cancelInjection,
			agentId,
			injectionId,
		) as Promise<AppOutcome>,
	answerWorktreeClose: (workspaceId: string, answer: "close" | "delete") =>
		ipcRenderer.invoke(
			CHANNELS.answerWorktreeClose,
			workspaceId,
			answer,
		) as Promise<AppOutcome>,
	answerTrust: (batchId: string, checked: readonly TrustAnswerWire[]) =>
		ipcRenderer.invoke(CHANNELS.answerTrust, batchId, checked) as Promise<void>,
	answerCookieImport: (importId: string, sites: readonly string[]) =>
		ipcRenderer.invoke(
			CHANNELS.answerCookieImport,
			importId,
			sites,
		) as Promise<void>,
	cancelPickerLookup: () =>
		ipcRenderer.invoke(CHANNELS.cancelPickerLookup) as Promise<void>,
	previewColorTheme: (name: string) =>
		ipcRenderer.invoke(CHANNELS.previewColorTheme, name) as Promise<void>,
	listAgentSessions: (place, profileId) =>
		ipcRenderer.invoke(CHANNELS.listAgentSessions, place, profileId) as Promise<
			readonly PastSessionWire[]
		>,
	previewAgentSession: (place, profileId, session, cwd) =>
		ipcRenderer.invoke(
			CHANNELS.previewAgentSession,
			place,
			profileId,
			session,
			cwd,
		) as Promise<readonly SessionPreviewLineWire[]>,
	resumeSessionElsewhere: (request) =>
		ipcRenderer.invoke(
			CHANNELS.resumeSessionElsewhere,
			request,
		) as Promise<AppOutcome>,

	// The notices.
	notices: {
		onNotices: (listener) =>
			on<readonly ToastWire[]>(CHANNELS.notices, listener),
		onNoticeSettings: (listener) =>
			on<NoticeSettingsWire>(CHANNELS.noticeSettings, listener),
		act: (id, index) => {
			ipcRenderer.send(CHANNELS.noticeAct, id, index);
		},
		hide: (id, reason) => {
			ipcRenderer.send(CHANNELS.noticeHide, id, reason);
		},
		seen: (id) => {
			ipcRenderer.send(CHANNELS.noticeSeen, id);
		},
		reportListening: () => {
			ipcRenderer.send(CHANNELS.noticesListening);
		},
	},

	// The browsers.
	browserPlaces: (places) => {
		ipcRenderer.send(CHANNELS.browserPlaces, places);
	},
	onBrowserStill: (listener) =>
		on<BrowserStillWire>(CHANNELS.browserStill, listener),
	focusBrowserPage: (page) => {
		ipcRenderer.send(CHANNELS.focusBrowserPage, page);
	},
	documentTookKeys: () => {
		ipcRenderer.send(CHANNELS.documentTookKeys);
	},
	onBrowserPageFocus: (listener) =>
		on<BrowserTabRef | undefined>(CHANNELS.browserPageFocus, (page) => {
			listener(page ?? undefined);
		}),
	onBrowserTargetUrl: (listener) =>
		on<BrowserTargetUrlWire>(CHANNELS.browserTargetUrl, listener),

	// The regions main keeps state for, by instance.
	pageHost: pageHostBridge,
	editor: editorBridge,
	paneShown: (workspaceId, area) =>
		ipcRenderer.invoke(CHANNELS.paneShown, workspaceId, area) as Promise<void>,
	paneAct: (workspaceId, words) =>
		ipcRenderer.invoke(CHANNELS.paneAct, workspaceId, words) as Promise<void>,
	onLockRefused: (listener) =>
		on(CHANNELS.lockRefused, () => {
			listener();
		}),
	paneDivide: (workspaceId, tab, path, sizes) =>
		ipcRenderer.invoke(
			CHANNELS.paneDivide,
			workspaceId,
			tab,
			path,
			sizes,
		) as Promise<void>,
	runBoundCommand: (command, args) =>
		ipcRenderer.invoke(
			CHANNELS.runDocumentBoundCommand,
			command,
			args,
		) as Promise<void>,
	onEditorTheme,
	onEditorSettings,
	onEditorKeybindings: (listener) =>
		onCurrent<EditorKeybindingsWire>(
			CHANNELS.getEditorKeybindings,
			CHANNELS.editorKeybindingsChanged,
			listener,
		),
};

// What main said in one turn (`main/shell/documentOutbox.ts`): each part to
// its channel's listeners, in order, in this one task — so the document
// applies one action's consequences together.
ipcRenderer.on(
	CHANNELS.documentBatch,
	(event, held: readonly (readonly [string, readonly unknown[]])[]) => {
		for (const [channel, args] of held)
			ipcRenderer.emit(channel, event, ...args);
	},
);

// A port cannot cross the context bridge: an instance's end of the
// extension hosts' mesh (an Editor's, a page host's) is posted into the
// document's own world as it comes, with its instance. Main posts the two as
// one message (`RegionInstance.postPort`): a posted message is one value.
ipcRenderer.on(
	CHANNELS.extensionHostPort,
	(event, [instance, end]: readonly [number, ExtensionHostEndWire]) => {
		const port = event.ports[0];
		if (port === undefined) return;
		window.postMessage(
			{ type: EXTENSION_HOST_PORT_MESSAGE, instance, end },
			"*",
			[port],
		);
	},
);

contextBridge.exposeInMainWorld("devhub", api);
