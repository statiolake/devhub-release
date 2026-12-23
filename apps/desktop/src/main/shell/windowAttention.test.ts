/**
 * The window's own way of saying "over here".
 *
 * The affordance is unchanged and the rule behind it is unchanged; what moved
 * is where it is drawn. It used to be a breathing ring in the App Shell page's
 * DOM, hidden (while workbenches were views above it) whenever an editor was
 * on screen. It is the window that says it now — a badge, and only a badge —
 * and the rule retracts.
 */

import { describe, expect, it } from "vitest";
import { owedLook, WindowAttention } from "./windowAttention.js";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentId, agentProfileId, workspaceId } from "../../model/ids.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";

const REPO = workspaceId("550e8400-e29b-41d4-a716-4466554400d0");
const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400e0");

/** The person's one Agent, selected, its turn over while the window was in front or not. */
function finished(focused: boolean, managed = false) {
	const model = scratchModel();
	model.addWorkspace(localWorkspace("/src/repo", REPO));
	addRunningAgent(
		model,
		REPO,
		AGENT,
		AgentProfile.create(agentProfileId("claude"), "Claude", "claude", "claude"),
	);
	if (managed) model.agent(AGENT)!.setManaged(true);
	model.selectContext({ kind: "agent", agentId: AGENT });
	model.setWindowFocused(focused);
	model.setAgentStatus(AGENT, "working");
	model.setAgentStatus(AGENT, "idle");
	return model;
}

function dock() {
	const calls: string[] = [];
	return {
		calls,
		dock: {
			setBadge: (text: string) =>
				calls.push(`badge:${text === "" ? "-" : text}`),
		},
	};
}

describe("what asks for the person's attention", () => {
	it("is an Agent that finished while the window was behind another app, the one selected too, until the person comes back", () => {
		const model = finished(false);
		expect(owedLook(model, () => false)).toBe(true);
		model.setWindowFocused(true);
		expect(owedLook(model, () => false)).toBe(false);
	});

	it("is not one that finished under the person's eyes", () => {
		expect(owedLook(finished(true), () => false)).toBe(false);
	});

	it("is not the orchestrator's work, unless the person talks with it", () => {
		const model = finished(false, true);
		expect(owedLook(model, () => false)).toBe(false);
		expect(owedLook(model, () => true)).toBe(true);
	});
});

describe("how the window says it", () => {
	it("badges the Dock while something is waiting, and only while", () => {
		const { calls, dock: fake } = dock();
		const attention = new WindowAttention(fake);
		attention.observe(true);
		expect(calls).toEqual(["badge:●"]);
		attention.observe(false);
		expect(calls).toEqual(["badge:●", "badge:-"]);
	});

	it("says it once, however many times it is told the same thing", () => {
		const { calls, dock: fake } = dock();
		const attention = new WindowAttention(fake);
		attention.observe(true);
		attention.observe(true);
		expect(calls).toEqual(["badge:●"]);
	});

	/**
	 * The Dock bounced while DevHub was not in front, and the person found it
	 * too noisy: the badge is the whole signal, and the fake Dock has no way to
	 * bounce or flash at all.
	 */
	it("asks for nothing but the badge", () => {
		const { dock: fake } = dock();
		expect(Object.keys(fake)).toEqual(["setBadge"]);
	});
});
