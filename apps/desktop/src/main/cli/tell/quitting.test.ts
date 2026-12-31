import { sessionId } from "../../../model/ids.js";
import { anAgentId } from "../../../model/ids.testKit.js";
import { describe, expect, it, vi } from "vitest";

import { agentAs } from "../../../model/agents.testKit.js";
import { observeAll } from "../../orchestrator/orchestratorWorld.testKit.js";
import { liveWorld } from "./service.testKit.js";

vi.mock(import("../../shell/lifecycle.js"), async (original) => ({
	...(await original()),
	isQuitting: () => true,
}));

const WORKER = anAgentId("dddd4444-0000-4000-8000-000000000000");

describe("while DevHub quits", () => {
	it("a task's stopped Agent is gone on with neither by the command nor from the board", async () => {
		const { ports, service, task } = liveWorld();
		ports.service.tasks.bindTask(task.id, WORKER);
		observeAll(ports, [
			agentAs({
				id: WORKER,
				name: "Worker",
				sessionId: sessionId("c1aa-0001"),
			}),
		]);
		observeAll(ports, []);
		const before = ports.calls.length;
		await expect(
			service.run({ verb: "agent-resume", session: WORKER }, undefined),
		).rejects.toThrow("DevHub は終了中");
		await expect(service.resumeTaskAgent(WORKER)).rejects.toThrow(
			"DevHub は終了中",
		);
		expect(ports.calls.slice(before)).toEqual([]);
	});
});
