/**
 * The answer to an escalation (`docs/orchestrator.md`, "The person's answer,
 * and the leader's"): what DevHub does by rule on it, and to whom the rest
 * goes.
 */

import { ON_TRACKING, PROXY_RELEASE } from "../../model/ruleCards.js";
import type { OrchestratorLoop } from "./orchestratorLoop.js";
import type { AnsweredEscalation } from "../../model/escalationRules.js";
import { subjectKey } from "../../model/subject.js";
import { marksText } from "../../model/condition.js";
import { profilesFor } from "../../model/orchestratorPurposes.js";
import { shortCommit } from "../../model/github.js";
import type { Ledger } from "./ledger.js";
import type { EscalationId } from "../../model/ids.js";
import { taskMark } from "../../model/orchestrationNumbers.js";
import { escalationRef } from "../../model/raised.js";
import type { PlanReview } from "./planReview.js";
import type { TaskEndings } from "./taskEndings.js";
import { answeredWords, decidedWords } from "./memberMessages.js";
import { reasonOf } from "../../model/failure.js";
import type { PictureUpload } from "../../ipc/orchestrator.js";
import { EscalationError } from "../../model/escalationChecks.js";
import { DONE_YES, SUPPRESS_YES } from "../../model/escalationKinds.js";
import type { Task, AnswerDelivery } from "../../model/tasks.js";
import type { TaskStore } from "./taskStore.js";
import {
	escalationState,
	leaderTurnAnswerRefusal,
	isOpen,
	isPending,
	specialOf,
	toLeader,
	picturesUnread,
	wordsBesidePictures,
	type Escalation,
	type EscalationAnsweredBy,
	LISTED_WITHOUT_NARROWING,
	pressedOf,
	type OtherEscalation,
} from "../../model/escalations.js";
import { passedWords, relatedMessage } from "./eventWords.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { TaskCards } from "./taskCards.js";
import type { MemberStops } from "./memberStops.js";
import type { LeaderTurns } from "./leaderTurns.js";
import {
	checkPlacedPictures,
	placedPictures,
	type MemberWords,
} from "./memberWords.js";
import type { LeaderMemory } from "./leaderMemoryKeeper.js";
import type { CliAsks, PressedChoice } from "./cliAsks.js";
import type { Escalations } from "./escalations.js";
import type { AnswerCopies } from "./answerCopies.js";
import { answersEscalation } from "./events.js";
import { cannotTake, PERMISSION_ASKED } from "../../model/requestChoices.js";

const CLOSE_BY_MASTER = `マスターの「${DONE_YES}」`;

const optionOf = ({ answer }: Escalation) =>
	answer?.option === undefined ? {} : { option: answer.option };

export interface AnswersPorts
	extends Pick<OrchestratorLoop, "now" | "leader" | "observe"> {
	readonly ledger: Ledger;
	readonly host: Pick<
		OrchestratorServicePorts,
		"log" | "relatedEscalations" | "settings"
	>;
	readonly store: Pick<
		TaskStore,
		| "escalationMark"
		| "taskMark"
		| "answer"
		| "approve"
		| "escalation"
		| "escalations"
		| "mute"
		| "oweAnswer"
		| "requireEscalation"
		| "requireTask"
		| "task"
		| "transaction"
	>;
	readonly cards: TaskCards;
	readonly memory: LeaderMemory;
	readonly cliAsks: CliAsks;
	readonly escalations: Escalations;
	readonly copies: AnswerCopies;
	readonly leaderTurns: LeaderTurns;
	readonly reviews: PlanReview;
	readonly stops: MemberStops;
	readonly memberWords: MemberWords;
	readonly endings: TaskEndings;
}

interface RelatedToPick {
	readonly text: string;
	readonly candidates: readonly OtherEscalation[];
}

/** The person's answer, and the leader's in their place. */
export class Answers {
	constructor(private readonly ports: AnswersPorts) {}

	/**
	 * The person's answer, from the window: given now, to what stands now, and
	 * never waits on a read. An answer to one already closed changes nothing and
	 * tells nothing.
	 *
	 * Closing it, recording the decision and telling who acts on it are one
	 * synchronous step: nothing is awaited once it is closed, so a restart cannot
	 * lose the answer, and one `transaction`, so the store's listeners first look
	 * once the answer is recorded and on its way — never at a question closed with
	 * no answer.
	 */
	async give(
		id: EscalationId,
		markdown: string,
		choice?: string,
		/** Kept in its folder, for the leader. */
		pictures: readonly PictureUpload[] = [],
	): Promise<Escalation | undefined> {
		checkPlacedPictures(markdown, pictures);
		const before = this.ports.store.escalation(id);
		const wasPending = before !== undefined && isPending(before);
		const { escalation, observe, narrow, prompt } =
			this.ports.store.transaction(() =>
				this.#answerNow(id, markdown, choice, pictures),
			);
		// A permission prompt's button: to its CLI at once.
		if (prompt !== undefined)
			this.ports.cliAsks.passPrompt(id, prompt.pressed, prompt.words);
		// While the wait it was raised on stands (answered again, nothing happens
		// twice).
		const special =
			escalation.answer === undefined
				? undefined
				: specialOf(escalation, pressedOf(escalation.answer));
		if (escalation.agentId !== undefined && special === "reopen")
			void this.ports.stops
				.reopen(escalation.agentId, escalation.taskId)
				.catch((error: unknown) => {
					this.ports.ledger.startFailed(
						escalation.taskId,
						"reopen",
						reasonOf(error),
					);
					this.ports.observe();
				});
		// Declines the ask it was raised on, with the person's words: the member goes
		// on at once, never left waiting on a request nobody shows.
		if (wasPending && escalation.answer !== undefined) {
			this.ports.cliAsks.declineHandover(escalation);
			this.ports.cliAsks.declineCredential(escalation);
		}
		if (observe) this.ports.observe();
		// Not awaited: the answer is closed, recorded and sent already.
		if (narrow !== undefined) void this.#sendRelated(escalation, narrow);
		if (wasPending) this.ports.memory.learnFrom(escalation);
		return escalation;
	}

	/** In its transaction. `observe`: recheck what can run. */
	#answerNow(
		id: EscalationId,
		markdown: string,
		choice: string | undefined,
		pictures: readonly PictureUpload[],
	): {
		readonly escalation: Escalation;
		readonly observe: boolean;
		/** On a CLI's permission prompt, and the words beside it. */
		readonly prompt?: {
			readonly pressed: PressedChoice;
			readonly words: string;
		};
		/** The related ones are to be picked and sent after it. */
		readonly narrow?: RelatedToPick;
	} {
		const { escalation: answered, outcome } = this.#answerIn(
			id,
			markdown,
			choice,
		);
		if (outcome.kind === "unchanged")
			return { escalation: answered, observe: false };
		// As the escalation keeps them.
		const answerText = answered.answer?.markdown ?? markdown;
		const pressed = pressedOf(answered.answer ?? { markdown });
		const effect =
			outcome.kind === "accepted" ? specialOf(answered, pressed) : undefined;
		const names = pictures.map((one) => one.name);
		const words = wordsBesidePictures(answerText, names);
		const chosen = this.ports.cliAsks.pressedChoice(answered);
		const prompt =
			chosen === undefined
				? undefined
				: {
						pressed: chosen,
						words: words.trim() === pressed ? "" : words.trim(),
					};
		// Whether a leader has anything to act on (`toLeader`); of a permission
		// prompt's button, only what the CLI does not take with it (words beside a
		// choice that takes none, pictures).
		const told =
			prompt === undefined
				? toLeader(
						answered.kind,
						{
							...optionOf(answered),
							markdown: words,
						},
						effect !== undefined,
					)
				: pictures.length > 0 ||
					cannotTake(prompt.pressed.choice, prompt.words || undefined);
		if (!told && prompt === undefined)
			this.ports.host.log(
				`[devhub] ${escalationRef(answered.number)}: 「${pressed}」 alone, with no words: DevHub's rule is all of it, no leader is told`,
			);
		const found = this.ports.store.task(answered.taskId);
		const task = found?.tracking === true ? undefined : found;
		// On a tracking task, the answer is the main leader's to act on: with
		// none, nobody would read it — refused, and the transaction puts the
		// answer back.
		if (
			task === undefined &&
			(prompt === undefined || told) &&
			this.ports.leader() === undefined
		)
			throw new EscalationError(
				`${this.ports.store.escalationMark(id)} は${ON_TRACKING}: いまメインリーダーがいない。メインリーダーを起こしてから答える。`,
			);
		// Refused before anything is kept (the transaction puts the answer back).
		const unread =
			effect === undefined || prompt !== undefined
				? undefined
				: picturesUnread(
						answered.kind,
						{ option: pressed, markdown: words },
						names,
					);
		if (unread !== undefined) throw new EscalationError(unread);
		this.ports.reviews.personActed();
		// A permission prompt's button the CLI takes whole: the main leader is
		// told, and has nothing to do.
		if (prompt !== undefined && !told) {
			this.ports.copies.tellAnswered(
				answered.id,
				answered.taskId,
				[
					{
						text: answerText,
						option: prompt.pressed.choice.label,
					},
				],
				`メンバーの${PERMISSION_ASKED}への答えです。DevHub がもうエージェントの CLI に渡しました。渡す必要はありません。`,
			);
			return { escalation: answered, observe: true, prompt };
		}
		// The answer still goes to the leader (below).
		if (effect === "approve" && task !== undefined)
			this.#recordApproval(answered, task);
		if (effect === "suppress" && task !== undefined)
			this.#recordSuppression(answered, task);
		// Closed at once, by rule.
		if (effect === "close" && task !== undefined) {
			if (told)
				this.ports.copies.tellAnswered(
					answered.id,
					task.id,
					[
						{
							text: answerText,
							...optionOf(answered),
						},
					],
					`${taskMark(task.number)} の完了の報告への答えです。DevHub が規則どおりタスクを閉じます。`,
				);
			// Decided with the answer, in its transaction: the pass (`observe`, below)
			// closes it.
			this.ports.endings.decideEnd(task, "完了", { why: CLOSE_BY_MASTER });
			this.ports.host.log(
				`[task.done] ${escalationRef(answered.number)}: the person's 「${DONE_YES}」: ${taskMark(task.number)} is closed`,
			);
			return { escalation: answered, observe: true };
		}
		// A member's own escalation, while it still holds the task: a yes, or one of
		// its own choices, with no words beside it goes to the member as the person's
		// instruction. Words are sifted first (`AnswerSifting`): they are a leader's
		// only where they object or teach.
		const members =
			told &&
			task !== undefined &&
			prompt === undefined &&
			answered.origin === "member" &&
			answered.condition === undefined &&
			this.ports.memberWords.holds(task.id, answered.agentId);
		if (
			members &&
			pictures.length === 0 &&
			(effect !== undefined ||
				(answered.kind === "question" &&
					answered.question.options?.includes(pressed.trim()) === true)) &&
			(words.trim() === "" || words.trim() === pressed.trim())
		) {
			this.ports.memberWords.words(
				task.id,
				"person",
				answeredWords(answered, [{ text: "", option: pressed.trim() }]),
			);
			this.ports.host.log(
				`[devhub] ${escalationRef(answered.number)} answered by the person with 「${pressed}」 alone: for the member (${taskMark(task.number)}'s instruction)`,
			);
			return { escalation: answered, observe: true };
		}
		// Words may settle others; a button settles no other question by itself.
		const open = this.#otherEscalations(answered);
		const narrow =
			!members && open !== undefined && this.#narrows(open)
				? {
						text: answerText,
						candidates: open,
					}
				: undefined;
		const others = narrow === undefined ? open : undefined;
		// Beside its question's attachments: the event holds their paths, and goes
		// wherever the answer waits.
		const kept = this.ports.memberWords.keepPictures(
			{ kind: "escalation", number: answered.number },
			`answer-${String(this.ports.now())}`,
			pictures,
		);
		// Kept as facts: the event is made of them when it goes, the task's agents as
		// they are then — the contact agent alone when it runs, else the task's that
		// run.
		const answer: AnswerDelivery = {
			escalationId: answered.id,
			number: answered.number,
			at: this.ports.now(),
			title: answered.title,
			...(answered.agentId === undefined
				? {}
				: { contactId: answered.agentId }),
			answers: [
				{
					// Each picture where the words place it, pointed at its copy.
					text: placedPictures(answerText, pictures, kept),
					...optionOf(answered),
					...(kept.length === 0 ? {} : { pictures: kept }),
				},
			],
			...(prompt === undefined ? {} : { passed: prompt.pressed.choice.label }),
			...(prompt === undefined &&
			outcome.kind === "accepted" &&
			answered.recommendation !== undefined
				? {
						accepted: { recommendation: answered.recommendation.text },
					}
				: {}),
			...(others === undefined ? {} : { others }),
			...(narrow === undefined ? {} : { othersFollow: true as const }),
			...(members ? { sifting: true as const } : {}),
		};
		// About an open task, given by the loop to a leader turn about it, once
		// sifted where a member asked.
		if (told && task === undefined) this.#toMainLeader(answered, answer);
		else if (told && task !== undefined) {
			// After any answer before it still on its way: each goes, in order.
			this.ports.store.oweAnswer(task.id, answer);
			this.ports.host.log(
				`[devhub] ${escalationRef(answered.number)} answered by the person: ${members ? "to be sifted" : `for the leader (${taskMark(task.number)}'s escalation_answer)`}`,
			);
		}
		return {
			escalation: answered,
			observe: true,
			...(narrow === undefined ? {} : { narrow }),
			...(prompt === undefined ? {} : { prompt }),
		};
	}

	/**
	 * On a tracking task: a record, saying what it was about. No main leader:
	 * logged.
	 */
	#toMainLeader(answered: Escalation, answer: AnswerDelivery): void {
		const about = [
			`${this.ports.store.taskMark(answered.taskId)} (追跡用タスク)`,
			...(answered.condition === undefined
				? []
				: [
						`${answered.condition.kind} ${subjectKey(answered.condition.subject)} ${marksText(answered.condition)}`,
					]),
		].join("、");
		if (this.ports.leader() === undefined) {
			this.ports.host.log(
				`[devhub] ${escalationRef(answered.number)} answered by the person: no main leader to take it`,
			);
			return;
		}
		this.ports.copies.tellAnswered(
			answered.id,
			answered.taskId,
			answer.answers,
			`${ON_TRACKING} (メインリーダー: あなた)${about === "" ? "" : ` (${about})`}。${answer.passed === undefined ? "CLI の確認や質問なら agent answer で答えます。" : passedWords(answer.passed)}`,
		);
		this.ports.host.log(
			`[devhub] ${escalationRef(answered.number)} answered by the person: for the main leader`,
		);
	}

	/**
	 * Logged with the pull request's head as last read: what stood when the person
	 * said it.
	 */
	#recordApproval(answered: Escalation, task: Task): void {
		const step = answered.step;
		if (step === undefined) return;
		this.ports.store.approve(task.id, step, {
			escalationId: answered.id,
			at: this.ports.now(),
		});
		const head = this.ports.cards.taskPull(task)?.head;
		this.ports.host.log(
			`[proceed] ${taskMark(task.number)}: the person let it proceed to the step "${step}" (${escalationRef(answered.number)}${head === undefined ? "" : `, head ${shortCommit(head)}`})`,
		);
	}

	#recordSuppression(answered: Escalation, task: Task): void {
		const asked = answered.suppress;
		if (asked === undefined) return;
		this.ports.store.mute(task.id, {
			...asked,
			by: { kind: "escalation", id: answered.id },
			at: this.ports.now(),
		});
		this.ports.host.log(
			`[suppress] ${taskMark(task.number)}: the person muted ${asked.event} on ${asked.cardId ?? "every card"} (${escalationRef(answered.number)})`,
		);
	}

	#closedAlready(id: EscalationId): AnsweredEscalation {
		const closed = this.ports.store.requireEscalation(id);
		return {
			escalation: closed,
			outcome: { kind: "unchanged", state: escalationState(closed) },
		};
	}

	/**
	 * Where the escalation is closed and gone (only ids below the counter were
	 * ever given), refused as closed.
	 */
	#answerIn(
		id: EscalationId,
		markdown: string,
		choice?: string,
	): AnsweredEscalation {
		const asked = this.ports.store.escalation(id);
		// Withdrawn meanwhile: the person's words would go nowhere — refused, saying
		// so, never dropped. One answered already (a second press) is unchanged.
		const withdrawn = (asked ?? this.ports.store.requireEscalation(id))
			.withdrawn;
		if (withdrawn !== undefined)
			throw new EscalationError(
				`${this.ports.store.escalationMark(id)} は取り下げられた (${withdrawn.note ?? "取り下げ"}): 答えは送っていない。まだ要るなら、タスクで指示する。`,
			);
		if (asked === undefined) return this.#closedAlready(id);
		return this.ports.store.answer(id, markdown, this.ports.now(), choice);
	}

	/**
	 * The leader answers an open question for the person (`escalation screen N
	 * answer`): only one waiting for screening (`leaderTurnAnswerRefusal`) —
	 * enforced here, not only in the charter. No `person.answered` is dispatched:
	 * the session that answered is the one acting on it.
	 */
	async answerFor(
		id: EscalationId,
		markdown: string,
		by: Omit<EscalationAnsweredBy, "undo"> & {
			/** The leader's words for the member (`--text`). */
			readonly text?: string;
		},
	): Promise<AnsweredEscalation & { readonly told: boolean }> {
		const asked = this.ports.store.escalation(id);
		// Closed and gone: an answer late or twice changes nothing.
		if (asked === undefined) return { ...this.#closedAlready(id), told: false };
		this.ports.escalations.checkNotTyping(id);
		const refusal = leaderTurnAnswerRefusal(asked);
		if (refusal !== undefined) throw new EscalationError(refusal);
		// Muting DevHub's news is the person's alone: the leader may answer it
		// otherwise (which ends the hold) or release it, never mute.
		if (specialOf(asked, markdown) === "suppress")
			throw new EscalationError(
				`${this.ports.store.escalationMark(id)} の「${SUPPRESS_YES}」はマスターだけが選べます。DevHub の知らせを止めるかはマスターが決めます。ほかの答えで代理回答するか、マスターに回してください (escalation screen ${String(asked.number)} ${PROXY_RELEASE})。`,
			);
		const undo = asked.recommendation?.undo;
		const { escalation: answered, outcome } = this.ports.store.answer(
			id,
			markdown,
			this.ports.now(),
			undefined,
			{
				agentId: by.agentId,
				reason: by.reason.trim(),
				...(undo === undefined ? {} : { undo }),
			},
		);
		if (outcome.kind === "unchanged")
			return { escalation: answered, outcome, told: false };
		// Its `--text`, or, for a member's report it decided, the decision: the
		// task's instruction. A rule kind answered with no words tells the member
		// nothing.
		const words = by.text?.trim();
		const taskId = answered.taskId;
		const said =
			this.ports.store.requireTask(taskId).tracking === true
				? undefined // On a tracking task: no member to tell.
				: words !== undefined && words !== ""
					? words
					: answered.agentId !== undefined && answered.agentId !== by.agentId
						? decidedWords(
								answered,
								outcome.kind === "accepted"
									? (asked.recommendation?.text ?? markdown)
									: markdown,
								by.reason.trim(),
							)
						: undefined;
		if (said !== undefined)
			this.ports.memberWords.words(taskId, "leader", said);
		this.ports.observe();
		return { escalation: answered, outcome, told: said !== undefined };
	}

	/** What an answer's leader turn is told of, to apply the same decision to. */
	#otherEscalations(
		answered: Escalation,
	): readonly OtherEscalation[] | undefined {
		const all = this.ports.store
			.escalations()
			.filter((one) => one.id !== answered.id && isOpen(one))
			.map((one) => ({
				id: one.id,
				number: one.number,
				taskId: one.taskId,
				taskNumber: this.ports.store.requireTask(one.taskId).number,
				title: one.title,
			}));
		return all.length === 0 ? undefined : all;
	}

	/**
	 * Too many to list as they are, and a `quick_text` profile can pick from them.
	 * Never on its fallbacks.
	 */
	#narrows(open: readonly OtherEscalation[]): boolean {
		return (
			open.length > LISTED_WITHOUT_NARROWING &&
			this.ports.leader() !== undefined &&
			profilesFor(this.ports.host.settings().purposes, "quick_text").length > 0
		);
	}

	/**
	 * Picked, and sent after the answer: to its leader turn, else the router.
	 * None: nothing is sent. The pick failing: every one.
	 */
	async #sendRelated(
		answered: Escalation,
		{ text, candidates }: RelatedToPick,
	): Promise<void> {
		const picked = await this.ports.host
			.relatedEscalations(
				{ number: answered.number, title: answered.title, text },
				candidates,
			)
			.catch(() => undefined);
		// Closed while it was being picked: nothing to say of it.
		const open = new Set(
			this.ports.store
				.escalations()
				.filter(isOpen)
				.map((one) => one.id),
		);
		const related = candidates.filter(
			(one) => open.has(one.id) && (picked?.includes(one.id) ?? true),
		);
		const router = this.ports.leader();
		if (related.length === 0) return;
		const message = relatedMessage(answered.number, related);
		if (this.ports.leaderTurns.forks.followUp(answered.id, message)) return;
		if (router !== undefined)
			this.ports.memory.deliver(router, { text: message });
	}

	/**
	 * Oldest first; those still being sifted (`AnswerDelivery.sifting`) among
	 * them.
	 */
	answersDue(task: Task): NonNullable<Task["escalationAnswers"]> {
		return (task.escalationAnswers ?? []).filter(
			(one) =>
				!this.ports.leaderTurns.forks.carrying((event) =>
					answersEscalation(event, one.escalationId),
				),
		);
	}
}
