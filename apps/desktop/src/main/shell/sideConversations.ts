/**
 * 横の会話 (`/btw`): an Agent of DevHub's own that goes on from another's
 * conversation as it was when it was opened, for the person to ask and have
 * small things done beside the work (docs/agent-gui.md, "A conversation on the
 * side").
 */

import type { Agent } from "../../model/agent.js";
import { carriedOver } from "../../model/agentModel.js";
import type { AppModel } from "../../model/appModel.js";
import { LONGEST_TIMER_MS } from "../../model/clock.js";
import { isClosing } from "../../model/close.js";
import { lineTo, NAME_CHARS } from "../../model/cutText.js";
import type { AgentId, SessionId } from "../../model/ids.js";
import { injected } from "../../model/injectedTexts.js";
import {
	isOwnSession,
	isSideAgent,
	ownSessionMeta,
} from "../../model/ownSessions.js";
import { Refusal } from "../../model/refusal.js";
import {
	SIDE_NAME,
	SIDE_NOTHING_YET,
	SIDE_UNSUPPORTED,
} from "../../model/sideConversation.js";
import { toldLine } from "../../model/turns.js";
import type { AgentMovesPort } from "../agent/agentMoves.js";
import { sideArgs } from "../agent/conversation/sessionArgs.js";
import { startOwnSession } from "../orchestrator/ownSessions.js";
import { transcriptOf } from "./agentConversations.js";
import type { ChildAgentsPorts } from "./childAgents.js";
import { openAgent } from "./openNamed.js";
import type { SessionMetaKeeper } from "./sessionMetaKeeper.js";

export interface SideConversationsPorts
	extends Pick<
		ChildAgentsPorts,
		"agents" | "askForAgent" | "dispatch" | "ownSessions"
	> {
	readonly model: () => AppModel;
	readonly moves: AgentMovesPort;
	readonly runsOver: SessionMetaKeeper["runsOver"];
}

export class SideConversations {
	readonly #ports: SideConversationsPorts;
	/** What is being said in each Agent's, in turn: two at once would open two. */
	readonly #saying = new Map<AgentId, Promise<void>>();

	constructor(ports: SideConversationsPorts) {
		this.#ports = ports;
	}

	/** Say `text` in `parentId`'s side conversation, opened if none is. */
	say(parentId: AgentId, text: string): Promise<void> {
		const before = this.#saying.get(parentId) ?? Promise.resolve();
		const said = before
			.catch(() => undefined)
			.then(() => this.#say(parentId, text));
		this.#saying.set(parentId, said);
		const over = () => {
			if (this.#saying.get(parentId) === said) this.#saying.delete(parentId);
		};
		said.then(over, over);
		return said;
	}

	close(sideId: AgentId): void {
		const side = this.#ports.model().agent(sideId);
		// Closed already, by its parent's end.
		if (side === undefined) return;
		if (!isSideAgent(side.meta))
			throw new Error(`Agent ${sideId} is no side conversation`);
		this.#ports.ownSessions.close(sideId);
	}

	/** Those the last run left go on, for they are the person's to close. */
	goOn(): void {
		for (const side of this.#ports.model().agents) {
			const parent = this.#ports.model().namedParent(side);
			if (!isSideAgent(side.meta) || parent === undefined) continue;
			this.#ports.ownSessions.hold(side.id);
			void this.#closeWith(side.id, parent.id);
		}
	}

	async #say(parentId: AgentId, text: string): Promise<void> {
		const parent = openAgent(this.#ports.model(), parentId);
		const open = this.#ports
			.model()
			.childrenOf(parentId)
			.find((one) => isSideAgent(one.meta) && !isClosing(one));
		if (open === undefined) return this.#open(parent, text);
		this.#ports.agents().adapter.queueInjection({
			agentId: open.id,
			text,
			origin: "side",
		});
	}

	async #open(parent: Agent, text: string): Promise<void> {
		const workspace = this.#ports.model().workspaceForAgent(parent.id);
		const profileId = parent.profile.id;
		if (
			isOwnSession(parent.meta) ||
			workspace === undefined ||
			profileId === undefined
		)
			throw new Refusal(
				`このエージェントからは${SIDE_NAME}を開けません。サイドバーにあるエージェントの会話で /btw を使ってください。`,
			);
		const session = await this.#session(parent.id);
		const id = await startOwnSession(
			{
				create: () =>
					this.#ports.askForAgent({
						workspaceId: workspace.id,
						profileId,
						extraArgs: sideArgs(parent.profile.kind, session),
						focus: "none",
						meta: ownSessionMeta("side", parent.id),
						...carriedOver(parent.profile.kind, this.#ports.runsOver(parent)),
					}),
				ownSessions: this.#ports.ownSessions,
				dispatch: this.#ports.dispatch,
				queueInjection: (words) =>
					this.#ports.agents().adapter.queueInjection(words),
			},
			{
				name: lineTo(`${SIDE_NAME}: ${toldLine(text)}`, NAME_CHARS),
				// The person's words first: a skill is called by how a message starts.
				first: () => ({
					text: `${text}\n\n${injected("side_request")}`,
					origin: "side",
				}),
			},
		);
		void this.#closeWith(id, parent.id);
	}

	async #session(parentId: AgentId): Promise<SessionId> {
		const { session, entries } = await transcriptOf(
			this.#ports.agents().conversations,
			parentId,
		);
		if (session.aside === undefined)
			throw new Refusal(SIDE_UNSUPPORTED.message, SIDE_UNSUPPORTED.shown);
		if (
			session.sessionId === undefined ||
			!entries.some((entry) => entry.kind === "user")
		)
			throw new Refusal(SIDE_NOTHING_YET);
		return session.sessionId;
	}

	/** It is drawn in its parent's conversation, and nowhere once that is gone. */
	async #closeWith(sideId: AgentId, parentId: AgentId): Promise<void> {
		for (;;) {
			const mark = this.#ports.moves.mark();
			if (this.#ports.model().agent(sideId) === undefined) {
				this.#ports.ownSessions.close(sideId);
				return;
			}
			const parent = this.#ports.model().agent(parentId);
			if (parent === undefined || isClosing(parent)) {
				this.#ports.ownSessions.close(sideId);
				return;
			}
			await this.#ports.moves.after(mark, [sideId, parentId], LONGEST_TIMER_MS);
		}
	}
}
