/**
 * `devhub --tell agent wait`: one Agent, any of them, all of them.
 */

import { loopTurn } from "../../../../model/waiting.testKit.js";
import type { AgentId } from "../../../../model/ids.js";
import { anAgentId } from "../../../../model/ids.testKit.js";
import { AgentMoves } from "../../../agent/agentMoves.js";
import type { TellAnswer } from "../ports.js";
import { describe, expect, it } from "vitest";
import { parsePaneOrigin } from "../../../../model/paneOrigin.js";
import {
	question,
	FakeConversation,
	coordinator,
	setup,
	viaSocket,
	said,
	told,
	withAgent,
	outside,
} from "../service.testKit.js";

/** `devhub --tell agent wait --any`, given up after a second. */
const waitsForAny = (
	service: Parameters<typeof viaSocket>[0],
	coordinator: Parameters<typeof viaSocket>[2],
) =>
	viaSocket(service, ["agent", "wait", "--any", "--timeout", "1"], coordinator);

describe("agent wait", () => {
	it("waits until the agent is waiting, or gives up at the timeout", async () => {
		const { service, ports, conversation } = setup();
		// It has open requests: waiting already.
		const now = await service.run(
			{
				verb: "agent-wait",
				agent: "aaaa",
				until: "waiting",
				timeoutSeconds: 5,
			},
			undefined,
		);
		expect(now.data).toMatchObject({ reached: true, requests: 2 });

		conversation.pending = [];
		const late = await service.run(
			{ verb: "agent-wait", agent: "aaaa", until: "idle", timeoutSeconds: 2 },
			undefined,
		);
		expect(late.data).toMatchObject({ reached: false, status: "working" });
		expect(late.message).toContain("2 秒たっても変わらず");

		let polls = 0;
		const original = ports.workspaces.bind(ports);
		ports.workspaces = () => {
			polls += 1;
			if (polls >= 3) withAgent(ports, "aaaa1111-0000", { status: "idle" });
			return original();
		};
		const done = await service.run(
			{ verb: "agent-wait", agent: "aaaa", until: "any", timeoutSeconds: 60 },
			undefined,
		);
		expect(done.data).toMatchObject({ reached: true, status: "idle" });
	});

	it.each([
		["agent", "wait", "aaaa", "--until", "idle"],
		["agent", "wait", "--any"],
		["agent", "wait", "--all", "--until", "idle"],
	])(
		"answers as the agent moves, no time having passed: %s %s %s",
		async (...line) => {
			const { ports, service, conversation, now } = setup();
			const moves = new AgentMoves();
			ports.moves = moves;
			conversation.pending = [];
			withAgent(ports, "aaaa1111-0000", { status: "working" });
			await viaSocket(service, ["agent", "read", "aaaa"], coordinator);
			let answer: TellAnswer | undefined;
			const waiting = viaSocket(service, line, coordinator).then((told) => {
				answer = told;
			});
			await loopTurn();
			moves.moved(anAgentId("another"));
			await loopTurn();
			expect(answer).toBeUndefined();

			withAgent(ports, "aaaa1111-0000", { status: "idle" });
			conversation.state = "none";
			conversation.log = [...conversation.log, said("e9")];
			moves.moved(anAgentId("aaaa1111-0000"));
			await waiting;
			expect(answer?.data).toMatchObject({ reached: true });
			expect(now()).toBe(0);
		},
	);

	it("says when an idle agent's loop comes again", async () => {
		const { service, conversation } = setup();
		await conversation.loop(
			{
				action: "set",
				instruction: "look",
				every: 600_000,
				times: undefined,
			},
			{ kind: "self" },
		);
		const done = await service.run(
			{
				verb: "agent-wait",
				agent: "aaaa",
				until: "waiting",
				timeoutSeconds: 1,
			},
			undefined,
		);
		expect(done.message).toContain("繰り返しがあり");
		expect(done.data).toMatchObject({ loopAt: conversation.standing?.next });
	});
});

describe("agent wait --any", () => {
	it("answers at once with a request the caller has not seen, and not again once it has", async () => {
		const { service } = setup();
		// Claude 1's turn runs, holding a question and a permission prompt.
		const first = await viaSocket(
			service,
			["agent", "wait", "--any"],
			coordinator,
		);
		expect(first.data).toMatchObject({
			reached: true,
			agents: ["aaaa1111-0000"],
			ready: [
				{
					agentId: "aaaa1111-0000",
					reasons: ["request"],
					requests: [
						{ id: "req-1", kind: "question", answerable: true },
						{ id: "req-2", kind: "tool", answerable: false },
					],
				},
			],
		});
		expect(first.message).toContain("質問 req-1");
		expect(first.message).toContain(
			"許可の確認 req-2 (DevHub で答えるものです。マスターに伝えてください)",
		);
		// Seen: a wait does not keep coming back for a prompt the person is to answer.
		await viaSocket(service, ["agent", "requests", "aaaa"], coordinator);
		const later = await viaSocket(
			service,
			["agent", "wait", "--any", "--timeout", "2"],
			coordinator,
		);
		expect(later.data).toMatchObject({ reached: false, ready: [] });
		expect(later.message).toContain("2 秒待ちましたが");
	});

	it("reports output only once the turn is over, and only what the caller has not read", async () => {
		const { service, conversation } = setup();
		conversation.pending = [];
		// Streaming in a turn that runs is not news yet.
		expect((await waitsForAny(service, coordinator)).data).toMatchObject({
			reached: false,
		});
		conversation.state = "none";
		const done = await viaSocket(
			service,
			["agent", "wait", "--any"],
			coordinator,
		);
		expect(done.data).toMatchObject({
			ready: [{ reasons: ["output"], unread: 2, since: null, cursor: "e3" }],
		});
		expect(done.message).toContain(
			"読むには: devhub --tell agent read aaaa1111-0000 --last 20",
		);
		// Read: nothing is owed any more.
		await viaSocket(service, ["agent", "read", "aaaa"], coordinator);
		expect((await waitsForAny(service, coordinator)).data).toMatchObject({
			reached: false,
		});
		// What the orchestrator itself sent is not news.
		conversation.log = [...conversation.log, told("e4")];
		expect((await waitsForAny(service, coordinator)).data).toMatchObject({
			reached: false,
		});
	});

	it("misses nothing that happens between two calls", async () => {
		const { service, conversation } = setup();
		conversation.pending = [];
		conversation.state = "none";
		await viaSocket(service, ["agent", "read", "aaaa"], coordinator);
		// Between the read and the next wait — while the orchestrator was busy
		// with something else — the agent ran a whole turn and went idle
		// again. No wait saw it working; the next one still reports it.
		conversation.log = [...conversation.log, told("e4")];
		conversation.state = "running";
		conversation.log = [...conversation.log, said("e5")];
		conversation.state = "none";
		conversation.log = [...conversation.log, said("e6")];
		const next = await waitsForAny(service, coordinator);
		expect(next.data).toMatchObject({
			reached: true,
			ready: [{ reasons: ["output"], unread: 2, since: "e3", cursor: "e6" }],
		});
		// It stays news until it is read, however many waits come first...
		expect((await waitsForAny(service, coordinator)).data).toMatchObject({
			reached: true,
		});
		// ...and another caller has its own reading.
		expect(
			(
				await viaSocket(
					service,
					["agent", "wait", "--any", "aaaa", "--timeout", "1"],
					parsePaneOrigin("local\tw1\tnone"),
				)
			).data,
		).toMatchObject({ ready: [{ since: null, unread: 4 }] });
		// Read from the cursor the wait gave: everything since, then quiet.
		const read = await viaSocket(
			service,
			["agent", "read", "aaaa", "--since", "e3"],
			coordinator,
		);
		expect(read.data).toMatchObject({ cursor: "e6" });
		expect(
			(read.data as { entries: { id: string }[] }).entries.map(
				(entry) => entry.id,
			),
		).toEqual(["e4", "e5", "e6"]);
		expect((await waitsForAny(service, coordinator)).data).toMatchObject({
			reached: false,
		});
	});

	it("owes only what follows the cursor a caller read from while the past was still being read back", async () => {
		const { service, conversation } = setup();
		conversation.pending = [];
		conversation.state = "none";
		const past = conversation.log;
		conversation.log = [];
		const early = await viaSocket(
			service,
			["agent", "read", "aaaa", "--since", "e3"],
			coordinator,
		);
		expect(early.data).toMatchObject({ cursor: "e3", entries: [] });
		// One with no cursor moves nothing: the caller has read as far as it had.
		await viaSocket(service, ["agent", "read", "aaaa"], coordinator);
		conversation.log = past;
		expect((await waitsForAny(service, coordinator)).data).toMatchObject({
			reached: false,
		});
		conversation.log = [...past, said("e4")];
		expect((await waitsForAny(service, coordinator)).data).toMatchObject({
			ready: [{ reasons: ["output"], unread: 1, since: "e3", cursor: "e4" }],
		});
	});

	it("waits until an agent has news, looking again as it moves, within the timeout", async () => {
		const { service, conversation, now } = setup();
		conversation.pending = [];
		await viaSocket(service, ["agent", "read", "aaaa"], coordinator);
		let polls = 0;
		const entries = conversation.entries.bind(conversation);
		conversation.entries = () => {
			polls += 1;
			if (polls === 3) {
				conversation.state = "none";
				conversation.log = [...conversation.log, said("e9")];
			}
			return entries();
		};
		const answer = await viaSocket(
			service,
			["agent", "wait", "--any", "--timeout", "60"],
			coordinator,
		);
		expect(answer.data).toMatchObject({
			reached: true,
			ready: [{ cursor: "e9" }],
		});
		expect(now()).toBe(1000);
	});

	it("tells a failure the caller has not seen", async () => {
		const { service, ports, conversation } = setup();
		conversation.pending = [];
		await viaSocket(service, ["agent", "read", "aaaa"], coordinator);
		withAgent(ports, "aaaa1111-0000", {
			status: "error",
			failure: { code: "conversation_failed" },
		});
		const answer = await viaSocket(
			service,
			["agent", "wait", "--any", "--until", "idle", "--timeout", "1"],
			coordinator,
		);
		expect(answer.data).toMatchObject({
			ready: [
				{
					reasons: ["failure"],
					failure: expect.stringMatching(/^conversation_failed: /u) as unknown,
				},
			],
		});
	});

	it("tells the failure of one whose conversation cannot be read, until a read said it", async () => {
		const { service, ports } = setup();
		withAgent(ports, "aaaa1111-0000", {
			status: "error",
			failure: { code: "conversation_failed" },
		});
		ports.conversation = () => Promise.reject(new Error("no host"));
		expect((await waitsForAny(service, coordinator)).data).toMatchObject({
			ready: [{ reasons: ["failure"], turn: null, cursor: null }],
		});
		await expect(
			viaSocket(service, ["agent", "read", "aaaa"], coordinator),
		).rejects.toThrow("no host");
		expect((await waitsForAny(service, coordinator)).data).toMatchObject({
			reached: false,
		});
	});

	it("is about the others: never the caller, nor a terminal agent", async () => {
		const { service, ports } = setup();
		const callerConversation = new FakeConversation();
		callerConversation.pending = [question];
		ports.conversations.set("bbbb2222-0000", callerConversation);
		const answer = await viaSocket(
			service,
			["agent", "wait", "--any"],
			coordinator,
		);
		expect(answer.data).toMatchObject({ agents: ["aaaa1111-0000"] });
		await expect(
			viaSocket(
				service,
				["agent", "wait", "--any", "Coordinator"],
				coordinator,
			),
		).rejects.toThrow(/自分自身を待てません/);
		await expect(
			viaSocket(service, ["agent", "wait", "--any", "Shell"], coordinator),
		).rejects.toThrow(/^Shell は待てません: .*待っていません。$/u);
		await expect(
			viaSocket(
				service,
				["agent", "wait", "--any", "--workspace", "scratch"],
				coordinator,
			),
		).rejects.toThrow(/scratch に待てるほかの GUI エージェントはいません/);
		await expect(
			viaSocket(
				service,
				["agent", "wait", "--any", "aaaa", "--workspace", "w1"],
				coordinator,
			),
		).rejects.toThrow(/どちらか一方にしてください/);
	});

	it("says when one of them is gone", async () => {
		const { service, ports, conversation } = setup();
		conversation.pending = [];
		ports.spaces = ports.spaces.map((space) => ({
			...space,
			agents: space.agents.filter((one) => one.id !== "aaaa1111-0000"),
		}));
		const answer = await service
			.run(
				{
					verb: "agent-wait-many",
					mode: "any",
					agents: [],
					until: "any",
					timeoutSeconds: 5,
				},
				coordinator,
			)
			.catch((error: unknown) => error as Error);
		// Gone before the wait began: there is nobody to wait on.
		expect(answer).toBeInstanceOf(Error);
		const fresh = setup();
		fresh.conversation.pending = [];
		// It goes while it is waited for.
		const { after } = fresh.ports.moves;
		fresh.ports.moves = {
			...fresh.ports.moves,
			after: (...waited) => {
				fresh.ports.spaces = fresh.ports.spaces.map((space) => ({
					...space,
					agents: space.agents.filter((one) => one.id !== "aaaa1111-0000"),
				}));
				return after(...waited);
			},
		};
		const gone = await viaSocket(
			fresh.service,
			["agent", "wait", "--any", "aaaa"],
			coordinator,
		);
		expect(gone.data).toMatchObject({
			reached: true,
			gone: [{ agentId: "aaaa1111-0000" }],
		});
		expect(gone.message).toBe("Claude 1 (aaaa1111-0000) はいなくなりました。");
	});
});

describe("agent wait --all", () => {
	it("returns once every one is in the state", async () => {
		const { service, ports } = setup();
		let polls = 0;
		const original = ports.workspaces.bind(ports);
		ports.workspaces = () => {
			polls += 1;
			if (polls >= 4)
				ports.spaces = ports.spaces.map((space) => ({
					...space,
					agents: space.agents.map((one) => ({ ...one, status: "idle" })),
				}));
			return original();
		};
		const answer = await viaSocket(
			service,
			["agent", "wait", "--all", "aaaa", "Coordinator", "--until", "idle"],
			undefined,
		);
		expect(answer.data).toMatchObject({
			reached: true,
			agents: [
				{ agentId: "aaaa1111-0000", status: "idle", reached: true },
				{ agentId: "bbbb2222-0000", status: "idle", reached: true },
			],
		});
	});

	it("is about every GUI agent when none is named, and says which are not there yet at the timeout", async () => {
		const { service } = setup();
		const answer = await viaSocket(
			service,
			["agent", "wait", "--all", "--until", "idle", "--timeout", "3"],
			coordinator,
		);
		expect(answer.data).toMatchObject({ reached: false });
		expect(answer.message).toContain(
			"3 秒待ちましたが、まだそろっていません (until idle):",
		);
		expect(answer.message).toContain("- Claude 1 (aaaa1111-0000): working");
		expect(answer.message).not.toContain("Shell");
	});
});

describe("callers DevHub did not start", () => {
	it("wait on every GUI agent with no ids, there being no self to leave out", async () => {
		const { service } = setup();
		const waited = await viaSocket(
			service,
			["agent", "wait", "--all", "--timeout", "1"],
			outside,
		);
		const agents = (
			waited.data as { agents: { agentId: AgentId }[] }
		).agents.map((one) => one.agentId);
		// The coordinator is an agent like any other to an outside caller.
		expect(agents).toContain("bbbb2222-0000");
		expect(agents).toContain("aaaa1111-0000");
	});
});
