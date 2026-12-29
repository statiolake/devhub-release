/** In which Workspaces the orchestrator's work is over (`doneWork.ts`). */

import { describe, expect, it } from "vitest";
import type { AgentStatus } from "../../model/agentStatus.js";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import { taskId } from "../../model/orchestrationIds.js";
import type { AgentOfTask } from "../../model/taskPresence.js";
import type { Task } from "../../model/tasks.js";
import { DoneWork, type DoneWorkPorts } from "./doneWork.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { agentAs } from "../../model/agents.testKit.js";
import { made } from "../../model/tasks.testKit.js";

const WS = aWorkspaceId("ws");
const MEMBER = anAgentId("member");

/** Workspace `ws`, with one managed agent in it that does `status`; `over`: what of the orchestrator is otherwise. */
function done(
	over: Partial<DoneWorkPorts> = {},
	status: AgentStatus | "none" = "idle",
): boolean {
	const work = new DoneWork({
		store: { tasks: () => [] },
		members: { agentsOf: () => [], taskOf: () => undefined },
		runs: { startsIn: () => new Map() },
		invariant: { read: true, agent: () => undefined },
		directTalk: { isDirectTalk: () => false },
		board: { adoptionFailure: () => undefined },
		leader: () => undefined,
		...over,
	});
	const agents = status === "none" ? [] : [agentAs({ id: MEMBER, status })];
	return (
		work.doneOf([{ id: WS, agents }], (agent) => agent.status).length === 1
	);
}

const task = (more: Partial<Task> = {}): Task => ({ ...made(), ...more });
const ranThere = {
	agentsOf: () => [fakeOf<AgentOfTask>("AgentOfTask", { workspaceId: WS })],
	taskOf: () => undefined,
};

describe("a Workspace of the orchestrator's", () => {
	it("is done with its agents at rest, or with none", () => {
		expect(done()).toBe(true);
		expect(done({}, "none")).toBe(true);
	});

	it("is not while an open task has or had an agent there, but for a timer's scratch task", () => {
		expect(
			done({ store: { tasks: () => [task()] }, members: ranThere }, "none"),
		).toBe(false);
		expect(
			done(
				{
					store: { tasks: () => [task({ ephemeral: true })] },
					members: ranThere,
				},
				"none",
			),
		).toBe(true);
	});

	it("is not while a start is prepared there", () => {
		expect(
			done({ runs: { startsIn: () => new Map([[WS, taskId(1)]]) } }, "none"),
		).toBe(false);
	});

	it("is not while an agent of the orchestrator's there works, is not read yet or needs action", () => {
		expect(done({}, "working")).toBe(false);
		expect(done({}, "unknown")).toBe(false);
		expect(done({ board: { adoptionFailure: () => "refused" } })).toBe(false);
		// The person's own, or one they talk with, is not its work.
		expect(done({ directTalk: { isDirectTalk: () => true } }, "working")).toBe(
			true,
		);
	});

	it("is not known to be before the first reading", () => {
		expect(done({ invariant: { read: false, agent: () => undefined } })).toBe(
			false,
		);
	});
});
