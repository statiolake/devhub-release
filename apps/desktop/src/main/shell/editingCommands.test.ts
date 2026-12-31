/**
 * A text box in the Settings window has no way to answer Cmd+A on its own. The
 * Editor and a browser's page answer it perfectly well, and an answer given
 * there would take Select All away from them.
 */

import { region } from "./chords.testKit.js";
import { describe, expect, it, vi } from "vitest";
import { aKeyInput } from "../../model/vimKeys.testKit.js";
import type { KeyInput } from "../../model/vimKeys.js";
import type { KeySurface } from "./keySurface.js";

// Only for the scheme constant `shellPageProtocol.ts` exports; nothing in this
// module reaches Electron.
vi.mock("../electron.js", () => ({ electron: { protocol: {} } }));

const { editingCommandFor, EDITING_COMMAND_GROUPS } = await import(
	"./editingCommands.js"
);

const SETTINGS: KeySurface = {
	kind: "page",
	url: "devhub-app://shell/settings.html",
};
const PAGE: KeySurface = { kind: "page", url: "https://example.com/" };

function stroke(key: string, modifiers: Partial<KeyInput> = {}): KeyInput {
	return aKeyInput({
		key,
		code: `Key${key.toUpperCase()}`,
		metaKey: true,
		...modifiers,
	});
}

describe("the editing keys on DevHub's own chrome", () => {
	it("answer the chords a Mac text box is expected to know", () => {
		const roles = ["a", "c", "v", "x", "z"].map(
			(key) => editingCommandFor(SETTINGS, stroke(key))?.role,
		);
		expect(roles).toEqual(["selectAll", "copy", "paste", "cut", "undo"]);
	});

	it("tell Cmd+Z and Cmd+Shift+Z apart", () => {
		expect(editingCommandFor(SETTINGS, stroke("z"))?.role).toBe("undo");
		expect(
			editingCommandFor(SETTINGS, stroke("z", { shiftKey: true }))?.role,
		).toBe("redo");
	});

	it("do not care which case the key arrives in", () => {
		expect(
			editingCommandFor(SETTINGS, stroke("Z", { shiftKey: true }))?.role,
		).toBe("redo");
	});

	it("are answered in every region of the window's document but the Editor", () => {
		for (const name of [
			"shell",
			"sidebar",
			"agents",
			"pageHost",
			"modal",
		] as const) {
			expect(editingCommandFor(region(name), stroke("a"))?.role).toBe(
				"selectAll",
			);
			expect(editingCommandFor(region(name), stroke("v"))?.role).toBe("paste");
		}
	});
});

describe("the keys DevHub does not claim", () => {
	it("leaves a browser's page its own Select All", () => {
		expect(editingCommandFor(PAGE, stroke("a"))).toBeUndefined();
		expect(editingCommandFor(PAGE, stroke("z"))).toBeUndefined();
	});

	it("gives a terminal page DevHub's commands", () => {
		const PANE = region("terminal");
		expect(editingCommandFor(PANE, stroke("c"))?.role).toBe("copy");
		expect(editingCommandFor(PANE, stroke("v"))?.role).toBe("paste");
	});

	it("leaves the Editor page its keys, all but paste", () => {
		const EDITOR = region("editor");
		for (const key of ["a", "c", "x", "z"]) {
			expect(editingCommandFor(EDITOR, stroke(key))).toBeUndefined();
		}
		expect(
			editingCommandFor(EDITOR, stroke("z", { shiftKey: true })),
		).toBeUndefined();
		expect(editingCommandFor(EDITOR, stroke("v"))?.role).toBe("paste");
	});

	it("leaves a surface DevHub did not serve alone", () => {
		expect(
			editingCommandFor(
				{ kind: "page", url: "devtools://devtools/bundled/x.html" },
				stroke("a"),
			),
		).toBeUndefined();
		expect(
			editingCommandFor({ kind: "page", url: "" }, stroke("a")),
		).toBeUndefined();
	});

	it("matches modifiers exactly", () => {
		// Ctrl+A is the beginning of the line to a terminal, and Cmd+Option+A is not
		// Select All anywhere.
		expect(
			editingCommandFor(
				SETTINGS,
				stroke("a", { metaKey: false, ctrlKey: true }),
			),
		).toBeUndefined();
		expect(
			editingCommandFor(SETTINGS, stroke("a", { altKey: true })),
		).toBeUndefined();
		expect(
			editingCommandFor(SETTINGS, stroke("a", { metaKey: false })),
		).toBeUndefined();
	});

	it("passes a plain key straight through", () => {
		expect(
			editingCommandFor(SETTINGS, stroke("ArrowLeft", { metaKey: false })),
		).toBeUndefined();
		expect(editingCommandFor(SETTINGS, stroke("ArrowLeft"))).toBeUndefined();
	});
});

describe("the list itself", () => {
	it("names each command once", () => {
		const roles = EDITING_COMMAND_GROUPS.flat().map((command) => command.role);
		expect(new Set(roles).size).toBe(roles.length);
	});

	it("gives each key one meaning", () => {
		const keys = EDITING_COMMAND_GROUPS.flat()
			.filter((command) => command.key !== undefined)
			.map((command) => `${command.shift ? "shift+" : ""}${command.key}`);
		expect(new Set(keys).size).toBe(keys.length);
	});
});
