import { describe, expect, it } from "vitest";
import { EDITOR_FILE_CALLS } from "../ipc/editorFiles.js";
import { PANE_CALLS } from "../ipc/panes.js";
import { TERMINAL_CALLS } from "../ipc/terminal.js";
import { callsOf, EVERYTHING, StartGate, type StartAsk } from "./startGate.js";

const pane: StartAsk = {
	kind: "call",
	channel: PANE_CALLS.paneAct.channel,
	given: [],
};
const terminal: StartAsk = {
	kind: "call",
	channel: TERMINAL_CALLS.attach.channel,
	given: [],
};

function world() {
	const gate = new StartGate();
	const ran: string[] = [];
	const ask = (name: string, asked: StartAsk) =>
		gate.hold(asked, () => ran.push(name));
	return { gate, ran, ask };
}

describe("what waits for a step of the start", () => {
	it("is carried out once a step opens it, in the order it came; the rest at the end", () => {
		const { gate, ran, ask } = world();
		expect(ask("before the start", pane), "nothing to wait for").toBe(false);
		gate.begin();
		expect(ask("a terminal", terminal)).toBe(true);
		expect(ask("a pane", pane)).toBe(true);
		expect(ask("a start", { kind: "effect", effect: "launch_agent" })).toBe(
			true,
		);
		expect(ask("another pane", pane)).toBe(true);
		gate.open([{ kind: "family", family: PANE_CALLS }]);
		expect(ran).toEqual(["a pane", "another pane"]);
		expect(ask("a pane now", pane)).toBe(false);
		expect(ask("another terminal", terminal)).toBe(true);
		gate.open([EVERYTHING]);
		expect(ran.slice(2)).toEqual(["a terminal", "a start", "another terminal"]);
		expect(ask("after", terminal)).toBe(false);
	});

	it("is opened for what is given, where the step says so; an effect by its kind", () => {
		const { gate, ask } = world();
		gate.begin();
		gate.open([
			callsOf(EDITOR_FILE_CALLS, ["readEditorFile"], ([at]) => at === "here"),
			{ kind: "effect", effect: "persist_state" },
		]);
		const read = (at: string): StartAsk => ({
			kind: "call",
			channel: EDITOR_FILE_CALLS.readEditorFile.channel,
			given: [at, "/a"],
		});
		expect(ask("here", read("here"))).toBe(false);
		expect(ask("far", read("far"))).toBe(true);
		expect(ask("saved", { kind: "effect", effect: "persist_state" })).toBe(
			false,
		);
	});

	it("does not wait again when what waited asks for it", () => {
		const { gate } = world();
		const held: boolean[] = [];
		gate.begin();
		gate.hold(terminal, () => held.push(gate.hold(terminal, () => undefined)));
		gate.open([EVERYTHING]);
		expect(held).toEqual([false]);
	});
});
