import { type AgentId } from "../../model/ids.js";
import { limitStopOf, type AgentStop } from "../../model/agentReading.js";
import type { Ledger } from "./ledger.js";
import { usageLimitText, type Row } from "../../model/row.js";
import { troubleRef } from "../../model/raised.js";
import { beingClosed } from "../../model/close.js";
import {
	memberCondition,
	agentMarks,
	taskCondition,
	agentOfMarks,
	sameCondition,
	readUsageLimitMarks,
	usageLimitMarks,
} from "../../model/condition.js";
import type { TaskId } from "../../model/orchestrationIds.js";
import {
	agentWorks,
	SILENT_TURN_MS,
	silentTooLong,
} from "../../model/memberState.js";
import type { ModeSwitch } from "./modeSwitch.js";
import type { Troubles, TroubleRequest } from "./troubles.js";
import type { TaskTelling } from "./taskTelling.js";
import type { MemberWords } from "./memberWords.js";
import { turnReadable } from "../../model/turns.js";
import { limitResumeMessage } from "./memberMessages.js";
import { dateTime } from "../../model/clockTime.js";
import { failureText, reasonOf } from "../../model/failure.js";
import type { Agent } from "../../model/agent.js";
import { limitOverAt } from "../../model/conversationReadings.js";
import { TITLE_LIMIT } from "../../model/escalationChecks.js";
import { LIMIT_WAIT, LIMIT_REOPEN } from "../../model/escalationKinds.js";
import type { Task } from "../../model/tasks.js";
import {
	agentsByTask,
	agentsTaken,
	recordOf,
	taskTaking,
} from "../../model/taskPresence.js";
import { MemberRuns } from "./runBackground.js";
import { NetworkWatch } from "./networkWatch.js";
import { TROUBLE_BUTTONS, troubleOpen } from "../../model/troubles.js";
import { limitResetAt } from "../../model/conversationReadings.js";
import { signInCommand } from "../../model/providerWords.js";
import type { TaskStore } from "./taskStore.js";
import { shortId, clockAt } from "./eventWords.js";
import { injected } from "../../model/injectedTexts.js";
import { reasonIn } from "../../model/refusal.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import { agentOf, type KindReadings } from "./conditions.js";
import type { Members } from "./members.js";

/**
 * How long a CLI stopped at a usage limit nobody said the reset of is
 * taken as stopped, for picking a profile (`usageWaits`): a day, the
 * longest a plan's short window runs — longer windows say their reset.
 */
export const UNKNOWN_RESET_MS = 24 * 60 * 60_000;

export interface MemberStopsPorts {
	/** What the service was handed. */
	readonly host: Pick<
		OrchestratorServicePorts,
		| "log"
		| "retryAgent"
		| "limitResumeWhenTold"
		| "setTimer"
		| "agents"
		| "closeAgent"
	>;
	readonly store: Pick<
		TaskStore,
		| "openTaskOf"
		| "requireTask"
		| "rowOf"
		| "setTrouble"
		| "tasks"
		| "troubles"
		| "unbind"
	>;
	readonly now: () => number;
	readonly observe: () => void;
	readonly network: NetworkWatch;
	readonly members: Members;
	/** `run_background` for members' runs (`runBackground.ts`). */
	readonly runs: MemberRuns;
	readonly ledger: () => Ledger;
	readonly modes: ModeSwitch;
	readonly troubles: () => Troubles;
	readonly telling: () => TaskTelling;
	readonly memberWords: () => MemberWords;
}

/**
 * A member stopped — by its CLI's usage limit, for want of a network, by a
 * failure, or silent on DevHub's words — and when it goes on. A stop is read
 * off the roster each pass; kept here is only what is under way: the agents
 * being got going again, those that wait for the network, the timer of the
 * next reset, and the CLIs a reopened member left at their limit.
 */
export class MemberStops {
	constructor(private readonly ports: MemberStopsPorts) {}

	/** What stops a member, as DevHub reads and raises it (`Conditions`). */
	readonly kinds: KindReadings<
		"usage_limit" | "member_stopped" | "words_untaken"
	> = {
		// The wait is the row itself: it outlives the stopped agent.
		usage_limit: {
			reads: (condition) => this.ports.store.rowOf(condition) !== undefined,
			raise: (agents) => {
				this.#raiseLimits(agents);
			},
		},
		member_stopped: {
			sessions: true,
			reads: (condition, agents) => {
				const id = agentOfMarks(condition.marks);
				if (id === undefined) return false;
				if (this.#retrying.has(id)) return true;
				const task = this.ports.store.openTaskOf(condition);
				const agent = agents.find((one) => one.id === id);
				return (
					task !== undefined &&
					agent !== undefined &&
					(agent.notRead || this.stoppedOf(task, agents)?.id === id)
				);
			},
			raise: (agents) => {
				this.#raiseStops(agents);
			},
		},
		words_untaken: {
			sessions: true,
			reads: (condition, agents) =>
				this.#wordsUntaken(agentOf(condition, agents)),
			raise: (agents) => {
				this.#raiseWordsUntaken(agents);
			},
		},
	};

	/**
	 * Each member silent on DevHub's words (written to, nothing taken,
	 * nothing said, `SILENT_TURN_MS`): DevHub could not reach it, so it raises
	 * a blocking trouble on its task, its transcript just before added once
	 * read. Never on a read path (`TaskStates.moment` writes nothing).
	 */
	#raiseWordsUntaken(agents: readonly Agent[]): void {
		const { store } = this.ports;
		const now = this.ports.now();
		for (const [id, own] of agentsByTask(store.tasks(), agents)) {
			const task = store.requireTask(id);
			for (const agent of own) {
				const since = this.#untakenSince(agent, now);
				if (since === undefined) continue;
				const raised = this.ports.troubles().raiseByDevhub({
					taskId: task.id,
					blocking: true,
					origin: "devhub",
					condition: memberCondition("words_untaken", task.id, agent.id),
					title:
						`メンバー ${agent.name} が、DevHub の書いた語を ${String(SILENT_TURN_MS / 60_000)} 分取らない`.slice(
							0,
							TITLE_LIMIT,
						),
					markdown: [
						`DevHub がメンバー ${agent.name} の CLI に書いた語が、${String(SILENT_TURN_MS / 60_000)} 分取られていない。メンバーは何も言っていない。`,
						`- 書いて黙り始めた時刻: ${dateTime(since)} / 状態: ${agent.workStatus}`,
					].join("\n"),
				});
				if (raised === undefined) continue;
				this.ports
					.telling()
					.attachTranscript(agent.id, `words_untaken ${agent.id}`, (text) => {
						this.ports.store.setTrouble(raised.id, (was) => ({
							...was,
							markdown: `${was.markdown}\n\n${text}`,
						}));
					});
			}
		}
	}

	/** Since when `agent`'s CLI has not taken what DevHub wrote, once that is too long (`silentTooLong`). */
	#untakenSince(agent: Agent, now: number): number | undefined {
		return agentWorks(agent)
			? silentTooLong(
					agent.reading.injection.silentSince,
					this.ports.network,
					now,
				)
			: undefined;
	}

	/** Whether `agent` has not taken what DevHub wrote for too long (`#untakenSince`): not while there is no network, which says nothing of it. */
	#wordsUntaken(agent: Agent | undefined): boolean {
		return (
			agent !== undefined &&
			(this.ports.network.away
				? agent.reading.injection.silentSince !== undefined
				: this.#untakenSince(agent, this.ports.now()) !== undefined)
		);
	}

	/**
	 * The agent of task `task` that stands stopped by a failure
	 * (`Agent.stop`, `agentStop`), read off the roster now — level:
	 * nothing about it is kept. One DevHub is getting going again on the
	 * person's 「再試行」 (`#retrying`) stands stopped until it goes: nothing
	 * is sent to it meanwhile.
	 */
	stoppedOf(task: Task, agents: readonly Agent[]): Agent | undefined {
		if (task.done !== undefined) return undefined;
		// Whose it is is asked of a stopped one alone: most rosters have none,
		// and this is read of every task at every board.
		return agents.find(
			(one) =>
				one.stop !== undefined &&
				turnReadable(one) &&
				taskTaking(this.ports.store.tasks(), one.id, agents)?.id === task.id,
		);
	}

	/**
	 * The agents DevHub is getting going again on a stop's 「再試行」, until
	 * that settled: an action in flight, never a fact about the agent (the
	 * stop is read from it again once it settles).
	 */
	readonly #retrying = new Set<AgentId>();

	/**
	 * Each task's member stopped by a failure (`Agent.stop`, one reading
	 * for every CLI: `agentStop`; docs/orchestrator.md, "Stopped members"):
	 * a member that cannot run until something outside it is put right — a
	 * sign-in, its provider or CLI, DevHub — which is what a trouble
	 * stands for. Level, both ways, one report per stopped agent: raised, blocking its task, while the stop reads and none
	 * stands for it; closed by DevHub (`over`) once the stop no longer
	 * reads (the agent got going again, from its own notice or the Sidebar,
	 * or closed). Its 「再試行」 gets the agent going again on its session
	 * (`retryStop`); its 「閉じる」 only closes it, and a stop still read
	 * then is reported again by the next pass. The task holds no slot
	 * meanwhile (`Members.waitsOnPerson`), and nothing is sent to its member
	 * (`MemberWords.toMember`).
	 *
	 * Nothing of it is stored beyond the report: a restart of DevHub reads
	 * the stop again off the conversation's journal.
	 */
	#raiseStops(agents: readonly Agent[]): void {
		const store = this.ports.store;
		for (const id of [...this.#networkStops])
			if (agents.find((one) => one.id === id)?.stop === undefined)
				this.#networkStops.delete(id);
		for (const task of store.tasks()) {
			if (task.done !== undefined || task.tracking === true) continue;
			const agent = this.stoppedOf(task, agents);
			const stop = agent?.stop;
			if (agent === undefined || stop === undefined) continue;
			// Its report was handled by getting it going again: not a new one.
			if (this.#retrying.has(agent.id)) continue;
			if (this.#stoppedByNetwork(task, agent.id, stop)) continue;
			const raised = this.ports
				.troubles()
				.raiseByDevhub(this.#stopReport(task, agent, stop));
			if (raised !== undefined) {
				// The words it stopped on are over now (`started`): released
				// before the next pass reads the member as busy.
				this.ports.runs.settle();
				this.ports.host.log(
					`[stop] %${String(task.id)}: ${shortId(agent.id)} stopped (${stop.kind}): ${troubleRef(raised.id)}; the task holds no slot`,
				);
			}
		}
	}

	/** The members that stopped with the network away, or just back: got going again once it is there (`#stoppedByNetwork`). */
	readonly #networkStops = new Set<AgentId>();

	/** The return of the network each member was last got going again after: once for each. */
	readonly #networkRestarts = new Map<AgentId, number | undefined>();

	/**
	 * Whether task `task`'s member `id` stopped (`stop`) for want of a network,
	 * and is DevHub's to get going again, not a report: found stopped while it
	 * is away or just back. It goes on once there is one, as on the person's
	 * 「再試行」; stopped again after that, it is a stop like any. A sign-in
	 * refused is the person's whatever the network.
	 */
	#stoppedByNetwork(task: Task, id: AgentId, stop: AgentStop): boolean {
		if (stop.kind === "sign_in") return false;
		const { away, backAt } = this.ports.network;
		const now =
			this.ports.network.excuses() &&
			(away ||
				!this.#networkRestarts.has(id) ||
				this.#networkRestarts.get(id) !== backAt) &&
			!this.ports.store
				.troubles()
				.some(
					(one) =>
						troubleOpen(one) &&
						one.condition?.kind === "member_stopped" &&
						one.condition.marks === agentMarks(id),
				);
		if (!now && !this.#networkStops.has(id)) return false;
		if (away) {
			this.#networkStops.add(id);
			return true;
		}
		this.#networkStops.delete(id);
		this.#networkRestarts.set(id, backAt);
		void this.retryStop(
			`%${String(task.id)}: stopped for want of a network, which is back`,
			id,
		);
		return true;
	}

	/**
	 * The trouble of member `agent` of `task` stopped by `stop`: what
	 * failed in its own words, and what 「再試行」 does — for a sign-in, the
	 * command that signs the CLI in on the agent's machine (`signInCommand`).
	 */
	#stopReport(task: Task, agent: Agent, stop: AgentStop): TroubleRequest {
		const cli = agent.profile.kind;
		const said = stop.reason.shown.split("\n")[0] ?? "";
		const what =
			stop.kind === "sign_in"
				? `${cli} のサインインが切れた（プロバイダにサインインしていない）`
				: stop.kind === "failed"
					? `${cli} が失敗した（プロバイダか CLI のプロセスの失敗）`
					: `DevHub が ${cli} の会話を読めなくなった（DevHub の失敗）`;
		return {
			taskId: task.id,
			blocking: true,
			origin: "devhub",
			condition: memberCondition("member_stopped", task.id, agent.id),
			reason: stop.reason,
			title:
				`${stop.kind === "sign_in" ? `${cli} のサインイン切れ` : stop.kind === "failed" ? `${cli} の失敗` : "DevHub の不具合"}: %${String(task.id)} のメンバー ${agent.name} が止まった`.slice(
					0,
					TITLE_LIMIT,
				),
			markdown: [
				`**${agent.name}**（%${String(task.id)}）は ${what}ため止まっています。止まったターンは失われていません。`,
				...(said === "" ? [] : ["", `> ${said}`]),
				"",
				stop.kind === "sign_in"
					? `- 「${TROUBLE_BUTTONS.retry}」: ${cli} にサインインし直してから押す（エージェントのマシンのターミナルで \`${signInCommand(cli)}\`、またはエージェントの通知の「ターミナルを開いてサインイン」）。DevHub が CLI を同じセッションで起動し直し、止まったところから続けさせる。`
					: `- 「${TROUBLE_BUTTONS.retry}」: DevHub が CLI を同じセッションで起動し直し、止まったところから続けさせる。`,
				`- 「${TROUBLE_BUTTONS.close}」: この報告を閉じるだけ。まだ止まっていれば、また上がる。別のプロファイルで始め直すなら、エージェントを閉じるか、リーダーとの会話で頼む。`,
				"",
				"DevHub がしたこと: タスクを実行枠から外し、メンバーには何も送っていない（止まっている間の知らせは待っていて、動き出せば届く）。",
			].join("\n"),
		};
	}

	/**
	 * A stop's 「再試行」: the stopped agent got going again (`retryAgent`). Whatever comes
	 * of it, the stop is read again afterwards: cleared, the member works;
	 * still standing, it is reported again, the failure in the log.
	 */
	async retryStop(why: string, agentId: AgentId): Promise<void> {
		if (this.#retrying.has(agentId)) return;
		this.#retrying.add(agentId);
		this.ports.host.log(`[stop] ${why}: ${shortId(agentId)} gets going again`);
		try {
			await this.ports.host.retryAgent(agentId);
		} catch (error: unknown) {
			this.ports.host.log(
				`[stop] ${why}: ${shortId(agentId)} could not get going again: ${failureText(error)}`,
			);
		} finally {
			this.#retrying.delete(agentId);
			this.ports.observe();
		}
	}

	/**
	 * Each member stopped at its CLI's usage limit (`limitStopOf`,
	 * read off the CLI's own failure: `limitStop`, `usageLimitSaid`): its
	 * task waits on the reset (a `usage_limit` row for each stop, kept across
	 * a restart; with more than one, until the last: `Ledger.limitOf`),
	 * holding no slot; when it goes on is left to it (`limitResumeWhenTold`: DevHub resumes
	 * it through `max_running`); and DevHub raises a `usage_limit` on the
	 * task — the CLI, the reset, the task — whose buttons are
	 * 「上限回復まで待つ」 and 「閉じて開き直す」. A stop already waited on
	 * changes nothing but its reset, when it is said later. A member that
	 * moved on (at work again, its stop no longer standing) ends the wait.
	 * Level: read each pass.
	 */
	#raiseLimits(agents: readonly Agent[]): void {
		const store = this.ports.store;
		const now = this.ports.now();
		const taken = agentsByTask(store.tasks(), agents);
		for (const task of store.tasks()) {
			if (task.done !== undefined || task.tracking === true) continue;
			const own = taken.get(task.id) ?? [];
			for (const wait of this.ports.ledger().limits(task.id)) {
				const on = readUsageLimitMarks(wait.marks);
				const agent = own.find((one) => one.id === on?.agentId);
				if (
					on === undefined ||
					agent === undefined ||
					limitStopOf(agent.reading) !== undefined ||
					!agentWorks(agent)
				)
					continue;
				this.#limitsOver(task.id, [wait]);
				this.ports.host.log(
					`[usage] %${String(task.id)}: ${shortId(on.agentId)} moved on: the wait on ${on.cli}'s reset is over`,
				);
			}
			for (const agent of own) {
				const stop = limitStopOf(agent.reading);
				// One being stopped (「閉じて開き直す」, the person's Stop) is
				// going away: its stop is no member waiting on a reset.
				if (stop === undefined || beingClosed(agent) || !turnReadable(agent))
					continue;
				const cli = agent.profile.kind;
				const condition = taskCondition(
					"usage_limit",
					task.id,
					usageLimitMarks({ agentId: agent.id, cli, entry: stop.entry }),
				);
				const same = this.ports
					.ledger()
					.limits(task.id)
					.find((one) => sameCondition(one, condition));
				const resetsAt = limitResetAt(
					stop,
					this.ports.modes.usage.clis.find((one) => one.cli === cli)?.windows,
					same?.at ?? now,
				);
				if (same !== undefined) {
					if (same.until === undefined && resetsAt !== undefined)
						this.ports
							.ledger()
							.setLimits(task.id, (rows) =>
								rows.map((one) =>
									sameCondition(one, same) ? { ...one, until: resetsAt } : one,
								),
							);
					continue;
				}
				// In place of this agent's earlier stop, and of those of agents
				// that are gone.
				this.ports.ledger().setLimits(task.id, (rows) => [
					...rows.filter((row) => {
						const id = readUsageLimitMarks(row.marks)?.agentId;
						return id !== agent.id && own.some((one) => one.id === id);
					}),
					{
						...condition,
						text: usageLimitText(cli),
						at: now,
						...(resetsAt === undefined ? {} : { until: resetsAt }),
					},
				]);
				this.ports.host.limitResumeWhenTold(agent.id);
				// The start or words it stopped on are over now (`started`):
				// released before the raise reads the member as busy.
				this.ports.runs.settle();
				this.ports.host.log(
					`[usage] %${String(task.id)}: ${shortId(agent.id)} stopped at ${cli}'s usage limit (resets ${resetsAt === undefined ? "?" : new Date(resetsAt).toISOString()}): the task waits on the reset, holding no slot`,
				);
				this.ports.telling().raiseDevhub({
					taskId: task.id,
					condition,
					agentId: agent.id,
					title:
						`${cli} の使用上限: %${String(task.id)} のメンバー ${agent.name} が止まった`.slice(
							0,
							TITLE_LIMIT,
						),
					markdown: [
						`**${agent.name}**（%${String(task.id)}）が ${cli} の使用上限で止まりました（リセット: ${resetsAt === undefined ? "不明" : clockAt(resetsAt, now)}）。`,
						...(stop.detail === undefined
							? []
							: [`> ${stop.detail.split("\n")[0] ?? ""}`]),
						"",
						`- 「${LIMIT_WAIT}」: リセット後に同じセッションで再開する。`,
						`- 「${LIMIT_REOPEN}」: この担当を閉じ、リーダーが選ぶ別のプロファイルで新しい担当を起動する。`,
					].join("\n"),
					options: [LIMIT_WAIT, LIMIT_REOPEN],
					recommendation: {
						text: `${LIMIT_WAIT}: リセット後に同じセッションで再開する`,
						option: LIMIT_WAIT,
						reversible: true,
						undo: `待つあいだに「${LIMIT_REOPEN}」を選び直せない場合は、リーダーに別のプロファイルでの起動を頼む`,
					},
				});
			}
		}
	}

	/** The waits `over` of task `id` have ended. */
	#limitsOver(id: TaskId, over: readonly Row[]): void {
		this.ports
			.ledger()
			.setLimits(id, (rows) =>
				rows.filter((row) => !over.some((one) => sameCondition(one, row))),
			);
	}

	/**
	 * Each task whose usage wait's reset has come (`Members.waitsOnReset` no
	 * more): its member resumed on its session — the stopped agent written
	 * to, or its session resumed when it was closed meanwhile — as a
	 * member's run through `max_running`, which takes a slot again; then,
	 * once nobody works on the task, each other agent of it that still
	 * stands stopped, the same way. A
	 * wait is cleared once the words were taken; the `usage_limit` still
	 * open is withdrawn then by the member running ("An escalation and a
	 * running member"). With no member to resume the wait just ends: the
	 * loop asks the leader for one. A timer brings the pass at the reset.
	 */
	resumeAfterReset(agents: readonly Agent[]): void {
		const store = this.ports.store;
		let next: number | undefined;
		for (const task of store.tasks()) {
			const wait = this.ports.ledger().limitOf(task.id);
			if (wait === undefined) continue;
			if (this.ports.members.waitsOnReset(task.id)) {
				if (wait.until !== undefined) {
					const due = limitOverAt(wait.until);
					if (next === undefined || due < next) next = due;
				}
				continue;
			}
			if (this.ports.runs.fields(task.id).has("resume")) continue;
			if (this.ports.runs.inFlightStart(task.id) !== undefined) continue;
			const holder = this.ports.members.holderOf(task, agents);
			if (holder.kind === "sessionsNotRead" || holder.kind === "unfollowed")
				continue;
			const member = recordOf(holder)?.agentId;
			const own = agentsTaken(task, store.tasks(), agents);
			const rows = this.ports.ledger().limits(task.id);
			// Another agent's of the task, stopped still; any other row is the
			// member's, under this id or the one its session had before.
			const others = rows.filter((row) => {
				const id = readUsageLimitMarks(row.marks)?.agentId;
				return own.some(
					(one) =>
						one.id === id &&
						one.id !== member &&
						limitStopOf(one.reading) !== undefined,
				);
			});
			const members = rows.filter((row) => !others.includes(row));
			if (member === undefined) this.#limitsOver(task.id, members);
			const toMember = member !== undefined && members.length > 0;
			const over = toMember ? members : others.slice(0, 1);
			const stop = readUsageLimitMarks(over[0]?.marks ?? "");
			if (stop === undefined || (!toMember && own.some(agentWorks))) continue;
			const agentId = toMember ? member : stop.agentId;
			const { cli } = stop;
			this.ports.host.log(
				`[usage] %${String(task.id)}: ${cli}'s limit has reset: ${shortId(agentId)} resumed`,
			);
			this.ports
				.memberWords()
				.toMember(
					task,
					agentId,
					toMember && holder.kind === "resumable" ? "resume" : "send",
					"resume",
					limitResumeMessage(task, cli),
					() => {
						this.#limitsOver(task.id, over);
					},
				);
		}
		this.#armLimitReset(next);
	}

	/** The pass at the next usage reset (`resumeAfterReset`); none: no timer. */
	#armLimitReset(at: number | undefined): void {
		if (at === this.#limitResetAt) return;
		this.#limitResetTimer?.cancel();
		this.#limitResetTimer = undefined;
		this.#limitResetAt = at;
		if (at === undefined) return;
		this.#limitResetTimer = this.ports.host.setTimer(
			Math.max(1_000, at - this.ports.now()),
			() => {
				this.#limitResetTimer = undefined;
				this.#limitResetAt = undefined;
				this.ports.observe();
			},
		);
	}

	/**
	 * The open tasks' members stopped at a usage limit (`usage_limit`),
	 * with the reset each waits for: what profile usability reads as a CLI
	 * stopped at its limit (`purposeUsability`'s `limitStops`). One whose
	 * reset nobody said is stopped for a day (`UNKNOWN_RESET_MS`) from when
	 * it was seen. With them, the CLIs whose stopped member 「閉じて開き直す」
	 * closed, until their reset (`#reopenedLimits`).
	 */
	usageWaits(): readonly { readonly cli: string; readonly until: number }[] {
		const now = this.ports.now();
		this.#reopenedLimits = this.#reopenedLimits.filter(
			(one) => one.until > now,
		);
		return [
			...this.#reopenedLimits,
			...this.ports.ledger().rows("usage_limit").flatMap(cliStopped),
		];
	}

	#limitResetTimer: { cancel(): void } | undefined;

	#limitResetAt: number | undefined;

	/**
	 * 「閉じて開き直す」 on a `usage_limit` (docs/orchestrator.md, "Usage
	 * limits"): the task whose wait names `agentId` gives up its stopped
	 * member — the agent closed and taken off the task, the wait cleared —
	 * and gets a new one the way every member starts: the leader chooses
	 * its profile, told by the loop's `start_member` once nobody holds the
	 * task (`LeaderNotices.#startMemberText`). The handover (`limit_reopen`) waits on the
	 * task as DevHub's words, carried to whichever member starts. The
	 * stopped CLI stays at its limit until the reset (`#reopenedLimits`),
	 * so a member's start on it is refused and `profile list` says so.
	 * The wait is cleared once the agent is closed, never before: one
	 * notice per stop. A close that fails is the leader's `start_failed`,
	 * and the wait stands: the member is resumed at the reset. No wait
	 * naming the agent: nothing.
	 */
	async reopen(agentId: AgentId, taskId: TaskId): Promise<void> {
		const store = this.ports.store;
		const waitsOf = (id: TaskId) =>
			this.ports
				.ledger()
				.limits(id)
				.filter((one) => readUsageLimitMarks(one.marks)?.agentId === agentId);
		const task = store
			.tasks()
			.find(
				(one) =>
					one.done === undefined &&
					(waitsOf(one.id).length > 0 ||
						(one.id === taskId &&
							this.stoppedOf(one, this.ports.host.agents())?.id === agentId)),
			);
		if (task === undefined) {
			this.ports.host.log(
				`[usage] 「${LIMIT_REOPEN}」 on ${shortId(agentId)}: no task waits on it any more: nothing to do`,
			);
			return;
		}
		const record = task.agents.find((one) => one.agentId === agentId);
		const live = this.ports.host.agents().find((one) => one.id === agentId);
		// The wait stands until its agent is on its way out: cleared before,
		// the next pass reads the stop still standing as a new one and
		// raises a second usage_limit over the answered one.
		if (live !== undefined) {
			try {
				await this.ports.host.closeAgent(agentId);
			} catch (error: unknown) {
				const why = reasonIn(
					reasonOf(error),
					(words) => `closing ${shortId(agentId)} failed: ${words}`,
					(words) => `止まったエージェントを閉じられませんでした: ${words}`,
				);
				this.ports.host.log(
					`[usage] %${String(task.id)}: ${LIMIT_REOPEN}: ${why.message}`,
				);
				this.ports.ledger().startFailed(task.id, "reopen", why);
				this.ports.observe();
				return;
			}
		}
		const waits = waitsOf(task.id);
		this.#reopenedLimits.push(...waits.flatMap(cliStopped));
		this.#limitsOver(task.id, waits);
		// Off the task: closed, it would be the member the loop resumes, on
		// the CLI at its limit.
		if (record !== undefined) store.unbind(task.id, agentId, this.ports.now());
		const from = record?.name ?? shortId(agentId);
		this.ports.memberWords().words(
			task.id,
			"devhub",
			injected("limit_reopen", {
				TASK: String(task.id),
				TITLE: task.title,
				FROM: from,
			}),
		);
		this.ports.host.log(
			`[usage] %${String(task.id)}: ${LIMIT_REOPEN}: ${shortId(agentId)} closed and taken off; the leader chooses the next member's profile`,
		);
		this.ports.observe();
	}

	/**
	 * The CLIs whose stopped member 「閉じて開き直す」 closed, each with the
	 * reset it waited for: still at its limit until then (`usageWaits`),
	 * though no task waits on it any more. Not kept across a restart of
	 * DevHub: from then on the usage readout says it.
	 */
	#reopenedLimits: { readonly cli: string; readonly until: number }[] = [];

	/** Whether agent `agentId` is being got going again (`retryStop`). */
	retrying(agentId: AgentId): boolean {
		return this.#retrying.has(agentId);
	}

	/** The agents that stopped for want of a network, and wait for it. */
	get networkStops(): ReadonlySet<AgentId> {
		return this.#networkStops;
	}

	/** Lets go of what is kept about an agent that is not `listed` any more. */
	release(listed: ReadonlySet<AgentId>): void {
		for (const id of [...this.#networkRestarts.keys()])
			if (!listed.has(id)) this.#networkRestarts.delete(id);
	}
}

/** The CLI that `wait` (`usage_limit`) says is at its limit, and until when: a day from the stop when nothing said. */
function cliStopped(
	wait: Row,
): readonly { readonly cli: string; readonly until: number }[] {
	const stop = readUsageLimitMarks(wait.marks);
	return stop === undefined
		? []
		: [{ cli: stop.cli, until: wait.until ?? wait.at + UNKNOWN_RESET_MS }];
}
