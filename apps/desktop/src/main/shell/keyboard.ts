/**
 * Where the chord layer meets Electron.
 *
 * Every `WebContents` DevHub owns — the window's document, each browser tab's
 * page, the Settings window — gets the same handler, because a chord is about the
 * application, not about whichever surface happens to be focused. There is one
 * router for the whole process and therefore **one queue**: arming over a
 * terminal and completing over an editor is one chord, and no surface holds a
 * half-chord of its own that a switch away from it could strand.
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
 * Mac's editing keys for the one surface that cannot answer them itself. See
 * `editingCommands.ts`: Cmd+A in a Settings text box is decided here, per web
 * contents, because a menu accelerator would decide it for the whole
 * application and take Select All away from the editor.
 *
 * There is no on-screen hint that the prefix is armed. The window has no
 * status bar to put one in. Somewhere to show it is a real gap; inventing a
 * floating badge for it is not this module's call.
 */

import { electron } from "../electron.js";
import { isModifierKey, strokeKey } from "../../model/chordKeys.js";
import { ChordInputSource, type InputSourcePort } from "./chordInputSource.js";
import { editingCommandFor, type EditingRole } from "./editingCommands.js";
import { terminalZoomFor } from "./terminalZoom.js";
import { altArrowDirection, historyDirectionFor } from "./historyKeys.js";
import type { KeySurface } from "./keySurface.js";
import type { NavigationDirection } from "../../model/navigationHistory.js";
import {
	isPageCommandId,
	pageCommand,
	type BoundCommandId,
} from "../../model/commands.js";
import type { TogglePlace } from "../../model/intents.js";
import type { BrowserOpener } from "../../model/fileOpeners.js";
import type { SideTab } from "../../model/sideArea.js";
import { resolveChord, type ChordEffect } from "./chords.js";
import {
	defaultChordLayout,
	KeyRouter,
	type ChordLayout,
	type KeyStroke,
} from "./keyRouter.js";
import type { TerminalZoomDirection } from "../../model/terminalZoom.js";
import type {
	AppSnapshotWire,
	NavigationContext,
	SurfacePresentationWire,
} from "../../ipc/appShell.js";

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
	 *
	 * Only an Agent has two presentations; absent means the plain, full one.
	 */
	selectContext(
		context: NavigationContext,
		presentation?: SurfacePresentationWire,
		reason?: "explicit",
	): void;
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
	/** Side by side: move the keyboard between the editor and the Agent. */
	swapSplitFocus(): void;
	/** The next pane on screen, the terminal included (`Cmd+Q O`). */
	cyclePaneFocus(): void;
	/**
	 * Show or hide the right area beside an Agent (`Cmd+Q V`): its
	 * Workspace's terminal and browser, starting the terminal the first time.
	 */
	toggleTerminal(agentId: string): void;
	/**
	 * The Workspace's other page of ブラウザ and ターミナル (`Cmd+Q Cmd+V`),
	 * on screen where `routePage` says.
	 */
	switchSideTab(workspaceId: string): void;
	/**
	 * Show the Workspace's page on `tab`, with the keyboard in it, where
	 * `routePage` says: beside its Agent, else in its own view. Never hides.
	 */
	showSideTab(workspaceId: string, tab: SideTab): void;
	/**
	 * `show_page:<owner/repo>`: show that extension's page
	 * as one of the Workspace's, where `routePage` says.
	 */
	showPage(workspaceId: string, repository: string): void;
	/**
	 * `close_page:<owner/repo>`: close that extension's `on_demand` page in
	 * the Workspace; one that cannot be closed is said.
	 */
	closePage(workspaceId: string, repository: string): void;
	/** A full Agent's Workspace's terminal and back (`Cmd+Q Cmd+J`). */
	toggleSideTerminal(agentId: string): void;
	/** Take over a Workspace's browser from its Agent, or hand it back (`Cmd+Q Cmd+T`). */
	browserTakeOver(workspaceId: string): void;
	/** Agents' access to the browser, on or off. */
	toggleBrowserAgents(workspaceId: string): void;
	/** Pick an element of the browser's page to comment on, or stop picking. */
	browserPickElement(workspaceId: string): void;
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
	 * Back or Forward through the places the window has shown — `Cmd+[` and
	 * `Cmd+]` on DevHub's own pages (`historyKeys.ts`).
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
	/** Start the pty host afresh; every terminal attaches again. */
	restartTerminals(): void;
	/** The Orchestrator screen, its request composer open. */
	openOrchestratorRequest(): void;
	/** The Orchestrator's mode: the person's choice. */
	setOrchestratorMode(mode: "full" | "saving" | "off"): void;
	/** メインリーダーを再起動 / クリーン再起動 (`orchestrator/restart.ts`). */
	restartOrchestrator(clean: boolean): void;
	/** The Orchestrator screen's Terminal tab, the keys in it. */
	showOrchestratorTerminal(): void;
	/**
	 * `Cmd+Q O` on the Orchestrator row: the keys to the other of its two
	 * halves, the conversation and the board (its Terminal tab when shown).
	 */
	swapOrchestratorFocus(): void;
	/** The Orchestrator screen's ターミナル tab, or back to the tab before it. */
	toggleOrchestratorTerminal(): void;
	/** Every command, by name — `Cmd+Q :`. */
	openCommandPalette(): void;
}

/**
 * The input source that follows the arming, once the keyboard is installed.
 *
 * Nothing routes a key before `installKeyboard` attaches the handler, so the
 * only arming it can miss is a test's driving `handleInput` directly.
 */
let inputSource: ChordInputSource | undefined;
let armingObserver: ((armed: boolean) => void) | undefined;
const router = new KeyRouter(defaultChordLayout(), {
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

/**
 * One Electron input event as a stroke.
 *
 * The identity is the *character* the key produced, because Chromium has
 * already applied the modifiers and the layout to work it out — see
 * `model/chordKeys.ts`, which also says why the physical `code` cannot be that
 * identity.
 */
function strokeOf(input: Electron.Input): KeyStroke {
	return {
		key: strokeKey(input.key),
		code: input.code,
		command: input.meta,
		shift: input.shift,
		option: input.alt,
		control: input.control,
		isAutoRepeat: input.isAutoRepeat,
	};
}

function perform(
	host: ChordHost,
	effect: ChordEffect,
	reason?: "explicit",
): void {
	switch (effect.kind) {
		case "select-context": {
			const why = effect.reason ?? reason;
			if (why === undefined) {
				host.selectContext(effect.context, effect.presentation);
			} else {
				host.selectContext(effect.context, effect.presentation, why);
			}
			return;
		}
		case "swap-split-focus":
			host.swapSplitFocus();
			return;
		case "cycle-pane-focus":
			host.cyclePaneFocus();
			return;
		case "toggle-terminal":
			host.toggleTerminal(effect.agentId);
			return;
		case "switch-side-tab":
			host.switchSideTab(effect.workspaceId);
			return;
		case "show-side-tab":
			host.showSideTab(effect.workspaceId, effect.tab);
			return;
		case "side-terminal":
			host.toggleSideTerminal(effect.agentId);
			return;
		case "browser-take-over":
			host.browserTakeOver(effect.workspaceId);
			return;
		case "toggle-browser-agents":
			host.toggleBrowserAgents(effect.workspaceId);
			return;
		case "browser-pick-element":
			host.browserPickElement(effect.workspaceId);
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
		case "mark-agent-unread":
			host.markAgentUnread(effect.agentId);
			return;
		case "dismiss-alert":
			host.dismissAlert();
			return;
		case "open-notification-history":
			host.openNotificationHistory();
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
		case "restart-terminals":
			host.restartTerminals();
			return;
		case "orchestrator-request":
			host.openOrchestratorRequest();
			return;
		case "orchestrator-mode":
			host.setOrchestratorMode(effect.mode);
			return;
		case "orchestrator-restart":
			host.restartOrchestrator(effect.clean);
			return;
		case "orchestrator-terminal":
			host.showOrchestratorTerminal();
			return;
		case "orchestrator-swap-focus":
			host.swapOrchestratorFocus();
			return;
		case "orchestrator-toggle-terminal":
			host.toggleOrchestratorTerminal();
			return;
		case "open-command-palette":
			host.openCommandPalette();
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
 * Run one command from the registry, the way its chord would.
 *
 * The one path a command takes whether it was reached by a key or chosen in
 * the command palette, so the two cannot disagree about what it does. Answers
 * whether it did anything: a command with nothing to act on is a no-op.
 */
/**
 * Run a command now. `reason: "explicit"` is the palette's: a command chosen
 * by name is going somewhere on purpose, so a selection it makes is a place
 * in Back and Forward at once, where the same command from its chord may be
 * stepping past places (`Cmd+Q N`).
 */
export function runCommand(
	host: ChordHost,
	commandId: BoundCommandId,
	reason?: "explicit",
): boolean {
	// Before the first projection there is no model to resolve against, and a
	// command that arrives then has nothing to act on.
	const snapshot = host.snapshot();
	if (!snapshot) return false;
	if (isPageCommandId(commandId)) {
		// The Workspace in view's, where the Editor tab's chord would go.
		const effect = resolveChord("show_editor", snapshot);
		if (effect?.kind !== "show-side-tab") return false;
		const { action, repository } = pageCommand(commandId);
		if (action === "close") host.closePage(effect.workspaceId, repository);
		else host.showPage(effect.workspaceId, repository);
		return true;
	}
	const effect = resolveChord(commandId, snapshot);
	if (!effect) return false;
	perform(host, effect, reason);
	return true;
}

/**
 * Decide one key event and, when the chord layer wants it, take it.
 *
 * Exported so the whole decision can be tested against the exact `Input`
 * objects Electron delivers without an Electron window to attach to. `take`
 * is what `preventDefault` would do; `contents` is only consulted for the
 * editing keys.
 */
export function handleInput(
	host: ChordHost,
	input: Electron.Input,
	surface: KeySurface,
	take: () => void,
	editing: (role: EditingRole) => void,
): void {
	if (input.type !== "keyDown") return;
	const stroke = strokeOf(input);
	const decision = router.route(stroke);
	// `forward` and `pass` both mean the same thing to Electron: leave the
	// event alone and let the surface have it. They are separate decisions
	// because they mean different things to a reader.
	if (decision.kind === "forward") return;
	if (decision.kind === "pass") {
		// The chord layer wants nothing from this key. It may still be one of
		// the Mac's editing keys landing on a surface that has no way to
		// answer it — DevHub's own chrome — in which case this layer answers
		// it, and only for that surface. Anywhere else the key travels on
		// untouched, which is what leaves Cmd+A to Monaco.
		// The Agent panes' zoom is the same shape of answer — a key that means
		// something on one of DevHub's own pages and nothing anywhere else —
		// and it is asked first because it is the narrower claim: one page,
		// four chords, none of which the editing keys spell.
		// Back and Forward, in the regions whose only history is the app's:
		// in the Editor the brackets are Monaco's (`historyKeys.ts`).
		const direction = historyDirectionFor(surface, stroke);
		if (direction !== undefined && host.navigateHistory(direction)) {
			take();
			return;
		}
		// Anything else typed here is somebody being here. After the history
		// keys, so walking Back from a place does not first record it.
		// Nor `Alt+Left`/`Alt+Right` off the Mac: Back and Forward where main
		// answers them, a terminal's word motion where it does not
		// (`historyKeys.ts`, `ALT_ARROW_REGIONS`).
		if (
			!isModifierKey(stroke.code) &&
			(process.platform === "darwin" || altArrowDirection(stroke) === undefined)
		)
			host.interacted(surface);
		const zoom = terminalZoomFor(surface, stroke);
		if (zoom !== undefined && host.terminalZoom(zoom)) {
			take();
			return;
		}
		const command = editingCommandFor(surface, stroke);
		if (!command) return;
		take();
		editing(command.role);
		return;
	}
	// Everything else is the chord layer's: armed, cancelled, consumed or run.
	// Taken *before* the command is resolved, so a chord whose command has
	// nothing to act on is still swallowed — a half-eaten chord reaching a
	// surface would be worse than one that did nothing.
	take();
	if (decision.kind !== "run") return;
	// A chord with nothing to act on — no agents, no seventh workspace — is a
	// no-op by design, not a failure.
	runCommand(host, decision.commandId);
}

/**
 * A pointer input that is somebody doing something where it landed: a press
 * of the ordinary buttons (a drag starts with one) or a scroll. Not a move,
 * and not the side buttons, which are Back and Forward (`historyButtons.ts`).
 */
export function isPointerInteraction(input: {
	readonly type: string;
	readonly button?: string;
}): boolean {
	if (input.type === "mouseWheel") return true;
	return (
		input.type === "mouseDown" &&
		(input.button === "left" ||
			input.button === "middle" ||
			input.button === "right")
	);
}

function attach(contents: Electron.WebContents, host: ChordHost): void {
	// Every pointer event this contents receives passes here, so the test is a
	// field read; only a press or a scroll goes further.
	contents.on("input-event", (_event, input) => {
		if (isPointerInteraction(input as { type: string; button?: string })) {
			host.interacted(host.surfaceOf(contents));
		}
	});
	contents.on("before-input-event", (event, input) => {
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
 * Adopt a table the configuration produced.
 *
 * The router is one object for the whole process — one arming, one table — so
 * this is how `[keybindings]` reaches it, and it is called again every time the
 * file changes. See `main/shell/appController.ts`.
 */
export function setChordLayout(layout: ChordLayout): void {
	router.setLayout(layout);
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
