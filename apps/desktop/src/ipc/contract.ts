/**
 * What a preload puts on `window.devhub`: a page's bridge, and the window's,
 * whose one document has every region's (`ShellBridge`).
 *
 * A page never touches Electron's IPC (`docs/window-and-pages.md`), and a
 * member it does not own is not *refused* there: it is absent, which TypeScript
 * can say and a running page cannot work around.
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
import type { WEB_PICTURE_CALLS } from "./webPicture.js";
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
 * No page draws a start failure: a DevHub that could not make its first
 * snapshot did not start, and main says so and exits
 * (`main/diagnostics/mainErrors.ts`).
 */
export interface ProjectionBridge
	extends Bridge<typeof PROJECTION_CALLS>,
		Bridge<typeof INTENT_CALLS> {}

/**
 * What of the window is no region's: the title bar, the states in which there
 * is nothing to show, and the seam of a split.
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

export interface AgentsBridge
	extends Bridge<typeof PAGE_CALLS>,
		Bridge<typeof COMMAND_RUN_CALLS>,
		Bridge<typeof LINK_CALLS>,
		Pick<
			Bridge<typeof CLIPBOARD_CALLS>,
			"writeClipboard" | "writeClipboardImage" | "writeClipboardRich"
		>,
		Bridge<typeof SLIDE_CALLS>,
		Bridge<typeof WEB_PICTURE_CALLS>,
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
	 * An Agent's pane is another surface key this API answers about,
	 * `agent:<uuid>` alongside `page:<workspace>:<pane>`. What the key names is
	 * the resolver's business, not the page's.
	 */
	readonly terminal: DevhubTerminalApi;
	/** On this page only (`CONVERSATION_CALLS`). */
	readonly conversation: ConversationApi;
	readonly voice: VoiceApi;
}

/**
 * What a terminal surface (`shell/terminal`) needs from whatever page it is
 * mounted on: the transport, and the two things a PTY can ask of the Mac — a
 * link opened, a copy put on the clipboard. It reads this fragment by its own
 * name, never a page's `client.ts`: a page's graph that reaches another page's
 * is one spelling members its preload never exposed
 * (`preload/pageContracts.test.ts`).
 */
export interface TerminalSurfaceBridge
	extends Pick<Bridge<typeof CLIPBOARD_CALLS>, "writeClipboard">,
		Bridge<typeof TERMINAL_SURFACE_CALLS> {
	readonly terminal: DevhubTerminalApi;
}

/**
 * One terminal region: of an Agent's terminal (named by its id) or of a
 * Workspace's (`ws:<workspace id>`, its layout of panes).
 *
 * It is its terminal surfaces and nothing else: no header, no buttons. It asks
 * nothing of its own; closing is main's (`close_selection`, the shell exiting,
 * `--tell pane close`).
 */
export interface PaneBridge
	extends Bridge<typeof PAGE_CALLS>,
		ProjectionBridge,
		Bridge<typeof APPEARANCE_CALLS>,
		TerminalSurfaceBridge,
		Bridge<typeof PANE_CALLS> {}

export interface PickerBridge
	extends Bridge<typeof PAGE_CALLS>,
		ProjectionBridge,
		Bridge<typeof APPEARANCE_CALLS>,
		Bridge<typeof AGENT_PROFILE_CALLS>,
		Bridge<typeof AGENT_ACTION_CALLS>,
		Bridge<typeof WORKSPACE_OPENING_CALLS>,
		Bridge<typeof PICKER_CALLS> {}

/**
 * The window's one bridge, for its one document (`docs/window-and-pages.md`):
 * flat what every region shares, by instance what main keeps per Workspace
 * (`RegionInstanceWire`).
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
	readonly notices: Bridge<typeof NOTICE_CALLS>;
	pageHost(instance: number): PageHostBridge;
	editor(instance: number): EditorBridge;
	/**
	 * The path on this machine of a file dropped from the OS
	 * (`shell/pageDrops/router.ts`): Electron's `webUtils.getPathForFile`,
	 * which only a preload can call; `""` for a `File` not backed by one on
	 * disk.
	 */
	pathForFile(file: File): string;
}

/** One instance's half. */
export interface PageHostBridge
	extends Bridge<typeof PAGE_HOST_CALLS>,
		Bridge<typeof GROUP_CALLS>,
		Bridge<typeof PAGE_HOST_PAGE_CALLS>,
		Bridge<typeof PAGE_HOST_HOST_CALLS>,
		Pick<Bridge<typeof CLIPBOARD_CALLS>, "writeClipboard"> {
	readonly frames: WebFramesBridge;
}

/** One instance's half (`docs/editor.md` "The page"). */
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
	readonly frames: WebFramesBridge;
}
