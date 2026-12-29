/**
 * Sending the person's message: it is DevHub's, on disk and shown, before the
 * Agent's host has answered anything, and from there on it is somewhere the
 * person can see it, once: on its way, waiting, held with the reason it did
 * not go, or in the conversation.
 *
 * The host is a fake whose answer to a message's write the test gives; the
 * adapter is the real Claude adapter.
 */

import { loopTurn } from "../../../model/waiting.testKit.js";
import { settle } from "./conversation.testKit.js";
import { beingWritten } from "./heldMessages.js";
import { conversationWith } from "./ports.testKit.js";
import { afterEach, describe, expect, it } from "vitest";
import { applyEvent } from "../../../model/transcriptFold.js";
import { conversationStatus } from "../../../model/conversationReadings.js";
import {
	newPendingId,
	UNREAD_TRANSCRIPT,
	type ConversationEvent,
	type PendingId,
	type Transcript,
	isGoing,
	standsHeld,
	type PendingMessage,
} from "../../../model/conversation.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { FakeClaudeHost } from "./claudeHost.testKit.js";
import type { AgentConversation } from "./conversation.js";
import { SLEEP_MARK } from "./conversationHost.js";
import type { HeldKeeping } from "./heldMessages.js";
import { HostLinkFailure } from "./hostFailure.js";

/** Where the held messages are kept: as main's file, a moment after it is asked. */
class Kept implements HeldKeeping {
	readonly kept: readonly PendingMessage[] = [];
	now: readonly PendingMessage[] = [];
	/** Each list there was: what a DevHub ending at that moment leaves. */
	readonly each: (readonly PendingMessage[])[] = [];
	async keep(records: readonly PendingMessage[]): Promise<void> {
		await loopTurn();
		this.now = records;
		this.each.push(records);
	}
}

const open: AgentConversation[] = [];
afterEach(async () => {
	for (const each of open.splice(0)) await each.stop();
});

/**
 * An idle Agent whose host answers each message only when told to, and every
 * transcript a page is told: the events of one step go together, as the
 * engine batches them (`agentEngine/engine.ts`).
 */
async function idleAgent() {
	const host = new FakeClaudeHost();
	const kept = new Kept();
	const drawn: Transcript[] = [];
	let page = UNREAD_TRANSCRIPT;
	let batched = false;
	const conversation = conversationWith({
		host,
		adapter: new ClaudeAdapter("boot"),
		publish: (_, event: ConversationEvent) => {
			page = applyEvent(page, event);
			if (batched) return;
			batched = true;
			setImmediate(() => {
				batched = false;
				drawn.push(page);
			});
		},
		held: kept,
	});
	open.push(conversation);
	conversation.start();
	await settle();
	host.slow = true;
	const now = () => conversation.reading().transcript;
	const send = (text: string, id: PendingId = newPendingId()) =>
		conversation.send({ id, text, images: [] });
	return { host, kept, conversation, now, send, drawn };
}

const UNANSWERED = new HostLinkFailure(
	"write_unanswered",
	"返事がありません",
	undefined,
);
const REFUSED = new HostLinkFailure(
	"host_gone",
	"ホストは終わっています",
	undefined,
);

describe("a message sent", () => {
	it("is DevHub's, kept and shown on its way, before the host has taken it", async () => {
		const { host, kept, now, send } = await idleAgent();
		const { revision } = await send("やって");
		expect(revision).toEqual(expect.any(Number));
		expect(host.messages).toEqual([]);
		expect(now().pending).toEqual([
			expect.objectContaining({
				text: "やって",
				state: expect.objectContaining({ kind: "going" }) as unknown,
			}),
		]);
		expect(kept.now.map((each) => each.text)).toEqual(["やって"]);
		// The Agent is not waiting for the person: this is its next turn.
		expect(conversationStatus(now())).toBe("working");
		await settle();
		host.answer();
		await settle();
		expect(host.messages).toEqual(["やって"]);
		expect(now().pending).toEqual([]);
		expect(kept.now).toEqual([]);
	});

	it("is drawn exactly once at every step, from held to the CLI's echo", async () => {
		const { host, send, drawn } = await idleAgent();
		const before = drawn.length;
		await send("一度だけ");
		await settle();
		expect(drawn.length).toBeGreaterThan(before);
		host.answer();
		await settle();
		const times = drawn
			.slice(before)
			.map(
				(each) =>
					[
						...each.entries.flatMap((entry) =>
							entry.kind === "user" ? [entry.text] : [],
						),
						...each.sending.map((message) => message.text),
						...each.pending.map((message) => message.text),
					].filter((text) => text === "一度だけ").length,
			);
		expect(new Set(times)).toEqual(new Set([1]));
	});

	it("while another is being written is held at once behind it, and goes in its turn", async () => {
		const { host, now, send } = await idleAgent();
		await send("一つ目");
		await settle();
		// The first one's write is not answered yet: the second waits for none of it.
		await send("二つ目");
		expect(now().pending.map((each) => [each.text, isGoing(each)])).toEqual([
			["一つ目", true],
			["二つ目", false],
		]);
		host.answer();
		await settle();
		expect(host.messages).toEqual(["一つ目"]);
		host.endTurn();
		await settle();
		host.answer();
		await settle();
		expect(host.messages).toEqual(["一つ目", "二つ目"]);
	});

	it("that did not go stays held with the reason, and goes once when the person sends it again", async () => {
		const { host, conversation, now, send } = await idleAgent();
		const id = newPendingId();
		await send("届かない", id);
		await settle();
		host.fail(REFUSED);
		await settle();
		expect(now().pending).toEqual([
			expect.objectContaining({
				id,
				text: "届かない",
				state: {
					kind: "stands",
					failure: "エージェントの CLI はもう動いていません。",
				},
			}),
		]);
		expect(conversationStatus(now())).toBe("waiting");
		const again = conversation.sendPendingNow(id);
		// Pressed twice is sent once.
		const twice = conversation.sendPendingNow(id);
		await settle();
		expect(now().pending).toEqual([
			expect.objectContaining({
				id,
				state: expect.objectContaining({ kind: "going" }) as unknown,
			}),
		]);
		host.answer();
		await Promise.all([again, twice]);
		await settle();
		expect(host.messages).toEqual(["届かない"]);
		expect(now().pending).toEqual([]);
	});

	it("whose write was not answered says the Agent may have it, and is not sent again by itself", async () => {
		const { host, now, send } = await idleAgent();
		await send("届いたかも");
		await settle();
		host.fail(UNANSWERED);
		await settle();
		expect(now().pending).toEqual([
			expect.objectContaining({
				state: {
					kind: "stands",
					failure: expect.stringMatching(
						/書き込みに返事がなかったため.*もう受け取っているかもしれません/u,
					) as string,
				},
			}),
		]);
		await settle();
		expect(host.messages).toEqual([]);
	});

	it("whose write was not answered is never kept as one still to write, whatever else is kept meanwhile", async () => {
		const { host, kept, send } = await idleAgent();
		await send("届いたかも");
		await settle();
		kept.each.length = 0;
		const others = [send("次"), send("その次")];
		host.answerUnheard(UNANSWERED);
		await Promise.all(others);
		await settle();
		const states = kept.each.map(
			([first]) =>
				first !== undefined && (beingWritten(first) || standsHeld(first)),
		);
		expect(states.length).toBeGreaterThan(1);
		expect(new Set(states)).toEqual(new Set([true]));
	});

	it("sent at once while it is being written is that write: one not answered is not written again", async () => {
		const { host, conversation, now, send } = await idleAgent();
		const id = newPendingId();
		await send("届いたかも", id);
		await settle();
		const pressed = conversation.sendPendingNow(id);
		await settle();
		host.answerUnheard(UNANSWERED);
		await pressed;
		await settle();
		expect(host.messages).toEqual(["届いたかも"]);
		expect(now().pending).toEqual([
			expect.objectContaining({
				state: {
					kind: "stands",
					failure: expect.stringMatching(
						/もう受け取っているかもしれません/u,
					) as string,
				},
			}),
		]);
	});

	it("asked for again under its id is the same message", async () => {
		const { host, now, send } = await idleAgent();
		const id = newPendingId();
		await Promise.all([send("同じ", id), send("同じ", id)]);
		expect(now().pending).toHaveLength(1);
		await settle();
		host.answer();
		await settle();
		host.endTurn();
		await settle();
		await send("同じ", id);
		await settle();
		expect(now().pending).toEqual([]);
		expect(host.messages).toEqual(["同じ"]);
	});

	it("can be neither changed nor taken back while it is being written, and says why", async () => {
		const { host, conversation, send } = await idleAgent();
		const id = newPendingId();
		await send("書き込み中", id);
		await settle();
		for (const change of [
			conversation.startEditingPending(id, "window"),
			conversation.removePending(id),
		])
			await expect(change).rejects.toThrow(/送っているところ/u);
		host.answer();
		await settle();
		expect(host.messages).toEqual(["書き込み中"]);
	});

	it("to a sleeping Agent is on its way while its CLI is woken, and is written once it is up", async () => {
		const { host, now, send } = await idleAgent();
		host.print(SLEEP_MARK);
		await settle();
		host.starting = true;
		await send("起きて");
		await settle();
		expect(host.restarts).toHaveLength(1);
		expect(host.messages).toEqual([]);
		expect(now().pending).toEqual([
			expect.objectContaining({
				text: "起きて",
				state: expect.objectContaining({ kind: "going" }) as unknown,
			}),
		]);
		host.started();
		await settle();
		host.answer();
		await settle();
		expect(host.messages).toEqual(["起きて"]);
		expect(now().pending).toEqual([]);
	});

	it("waits while the link to the host is lost, and goes once it is followed again", async () => {
		const { host, conversation, now, send } = await idleAgent();
		// Something read: following goes on from there.
		host.endTurn();
		await settle();
		host.lose();
		await settle();
		await send("つながったら");
		await settle();
		expect(now().pending).toEqual([
			expect.objectContaining({
				text: "つながったら",
				state: { kind: "waiting" },
			}),
		]);
		conversation.reattach();
		await settle();
		host.answer();
		await settle();
		expect(host.messages).toEqual(["つながったら"]);
	});
});

describe("words sent for somebody who waits to hear of them", () => {
	it("settle once written, and are the sender's to say again when they did not go", async () => {
		const { host, conversation, now } = await idleAgent();
		const sent = conversation.submit("伝えて", []);
		await settle();
		host.answer();
		await sent;
		expect(host.messages).toEqual(["伝えて"]);
		host.endTurn();
		await settle();
		const failed = conversation.submit("もう一つ", []);
		const outcome = expect(failed).rejects.toThrow(
			"エージェントの CLI はもう動いていません。",
		);
		await settle();
		host.fail(REFUSED);
		await outcome;
		expect(now().pending).toEqual([]);
	});
});
