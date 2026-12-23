/**
 * DevHub's own keeper of an Agent's goal, for a CLI that has none
 * (`GoalControls.by` "devhub"; `docs/agent-gui.md`, "A goal"). Claude's and
 * Codex's goals are their CLIs' and never come here.
 *
 * After each turn that completed, with nothing else going on, one
 * `quick_text` question judges whether the objective is met
 * (`goalPrompt`, `quickAsk.ts`). Not met, the Agent is sent back to work with
 * the reason, by the conversation's one send.
 *
 * # It always ends
 *
 * One rule (`look`), judged again after everything that happens: while the goal is
 * active, a turn is running, a check is out or due again at a time
 * (`RETRIES_MS`: one that failed), the keeper's own message is on its way, or
 * a message of the person's is ahead of it. Anything else — a turn that
 * failed, was stopped or was cut, a check that failed each time, a limit
 * reached — leaves the goal in a status that is not active, with why. So
 * there is no goal that reads as being worked toward and is not.
 *
 * # What it goes by
 *
 * The conversation is the account. `#marker` is its last message or turn's
 * end, and `GoalRecord.seen` the one the keeper has dealt with: a turn's end
 * past it is to be judged; still at it, the keeper's message is what comes
 * next; a message past it with the Agent idle is a turn that was cut. A
 * verdict is recorded before anything is sent on it, so a DevHub that
 * restarts asks again for a check that was out, sends a message it had not
 * sent, and never sends one twice.
 *
 * # Records
 *
 * Every change is one whole `GoalRecord`, a line of DevHub's own in the
 * journal. They are numbered: one read back that is not newer than what is
 * held changes nothing. A replay takes them (`restore`) and judges nothing
 * until the past has been read (`KeeperPorts.live`).
 */

import {
	standsHeld,
	type ConversationEvent,
	type Transcript,
	type TurnEndEntry,
	turnOf,
} from "../../../model/conversation.js";
import { activityExcerpt } from "../../../model/devhubEscalation.js";
import {
	type GoalRequest,
	type GoalStatus,
	goalOver,
} from "../../../model/goal.js";
import {
	GOAL_REASON_CHARS,
	goalPrompt,
	goalVerdict,
	QUICK_ASK_TIMEOUT_MS,
} from "../../orchestrator/quickAsk.js";
import { reasonOf } from "../../../model/failure.js";
import { reasonIn } from "../../../model/refusal.js";
import { failureReason } from "../../failureReason.js";
import { failureSaid } from "../../../model/providerWords.js";
import { ConversationRefused } from "./failures.js";
import { DueTimer } from "./dueSend.js";
import { RecordKeeper, type KeeperPorts } from "./keeper.js";
import type { WrittenWords } from "./heldQueue.js";
import type { OwnLine } from "./ownLines.js";

/** Checks in a row over turns that called no tool, after which it only talks. */
export const SILENT_CHECKS = 3;

/** The longest a check is waited for: the question's own bound, and its session's start. */
export const CHECK_TIMEOUT_MS = 2 * QUICK_ASK_TIMEOUT_MS;

/**
 * How long after each failure in a row of a turn's check it is asked for
 * again; one more ends it. The Agent is sent nothing meanwhile.
 */
export const RETRIES_MS: readonly number[] = [60_000, 5 * 60_000, 15 * 60_000];

/** A goal as it is kept: `checking` and `check-waiting` are only ever shown, of an active one. */
interface KeptGoal {
	readonly objective: string;
	readonly status: Exclude<GoalStatus, "checking" | "check-waiting">;
	/** Whether the Agent has been given the objective since it was set or gone on with. */
	readonly told: boolean;
	/** The last message or turn's end dealt with (`goalMarker`). */
	readonly seen: string;
	/** Checks that found it unmet. */
	readonly checks: number;
	/** How many of the last of them were in a row over a turn with no tool call. */
	readonly silent: number;
	/** What the turns since it was set spent, as their ends reported; undefined: none did. */
	readonly tokensUsed: number | undefined;
	readonly tokenBudget: number | undefined;
	/** The last message or turn's end when it was set: its spending is what comes after. */
	readonly since: string;
	/** What it had spent when the Agent it was set on was closed: its turns' ends are not in this journal. */
	readonly spentBefore?: number | undefined;
	/** `AgentGoal.lastReason`. */
	readonly reason: string | undefined;
	/** The check of the turn's end `end` failed so many times in a row, and is due again. */
	readonly retry?:
		| { readonly end: string; readonly failures: number; readonly at: number }
		| undefined;
}

/** `KeptGoal.seen` and `since` of a goal another Agent's close stopped: no entry of this journal, till it is resumed. */
const CLOSED = "closed";

export interface GoalRecord {
	/** Its place among the Agent's: a later one stands. */
	readonly n: number;
	/** None: it was cleared. */
	readonly goal: KeptGoal | undefined;
}

export interface GoalSettings {
	/** `[agents] goal_max_checks`. */
	readonly maxChecks: number;
}

/** Who judges a goal: main's, whichever process the conversation runs in. */
export interface GoalJudge {
	/** Rejects, with what to set and where, when no `quick_text` could answer now. */
	readonly ready: () => Promise<void>;
	/** One `quick_text` question: its reply. Rejects with why there is none. */
	readonly ask: (prompt: string) => Promise<string>;
}

/** The words that give the Agent its goal, first and when it is gone on with. */
export function goalOpening(objective: string): string {
	return `次の目標に取り組んでください。ターンが終わるたびに DevHub が達成したかを確認し、まだなら続きを頼みます。\n\n目標: ${objective}`;
}

/** The words that send it back to work after a check found the goal unmet. */
export function goalContinuation(reason: string): string {
	return `目標はまだ達成されていません: ${reason.replace(/[。.\s]+$/u, "")}。続けてください。`;
}

/** The conversation's last top-level message or turn's end; `start`: none yet. */
export function goalMarker(transcript: Transcript): {
	readonly id: string;
	readonly end: TurnEndEntry | undefined;
	/** Where in the entries it is; -1 for none. */
	readonly at: number;
} {
	const { entries } = transcript;
	for (let at = entries.length - 1; at >= 0; at -= 1) {
		const entry = entries[at]!;
		if (entry.kind === "turn-end") return { id: entry.id, end: entry, at };
		if (
			(entry.kind === "user" || entry.kind === "command") &&
			entry.parent === null
		)
			return { id: entry.id, end: undefined, at };
	}
	return { id: "start", end: undefined, at: -1 };
}

/** Whether the turn that ended at `at` called a tool. */
function calledTool(transcript: Transcript, at: number): boolean {
	for (let index = at - 1; index >= 0; index -= 1) {
		const entry = transcript.entries[index]!;
		if (entry.kind === "turn-end") return false;
		if (entry.kind === "tool") return true;
	}
	return false;
}

/** What a turn spent, by its own report: a goal's tokens leave out what the cache gave. */
function spentIn(end: TurnEndEntry): number | undefined {
	const { inputTokens, outputTokens } = end.usage ?? {};
	return inputTokens === undefined && outputTokens === undefined
		? undefined
		: (inputTokens ?? 0) + (outputTokens ?? 0);
}

/** What the turns that ended since the entry `since` spent; undefined: none reported any. */
function spentSince(transcript: Transcript, since: string): number | undefined {
	let spent: number | undefined;
	for (let index = transcript.entries.length - 1; index >= 0; index -= 1) {
		const entry = transcript.entries[index]!;
		if (entry.id === since) break;
		if (entry.kind !== "turn-end") continue;
		const one = spentIn(entry);
		if (one !== undefined) spent = (spent ?? 0) + one;
	}
	return spent;
}

/** Two of them together; undefined: neither was reported. */
function added(
	before: number | undefined,
	since: number | undefined,
): number | undefined {
	return before === undefined || since === undefined
		? (before ?? since)
		: before + since;
}

/** The Agent's last words, whole: what an excerpt cuts. */
function lastWords(transcript: Transcript, at: number): string | undefined {
	for (let index = at - 1; index >= 0; index -= 1) {
		const entry = transcript.entries[index]!;
		if (entry.kind === "turn-end") return undefined;
		if (entry.kind !== "assistant" || entry.parent !== null) continue;
		const words = entry.blocks
			.flatMap((block) =>
				block.kind === "text" ? [block.markdown.trim()] : [],
			)
			.filter((each) => each !== "")
			.join("\n");
		if (words !== "") return words;
	}
	return undefined;
}

/**
 * Whether the keeper's message is what comes next: nothing has happened since
 * it dealt with the last of the conversation, or the turn that ran as the
 * goal was set is over.
 */
function sendDue(
	goal: KeptGoal,
	marker: ReturnType<typeof goalMarker>,
): boolean {
	return (
		marker.id === goal.seen ||
		(!goal.told && marker.end?.outcome === "completed")
	);
}

export class GoalKeeper extends RecordKeeper<KeptGoal> {
	protected readonly origin = "goal";
	protected readonly shows = "goal";
	/** The check that is out: on which turn's end. */
	#check: { readonly end: string; readonly disarm: () => void } | undefined;
	/** Set while a check that failed is due again. */
	readonly #retry: DueTimer;

	constructor(
		ports: KeeperPorts,
		private readonly settings: () => GoalSettings,
		private readonly judge: GoalJudge,
	) {
		super(ports);
		this.#retry = new DueTimer(ports.clock, () => this.look());
	}

	override get busy(): boolean {
		return this.#check !== undefined;
	}

	/**
	 * It for the Agent opened again on its session: not worked toward till
	 * somebody resumes it, and then given to it again. What it has spent is
	 * carried as a number, the turns that spent it being another journal's.
	 */
	get reopened(): GoalRecord | undefined {
		const goal = this.value;
		if (goal === undefined || goalOver(goal.status)) return undefined;
		return {
			n: 1,
			goal: {
				...goal,
				...(goal.status === "active" || goal.status === "usage-limited"
					? {
							status: "paused",
							reason: "エージェントを閉じたため、一時停止しました。",
						}
					: {}),
				told: false,
				seen: CLOSED,
				since: CLOSED,
				spentBefore: goal.tokensUsed,
				retry: undefined,
			},
		};
	}

	protected line(n: number, goal: KeptGoal | undefined): OwnLine {
		return { type: "devhub_goal", record: { n, goal } };
	}

	/** A record of the journal's, as it is read. */
	restore(record: GoalRecord): void {
		this.read(record.n, record.goal);
	}

	/**
	 * What the person asks of the goal. Refused, with what to do instead,
	 * when it cannot be: a goal is never set or gone on with that nothing
	 * could check.
	 */
	async request(request: GoalRequest): Promise<void> {
		if (request.action === "set" || request.action === "resume") {
			if (request.action === "resume") this.#resumable();
			await this.judge.ready().catch((failure: unknown) => {
				throw new ConversationRefused(
					reasonIn(
						reasonOf(failure),
						(why) =>
							`the goal was not started: nothing can check whether it is met. ${why}`,
						(why) =>
							`目標を達成したか確かめられないため、始めていません。${why}`,
					),
					{ cause: failure },
				);
			});
		}
		switch (request.action) {
			case "set": {
				const at = goalMarker(this.ports.transcript()).id;
				this.#dropCheck();
				return this.asked({
					objective: request.objective,
					status: "active",
					told: false,
					seen: at,
					since: at,
					checks: 0,
					silent: 0,
					tokensUsed: undefined,
					tokenBudget: request.tokenBudget,
					reason: undefined,
				});
			}
			case "resume": {
				// Asked again: it may have changed while the profile was looked for.
				const goal = this.#resumable();
				if (goal.status === "active") {
					// Waiting to check again: at once, as if it had not failed.
					if (goal.retry === undefined || this.#check !== undefined) return;
					return this.asked({ ...goal, retry: undefined });
				}
				const transcript = this.ports.transcript();
				const { id, end } = goalMarker(transcript);
				const running = turnOf(transcript.state) === "running";
				// A turn that ended unjudged is judged, one running will be: else
				// the Agent is given the goal again. An Agent opened again has not
				// been given it: whatever its turns did was not toward it.
				const judged =
					goal.seen !== CLOSED &&
					(running || (end?.outcome === "completed" && end.id !== goal.seen));
				return this.asked({
					...goal,
					status: "active",
					silent: 0,
					since: goal.since === CLOSED ? id : goal.since,
					...(judged ? {} : { told: false, seen: id, reason: undefined }),
				});
			}
			case "pause": {
				const goal = this.#set("止める");
				if (goal.status === "paused") return;
				if (goal.status !== "active" && goal.status !== "usage-limited")
					throw new ConversationRefused(
						"この目標はもう進んでいないので、一時停止するものがありません。外すには /goal clear を使ってください。",
					);
				this.#dropCheck();
				return this.asked({ ...goal, status: "paused", retry: undefined });
			}
			case "clear":
				this.#set("外す");
				this.#dropCheck();
				return this.asked(undefined);
		}
	}

	#set(what: string): KeptGoal {
		if (this.value === undefined)
			throw new ConversationRefused(
				`${what}目標がありません。/goal <目標> で決められます。`,
			);
		return this.value;
	}

	#resumable(): KeptGoal {
		const goal = this.#set("再開する");
		if (goalOver(goal.status))
			throw new ConversationRefused(
				"この目標は終わっているので再開できません。続けるには /goal <目標> で決め直してください。",
			);
		return goal;
	}

	/** Nothing goes on by itself then, the goal included, read back as much as now. */
	override programGone(): void {
		this.#pause("エージェントのプログラムが止まったため");
	}

	/**
	 * The one rule (see "It always ends"), after `events`, all of what one line
	 * came to, or anything else that may have changed what decides it.
	 */
	look(events: readonly ConversationEvent[] = []): void {
		let goal = this.value;
		if (goal === undefined || !this.followed || !this.ports.live()) return;
		const transcript = this.ports.transcript();
		const { state } = transcript;
		const running = turnOf(state) === "running";
		if (goal.status === "usage-limited" && running) {
			this.#change({ ...goal, status: "active" });
			return;
		}
		if (goal.status !== "active") return;
		if (events.some(({ type }) => type === "rewound"))
			return this.#pause("会話を巻き戻したため");
		if (events.some(({ type }) => type === "session-switched"))
			return this.#pause("別のセッションに移ったため");
		if (state.phase === "broken")
			return this.#pause(`会話が止まったため (${state.failure.detail})`);
		const next = transcript.pending.find(
			(each) => each.state.kind !== "review",
		);
		if (next !== undefined && standsHeld(next))
			return this.#pause("送れなかったメッセージが残っているため");
		const marker = goalMarker(transcript);
		if (
			this.#check !== undefined &&
			(running || this.#check.end !== marker.id)
		) {
			// The conversation went on: what the check says is of the past.
			this.#dropCheck();
			this.draw();
		}
		if (goal.retry !== undefined && (running || goal.retry.end !== marker.id)) {
			goal = { ...goal, retry: undefined };
			this.#change(goal);
		}
		if (this.busy || this.saying) return;
		if (goal.retry !== undefined) {
			const { at } = goal.retry;
			if (this.ports.clock.now() < at) {
				if (this.#retry.at !== at) this.#retry.arm(at);
				return;
			}
		}
		if (!this.#free()) return;
		if (sendDue(goal, marker)) return this.#send();
		if (marker.end === undefined)
			return this.#pause("ターンが最後まで進まずに止まったため");
		this.#settle(goal, transcript, marker.end, marker.at);
	}

	/**
	 * Whether its message is what goes next. What runs in the background may
	 * bring a turn of its own, and is work not done yet; what else DevHub has
	 * to say by itself goes first.
	 */
	#free(): boolean {
		return (
			this.ports.free() &&
			this.ports.transcript().backgroundTasks.length === 0 &&
			this.ports.saying().every((each) => each === this.origin)
		);
	}

	/** A turn has ended that the keeper has not dealt with. */
	#settle(
		goal: KeptGoal,
		transcript: Transcript,
		end: TurnEndEntry,
		at: number,
	): void {
		if (end.outcome !== "completed") {
			if (end.stopped?.kind === "limit")
				return this.#change({ ...goal, status: "usage-limited", seen: end.id });
			const failed =
				end.detail === undefined ? undefined : failureSaid(end.detail).words;
			return this.#pause(
				end.outcome === "interrupted"
					? "ターンが止められたため"
					: `ターンが失敗したため${failed === undefined ? "" : ` (${failed})`}`,
			);
		}
		if (goal.tokenBudget !== undefined && spentIn(end) === undefined)
			return this.#pause(
				"エージェントが使ったトークン数を報告せず、上限を守れないため",
			);
		this.#judge(goal, transcript, end, at);
	}

	#judge(
		goal: KeptGoal,
		transcript: Transcript,
		end: TurnEndEntry,
		at: number,
	): void {
		const failed = (why: string) => {
			const failures = (goal.retry?.failures ?? 0) + 1;
			const wait = RETRIES_MS[failures - 1];
			this.#change(
				wait === undefined
					? {
							...goal,
							status: "check-failed",
							reason: `${String(failures)} 回続けて確認できませんでした。${why}`,
						}
					: {
							...goal,
							reason: why,
							retry: {
								end: end.id,
								failures,
								at: this.ports.clock.now() + wait,
							},
						},
			);
		};
		const excerpt = activityExcerpt(
			transcript.entries,
			transcript.backgroundTasks,
			this.ports.clock.now(),
			() => undefined,
		);
		const check = {
			end: end.id,
			disarm: this.ports.clock.after(CHECK_TIMEOUT_MS, () => {
				if (this.#check !== check) return;
				this.#check = undefined;
				failed(
					`達成を確かめる短い問いに ${String(CHECK_TIMEOUT_MS / 1000)} 秒以内に答えがありませんでした。`,
				);
				this.look();
			}),
		};
		this.#check = check;
		this.draw();
		const after: KeptGoal = {
			...goal,
			seen: end.id,
			retry: undefined,
			tokensUsed: added(goal.spentBefore, spentSince(transcript, goal.since)),
		};
		const silent = calledTool(transcript, at) ? 0 : goal.silent + 1;
		this.judge
			.ask(goalPrompt(goal.objective, excerpt ?? "", lastWords(transcript, at)))
			.then(
				(reply) => {
					if (this.#check !== check) return;
					this.#dropCheck();
					const verdict = goalVerdict(reply);
					if (verdict === undefined)
						return failed(
							`達成を確かめる短い問いの答えが読めませんでした: ${reply.trim().slice(0, GOAL_REASON_CHARS) || "(空の答え)"}`,
						);
					this.#take(after, verdict, silent);
				},
				(failure: unknown) => {
					if (this.#check !== check) return;
					this.#dropCheck();
					failed(failureReason(failure, "a goal was not checked"));
				},
			)
			.finally(() => this.look());
	}

	#take(
		goal: KeptGoal,
		verdict: NonNullable<ReturnType<typeof goalVerdict>>,
		silent: number,
	): void {
		if (verdict.kind === "met")
			return this.#change({
				...goal,
				status: "complete",
				reason: verdict.reason === "" ? undefined : verdict.reason,
			});
		const reason = verdict.reason;
		if (verdict.kind === "impossible")
			return this.#change({ ...goal, status: "blocked", reason });
		const unmet = { ...goal, checks: goal.checks + 1, silent, reason };
		const { tokenBudget, tokensUsed } = goal;
		if (tokenBudget !== undefined && (tokensUsed ?? 0) >= tokenBudget)
			return this.#change({ ...unmet, status: "budget-limited" });
		if (unmet.checks >= this.settings().maxChecks)
			return this.#change({ ...unmet, status: "check-limited" });
		if (silent >= SILENT_CHECKS)
			return this.#change({
				...unmet,
				status: "blocked",
				reason: `${String(SILENT_CHECKS)} ターン続けて、何も実行せずに答えただけでした。${reason}`,
			});
		this.#change(unmet);
	}

	#send(): void {
		this.say({ due: () => this.isDue, take: () => this.take() })
			.catch((failure: unknown) =>
				this.#pause(
					`続きのメッセージを送れなかったため (${failureReason(failure, "a goal's message was not sent")})`,
				),
			)
			.finally(() => this.look());
	}

	/** Whether its message is still what comes next. */
	get isDue(): boolean {
		return (
			this.value?.status === "active" &&
			this.#free() &&
			sendDue(this.value, goalMarker(this.ports.transcript()))
		);
	}

	/**
	 * In the turnstile, as the message is written: its words, and the record
	 * to keep before it is, or nothing when it is not due after all (the
	 * person spoke, paused or cleared it meanwhile).
	 */
	take(): WrittenWords | undefined {
		const goal = this.value;
		if (goal === undefined || !this.isDue) return undefined;
		const marker = goalMarker(this.ports.transcript());
		const text =
			goal.reason === undefined
				? goalOpening(goal.objective)
				: goalContinuation(goal.reason);
		return {
			text,
			own: this.become({ ...goal, told: true, seen: marker.id }),
		};
	}

	protected halt(): void {
		this.#dropCheck();
		this.#retry.disarm();
	}

	#pause(why: string): void {
		const goal = this.value;
		if (goal?.status !== "active" && goal?.status !== "usage-limited") return;
		this.#dropCheck();
		this.#change({
			...goal,
			status: "paused",
			reason: `${why}、一時停止しました。`,
		});
	}

	#dropCheck(): void {
		this.#check?.disarm();
		this.#check = undefined;
	}

	#change(next: KeptGoal): void {
		// Only a goal that goes on is checked again.
		this.decide(
			next.status === "active" ? next : { ...next, retry: undefined },
		);
	}

	protected draw(): void {
		const goal = this.value;
		if (goal?.retry === undefined) this.#retry.disarm();
		const waiting = this.#check === undefined ? goal?.retry : undefined;
		this.ports.show({
			type: "goal",
			goal:
				goal === undefined
					? undefined
					: {
							objective: goal.objective,
							status:
								goal.status === "active" && this.#check !== undefined
									? "checking"
									: waiting !== undefined
										? "check-waiting"
										: goal.status,
							tokensUsed: goal.tokensUsed,
							tokenBudget: goal.tokenBudget,
							timeUsedSeconds: undefined,
							checks: goal.checks,
							lastReason: goal.reason,
							...(waiting === undefined ? {} : { retryAt: waiting.at }),
						},
		});
	}
}
