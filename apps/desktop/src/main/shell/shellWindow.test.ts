import { CANCELLED, rowPicked } from "../../ipc/quickPick.js";
import { NO_PAGES } from "../../model/workspacePages.js";
import { single, putInNewTab } from "../../model/layoutTree.js";
import { aNewPane, laidWith, pageOfPane } from "../../model/layout.testKit.js";
import { aWorkspaceId } from "../../model/ids.testKit.js";
import { anAct } from "../questions/questions.testKit.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOTIFICATION_DEBOUNCE_MS } from "./agentNotifications.js";

let focused: number | undefined;

let counter = 0;
function nextId(): number {
	counter += 1;
	return counter;
}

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
		focusedFrame: { parent: null } as { parent: object | null } | null,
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
		emit: (event: string, ...args: unknown[]) => {
			for (const listener of this.contentsListeners.get(event) ?? [])
				listener(...args);
		},
	};
	destroyed = false;
	isDestroyed(): boolean {
		return this.destroyed;
	}
	/** In front unless a test says otherwise: most are of a window being worked in. */
	inFront = true;
	isFocused(): boolean {
		return this.inFront;
	}
	static getFocusedWindow(): object | null {
		return devhubInFront ? {} : null;
	}
	minimised = false;
	isMinimized(): boolean {
		return this.minimised;
	}
	restore(): void {
		this.minimised = false;
		raised.push("restore");
	}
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
	/** What brings the window to the front is recorded, in order. */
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

let devhubInFront = false;

/** The whole of what puts DevHub in front. */
const raised: string[] = [];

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

const unopened = (): ShellWindow =>
	new ShellWindow(
		"preload.js",
		"devhub-app://shell/index.html",
		undefined,
		"hidden",
		{ width: 1440, height: 900 },
	);
function newShell(follows = true): ShellWindow {
	const shell = unopened();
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
	listens(WINDOW_CALLS.onWindowArrangement, () => shell.arrangement());
	if (follows)
		listens(WINDOW_CALLS.onPlaceKeyboard, () => shell.keyboardAsked());
	return shell;
}

const fake = (shell: ShellWindow): FakeWindow =>
	FakeWindow.made.find((one) => Object.is(one, shell.window))!;

function lastPlacement(shell: ShellWindow): KeyboardPlacedWire | undefined {
	return said(shell)
		.filter(([channel]) => channel === WINDOW_CALLS.onPlaceKeyboard.channel)
		.at(-1)?.[1] as KeyboardPlacedWire | undefined;
}

/**
 * Each part of a turn's one message (`documentOutbox.ts`) as its own; the turn
 * is ended.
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

function lastArrangement(
	shell: ShellWindow,
): WindowArrangementWire | undefined {
	return said(shell)
		.filter(([channel]) => channel === WINDOW_CALLS.onWindowArrangement.channel)
		.at(-1)?.[1] as WindowArrangementWire | undefined;
}

function showAgent(shell: ShellWindow): void {
	shell.setLayoutState({
		...BASE,
		surface: { kind: "agent" },
		keyboard: "agents",
	});
}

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

	it("gives the keys to an Editor window's pane, before and after its page is made", () => {
		const windowId = pageOfPane("p1");
		shell.syncTrees([
			{
				editorKey: "/a",
				workspaceId: W,
				...laidWith(single(aNewPane("p1")), { [windowId]: { kind: "editor" } }),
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
			paneId: "p1",
			page: { id: windowId, content: { kind: "editor" } },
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
			{ kind: "page", pageKind: "terminal", terminal: true },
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
		// The document's own focus.
		shell.documentToTakeKeys();
		expect(type("a")).toBe(false);
		// A frame has the keys.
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
			region: { kind: "page", pageKind: "terminal", terminal: true },
			placed: false,
		});
		expect(shell.focusedRegion()).toBe("terminal");
		for (const [pageKind, place] of [
			["terminal", "terminal"],
			["agent", "agents"],
			// Typed to Agents.
			["group", "agents"],
			// The Orchestrator's screen.
			["board", "agents"],
			["editor", "editor"],
			["browser", "pageHost"],
			["extension", "page"],
		] as const) {
			shell.regionFocused({
				region: { kind: "page", pageKind, terminal: false },
				placed: false,
			});
			expect(shell.focusedRegion(), pageKind).toBe(place);
		}
		shell.regionFocused({
			region: { kind: "page", pageKind: "agent", terminal: true },
			placed: false,
		});
		expect(shell.focusedRegion()).toBe("terminal");
		// The tree's strip, or a placeholder.
		shell.regionFocused({ region: { kind: "tree" }, placed: false });
		expect(shell.focusedRegion()).toBe("shell");
		shell.regionFocused({ region: { kind: "picker" }, placed: false });
		expect(shell.focusedRegion()).toBe("modal");
	});

	it("gives the keyboard to a standing question, and back when it goes", () => {
		showAgent(shell);
		const id = shell.modals.openModal({ kind: "workspace-picker" });
		expect(lastPlacement(shell)?.identity).toEqual({ kind: "picker" });
		showSidebar(shell);
		expect(lastPlacement(shell)?.identity).toEqual({ kind: "picker" });
		shell.modals.closeModal(id, CANCELLED);
		expect(lastPlacement(shell)?.identity).toEqual({ kind: "sidebar" });
	});

	it("leaves the keyboard where it is for a question that came up by itself, until a press on it", () => {
		showAgent(shell);
		const { identity: before, sequence } = lastPlacement(shell)!;
		// Landed: on its way still, the test below.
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
	 * macOS restores the keyboard to whatever held it before the app went away,
	 * and the window's own `focus` event is the only thing that runs.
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

	it("answers a choice with what was chosen, and none when dismissed", async () => {
		const chosen = shell.modals.choose({
			kind: "recently-closed",
			rows: [],
		});
		const [first] = shell.modals.openModals();
		shell.modals.closeModal(first!.id, rowPicked(2));
		expect(await chosen).toBe(2);

		const dismissed = shell.modals.choose({
			kind: "recently-closed",
			rows: [],
		});
		const [second] = shell.modals.openModals();
		shell.modals.closeModal(second!.id, CANCELLED);
		expect(await dismissed).toBeUndefined();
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
		const one = {
			editorKey: "/a",
			workspaceId: W,
			...laidWith(single(aNewPane("p1"))),
		};
		const other = {
			editorKey: "/b",
			workspaceId: aWorkspaceId("other"),
			...laidWith(single(aNewPane("p2"))),
		};
		shell.syncTrees([one, other]);
		const first = lastArrangement(shell);
		expect(treeOf(first, W)).toEqual(one);
		expect(treeOf(first, aWorkspaceId("other"))).toEqual(other);
		expect(treeOf(first, aWorkspaceId("none"))).toBeUndefined();
		const next = {
			...other,
			...laidWith(putInNewTab(other.layout!, aNewPane("p3"), true)),
		};
		shell.syncTrees([one, next]);
		const second = lastArrangement(shell);
		expect(treeOf(second, aWorkspaceId("other"))).toEqual(next);
	});

	it("is every region main keeps, with its instance, when that moves", () => {
		const shell = newShell();
		shell.syncTrees([{ editorKey: "/a", workspaceId: W, ...NO_PAGES }]);
		shell.syncPageHosts([W]);
		shell.syncEditorViews([W]);
		const arrangement = lastArrangement(shell);
		expect(arrangement?.trees).toEqual([
			{ editorKey: "/a", workspaceId: W, ...NO_PAGES },
		]);
		expect(arrangement?.sides).toEqual([
			{ workspaceId: W, instance: expect.any(Number) },
		]);
		expect(arrangement?.editors).toEqual([
			{ workspaceId: W, instance: expect.any(Number) },
		]);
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
		// A browser's page, the diagrams frame.
		fake(shell).webContents.emit("did-start-loading");
		expect(restarted).toBe(0);
		expect(shell.arrangement().sides[0]?.instance).toBe(before);
		// A reload, or the renderer gone and reloaded.
		fake(shell).webContents.emit("did-navigate");
		expect(restarted).toBe(1);
		expect(shell.focusedRegion()).toBe("shell");
		shell.syncPageHosts([W]);
		fake(shell).webContents.emit("did-finish-load");
		expect(shell.arrangement().sides[0]?.instance).not.toBe(before);
	});

	it("says a browser tab is in view only while a pane shows it", () => {
		const shell = newShell();
		const web = { kind: "browser" } as const;
		shell.syncTrees([
			{
				editorKey: "/a",
				workspaceId: W,
				...laidWith(
					putInNewTab(single(aNewPane("p1")), aNewPane("p2"), false),
					{ [pageOfPane("p1")]: web, [pageOfPane("p2")]: web },
				),
			},
			{
				editorKey: "/b",
				workspaceId: aWorkspaceId("other"),
				...laidWith(single(aNewPane("p3")), { [pageOfPane("p3")]: web }),
			},
		]);
		shell.setLayoutState({
			...BASE,
			surface: { kind: "editor", editorKey: "/a" },
			keyboard: "editor",
		});
		expect(shell.pageInView(pageOfPane("p1"))).toBe(true);
		expect(shell.pageInView(pageOfPane("p2"))).toBe(false);
		expect(shell.pageInView(pageOfPane("p3"))).toBe(false);
	});
});

describe("the window's document", () => {
	it("runs at openPage, once, and nothing else runs in the window", () => {
		loaded.length = 0;
		const shell = unopened();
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

describe("the keyboard of a window that came up by itself", () => {
	const platform = process.platform;
	let shell: ShellWindow;
	let window: FakeWindow;

	/** Made hidden, with no window in front. */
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
		setLinkOpener((url) => {
			openedExternally.push(url);
			return Promise.resolve();
		});
		shell = unopened();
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
		// What xterm's stock OSC 8 handler does. Electron's default answer is a new
		// BrowserWindow wearing DevHub's preload, with a stranger's page inside it.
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
		const answer = fake(shell).windowOpenHandler?.({ url: "about:blank" });
		expect(answer).toEqual({ action: "deny" });
		expect(openedExternally).toEqual([]);
	});

	it("never replaces the shell's own page, not even with itself, and sends nothing out for it", () => {
		expect(navigate("devhub-app://shell/index.html")).toBe(true);
		expect(navigate("about:blank")).toBe(true);
		expect(openedExternally).toEqual([]);
	});
});

describe("the shell window's focus reporting", () => {
	it("tells the model, starting with the answer as it stands", () => {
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
		showAgent(shell);
		window.inFront = false;
		focused = undefined;

		showSidebar(shell);
		showAgent(shell);
		expect(focused).toBeUndefined();
		expect(raised).toEqual([]);
	});

	it("declines while a docked Web Inspector holds the keyboard", () => {
		showAgent(shell);
		window.webContents.devToolsFocused = true;
		focused = undefined;

		showSidebar(shell);
		expect(focused).toBeUndefined();
	});

	it("places the keyboard when the window comes back, without raising", () => {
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
		// macOS has not made the window key yet.
		expect(focused).toBeUndefined();
	});

	it("raises on an app activation only for a window that was put away", () => {
		window.visible = false;
		shell.raiseFromAppActivation();
		expect(raised).toEqual(["show", "focus", "app.focus"]);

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
		showAgent(shell);
		shell.modals.openModal({ kind: "workspace-picker" });
		expect(raised).toEqual([]);

		// Settings has the keys, or the menu bar was used with this one put away.
		window.inFront = false;
		devhubInFront = true;
		focused = undefined;
		shell.modals.openModal({ kind: "workspace-picker" });
		expect(raised).toEqual(["show", "focus", "app.focus"]);
		expect(focused).toBeUndefined();

		// What an Agent waits for.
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

			// An Agent's own question; a list.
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

			// Back in another of DevHub's windows.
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
	/** A person's close, as Electron gives it. */
	const close = (window: FakeWindow) => {
		window.emit("close", { preventDefault: () => undefined });
	};

	it("appears with its document's first paint", () => {
		raised.length = 0;
		const window = fake(newShell());
		window.visible = false;
		window.emit("ready-to-show");
		expect(window.visible).toBe(true);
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
		// `devhub <folder>` answered while the document still loads, and the person
		// closing the window.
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
		// The chrome mode is not an argument: a second place where the two chromes
		// could differ.
		expect(shellWindowOptions).toHaveLength(2);
	});

	it("still decides its material by whether there is a palette", () => {
		expect(shellWindowOptions("preload.js", undefined).vibrancy).toBe(
			"sidebar",
		);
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
