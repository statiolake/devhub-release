/**
 * Where a question about a secret is drawn (`credentialCards.ts`): in its
 * asker's conversation when that is a GUI Agent, else as a notice; and that
 * a change of other questions draws nothing again. What is asked and what an
 * answer does is `secrets/credentials.test.ts`'s.
 */

import { describe, expect, it, vi } from "vitest";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentId, agentProfileId, type AgentId } from "../../model/ids.js";
import { addRunningAgent } from "../../model/agents.testKit.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import type { CredentialQuestion } from "../secrets/credentials.js";
import {
	CredentialCards,
	type CredentialCardsPorts,
} from "./credentialCards.js";
import { quietNotices } from "./notices.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";

const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400b1");
const OTHER = agentId("550e8400-e29b-41d4-a716-4466554400b2");

const question = (
	id: string,
	asker: string | undefined,
	card: Partial<CredentialQuestion["card"]> = {},
): CredentialQuestion => ({
	id,
	since: 1,
	who: "Claude",
	what: "例のログイン",
	title: `鍵 ${id}`,
	question: "渡しますか？",
	rows: [
		{ word: "once", label: "一度だけ" },
		{ word: "always", label: "終了まで" },
		{ word: "deny", label: "渡さない", refuses: true },
	],
	cliRefusal: undefined,
	card: {
		agentId: asker,
		place: "https://example.com",
		touchId: false,
		...card,
	},
});

function world() {
	const model = scratchModel();
	const workspace = localWorkspace("/home/user/app");
	model.addWorkspace(workspace);
	const add = (id: AgentId) =>
		addRunningAgent(
			model,
			workspace.id,
			id,
			AgentProfile.create(
				agentProfileId("claude"),
				"Claude",
				"claude",
				"claude",
				[],
				new Map(),
			),
		);
	add(AGENT);
	add(OTHER);
	const standing: CredentialQuestion[] = [];
	const notices = quietNotices();
	const answered: unknown[] = [];
	const publishSnapshot = vi.fn();
	const observeTasks = vi.fn();
	const cards = new CredentialCards({
		model: () => model,
		secrets: fakeOf<CredentialCardsPorts["secrets"]>("SecretsWiring", {
			questions: () => standing,
			credentials: { questions: () => standing },
		}),
		questions: fakeOf<CredentialCardsPorts["questions"]>("Questions", {
			answer: (id: string, answer: unknown) => {
				answered.push([id, answer]);
			},
		}),
		notices,
		publishSnapshot,
		observeTasks,
	});
	return {
		standing,
		toasts: () => notices.board.toasts(),
		act: notices.board.act.bind(notices.board),
		answered,
		publishSnapshot,
		observeTasks,
		cards,
	};
}

describe("a question about a secret", () => {
	it("of a GUI Agent's is a card in its own conversation and no notice", () => {
		const { cards, standing, toasts, publishSnapshot, observeTasks } = world();
		standing.push(question("q1", AGENT));
		cards.questionsChanged();
		expect(cards.wire(AGENT)).toEqual({
			credentialQuestions: [
				{
					id: "q1",
					title: "鍵 q1",
					question: "渡しますか？",
					rows: [
						{ word: "once", label: "一度だけ" },
						{ word: "always", label: "終了まで" },
						{ word: "deny", label: "渡さない", refuses: true },
					],
				},
			],
		});
		expect(cards.wire(OTHER)).toEqual({});
		expect(cards.asks(AGENT)).toEqual({
			credentialQuestions: [
				{ id: "q1", title: "鍵 q1", what: "例のログイン", since: 1 },
			],
		});
		expect(toasts()).toEqual([]);
		expect(publishSnapshot).toHaveBeenCalledTimes(1);
		expect(observeTasks).toHaveBeenCalledTimes(1);
	});

	it("of nobody's with a conversation is a notice, the refusal first and the likely answer last", () => {
		const { cards, standing, toasts, act, answered } = world();
		// DevHub's own ssh; an Agent that is not open any more.
		standing.push(question("q1", undefined));
		cards.questionsChanged();
		const [shown] = toasts();
		expect(shown).toMatchObject({
			summary: "鍵 q1（Claude）",
			detail: "渡しますか？",
		});
		expect(shown?.actions).toEqual([
			{ label: "渡さない" },
			{ label: "終了まで" },
			{ label: "一度だけ" },
		]);
		act(shown!.id, 2);
		expect(answered).toEqual([["q1", { word: "once" }]]);
	});

	it("takes its notice down once it stands no more", () => {
		const { cards, standing, toasts } = world();
		standing.push(question("q1", "550e8400-e29b-41d4-a716-4466554400ff"));
		cards.questionsChanged();
		expect(toasts()).toHaveLength(1);
		standing.length = 0;
		cards.questionsChanged();
		expect(toasts()).toEqual([]);
	});

	it("is not drawn again for a question of another kind", () => {
		const { cards, standing, publishSnapshot } = world();
		standing.push(question("q1", AGENT));
		cards.questionsChanged();
		cards.questionsChanged();
		expect(publishSnapshot).toHaveBeenCalledTimes(1);
	});
});
