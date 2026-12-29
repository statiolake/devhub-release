import { aKeybindingSpec } from "../../model/keybindings.testKit.js";
import { beforeEach, describe, expect, it } from "vitest";
import { KeyRouter, type RoutedKey } from "./keyRouter.js";
import type { ArmingListener } from "./chordInputSource.js";
import {
	checkKeybindings,
	describeKeys,
	MainKeymap,
	type KeybindingSpec,
	type Region,
} from "../../model/keybindings.js";
import { isModifierEvent, readKey } from "../../model/vimKeys.js";

/**
 * A key as main's layer reads it, from the character and the physical key
 * Electron reports: through the reader `keyboard.ts` reads one with, so a
 * test cannot pass on a key the real path would never produce.
 */
function press(
	key: string,
	code: string,
	modifiers: {
		readonly command?: boolean;
		readonly shift?: boolean;
		readonly option?: boolean;
		readonly control?: boolean;
		readonly isAutoRepeat?: boolean;
	} = {},
	region: Region | undefined = "shell",
): RoutedKey {
	const read = readKey(
		{
			key,
			code,
			ctrlKey: modifiers.control ?? false,
			altKey: modifiers.option ?? false,
			metaKey: modifiers.command ?? false,
			shiftKey: modifiers.shift ?? false,
		},
		false,
		{ base: () => undefined },
	);
	return {
		key: read.kind === "key" ? read.key : undefined,
		modifier: isModifierEvent({ key, code }),
		isAutoRepeat: modifiers.isAutoRepeat ?? false,
		region,
	};
}

/** A key whose character is its own lower-case letter or digit. */
function stroke(
	code: string,
	modifiers: Parameters<typeof press>[2] = {},
): RoutedKey {
	const character = /^Key([A-Z])$/u.exec(code)?.[1].toLowerCase();
	const digit = /^Digit([0-9])$/u.exec(code)?.[1];
	return press(character ?? digit ?? code, code, modifiers);
}

const commandQ = stroke("KeyQ", { command: true });

const IGNORED: ArmingListener = {
	armed: () => undefined,
	disarmed: () => undefined,
};

const defaults = () => new MainKeymap([], "mac");

/** What a decision ran, as the command's id. */
function ran(decision: ReturnType<KeyRouter["route"]>) {
	return decision.kind === "run"
		? { kind: "run", command: decision.binding.command }
		: decision;
}

describe("the Command-Q sequences", () => {
	let router: KeyRouter;

	beforeEach(() => {
		router = new KeyRouter(defaults(), IGNORED);
	});

	it("swallows the first Command-Q and arms instead of quitting", () => {
		expect(router.route(commandQ)).toEqual({ kind: "armed" });
		expect(router.isArmed()).toBe(true);
	});

	it("forwards the second Command-Q", () => {
		router.route(commandQ);
		expect(router.route(commandQ)).toEqual({ kind: "forward" });
	});

	it("says with each key which digits the next one selects a row by", () => {
		const told: (readonly number[])[] = [];
		const all = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
		const arm = (
			specs: readonly KeybindingSpec[],
			keys: readonly RoutedKey[],
		) => {
			told.length = 0;
			const one = new KeyRouter(new MainKeymap(specs, "mac"), {
				armed: (_keys, digits) => told.push(digits),
				disarmed: () => undefined,
			});
			for (const key of keys) one.route(key);
			return told;
		};
		expect(arm([], [commandQ])).toEqual([all]);
		// A second key of a longer sequence, and a digit bound to something else.
		expect(
			arm(
				[
					aKeybindingSpec({ in: ["global"], keys: "<D-q><D-y>x" }),
					aKeybindingSpec({ in: ["global"], keys: "<D-q>3" }),
				],
				[commandQ, stroke("KeyY", { command: true })],
			),
		).toEqual([all.filter((digit) => digit !== 3), []]);
	});

	it("stays armed however long it waits for the next key", () => {
		router.route(commandQ);
		expect(router.isArmed()).toBe(true);
		expect(ran(router.route(stroke("KeyF")))).toEqual({
			kind: "run",
			command: "add_workspace",
		});
	});

	it("leaves every other key alone while nothing is armed", () => {
		for (const key of [
			stroke("KeyW", { command: true }),
			stroke("KeyN", { command: true }),
			stroke("Digit1", { command: true }),
			stroke("KeyK", { control: true }),
			stroke("KeyA"),
			// The sequences' second keys: without the prefix they are ordinary.
			stroke("KeyZ"),
			stroke("Digit3"),
			press("P", "KeyP", { shift: true }),
		]) {
			expect(router.route(key), key.key).toEqual({ kind: "pass" });
		}
	});

	it("runs a bound second key and swallows an unbound one", () => {
		router.route(commandQ);
		expect(ran(router.route(stroke("KeyF")))).toEqual({
			kind: "run",
			command: "add_workspace",
		});
		router.route(commandQ);
		expect(router.route(stroke("KeyT"))).toEqual({ kind: "cancelled" });
	});

	it("does not arm and fire on one held-down prefix", () => {
		expect(router.route({ ...commandQ, isAutoRepeat: true })).toEqual({
			kind: "consume",
		});
		expect(router.isArmed()).toBe(false);
	});

	it("takes the person's table as data: their prefix is just the first key of their sequences", () => {
		const specs: KeybindingSpec[] = [
			aKeybindingSpec({
				keys: "<C-q>s",
				in: ["global"],
				command: "open_settings",
			}),
		];
		const overridden = new KeyRouter(new MainKeymap(specs, "mac"), IGNORED);
		overridden.route(stroke("KeyQ", { control: true }));
		expect(ran(overridden.route(stroke("KeyS")))).toEqual({
			kind: "run",
			command: "open_settings",
		});
	});

	it("drops an armed sequence when the table changes underneath it", () => {
		router.route(commandQ);
		router.setKeymap(defaults());
		expect(router.route(stroke("KeyF"))).toEqual({ kind: "pass" });
	});

	/**
	 * The table changing and DevHub being left are the only things besides
	 * a key that drop an armed sequence: nothing about which child view holds
	 * the keyboard can reach the one queue.
	 */
	it("has no way to be disarmed by a focus change", () => {
		const reachable = new Set<string>();
		for (
			let level: object | null = router;
			level && level !== Object.prototype;
			level = Object.getPrototypeOf(level) as object | null
		) {
			for (const name of Object.getOwnPropertyNames(level)) reachable.add(name);
		}
		expect([...reachable].filter((name) => /focus/iu.test(name))).toEqual([]);
	});

	it("completes a sequence begun in one region in another", () => {
		router.route({ ...commandQ, region: "sidebar" });
		expect(ran(router.route({ ...stroke("KeyF"), region: "editor" }))).toEqual({
			kind: "run",
			command: "add_workspace",
		});
	});

	it("takes a pane sequence typed in a terminal before the program sees a key of it", () => {
		const inTerminal = (key: RoutedKey): RoutedKey => ({
			...key,
			region: "terminal",
		});
		expect(router.route(inTerminal(commandQ))).toEqual({ kind: "armed" });
		const split = router.route(inTerminal(stroke("KeyV")));
		expect(split.kind === "run" && split.binding.args).toEqual([
			"split",
			"right",
			"--choose",
			"--focus",
		]);
		router.route(inTerminal(commandQ));
		const same = router.route(
			inTerminal(press("V", "KeyV", { shift: true }, "terminal")),
		);
		expect(same.kind === "run" && same.binding.args).toEqual([
			"split",
			"right",
			"--same",
			"--focus",
		]);
	});
});

/**
 * Chromium delivers a `keyDown` for Shift itself before the shifted key. It
 * must neither complete nor cancel a sequence.
 */
describe("a modifier pressed after the prefix", () => {
	let router: KeyRouter;

	beforeEach(() => {
		router = new KeyRouter(defaults(), IGNORED);
	});

	function sequence(modifierCode: string, second: RoutedKey) {
		router.route(commandQ);
		const held = router.route(press("Shift", modifierCode, { shift: true }));
		return { held, then: ran(router.route(second)) };
	}

	it("keeps the sequence armed for Shift+R and Shift+W", () => {
		expect(sequence("ShiftLeft", press("R", "KeyR", { shift: true }))).toEqual({
			held: { kind: "pass" },
			then: { kind: "run", command: "restart_agent" },
		});
		expect(sequence("ShiftRight", press("W", "KeyW", { shift: true }))).toEqual(
			{
				held: { kind: "pass" },
				then: { kind: "run", command: "close_workspace" },
			},
		);
	});

	it("keeps it armed for Shift+, which is Settings", () => {
		expect(sequence("ShiftLeft", press("<", "Comma", { shift: true }))).toEqual(
			{
				held: { kind: "pass" },
				then: { kind: "run", command: "open_settings" },
			},
		);
	});

	it("keeps it armed for the Command sequences", () => {
		expect(sequence("MetaLeft", press("r", "KeyR", { command: true }))).toEqual(
			{
				held: { kind: "pass" },
				then: { kind: "run", command: "refresh_repositories" },
			},
		);
		expect(sequence("MetaLeft", press("j", "KeyJ", { command: true }))).toEqual(
			{
				held: { kind: "pass" },
				then: { kind: "run", command: "toggle_workspace_agent" },
			},
		);
	});

	it("still works for the unshifted ones", () => {
		router.route(commandQ);
		expect(ran(router.route(press(",", "Comma")))).toEqual({
			kind: "run",
			command: "navigate_back",
		});
		router.route(commandQ);
		expect(ran(router.route(stroke("Digit1")))).toEqual({
			kind: "run",
			command: "select_entry_1",
		});
	});

	it("leaves a bare modifier alone when nothing is armed", () => {
		expect(router.route(press("Shift", "ShiftLeft", { shift: true }))).toEqual({
			kind: "pass",
		});
	});
});

/**
 * The same sequence on two keyboards: `(` is Shift+9 on a US keyboard and
 * Shift+8 on a JIS one, the key printed `{` is `BracketRight` there, and
 * `BracketLeft` is `@`. A key is read by its character, so one binding is right on both.
 */
describe("a sequence on a US and a JIS keyboard", () => {
	let router: KeyRouter;

	beforeEach(() => {
		router = new KeyRouter(defaults(), IGNORED);
	});

	function second(key: string, code: string, shift = true) {
		router.route(commandQ);
		router.route(press("Shift", "ShiftLeft", { shift }));
		return ran(router.route(press(key, code, { shift })));
	}

	const layouts: readonly {
		readonly name: string;
		readonly rows: readonly [string, string, string | undefined, boolean?][];
	}[] = [
		{
			name: "US",
			rows: [
				["(", "Digit9", "previous_workspace"],
				[")", "Digit0", "next_workspace"],
				["{", "BracketLeft", "previous_unread_agent"],
				["}", "BracketRight", "next_unread_agent"],
				["<", "Comma", "open_settings"],
				["?", "Slash", "show_chord_help"],
				["W", "KeyW", "close_workspace"],
			],
		},
		{
			name: "JIS",
			rows: [
				["(", "Digit8", "previous_workspace"],
				[")", "Digit9", "next_workspace"],
				["{", "BracketRight", "previous_unread_agent"],
				["}", "Backslash", "next_unread_agent"],
				// `@` is no binding: it cancels rather than firing the wrong one.
				["@", "BracketLeft", undefined],
				["<", "Comma", "open_settings"],
				["?", "Slash", "show_chord_help"],
				["W", "KeyW", "close_workspace"],
			],
		},
	];

	for (const layout of layouts) {
		for (const [key, code, command, shift = true] of layout.rows) {
			it(`${layout.name}: ${key} (${code}) → ${command ?? "nothing"}`, () => {
				expect(second(key, code, shift)).toEqual(
					command === undefined
						? { kind: "cancelled" }
						: { kind: "run", command },
				);
			});
		}
	}
});

/**
 * What the router says about its arming, which the input source and the
 * window's own words follow: every key of a sequence is said with those before
 * it, and every way it ends is a `disarmed`.
 */
describe("the arming, as the router reports it", () => {
	let heard: string[];
	let router: KeyRouter;

	beforeEach(() => {
		heard = [];
		router = new KeyRouter(defaults(), {
			armed: () => heard.push("armed"),
			disarmed: () => heard.push("disarmed"),
		});
	});

	it("reports the prefix", () => {
		router.route(commandQ);
		expect(heard).toEqual(["armed"]);
	});

	it("reports each key of a longer sequence with those before it", () => {
		const said: string[] = [];
		const table = new MainKeymap(
			[
				aKeybindingSpec({
					keys: "<D-q><D-y>x",
					in: ["global"],
					command: "open_settings",
				}),
			],
			"mac",
		);
		const longer = new KeyRouter(table, {
			armed: (keys) => said.push(describeKeys(keys)),
			disarmed: () => said.push(""),
		});
		longer.route(commandQ);
		longer.route(stroke("KeyY", { command: true }));
		longer.route(stroke("KeyX"));
		expect(said).toEqual(["⌘Q", "⌘Q ⌘Y", ""]);
	});

	it.each([
		["a sequence that runs", stroke("KeyF")],
		["a key that completes nothing", stroke("KeyY")],
		["the prefix again, which is passed on", commandQ],
	])("reports the end of the sequence on %s", (_name, next) => {
		router.route(commandQ);
		router.route(next);
		expect(heard).toEqual(["armed", "disarmed"]);
	});

	it("does not end the sequence on a bare modifier", () => {
		router.route(commandQ);
		router.route(press("Shift", "ShiftLeft", { shift: true }));
		expect(heard).toEqual(["armed"]);
	});

	it("reports the end when the table changes", () => {
		router.route(commandQ);
		router.setKeymap(defaults());
		expect(heard).toEqual(["armed", "disarmed"]);
	});

	it("reports the end when DevHub is left, and ends the sequence", () => {
		router.route(commandQ);
		router.leave();
		expect(heard).toEqual(["armed", "disarmed"]);
		expect(router.route(stroke("KeyF"))).toEqual({ kind: "pass" });
	});

	it("says nothing when nothing was armed", () => {
		router.leave();
		router.setKeymap(defaults());
		router.route(stroke("KeyF"));
		expect(heard).toEqual([]);
	});

	it("reports a held-down prefix as over", () => {
		router.route(commandQ);
		router.route({ ...commandQ, isAutoRepeat: true });
		expect(heard).toEqual(["armed", "disarmed"]);
	});
});

describe("an extension's page and command as bound commands (decision 13)", () => {
	it("runs show_page:<owner/repo> and ext:<owner/repo>:<id> from the person's [[keybindings]]", () => {
		const router = new KeyRouter(
			new MainKeymap(
				[
					aKeybindingSpec({
						keys: "<D-q><D-y>",
						in: ["global"],
						command: "show_page:me/pager",
					}),
					{
						keys: "<D-q>Y",
						in: ["global"],
						command: "ext:me/pager:open",
						args: ["now"],
					},
				],
				"mac",
			),
			IGNORED,
		);
		router.route(commandQ);
		expect(ran(router.route(stroke("KeyY", { command: true })))).toEqual({
			kind: "run",
			command: "show_page:me/pager",
		});
		router.route(commandQ);
		const decision = router.route(press("Y", "KeyY", { shift: true }));
		expect(decision.kind === "run" && decision.binding.args).toEqual(["now"]);
	});

	it("is checked as any binding is: a bad id or a repeated key is a problem", () => {
		expect(
			checkKeybindings([
				aKeybindingSpec({
					keys: "<D-q><D-y>",
					in: ["global"],
					command: "show_page:me/pager",
				}),
				aKeybindingSpec({
					keys: "<D-q><D-u>",
					in: ["global"],
					command: "show_page:pager",
				}),
				aKeybindingSpec({
					keys: "<D-q><D-y>",
					in: ["global"],
					command: "show_page:me/other",
				}),
			]).map((problem) => problem.code),
		).toEqual(["unknown_command", "duplicate_key"]);
	});
});
