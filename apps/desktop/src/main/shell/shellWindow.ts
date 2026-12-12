/**
 * The one real window DevHub has, and the one document in it.
 *
 * The window shows one page, `index.html`, and that page draws everything in
 * the window: the title bar, the Sidebar, the Agents and the conversations,
 * the terminals, the right areas and their browsers' pages, the Editors, the
 * notices, the tooltip and the questions (`docs/window-and-pages.md`). Where
 * each region goes is the document's to lay out, from the arrangement main
 * says (`WindowArrangementWire`) and its own size, by the same pure functions
 * main once ran (`model/windowLayout.ts`). This class keeps what only main
 * can hold: the arrangement (`LayoutState`), which regions exist
 * (`RegionInstances`), the modals (`Modals`), and where the keyboard goes
 * (`keyboardChild`), which it places through the one gate
 * (`placeKeyboardIn`).
 */

import { electron } from "../electron.js";
import { sendLinksToTheBrowser } from "./externalLinks.js";
import {
	keyboardChild,
	trafficLightPosition,
	type ChildIdentity,
	type LayoutInput,
	type LayoutState,
} from "../../model/windowLayout.js";
import type { TitleBarMode } from "../../model/config.js";
import {
	CHANNELS,
	type ContentFocusWire,
	type FocusedRegionWire,
	type KeyboardPlacementWire,
	type WindowArrangementWire,
} from "../../ipc/contract.js";
import { WINDOW_TITLES } from "../../ipc/windowTitles.js";
import { menuBarOptions } from "./menuBar.js";
import { supervisePage } from "./pageRecovery.js";
import { isQuitting } from "./lifecycle.js";
import { Modals } from "./modals.js";
import { RegionInstances } from "./regionInstances.js";
import type { DocumentRegion } from "./keySurface.js";
import type { ShellPalette } from "../../ipc/palette.js";

/**
 * The one window's construction options.
 *
 * A pure function so the shape can be read — and tested — without an app.
 *
 * **The mode is not among the arguments, and that is the point.** DevHub's
 * title bar has to be the Sidebar's colour, in both themes, and a native
 * `titleBarStyle: "default"` bar cannot be: it is painted by the window server
 * in the system's colour, from a palette DevHub does not hold. So the bar is
 * drawn by the page, and the window is the same window either way — a
 * `hiddenInset` window, which is a transparent bar with the traffic lights
 * inset and no title text of its own. `shown` and `hidden` are then two
 * arrangements of the *page*, and the whole of the difference between them is
 * in `data-title-bar`. See `TitleBarMode`.
 *
 * The lights are placed, not left where `hiddenInset` drops them: centred in
 * the bar DevHub draws, from that bar's height (`trafficLightPosition`). The
 * bar is the same band in both chromes, so the placement is too.
 *
 * The document is sandboxed, like every renderer DevHub has, and it is the
 * one page allowed `<webview>`: a Workspace's browser tab is one, and what
 * each may be is `main/browser/webviews.ts`'s to enforce as it attaches.
 */
export function shellWindowOptions(
	preloadPath: string,
	palette: ShellPalette | undefined,
): Electron.BrowserWindowConstructorOptions {
	return {
		width: 1440,
		height: 900,
		minWidth: 720,
		minHeight: 480,
		title: WINDOW_TITLES.shell,
		titleBarStyle: "hiddenInset",
		...menuBarOptions(),
		trafficLightPosition: trafficLightPosition(),
		// The window's material and its background are the same decision as
		// the page's `data-window-material`, made in the same breath: a shell
		// that follows a colour theme cannot also show a system material
		// through its chrome, because the material follows the *system*
		// appearance and the theme does not. With a palette the window is
		// opaque and painted; without one it is the macOS sidebar material.
		vibrancy: palette ? undefined : "sidebar",
		backgroundColor: palette ? palette.canvas : "#00000000",
		show: false,
		webPreferences: {
			preload: preloadPath,
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			webviewTag: true,
			// Throttled in the background as the platform does it: a stream
			// or a terminal's output that came while hidden is drawn when the
			// window is seen (`test/app/background-drawing.mjs`).
			spellcheck: false,
		},
	};
}

/** Which of the content area's regions took the keyboard by itself. */
export type ContentFocus =
	| { readonly kind: "editor" }
	| { readonly kind: "agents" }
	/** The right area's own chrome, or its browser's page or Editor, by Workspace. */
	| {
			readonly kind: "side";
			readonly workspaceId: string;
			readonly part: "chrome" | "page";
	  };

export class ShellWindow {
	readonly window: Electron.BrowserWindow;
	/**
	 * The chrome this window was built with.
	 *
	 * Not a fact about the `BrowserWindow` — both modes build the same one —
	 * but a fact about what is on screen, which is decided once at launch and
	 * cannot be asked for afterwards. A reading of DevHub that does not say
	 * which of the two shapes was up cannot be compared with another. See
	 * `--metrics`.
	 */
	readonly titleBar: TitleBarMode;
	/** Every DevHub modal (`modals.ts`), drawn by this window's document. */
	readonly modals: Modals;
	/**
	 * The right areas and the Editors, each a region of the document with an
	 * instance of its own (`regionInstances.ts`): what their requests name.
	 */
	readonly regions: RegionInstances;

	/**
	 * What the arrangement is, as the model says.
	 *
	 * The only input to where the keyboard goes that is not the window's own
	 * size and which regions exist. It is pushed in whole by whoever holds the
	 * projection (`AppController.publishLayoutState`), so there is no half of
	 * it that can be updated without the other.
	 */
	private state: LayoutState = {
		titleBar: "shown",
		density: "compact",
		sidebar: { width: 248, collapsed: false },
		surface: { kind: "none" },
		// Nothing is on screen yet, so this is the answer that resolves to the
		// window's own ground: there is no editor for it to name.
		keyboard: "editor",
	};
	/**
	 * The Workspaces' terminals kept in the window, by editor key: one per
	 * Workspace whose terminal has been shown (`syncEditorTerminals`), kept,
	 * hidden, while another is shown, so coming back finds it attached, with
	 * its scrollback.
	 */
	private readonly workspaceTerminals = new Map<string, string>();
	/**
	 * The Orchestrator's board, not its GUI Agent's conversation beside it,
	 * is what took the keyboard last: the two are one half of the content
	 * area drawn as two regions (`LayoutState.conversation`), and the keys go
	 * back where the person put them.
	 */
	private onBoard = false;
	/** `keyboardChild`'s answer as the keyboard was last placed. */
	private keyboardAnswer: string | undefined;
	/** The arrangement as the document was last told it. */
	private publishedArrangement: string | undefined;
	/**
	 * Told when the window came forward or went away.
	 *
	 * The model needs this and cannot see it: a document keeps its DOM focus
	 * while the window behind it is deactivated, so the page cannot tell
	 * whether the person is in front of it. It is a fact only main holds, and
	 * this is how it leaves.
	 */
	private windowFocusChanged: (focused: boolean) => void = () => undefined;
	/**
	 * Told when a region took the keyboard by itself — a click into a
	 * terminal, into an Editor, into the Agent — so the model can know which
	 * pane `Cmd+Q X` and `Cmd+Q O` start from. See `AppController.paneFocused`.
	 */
	private contentFocused: (pane: ContentFocus) => void = () => undefined;
	/** The region of the document that holds its focus, as it last said. */
	private focused: DocumentRegion = "shell";
	/** Told when the document starts over (`onDocumentRestarted`). */
	private readonly restarted = new Set<() => void>();

	/**
	 * The page's URL, held until `openPage` runs it.
	 *
	 * Creating the window and running its page are two facts, not one. The
	 * window has to exist early — the controller is built around it, and it
	 * paints in the restored palette while the rest of startup happens — but
	 * the page starts asking the moment it mounts (every running Agent's
	 * terminal), and a request that arrives before the handler that answers
	 * it is a pane reporting a failure that never happened. So the page is
	 * run by whoever finished the things it will ask for; see
	 * `bootstrapShell`.
	 */
	private readonly pageUrl: string;
	private pageOpened = false;

	constructor(
		preloadPath: string,
		pageUrl: string,
		palette: ShellPalette | undefined,
		titleBar: TitleBarMode,
	) {
		this.titleBar = titleBar;
		this.state = { ...this.state, titleBar };
		this.window = new electron.BrowserWindow(
			shellWindowOptions(preloadPath, palette),
		);
		const contents = this.window.webContents;
		this.regions = new RegionInstances(() =>
			this.window.isDestroyed() ? undefined : this.window.webContents,
		);
		this.modals = new Modals({
			contents: () =>
				this.window.isDestroyed() ? undefined : this.window.webContents,
			modalsChanged: () => this.placeKeyboardIfMoved(),
		});

		sendLinksToTheBrowser(contents);

		// DevHub names this window, and only DevHub. Electron hands a page's
		// `document.title` to its window by default, which would let the
		// document — which has no idea which Workspace is being worked on in
		// the words the window menu uses — overwrite that name.
		this.window.on("page-title-updated", (event) => {
			event.preventDefault();
		});

		// A renderer gone or hung is reloaded, not left white
		// (`pageRecovery.ts`). The document starting over — that, or a reload
		// of any other kind — ends every region it had mounted: the regions
		// main keeps state for are made again for the document that comes,
		// and each attaches again to what main kept (the terminals in tmux,
		// the Editors' buffers in hot exit, the conversations in their
		// engine, the browsers' tabs).
		//
		// Starting over is a new document committed in the main frame
		// (`did-navigate`), and nothing else: the document's own frames and
		// pages loading (a browser tab's webview, the diagrams frame, an
		// extension's frame) make the web contents "load" too
		// (`did-start-loading`) while the document goes on, and taking that
		// for a restart left the document asking for regions main had ended
		// (statiolake/project-items#197).
		supervisePage(contents, "shell", isQuitting);
		contents.on("did-navigate", () => {
			if (!this.pageOpened) return;
			this.regions.restart();
			this.publishedArrangement = undefined;
			this.keyboardAnswer = undefined;
			this.focused = "shell";
			for (const listener of [...this.restarted]) listener();
		});
		contents.on("did-finish-load", () => {
			this.modals.documentLoaded();
			this.focusSurface();
		});

		this.pageUrl = pageUrl;
		// The window appears with its document's first paint, unless it has
		// appeared already: a request (`devhub <folder>`) raises it sooner,
		// and a person's close after that is not undone by the paint.
		let appeared = false;
		this.window.once("show", () => {
			appeared = true;
		});
		this.window.once("ready-to-show", () => {
			if (!appeared) this.window.show();
		});
		// Where the keyboard goes depends on the window's size (a right area
		// too narrow to be drawn has no keys), so it is asked again as the
		// window moves. Nothing is laid out here: the document lays itself out.
		this.window.on("resize", () => this.placeKeyboardIfMoved());

		// Coming back to DevHub puts the keyboard where it belongs.
		//
		// macOS restores focus to whatever held it when the app was last in
		// front, which is not the same question as "what is on screen now" — an
		// editor that was revealed while the app was in the background would
		// be looked at while the keys went somewhere else. `focusSurface` is
		// already the one answer to that question, so it is asked again here
		// rather than a second rule being written for this case.
		this.window.on("focus", () => {
			this.focusSurface();
			this.windowFocusChanged(true);
		});

		// Going away is reported, not acted on: the keyboard stays exactly
		// where it is while the app is away.
		this.window.on("blur", () => {
			this.windowFocusChanged(false);
		});

		// macOS convention: closing the window does not end the app, and here it
		// must not even end the window. Every editor, terminal and agent lives
		// inside this one window; destroying it to rebuild it on the next dock
		// click would throw all of that away and start it again. So the window
		// hides, keeping its document, and comes back exactly as it was.
		//
		// Quitting is the Quit item or the Command-Q chord, and that is the only
		// path that ends anything. Not even then by a close: the shutdown ends
		// with `app.exit`, which destroys the window without asking it
		// (`lifecycle.ts`), so a close while DevHub is stopping is still a hide.
		this.window.on("close", (event) => {
			event.preventDefault();
			this.window.hide();
		});
		this.window.on("closed", () => {
			current = undefined;
		});
	}

	/**
	 * `fn` once the window has shown — after its page's first paint, which
	 * is what `ready-to-show` waits for — or now if it already has.
	 */
	onceShown(fn: () => void): void {
		if (this.window.isDestroyed()) return;
		if (this.window.isVisible()) fn();
		else this.window.once("show", fn);
	}

	/** Runs the window's document. Calling it twice is a bug, not a reload. */
	openPage(): void {
		if (this.pageOpened) {
			throw new Error("the App Shell page has already been opened");
		}
		this.pageOpened = true;
		void this.window.loadURL(this.pageUrl);
	}

	/**
	 * Wear a palette that arrived after the window was created.
	 *
	 * Only the window itself: the document is told over IPC and sets the same
	 * variables it was served with. This is the frame around it — the colour
	 * behind a resize, and the material that must be gone once there is a
	 * theme to follow.
	 */
	applyPalette(palette: ShellPalette): void {
		if (this.window.isDestroyed()) return;
		this.window.setVibrancy(null);
		this.window.setBackgroundColor(palette.canvas);
	}

	//#region the regions

	/**
	 * The right areas: one per Workspace whose area has been shown — its tab
	 * strip, its browser's chrome and what the browser says. Kept like a
	 * terminal, so coming back to a Workspace finds its strip and its
	 * toolbar where they were.
	 */
	syncSideViews(workspaceIds: readonly string[]): void {
		if (this.regions.sync("side", workspaceIds)) this.arrangementChanged();
	}

	/**
	 * The Editors: one per Workspace whose エディタ was shown most recently
	 * (`docs/editor.md` "Pages kept"), as `main/shell/editorPages.ts` decides;
	 * kept, hidden, while it lives, so its buffers and windows are there when
	 * the tab comes back, and made again from hot exit once it was discarded.
	 */
	syncEditorViews(workspaceIds: readonly string[]): void {
		if (this.regions.sync("editor", workspaceIds)) this.arrangementChanged();
	}

	/**
	 * The terminal of every Workspace whose terminal has been shown, by its
	 * editor key; the ones whose Workspace has gone end.
	 */
	syncEditorTerminals(
		entries: readonly {
			readonly editorKey: string;
			readonly workspaceId: string;
		}[],
	): void {
		const wanted = new Map(
			entries.map((entry) => [entry.editorKey, entry.workspaceId]),
		);
		if (
			JSON.stringify([...wanted]) ===
			JSON.stringify([...this.workspaceTerminals])
		)
			return;
		this.workspaceTerminals.clear();
		for (const [key, workspaceId] of wanted)
			this.workspaceTerminals.set(key, workspaceId);
		this.arrangementChanged();
	}

	/** The Workspaces whose right area is in the window. */
	sideWorkspaces(): readonly string[] {
		return this.regions.list("side").map((one) => one.workspaceId);
	}

	/**
	 * Hear the document starting over — a reload, or its renderer gone and
	 * reloaded: what lived in it (the browsers' webviews) is made again.
	 */
	onDocumentRestarted(listener: () => void): void {
		this.restarted.add(listener);
	}

	/**
	 * Whether a Workspace's browser page is on screen: its right area is
	 * beside the Agent, on the ブラウザ tab, in a window that is shown.
	 */
	browserOnScreen(workspaceId: string): boolean {
		const side = this.state.side;
		return (
			!this.window.isDestroyed() &&
			this.window.isVisible() &&
			side?.workspaceId === workspaceId &&
			side.tab === "browser"
		);
	}

	/** Register the one reader of "a region took the keyboard by itself". */
	onContentFocused(changed: (pane: ContentFocus) => void): void {
		this.contentFocused = changed;
	}

	/**
	 * The document's focus moved to another region (`CHANNELS.contentFocused`):
	 * the keys' surface from now on, and the pane the model starts `Cmd+Q X`
	 * and `Cmd+Q O` from.
	 */
	regionFocused(focus: ContentFocusWire): void {
		const region = focus.region;
		this.focused = documentRegionOf(region);
		// Main's own placing, not the person's choice (`ContentFocusWire`).
		if (focus.placed) return;
		switch (region.kind) {
			case "agents":
				this.onBoard =
					region.onBoard &&
					!region.terminal &&
					this.state.conversation === "beside-board";
				this.contentFocused({ kind: "agents" });
				return;
			case "conversations":
				this.onBoard = false;
				this.contentFocused({ kind: "agents" });
				return;
			case "workspaceTerminal":
				this.contentFocused({ kind: "editor" });
				return;
			case "editor":
				this.contentFocused({
					kind: "side",
					workspaceId: region.workspaceId,
					part: "page",
				});
				return;
			case "side":
				this.contentFocused(region);
				return;
			case "shell":
			case "sidebar":
			case "modal":
				return;
		}
	}

	/** The region of the document that holds its focus: the keys' surface. */
	focusedRegion(): DocumentRegion {
		return this.focused;
	}

	//#endregion

	//#region the keyboard

	/**
	 * Where the keyboard goes: to whatever is on screen.
	 *
	 * It is deliberately not the caller's decision. `keyboardChild` answers
	 * "what is on screen" from the same state the document lays itself out
	 * from, and every caller asking that question separately is how the two
	 * got to disagree. So focus is a function of the same state, moved by the
	 * calls that change it and by nothing else: the document is told the
	 * region (`placeKeyboard`) and puts its focus there — where in the
	 * region, the element the person last had there, else the region's own
	 * home (`shell/window/keyboard.ts`).
	 *
	 * Window-level focus is not touched here, and cannot be: `placeKeyboardIn`
	 * declines outright while any other window is in front. Whether DevHub
	 * should come to the front is a different question with one answer,
	 * `raise`, and only the paths that carry a person's intent ask it.
	 */
	focusSurface(): void {
		if (this.window.isDestroyed()) return;
		const placement = this.placement();
		this.keyboardAnswer = JSON.stringify(placement);
		this.window.webContents.send(CHANNELS.placeKeyboard, placement);
		this.placeKeyboardIn();
	}

	/** Where the keyboard goes now, as the document is told it. */
	placement(): KeyboardPlacementWire {
		return {
			identity: keyboardChild(this.layoutInput()),
			onBoard: this.keysOnBoard(),
		};
	}

	/**
	 * The keyboard placed again only when where it goes has moved — a
	 * region arriving, a modal standing, the window resized — so a pass that
	 * moves nothing about it never takes it out of wherever the person put
	 * it within the region.
	 */
	private placeKeyboardIfMoved(): void {
		if (this.window.isDestroyed()) return;
		if (JSON.stringify(this.placement()) === this.keyboardAnswer) return;
		this.focusSurface();
	}

	/**
	 * Give the window's document the keyboard — the one gate, and the only
	 * place in DevHub that calls `webContents.focus()`.
	 *
	 * `webContents.focus()` on macOS does not only move DOM focus: it makes
	 * the window those contents belong to the key window, which activates
	 * DevHub. So every caller of it is a caller that can put the App Shell
	 * window in front of whatever the person was actually looking at, and this
	 * window is asked to put the keyboard back a great deal more often than
	 * anybody would want to be interrupted:
	 *
	 * - `setLayoutState`, which follows every projection change — an Agent
	 *   ticking, a HEAD moving, a workspace finishing its open. Measured on an
	 *   idle instance: the window went to the background and DevHub called
	 *   `focus()` on the editor 5ms later.
	 * - the window's own `focus` event, coming back from another app.
	 * - the last modal going.
	 *
	 * Not one of those is a person asking DevHub to come forward. So none of
	 * them may: the keyboard is placed *within the window that already has
	 * focus*, and while anything else is in front — another app, the Settings
	 * window, an undocked Web Inspector — this does nothing at all. The one
	 * way DevHub comes forward is `raise`, and after a raise the window's own
	 * `focus` event asks this again, which is what makes declining safe rather
	 * than lossy.
	 *
	 * The *docked* inspector is the one case the window's own focus cannot
	 * distinguish — it is a view onto these same contents in this same
	 * window — so it keeps a line of its own.
	 */
	private placeKeyboardIn(): void {
		if (!this.mayPlaceTheKeyboard()) return;
		const contents = this.window.webContents;
		if (!contents.isFocused()) contents.focus();
	}

	/** Whether moving the keyboard would be moving it, rather than raising. */
	private mayPlaceTheKeyboard(): boolean {
		if (this.window.isDestroyed()) return false;
		if (!this.window.isFocused()) return false;
		if (this.window.webContents.isDevToolsFocused()) return false;
		return true;
	}

	/**
	 * The one place DevHub brings its own window to the front.
	 *
	 * Raising is a person's decision, never the app's, so this is called from
	 * the paths that carry one and from nowhere else: a `devhub` command line
	 * (`AppController.activateFromCli`, `openFromCli`, `addAgentFromCli`), the
	 * command line opened by a key pressed in another of DevHub's windows
	 * (`AppController.openCommandLine`), and the Dock or Cmd-Tab activating
	 * DevHub itself while its window is put away (`raiseFromAppActivation`). Everything else places the keyboard
	 * through `placeKeyboardIn` and leaves the front alone.
	 *
	 * The keyboard is not placed here. The window's own `focus` event does
	 * that, once macOS has actually made it key — asking in the same tick as
	 * `focus()` asks before the activation has landed.
	 */
	raise(): void {
		if (this.window.isDestroyed()) return;
		this.window.show();
		this.window.focus();
		electron.app.focus({ steal: true });
	}

	/**
	 * macOS activated DevHub — the Dock icon, Cmd-Tab, `open -b`.
	 *
	 * Only a window that was put away needs anything from this. `activate` is
	 * every activation of the *application*, including the one a click on the
	 * Settings window causes when DevHub was not in front, and answering that
	 * by raising a different window than the one clicked is how Settings
	 * became impossible to reach (`4a260bf`). macOS has already brought the
	 * clicked window forward, and a Dock click brings every visible window
	 * forward on its own.
	 */
	raiseFromAppActivation(): void {
		if (this.window.isDestroyed() || this.window.isVisible()) return;
		this.raise();
	}

	/**
	 * Which region the keyboard belongs to.
	 *
	 * This is *not* "the editor that is drawn". In a split both are drawn —
	 * that is what a split is — and the one the person selected is the Agent,
	 * because a split is only ever entered by asking for an Agent beside its
	 * editor. `LayoutState.keyboard` is the other half of the arrangement for
	 * exactly that reason, and `keyboardChild` is where the two are read
	 * together.
	 */
	keyboardRegion(): ChildIdentity {
		return keyboardChild(this.layoutInput());
	}

	//#endregion

	//#region the arrangement

	/**
	 * What the arrangement is, said by whoever holds the projection.
	 *
	 * The whole state at once, and the only way it moves. Revealing a surface
	 * is a request to type into it, so the keyboard is placed again with it.
	 */
	setLayoutState(state: LayoutState): void {
		const before = JSON.stringify(this.state);
		if (state.conversation !== "beside-board") this.onBoard = false;
		this.state = state;
		if (JSON.stringify(state) === before) return;
		this.arrangementChanged();
		this.focusSurface();
	}

	/**
	 * Whether the Orchestrator's board, rather than its GUI Agent's
	 * conversation beside it, is where the keys go back to: what took them
	 * last, or what `Cmd+Q O` chose (`chooseBoardKeys`). Only while the two are
	 * drawn as two regions (`LayoutState.conversation` `beside-board`).
	 */
	keysOnBoard(): boolean {
		return this.onBoard && this.state.conversation === "beside-board";
	}

	/**
	 * `Cmd+Q O` on the Orchestrator row: the board, or its GUI Agent's
	 * conversation, is where the keys go when the keyboard is next placed.
	 */
	chooseBoardKeys(onBoard: boolean): void {
		this.onBoard = onBoard && this.state.conversation === "beside-board";
	}

	/** What the arrangement is now — read back by whoever composes the page's. */
	layoutState(): LayoutState {
		return this.state;
	}

	/** What the document is told the window holds (`WindowArrangementWire`). */
	arrangement(): WindowArrangementWire {
		return {
			state: this.state,
			workspaceTerminals: [...this.workspaceTerminals].map(
				([editorKey, workspaceId]) => ({ editorKey, workspaceId }),
			),
			sides: this.regions
				.list("side")
				.map((one) => ({ workspaceId: one.workspaceId, instance: one.id })),
			editors: this.regions
				.list("editor")
				.map((one) => ({ workspaceId: one.workspaceId, instance: one.id })),
		};
	}

	/**
	 * Register the one reader of "is DevHub the window in front".
	 *
	 * Registering it publishes the current answer, so the reader starts in step
	 * with the window rather than with whatever it assumed.
	 */
	onWindowFocusChanged(changed: (focused: boolean) => void): void {
		this.windowFocusChanged = changed;
		changed(!this.window.isDestroyed() && this.window.isFocused());
	}

	/** Tell the document what the window holds, when that moved. */
	private arrangementChanged(): void {
		if (this.window.isDestroyed()) return;
		const arrangement = this.arrangement();
		const wire = JSON.stringify(arrangement);
		if (wire !== this.publishedArrangement) {
			this.publishedArrangement = wire;
			this.window.webContents.send(
				CHANNELS.windowArrangementChanged,
				arrangement,
			);
		}
		this.placeKeyboardIfMoved();
	}

	private windowSize(): { width: number; height: number } {
		if (this.window.isDestroyed()) return { width: 0, height: 0 };
		const [width, height] = this.window.getContentSize();
		return { width, height };
	}

	/** Everything where the keyboard goes is a function of, in one place. */
	private layoutInput(): LayoutInput {
		return {
			windowSize: this.windowSize(),
			state: this.state,
			picker: this.modals.isAsking(),
			workspaceTerminals: [...this.workspaceTerminals.keys()],
			sides: this.sideWorkspaces(),
			editors: this.regions.list("editor").map((one) => one.workspaceId),
		};
	}

	//#endregion
}

/** The keys' surface a region of the document is (`keySurface.ts`). */
function documentRegionOf(region: FocusedRegionWire): DocumentRegion {
	switch (region.kind) {
		case "agents":
			return region.terminal ? "terminal" : "agents";
		case "workspaceTerminal":
			return "terminal";
		default:
			return region.kind;
	}
}

let current: ShellWindow | undefined;

export function createShellWindow(
	preloadPath: string,
	pageUrl: string,
	palette: ShellPalette | undefined,
	titleBar: TitleBarMode,
): ShellWindow {
	if (current) {
		throw new Error("the App Shell window already exists");
	}
	current = new ShellWindow(preloadPath, pageUrl, palette, titleBar);
	return current;
}

/** Runs the App Shell window's document, once everything it asks for exists. */
export function openShellPage(): void {
	shellWindow().openPage();
}

/** The shell must exist before anything asks for it; not having one is a bug. */
export function shellWindow(): ShellWindow {
	if (!current) {
		throw new Error("the App Shell window has not been created yet");
	}
	return current;
}

export function shellWindowIfCreated(): ShellWindow | undefined {
	return current;
}

/**
 * The window's document, while there is one to tell anything: none once the
 * window is gone. Asked before the window was made, it throws, as
 * `shellWindow` does: that is an order of startup gone wrong, not a state.
 */
export function shellDocument(): Electron.WebContents | undefined {
	const { window } = shellWindow();
	if (window.isDestroyed()) return undefined;
	const contents = window.webContents;
	return contents.isDestroyed() ? undefined : contents;
}
