import { describe, expect, it } from "vitest";
import { forkTurnOf } from "./forkTurn.js";

describe("a fork's turn, from its conversation", () => {
	const user = (text: string) =>
		({ kind: "user", id: text, parent: null, text, images: [] }) as never;
	const said = (markdown: string) =>
		({
			kind: "assistant",
			id: markdown,
			parent: null,
			blocks: [{ kind: "text", markdown }],
			streaming: false,
		}) as never;
	const ended = { kind: "turn-end", id: "end" } as never;

	it("is over only once a turn ended after its last message, and says only what came after it", () => {
		// The router's conversation it was forked from, then its delivery.
		const history = [user("前の依頼"), said("ルーターの返事"), ended];
		expect(forkTurnOf([])).toEqual({ over: false, text: undefined });
		// Its delivery typed, nothing more: not over, nothing said — never
		// the router's last words.
		expect(forkTurnOf([...history, user("/make-progress …")])).toEqual({
			over: false,
			text: undefined,
			asked: "/make-progress …",
		});
		expect(
			forkTurnOf([...history, user("/make-progress …"), said("見ている")]),
		).toEqual({
			over: false,
			text: "見ている",
			asked: "/make-progress …",
			did: "[assistant] 見ている",
		});
		expect(
			forkTurnOf([
				...history,
				user("/make-progress …"),
				said("送り返した"),
				ended,
			]),
		).toEqual({
			over: true,
			text: "送り返した",
			asked: "/make-progress …",
			// What it did on its delivery (its account, kept on the rung it
			// took) — never the router's past.
			did: "[assistant] 送り返した",
		});
		expect(forkTurnOf([...history, user("/make-progress …"), ended])).toEqual({
			over: true,
			text: undefined,
			asked: "/make-progress …",
		});
		// The delivery recorded as the command line it invokes.
		const command = {
			kind: "command",
			id: "c",
			parent: null,
			line: "/make-progress …",
			output: undefined,
			failed: false,
		} as never;
		expect(forkTurnOf([...history, command])).toEqual({
			over: false,
			text: undefined,
			asked: "c",
		});
		expect(forkTurnOf([...history, command, said("判定した"), ended])).toEqual({
			over: true,
			text: "判定した",
			asked: "c",
			did: "[assistant] 判定した",
		});
	});
});
