import { describe, expect, it } from "vitest";
import { forkTurnOf } from "./forkTurn.js";
import {
	agentSaid,
	theySaid,
	turnOver,
	aCommandEntry,
} from "../../model/conversation.testKit.js";
import { entryId } from "../../model/conversation.js";

describe("a fork's turn, from its conversation", () => {
	const ended = turnOver();

	it("is over only once a turn ended after its last message, and says only what came after it", () => {
		// The router's conversation it was forked from, then its delivery.
		const history = [theySaid("前の依頼"), agentSaid("ルーターの返事"), ended];
		expect(forkTurnOf([])).toEqual({ over: false, text: undefined });
		// Its delivery typed, nothing more: not over, nothing said — never
		// the router's last words.
		expect(forkTurnOf([...history, theySaid("/make-progress …")])).toEqual({
			over: false,
			text: undefined,
			asked: "u:/make-progress …",
		});
		expect(
			forkTurnOf([
				...history,
				theySaid("/make-progress …"),
				agentSaid("見ている"),
			]),
		).toEqual({
			over: false,
			text: "見ている",
			asked: "u:/make-progress …",
			did: "[assistant] 見ている",
		});
		expect(
			forkTurnOf([
				...history,
				theySaid("/make-progress …"),
				agentSaid("送り返した"),
				ended,
			]),
		).toEqual({
			over: true,
			outcome: "completed",
			text: "送り返した",
			asked: "u:/make-progress …",
			// What it did on its delivery (its account, kept on the rung it
			// took) — never the router's past.
			did: "[assistant] 送り返した",
		});
		expect(
			forkTurnOf([...history, theySaid("/make-progress …"), ended]),
		).toEqual({
			over: true,
			outcome: "completed",
			text: undefined,
			asked: "u:/make-progress …",
		});
		// The delivery recorded as the command line it invokes.
		const command = aCommandEntry({
			id: entryId("c"),
			line: "/make-progress …",
		});
		expect(forkTurnOf([...history, command])).toEqual({
			over: false,
			text: undefined,
			asked: "c",
		});
		expect(
			forkTurnOf([...history, command, agentSaid("判定した"), ended]),
		).toEqual({
			over: true,
			outcome: "completed",
			text: "判定した",
			asked: "c",
			did: "[assistant] 判定した",
		});
	});
});
