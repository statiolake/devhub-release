/**
 * Which key, button or swipe is Back or Forward, and on which surface.
 *
 * From the keyboard they are only after the prefix: every key without it is
 * the page's. The surface decides whose history the pointer's gestures walk.
 */

import { describe, expect, it } from "vitest";
import {
	historyOwner,
	isDestinationSurface,
	swipeDirection,
} from "./historyKeys.js";
import { SHELL_ORIGIN } from "./shellPageProtocol.js";
import type { KeyStroke } from "./chords.js";
import {
	keyPlaceOf,
	type DocumentRegion,
	type KeySurface,
} from "./keySurface.js";
import { MainKeymap } from "../../model/keybindings.js";
import { readKey } from "../../model/vimKeys.js";
import type { NavigationDirection } from "../../model/navigationHistory.js";

/**
 * What a keystroke on `surface` does to the app's history in DevHub's
 * default table, read as main's layer reads it (`keyboard.ts`).
 */
function historyDirectionFor(
	surface: KeySurface,
	stroke: KeyStroke,
	platform: NodeJS.Platform = "darwin",
): NavigationDirection | undefined {
	const read = readKey(
		{
			key: stroke.key ?? "",
			code: stroke.code,
			ctrlKey: stroke.control,
			altKey: stroke.option,
			metaKey: stroke.command,
			shiftKey: stroke.shift,
		},
		false,
		{ base: () => undefined },
	);
	if (read.kind !== "key") return undefined;
	const found = new MainKeymap(
		[],
		platform === "darwin" ? "mac" : platform === "win32" ? "windows" : "linux",
	).lookup([read.key], keyPlaceOf(surface));
	if (found.kind !== "binding") return undefined;
	if (found.binding.command === "navigate_back") return "back";
	if (found.binding.command === "navigate_forward") return "forward";
	return undefined;
}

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
	const ALL_REGIONS = [
		"shell",
		"sidebar",
		"agents",
		"terminal",
		"page",
		"pageHost",
		"editor",
		"modal",
	] as const;

	it("are Cmd+Q , and Cmd+Q . wherever the keyboard is", () => {
		const keymap = new MainKeymap([], "mac");
		for (const surface of [...ALL_REGIONS.map(region), PAGE]) {
			const back = keymap.lookup(["<D-q>", ","], keyPlaceOf(surface));
			const forward = keymap.lookup(["<D-q>", "."], keyPlaceOf(surface));
			expect(back.kind === "binding" && back.binding.command).toBe(
				"navigate_back",
			);
			expect(forward.kind === "binding" && forward.binding.command).toBe(
				"navigate_forward",
			);
		}
	});

	it("take no key without the prefix: Cmd+[ and Cmd+] are the page's, in every region, on every platform", () => {
		for (const platform of ["darwin", "linux"] as const)
			for (const surface of [...ALL_REGIONS.map(region), PAGE]) {
				expect(
					historyDirectionFor(surface, stroke("["), platform),
				).toBeUndefined();
				expect(
					historyDirectionFor(surface, stroke("]"), platform),
				).toBeUndefined();
			}
	});

	it("take no Alt+Left or Alt+Right either: they are a shell's and a text field's word motion", () => {
		const alt = (code: string): KeyStroke => ({
			key: code,
			code,
			command: false,
			shift: false,
			option: true,
			control: false,
			isAutoRepeat: false,
		});
		for (const platform of ["darwin", "linux"] as const)
			for (const surface of [...ALL_REGIONS.map(region), PAGE]) {
				expect(
					historyDirectionFor(surface, alt("ArrowLeft"), platform),
				).toBeUndefined();
				expect(
					historyDirectionFor(surface, alt("ArrowRight"), platform),
				).toBeUndefined();
			}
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
	it("is a browser's page, the Agents, a terminal and an extension's page", () => {
		expect(isDestinationSurface(PAGE)).toBe(true);
		for (const name of ["agents", "terminal", "page"] as const)
			expect(isDestinationSurface(region(name))).toBe(true);
	});

	it("is not the Sidebar (choosing where to go), the window's ground, the questions, a page host's chrome, the Editor, or DevHub's other windows", () => {
		for (const name of [
			"sidebar",
			"shell",
			"modal",
			"pageHost",
			"editor",
		] as const)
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

describe("whose history Back and Forward walk", () => {
	it("a browser pane's: the page's; a modal's: no one's; everywhere else: the window's", () => {
		expect(historyOwner("pageHost")).toBe("page");
		expect(historyOwner("modal")).toBe(undefined);
		for (const region of [
			"shell",
			"sidebar",
			"agents",
			"terminal",
			"page",
			"editor",
		] as const)
			expect(historyOwner(region), region).toBe("window");
	});
});
