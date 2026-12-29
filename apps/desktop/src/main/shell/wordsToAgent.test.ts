/**
 * When words reach an Agent, by whose they are: the person's and DevHub's
 * (the leader's to a member, a template, an extension). Both are held by its
 * conversation, which writes them (`conversation.ts`, "The messages, held").
 * Each case puts both to the same Agent, so what they share and where they
 * differ is said in one place.
 *
 * The list main has (`agent/conversation/heldRecord.ts`), the round that reads it, the
 * conversation and the Claude adapter are the real ones; the host is a fake.
 */

import { HandClock } from "../../model/clock.testKit.js";
import { anAgentProfileId } from "../../model/ids.testKit.js";
import { settle } from "../agent/conversation/conversation.testKit.js";
import { aConfiguredAgentProfile } from "../../model/configTables/agentProfiles.testKit.js";
import { SLEEP_OFF } from "../agent/conversation/sleepPlan.js";
import { conversationWith } from "../agent/conversation/ports.testKit.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newPendingId } from "../../model/conversation.js";
import { agentId } from "../../model/ids.js";
import type { EngineClient } from "../agentEngine/client.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import { ClaudeAdapter } from "../agent/conversation/claude/adapter.js";
import { FakeClaudeHost } from "../agent/conversation/claudeHost.testKit.js";
import type { AgentConversation } from "../agent/conversation/conversation.js";
import { SLEEP_MARK } from "../agent/conversation/conversationHost.js";
import { handleOf, keepingOf } from "../agent/conversation/handle.testKit.js";
import { HostLinkFailure } from "../agent/conversation/hostFailure.js";
import { memoryRecords } from "../agent/conversation/limitResume.testKit.js";
import { HeldRecord } from "../agent/conversation/heldRecord.js";
import { RESAY_MS } from "../agent/conversation/heldQueue.js";
import { AgentRounds, type AgentRoundsParts } from "./agentRounds.js";
import { toDomainProfile } from "./domainProfile.js";
import { THIS_MACHINE } from "../../model/machineId.js";

const AGENT = agentId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");
/** Between two rounds. */
const ROUND_MS = 400;
/** Rounds enough for anything that is to go to have gone. */
const LONG = 2 * Math.ceil(RESAY_MS / ROUND_MS);

let now = 0;
const open: AgentConversation[] = [];
beforeEach(() => {
	now = 1_800_000_000_000;
	vi.spyOn(Date, "now").mockImplementation(() => now);
});
afterEach(async () => {
	for (const each of open.splice(0)) await each.stop();
	vi.restoreAllMocks();
});

/** An idle Claude Agent, and the two ways words are put to it. */
async function agent() {
	const host = new FakeClaudeHost();
	const clock = new HandClock(now);
	const record = new HeldRecord(memoryRecords(), AGENT);
	const conversation = conversationWith({
		host,
		adapter: new ClaudeAdapter("boot"),
		clock,
		settings: () => ({ sleep: SLEEP_OFF }),
		held: keepingOf(record),
	});
	const handle = handleOf(conversation, record);
	open.push(conversation);
	conversation.start();
	await settle();

	const model = scratchModel();
	addRunningAgent(
		model,
		model.scratchWorkspaceId,
		AGENT,
		toDomainProfile(
			aConfiguredAgentProfile({
				id: anAgentProfileId("claude"),
				display_name: "Claude",
				kind: "claude",
				command: "claude",
			}),
		),
	);
	const rounds = new AgentRounds(
		{
			engine: fakeOf<EngineClient>("EngineClient", {
				codexChanged: () => undefined,
			}),
			model: () => model,
			observeBilling: undefined,
			observed: () => undefined,
			ptysHeard: undefined,
			ptysListed: undefined,
		},
		{
			sessions: fakeOf<AgentRoundsParts["sessions"]>("AgentSessions", {
				isLaunching: () => false,
				list: async () => [],
			}),
			hosts: fakeOf<AgentRoundsParts["hosts"]>("AgentHosts", {
				signInOf: () => undefined,
				machineOfAgent: () => "local",
			}),
			moves: fakeOf<AgentRoundsParts["moves"]>("TerminalMoves", {
				inRound: () => undefined,
				takeOver: () => undefined,
			}),
			conversations: fakeOf<AgentRoundsParts["conversations"]>(
				"AgentConversations",
				{ leaving: () => false, on: () => handle },
			),
		},
	);
	return {
		host,
		conversation,
		/** What the Agent reads as, which the case is about. */
		status: () => conversation.facts().observation.status,
		/** The person sends `text` at the composer. */
		person: async (text: string) => {
			const id = newPendingId();
			await conversation.send({ id, text, images: [] });
			await settle();
			return id;
		},
		/** Something of DevHub's has `text` said to it. */
		devhub: async (text: string) => {
			handle.say({ text, origin: "event" });
			await settle();
		},
		rounds: async (count: number) => {
			for (let round = 0; round < count; round += 1) {
				now += ROUND_MS;
				clock.advance(ROUND_MS);
				await rounds.reconcile(THIS_MACHINE);
				await settle();
			}
		},
	};
}

describe("words to an Agent that is idle", () => {
	it("are written at once, whoever's they are", async () => {
		for (const whose of ["person", "devhub"] as const) {
			const { host, ...say } = await agent();
			await say[whose]("hello");
			expect(host.messages).toEqual(["hello"]);
		}
	});

	it("go to it beside what it left running in the background", async () => {
		const { host, status, person, devhub } = await agent();
		await person("start the server");
		host.startsInBackground();
		host.endTurn();
		await settle();
		expect(status()).toBe("background");
		await devhub("from DevHub");
		await settle();
		expect(host.messages).toEqual(["start the server", "from DevHub"]);
		host.endTurn();
		await settle();
		await person("from the person");
		expect(host.messages.at(-1)).toBe("from the person");
	});

	it("wake it when it is asleep", async () => {
		for (const whose of ["person", "devhub"] as const) {
			const { host, ...say } = await agent();
			host.print(SLEEP_MARK);
			await settle();
			await say[whose]("wake up");
			await settle();
			expect(host.restarts).toHaveLength(1);
			expect(host.messages).toEqual(["wake up"]);
		}
	});
});

describe("words to an Agent at work", () => {
	it("wait for its turn to end, and go one in each turn, the person's first", async () => {
		const { host, person, devhub, rounds } = await agent();
		await person("first");
		await devhub("DevHub's first");
		await devhub("DevHub's second");
		await person("the person's next");
		await rounds(LONG);
		expect(host.messages).toEqual(["first"]);

		host.endTurn();
		await settle();
		const order = ["first", "the person's next"];
		expect(host.messages).toEqual(order);
		for (const next of ["DevHub's first", "DevHub's second"]) {
			await rounds(LONG);
			expect(host.messages).toEqual(order);
			host.endTurn();
			await settle();
			await settle();
			order.push(next);
			expect(host.messages).toEqual(order);
		}
	});

	it("go at the turn's end, before a turn it would start by itself, and wait only for one that runs", async () => {
		const { host, person, devhub } = await agent();
		await person("first");
		await devhub("from DevHub");
		host.endTurn();
		await settle();
		expect(host.messages).toEqual(["first", "from DevHub"]);
		host.endTurn();
		await settle();

		host.says({ type: "text", text: "The build has ended." });
		await settle();
		await devhub("DevHub's next");
		await person("the person's next");
		expect(host.messages).toEqual(["first", "from DevHub"]);
		host.endTurn();
		await settle();
		host.endTurn();
		await settle();
		expect(host.messages.slice(2)).toEqual([
			"the person's next",
			"DevHub's next",
		]);
	});

	it("wait while it asks the person something", async () => {
		const { host, status, person, devhub, rounds } = await agent();
		await person("first");
		host.asks("perm-1");
		await settle();
		expect(status()).toBe("waiting");
		await devhub("from DevHub");
		await person("from the person");
		await rounds(LONG);
		expect(host.messages).toEqual(["first"]);

		host.asksNoMore("perm-1");
		host.endTurn();
		await settle();
		expect(host.messages).toEqual(["first", "from the person"]);
	});
});

describe("words to an Agent that waits for the person", () => {
	it("whose last turn failed: theirs go, and DevHub's wait until a turn has ended well", async () => {
		const { host, status, person, devhub, rounds } = await agent();
		await person("first");
		host.failTurn();
		await settle();
		expect(status()).toBe("error");
		await devhub("from DevHub");
		await rounds(LONG);
		expect(host.messages).toEqual(["first"]);

		await person("try again");
		expect(host.messages).toEqual(["first", "try again"]);
		host.endTurn();
		await settle();
		await settle();
		expect(host.messages).toEqual(["first", "try again", "from DevHub"]);
	});

	it("with a message of theirs that did not go: DevHub's wait behind it", async () => {
		const { host, conversation, person, devhub, rounds } = await agent();
		host.slow = true;
		const held = await person("did not go");
		host.fail(
			new HostLinkFailure("host_gone", "ホストは終わっています", undefined),
		);
		await settle();
		host.slow = false;
		await devhub("from DevHub");
		await rounds(LONG);
		expect(host.messages).toEqual([]);

		await conversation.removePending(held);
		await settle();
		await settle();
		expect(host.messages).toEqual(["from DevHub"]);
	});

	it("whose program ended in a turn: DevHub's wait for the person's next word, and go after it", async () => {
		const { host, person, devhub, rounds } = await agent();
		await person("first");
		await devhub("from DevHub");
		await rounds(1);
		host.end();
		await settle();
		await rounds(LONG);
		expect(host.restarts).toHaveLength(0);
		expect(host.messages).toEqual(["first"]);

		await person("go on");
		expect(host.restarts).toHaveLength(1);
		expect(host.messages).toEqual(["first", "go on"]);
		host.endTurn();
		await settle();
		await settle();
		expect(host.messages).toEqual(["first", "go on", "from DevHub"]);
	});
});

describe("words whose write failed", () => {
	it("are held with the reason when the person's, and tried again by itself when DevHub's", async () => {
		const failure = () =>
			new HostLinkFailure("host_gone", "ホストは終わっています", undefined);
		const one = await agent();
		one.host.slow = true;
		await one.person("from the person");
		one.host.fail(failure());
		await settle();
		one.host.slow = false;
		await one.rounds(LONG);
		expect(one.host.messages).toEqual([]);
		expect(one.conversation.reading().transcript.pending).toEqual([
			expect.objectContaining({
				text: "from the person",
				state: { kind: "stands", failure: expect.any(String) as string },
			}),
		]);

		const other = await agent();
		other.host.slow = true;
		await other.devhub("from DevHub");
		other.host.fail(failure());
		await settle();
		other.host.slow = false;
		expect(other.host.messages).toEqual([]);
		await other.rounds(LONG);
		expect(other.host.messages).toEqual(["from DevHub"]);
	});
});
