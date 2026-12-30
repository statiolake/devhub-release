import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { owedLook, WindowAttention } from "./windowAttention.js";
import { claude, addRunningAgent } from "../../model/agents.testKit.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";

const REPO = aWorkspaceId("550e8400-e29b-41d4-a716-4466554400d0");
const AGENT = anAgentId("550e8400-e29b-41d4-a716-4466554400e0");

function finished(focused: boolean, managed = false) {
	const model = scratchModel();
	model.addWorkspace(localWorkspace("/src/repo", REPO));
	addRunningAgent(model, REPO, AGENT, claude);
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

	it("asks for nothing but the badge", () => {
		const { dock: fake } = dock();
		expect(Object.keys(fake)).toEqual(["setBadge"]);
	});
});
