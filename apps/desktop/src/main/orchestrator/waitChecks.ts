import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { troubleRef } from "../../model/raised.js";
import { taskMark } from "../../model/orchestrationIds.js";
import { cutTo } from "../../model/cutText.js";
import { agentMark } from "../../model/idNames.js";
import type { AgentId } from "../../model/ids.js";
import {
	WAIT_CHECK_MS,
	type OnlyWaits,
	type WaitJudged,
	type WaitVerdict,
} from "../../model/waitVerdict.js";
import { memberCondition } from "../../model/condition.js";
import type { Agent } from "../../model/agent.js";
import {
	agentHoldsBackground,
	agentWatched,
	agentWorks,
} from "../../model/memberState.js";
import type { DirectTalk } from "./directTalk.js";
import type { TaskStates } from "./taskStates.js";
import type { StalledTasks } from "./stalledTasks.js";
import type { Ledger } from "./ledger.js";
import { raisedByDevhubWords, type Troubles } from "./troubles.js";
import type { TaskActs } from "./taskActs.js";
import { reasonOf } from "../../model/failure.js";
import { TITLE_LIMIT } from "../../model/escalationChecks.js";
import type { Task } from "../../model/tasks.js";
import { leftAlone } from "../../model/taskMoment.js";
import { NetworkWatch } from "./networkWatch.js";
import { failedAct } from "../../model/failedAct.js";
import type { TaskStore } from "./taskStore.js";
import { EventDispatcher } from "./eventDispatcher.js";
import { injected } from "../../model/injectedTexts.js";
import {
	waitAgainReport,
	waitPrompt,
	waitVerdict,
	waitWhy,
} from "./waitWatch.js";
import { reasonIn } from "../../model/refusal.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import { digestOf } from "./taskEndings.js";
import type { MemberWords } from "./memberWords.js";
import { agentOf, type KindReadings } from "./conditions.js";
import type { Members } from "./members.js";

export interface WaitChecksPorts
	extends Pick<OrchestratorLoop, "now" | "observe" | "publish"> {
	/** What the service was handed. */
	readonly host: Pick<
		OrchestratorServicePorts,
		"summarize" | "activity" | "log" | "interruptTurn" | "agent" | "agents"
	>;
	readonly store: Pick<TaskStore, "openTaskOf" | "task">;
	readonly network: NetworkWatch;
	readonly members: Members;
	readonly memberWords: MemberWords;
	readonly events: EventDispatcher;
	readonly directTalk: () => DirectTalk;
	readonly states: () => TaskStates;
	readonly stalls: StalledTasks;
	readonly ledger: Ledger;
	readonly troubles: () => Troubles;
	readonly acts: TaskActs;
}

/**
 * A working member that waits where it should not (`waitWatch.ts`;
 * docs/orchestrator.md, "Members: illegal waiting"): its transcript looked at
 * at intervals, told once not to wait, and reported when it goes on. Kept
 * here is the last look at each member, and which looks are under way.
 */
export class WaitChecks {
	constructor(private readonly ports: WaitChecksPorts) {}

	/**
	 * Each task member's last look by `watchWaiting`: when, what it read;
	 * `still`: its turn over and its background work listed, that
	 * look read nothing new since the one before.
	 */
	readonly #waitChecks = new Map<
		AgentId,
		{
			at: number;
			excerpt: string | undefined;
			still?: true;
		}
	>();

	/**
	 * What the watch last judged of each open agent, as the task's lines say it
	 * (`verdictOf`): a reading of its turn, never kept past DevHub's own run.
	 */
	readonly #verdicts = new Map<AgentId, WaitJudged>();

	/** The last verdict on how an agent of `task` waits (`task show`, `board`, `status`); undefined: none judged. */
	verdictOf(task: Task): WaitJudged | undefined {
		return task.agents
			.flatMap((one) => this.#verdicts.get(one.agentId) ?? [])
			.reduce<
				WaitJudged | undefined
			>((last, one) => (last === undefined || one.at > last.at ? one : last), undefined);
	}

	readonly #waitChecking = new Set<AgentId>();

	/** When each member watched is looked at next (`DuePart`); one whose look failed, at its act's time (`TaskActs`). */
	moments(): readonly number[] {
		return [...this.#waitChecks.values()].map((one) => one.at + WAIT_CHECK_MS);
	}

	/** A member that waits again as it was told not to (`Conditions`): raised by the look that found it (`#waitAgain`). */
	readonly kinds: KindReadings<"wait_again"> = {
		wait_again: {
			sessions: true,
			reads: (condition, agents) => {
				const agent = agentOf(condition, agents);
				return (
					this.ports.store.openTaskOf(condition) !== undefined &&
					agent !== undefined &&
					agentWatched(agent)
				);
			},
		},
	};

	/** The agents whose background work was looked at again and had done nothing since: the watch has done with it. */
	get still(): ReadonlySet<AgentId> {
		return new Set(
			[...this.#waitChecks].flatMap(([id, one]) =>
				one.still === true ? [id] : [],
			),
		);
	}

	/**
	 * The task as whose member the watch judges `agent`, as things stand:
	 * undefined, and it is left alone, where no turn or background work of
	 * its runs, the person talks to it directly, or its task is left alone.
	 */
	#judged(agent: Agent, agents: readonly Agent[]): Task | undefined {
		if (!agentWatched(agent)) return undefined;
		const task = this.ports.members.taskOf(agent.id, agents);
		return task === undefined ||
			this.ports.directTalk().isDirectTalk(agent.id, agents) ||
			leftAlone(this.ports.states().momentOf(task, agents))
			? undefined
			: task;
	}

	/**
	 * Illegal waiting (`docs/orchestrator.md`, "Members: illegal waiting"):
	 * a member whose turn has been in progress for a whole `WAIT_CHECK_MS`
	 * (`waitWatch.ts`), and every interval after while it runs, is looked
	 * at: its transcript's tail goes to the `quick_text` profile. So is a
	 * member whose turn ended with background work still listed, from the
	 * moment it was first seen so (`agentWatched`: `no_progress` is not said
	 * of it until a look finds nothing new since the one before,
	 * `backgroundWatched`). Never an idle member with nothing running (the nag's), nor a turn waiting on the person (a
	 * permission prompt, its CLI's question); an escalation of its task
	 * does not exempt it (`agentWorks`). On NEEDED — a wait its work needs — it
	 * is left alone, and judged again at the next look. On BACKGROUND or FOREGROUND DevHub acts, then tells: it
	 * interrupts the member's turn when one runs (`interruptTurn`; its
	 * background work is never stopped), then gives it the task's
	 * `instruction` (`illegal_wait`): stop waiting, go on with other work or
	 * end the turn. One outstanding
	 * per member; found waiting the same way again once it took a turn on
	 * it, DevHub files the 困りごと itself (`#waitAgain`). The verdict is said
	 * with the task (`verdictOf`). Not while the mode is off (but a pinned task's
	 * member), nor while the person talks to the member directly, nor when
	 * the transcript has not changed since the last look. Every check and
	 * every action is logged. A member told is the ledger's `illegal_wait`
	 * row about it, marked with the transcript as it stood then (a digest):
	 * nothing is sent to it again until it has taken a turn on it and its
	 * transcript changed since ("One outstanding at a time").
	 */
	watchWaiting(agents: readonly Agent[], now: number): void {
		const { summarize: judge, activity: read } = this.ports.host;
		if (this.ports.network.away) return;
		const live = new Set<AgentId>(agents.map((one) => one.id));
		for (const id of [...this.#waitChecks.keys()])
			if (!live.has(id)) this.#waitChecks.delete(id);
		for (const id of [...this.#verdicts.keys()])
			if (!live.has(id)) this.#verdicts.delete(id);
		this.ports.ledger.setRows("illegal_wait", (rows) =>
			rows.filter((one) => {
				const { subject } = one;
				return subject.kind === "agent" && live.has(subject.id);
			}),
		);
		for (const agent of agents) {
			// A turn in progress, or an ended one that left background work
			// (`agentWatched`): an idle member with nothing running is the
			// nag's, never this watch's; a turn waiting on the person (a permission prompt, its
			// CLI's question) waits legitimately. Either ends the look: a turn
			// is judged only once it has run a whole interval since it began.
			if (!agentWatched(agent)) {
				if (!this.#waitChecking.has(agent.id))
					this.#waitChecks.delete(agent.id);
				continue;
			}
			const task = this.#judged(agent, agents);
			if (task === undefined || this.#waitChecking.has(agent.id)) continue;
			let last = this.#waitChecks.get(agent.id);
			if (last?.still === true && !agentHoldsBackground(agent)) {
				// At work again: what the watch had said of its wait is over.
				const { still: _still, ...rest } = last;
				void _still;
				last = rest;
				this.#waitChecks.set(agent.id, last);
			}
			if (last === undefined) {
				// First seen: its first look is one interval on.
				this.#waitChecks.set(agent.id, { at: now, excerpt: undefined });
				continue;
			}
			if (
				failedAct(task.failedActs, "wait_check") === undefined
					? now < last.at + WAIT_CHECK_MS
					: !this.ports.acts.actDue(task, "wait_check")
			)
				continue;
			const who = `${agentMark(agent.id)} ${taskMark(task.id)}`;
			const before = last;
			this.#waitChecking.add(agent.id);
			let failed = false;
			void (async () => {
				try {
					const excerpt = await read(agent.id);
					// A needed wait is judged at every look, nothing new or not: what
					// it waits for may have died meanwhile.
					if (
						excerpt === undefined ||
						(excerpt === before.excerpt &&
							this.#verdicts.get(agent.id)?.verdict !== "needed")
					) {
						const is = this.ports.host.agent(agent.id);
						this.#waitChecks.set(agent.id, {
							...before,
							at: now,
							...(is !== undefined && agentHoldsBackground(is)
								? { still: true as const }
								: {}),
						});
						this.ports.host.log(
							`[devhub] wait check ${who}: transcript ${excerpt === undefined ? "unreadable" : "unchanged"}: no question asked`,
						);
						return;
					}
					// Told already: not again until it took a turn on it. Told
					// and waiting the same way again: DevHub's 困りごと, below.
					const told = this.ports.ledger.waitTold(agent.id);
					if (
						told !== undefined &&
						(told.marks === digestOf(excerpt) ||
							this.ports.memberWords.wordsWaiting(
								this.ports.store.task(task.id) ?? task,
							).length > 0)
					) {
						this.#waitChecks.set(agent.id, { ...before, at: now });
						return;
					}
					const verdict = waitVerdict(await judge(waitPrompt(excerpt)));
					this.#waitChecks.set(agent.id, { at: now, excerpt });
					this.ports.host.log(
						`[devhub] wait check ${who}: ${verdict ?? "no verdict"}`,
					);
					if (verdict === undefined) return;
					// Read again when the verdict comes back: a turn that ended,
					// now waits on the person or is theirs is not interrupted.
					const roster = this.ports.host.agents();
					const live = roster.find((one) => one.id === agent.id);
					if (
						live === undefined ||
						this.#judged(live, roster)?.id !== task.id
					) {
						this.ports.host.log(
							`[devhub] wait check ${who}: ${verdict.toUpperCase()}, but it is idle, waits on the person, talks with them or is off the task now: not interrupted, nothing told`,
						);
						return;
					}
					const judged = (verdict: WaitVerdict, interrupted = false) => {
						this.#verdicts.set(agent.id, {
							verdict,
							agentId: agent.id,
							at: this.ports.now(),
							...(interrupted ? { interrupted: true as const } : {}),
						});
					};
					if (verdict !== "background" && verdict !== "foreground") {
						// Working again: the row of the earlier telling is over.
						if (told !== undefined) this.ports.ledger.waitOver(agent.id);
						judged(verdict);
						// It works, or waits on something that moves: the step is
						// counted from here (`StalledTasks.step`).
						if (verdict === "progress" || verdict === "needed")
							this.ports.stalls.moved(task.id);
						this.ports.publish();
						return;
					}
					// Interrupted once, as it is told: found waiting the same way
					// again, it is not (`Ledger.waitFound`).
					const running = told === undefined && agentWorks(live);
					if (running) await this.ports.host.interruptTurn(agent.id);
					judged(verdict, running);
					this.ports.ledger.waitFound(
						agent.id,
						{
							marks: digestOf(excerpt),
							text: verdict.toUpperCase(),
							since: this.ports.now(),
						},
						{
							tell: () => {
								this.ports.memberWords.words(
									task.id,
									"devhub",
									injected("illegal_wait", {
										TASK: String(task.id),
										WHY: waitWhy(verdict, running),
									}),
								);
								this.ports.host.log(
									`[devhub] wait check ${who}: ${verdict.toUpperCase()}: ${running ? "turn interrupted" : "no turn to interrupt"}, background work left running; told not to wait (illegal_wait)`,
								);
							},
							// With what DevHub saw, so the leader and the master check
							// whether the wait is wrong or DevHub's judgment is.
							report: () => {
								this.#waitAgain(task, agent, verdict, excerpt);
							},
						},
					);
					this.ports.observe();
				} catch (error) {
					failed = true;
					this.#waitChecks.set(agent.id, { ...before, at: now });
					// DevHub could not look at the long turn, or not interrupt it:
					// kept on the task and looked at again at its time. The member
					// works on: it is never held for DevHub's own failure.
					this.ports.acts.actFailed(
						task.id,
						"wait_check",
						reasonIn(
							reasonOf(error),
							(why) => `メンバー ${agent.name}: ${why}`,
						),
					);
				} finally {
					if (!failed) this.ports.acts.actWorked(task.id, "wait_check");
					this.#waitChecking.delete(agent.id);
				}
			})();
		}
	}

	/**
	 * A member told not to wait (`illegal_wait`) and found waiting the same
	 * way again: not interrupted a second time. DevHub files a 困りごと
	 * (a trouble beside the task, which goes on) saying how it waits and
	 * why DevHub thinks that wrong, with the transcript's tail as evidence,
	 * and tells the leader, so the leader and the master check it — the
	 * wait may be needed, and DevHub's judgment wrong. One open per member,
	 * while it waits.
	 */
	#waitAgain(
		task: Task,
		agent: Agent,
		verdict: OnlyWaits,
		excerpt: string,
	): void {
		const raised = this.ports.troubles().raiseByDevhub({
			taskId: task.id,
			blocking: false,
			origin: "devhub",
			condition: memberCondition("wait_again", task.id, agent.id),
			title: cutTo(`メンバー ${agent.name} の待ち方`, TITLE_LIMIT),
			markdown: waitAgainReport(agent.name, task.id, verdict, excerpt),
		});
		this.ports.host.log(
			`[devhub] wait check ${agentMark(agent.id)} ${taskMark(task.id)}: ${verdict.toUpperCase()} again after illegal_wait: ${raisedByDevhubWords(raised)}, not interrupted`,
		);
		if (raised.kind !== "raised") return;
		const { trouble: report } = raised;
		this.ports.events.turn({
			type: "task.notice",
			task: { id: task.id, title: task.title },
			text: `メンバー ${agent.name} は、待たないように伝えたあとも同じように待っています。${troubleRef(report.id)} に、どう待っているかと DevHub がそれを誤りと見た理由を書きました。agent read でようすを確かめ、待ちが要らないならメンバーに止め方を伝え、要るならメンバーにそう伝えて ${troubleRef(report.id)} にその理由を書き足してください (trouble edit ${String(report.id)} --body -)。`,
			conditions: [],
		});
	}

	/** How many entries each keyed structure holds (`OrchestratorService.retainedCounts`). */
	retained(): Readonly<Record<string, number>> {
		return {
			waitChecks: this.#waitChecks.size,
			verdicts: this.#verdicts.size,
			waitChecking: this.#waitChecking.size,
		};
	}
}
