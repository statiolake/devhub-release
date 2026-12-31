/** DevHub's own words, held in the same list as the person's: what is so of them alone. */

import { HandClock } from "../../../model/clock.testKit.js";
import { aPendingMessage } from "../../../model/conversation.testKit.js";
import { SLEEP_OFF } from "./sleepPlan.js";
import { conversationWith } from "./ports.testKit.js";
import { afterEach, describe, expect, it } from "vitest";
import {
	newPendingId,
	type DevhubWords,
	type PendingId,
	type PendingMessage,
	type WaitingState,
	pendingId,
} from "../../../model/conversation.js";
import { conversationStatus } from "../../../model/conversationReadings.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { FakeClaudeHost } from "./claudeHost.testKit.js";
import type { AgentConversation } from "./conversation.js";
import { wordsWaiting, heldFile, settle } from "./conversation.testKit.js";
import { MAYBE_SENT, writesLeft } from "./heldMessages.js";
import { RESAY_MS } from "./heldQueue.js";
import { HostLinkFailure } from "./hostFailure.js";

const open: AgentConversation[] = [];
afterEach(async () => {
	for (const each of open.splice(0)) await each.stop();
});

const REFUSED = new HostLinkFailure(
	"host_gone",
	"ホストは終わっています",
	undefined,
);
const UNANSWERED = new HostLinkFailure(
	"write_unanswered",
	"返事がありません",
	undefined,
);

async function agent(kept: readonly PendingMessage[] = []) {
	const host = new FakeClaudeHost();
	const file = heldFile(kept);
	const clock = new HandClock(1_800_000_000_000);
	const conversation = conversationWith({
		host,
		adapter: new ClaudeAdapter("boot"),
		clock,
		settings: () => ({ sleep: SLEEP_OFF }),
		held: file,
	});
	open.push(conversation);
	conversation.start();
	await settle();
	return {
		host,
		file,
		clock,
		conversation,
		transcript: () => conversation.reading().transcript,
		texts: () => wordsWaiting(conversation.reading().transcript),
		person: async (text: string) => {
			const id = newPendingId();
			await conversation.send({ id, text, images: [] });
			await settle();
			return id;
		},
		devhub: async (
			text: string,
			whose: Partial<DevhubWords> = {},
			state: WaitingState = { kind: "waiting" },
			id: PendingId = newPendingId(),
		) => {
			await conversation.given(
				aPendingMessage({
					id,
					text,
					state,
					devhub: { origin: "orchestrator", ...whose },
				}),
			);
			await settle();
			return id;
		},
	};
}

describe("DevHub's words", () => {
	it("go at once to an idle Agent, labelled as whose they are, and their owner is told once", async () => {
		const { host, file, devhub, transcript, conversation } = await agent();
		const id = await devhub("please review");
		expect(host.messages).toEqual(["please review"]);
		expect(file.told).toEqual([id]);
		expect(file.records).toEqual([]);
		expect(transcript().entries).toContainEqual(
			expect.objectContaining({
				kind: "user",
				text: "please review",
				origin: "orchestrator",
			}),
		);
		// Asked for again under its id, it is the same message.
		await devhub("please review", {}, undefined, id);
		host.endTurn();
		await settle();
		expect(host.messages).toEqual(["please review"]);
		await expect(conversation.withdraw(id)).resolves.toBe(false);
	});

	it("wait behind every message of the person's, also one sent after them, one in each turn", async () => {
		const { host, person, devhub, texts } = await agent();
		await person("first");
		await devhub("DevHub's first");
		await devhub("DevHub's second");
		await person("the person's next");
		expect(texts()).toEqual([
			"the person's next",
			"DevHub's first",
			"DevHub's second",
		]);
		for (let turn = 0; turn < 3; turn += 1) {
			host.endTurn();
			await settle();
			expect(host.messages).toHaveLength(turn + 2);
		}
		expect(host.messages).toEqual([
			"first",
			"the person's next",
			"DevHub's first",
			"DevHub's second",
		]);
	});

	it("say nothing of the Agent while they wait for a prompt: a failed turn still reads as one", async () => {
		const { host, transcript, person, devhub } = await agent();
		await person("first");
		host.failTurn();
		await settle();
		await devhub("not yet");
		expect(host.messages).toEqual(["first"]);
		expect(conversationStatus(transcript())).toBe("error");
		await person("again");
		expect(host.messages).toEqual(["first", "again"]);
		host.endTurn();
		await settle();
		expect(host.messages).toEqual(["first", "again", "not yet"]);
	});

	it("under review wait in nobody's way, and go once the person agreed, as they left the words", async () => {
		const { host, conversation, transcript, person, devhub } = await agent();
		const id = await devhub("draft", {}, { kind: "review" });
		expect(host.messages).toEqual([]);
		expect(conversationStatus(transcript())).toBe("idle");
		await expect(conversation.sendPendingNow(id)).rejects.toThrow(
			/まだ確認されていません/u,
		);
		await devhub("behind it");
		expect(host.messages).toEqual(["behind it"]);
		host.endTurn();
		await settle();
		await person("the person's");
		host.endTurn();
		await settle();
		await expect(conversation.agree(id, "as agreed")).resolves.toBe(true);
		await settle();
		expect(host.messages).toEqual(["behind it", "the person's", "as agreed"]);
		await expect(conversation.agree(id, "again")).resolves.toBe(false);
	});

	it("can be taken back by whoever had them said and by the person, and changed by neither", async () => {
		const { host, file, conversation, texts, person, devhub } = await agent();
		const first = await person("first");
		const one = await devhub("one");
		const two = await devhub("two");
		await expect(
			conversation.startEditingPending(one, { kind: "window" }),
		).rejects.toThrow(/DevHub が送るもの/u);
		await expect(conversation.editPending(one, "other")).rejects.toThrow(
			/DevHub が送るもの/u,
		);
		await expect(conversation.withdraw(one)).resolves.toBe(true);
		await conversation.removePending(two);
		expect(texts()).toEqual([]);
		host.endTurn();
		await settle();
		expect(host.messages).toEqual(["first"]);
		expect(file.told).toEqual([first]);
	});

	it("cannot be taken back once their write began", async () => {
		const { host, conversation, devhub } = await agent();
		host.slow = true;
		const id = await devhub("on its way");
		await expect(conversation.withdraw(id)).resolves.toBe(false);
		host.answer();
		await settle();
		expect(host.messages).toEqual(["on its way"]);
	});
});

describe("a write of DevHub's words", () => {
	it("that was refused is tried again by itself after a while, and the person's go first meanwhile", async () => {
		const { host, clock, transcript, conversation, person, devhub } =
			await agent();
		host.slow = true;
		await devhub("from DevHub");
		const since = clock.now();
		host.fail(REFUSED);
		await settle();
		clock.advance(1_000);
		// At its prompt, and not told.
		expect(conversation.facts().silentSince).toBe(since);
		expect(transcript().pending).toEqual([
			expect.objectContaining({
				state: {
					kind: "again",
					failure: "エージェントの CLI はもう動いていません。",
				},
			}),
		]);
		expect(conversationStatus(transcript())).toBe("idle");
		host.slow = false;
		await person("from the person");
		expect(host.messages).toEqual(["from the person"]);
		expect(conversation.facts().silentSince).toBeUndefined();
		clock.advance(RESAY_MS);
		await settle();
		expect(host.messages).toEqual(["from the person"]);
		host.endTurn();
		await settle();
		expect(host.messages).toEqual(["from the person", "from DevHub"]);
		expect(transcript().pending).toEqual([]);
	});

	it("that was not answered is held for the person to decide, and holds DevHub's behind it, not the person's", async () => {
		const { host, clock, transcript, texts, conversation, person, devhub } =
			await agent();
		host.slow = true;
		const id = await devhub("perhaps");
		host.fail(UNANSWERED);
		await settle();
		host.slow = false;
		expect(conversationStatus(transcript())).toBe("waiting");
		// It waits for the person to decide about it.
		expect(conversation.facts().silentSince).toBe(clock.now());
		await devhub("next");
		clock.advance(10 * RESAY_MS);
		await settle();
		expect(host.messages).toEqual([]);
		await person("from the person");
		expect(host.messages).toEqual(["from the person"]);
		host.endTurn();
		await settle();
		expect(texts()).toEqual(["perhaps", "next"]);
		await conversation.removePending(id);
		await settle();
		expect(host.messages).toEqual(["from the person", "next"]);
	});
});

describe("DevHub's words and the Agent's program", () => {
	it("that ended in a turn: what waited waits for the next word to it, which DevHub's is too", async () => {
		const { host, transcript, person, devhub } = await agent();
		await person("first");
		await devhub("waited");
		host.end();
		await settle();
		expect(host.restarts).toHaveLength(0);
		expect(transcript().pending.map((each) => each.text)).toEqual(["waited"]);
		expect(transcript().unasked).toBe(true);
		await devhub("said now");
		expect(host.restarts).toHaveLength(1);
		expect(host.messages).toEqual(["first", "waited"]);
	});

	it("that ended in a turn is woken for words whose owner keeps them", async () => {
		const { host, person, devhub } = await agent();
		await person("first");
		await devhub("a task's", { owned: true });
		host.end();
		await settle();
		expect(host.restarts).toHaveLength(1);
		expect(host.messages).toEqual(["first", "a task's"]);
	});
});

describe("DevHub's words kept", () => {
	it("are held again as whose they are, one whose write was not seen to end as maybe sent", async () => {
		const { host, transcript } = await agent(
			writesLeft([
				aPendingMessage({
					id: pendingId("held:a"),
					text: "perhaps",
					state: { kind: "going", writing: true, from: { kind: "waiting" } },
					devhub: { origin: "orchestrator" },
				}),
				aPendingMessage({
					id: pendingId("held:b"),
					text: "waits",
					state: { kind: "waiting" },
					devhub: { origin: "extension" },
				}),
			]),
		);
		expect(host.messages).toEqual([]);
		expect(
			transcript().pending.map(({ text, state, devhub }) => [
				text,
				state,
				devhub,
			]),
		).toEqual([
			[
				"perhaps",
				{ kind: "stands", failure: MAYBE_SENT },
				{ origin: "orchestrator" },
			],
			["waits", { kind: "waiting" }, { origin: "extension" }],
		]);
	});
});
