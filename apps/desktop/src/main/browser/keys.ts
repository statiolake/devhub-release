/** A key as Playwright names one (`Enter`, `Control+a`), as Chromium's Input domain takes it. */

import { FUNCTION_KEYS, isFunctionKey } from "../../model/keyNotation.js";
import type { Modifier } from "../../model/browserVerbCards.js";
import { Refusal } from "../../model/refusal.js";

/** Chromium's commands that put text or a key into a page. */
export const TYPING_METHODS: ReadonlySet<string> = new Set([
	"Input.dispatchKeyEvent",
	"Input.insertText",
	"Input.imeSetComposition",
]);

interface KeyDefinition {
	readonly key: string;
	readonly code: string;
	readonly keyCode: number;
	readonly text?: string;
}

const NAMED_KEYS: Readonly<Record<string, KeyDefinition>> = {
	Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
	Tab: { key: "Tab", code: "Tab", keyCode: 9 },
	Escape: { key: "Escape", code: "Escape", keyCode: 27 },
	Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
	Delete: { key: "Delete", code: "Delete", keyCode: 46 },
	ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
	ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
	ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
	ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
	PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
	PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
	Home: { key: "Home", code: "Home", keyCode: 36 },
	End: { key: "End", code: "End", keyCode: 35 },
	Space: { key: " ", code: "Space", keyCode: 32, text: " " },
	" ": { key: " ", code: "Space", keyCode: 32, text: " " },
};

/** Each modifier's bit, as Chromium's Input domain counts them. */
export const MODIFIER_BITS: Readonly<Record<Modifier, number>> = {
	Alt: 1,
	Control: 2,
	Meta: 4,
	Shift: 8,
};

/** The modifiers in a CDP command's `modifiers`. */
export function modifiersIn(bits: number): readonly Modifier[] {
	return (Object.keys(MODIFIER_BITS) as Modifier[]).filter(
		(one) => (bits & MODIFIER_BITS[one]) !== 0,
	);
}

/** A key as Playwright names one: `Enter`, `a`, `Control+a`, `Shift+ArrowLeft`. */
export function parseKey(spec: string): {
	readonly key: KeyDefinition;
	readonly modifiers: number;
} {
	const parts = spec.split("+");
	const last = parts.pop() ?? "";
	let modifiers = 0;
	for (const part of parts) {
		const bit = MODIFIER_BITS[part as Modifier];
		if (bit === undefined)
			throw new Refusal(
				`${part} は修飾キーではありません。${Object.keys(MODIFIER_BITS).join("・")} のどれかです (例: Control+a)。`,
			);
		modifiers |= bit;
	}
	const named = NAMED_KEYS[last];
	if (named !== undefined) return { key: named, modifiers };
	if (last.length === 1) {
		const upper = last.toUpperCase();
		const code = /[a-z]/iu.test(last)
			? `Key${upper}`
			: /\d/u.test(last)
				? `Digit${last}`
				: "";
		return {
			key: {
				key: last,
				code,
				// A letter's or a digit's code is its virtual key; punctuation's
				// char code is another key's (46, ".", is Delete), so none: the
				// text is what is typed.
				keyCode: code === "" ? 0 : upper.charCodeAt(0),
				text: last,
			},
			modifiers,
		};
	}
	if (isFunctionKey(last)) {
		return {
			key: { key: last, code: last, keyCode: 111 + Number(last.slice(1)) },
			modifiers,
		};
	}
	throw new Refusal(
		`${spec} はキーではありません。1 文字 (a) か名前 (${Object.keys(NAMED_KEYS)
			.filter((one) => one !== " ")
			.join(
				", ",
			)}, ${FUNCTION_KEYS}) で、修飾キーは + でつなぎます (Control+a)。`,
	);
}
