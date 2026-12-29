import { anAgentId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { sendAccountOf } from "../../model/sendLedger.js";
import { ConversationFake } from "./conversationFake.testKit.js";

const account = (fake: ConversationFake) => sendAccountOf(fake.transcript);
const sending = (fake: ConversationFake) =>
	fake.transcript.sending.map((one) => one.id);

describe("the conversation fake", () => {
	it("takes what waits when a turn starts, and answers it when the turn ends", () => {
		const fake = new ConversationFake(anAgentId("a"));
		const first = fake.write("go");
		expect(sending(fake)).toEqual([first]);
		fake.status("working");
		expect(account(fake).taken).toEqual([first]);
		const second = fake.write("also");
		expect(account(fake).taken).toEqual([first, second]);
		fake.status("idle");
		expect(account(fake).ends).toEqual([
			{ id: "a:entry:3", answers: [first, second], outcome: "completed" },
		]);
		expect(fake.conserved()).toEqual([]);
	});

	it("answers nothing in a maintenance turn, and leaves the words waiting", () => {
		const fake = new ConversationFake(anAgentId("a"));
		const words = fake.write("go");
		fake.status("working", true);
		fake.status("idle");
		expect(account(fake).lastTurnEnd).toBeDefined();
		expect(account(fake).ends).toEqual([]);
		expect(sending(fake)).toEqual([words]);
	});

	it("ends a turn at error as failed, answering what it took", () => {
		const fake = new ConversationFake(anAgentId("a"));
		const words = fake.write("go");
		fake.status("working");
		fake.status("error");
		expect(account(fake).ends).toEqual([
			{ id: "a:entry:2", answers: [words], outcome: "failed" },
		]);
		expect(fake.running).toBe("none");
		expect(fake.conserved()).toEqual([]);
	});

	it("does not end a turn that waits on the person", () => {
		const fake = new ConversationFake(anAgentId("a"));
		fake.write("go");
		fake.status("working");
		fake.status("waiting");
		expect(fake.running).toBe("work");
		expect(account(fake).ends).toEqual([]);
	});

	it("names what a restart drops, and keeps every send in exactly one place", () => {
		const fake = new ConversationFake(anAgentId("a"));
		const taken = fake.write("go");
		fake.status("working");
		const waiting = fake.write("then");
		fake.drop("cli_gone");
		expect(account(fake).dropped).toEqual([
			{ send: taken, reason: "cli_gone" },
			{ send: waiting, reason: "cli_gone" },
		]);
		expect(fake.conserved()).toEqual([]);
	});

	it("keeps the law over any sequence of writes, statuses and drops", () => {
		let seed = 7;
		const random = () => {
			seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
			return seed / 2_147_483_648;
		};
		for (let walk = 0; walk < 50; walk += 1) {
			const fake = new ConversationFake(anAgentId("a"));
			for (let step = 0; step < 40; step += 1) {
				const pick = random();
				if (pick < 0.35) fake.write(`w${String(step)}`);
				else if (pick < 0.6) fake.status("working", random() < 0.2);
				else if (pick < 0.85) fake.status("idle");
				else if (pick < 0.92) fake.status("waiting");
				else fake.drop("cli_gone");
				expect(fake.conserved()).toEqual([]);
			}
		}
	});
});
