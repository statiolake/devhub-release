import { HandClock } from "../../../model/clock.testKit.js";
import {
	aPendingMessage,
	aPicture,
	PNG_START,
} from "../../../model/conversation.testKit.js";
import { type HeldEditor, pendingId } from "../../../model/conversation.js";
import { aWebSessionId } from "../../../model/ids.testKit.js";
import { describe, it, expect } from "vitest";
import { ClaudeAdapter } from "./claude/adapter.js";
import {
	AgentConversation,
	MAY_WRITE_AGAIN_MS,
	type Runs,
} from "./conversation.js";
import { conversationWith } from "./ports.testKit.js";
import {
	wordsWaiting,
	wordsSaid,
	answeringCli,
	heldFile,
	turns,
	settle,
	openedAgain,
	endTurn,
	drawnAs,
} from "./conversation.testKit.js";
import { FakeHost } from "./fakeHost.testKit.js";
import { MAYBE_SENT } from "./heldMessages.js";

const PHONE: HeldEditor = { kind: "phone", sessionId: aWebSessionId("S1") };

const pending = (conversation: AgentConversation) =>
	wordsWaiting(conversation.reading().transcript);

describe("the person's messages, held across a restart of DevHub", () => {
	const writtenTexts = (host: FakeHost) =>
		host.inLog.flatMap((each) => {
			const line = JSON.parse(each.line) as {
				type: string;
				message?: { content: unknown };
			};
			return line.type === "user" ? [line.message!.content] : [];
		});

	it("are kept as they change, held again by a DevHub opened again, and written once, when the Agent is idle now", async () => {
		const file = heldFile();
		const { host, conversation, cli } = await turns(
			["first"],
			undefined,
			undefined,
			file,
		);
		file.host = host;
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("third", []);
		await conversation.submit("fourth", []);
		const [, fourth] = conversation.reading().transcript.pending;
		await conversation.editPending(fourth!.id, "fourth, reworded");
		expect(file.records.map((each) => each.text)).toEqual([
			"third",
			"fourth, reworded",
		]);
		await conversation.stop();

		const again = await openedAgain(host, file);
		// The replay passed the first turn's end, an idle Agent then: nothing
		// was written for it, as the turn running now is still running.
		expect(pending(again)).toEqual(["third", "fourth, reworded"]);
		expect(writtenTexts(host)).toEqual(["first", "second"]);

		endTurn(host);
		await settle();
		expect(writtenTexts(host)).toEqual(["first", "second", "third"]);
		expect(pending(again)).toEqual(["fourth, reworded"]);
		endTurn(host);
		await settle();
		expect(writtenTexts(host)).toEqual([
			"first",
			"second",
			"third",
			"fourth, reworded",
		]);
		expect(pending(again)).toEqual([]);
		expect(file.records).toEqual([]);
		await again.stop();
	});

	it("are written by a DevHub opened again on an Agent that is idle now", async () => {
		const file = heldFile();
		const { host, conversation, cli } = await turns(
			["first"],
			undefined,
			undefined,
			file,
		);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("third", []);
		await conversation.stop();
		// The turn ended while no DevHub followed the host.
		endTurn(host);

		const again = await openedAgain(host, file);
		expect(writtenTexts(host)).toEqual(["first", "second", "third"]);
		expect(pending(again)).toEqual([]);
		await again.stop();
	});

	it("mark one as being written before its line is written, and let it go only after", async () => {
		const file = heldFile();
		const { host, conversation, cli } = await turns(
			["first"],
			undefined,
			undefined,
			file,
		);
		file.host = host;
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("third", []);
		const before = host.inLog.length;
		file.keeps.length = 0;
		endTurn(host);
		await settle();
		expect(file.keeps).toEqual([
			{
				records: [
					expect.objectContaining({
						text: "third",
						state: { kind: "going", writing: true, from: { kind: "waiting" } },
					}),
				],
				// The turn's end was answered first (`mcp_status`).
				written: before + 1,
			},
			{ records: [], written: before + 2 },
		]);
		await conversation.stop();
	});

	it("hold one whose write was not seen to end saying it may have been sent, and never write it by itself", async () => {
		const { host, conversation } = await turns(["first"]);
		await conversation.stop();
		const file = heldFile([
			aPendingMessage({
				id: pendingId("held:a"),
				text: "maybe sent",
				state: { kind: "stands", failure: MAYBE_SENT },
			}),
		]);
		const again = await openedAgain(host, file);
		expect(again.reading().transcript.pending).toEqual([
			{
				id: "held:a",
				text: "maybe sent",
				images: [],
				state: { kind: "stands", failure: MAYBE_SENT },
			},
		]);
		expect(writtenTexts(host)).toEqual(["first"]);
		// The person, having read the conversation, sends it again.
		await again.sendPendingNow(again.reading().transcript.pending[0]!.id);
		await settle();
		expect(writtenTexts(host)).toEqual(["first", "maybe sent"]);
		expect(file.records).toEqual([]);
		await again.stop();
	});

	it("refuse a message that could not be kept, holding nothing", async () => {
		const file = heldFile();
		const { conversation, cli } = await turns(
			["first"],
			undefined,
			undefined,
			file,
		);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		file.refuse = true;
		await expect(conversation.submit("third", [])).rejects.toThrow(
			"the disk is full",
		);
		expect(pending(conversation)).toEqual([]);
		await conversation.stop();
	});
});

describe("the person's messages, held", () => {
	const said = (conversation: AgentConversation) =>
		wordsSaid(conversation.reading().transcript);

	it.each(["idle", "busy"] as const)(
		"matches a UUID echo for a message submitted while %s",
		async (state) => {
			const { host, conversation, cli } = await turns(["first"]);
			cli.replay = true;
			if (state === "busy") {
				cli.hold = true;
				await conversation.submit("start a turn", []);
				await settle();
			}
			const writes = host.inLog.length;
			const text = "  keep these spaces  ";
			await conversation.submit(text, []);
			if (state === "busy") {
				expect(host.inLog).toHaveLength(writes);
				expect(pending(conversation)).toEqual([text]);
				cli.hold = false;
				endTurn(host);
			}
			await settle();
			const sent = host.inLog
				.slice(writes)
				.map(({ line }) => JSON.parse(line))
				.filter((message) => message.type === "user");
			expect(sent).toEqual([
				expect.objectContaining({
					uuid: expect.any(String),
					message: { role: "user", content: text },
				}),
			]);
			const transcript = conversation.reading().transcript;
			expect(
				transcript.entries.filter((entry) => entry.kind === "user"),
			).toEqual([
				expect.objectContaining({ origin: "person", text: "first" }),
				...(state === "busy"
					? [
							expect.objectContaining({
								origin: "person",
								text: "start a turn",
							}),
						]
					: []),
				expect.objectContaining({
					id: `user:${sent[0].uuid}`,
					origin: "person",
					text,
					send: expect.any(String),
				}),
			]);
			expect(transcript.pending).toEqual([]);
			expect(transcript.sending).toEqual([]);
			await conversation.stop();
		},
	);

	it("are written one per turn as each turn ends, as the person left them", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		const writes = host.inLog.length;
		await conversation.submit("third", []);
		await conversation.submit("fourth", []);
		await conversation.submit("fifth", []);
		expect(host.inLog).toHaveLength(writes);
		expect(pending(conversation)).toEqual(["third", "fourth", "fifth"]);

		const [third, fourth] = conversation.reading().transcript.pending;
		await conversation.editPending(third!.id, "third, reworded");
		await conversation.removePending(fourth!.id);
		expect(pending(conversation)).toEqual(["third, reworded", "fifth"]);

		endTurn(host);
		await settle();
		expect(said(conversation)).toEqual(["first", "second", "third, reworded"]);
		expect(pending(conversation)).toEqual(["fifth"]);
		endTurn(host);
		await settle();
		expect(said(conversation)).toEqual([
			"first",
			"second",
			"third, reworded",
			"fifth",
		]);
		expect(pending(conversation)).toEqual([]);
		await conversation.stop();
	});

	it("wait again where they stood when the person puts one back, and go in their turn", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		for (const words of ["third", "fourth", "fifth"])
			await conversation.submit(words, []);
		const [third, fourth, fifth] = conversation.reading().transcript.pending;
		const removed = await conversation.removePending(third!.id);
		await conversation.putBackPending(removed);
		// Asked twice, it is there once.
		await conversation.putBackPending(removed);
		expect(pending(conversation)).toEqual(["third", "fourth", "fifth"]);
		// What it stood before has gone too: behind the others.
		const again = await conversation.removePending(fourth!.id);
		await conversation.removePending(fifth!.id);
		await conversation.putBackPending(again);
		expect(pending(conversation)).toEqual(["third", "fourth"]);
		endTurn(host);
		await settle();
		expect(said(conversation)).toEqual(["first", "second", "third"]);
		await conversation.stop();
	});

	it("keep the images attached to them, through a change of their words, and are written with them", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		const image = aPicture();
		await conversation.submit("look at this", [image]);
		const [held] = conversation.reading().transcript.pending;
		expect(held!.images).toEqual([image]);
		await conversation.editPending(held!.id, "look at this one");
		expect(conversation.reading().transcript.pending[0]!.images).toEqual([
			image,
		]);
		const writes = host.inLog.length;
		endTurn(host);
		await settle();
		const written = host.inLog
			.slice(writes)
			.map(
				({ line }) =>
					JSON.parse(line) as { type: string; message: { content: unknown } },
			)
			.find(({ type }) => type === "user")!;
		expect(written.message.content).toEqual([
			{
				type: "image",
				source: { type: "base64", media_type: "image/png", data: PNG_START },
			},
			{ type: "text", text: "look at this one" },
		]);
		await conversation.stop();
	});

	it("is written into the running turn when the person says now", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("steer this way", []);
		const [held] = conversation.reading().transcript.pending;
		await conversation.sendPendingNow(held!.id);
		expect(JSON.parse(host.inLog.at(-1)!.line)).toMatchObject({
			type: "user",
			priority: "next",
			message: { content: "steer this way" },
		});
		expect(pending(conversation)).toEqual([]);
		await settle();
		expect(said(conversation)).toContain("steer this way");
		await conversation.stop();
	});

	it("waits, written neither now nor twice, while what the CLI runs on may not be asked for more", async () => {
		const host = new FakeHost();
		answeringCli(host);
		const clock = new HandClock(Date.parse("2026-01-05T09:00:00Z"));
		let refused: string | Error | undefined;
		const asked: Runs[] = [];
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-a"),
			clock,
			mayWrite: async (runs) => {
				asked.push(runs);
				if (refused instanceof Error) throw refused;
				return refused;
			},
		});
		conversation.start();
		await settle();
		refused = "上限に達しました";
		await conversation.submit("first", []);
		await settle();
		const written = () =>
			host.inLog.filter((each) => JSON.parse(each.line).type === "user");
		expect(written()).toEqual([]);
		expect(pending(conversation)).toEqual(["first"]);
		const why = () => conversation.reading().transcript.withheld;
		expect(why()).toBe("上限に達しました");
		const [held] = conversation.reading().transcript.pending;
		expect(await drawnAs(conversation.sendPendingNow(held!.id))).toMatchObject({
			detail: expect.stringContaining("上限に達しました") as string,
		});
		expect(pending(conversation)).toEqual(["first"]);
		// Nobody can say: it waits the same, and nothing of it breaks.
		refused = new Error("main did not answer");
		clock.advance(MAY_WRITE_AGAIN_MS);
		await settle();
		expect(conversation.reading().crashed).toBeUndefined();
		expect(written()).toEqual([]);
		expect(pending(conversation)).toEqual(["first"]);
		expect(why()).toContain("確かめられませんでした");
		refused = undefined;
		clock.advance(MAY_WRITE_AGAIN_MS);
		await settle();
		expect(why()).toBeUndefined();
		expect(written()).toHaveLength(1);
		expect(pending(conversation)).toEqual([]);
		expect(new Set(asked)).toEqual(new Set(["nothing"]));
		await conversation.stop();
	});

	it.each(["by itself", "sent now"])(
		"is not written to a conversation stopped while it was asked whether it may be (%s)",
		async (how) => {
			const host = new FakeHost();
			answeringCli(host);
			const clock = new HandClock(Date.parse("2026-01-05T09:00:00Z"));
			let answer: ((refused: string | undefined) => void) | undefined;
			let may: () => Promise<string | undefined> = () =>
				Promise.resolve("上限に達しました");
			const conversation = conversationWith({
				host,
				adapter: new ClaudeAdapter("boot-a"),
				clock,
				mayWrite: () => may(),
			});
			conversation.start();
			await settle();
			await conversation.submit("first", []);
			await settle();
			may = () =>
				new Promise((resolve) => {
					answer = resolve;
				});
			const sent =
				how === "sent now"
					? conversation
							.sendPendingNow(conversation.reading().transcript.pending[0]!.id)
							.catch((error: unknown) => error)
					: undefined;
			if (sent === undefined) clock.advance(MAY_WRITE_AGAIN_MS);
			await settle();
			expect(answer).toBeDefined();
			const stopped = conversation.stop();
			answer!(undefined);
			await stopped;
			await settle();
			expect(
				host.inLog.filter((each) => JSON.parse(each.line).type === "user"),
			).toEqual([]);
		},
	);

	it("stays held, saying why, when its write fails, and is written when the person tries again", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("third", []);
		host.refuseWrite = "message";
		endTurn(host);
		await settle();
		const [held] = conversation.reading().transcript.pending;
		expect(held).toMatchObject({
			text: "third",
			state: {
				kind: "stands",
				failure: "エージェントの CLI はもう動いていません。",
			},
		});
		await conversation.sendPendingNow(held!.id);
		await settle();
		expect(pending(conversation)).toEqual([]);
		expect(said(conversation)).toContain("third");
		await conversation.stop();
	});

	it("goes on with the next once the person takes back one whose write failed, the Agent idle", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("third", []);
		await conversation.submit("fourth", []);
		host.refuseWrite = "message";
		endTurn(host);
		await settle();
		const [third] = conversation.reading().transcript.pending;
		expect(third).toMatchObject({ text: "third", state: { kind: "stands" } });
		// Nothing runs, and no turn will end to write it: taking the failed
		// one back is what lets the next go.
		await conversation.removePending(third!.id);
		await settle();
		expect(pending(conversation)).toEqual([]);
		expect(said(conversation)).toEqual(["first", "second", "fourth"]);
		await conversation.stop();
	});

	it("is not written while the person edits it, and is written as saved once they do", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("third", []);
		const [third] = conversation.reading().transcript.pending;
		await conversation.startEditingPending(third!.id, { kind: "window" });
		expect(conversation.reading().transcript.pending[0]).toMatchObject({
			state: { kind: "open" },
		});
		const messages = () =>
			host.inLog.filter((each) => JSON.parse(each.line).type === "user");
		const writes = messages().length;
		endTurn(host);
		await settle();
		expect(messages()).toHaveLength(writes);
		expect(pending(conversation)).toEqual(["third"]);
		expect(await drawnAs(conversation.sendPendingNow(third!.id))).toMatchObject(
			{
				code: "conversation_refused",
				detail: expect.stringContaining("編集中です") as string,
			},
		);

		await conversation.editPending(third!.id, "third, reworded");
		await settle();
		expect(said(conversation)).toEqual(["first", "second", "third, reworded"]);
		expect(pending(conversation)).toEqual([]);
		await conversation.stop();
	});

	it("is written unchanged once the person gives the edit up, or the page lets go of it", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("third", []);
		await conversation.submit("fourth", []);
		const [third, fourth] = conversation.reading().transcript.pending;
		await conversation.startEditingPending(third!.id, { kind: "window" });
		await conversation.startEditingPending(fourth!.id, { kind: "window" });
		endTurn(host);
		await settle();
		expect(pending(conversation)).toEqual(["third", "fourth"]);

		await conversation.stopEditingPending(third!.id, { kind: "window" });
		await settle();
		expect(said(conversation)).toEqual(["first", "second", "third"]);
		endTurn(host);
		await settle();
		expect(pending(conversation)).toEqual(["fourth"]);

		conversation.stopEditingAll({ kind: "window" });
		await settle();
		expect(said(conversation)).toEqual(["first", "second", "third", "fourth"]);
		await conversation.stop();
	});

	it("is held by the page that edits it, and another page's going or giving up ends nothing of it", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("third", []);
		const [third] = conversation.reading().transcript.pending;
		await conversation.startEditingPending(third!.id, PHONE);
		endTurn(host);
		await settle();

		conversation.stopEditingAll({ kind: "window" });
		await conversation.stopEditingPending(third!.id, { kind: "window" });
		await settle();
		expect(conversation.reading().transcript.pending).toMatchObject([
			{ text: "third", state: { kind: "open", by: PHONE } },
		]);

		conversation.stopEditingAll(PHONE);
		await settle();
		expect(said(conversation)).toEqual(["first", "second", "third"]);
		await conversation.stop();
	});

	it("says a held message is gone when it was already written", async () => {
		const { conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("third", []);
		const [held] = conversation.reading().transcript.pending;
		await conversation.removePending(held!.id);
		expect(
			await drawnAs(conversation.editPending(held!.id, "x")),
		).toMatchObject({
			code: "conversation_refused",
			detail: expect.stringContaining(
				"そのメッセージはもう待っていません",
			) as string,
		});
		await conversation.stop();
	});
});
