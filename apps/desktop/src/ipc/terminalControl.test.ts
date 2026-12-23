import { describe, expect, it } from "vitest";
import { controlArgv } from "../main/terminal/attachments.js";
import { PAGE_SURFACE_PREFIX } from "./terminal.js";
import { validateControlRequest } from "./terminalControl.js";

const SURFACE = `${PAGE_SURFACE_PREFIX}0b7c8e2a-4f1d-4c3e-9a6b-2d5e8f1a3c4b:rabcd1234`;
const identity = {
	surfaceKey: SURFACE,
	attachmentId: "0123456789abcdef0123456789abcdef",
	targetGeneration: 3,
};
const AT = { x: 1, y: 2, shift: false, alt: false, ctrl: false };

describe("a paste too long", () => {
	it("is refused with the most a paste can be and what to do", () => {
		expect(() =>
			validateControlRequest({
				...identity,
				message: { kind: "paste", text: "x".repeat((16 << 20) + 1) },
			}),
		).toThrow(/一度に 16 M 文字まで.*分けて貼り付ける/u);
	});
});

describe("a view's requests", () => {
	it("takes the page's messages of the shapes it knows", () => {
		const keys = validateControlRequest({
			...identity,
			message: { kind: "keys", keys: ["<C-b>", "z"] },
		});
		expect(keys).toEqual({
			...identity,
			message: { kind: "keys", keys: ["<C-b>", "z"] },
		});
		for (const input of [
			{ ...AT, action: "press", button: 0 },
			{ ...AT, action: "release", button: 2 },
			{ ...AT, action: "move", button: undefined },
			{ ...AT, action: "wheel-up", times: 3 },
		]) {
			const message = { kind: "mouse", input };
			expect(validateControlRequest({ ...identity, message }).message).toEqual(
				message,
			);
		}
		expect(
			validateControlRequest({
				...identity,
				message: { kind: "text", text: "日本" },
			}).message,
		).toEqual({ kind: "text", text: "日本" });
		expect(() =>
			validateControlRequest({
				...identity,
				message: { kind: "text", text: 7 },
			}),
		).toThrow();
		expect(
			validateControlRequest({
				...identity,
				message: { kind: "paste", text: "a\nb" },
			}).message,
		).toEqual({ kind: "paste", text: "a\nb" });
		expect(
			validateControlRequest({
				...identity,
				message: { kind: "resize", cols: 120, rows: 40 },
			}).message,
		).toEqual({
			kind: "resize",
			cols: 120,
			rows: 40,
		});
	});

	it("refuses what it does not know, and keys that would end a command line", () => {
		for (const message of [
			{ kind: "run-shell", command: "rm -rf /" },
			{ kind: "keys", keys: ["a\nkill-server"] },
			{ kind: "keys", keys: ["C-b"] },
			{ kind: "keys", keys: [""] },
			{ kind: "keys", keys: "C-b" },
			{ kind: "bytes", bytes: new Uint8Array([1, 2]) },
			{ kind: "paste", text: 3 },
			{ kind: "paste", text: "x".repeat((16 << 20) + 1) },
			{ kind: "resize", cols: -1, rows: 2 },
			// tmux's own, which no view has.
			{ kind: "resize-pane", pane: 3, vertical: true, cells: 3 },
			{ kind: "select-window", window: 1 },
			{ kind: "mouse", key: "WheelUpPane", pane: 0, x: 1, y: 2 },
			{ kind: "mouse", input: { ...AT, action: "press", button: 3 } },
			{ kind: "mouse", input: { ...AT, action: "press" } },
			{ kind: "mouse", input: { ...AT, action: "wheel-up", times: 1e9 } },
			{ kind: "mouse", input: { ...AT, x: -1, action: "move" } },
		]) {
			expect(() => validateControlRequest({ ...identity, message })).toThrow();
		}
		expect(() =>
			validateControlRequest({
				...identity,
				attachmentId: "",
				message: { kind: "ack", seq: 1 },
			}),
		).toThrow();
	});

	it("takes a wheel event's lines as one message, up when negative", () => {
		const wheel = (lines: unknown) =>
			validateControlRequest({
				...identity,
				message: { kind: "wheel", lines },
			}).message;
		expect(wheel(-8)).toEqual({ kind: "wheel", lines: -8 });
		expect(wheel(3)).toEqual({ kind: "wheel", lines: 3 });
		// To either end of the history (the scrollback mode's `g`, `G`, `q`).
		expect(wheel(1_000_000)).toEqual({ kind: "wheel", lines: 1_000_000 });
		for (const bad of [0, 1.5, 5_000_000, "2", undefined])
			expect(() => wheel(bad)).toThrow();
	});

	it("runs the PTY session's attach as a control client (the machine's stream)", () => {
		expect(
			controlArgv([
				"-f",
				"/conf",
				"-L",
				"devhub",
				"attach-session",
				"-t",
				"ws-1",
			]),
		).toEqual([
			"-f",
			"/conf",
			"-L",
			"devhub",
			"-C",
			"attach-session",
			"-t",
			"ws-1",
		]);
		expect(() => controlArgv(["new-session"])).toThrow();
	});
});
