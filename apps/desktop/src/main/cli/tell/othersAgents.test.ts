/**
 * The commands that act on an Agent in the person's place each ask first
 * where it is not the caller's (`permitOver`), and do nothing on a no.
 */

import { describe, expect, it } from "vitest";
import { anAgentId } from "../../../model/ids.testKit.js";
import { coordinator, setup, viaSocket } from "./service.testKit.js";

const TARGET = "aaaa1111-0000";

describe("a command on another's Agent", () => {
	it.each([
		["agent", "stop", "aaaa"],
		["agent", "restart", "aaaa"],
		["agent", "restart", "aaaa", "--profile", "claude"],
		["agent", "manage", "aaaa"],
		["workspace", "close", "w1"],
		["task", "bind", "%1", "aaaa"],
		["agent", "interrupt", "aaaa"],
		["agent", "goal", "aaaa", "--text", "finish"],
		["agent", "answer", "aaaa", "req-1", "--option", "1"],
		["agent", "loop", "aaaa", "--every", "5m", "--text", "look"],
	])("%s %s asks the person, and does nothing on a no", async (...line) => {
		const { service, ports, conversation } = setup();
		const { id } = ports.service.tasks.newTask({ title: "Fix" });
		ports.overRefused = new Error("マスターは許しませんでした");
		await expect(viaSocket(service, line, coordinator)).rejects.toThrow(
			"マスターは許しませんでした",
		);
		expect(ports.overAsked).toMatchObject([
			{ by: { kind: "agent", agentId: "bbbb2222-0000" } },
		]);
		expect(ports.overAsked[0]!.agents).toContain(TARGET);
		expect(ports.calls.filter((one) => !one.startsWith("close "))).toEqual([]);
		expect(
			ports.orchestrator.board.taskWires().find((one) => one.id === id)?.agents,
		).toEqual([]);
		expect(conversation.interrupted).toBe(0);
		expect(conversation.answered).toEqual([]);
	});

	/** What `then` does comes about while the person is asked. */
	const whileAsked = (
		ports: ReturnType<typeof setup>["ports"],
		then: () => void,
	) => {
		const asked = ports.panes.permitOverAgents;
		Object.assign(ports.panes, {
			permitOverAgents: async (...of: Parameters<typeof asked>) => {
				await asked(...of);
				then();
			},
		});
	};

	it("answers no question that was answered or taken back while the person was asked", async () => {
		const { service, ports, conversation } = setup();
		whileAsked(ports, () => {
			conversation.pending = [];
		});
		await expect(
			viaSocket(
				service,
				["agent", "answer", "aaaa", "req-1", "--option", "1"],
				coordinator,
			),
		).rejects.toThrow("に開いている依頼 req-1 はありません");
		expect(conversation.answered).toEqual([]);
	});

	it("closes no Workspace where another Agent started while the person was asked", async () => {
		const { service, ports } = setup();
		whileAsked(ports, () => {
			ports.spaces = ports.spaces.map((space) =>
				space.id === "w1"
					? {
							...space,
							agents: [
								...space.agents,
								{ ...space.agents[0]!, id: anAgentId("cccc"), name: "New" },
							],
						}
					: space,
			);
		});
		await expect(
			viaSocket(
				service,
				["workspace", "close", "w1", "--agents", "stop"],
				coordinator,
			),
		).rejects.toThrow("エージェント「New」(cccc) が始まりました");
		expect(ports.calls).toEqual([]);
	});

	it("does nothing on a yes that came after the Agent was closed", async () => {
		const { service, ports } = setup();
		const { id } = ports.service.tasks.newTask({ title: "Fix" });
		const asked = ports.panes.permitOverAgents;
		Object.assign(ports.panes, {
			permitOverAgents: async (...of: Parameters<typeof asked>) => {
				await asked(...of);
				ports.spaces = ports.spaces.map((space) => ({
					...space,
					agents: space.agents.filter((one) => one.id !== TARGET),
				}));
			},
		});
		await expect(
			viaSocket(
				service,
				["task", "bind", `%${String(id)}`, "aaaa"],
				coordinator,
			),
		).rejects.toThrow("確認を待つあいだに閉じられました");
		expect(ports.store.task(id)?.agents).toEqual([]);
	});

	it("says what managing one lets the leader do", async () => {
		const { service, ports } = setup();
		await viaSocket(service, ["agent", "manage", "aaaa"], coordinator);
		expect(ports.overAsked[0]!.what).toMatch(
			/管理下に置く \(リーダーが、あなたに聞かずに指示し、止め、閉じられるようになる\)/u,
		);
		expect(ports.calls).toEqual([`managed ${TARGET} true`]);
	});

	it("asks nothing for words sent under the asker's own name, which end no turn of one the leader does not lead", async () => {
		const { service, ports, conversation } = setup();
		await viaSocket(
			service,
			["agent", "send", "aaaa", "--text", "look at this"],
			coordinator,
		);
		expect(ports.overAsked).toEqual([]);
		expect(conversation.interrupted).toBe(0);
	});
});
