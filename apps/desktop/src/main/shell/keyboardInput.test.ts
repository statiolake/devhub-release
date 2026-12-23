/**
 * The chord layer against the events Electron actually delivers.
 *
 * `keyRouter.test.ts` tests the decision; this tests the whole path from an
 * `Input` object to a command, including what only the real event shape can
 * show: that a completed chord is `preventDefault`ed, and that the character
 * Chromium reports — not the physical key — is what a chord is matched by.
 */

import { agentProfileId } from "../../model/ids.js";
import { workspaceRoot } from "../../model/location.js";
import { aWorkspaceId, anAgentId } from "../../model/ids.testKit.js";
import { browserWith } from "../../model/browserChrome.testKit.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../ipc/appShell.js";
import { parseKeys } from "../../model/vimKeys.js";

vi.mock("../electron.js", () => ({
	electron: {
		app: { on: () => undefined },
		webContents: { getAllWebContents: () => [] },
	},
}));

const {
	handleInput,
	isKeyInteraction,
	isPointerInteraction,
	resetChordRouterForTests,
	runBinding,
	runCommand,
	runNamedCommand,
	setKeymap,
} = await import("./keyboard.js");
const { MainKeymap } = await import("../../model/keybindings.js");
const { SHELL_ORIGIN } = await import("./shellPageProtocol.js");
const { hostPlatform } = await import("../../model/keyNotation.js");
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
	};
}

const PREFIX = input("KeyQ", "q", { meta: true });
/** A page of somebody else's: a browser tab's, whose keys are its own. */
const PAGE: KeySurface = { url: "https://example.com/" };
const region = (name: DocumentRegion): KeySurface => ({ region: name });

const SNAPSHOT: AppSnapshotWire = {
	schemaVersion: 1,
	revision: 1,
	readiness: "ready",
	showing: "s-0",
	// On Scratch — today's daily folder, a workspace with nothing in it.
	selection: {
		context: { kind: "workspace", workspaceId: aWorkspaceId("s-0") },
	},
	scratchWorkspaceId: aWorkspaceId("s-0"),
	sidebar: { width: 248, collapsed: false },
	smartButtons: {},
	// One workspace with one Agent, unread, so that every cycle — including the
	// one narrowed to unread Agents — has somewhere to go and a chord that was
	// recognised is visibly distinct from one that was not.
	workspaces: [
		{
			id: aWorkspaceId("s-0"),
			label: "Scratch",
			location: { kind: "local" },
			root: workspaceRoot("/workspaces/junk/20260923"),
			displayRoot: "/workspaces/junk/20260923",
			key: "/workspaces/junk/20260923",
			groupKey: "/workspaces/junk/20260923",
			state: { kind: "available" },
			close: { kind: "idle" },
			canCreateAgent: true,
			agents: [],
		},
		{
			id: aWorkspaceId("w-1"),
			label: "widget",
			location: { kind: "local" },
			root: workspaceRoot("/workspaces/widget"),
			displayRoot: "/workspaces/widget",
			key: "/workspaces/widget",
			groupKey: "/workspaces/widget",
			state: { kind: "available" },
			close: { kind: "idle" },
			pinned: true,
			canCreateAgent: true,
			agents: [
				{
					id: anAgentId("a-1"),
					workspaceId: aWorkspaceId("w-1"),
					name: "Claude",
					ordinal: 1,
					profile: {
						id: agentProfileId("claude"),
						kind: "claude",
						chosenModel: undefined,
					},
					presentation: "gui",
					automaticActions: [],
					drawn: { status: "idle", unread: "idle" },
					close: { kind: "idle" },
					named: false,
					meta: {},
					managed: false,
					failure: undefined,
					draftEnds: undefined,
					launch: undefined,
					activity: undefined,
				},
			],
		},
	],
};

function host(zoomActs = true) {
	const calls: string[] = [];
	/** Where `interacted` was said, apart from `calls`: almost every key is one. */
	const interactions: KeySurface[] = [];
	const record =
		(name: string) =>
		(...args: unknown[]) => {
			calls.push([name, ...args.map(String)].join(" "));
		};
	const own: Partial<ChordHost> = {
		snapshot: () => SNAPSHOT,
		interacted: (surface) => {
			interactions.push(surface);
		},
		surfaceOf: () => PAGE,
		held: () => false,
		runPaneCommand: record("runPaneCommand"),
		questionStandsBefore: () => false,
		nothingToDo: record("nothingToDo"),
		showPage: record("showPage"),
		runExtensionCommand: record("runExtensionCommand"),
		reportFailure: record("reportFailure"),
		browserCommand: (workspaceId, command) => {
			calls.push(`browserCommand ${workspaceId} ${command}`);
			return zoomActs;
		},
		focusQuestion: () => false,
		findInPage: (act) => {
			calls.push(`findInPage ${act}`);
			return zoomActs;
		},
		terminalZoom: (direction) => {
			calls.push(`terminalZoom ${direction}`);
			return zoomActs;
		},
		orchestrator_start: () => {
			calls.push("orchestrator_start");
			return Promise.reject(new Error("no folder"));
		},
	};
	// Every other effect is recorded as its kind and what it carries.
	const chordHost = new Proxy(own, {
		get: (host, name) =>
			Reflect.get(host, name) ??
			(({ kind, ...carried }: { readonly kind: string }) => {
				record(kind)(...Object.values(carried));
			}),
	}) as ChordHost;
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
		case "open_settings":
		case "show_chord_help":
			return commandId;
		default:
			// previous_workspace, next_workspace, the unread steps: selections.
			return "select-context [object Object] undefined";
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
		expect(calls).toEqual(["open_command_line"]);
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
		expect(calls).toEqual(["add_workspace"]);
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
		expect(calls).toEqual(["add_workspace"]);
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
			region("modal"),
			PAGE,
		];
		for (const armed of pages) {
			for (const finished of pages) {
				resetChordRouterForTests();
				const { calls, chordHost } = host();
				expect(type(chordHost, [PREFIX], armed)).toEqual([true]);
				expect(type(chordHost, [input("KeyF", "f")], finished)).toEqual([true]);
				expect(calls).toEqual(["add_workspace"]);
			}
		}
	});

	/**
	 * Where `Cmd+Q Cmd+Shift+J` arrives is the model's to say — only the model
	 * remembers the way back — so what travels to the host is the place.
	 */
	it("hands the jump to Scratch to the host", () => {
		const { calls, chordHost } = host();
		type(chordHost, [PREFIX, input("KeyJ", "J", { shift: true, meta: true })]);
		expect(calls).toEqual(["toggle-place scratch"]);
	});

	it("hands Shift+O to the Orchestrator toggle, and leaves the bare o to the panes", () => {
		const { calls, chordHost } = host();
		type(chordHost, [PREFIX, input("KeyO", "O", { shift: true })]);
		expect(calls).toEqual(["toggle-place orchestrator"]);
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
		// `Shift+P` moves the tab left.
		expect(calls).toEqual(["runPaneCommand pane tab,move,prev"]);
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
				{ key: "(", code: "Digit9", reaches: "previous_workspace" },
				{ key: ")", code: "Digit0", reaches: "next_workspace" },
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
				{ key: "(", code: "Digit8", reaches: "previous_workspace" },
				{ key: ")", code: "Digit9", reaches: "next_workspace" },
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
				input(code, key, { shift: !/^[a-z]$/u.test(key) }),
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
		// A key the prefix has nothing on.
		const taken = type(chordHost, [PREFIX, input("KeyQ", "q")]);
		expect(taken).toEqual([true, true]);
		expect(calls).toEqual([]);
	});

	it("tells of a command that had nothing to act on, its keys taken", () => {
		const { calls, chordHost } = host();
		const taken = type(chordHost, [PREFIX, input("KeyY", "y")]);
		expect(taken).toEqual([true, true]);
		expect(calls).toEqual(["nothingToDo"]);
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
		// Not while that page records keys: they are what is recorded.
		roles.length = 0;
		handleInput(
			chordHost,
			input("KeyA", "a", { meta: true }),
			{ url: `${SHELL_ORIGIN}/settings.html`, recordsKeys: true },
			() => undefined,
			(role) => roles.push(role),
		);
		expect(roles).toEqual([]);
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

	it("leaves a chord to a page that records keys, and arms nothing", () => {
		const { calls, chordHost } = host();
		const settings: KeySurface = { url: `${SHELL_ORIGIN}/settings.html` };
		const z = input("KeyZ", "z");
		expect(
			type(chordHost, [PREFIX, z], { ...settings, recordsKeys: true }),
		).toEqual([false, false]);
		expect(calls).toEqual([]);
		// The page records no more: a plain key after it completes nothing.
		expect(type(chordHost, [z], settings)).toEqual([false]);
		expect(type(chordHost, [PREFIX, z], settings)).toEqual([true, true]);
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

	it("runs nothing behind a question of the window: a sequence is taken, a key of one stroke is the question's", () => {
		const { calls, chordHost } = host();
		chordHost.questionStandsBefore = () => {
			calls.push("the question answers");
			return true;
		};
		expect(type(chordHost, [PREFIX, input("KeyN", "n")])).toEqual([true, true]);
		expect(
			type(chordHost, [input("Minus", "-", { meta: true })], region("agents")),
		).toEqual([false]);
		expect(calls).toEqual(["the question answers", "the question answers"]);
	});

	const FIND_KEYS = [
		input("KeyF", "f", { meta: true }),
		input("F3", "F3"),
		input("F3", "F3", { shift: true }),
	];

	it("finds in the page with the keyboard: a conversation, a terminal, a browser's page", () => {
		for (const page of ["agents", "terminal", "pageHost"] as const) {
			const { calls, chordHost } = host();
			expect(type(chordHost, FIND_KEYS, region(page))).toEqual([
				true,
				true,
				true,
			]);
			expect(calls).toEqual([
				"findInPage open",
				"findInPage next",
				"findInPage previous",
			]);
		}
	});

	it("leaves the find keys to a page that cannot be searched, and to the Editor", () => {
		const { chordHost } = host(false);
		expect(type(chordHost, FIND_KEYS, region("agents"))).toEqual([
			false,
			false,
			false,
		]);
		const editor = host();
		expect(type(editor.chordHost, FIND_KEYS, region("editor"))).toEqual([
			false,
			false,
			false,
		]);
		expect(editor.calls).toEqual([]);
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
	 * Back and Forward: only after the prefix, from anywhere. Without it
	 * their old keys are the page's, in every region.
	 */
	it("walks the app's history on Cmd+Q , and Cmd+Q .", () => {
		for (const surface of [region("sidebar"), region("editor"), PAGE]) {
			const { calls, chordHost } = host();
			type(
				chordHost,
				[PREFIX, input("Comma", ","), PREFIX, input("Period", ".")],
				surface,
			);
			expect(calls).toEqual([
				"navigate-history back",
				"navigate-history forward",
			]);
		}
	});

	it("says a key typed into a surface is somebody being there, but not a chord", () => {
		const { chordHost, interactions } = host();
		type(chordHost, [input("KeyF", "f")]);
		expect(interactions).toEqual([PAGE]);
		// A modifier alone is nobody doing anything yet.
		type(chordHost, [input("ShiftLeft", "Shift", { shift: true })]);
		expect(interactions).toHaveLength(1);
		// Neither stroke of a chord: passing on with Cmd+Q N records nothing.
		type(chordHost, [PREFIX, input("KeyN", "n")]);
		expect(interactions).toHaveLength(1);
		// Cmd+[ is the page's own key now: typed in an Agent, it is being there.
		type(
			chordHost,
			[input("BracketLeft", "[", { meta: true })],
			region("agents"),
		);
		expect(interactions).toEqual([PAGE, region("agents")]);
		// So is Alt+Left, off the Mac as on it: a shell's word motion.
		type(
			chordHost,
			[input("ArrowLeft", "ArrowLeft", { alt: true })],
			region("terminal"),
		);
		expect(interactions).toEqual([PAGE, region("agents"), region("terminal")]);
	});

	it("runs a browser command on a browser tab's page, and leaves Esc to it when nothing is under way", () => {
		const { calls, chordHost } = host();
		const browser = browserWith({ canGoBack: true });
		chordHost.snapshot = () => ({ ...SNAPSHOT, browser }) as typeof SNAPSHOT;
		const back =
			hostPlatform() === "mac"
				? input("BracketLeft", "[", { meta: true })
				: input("ArrowLeft", "ArrowLeft", { alt: true });
		const taken = type(chordHost, [back, input("Escape", "Escape")], {
			url: "https://example.com/",
			browserTab: true,
		});
		expect(taken).toEqual([true, false]);
		expect(calls).toEqual(["browserCommand s-0 browser_back"]);
	});

	it("runs a row of the Agents' place in it, none of a page's in an extension's page, and the prefix's in both", () => {
		const table = [
			{
				keys: "<D-y>",
				in: ["shell", "agents"],
				command: "toggle_sidebar",
				args: [],
			},
		];
		setKeymap(new MainKeymap(table, hostPlatform()));
		for (const [surface, ran] of [
			[region("agents"), true],
			[region("page"), false],
		] as const) {
			const { calls, chordHost } = host();
			expect(
				type(chordHost, [input("KeyY", "y", { meta: true })], surface),
			).toEqual([ran]);
			expect(calls.length > 0).toBe(ran);
			calls.length = 0;
			type(chordHost, [PREFIX, input("KeyF", "f")], surface);
			expect(calls).toEqual(["add_workspace"]);
		}
		setKeymap(new MainKeymap([], hostPlatform()));
	});

	it("leaves Cmd+[, Cmd+] and Alt+arrows to whatever has the keyboard, in every region", () => {
		for (const surface of [
			PAGE,
			region("shell"),
			region("sidebar"),
			region("agents"),
			region("terminal"),
			region("editor"),
		]) {
			const { calls, chordHost } = host();
			const taken = type(
				chordHost,
				[
					input("BracketLeft", "[", { meta: true }),
					input("BracketRight", "]", { meta: true }),
					input("ArrowLeft", "ArrowLeft", { alt: true }),
					input("ArrowRight", "ArrowRight", { alt: true }),
					input("Minus", "-", { control: true }),
				],
				surface,
			);
			expect(taken).toEqual([false, false, false, false, false]);
			expect(calls).toEqual([]);
		}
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
		expect(isPointerInteraction({ type: "mouseWheel", deltaY: -4 })).toBe(true);
		expect(isPointerInteraction({ type: "mouseWheel", deltaX: 2 })).toBe(true);
	});

	it("is not a wheel event that moves nothing (fingers resting on a trackpad)", () => {
		expect(
			isPointerInteraction({ type: "mouseWheel", deltaX: 0, deltaY: 0 }),
		).toBe(false);
		expect(isPointerInteraction({ type: "mouseWheel" })).toBe(false);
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

describe("a key input as somebody doing something", () => {
	it("is a key pressed, Escape and a letter with Cmd held alike", () => {
		for (const key of ["a", "Enter", "Escape", "ArrowDown", "Tab"])
			expect(isKeyInteraction({ type: "keyDown", key })).toBe(true);
	});

	it("is not a modifier pressed alone, nor a release", () => {
		for (const key of ["Meta", "Control", "Shift", "Alt", "CapsLock"])
			expect(isKeyInteraction({ type: "keyDown", key })).toBe(false);
		expect(isKeyInteraction({ type: "keyUp", key: "a" })).toBe(false);
	});
});

describe("a binding to pane or term", () => {
	it("hands its args to the pane service as the command's words", () => {
		const { calls, chordHost } = host();
		expect(
			runBinding(chordHost, {
				keys: parseKeys("<D-q>|"),
				place: "global",
				command: "pane",
				args: ["split", "right", "--focus"],
				source: ["keybindings", 0],
			}),
		).toBe("done");
		expect(calls).toEqual(["runPaneCommand pane split,right,--focus"]);
	});
});

describe("an effect that settles later", () => {
	const START = "orchestrator_start";

	it("is waited for by who runs it by name, whose the failure is to say", async () => {
		const { calls, chordHost } = host();
		await expect(runNamedCommand(chordHost, START)).rejects.toThrow(
			"no folder",
		);
		expect(calls).toEqual(["orchestrator_start"]);
	});

	it("is waited for by nobody at a key: its failure is said", async () => {
		const { calls, chordHost } = host();
		expect(runCommand(chordHost, START)).toBe(true);
		await vi.waitFor(() => {
			expect(calls).toEqual([
				"orchestrator_start",
				"reportFailure Error: no folder",
			]);
		});
	});

	it("is no other effect: done once it is called, and what fails later is said", async () => {
		const { calls, chordHost } = host();
		Object.assign(chordHost, {
			open_log: () => Promise.reject(new Error("no log")),
		});
		expect(await runNamedCommand(chordHost, "open_log")).toBeUndefined();
		await vi.waitFor(() => {
			expect(calls).toEqual(["reportFailure Error: no log"]);
		});
	});
});

describe("why a selection was made", () => {
	it("is the caller's word where the command has none of its own", () => {
		const { calls, chordHost } = host();
		runCommand(chordHost, "next_workspace", [], "explicit");
		runCommand(chordHost, "next_workspace");
		// A digit names its place, whoever runs it.
		runCommand(chordHost, "select_entry_1");
		expect(calls).toEqual([
			"select-context [object Object] explicit",
			"select-context [object Object] undefined",
			"select-context [object Object] explicit",
		]);
	});
});

describe("a name DevHub has no command for", () => {
	it("is said, never dropped", () => {
		const { calls, chordHost } = host();
		expect(runCommand(chordHost, "no_such_command")).toBe(false);
		expect(calls).toEqual([
			"reportFailure Refusal: no_such_command は DevHub のコマンドではありません",
		]);
	});
});
