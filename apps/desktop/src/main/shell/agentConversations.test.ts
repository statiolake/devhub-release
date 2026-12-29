import { ConversationStopped } from "../agent/conversation/failures.js";
import { loopTurn } from "../../model/waiting.testKit.js";
import { describe, expect, it } from "vitest";
import { agentId } from "../../model/ids.js";
import { ConversationRegistry } from "../agent/conversation/registry.js";
import {
	AgentConversations,
	type GuiConversations,
	type AgentConversationsParts,
} from "./agentConversations.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { fakeOf, unasked } from "../../model/fake.testKit.js";
import type { EngineConversation } from "../agentEngine/client.js";
import type { AgentConversationsOptions } from "./agentConversations.js";

/** An engine that is not given up. */
const CALM = fakeOf<AgentConversationsOptions>("AgentConversationsOptions", {
	engine: { onGaveUp: () => () => undefined },
});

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
			CALM,
			fakeOf<AgentConversationsParts>("AgentConversationsParts", {
				registry: new ConversationRegistry(() =>
					unasked<EngineConversation>("EngineConversation"),
				),
			}),
		);
		const copy = { ...conversations, resume: () => Promise.resolve() };
		for (const name of Object.keys(ASKED) as (keyof GuiConversations)[])
			expect(copy[name], name).toBeDefined();
	});

	it("are read back before what they hold is told, or it is said that they were not", async () => {
		const id = agentId("550e8400-e29b-41d4-a716-4466554400d1");
		let facts = { journalRead: false, carries: [] as string[] };
		const conversation = fakeOf<EngineConversation>("EngineConversation", {
			facts: () => facts,
		});
		const registry = new ConversationRegistry(() => conversation);
		const conversations = Object.assign(
			new AgentConversations(
				CALM,
				fakeOf<AgentConversationsParts>("AgentConversationsParts", {
					registry,
				}),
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

	it("begin one sign-in at a time, however close two are asked for", async () => {
		const id = agentId("550e8400-e29b-41d4-a716-4466554400d2");
		const shown: unknown[] = [];
		const conversation = fakeOf<EngineConversation>("EngineConversation", {
			facts: () => ({
				mcpServers: [{ name: "docs", actions: ["sign-in"] }],
			}),
			showSignIn: (signIn: unknown) => shown.push(signIn),
		});
		const conversations = Object.assign(
			new AgentConversations(
				CALM,
				fakeOf<AgentConversationsParts>("AgentConversationsParts", {
					registry: new ConversationRegistry(() => conversation),
					hosts: {
						placeOf: () => ({
							agent: { name: "claude", profile: { command: "claude" } },
							workspace: { root: "/w" },
							machine: THIS_MACHINE,
							runtime: { environment: () => new Promise(() => undefined) },
						}),
						commandBeside: () => Promise.resolve({ env: {}, secrets: {} }),
					},
				}),
			),
			{ of: () => Promise.resolve(conversation) },
		);
		const [first, second] = await Promise.allSettled([
			conversations.signIn(id, "docs"),
			conversations.signIn(id, "docs"),
		]);
		expect(first.status).toBe("fulfilled");
		expect(second.status).toBe("rejected");
		expect(shown).toHaveLength(1);
	});

	it("begin no sign-in for an Agent closed while its environment was read", async () => {
		const id = agentId("550e8400-e29b-41d4-a716-4466554400d3");
		const shown: unknown[] = [];
		const conversation = fakeOf<EngineConversation>("EngineConversation", {
			facts: () => ({
				mcpServers: [{ name: "docs", actions: ["sign-in"] }],
			}),
			showSignIn: (signIn: unknown) => shown.push(signIn),
			stop: () => Promise.resolve(),
		});
		let beside: (() => void) | undefined;
		const conversations = Object.assign(
			new AgentConversations(
				CALM,
				fakeOf<AgentConversationsParts>("AgentConversationsParts", {
					registry: new ConversationRegistry(() => conversation),
					hosts: {
						agentName: () => "claude",
						placeOf: () => ({
							agent: { name: "claude", profile: { command: "claude" } },
							workspace: { root: "/w" },
							machine: THIS_MACHINE,
							runtime: { environment: () => new Promise(() => undefined) },
						}),
						commandBeside: () =>
							new Promise((resolve) => {
								beside = () => {
									resolve({ env: {}, secrets: {} });
								};
							}),
					},
				}),
			),
			{ of: () => Promise.resolve(conversation) },
		);
		const asked = conversations.signIn(id, "docs").then(
			() => undefined,
			(error: unknown) => error,
		);
		await loopTurn();
		// Its ending is under way from the moment it is asked for.
		void conversations
			.end({ machine: THIS_MACHINE, agentId: id })
			.catch(() => undefined);
		beside!();
		expect(await asked).toBeInstanceOf(ConversationStopped);
		expect(shown).toEqual([]);
	});

	it("pause a goal the CLI would go on with by itself, before a close ends it", async () => {
		const done: string[] = [];
		const id = agentId("550e8400-e29b-41d4-a716-4466554400d0");
		let goes = true;
		const registry: ConversationRegistry<EngineConversation> =
			new ConversationRegistry(() =>
				fakeOf<EngineConversation>("EngineConversation", {
					opened: true,
					stop: () => Promise.resolve(),
					facts: () => ({ goalGoesOnReopened: goes }),
					command: (command: unknown) => {
						done.push(JSON.stringify(command));
						goes = false;
						setImmediate(() => registry.factsChanged(id));
						return Promise.resolve({ written: 1 });
					},
				}),
			);
		registry.conversation(id);
		const conversations = new AgentConversations(
			fakeOf<AgentConversationsOptions>("AgentConversationsOptions", {
				engine: { onGaveUp: () => () => undefined },
				model: () => ({ agent: () => ({ presentation: "gui" }) }),
			}),
			fakeOf<AgentConversationsParts>("AgentConversationsParts", {
				registry,
				moves: { end: () => undefined },
				sessions: {
					terminate: () => {
						done.push("terminate");
						return Promise.reject(new Error("as far as this test goes"));
					},
				},
			}),
		);
		await expect(
			conversations.stop({ machine: THIS_MACHINE, agentId: id }),
		).rejects.toThrow("as far as");
		expect(done).toEqual([
			'{"kind":"goal","request":{"action":"pause"}}',
			"terminate",
		]);
	});
});
