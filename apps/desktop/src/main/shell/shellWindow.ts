/**
 * The one real window DevHub has, and the one document in it, which draws and
 * lays out everything (`docs/window-and-pages.md`). This class keeps what only
 * main can hold: the arrangement (`LayoutState`), which regions exist
 * (`RegionInstances`), the modals (`Modals`), and where the keyboard goes
 * (`keyboardChild`).
 */

import { type RegionKind } from "../../ipc/calls.js";
import { isWindowSeen, toFront } from "../onWindowSeen.js";
import { sameJson } from "../../model/jsonValue.js";
import type { Size } from "../../model/geometry.js";
import { SIDEBAR_DEFAULT_WIDTH } from "../../model/sidebarWidth.js";
import type { PageId, WorkspaceId } from "../../model/ids.js";
import { Listeners } from "../../model/listeners.js";
import { HeldKeys, type NeverLanded } from "./heldKeys.js";
import { electron } from "../electron.js";
import { sendLinksToTheBrowser } from "./externalLinks.js";
import {
	keyboardChild,
	regionKey,
	windowRegions,
	trafficLightPosition,
	type LayoutInput,
	type LayoutState,
	type WorkspaceTree,
} from "../../model/windowLayout.js";
import type { TitleBarMode } from "../../model/configTables/appearance.js";
import {
	type ContentFocusWire,
	type KeyboardPlacedWire,
	WINDOW_CALLS,
	type WindowArrangementWire,
} from "../../ipc/window.js";
import { WINDOW_TITLES } from "../../model/windowTitles.js";
import { menuBarOptions } from "./menuBar.js";
import { supervisePage } from "./pageRecovery.js";
import { appearWithFirstPaint } from "./firstPaint.js";
import { isQuitting } from "./lifecycle.js";
import { NOTIFICATION_DEBOUNCE_MS } from "./agentNotifications.js";
import { Modals } from "./modals.js";
import type { AwayWords } from "./systemNotifications.js";
import { RegionInstances } from "./regionInstances.js";
import { DocumentOutbox } from "./documentOutbox.js";
import { documentRegionOf, type DocumentRegion } from "./keySurface.js";
import type { ShellPalette } from "../../model/palette.js";
import type { WindowPlace } from "./windowPlace.js";
import { changed, sayThrough } from "../pageStates.js";
import { PAGE_CONFINES } from "../pageConfines.js";

/**
 * The chrome mode is not among the arguments: the window is the same
 * `hiddenInset` one either way, and the difference is the page's (`title_bar`
 * in `model/configTables/appearance.ts` says why).
 */
export function shellWindowOptions(
	preloadPath: string,
	palette: ShellPalette | undefined,
): Electron.BrowserWindowConstructorOptions {
	return {
		minWidth: 720,
		minHeight: 480,
		title: WINDOW_TITLES.shell,
		titleBarStyle: "hiddenInset",
		...menuBarOptions(),
		trafficLightPosition: trafficLightPosition(),
		// The same decision as the page's `data-window-material`
		// (`shellPageProtocol.ts` says why a theme has no material).
		vibrancy: palette ? undefined : "sidebar",
		backgroundColor: palette ? palette.chrome : "#00000000",
		show: false,
		webPreferences: {
			preload: preloadPath,
			...PAGE_CONFINES,
			// Throttled in the background as the platform does it: what came while
			// hidden is drawn when the window is seen
			// (`test/app/background-drawing.mjs`).
			spellcheck: false,
		},
	};
}

/** On macOS the app is in front with none of its windows there too: put away, and the menu bar used. */
function devhubIsInFront(): boolean {
	return process.platform === "darwin"
		? electron.app.isActive()
		: electron.BrowserWindow.getFocusedWindow() !== null;
}

const PAGE_READ_LIMIT_MS = 2_000;

export class ShellWindow {
	readonly window: Electron.BrowserWindow;
	/**
	 * Decided once at launch, and not to be read off the `BrowserWindow`, which
	 * both modes build the same. `--metrics` says it: a reading that does not
	 * cannot be compared with another.
	 */
	readonly titleBar: TitleBarMode;
	/** What is said to the window's document. */
	readonly document: DocumentOutbox;
	readonly modals: Modals;
	readonly regions: RegionInstances;

	private state: LayoutState = {
		titleBar: "shown",
		sidebar: { width: SIDEBAR_DEFAULT_WIDTH, collapsed: false },
		surface: { kind: "none" },
		// Nothing is on screen yet: with no editor to name, this resolves to the
		// window's own ground.
		keyboard: "editor",
	};
	private trees: readonly WorkspaceTree[] = [];
	private keyboardAnswer: string | undefined;
	private readonly heldKeys = new HeldKeys(
		(event) => {
			if (this.window.isDestroyed()) return;
			(this.pages?.focused() ?? this.window.webContents).sendInputEvent(event);
		},
		(said) => {
			this.neverLanded(said);
		},
	);
	private neverLanded: (said: NeverLanded) => void = () => undefined;
	private waitsHere: (words: AwayWords) => void = () => undefined;
	/**
	 * Whether the document follows the placements: one sent before is not one it
	 * could say landed, and no key waits for it.
	 */
	private keyboardFollowed = false;
	private keyboardPlaced: KeyboardPlacedWire | undefined;
	/**
	 * Whether the window appeared by itself, without the keyboard, and has not
	 * taken it since.
	 */
	private keysOwed = false;
	/** Ends the wait of `documentToTakeKeys`. */
	private keysAsked: (() => void) | undefined;
	private windowFocusChanged: (focused: boolean) => void = () => undefined;
	private contentFocused: () => void = () => undefined;
	private regionMoved: () => void = () => undefined;
	private focused: DocumentRegion = "shell";
	/**
	 * `focused`, or the region under the picker, the line or the question that has
	 * the focus.
	 */
	private under: DocumentRegion = "shell";
	private pages: { focused(): Electron.WebContents | undefined } | undefined;
	private readonly restarted = new Listeners<() => void>();

	/**
	 * Held until `openPage`: the controller is built around the window, and a page
	 * that is gone or hung is the controller's to say, so making the window does
	 * not run its page.
	 */
	private readonly pageUrl: string;
	private pageOpened = false;

	/**
	 * Once everything the document asks for is there. A request that came before
	 * the handler that answers it would be a pane reporting a failure that never
	 * happened.
	 */
	private readonly started = Promise.withResolvers<void>();
	/** The document is read, and waits for `started`. */
	private readonly read = Promise.withResolvers<void>();

	constructor(
		preloadPath: string,
		pageUrl: string,
		palette: ShellPalette | undefined,
		titleBar: TitleBarMode,
		opening: Electron.Size | Electron.Rectangle,
	) {
		this.titleBar = titleBar;
		this.state = { ...this.state, titleBar };
		this.window = new electron.BrowserWindow({
			...shellWindowOptions(preloadPath, palette),
			...opening,
		});
		const contents = this.window.webContents;
		this.document = new DocumentOutbox(() =>
			this.window.isDestroyed() ? undefined : this.window.webContents,
		);
		sayThrough(contents, this.document);
		this.regions = new RegionInstances(() => this.document);
		this.modals = new Modals({
			modalsChanged: () => this.placeKeyboardIfMoved(),
			// Keys on their way are for where the person's act leads, and what has the
			// focus meanwhile is only what they left.
			keysStay: () => !this.pageHasKeys() && !this.heldKeys.unsettled(),
			inFront: () => this.inFront(),
			comeForward: (away) => this.comeForward(away),
		});

		sendLinksToTheBrowser(contents);

		// Only DevHub names this window. Electron hands a page's `document.title` to
		// its window by default.
		this.window.on("page-title-updated", (event) => {
			event.preventDefault();
		});

		// A new document committed in the main frame, and nothing else: the
		// document's own frames and pages loading make the web contents "load" too
		// (`did-start-loading`) while the document goes on, and taking that for a
		// restart left the document asking for regions main had ended.
		//
		// Every region it had mounted ends. Those main keeps state for are made again
		// for the document that comes, and each attaches again to what main kept (the
		// terminals in tmux, the Editors' buffers in hot exit, the conversations in
		// their engine, the browsers' tabs).
		supervisePage(contents, "shell", isQuitting);
		contents.on("did-navigate", () => {
			if (!this.pageOpened) return;
			this.regions.restart();
			this.keyboardAnswer = undefined;
			this.heldKeys.release(true);
			this.keyboardFollowed = false;
			this.focused = "shell";
			this.under = "shell";
			this.restarted.tell();
		});
		contents.on("did-finish-load", () => {
			this.modals.documentLoaded();
			this.focusSurface();
		});

		this.pageUrl = pageUrl;
		appearWithFirstPaint(this.window, () => {
			this.keysOwed = true;
			// The document may have been quicker than its first frame.
			if (this.keyboardFollowed) this.takeKeysOwed();
		});
		// A page host too narrow to be drawn has no keys.
		this.window.on("resize", () => this.placeKeyboardIfMoved());

		// macOS restores the focus to whatever held it when the app was last in
		// front, which need not be what is on screen now.
		this.window.on("focus", () => {
			this.modals.cameInFront();
			this.focusSurface();
			this.windowFocusChanged(true);
		});

		this.window.on("blur", () => {
			this.windowFocusChanged(false);
		});

		// Closing the window hides it. Every editor, terminal and agent lives inside
		// it: destroying it and rebuilding it on the next Dock click would throw all
		// of that away.
		//
		// A close while DevHub is stopping is a hide too: the shutdown ends with
		// `app.exit`, which destroys the window without asking it (`lifecycle.ts`).
		this.window.on("close", (event) => {
			event.preventDefault();
			this.window.hide();
		});
	}

	openPage(): void {
		if (this.pageOpened) {
			throw new Error("the App Shell page has already been opened");
		}
		this.pageOpened = true;
		void this.window.loadURL(this.pageUrl);
	}

	documentRead(): Promise<void> {
		this.read.resolve();
		return this.started.promise;
	}

	/** Said once, by the start. */
	answers(): void {
		this.started.resolve();
	}

	/**
	 * Once the document is read, or at the latest after `PAGE_READ_LIMIT_MS`, or
	 * as `quit` comes. Nothing depends on it: a page slower than the limit is read
	 * while main works, and waits for `started` as ever.
	 */
	async pageRead(quit: AbortSignal): Promise<void> {
		const { promise: over, resolve } = Promise.withResolvers<void>();
		const timer = setTimeout(() => {
			console.error(
				`[devhub] start: the window's page was not read within ${String(PAGE_READ_LIMIT_MS)} ms; the start goes on without it`,
			);
			resolve();
		}, PAGE_READ_LIMIT_MS);
		const quits = () => {
			resolve();
		};
		quit.addEventListener("abort", quits, { once: true });
		if (quit.aborted) resolve();
		await Promise.race([this.read.promise, over]);
		clearTimeout(timer);
		quit.removeEventListener("abort", quits);
	}

	/**
	 * Wear a palette that arrived after the window was created. Only the window
	 * itself, the colour behind a resize and the material that must be gone: the
	 * document is told over IPC.
	 */
	applyPalette(palette: ShellPalette): void {
		if (this.window.isDestroyed()) return;
		this.window.setVibrancy(null);
		this.window.setBackgroundColor(palette.chrome);
	}

	/**
	 * One per Workspace whose pages in the window include a kind drawn on the page
	 * host's port (a browser pane's chrome, the group chat, an extension's page,
	 * the Editor's status page), or whose extension's page is kept through a
	 * discard (`livePages.ts`).
	 */
	syncPageHosts(workspaceIds: readonly WorkspaceId[]): void {
		if (this.regions.sync("pageHost", workspaceIds)) this.arrangementChanged();
	}

	/** One per Workspace whose Editor is kept (`livePages.ts`), hidden or shown. */
	syncEditorViews(workspaceIds: readonly WorkspaceId[]): void {
		if (this.regions.sync("editor", workspaceIds)) this.arrangementChanged();
	}

	syncTrees(entries: readonly WorkspaceTree[]): void {
		if (sameJson(entries, this.trees)) return;
		this.trees = entries;
		this.arrangementChanged();
	}

	setPages(pages: { focused(): Electron.WebContents | undefined }): void {
		this.pages = pages;
	}

	onDocumentRestarted(listener: () => void): void {
		this.restarted.add(listener);
	}

	/**
	 * Whether a pane of the arrangement draws the tab, whether the window is shown
	 * or not.
	 */
	pageInView(pageId: PageId): boolean {
		if (this.window.isDestroyed()) return false;
		return windowRegions(this.layoutInput()).some(
			(child) =>
				child.visible &&
				child.identity.kind === "page" &&
				child.identity.page.id === pageId,
		);
	}

	/** By `regionKey`, as `pageInView` reads the arrangement. */
	regionInView(key: string): boolean {
		return (
			!this.window.isDestroyed() &&
			windowRegions(this.layoutInput()).some(
				(child) => child.visible && regionKey(child.identity) === key,
			)
		);
	}

	onContentFocused(changed: () => void): void {
		this.contentFocused = changed;
	}

	onRegionMoved(moved: () => void): void {
		this.regionMoved = moved;
	}

	/**
	 * The keys' surface from now on. Which pane of a tree is the focused one is
	 * not said here: its page asks for it (`pane focus`, `PageApp.tsx`).
	 */
	regionFocused(focus: ContentFocusWire): void {
		const region = focus.region;
		this.focused = documentRegionOf(region);
		if (this.focused !== "modal") this.under = this.focused;
		this.regionMoved();
		if (focus.placed) return;
		this.heldKeys.release();
		switch (region.kind) {
			case "agents":
			case "tree":
			case "page":
			case "editor":
				this.contentFocused();
				return;
			case "picker":
				this.modals.pressed();
				return;
			case "shell":
			case "sidebar":
				return;
		}
	}

	focusedRegion(): DocumentRegion {
		return this.focused;
	}

	/** Where a line or a key chosen in what is open now acts. */
	regionUnder(): DocumentRegion {
		return this.under;
	}

	/**
	 * Where the keyboard goes: to whatever is on screen, by `keyboardChild`, which
	 * no caller decides for itself.
	 *
	 * Window-level focus is not touched here: whether DevHub should come to the
	 * front has one answer, `raise`.
	 */
	focusSurface(): void {
		if (this.window.isDestroyed()) return;
		const identity = keyboardChild(this.layoutInput());
		const answer = JSON.stringify(identity);
		// The keys typed from now are that region's.
		if (answer !== this.keyboardAnswer && this.keyboardFollowed)
			this.heldKeys.placed(answer, identity.kind === "picker");
		this.keyboardAnswer = answer;
		this.keyboardPlaced = this.placement();
		changed(WINDOW_CALLS.onPlaceKeyboard);
		this.placeKeyboardIn();
	}

	private placement(): KeyboardPlacedWire {
		return {
			times: (this.keyboardPlaced?.times ?? 0) + 1,
			identity: keyboardChild(this.layoutInput()),
			sequence: this.heldKeys.sequence(),
		};
	}

	keyboardAsked(): KeyboardPlacedWire {
		if (!this.keyboardFollowed) {
			this.keyboardFollowed = true;
			this.takeKeysOwed();
			this.keyboardPlaced = this.placement();
		}
		return (this.keyboardPlaced ??= this.placement());
	}

	private gone(): boolean {
		return isQuitting() || this.window.isDestroyed();
	}

	private pageHasKeys(): boolean {
		return this.pages?.focused() !== undefined;
	}

	/**
	 * The document has somewhere to put the keyboard now. The window takes it
	 * unless the person has gone to another app since DevHub was started: macOS
	 * says so of the app; elsewhere no one tells an app that, and the window
	 * manager is asked, as for any window that comes up.
	 */
	private takeKeysOwed(): void {
		if (!this.keysOwed) return;
		this.keysOwed = false;
		if (this.gone()) return;
		if (!isWindowSeen(this.window)) return;
		if (process.platform === "darwin" && !devhubIsInFront()) return;
		if (electron.BrowserWindow.getFocusedWindow() !== null) return;
		this.window.focus();
	}

	/** `heldKeys.ts` says what became of the keys that waited. */
	onKeyboardNeverLanded(said: (what: NeverLanded) => void): void {
		this.neverLanded = said;
	}

	/**
	 * A key to what has the keys, the document or the browser page that holds
	 * them. Whether it is taken.
	 */
	holdKey(contents: Electron.WebContents, input: Electron.Input): boolean {
		if (
			contents !== this.window.webContents &&
			contents !== this.pages?.focused()
		)
			return false;
		return (
			this.heldKeys.hold(input) ||
			(input.type === "keyDown" && this.modals.dropsKeys())
		);
	}

	documentToTakeKeys(): void {
		// The window's own document is a frame with no parent.
		const inFrame =
			(this.window.webContents.focusedFrame?.parent ?? null) !== null;
		if (!this.pageHasKeys() && !inFrame) return;
		this.keysAsked?.();
		this.keysAsked = this.keyCommandBegan();
	}

	keyCommandBegan(): () => void {
		return this.keyboardFollowed ? this.heldKeys.began() : () => undefined;
	}

	keyboardLanded(sequence: number): void {
		this.heldKeys.landed(sequence);
	}

	/**
	 * A pass that moves nothing about where the keyboard goes never takes it out
	 * of wherever the person put it within the region.
	 */
	private placeKeyboardIfMoved(): void {
		if (this.window.isDestroyed()) return;
		if (
			JSON.stringify(keyboardChild(this.layoutInput())) === this.keyboardAnswer
		)
			return;
		this.focusSurface();
	}

	/**
	 * The one place in DevHub that calls `webContents.focus()`.
	 *
	 * On macOS that does not only move DOM focus: it makes the window key, which
	 * activates DevHub. And the window is asked to put the keyboard back far more
	 * often than anybody would want to be interrupted: by `setLayoutState`, which
	 * follows every projection change (an Agent ticking, a HEAD moving; measured
	 * on an idle instance, the window went to the background and DevHub called
	 * `focus()` 5 ms later), by the window's own `focus` event, by the last modal
	 * going. None is a person asking DevHub to come forward, so the keyboard is
	 * placed only within the window that already has the focus. Declining loses
	 * nothing: after a `raise` the window's `focus` event asks again.
	 */
	private placeKeyboardIn(): void {
		if (!this.mayMoveKeyboard()) return;
		// The document puts the keys in the page of the pane (`focusBrowserPage`).
		const holder = keyboardChild(this.layoutInput());
		if (
			holder?.kind === "page" &&
			holder.page.content.kind === "browser" &&
			this.pageHasKeys()
		)
			return;
		const contents = this.window.webContents;
		if (this.pageHasKeys() || !contents.isFocused()) contents.focus();
	}

	/** A browser page that had the keys is hidden or gone. */
	giveDocumentKeys(): void {
		if (this.mayMoveKeyboard())
			// Asked whatever `isFocused` says: while a page's view has the window's
			// keys, the document's web contents may still say it is focused.
			this.window.webContents.focus();
		this.documentHasKeys();
	}

	/** Those that waited go to it. */
	documentHasKeys(): void {
		const asked = this.keysAsked;
		this.keysAsked = undefined;
		asked?.();
	}

	/**
	 * The docked Web Inspector is a view onto these same contents in this same
	 * window, which the window's own focus cannot tell apart.
	 */
	mayMoveKeyboard(): boolean {
		if (this.window.isDestroyed()) return false;
		if (!this.window.isFocused()) return false;
		if (this.window.webContents.isDevToolsFocused()) return false;
		return true;
	}

	/**
	 * The one place DevHub brings its own window to the front. Raising is a
	 * person's decision, never the app's: it is called only from the paths that
	 * carry one.
	 *
	 * The keyboard is not placed here. The window's own `focus` event does that,
	 * once macOS has made it key: asking in the same tick as `focus()` asks before
	 * the activation has landed.
	 *
	 * Not once DevHub quits: a start that was quit has shown nothing yet, and
	 * nobody waits for a window coming up then.
	 */
	raise(): void {
		if (this.gone()) return;
		toFront(this.window);
		electron.app.focus({ steal: true });
	}

	/**
	 * What the person's own act asks or answers is here ("What the person asked
	 * for is in front of them", `docs/window-and-pages.md`). Called where such a
	 * thing is put up (`Modals`, `Notices.answer`, `CommandLine.open`) and by no
	 * command.
	 *
	 * `away`: what the system tells a person who is in another app by then; none
	 * for what can wait untold.
	 */
	comeForward(away?: AwayWords): void {
		if (this.cameForward() || away === undefined) return;
		setTimeout(() => {
			if (!this.cameForward()) this.waitsHere(away);
		}, NOTIFICATION_DEBOUNCE_MS);
	}

	private cameForward(): boolean {
		if (this.window.isDestroyed() || this.window.isFocused()) return true;
		if (!devhubIsInFront()) return false;
		this.raise();
		return true;
	}

	onWaitsHere(tell: (words: AwayWords) => void): void {
		this.waitsHere = tell;
	}

	/**
	 * macOS activated DevHub: the Dock icon, Cmd-Tab, `open -b`.
	 *
	 * Only a window that was put away needs anything. A click on the Settings
	 * window activates the application too when DevHub was not in front, and
	 * raising this one for it made Settings impossible to reach. macOS brings the
	 * clicked window forward, and on a Dock click every visible one.
	 */
	raiseFromAppActivation(): void {
		if (this.window.isDestroyed() || this.window.isVisible()) return;
		this.raise();
	}

	setLayoutState(state: LayoutState): void {
		const before = JSON.stringify(this.state);
		this.state = state;
		if (JSON.stringify(state) === before) return;
		this.arrangementChanged();
		this.focusSurface();
	}

	layoutState(): LayoutState {
		return this.state;
	}

	arrangement(): WindowArrangementWire {
		const mounted = (kind: RegionKind) =>
			this.regions
				.list(kind)
				.map((one) => ({ workspaceId: one.workspaceId, instance: one.id }));
		return {
			state: this.state,
			trees: this.trees,
			sides: mounted("pageHost"),
			editors: mounted("editor"),
		};
	}

	private inFront(): boolean {
		return !this.window.isDestroyed() && this.window.isFocused();
	}

	/**
	 * Tells the current answer at once, so that the reader starts in step with the
	 * window.
	 */
	onWindowFocusChanged(changed: (focused: boolean) => void): void {
		this.windowFocusChanged = changed;
		changed(this.inFront());
	}

	private arrangementChanged(): void {
		if (this.window.isDestroyed()) return;
		changed(WINDOW_CALLS.onWindowArrangement);
		this.placeKeyboardIfMoved();
	}

	private windowSize(): Size {
		if (this.window.isDestroyed()) return { width: 0, height: 0 };
		const [width, height] = this.window.getContentSize();
		return { width, height };
	}

	private layoutInput(): LayoutInput {
		return {
			windowSize: this.windowSize(),
			state: this.state,
			picker: this.modals.isAsking(),
			trees: this.trees,
			editors: this.regions.list("editor").map((one) => one.workspaceId),
		};
	}
}

let current: ShellWindow | undefined;

export function createShellWindow(
	preloadPath: string,
	pageUrl: string,
	palette: ShellPalette | undefined,
	titleBar: TitleBarMode,
	place: WindowPlace,
): ShellWindow {
	if (current) {
		throw new Error("the App Shell window already exists");
	}
	current = new ShellWindow(
		preloadPath,
		pageUrl,
		palette,
		titleBar,
		place.opening(),
	);
	place.follow(current.window);
	return current;
}

/** Nothing once the window is gone. */
export function toDocument(channel: string, ...args: unknown[]): void {
	shellWindow().document.send(channel, ...args);
}

export function shellWindow(): ShellWindow {
	if (!current) {
		throw new Error("the App Shell window has not been created yet");
	}
	return current;
}

/**
 * For what another process asks at any moment of the start (`second-instance`),
 * which may come before the window.
 */
export function shellWindowIfCreated(): ShellWindow | undefined {
	return current;
}

/**
 * None once the window is gone. Asked before the window was made it throws, as
 * `shellWindow` does: that is an order of startup gone wrong, not a state.
 */
export function shellDocument(): Electron.WebContents | undefined {
	const { window } = shellWindow();
	if (window.isDestroyed()) return undefined;
	const contents = window.webContents;
	return contents.isDestroyed() ? undefined : contents;
}
