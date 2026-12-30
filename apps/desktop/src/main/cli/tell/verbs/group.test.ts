import { NOT_A_MEMBER } from "../../../../model/group.js";
import { sessionId } from "../../../../model/ids.js";
import { agentAs } from "../../../../model/agents.testKit.js";

import { aWorkspaceId, anAgentId } from "../../../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { parseTellArguments } from "../command.js";
import { GroupService } from "../../../group/groupService.js";
import { groupsInMemory } from "../../../group/groupStore.js";
import { EMPTY_TRANSCRIPT, pendingId } from "../../../../model/conversation.js";
import type { WordsOutcome } from "../../../agent/conversation/heldRecord.js";
import { parsePaneOrigin } from "../../../../model/paneOrigin.js";
import { agent, workspace, coordinator, setup } from "../service.testKit.js";

describe("the group chat from the command line (docs/group-chat.md)", () => {
	const A = anAgentId("aaaa1111-0000-4000-8000-000000000000");

	const B = anAgentId("dddd4444-0000-4000-8000-000000000000");

	const asA = parsePaneOrigin(
		`local\tf0000000-0000-4000-8000-000000000001\t${A}`,
	);

	function grouped() {
		const { service, ports, conversation } = setup();
		ports.spaces[0] = workspace({
			agents: [
				agent({ status: "idle" }),
				agent({ id: B, name: "Codex 1", kind: "codex", status: "idle" }),
			],
		});
		const delivered: ((result: WordsOutcome) => void)[] = [];
		const groups = new GroupService(
			{
				agents: () =>
					[A, B].map((id) =>
						agentAs({
							id,
							name: id,
							workspaceId: aWorkspaceId("f0000000-0000-4000-8000-000000000001"),
							status: "idle",
							kind: id === A ? "claude" : "codex",
							modelContext: { session: sessionId("s"), compactions: 0 },
						}),
					),
				orchestrators: () => false,
				network: { away: false, backAt: undefined },
				workspaceName: () => "app",
				transcript: () => Promise.resolve(EMPTY_TRANSCRIPT),
				queue: (_agentId, _text, done) => {
					delivered.push(done);
					return pendingId(`i${String(delivered.length)}`);
				},
				withdraw: () => {},
				failed: () => {},
				changed: () => {},
				budget: () => 2,
			},
			groupsInMemory(),
		);
		ports.group = {
			ask: (callerId, handles) => groups.ask(callerId, handles),
			sendRefusal: (callerId, targetId) =>
				groups.sendRefusal(callerId, targetId),
			wire: (workspaceId) => groups.wire(workspaceId),
		};
		groups.join(aWorkspaceId("f0000000-0000-4000-8000-000000000001"), A);
		groups.join(aWorkspaceId("f0000000-0000-4000-8000-000000000001"), B);
		const [ha, hb] = groups
			.state(aWorkspaceId("f0000000-0000-4000-8000-000000000001"))
			.members.map((one) => one.handle);
		return {
			service,
			ports,
			conversation,
			groups,
			delivered,
			ha: ha!,
			hb: hb!,
		};
	}

	it("parses group ask and group show", () => {
		expect(
			parseTellArguments(["group", "ask", "codex-b", "claude-a"]),
		).toMatchObject({
			kind: "tell",
			command: { verb: "group-ask", handles: ["codex-b", "claude-a"] },
		});
		expect(parseTellArguments(["group", "show"])).toMatchObject({
			kind: "tell",
			command: { verb: "group-show" },
		});
		expect(parseTellArguments(["group", "ask"])).toMatchObject({
			kind: "invalid",
			message: expect.stringMatching(/<handle> を付けてください/),
		});
	});

	it("answers group ask from the caller's identity, only during its own group turn", async () => {
		const { service, groups, delivered, ha, hb } = grouped();
		await expect(
			service.run({ verb: "group-ask", handles: [hb] }, asA),
		).rejects.toThrow(/グループの番の中でだけ/);
		await expect(
			service.run({ verb: "group-ask", handles: [hb] }, coordinator),
		).rejects.toThrow(NOT_A_MEMBER);
		groups.send(
			aWorkspaceId("f0000000-0000-4000-8000-000000000001"),
			`@${ha} 設計を見て`,
		);
		delivered[0]!({ kind: "written", written: 1 });
		const answer = await service.run({ verb: "group-ask", handles: [hb] }, asA);
		expect(answer.message).toContain(
			`予約: ${hb} はあなたの番のあとに発言します`,
		);
		const shown = await service.run({ verb: "group-show" }, asA);
		expect(shown.message).toContain(`answering: ${ha} (`);
		// Its ask waits on its turn's end; the round's budget is spent now.
		expect(shown.message).toContain("この回の残り予算: 1");
		expect(shown.message).toContain("設計を見て");
	});

	it("refuses agent send between two members, naming group ask; any other agent send is as before", async () => {
		const { service, conversation } = grouped();
		await expect(
			service.run({ verb: "agent-send", agent: "Codex 1", text: "hi" }, asA),
		).rejects.toThrow(/group ask/);
		await service.run(
			{ verb: "agent-send", agent: "Claude 1", text: "from outside" },
			coordinator,
		);
		expect(conversation.submitted).toEqual(["from outside"]);
	});
});
