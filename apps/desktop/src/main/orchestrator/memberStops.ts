import { quoted } from "../../model/markdownQuote.js";
import type { OrchestratorLoop } from "./orchestratorLoop.js";
import type { AgentProfileKind } from "../../model/agentProfile.js";
import { limitOver } from "../../model/conversationReadings.js";
import { agentOfTask } from "../../model/taskAgents.js";
import { conditionNow } from "../../model/resumedAgents.js";
import { limitLength } from "../../model/amounts.js";
import { SIGN_IN_TERMINAL_LABEL } from "../../model/agentFailureNotice.js";
import { cutTo, firstSaid } from "../../model/cutText.js";
import { shortId, nameOrId } from "../../model/idNames.js";
import type { AgentId, TaskId } from "../../model/ids.js";
import {
	limitStopOf,
	stopWords,
	type AgentStop,
} from "../../model/agentReading.js";
import type { Ledger } from "./ledger.js";
import { usageLimitText, type Row, type LimitRow } from "../../model/row.js";
import { troubleRef } from "../../model/raised.js";
import { beingClosed } from "../../model/close.js";
import {
	memberCondition,
	taskCondition,
	isAmong,
	sameCondition,
} from "../../model/condition.js";
import { taskMark } from "../../model/orchestrationNumbers.js";
import {
	agentWorks,
	SILENT_TURN_MS,
	silentTooLong,
	silentOnWords,
} from "../../model/memberState.js";
import type { Troubles, TroubleRequest } from "./troubles.js";
import type { TaskTelling } from "./taskTelling.js";
import type { MemberWords } from "./memberWords.js";
import { turnReadable } from "../../model/turns.js";
import { standsStopped } from "../../model/taskMoment.js";
import { dateTime } from "../../model/clockTime.js";
import { failureText, reasonOf } from "../../model/failure.js";
import type { Agent } from "../../model/agent.js";
import { TITLE_LIMIT } from "../../model/escalationChecks.js";
import { LIMIT_WAIT, LIMIT_REOPEN } from "../../model/escalationKinds.js";
import type { Task } from "../../model/tasks.js";
import {
	agentsByTask,
	agentsTaken,
	recordOf,
	takesAgent,
} from "../../model/taskPresence.js";
import { MemberRuns } from "./runBackground.js";
import { NetworkWatch } from "./networkWatch.js";
import {
	TROUBLE_BUTTONS,
	troubleOpen,
	CLOSES_THE_REPORT,
} from "../../model/troubles.js";
import { signInCommand } from "../../model/providerWords.js";
import type { TaskStore } from "./taskStore.js";
import { clockAt } from "./eventWords.js";
import { injected } from "../../model/injectedTexts.js";
import { systemNotice } from "./memberMessages.js";
import { reasonIn } from "../../model/refusal.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import { agentOf, type KindReadings } from "./conditions.js";
import type { Members } from "./members.js";
import { DAY_MS } from "../../model/clock.js";

const GOES_ON_AFTER_THE_RESET = "リセット後に同じセッションで再開する";

/**
 * How long a CLI stopped at a usage limit nobody said the reset of is
 * taken as stopped, for picking a profile (`usageWaits`): a day, the
 * longest a plan's short window runs — longer windows say their reset.
 */
export const UNKNOWN_RESET_MS = DAY_MS;

export interface MemberStopsPorts
	extends Pick<OrchestratorLoop, "now" | "observe"> {
	readonly host: Pick<
		OrchestratorServicePorts,
		| "log"
		| "retryAgent"
		| "agent"
		| "limitResumeWords"
		| "membersAre"
		| "agents"
		| "closeAgent"
	>;
	readonly store: Pick<
		TaskStore,
		| "openTaskOf"
		| "requireTask"
		| "rowStands"
		| "task"
		| "setTrouble"
		| "tasks"
		| "troubles"
		| "unbind"
	>;
	readonly network: NetworkWatch;
	readonly members: Members;
	readonly runs: MemberRuns;
	readonly ledger: () => Ledger;
	readonly troubles: () => Troubles;
	readonly telling: () => TaskTelling;
	readonly memberWords: () => MemberWords;
}

export interface UsageWait {
	readonly cli: AgentProfileKind;
	readonly until: number;
}

/**
 * A member stopped — by its CLI's usage limit, for want of a network, by a
 * failure, or silent on DevHub's words — and when it goes on. A stop is read
 * off the roster each pass; kept here is only what is under way: the agents
 * being got going again, those that wait for the network, and the CLIs a
 * reopened member left at their limit.
 */
export class MemberStops {
	constructor(private readonly ports: MemberStopsPorts) {}

	/** What stops a member, as DevHub reads and raises it (`Conditions`). */
	readonly kinds: KindReadings<
		"usage_limit" | "member_stopped" | "words_untaken"
	> = {
		// The wait is the row itself: it outlives the stopped agent.
		usage_limit: {
			reads: (condition) => this.ports.store.rowStands(condition),
			raise: (agents) => {
				this.#raiseLimits(agents);
			},
		},
		member_stopped: {
			sessions: true,
			reads: (condition, agents) => {
				const id = condition.marks;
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
	 * Each member silent on DevHub's words (`#wordsUntaken`): DevHub could not
	 * reach it, so it raises a blocking trouble on its task, its transcript just
	 * before added once read. Never on a read path (`TaskStates.moment` writes
	 * nothing).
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
					title: cutTo(
						`メンバー ${agent.name} が、DevHub の書いた語を ${limitLength(SILENT_TURN_MS)}取らない`,
						TITLE_LIMIT,
					),
					markdown: [
						`DevHub がメンバー ${agent.name} の CLI に書いた語が、${limitLength(SILENT_TURN_MS)}取られていない。メンバーは何も言っていない。`,
						`- 書いて黙り始めた時刻: ${dateTime(since)} / 状態: ${agent.workStatus}`,
					].join("\n"),
				});
				if (raised.kind !== "raised") continue;
				this.ports
					.telling()
					.attachTranscript(agent.id, `words_untaken ${agent.id}`, (text) => {
						this.ports.store.setTrouble(raised.trouble.id, (was) => ({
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
				? silentOnWords(agent)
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
		// Whose it is is asked of a stopped one alone: most rosters have none,
		// and this is read of every task at every board.
		return agents.find(
			(one) =>
				standsStopped(one) &&
				takesAgent(task, this.ports.store.tasks(), one.id, agents),
		);
	}

	/**
	 * The agents DevHub is getting going again on a stop's 「再試行」, until that
	 * settled.
	 */
	readonly #retrying = new Set<AgentId>();

	/** docs/orchestrator.md, "Stopped members". */
	#raiseStops(agents: readonly Agent[]): void {
		const store = this.ports.store;
		for (const id of [...this.#networkStops])
			if (agents.find((one) => one.id === id)?.stop === undefined)
				this.#networkStops.delete(id);
		for (const task of store.tasks()) {
			if (task.tracking === true) continue;
			const agent = this.stoppedOf(task, agents);
			const stop = agent?.stop;
			if (agent === undefined || stop === undefined) continue;
			// Its report was handled by getting it going again: not a new one.
			if (this.#retrying.has(agent.id)) continue;
			if (this.#stoppedByNetwork(task, agent.id, stop)) continue;
			const raised = this.ports
				.troubles()
				.raiseByDevhub(this.#stopReport(task, agent, stop));
			if (raised.kind === "raised") {
				// The words it stopped on are over now (`started`): released
				// before the next pass reads the member as busy.
				this.ports.runs.settle();
				this.ports.host.log(
					`[stop] ${taskMark(task.number)}: ${shortId(agent.id)} stopped (${stop.kind}): ${troubleRef(raised.trouble.number)}; the task holds no slot`,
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
	 * and is DevHub's to get going again, not a report (docs/orchestrator.md, "The
	 * network away"): found stopped while it is away or just back.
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
						one.condition.marks === id,
				);
		if (!now && !this.#networkStops.has(id)) return false;
		if (away) {
			this.#networkStops.add(id);
			return true;
		}
		this.#networkStops.delete(id);
		this.#networkRestarts.set(id, backAt);
		void this.retryStop(
			`${taskMark(task.number)}: stopped for want of a network, which is back`,
			id,
		);
		return true;
	}

	#stopReport(task: Task, agent: Agent, stop: AgentStop): TroubleRequest {
		const cli = agent.profile.kind;
		const said = firstSaid(stop.reason.shown);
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
			title: cutTo(
				`${stopWords(stop.kind, cli)}: ${taskMark(task.number)} のメンバー ${agent.name} が止まった`,
				TITLE_LIMIT,
			),
			markdown: [
				`**${agent.name}**（${taskMark(task.number)}）は ${what}ため止まっています。止まったターンは失われていません。`,
				...(said === "" ? [] : ["", quoted(said)]),
				"",
				`- 「${TROUBLE_BUTTONS.retry}」: ${
					stop.kind === "sign_in"
						? `${cli} にサインインし直してから押す（エージェントのマシンのターミナルで \`${signInCommand(cli)}\`、またはエージェントの通知の「${SIGN_IN_TERMINAL_LABEL}」）。`
						: ""
				}DevHub が CLI を同じセッションで起動し直し、止まったところから続けさせる。`,
				`- ${CLOSES_THE_REPORT}まだ止まっていれば、また上がる。別のプロファイルで始め直すなら、エージェントを閉じるか、リーダーとの会話で頼む。`,
				"",
				"DevHub がしたこと: タスクを実行枠から外し、メンバーには何も送っていない（止まっている間の知らせは待っていて、動き出せば届く）。",
			].join("\n"),
		};
	}

	/**
	 * A stop's 「再試行」. Whatever comes of it, the stop is read again
	 * afterwards.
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
	 * Each member stopped at its CLI's usage limit (`limitStopOf`): its wait is a
	 * row of its task, and the task has a `usage_limit` (docs/orchestrator.md,
	 * "Usage limits"). A stop already waited on changes nothing but its reset,
	 * when it is said later. A member that moved on (at work again, its stop no
	 * longer standing) ends the wait.
	 */
	#raiseLimits(agents: readonly Agent[]): void {
		const store = this.ports.store;
		const now = this.ports.now();
		const taken = agentsByTask(store.tasks(), agents);
		for (const task of store.tasks()) {
			if (task.tracking === true) continue;
			const own = taken.get(task.id) ?? [];
			for (const wait of this.ports.ledger().limits(task.id)) {
				const on = wait.marks;
				const agent = own.find((one) => one.id === on.agentId);
				if (
					agent === undefined ||
					limitStopOf(agent.reading) !== undefined ||
					!agentWorks(agent)
				)
					continue;
				this.#limitsOver(task.id, [wait]);
				this.ports.host.log(
					`[usage] ${taskMark(task.number)}: ${shortId(on.agentId)} moved on: the wait on ${on.cli}'s reset is over`,
				);
			}
			for (const agent of own) {
				const stop = limitStopOf(agent.reading);
				// One being stopped (「閉じて開き直す」, the person's Stop) is
				// going away: its stop is no member waiting on a reset.
				if (stop === undefined || beingClosed(agent) || !turnReadable(agent))
					continue;
				const cli = agent.profile.kind;
				const condition = taskCondition("usage_limit", task.id, {
					agentId: agent.id,
					cli,
					entry: stop.entry,
				});
				const same = this.ports
					.ledger()
					.limits(task.id)
					.find((one) => sameCondition(one, condition));
				const { resetsAt } = stop;
				if (same !== undefined) {
					if (resetsAt !== undefined && same.until !== resetsAt)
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
						const id = row.marks.agentId;
						return id !== agent.id && own.some((one) => one.id === id);
					}),
					{
						...condition,
						text: usageLimitText(cli),
						at: now,
						...(resetsAt === undefined ? {} : { until: resetsAt }),
					},
				]);
				// The start or words it stopped on are over now (`started`): released
				// before the raise reads the member as busy.
				this.ports.runs.settle();
				this.ports.host.log(
					`[usage] ${taskMark(task.number)}: ${shortId(agent.id)} stopped at ${cli}'s usage limit (resets ${resetsAt === undefined ? "?" : new Date(resetsAt).toISOString()}): the task waits on the reset, holding no slot`,
				);
				this.ports.telling().raiseDevhub({
					taskId: task.id,
					condition,
					agentId: agent.id,
					title: cutTo(
						`${cli} の使用上限: ${taskMark(task.number)} のメンバー ${agent.name} が止まった`,
						TITLE_LIMIT,
					),
					markdown: [
						`**${agent.name}**（${taskMark(task.number)}）が ${cli} の使用上限で止まりました（リセット: ${resetsAt === undefined ? "不明" : clockAt(resetsAt, now)}）。`,
						...(stop.detail === undefined
							? []
							: [quoted(firstSaid(stop.detail))]),
						"",
						`- 「${LIMIT_WAIT}」: ${GOES_ON_AFTER_THE_RESET}。`,
						`- 「${LIMIT_REOPEN}」: この担当を閉じ、リーダーが選ぶ別のプロファイルで新しい担当を起動する。`,
					].join("\n"),
					options: [LIMIT_WAIT, LIMIT_REOPEN],
					recommendation: {
						text: `${LIMIT_WAIT}: ${GOES_ON_AFTER_THE_RESET}`,
						option: LIMIT_WAIT,
						reversible: true,
						undo: `待つあいだに「${LIMIT_REOPEN}」を選び直せない場合は、リーダーに別のプロファイルでの起動を頼む`,
					},
				});
			}
		}
	}

	/**
	 * Who goes on after a usage limit through `max_running` and not by the clock
	 * (docs/orchestrator.md, "Usage limits").
	 */
	sayMembers(agents: readonly Agent[]): void {
		this.ports.host.membersAre(
			new Set(this.ports.members.ofWork(agents).map(({ agent }) => agent.id)),
		);
	}

	/** The waits `ended` of task `id` have ended: read before its member was resumed, maybe (`conditionNow`). */
	#limitsOver(id: TaskId, ended: readonly Row[]): void {
		const tasks = this.ports.store.tasks();
		const over = ended.map((one) => conditionNow(tasks, one));
		this.ports
			.ledger()
			.setLimits(id, (rows) => rows.filter((row) => !isAmong(over, row)));
	}

	/**
	 * Each task whose usage wait's reset has come: its member, then its other
	 * agents that still stand stopped, resumed (docs/orchestrator.md, "Usage
	 * limits"). With no member to resume the wait just ends: the loop asks the
	 * leader for one.
	 */
	resumeAfterReset(agents: readonly Agent[]): void {
		const store = this.ports.store;
		for (const task of store.tasks()) {
			const wait = this.ports.ledger().limitOf(task.id);
			if (wait === undefined) continue;
			if (this.ports.members.waitsOnReset(task.id)) continue;
			if (this.ports.runs.fields(task.id).has("resume")) continue;
			if (this.ports.runs.inFlightStart(task.id) !== undefined) continue;
			const holder = this.ports.members.holderOf(task, agents);
			if (holder.kind === "sessionsNotRead" || holder.kind === "unfollowed")
				continue;
			const member = recordOf(holder)?.agentId;
			const own = agentsTaken(task, store.tasks(), agents);
			const rows = this.ports.ledger().limits(task.id);
			// Another agent's of the task, stopped still; any other row is the
			// member's, or of an agent the task has no more.
			const others = rows.filter((row) => {
				const id = row.marks.agentId;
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
			const stop = over[0]?.marks;
			if (stop === undefined || (!toMember && own.some(agentWorks))) continue;
			const agentId = toMember ? member : stop.agentId;
			const { cli } = stop;
			this.ports.host.log(
				`[usage] ${taskMark(task.number)}: ${cli}'s limit has reset: ${shortId(agentId)} resumed`,
			);
			this.ports.memberWords().toMember(
				task,
				agentId,
				toMember && holder.kind === "resumable" ? "resume" : "send",
				"resume",
				{
					text: systemNotice(this.ports.host.limitResumeWords(), task.number),
				},
				() => {
					this.#limitsOver(task.id, over);
				},
			);
		}
	}

	/**
	 * The open tasks' members stopped at a usage limit (`usage_limit`), with the
	 * reset each waits for: what profile usability reads as a CLI stopped at its
	 * limit (`purposeUsability`'s `limitStops`). With them, the ones reopened
	 * (`#reopenedLimits`).
	 */
	usageWaits(): readonly UsageWait[] {
		const now = this.ports.now();
		this.#reopenedLimits = this.#reopenedLimits.filter(
			(one) => !limitOver(one.until, now),
		);
		return [
			...this.#reopenedLimits,
			...this.ports.ledger().rows("usage_limit").map(cliStopped),
		];
	}

	/**
	 * 「閉じて開き直す」 on a `usage_limit` (docs/orchestrator.md, "Usage
	 * limits"): the task whose wait names `agentId` gives up its stopped member.
	 * No wait naming the agent: nothing.
	 */
	async reopen(agentId: AgentId, taskId: TaskId): Promise<void> {
		const store = this.ports.store;
		const waitsOf = (id: TaskId) =>
			this.ports
				.ledger()
				.limits(id)
				.filter((one) => one.marks.agentId === agentId);
		const task = store
			.tasks()
			.find(
				(one) =>
					waitsOf(one.id).length > 0 ||
					(one.id === taskId &&
						this.stoppedOf(one, this.ports.host.agents())?.id === agentId),
			);
		if (task === undefined) {
			this.ports.host.log(
				`[usage] 「${LIMIT_REOPEN}」 on ${shortId(agentId)}: no task waits on it any more: nothing to do`,
			);
			return;
		}
		const record = agentOfTask(task, agentId);
		const live = this.ports.host.agent(agentId);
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
					`[usage] ${taskMark(task.number)}: ${LIMIT_REOPEN}: ${why.message}`,
				);
				if (store.task(task.id) !== undefined)
					this.ports.ledger().startFailed(task.id, "reopen", why);
				this.ports.observe();
				return;
			}
		}
		const waits = waitsOf(task.id);
		const now = store.task(task.id);
		// Closed while its agent was, or given up already by another answer.
		if (
			now === undefined ||
			(waits.length === 0 && agentOfTask(now, agentId) === undefined)
		) {
			this.ports.host.log(
				`[usage] ${taskMark(task.number)}: ${LIMIT_REOPEN}: ${shortId(agentId)} closed; ${now === undefined ? "the task is closed too" : "it was taken off already"}: nothing more to do`,
			);
			this.ports.observe();
			return;
		}
		this.#reopenedLimits.push(...waits.flatMap(cliStopped));
		this.#limitsOver(task.id, waits);
		if (record !== undefined) store.unbind(task.id, agentId, this.ports.now());
		const from = nameOrId(record?.name, agentId);
		this.ports.memberWords().words(
			task.id,
			"devhub",
			injected("limit_reopen", {
				TASK: String(task.number),
				TITLE: task.title,
				FROM: from,
			}),
		);
		this.ports.host.log(
			`[usage] ${taskMark(task.number)}: ${LIMIT_REOPEN}: ${shortId(agentId)} closed and taken off; the leader chooses the next member's profile`,
		);
		this.ports.observe();
	}

	/**
	 * The CLIs whose stopped member 「閉じて開き直す」 closed, each with the reset
	 * it waited for.
	 */
	#reopenedLimits: UsageWait[] = [];

	retrying(agentId: AgentId): boolean {
		return this.#retrying.has(agentId);
	}

	get networkStops(): ReadonlySet<AgentId> {
		return this.#networkStops;
	}

	/** Lets go of what is kept about an agent that is not `listed` any more. */
	release(listed: ReadonlySet<AgentId>): void {
		for (const id of [...this.#networkRestarts.keys()])
			if (!listed.has(id)) this.#networkRestarts.delete(id);
	}
}

function cliStopped(wait: LimitRow): UsageWait {
	return {
		cli: wait.marks.cli,
		until: wait.until ?? wait.at + UNKNOWN_RESET_MS,
	};
}
