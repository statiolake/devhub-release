import { describe, expect, it, vi } from "vitest";

vi.mock("../electron.js", () => ({ electron: {} }));

const { frameContentType, frameCsp, withFrameScript, FRAME_SCRIPT } =
	await import("./framesProtocol.js");

describe("a web frame's answers (XT14)", () => {
	it("puts the frame script and the theme after the doctype, so the document keeps its mode", () => {
		const html = withFrameScript(
			"<!DOCTYPE html>\n<html><body>x</body></html>",
			{
				base: "dark",
				surface: "#111111",
				chrome: "#222222",
				ink: "#eeeeee",
				accent: "#3399ff",
				accentInk: "#ffffff",
				error: "#ff6666",
				warning: "#ddaa33",
				info: "#66aaff",
				hint: "#999999",
			},
		);
		expect(
			html.startsWith(
				"<!DOCTYPE html><style>:root{color-scheme:dark;--devhub-chrome:#222222;",
			),
		).toBe(true);
		expect(html).toContain("--devhub-accent:#3399ff;");
		// The severities too, so a frame's own error reads as DevHub's.
		expect(html).toContain("--devhub-severity-error:#ff6666;");
		expect(html.indexOf(FRAME_SCRIPT)).toBeLessThan(html.indexOf("<html>"));
		expect(withFrameScript("<p>bare</p>", undefined)).toBe(
			`<script>${FRAME_SCRIPT}</script><p>bare</p>`,
		);
	});

	it("says where the pointer moves in it, which the window around it does not hear", () => {
		expect(FRAME_SCRIPT).toContain(
			'window.addEventListener("pointermove", (event) => send({ kind: "pointer", x: event.clientX, y: event.clientY }), { passive: true });',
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
		expect(frameContentType("pkg/vis_bg.wasm")).toBe("application/wasm");
		expect(frameContentType("x.unknown")).toBe("application/octet-stream");
	});
});
