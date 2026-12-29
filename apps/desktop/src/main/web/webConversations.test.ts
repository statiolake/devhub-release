import { aWebSessionId } from "../../model/ids.testKit.js";
import { describe, expect, it, vi } from "vitest";
import type { ConversationEventBatch } from "../../ipc/conversation.js";
import { CALL_KEPT_MS, type WebAttachmentWire } from "../../ipc/webWire.js";
import type { TranscriptEntry } from "../../model/conversation.js";
import { END_ENTRIES } from "../../model/conversationEnd.js";
import type { AgentId } from "../../model/ids.js";
import type { EngineToPage, PageToEngine } from "../agentEngine/protocol.js";
import {
	type EnginePortEnd,
	type WebConversationClient,
	WebConversations,
} from "./webConversations.js";
import { entryId } from "../../model/conversation.js";
import { anAssistantEntry, delta } from "../../model/conversation.testKit.js";
import { EMPTY_TRANSCRIPT } from "../../model/conversation.js";

const A1 = "A1" as AgentId;
const event = (text: string) => delta("a0", 0, text);
/** `count` entries, each of the text `markdown`. */
const answers = (count: number, markdown = "ok") =>
	Array.from({ length: count }, (_, index) =>
		anAssistantEntry({
			id: entryId(`a${String(index)}`),
			blocks: [{ kind: "text", markdown }],
		}),
	);

/** The conversations over a stand-in for the engine: as `ConversationEngine` answers a page's port. */
function fixture(entries: readonly TranscriptEntry[] = answers(2)) {
	const engine = {
		revision: 5,
		followed: new Set<string>(),
		asked: [] as PageToEngine["type"][],
		say: (_message: EngineToPage): void => undefined,
	};
	let replaced = (): void => undefined;
	const gaveUp: string[] = [];
	const conversations = new WebConversations({
		open: () => Promise.resolve(),
		draft: () => Promise.resolve("half a thought"),
		stopEditing: (_agentId, by) => gaveUp.push(by),
		engine: {
			openPort: (): EnginePortEnd => ({
				postMessage: (message) => {
					engine.asked.push(message.type);
					const { agentId } = message;
					if (message.type === "detach") {
						engine.followed.delete(agentId);
						return;
					}
					const { rid, type } = message;
					const followed = engine.followed.has(agentId);
					if (type === "attach") engine.followed.add(agentId);
					const { revision } = engine;
					queueMicrotask(() =>
						engine.say(
							type === "attach"
								? {
										type: "attached",
										rid,
										transcript: { ...EMPTY_TRANSCRIPT, entries },
										revision,
									}
								: { type: "still-followed", rid, followed },
						),
					);
				},
				on: (_event, listener) => {
					engine.say = (data) => listener({ data });
				},
				start: () => undefined,
				close: () => undefined,
			}),
			onReplaced: (listener) => {
				replaced = listener;
			},
		},
	});
	return {
		conversations,
		gaveUp,
		engine,
		/** The conversation goes on by `texts`. */
		goesOn: (...texts: string[]) => {
			const batch = texts.map((text): ConversationEventBatch[number] => [
				A1,
				(engine.revision += 1),
				event(text),
			]);
			if (engine.followed.has(A1)) engine.say({ type: "events", batch });
		},
		/** The Agent is started again: its conversation is another, sent to nobody. */
		startedAgain: (revision: number) => {
			engine.followed.clear();
			engine.revision = revision;
		},
		replace: () => {
			engine.followed.clear();
			engine.revision = 0;
			replaced();
		},
		page: (session = "S1") => {
			const sent: { channel: string; payload: unknown }[] = [];
			const client: WebConversationClient = {
				session: aWebSessionId(session),
				attached: new Set(),
				send: (channel, json) =>
					sent.push({ channel, payload: JSON.parse(json) as unknown }),
			};
			return { client, sent, close: conversations.add(client) };
		},
	};
}

type Anew = Extract<WebAttachmentWire, { kind: "anew" }>;

/** Attached to the conversation, of which it had nothing. */
async function opened(
	conversations: WebConversations,
	client: WebConversationClient,
): Promise<Anew> {
	const answer = await conversations.attach(client, A1);
	if (answer.kind !== "anew") throw new Error("not a conversation anew");
	return answer;
}

describe("a page that comes back on another stream", () => {
	it("is given what came since, and then what comes, each once", async () => {
		const { conversations, engine, goesOn, page } = fixture();
		const first = page();
		const { run, revision } = await opened(conversations, first.client);
		expect(revision).toBe(5);
		goesOn("6", "7");
		first.close();
		goesOn("8");
		goesOn("9");
		const second = page();
		const rest = await conversations.attach(second.client, A1, {
			held: { run, revision: 7 },
		});
		expect(rest).toEqual({
			kind: "rest",
			events: [
				[A1, 8, event("8")],
				[A1, 9, event("9")],
			],
		});
		goesOn("10");
		expect(second.sent).toEqual([
			{ channel: "conversation.events", payload: [[A1, 10, event("10")]] },
		]);
		expect(engine.asked).toEqual(["attach", "still-followed"]);
	});

	it("goes on beside another page, which was given it in between", async () => {
		const { conversations, goesOn, page } = fixture();
		const phone = page();
		const { run } = await opened(conversations, phone.client);
		phone.close();
		goesOn("6");
		const tablet = page();
		expect(await opened(conversations, tablet.client)).toMatchObject({
			run,
			revision: 6,
		});
		goesOn("7");
		const back = page();
		expect(
			await conversations.attach(back.client, A1, {
				held: { run, revision: 5 },
			}),
		).toEqual({
			kind: "rest",
			events: [
				[A1, 6, event("6")],
				[A1, 7, event("7")],
			],
		});
	});

	it("is given it anew after more than is kept, which nobody follows from then on", async () => {
		const { conversations, engine, goesOn, page } = fixture();
		const first = page();
		const { run } = await opened(conversations, first.client);
		// What it was sent itself is not what it missed.
		for (let i = 0; i < 10; i += 1) goesOn("x".repeat(100 * 1024));
		first.close();
		const revision = engine.revision;
		goesOn("x".repeat(100 * 1024));
		expect(engine.followed.has(A1)).toBe(true);
		for (let i = 0; i < 10; i += 1) goesOn("x".repeat(100 * 1024));
		expect(engine.followed.has(A1)).toBe(false);
		const second = page();
		expect(
			await conversations.attach(second.client, A1, {
				held: { run, revision },
			}),
		).toMatchObject({ kind: "anew", revision: engine.revision });
		expect(engine.followed.has(A1)).toBe(true);
	});

	it("is given it anew when the Agent was started again, though its events are numbered alike", async () => {
		const { conversations, startedAgain, goesOn, page } = fixture();
		const first = page();
		const { run } = await opened(conversations, first.client);
		first.close();
		startedAgain(5);
		const other = await opened(conversations, page().client);
		expect(other.run).not.toBe(run);
		goesOn("6");
		expect(
			await conversations.attach(page().client, A1, {
				held: { run, revision: 5 },
			}),
		).toMatchObject({ kind: "anew", run: other.run, revision: 6 });
	});

	it("is told when the engine is another, and given it anew on the same stream", async () => {
		const { conversations, replace, page } = fixture();
		const { client, sent } = page();
		const { run } = await opened(conversations, client);
		replace();
		expect(sent).toEqual([
			{ channel: "conversation.restarted", payload: null },
		]);
		expect(
			await conversations.attach(client, A1, { held: { run, revision: 5 } }),
		).toMatchObject({ kind: "anew", revision: 0 });
	});
});

describe("a conversation no pane shows", () => {
	it("is let go of once the last page lets go of it", async () => {
		const { conversations, engine, page } = fixture();
		const phone = page();
		const tablet = page();
		await opened(conversations, phone.client);
		await opened(conversations, tablet.client);
		conversations.detach(phone.client, A1);
		expect(engine.followed.has(A1)).toBe(true);
		conversations.detach(tablet.client, A1);
		expect(engine.followed.has(A1)).toBe(false);
	});
});

describe("a long conversation", () => {
	/** The end and `count` entries before it, of which a part holds four: up to `END_ENTRIES` it is sent whole. */
	const large = (count: number) =>
		answers(END_ENTRIES + count, "x".repeat(60 * 1024));

	/** Every part, in the order of the conversation. */
	const partsOf = (
		conversations: WebConversations,
		{ earlier }: Pick<Anew, "earlier">,
	) =>
		Array.from({ length: earlier?.parts ?? 0 }, (_, part) =>
			conversations.earlier(earlier!.id, part),
		);

	it("is sent its end first, and what is before it in parts, as the page asks", async () => {
		const entries = large(END_ENTRIES + 4);
		const { conversations, goesOn, page } = fixture(entries);
		const answer = await opened(conversations, page().client);
		expect(answer.transcript.entries).toEqual(entries.slice(-END_ENTRIES));
		goesOn("6");
		const parts = partsOf(conversations, answer);
		expect(parts.map((part) => part?.length)).toEqual([
			...Array.from({ length: 13 }, () => 4),
			2,
		]);
		expect([...parts.flat(), ...answer.transcript.entries]).toEqual(entries);
	});

	it("sends an entry larger than a part by itself", async () => {
		const [first, second, ...rest] = large(END_ENTRIES + 2);
		const huge = anAssistantEntry({
			id: second!.id,
			blocks: [{ kind: "text", markdown: "x".repeat(1024 * 1024) }],
		});
		const { conversations, page } = fixture([first!, huge, ...rest]);
		const answer = await opened(conversations, page().client);
		const sizes = partsOf(conversations, answer).map((part) => part?.length);
		expect(sizes.slice(0, 3)).toEqual([1, 1, 4]);
	});

	it("is gone on with by a page whose stream was lost, and by one that lost an answer", async () => {
		const { conversations, goesOn, page } = fixture(large(END_ENTRIES + 4));
		const first = page();
		const answer = await opened(conversations, first.client);
		const { run, revision } = answer;
		const parts = partsOf(conversations, answer);
		expect(parts).toHaveLength(14);
		first.close();
		goesOn("6");
		expect(
			await conversations.attach(page().client, A1, {
				held: { run, revision },
			}),
		).toEqual({ kind: "rest", events: [[A1, 6, event("6")]] });
		expect(partsOf(conversations, answer)).toEqual(parts);
	});

	it("is cut for each page where its own end begins", async () => {
		const entries = large(200);
		const { conversations, page } = fixture(entries);
		const phone = await opened(conversations, page().client);
		const tablet = await conversations.attach(page().client, A1, {
			opensAt: entries[120]!.id,
		});
		if (tablet.kind !== "anew") throw new Error("not a conversation anew");
		expect(tablet.transcript.entries.length).toBeGreaterThan(END_ENTRIES);
		for (const answer of [phone, tablet])
			expect([
				...partsOf(conversations, answer).flat(),
				...answer.transcript.entries,
			]).toEqual(entries);
	});

	it("has no parts any more once let go of, replaced, or not asked for in too long", async () => {
		vi.useFakeTimers();
		try {
			const { conversations, replace, page } = fixture(large(END_ENTRIES + 4));
			const { client } = page();
			const open = async () => {
				const { earlier } = await opened(conversations, client);
				return () => conversations.earlier(earlier!.id, 0);
			};
			let part = await open();
			expect(part()).not.toBeNull();
			conversations.detach(client, A1);
			expect(part()).toBeNull();

			part = await open();
			for (let asked = 0; asked < 3; asked += 1) {
				vi.advanceTimersByTime(CALL_KEPT_MS - 1);
				expect(part()).not.toBeNull();
			}
			vi.advanceTimersByTime(CALL_KEPT_MS + 1);
			expect(part()).toBeNull();

			part = await open();
			replace();
			expect(part()).toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("a held message a phone has open to change", () => {
	it("is given up as that phone leaves the conversation, not as another does or its line breaks", async () => {
		const { conversations, gaveUp, page } = fixture();
		const [one, again, other] = [page("S1"), page("S1"), page("S2")];
		for (const { client } of [one, again, other])
			await conversations.attach(client, A1);
		conversations.editor(aWebSessionId("S1"), A1);

		conversations.detach(other.client, A1);
		one.close();
		expect(gaveUp).toEqual([]);

		await conversations.attach(other.client, A1);
		conversations.detach(again.client, A1);
		expect(gaveUp).toEqual(["phone:S1"]);
	});

	it("is given up once no page can go on in the conversation", async () => {
		const { conversations, gaveUp, goesOn, page } = fixture();
		const { client, close } = page();
		await conversations.attach(client, A1);
		conversations.editor(aWebSessionId("S1"), A1);
		close();
		goesOn("a little");
		expect(gaveUp).toEqual([]);
		goesOn("x".repeat(600_000), "x".repeat(600_000));
		expect(gaveUp).toEqual(["phone:S1"]);
	});

	it("is given up as the phone is signed out", () => {
		const { conversations, gaveUp } = fixture();
		conversations.editor(aWebSessionId("S1"), A1);
		conversations.editor(aWebSessionId("S2"), A1);
		conversations.signedOut((session) => session === "S2");
		expect(gaveUp).toEqual(["phone:S1"]);
	});
});
