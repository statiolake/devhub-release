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

import { EDITOR_GIT_CALLS } from "../ipc/editorGit.js";
import { contextBridge, ipcRenderer, webUtils } from "electron";
import {
	type EditorBridge,
	type ShellBridge,
	type PageHostBridge,
} from "../ipc/contract.js";
import { BROWSER_CALLS } from "../ipc/browser.js";
import { AGENT_ACTION_CALLS } from "../ipc/agentActions.js";
import {
	AGENT_PROFILE_CALLS,
	APPEARANCE_CALLS,
	INTENT_CALLS,
	PROJECTION_CALLS,
} from "../ipc/appShell.js";
import { CLIPBOARD_CALLS, type CopyMaking } from "../ipc/clipboard.js";
import { COMMAND_LINE_CALLS, COMMAND_RUN_CALLS } from "../ipc/commandLine.js";
import { EDITOR_CALLS, EDITORS_CALLS } from "../ipc/editor.js";
import { EDITOR_FILE_CALLS } from "../ipc/editorFiles.js";
import { ESCALATION_EMBED_CALLS } from "../ipc/escalationEmbeds.js";
import {
	EDITOR_HOST_CALLS,
	EXTENSION_HOST_PORT_CHANNEL,
	PAGE_HOST_HOST_CALLS,
} from "../ipc/extensionHostPages.js";
import { DRAFT_CALLS } from "../ipc/drafts.js";
import { GROUP_CALLS, GROUPING_CALLS } from "../ipc/group.js";
import { LIGHTBOX_CALLS } from "../ipc/lightbox.js";
import { LINK_CALLS } from "../ipc/links.js";
import { NOTICE_CALLS } from "../ipc/notices.js";
import { PAGE_HOST_CALLS, PAGE_HOST_PAGE_CALLS } from "../ipc/pageHost.js";
import { CONTEXT_MENU_CALLS } from "../ipc/contextMenu.js";
import { MODAL_CALLS } from "../ipc/modals.js";
import { ORCHESTRATOR_CALLS } from "../ipc/orchestrator.js";
import { ORCHESTRATOR_BOARD_CALLS } from "../ipc/orchestratorBoard.js";
import { PAGE_CALLS, WINDOW_KEY_CALLS } from "../ipc/page.js";
import { PAGE_DROP_CALLS } from "../ipc/pageDrops.js";
import { SECRET_QUESTION_CALLS } from "../ipc/secretQuestions.js";
import { PAGE_NOTICE_CALLS } from "../ipc/pageNotices.js";
import { ROW_CALLS } from "../ipc/rows.js";
import { PICKER_CALLS } from "../ipc/picker.js";
import { REPOSITORY_STATUS_CALLS } from "../ipc/repositoryStatus.js";
import { PANE_CALLS } from "../ipc/panes.js";
import { SLIDE_CALLS } from "../ipc/slides.js";
import { WEB_PICTURE_CALLS } from "../ipc/webPicture.js";
import { VOICE_CALLS } from "../ipc/voice.js";
import { TERMINAL_SURFACE_CALLS } from "../ipc/terminalSurface.js";
import { USAGE_LIMIT_CALLS } from "../ipc/usageLimits.js";
import { WEB_FRAME_CALLS } from "../ipc/webFrames.js";
import { DOCUMENT_BATCH_CHANNEL, WINDOW_CALLS } from "../ipc/window.js";
import { WORKSPACE_OPENING_CALLS } from "../ipc/workspaceOpening.js";
import {
	EXTENSION_HOST_PORT_MESSAGE,
	type ExtensionHostEndWire,
} from "../ipc/extensionHost.js";
import { familyBridge } from "./bridge.js";
import { conversationApi } from "./conversation.js";
import { terminalApi } from "./terminal.js";

/** The command line, and what the Editors draw with: the document's, and each Editor's. */
const commandRun = familyBridge(COMMAND_RUN_CALLS);
const commandLine = familyBridge(COMMAND_LINE_CALLS);
const editors = familyBridge(EDITORS_CALLS);

/** A context menu of the document's, or of an Editor's. */
const contextMenu = familyBridge(CONTEXT_MENU_CALLS);

const frames = familyBridge(WEB_FRAME_CALLS);

/** What is still being made does not cross to main: `write` is asked once it is there. */
function onceMade<T>(
	write: (content: CopyMaking<T>) => Promise<void>,
): (content: CopyMaking<T>) => Promise<void> {
	return async (content) => write(await content);
}

/** This Mac's clipboard: the document's, and each of its regions'. */
const clipboardCalls = familyBridge(CLIPBOARD_CALLS);
const clipboard: typeof clipboardCalls = {
	...clipboardCalls,
	writeClipboardImage: onceMade(clipboardCalls.writeClipboardImage),
	writeClipboardRich: onceMade(clipboardCalls.writeClipboardRich),
};
const links = familyBridge(LINK_CALLS);

function pageHostBridge(instance: number): PageHostBridge {
	return {
		...familyBridge(PAGE_HOST_CALLS, instance),
		...familyBridge(GROUP_CALLS, instance),
		...familyBridge(PAGE_HOST_PAGE_CALLS, instance),
		...familyBridge(PAGE_HOST_HOST_CALLS, instance),
		writeClipboard: clipboard.writeClipboard,
		frames,
	};
}

function editorBridge(instance: number): EditorBridge {
	return {
		...familyBridge(EDITOR_CALLS, instance),
		...familyBridge(EDITOR_FILE_CALLS, instance),
		...familyBridge(EDITOR_GIT_CALLS, instance),
		...familyBridge(EDITOR_HOST_CALLS, instance),
		...commandRun,
		commandLineNow: commandLine.commandLineNow,
		onEditorSettings: editors.onEditorSettings,
		...contextMenu,
		readClipboard: clipboard.readClipboard,
		writeClipboard: clipboard.writeClipboard,
		frames,
	};
}

const api: ShellBridge = {
	...familyBridge(PAGE_CALLS),
	...familyBridge(WINDOW_KEY_CALLS),
	...familyBridge(PAGE_NOTICE_CALLS),
	...familyBridge(PROJECTION_CALLS),
	...familyBridge(INTENT_CALLS),
	...familyBridge(APPEARANCE_CALLS),
	...familyBridge(REPOSITORY_STATUS_CALLS),
	...familyBridge(ORCHESTRATOR_BOARD_CALLS),
	...familyBridge(USAGE_LIMIT_CALLS),
	...familyBridge(AGENT_PROFILE_CALLS),
	...familyBridge(AGENT_ACTION_CALLS),
	...familyBridge(WORKSPACE_OPENING_CALLS),

	// The window.
	...familyBridge(WINDOW_CALLS),
	...familyBridge(TERMINAL_SURFACE_CALLS),

	// The shared requests.
	...familyBridge(MODAL_CALLS),
	...familyBridge(ROW_CALLS),
	...contextMenu,
	...links,
	copyText: onceMade(links.copyText),
	...clipboard,
	pathForFile: (file) => webUtils.getPathForFile(file),
	...familyBridge(PAGE_DROP_CALLS),
	...familyBridge(GROUPING_CALLS),

	// The Agents and the conversations.
	...familyBridge(LIGHTBOX_CALLS),
	...familyBridge(ESCALATION_EMBED_CALLS),
	...familyBridge(SLIDE_CALLS),
	...familyBridge(WEB_PICTURE_CALLS),
	...familyBridge(ORCHESTRATOR_CALLS),
	...familyBridge(DRAFT_CALLS),
	...familyBridge(SECRET_QUESTION_CALLS),
	terminal: terminalApi,
	conversation: conversationApi,
	voice: familyBridge(VOICE_CALLS),

	...commandRun,
	...commandLine,
	...editors,

	// The questions.
	...familyBridge(PICKER_CALLS),

	notices: familyBridge(NOTICE_CALLS),

	// The browsers.
	...familyBridge(BROWSER_CALLS),

	// The regions main keeps state for, by instance.
	pageHost: pageHostBridge,
	editor: editorBridge,
	...familyBridge(PANE_CALLS),
};

// What main said in one turn (`main/shell/documentOutbox.ts`): each part to
// its channel's listeners, in order, in this one task — so the document
// applies one action's consequences together.
ipcRenderer.on(
	DOCUMENT_BATCH_CHANNEL,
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
	EXTENSION_HOST_PORT_CHANNEL,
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
