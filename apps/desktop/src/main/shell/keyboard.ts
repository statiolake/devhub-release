/**
 * Main's key layer: where the one key-binding table (`model/keybindings.ts`,
 * `docs/keybindings.md`) meets Electron, in front of every web contents.
 *
 * Every `WebContents` DevHub owns — the window's document, each browser tab's
 * page, the Settings window — gets the same handler. Each key is read in Vim
 * notation (`model/vimKeys.ts` `readKey`, by the character printed on the
 * key) and looked up in `global`'s bindings and the focused region's
 * (`MainKeymap`, `keyRouter.ts`): a binding runs its command and the key never
 * reaches the surface; a prefix of one is held; anything else is the focused
 * thing's own and travels on untouched (the Editor's engine looks up its own
 * modes' bindings there). There is one router for the whole process and
 * therefore **one queue**: starting a sequence over a terminal and completing
 * it over an editor is one sequence, and no surface holds half of one that a
 * switch away from it could strand.
 *
 * Moving the keyboard does **not** disarm it, and that is a decision rather
 * than an omission. It used to: every `focus` on every web contents cleared
 * the armed prefix. That was written for a window with two pages in it, where
 * the keyboard moving between contents was rare. A focus move between the
 * window's regions — the Sidebar, the Agents, the Editor, a browser tab's
 * page, the picker — is what using the app looks like, so the old rule would
 * have cancelled chords for going on with the work. The prefix belongs to the
 * application for one second; see `KeyRouter.disarm`.
 *
 * `before-input-event` is the only place this can work. A chord typed in the
 * Editor, a terminal or a browser tab's page has to be caught before that
 * surface sees it, and only
 * the main process sits in front of every surface at once. A completed chord
 * is `preventDefault`ed rather than merely acted on, so its keys never reach
 * the surface underneath.
 *
 * It is **not** in front of an input method. On macOS Chromium lets the input
 * method see a key first, and a key the input method takes is never raised as
 * `before-input-event` at all — with Japanese input on, the second stroke of a
 * chord would simply become preedit text. The prefix is Command-modified,
 * which an input method leaves alone, so it always arrives; and while it is
 * armed the input source is an ASCII-capable one (`chordInputSource.ts`), so
 * the second stroke arrives too, as the character it is.
 *
 * Sitting in front of every surface is also what lets this module answer the
 * Mac's editing keys for the one surface that cannot answer them itself:
 * they are a text field's own keys, not the table's (the table's boundary). See
 * `editingCommands.ts`: Cmd+A in a Settings text box is decided here, per web
 * contents, because a menu accelerator would decide it for the whole
 * application and take Select All away from the editor.
 *
 * There is no on-screen hint that the prefix is armed. The window has no
 * status bar to put one in. Somewhere to show it is a real gap; inventing a
 * floating badge for it is not this module's call.
 */

import {
	isPaneCommandName,
	type PaneCommandName,
} from "../../model/paneCommands.js";
import { electron } from "../electron.js";
import { type TerminalAccess } from "../../model/terminalModes.js";
import { type BrowserMode } from "../../model/browserModes.js";
import { type BrowserFileSending } from "../../model/browserFiles.js";
import { isModifierEvent, readKey } from "../../model/vimKeys.js";
import {
	extensionCommandOf,
	MainKeymap,
	type Binding,
	type ExtensionCommand,
} from "../../model/keybindings.js";
import { hostPlatform } from "../../model/keyNotation.js";
import { ChordInputSource, type InputSourcePort } from "./chordInputSource.js";
import { editingCommandFor, type EditingRole } from "./editingCommands.js";
import { keyPlaceOf, type KeySurface } from "./keySurface.js";
import type { NavigationDirection } from "../../model/navigationHistory.js";
import {
	isBoundCommandId,
	isPageCommandId,
	pageCommandRepository,
} from "../../model/commands.js";
import type { TogglePlace } from "../../model/intents.js";
import type { BrowserOpener } from "../../model/fileOpeners.js";
import {
	type BrowserCommandId,
	isBrowserCommand,
} from "../../model/browserCommands.js";
import {
	resolveChord,
	type ChordEffect,
	type WorkspacePage,
} from "./chords.js";
import { KeyRouter, type RoutedKey } from "./keyRouter.js";
import type { KeyStroke } from "./chords.js";
import type { TerminalZoomDirection } from "../../model/terminalZoom.js";
import type { AppSnapshotWire, NavigationContext } from "../../ipc/appShell.js";

/**
 * What a chord needs from the rest of the app.
 *
 * Deliberately the same handful of commands the rest of DevHub can already be
 * asked for by pointing at something: a chord is another way to raise a command
 * DevHub has, never a second implementation of one.
 */
export interface ChordHost {
	/** The model as the page sees it, or nothing before the first projection. */
	snapshot(): AppSnapshotWire | undefined;
	/**
	 * Go there, and take the keyboard along.
	 *
	 * Both moves below are a person going somewhere from the keyboard, so both
	 * end with the keyboard in what they selected — out of the Sidebar too, if
	 * that is where the chord was typed, because a chord is not the Sidebar's
	 * own Return.
	 */
	selectContext(context: NavigationContext, reason?: "explicit"): void;
	/**
	 * Somebody did something on this surface — a key the chords and the
	 * history keys did not want (a modifier alone aside), a click, a scroll.
	 * Main decides whether that surface is a place (`isDestinationSurface`),
	 * and if so the place on screen enters Back and Forward's history.
	 */
	interacted(surface: KeySurface): void;
	/**
	 * Where input to `contents` lands: the region of the window's document
	 * that holds its focus, or the page `contents` is (`keySurface.ts`).
	 */
	surfaceOf(contents: Electron.WebContents): KeySurface;
	/**
	 * Whether this key to `contents` was taken to wait for the keyboard's
	 * placement to land (`heldKeys.ts`): it is typed again then.
	 */
	held(contents: Electron.WebContents, input: Electron.Input): boolean;
	/**
	 * `pane …` / `term …` from a binding, its args the words after the
	 * name: run for the person; a failure is said.
	 */
	runPaneCommand(name: PaneCommandName, args: readonly string[]): void;
	/** Ask the tab on screen's new name, then `pane tab rename` it. */
	renameTab(): void;
	/**
	 * Show the Workspace's page — its tree, its browser's tab in front, its
	 * Editor — with the keyboard in it (`AppController.showWorkspacePage`).
	 */
	showWorkspacePage(workspaceId: string, page: WorkspacePage): void;
	/**
	 * `show_page:<owner/repo>`: that extension's page, a pane of the
	 * Workspace's tree right of the focused one.
	 */
	showPage(workspaceId: string, repository: string): void;
	/** Take over a Workspace's browser from its Agent, or hand it back (`Cmd+Q Cmd+T`). */
	browserTakeOver(workspaceId: string): void;
	/** Agents' access to the browser, on or off. */
	toggleBrowserAgents(workspaceId: string): void;
	/** What the Workspace's Agents may do with its browser, as chosen. */
	setBrowserMode(workspaceId: string, mode: BrowserMode): void;
	/** How Agents' files go to the Workspace's browser pages, as chosen. */
	setBrowserFileSending(workspaceId: string, sending: BrowserFileSending): void;
	/** Whether Agents' files go to pages as the person approves each time, or as the Agent says. */
	toggleBrowserFileSending(workspaceId: string): void;
	/** Agents' access to the Workspace's terminals, Off or on again. */
	toggleTerminalAgents(workspaceId: string): void;
	/** Agents' access to the Workspace's terminals, as chosen. */
	setTerminalAccess(workspaceId: string, access: TerminalAccess): void;
	/**
	 * A browser pane's act on the page in front of the Workspace's browser
	 * (`BrowserCommandId`). Answers whether it took the key: `Esc` with
	 * nothing under way declines, and the key travels on to the page.
	 */
	browserCommand(workspaceId: string, command: BrowserCommandId): boolean;
	/** The Workspace's Editor, its Markdown preview opened or closed. */
	toggleMarkdownPreview(workspaceId: string): void;
	/** The Workspace's Editor's current file, an HTML one, in a browser (`model/fileOpeners.ts`). */
	openEditorFileInBrowser(workspaceId: string, where: BrowserOpener): void;
	/** Put the keyboard on the Sidebar's selected row — the way into the tree. */
	focusSidebar(): void;
	/** Show the Sidebar as its icon rail, or give it its width back. */
	toggleSidebar(): void;
	/**
	 * Jump out to Scratch or the Orchestrator, or back to where the jump out
	 * started — a move like `selectContext`, to a place only the model knows.
	 */
	togglePlace(place: TogglePlace): void;
	openWorkspacePicker(): void;
	/** Every workspace and Agent, as a list to choose from. */
	openTabPicker(): void;
	/** Ask which Agent to start in this workspace — the sidebar's `+`. */
	openAgentPicker(workspaceId: string): void;
	/** Take an Issue and start work on it — the sidebar's Issue button. */
	openIssuePicker(): void;
	/** Ask which of this Agent's configured actions to send it. */
	openAgentActions(agentId: string): void;
	/** Ask what this Agent should be called — the row's Rename. */
	renameAgent(agentId: string): void;
	/** Owe this Agent a look again — the row menu's Mark as Unread. */
	markAgentUnread(agentId: string): void;
	/** `DevHub: Attach Container…`: choose one on the machine, attach it. */
	attachContainer(workspaceId: string): void;
	/** `DevHub: Detach Container`. */
	detachContainer(workspaceId: string): void;
	/** `DevHub: Reopen in Container`: the folder's dev container. */
	reopenInContainer(workspaceId: string): void;
	/** `DevHub: Open Container Terminal`. */
	openContainerTerminal(workspaceId: string): void;
	/** The Workspace's focused terminal enters its scrollback mode. */
	terminalScrollMode(workspaceId: string): void;
	/** Manage with Orchestrator (`set_workspace_managed`). */
	manageWorkspace(workspaceId: string): void;
	/**
	 * The same for the selected Agent (`set_agent_managed`): the person
	 * handing it to the orchestrator, which is told.
	 */
	manageAgent(agentId: string): void;
	/** Put away whichever failure the window in front is showing. */
	dismissAlert(): void;
	/** Put up the notification history, every one marked seen. */
	openNotificationHistory(): void;
	/** Every notification gone from the history, as its すべて消す does. */
	clearNotificationHistory(): void;
	/**
	 * Zoom every Agent pane's text one step, or forget the zoom.
	 *
	 * Answers whether it acted. It declines while a question is up — that is
	 * main's fact to know, not one to read off a URL — and a key it declined is
	 * left alone rather than swallowed, so it reaches the surface underneath
	 * exactly as an unbound key does.
	 */
	terminalZoom(direction: TerminalZoomDirection): boolean;
	/**
	 * Run an extension's command, or the person's own (`ext:o/r:id`,
	 * `user:id`), for the Workspace in view, through the broker; a failure
	 * (no such extension or command, one that throws) is said, never
	 * swallowed.
	 */
	runExtensionCommand(command: ExtensionCommand, args: readonly string[]): void;
	/** Something a key could not do, said where the person sees it. */
	reportKeyFailure(text: string): void;
	/** A key's command that settled later and failed: said where the person sees it. */
	reportFailure(error: unknown): void;
	/**
	 * Back or Forward through the places the window has shown — `Cmd+Q ,`
	 * and `Cmd+Q .` (`navigate_back` / `navigate_forward`).
	 *
	 * Answers whether it took the key, on the zoom's terms: it declines while
	 * a question is up, and a declined key travels on untouched.
	 */
	navigateHistory(direction: NavigationDirection): boolean;
	/**
	 * Put a `devhub:` link on the clipboard, canonical or as Markdown, and
	 * say so — the row menu's Copy Link, by key.
	 */
	copyLink(link: string, markdown: boolean): void;
	/** Stop this Agent, asking first exactly as the row's own close does. */
	closeAgent(agentId: string): void;
	/** Restart this Agent's session, asking first exactly as the row menu's Restart Session does. */
	restartAgent(agentId: string): void;
	/** Close it — and delete the worktree, if that is what it is. */
	closeWorkspace(workspaceId: string): void;
	/** Open the newest of what was closed again (`model/recentlyClosed.ts`). */
	reopenClosed(): void;
	/** What was closed lately, as a list to choose from. */
	openRecentlyClosed(): void;
	/**
	 * Put the rows in this order — the Sidebar's own drag, under a key.
	 *
	 * `workspaceId` absent is the top-level rows; present is that workspace's
	 * Agents. Where a row may go was decided before this was raised, by the one
	 * rule the pointer obeys too.
	 */
	reorderEntries(order: readonly string[], workspaceId?: string): void;
	/** Look at every workspace's branch, pull request and Issue again, now. */
	refreshRepositories(): void;
	/** The list of chords, drawn from the registry they are run from. */
	openChordHelp(): void;
	openSettings(): void;
	/** Main's log file, `DevHub: Open Log`. */
	openLog(): void;
	/** Theme: Preview…: wear themes for the session only. */
	previewColorTheme(): void;
	/** The Task Manager window, or away with it when it is in front. */
	openTaskManager(): void;
	/** The Token Manager window, or away with it when it is in front. */
	openTokenManager(): void;
	/** Put the `devhub` launcher on the PATH, and say where it went. */
	installCli(): void;
	/** The person's Chrome or Edge cookies into DevHub's browser, for the sites they pick. */
	importBrowserCookies(): void;
	/** Start the pty host afresh; every terminal attaches again. */
	restartTerminals(): void;
	/** The Agent's session in its other presentation (the row menu's Continue in …). */
	continueAgent(agentId: string): void;
	/** Direct talk with the Agent on or off, whichever it is not. */
	toggleDirectTalk(agentId: string): void;
	/** Look for a Workspace that is not available again. */
	retryWorkspace(workspaceId: string): void;
	/** Ask where a Workspace that is not available is now, and look there. */
	locateWorkspace(workspaceId: string): void;
	/** The title bar's Keep awake, on or off. */
	keepAwake(on: boolean): void;
	/** The Web Inspector on whatever the keyboard is in. */
	openDeveloperTools(): void;
	/** DevHub's help, in the system's browser. */
	openHelp(): void;
	/** Quit DevHub. */
	quit(): void;
	/** The Orchestrator's recheck of every escalation and its plan. */
	recheckOrchestrator(): void;
	/**
	 * The Orchestrator started, as the board's button starts it: settles
	 * once it has, rejected with why it did not (a line, a button waits for
	 * it; a key's failure is said by `reportFailure`).
	 */
	startOrchestrator(): Promise<void>;
	/** タスクを削除… / タスクとワークツリーを削除… (`taskDeletion.ts`): asked first. */
	deleteTask(taskId: number, worktree: boolean): void;
	/** The Orchestrator screen, its request composer open. */
	openOrchestratorRequest(): void;
	/** 「リーダーの記憶…」: the Orchestrator screen, its memory editor open. */
	openOrchestratorMemory(): void;
	/** The Orchestrator's mode: the person's choice. */
	setOrchestratorMode(mode: "full" | "saving" | "off"): void;
	/** Put the keys on the window's status bar. */
	focusStatusBar(): void;
	/** Open the last picker closed, as it was. */
	resumePicker(): void;
	/** Ask which mode, in the picker, and set it. */
	pickOrchestratorMode(): void;
	/** メインリーダーを再起動 / クリーン再起動 (`orchestrator/restart.ts`). */
	restartOrchestrator(clean: boolean): void;
	/** Every command, by name — `Cmd+Q :`. */
	openCommandLine(): void;
}

/**
 * The input source that follows the arming, once the keyboard is installed.
 *
 * Nothing routes a key before `installKeyboard` attaches the handler, so the
 * only arming it can miss is a test's driving `handleInput` directly.
 */
let inputSource: ChordInputSource | undefined;
let armingObserver: ((armed: boolean) => void) | undefined;
const router = new KeyRouter(new MainKeymap([], hostPlatform()), {
	armed: () => {
		inputSource?.armed();
		armingObserver?.(true);
	},
	disarmed: () => {
		armingObserver?.(false);
	},
});

/** Told whenever the prefix is armed or disarmed; the Sidebar numbers its rows by it. */
export function setArmingObserver(
	observer: ((armed: boolean) => void) | undefined,
): void {
	armingObserver = observer;
}
let installed = false;

/** Option is never Meta at main's layer, as in the Editor (`editor/page/mount.tsx`). */
const NO_LAYOUT = { base: () => undefined };

/**
 * One Electron input event as main's layer reads it: the key in Vim
 * notation, read by the Editor's own reader (`model/vimKeys.ts`), so a
 * binding means the same key at both layers. A key of a composition, a
 * dead key and a lone modifier are no key.
 */
export function routedKeyOf(
	input: Electron.Input,
	surface: KeySurface,
): RoutedKey {
	const read = readKey(
		{
			key: input.key,
			code: input.code,
			ctrlKey: input.control,
			altKey: input.alt,
			metaKey: input.meta,
			shiftKey: input.shift,
			isComposing: input.isComposing,
		},
		false,
		NO_LAYOUT,
	);
	return {
		key: read.kind === "key" ? read.key : undefined,
		modifier: isModifierEvent(input),
		isAutoRepeat: input.isAutoRepeat,
		region: keyPlaceOf(surface),
	};
}

/** The event as the editing keys and the history's interaction rule read it. */
function strokeOf(input: Electron.Input): KeyStroke {
	return {
		key: input.key.length === 1 ? input.key : input.key.toLowerCase(),
		code: input.code,
		command: input.meta,
		shift: input.shift,
		option: input.alt,
		control: input.control,
		isAutoRepeat: input.isAutoRepeat,
	};
}

/** Whether the event is a modifier and nothing else. */
function isModifierCode(code: string): boolean {
	return /^(Shift|Control|Alt|Meta|OS)(Left|Right)?$|^CapsLock$|^Fn$/u.test(
		code,
	);
}

/** What running a command came to: it acted, had nothing to act on, or its owner declined the key. */
export type CommandOutcome = "done" | "nothing" | "declined";

/**
 * What running a command came to, and, for one whose act settles later
 * (`startOrchestrator`), that act: resolved once done, rejected with why
 * it failed.
 */
export interface CommandRan {
	readonly outcome: CommandOutcome;
	readonly settled?: Promise<void>;
}

function perform(
	host: ChordHost,
	effect: ChordEffect,
	reason?: "explicit",
): CommandRan {
	if (effect.kind === "terminal-zoom")
		// Main declines a zoom while a question is up: the key travels on.
		return {
			outcome: host.terminalZoom(effect.direction) ? "done" : "declined",
		};
	if (effect.kind === "browser")
		return {
			outcome: host.browserCommand(effect.workspaceId, effect.command)
				? "done"
				: "declined",
		};
	const settled = performEffect(host, effect, reason);
	return settled === undefined
		? { outcome: "done" }
		: { outcome: "done", settled };
}

/** Do `effect`; what settles later is returned (`CommandRan.settled`). */
function performEffect(
	host: ChordHost,
	effect: Exclude<ChordEffect, { kind: "terminal-zoom" | "browser" }>,
	reason?: "explicit",
): Promise<void> | undefined {
	switch (effect.kind) {
		case "select-context": {
			const why = effect.reason ?? reason;
			if (why === undefined) host.selectContext(effect.context);
			else host.selectContext(effect.context, why);
			return;
		}
		case "show-workspace-page":
			host.showWorkspacePage(effect.workspaceId, effect.page);
			return;
		case "browser-take-over":
			host.browserTakeOver(effect.workspaceId);
			return;
		case "toggle-browser-agents":
			host.toggleBrowserAgents(effect.workspaceId);
			return;
		case "set-browser-mode":
			host.setBrowserMode(effect.workspaceId, effect.mode);
			return;
		case "set-browser-file-sending":
			host.setBrowserFileSending(effect.workspaceId, effect.sending);
			return;
		case "toggle-browser-file-sending":
			host.toggleBrowserFileSending(effect.workspaceId);
			return;
		case "toggle-terminal-agents":
			host.toggleTerminalAgents(effect.workspaceId);
			return;
		case "set-terminal-access":
			host.setTerminalAccess(effect.workspaceId, effect.access);
			return;
		case "toggle-markdown-preview":
			host.toggleMarkdownPreview(effect.workspaceId);
			return;
		case "open-editor-file-in-browser":
			host.openEditorFileInBrowser(effect.workspaceId, effect.where);
			return;
		case "focus-sidebar":
			host.focusSidebar();
			return;
		case "toggle-sidebar":
			host.toggleSidebar();
			return;
		case "toggle-place":
			host.togglePlace(effect.place);
			return;
		case "open-workspace-picker":
			host.openWorkspacePicker();
			return;
		case "open-tab-picker":
			host.openTabPicker();
			return;
		case "open-agent-picker":
			host.openAgentPicker(effect.workspaceId);
			return;
		case "open-issue-picker":
			host.openIssuePicker();
			return;
		case "open-agent-actions":
			host.openAgentActions(effect.agentId);
			return;
		case "rename-agent":
			host.renameAgent(effect.agentId);
			return;
		case "pane-words":
			host.runPaneCommand("pane", effect.words);
			return;
		case "rename-tab":
			host.renameTab();
			return;
		case "mark-agent-unread":
			host.markAgentUnread(effect.agentId);
			return;
		case "dismiss-alert":
			host.dismissAlert();
			return;
		case "open-notification-history":
			host.openNotificationHistory();
			return;
		case "clear-notification-history":
			host.clearNotificationHistory();
			return;
		case "close-agent":
			host.closeAgent(effect.agentId);
			return;
		case "restart-agent":
			host.restartAgent(effect.agentId);
			return;
		case "close-workspace":
			host.closeWorkspace(effect.workspaceId);
			return;
		case "attach-container":
			host.attachContainer(effect.workspaceId);
			return;
		case "detach-container":
			host.detachContainer(effect.workspaceId);
			return;
		case "reopen-in-container":
			host.reopenInContainer(effect.workspaceId);
			return;
		case "terminal-scroll-mode":
			host.terminalScrollMode(effect.workspaceId);
			return;
		case "open-container-terminal":
			host.openContainerTerminal(effect.workspaceId);
			return;
		case "manage-workspace":
			host.manageWorkspace(effect.workspaceId);
			return;
		case "manage-agent":
			host.manageAgent(effect.agentId);
			return;
		case "reopen-closed":
			host.reopenClosed();
			return;
		case "open-recently-closed":
			host.openRecentlyClosed();
			return;
		case "reorder-entries":
			host.reorderEntries(effect.order, effect.workspaceId);
			return;
		case "refresh-repositories":
			host.refreshRepositories();
			return;
		case "open-chord-help":
			host.openChordHelp();
			return;
		case "open-settings":
			host.openSettings();
			return;
		case "open-log":
			host.openLog();
			return;
		case "preview-color-theme":
			host.previewColorTheme();
			return;
		case "open-task-manager":
			host.openTaskManager();
			return;
		case "open-token-manager":
			host.openTokenManager();
			return;
		case "install-cli":
			host.installCli();
			return;
		case "import-browser-cookies":
			host.importBrowserCookies();
			return;
		case "restart-terminals":
			host.restartTerminals();
			return;
		case "continue-agent":
			host.continueAgent(effect.agentId);
			return;
		case "toggle-direct-talk":
			host.toggleDirectTalk(effect.agentId);
			return;
		case "retry-workspace":
			host.retryWorkspace(effect.workspaceId);
			return;
		case "locate-workspace":
			host.locateWorkspace(effect.workspaceId);
			return;
		case "keep-awake":
			host.keepAwake(effect.on);
			return;
		case "open-developer-tools":
			host.openDeveloperTools();
			return;
		case "open-help":
			host.openHelp();
			return;
		case "quit":
			host.quit();
			return;
		case "orchestrator-recheck":
			host.recheckOrchestrator();
			return;
		case "orchestrator-start":
			return host.startOrchestrator();
		case "delete-task":
			host.deleteTask(effect.taskId, effect.worktree);
			return;
		case "orchestrator-request":
			host.openOrchestratorRequest();
			return;
		case "orchestrator-memory":
			host.openOrchestratorMemory();
			return;
		case "orchestrator-mode":
			host.setOrchestratorMode(effect.mode);
			return;
		case "focus-status-bar":
			host.focusStatusBar();
			return;
		case "resume-picker":
			host.resumePicker();
			return;
		case "orchestrator-mode-pick":
			host.pickOrchestratorMode();
			return;
		case "orchestrator-restart":
			host.restartOrchestrator(effect.clean);
			return;
		case "open-command-line":
			host.openCommandLine();
			return;
		case "navigate-history":
			host.navigateHistory(effect.direction);
			return;
		case "copy-link":
			host.copyLink(effect.link, effect.markdown);
			return;
	}
}

/**
 * Run one command of the registry, the way its key would.
 *
 * The one path a command takes whether it was reached by a key (main's or
 * the Editor's), named on the command line or asked for by an
 * extension, so they cannot disagree about what it does. Answers whether
 * it did anything: a command with nothing to act on is a no-op.
 * `reason: "explicit"` is the command line's: a command chosen by name is going
 * somewhere on purpose, so a selection it makes is a place in Back and
 * Forward at once, where the same command from its key may be stepping
 * past places (`Cmd+Q N`).
 */
export function runCommand(
	host: ChordHost,
	commandId: string,
	args: readonly string[] = [],
	reason?: "explicit",
): boolean {
	return said(host, commandRan(host, commandId, args, reason)) === "done";
}

/**
 * `runCommand` for a caller that waits for the act (the command line, a
 * button): what it came to, with the act to wait for, whose failure is
 * the caller's to say.
 */
export function runCommandSettled(
	host: ChordHost,
	commandId: string,
	args: readonly string[] = [],
	reason?: "explicit",
): CommandRan {
	return commandRan(host, commandId, args, reason);
}

/** A failure of what settles later, said: nobody waits for a key's. */
function said(host: ChordHost, ran: CommandRan): CommandOutcome {
	ran.settled?.catch((error: unknown) => {
		host.reportFailure(error);
	});
	return ran.outcome;
}

function commandRan(
	host: ChordHost,
	commandId: string,
	args: readonly string[],
	reason?: "explicit",
): CommandRan {
	const extension = extensionCommandOf(commandId);
	if (extension !== undefined) {
		host.runExtensionCommand(extension, args);
		return { outcome: "done" };
	}
	if (isPaneCommandName(commandId)) {
		// `pane` / `term`: the words are the command's (`model/paneCommands.ts`).
		host.runPaneCommand(commandId, args);
		return { outcome: "done" };
	}
	if (!isBoundCommandId(commandId)) {
		// The Editor's commands are bound in its modes and run there; any
		// other name is none DevHub has. Said, never dropped.
		host.reportKeyFailure(`${commandId} は DevHub のコマンドではありません`);
		return { outcome: "nothing" };
	}
	// Before the first projection there is no model to resolve against, and a
	// command that arrives then has nothing to act on.
	const snapshot = host.snapshot();
	if (!snapshot) return { outcome: "nothing" };
	if (isPageCommandId(commandId)) {
		// The Workspace in view's, where the Editor's chord would go.
		const effect = resolveChord("show_editor", snapshot);
		if (effect?.kind !== "show-workspace-page") return { outcome: "nothing" };
		host.showPage(effect.workspaceId, pageCommandRepository(commandId));
		return { outcome: "done" };
	}
	const effect = resolveChord(commandId, snapshot);
	// A browser command's keys are the page's too (Esc, Alt+arrows): when the
	// browser has nothing to do with one, it travels on to the page.
	if (!effect)
		return { outcome: isBrowserCommand(commandId) ? "declined" : "nothing" };
	return perform(host, effect, reason);
}

/** Run what a binding names, with its arguments. */
export function runBinding(host: ChordHost, binding: Binding): CommandOutcome {
	return said(host, commandRan(host, binding.command, binding.args));
}

/**
 * Decide one key event and, when the table's first layer wants it, take it.
 *
 * Exported so the whole decision can be tested against the exact `Input`
 * objects Electron delivers without an Electron window to attach to. `take`
 * is what `preventDefault` would do; `editing` runs one of the Mac's
 * editing keys on the web contents.
 */
export function handleInput(
	host: ChordHost,
	input: Electron.Input,
	surface: KeySurface,
	take: () => void,
	editing: (role: EditingRole) => void,
): void {
	if (input.type !== "keyDown") return;
	const decision = router.route(routedKeyOf(input, surface));
	// `forward` and `pass` both mean the same thing to Electron: leave the
	// event alone and let the surface have it. They are separate decisions
	// because they mean different things to a reader.
	if (decision.kind === "forward") return;
	if (decision.kind === "pass") {
		const stroke = strokeOf(input);
		// No binding wants this key: it is the focused thing's own. Typed
		// here, it is somebody being here (Back and Forward's history) —
		// not a lone modifier.
		if (!isModifierCode(stroke.code)) host.interacted(surface);
		// The Mac's editing keys, on a surface that has no menu to answer
		// them: DevHub's own chrome (`editingCommands.ts`). They are the text
		// field's own keys, not the table's.
		const command = editingCommandFor(surface, stroke);
		if (!command) return;
		take();
		editing(command.role);
		return;
	}
	// A one-key binding whose owner declines it (a zoom while a question is
	// up) leaves the key to the surface, as if it were bound to nothing.
	if (decision.kind === "run" && decision.binding.keys.length === 1) {
		if (runBinding(host, decision.binding) !== "declined") take();
		return;
	}
	// Everything else is the table's: armed, cancelled, consumed or run.
	// Taken *before* the command is resolved, so a binding whose command has
	// nothing to act on is still swallowed — a half-eaten sequence reaching
	// a surface would be worse than one that did nothing.
	take();
	if (decision.kind !== "run") return;
	// A command with nothing to act on — no agents, no seventh workspace —
	// is a no-op by design, not a failure.
	runBinding(host, decision.binding);
}

/**
 * A pointer input that is somebody doing something where it landed: a press
 * of the ordinary buttons (a drag starts with one) or a scroll that moves.
 * Not a move, not the side buttons, which are Back and Forward
 * (`historyButtons.ts`), and not a wheel event that moves nothing — the one
 * a trackpad sends when fingers merely rest on it.
 */
export function isPointerInteraction(input: {
	readonly type: string;
	readonly button?: string;
	readonly deltaX?: number;
	readonly deltaY?: number;
}): boolean {
	if (input.type === "mouseWheel")
		return (input.deltaX ?? 0) !== 0 || (input.deltaY ?? 0) !== 0;
	return (
		input.type === "mouseDown" &&
		(input.button === "left" ||
			input.button === "middle" ||
			input.button === "right")
	);
}

/** Keys that are only held for another: pressed alone, they do nothing. */
const MODIFIER_KEYS = new Set([
	"Meta",
	"Control",
	"Shift",
	"Alt",
	"AltGraph",
	"CapsLock",
	"Fn",
	"FnLock",
	"Hyper",
	"Super",
	"Symbol",
	"SymbolLock",
	"NumLock",
	"ScrollLock",
]);

/**
 * A key input that is somebody doing something where the keys are: a key
 * pressed that is not a modifier alone (the first half of every chord, of
 * Cmd+Tab out of DevHub) — what `isPointerInteraction` is for the pointer.
 */
export function isKeyInteraction(input: {
	readonly type: string;
	readonly key: string;
}): boolean {
	return input.type === "keyDown" && !MODIFIER_KEYS.has(input.key);
}

function attach(contents: Electron.WebContents, host: ChordHost): void {
	// Every pointer event this contents receives passes here, so the test is a
	// field read; only a press or a scroll goes further.
	contents.on("input-event", (_event, input) => {
		if (isPointerInteraction(input)) {
			host.interacted(host.surfaceOf(contents));
		}
	});
	contents.on("before-input-event", (event, input) => {
		if (host.held(contents, input)) {
			event.preventDefault();
			return;
		}
		handleInput(
			host,
			input,
			host.surfaceOf(contents),
			() => {
				event.preventDefault();
			},
			(role) => {
				contents[role]();
			},
		);
	});
}

/**
 * Adopt the table the configuration produced: the router is one object for
 * the whole process (one arming, one table), and this is called again
 * every time the file changes (`main/shell/appController.ts`).
 */
export function setKeymap(keymap: MainKeymap): void {
	router.setKeymap(keymap);
}

/**
 * Install once, for every web contents this process will ever own.
 *
 * `port` is the input source the chords switch (see `chordInputSource.ts`) —
 * none where there is no input source to switch (`chordInputSourcePort`) —
 * and `report` is the root surface its failure is said on.
 */
export function installKeyboard(
	port: InputSourcePort | undefined,
	report: (failure: unknown) => void,
	host: ChordHost,
): void {
	if (installed) return;
	installed = true;
	if (port !== undefined) inputSource = new ChordInputSource(port, report);
	// Leaving DevHub ends a chord. See `KeyRouter.leave`.
	electron.app.on("did-resign-active", () => {
		router.leave();
	});
	electron.app.on("web-contents-created", (_event, contents) => {
		attach(contents, host);
	});
	for (const contents of electron.webContents.getAllWebContents()) {
		attach(contents, host);
	}
}

/** For tests only: forget the arming between cases. */
export function resetChordRouterForTests(): void {
	router.forgetArmingForTests();
}
