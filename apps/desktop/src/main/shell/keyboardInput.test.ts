/**
 * The chord layer against the events Electron actually delivers.
 *
 * `keyRouter.test.ts` tests the decision; this tests the whole path from an
 * `Input` object to a command, including what only the real event shape can
 * show: that a completed chord is `preventDefault`ed, and that the character
 * Chromium reports — not the physical key — is what a chord is matched by.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../electron.js", () => ({
	electron: {
		app: { on: () => undefined },
		webContents: { getAllWebContents: () => [] },
	},
}));

const {
	handleInput,
	isPointerInteraction,
	resetChordRouterForTests,
	runBinding,
} = await import("./keyboard.js");
const { SHELL_ORIGIN } = await import("./shellPageProtocol.js");
type KeySurface = import("./keySurface.js").KeySurface;
type DocumentRegion = import("./keySurface.js").DocumentRegion;

type ChordHost = Parameters<typeof handleInput>[0];

/** One `Input`, with the fields Electron fills in and nothing invented. */
function input(
	code: string,
	key: string,
	overrides: Partial<Electron.Input> = {},
): Electron.Input {
	return {
		type: "keyDown",
		key,
		code,
		isAutoRepeat: false,
		isComposing: false,
		shift: false,
		control: false,
		alt: false,
		meta: false,
		location: 0,
		modifiers: [],
		...overrides,
	} as unknown as Electron.Input;
}

const PREFIX = input("KeyQ", "q", { meta: true });
/** A page of somebody else's: a browser tab's, whose keys are its own. */
const PAGE: KeySurface = { url: "https://example.com/" };
const region = (name: DocumentRegion): KeySurface => ({ region: name });

const SNAPSHOT = {
	schemaVersion: 1,
	revision: 1,
	readiness: "ready",
	editorHost: { status: "ready" },
	layout: { kind: "editor", editorKey: "workspace-editor:s-0" },
	// On Scratch — today's daily folder, a workspace with nothing in it.
	selection: {
		context: { kind: "workspace", workspaceId: "s-0" },
		presentation: "full",
	},
	scratchWorkspaceId: "s-0",
	sidebar: { width: 248 },
	splitRatio: 0.55,
	smartButtons: {},
	// One workspace with one Agent, unread, so that every cycle — including the
	// one narrowed to unread Agents — has somewhere to go and a chord that was
	// recognised is visibly distinct from one that was not.
	workspaces: [
		{
			id: "s-0",
			label: "Scratch",
			root: "/workspaces/junk/20260923",
			selectedPath: "/workspaces/junk/20260923",
			state: { kind: "available" },
			canCreateAgent: true,
			agents: [],
		},
		{
			id: "w-1",
			label: "widget",
			root: "/workspaces/widget",
			selectedPath: "/workspaces/widget",
			state: { kind: "available" },
			pinned: true,
			canCreateAgent: true,
			agents: [
				{
					id: "a-1",
					workspaceId: "w-1",
					displayName: "Claude",
					ordinal: 1,
					profileId: "claude",
					status: "idle",
					runtimeHealth: "healthy",
					controlState: { kind: "running" },
					unread: "idle",
					activity: undefined,
					injection: {
						queued: 0,
						waitingFor: "nothing_queued",
						lastResult: undefined,
					},
				},
			],
		},
	],
} as unknown as ReturnType<ChordHost["snapshot"]>;

function host(zoomActs = true) {
	const calls: string[] = [];
	/** Where `interacted` was said, apart from `calls`: almost every key is one. */
	const interactions: KeySurface[] = [];
	const record =
		(name: string) =>
		(...args: unknown[]) => {
			calls.push([name, ...args.map(String)].join(" "));
		};
	const chordHost: ChordHost = {
		snapshot: () => SNAPSHOT,
		runExtensionCommand: record("runExtensionCommand"),
		reportKeyFailure: record("reportKeyFailure"),
		selectContext: record("selectContext"),
		setOrchestratorMode: record("setOrchestratorMode"),
		restartOrchestrator: record("restartOrchestrator"),
		showOrchestratorTerminal: record("showOrchestratorTerminal"),
		swapOrchestratorFocus: record("swapOrchestratorFocus"),
		toggleOrchestratorTerminal: record("toggleOrchestratorTerminal"),
		openOrchestratorRequest: record("openOrchestratorRequest"),
		interacted: (surface) => {
			interactions.push(surface);
		},
		surfaceOf: () => PAGE,
		swapSplitFocus: record("swapSplitFocus"),
		manageWorkspace: record("manageWorkspace"),
		manageAgent: record("manageAgent"),
		cyclePaneFocus: record("cyclePaneFocus"),
		runPaneCommand: record("runPaneCommand"),
		toggleTerminal: record("toggleTerminal"),
		switchSideTab: record("switchSideTab"),
		showSideTab: record("showSideTab"),
		showPage: record("showPage"),
		closePage: record("closePage"),
		toggleSideTerminal: record("toggleSideTerminal"),
		browserTakeOver: record("browserTakeOver"),
		toggleBrowserAgents: record("toggleBrowserAgents"),
		browserPickElement: record("browserPickElement"),
		toggleMarkdownPreview: record("toggleMarkdownPreview"),
		openEditorFileInBrowser: record("openEditorFileInBrowser"),
		focusSidebar: record("focusSidebar"),
		toggleSidebar: record("toggleSidebar"),
		togglePlace: record("togglePlace"),
		openWorkspacePicker: record("openWorkspacePicker"),
		openTabPicker: record("openTabPicker"),
		openAgentPicker: record("openAgentPicker"),
		openIssuePicker: record("openIssuePicker"),
		openAgentActions: record("openAgentActions"),
		renameAgent: record("renameAgent"),
		markAgentUnread: record("markAgentUnread"),
		dismissAlert: record("dismissAlert"),
		openNotificationHistory: record("openNotificationHistory"),
		terminalZoom: (direction) => {
			calls.push(`terminalZoom ${direction}`);
			return zoomActs;
		},
		navigateHistory: (direction) => {
			calls.push(`navigateHistory ${direction}`);
			return zoomActs;
		},
		closeAgent: record("closeAgent"),
		restartAgent: record("restartAgent"),
		closeWorkspace: record("closeWorkspace"),
		reopenClosed: record("reopenClosed"),
		openRecentlyClosed: record("openRecentlyClosed"),
		attachContainer: record("attachContainer"),
		detachContainer: record("detachContainer"),
		reopenInContainer: record("reopenInContainer"),
		openContainerTerminal: record("openContainerTerminal"),
		reorderEntries: record("reorderEntries"),
		refreshRepositories: record("refreshRepositories"),
		openChordHelp: record("openChordHelp"),
		openSettings: record("openSettings"),
		openLog: record("openLog"),
		previewColorTheme: record("previewColorTheme"),
		openTaskManager: record("openTaskManager"),
		openTokenManager: record("openTokenManager"),
		installCli: record("installCli"),
		restartTerminals: record("restartTerminals"),
		openCommandLine: record("openCommandLine"),
		copyLink: record("copyLink"),
	};
	return { calls, chordHost, interactions };
}

/** Feed a sequence, and report what was taken and what was run. */
function type(
	chordHost: ChordHost,
	events: readonly Electron.Input[],
	url: KeySurface = PAGE,
): readonly boolean[] {
	const taken: boolean[] = [];
	for (const event of events) {
		let wasTaken = false;
		handleInput(
			chordHost,
			event,
			url,
			() => {
				wasTaken = true;
			},
			() => undefined,
		);
		taken.push(wasTaken);
	}
	return taken;
}

/**
 * What a command id looks like once it has run against this snapshot.
 *
 * The cycles all end in a selection, so they are one string; the pickers name
 * themselves. Written here rather than asserted inline so a layout matrix can
 * say only which *command* each key reached.
 */
function named(commandId: string): string {
	switch (commandId) {
		case "add_workspace":
			return "openWorkspacePicker";
		case "open_settings":
			return "openSettings";
		case "show_chord_help":
			return "openChordHelp";
		default:
			// previous_agent, next_agent, next_workspace: all selections.
			return "selectContext [object Object] undefined";
	}
}

describe("a chord, as Electron delivers it", () => {
	beforeEach(() => {
		resetChordRouterForTests();
	});

	/**
	 * `Cmd+Q :` opens the command line on whichever layout made the colon:
	 * Shift and the semicolon key on a US keyboard, the unshifted key beside L
	 * (`Quote`) on a JIS one. The character is the stroke.
	 */
	it.each([
		["US", input("Semicolon", ":", { shift: true })],
		["JIS", input("Quote", ":")],
	])("opens the command line on prefix + ':' (%s)", (_layout, colon) => {
		const { calls, chordHost } = host();
		expect(type(chordHost, [PREFIX, colon])).toEqual([true, true]);
		expect(calls).toEqual(["openCommandLine"]);
	});

	it("does not open the command line on a semicolon", () => {
		const { calls, chordHost } = host();
		type(chordHost, [PREFIX, input("Semicolon", ";")]);
		expect(calls).toEqual([]);
	});

	it("swallows the prefix and the second stroke, and runs the command", () => {
		const { calls, chordHost } = host();
		const taken = type(chordHost, [PREFIX, input("KeyF", "f")]);
		expect(taken).toEqual([true, true]);
		expect(calls).toEqual(["openWorkspacePicker"]);
	});

	/**
	 * One queue for the application, not one per surface.
	 *
	 * The keyboard moving between a browser's page (a web contents of its
	 * own) and the window's document is what using DevHub looks like. The
	 * prefix is armed over a page here and completed in the document — a
	 * different surface, which is all a focus move is to this layer — and it
	 * is the same chord.
	 */
	it("completes on one surface what was armed on another", () => {
		const { calls, chordHost } = host();
		expect(type(chordHost, [PREFIX], PAGE)).toEqual([true]);
		expect(type(chordHost, [input("KeyF", "f")], region("shell"))).toEqual([
			true,
		]);
		expect(calls).toEqual(["openWorkspacePicker"]);
	});

	/**
	 * And between the document's regions, which is the move that is routine:
	 * clicking a Sidebar row and then typing into an Agent. Every pair is
	 * asserted rather than one of them, because the thing being asserted is
	 * that this layer does not care which region it is in.
	 */
	it("completes a chord across any two regions, or a page", () => {
		const pages = [
			region("shell"),
			region("sidebar"),
			region("agents"),
			region("conversations"),
			region("modal"),
			PAGE,
		];
		for (const armed of pages) {
			for (const finished of pages) {
				resetChordRouterForTests();
				const { calls, chordHost } = host();
				expect(type(chordHost, [PREFIX], armed)).toEqual([true]);
				expect(type(chordHost, [input("KeyF", "f")], finished)).toEqual([true]);
				expect(calls).toEqual(["openWorkspacePicker"]);
			}
		}
	});

	/**
	 * Where `Cmd+Q Shift+J` arrives is the model's to say — only the model
	 * remembers the way back — so what travels to the host is the place.
	 */
	it("hands the jump to Scratch to the host", () => {
		const { calls, chordHost } = host();
		type(chordHost, [PREFIX, input("KeyJ", "J", { shift: true })]);
		expect(calls).toEqual(["togglePlace scratch"]);
	});

	it("hands Shift+O to the Orchestrator toggle, and leaves the bare o to the panes", () => {
		const { calls, chordHost } = host();
		type(chordHost, [PREFIX, input("KeyO", "O", { shift: true })]);
		expect(calls).toEqual(["togglePlace orchestrator"]);
	});

	it("hands the bare o on the Orchestrator row to its conversation/board swap", () => {
		const { calls, chordHost } = host();
		const onOrchestrator = (agent: string | undefined) => ({
			...chordHost,
			snapshot: () =>
				({
					...SNAPSHOT,
					selection: {
						context: { kind: "orchestrator" },
						presentation: "full",
					},
					...(agent === undefined ? {} : { orchestratorAgentId: agent }),
				}) as unknown as ReturnType<ChordHost["snapshot"]>,
		});
		const taken = type(onOrchestrator("a-1"), [PREFIX, input("KeyO", "o")]);
		expect(taken).toEqual([true, true]);
		expect(calls).toEqual(["swapOrchestratorFocus"]);
		// No orchestrator assigned: the screen is the board and Start.
		calls.length = 0;
		type(onOrchestrator(undefined), [PREFIX, input("KeyO", "o")]);
		expect(calls).toEqual([]);
		// Cmd+Q Cmd+J there: the screen's terminal and back, from the
		// terminal too (the chord is DevHub's before the terminal sees it).
		const taken2 = type(onOrchestrator("a-1"), [
			PREFIX,
			input("KeyJ", "j", { meta: true }),
		]);
		expect(taken2).toEqual([true, true]);
		expect(calls).toEqual(["toggleOrchestratorTerminal"]);
	});

	it("keeps the chord through the Shift that arrives before the key", () => {
		// The sequence the reporter typed. `ShiftLeft` is not taken, because a
		// surface underneath is entitled to know Shift went down; the `P` is.
		const { calls, chordHost } = host();
		const taken = type(chordHost, [
			PREFIX,
			input("ShiftLeft", "Shift", { shift: true }),
			input("KeyP", "P", { shift: true }),
		]);
		expect(taken).toEqual([true, false, true]);
		// `Shift+P` from Scratch steps back to the last workspace.
		expect(calls).toEqual(["selectContext [object Object] undefined"]);
	});

	/**
	 * The same chord on two keyboards.
	 *
	 * A JIS keyboard does not put punctuation where a US one does, and matching
	 * the physical key therefore selected the key one to the left of the one the
	 * person was looking at. The character does not move.
	 */
	describe.each([
		{
			layout: "US",
			rows: [
				{ key: "[", code: "BracketLeft", reaches: "previous_agent" },
				{ key: "]", code: "BracketRight", reaches: "next_agent" },
				{ key: "{", code: "BracketLeft", reaches: "previous_unread_agent" },
				{ key: "}", code: "BracketRight", reaches: "next_unread_agent" },
				{ key: "<", code: "Comma", reaches: "open_settings" },
				{ key: "?", code: "Slash", reaches: "show_chord_help" },
				{ key: "f", code: "KeyF", reaches: "add_workspace" },
			],
		},
		{
			layout: "JIS",
			rows: [
				{ key: "[", code: "BracketRight", reaches: "previous_agent" },
				{ key: "]", code: "Backslash", reaches: "next_agent" },
				{ key: "{", code: "BracketRight", reaches: "previous_unread_agent" },
				{ key: "}", code: "Backslash", reaches: "next_unread_agent" },
				// The key a US keyboard reads as `{` is `@` here, and `@` is no
				// chord: it cancels rather than firing the wrong command.
				{ key: "@", code: "BracketLeft", reaches: undefined },
				{ key: "<", code: "Comma", reaches: "open_settings" },
				{ key: "?", code: "Slash", reaches: "show_chord_help" },
				{ key: "f", code: "KeyF", reaches: "add_workspace" },
			],
		},
	])("on a $layout keyboard", ({ rows }) => {
		it.each(rows)("$key ($code) reaches $reaches", ({ key, code, reaches }) => {
			resetChordRouterForTests();
			const { calls, chordHost } = host();
			type(chordHost, [
				PREFIX,
				input("ShiftLeft", "Shift", { shift: true }),
				input(code, key, { shift: !/^[a-z[\]]$/u.test(key) }),
			]);
			expect(calls).toEqual(reaches === undefined ? [] : [named(reaches)]);
		});
	});

	/**
	 * A key that arrives with no character is no stroke, whatever key it was.
	 *
	 * On macOS a key an input method takes never arrives here at all, so these
	 * are what is left: a dead key half-way through an accent, and the names
	 * Chromium gives a key it cannot report. They are not read from their
	 * physical key — that reading was a guess between two layouts — so they
	 * complete nothing, and like any key that completes nothing they end the
	 * chord and are swallowed.
	 */
	it.each(["Process", "Dead", "Unidentified"])(
		"cancels the chord on a key reported as %s",
		(key) => {
			const { calls, chordHost } = host();
			const taken = type(chordHost, [PREFIX, input("KeyF", key)]);
			expect(taken).toEqual([true, true]);
			expect(calls).toEqual([]);
		},
	);

	it("swallows a mistyped second stroke rather than letting it through", () => {
		const { calls, chordHost } = host();
		const taken = type(chordHost, [PREFIX, input("KeyY", "y")]);
		expect(taken).toEqual([true, true]);
		expect(calls).toEqual([]);
	});

	it("leaves everything alone when no prefix is armed", () => {
		const { calls, chordHost } = host();
		const taken = type(chordHost, [
			input("KeyF", "f"),
			input("KeyP", "P", { shift: true }),
			input("ShiftLeft", "Shift", { shift: true }),
		]);
		expect(taken).toEqual([false, false, false]);
		expect(calls).toEqual([]);
	});

	it("ignores everything that is not a key going down", () => {
		const { chordHost } = host();
		const taken = type(chordHost, [
			{ ...PREFIX, type: "keyUp" } as Electron.Input,
			{ ...PREFIX, type: "char" } as Electron.Input,
		]);
		expect(taken).toEqual([false, false]);
	});

	it("still answers the Mac's editing keys on DevHub's own chrome", () => {
		// The other half of this module, unchanged: a chord layer that wanted
		// nothing from the key leaves it to `editingCommands`, and only for the
		// surfaces that have no way to answer it themselves.
		const { chordHost } = host();
		const roles: string[] = [];
		handleInput(
			chordHost,
			input("KeyA", "a", { meta: true }),
			{ url: `${SHELL_ORIGIN}/settings.html` },
			() => undefined,
			(role) => roles.push(role),
		);
		expect(roles).toEqual(["selectAll"]);
		// And not on a browser's page, which answers its own.
		roles.length = 0;
		handleInput(
			chordHost,
			input("KeyA", "a", { meta: true }),
			PAGE,
			() => undefined,
			(role) => roles.push(role),
		);
		expect(roles).toEqual([]);
	});

	/**
	 * The Agent panes' zoom, through the same door and with the same rules.
	 *
	 * Asserted here as well as in `terminalZoom.test.ts` because only this end
	 * shows the two things the matcher cannot: that the key is swallowed, so a
	 * `-` never reaches the terminal, and that a zoom main declined is left
	 * alone entirely.
	 */
	it("zooms the Agent panes, and swallows the key it acted on", () => {
		const { calls, chordHost } = host();
		const taken = type(
			chordHost,
			[
				input("Minus", "_", { meta: true, shift: true }),
				input("Minus", "-", { meta: true }),
				input("Digit0", ")", { meta: true, shift: true }),
			],
			region("agents"),
		);
		expect(taken).toEqual([true, true, true]);
		expect(calls).toEqual([
			"terminalZoom in",
			"terminalZoom out",
			"terminalZoom reset",
		]);
	});

	it("leaves the key alone when the zoom declines it", () => {
		// What a question being up looks like from here: main knows one is,
		// says so, and the key travels on as any unbound chord does.
		const { calls, chordHost } = host(false);
		const taken = type(
			chordHost,
			[input("Minus", "-", { meta: true })],
			region("agents"),
		);
		expect(taken).toEqual([false]);
		expect(calls).toEqual(["terminalZoom out"]);
	});

	it("leaves the find keys to the Agents page, where a GUI Agent's find bar takes them", () => {
		const { calls, chordHost } = host();
		const taken = type(
			chordHost,
			[
				input("KeyF", "f", { meta: true }),
				input("F3", "F3"),
				input("F3", "F3", { shift: true }),
			],
			region("agents"),
		);
		expect(taken).toEqual([false, false, false]);
		expect(calls).toEqual([]);
	});

	it("does not zoom from any other surface", () => {
		for (const url of [region("modal"), region("sidebar"), PAGE]) {
			const { calls, chordHost } = host();
			const taken = type(
				chordHost,
				[input("Minus", "_", { meta: true, shift: true })],
				url,
			);
			expect(taken).toEqual([false]);
			expect(calls).toEqual([]);
		}
	});

	/**
	 * Back and Forward: taken in the document's own regions, never over the
	 * Editor or a browser's page, whose brackets are their own.
	 */
	it("walks the app's history on Cmd+[ and Cmd+] in the document's regions", () => {
		const { calls, chordHost } = host();
		const taken = type(
			chordHost,
			[
				input("BracketLeft", "[", { meta: true }),
				input("BracketRight", "]", { meta: true }),
			],
			region("sidebar"),
		);
		expect(taken).toEqual([true, true]);
		expect(calls).toEqual(["navigateHistory back", "navigateHistory forward"]);
	});

	it("says a key typed into a surface is somebody being there, but not a chord or a history key", () => {
		const { chordHost, interactions } = host();
		type(chordHost, [input("KeyF", "f")]);
		expect(interactions).toEqual([PAGE]);
		// A modifier alone is nobody doing anything yet.
		type(chordHost, [input("ShiftLeft", "Shift", { shift: true })]);
		expect(interactions).toHaveLength(1);
		// Neither stroke of a chord: passing on with Cmd+Q N records nothing.
		type(chordHost, [PREFIX, input("KeyN", "n")]);
		expect(interactions).toHaveLength(1);
		// Nor Back itself, on DevHub's own pages.
		type(
			chordHost,
			[input("BracketLeft", "[", { meta: true })],
			region("agents"),
		);
		expect(interactions).toHaveLength(1);
	});

	it("leaves Cmd+[ and Cmd+] to a browser's page, and the Editor", () => {
		const { calls, chordHost } = host();
		const taken = type(chordHost, [
			input("BracketLeft", "[", { meta: true }),
			input("Minus", "-", { control: true }),
		]);
		expect(taken).toEqual([false, false]);
		expect(calls).toEqual([]);
		const editor = type(
			chordHost,
			[input("BracketLeft", "[", { meta: true })],
			region("editor"),
		);
		expect(editor).toEqual([false]);
		expect(calls).toEqual([]);
	});
});

describe("a pointer input as somebody doing something", () => {
	it("is a press of the ordinary buttons (a drag begins with one) or a scroll", () => {
		expect(isPointerInteraction({ type: "mouseDown", button: "left" })).toBe(
			true,
		);
		expect(isPointerInteraction({ type: "mouseDown", button: "right" })).toBe(
			true,
		);
		expect(isPointerInteraction({ type: "mouseDown", button: "middle" })).toBe(
			true,
		);
		expect(isPointerInteraction({ type: "mouseWheel" })).toBe(true);
	});

	it("is not a move, a release, or a key (keys are told apart in `handleInput`)", () => {
		for (const type of ["mouseMove", "mouseUp", "mouseEnter", "keyDown"]) {
			expect(isPointerInteraction({ type, button: "left" })).toBe(false);
		}
		// The side buttons are Back and Forward, not being somewhere.
		expect(isPointerInteraction({ type: "mouseDown", button: "back" })).toBe(
			false,
		);
	});
});

describe("a binding to pane or term", () => {
	it("hands its args to the pane service as the command's words", () => {
		const { calls, chordHost } = host();
		expect(
			runBinding(chordHost, {
				keys: ["<D-q>", "|"],
				place: "anywhere",
				command: "pane",
				args: ["split", "right", "--focus"],
			} as unknown as Parameters<typeof runBinding>[1]),
		).toBe("done");
		expect(calls).toEqual(["runPaneCommand pane split,right,--focus"]);
	});
});
