import { describe, expect, it, vi } from "vitest";
import { browserCommand } from "./browserCommand.testKit.js";
import { tellFromWords } from "../cli/tell/request.js";
import { parseKey } from "./keys.js";
import { refNode } from "./snapshot.js";

vi.mock("../electron.js", () => ({ electron: {} }));

describe("the CLI: Playwright MCP's tools, as verbs", () => {
	it("reads each verb's arguments as the tool names them", () => {
		expect(browserCommand(["navigate", "https://example.com"])).toEqual({
			verb: "navigate",
			url: "https://example.com",
		});
		expect(
			browserCommand([
				"click",
				"--ref",
				"e6",
				"--element",
				"Sign in",
				"--double",
				"--button",
				"right",
				"--modifiers",
				"Shift,Alt",
				"--tab",
				"1",
			]),
		).toEqual({
			verb: "click",
			ref: "e6",
			element: "Sign in",
			double: true,
			button: "right",
			modifiers: ["Shift", "Alt"],
			tab: 1,
		});
		expect(
			browserCommand(
				["type", "--ref", "e5", "--text", "-", "--submit"],
				"s3cret",
			),
		).toEqual({
			verb: "type",
			ref: "e5",
			text: "s3cret",
			submit: true,
			slowly: false,
		});
		expect(
			browserCommand([
				"select-option",
				"--ref",
				"e7",
				"--value",
				"a",
				"--value",
				"b",
			]),
		).toMatchObject({ values: ["a", "b"] });
		expect(
			browserCommand(["wait-for", "--text", "Welcome", "--time", "1.5"]),
		).toEqual({
			verb: "wait-for",
			text: "Welcome",
			time: 1.5,
			load: false,
			handedBack: false,
		});
		expect(browserCommand(["wait-for", "--load"])).toEqual({
			verb: "wait-for",
			load: true,
			handedBack: false,
		});
		expect(
			browserCommand(["tabs", "new", "https://x.test", "--incognito"]),
		).toEqual({
			verb: "tabs-new",
			url: "https://x.test",
			incognito: true,
			background: false,
		});
		expect(browserCommand(["tabs", "select", "2"])).toEqual({
			verb: "tabs-select",
			index: 2,
		});
		expect(browserCommand(["tabs"])).toEqual({ verb: "tabs-list" });
		expect(
			browserCommand(["take-screenshot", "--full-page", "--type", "jpeg"]),
		).toEqual({ verb: "take-screenshot", type: "jpeg", fullPage: true });
		expect(
			browserCommand([
				"fill-form",
				"--fields",
				JSON.stringify([
					{ name: "Email", type: "textbox", ref: "e4", value: "a@b.c" },
				]),
			]),
		).toMatchObject({
			fields: [{ name: "Email", type: "textbox", ref: "e4", value: "a@b.c" }],
		});
		expect(
			browserCommand(["handle-dialog", "--accept", "--prompt-text", "yes"]),
		).toEqual({ verb: "handle-dialog", accept: true, promptText: "yes" });
		for (const [text, stdin] of [
			["Enter the code"],
			["-", "Enter the code\n"],
		] as const)
			expect(browserCommand(["ask", "--text", text], stdin)).toEqual({
				verb: "ask",
				text: "Enter the code",
			});
		// By stdin, or by its file's text read where the command ran.
		expect(browserCommand(["run", "-"], "return 1;")).toEqual({
			verb: "run",
			filename: "stdin",
			source: "return 1;",
			timeoutMs: 60_000,
		});
		expect(
			browserCommand(["run", "/w/a.js", "--timeout", "5000"], undefined, {
				"/w/a.js": "return 2;",
			}),
		).toEqual({
			verb: "run",
			filename: "/w/a.js",
			source: "return 2;",
			timeoutMs: 5000,
		});
	});

	it("refuses what it would otherwise pass over", () => {
		for (const words of [
			["run", "a.js", "--tab", "1"],
			["ask", "--text", "Sign in", "--tab", "1"],
			["tabs", "select", "2", "--tab", "1"],
			["tabs", "new", "https://example.com", "--tab", "1"],
			["status", "--tab", "1"],
			["log", "--tab", "1"],
			["downloads", "--tab", "1"],
			["cdp-endpoint", "--tab", "1"],
		])
			expect(() => browserCommand(words)).toThrow(
				/--tab を取るのは、1 つのタブに働く/u,
			);
		expect(() => browserCommand(["tabs", "list", "--container", "a"])).toThrow(
			/--container はここでは使えない/u,
		);
		expect(() =>
			browserCommand(["tabs", "new", "--container", "a", "--container=b"]),
		).toThrow(/2 回以上/u);
		expect(() =>
			browserCommand(["handle-dialog", "--dismiss", "--prompt-text", "x"]),
		).toThrow(/--accept と一緒に/u);
	});

	it("refuses what is asked in bare words, with the form that asks it", () => {
		for (const words of [
			["ask", "Enter", "the", "code"],
			// A text that was not quoted.
			["ask", "--text", "Enter", "the", "code"],
			["ask", "-"],
		])
			expect(() => browserCommand(words)).toThrow(
				"devhub --tell browser ask --text <text>|-",
			);
		expect(() => browserCommand(["ask"])).toThrow(/--text で/u);
		expect(() => browserCommand(["ask", "--text", " "])).toThrow(/--text で/u);
	});

	it("refuses what is not a verb or an argument of one", () => {
		for (const words of [
			["bogus"],
			[],
			["click"],
			["click", "--ref", "button1"],
			["click", "--ref", "e1", "--button", "back"],
			["type", "--ref", "e1"],
			["wait-for"],
			["tabs", "open"],
			["tabs", "select"],
			["handle-dialog"],
			["fill-form", "--fields", "not json"],
			["navigate"],
			["snapshot", "extra"],
			["run"],
			["run", "a.js", "b.js"],
			["run", "a.js", "--timeout", "soon"],
			["run", "a.js", "--timeout", "0"],
			["run", "a.js", "--timeout", "600001"],
		]) {
			expect(() => browserCommand(words), JSON.stringify(words)).toThrow();
		}
	});

	it("reads the login verbs: the Agent names a user id, never a value", () => {
		expect(browserCommand(["logins"])).toEqual({ verb: "logins" });
		expect(browserCommand(["fill-login"])).toEqual({
			verb: "fill-login",
			otp: false,
		});
		expect(
			browserCommand([
				"fill-login",
				"--user",
				"alice@example.test",
				"--username-ref",
				"e3",
				"--password-ref",
				"e5",
			]),
		).toEqual({
			verb: "fill-login",
			user: "alice@example.test",
			usernameRef: "e3",
			passwordRef: "e5",
			otp: false,
		});
		expect(browserCommand(["fill-login", "--otp"])).toEqual({
			verb: "fill-login",
			otp: true,
		});
		expect(
			browserCommand([
				"fill-secret",
				"--ref",
				"e7",
				"devhub://local/staging-pin",
			]),
		).toEqual({
			verb: "fill-secret",
			ref: "e7",
			reference: "devhub://local/staging-pin",
		});
		for (const words of [
			["logins", "extra"],
			["fill-login", "--otp", "--user", "alice"],
			["fill-login", "--user", " "],
			["fill-login", "--password-ref", "password"],
			["fill-login", "hunter"],
			["fill-secret", "--ref", "e7"],
			["fill-secret", "devhub://local/staging-pin"],
		])
			expect(() => browserCommand(words), JSON.stringify(words)).toThrow();
	});

	it("checks a line before what is piped in is read, and that once it is", () => {
		const asked = (words: readonly string[]) =>
			tellFromWords(["browser", ...words], "/w", "/home/user", undefined).kind;
		for (const words of [
			["fill-form", "--fields", "-"],
			["ask", "--text", "-"],
			["type", "--ref", "e1", "--text", "-"],
			["evaluate", "--function", "-"],
			["run", "-"],
		]) {
			expect(asked(words)).toBe("needs-stdin");
			expect(asked([...words, "--no"])).toBe("invalid");
		}
		for (const words of [
			["navigate", "-"],
			["type", "--ref", "e1", "--text", "a-b"],
			["fill-login", "--user", "-"],
		])
			expect(asked(words)).toBe("tell");
		expect(() => browserCommand(["fill-form", "--fields", "-"], "no")).toThrow(
			/JSON/u,
		);
	});

	it("names keys as Playwright does", () => {
		expect(parseKey("Enter")).toMatchObject({
			key: { key: "Enter" },
			modifiers: 0,
		});
		expect(parseKey("Control+a")).toMatchObject({
			key: { key: "a", code: "KeyA" },
			modifiers: 2,
		});
		expect(parseKey("Shift+ArrowLeft")).toMatchObject({
			key: { key: "ArrowLeft" },
			modifiers: 8,
		});
		// Its char code is another key's.
		expect(parseKey(".")).toMatchObject({
			key: { key: ".", keyCode: 0, text: "." },
		});
		expect(() => parseKey("Hyper+a")).toThrow(/は修飾キーではありません/u);
		expect(parseKey("👍🏽")).toMatchObject({ key: { text: "👍🏽" } });
		// A letter with its accent apart, a digit in its box: no key's own.
		for (const text of ["e\u0301", "1\ufe0f\u20e3"])
			expect(parseKey(text)).toMatchObject({
				key: { text, code: "", keyCode: 0 },
			});
		expect(() => parseKey("Enterr")).toThrow(/はキーではありません/);
		// The function keys the sentence names.
		expect(parseKey("F24")).toMatchObject({ key: { code: "F24" } });
		expect(() => parseKey("F25")).toThrow(/F1…F24/);
	});

	it("takes refs as Chromium's own node ids, the same in every snapshot", () => {
		expect(refNode("e123")).toBe(123);
		expect(() => refNode("123")).toThrow(/e123/);
	});
});
