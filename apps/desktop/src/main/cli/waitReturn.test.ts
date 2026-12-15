import { describe, expect, it } from "vitest";
import { agentId, workspaceId } from "../../model/domain.js";
import type { NavigationSelection } from "../../model/appModel.js";
import { WaitSelectionReturns } from "./waitReturn.js";

const A: NavigationSelection = {
	context: {
		kind: "workspace",
		workspaceId: workspaceId("11111111-1111-4111-8111-111111111111"),
	},
};
const B: NavigationSelection = {
	context: {
		kind: "workspace",
		workspaceId: workspaceId("22222222-2222-4222-8222-222222222222"),
	},
};
const AGENT: NavigationSelection = {
	context: {
		kind: "agent",
		agentId: agentId("33333333-3333-4333-8333-333333333333"),
	},
};

const MARKER = "/tmp/devhub-wait-abc/marker";

describe("what a --wait open goes back to", () => {
	it("goes back to what was selected before the open", () => {
		const returns = new WaitSelectionReturns();
		returns.push(MARKER, A, B);
		expect(returns.take(MARKER, B)).toEqual(A);
	});

	/**
	 * The exact-record rule: a person who navigated away during the edit chose
	 * where they are, and closing the editor does not overrule that choice.
	 */
	it("stays put when the selection has moved on since the open", () => {
		const returns = new WaitSelectionReturns();
		returns.push(MARKER, A, B);
		expect(returns.take(MARKER, AGENT)).toBeUndefined();
	});

	/** The presentation is part of the selection, so it is part of the record. */

	it("goes back to an Agent", () => {
		const returns = new WaitSelectionReturns();
		returns.push(MARKER, AGENT, B);
		expect(returns.take(MARKER, B)).toEqual(AGENT);
	});

	it("knows nothing about a marker it was never told about", () => {
		const returns = new WaitSelectionReturns();
		expect(returns.take(MARKER, A)).toBeUndefined();
	});

	it("forgets a wait once it has ended, whatever it answered", () => {
		const returns = new WaitSelectionReturns();
		returns.push(MARKER, A, B);
		expect(returns.take(MARKER, B)).toEqual(A);
		expect(returns.take(MARKER, B)).toBeUndefined();

		returns.push(MARKER, A, B);
		expect(returns.take(MARKER, AGENT)).toBeUndefined();
		expect(returns.size).toBe(0);
	});

	it("keeps nested waits apart", () => {
		const returns = new WaitSelectionReturns();
		const inner = "/tmp/devhub-wait-def/marker";
		returns.push(MARKER, A, B);
		returns.push(inner, B, AGENT);
		expect(returns.take(inner, AGENT)).toEqual(B);
		expect(returns.take(MARKER, B)).toEqual(A);
	});
});
