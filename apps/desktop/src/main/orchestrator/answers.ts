/**
 * The answer to an escalation (`docs/orchestrator.md`, "The person's answer,
 * and the leader's"): what DevHub does by rule on it, and to whom the rest
 * goes.
 */

import { type AgentId } from "../../model/ids.js";
import type { Ledger } from "./ledger.js";
import { taskMark, type EscalationId } from "../../model/orchestrationIds.js";
import { escalationRef } from "../../model/raised.js";
import type { PlanReview } from "./planReview.js";
import type { TaskEndings } from "./taskEndings.js";
import { answeredWords, decidedWords } from "./memberMessages.js";
import { reasonOf } from "../../model/failure.js";
import type { PictureUpload } from "../../ipc/orchestrator.js";
import { EscalationError } from "../../model/escalationChecks.js";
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
} from "../../model/escalations.js";
import { DONE_YES, SUPPRESS_YES } from "../../model/escalationKinds.js";
import type { Task, AnswerDelivery } from "../../model/tasks.js";
import type { AnswerOutcome } from "../../model/escalationRules.js";
import type { TaskStore } from "./taskStore.js";
import type { OtherEscalation } from "../../model/escalations.js";
import { passedWords, relatedMessage } from "./eventWords.js";
import { checkPlacedPictures, placedPictures } from "./memberWords.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { TaskCards } from "./taskCards.js";
import type { MemberStops } from "./memberStops.js";
import type { LeaderTurns } from "./leaderTurns.js";
import type { MemberWords } from "./memberWords.js";
import type { LeaderMemory } from "./leaderMemoryKeeper.js";
import type { CliAsks, PressedChoice } from "./cliAsks.js";
import type { Escalations } from "./escalations.js";
import type { AnswerCopies } from "./answerCopies.js";

/** Why a task closed on the master's 「完了」 on its `done`. */
const CLOSE_BY_MASTER = "マスターの「完了」";

/**
 * Up to this many other open escalations are listed with an answer as they
 * are: past it, listing them all costs the leader turn more than a `quick_text`
 * run to pick from them.
 */
export const LISTED_WITHOUT_NARROWING = 5;

export interface AnswersPorts {
	readonly ledger: Ledger;
	/** What the service was handed. */
	readonly host: Pick<
		OrchestratorServicePorts,
		"log" | "relatedEscalations" | "settings" | "acknowledged"
	>;
	readonly store: Pick<
		TaskStore,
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
	readonly now: () => number;
	readonly cards: TaskCards;
	readonly memory: LeaderMemory;
	readonly cliAsks: CliAsks;
	readonly escalations: Escalations;
	readonly copies: AnswerCopies;
	readonly leaderTurns: LeaderTurns;
	/** The main leader, when there is one. */
	readonly leader: () => AgentId | undefined;
	readonly reviews: PlanReview;
	readonly stops: MemberStops;
	readonly memberWords: MemberWords;
	readonly endings: TaskEndings;
	readonly observe: () => void;
}

/** The person's answer, and the leader's in their place: closed, recorded and on its way in one step. */
export class Answers {
	constructor(private readonly ports: AnswersPorts) {}

	/**
	 * The person's answer, from the window: given now, to what stands now,
	 * so it is never checked against what stood when the question was
	 * asked, and never waits on a read. A special button is carried out by
	 * rule; words are the leader's to act on, told as `person.answered`. An
	 * answer to one already closed changes nothing and tells nothing
	 * (`escalationRules.ts`).
	 *
	 * Closing it, recording the decision and telling who acts on it are one
	 * synchronous step: nothing is awaited once it is closed, so a restart
	 * cannot lose the answer, and one `transaction`, so the store's listeners
	 * (the invariant's rule-kind conditions) first look once the answer is
	 * recorded and on its way — never at a question closed with no answer.
	 */
	async give(
		id: EscalationId,
		markdown: string,
		choice?: string,
		/** The person's pictures with it: kept in its folder, for the leader. */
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
		// 「閉じて開き直す」 on a `usage_limit`: by rule, while the wait it
		// was raised on stands (answered again, nothing happens twice).
		const special =
			escalation.answer === undefined
				? undefined
				: specialOf(
						escalation,
						escalation.answer.option ?? escalation.answer.markdown,
					);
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
		// Any answer to a `browser_handover` declines the ask it was raised
		// on, with the person's words: the member goes on at once, never
		// left waiting on a request nobody shows.
		if (wasPending && escalation.answer !== undefined)
			this.ports.cliAsks.declineHandover(escalation);
		if (wasPending && escalation.answer !== undefined)
			this.ports.cliAsks.declineCredential(escalation);
		if (observe) this.ports.observe();
		// Not awaited: the answer is closed, recorded and sent already.
		if (narrow !== undefined) void this.#sendRelated(escalation, narrow);
		if (wasPending) this.ports.memory.learnFrom(escalation);
		return escalation;
	}

	/** `answer`, in its transaction. `observe`: recheck what can run. */
	#answerNow(
		id: EscalationId,
		markdown: string,
		choice: string | undefined,
		pictures: readonly PictureUpload[],
	): {
		readonly escalation: Escalation;
		readonly observe: boolean;
		/** The button pressed on a CLI's permission prompt, and the words beside it. */
		readonly prompt?: {
			readonly pressed: PressedChoice;
			readonly words: string;
		};
		/** The related ones are to be picked and sent after it. */
		readonly narrow?: {
			readonly text: string;
			readonly candidates: readonly OtherEscalation[];
		};
	} {
		const { escalation: answered, outcome } = this.#answerIn(
			id,
			markdown,
			choice,
		);
		if (outcome.kind === "unchanged")
			return { escalation: answered, observe: false };
		// The special button pressed: what DevHub does by rule on it
		// (`KindCard.specials`); undefined: the answer is words.
		const pressed =
			answered.answer?.option ?? answered.answer?.markdown ?? markdown;
		const effect =
			outcome.kind === "accepted" ? specialOf(answered, pressed) : undefined;
		const names = pictures.map((one) => one.name);
		const words = wordsBesidePictures(
			answered.answer?.markdown ?? markdown,
			names,
		);
		const chosen = this.ports.cliAsks.pressedChoice(answered);
		const prompt =
			chosen === undefined
				? undefined
				: {
						pressed: chosen,
						words: words.trim() === pressed ? "" : words.trim(),
					};
		// Whether a leader has anything to act on: of a permission prompt's
		// button, only what the CLI does not take with it (words beside a
		// choice that takes none, pictures); else `toLeader`: a special
		// button pressed alone whose rule DevHub applied and which settles
		// all that follows does not go.
		const told =
			prompt === undefined
				? toLeader(
						answered.kind,
						{
							...(answered.answer?.option === undefined
								? {}
								: { option: answered.answer.option }),
							markdown: words,
						},
						effect !== undefined,
					)
				: pictures.length > 0 ||
					(prompt.words !== "" && !prompt.pressed.choice.takesText);
		if (!told && prompt === undefined)
			this.ports.host.log(
				`[devhub] ${escalationRef(answered.id)}: 「${pressed}」 alone, with no words: DevHub's rule is all of it, no leader is told`,
			);
		// On a tracking task (not the person's work item: it closes with the
		// escalation, `TaskEndings.closeTracking`) the answer is the main leader's.
		const found = this.ports.store.task(answered.taskId);
		const task =
			found?.done === undefined && found?.tracking !== true ? found : undefined;
		// On a tracking task, the answer is the main leader's to act on: with
		// none, nobody would read it — refused, and the transaction puts the
		// answer back.
		if (
			task === undefined &&
			(prompt === undefined || told) &&
			this.ports.leader() === undefined
		)
			throw new EscalationError(
				`${escalationRef(id)} は追跡用タスクの上のものなので、答えはメインリーダーが受けて動く: いまメインリーダーがいない。メインリーダーを起こしてから答える。`,
			);
		// What DevHub carries out by rule reaches no model: pictures with it
		// would be read by no one. Refused before anything is kept (the
		// transaction puts the answer back).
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
						text: answered.answer?.markdown ?? markdown,
						option: prompt.pressed.choice.label,
					},
				],
				`メンバーの権限の確認への答えです。DevHub がもうエージェントの CLI に渡しました。渡す必要はありません。`,
			);
			return { escalation: answered, observe: true, prompt };
		}
		// 「すすめてよい」 on an approval: its step is recorded
		// (`Task.approvals`), which lets the task enter the state that needs
		// it. The answer still goes to the leader (below), like 直してほしい,
		// which records nothing.
		if (effect === "approve" && task !== undefined)
			this.#recordApproval(answered, task);
		// 「通知を止めてよい」 on a suppress_event: its event is said no more
		// about its subject (`Task.suppressed`). Any other answer records
		// nothing: the escalation closed, its hold ends, and a failure
		// standing now is said again (`eventMutes`, level).
		if (effect === "suppress" && task !== undefined)
			this.#recordSuppression(answered, task);
		// 「完了」 on the task's `done`: closed at once, by rule — no leader
		// is asked or told (`toLeader`): it carries nothing for one.
		if (effect === "close" && task !== undefined) {
			if (told)
				this.ports.copies.tellAnswered(
					answered.id,
					task.id,
					[
						{
							text: answered.answer?.markdown ?? markdown,
							...(answered.answer?.option === undefined
								? {}
								: { option: answered.answer.option }),
						},
					],
					`${taskMark(task.id)} の完了の報告への答えです。DevHub が規則どおりタスクを閉じます。`,
				);
			// Decided with the answer, in its transaction: the task is ended,
			// and the pass (`observe`, below) closes it with the cleanup — as
			// every pass after it does until it is closed (`TaskEndings.completeDue`).
			this.ports.endings.decideEnd(task, "完了", { why: CLOSE_BY_MASTER });
			this.ports.host.log(
				`[task.done] ${escalationRef(answered.id)}: the person's 「${DONE_YES}」: ${taskMark(task.id)} is closed`,
			);
			return { escalation: answered, observe: true };
		}
		// A member's own escalation, while it still holds the task: a yes, or
		// one of its own choices, with no words beside it is nothing for a
		// leader to read, and goes to the member as the person's instruction.
		// Words are sifted first (`AnswerSifting`): they are a leader's only
		// where they object or teach.
		const members =
			told &&
			task !== undefined &&
			prompt === undefined &&
			answered.origin === "member" &&
			answered.condition === undefined &&
			answered.agentId !== undefined &&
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
				answeredWords(answered.id, answered.title, [
					{ text: "", option: pressed.trim() },
				]),
			);
			this.ports.host.log(
				`[devhub] ${escalationRef(answered.id)} answered by the person with 「${pressed}」 alone: for the member (${taskMark(task.id)}'s instruction)`,
			);
			return { escalation: answered, observe: true };
		}
		// The person's other open escalations the answer may settle (words
		// may; a button settles no other question by itself).
		const open = this.#otherEscalations(answered);
		const narrow =
			!members && open !== undefined && this.#narrows(open)
				? {
						text: answered.answer?.markdown ?? markdown,
						candidates: open,
					}
				: undefined;
		const others = narrow === undefined ? open : undefined;
		// Kept in the escalation's folder, beside its question's attachments:
		// the event holds their paths, and goes wherever the answer waits.
		const kept = this.ports.memberWords.keepPictures(
			{ kind: "escalation", id: answered.id },
			`answer-${String(this.ports.now())}`,
			pictures,
		);
		// What they said and what stood, kept as facts: the event is made of
		// them when it goes (`answeredEvent`), the task's agents as they are
		// then — the contact agent alone when it runs, else the task's that run.
		const answer: AnswerDelivery = {
			escalation: answered.id,
			at: this.ports.now(),
			title: answered.title,
			...(answered.agentId === undefined ? {} : { contact: answered.agentId }),
			answers: [
				{
					// Each picture where the words place it, pointed at its copy.
					text: placedPictures(
						answered.answer?.markdown ?? markdown,
						pictures,
						kept,
					),
					...(answered.answer?.option === undefined
						? {}
						: { option: answered.answer.option }),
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
		// The person's own words (`docs/orchestrator.md`, "The person's answer,
		// and the leader's"): about an open task, its `escalation_answer`, once
		// sifted where a member asked,
		// given by the loop to a leader turn about the task, which acts on
		// it — instructs the member, answers its CLI (`agent answer`),
		// starts another, re-plans; on a tracking task, to
		// the main leader.
		// (DevHub's rule all of it: logged above, nobody told.)
		if (told && task === undefined) this.#toMainLeader(answered, answer);
		else if (told && task !== undefined) {
			// After any answer before it still on its way: each goes, in order.
			this.ports.store.oweAnswer(task.id, answer);
			this.ports.host.log(
				`[devhub] ${escalationRef(answered.id)} answered by the person: ${members ? "to be sifted" : `for the leader (${taskMark(task.id)}'s escalation_answer)`}`,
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
	 * The person's answer `answer` to `answered`, on a tracking task: to
	 * the main leader as a record of the router's summary, saying what it
	 * was about — it acts on it (`agent answer` to a CLI's question, an
	 * instruction, a new task). No main leader: logged.
	 */
	#toMainLeader(answered: Escalation, answer: AnswerDelivery): void {
		const about = [
			`${taskMark(answered.taskId)} (追跡用タスク)`,
			...(answered.condition === undefined
				? []
				: [
						`${answered.condition.kind} ${answered.condition.subject} ${answered.condition.marks}`,
					]),
		].join("、");
		if (this.ports.leader() === undefined) {
			this.ports.host.log(
				`[devhub] ${escalationRef(answered.id)} answered by the person: no main leader to take it`,
			);
			return;
		}
		this.ports.copies.tellAnswered(
			answered.id,
			answered.taskId,
			answer.answers,
			`追跡用タスクの上のものなので、あなたが受けて動いてください${about === "" ? "" : ` (${about})`}。${answer.passed === undefined ? "CLI の確認や質問なら agent answer で答えます。" : passedWords(answer.passed)}`,
		);
		this.ports.host.log(
			`[devhub] ${escalationRef(answered.id)} answered by the person: for the main leader`,
		);
	}

	/**
	 * 「すすめてよい」 on approval `answered`: its step recorded on `task`
	 * (`Task.approvals`). Logged, with the pull request's head as last read:
	 * what stood when the person said it.
	 */
	#recordApproval(answered: Escalation, task: Task): void {
		const step = answered.step;
		if (step === undefined) return;
		this.ports.store.approve(task.id, step, {
			escalation: answered.id,
			at: this.ports.now(),
		});
		const head = this.ports.cards.taskPull(task)?.head;
		this.ports.host.log(
			`[proceed] ${taskMark(task.id)}: the person let it proceed to the step "${step}" (${escalationRef(answered.id)}${head === undefined ? "" : `, head ${head.slice(0, 7)}`})`,
		);
	}

	/**
	 * 「通知を止めてよい」 on suppress_event `answered`: its event muted on
	 * `task` about its subject (`Task.suppressed`), until its condition is
	 * read false once (`Ledger.endMutes`) or the task ends. Logged.
	 */
	#recordSuppression(answered: Escalation, task: Task): void {
		const asked = answered.suppress;
		if (asked === undefined) return;
		this.ports.store.mute(task.id, {
			...asked,
			by: { kind: "escalation", id: answered.id },
			at: this.ports.now(),
		});
		this.ports.host.log(
			`[suppress] ${taskMark(task.id)}: the person muted ${asked.event} on ${asked.subject} (${escalationRef(answered.id)})`,
		);
	}

	/**
	 * The person's answer, given to the store: or, the escalation closed and
	 * gone (only ids below the counter were ever given), refused as closed —
	 * a duplicate or late answer changes nothing.
	 */
	#answerIn(
		id: EscalationId,
		markdown: string,
		choice?: string,
	): {
		readonly escalation: Escalation;
		readonly outcome: AnswerOutcome;
	} {
		const asked = this.ports.store.escalation(id);
		// Withdrawn meanwhile (its member ran, the re-check, its raiser): the
		// person's words would go nowhere — refused, saying so, never
		// dropped. One answered already (a second press) is unchanged.
		const withdrawn = (asked ?? this.ports.store.requireEscalation(id))
			.withdrawn;
		if (withdrawn !== undefined)
			throw new EscalationError(
				`${escalationRef(id)} は取り下げられた (${withdrawn.note ?? "取り下げ"}): 答えは送っていない。まだ要るなら、タスクで指示する。`,
			);
		if (asked === undefined) {
			const closed = this.ports.store.requireEscalation(id);
			return {
				escalation: closed,
				outcome: { kind: "unchanged", state: escalationState(closed) },
			};
		}
		return this.ports.store.answer(
			id,
			markdown,
			this.ports.now(),
			undefined,
			choice,
		);
	}

	/**
	 * DevHub's leader turn or router answers an open question for the person
	 * (`escalation screen N answer`): only one waiting for screening
	 * (`leaderTurnAnswerRefusal`; a step's approval never waits for it:
	 * `screenedKind`), and never with 「通知を止めてよい」 on a mute, a
	 * button only the master may press — enforced here, not only in the
	 * charter. A review sent back (直してほしい) and DevHub's rule-based
	 * questions are the leader turn's. "Yes" (`markdown` the
	 * recommendation's option or `はい`) is recorded on the answer
	 * (`answer.by`), and told to the contact agent. No `person.answered` is dispatched: the session that
	 * answered is the one acting on it. The person can reverse it.
	 */
	async answerFor(
		id: EscalationId,
		markdown: string,
		by: {
			readonly agentId: AgentId;
			readonly reason: string;
			/** The leader's words for the member (`--text`). */
			readonly text?: string;
		},
	): Promise<{
		readonly escalation: Escalation;
		readonly outcome: AnswerOutcome;
	}> {
		const asked = this.ports.store.escalation(id);
		// Closed and gone: an answer late or twice changes nothing.
		if (asked === undefined) {
			const closed = this.ports.store.requireEscalation(id);
			return {
				escalation: closed,
				outcome: { kind: "unchanged", state: escalationState(closed) },
			};
		}
		this.ports.escalations.checkNotTyping(id);
		const refusal = leaderTurnAnswerRefusal(asked);
		if (refusal !== undefined) throw new EscalationError(refusal);
		// Muting DevHub's news is the person's alone: the leader may answer it
		// otherwise (which ends the hold) or release it, never mute.
		if (specialOf(asked, markdown) === "suppress")
			throw new EscalationError(
				`${escalationRef(id)} の「${SUPPRESS_YES}」はマスターだけが選べます。DevHub の知らせを止めるかはマスターが決めます。ほかの答えで代理回答するか、理由をつけて release してください。`,
			);
		if (by.reason.trim() === "")
			throw new EscalationError(
				"--reason を付けてください: なぜか、もとにしたマスターの答えを引いて書きます。",
			);
		const undo = asked.recommendation?.undo;
		const { escalation: answered, outcome } = this.ports.store.answer(
			id,
			markdown,
			this.ports.now(),
			{
				agentId: by.agentId,
				reason: by.reason.trim(),
				...(undo === undefined ? {} : { undo }),
			},
		);
		if (outcome.kind === "unchanged") return { escalation: answered, outcome };
		// The leader's answer is its words to the task's member: the task's
		// instruction, sent by the loop (`Task.instruction`) — its `--text`,
		// or, for a member's report it decided, the decision. A rule kind
		// answered with no words tells the member nothing.
		const words = by.text?.trim();
		const taskId = answered.taskId;
		if (this.ports.store.requireTask(taskId).tracking === true) {
			// On a tracking task: no member to tell.
		} else if (words !== undefined && words !== "")
			this.ports.memberWords.words(taskId, "leader", words);
		else if (answered.agentId !== undefined && answered.agentId !== by.agentId)
			this.ports.memberWords.words(
				taskId,
				"leader",
				decidedWords(
					id,
					answered.title,
					outcome.kind === "accepted"
						? (asked.recommendation?.text ?? markdown)
						: markdown,
					by.reason.trim(),
				),
			);
		this.ports.observe();
		return { escalation: answered, outcome };
	}

	/**
	 * The open escalations other than `answered`: what an answer's leader turn is
	 * told of, to apply the same decision to.
	 */
	#otherEscalations(
		answered: Escalation,
	): readonly OtherEscalation[] | undefined {
		const all = this.ports.store
			.escalations()
			.filter((one) => one.id !== answered.id && isOpen(one))
			.map((one) => ({
				id: one.id,
				taskId: one.taskId,
				title: one.title,
			}));
		return all.length === 0 ? undefined : all;
	}

	/**
	 * Whether `open` is too many to list as it is, and a `quick_text` profile
	 * can pick from them. Never on its fallbacks.
	 */
	#narrows(open: readonly OtherEscalation[]): boolean {
		return (
			open.length > LISTED_WITHOUT_NARROWING &&
			this.ports.leader() !== undefined &&
			(this.ports.host.settings().purposes.quick_text ?? []).length > 0
		);
	}

	/**
	 * Pick the open escalations the answer to `answered` touches and send
	 * them after it: to its leader turn, else the router. None: nothing is sent.
	 * The pick failing: every one.
	 */
	async #sendRelated(
		answered: Escalation,
		{
			text,
			candidates,
		}: {
			readonly text: string;
			readonly candidates: readonly OtherEscalation[];
		},
	): Promise<void> {
		const picked = await this.ports.host
			.relatedEscalations(
				{ id: answered.id, title: answered.title, text },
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
		const message = relatedMessage(answered.id, related);
		if (this.ports.leaderTurns.forks.followUp(answered.id, message)) return;
		if (router !== undefined) this.ports.memory.deliver(router, message);
	}

	/** The orchestrator has read escalation `id` (`escalation show`). */
	acknowledge(id: EscalationId): void {
		const orchestrator = this.ports.leader();
		if (orchestrator !== undefined)
			this.ports.host.acknowledged(orchestrator, id);
	}

	/**
	 * Task `task`'s answers from the person no leader turn carries, oldest
	 * first: due, as a row of the ledger is (`LeaderTurns.#turnOver` consumes
	 * them), those still being sifted (`AnswerDelivery.sifting`) among them.
	 */
	answersDue(task: Task): NonNullable<Task["escalationAnswers"]> {
		return (task.escalationAnswers ?? []).filter(
			(one) =>
				!this.ports.leaderTurns.forks.carrying(
					(event) =>
						event.type === "person.answered" &&
						event.escalationId === one.escalation,
				),
		);
	}
}
