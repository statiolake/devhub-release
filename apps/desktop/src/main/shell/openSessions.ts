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
 * Short: a close asks only so it can be undone (`model/recentlyClosed.ts`), and
 * goes on without.
 */
const SESSION_NOW_TIMEOUT_MS = 3_000;

/** What an Agent that closes leaves, to go on with when it is opened again. */
export interface Leaving {
	readonly sessionId: SessionId | undefined;
	readonly carries: readonly string[];
	/**
	 * Its conversation was not read back in time: a loop or a goal it may have is
	 * not in `carries`.
	 */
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
	 * The session an Agent's CLI is in, as its conversation knows it; undefined
	 * when it cannot be told in time, which whoever goes on with it then says.
	 */
	async now(agentId: AgentId): Promise<SessionId | undefined> {
		const wiring = this.#ports.services.agents;
		const agent = this.#ports.model().agent(agentId);
		if (agent === undefined) return undefined;
		if (!isFollowedKind(agent.profile.kind)) {
			return undefined;
		}
		try {
			const sessionId = await withDeadline(
				wiring.conversations.session(agentId),
				SESSION_NOW_TIMEOUT_MS,
				"セッションに時間内に伝えられませんでした",
			);
			return sessionId;
		} catch (error: unknown) {
			console.warn(
				`[devhub] the session of Agent ${agentId} could not be told: ${failureText(error)}`,
			);
			return undefined;
		}
	}

	/**
	 * What the Agent leaves as it closes, once its conversation has been read
	 * back. One not read in time leaves the session on record alone.
	 */
	async leaving(agentId: AgentId): Promise<Leaving> {
		const agent = this.#ports.model().agent(agentId);
		if (
			agent === undefined ||
			!turnReadable(agent) ||
			!isFollowedKind(agent.profile.kind)
		)
			return { sessionId: undefined, carries: [] };
		const wiring = this.#ports.services.agents;
		try {
			const { sessionId, carries } = await wiring.conversations.readBack(
				agentId,
				SESSION_NOW_TIMEOUT_MS,
			);
			return { sessionId, carries };
		} catch (error: unknown) {
			console.warn(
				`[devhub] the conversation of Agent ${agentId} was not read before it was closed: ${failureText(error)}`,
			);
			return { sessionId: this.recorded(agentId), carries: [], unread: true };
		}
	}

	/**
	 * The open Agent that is on `session`, or is starting on it: a session is one
	 * Agent's, so whoever asks to go on with it is taken to that one.
	 */
	holder(sessionId: SessionId): Agent | undefined {
		return this.#ports
			.model()
			.agents.find(
				(agent) =>
					agent.ask?.resume === sessionId || agent.session === sessionId,
			);
	}

	/**
	 * The one it runs, else the last its task's record names; undefined: none
	 * recorded.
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
