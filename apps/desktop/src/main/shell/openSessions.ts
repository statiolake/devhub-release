/** Which session of its CLI each open Agent is in. */

import { turnReadable } from "../../model/turns.js";
import { lastSession } from "../../model/taskAgents.js";
import { openWorkRecords } from "../../model/workAgents.js";
import { withDeadline } from "../withDeadline.js";
import type { Agent } from "../../model/agent.js";
import type { AgentId, SessionId } from "../../model/ids.js";
import { isFollowedKind } from "../../model/agentProfile.js";
import type { LateServices } from "./lateServices.js";
import type { AppModel } from "../../model/appModel.js";
import { failureText } from "../../model/failure.js";

/**
 * How long what an Agent's conversation knows is waited for: which session its
 * CLI is in and, for a close, what goes on with it. Short: a close asks only
 * so it can be undone (`model/recentlyClosed.ts`), and goes on without.
 */
const SESSION_NOW_TIMEOUT_MS = 3_000;

/** What an Agent that closes leaves, to go on with when it is opened again. */
export interface Leaving {
	readonly session: SessionId | undefined;
	/** `ConversationFacts.carries`. */
	readonly carries: readonly string[];
	/** Its conversation was not read back in time: a loop or a goal it may have is not in `carries`. */
	readonly unread?: true;
}

export interface OpenSessionsPorts {
	readonly model: () => AppModel;
	readonly services: LateServices;
}

export class OpenSessions {
	readonly #ports: OpenSessionsPorts;

	constructor(ports: OpenSessionsPorts) {
		this.#ports = ports;
	}

	/**
	 * The session an Agent's CLI is in, as its conversation knows it. Best
	 * effort and bounded — a close is never held up for long by a question
	 * asked only so it can be undone — and nothing when it cannot be told,
	 * which whoever goes on with it then says.
	 */
	async now(agentId: AgentId): Promise<SessionId | undefined> {
		const wiring = this.#ports.services.agents;
		const agent = this.#ports.model().agent(agentId);
		if (agent === undefined) return undefined;
		if (!isFollowedKind(agent.profile.kind)) {
			return undefined;
		}
		try {
			const session = await withDeadline(
				wiring.conversations.session(agentId),
				SESSION_NOW_TIMEOUT_MS,
				"セッションに時間内に伝えられませんでした",
			);
			return session;
		} catch (error: unknown) {
			console.warn(
				`[devhub] the session of Agent ${agentId} could not be told: ${failureText(error)}`,
			);
			return undefined;
		}
	}

	/**
	 * What the Agent leaves as it closes, once its conversation has been read
	 * back. One not read in time leaves the session on record alone, and says so.
	 */
	async leaving(agentId: AgentId): Promise<Leaving> {
		const agent = this.#ports.model().agent(agentId);
		if (
			agent === undefined ||
			!turnReadable(agent) ||
			!isFollowedKind(agent.profile.kind)
		)
			return { session: undefined, carries: [] };
		const wiring = this.#ports.services.agents;
		try {
			const { sessionId, carries } = await wiring.conversations.readBack(
				agentId,
				SESSION_NOW_TIMEOUT_MS,
			);
			return { session: sessionId, carries };
		} catch (error: unknown) {
			console.warn(
				`[devhub] the conversation of Agent ${agentId} was not read before it was closed: ${failureText(error)}`,
			);
			return { session: this.recorded(agentId), carries: [], unread: true };
		}
	}

	/**
	 * The open Agent that is on `session`, or is starting on it: a session is
	 * one Agent's, so whoever asks to go on with it is taken to that one
	 * (`AskedAgents.held`).
	 */
	holder(session: SessionId): Agent | undefined {
		return this.#ports
			.model()
			.agents.find(
				(agent) => agent.ask?.resume === session || agent.session === session,
			);
	}

	/**
	 * The CLI session DevHub has on record for open Agent `agentId`: the one
	 * it runs (`Agent.session`), else the last its task's record
	 * names (what `agent resume` goes on with). Undefined: none recorded.
	 */
	recorded(agentId: AgentId): SessionId | undefined {
		const kept = openWorkRecords(this.#ports.services.tasks.tasks()).findLast(
			(one) => one.agentId === agentId,
		);
		return (
			this.#ports.model().agent(agentId)?.session ?? (kept && lastSession(kept))
		);
	}
}
