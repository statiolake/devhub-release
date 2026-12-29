import { loopTurn } from "../../model/waiting.testKit.js";
import { describe, expect, it } from "vitest";
import { agentId } from "../../model/ids.js";
import { ConversationRegistry } from "../agent/conversation/registry.js";
import {
	AgentConversations,
	type GuiConversations,
} from "./agentConversations.js";
import { THIS_MACHINE } from "../../model/machineId.js";

/** Everything `GuiConversations` asks for. */
const ASKED: Readonly<Record<keyof GuiConversations, true>> = {
	of: true,
	find: true,
	transcript: true,
	forPage: true,
	session: true,
	readBack: true,
	pastSessions: true,
	previewSession: true,
	resume: true,
	signIn: true,
	signInInput: true,
	cancelSignIn: true,
	dismissSignIn: true,
	registry: true,
};

describe("the GUI Agents' conversations", () => {
	it("keep all that is asked of them in a copy with one of them replaced", () => {
		const conversations = new AgentConversations(
			{ engine: { onGaveUp: () => undefined } } as never,
			{
				registry: new ConversationRegistry(() => ({}) as never),
			} as never,
		);
		const copy = { ...conversations, resume: () => Promise.resolve() };
		for (const name of Object.keys(ASKED) as (keyof GuiConversations)[])
			expect(copy[name], name).toBeDefined();
	});

	it("are read back before what they hold is told, or it is said that they were not", async () => {
		const id = agentId("550e8400-e29b-41d4-a716-4466554400d1");
		let facts = { journalRead: false, carries: [] as string[] };
		const conversation = {
			facts: () => facts,
		} as never;
		const registry = new ConversationRegistry(() => conversation);
		const conversations = Object.assign(
			new AgentConversations(
				{ engine: { onGaveUp: () => undefined } } as never,
				{ registry } as never,
			),
			{ of: () => Promise.resolve(conversation) },
		);
		const read = conversations.readBack(id, 10_000);
		await loopTurn();
		facts = { journalRead: true, carries: ["line"] };
		registry.factsChanged(id);
		expect(await read).toEqual(facts);

		facts = { journalRead: false, carries: [] };
		await expect(conversations.readBack(id, 5)).rejects.toThrow(
			"読み終えられませんでした",
		);
	});

	it("pause a goal the CLI would go on with by itself, before a close ends it", async () => {
		const done: string[] = [];
		const id = agentId("550e8400-e29b-41d4-a716-4466554400d0");
		let goes = true;
		const registry: ConversationRegistry = new ConversationRegistry(
			() =>
				({
					opened: true,
					stop: () => Promise.resolve(),
					facts: () => ({ goalGoesOnReopened: goes }) as never,
					command: (command: unknown) => {
						done.push(JSON.stringify(command));
						goes = false;
						setImmediate(() => registry.factsChanged(id));
						return Promise.resolve({ written: 1 });
					},
				}) as never,
		);
		registry.conversation(id);
		const conversations = new AgentConversations(
			{
				engine: { onGaveUp: () => undefined },
				model: () => ({ agent: () => ({ presentation: "gui" }) }),
			} as never,
			{
				registry,
				moves: { end: () => undefined },
				sessions: {
					terminate: () => {
						done.push("terminate");
						return Promise.reject(new Error("as far as this test goes"));
					},
				},
			} as never,
		);
		await expect(conversations.stop(THIS_MACHINE, id)).rejects.toThrow(
			"as far as",
		);
		expect(done).toEqual([
			'{"kind":"goal","request":{"action":"pause"}}',
			"terminate",
		]);
	});
});
