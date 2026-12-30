/**
 * The GUI Agents' conversations in this DevHub, one per Agent.
 *
 * An Agent has its conversation from the start, before its CLI and whether or
 * not anything follows it yet: what is said to the Agent is held there. It is
 * opened (followed, `ConversationHandle.opened`) by the first round that finds
 * its Agent, or the page attaching, and is over when its Agent leaves.
 *
 * Its events are the pages', which the engine sends them.
 */

import { Listeners } from "../../../model/listeners.js";
import type { AgentId } from "../../../model/ids.js";
import type { ConversationHandle } from "./handle.js";
import type { ConversationFacts } from "./reading.js";
import { withDeadline } from "../../withDeadline.js";

export class ConversationRegistry<
	Conversation extends ConversationHandle = ConversationHandle,
> {
	readonly #conversations = new Map<AgentId, Conversation>();
	readonly #facts = new Listeners<(agentId: AgentId) => void>();
	readonly #make: (agentId: AgentId) => Conversation;

	constructor(make: (agentId: AgentId) => Conversation) {
		this.#make = make;
	}

	/** The Agent's conversation, opened or not. */
	conversation(agentId: AgentId): Conversation {
		const existing = this.#conversations.get(agentId);
		if (existing !== undefined) return existing;
		const conversation = this.#make(agentId);
		this.#conversations.set(agentId, conversation);
		return conversation;
	}

	/** The Agent's conversation, if it is opened. */
	get(agentId: AgentId): Conversation | undefined {
		const conversation = this.#conversations.get(agentId);
		return conversation?.opened === true ? conversation : undefined;
	}

	async close(agentId: AgentId): Promise<void> {
		const conversation = this.conversation(agentId);
		this.#conversations.delete(agentId);
		await conversation.stop();
	}

	factsChanged(agentId: AgentId): void {
		this.#facts.tell(agentId);
	}

	onFacts(listener: (agentId: AgentId) => void): () => void {
		return this.#facts.add(listener);
	}

	/** Rejects with `message` when it is not true in time. */
	async until(
		agentId: AgentId,
		conversation: ConversationHandle,
		holds: (facts: ConversationFacts) => boolean,
		timeoutMs: number,
		message: string,
	): Promise<void> {
		if (holds(conversation.facts())) return;
		let unlisten = (): void => undefined;
		const held = new Promise<void>((resolve) => {
			unlisten = this.onFacts((id) => {
				if (id === agentId && holds(conversation.facts())) resolve();
			});
		});
		try {
			await withDeadline(held, timeoutMs, message);
		} finally {
			unlisten();
		}
	}
}
