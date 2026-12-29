/**
 * The one window and its document: where the keyboard goes, what the
 * document is told the window holds, the document starting over, and when
 * DevHub may come to the front.
 */

import {
	aPageId,
	aWorkspaceId,
	aBrowserTabId,
} from "../../model/ids.testKit.js";
import { type PageId } from "../../model/pageId.js";
import { anAct } from "../questions/questions.testKit.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOTIFICATION_DEBOUNCE_MS } from "./agentNotifications.js";

/** Which `webContents` was told to take the keyboard most recently. */
let focused: number | undefined;

let counter = 0;
function nextId(): number {
	counter += 1;
	return counter;
}

/** Every page any window in these tests was told to run, in order. */
const loaded: string[] = [];

type WindowOpenHandler = (details: {
	url: string;
}) => Electron.WindowOpenHandlerResponse;

type Listener = (...args: unknown[]) => void;

class FakeWindow {
	static readonly made: FakeWindow[] = [];
	constructor() {
		FakeWindow.made.push(this);
	}
	windowOpenHandler: WindowOpenHandler | undefined;
	readonly contentsListeners = new Map<string, Listener[]>();
	/** What main told the document, in order. */
	readonly sent: [string, unknown][] = [];
	readonly webContents = {
		id: nextId(),
		send: (channel: string, payload: unknown) => {
			this.sent.push([channel, payload]);
		},
		focus: () => {
			focused = this.webContents.id;
		},
		isFocused: () => focused === this.webContents.id,
		devToolsFocused: false,
		isDevToolsFocused: () => this.webContents.devToolsFocused,
		/** Chromium's focused frame: the document itself, or one drawn in it. */
		focusedFrame: { parent: null } as { parent: object | null } | null,
		/** The keys typed again, in order. */
		typedAgain: [] as string[],
		sendInputEvent: (event: Electron.KeyboardInputEvent) => {
			if (event.type === "keyDown")
				this.webContents.typedAgain.push(event.keyCode);
		},
		setWindowOpenHandler: (handler: WindowOpenHandler) => {
			this.windowOpenHandler = handler;
		},
		on: (event: string, listener: Listener) => {
			this.contentsListeners.set(event, [
				...(this.contentsListeners.get(event) ?? []),
				listener,
			]);
		},
		once: () => undefined,
		isDestroyed: () => false,
		getURL: () => "",
		/** Fire what Electron fires on the document's contents. */
		emit: (event: string, ...args: unknown[]) => {
			for (const listener of this.contentsListeners.get(event) ?? [])
				listener(...args);
		},
	};
	/** Whether Electron has taken this window away — quitting does. */
	destroyed = false;
	isDestroyed(): boolean {
		return this.destroyed;
	}
	/**
	 * Whether DevHub is the app in front. The keyboard is only ever placed
	 * within a window that is, and it is true here because these tests are
	 * all about a window being worked in.
	 */
	inFront = true;
	isFocused(): boolean {
		return this.inFront;
	}
	/** Another of DevHub's windows with the keys, while this one has none. */
	static getFocusedWindow(): object | null {
		return devhubInFront ? {} : null;
	}
	/** Whether it is in the Dock. */
	minimised = false;
	isMinimized(): boolean {
		return this.minimised;
	}
	restore(): void {
		this.minimised = false;
		raised.push("restore");
	}
	/** Whether the window was put away. `raiseFromAppActivation` asks. */
	visible = true;
	isVisible(): boolean {
		return this.visible;
	}
	getContentSize(): [number, number] {
		return [1440, 900];
	}
	loadURL(url: string): Promise<void> {
		loaded.push(url);
		return Promise.resolve();
	}
	/**
	 * Recorded rather than dropped, so a test can fire what Electron fires.
	 * The window's own `focus` and `blur` are how DevHub learns it has come
	 * forward or gone away.
	 */
	readonly listeners = new Map<string, Listener[]>();
	readonly onceListeners = new Map<string, Listener[]>();
	on(event: string, listener: Listener): void {
		this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
	}
	once(event: string, listener: Listener): void {
		this.onceListeners.set(event, [
			...(this.onceListeners.get(event) ?? []),
			listener,
		]);
	}
	emit(event: string, ...args: unknown[]): void {
		const once = this.onceListeners.get(event) ?? [];
		this.onceListeners.delete(event);
		for (const listener of [...(this.listeners.get(event) ?? []), ...once])
			listener(...args);
	}
	/**
	 * Everything that brings this window to the front, in order. The question
	 * every test below asks of a raise is whether it happened at all.
	 */
	show(): void {
		const was = this.visible;
		this.visible = true;
		raised.push("show");
		if (!was) this.emit("show");
	}
	showInactive(): void {
		const was = this.visible;
		this.visible = true;
		raised.push("showInactive");
		if (!was) this.emit("show");
	}
	hide(): void {
		const was = this.visible;
		this.visible = false;
		if (was) this.emit("hide");
	}
	focus(): void {
		raised.push("focus");
	}
}

/** Whether DevHub is the app in front, by any of its windows or its menu bar. */
let devhubInFront = false;

/** `show`/`focus`/`app.focus` — the whole of what puts DevHub in front. */
const raised: string[] = [];

/** Every URL handed to the app's link opener (`setLinkOpener`), in order. */
const openedExternally: string[] = [];

vi.mock("../electron.js", () => ({
	electron: {
		BrowserWindow: FakeWindow,
		app: {
			focus: () => {
				raised.push("app.focus");
			},
			isActive: () => devhubInFront,
		},
	},
}));

const { ShellWindow, shellWindowOptions } = await import("./shellWindow.js");
const { PageState } = await import("../pageStates.js");
const { setLinkOpener } = await import("./externalLinks.js");
const { WINDOW_TITLES } = await import("../../model/windowTitles.js");
type ShellPalette = import("../../model/palette.js").ShellPalette;
const { trafficLightPosition } = await import("../../model/windowLayout.js");
const { DOCUMENT_BATCH_CHANNEL, treeOf, WINDOW_CALLS } = await import(
	"../../ipc/window.js"
);
type KeyboardPlacedWire = import("../../ipc/window.js").KeyboardPlacedWire;
type WindowArrangementWire =
	import("../../ipc/window.js").WindowArrangementWire;

type ShellWindow = InstanceType<typeof ShellWindow>;

const BASE = {
	titleBar: "hidden",
	sidebar: { width: 248, collapsed: false },
} as const;

/** `follows`: its document asks at once where the keyboard is. */
function newShell(follows = true): ShellWindow {
	const shell = new ShellWindow(
		"preload.js",
		"devhub-app://shell/index.html",
		undefined,
		"hidden",
		{ width: 1440, height: 900 },
	);
	shell.openPage();
	const page = shell.window.webContents;
	const listens = (
		{ channel }: { readonly channel: string },
		stands: () => unknown,
	) => {
		new PageState(channel, stands, false, (_channel, error) => {
			throw error;
		}).listen(page, undefined);
	};
	// The document, as it listens (`windowCalls.ts`).
	listens(WINDOW_CALLS.onWindowArrangement, () => shell.arrangement());
	if (follows)
		listens(WINDOW_CALLS.onPlaceKeyboard, () => shell.keyboardAsked());
	return shell;
}

const fake = (shell: ShellWindow): FakeWindow =>
	FakeWindow.made.find((one) => Object.is(one, shell.window))!;

/** What the document was last told about where the keyboard goes. */
function lastPlacement(shell: ShellWindow): KeyboardPlacedWire | undefined {
	return said(shell)
		.filter(([channel]) => channel === WINDOW_CALLS.onPlaceKeyboard.channel)
		.at(-1)?.[1] as KeyboardPlacedWire | undefined;
}

/**
 * What the document has been told, each part of a turn's one message
 * (`documentOutbox.ts`) as its own: the turn ended.
 */
function said(shell: ShellWindow): [string, unknown][] {
	shell.document.flush();
	return fake(shell).sent.flatMap(([channel, payload]) =>
		channel === DOCUMENT_BATCH_CHANNEL
			? (payload as [string, unknown[]][]).map(
					([one, args]) => [one, args[0]] as [string, unknown],
				)
			: [[channel, payload] as [string, unknown]],
	);
}

/** What the document was last told the window holds. */
function lastArrangement(
	shell: ShellWindow,
): WindowArrangementWire | undefined {
	return said(shell)
		.filter(([channel]) => channel === WINDOW_CALLS.onWindowArrangement.channel)
		.at(-1)?.[1] as WindowArrangementWire | undefined;
}

/** An Agent over the content area, holding the keys. */
function showAgent(shell: ShellWindow): void {
	shell.setLayoutState({
		...BASE,
		surface: { kind: "agent" },
		keyboard: "agents",
	});
}

/** The keyboard on the Sidebar, the Agent still on screen. */
function showSidebar(shell: ShellWindow): void {
	shell.setLayoutState({
		...BASE,
		surface: { kind: "agent" },
		keyboard: "sidebar",
	});
}

const W = aWorkspaceId("11111111-1111-4111-8111-111111111111");

describe("the keyboard in the window's document", () => {
	let shell: ShellWindow;

	beforeEach(() => {
		focused = undefined;
		shell = newShell();
	});

	it("tells the document the region the arrangement names, and gives it the keys", () => {
		showAgent(shell);
		expect(lastPlacement(shell)).toMatchObject({
			identity: { kind: "agents" },
			sequence: 1,
		});
		expect(focused).toBe(fake(shell).webContents.id);

		showSidebar(shell);
		expect(lastPlacement(shell)?.identity).toEqual({ kind: "sidebar" });
	});

	it("tells a document that asks late where the keyboard is by then, and no key waited for it", () => {
		const late = newShell(false);
		showSidebar(late);
		showAgent(late);
		expect(lastPlacement(late)).toBeUndefined();
		expect(late.keyboardAsked()).toMatchObject({
			identity: { kind: "agents" },
			sequence: 0,
		});
	});

	it("tells the same placement again when it is placed again: the document lost its focus", () => {
		showAgent(shell);
		const told = lastPlacement(shell)!;
		shell.focusSurface();
		expect(lastPlacement(shell)).toEqual({
			...told,
			times: (told as KeyboardPlacedWire).times + 1,
		});
	});

	it("does not tell it again for a pass that moves nothing about it", () => {
		showAgent(shell);
		const told = said(shell).length;
		showAgent(shell);
		expect(said(shell).length).toBe(told);
	});

	/**
	 * A Workspace's Editor window is a page of its tree like any other
	 * page: the keys are its pane's region at once, and stay there when
	 * the Editor's page comes (its frame takes them as it lands in the
	 * pane's slot, `editor/page/mount.tsx`).
	 */
	it("gives the keys to an Editor window's pane, before and after its page is made", () => {
		const editorPane = {
			kind: "pane",
			id: aPageId("p1"),
			of: "editor",
			page: 1,
		} as const;
		shell.syncTrees([
			{
				editorKey: "/a",
				workspaceId: W,
				layout: {
					tabs: [{ root: editorPane, focused: aPageId("p1") }],
					active: 0,
				},
			},
		]);
		shell.setLayoutState({
			...BASE,
			surface: { kind: "editor", editorKey: "/a" },
			keyboard: "editor",
		});
		const pane = {
			kind: "page",
			workspaceId: W,
			of: "editor",
			page: 1,
			pane: "p1",
		};
		expect(lastPlacement(shell)?.identity).toEqual(pane);
		shell.syncEditorViews([W]);
		expect(lastPlacement(shell)?.identity).toEqual(pane);
	});

	it("says that the keyboard came to another region, whoever put it there", () => {
		let heard = 0;
		shell.onRegionMoved(() => (heard += 1));
		shell.regionFocused({ region: { kind: "editor" }, placed: false });
		shell.regionFocused({ region: { kind: "editor" }, placed: true });
		expect(heard).toBe(2);
	});

	it("says that the person put the keyboard in the content, not in the Sidebar, and not what main placed", () => {
		showAgent(shell);
		let heard = 0;
		shell.onContentFocused(() => (heard += 1));
		for (const region of [
			{ kind: "agents" },
			{ kind: "tree" },
			{ kind: "page", of: "terminal", terminal: true },
			{ kind: "editor" },
		] as const) {
			heard = 0;
			shell.regionFocused({ region, placed: false });
			expect(heard, region.kind).toBe(1);
			shell.regionFocused({ region, placed: true });
			expect(heard, region.kind).toBe(1);
		}
		shell.regionFocused({ region: { kind: "sidebar" }, placed: false });
		expect(heard).toBe(1);
	});

	it("holds what is typed after the command line is opened from a frame until the document has the keys", () => {
		shell.keyboardAsked();
		const contents = fake(shell).webContents;
		const type = (key: string) =>
			shell.holdKey(shell.window.webContents, {
				type: "keyDown",
				key,
				code: `Key${key.toUpperCase()}`,
			} as Electron.Input);
		// The document's own focus: the line takes the next key by itself.
		shell.documentToTakeKeys();
		expect(type("a")).toBe(false);
		// A frame has them: the next key would be the frame's.
		contents.focusedFrame = { parent: {} };
		shell.documentToTakeKeys();
		expect(type("b")).toBe(true);
		expect(contents.typedAgain).toEqual([]);
		contents.focusedFrame = { parent: null };
		shell.documentHasKeys();
		expect(contents.typedAgain).toEqual(["b"]);
	});

	it("reads the keys' surface from the region that holds the focus", () => {
		expect(shell.focusedRegion()).toBe("shell");
		shell.regionFocused({ region: { kind: "agents" }, placed: false });
		expect(shell.focusedRegion()).toBe("agents");
		shell.regionFocused({
			region: { kind: "page", of: "terminal", terminal: true },
			placed: false,
		});
		expect(shell.focusedRegion()).toBe("terminal");
		// Every kind of page has its place, none falls to the title bar's.
		for (const [of, place] of [
			["terminal", "terminal"],
			["agent", "agents"],
			// Typed to Agents, as a conversation is.
			["group", "agents"],
			// The Orchestrator's screen, as the Agents region is.
			["board", "agents"],
			// An Editor's window (its file tree's too).
			["editor", "editor"],
			["browser", "pageHost"],
			["page", "page"],
		] as const) {
			shell.regionFocused({
				region: { kind: "page", of, terminal: false },
				placed: false,
			});
			expect(shell.focusedRegion(), of).toBe(place);
		}
		// An Agent's own terminal.
		shell.regionFocused({
			region: { kind: "page", of: "agent", terminal: true },
			placed: false,
		});
		expect(shell.focusedRegion()).toBe("terminal");
		// The tree's own UI (its strip, a placeholder) is the document's ground.
		shell.regionFocused({ region: { kind: "tree" }, placed: false });
		expect(shell.focusedRegion()).toBe("shell");
		shell.regionFocused({ region: { kind: "picker" }, placed: false });
		expect(shell.focusedRegion()).toBe("modal");
	});

	it("gives the keyboard to a standing question, and back when it goes", () => {
		showAgent(shell);
		const id = shell.modals.openModal({ kind: "workspace-picker" });
		expect(lastPlacement(shell)?.identity).toEqual({ kind: "picker" });
		// A dialog no key reaches is a dialog nobody can answer.
		showSidebar(shell);
		expect(lastPlacement(shell)?.identity).toEqual({ kind: "picker" });
		shell.modals.closeModal(id);
		expect(lastPlacement(shell)?.identity).toEqual({ kind: "sidebar" });
	});

	it("leaves the keyboard where it is for a question that came up by itself, until a press on it", () => {
		showAgent(shell);
		const { identity: before, sequence } = lastPlacement(shell)!;
		// On its way still, it would be the question's (the test after).
		shell.keyboardLanded(sequence);
		shell.modals.openModal(
			{ kind: "trust-review", review: { sheetId: "b1", entries: [] } },
			undefined,
		);
		expect(lastPlacement(shell)?.identity).toEqual(before);
		shell.regionFocused({ region: { kind: "picker" }, placed: false });
		expect(lastPlacement(shell)?.identity).toEqual({ kind: "picker" });
	});

	it("gives the keys on their way to nobody when a question comes up before where they go", () => {
		showAgent(shell);
		shell.keyboardAsked();
		shell.keyCommandBegan();
		shell.modals.openModal(
			{ kind: "trust-review", review: { sheetId: "b1", entries: [] } },
			undefined,
		);
		expect(lastPlacement(shell)?.identity).toEqual({ kind: "picker" });
		expect(shell.modals.dropsKeys()).toBe(true);
	});

	/**
	 * Coming back to DevHub with a sheet standing. macOS restores the keyboard
	 * to whatever held it before the app went away, and the window's own
	 * `focus` event is the only thing that runs: it places the keys again.
	 */
	it("puts the keyboard back in the question when the window comes forward", () => {
		const window = fake(shell);
		showAgent(shell);
		shell.modals.openModal({ kind: "workspace-picker" });
		window.inFront = false;
		window.emit("blur");
		focused = undefined;
		window.sent.length = 0;

		window.inFront = true;
		window.emit("focus");
		expect(focused).toBe(window.webContents.id);
		expect(lastPlacement(shell)?.identity).toEqual({ kind: "picker" });
	});

	it("answers a choice with what was chosen, and -1 when dismissed", async () => {
		const chosen = shell.modals.choose({
			kind: "recently-closed",
			rows: [],
		});
		const [first] = shell.modals.openModals();
		shell.modals.closeModal(first!.id, 2);
		expect(await chosen).toBe(2);

		const dismissed = shell.modals.choose({
			kind: "recently-closed",
			rows: [],
		});
		const [second] = shell.modals.openModals();
		shell.modals.closeModal(second!.id);
		expect(await dismissed).toBe(-1);
	});

	it("lets the window go without throwing", () => {
		showAgent(shell);
		fake(shell).destroyed = true;
		expect(() => {
			showSidebar(shell);
			shell.syncPageHosts([W]);
			shell.focusSurface();
		}).not.toThrow();
	});
});

describe("what the document is told the window holds", () => {
	it("says every Workspace's tree once, and counts each saying", () => {
		const shell = newShell();
		const pane = { kind: "pane", id: aPageId("p1"), of: "terminal" } as const;
		const layout = {
			tabs: [{ root: pane, focused: aPageId("p1") }],
			active: 0,
		};
		shell.syncTrees([
			{ editorKey: "/a", workspaceId: W, layout },
			{ editorKey: "/b", workspaceId: aWorkspaceId("other"), layout },
		]);
		const first = lastArrangement(shell);
		expect(treeOf(first, W)).toEqual(layout);
		expect(treeOf(first, aWorkspaceId("other"))).toEqual(layout);
		expect(treeOf(first, aWorkspaceId("none"))).toBeUndefined();
		// The other Workspace's tree changed: said again.
		const next = {
			tabs: [{ root: pane, focused: aPageId("p1") }, ...layout.tabs],
			active: 1,
		};
		shell.syncTrees([
			{ editorKey: "/a", workspaceId: W, layout },
			{ editorKey: "/b", workspaceId: aWorkspaceId("other"), layout: next },
		]);
		const second = lastArrangement(shell);
		expect(treeOf(second, aWorkspaceId("other"))).toEqual(next);
	});

	it("is every region main keeps, with its instance, when that moves", () => {
		const shell = newShell();
		shell.syncTrees([{ editorKey: "/a", workspaceId: W }]);
		shell.syncPageHosts([W]);
		shell.syncEditorViews([W]);
		const arrangement = lastArrangement(shell);
		expect(arrangement?.trees).toEqual([{ editorKey: "/a", workspaceId: W }]);
		expect(arrangement?.sides).toEqual([
			{ workspaceId: W, instance: expect.any(Number) },
		]);
		expect(arrangement?.editors).toEqual([
			{ workspaceId: W, instance: expect.any(Number) },
		]);
		// A pass that changes nothing says nothing.
		const told = said(shell).length;
		shell.syncPageHosts([W]);
		expect(said(shell).length).toBe(told);
	});

	it("names a region again, with a new instance, once the document starts over", () => {
		const shell = newShell();
		shell.syncPageHosts([W]);
		const before = lastArrangement(shell)?.sides[0]?.instance;
		let restarted = 0;
		shell.onDocumentRestarted(() => (restarted += 1));
		// The document's own frames and pages loading (a browser tab's
		// webview, the diagrams frame) is no restart: the document goes on
		// with the instances it has.
		fake(shell).webContents.emit("did-start-loading");
		expect(restarted).toBe(0);
		expect(shell.arrangement().sides[0]?.instance).toBe(before);
		// A reload, or the renderer gone and reloaded (`pageRecovery.ts`): a
		// new document committed in the main frame.
		fake(shell).webContents.emit("did-navigate");
		expect(restarted).toBe(1);
		expect(shell.focusedRegion()).toBe("shell");
		shell.syncPageHosts([W]);
		fake(shell).webContents.emit("did-finish-load");
		expect(shell.arrangement().sides[0]?.instance).not.toBe(before);
	});

	it("says a browser tab is in view only while a pane shows it", () => {
		const shell = newShell();
		const leaf = (id: PageId, page: number) =>
			({ kind: "pane", id, of: "browser", page: aBrowserTabId(page) }) as const;
		shell.syncTrees([
			{
				editorKey: "/a",
				workspaceId: W,
				layout: {
					tabs: [
						{ root: leaf(aPageId("p1"), 3), focused: aPageId("p1") },
						{ root: leaf(aPageId("p2"), 4), focused: aPageId("p2") },
					],
					active: 0,
				},
			},
		]);
		shell.setLayoutState({
			...BASE,
			surface: { kind: "editor", editorKey: "/a" },
			keyboard: "editor",
		});
		expect(shell.browserInView(W, aBrowserTabId(3))).toBe(true);
		// The tab behind, and another Workspace's tab of that number.
		expect(shell.browserInView(W, aBrowserTabId(4))).toBe(false);
		expect(shell.browserInView(aWorkspaceId("other"), aBrowserTabId(3))).toBe(
			false,
		);
	});
});

describe("the window's document", () => {
	/**
	 * The document asks main for something the moment it mounts — every
	 * running Agent's terminal above all — and main answers those only once
	 * there is a controller. So it runs at `openPage`, not at construction, and
	 * it is the one page the window runs.
	 */
	it("runs at openPage, once, and nothing else runs in the window", () => {
		loaded.length = 0;
		const shell = new ShellWindow(
			"preload.js",
			"devhub-app://shell/index.html",
			undefined,
			"hidden",
			{ width: 1440, height: 900 },
		);
		expect(loaded).toEqual([]);
		shell.openPage();
		expect(loaded).toEqual(["devhub-app://shell/index.html"]);
		expect(() => {
			shell.openPage();
		}).toThrow();
	});

	it("is told of a start that is over, and not before", async () => {
		const shell = newShell();
		let started = false;
		const asked = shell.documentRead().then(() => {
			started = true;
		});
		await Promise.resolve();
		expect(started).toBe(false);
		shell.answers();
		await asked;
		expect(started).toBe(true);
	});

	describe("is waited for by the start", () => {
		beforeEach(() => {
			vi.useFakeTimers();
		});
		afterEach(() => {
			vi.useRealTimers();
		});

		/** Whether the start has gone on, asked again at each call. */
		function waiting(shell: ShellWindow, quit = new AbortController()) {
			let over = false;
			void shell.pageRead(quit.signal).then(() => {
				over = true;
			});
			return async () => {
				await vi.advanceTimersByTimeAsync(0);
				return over;
			};
		}

		it("until it is read", async () => {
			const shell = newShell();
			const over = waiting(shell);
			expect(await over()).toBe(false);
			void shell.documentRead();
			expect(await over()).toBe(true);
		});

		it("and no longer than its limit, or a quit", async () => {
			const late = waiting(newShell());
			expect(await late()).toBe(false);
			await vi.advanceTimersByTimeAsync(2_000);
			expect(await late()).toBe(true);

			const quit = new AbortController();
			const over = waiting(newShell(), quit);
			expect(await over()).toBe(false);
			quit.abort();
			expect(await over()).toBe(true);
		});
	});
});

/** The window appears with the ground, before there is anything to type into. */
describe("the keyboard of a window that came up by itself", () => {
	const platform = process.platform;
	let shell: ShellWindow;
	let window: FakeWindow;

	/** The window as it is at the start: made hidden, with no window in front. */
	function start(
		on: NodeJS.Platform,
		before: (shell: ShellWindow) => void = () => undefined,
	): void {
		Object.defineProperty(process, "platform", { value: on });
		raised.length = 0;
		devhubInFront = false;
		shell = newShell(false);
		window = fake(shell);
		window.visible = false;
		window.inFront = false;
		before(shell);
		window.emit("ready-to-show");
	}

	afterEach(() => {
		Object.defineProperty(process, "platform", { value: platform });
	});

	it("is taken once, when the document first asks where it is", () => {
		start("linux");
		expect(raised).toEqual(["showInactive"]);
		shell.keyboardAsked();
		expect(raised).toEqual(["showInactive", "focus"]);
		// The document starting over asks again; the front is not taken again.
		shell.keyboardAsked();
		expect(raised).toEqual(["showInactive", "focus"]);
	});

	it("is taken as the window appears when the document asked before", () => {
		start("linux", (made) => {
			made.keyboardAsked();
		});
		expect(raised).toEqual(["showInactive", "focus"]);
	});

	it("is not taken once the person has gone to another app", () => {
		start("darwin");
		shell.keyboardAsked();
		expect(raised).toEqual(["showInactive"]);
	});

	it("is not taken by a window put away meanwhile", () => {
		start("linux");
		window.hide();
		shell.keyboardAsked();
		expect(raised).toEqual(["showInactive"]);
	});

	it("is not taken from another of DevHub's windows", () => {
		start("linux");
		devhubInFront = true;
		shell.keyboardAsked();
		expect(raised).toEqual(["showInactive"]);
	});
});

describe("links out of the window's document", () => {
	let shell: ShellWindow;

	beforeEach(() => {
		openedExternally.length = 0;
		// The app's one way to open a link (`PagesShown.openLink`).
		setLinkOpener((url) => {
			openedExternally.push(url);
			return Promise.resolve();
		});
		shell = new ShellWindow(
			"preload.js",
			"devhub-app://shell/index.html",
			undefined,
			"hidden",
			{ width: 1440, height: 900 },
		);
	});

	function navigate(url: string): boolean {
		let prevented = false;
		for (const listener of fake(shell).contentsListeners.get("will-navigate") ??
			[]) {
			listener({ preventDefault: () => (prevented = true) }, url);
		}
		return prevented;
	}

	it("sends a page's window.open to the browser and mints no window", () => {
		// xterm's stock OSC 8 handler is a `window.open`, and Electron's default
		// answer to one is a new BrowserWindow wearing DevHub's preload with a
		// stranger's page inside it. There is no such window.
		const answer = fake(shell).windowOpenHandler?.({
			url: "https://example.com/docs",
		});
		expect(answer).toEqual({ action: "deny" });
		expect(openedExternally).toEqual(["https://example.com/docs"]);
	});

	it("sends a navigation away from the shell's own scheme to the browser", () => {
		expect(navigate("https://example.com/docs")).toBe(true);
		expect(openedExternally).toEqual(["https://example.com/docs"]);
	});

	it("refuses a bare window.open without troubling the browser", () => {
		// `window.open()` with no URL asks for a blank window to write into.
		// There is no such window here, and `about:blank` is not a link.
		const answer = fake(shell).windowOpenHandler?.({ url: "about:blank" });
		expect(answer).toEqual({ action: "deny" });
		expect(openedExternally).toEqual([]);
	});

	it("never replaces the shell's own page, not even with itself, and sends nothing out for it", () => {
		// A reload is not a navigation; anything that would be one would take
		// every live region with it.
		expect(navigate("devhub-app://shell/index.html")).toBe(true);
		expect(navigate("about:blank")).toBe(true);
		expect(openedExternally).toEqual([]);
	});
});

describe("the shell window's focus reporting", () => {
	it("tells the model, starting with the answer as it stands", () => {
		// The model cannot see this for itself — a document keeps its DOM focus
		// while the window behind it is deactivated — and it needs it to know
		// whether anybody is looking at the Agent on screen. Registering
		// publishes the current answer, so the model does not start on an
		// assumption.
		const shell = newShell();
		const window = fake(shell);
		const reported: boolean[] = [];
		window.inFront = true;
		shell.onWindowFocusChanged((focused) => reported.push(focused));
		expect(reported).toEqual([true]);

		window.inFront = false;
		window.emit("blur");
		window.inFront = true;
		window.emit("focus");
		expect(reported).toEqual([true, false, true]);
	});
});

/**
 * When DevHub may come to the front, and when it may only move the keyboard.
 *
 * The two were one act — `reveal` placed the keyboard, and
 * `webContents.focus()` makes a window key on macOS — so everything that
 * revealed anything raised the window. A reveal follows every projection
 * change, so an Agent ticking or a HEAD moving put DevHub in front of whatever
 * the person was looking at; measured on an idle instance, the window went to
 * the background and DevHub called `focus()` five milliseconds later.
 */
describe("when the shell window may come to the front", () => {
	let shell: ShellWindow;
	let window: FakeWindow;

	beforeEach(() => {
		raised.length = 0;
		devhubInFront = false;
		focused = undefined;
		shell = newShell();
		window = fake(shell);
	});

	it("declines to move the keyboard while another window is in front", () => {
		// The Settings window, an undocked Web Inspector, another application:
		// all of them are this one fact. `focus()` here would have made this
		// window key.
		showAgent(shell);
		window.inFront = false;
		focused = undefined;

		showSidebar(shell);
		showAgent(shell);
		expect(focused).toBeUndefined();
		expect(raised).toEqual([]);
	});

	it("declines while a docked Web Inspector holds the keyboard", () => {
		// The one case the window's own focus cannot tell apart: the inspector
		// is a view onto these same contents, in this same window.
		showAgent(shell);
		window.webContents.devToolsFocused = true;
		focused = undefined;

		showSidebar(shell);
		expect(focused).toBeUndefined();
	});

	it("places the keyboard when the window comes back, without raising", () => {
		// What makes declining safe rather than lossy: the answer is asked
		// again the moment the window is key, from the window's own event.
		showAgent(shell);
		window.inFront = false;
		window.emit("blur");
		focused = undefined;
		raised.length = 0;
		window.sent.length = 0;

		window.inFront = true;
		window.emit("focus");
		expect(focused).toBe(window.webContents.id);
		expect(lastPlacement(shell)?.identity).toEqual({ kind: "agents" });
		expect(raised).toEqual([]);
	});

	it("raises when a command line asks for DevHub", () => {
		window.inFront = false;
		focused = undefined;
		shell.raise();
		expect(raised).toEqual(["show", "focus", "app.focus"]);
		// Not the keyboard: macOS has not made the window key yet, and the
		// window's own `focus` event is what asks once it has.
		expect(focused).toBeUndefined();
	});

	it("raises on an app activation only for a window that was put away", () => {
		window.visible = false;
		shell.raiseFromAppActivation();
		expect(raised).toEqual(["show", "focus", "app.focus"]);

		// A visible window needs nothing: macOS has already brought forward
		// whichever window was clicked, and that may be the Settings window.
		raised.length = 0;
		shell.raiseFromAppActivation();
		expect(raised).toEqual([]);
	});

	it("takes a minimised window out of the Dock first: it is not shown there", () => {
		window.inFront = false;
		window.minimised = true;
		shell.raise();
		expect(raised).toEqual(["restore", "show", "focus", "app.focus"]);
	});

	it("comes forward with what the person asked for from another of DevHub's windows, and only then", () => {
		// It has the keys already: nothing to raise.
		showAgent(shell);
		shell.modals.openModal({ kind: "workspace-picker" });
		expect(raised).toEqual([]);

		// Settings has them, or the menu bar was used with this one put away.
		window.inFront = false;
		devhubInFront = true;
		focused = undefined;
		shell.modals.openModal({ kind: "workspace-picker" });
		expect(raised).toEqual(["show", "focus", "app.focus"]);
		// The window's own `focus` event places the keyboard.
		expect(focused).toBeUndefined();

		// What an Agent waits for stays in the window.
		raised.length = 0;
		shell.modals.openModal(
			{ kind: "trust-review", review: { sheetId: "b1", entries: [] } },
			undefined,
		);
		expect(raised).toEqual([]);
	});

	describe("for a person who is in another app by then", () => {
		let told: string[];
		beforeEach(() => {
			vi.useFakeTimers();
			told = [];
			shell.onWaitsHere(({ body }) => told.push(body));
			window.inFront = false;
			devhubInFront = false;
		});
		afterEach(() => {
			vi.useRealTimers();
		});
		const question = { title: "続けますか？", question: "", rows: [] };

		it("stays where it is, and what waits is told as an Agent's question is", () => {
			void shell.modals.ask(question, anAct());
			expect(told).toEqual([]);
			vi.advanceTimersByTime(NOTIFICATION_DEBOUNCE_MS);
			expect(told).toEqual(["答えを待っています: 続けますか？"]);
			expect(raised).toEqual([]);

			// An Agent's own question is not the person's act; a list asks nothing.
			void shell.modals.ask(question, undefined);
			shell.modals.openModal({ kind: "workspace-picker" });
			shell.comeForward();
			vi.advanceTimersByTime(NOTIFICATION_DEBOUNCE_MS);
			expect(told).toHaveLength(1);
			expect(raised).toEqual([]);
		});

		it("is not told of what they are back at, a dialog of the system's having closed", () => {
			void shell.modals.ask(question, anAct());
			window.inFront = true;
			vi.advanceTimersByTime(NOTIFICATION_DEBOUNCE_MS);
			expect(raised).toEqual([]);

			// Back in another of DevHub's windows: this one comes forward.
			window.inFront = false;
			void shell.modals.ask(question, anAct());
			devhubInFront = true;
			vi.advanceTimersByTime(NOTIFICATION_DEBOUNCE_MS);
			expect(raised).toEqual(["show", "focus", "app.focus"]);
			expect(told).toEqual([]);
		});
	});
});

describe("the window's first appearance", () => {
	/** A person's close, as Electron gives it: an event the window may prevent. */
	const close = (window: FakeWindow) => {
		window.emit("close", { preventDefault: () => undefined });
	};

	it("appears with its document's first paint", () => {
		raised.length = 0;
		const window = fake(newShell());
		window.visible = false;
		window.emit("ready-to-show");
		expect(window.visible).toBe(true);
		// Without the keyboard: there is nothing to type into yet.
		expect(raised).toEqual(["showInactive"]);
	});

	it("a close hides it", () => {
		const window = fake(newShell());
		window.visible = false;
		window.emit("ready-to-show");
		close(window);
		expect(window.visible).toBe(false);
	});

	it("raised before its first paint and closed, the paint does not show it again", () => {
		// `devhub <folder>` answered while the document is still loading, a
		// person closing the window, then the first paint.
		const shell = newShell();
		const window = fake(shell);
		window.visible = false;
		shell.raise();
		close(window);
		raised.length = 0;
		window.emit("ready-to-show");
		expect(window.visible).toBe(false);
		expect(raised).toEqual([]);
	});
});

/**
 * There is one window, and the chrome mode is not one of its arguments.
 *
 * DevHub's title bar has to be the Sidebar's colour, which a native bar cannot
 * be, so the bar is drawn by the page and the window is a `hiddenInset` one in
 * both modes. An option builder that took the mode again would be a second
 * place the two chromes could differ.
 */
describe("shellWindowOptions", () => {
	it("builds the same transparent-bar window whatever the mode says", () => {
		expect(shellWindowOptions("preload.js", undefined)).toMatchObject({
			titleBarStyle: "hiddenInset",
			title: WINDOW_TITLES.shell,
		});
	});

	it("places the traffic lights from the bar's height, not where hiddenInset drops them", () => {
		expect(
			shellWindowOptions("preload.js", undefined).trafficLightPosition,
		).toEqual(trafficLightPosition());
	});

	it("does not take the mode at all", () => {
		// The signature is the assertion: two arguments, neither of them the
		// chrome. A third would mean the window had started to care again.
		expect(shellWindowOptions).toHaveLength(2);
	});

	it("still decides its material by whether there is a palette", () => {
		expect(shellWindowOptions("preload.js", undefined).vibrancy).toBe(
			"sidebar",
		);
		// Painted, the window's own ground is the palette's chrome: what shows
		// before the page draws is the colour the page then draws.
		const painted = shellWindowOptions("preload.js", {
			chrome: "#101010",
		} as ShellPalette);
		expect(painted.vibrancy).toBeUndefined();
		expect(painted.backgroundColor).toBe("#101010");
	});

	it("sandboxes the window's document, which holds no webview: a tab's page is a view of main's", () => {
		const prefs = shellWindowOptions("preload.js", undefined).webPreferences;
		expect(prefs).toMatchObject({
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
		});
		expect(prefs?.webviewTag).not.toBe(true);
	});
});
