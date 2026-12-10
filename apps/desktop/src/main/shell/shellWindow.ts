/**
 * The one real window DevHub has, and the one owner of what is in it.
 *
 * It shows the App Shell page — sidebar, titlebar, agents — and hosts every
 * other part of DevHub as a `WebContentsView` child: one editor area per
 * Workspace, the notices, the questions. All of them are equal children. Where
 * each one goes is not decided here: it is `windowLayout()`'s answer, a pure
 * function of the projection, the window's size and the two appearance
 * settings that move the chrome, and this class is what applies that answer to
 * Electron and what keeps the one piece of state it needs (`LayoutState`).
 *
 * The page reports nothing about geometry. It used to measure the hole it
 * leaves for the editor and send the rectangle back, which made main's idea
 * of the layout a page's idea of the layout, one frame late, and made a window
 * resize a round trip through a renderer. The page is now *given* the hole.
 */

import { afterFirstTerminal } from "./launchMilestones.js";
import { join } from "node:path";
import { electron } from "../electron.js";
import { sendLinksToTheBrowser } from "./externalLinks.js";
import {
	keyboardChild,
	movesStalePicture,
	SEAM_NAMES,
	seamGrabs,
	stagingRect,
	terminalExtent,
	terminalSeam,
	terminalStacked,
	sidebarOverlayHolds,
	sidebarRect,
	surfaceRect,
	trafficLightPosition,
	windowLayout,
	workbenchRect,
	type ChildIdentity,
	type LayoutChild,
	type LayoutInput,
	type LayoutState,
	type PopupPage,
	type SeamName,
} from "./windowLayout.js";
import { SeamGrabView } from "./seamGrab.js";
import { POPUP_PAGES, popupPageOf } from "./popupPages.js";
import type { TitleBarMode } from "../../model/config.js";
import {
	CHANNELS,
	LAYOUT_SETTLE_TIMEOUT_MS,
	type SidebarAreaWire,
	type SidebarPointerWire,
	type WorkbenchAreaWire,
} from "../../ipc/contract.js";
import { WINDOW_TITLES, type ShellWindowKind } from "../../ipc/windowTitles.js";
import { ChromeView } from "./chromeView.js";
import { menuBarOptions } from "./menuBar.js";
import { supervisePage } from "./pageRecovery.js";
import { isQuitting } from "./lifecycle.js";
import { PickerView } from "./pickerView.js";
import { ToastsView } from "./toastsView.js";
import { TooltipView } from "./tooltipView.js";
import { shellThemeIfInstalled } from "./shellTheme.js";
import { scrimColor, type ShellPalette } from "../../ipc/palette.js";
import {
	workspaceOfTerminalPage,
	workspaceTerminalPageId,
} from "../../ipc/terminal.js";

/**
 * A view about to be shown at a size it does not have: made a moment ago
 * (its bounds are the empty rectangle a new view starts with) and never sized
 * while hidden. Shown as it is, it would be laid out from that rectangle to
 * its place in the frames that follow, which on the Mac reads as the page
 * growing out of the top-left corner (#161).
 */
function firstShownAt(
	view: ChromeView,
	target: { readonly width: number; readonly height: number },
): boolean {
	if (view.isVisible()) return false;
	const now = view.bounds() as Electron.Rectangle | undefined;
	return (
		now === undefined ||
		now.width !== target.width ||
		now.height !== target.height
	);
}

/** How long a staged view waits for its page (`LAYOUT_SETTLE_TIMEOUT_MS`). */
const SETTLE_TIMEOUT_MS = LAYOUT_SETTLE_TIMEOUT_MS;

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
			sandbox: false,
			contextIsolation: true,
			nodeIntegration: false,
		},
	};
}

/** Which of the content area's views took the keyboard by itself. */
export type ContentFocus =
	| { readonly kind: "editor" }
	| { readonly kind: "agents" }
	/** The right area's own page, or its browser's page, by Workspace. */
	| {
			readonly kind: "side";
			readonly workspaceId: string;
			readonly part: "chrome" | "page";
	  };

/**
 * What the window needs of the Workspaces' browsers (`main/browser/`): to
 * lay a browser's tab in front into the window, and its contents for the
 * keyboard. The browser's views are its own; the window only places them.
 */
export interface BrowserPagesPort {
	place(
		workspaceId: string,
		window: Electron.BrowserWindow,
		rect: Electron.Rectangle,
		visible: boolean,
	): void;
	contents(workspaceId: string): Electron.WebContents | undefined;
	/** A right area's page went: its browser's tab leaves the window too. */
	unplace(workspaceId: string, window: Electron.BrowserWindow): void;
}

/**
 * The longest the pages nothing on screen needs at launch wait for the ones
 * it does (`ShellWindow.openPage`).
 */
const LATER_PAGES_MS = 2_000;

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

	/** Whether a chord's prefix is armed; see `chordArmedChanged`. */
	private chordArmed = false;
	/** A keyboard move held on this window's own page until the chord ends. */
	private keyboardWaitsForChord = false;
	/** `keyboardChild`'s answer as of the last `layout()`. */
	private keyboardAnswer: string | undefined;
	/**
	 * Content views held off the window at the size they are about to have,
	 * until their page says it has drawn at that size (`settleLayout`).
	 *
	 * A view moved and resized at once is drawn with its old picture at its
	 * new place until its page catches up (`movesStalePicture`): the Sidebar
	 * collapsing showed the conversation 209px off for up to three frames.
	 * So a change of arrangement does it in two steps that are each exact:
	 * the view is resized where nothing of it shows (`stagingRect`), and once
	 * its page has drawn at that size it is moved, at that size, to its place.
	 * In between its place shows the window's own page under it — the
	 * content area's empty ground, never a picture in the wrong place.
	 */
	private readonly staged = new Map<
		ChromeView,
		{ readonly token: number; readonly width: number; readonly height: number }
	>();
	private settleTokens = 0;
	/**
	 * What the arrangement is, as the model says.
	 *
	 * The only mutable input to the layout that is not the window's own size.
	 * It is pushed in whole by whoever holds the projection
	 * (`AppController.publishLayoutState`), so there is no half of it that can
	 * be updated without the other.
	 */
	private state: LayoutState = {
		titleBar: "shown",
		density: "compact",
		sidebar: { width: 248, collapsed: false },
		surface: { kind: "none" },
		// Nothing is on screen yet, so this is the answer that resolves to the
		// window's own page: there is no editor for it to name.
		keyboard: "editor",
	};

	/**
	 * The layer every DevHub modal is drawn on.
	 *
	 * It belongs to the window rather than to any page because it is a fact
	 * about the window's child list: a later child paints on top, and being
	 * over every view of the content is the whole of what makes a modal a
	 * modal here. Only the notices and the tooltip are over it.
	 */
	/**
	 * The chrome children this window has beside its editor areas.
	 *
	 * All four are built here, at startup, and never destroyed. Ordering is
	 * what `layout()` establishes and it is fixed: the Sidebar, every
	 * editor area, the Agents, then `picker`, then `toasts` — a question is
	 * above the thing it is about, and a notice is above the question, so it
	 * is never missed for a sheet being up (`docs/rendering-layers.md`, "One
	 * stacking order").
	 *
	 * `sidebar` and `agents` are `ChromeView`s rather than layers: they are
	 * always in the window and the only thing that moves is their rectangle
	 * and whether they are drawn. See `chromeView.ts`.
	 */
	readonly sidebar: ChromeView;
	readonly agents: ChromeView;
	/**
	 * The GUI Agents' conversations: a page of its own beside `agents`,
	 * laid where it is, so a transcript being drawn has a renderer of its own
	 * and the terminal Agents' keys never wait for it. It has the Agents
	 * page's preload — the same bridge, the conversation half of it used.
	 */
	readonly conversations: ChromeView;
	readonly toasts: ToastsView;
	readonly picker: PickerView;
	readonly tooltip: TooltipView;
	/** The dividers' grab layers, one per seam (`seamGrab.ts`). */
	private readonly seamGrabViews = new Map<SeamName, SeamGrabView>();
	/**
	 * Told when the window came forward or went away.
	 *
	 * The model needs this and cannot see it: a `WebContentsView` keeps its DOM
	 * focus while the window behind it is deactivated, so no page in this window
	 * can tell whether the person is in front of it. It is a fact only main
	 * holds, and this is how it leaves.
	 */
	private windowFocusChanged: (focused: boolean) => void = () => undefined;
	/**
	 * Told when one of the content area's views took the keyboard by itself —
	 * a click into a terminal pane, into the editor, into the Agent — so the
	 * model can know which pane `Cmd+Q X` and `Cmd+Q O` start from. See
	 * `AppController.paneFocused`.
	 */
	private contentFocused: (pane: ContentFocus) => void = () => undefined;
	/**
	 * One right-area page per Workspace whose area has been shown
	 * (`side.html#<workspace id>`): its tab strip, its browser's toolbar and
	 * what the browser says. Made and ended by `syncSideViews`.
	 */
	private readonly sideViews = new Map<string, ChromeView>();
	/**
	 * One Editor page per Workspace whose エディタ was shown most recently
	 * (`editor.html#<workspace id>`, `docs/editor.md` "Pages kept"). Made and
	 * ended by `syncEditorViews` as `main/shell/editorPages.ts` decides; kept,
	 * hidden, while it lives, so its buffers and windows are there when the
	 * tab comes back, and made again from hot exit once it was discarded.
	 */
	private readonly editorViews = new Map<string, ChromeView>();
	private readonly editorPreload: string;
	private browserPages: BrowserPagesPort | undefined;
	/**
	 * The Orchestrator's board, not its GUI Agent's conversation beside it,
	 * is what took the keyboard last: the two are one half of the content
	 * area drawn by two views (`LayoutState.conversation`), and the keys go
	 * back where the person put them.
	 */
	private onBoard = false;
	/**
	 * The Workspaces' terminals: one terminal page per Workspace whose
	 * terminal has been shown, by its editor key — `pane.html#ws:<workspace
	 * id>`, the Workspace's `ws-` tmux session. Made and ended by
	 * `syncEditorTerminals`; kept, hidden, while another Workspace is shown,
	 * so coming back finds it attached, with its scrollback.
	 */
	private readonly editorTerminals = new Map<string, ChromeView>();
	/** Each editor terminal's page id (`ws:<workspace id>`), by the same editor key. */
	private readonly editorTerminalIds = new Map<string, string>();
	/** Where the pages are served from, for the terminal panes made later. */
	private readonly pageBase: string;
	private readonly panePreload: string;
	private readonly sidePreload: string;

	/**
	 * The App Shell page's URL, held until `openPage` runs it.
	 *
	 * Creating the window and running its pages are two facts, not one. The
	 * window has to exist early — the controller is built around it, and it
	 * paints in the restored palette while the rest of startup happens — but a
	 * page starts asking the moment it mounts (the Agents page for every
	 * running Agent's terminal), and a request that arrives before the handler
	 * that answers it is a pane reporting a failure that never happened. So
	 * the pages are run by whoever finished the things they will ask for; see
	 * `bootstrapShell`. *Every* page in the window: this used to hold back the
	 * App Shell page alone, while its children ran from their constructors, so
	 * an Agent restored at launch attached before the terminal handlers
	 * existed and came back disconnected.
	 */
	private readonly pageUrl: string;
	private pageOpened = false;

	constructor(
		preloadDirectory: string,
		pageUrl: string,
		palette: ShellPalette | undefined,
		titleBar: TitleBarMode,
	) {
		this.titleBar = titleBar;
		this.state = { ...this.state, titleBar };
		// One preload per page, named after the page. What a page can spell is
		// what its own preload exposes and nothing else — see
		// `ipc/contract.ts`, where each page's bridge is an interface of its
		// own, and `preload/bridge.ts`, which is shared as source rather than
		// as a file because a sandboxed preload cannot `require` a chunk.
		const preloadFor = (page: ShellWindowKind) =>
			join(preloadDirectory, `${page}.js`);
		this.window = new electron.BrowserWindow(
			shellWindowOptions(preloadFor("shell"), palette),
		);

		sendLinksToTheBrowser(this.window.webContents);

		// Every child page is a file beside the App Shell page's own, served by
		// the same scheme out of the same directory. One entry each, and no
		// `?window=` role for either: which page a view is showing is decided
		// by which page main loads into it.
		const pageBase = pageUrl.slice(0, pageUrl.lastIndexOf("/"));
		this.pageBase = pageBase;
		this.panePreload = preloadFor("pane");
		this.sidePreload = preloadFor("side");
		this.editorPreload = preloadFor("editor");

		// DevHub names this window, and only DevHub. Electron hands a page's
		// `document.title` to its window by default, which would let the
		// window's own page — which has no idea what is on screen — overwrite
		// a name that says which Workspace and which file are being worked on.
		this.window.on("page-title-updated", (event) => {
			event.preventDefault();
		});

		// Built before anything can ask for them, and their pages run with the
		// window's own in `openPage`. Creation used to be the first modal's
		// job, and the first modal of a session was drawn on a page that had
		// not run yet.
		this.sidebar = new ChromeView(
			preloadFor("sidebar"),
			`${pageBase}/sidebar.html`,
		);
		this.sidebar.adopt(this.window);
		this.agents = new ChromeView(
			preloadFor("agents"),
			`${pageBase}/agents.html`,
		);
		this.agents.adopt(this.window);
		this.agents.contents()?.on("focus", () => {
			if (this.state.conversation === "beside-board") this.onBoard = true;
			this.contentFocused({ kind: "agents" });
		});
		this.conversations = new ChromeView(
			preloadFor("agents"),
			`${pageBase}/conversations.html`,
		);
		this.conversations.adopt(this.window);
		// The same half of the content area as the Agents view: the Agent.
		this.conversations.contents()?.on("focus", () => {
			this.onBoard = false;
			this.contentFocused({ kind: "agents" });
		});
		this.toasts = new ToastsView(
			preloadFor("toasts"),
			`${pageBase}/toasts.html`,
		);
		this.toasts.adopt({
			window: this.window,
			sizeChanged: () => {
				this.layout();
			},
			focusSurface: () => this.focusSurface(),
		});
		// Built at startup like every other child, and never lazily. A tooltip
		// is asked for at the moment a pointer stops moving; a view created
		// then would have a page still loading when the sentence arrived, and
		// the first tooltip of a session would be the one that did not appear.
		this.tooltip = new TooltipView(
			preloadFor("tooltip"),
			`${pageBase}/tooltip.html`,
		);
		this.tooltip.adopt({
			window: this.window,
			tooltipChanged: () => {
				this.layout();
			},
		});
		for (const seam of SEAM_NAMES) {
			const grab = new SeamGrabView();
			grab.adopt({
				window: this.window,
				target: (owner) => {
					if (owner === "shell")
						return { contents: this.window.webContents, x: 0, y: 0 };
					const contents = this.agents.contents();
					if (contents === undefined) return undefined;
					const at = this.agents.bounds();
					return { contents, x: at.x, y: at.y };
				},
				released: () => {
					this.layout();
					this.focusSurface();
				},
			});
			this.seamGrabViews.set(seam, grab);
		}
		this.picker = new PickerView(
			preloadFor("picker"),
			`${pageBase}/picker.html`,
		);
		this.picker.adopt({
			window: this.window,
			focusSurface: () => this.focusSurface(),
			focusModal: (contents) => this.focusModal(contents),
			modalsChanged: () => {
				// A question coming up takes the tooltip down, and it has to be
				// said here rather than left to the pointer. The Sidebar hides
				// its tooltip when the pointer leaves the row, which covers a
				// question opened by clicking something — but a question opened
				// from the keyboard, with the pointer still resting on a row,
				// leaves the pointer exactly where it was. Measured: the
				// tooltip stayed up and stood over the sheet.
				//
				// So it is the window's rule, decided where the modal set is
				// known, and it is one direction only: a tooltip is about a row
				// behind a modal the person has to answer first, which makes it
				// a sentence about something they cannot act on.
				this.tooltip.hide();
				this.layout();
			},
		});

		// A renderer gone or hung is reloaded, not left white. See
		// `pageRecovery.ts`.
		for (const [name, contents] of [
			["shell", this.window.webContents],
			["sidebar", this.sidebar.contents()],
			["agents", this.agents.contents()],
			["conversations", this.conversations.contents()],
			["toasts", this.toasts.contents()],
			["tooltip", this.tooltip.contents()],
			["questions", this.picker.contents()],
		] as const) {
			supervisePage(contents, name, isQuitting);
		}
		for (const contents of [
			this.window.webContents,
			this.sidebar.contents(),
			this.agents.contents(),
			this.conversations.contents(),
		]) {
			this.keyboardFollowsLoad(contents);
		}
		this.keyboardLeavesSidebarAfterPointer(this.sidebar.contents());

		this.pageUrl = pageUrl;
		this.window.once("ready-to-show", () => this.window.show());
		this.window.on("resize", () => this.layout());
		// Light or dark, or Reduce Transparency, changing under a question
		// changes its dim. See `scrim`.
		const appearanceChanged = (): void => {
			this.layout();
		};
		electron.nativeTheme.on("updated", appearanceChanged);
		this.window.once("closed", () => {
			electron.nativeTheme.off("updated", appearanceChanged);
		});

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
		// hides, keeping its views, and comes back exactly as it was.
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

	/**
	 * Runs every page in the window: its own and each child's, together.
	 * Calling it twice is a bug, not a reload.
	 */
	openPage(): void {
		if (this.pageOpened) {
			throw new Error("the App Shell page has already been opened");
		}
		this.pageOpened = true;
		// What the window shows first runs first: its own page, the sidebar,
		// the terminals and whichever content view the layout shows. Every
		// page starting at once had each of ten renderers loading and parsing
		// on the same cores, and the terminal the person is waiting for
		// painted last of all (about 0.6 s of a launch's 2.5 s, more on a slow
		// machine). The rest — the layers, which draw nothing until they are
		// asked to, and a content view not on screen — run once the first
		// terminal is drawn (or, with none on screen, once those have
		// loaded), or after `LATER_PAGES_MS` at most. Each of them takes what
		// it is to draw when its page has loaded (`did-finish-load`), as it
		// did when they all loaded together.
		const shown = new Set(
			windowLayout(this.layoutInput())
				.filter((child) => child.visible)
				.map((child) => child.identity.kind),
		);
		const first: {
			openPage(): void;
			contents(): Electron.WebContents | undefined;
		}[] = [this.sidebar, ...this.editorTerminals.values()];
		const later: { openPage(): void }[] = [
			this.toasts,
			this.tooltip,
			this.picker,
			...this.seamGrabViews.values(),
		];
		(shown.has("agents") ? first : later).push(this.agents);
		(shown.has("conversations") ? first : later).push(this.conversations);
		void this.window.loadURL(this.pageUrl);
		for (const view of first) view.openPage();
		let opened = false;
		const openLater = () => {
			if (opened || this.window.isDestroyed()) return;
			opened = true;
			for (const view of later) view.openPage();
		};
		if (this.editorTerminals.size > 0) {
			// A terminal on screen: they wait for it to be drawn, its attach
			// being the busiest part of a launch (tmux, the pty host).
			afterFirstTerminal(openLater, LATER_PAGES_MS);
		} else {
			const timer = setTimeout(openLater, LATER_PAGES_MS);
			const loading = [
				this.window.webContents,
				...first.map((view) => view.contents()),
			].filter(
				(contents): contents is Electron.WebContents => contents !== undefined,
			);
			let waiting = loading.length;
			for (const contents of loading) {
				contents.once("did-finish-load", () => {
					waiting -= 1;
					if (waiting > 0) return;
					clearTimeout(timer);
					openLater();
				});
			}
		}
		// A sheet is modal: any other contents of this window taking the
		// keyboard while one stands — a renderer focusing itself, which no
		// gate in main sees — gives it straight back. See
		// `PickerView.reclaimFrom`.
		for (const contents of [
			this.window.webContents,
			this.sidebar.contents(),
			this.agents.contents(),
			this.conversations.contents(),
			this.toasts.contents(),
			this.tooltip.contents(),
		]) {
			contents?.on("focus", () => this.picker.reclaimFrom(contents));
		}
	}

	/**
	 * Wear a palette that arrived after the window was created.
	 *
	 * Only the window itself: the pages are told over IPC and set the same
	 * variables the page was served with. This is the frame around them — the
	 * colour behind a resize, and the material that must be gone once there is
	 * a theme to follow.
	 */
	applyPalette(palette: ShellPalette): void {
		if (this.window.isDestroyed()) return;
		this.window.setVibrancy(null);
		this.window.setBackgroundColor(palette.canvas);
		// The questions' dim follows the palette's half; see `scrim`.
		this.layout();
	}

	//#region the terminal panes

	/**
	 * A terminal page (`pane.html#<id>`): an Agent's terminal, or a
	 * Workspace's (`ws:<id>`). A click into it is `focus` taking the
	 * keyboard.
	 */
	private terminalPage(id: string, focus: ContentFocus): ChromeView {
		// Which terminal the page shows is its fragment: one page, one
		// entry, one preload, and an instance named the way a URL names
		// a place in a document.
		const view = new ChromeView(
			this.panePreload,
			`${this.pageBase}/pane.html#${encodeURIComponent(id)}`,
		);
		view.adopt(this.window);
		const contents = view.contents();
		supervisePage(contents, `terminal:${id}`, isQuitting);
		this.keyboardFollowsLoad(contents);
		contents?.on("focus", () => {
			this.picker.reclaimFrom(contents);
			this.contentFocused(focus);
		});
		return view;
	}

	/**
	 * Make the right-area page for every Workspace that has one, and end the
	 * ones whose Workspace has gone. Kept like a terminal's view, so coming
	 * back to a Workspace finds its strip and its toolbar where they were.
	 */
	syncSideViews(workspaceIds: readonly string[]): void {
		if (this.window.isDestroyed()) return;
		const wanted = new Set(workspaceIds);
		let changed = false;
		for (const [id, view] of [...this.sideViews]) {
			if (wanted.has(id)) continue;
			this.sideViews.delete(id);
			this.browserPages?.unplace(id, this.window);
			view.dispose(this.window);
			changed = true;
		}
		for (const id of workspaceIds) {
			if (this.sideViews.has(id)) continue;
			const view = new ChromeView(
				this.sidePreload,
				`${this.pageBase}/side.html#${encodeURIComponent(id)}`,
			);
			view.adopt(this.window);
			const contents = view.contents();
			supervisePage(contents, `side:${id}`, isQuitting);
			this.keyboardFollowsLoad(contents);
			contents?.on("focus", () => {
				this.picker.reclaimFrom(contents);
				// Only a click puts the keys in the strip or the toolbar. This
				// page is also where main puts them while the page they belong
				// to is not there yet — a Workspace's Editor made for the file
				// `devhub FILE` opens, a terminal still coming up
				// (`keyboardChild`'s "the area's own page") — and that focus,
				// reported as the person's, made the strip where the keys stay:
				// when the Editor arrived it did not get them, and what was
				// typed next went to the strip's tab buttons
				// (statiolake/project-items#184).
				if (this.focusTarget() === contents) return;
				this.contentFocused({ kind: "side", workspaceId: id, part: "chrome" });
			});
			this.sideViews.set(id, view);
			if (this.pageOpened) view.openPage();
			changed = true;
		}
		if (changed) this.layout();
	}

	/**
	 * Make the Editor page for every Workspace whose エディタ tab has been
	 * shown, and end the ones whose Workspace has gone.
	 */
	syncEditorViews(workspaceIds: readonly string[]): void {
		if (this.window.isDestroyed()) return;
		const wanted = new Set(workspaceIds);
		let changed = false;
		for (const [id, view] of [...this.editorViews]) {
			if (wanted.has(id)) continue;
			this.editorViews.delete(id);
			view.dispose(this.window);
			changed = true;
		}
		for (const id of workspaceIds) {
			if (this.editorViews.has(id)) continue;
			const view = new ChromeView(
				this.editorPreload,
				`${this.pageBase}/editor.html#${encodeURIComponent(id)}`,
			);
			view.adopt(this.window);
			const contents = view.contents();
			supervisePage(contents, `editor:${id}`, isQuitting);
			this.keyboardFollowsLoad(contents);
			contents?.on("focus", () => {
				this.picker.reclaimFrom(contents);
				this.contentFocused({ kind: "side", workspaceId: id, part: "page" });
			});
			this.editorViews.set(id, view);
			if (this.pageOpened) view.openPage();
			changed = true;
		}
		if (changed) this.layout();
	}

	/** Every Editor page, to tell the theme. */
	editorPageContents(): readonly Electron.WebContents[] {
		return [...this.editorViews.values()]
			.map((view) => view.contents())
			.filter((one): one is Electron.WebContents => one !== undefined);
	}

	/** Which Workspace's Editor page this is, if it is one. */
	editorOf(contents: Electron.WebContents): string | undefined {
		for (const [id, view] of this.editorViews) {
			if (view.contents() === contents) return id;
		}
		return undefined;
	}

	/** The right-area page of one Workspace, for the audiences that tell it things. */
	/** The Workspaces whose right area has a page. */
	sideWorkspaces(): readonly string[] {
		return [...this.sideViews.keys()];
	}

	/** Every right area's page, for the palette (`chromeAudience`). */
	sidePageContents(): readonly Electron.WebContents[] {
		return [...this.sideViews.values()]
			.map((view) => view.contents())
			.filter((one): one is Electron.WebContents => one !== undefined);
	}

	sideContents(workspaceId: string): Electron.WebContents | undefined {
		return this.sideViews.get(workspaceId)?.contents();
	}

	/** Which Workspace's right-area page this is, if it is one. */
	sideOf(contents: Electron.WebContents): string | undefined {
		for (const [id, view] of this.sideViews) {
			if (view.contents() === contents) return id;
		}
		return undefined;
	}

	/**
	 * The Workspace whose page `contents` is: its right area's (`sideOf`), or
	 * its terminal's (the editor area's page). A link clicked in one is that
	 * Workspace's (`linkWorkspace`).
	 */
	workspaceOfPage(contents: Electron.WebContents): string | undefined {
		const side = this.sideOf(contents);
		if (side !== undefined) return side;
		for (const [key, view] of this.editorTerminals) {
			if (view.contents() !== contents) continue;
			const id = this.editorTerminalIds.get(key);
			return id === undefined ? undefined : workspaceOfTerminalPage(id);
		}
		return undefined;
	}

	/** Who places the browsers' pages: the browser host, once it is up. */
	setBrowserPages(port: BrowserPagesPort): void {
		this.browserPages = port;
		this.layout();
	}

	/** The browser page of a Workspace took the keyboard by a click. */
	browserPageFocused(workspaceId: string): void {
		this.contentFocused({ kind: "side", workspaceId, part: "page" });
	}

	/**
	 * Make the terminal page for every Workspace whose terminal has been
	 * shown, and end the ones whose Workspace has gone.
	 *
	 * Kept, like an Agent terminal's view, so that coming back to a Workspace
	 * finds its terminal attached and where it was rather than reattaching and
	 * reflowing. A click into one is the editor half taking the keyboard.
	 */
	syncEditorTerminals(
		entries: readonly {
			readonly editorKey: string;
			readonly workspaceId: string;
		}[],
	): void {
		if (this.window.isDestroyed()) return;
		const wanted = new Map(
			entries.map((entry) => [entry.editorKey, entry.workspaceId]),
		);
		let changed = false;
		for (const [key, view] of [...this.editorTerminals]) {
			if (wanted.has(key)) continue;
			this.editorTerminals.delete(key);
			this.editorTerminalIds.delete(key);
			view.dispose(this.window);
			changed = true;
		}
		for (const [key, workspaceId] of wanted) {
			if (this.editorTerminals.has(key)) continue;
			const id = workspaceTerminalPageId(workspaceId);
			const view = this.terminalPage(id, { kind: "editor" });
			this.editorTerminals.set(key, view);
			this.editorTerminalIds.set(key, id);
			if (this.pageOpened) view.openPage();
			changed = true;
		}
		if (changed) this.layout();
	}

	/** Every terminal pane's page, for the audiences that tell pages things. */
	paneTerminalContents(): readonly Electron.WebContents[] {
		const all: Electron.WebContents[] = [];
		for (const view of [...this.editorTerminals.values()]) {
			const contents = view.contents();
			if (contents) all.push(contents);
		}
		return all;
	}

	/** Register the one reader of "a pane took the keyboard by itself". */
	onContentFocused(changed: (pane: ContentFocus) => void): void {
		this.contentFocused = changed;
	}

	/**
	 * Register the one reader of "the Sidebar's page started over": a reload,
	 * or its renderer gone. Whatever that page was holding — the floating
	 * Sidebar's widened view, above all — went with it, and a view left wide
	 * over the editor by a page that no longer knows it is would take the
	 * editor's clicks for nothing.
	 */
	onSidebarRestarted(restarted: () => void): void {
		const contents = this.sidebar.contents();
		if (!contents) return;
		contents.on("did-start-loading", restarted);
		contents.on("render-process-gone", restarted);
	}

	/**
	 * The same for the pages that draw popups: a popup a page had open, with
	 * its view lifted over the content for it, went with the page.
	 */
	onPopupPageRestarted(restarted: (page: PopupPage) => void): void {
		for (const page of POPUP_PAGES) {
			const contents = this.popupPageView(page).contents();
			if (!contents) continue;
			contents.on("did-start-loading", () => restarted(page));
			contents.on("render-process-gone", () => restarted(page));
		}
	}

	/** Which page that draws popups `sender` is; throws for any other. */
	popupPageOf(sender: Electron.WebContents): PopupPage {
		return popupPageOf(sender, {
			agents: this.agents.contents(),
			conversations: this.conversations.contents(),
		});
	}

	private popupPageView(page: PopupPage): ChromeView {
		return page === "agents" ? this.agents : this.conversations;
	}

	//#endregion

	/**
	 * Where the keyboard goes: to whatever is on screen.
	 *
	 * This window holds several web contents over one rectangle — the App Shell
	 * page, one `WebContentsView` per editor area — and hiding a view does not
	 * take the keyboard away from it. So a switch away from the Editor used to
	 * leave focus inside an editor nobody could see: typing went into an
	 * invisible editor, the terminal underneath never received a key, and the
	 * chord layer's `before-input-event` was listening on contents the window
	 * was no longer delivering to. That is why a chord could not be used twice
	 * in a row — the first one moved the surface and left focus nowhere usable,
	 * and the second had nothing to arrive at.
	 *
	 * It is deliberately not the caller's decision. `focusTarget` already
	 * answers "what is on screen" for the modal layer, and every caller asking
	 * that question separately is how the two got to disagree. So focus is a
	 * function of the same state the layout is a function of, moved by the two
	 * calls that change it (`reveal`, `setNativeSurfaceVisible`) and by nothing
	 * else.
	 *
	 * Window-level focus is not touched here, and cannot be: `placeKeyboardIn`
	 * declines outright while any other window is in front. Whether DevHub
	 * should come to the front is a different question with one answer,
	 * `raise`, and only the paths that carry a person's intent ask it.
	 */
	focusSurface(): void {
		if (this.window.isDestroyed()) return;
		this.placeTheKeyboard();
	}

	/** The half of `focusSurface` that actually moves the keyboard. */
	private placeTheKeyboard(): void {
		// A modal owns the keyboard for as long as it stands; it is on top of
		// everything this method can see, and taking focus out of it would leave
		// a dialog on screen that no key reaches. This is a question about
		// *which* contents, not about whether DevHub may take the front, which
		// is why it is here and not in `mayPlaceTheKeyboard` — the modal layer
		// places its own keyboard through the same gate.
		//
		// It is placed *in* the layer rather than left alone. Standing aside
		// read as "the modal already has it", and that was not the same fact:
		// coming back to DevHub with a sheet standing arrives here through the
		// window's `focus` event, macOS having restored the keyboard to
		// whatever held it before — measured, the App Shell page — and standing
		// aside left the sheet on screen with the keys going behind it.
		if (this.picker.isPresent()) {
			const modal = this.picker.contents();
			if (modal) this.placeKeyboardIn(modal);
			return;
		}
		this.placeKeyboardIn(this.focusTarget());
	}

	/**
	 * Move the keyboard into one of this window's contents — the one gate, and
	 * the only place in DevHub that calls `webContents.focus()`.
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
	 * - `PickerView.place`, when the last sheet goes.
	 *
	 * Not one of those is a person asking DevHub to come forward. So none of
	 * them may: the keyboard is placed *within the window that already has
	 * focus*, and while anything else is in front — another app, the Settings
	 * window, an undocked Web Inspector — this does nothing at all. The one
	 * way DevHub comes forward is `raise`, and after a raise the window's own
	 * `focus` event asks this again, which is what makes declining safe rather
	 * than lossy.
	 *
	 * This subsumes two guards written for single symptoms of it. The Settings
	 * window (`4a260bf`) is somebody else's window and is now covered by being
	 * somebody else's window. An undocked Web Inspector is a window too. The
	 * *docked* inspector is the one case the window's own focus cannot
	 * distinguish — it is a view onto these same contents in this same
	 * window — so it keeps a line of its own.
	 */
	private placeKeyboardIn(contents: Electron.WebContents): void {
		if (!this.mayPlaceTheKeyboard()) return;
		if (
			this.chordArmed &&
			contents !== this.window.webContents &&
			!contents.isFocused()
		) {
			// Mid-chord, the keyboard goes nowhere but this window's own page,
			// and the move it stood for waits for the chord to end. See
			// `chordArmedChanged`.
			this.keyboardWaitsForChord = true;
			this.window.webContents.focus();
			return;
		}
		contents.focus();
	}

	/**
	 * The chord prefix was armed or has stopped being (`keyboard.ts`).
	 *
	 * After the prefix the next stroke is DevHub's, and DevHub only sees a
	 * stroke that arrives in a web contents (`before-input-event`). So while
	 * the prefix is armed the keyboard stays where it is — where the prefix
	 * was just seen — or, if DevHub has to move it (the view that had it is
	 * being replaced, or one chosen before it existed is arriving), it goes to
	 * this window's own page, which is always there and never swapped. A page
	 * still loading cannot take a key. The move it stood for is made when the
	 * chord ends, after its command has run.
	 */
	chordArmedChanged(armed: boolean): void {
		this.chordArmed = armed;
		if (armed || !this.keyboardWaitsForChord) return;
		this.keyboardWaitsForChord = false;
		this.focusSurface();
	}

	/**
	 * Place the keyboard again when `contents` has loaded its page, if that
	 * page is where the keys belong.
	 *
	 * A page made on demand — a Workspace's Editor the first time its tab is
	 * shown, and again after its renderer was discarded (`editorPages.ts`),
	 * a right area's page, a terminal — is chosen as the keyboard's place
	 * before it has a document: the view arriving changes `keyboardChild`'s
	 * answer, and `layout` puts the keys there at once, while the page has
	 * only started loading. On macOS that focus does not survive the page's
	 * first commit (the view is made with `focusOnNavigation: false`, and
	 * there is no rendered view yet to make first responder), so the keys
	 * went nowhere and `Cmd+Q Cmd+E` had to be pressed a second time, once
	 * the page was there to take them. So the keyboard follows the page's
	 * load too: when it has loaded, and it is still the answer, it is asked
	 * again — the same answer, at the moment the page can hold it.
	 */
	private keyboardFollowsLoad(
		contents: Electron.WebContents | undefined,
	): void {
		contents?.on("did-finish-load", () => {
			if (this.window.isDestroyed() || contents.isDestroyed()) return;
			if (this.focusTarget() !== contents) return;
			this.focusSurface();
		});
	}

	/**
	 * A pointer released in the Sidebar puts the keyboard where the
	 * arrangement says: the Sidebar only when it was asked for
	 * (`focus_sidebar`), otherwise the surface.
	 *
	 * A press on a `WebContentsView` gives that view the keys before its page
	 * has seen the press, so every click in the Sidebar — on a row, beside
	 * one, on a heading, a disclosure, the empty column — moved the keyboard
	 * into a column nobody was walking. Only a row's own click asked for it
	 * back (`useSelectRow`, after its selection had been applied), so a click
	 * anywhere else, or one whose selection did not resolve, left the keys
	 * there, and what was typed next went nowhere (statiolake/project-items#160).
	 * The Sidebar holds no text field and nothing a person types into; the
	 * keyboard is in it only to walk the rows, and that is a request of its
	 * own. So this is level, not edge: whatever the press landed on, once it
	 * is released the keys are where `keyboardChild` answers. A row's click
	 * still asks again once its selection is applied, and lands on the new
	 * place; a press while the Sidebar was asked for keeps the keys there, so
	 * the arrows still walk it.
	 */
	private keyboardLeavesSidebarAfterPointer(
		contents: Electron.WebContents | undefined,
	): void {
		contents?.on("input-event", (_event, input) => {
			if (input.type !== "mouseUp") return;
			if (this.window.isDestroyed() || contents.isDestroyed()) return;
			if (!contents.isFocused()) return;
			if (this.focusTarget() === contents) return;
			this.focusSurface();
		});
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
	 * (`AppController.activateFromCli`, `openFromCli`, `addAgentFromCli`), and
	 * the Dock or Cmd-Tab activating DevHub itself while its window is put
	 * away (`raiseFromAppActivation`). Everything else places the keyboard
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

	/** The modal layer's keyboard, placed through the same gate. */
	focusModal(contents: Electron.WebContents): void {
		this.placeKeyboardIn(contents);
	}

	/**
	 * The contents the keyboard belongs to.
	 *
	 * This is *not* "the editor that is drawn", which is what it used to ask.
	 * In a split both are drawn — that is what a split is — and the one the
	 * person selected is the Agent, because a split is only ever entered by
	 * asking for an Agent beside its editor. Reading visibility gave the
	 * keyboard to the editor on every reveal and on every window focus, so
	 * coming back to DevHub with an Agent open beside its editor put the keys in
	 * the editor. `LayoutState.keyboard` is the other half of the arrangement
	 * for exactly that reason, and `keyboardChild` is where the two are read
	 * together — one answer, in the same place the layout is decided.
	 */
	focusTarget(): Electron.WebContents {
		return this.contentsOf(keyboardChild(this.layoutInput()));
	}

	/** A child of the layout, as the contents the keyboard can be put in. */
	private contentsOf(identity: ChildIdentity): Electron.WebContents {
		switch (identity.kind) {
			case "shell":
				return this.window.webContents;
			case "sidebar":
				return this.sidebar.contents() ?? this.window.webContents;
			case "agents":
				return this.agents.contents() ?? this.window.webContents;
			case "conversations": {
				// The Orchestrator's board and its GUI Agent are one half of the
				// content area in two views: the keys stay on the board while it
				// is what the person clicked into.
				const view =
					this.onBoard && this.state.conversation === "beside-board"
						? this.agents
						: this.conversations;
				return view.contents() ?? this.window.webContents;
			}
			case "workspaceTerminal":
				return (
					this.editorTerminals.get(identity.editorKey)?.contents() ??
					this.window.webContents
				);
			case "side":
				return (
					this.sideViews.get(identity.workspaceId)?.contents() ??
					this.window.webContents
				);
			case "browserPage":
				return (
					this.browserPages?.contents(identity.workspaceId) ??
					this.sideViews.get(identity.workspaceId)?.contents() ??
					this.window.webContents
				);
			case "editor":
				return (
					this.editorViews.get(identity.workspaceId)?.contents() ??
					this.sideViews.get(identity.workspaceId)?.contents() ??
					this.window.webContents
				);
			case "toasts":
				return this.toasts.contents() ?? this.window.webContents;
			case "picker":
				return this.picker.contents() ?? this.window.webContents;
			case "seamGrab":
			case "tooltip":
				// There is nothing in a tooltip or a grab layer to type into, and
				// `keyboardChild` never names it. Reaching here means the one
				// answer to "where do the keys go" has started giving an answer
				// that is not a place DevHub can put them, which is a broken
				// invariant rather than a case to handle.
				throw new Error(
					`the keyboard cannot be put in the ${identity.kind} view`,
				);
		}
	}

	//#endregion

	//#region layout

	/**
	 * What the arrangement is, said by whoever holds the projection.
	 *
	 * The whole state at once, and the only way it moves. Two channels used to
	 * carry halves of it up from the page — a measured rectangle and a word for
	 * what was in the content area — and the second of those was answering two
	 * questions with one word: whether to draw the editor, and whether that
	 * editor is what is being typed into. In a split those have different
	 * answers, and they are two fields here.
	 */
	setLayoutState(
		state: LayoutState,
		options: { readonly live?: boolean } = {},
	): void {
		const before = JSON.stringify(this.state);
		if (state.conversation !== "beside-board") this.onBoard = false;
		this.state = state;
		if (JSON.stringify(state) === before) return;
		// A drag follows the pointer frame by frame, and holding a view back
		// at every step would blank it the whole way: only a change of
		// arrangement is settled (`staged`).
		this.layout(options.live === true ? "live" : "settle");
		// Revealing a surface is a request to type into it, and only main can
		// take the keyboard off the view that had it.
		this.focusSurface();
	}

	/**
	 * Whether the Orchestrator's board, rather than its GUI Agent's
	 * conversation beside it, is where the keys go back to: what took them
	 * last, or what `Cmd+Q O` chose (`chooseBoardKeys`). Only while the two are
	 * drawn by two views (`LayoutState.conversation` `beside-board`).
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

	/**
	 * The Sidebar's own rectangle, for the Sidebar.
	 *
	 * A page cannot work this out and must not try. `window.screenX` is the
	 * screen's and needs the window's origin subtracted back off;
	 * `documentElement`'s box is the view's own and is stale for a while after
	 * main moves it — measured, the collapsed Sidebar went on answering 249
	 * for seconds after being narrowed to 76. The Sidebar needs it for exactly
	 * one thing: saying where one of its rows is *in the window*, so that a
	 * tooltip can be placed against the window rather than against the column.
	 *
	 * Told rather than asked, like the editor area and for the same reason.
	 */
	sidebarArea(): SidebarAreaWire {
		return sidebarRect(this.windowSize(), this.state);
	}

	/**
	 * Where the cursor is, for the floating Sidebar's page, which has lost
	 * sight of it: on the card or on its tooltip (`sidebarOverlayHolds`), and
	 * whether this window is in front. Read off the cursor, not off DOM
	 * events: a pointer that crossed into the tooltip's view, or a window
	 * that went to the back, is a leave as far as the page can tell.
	 */
	sidebarPointer(): SidebarPointerWire {
		const active = !this.window.isDestroyed() && this.window.isFocused();
		if (this.window.isDestroyed()) return { inside: false, active };
		const cursor = electron.screen.getCursorScreenPoint();
		const content = this.window.getContentBounds();
		const point = { x: cursor.x - content.x, y: cursor.y - content.y };
		return {
			inside: sidebarOverlayHolds(
				point,
				this.windowSize(),
				this.state,
				this.tooltip.placement(),
			),
			active,
		};
	}

	/**
	 * Where the page that asked for a context menu is, in the window: the
	 * Conversations view for a right-click in a GUI Agent's answer, the
	 * Agents view for one on the Orchestrator's board, the Sidebar for every
	 * other request (the only other page that asks).
	 */
	contextMenuOrigin(sender: Electron.WebContents): SidebarAreaWire {
		// The terminal pages too: a menu asked from one of them.
		for (const view of [
			this.conversations,
			this.agents,
			...this.editorTerminals.values(),
			...this.sideViews.values(),
			...this.editorViews.values(),
		]) {
			const contents = view.contents();
			if (contents !== undefined && sender === contents) {
				const { x, y, width, height } = view.bounds();
				return { x, y, width, height };
			}
		}
		return this.sidebarArea();
	}

	/**
	 * The pages the Agent panes' zoom is applied to: every terminal page — an
	 * Agent's terminal and each Workspace's terminal — and the GUI
	 * Agents' conversations. Not the Agents page, the Sidebar or anything
	 * else in the window: the zoom is the Agent panes' text, not DevHub's.
	 */
	zoomedPages(): readonly Electron.WebContents[] {
		const pages: Electron.WebContents[] = [];
		for (const view of [this.conversations, ...this.editorTerminals.values()]) {
			const contents = view.contents();
			if (contents !== undefined) pages.push(contents);
		}
		return pages;
	}

	/** Whether the Agent panes' zoom applies to this page (`zoomedPages`). */
	isZoomedPage(contents: Electron.WebContents): boolean {
		return this.zoomedPages().includes(contents);
	}

	/**
	 * The editor area's rectangle, and how wide the content area around it is.
	 *
	 * What the window's own page is told, and the whole of what it knows about
	 * where anything is. The second number is there so the page never has to
	 * ask its own document how wide the window is: a view's `innerWidth` is
	 * stale for a frame after main moves it, and the split ratio is a ratio of
	 * this width.
	 */
	workbenchArea(): WorkbenchAreaWire {
		const size = this.windowSize();
		const seam = terminalSeam(size, this.state);
		const extent = terminalExtent(size, this.state);
		const side = this.state.side;
		return {
			...workbenchRect(size, this.state),
			contentWidth: surfaceRect(size, this.state).width,
			...(seam === undefined || extent === undefined || side === undefined
				? {}
				: {
						terminalSeam: {
							...seam,
							workspaceId: side.workspaceId,
							share: side.share,
							stacked: terminalStacked(this.state),
							extent,
						},
					}),
		};
	}

	/**
	 * The dim behind a question, in the half of the palette the pages are
	 * wearing: the theme's when there is one, and otherwise the system's,
	 * which is what `color-scheme: light dark` resolves to on a page served
	 * without one.
	 */
	private scrim(): string {
		const theme = electron.nativeTheme;
		const base =
			shellThemeIfInstalled()?.palette().base ??
			(theme.shouldUseDarkColors ? "dark" : "light");
		return scrimColor(base, theme.prefersReducedTransparency);
	}

	private windowSize(): { width: number; height: number } {
		if (this.window.isDestroyed()) return { width: 0, height: 0 };
		const [width, height] = this.window.getContentSize();
		return { width, height };
	}

	/** Everything the layout is a function of, gathered in one place. */
	private layoutInput(): LayoutInput {
		return {
			windowSize: this.windowSize(),
			state: this.state,
			toasts: this.toasts.contentSize(),
			picker: this.picker.isAsking(),
			tooltip: this.tooltip.placement(),
			workspaceTerminals: [...this.editorTerminals.keys()],
			sides: [...this.sideViews.keys()],
			editors: [...this.editorViews.keys()],
		};
	}

	/** The content view a child of the layout is, when it is one. */
	private contentView(identity: ChildIdentity): ChromeView | undefined {
		switch (identity.kind) {
			case "agents":
				return this.agents;
			case "conversations":
				return this.conversations;
			case "workspaceTerminal":
				return this.editorTerminals.get(identity.editorKey);
			case "side":
				return this.sideViews.get(identity.workspaceId);
			case "editor":
				return this.editorViews.get(identity.workspaceId);
			default:
				return undefined;
		}
	}

	/**
	 * The layout, with every content view that would show a stale picture
	 * held at its staging place instead (`staged`).
	 *
	 * In a `settle` pass a view on screen that moves and resizes starts
	 * waiting. In any pass, so does a view coming on screen at a size it has
	 * never been laid out at — a Workspace's or Scratch's terminal made the
	 * moment it is first shown (`firstShownAt`): it is sized off the window
	 * and moved into place once drawn, so it appears at its bounds in one
	 * move instead of growing out of the window's top-left corner from the
	 * empty rectangle it was made with (#161). A view being shown that was
	 * sized while it was hidden does not wait. A view already waiting goes on waiting through any pass —
	 * a notice resizing, the window resizing — while the size it waits at is
	 * still the one it is going to have, and starts again at the new size
	 * when that has changed.
	 */
	private stage(
		children: readonly LayoutChild[],
		mode: "live" | "settle",
	): readonly LayoutChild[] {
		const size = this.windowSize();
		const onScreen = new Set<ChromeView>();
		const placed = children.map((child) => {
			const view = this.contentView(child.identity);
			const contents = view?.contents();
			if (view === undefined || contents === undefined || !child.visible) {
				return child;
			}
			onScreen.add(view);
			const target = child.rect;
			const waiting = this.staged.get(view);
			if (
				waiting !== undefined &&
				waiting.width === target.width &&
				waiting.height === target.height
			) {
				return { ...child, rect: stagingRect(size, target) };
			}
			if (
				waiting === undefined &&
				!firstShownAt(view, target) &&
				!(
					mode === "settle" &&
					view.isVisible() &&
					movesStalePicture(view.bounds(), target)
				)
			) {
				return child;
			}
			this.settleTokens += 1;
			const token = this.settleTokens;
			this.staged.set(view, {
				token,
				width: target.width,
				height: target.height,
			});
			contents.send(CHANNELS.settleLayout, {
				token,
				width: target.width,
				height: target.height,
			});
			// A page that cannot answer (busy, or gone) is not waited for.
			setTimeout(() => {
				this.layoutSettled(token);
			}, SETTLE_TIMEOUT_MS);
			return { ...child, rect: stagingRect(size, target) };
		});
		for (const view of [...this.staged.keys()]) {
			if (!onScreen.has(view)) this.staged.delete(view);
		}
		return placed;
	}

	/**
	 * A page has drawn at the size its view waits at, or stopped being
	 * waited for: the view goes to its place, at that size, in one move.
	 */
	layoutSettled(token: number): void {
		for (const [view, waiting] of this.staged) {
			if (waiting.token !== token) continue;
			this.staged.delete(view);
			this.layout();
			return;
		}
	}

	/** Whether a content view is held back right now — read by a test. */
	isStaged(identity: ChildIdentity): boolean {
		const view = this.contentView(identity);
		return view !== undefined && this.staged.has(view);
	}

	/**
	 * Put every child where the owner says it goes.
	 *
	 * The order of the list *is* the z-order, and it is established the one way
	 * Electron offers: re-adding an existing child moves it to the end of the
	 * child list, which is the top of the stack. So the visible children are
	 * re-added in order, lowest first, on every pass. Bounds are set before
	 * visibility and the shown children last of all — a view made visible
	 * before it is sized shows its previous size for a frame.
	 *
	 * The App Shell page is the first child in the list and the only one that
	 * is not a `WebContentsView`: it is the window's own page, which is always
	 * under every child view and always the whole window. Nothing to apply, and
	 * it is in the list because the layout has to be able to say the keyboard
	 * belongs to it.
	 */
	layout(mode: "live" | "settle" = "live"): void {
		if (this.window.isDestroyed()) {
			return;
		}
		const children = this.stage(windowLayout(this.layoutInput()), mode);
		const grabs = seamGrabs(this.windowSize(), this.state);
		// Bounds first, and every child that is not drawn hidden, before
		// anything is shown: a view made visible before it is sized shows its
		// previous size for a frame.
		for (const child of children) {
			if (child.identity.kind === "agents" && !child.visible) {
				// Sized while hidden, for the reason an editor is: a view
				// shown at the size it had when it was last hidden lays itself
				// out against that size first, and an xterm reflows visibly
				// when it catches up.
				this.agents.place(this.window, child.rect, false);
				continue;
			}
			if (child.identity.kind === "conversations" && !child.visible) {
				this.conversations.place(this.window, child.rect, false);
				continue;
			}
			if (child.identity.kind === "workspaceTerminal" && !child.visible) {
				this.editorTerminals
					.get(child.identity.editorKey)
					?.place(this.window, child.rect, false);
				continue;
			}
			if (child.identity.kind === "side" && !child.visible) {
				this.sideViews
					.get(child.identity.workspaceId)
					?.place(this.window, child.rect, false);
				continue;
			}
			if (child.identity.kind === "editor" && !child.visible) {
				this.editorViews
					.get(child.identity.workspaceId)
					?.place(this.window, child.rect, false);
				continue;
			}
			if (child.identity.kind === "browserPage" && !child.visible) {
				this.browserPages?.place(
					child.identity.workspaceId,
					this.window,
					child.rect,
					false,
				);
				continue;
			}
		}
		// The children, in the list's own order, lowest first. That
		// order *is* the z-order and this is the one way Electron offers to
		// establish it: re-adding an existing child moves it to the end of the
		// child list, which is the top of the stack.
		for (const child of children) {
			switch (child.identity.kind) {
				case "shell":
					// The window's own page: always under every child view and
					// always the whole window. It is in the list because the
					// layout has to be able to say the keyboard belongs to it.
					break;
				case "sidebar":
					this.sidebar.place(this.window, child.rect, child.visible);
					break;
				case "agents":
					this.agents.place(this.window, child.rect, child.visible);
					break;
				case "conversations":
					this.conversations.place(this.window, child.rect, child.visible);
					break;
				case "workspaceTerminal":
					if (!child.visible) break;
					this.editorTerminals
						.get(child.identity.editorKey)
						?.place(this.window, child.rect, true);
					break;
				case "side":
					if (!child.visible) break;
					this.sideViews
						.get(child.identity.workspaceId)
						?.place(this.window, child.rect, true);
					break;
				case "editor":
					if (!child.visible) break;
					this.editorViews
						.get(child.identity.workspaceId)
						?.place(this.window, child.rect, true);
					break;
				case "browserPage":
					if (!child.visible) break;
					this.browserPages?.place(
						child.identity.workspaceId,
						this.window,
						child.rect,
						true,
					);
					break;
				case "toasts":
					this.toasts.place(child.rect, child.visible);
					break;
				case "picker":
					this.picker.place(child.rect, child.visible, this.scrim());
					break;
				case "tooltip":
					this.tooltip.place(child.rect, child.visible);
					break;
				case "seamGrab": {
					const seam = child.identity.seam;
					this.seamGrabViews
						.get(seam)
						?.place(
							child.visible
								? grabs.find((one) => one.seam === seam)
								: undefined,
							child.rect,
						);
					break;
				}
			}
		}

		// Where the keys go is a function of the same input, and it moves with
		// it — not only with the arrangement. An editor that was chosen
		// before it existed (a folder just opened, one on another machine, one
		// being rebuilt) changes the answer by arriving, and nothing else
		// would put the keyboard in it: it went to the window's own page while
		// there was nothing else, and stayed there. Asked only when the answer
		// changed, so a pass that moves nothing about the keyboard — a
		// tooltip, a resize — never takes it out of wherever the person put it.
		const keyboard = JSON.stringify(keyboardChild(this.layoutInput()));
		if (keyboard !== this.keyboardAnswer) {
			this.keyboardAnswer = keyboard;
			this.focusSurface();
		}
	}

	//#endregion
}

let current: ShellWindow | undefined;

export function createShellWindow(
	preloadDirectory: string,
	pageUrl: string,
	palette: ShellPalette | undefined,
	titleBar: TitleBarMode,
): ShellWindow {
	if (current) {
		throw new Error("the App Shell window already exists");
	}
	current = new ShellWindow(preloadDirectory, pageUrl, palette, titleBar);
	return current;
}

/** Runs every page in the App Shell window, once everything they ask for exists. */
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
