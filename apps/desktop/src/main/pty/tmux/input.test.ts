import { describe, expect, it } from "vitest";
import { PASTE_CHUNK, sendsFor, tmuxKey } from "./input.js";

describe("a key for a terminal, as tmux takes it", () => {
	it("is its character, or tmux's name with its modifiers", () => {
		expect(tmuxKey(";")).toEqual({ kind: "literal", text: ";" });
		expect(tmuxKey(" ")).toEqual({ kind: "literal", text: " " });
		for (const [key, name] of [
			["<C-Space>", "C-Space"],
			["<C-c>", "C-c"],
			["<C-lt>", "C-<"],
			["<C->>", "C->"],
			["<CR>", "Enter"],
			["<M-BS>", "M-BSpace"],
			["<S-Tab>", "BTab"],
			["<C-S-Tab>", "C-S-Tab"],
			["<C-M-S-Up>", "C-M-S-Up"],
			["<PageDown>", "NPage"],
			["<S-F5>", "S-F5"],
		] as const)
			expect(tmuxKey(key), key).toEqual({ kind: "named", name });
	});

	it("is the capital under Meta with Shift, which tmux would send as the small letter", () => {
		expect(tmuxKey("<M-S-x>")).toEqual({ kind: "named", name: "M-X" });
	});

	it("is refused, by its name, when a terminal has none", () => {
		expect(() => tmuxKey("<Help>")).toThrow(
			/^<Help>: ターミナルにこのキーはありません/u,
		);
		expect(() => tmuxKey("<D-s>")).toThrow(/^<D-s>:/u);
	});
});

describe("a paste longer than one word", () => {
	it("is cut between characters, never within one", () => {
		const text = `${"a".repeat(PASTE_CHUNK - 1)}😀${"b".repeat(PASTE_CHUNK)}`;
		const words = sendsFor({ kind: "paste", text }, "line")
			.filter(([command]) => command === "set-buffer")
			.map((send) => send.at(-1)!);
		expect(words.every((word) => word.length <= PASTE_CHUNK)).toBe(true);
		const bytes = words.map((word) => Buffer.from(word, "utf8"));
		expect(Buffer.concat(bytes).toString("utf8")).toBe(text);
	});
});

describe("text with a NUL", () => {
	it("is refused whole, however it is typed or pasted", () => {
		// A client's argument would end at it, the rest unsaid.
		for (const input of [
			{ kind: "text", text: "a\0b" },
			{ kind: "paste", text: "a\0b" },
		] as const)
			expect(() => sendsFor(input, "argv"), input.kind).toThrow(/NUL/u);
		expect(() => sendsFor({ kind: "paste", text: "a\0b" }, "line")).toThrow(
			/NUL/u,
		);
	});
});
