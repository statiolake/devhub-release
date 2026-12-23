/**
 * What a preload puts on `window.devhub`: a page's bridge, and the window's,
 * whose one document has every region's (`ShellBridge`).
 *
 * A page never touches Electron's IPC. What it may ask and hear is its
 * bridge's members, each of them a family's, declared beside the types it
 * carries (`calls.ts`, `docs/window-and-pages.md`), and a member a page does
 * not own is not *refused* there: it is absent, which TypeScript can say and
 * a running page cannot work around. So a page cannot listen for what nobody
 * sends it.
 *
 * What several regions share is a fragment written once, so that "the
 * projection" means the same calls everywhere it appears.
 */

import type { EDITOR_GIT_CALLS } from "./editorGit.js";
import type {
	EDITOR_HOST_CALLS,
	PAGE_HOST_HOST_CALLS,
} from "./extensionHostPages.js";
import type { PAGE_DROP_CALLS } from "./pageDrops.js";
import type { Bridge } from "./calls.js";
import type { AGENT_ACTION_CALLS } from "./agentActions.js";
import type { CONTEXT_MENU_CALLS } from "./contextMenu.js";
import type { MODAL_CALLS } from "./modals.js";
import type { ORCHESTRATOR_CALLS } from "./orchestrator.js";
import type { ORCHESTRATOR_BOARD_CALLS } from "./orchestratorBoard.js";
import type { PAGE_CALLS, WINDOW_KEY_CALLS } from "./page.js";
import type { SECRET_QUESTION_CALLS } from "./secretQuestions.js";
import type { ROW_CALLS } from "./rows.js";
import type { REPOSITORY_STATUS_CALLS } from "./repositoryStatus.js";
import type { USAGE_LIMIT_CALLS } from "./usageLimits.js";
import type { BROWSER_CALLS } from "./browser.js";
import type { CLIPBOARD_CALLS } from "./clipboard.js";
import type { COMMAND_LINE_CALLS, COMMAND_RUN_CALLS } from "./commandLine.js";
import type { EDITOR_CALLS, EDITORS_CALLS } from "./editor.js";
import type { EDITOR_FILE_CALLS } from "./editorFiles.js";
import type { ESCALATION_EMBED_CALLS } from "./escalationEmbeds.js";
import type { DRAFT_CALLS } from "./drafts.js";
import type { GROUP_CALLS, GROUPING_CALLS } from "./group.js";
import type { LIGHTBOX_CALLS } from "./lightbox.js";
import type { LINK_CALLS } from "./links.js";
import type { NOTICE_CALLS } from "./notices.js";
import type { PAGE_HOST_CALLS, PAGE_HOST_PAGE_CALLS } from "./pageHost.js";
import type { PAGE_NOTICE_CALLS } from "./pageNotices.js";
import type { PICKER_CALLS } from "./picker.js";
import type { SLIDE_CALLS } from "./slides.js";
import type { WebFramesBridge } from "./webFrames.js";
import type { WINDOW_CALLS } from "./window.js";
import type { WORKSPACE_OPENING_CALLS } from "./workspaceOpening.js";
import type { PANE_CALLS } from "./panes.js";
import type { DevhubTerminalApi } from "./terminal.js";
import type { TERMINAL_SURFACE_CALLS } from "./terminalSurface.js";
import type { ConversationApi } from "./conversation.js";
import type { VoiceApi } from "./voice.js";
import type {
	AGENT_PROFILE_CALLS,
	APPEARANCE_CALLS,
	INTENT_CALLS,
	PROJECTION_CALLS,
} from "./appShell.js";

/**
 * The model as main projects it, and the one way to ask for a change.
 *
 * Two members: a page listens to the snapshot, and dispatches. No page draws
 * a start failure: a DevHub that could not make its first snapshot did not
 * start, and main says so and exits (`main/diagnostics/mainErrors.ts`).
 */
export interface ProjectionBridge
	extends Bridge<typeof PROJECTION_CALLS>,
		Bridge<typeof INTENT_CALLS> {}

/**
 * The window's own page — `index.html`.
 *
 * What is left of the window when the Sidebar, the Agents, the notices and the
 * questions are views of their own: the title bar, the states in which there
 * is no child view to show, and the seam of a split.
 */
export interface ShellPageBridge
	extends Bridge<typeof PAGE_CALLS>,
		Bridge<typeof WINDOW_KEY_CALLS>,
		ProjectionBridge,
		Bridge<typeof APPEARANCE_CALLS>,
		Bridge<typeof MODAL_CALLS>,
		Pick<Bridge<typeof ROW_CALLS>, "closeWorkspace">,
		Pick<Bridge<typeof WORKSPACE_OPENING_CALLS>, "chooseWorkspaceFolder">,
		Pick<Bridge<typeof WINDOW_CALLS>, "onWindowTitle" | "onChordKeys"> {}

/** The Sidebar — `sidebar.html`. Its header states the whole of this. */
export interface SidebarBridge
	extends Bridge<typeof PAGE_CALLS>,
		Pick<Bridge<typeof LINK_CALLS>, "openLink" | "copyDevhubLink">,
		Bridge<typeof COMMAND_RUN_CALLS>,
		Pick<
			Bridge<typeof WINDOW_CALLS>,
			"onFocusSidebar" | "focusSurface" | "onChordKeys"
		>,
		ProjectionBridge,
		Bridge<typeof APPEARANCE_CALLS>,
		Bridge<typeof REPOSITORY_STATUS_CALLS>,
		Bridge<typeof USAGE_LIMIT_CALLS>,
		Bridge<typeof AGENT_PROFILE_CALLS>,
		Bridge<typeof MODAL_CALLS>,
		Bridge<typeof ROW_CALLS>,
		Bridge<typeof CONTEXT_MENU_CALLS>,
		Bridge<typeof ORCHESTRATOR_BOARD_CALLS>,
		Pick<Bridge<typeof ORCHESTRATOR_CALLS>, "restartOrchestrator"> {}

/** Every Agent, in one view — `agents.html`. */
export interface AgentsBridge
	extends Bridge<typeof PAGE_CALLS>,
		Bridge<typeof COMMAND_RUN_CALLS>,
		Bridge<typeof LINK_CALLS>,
		Pick<
			Bridge<typeof CLIPBOARD_CALLS>,
			"writeClipboard" | "writeClipboardImage" | "writeClipboardRich"
		>,
		Bridge<typeof SLIDE_CALLS>,
		Bridge<typeof LIGHTBOX_CALLS>,
		ProjectionBridge,
		Bridge<typeof APPEARANCE_CALLS>,
		Bridge<typeof REPOSITORY_STATUS_CALLS>,
		Bridge<typeof AGENT_ACTION_CALLS>,
		Bridge<typeof ORCHESTRATOR_BOARD_CALLS>,
		Bridge<typeof ORCHESTRATOR_CALLS>,
		Bridge<typeof DRAFT_CALLS>,
		Bridge<typeof SECRET_QUESTION_CALLS>,
		Pick<Bridge<typeof WINDOW_CALLS>, "onFocusStatusBar" | "onResumePicker">,
		Bridge<typeof MODAL_CALLS>,
		Bridge<typeof CONTEXT_MENU_CALLS>,
		Bridge<typeof ESCALATION_EMBED_CALLS> {
	/**
	 * The Surface runtime.
	 *
	 * There is one, and there used to be two. An Agent had its own namespace
	 * because it had its own provider, its own framing and its own idea of a
	 * screen; now an Agent is a PTY like a pane of a Workspace's layout, so
	 * `agent:<uuid>` is simply another surface key this API answers about,
	 * alongside `page:<workspace>:<pane>`. What the key names is the
	 * resolver's business, not the page's.
	 */
	readonly terminal: DevhubTerminalApi;
	/**
	 * The GUI Agents' conversations. On this page only: it is the page that
	 * draws them, and a second page able to attach would be a second reader
	 * main sends every event to. See `ipc/conversation.ts`.
	 */
	readonly conversation: ConversationApi;
	/**
	 * Dictation into a GUI Agent's composer: the microphone permission, and
	 * the bundled recogniser that turns a recording into words on this Mac.
	 * See `ipc/voice.ts`.
	 */
	readonly voice: VoiceApi;
}

/**
 * What a terminal surface needs from whatever page it is mounted on: the
 * transport, and the two things a PTY can ask of the Mac — a link opened, a
 * copy put on the clipboard. Both the Agents and every terminal pane draw
 * terminals, so this is the fragment the surface reads (`shell/terminal`),
 * and neither page's own bridge has to be reachable from the other's.
 */
export interface TerminalSurfaceBridge
	extends Pick<Bridge<typeof CLIPBOARD_CALLS>, "writeClipboard">,
		Bridge<typeof TERMINAL_SURFACE_CALLS> {
	readonly terminal: DevhubTerminalApi;
}

/**
 * One terminal region — of the window's document per Agent terminal (named
 * by its id) and per Workspace's terminal (`ws:<workspace id>`, its layout
 * of panes).
 *
 * The region is its terminal surfaces and nothing else: no header,
 * no buttons. It reads the projection for its name and the appearance
 * for its font, like the Agents page, and asks nothing of its own; closing is
 * main's (`Cmd+Q X`, the shell exiting, `--tell pane close`).
 */
export interface PaneBridge
	extends Bridge<typeof PAGE_CALLS>,
		ProjectionBridge,
		Bridge<typeof APPEARANCE_CALLS>,
		TerminalSurfaceBridge,
		Bridge<typeof PANE_CALLS> {}

/** Everything DevHub stops to ask — `picker.html`. */
export interface PickerBridge
	extends Bridge<typeof PAGE_CALLS>,
		ProjectionBridge,
		Bridge<typeof APPEARANCE_CALLS>,
		Bridge<typeof AGENT_PROFILE_CALLS>,
		Bridge<typeof AGENT_ACTION_CALLS>,
		Bridge<typeof WORKSPACE_OPENING_CALLS>,
		Bridge<typeof PICKER_CALLS> {}

/**
 * The window's one bridge — `index.html`, the window's one document
 * (`docs/window-and-pages.md`).
 *
 * Every region of the window is drawn in this document, so what each of
 * them may ask is one object: the members every region shares are flat
 * (the projection, the appearance, the modals, the links, the clipboard),
 * and the regions main keeps state for per Workspace are reached through
 * an instance (`side`, `editor`, `RegionInstanceWire`), which every request
 * of theirs carries in place of the page that asked.
 */
export interface ShellBridge
	extends ShellPageBridge,
		SidebarBridge,
		AgentsBridge,
		PaneBridge,
		PickerBridge,
		Bridge<typeof BROWSER_CALLS>,
		Bridge<typeof COMMAND_LINE_CALLS>,
		Bridge<typeof EDITORS_CALLS>,
		Bridge<typeof PAGE_DROP_CALLS>,
		Bridge<typeof GROUPING_CALLS>,
		Bridge<typeof PAGE_NOTICE_CALLS>,
		Bridge<typeof WINDOW_CALLS>,
		Bridge<typeof CLIPBOARD_CALLS> {
	/** The notices: the toasts on screen, and the gestures on them. */
	readonly notices: Bridge<typeof NOTICE_CALLS>;
	/** One page host's requests and pushes, bound to its instance. */
	pageHost(instance: number): PageHostBridge;
	/** One Editor's requests and pushes, bound to its instance. */
	editor(instance: number): EditorBridge;
	/**
	 * The path on this machine of a file dropped from the OS
	 * (`shell/pageDrops/router.ts`): Electron's `webUtils.getPathForFile`,
	 * which only a preload can call; `""` for a `File` not backed by one on
	 * disk.
	 */
	pathForFile(file: File): string;
}

/**
 * A page host's half of the window's bridge, bound to one instance of it
 * (`ShellBridge.pageHost`): its tab strip, its browser's chrome and what the
 * browser says, its group chat, and its extension tabs.
 */
export interface PageHostBridge
	extends Bridge<typeof PAGE_HOST_CALLS>,
		Bridge<typeof GROUP_CALLS>,
		Bridge<typeof PAGE_HOST_PAGE_CALLS>,
		Bridge<typeof PAGE_HOST_HOST_CALLS>,
		Pick<Bridge<typeof CLIPBOARD_CALLS>, "writeClipboard"> {
	/** An extension page's web frames. */
	readonly frames: WebFramesBridge;
}

/**
 * An Editor's half of the window's bridge, bound to one instance of it
 * (`ShellBridge.editor`, `docs/editor.md` "The page").
 */
export interface EditorBridge
	extends Bridge<typeof EDITOR_CALLS>,
		Bridge<typeof EDITOR_FILE_CALLS>,
		Bridge<typeof EDITOR_GIT_CALLS>,
		Bridge<typeof EDITOR_HOST_CALLS>,
		Bridge<typeof CONTEXT_MENU_CALLS>,
		Pick<Bridge<typeof CLIPBOARD_CALLS>, "readClipboard" | "writeClipboard">,
		Bridge<typeof COMMAND_RUN_CALLS>,
		Pick<Bridge<typeof COMMAND_LINE_CALLS>, "commandLineNow">,
		Pick<Bridge<typeof EDITORS_CALLS>, "onEditorSettings"> {
	/** An extension page's web frames. */
	readonly frames: WebFramesBridge;
}
