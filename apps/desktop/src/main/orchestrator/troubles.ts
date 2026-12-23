import type { Ledger } from "./ledger.js";
import { timeLength } from "../../model/amounts.js";
import { ranOut } from "../../model/row.js";
import { troubleRef } from "../../model/raised.js";
import { sameCondition, agentOfMarks } from "../../model/condition.js";
import type { TaskIdOrNone, TroubleId } from "../../model/orchestrationIds.js";
import { failureText, reasonOf } from "../../model/failure.js";
import { causeReported, failedActIn } from "../../model/wait.js";
import { parseSubject } from "../../model/subject.js";
import {
	TROUBLE_BUTTONS,
	troubleOpen,
	troubleButtons,
	TROUBLE_SCREENING_MS,
	inScreening,
	troubleTaskTitle,
	reviseTrouble,
	type Trouble,
	type TroubleButton,
	type TroubleHandling,
} from "../../model/troubles.js";
import type { TaskStore } from "./taskStore.js";
import { shortId } from "./eventWords.js";
import { QUICK_ASK_TIMEOUT_MS } from "./quickAsk.js";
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
	type SameCheckCause,
} from "../../model/troubleSame.js";
import { unreadWordsReport, type UnreadWords } from "./leaderWords.js";
import { bothRead, type Reason, Refusal } from "../../model/refusal.js";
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

/** What raises a trouble (`TaskStore.raiseTrouble`). */
export type TroubleRequest = Parameters<TaskStore["raiseTrouble"]>[0];

/** An agent's report, as `trouble new` raises it (`Troubles.raiseTrouble`). */
export type TroubleFiling = Pick<
	Trouble,
	"taskId" | "blocking" | "title" | "markdown" | "origin" | "raisedBy"
>;

/**
 * The longest the person's alert to a report DevHub raised waits for its
 * reading (`#readThenAlert`), from the raise: the `quick_text` step's own
 * bound (`QUICK_ASK_TIMEOUT_MS`: a bare profile's one-shot run whole, or a
 * GUI session's start and answer) and a margin, so a run that hangs never
 * holds the alert.
 */
export const TROUBLE_READING_MS = QUICK_ASK_TIMEOUT_MS + 15_000;

/**
 * The longest an agent's `trouble new` waits for the duplicate check
 * (`raiseTrouble`): the step's own bound and the same margin as a reading,
 * so a run that hangs never holds the raiser.
 */
export const TROUBLE_SAME_MS = QUICK_ASK_TIMEOUT_MS + 15_000;

/**
 * What an agent's `trouble new` came to (`Troubles.raiseTrouble`):
 * filed, or not filed as the same defect as open report `report`.
 */
export type TroubleRaise =
	| { readonly kind: "raised"; readonly report: Trouble }
	| { readonly kind: "same"; readonly report: Trouble };

export interface TroublesPorts {
	/** What the service was handed. */
	readonly host: Pick<
		OrchestratorServicePorts,
		| "agents"
		| "troubleSame"
		| "log"
		| "setTimer"
		| "troubleRaised"
		| "troubleReading"
	>;
	readonly store: Pick<
		TaskStore,
		| "edit"
		| "off"
		| "raiseTrouble"
		| "requireTrouble"
		| "rowOf"
		| "separateTrouble"
		| "setTrouble"
		| "task"
		| "trouble"
		| "troubles"
	>;
	readonly ledger: Pick<Ledger, "ladderAgain">;
	readonly now: () => number;
	readonly network: NetworkWatch;
	readonly reviews: PlanReview;
	readonly endings: TaskEndings;
	readonly acts: TaskActs;
	readonly stops: MemberStops;
	readonly stalls: StalledTasks;
	readonly memberWords: MemberWords;
	readonly shownEscalations: ShownEscalations;
	readonly conditions: Pick<Conditions, "reads">;
	/** Read everything again. */
	readonly observe: () => void;
	/** `act` done at the head of a pass: published with what the pass makes of it. */
	readonly inPass: <T>(act: () => T) => T;
	/** The board, sent when it changed. */
	readonly publish: () => void;
	readonly events: EventDispatcher;
	/** The next pass's moment set again, counted from `now`. */
	readonly schedule: (now: number) => void;
}

/**
 * The reports that something is wrong (困りごと, `docs/orchestrator.md`):
 * an agent's checked against those open and put to the leader's check,
 * DevHub's own read before the person is told, each filed and handled.
 */
export class Troubles {
	constructor(private readonly ports: TroublesPorts) {}

	/** Every trouble, open and handled (docs/orchestrator.md, "困りごと"). */
	all(): readonly Trouble[] {
		return this.ports.store.troubles();
	}

	trouble(id: TroubleId): Trouble | undefined {
		return this.ports.store.trouble(id);
	}

	/** The duplicate checks, one at a time (`raiseTrouble`). */
	#sameChecks: Promise<unknown> = Promise.resolve();

	/**
	 * `devhub --tell trouble new` (`docs/orchestrator.md`, "困りごと", "One
	 * report per defect"): an agent's report
	 * that DevHub is wrong, checked first against the reports open now by
	 * one `quick_text` step (`troubleSame`, `model/troubleSame.ts`). The
	 * same defect as an open one: not filed — that one is returned, for
	 * its raiser to add to. Otherwise filed (`fileTrouble`). A check that
	 * gives no verdict (no usable profile, a failure, no answer within
	 * `TROUBLE_SAME_MS`, an answer neither `NONE` nor an open report's
	 * number) files it all the same, and DevHub raises a report of its own
	 * on the check (`sameCheckReport`, one per cause). One check at a time,
	 * so reports raised together are each checked against the ones filed
	 * before them. Nothing open: filed at once.
	 */
	raiseTrouble(request: TroubleFiling): Promise<TroubleRaise> {
		const run = this.#sameChecks.then(() => this.#checkThenFile(request));
		this.#sameChecks = run.catch(() => undefined);
		return run;
	}

	/** `request` checked against the open reports, then filed or not (`raiseTrouble`). */
	async #checkThenFile(request: TroubleFiling): Promise<TroubleRaise> {
		const ask = this.ports.host.troubleSame;
		const candidates = sameCandidates(
			this.ports.store.troubles().filter(troubleOpen),
		);
		if (candidates.length === 0)
			return { kind: "raised", report: this.fileTrouble(request) };
		let failure:
			| { readonly cause: SameCheckCause; readonly reason: Reason }
			| undefined;
		try {
			const reply = await this.#within(
				ask(samePrompt(request, candidates)),
				TROUBLE_SAME_MS,
			);
			const verdict =
				reply === undefined ? undefined : sameVerdictOf(reply, candidates);
			if (reply === undefined)
				failure = {
					cause: "no_profile",
					reason: bothRead(
						"短い問いに使えるプロファイルがありません（設定ウインドウの Orchestrator の「短い問いのプロファイル」）",
					),
				};
			else if (verdict === undefined)
				failure = {
					cause: "unclear",
					reason: bothRead(
						`答えが NONE でも開いている困りごとの番号でもありませんでした: ${JSON.stringify(reply.trim().slice(0, 200))}`,
					),
				};
			else if (verdict.kind === "same") {
				const same = this.ports.store.trouble(verdict.id);
				if (same !== undefined && troubleOpen(same)) {
					this.ports.host.log(
						`[trouble] not raised (${request.origin}${request.raisedBy === undefined ? "" : ` ${request.raisedBy}`}): the same defect as ${troubleRef(same.id)}, says quick_text: ${request.title}`,
					);
					return { kind: "same", report: same };
				}
			}
		} catch (error: unknown) {
			failure = { cause: "failed", reason: reasonOf(error) };
		}
		const report = this.fileTrouble(request);
		if (failure !== undefined) {
			this.ports.host.log(
				`[trouble] ${troubleRef(report.id)}: not checked for the same defect (${failure.cause}): ${failure.reason.message}`,
			);
			const raised = this.raiseByDevhub({
				taskId: 0,
				blocking: false,
				origin: "devhub",
				...sameCheckReport(failure, report, this.ports.now()),
			});
			if (raised === undefined)
				this.ports.host.log(
					`[devhub] a trouble on the same-defect check (${failure.cause}) is open already: not raised again`,
				);
		}
		return { kind: "raised", report };
	}

	/** `promise`, rejected when it has not settled within `ms` (`setTimer`). */
	#within<T>(promise: Promise<T>, ms: number): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			const timer = this.ports.host.setTimer(ms, () => {
				reject(
					new Refusal(`${String(ms / 1000)} 秒以内に答えがありませんでした`),
				);
			});
			promise.then(
				(value) => {
					timer.cancel();
					resolve(value);
				},
				(error: unknown) => {
					timer.cancel();
					reject(error instanceof Error ? error : new Error(String(error)));
				},
			);
		});
	}

	/**
	 * An agent's report filed, past the duplicate check (`raiseTrouble`):
	 * separate unless `blocking`, put to the leader's check.
	 */
	fileTrouble(request: TroubleFiling): Trouble {
		const now = this.ports.now();
		const report = this.ports.store.raiseTrouble(
			{ ...request, screening: {} },
			now,
		);
		this.ports.host.log(
			`[trouble] ${troubleRef(report.id)} raised (${request.origin}${request.raisedBy === undefined ? "" : ` ${request.raisedBy}`}, ${report.blocking ? `blocking %${String(report.taskId)}` : `separate %${String(report.taskId)}${report.about === undefined ? "" : `, about %${String(report.about)}`}`}): ${report.title}`,
		);
		// Stronger than an escalation: what is shown on its task gives way now.
		this.ports.shownEscalations.watchOverridden();
		// The leader checks it before the master is alerted; with no leader
		// turn to ask, it goes to the master at once.
		if (!this.#askScreening(report))
			this.releaseTrouble(report.id, {
				by: "devhub",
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
		const task = this.ports.store.task(this.#troubleTask(report));
		if (task === undefined) return false;
		const n = String(report.id);
		return this.ports.events.turn({
			type: "task.notice",
			task: { id: task.id, title: task.title },
			text: [
				`[trouble_screening] 困りごと trouble ${n}「${report.title}」(${report.blocking ? "タスクを止めている" : "作業は続いている"}) をメンバーが上げました。マスターに知らせる前に確かめてください (trouble show ${n})。`,
				`- メンバーの誤解・誤用 (CLI の使い方、通知の読み違い、規則の取り違え) や、あなたが決められることなら: trouble screen ${n} answer --text "<メンバーへの言葉>" --reason "<何がどうだったか>" で、正しいやり方を伝えて閉じる。`,
				`- 通知や断りが本当に不適当・DevHub の誤りなら: trouble screen ${n} release --reason "<確かめたこと>" でマスターに上げる。`,
				`${timeLength(TROUBLE_SCREENING_MS)}たってもどちらもなければ、そのままマスターに上げます。`,
			].join("\n"),
			conditions: [],
		});
	}

	/**
	 * Report `id` released by the leader's check (`trouble screen N release`,
	 * or by itself): the master alerted now. A report not in screening is
	 * refused.
	 */
	releaseTrouble(
		id: TroubleId,
		given: { readonly by: string; readonly reason: string },
	): Trouble {
		const store = this.ports.store;
		const was = store.requireTrouble(id);
		if (!inScreening(was))
			throw new Refusal(
				`trouble ${String(id)} は確認待ちではありません (${troubleOpen(was) ? "すでにマスターに上がっています" : "閉じています"})。`,
				troubleOpen(was)
					? "この困りごとは確認待ちではなく、すでにマスターに上がっています。"
					: "この困りごとはもう閉じています。",
			);
		const { by, reason } = given;
		const report = store.setTrouble(id, (one) => ({
			...one,
			screening: { released: { at: this.ports.now(), by, reason } },
		}));
		this.ports.host.log(
			`[trouble] ${troubleRef(id)} released to the master by ${by}: ${reason}`,
		);
		this.ports.host.troubleRaised(report);
		this.ports.publish();
		return report;
	}

	/**
	 * `trouble screen N answer --text W --reason R`: report `id` settled
	 * without the master — a misunderstanding, or something the leader
	 * decides. Closed (`resolved`), why kept on it; the task an Agent's is
	 * about gets `text`, as the leader's words. One DevHub raised, of which
	 * nobody is told, is not settled by words while what it was raised for
	 * holds: the next pass would raise it, and alert the master, again.
	 * `told`: whether a task gets the words.
	 */
	answerTrouble(
		id: TroubleId,
		given: {
			readonly by: string;
			readonly text: string;
			readonly reason: string;
		},
	): { readonly report: Trouble; readonly told: boolean } {
		const store = this.ports.store;
		const was = store.requireTrouble(id);
		if (!troubleOpen(was))
			throw new Refusal(
				`trouble ${String(id)} はもう閉じています。`,
				"この困りごとはもう閉じています。",
			);
		this.#refuseWhileItHolds(was);
		const { by, text, reason } = given;
		store.setTrouble(id, (one) => ({
			...one,
			handled: { at: this.ports.now(), how: "resolved", reason },
		}));
		const task = store.task(this.#troubleTask(was));
		const told =
			was.origin !== "devhub" && task !== undefined && task.done === undefined;
		if (told)
			this.ports.memberWords.words(
				task.id,
				"leader",
				`困りごと trouble ${String(id)}「${was.title}」は確かめて閉じました: ${text}`,
			);
		this.ports.host.log(
			`[trouble] ${troubleRef(id)} resolved by ${by}: ${reason}`,
		);
		this.ports.publish();
		this.ports.schedule(this.ports.now());
		return { report: store.requireTrouble(id), told };
	}

	/** Refuses to resolve `was`, a report DevHub raised, while what it was raised for is so now. */
	#refuseWhileItHolds(was: Trouble): void {
		if (this.#reads(was) !== true) return;
		const row =
			was.condition === undefined
				? undefined
				: this.ports.store.rowOf(was.condition);
		const ref = troubleRef(was.id);
		const buttons = troubleButtons(was)
			.map((one) => `「${TROUBLE_BUTTONS[one]}」`)
			.join("か");
		throw new Refusal(
			[
				`${ref}「${was.title}」は閉じていません: DevHub が上げた報告で、その原因がまだ続いています${row === undefined ? "" : ` (${row.text})`}。`,
				"原因がなくなれば、この報告はひとりでに閉じます。",
				`いまは、trouble show ${String(was.id)} で何が起きているかを読み、原因をなくしてください (メンバーの誤解なら agent send <a> --text "…" で正す)。あなたになくせないものは、マスターが報告の${buttons}で扱います。報告はマスターのボードに出ています。`,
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

	/** Reports whose leader's check is overdue (`TROUBLE_SCREENING_MS`): released by DevHub. */
	releaseOverdue(now: number): void {
		if (this.ports.network.away) return;
		for (const one of this.ports.store.troubles())
			if (
				inScreening(one) &&
				now - Math.max(one.at, this.ports.network.backAt ?? 0) >=
					TROUBLE_SCREENING_MS
			)
				this.releaseTrouble(one.id, {
					by: "devhub",
					reason: `リーダーの確認が ${timeLength(TROUBLE_SCREENING_MS)}で済まなかった`,
				});
	}

	/**
	 * `trouble separate N` (anyone's): blocking report `id` moved to a
	 * task of its own; its task's error state ends and the loop goes on.
	 */
	separateTrouble(
		id: TroubleId,
		moved: { readonly by: string; readonly reason?: string },
	): Trouble {
		const was = this.ports.store.requireTrouble(id);
		if (!troubleOpen(was))
			throw new Refusal(
				`${troubleRef(id)} is handled already.`,
				"この困りごとはもう扱い済みです。",
			);
		if (!was.blocking)
			throw new Refusal(
				`${troubleRef(id)} is separate already (on %${String(was.taskId)}).`,
				"この困りごとはもう別のタスクになっています。",
			);
		// A separate report lets the work go on; a stopped member's cannot
		// (it stands on the task while the stop reads, `MemberStops.kinds`).
		if (was.condition?.kind === "member_stopped")
			throw new Refusal(
				`${troubleRef(id)} はタスクのメンバーが止まっていることの報告です。別のタスクに移しても作業は進みません。「${TROUBLE_BUTTONS.retry}」でメンバーをまた動かせます。`,
				`この困りごとはタスクのメンバーが止まっていることの報告です。別のタスクに移しても作業は進みません。「${TROUBLE_BUTTONS.retry}」でメンバーをまた動かせます。`,
			);
		// Nor can that of a cause it shares with others.
		if (was.tasks !== undefined)
			throw new Refusal(
				`${troubleRef(id)} は ${was.tasks.map((one) => `%${String(one)}`).join(", ")} が同じ原因で止まっていることの報告です。別のタスクに移しても作業は進みません。原因がなくなれば、この報告はひとりでに閉じます。「${TROUBLE_BUTTONS.retry}」で、止まっているタスクすべてをいま試せます。`,
				`この困りごとは、いくつかのタスクが同じ原因で止まっていることの報告です。別のタスクに移しても作業は進みません。原因がなくなれば、この報告はひとりでに閉じます。「${TROUBLE_BUTTONS.retry}」で、止まっているタスクすべてをいま試せます。`,
			);
		const report = this.ports.store.separateTrouble(
			id,
			moved,
			this.ports.now(),
		);
		this.ports.host.log(
			`[trouble] ${troubleRef(id)} moved to %${String(report.taskId)} by ${moved.by}${moved.reason === undefined ? "" : `: ${moved.reason}`}`,
		);
		this.ports.publish();
		this.ports.schedule(this.ports.now());
		return report;
	}

	/**
	 * The person's handling of trouble `id` (`docs/orchestrator.md`,
	 * "困りごと"): one of the buttons it offers (`troubleButtons`), carried out
	 * here by rule (no profile runs). The master's words about it go by its
	 * task's own bar (`instruct`).
	 * - `retry` 「再試行」: closed, and what it says failed is done again
	 *   (`troubleHandled`); of a cause tasks share, done again for all of
	 *   them, the report left to what that shows (`StalledTasks.causeAgain`).
	 * - `close` 「閉じる」: the report as if it had never been raised
	 *   (`troubleHandled`): the rules it held back take over by themselves.
	 * - `seen` 「知らせを止める」, of a cause tasks share: it is before the
	 *   person no more (`Trouble.seen`), and stands as it did.
	 */
	handleTrouble(id: TroubleId, how: TroubleButton): Trouble {
		const store = this.ports.store;
		const was = store.requireTrouble(id);
		if (!troubleOpen(was))
			throw new Refusal(
				`${troubleRef(id)} is handled already.`,
				"この困りごとはもう扱い済みです。",
			);
		const offers = troubleButtons(was);
		if (!offers.includes(how)) {
			const can = offers.map((one) => `「${TROUBLE_BUTTONS[one]}」`).join("、");
			throw new Refusal(
				`${troubleRef(id)} does not offer 「${TROUBLE_BUTTONS[how]}」 now; it offers ${can}. Nothing was changed.`,
				how === "seen" && was.seen !== undefined
					? `この困りごとの知らせはもう止めてあります。原因がなくなれば、ひとりでに閉じます。いま押せるのは ${can} です。`
					: `この困りごとで押せるのは ${can} です。何も変えていません。`,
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
				`[trouble] ${troubleRef(id)}: the person knows: quiet until its cause is gone`,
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
			`[trouble] ${troubleRef(id)}: 「${TROUBLE_BUTTONS.retry}」: tried again for every task it stops`,
		);
		this.ports.stalls.causeAgain(was, cause);
		this.ports.observe();
		this.ports.publish();
		this.ports.schedule(this.ports.now());
		return store.requireTrouble(id);
	}

	/** The task trouble `one`'s event is about: its own, or the one it came from. */
	#troubleTask(one: Trouble): TaskIdOrNone {
		return one.blocking ? one.taskId : (one.about ?? one.taskId);
	}

	/**
	 * Trouble `id` handled `how`: closed. 「再試行」 (`retry`) also does
	 * again what it says failed — the one operation the report records:
	 * - its event (`ranOut`, the ladder's master rung): its rungs
	 *   cleared, so it is read again at quiescence and, still holding, told
	 *   again from its first responder, as a new event;
	 * - DevHub's own operation (`member_stopped`): a stopped member got going
	 *   again on its session;
	 * - an act for the task that keeps failing: tried now (`StalledTasks.again`);
	 * - an agent's report: the master's words to the task the report is
	 *   about, asking to try again (`MemberWords.carryWords`, to whoever receives them);
	 * - anything else DevHub reads each pass (words never taken, its own
	 *   records): read again by the next pass by itself.
	 * 「閉じる」 (`close`) makes the report as if it had never been raised:
	 * nothing it did stays in what drives
	 * the work. It kept nothing but itself and, for a rule-raised one, the
	 * ladder that climbed to it: however the report ends, that ladder starts
	 * again from its first responder (`#ladderAgain`), so the event, still
	 * standing, is told again as the usual flow tells it — never kept told
	 * on a rung of the master's. The report itself stays, handled, as
	 * history: inert. `over`: DevHub read what it reported over (a stop
	 * that cleared). The pass it is done in judges the task again as usual and publishes: what the report held back
	 * (a draft held under it, the nags, DevHub's raises) goes on by itself.
	 * Logged.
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
				? agentOfMarks(report.condition.marks)
				: undefined;
		if (stopped !== undefined)
			void this.ports.stops.retryStop(
				`${troubleRef(id)}: 「${TROUBLE_BUTTONS.retry}」`,
				stopped,
			);
		if (how === "retry" && report.origin !== "devhub")
			this.#askToTryAgain(report);
		const heldTask =
			how === "retry" && report.condition?.kind === "cleanup_leftovers"
				? parseSubject(report.condition.subject)
				: undefined;
		if (heldTask?.kind === "task") this.ports.endings.retryHeld(heldTask.id);
		const stalled =
			report.condition?.kind === "task_stalled"
				? parseSubject(report.condition.subject)
				: undefined;
		if (stalled?.kind === "task" && (how === "retry" || how === "close")) {
			const act = failedActIn(report.condition?.marks ?? "");
			this.ports.stalls.again(
				new Map([[stalled.id, new Set(act === undefined ? [] : [act])]]),
				how,
			);
		}
		if (event !== undefined) this.ports.ledger.ladderAgain(event);
		this.ports.host.log(
			`[trouble] ${troubleRef(id)} handled (${how})${
				stopped !== undefined
					? `: member_stopped of agent=${shortId(stopped)} run again now`
					: how === "retry" && report.origin !== "devhub"
						? ": the raiser asked to try again"
						: event === undefined
							? ""
							: `: ${event.kind} starts again from its first responder if it still stands`
			}`,
		);
		return report;
	}

	/**
	 * 「再試行」 on an agent's report: what failed was the agent's own act,
	 * so the master's words ask for it again — to whoever receives the
	 * master's words for the task the report is about (its member, else the
	 * leader), as any instruction (`MemberWords.carryWords`), which resumes the member.
	 * The task closed, nobody is asked.
	 */
	#askToTryAgain(report: Trouble): void {
		const task = this.ports.store.task(this.#troubleTask(report));
		if (task === undefined || task.done !== undefined) return;
		this.ports.memberWords.carryWords(
			task,
			this.ports.memberWords.wordsRecipient(task),
			`${troubleRef(report.id)}「${report.title}」にマスターが「${TROUBLE_BUTTONS.retry}」を押した: 直っているかもしれないので、止まったところからもう一度試してください。まだ同じなら、もう一度報告してください (devhub --tell trouble new …)。`,
			[],
		);
	}

	/**
	 * `trouble edit N` (`docs/orchestrator.md`, "困りごと"): open report `id`
	 * revised by `by` — anyone, member, leader or the person (a report is revised into a better one). It stays standing as it
	 * was (its number, its place in the order); the master sees the revised
	 * words, and the words it had are kept on it (`revisions`), with who and
	 * when, so the raiser's are never replaced without trace. Logged.
	 */
	reviseTrouble(
		id: TroubleId,
		change: { readonly title?: string; readonly markdown?: string },
		by: string,
	): Trouble {
		const store = this.ports.store;
		const was = store.requireTrouble(id);
		if (!troubleOpen(was))
			throw new Refusal(
				`${troubleRef(id)} はもう扱い済みです。報告を直せるのは開いている間だけです。`,
				"この困りごとはもう扱い済みです。報告を直せるのは開いている間だけです。",
			);
		const now = this.ports.now();
		const report = store.setTrouble(id, (one) =>
			reviseTrouble(one, change, by, now),
		);
		// A separate report's own task is named after it: renamed with it,
		// unless someone named it otherwise since.
		const own = store.task(report.taskId);
		if (
			own?.tracking === true &&
			own.done === undefined &&
			own.title === troubleTaskTitle(was) &&
			own.title !== troubleTaskTitle(report)
		)
			store.edit(own.id, { title: troubleTaskTitle(report) }, now);
		this.ports.host.log(
			`[trouble] ${troubleRef(id)} revised by ${by}${change.title === undefined ? "" : ` (title: ${report.title})`}`,
		);
		this.ports.publish();
		return report;
	}

	/**
	 * A trouble raised (`TaskStore.raiseTrouble`): blocking, on its task (the
	 * task's error state); separate, on a task of its own. One stands per
	 * condition: undefined, when one stands already. Shown at once, and on the desktop as an escalation is.
	 */
	raiseByDevhub(request: TroubleRequest): Trouble | undefined {
		const store = this.ports.store;
		if (store.off) {
			this.ports.host.log(
				`[trouble] not raised, the board is off: ${request.title}`,
			);
			return undefined;
		}
		const open = store.troubles().filter(troubleOpen);
		if (open.some((one) => sameCondition(one.condition, request.condition)))
			return undefined;
		const report = store.raiseTrouble(request, this.ports.now());
		this.ports.host.log(
			`[trouble] ${troubleRef(report.id)} raised (${report.origin}, ${report.blocking ? `blocking %${String(report.taskId)}` : `separate %${String(report.taskId)}${report.about === undefined ? "" : `, about %${String(report.about)}`}`}): ${report.title}`,
		);
		// Stronger than an escalation: what is shown on its task gives way now.
		this.ports.shownEscalations.watchOverridden();
		this.#readThenAlert(report);
		this.ports.publish();
		return report;
	}

	/**
	 * A leader turn's last words that could not be checked for the master
	 * (`leaderWords.ts`): a trouble DevHub raises, beside task `taskId`
	 * (0: none), quoting them. One stands per cause (`unreadWordsReport`): a turn failing the same way while it is open is logged only.
	 */
	unreadWords(words: UnreadWords, taskId: TaskIdOrNone): void {
		const report = this.raiseByDevhub({
			taskId,
			blocking: false,
			origin: "devhub",
			...unreadWordsReport(words, this.ports.now()),
		});
		if (report === undefined)
			this.ports.host.log(
				`[devhub] a trouble on leaders' words not checked (${words.failure.kind}) is open already: not raised again`,
			);
	}

	/** The readings waiting for the one running (`#readThenAlert`), oldest first. */
	readonly #readingQueue: (() => void)[] = [];

	/** Whether a reading runs: one at a time, each a session of its own. */
	#readingRuns = false;

	/**
	 * Report `report`, which DevHub raised by itself, read before the person
	 * is alerted (`docs/orchestrator.md`, "A reading before the person is
	 * told"): one `quick_text` step
	 * (`troubleReading`) says why it went wrong, added to the report as the
	 * step's reading (`troubleReadingSection`), then the alert goes. The
	 * report itself stands at once (its task, its key, its blocking): only
	 * the alert waits, at most `TROUBLE_READING_MS` from the raise. A
	 * reading that fails, says nothing, or does not come in time is logged
	 * and the alert goes with the report as raised. While this computer has no
	 * network the alert waits for it. Never a raise of its
	 * own — a reading's failure is the log's, so it cannot start another
	 * report or another reading. One reading at a time: a provider failing
	 * stops many members at once, and each reading is a session.
	 */
	#readThenAlert(report: Trouble): void {
		const read = this.ports.host.troubleReading;
		const ref = troubleRef(report.id);
		let alerted = false;
		/** The alert's bound, from the raise. */
		const bound: { timer?: { cancel(): void } } = {};
		const alert = (how: string): void => {
			if (alerted) return;
			alerted = true;
			bound.timer?.cancel();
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
		bound.timer = this.ports.host.setTimer(TROUBLE_READING_MS, () => {
			alert(
				`its reading did not come in ${String(TROUBLE_READING_MS / 1000)} s: alerted as raised`,
			);
		});
		const run = (): void => {
			if (alerted) {
				this.ports.host.log(
					`[trouble] ${ref}: not read: its alert went while it waited for another reading`,
				);
				this.#nextReading();
				return;
			}
			if (due() === undefined) {
				alert("not read");
				this.#nextReading();
				return;
			}
			this.#readingRuns = true;
			let released = false;
			const release = (): void => {
				if (released) return;
				released = true;
				this.#nextReading();
			};
			// A reading that outlives its bound frees the next one: a hung
			// start never stops the readings for good.
			const freeing = this.ports.host.setTimer(TROUBLE_READING_MS, release);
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
					freeing.cancel();
					release();
				});
		};
		this.#readingQueue.push(run);
		if (!this.#readingRuns) this.#nextReading();
	}

	/** The next reading waiting, started; none: none runs. */
	#nextReading(): void {
		this.#readingRuns = false;
		const next = this.#readingQueue.shift();
		next?.();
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
				markdown: `${was.markdown}${troubleReadingSection(reading)}`,
			}));
			this.ports.publish();
		} catch (error: unknown) {
			this.ports.host.log(
				`[trouble] ${troubleRef(id)}: its reading could not be added: ${failureText(error)}`,
			);
		}
	}
}
