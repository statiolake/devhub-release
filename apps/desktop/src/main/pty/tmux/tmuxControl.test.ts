import { describe, expect, it } from "vitest";
import {
	ControlParser,
	tmuxCommandLine,
	quoteArg,
	quoteData,
	unescapeOutput,
	type ControlEvent,
} from "./tmuxControl.js";

const enc = (text: string) => new TextEncoder().encode(text);
const dec = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function parse(...chunks: string[]): ControlEvent[] {
	const parser = new ControlParser();
	const events: ControlEvent[] = [];
	for (const chunk of chunks)
		parser.feed(enc(chunk), (event) => events.push(event));
	return events;
}

describe("tmux control mode", () => {
	it("decodes %output's octal escapes back to bytes", () => {
		expect(dec(unescapeOutput(enc("a\\033[31mb\\134\\015\\012")))).toBe(
			"a\x1b[31mb\\\r\n",
		);
		// A backslash that is not an escape stays; one at the very end too.
		expect(dec(unescapeOutput(enc("x\\9y\\")))).toBe("x\\9y\\");
	});

	it("keeps a UTF-8 character split across two %output lines as bytes", () => {
		const char = enc("日");
		const line = (bytes: Uint8Array) =>
			new Uint8Array([...enc("%output %3 "), ...bytes, 0x0a]);
		const parser = new ControlParser();
		const out: number[] = [];
		const emit = (event: ControlEvent) => {
			if (event.type === "output") out.push(...event.data);
		};
		parser.feed(line(char.subarray(0, 2)), emit);
		parser.feed(line(char.subarray(2)), emit);
		expect(dec(new Uint8Array(out))).toBe("日");
	});

	it("reads a pane id and its bytes, and holds a line until its newline", () => {
		const events = parse("%output %12 he", "llo\\015\\012\n%output %1 x\n");
		expect(events).toEqual([
			{ type: "output", paneId: 12, data: enc("hello\r\n") },
			{ type: "output", paneId: 1, data: enc("x") },
		]);
	});

	it("reads %extended-output's bytes after its ' : '", () => {
		expect(parse("%extended-output %2 1500 : a\\033b\n")).toEqual([
			{ type: "output", paneId: 2, data: enc("a\x1bb") },
		]);
	});

	it("says which window or pane a subscription's value is about", () => {
		expect(
			parse(
				"%subscription-changed t $0 @4 1 - : 1|0| 1 zsh:api \n",
				"%subscription-changed p $0 @4 1 %7 : x : y\n",
				"%subscription-changed s $0 - - - :  * \n",
			),
		).toEqual([
			{
				type: "subscription-changed",
				name: "t",
				windowId: 4,
				paneId: undefined,
				value: "1|0| 1 zsh:api ",
			},
			{
				type: "subscription-changed",
				name: "p",
				windowId: 4,
				paneId: 7,
				value: "x : y",
			},
			{
				type: "subscription-changed",
				name: "s",
				windowId: undefined,
				paneId: undefined,
				value: " * ",
			},
		]);
	});

	it("reads what a configuration was refused where attaching says it, in its own block, and not in an answer that has the word", () => {
		expect(
			parse(
				"%begin 1 10 0\n%config-error a.conf:2: invalid option: x\n%end 1 10 0\n",
				"%config-error b.conf:1: syntax error\n",
				"%begin 1 11 1\n%config-error shown\n%end 1 11 1\n",
			),
		).toEqual([
			{ type: "config-error", line: "a.conf:2: invalid option: x" },
			{ type: "reply", number: 10, own: false, ok: true, lines: [] },
			{ type: "config-error", line: "b.conf:1: syntax error" },
			{
				type: "reply",
				number: 11,
				own: true,
				ok: true,
				lines: ["%config-error shown"],
			},
		]);
	});

	it("collects a command's answer, says whose it was and whether it failed", () => {
		const events = parse(
			"%begin 1 289 0\n%end 1 289 0\n",
			"%begin 1 295 1\nclient-2911|%1\n%output-looking line\n%end 1 295 1\n",
			"%begin 1 298 1\nparse error: unknown command: x\n%error 1 298 1\n",
		);
		expect(events).toEqual([
			{ type: "reply", number: 289, own: false, ok: true, lines: [] },
			{
				type: "reply",
				number: 295,
				own: true,
				ok: true,
				lines: ["client-2911|%1", "%output-looking line"],
			},
			{
				type: "reply",
				number: 298,
				own: true,
				ok: false,
				lines: ["parse error: unknown command: x"],
			},
		]);
	});

	it("reads notifications, and hands on whole the ones it has no reading of", () => {
		expect(
			parse(
				"%window-add @3\n%unlinked-window-close @4\n%pause %4\n",
				"%message devhub-pty-bell a b\n%exit detached\n%window-renamed @0 my zsh\n",
			),
		).toEqual([
			{ type: "window-add", windowId: 3 },
			{ type: "unlinked-window-close", windowId: 4 },
			{ type: "pause", paneId: 4 },
			{ type: "message", text: "devhub-pty-bell a b" },
			{ type: "exit", reason: "detached" },
			{ type: "other", line: "%window-renamed @0 my zsh" },
		]);
	});

	it("quotes command arguments", () => {
		expect(quoteArg("%3")).toBe("%3");
		expect(quoteArg("C-a")).toBe("C-a");
		expect(quoteArg("it's here")).toBe(`'it'\\''s here'`);
		expect(quoteArg("#{pane_id}")).toBe("'#{pane_id}'");
		expect(quoteArg(";")).toBe("';'");
		expect(quoteArg("$")).toBe("'$'");
		expect(quoteArg("M-$")).toBe("'M-$'");
		expect(quoteArg("$HOME")).toBe("'$HOME'");
		expect(quoteArg("%")).toBe("%");
		expect(quoteArg("%-")).toBe("'%-'");
		expect(quoteArg("%1a")).toBe("'%1a'");
		expect(quoteArg("%20/x")).toBe("'%20/x'");
		expect(() => quoteArg("a\nb")).toThrow();
		expect(tmuxCommandLine(["send-keys", "-t", "%1", "x y"])).toBe(
			"send-keys -t %1 'x y'",
		);
	});

	it("quotes data, line breaks and control characters included, as one line", () => {
		expect(quoteData("a\nb")).toBe('"a\\nb"');
		expect(quoteData('$HOME "x" \\')).toBe('"\\$HOME \\"x\\" \\\\"');
		expect(quoteData("\r\t\x1b[200~\x01\x7f\0")).toBe(
			'"\\r\\t\\e[200\\~\\001\\177"',
		);
		expect(quoteData("日本 #{x} ~;")).toBe('"日本 #{x} \\~;"');
		expect(quoteData("a\nb\r")).not.toMatch(/[\r\n]/);
	});
});
