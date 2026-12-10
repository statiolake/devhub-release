/**
 * The parts a page's bridge is assembled from.
 *
 * One function per fragment in `ipc/contract.ts`, so that "the projection"
 * means the same four calls on every page that has it rather than four calls
 * each page spells for itself. Nothing here decides anything: each member
 * forwards one request and lets the failure through. A rejected call surfaces
 * in the page's error area rather than being turned into a quiet default here.
 *
 * What a page's bridge *is* is decided in `preload/<page>.ts`, which names the
 * fragments it takes and spells the members only it has. That file is the
 * enforcement: a member a page does not own is absent from the object the
 * context bridge exposes, so the page cannot spell it at all.
 *
 * VS Code calls `app.enableSandbox()`, so every renderer — DevHub's pages
 * included — is sandboxed, and a sandboxed preload is a single CommonJS file
 * with no module resolver behind it. Each page's preload is bundled on its
 * own, which is why this module is shared as source and never as a chunk.
 */

import { ipcRenderer, webFrame } from "electron";
import {
	CHANNELS,
	LAYOUT_SETTLE_TIMEOUT_MS,
	type AgentActionWire,
	type AgentActionsBridge,
	type AgentProfilesBridge,
	type AppearanceBridge,
	type AssignmentBranchWire,
	type LinkTarget,
	type OriginFetchWire,
	type BranchListWire,
	type GitHubLoginWire,
	type IssueAssignment,
	type IssueFolderRequest,
	type IssueRepository,
	type LayoutPreviewWire,
	type ModalRequest,
	type PageBridge,
	type ProjectionBridge,
	type RepositoryStatusBridge,
	type SettleLayoutWire,
	type OrchestratorBoardBridge,
	type UsageLimitsBridge,
	type SshHostWire,
	type WorkspaceOpeningBridge,
	type WorkspacePickerEvent,
	type WorkspacePlaceWire,
} from "../ipc/contract.js";
import type { ShellPalette } from "../ipc/palette.js";
import type {
	AgentLaunchWire,
	AgentProfiles,
	AppAppearance,
	AppError,
	AppIntent,
	AppOutcome,
	AppSnapshot,
	ReplayWire,
} from "../ipc/appShell.js";
import type { WebFrameReadWire, WebFramesBridge } from "../ipc/contract.js";
import type {
	OrchestratorBoardWire,
	RepositoryStatusWire,
	UsageLimitsWire,
} from "../ipc/contract.js";

/** One push channel, one listener, one way to stop listening. */
export function on<T>(
	channel: string,
	listener: (payload: T) => void,
): () => void {
	const handler = (_event: Electron.IpcRendererEvent, payload: T) => {
		listener(payload);
	};
	ipcRenderer.on(channel, handler);
	return () => {
		ipcRenderer.removeListener(channel, handler);
	};
}

/**
 * A push channel that main says only when its value moves: the listener
 * hears the value as it stands, asked of main as it starts listening, and
 * then each push. Main answers the ask in order with what it pushes, so an
 * answer is never older than a push that arrived before it.
 */
export function onCurrent<T>(
	ask: string,
	channel: string,
	listener: (payload: T) => void,
): () => void {
	let listening = true;
	const stop = on<T>(channel, listener);
	void (ipcRenderer.invoke(ask) as Promise<T>).then((value) => {
		if (listening) listener(value);
	});
	return () => {
		listening = false;
		stop();
	};
}

/**
 * Main holding this page's view off the window at a new size until the page
 * has drawn at it (`ShellWindow.staged`): answered from here, for every page,
 * so no page can forget it. Not a member of any bridge — nothing in a page
 * asks or answers it.
 *
 * Drawn is: the viewport has the size asked for, nothing on the page says
 * it is still drawing at it (`[data-devhub-drawing]`), and two more frames have begun since — the one laid out at that
 * size has been handed to the compositor by then, so the view moved into
 * place shows it, and not the picture from before. A page that never
 * reaches the size (it was resized again) says nothing, and main stops
 * waiting by itself (`LAYOUT_SETTLE_TIMEOUT_MS`).
 *
 * While it waits off the window the page is marked `data-devhub-staged`:
 * nothing it draws then is seen (the visual-stability suite leaves those
 * frames out).
 */
function answerSettleLayout(): void {
	on<SettleLayoutWire>(CHANNELS.settleLayout, (ask) => {
		const started = performance.now();
		const root = document.documentElement;
		root.dataset["devhubStaged"] = String(ask.token);
		const unstage = () => {
			if (root.dataset["devhubStaged"] === String(ask.token))
				delete root.dataset["devhubStaged"];
		};
		// Main puts the view in its place by then, answered or not.
		setTimeout(unstage, LAYOUT_SETTLE_TIMEOUT_MS);
		const waiting = () =>
			performance.now() - started < LAYOUT_SETTLE_TIMEOUT_MS;
		const settled = (frames: number) => {
			if (frames === 0) {
				ipcRenderer.send(CHANNELS.layoutSettled, ask.token);
				unstage();
				return;
			}
			requestAnimationFrame(() => settled(frames - 1));
		};
		const drawn = () => {
			if (document.querySelector("[data-devhub-drawing]") && waiting())
				requestAnimationFrame(drawn);
			else settled(2);
		};
		const sized = () => {
			// In window pixels: a zoomed page's viewport is its CSS pixels,
			// `zoom` window pixels each, rounded (`followPageZoom`).
			const zoom = webFrame.getZoomFactor();
			if (
				Math.abs(window.innerWidth * zoom - ask.width) <= zoom / 2 + 0.01 &&
				Math.abs(window.innerHeight * zoom - ask.height) <= zoom / 2 + 0.01
			) {
				drawn();
			} else if (performance.now() - started < 1000) {
				requestAnimationFrame(sized);
			}
		};
		requestAnimationFrame(sized);
	});
}

/**
 * The page zoom main says this page is drawn at (`CHANNELS.getPageZoom`):
 * the Agent panes' zoom on a terminal page or the conversations, `1` on every
 * other. Applied with `webFrame`, which zooms this page alone — main's
 * `webContents.setZoomFactor` is Chromium's zoom per origin and would zoom
 * every DevHub page with it — and asked again on every load, since a reload
 * does not keep it. Not a member of any bridge: nothing in a page asks or
 * answers it, so the whole page is scaled (glyphs, cells, paddings, borders,
 * canvases at the zoomed device pixel ratio) and nothing in it is a length
 * worked out at another size (`model/terminalZoom.ts`).
 */
function followPageZoom(): void {
	onCurrent<number>(
		CHANNELS.getPageZoom,
		CHANNELS.pageZoomChanged,
		(factor) => {
			if (!Number.isFinite(factor) || factor <= 0) return;
			if (Math.abs(webFrame.getZoomFactor() - factor) < 1e-6) return;
			webFrame.setZoomFactor(factor);
		},
	);
}

export function pageBridge(): PageBridge {
	answerSettleLayout();
	followPageZoom();
	return {
		// One way, and it has to be: see `raiseFailure` in `ipc/contract.ts`.
		raiseFailure: (error: AppError) => {
			ipcRenderer.send(CHANNELS.raiseFailure, error);
		},
		onTheme: (listener) => on<ShellPalette>(CHANNELS.themeChanged, listener),
	};
}

export function projectionBridge(): ProjectionBridge {
	return {
		getSnapshot: () =>
			ipcRenderer.invoke(CHANNELS.getSnapshot) as Promise<AppSnapshot>,
		replay: (cursor: number) =>
			ipcRenderer.invoke(CHANNELS.replay, cursor) as Promise<ReplayWire>,
		onSnapshot: (listener) =>
			on<AppSnapshot>(CHANNELS.snapshotChanged, listener),
		dispatch: (intent: AppIntent) =>
			ipcRenderer.invoke(CHANNELS.dispatch, intent) as Promise<AppOutcome>,
		failedToStart: (error: AppError) => {
			ipcRenderer.send(CHANNELS.failedToStart, error);
		},
	};
}

export function appearanceBridge(): AppearanceBridge {
	return {
		getAppearance: () =>
			ipcRenderer.invoke(CHANNELS.getAppearance) as Promise<AppAppearance>,
		onAppearance: (listener) =>
			on<AppAppearance>(CHANNELS.appearanceChanged, listener),
	};
}

export function usageLimitsBridge(): UsageLimitsBridge {
	return {
		getUsageLimits: () =>
			ipcRenderer.invoke(CHANNELS.getUsageLimits) as Promise<UsageLimitsWire>,
		onUsageLimits: (listener) =>
			on<UsageLimitsWire>(CHANNELS.usageLimitsChanged, listener),
	};
}

export function orchestratorBoardBridge(): OrchestratorBoardBridge {
	return {
		getOrchestratorBoard: () =>
			ipcRenderer.invoke(
				CHANNELS.getOrchestratorBoard,
			) as Promise<OrchestratorBoardWire>,
		onOrchestratorBoard: (listener) =>
			on<OrchestratorBoardWire>(CHANNELS.orchestratorBoardChanged, listener),
	};
}

export function repositoryStatusBridge(): RepositoryStatusBridge {
	return {
		getRepositoryStatus: () =>
			ipcRenderer.invoke(
				CHANNELS.getRepositoryStatus,
			) as Promise<RepositoryStatusWire>,
		onRepositoryStatus: (listener) =>
			on<RepositoryStatusWire>(CHANNELS.repositoryStatusChanged, listener),
	};
}

export function agentProfilesBridge(): AgentProfilesBridge {
	return {
		getAgentProfiles: () =>
			ipcRenderer.invoke(CHANNELS.getAgentProfiles) as Promise<AgentProfiles>,
		onAgentProfiles: (listener) =>
			on<AgentProfiles>(CHANNELS.agentProfilesChanged, listener),
	};
}

export function agentActionsBridge(): AgentActionsBridge {
	return {
		agentActions: () =>
			ipcRenderer.invoke(CHANNELS.agentActions) as Promise<
				readonly AgentActionWire[]
			>,
		onAgentActions: (listener) =>
			on<readonly AgentActionWire[]>(CHANNELS.agentActionsChanged, listener),
		runAgentAction: (agentId: string, actionId: string) =>
			ipcRenderer.invoke(
				CHANNELS.runAgentAction,
				agentId,
				actionId,
			) as Promise<AppOutcome>,
	};
}

export function workspaceOpeningBridge(): WorkspaceOpeningBridge {
	return {
		chooseWorkspaceFolder: () =>
			ipcRenderer.invoke(CHANNELS.chooseWorkspaceFolder) as Promise<
				string | undefined
			>,
		startWorkspacePicker: (query: string) =>
			ipcRenderer.invoke(
				CHANNELS.startWorkspacePicker,
				query,
			) as Promise<string>,
		cancelWorkspacePicker: () =>
			ipcRenderer.invoke(CHANNELS.cancelWorkspacePicker) as Promise<void>,
		selectWorkspacePicker: (
			path: string,
			create: boolean,
			withAgent?: AgentLaunchWire,
		) =>
			ipcRenderer.invoke(
				CHANNELS.selectWorkspacePicker,
				path,
				create,
				withAgent,
			) as Promise<AppOutcome>,
		onWorkspacePicker: (listener) =>
			on<WorkspacePickerEvent>(CHANNELS.workspacePicker, listener),
		listSelectionBranches: () =>
			ipcRenderer.invoke(CHANNELS.listSelectionBranches) as Promise<
				BranchListWire | undefined
			>,
		openBranchWorkspace: (
			place: WorkspacePlaceWire,
			branch: string,
			create: boolean,
			withAgent?: AgentLaunchWire,
		) =>
			ipcRenderer.invoke(
				CHANNELS.openBranchWorkspace,
				place,
				branch,
				create,
				withAgent,
			) as Promise<AppOutcome>,
		createProject: (path: string, withAgent?: AgentLaunchWire) =>
			ipcRenderer.invoke(
				CHANNELS.createProject,
				path,
				withAgent,
			) as Promise<AppOutcome>,
		cloneProject: (
			url: string,
			parentDirectory: string,
			withAgent?: AgentLaunchWire,
		) =>
			ipcRenderer.invoke(
				CHANNELS.cloneProject,
				url,
				parentDirectory,
				withAgent,
			) as Promise<AppOutcome>,
		projectDefaultDirectory: () =>
			ipcRenderer.invoke(CHANNELS.projectDefaultDirectory) as Promise<string>,
		cloneParentDirectories: () =>
			ipcRenderer.invoke(CHANNELS.cloneParentDirectories) as Promise<
				readonly string[]
			>,
		cloneRepository: (url: string, parentDirectory: string) =>
			ipcRenderer.invoke(
				CHANNELS.cloneRepository,
				url,
				parentDirectory,
			) as Promise<string>,
		listSshHosts: () =>
			ipcRenderer.invoke(CHANNELS.listSshHosts) as Promise<
				readonly SshHostWire[]
			>,
		openSshWorkspace: (
			host: string,
			path: string,
			withAgent?: AgentLaunchWire,
		) =>
			ipcRenderer.invoke(
				CHANNELS.openSshWorkspace,
				host,
				path,
				withAgent,
			) as Promise<AppOutcome>,
		findIssueRepositories: (issueUrl: string) =>
			ipcRenderer.invoke(CHANNELS.findIssueRepositories, issueUrl) as Promise<
				readonly IssueRepository[]
			>,
		githubLogin: () =>
			ipcRenderer.invoke(CHANNELS.githubLogin) as Promise<GitHubLoginWire>,
		assignmentBranch: (url: string, place: WorkspacePlaceWire) =>
			ipcRenderer.invoke(
				CHANNELS.assignmentBranch,
				url,
				place,
			) as Promise<AssignmentBranchWire>,
		fetchForAssignment: (place: WorkspacePlaceWire) =>
			ipcRenderer.invoke(
				CHANNELS.fetchForAssignment,
				place,
			) as Promise<OriginFetchWire>,
		listBranches: (place: WorkspacePlaceWire) =>
			ipcRenderer.invoke(CHANNELS.listBranches, place) as Promise<
				readonly string[]
			>,
		prepareIssueFolder: (request: IssueFolderRequest) =>
			ipcRenderer.invoke(
				CHANNELS.prepareIssueFolder,
				request,
			) as Promise<WorkspacePlaceWire>,
		assignIssue: (request: IssueAssignment) =>
			ipcRenderer.invoke(CHANNELS.assignIssue, request) as Promise<AppOutcome>,
	};
}

/** Put a modal on screen. Resolves to the id that closes it again. */
export function openModal(request: ModalRequest): Promise<string> {
	return ipcRenderer.invoke(CHANNELS.openModal, request) as Promise<string>;
}

/** Get rid of a workspace, whatever kind it is. **The one path.** */
export function closeWorkspace(workspaceId: string): Promise<void> {
	return ipcRenderer.invoke(
		CHANNELS.closeWorkspace,
		workspaceId,
	) as Promise<void>;
}

export function openSettings(): Promise<void> {
	return ipcRenderer.invoke(CHANNELS.openSettings) as Promise<void>;
}

export function continueAgent(agentId: string): Promise<void> {
	return ipcRenderer.invoke(CHANNELS.continueAgent, agentId) as Promise<void>;
}

export function attachContainer(workspaceId: string): Promise<void> {
	return ipcRenderer.invoke(
		CHANNELS.attachContainer,
		workspaceId,
	) as Promise<void>;
}

export function openLink(url: string, target?: LinkTarget): Promise<void> {
	return ipcRenderer.invoke(CHANNELS.openLink, url, target) as Promise<void>;
}

export function previewLayout(preview: LayoutPreviewWire): Promise<void> {
	return ipcRenderer.invoke(CHANNELS.previewLayout, preview) as Promise<void>;
}

/** Hand the keyboard back to whatever is on screen — Escape in the chrome. */
export function focusSurface(): Promise<void> {
	return ipcRenderer.invoke(CHANNELS.focusSurface) as Promise<void>;
}

/** Put a PNG on the Mac's clipboard — a diagram from a GUI Agent's answer. */
export function writeClipboardImage(png: Uint8Array): Promise<void> {
	return ipcRenderer.invoke(CHANNELS.writeClipboardImage, png) as Promise<void>;
}

/** Put text on the Mac's clipboard — OSC 52 from a pane. */
export function writeClipboard(text: string): Promise<void> {
	return ipcRenderer.invoke(CHANNELS.writeClipboard, text) as Promise<void>;
}

/** An extension page's web frames: the Editor page's and a right area's. */
export function webFramesBridge(): WebFramesBridge {
	return {
		register: (token) =>
			ipcRenderer.invoke(CHANNELS.frameRegister, token) as Promise<void>,
		unregister: (token) => {
			ipcRenderer.send(CHANNELS.frameUnregister, token);
		},
		onRead: (listener) => on<WebFrameReadWire>(CHANNELS.frameRead, listener),
		answer: (answer) => {
			ipcRenderer.send(CHANNELS.frameAnswer, answer);
		},
	};
}
