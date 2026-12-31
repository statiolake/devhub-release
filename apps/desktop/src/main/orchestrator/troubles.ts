import type { Task } from "../../model/tasks.js";
import type { OrchestratorLoop } from "./orchestratorLoop.js";
import {
	actorNamed,
	type ReportActor,
	type ScreenJudgement,
	type ScreenRelease,
} from "../../model/screening.js";
import { noPurposeProfile } from "../../model/orchestratorPurposes.js";
import { OneByOne } from "./oneByOne.js";
import { quotedStart } from "../../model/programSaid.js";
import {
	type TroubleFiling,
	handledAlready,
	troubleStandsFor,
	type TroubleChanges,
	CLOSES_BY_ITSELF,
	type TroubleMove,
	TROUBLE_BUTTONS,
	troubleOpen,
	troubleButtons,
	TROUBLE_SCREENING_MS,
	inScreening,
	troubleTaskId,
	troubleTaskTitle,
	reviseTrouble,
	type Trouble,
	type TroubleButton,
	type TroubleHandling,
	separateRefusal,
	filedApart,
} from "../../model/troubles.js";
import type { ClosedTask } from "../../model/archive.js";
import { agentMark } from "../../model/idNames.js";
import { injected } from "../../model/injectedTexts.js";
import { TROUBLE_SCREENING_TAG } from "../../model/orchestratorEvents.js";
import type { Ledger } from "./ledger.js";
import { timeLength, limitLength } from "../../model/amounts.js";
import { ranOut } from "../../model/row.js";
import { troubleRef, troubleTag } from "../../model/raised.js";
import type { Condition } from "../../model/condition.js";
import type { TaskId, TroubleId } from "../../model/ids.js";
import { failureText, reasonOf } from "../../model/failure.js";
import { causeReported } from "../../model/wait.js";
import type { TaskStore } from "./taskStore.js";
import { QUICK_STEP_LONGEST_MS } from "./quickAsk.js";
import {
	troubleReadingOf,
	troubleReadingPrompt,
	troubleReadingSection,
} from "../../model/troubleReading.js";
import {
	sameCandidates,
	sameCheckReport,
	samePrompt,
	sameVerdictOf,
	type SameCheckFailure,
} from "../../model/troubleSame.js";
import { unreadWordsReport, type UnreadWords } from "./leaderWords.js";
import { bothRead, Refusal } from "../../model/refusal.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { NetworkWatch } from "./networkWatch.js";
import type { PlanReview } from "./planReview.js";
import type { TaskEndings } from "./taskEndings.js";
import type { TaskActs } from "./taskActs.js";
import type { MemberStops } from "./memberStops.js";
import type { StalledTasks } from "./stalledTasks.js";
import type { MemberWords } from "./memberWords.js";
import type { Conditions } from "./conditions.js";
import type { ShownEscalations } from "./shownEscalations.js";
import type { EventDispatcher } from "./eventDispatcher.js";
import { oneAtATime } from "../../model/inTurn.js";

const WITH_THE_MASTER = "すでにマスターに上がっています";

export type TroubleRequest = Parameters<TaskStore["raiseTrouble"]>[0];

export interface TroubleRaise {
	readonly kind: "raised" | "same";
	readonly report: Trouble;
	/** The task it named, closed already: the report is apart from it (`filedApart`). */
	readonly apartFrom?: ClosedTask;
}

/** What came of a trouble DevHub would raise (`Troubles.raiseByDevhub`). */
export type RaisedByDevhub =
	/** Raised now, or the one that stood on its condition already. */
	| { readonly kind: "raised" | "stands"; readonly trouble: Trouble }
	/** The board is off (its file could not be read): nothing is raised. */
	| { readonly kind: "off" };

export function raisedByDevhubWords(raised: RaisedByDevhub): string {
	switch (raised.kind) {
		case "raised":
			return `filed ${troubleRef(raised.trouble.number)}`;
		case "stands":
			return `${troubleRef(raised.trouble.number)} is open already`;
		case "off":
			return "not reported, the board is off";
	}
}

export interface TroublesPorts
	extends Pick<OrchestratorLoop, "now" | "observe" | "publish" | "schedule"> {
	readonly host: Pick<
		OrchestratorServicePorts,
		| "agents"
		| "troubleSame"
		| "log"
		| "after"
		| "troubleRaised"
		| "troubleReading"
	>;
	readonly store: Pick<
		TaskStore,
		| "troubleMark"
		| "taskMark"
		| "closed"
		| "edit"
		| "off"
		| "raiseTrouble"
		| "requireTask"
		| "requireTrouble"
		| "rowOf"
		| "separateTrouble"
		| "setTrouble"
		| "task"
		| "trouble"
		| "troubles"
	>;
	readonly ledger: Pick<Ledger, "ladderAgain">;
	readonly network: NetworkWatch;
	readonly reviews: PlanReview;
	readonly endings: TaskEndings;
	readonly acts: TaskActs;
	readonly stops: MemberStops;
	readonly stalls: StalledTasks;
	readonly memberWords: MemberWords;
	readonly shownEscalations: ShownEscalations;
	readonly conditions: Pick<Conditions, "reads">;
	/** `act` done at the head of a pass: published with what the pass makes of it. */
	readonly inPass: <T>(act: () => T) => T;
	readonly events: EventDispatcher;
}

function handledRefusal(one: Trouble): Refusal {
	const { message, shown } = handledAlready(one);
	return new Refusal(message, shown);
}

/** 困りごと, filed and handled (docs/orchestrator.md, "困りごと"). */
export class Troubles {
	constructor(private readonly ports: TroublesPorts) {}

	all(): readonly Trouble[] {
		return this.ports.store.troubles();
	}

	trouble(id: TroubleId): Trouble | undefined {
		return this.ports.store.trouble(id);
	}

	readonly #sameChecks = oneAtATime();

	/**
	 * `devhub --tell trouble new`: an agent's report, checked first against the
	 * reports open now (docs/orchestrator.md, "One report per defect").
	 */
	raiseTrouble(request: TroubleFiling): Promise<TroubleRaise> {
		return this.#sameChecks(async () => {
			const apartFrom = this.#closedNamed(request.taskId);
			if (apartFrom === undefined) return this.#checkThenFile(request);
			const raise = await this.#checkThenFile(filedApart(request, apartFrom));
			return { ...raise, apartFrom };
		});
	}

	/** Task `id`, closed already; undefined: it is open, or none is named. */
	#closedNamed(id: TaskId | undefined): ClosedTask | undefined {
		const { store } = this.ports;
		if (id === undefined || store.task(id) !== undefined) return undefined;
		const closed = store.closed({ kind: "task", id });
		if (closed !== undefined) return closed;
		store.requireTask(id);
		return undefined;
	}

	async #checkThenFile(request: TroubleFiling): Promise<TroubleRaise> {
		const ask = this.ports.host.troubleSame;
		const candidates = sameCandidates(
			this.ports.store.troubles().filter(troubleOpen),
		);
		if (candidates.length === 0)
			return { kind: "raised", report: this.fileTrouble(request) };
		let failure: SameCheckFailure | undefined;
		try {
			const reply = await ask(samePrompt(request, candidates));
			const verdict =
				reply === undefined ? undefined : sameVerdictOf(reply, candidates);
			if (reply === undefined)
				failure = {
					cause: "no_profile",
					reason: bothRead(noPurposeProfile("quick_text")),
				};
			else if (verdict === undefined)
				failure = {
					cause: "unclear",
					reason: bothRead(
						`答えが NONE でも開いている困りごとの番号でもありませんでした: ${JSON.stringify(quotedStart(reply))}`,
					),
				};
			else if (verdict.kind === "same") {
				const same = this.ports.store.trouble(verdict.id);
				if (same !== undefined && troubleOpen(same)) {
					this.ports.host.log(
						`[trouble] not raised (${request.origin}${request.raisedBy === undefined ? "" : ` ${request.raisedBy}`}): the same defect as ${troubleRef(same.number)}, says quick_text: ${request.title}`,
					);
					return { kind: "same", report: same };
				}
			}
		} catch (error: unknown) {
			failure = { cause: "failed", reason: reasonOf(error) };
		}
		// Closed while the check ran: filed apart from it, as one closed before.
		const apartFrom = this.#closedNamed(request.taskId);
		const report = this.fileTrouble(
			apartFrom === undefined ? request : filedApart(request, apartFrom),
		);
		if (failure !== undefined) {
			this.ports.host.log(
				`[trouble] ${troubleRef(report.number)}: not checked for the same defect (${failure.cause}): ${failure.reason.message}`,
			);
			const raised = this.raiseByDevhub({
				blocking: false,
				origin: "devhub",
				...sameCheckReport(failure, report, this.ports.now()),
			});
			if (raised.kind === "stands")
				this.ports.host.log(
					`[devhub] a trouble on the same-defect check (${failure.cause}) is open already: not raised again`,
				);
		}
		return {
			kind: "raised",
			report,
			...(apartFrom === undefined ? {} : { apartFrom }),
		};
	}

	/** `report` is on the board, whoever raised it. */
	#raised(report: Trouble): void {
		const task =
			report.taskId === undefined
				? "no task"
				: this.ports.store.taskMark(report.taskId);
		this.ports.host.log(
			`[trouble] ${troubleRef(report.number)} raised (${report.origin}${report.raisedBy === undefined ? "" : ` ${report.raisedBy}`}, ${report.blocking ? `blocking ${task}` : `separate ${task}${report.aboutId === undefined ? "" : `, about ${this.ports.store.taskMark(report.aboutId)}`}`}): ${report.title}`,
		);
		// Stronger than an escalation: what is shown on its task gives way now.
		this.ports.shownEscalations.watchOverridden();
	}

	/**
	 * An agent's report filed, past the duplicate check: put to the leader's
	 * check.
	 */
	fileTrouble(request: TroubleFiling): Trouble {
		const now = this.ports.now();
		const report = this.ports.store.raiseTrouble(
			{ ...request, screening: {} },
			now,
		);
		this.#raised(report);
		// The leader checks it before the master is alerted; with no leader
		// turn to ask, it goes to the master at once.
		if (!this.#askScreening(report))
			this.releaseTrouble(report.id, {
				by: { kind: "devhub" },
				reason: "リーダーの番がないので、確認を待たずに上げた",
			});
		this.ports.publish();
		return this.ports.store.requireTrouble(report.id);
	}

	/**
	 * Agent report `report` put to the leader's check (`Reported.screening`):
	 * a turn of its own on the task it is about. Whether a turn took it.
	 */
	#askScreening(report: Trouble): boolean {
		const task = this.#taskOf(report);
		if (task === undefined) return false;
		return this.ports.events.turn({
			type: "task.notice",
			task: { id: task.id, number: task.number, title: task.title },
			text: injected("trouble_screening", {
				TAG: TROUBLE_SCREENING_TAG,
				ID: String(report.number),
				TITLE: report.title,
				STANDS: report.blocking ? "タスクを止めている" : "作業は続いている",
			}),
			conditions: [],
		});
	}

	/**
	 * Report `id` released by the leader's check (`trouble screen N release`, or
	 * by itself): the master alerted now.
	 */
	releaseTrouble(id: TroubleId, given: Omit<ScreenRelease, "at">): Trouble {
		const store = this.ports.store;
		const was = store.requireTrouble(id);
		if (!inScreening(was))
			throw new Refusal(
				`${this.ports.store.troubleMark(id)} は確認待ちではありません (${troubleOpen(was) ? WITH_THE_MASTER : "閉じています"})。`,
				troubleOpen(was)
					? `この困りごとは確認待ちではなく、${WITH_THE_MASTER}。`
					: handledAlready(was).shown,
			);
		const { by, reason } = given;
		const report = store.setTrouble(id, (one) => ({
			...one,
			screening: { released: { at: this.ports.now(), by, reason } },
		}));
		this.ports.host.log(
			`[trouble] ${this.ports.store.troubleMark(id)} released to the master by ${by}: ${reason}`,
		);
		this.ports.host.troubleRaised(report);
		this.ports.publish();
		return report;
	}

	/**
	 * `trouble screen N answer`: report `id` settled without the master — a
	 * misunderstanding, or something the leader decides. The task an Agent's is
	 * about gets `text`, as the leader's words. One DevHub raised is refused
	 * while what it was raised for holds. `told`: whether a task gets the words.
	 */
	answerTrouble(
		id: TroubleId,
		given: { readonly by: ReportActor } & Omit<
			Extract<ScreenJudgement, { readonly kind: "answer" }>,
			"kind"
		>,
	): { readonly report: Trouble; readonly told: boolean } {
		const store = this.ports.store;
		const was = store.requireTrouble(id);
		if (!troubleOpen(was)) throw handledRefusal(was);
		this.#refuseWhileItHolds(was);
		const { by, text, reason } = given;
		store.setTrouble(id, (one) => ({
			...one,
			handled: { at: this.ports.now(), how: "resolved", reason },
		}));
		const task = this.#taskOf(was);
		const told = was.origin !== "devhub" && task !== undefined;
		if (told)
			this.ports.memberWords.words(
				task.id,
				"leader",
				`困りごと ${troubleTag(was)}は確かめて閉じました: ${text}`,
			);
		this.ports.host.log(
			`[trouble] ${this.ports.store.troubleMark(id)} resolved by ${by}: ${reason}`,
		);
		this.ports.publish();
		this.ports.schedule(this.ports.now());
		return { report: store.requireTrouble(id), told };
	}

	/** The task it is about, open; undefined: closed, or none. */
	#taskOf(report: Trouble): Task | undefined {
		const id = troubleTaskId(report);
		return id && this.ports.store.task(id);
	}

	#refuseWhileItHolds(was: Trouble): void {
		if (this.#reads(was) !== true) return;
		const row =
			was.condition === undefined
				? undefined
				: this.ports.store.rowOf(was.condition);
		const buttons = troubleButtons(was)
			.map((one) => `「${TROUBLE_BUTTONS[one]}」`)
			.join("か");
		throw new Refusal(
			[
				`${troubleTag(was)}は閉じていません: DevHub が上げた報告で、その原因がまだ続いています${row === undefined ? "" : ` (${row.text})`}。`,
				CLOSES_BY_ITSELF,
				`いまは、trouble show ${String(was.number)} で何が起きているかを読み、原因をなくしてください (メンバーの誤解なら agent send <a> --text "…" で正す)。あなたになくせないものは、マスターが報告の${buttons}で扱います。報告はマスターのボードに出ています。`,
			].join(""),
			"この困りごとは DevHub が上げたもので、原因がまだ続いているので閉じていません。",
		);
	}

	/** Whether what report `one` stands for is so now; undefined: nothing reads it again, and it stands until it is handled. */
	#reads(one: Trouble): boolean | undefined {
		return one.condition === undefined
			? undefined
			: this.ports.conditions.reads(one.condition, this.ports.host.agents());
	}

	/** Reports whose leader's check is overdue: released by DevHub. */
	releaseOverdue(now: number): void {
		if (this.ports.network.away) return;
		for (const one of this.ports.store.troubles())
			if (
				inScreening(one) &&
				now - Math.max(one.at, this.ports.network.backAt ?? 0) >=
					TROUBLE_SCREENING_MS
			)
				this.releaseTrouble(one.id, {
					by: { kind: "devhub" },
					reason: `リーダーの確認が ${timeLength(TROUBLE_SCREENING_MS)}で済まなかった`,
				});
	}

	separateTrouble(id: TroubleId, moved: Omit<TroubleMove, "at">): Trouble {
		const was = this.ports.store.requireTrouble(id);
		const refused = separateRefusal(was, (one) =>
			this.ports.store.taskMark(one),
		);
		if (refused !== undefined)
			throw new Refusal(refused.message, refused.shown);
		const report = this.ports.store.separateTrouble(
			id,
			moved,
			this.ports.now(),
		);
		this.ports.host.log(
			`[trouble] ${this.ports.store.troubleMark(id)} moved to ${report.taskId === undefined ? "a task of its own" : this.ports.store.taskMark(report.taskId)} by ${moved.by}${moved.reason === undefined ? "" : `: ${moved.reason}`}`,
		);
		this.ports.publish();
		this.ports.schedule(this.ports.now());
		return report;
	}

	/**
	 * The person's button on trouble `id`, carried out here by rule
	 * (docs/orchestrator.md, "困りごと"). One of a cause tasks share is not closed
	 * by it.
	 */
	handleTrouble(id: TroubleId, how: TroubleButton): Trouble {
		const store = this.ports.store;
		const was = store.requireTrouble(id);
		if (!troubleOpen(was)) throw handledRefusal(was);
		const offers = troubleButtons(was);
		if (!offers.includes(how)) {
			const can = offers.map((one) => `「${TROUBLE_BUTTONS[one]}」`).join("、");
			throw new Refusal(
				how === "seen" && was.seen !== undefined
					? `${this.ports.store.troubleMark(id)} の知らせはもう止めてあります。${CLOSES_BY_ITSELF}いま押せるのは ${can} です。`
					: `${this.ports.store.troubleMark(id)} で押せるのは ${can} です。何も変えていません。`,
			);
		}
		// The person acting: the plan's review says it (`reviewChanges`).
		this.ports.reviews.personActed();
		const cause = causeReported(was.condition);
		if (how === "seen") {
			const seen = store.setTrouble(id, (one) => ({
				...one,
				seen: { at: this.ports.now() },
			}));
			this.ports.host.log(
				`[trouble] ${this.ports.store.troubleMark(id)}: the person knows: quiet until its cause is gone`,
			);
			// What was held back for it is due now.
			this.ports.observe();
			this.ports.publish();
			return seen;
		}
		if (cause === undefined) {
			// What the report held back goes on in the same pass, not at the
			// next sweep, and the board shows the task once, as that pass
			// leaves it: never 放置 because a button was pressed.
			return this.ports.inPass(() => this.troubleHandled(id, how));
		}
		this.ports.host.log(
			`[trouble] ${this.ports.store.troubleMark(id)}: 「${TROUBLE_BUTTONS.retry}」: tried again for every task it stops`,
		);
		this.ports.stalls.causeAgain(was, cause);
		this.ports.observe();
		this.ports.publish();
		this.ports.schedule(this.ports.now());
		return store.requireTrouble(id);
	}

	/**
	 * Trouble `id` ended `how` (`TroubleHandling`). A rule-raised one's ladder
	 * starts again from its first responder however it ends (`Ledger.ladderAgain`):
	 * never kept told on a rung of the master's. What DevHub reads each pass needs
	 * nothing here: the next pass reads it.
	 */
	troubleHandled(id: TroubleId, how: TroubleHandling): Trouble {
		const store = this.ports.store;
		const report = store.setTrouble(id, (one) => ({
			...one,
			handled: { at: this.ports.now(), how },
		}));
		const event = ranOut(report);
		const stopped =
			how === "retry" && report.condition?.kind === "member_stopped"
				? report.condition.marks
				: undefined;
		if (stopped !== undefined)
			void this.ports.stops.retryStop(
				`${this.ports.store.troubleMark(id)}: 「${TROUBLE_BUTTONS.retry}」`,
				stopped,
			);
		const raiserAsked = how === "retry" && report.origin !== "devhub";
		if (raiserAsked) this.#askToTryAgain(report);
		const heldTask =
			how === "retry" && report.condition?.kind === "cleanup_leftovers"
				? report.condition.subject
				: undefined;
		if (heldTask?.kind === "task") this.ports.endings.retryHeld(heldTask.id);
		if (
			report.condition?.kind === "task_stalled" &&
			(how === "retry" || how === "close")
		) {
			const { subject: stalled, marks } = report.condition;
			if (stalled.kind === "task")
				this.ports.stalls.again(
					new Map([
						[stalled.id, new Set(marks.kind === "failed" ? [marks.act] : [])],
					]),
					how,
				);
		}
		if (event !== undefined) this.ports.ledger.ladderAgain(event);
		this.ports.host.log(
			`[trouble] ${this.ports.store.troubleMark(id)} handled (${how})${
				stopped !== undefined
					? `: member_stopped of ${agentMark(stopped)} run again now`
					: raiserAsked
						? ": the raiser asked to try again"
						: event === undefined
							? ""
							: `: ${event.kind} starts again from its first responder if it still stands`
			}`,
		);
		return report;
	}

	/**
	 * What failed was the agent's own act, so the master's words ask for it again:
	 * to whoever receives them for the task the report is about. The task closed,
	 * nobody is asked.
	 */
	#askToTryAgain(report: Trouble): void {
		const task = this.#taskOf(report);
		if (task === undefined) return;
		this.ports.memberWords.carryWords(
			task,
			this.ports.memberWords.wordsRecipient(task),
			`${troubleTag(report)}にマスターが「${TROUBLE_BUTTONS.retry}」を押した: 直っているかもしれないので、止まったところからもう一度試してください。まだ同じなら、もう一度報告してください (devhub --tell trouble new …)。`,
			[],
		);
	}

	/** `trouble edit N`: open report `id` revised by `by`, who may be anyone. */
	reviseTrouble(
		id: TroubleId,
		change: TroubleChanges,
		by: ReportActor,
	): Trouble {
		const store = this.ports.store;
		const was = store.requireTrouble(id);
		if (!troubleOpen(was)) {
			const { message, shown } = handledAlready(was);
			const rule = "報告を直せるのは開いている間だけです。";
			throw new Refusal(`${message}${rule}`, `${shown}${rule}`);
		}
		const now = this.ports.now();
		const report = store.setTrouble(id, (one) =>
			reviseTrouble(one, change, by, now),
		);
		// A separate report's own task is renamed with it (`docs/orchestrator.md`).
		const own = report.taskId && store.task(report.taskId);
		if (
			own?.tracking === true &&
			own.title === troubleTaskTitle(was) &&
			own.title !== troubleTaskTitle(report)
		)
			store.edit(own.id, { title: troubleTaskTitle(report) }, now);
		this.ports.host.log(
			`[trouble] ${this.ports.store.troubleMark(id)} revised by ${actorNamed(by)}${change.title === undefined ? "" : ` (title: ${report.title})`}`,
		);
		this.ports.publish();
		return report;
	}

	standing(condition: Condition): Trouble | undefined {
		return this.ports.store
			.troubles()
			.find((one) => troubleStandsFor(one, condition));
	}

	/**
	 * A trouble DevHub raises by itself. The one that stands on its condition
	 * already is handed back in its place.
	 */
	raiseByDevhub(request: TroubleRequest): RaisedByDevhub {
		const store = this.ports.store;
		if (store.off) {
			this.ports.host.log(
				`[trouble] not raised, the board is off: ${request.title}`,
			);
			return { kind: "off" };
		}
		const stands =
			request.condition === undefined
				? undefined
				: this.standing(request.condition);
		if (stands !== undefined) return { kind: "stands", trouble: stands };
		const report = store.raiseTrouble(request, this.ports.now());
		this.#raised(report);
		this.#readThenAlert(report);
		this.ports.publish();
		return { kind: "raised", trouble: report };
	}

	/**
	 * Last words of a leader turn that could not be checked: a trouble beside task
	 * `taskId`, if about one.
	 */
	unreadWords(words: UnreadWords, taskId?: TaskId): void {
		const raised = this.raiseByDevhub({
			...(taskId === undefined ? {} : { taskId }),
			blocking: false,
			origin: "devhub",
			...unreadWordsReport(words, this.ports.now()),
		});
		if (raised.kind === "stands")
			this.ports.host.log(
				`[devhub] a trouble on leaders' words not checked (${words.failure.kind}) is open already: not raised again`,
			);
	}

	readonly #readings = new OneByOne();

	/**
	 * Report `report`, which DevHub raised by itself, read before the person is
	 * alerted (docs/orchestrator.md, "A reading before the person is told"). Never
	 * a raise of its own; one at a time.
	 */
	#readThenAlert(report: Trouble): void {
		const read = this.ports.host.troubleReading;
		const ref = troubleRef(report.number);
		let alerted = false;
		/** The alert's bound, from the raise: it may stand behind other readings. */
		const bound: { stop?: () => void } = {};
		const alert = (how: string): void => {
			if (alerted) return;
			alerted = true;
			bound.stop?.();
			if (this.ports.network.away) {
				this.ports.host.log(
					`[trouble] ${ref}: alerted once the network is back`,
				);
				this.ports.acts.whenBack(() => {
					tell(how);
				});
			} else tell(how);
		};
		/** The report while the person is still to be alerted of it: what it stands for is read again. */
		const due = (): Trouble | undefined => {
			const now = this.ports.store.trouble(report.id);
			return now !== undefined &&
				troubleOpen(now) &&
				now.seen === undefined &&
				this.#reads(now) !== false
				? now
				: undefined;
		};
		const tell = (how: string): void => {
			const now = due();
			if (now === undefined) {
				this.ports.host.log(
					`[trouble] ${ref}: ${how}; over before its alert: not alerted`,
				);
				return;
			}
			this.ports.host.log(`[trouble] ${ref}: ${how}`);
			this.ports.host.troubleRaised(now);
		};
		bound.stop = this.ports.host.after(QUICK_STEP_LONGEST_MS, () => {
			alert(
				`its reading did not come in ${limitLength(QUICK_STEP_LONGEST_MS, "en")}: alerted as raised`,
			);
		});
		const run = (): void => {
			if (alerted) {
				this.ports.host.log(
					`[trouble] ${ref}: not read: its alert went while it waited for another reading`,
				);
				this.#readings.next();
				return;
			}
			if (due() === undefined) {
				alert("not read");
				this.#readings.next();
				return;
			}
			void Promise.resolve()
				.then(() => read(troubleReadingPrompt(report)))
				.then(
					(reply) => {
						if (alerted) {
							this.ports.host.log(
								`[trouble] ${ref}: its reading came after its alert: not added`,
							);
							return;
						}
						if (reply === undefined) {
							alert(
								"not read: no usable quick_text profile: alerted as raised",
							);
							return;
						}
						const reading = troubleReadingOf(reply);
						if (reading === undefined) {
							alert("its reading said nothing: alerted as raised");
							return;
						}
						this.#addReading(report.id, reading);
						alert("read: its reading added, alerted");
					},
					(error: unknown) => {
						alert(
							`its reading failed (${failureText(error)}): alerted as raised`,
						);
					},
				)
				.finally(() => {
					this.#readings.next();
				});
		};
		this.#readings.push(run);
	}

	/**
	 * Reading `reading` added to report `id`, still open: logged when it
	 * cannot be (the alert goes all the same).
	 */
	#addReading(id: TroubleId, reading: string): void {
		try {
			const now = this.ports.store.trouble(id);
			if (now === undefined || !troubleOpen(now)) return;
			this.ports.store.setTrouble(id, (was) => ({
				...was,
				reading: `${was.reading ?? ""}${troubleReadingSection(reading)}`,
			}));
			this.ports.publish();
		} catch (error: unknown) {
			this.ports.host.log(
				`[trouble] ${this.ports.store.troubleMark(id)}: its reading could not be added: ${failureText(error)}`,
			);
		}
	}
}
