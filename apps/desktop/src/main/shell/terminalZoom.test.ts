/**
 * Which keystroke is a zoom, and on which surface.
 *
 * Two questions, and the second is half the feature: the same chord means
 * the page's zoom on a browser's page and the Editor's own on the Editor, so
 * a rule that claimed it anywhere but the Agents, the conversations and the
 * terminals would take it from them.
 */

import { describe, expect, it } from "vitest";
import { terminalZoomFor } from "./terminalZoom.js";
import { SHELL_ORIGIN } from "./shellPageProtocol.js";
import type { KeyStroke } from "./chords.js";
import type { KeySurface } from "./keySurface.js";

const AGENTS: KeySurface = { region: "agents" };

function stroke(
	code: string,
	key: string,
	overrides: Partial<KeyStroke> = {},
): KeyStroke {
	return {
		key,
		code,
		command: true,
		shift: false,
		option: false,
		control: false,
		isAutoRepeat: false,
		...overrides,
	};
}

/** What the two keyboards actually deliver for these keys. */
const US_MINUS = stroke("Minus", "-");
const US_SHIFT_MINUS = stroke("Minus", "_", { shift: true });
const JIS_MINUS = stroke("Minus", "-");
// On a JIS keyboard Shift and the key printed `-` produce `=`. Same key, same
// place, different character — which is why the character cannot be the
// identity here even though it is the identity of a chord's second stroke.
const JIS_SHIFT_MINUS = stroke("Minus", "=", { shift: true });
const SHIFT_ZERO = stroke("Digit0", ")", { shift: true });

describe("the Agent panes' zoom keys", () => {
	it("zooms in on Cmd+Shift+- and out on Cmd+-", () => {
		expect(terminalZoomFor(AGENTS, US_SHIFT_MINUS)).toBe("in");
		expect(terminalZoomFor(AGENTS, US_MINUS)).toBe("out");
	});

	it("is the same key on a JIS keyboard, which types a different character", () => {
		expect(terminalZoomFor(AGENTS, JIS_SHIFT_MINUS)).toBe("in");
		expect(terminalZoomFor(AGENTS, JIS_MINUS)).toBe("out");
	});

	it("forgets the zoom on Cmd+Shift+0", () => {
		expect(terminalZoomFor(AGENTS, SHIFT_ZERO)).toBe("reset");
	});

	/**
	 * A tmux pane and a composer send nothing for a Command chord, so plain
	 * Cmd+0 takes nothing from them.
	 */
	it("forgets the zoom on plain Cmd+0 too", () => {
		const zero = stroke("Digit0", "0");
		expect(terminalZoomFor(AGENTS, zero)).toBe("reset");
		expect(terminalZoomFor({ region: "terminal" }, zero)).toBe("reset");
		expect(terminalZoomFor({ region: "conversations" }, zero)).toBe("reset");
	});

	/**
	 * Every other surface, named rather than sampled: the ones with a zoom of
	 * their own are the Editor and a browser's page, and the one a question is
	 * asked in is the modal — which is where the keyboard is while one is up.
	 */
	it("means nothing on any other surface", () => {
		const surfaces: readonly KeySurface[] = [
			{ region: "shell" },
			{ region: "sidebar" },
			{ region: "modal" },
			{ region: "side" },
			{ region: "editor" },
			{ url: `${SHELL_ORIGIN}/settings.html` },
			{ url: "https://example.com/" },
		];
		for (const url of surfaces) {
			expect(terminalZoomFor(url, US_SHIFT_MINUS)).toBeUndefined();
			expect(terminalZoomFor(url, US_MINUS)).toBeUndefined();
			expect(terminalZoomFor(url, SHIFT_ZERO)).toBeUndefined();
			expect(terminalZoomFor(url, stroke("Digit0", "0"))).toBeUndefined();
		}
	});

	it("matches the modifiers exactly", () => {
		expect(
			terminalZoomFor(AGENTS, stroke("Minus", "-", { command: false })),
		).toBeUndefined();
		expect(
			terminalZoomFor(AGENTS, stroke("Minus", "-", { option: true })),
		).toBeUndefined();
		expect(
			terminalZoomFor(AGENTS, stroke("Minus", "-", { control: true })),
		).toBeUndefined();
	});

	it("means nothing for a key that is not one of the four", () => {
		expect(terminalZoomFor(AGENTS, stroke("Equal", "="))).toBeUndefined();
		expect(terminalZoomFor(AGENTS, stroke("Digit1", "1"))).toBeUndefined();
	});
});
