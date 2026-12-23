import { describe, expect, it, vi } from "vitest";

vi.mock("../electron.js", () => ({ electron: {} }));

const { frameCsp, withFrameScript, FRAME_SCRIPT } = await import(
	"./framesProtocol.js"
);

describe("a web frame's answers", () => {
	it("puts the frame script and the theme after the doctype, so the document keeps its mode", () => {
		const html = withFrameScript(
			"<!DOCTYPE html>\n<html><body>x</body></html>",
			[
				["color-scheme", "dark"],
				["--dh-chrome", "#222222"],
				["--dh-code-size", "13px"],
			],
		);
		// Over the UI parts' own `:root`, which comes after it.
		expect(
			html.startsWith(
				"<!DOCTYPE html><style>:root:root{color-scheme:dark;--dh-chrome:#222222;--dh-code-size:13px;}</style>",
			),
		).toBe(true);
		expect(html.indexOf(FRAME_SCRIPT)).toBeLessThan(html.indexOf("<html>"));
		expect(withFrameScript("<p>bare</p>", [])).toBe(
			`<script>${FRAME_SCRIPT}</script><p>bare</p>`,
		);
	});

	it("says where the pointer moves in it, which the window around it does not hear", () => {
		expect(FRAME_SCRIPT).toContain(
			'window.addEventListener("pointermove", (event) => send({ kind: "pointer", x: event.clientX, y: event.clientY }), { passive: true });',
		);
	});

	it("says when it gains the focus and when it loses it, which the window around it does not hear", () => {
		expect(FRAME_SCRIPT).toContain(
			'window.addEventListener("focus", () => send({ kind: "entered" }));',
		);
		expect(FRAME_SCRIPT).toContain(
			'window.addEventListener("blur", () => send({ kind: "exited" }));',
		);
	});

	it("allows the frame its own token's files and no network, frame, worker or form", () => {
		const csp = frameCsp("abcd-1234-abcd-1234");
		expect(csp).toContain("default-src 'none'");
		expect(csp).toContain("connect-src devhub-frame://abcd-1234-abcd-1234;");
		for (const none of [
			"frame-src",
			"worker-src",
			"object-src",
			"form-action",
			"base-uri",
		]) {
			expect(csp).toContain(`${none} 'none'`);
		}
		expect(csp).not.toMatch(/https?:|\*/u);
	});
});
