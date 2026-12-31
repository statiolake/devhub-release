import { describe, expect, it } from "vitest";
import { INTENT_CALLS } from "../../ipc/appShell.js";
import { COMMAND_LINE_CALLS } from "../../ipc/commandLine.js";
import {
	CONVERSATION_CALLS,
	CONVERSATION_STREAM_CALLS,
} from "../../ipc/conversation.js";
import { EDITOR_FILE_CALLS } from "../../ipc/editorFiles.js";
import { EDITOR_GIT_CALLS } from "../../ipc/editorGit.js";
import { NOTICE_CALLS } from "../../ipc/notices.js";
import { PANE_CALLS } from "../../ipc/panes.js";
import { ROW_CALLS } from "../../ipc/rows.js";
import { TERMINAL_CALLS } from "../../ipc/terminal.js";
import { WINDOW_CALLS } from "../../ipc/window.js";
import { StartGate } from "../startGate.js";
import { OPENS_PAGE_READ, opensWithoutPrograms } from "./bootstrapShell.js";

it("the document's word that it is read is heard while the start waits for it, and nothing else is", () => {
	const gate = new StartGate();
	gate.begin();
	gate.open(OPENS_PAGE_READ);
	const heard = Object.values(WINDOW_CALLS).filter(
		({ channel }) =>
			!gate.hold({ kind: "call", channel, given: [] }, () => undefined),
	);
	expect(heard).toEqual([WINDOW_CALLS.started]);
});

describe("what a page asks while the login shell has not answered", () => {
	const gate = new StartGate();
	gate.begin();
	gate.open(opensWithoutPrograms((editor) => editor === "here"));
	const asked = (
		one: { readonly channel: string },
		...given: readonly unknown[]
	) =>
		!gate.hold({ kind: "call", channel: one.channel, given }, () => undefined);

	it("is answered when it starts no program: the panes, the command line, what was said", () => {
		for (const one of [
			PANE_CALLS.paneAct,
			PANE_CALLS.paneShown,
			COMMAND_LINE_CALLS.commandLineNow,
			CONVERSATION_STREAM_CALLS.attach,
			...Object.values(NOTICE_CALLS),
		])
			expect(asked(one)).toBe(true);
	});

	it("waits when it may start one, or when nobody has said that it does not", () => {
		for (const one of [
			TERMINAL_CALLS.attach,
			CONVERSATION_CALLS.send,
			EDITOR_GIT_CALLS,
			ROW_CALLS.closeWorkspace,
			{ channel: "devhub:made-up" },
		])
			for (const each of "channel" in one ? [one] : Object.values(one))
				expect(asked(each)).toBe(false);
	});

	it("reads an Editor's files on this machine, and waits for another's", () => {
		expect(asked(EDITOR_FILE_CALLS.readEditorFile, "here", "/a")).toBe(true);
		expect(asked(EDITOR_FILE_CALLS.readEditorFile, "far", "/a")).toBe(false);
	});

	it("moves the model at once, but for what asks for a session that is still to be read", () => {
		const intent = (wire: unknown) => asked(INTENT_CALLS.dispatch, wire);
		expect(intent({ type: "select_workspace" })).toBe(true);
		expect(intent({ kind: "create_agent" })).toBe(true);
		expect(intent({ kind: "create_agent", resume: {} })).toBe(false);
		expect(intent({ kind: "set_agent_managed" })).toBe(false);
	});
});
