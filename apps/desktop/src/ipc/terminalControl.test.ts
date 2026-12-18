import { describe, expect, it } from "vitest";
import { controlArgv } from "../main/terminal/attachments.js";
import { PAGE_SURFACE_PREFIX, validateAttachRequest } from "./terminal.js";
import { validateControlRequest } from "./terminalControl.js";

const SURFACE = `${PAGE_SURFACE_PREFIX}0b7c8e2a-4f1d-4c3e-9a6b-2d5e8f1a3c4b:rabcd1234`;
const identity = {
	surfaceKey: SURFACE,
	attachmentId: "0123456789abcdef0123456789abcdef",
	targetGeneration: 3,
};
const attach = {
	schemaVersion: 1,
	surfaceKey: SURFACE,
	targetGeneration: 0,
	cols: 80,
	rows: 24,
	pixelWidth: 640,
	pixelHeight: 480,
};

describe("a view's requests", () => {
	it("attaches a view, with no mode to name: there is no other kind", () => {
		expect(validateAttachRequest(attach).surfaceKey).toBe(SURFACE);
		expect(() =>
			validateAttachRequest({ ...attach, mode: "control" }),
		).toThrow();
	});

	it("takes the page's messages of the shapes it knows", () => {
		const keys = validateControlRequest({
			...identity,
			message: { kind: "keys", keys: ["C-b", "z"] },
		});
		expect(keys).toEqual({
			...identity,
			message: { kind: "keys", keys: ["C-b", "z"] },
		});
		const bytes = validateControlRequest({
			...identity,
			message: { kind: "bytes", bytes: new Uint8Array([104, 105]) },
		});
		expect(bytes.message).toEqual({
			kind: "bytes",
			bytes: new Uint8Array([104, 105]),
		});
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
			{ kind: "keys", keys: "C-b" },
			{ kind: "bytes", bytes: [1, 2] },
			{ kind: "paste", text: 3 },
			{ kind: "paste", text: "x".repeat((16 << 20) + 1) },
			{ kind: "resize", cols: -1, rows: 2 },
			// tmux's own, which no view has.
			{ kind: "resize-pane", pane: 3, vertical: true, cells: 3 },
			{ kind: "select-window", window: 1 },
			{ kind: "mouse", key: "WheelUpPane", pane: 0, x: 1, y: 2 },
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
