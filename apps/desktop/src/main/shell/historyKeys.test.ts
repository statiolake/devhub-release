/**
 * Which key, button or swipe is Back or Forward, and on which surface.
 *
 * The surface is half the rule: over a browser's page every one of these
 * belongs to the page, and over the Editor its keys are its own.
 */

import { describe, expect, it } from "vitest";
import {
	historyDirectionFor,
	isAppHistorySurface,
	isDestinationSurface,
	swipeDirection,
} from "./historyKeys.js";
import { SHELL_ORIGIN } from "./shellPageProtocol.js";
import type { KeyStroke } from "./chords.js";
import type { DocumentRegion, KeySurface } from "./keySurface.js";

/** A page of somebody else's: a browser tab's. */
const PAGE: KeySurface = { url: "https://example.com/docs" };

const region = (name: DocumentRegion): KeySurface => ({ region: name });

function stroke(key: string, overrides: Partial<KeyStroke> = {}): KeyStroke {
	return {
		key,
		code: key === "[" ? "BracketLeft" : "BracketRight",
		command: true,
		shift: false,
		option: false,
		control: false,
		isAutoRepeat: false,
		...overrides,
	};
}

describe("Back and Forward's keys", () => {
	it("are Cmd+[ and Cmd+] on the window's ground, the Sidebar, the Agents, the conversations and a terminal", () => {
		for (const name of [
			"shell",
			"sidebar",
			"agents",
			"conversations",
			"terminal",
		] as const) {
			expect(historyDirectionFor(region(name), stroke("["))).toBe("back");
			expect(historyDirectionFor(region(name), stroke("]"))).toBe("forward");
		}
	});

	it("are nothing in the Editor or a right area's chrome, whose keys are their own, nor on a page", () => {
		for (const surface of [region("editor"), region("side"), PAGE]) {
			expect(historyDirectionFor(surface, stroke("["))).toBeUndefined();
			expect(isAppHistorySurface(surface)).toBe(false);
		}
	});

	it("are nothing in a question, which holds the keyboard", () => {
		expect(historyDirectionFor(region("modal"), stroke("["))).toBeUndefined();
	});

	it("match the modifiers exactly", () => {
		const url = region("agents");
		expect(
			historyDirectionFor(url, stroke("[", { shift: true })),
		).toBeUndefined();
		expect(
			historyDirectionFor(url, stroke("[", { option: true })),
		).toBeUndefined();
		expect(
			historyDirectionFor(url, stroke("[", { command: false })),
		).toBeUndefined();
	});
});

describe("Back and Forward's other gestures", () => {
	it("reads only a horizontal swipe", () => {
		expect(swipeDirection("left")).toBe("back");
		expect(swipeDirection("right")).toBe("forward");
		expect(swipeDirection("up")).toBeUndefined();
	});
});

describe("where input makes a place for Back and Forward", () => {
	it("is a browser's page, the Agents, the conversations and a terminal", () => {
		expect(isDestinationSurface(PAGE)).toBe(true);
		for (const name of ["agents", "conversations", "terminal"] as const)
			expect(isDestinationSurface(region(name))).toBe(true);
	});

	it("is not the Sidebar (choosing where to go), the window's ground, the questions, a right area's chrome, the Editor, or DevHub's other windows", () => {
		for (const name of ["sidebar", "shell", "modal", "side", "editor"] as const)
			expect(isDestinationSurface(region(name))).toBe(false);
		for (const page of [
			"settings.html",
			"task-manager.html",
			"token-manager.html",
		]) {
			expect(isDestinationSurface({ url: `${SHELL_ORIGIN}/${page}` })).toBe(
				false,
			);
		}
	});

	it("is not a Web Inspector or a blank page", () => {
		expect(
			isDestinationSurface({ url: "devtools://devtools/bundled/x.html" }),
		).toBe(false);
		expect(isDestinationSurface({ url: "" })).toBe(false);
		expect(isDestinationSurface({ url: "about:blank" })).toBe(false);
	});
});

describe("Alt+Left and Alt+Right off the Mac", () => {
	const alt = (
		code: string,
		overrides: Partial<KeyStroke> = {},
	): KeyStroke => ({
		key: code,
		code,
		command: false,
		shift: false,
		option: true,
		control: false,
		isAutoRepeat: false,
		...overrides,
	});

	it("are Back and Forward everywhere in the document but a terminal", () => {
		for (const name of [
			"shell",
			"sidebar",
			"agents",
			"conversations",
		] as const) {
			const url = region(name);
			expect(historyDirectionFor(url, alt("ArrowLeft"), "linux")).toBe("back");
			expect(historyDirectionFor(url, alt("ArrowRight"), "linux")).toBe(
				"forward",
			);
		}
	});

	it("are left to a terminal, where they are the shell's word motion", () => {
		expect(
			historyDirectionFor(region("terminal"), alt("ArrowLeft"), "linux"),
		).toBeUndefined();
	});

	it("are a text motion on the Mac, and only Alt alone is Back", () => {
		const url = region("shell");
		expect(
			historyDirectionFor(url, alt("ArrowLeft"), "darwin"),
		).toBeUndefined();
		expect(
			historyDirectionFor(url, alt("ArrowLeft", { shift: true }), "linux"),
		).toBeUndefined();
		expect(
			historyDirectionFor(url, alt("ArrowLeft", { control: true }), "linux"),
		).toBeUndefined();
		expect(
			historyDirectionFor(PAGE, alt("ArrowLeft"), "linux"),
		).toBeUndefined();
	});

	it("keep Cmd+[ (Super+[) off the Mac too", () => {
		expect(historyDirectionFor(region("sidebar"), stroke("["), "linux")).toBe(
			"back",
		);
	});
});
