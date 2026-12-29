import { anAgentId } from "../../model/ids.testKit.js";
import type { AgentId } from "../../model/ids.js";
import { describe, expect, it } from "vitest";
import {
	NoOrchestratorToRestart,
	restartOrchestrator,
	type OrchestratorRestartPorts,
} from "./restart.js";

function ports(options: { running?: AgentId; yes?: boolean } = {}) {
	const calls: string[] = [];
	const value: OrchestratorRestartPorts = {
		agentId: () => ("running" in options ? options.running : anAgentId("orch")),
		requeueLeaderTurns: () => {
			calls.push("requeue");
			return 2;
		},
		carryAcrossRestart: () => calls.push("carry"),
		confirmClean: () => {
			calls.push("confirm");
			return Promise.resolve(options.yes ?? true);
		},
		restartSession: (id) => {
			calls.push(`restart ${id}`);
			return Promise.resolve();
		},
		stop: (id) => {
			calls.push(`stop ${id}`);
			return Promise.resolve();
		},
		start: () => {
			calls.push("start");
			return Promise.resolve(anAgentId("orch-new"));
		},
	};
	return { value, calls };
}

describe("restarting the orchestrator", () => {
	it("restart: the handlers wait again, then Restart Session on the same agent, unasked", async () => {
		const { value, calls } = ports();
		expect(await restartOrchestrator(false, value)).toEqual({
			kind: "restarted",
			agentId: "orch",
			requeued: 2,
		});
		expect(calls).toEqual(["requeue", "restart orch"]);
	});

	it("clean restart: asked first, then stopped and a new one started, the queue carried", async () => {
		const { value, calls } = ports();
		expect(await restartOrchestrator(true, value)).toEqual({
			kind: "clean-restarted",
			agentId: "orch-new",
			was: "orch",
			requeued: 2,
		});
		expect(calls).toEqual([
			"confirm",
			"requeue",
			"carry",
			"stop orch",
			"start",
		]);
	});

	it("clean restart declined: nothing is touched", async () => {
		const { value, calls } = ports({ yes: false });
		expect(await restartOrchestrator(true, value)).toEqual({
			kind: "declined",
		});
		expect(calls).toEqual(["confirm"]);
	});

	it("clean restart: nothing is touched when another took its place while the question was open", async () => {
		const { value, calls } = ports();
		let now: AgentId | undefined = anAgentId("orch");
		const asked = {
			...value,
			agentId: () => now,
			confirmClean: () => {
				now = anAgentId("orch-2");
				return Promise.resolve(true);
			},
		};
		await expect(restartOrchestrator(true, asked)).rejects.toThrow(
			"別のものに替わりました",
		);
		expect(calls).toEqual([]);
	});

	it("refuses with no orchestrator running", async () => {
		const { value, calls } = ports({ running: undefined });
		await expect(restartOrchestrator(false, value)).rejects.toBeInstanceOf(
			NoOrchestratorToRestart,
		);
		expect(calls).toEqual([]);
	});
});
