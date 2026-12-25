/**
 * An Agent's children: the Agents it starts for a part of its own work
 * (`agent child`), each shown in its conversation as its CLI's own subagents
 * are (`AppModel.parentOf`).
 *
 * A child is one of DevHub's sessions (`orchestrator/ownSessions.ts`), held
 * from its start to its answer: the last words of its conversation once its
 * turn is over, nothing it started works on in the background and nothing is
 * on its way to it (`childReplyOf`). Then it is closed. Its session stays, so
 * its parent goes on with it by asking again (`resume`). It is closed with its
 * parent as well.
 *
 * Its answer goes to the command that asked while that waits, and else to its
 * parent as a message (`tellParent`): the answer of one asked for in the
 * background, and of one whose command was stopped or waited its longest.
 */

import { lineTo } from "../../model/cutText.js";
import type { AppModel } from "../../model/appModel.js";
import type { StartModel } from "../../model/agentModel.js";
import type { Agent } from "../../model/agent.js";
import type {
	AgentId,
	AgentProfileId,
	SessionId,
	WorkspaceId,
} from "../../model/ids.js";
import { isClosing } from "../../model/close.js";
import { atRest } from "../../model/conversationStanding.js";
import { declineQuestions } from "../../model/conversationReadings.js";
import type { Transcript } from "../../model/conversation.js";
import { failureText } from "../../model/failure.js";
import { shortId } from "../../model/idNames.js";
import { injected } from "../../model/injectedTexts.js";
import type { IntentOutcome, UserIntent } from "../../model/intents.js";
import {
	isChildAgent,
	ownSessionMeta,
	PARENT_KEY,
} from "../../model/ownSessions.js";
import { toldLine, turnWordsAfter } from "../../model/turns.js";
import type { AgentMovesPort } from "../agent/agentMoves.js";
import { startOwnSession } from "../orchestrator/ownSessions.js";
import type { AskedAgents } from "./askedAgent.js";
import type { LateServices } from "./lateServices.js";
import type { OwnSessions } from "./ownSessions.js";

/** What an Agent asks a child of its own for. */
export interface ChildRequest {
	readonly parent: Agent;
	readonly workspaceId: WorkspaceId;
	readonly profileId: AgentProfileId;
	/** Absent: the profile's. */
	readonly model?: StartModel;
	/** Absent: the request's first line. */
	readonly name?: string;
	readonly text: string;
	/** An earlier child's session, gone on with. */
	readonly resume?: SessionId;
}

/** What became of a child: its answer, or why there is none. */
export interface ChildAnswer {
	readonly name: string;
	readonly outcome:
		| { readonly kind: "answered"; readonly text: string }
		| { readonly kind: "failed"; readonly why: string };
	/** What it is gone on with by; absent: its CLI had named no session. */
	readonly session?: SessionId;
	/** The profile it ran on, where that is not its parent's. */
	readonly profileId?: AgentProfileId;
}

/** A child at work. */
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
	readonly dispatch: (intent: UserIntent) => Promise<IntentOutcome>;
	readonly moves: AgentMovesPort;
	readonly ownSessions: Pick<OwnSessions, "hold" | "close">;
}

/** The longest name a child is given of what it is asked. */
const NAME_CHARS = 40;

/** A child is waited for until it moves, however long: the longest a timer takes. */
const UNTIL_IT_MOVES_MS = 2 ** 31 - 1;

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
	const { state, dropped, entries } = transcript;
	if (state.phase === "broken")
		return {
			kind: "failed",
			why: `CLI の会話が止まりました (${state.failure.code}: ${state.failure.detail})`,
		};
	if (!atRest(transcript)) return undefined;
	const asked = entries.findLast(
		(entry) =>
			entry.kind === "user" &&
			entry.parent === null &&
			entry.text.includes(line),
	);
	const send = asked?.kind === "user" ? asked.send : undefined;
	const lost = dropped.findLast(
		(one) => asked === undefined || one.send === send,
	);
	if (lost !== undefined)
		return {
			kind: "failed",
			why: `CLI が頼みごとに答えませんでした (${lost.reason})`,
		};
	if (asked === undefined) return undefined;
	const last = entries.findLastIndex(
		(entry) =>
			(entry.kind === "user" || entry.kind === "command") &&
			entry.parent === null,
	);
	const turn = turnWordsAfter(entries, last);
	if (!turn.over) return undefined;
	const text = (turn.text ?? "").trim();
	if (turn.outcome === "completed") return { kind: "answered", text };
	return {
		kind: "failed",
		why: `ターンが最後まで進みませんでした (${turn.outcome ?? "理由は不明"})${text === "" ? "" : `。そこまでの返答:\n${text}`}`,
	};
}

/** `answer` as its parent reads it, with how to go on with the child. */
export function childAnswerSaid(answer: ChildAnswer): string {
	const { name, outcome, session, profileId } = answer;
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
	async start(request: ChildRequest): Promise<Child> {
		const { parent, text } = request;
		const name = request.name ?? nameOf(text);
		const id = await startOwnSession({
			create: () =>
				this.#ports.askForAgent({
					workspaceId: request.workspaceId,
					profileId: request.profileId,
					focus: "none",
					meta: ownSessionMeta("child", parent.id),
					...(request.model === undefined ? {} : { model: request.model }),
					...(request.resume === undefined ? {} : { resume: request.resume }),
				}),
			hold: (child) => {
				this.#ports.ownSessions.hold(child);
			},
			close: (child) => {
				this.#ports.ownSessions.close(child);
			},
			setup: async (child) => {
				await this.#ports.dispatch({
					type: "rename_agent",
					agentId: child,
					name,
				});
				this.#ports.agents().adapter.queueInjection({
					agentId: child,
					text: `${requestLine(child)}\n${injected("child_request", { PARENT: parent.name })}\n\n${text}`,
					origin: "command",
				});
			},
		});
		return {
			id,
			name,
			answer: this.#ended(id, name, request),
		};
	}

	/** `child`'s answer, said to its parent once it is there, for nobody waits for it. */
	tellParent(parent: AgentId, child: Child): void {
		void child.answer.then((answer) => {
			this.#say(parent, answer);
		});
	}

	/**
	 * The children the last run left: DevHub closes them as every session no
	 * call holds, and each one's parent is told, for it waits for an answer.
	 */
	leftByLastRun(): void {
		for (const child of this.#ports.model().agents)
			if (isChildAgent(child.meta)) {
				const parent = this.#ports
					.model()
					.agents.find((one) => one.id === child.meta[PARENT_KEY]);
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

	#say(parent: AgentId, answer: ChildAnswer): void {
		// Closed meanwhile: there is nobody to tell.
		if (this.#ports.model().agent(parent) === undefined) return;
		this.#ports.agents().adapter.queueInjection({
			agentId: parent,
			text: `[子エージェント「${answer.name}」の答え]\n${childAnswerSaid(answer)}`,
			origin: "command",
		});
	}

	/** Its answer, once it is over: closed then. */
	async #ended(
		id: AgentId,
		name: string,
		{ parent }: ChildRequest,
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
		parent: AgentId,
		seen: () => Agent | undefined,
	): Promise<ChildAnswer["outcome"]> {
		const undeclinable = new Set<string>();
		for (;;) {
			const mark = this.#ports.moves.mark();
			const model = this.#ports.model();
			seen();
			const child = model.agent(id);
			if (child === undefined || isClosing(child))
				return { kind: "failed", why: "途中で閉じられました" };
			if (model.agent(parent) === undefined)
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
						request: request.id,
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
			await this.#ports.moves.after(mark, [id, parent], UNTIL_IT_MOVES_MS);
		}
	}
}

/** What a child asked `text` is called, unless it is named: its first line. */
function nameOf(text: string): string {
	return lineTo(toldLine(text), NAME_CHARS);
}

function answerOf(
	child: Agent | undefined,
	name: string,
	parent: Agent,
	outcome: ChildAnswer["outcome"],
): ChildAnswer {
	const session = child?.session;
	const profileId = child?.profile.id;
	return {
		name,
		outcome,
		...(session === undefined ? {} : { session }),
		...(profileId === undefined || profileId === parent.profile.id
			? {}
			: { profileId }),
	};
}
