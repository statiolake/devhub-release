import { describe, expect, it } from "vitest";
import { HeldKeys, inputEventsOf, type NeverLanded } from "./heldKeys.js";

function key(
	key: string,
	code: string,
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

describe("a key typed again", () => {
	it("is the key and then its text", () => {
		expect(inputEventsOf(key("a", "KeyA"))).toEqual([
			{ type: "keyDown", keyCode: "a", modifiers: [] },
			{ type: "char", keyCode: "a", modifiers: [] },
		]);
		expect(inputEventsOf(key("A", "KeyA", { shift: true }))).toEqual([
			{ type: "keyDown", keyCode: "A", modifiers: ["shift"] },
			{ type: "char", keyCode: "A", modifiers: ["shift"] },
		]);
	});

	it("breaks a field's line with Return, and sends with a command's Return", () => {
		expect(inputEventsOf(key("Enter", "Enter"))).toEqual([
			{ type: "keyDown", keyCode: "Enter", modifiers: [] },
			{ type: "char", keyCode: "\r", modifiers: [] },
		]);
		expect(inputEventsOf(key("Enter", "Enter", { meta: true }))).toEqual([
			{ type: "keyDown", keyCode: "Enter", modifiers: ["meta"] },
		]);
	});

	it("types no text for a command's key or a named one", () => {
		expect(inputEventsOf(key("c", "KeyC", { control: true }))).toEqual([
			{ type: "keyDown", keyCode: "c", modifiers: ["control"] },
		]);
		expect(inputEventsOf(key("ArrowUp", "ArrowUp"))).toEqual([
			{ type: "keyDown", keyCode: "Up", modifiers: [] },
		]);
		expect(inputEventsOf(key("Enter", "Enter", { type: "keyUp" }))).toEqual([
			{ type: "keyUp", keyCode: "Enter", modifiers: [] },
		]);
	});

	it("names the key itself under a character the layout composed", () => {
		expect(inputEventsOf(key("å", "KeyA", { alt: true }))).toEqual([
			{ type: "keyDown", keyCode: "a", modifiers: ["alt"] },
			{ type: "char", keyCode: "å", modifiers: ["alt"] },
		]);
	});

	it("is nothing for a key it cannot say", () => {
		expect(inputEventsOf(key("Dead", "Quote"))).toBeUndefined();
	});
});

describe("the keys held for a placement", () => {
	/**
	 * A window's keys: what is typed again comes back through `hold` as
	 * Electron sends it (`before-input-event`), where `does` is what the
	 * key does (a split places the keyboard).
	 */
	function held(does: (key: string, keys: HeldKeys) => void = () => undefined) {
		const typed: string[] = [];
		const said: NeverLanded[] = [];
		const soon: (() => void)[] = [];
		let overdue: (() => void) | undefined;
		const keys: HeldKeys = new HeldKeys(
			(event) => {
				if (event.type === "char") {
					typed.push(`char:${event.keyCode}`);
					return;
				}
				const input = key(event.keyCode, `Key${event.keyCode.toUpperCase()}`);
				if (keys.hold(input)) return;
				typed.push(`keyDown:${event.keyCode}`);
				does(event.keyCode, keys);
			},
			(what) => said.push(what),
			{
				after: (_ms, run) => {
					overdue = run;
					return () => {
						if (overdue === run) overdue = undefined;
					};
				},
				soon: (run) => soon.push(run),
			},
		);
		return {
			keys,
			typed,
			said,
			/** Run the tasks queued, and those they queue. */
			settle: () => {
				for (let run = soon.shift(); run; run = soon.shift()) run();
			},
			bounded: () => overdue !== undefined,
			pass: () => {
				const run = overdue;
				overdue = undefined;
				run?.();
			},
		};
	}

	it("takes no key while the keyboard is where it was placed", () => {
		const { keys, bounded } = held();
		expect(keys.hold(key("a", "KeyA"))).toBe(false);
		expect(bounded()).toBe(false);
	});

	it("holds the keys typed until the placement lands, then types them in order", () => {
		const { keys, typed, settle, bounded } = held();
		const sequence = keys.placed("pane 1");
		expect(keys.hold(key("a", "KeyA"))).toBe(true);
		expect(keys.hold(key("b", "KeyB"))).toBe(true);
		expect(typed).toEqual([]);
		keys.landed(sequence);
		// One at a time: the next after the first came through.
		expect(typed).toEqual(["keyDown:a", "char:a"]);
		// A key typed meanwhile is behind those waiting.
		expect(keys.hold(key("c", "KeyC"))).toBe(true);
		settle();
		expect(typed).toEqual([
			"keyDown:a",
			"char:a",
			"keyDown:b",
			"char:b",
			"keyDown:c",
			"char:c",
		]);
		expect(keys.hold(key("d", "KeyD"))).toBe(false);
		expect(bounded()).toBe(false);
	});

	it("goes on holding until the newest placement lands", () => {
		const { keys, typed, settle } = held();
		const first = keys.placed("pane 1");
		keys.hold(key("a", "KeyA"));
		const second = keys.placed("pane 2");
		keys.landed(first);
		settle();
		expect(typed).toEqual([]);
		keys.landed(second);
		settle();
		expect(typed).toEqual(["keyDown:a", "char:a"]);
	});

	it("delivers a key only after every placement before it landed: two splits and a character", () => {
		// `s` splits: it places the keyboard on a new pane.
		// Its placement comes after a wait of the command's own.
		let panes = 1;
		const placing: (() => void)[] = [];
		const { keys, typed, settle, said } = held((typedKey, all) => {
			if (typedKey !== "s") return;
			all.began();
			placing.push(() => {
				panes += 1;
				all.placed(`pane ${String(panes)}`);
			});
		});
		// The first split, typed with nothing waiting; then, before its
		// pane has the focus, a second split and a character.
		const first = keys.placed("pane 2");
		panes = 2;
		expect(keys.hold(key("s", "KeyS"))).toBe(true);
		expect(keys.hold(key("x", "KeyX"))).toBe(true);
		keys.landed(first);
		settle();
		// The second split ran in the first's pane; the character waits
		// for it to place the keyboard, then for the pane it made.
		expect(typed).toEqual(["keyDown:s", "char:s"]);
		placing.shift()?.();
		settle();
		expect(typed).toEqual(["keyDown:s", "char:s"]);
		expect(keys.sequence()).toBe(2);
		keys.landed(2);
		settle();
		expect(typed).toEqual(["keyDown:s", "char:s", "keyDown:x", "char:x"]);
		expect(said).toEqual([]);
	});

	it("holds the keys after a command that may place the keyboard, until it places or ends", () => {
		const { keys, typed, settle, said, pass, bounded } = held();
		// It ended having placed nothing: the keys go where the focus is.
		const ended = keys.began();
		expect(keys.hold(key("a", "KeyA"))).toBe(true);
		ended();
		settle();
		expect(typed).toEqual(["keyDown:a", "char:a"]);
		// It placed the keyboard and went on (a PTY being made): the keys
		// wait for the landing, not for its end.
		const later = keys.began();
		expect(keys.hold(key("b", "KeyB"))).toBe(true);
		const sequence = keys.placed("pane 2");
		keys.landed(sequence);
		settle();
		expect(typed).toEqual(["keyDown:a", "char:a", "keyDown:b", "char:b"]);
		later();
		expect(bounded()).toBe(false);
		// One that goes on past the bound is slow, not wrong: nothing said.
		keys.began();
		expect(keys.hold(key("c", "KeyC"))).toBe(true);
		pass();
		settle();
		expect(typed.slice(-2)).toEqual(["keyDown:c", "char:c"]);
		expect(said).toEqual([]);
		expect(keys.hold(key("d", "KeyD"))).toBe(false);
	});

	it("holds the keys after the answer to a question the command asked, however long it stood", () => {
		const { keys, typed, settle, pass } = held();
		const ended = keys.began();
		keys.landed(keys.placed("question", true));
		// While it stands the keys are its own.
		expect(keys.unsettled()).toBe(false);
		expect(keys.hold(key("n", "KeyN"))).toBe(false);
		pass();
		// Answered: what had the keys before has them, and is not where the
		// command leads.
		keys.landed(keys.placed("pane 1"));
		expect(keys.unsettled()).toBe(true);
		expect(keys.hold(key("h", "KeyH"))).toBe(true);
		const there = keys.placed("the new Agent");
		expect(typed).toEqual([]);
		keys.landed(there);
		settle();
		expect(typed).toEqual(["keyDown:h", "char:h"]);
		ended();
		expect(keys.unsettled()).toBe(false);
	});

	it("does so for a second question that came once the command was slow, and not where the person went on", () => {
		const { keys, pass } = held();
		const ended = keys.began();
		keys.landed(keys.placed("what to open", true));
		keys.landed(keys.placed("pane 1"));
		pass();
		expect(keys.hold(key("a", "KeyA"))).toBe(false);
		keys.landed(keys.placed("trust it?", true));
		keys.landed(keys.placed("pane 1"));
		expect(keys.unsettled()).toBe(true);
		// The person put the focus somewhere: the command is not waited for.
		keys.release();
		expect(keys.unsettled()).toBe(false);
		ended();
	});

	it("leaves a key it cannot type again to the focus", () => {
		const { keys } = held();
		keys.placed("pane 1");
		expect(keys.hold(key("Dead", "Quote"))).toBe(false);
	});

	it("types them where the person put the focus, and drops them with the document", () => {
		const { keys, typed, settle } = held();
		keys.placed("pane 1");
		keys.hold(key("a", "KeyA"));
		keys.release();
		settle();
		expect(typed).toEqual(["keyDown:a", "char:a"]);
		keys.placed("pane 2");
		keys.hold(key("b", "KeyB"));
		keys.release(true);
		settle();
		expect(typed).toEqual(["keyDown:a", "char:a"]);
		expect(keys.hold(key("c", "KeyC"))).toBe(false);
	});

	it("waits no longer than the bound: the keys go where the focus is, in order, and it is said", () => {
		const { keys, typed, said, pass, bounded, settle } = held();
		keys.placed("pane 7");
		expect(bounded()).toBe(true);
		keys.hold(key("a", "KeyA"));
		keys.hold(key("b", "KeyB"));
		pass();
		settle();
		expect(typed).toEqual(["keyDown:a", "char:a", "keyDown:b", "char:b"]);
		expect(said).toEqual([
			{ placement: "pane 7", sequence: 1, landed: 0, keys: 2 },
		]);
		// The keyboard answers again, and nothing more waits.
		expect(keys.hold(key("c", "KeyC"))).toBe(false);
		expect(bounded()).toBe(false);
		// The landing said late is not a wait's end any more.
		keys.landed(1);
		expect(typed).toHaveLength(4);
	});

	it("says a placement that never landed though no key waited for it", () => {
		const { keys, said, pass } = held();
		keys.placed("pane 7");
		pass();
		expect(said).toEqual([
			{ placement: "pane 7", sequence: 1, landed: 0, keys: 0 },
		]);
	});
});
