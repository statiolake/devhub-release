/**
 * An Agent's children: the Agents it starts for a part of its own work (`agent
 * child`; `docs/agent-gui.md`, "An Agent's children"), from each one's start to
 * its answer.
 */

import { LONGEST_TIMER_MS } from "../../model/clock.js";
import { lineTo, NAME_CHARS } from "../../model/cutText.js";
import type { AppModel } from "../../model/appModel.js";
import type { Agent } from "../../model/agent.js";
import type { AgentId, AgentProfileId, SessionId } from "../../model/ids.js";
import { isClosing } from "../../model/close.js";
import { atRest } from "../../model/conversationStanding.js";
import { declineQuestions } from "../../model/conversationReadings.js";
import {
	type Transcript,
	type UserEntry,
	type RequestId,
} from "../../model/conversation.js";
import { failureText } from "../../model/failure.js";
import { shortId } from "../../model/idNames.js";
import { injected } from "../../model/injectedTexts.js";
import { isChildAgent, ownSessionMeta } from "../../model/ownSessions.js";
import {
	isTopMessage,
	toldLine,
	turnWordsAfter,
	isToldLine,
	noAnswer,
} from "../../model/turns.js";
import type { AgentMovesPort } from "../agent/agentMoves.js";
import { startOwnSession } from "../orchestrator/ownSessions.js";
import type { AskedAgents, AskForAgent } from "./askedAgent.js";
import type { LateServices } from "./lateServices.js";
import type { OwnSessions } from "./ownSessions.js";
import type { Operations } from "./operations.js";

/** What an Agent asks a child of its own for; `resume`: an earlier child's session, gone on with; no `name`: the request's first line. */
export interface ChildAgentRequest
	extends Pick<
		AskForAgent,
		"workspaceId" | "profileId" | "model" | "effort" | "resume" | "name"
	> {
	readonly parent: Agent;
	readonly text: string;
}

export interface ChildAnswer {
	readonly name: string;
	readonly outcome:
		| { readonly kind: "answered"; readonly text: string }
		| { readonly kind: "failed"; readonly why: string };
	/** What it is gone on with by; absent: its CLI had named no session. */
	readonly sessionId?: SessionId;
	/** The profile it ran on, where that is not its parent's. */
	readonly profileId?: AgentProfileId;
}

export interface Child {
	readonly id: AgentId;
	readonly name: string;
	/** Settles once the child is over; never refused. */
	readonly answer: Promise<ChildAnswer>;
}

export interface ChildAgentsPorts {
	readonly model: () => AppModel;
	readonly agents: () => Pick<
		LateServices["agents"],
		"adapter" | "conversations"
	>;
	readonly askForAgent: AskedAgents["ask"];
	readonly dispatch: Operations["dispatch"];
	readonly moves: AgentMovesPort;
	readonly ownSessions: Pick<OwnSessions, "hold" | "close">;
}

/** A child is waited for until it moves, however long. */
const UNTIL_IT_MOVES_MS = LONGEST_TIMER_MS;

/** The line a child's request starts with, by which its turn is found: each child's its own. */
function requestLine(id: AgentId): string {
	return `[子エージェント ${shortId(id)} への頼み]`;
}

/**
 * What a child's conversation says of the request that starts with `line`:
 * its answer, that there will be none, or neither yet (undefined). The
 * person may talk to it, and its parent send it more: the answer is that of
 * the last turn, whoever's words it took.
 */
export function childReplyOf(
	transcript: Transcript,
	line: string,
): ChildAnswer["outcome"] | undefined {
	const { state, entries } = transcript;
	if (state.kind !== "broken" && !atRest(transcript)) return undefined;
	const asked = entries.findLast((entry): entry is UserEntry =>
		isToldLine(entry, line),
	);
	const last = entries.findLastIndex(isTopMessage);
	const turn = asked === undefined ? undefined : turnWordsAfter(entries, last);
	const text = (turn?.text ?? "").trim();
	const none = noAnswer(transcript, asked, turn);
	if (none !== undefined)
		return {
			kind: "failed",
			why: `${none.shown}${text === "" ? "" : `。そこまでの返答:\n${text}`}`,
		};
	return turn?.over === true ? { kind: "answered", text } : undefined;
}

/** `answer` as its parent reads it, with how to go on with the child. */
export function childAnswerSaid(answer: ChildAnswer): string {
	const { name, outcome, sessionId: session, profileId } = answer;
	const said =
		outcome.kind === "answered"
			? outcome.text === ""
				? `子エージェント「${name}」は何も答えずに番を終えました。`
				: outcome.text
			: `子エージェント「${name}」から答えを得られませんでした: ${outcome.why}`;
	return session === undefined
		? said
		: `${said}\n\n${injected("child_closed", {
				NAME: name,
				GO_ON: `--resume ${session}${profileId === undefined ? "" : ` --profile ${profileId}`}`,
			})}`;
}

export class ChildAgents {
	readonly #ports: ChildAgentsPorts;

	constructor(ports: ChildAgentsPorts) {
		this.#ports = ports;
	}

	/**
	 * Start a child and give it what it is asked: at work once this answers.
	 * Refused, and closed if it was made, when it did not start.
	 */
	async start(request: ChildAgentRequest): Promise<Child> {
		const { parent, text } = request;
		const name = request.name ?? nameOf(text);
		const id = await startOwnSession(
			{
				create: () =>
					this.#ports.askForAgent({
						workspaceId: request.workspaceId,
						profileId: request.profileId,
						focus: "none",
						meta: ownSessionMeta("child", parent.id),
						...(request.model === undefined ? {} : { model: request.model }),
						...(request.effort === undefined ? {} : { effort: request.effort }),
						...(request.resume === undefined ? {} : { resume: request.resume }),
					}),
				ownSessions: this.#ports.ownSessions,
				dispatch: this.#ports.dispatch,
				queueInjection: (words) =>
					this.#ports.agents().adapter.queueInjection(words),
			},
			{
				name,
				first: (child) => ({
					text: `${requestLine(child)}\n${injected("child_request", { PARENT: parent.name })}\n\n${text}`,
					origin: "command",
				}),
			},
		);
		return {
			id,
			name,
			answer: this.#ended(id, name, request),
		};
	}

	/** `child`'s answer, said to its parent once it is there, for nobody waits for it. */
	tellParent(parentId: AgentId, child: Child): void {
		void child.answer.then((answer) => {
			this.#say(parentId, answer);
		});
	}

	/**
	 * The children the last run left: DevHub closes them as every session no
	 * call holds, and each one's parent is told, for it waits for an answer.
	 */
	leftByLastRun(): void {
		for (const child of this.#ports.model().agents)
			if (isChildAgent(child.meta)) {
				const parent = this.#ports.model().namedParent(child);
				if (parent !== undefined)
					this.#say(
						parent.id,
						answerOf(child, child.name, parent, {
							kind: "failed",
							why: "DevHub が再起動したため、途中で止まりました",
						}),
					);
			}
	}

	#say(parentId: AgentId, answer: ChildAnswer): void {
		// Closed meanwhile: there is nobody to tell.
		if (this.#ports.model().agent(parentId) === undefined) return;
		this.#ports.agents().adapter.queueInjection({
			agentId: parentId,
			text: `[子エージェント「${answer.name}」の答え]\n${childAnswerSaid(answer)}`,
			origin: "command",
		});
	}

	async #ended(
		id: AgentId,
		name: string,
		{ parent }: ChildAgentRequest,
	): Promise<ChildAnswer> {
		let last = this.#ports.model().agent(id);
		const seen = () => (last = this.#ports.model().agent(id) ?? last);
		let outcome: ChildAnswer["outcome"];
		try {
			outcome = await this.#outcome(id, parent.id, seen);
		} catch (error) {
			outcome = { kind: "failed", why: failureText(error) };
		}
		seen();
		this.#ports.ownSessions.close(id);
		return answerOf(last, name, parent, outcome);
	}

	async #outcome(
		id: AgentId,
		parentId: AgentId,
		seen: () => Agent | undefined,
	): Promise<ChildAnswer["outcome"]> {
		const undeclinable = new Set<RequestId>();
		for (;;) {
			const mark = this.#ports.moves.mark();
			const model = this.#ports.model();
			seen();
			const child = model.agent(id);
			if (child === undefined || isClosing(child))
				return { kind: "failed", why: "途中で閉じられました" };
			if (model.agent(parentId) === undefined)
				return { kind: "failed", why: "親エージェントが閉じられました" };
			const conversation = await this.#ports.agents().conversations.of(id);
			const { transcript } = await conversation.snapshot();
			const reply = childReplyOf(transcript, requestLine(id));
			if (reply !== undefined) return reply;
			// Its questions are its parent's to answer, not the person's: declined
			// at once, saying so. One that cannot be is left to the person, in its
			// parent's conversation, as its permissions are.
			for (const request of transcript.requests) {
				const answer = undeclinable.has(request.id)
					? undefined
					: declineQuestions(request, injected("child_question"));
				if (answer === undefined) continue;
				undeclinable.add(request.id);
				model.declineAgentQuestion(id, request.id);
				try {
					await conversation.command({
						kind: "answer",
						requestId: request.id,
						answer,
					});
				} catch (error) {
					console.warn(
						`[devhub] child ${shortId(id)}'s question ${request.id} could not be declined (${failureText(error)}): left to the person`,
					);
				} finally {
					model.declineAgentQuestion(id, undefined);
				}
			}
			await this.#ports.moves.after(mark, [id, parentId], UNTIL_IT_MOVES_MS);
		}
	}
}

function nameOf(text: string): string {
	return lineTo(toldLine(text), NAME_CHARS);
}

function answerOf(
	child: Agent | undefined,
	name: string,
	parent: Agent,
	outcome: ChildAnswer["outcome"],
): ChildAnswer {
	const sessionId = child?.session;
	const profileId = child?.profile.id;
	return {
		name,
		outcome,
		...(sessionId === undefined ? {} : { sessionId }),
		...(profileId === undefined || profileId === parent.profile.id
			? {}
			: { profileId }),
	};
}
