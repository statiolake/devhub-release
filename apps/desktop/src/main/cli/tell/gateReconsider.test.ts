import { describe, expect, it } from "vitest";
import { parsePaneOrigin } from "../../../model/paneOrigin.js";
import { TellService } from "./service.js";
import { TellMemory } from "./memory.js";
import { FakePorts, viaSocket, ORCHESTRATOR } from "./service.testKit.js";

describe("a second look at an agent's gate, after it is made", () => {
	const LOOK = "ゲートを作りました。見直してください:";

	const agentA = parsePaneOrigin(
		"local\tf0000000-0000-4000-8000-00000000005c\tbbbb2222-0000-4000-8000-000000000000",
	);

	function made() {
		const ports = new FakePorts();
		ports.conversations.get("aaaa1111-0000-4000-8000-000000000000")!.pending =
			[];
		ports.service.leaderTurns.assign(ORCHESTRATOR);
		const service = new TellService(ports, { now: () => 0 }, new TellMemory());
		const task = ports.service.tasks.newTask({ title: "待つ" });
		const gate = (...until: string[]) => [
			"task",
			"gate",
			"new",
			"--before",
			String(task.number),
			...until.flatMap((one) => ["--until", one]),
			"--by",
			"upstream maintainer",
			"--expect",
			"2d",
		];
		return { ports, service, task, gate };
	}

	it("makes an agent's gate at once and asks it to look again, with the way to remove it", async () => {
		const { ports, service, gate } = made();
		const answer = await viaSocket(service, gate("external:'Bob'"), agentA);
		expect(answer.message).toMatch(/^作りました: gate=1 /u);
		expect(ports.service.gates.all()).toHaveLength(1);
		expect(answer.message).toContain(LOOK);
		expect(answer.message).toContain("本当にこのゲートが必要ですか？");
		expect(answer.message).toContain("task gate remove");
		expect(answer.message).not.toContain("devhub --tell sure");
	});

	it("says each kind's own prompt, once each", async () => {
		const { service, gate } = made();
		const time = await viaSocket(
			service,
			gate("time:2030-01-01T00:00"),
			agentA,
		);
		expect(time.message).toContain("これは本当に時刻がきっかけですか？");
		expect(time.message).not.toContain("本当にこのゲートが必要ですか？");
		const both = await viaSocket(
			service,
			gate("external:'y'", "external:'x'"),
			agentA,
		);
		expect(both.message.split("本当にこのゲートが必要ですか？")).toHaveLength(
			2,
		);
	});

	it("still refuses at once what the checks refuse", async () => {
		const { ports, service } = made();
		await expect(
			viaSocket(
				service,
				[
					"task",
					"gate",
					"new",
					"--before",
					"99",
					"--until",
					"external:x",
					"--by",
					"upstream",
					"--expect",
					"2d",
				],
				agentA,
			),
		).rejects.toThrow();
		expect(ports.service.gates.all()).toEqual([]);
	});

	it("adds no second look to the person's own call (no agent origin)", async () => {
		const { ports, service, gate } = made();
		const answer = await viaSocket(service, gate("external:'Bob'"), undefined);
		expect(answer.message).toMatch(/^作りました: gate=1 /u);
		expect(answer.message).not.toContain(LOOK);
		expect(ports.service.gates.all()).toHaveLength(1);
	});

	it("refuses the retired sure verb, saying the gate is made at once", async () => {
		const { service } = made();
		expect(() => viaSocket(service, ["sure", "0000"], agentA)).toThrow(
			/sure はなくなりました。ゲートはすぐ作られます.*task gate remove/u,
		);
	});
});
