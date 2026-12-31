import { WORDS_DROPPED_ONLY } from "../../model/verbCards.js";
import { turnReadable } from "../../model/turns.js";
import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { cutTo, firstSaid } from "../../model/cutText.js";
import type { Subjects } from "../cli/tell/subjects.js";
import { LetGo, standing, unlessLetGo } from "../standing.js";
import { TITLE_LIMIT } from "../../model/escalationChecks.js";
import type { Fork } from "../../model/forkWait.js";
import { named } from "../../model/idNames.js";
import type { Ledger } from "./ledger.js";
import type { DirectTalk } from "./directTalk.js";
import type { TaskStates } from "./taskStates.js";
import { eventStands, type EventStandsPorts } from "./eventStands.js";
import type { AgentId, EscalationId, GateId, TaskId } from "../../model/ids.js";
import { parseMarkedTaskNumber } from "../../model/orchestrationNumbers.js";
import { escalationRef } from "../../model/raised.js";
import type { Agent } from "../../model/agent.js";
import { statusTold } from "../../model/memberState.js";
import {
	screeningContext,
	ROUTER_KEY,
	type SessionContext,
} from "./sessionContext.js";
import type { TaskActs } from "./taskActs.js";
import type { LeaderMemory } from "./leaderMemoryKeeper.js";
import type { ModeSwitch } from "./modeSwitch.js";
import type { Troubles } from "./troubles.js";
import type { AnswerCopies } from "./answerCopies.js";
import type { TaskPlan } from "./taskPlan.js";
import type { PlanReview } from "./planReview.js";
import type { OwnFailures } from "./ownFailures.js";
import { deliveryPurpose } from "../../model/orchestratorPurposes.js";
import type { EscalationCause } from "../../model/escalations.js";
import { unsentRequest, type Task } from "../../model/tasks.js";
import type { RungTaker } from "../../model/row.js";
import { NetworkWatch } from "./networkWatch.js";
import type { Marks, TaskStore } from "./taskStore.js";
import {
	gatesAsked,
	type DevHubVersionChange,
	type OrchestratorEvent,
	conditionsOf,
	isPersonInput,
	subjectOf,
	isScreening,
	carriesPersonWords,
	type TurnSubject,
	turnSubjectKey,
} from "./events.js";
import { EventDispatcher } from "./eventDispatcher.js";
import { answeredNext } from "./eventWords.js";
import { leaderTurnCap, runningCap } from "../../model/orchestratorModes.js";
import { OrchestratorModeControl } from "./mode.js";
import { ForkPool, type TurnEnd, type RouterTurnFault } from "./forks.js";
import { eventTasks, handledWhileQueued } from "./forkDelivery.js";
import { readWords, RouterWords, type UnreadWords } from "./leaderWords.js";
import { termsShort } from "../../model/gateTerms.js";
import { type Reason, reasonIn, Refusal } from "../../model/refusal.js";
import { saysWords } from "./memberWords.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import { SWEEP_INTERVAL_MS } from "../../model/passTimes.js";
import type { Members } from "./members.js";

export interface LeaderTurnsPorts
	extends Pick<
		OrchestratorLoop,
		"now" | "observe" | "publish" | "schedule" | "leader"
	> {
	readonly host: Pick<
		OrchestratorServicePorts,
		| "forks"
		| "wordsReading"
		| "leaderTurn"
		| "agent"
		| "agents"
		| "workspaceToken"
		| "personMessage"
		| "settings"
		| "log"
		| "after"
	>;
	readonly store: Pick<
		TaskStore,
		| "taskNumber"
		| "escalationNumber"
		| "gateNumber"
		| "taskMark"
		| "troubleMark"
		| "gateMark"
		| "escalationMark"
		| "answerTaken"
		| "createTask"
		| "escalation"
		| "gate"
		| "orchestratorAgentId"
		| "requestSent"
		| "setOrchestrator"
		| "tasks"
		| "transaction"
		| "wordsTaken"
	> &
		EventStandsPorts["store"];
	readonly ledger: () => Pick<Ledger, "markTold" | "tellAgain">;
	readonly network: NetworkWatch;
	readonly acts: TaskActs;
	readonly mode: OrchestratorModeControl;
	readonly members: Members;
	readonly events: EventDispatcher;
	readonly memory: LeaderMemory;
	readonly modes: ModeSwitch;
	readonly troubles: () => Troubles;
	readonly answerCopies: AnswerCopies;
	readonly states: () => TaskStates;
	readonly directTalk: () => DirectTalk;
	readonly upgraded: () => DevHubVersionChange | undefined;
	readonly tasks: () => TaskPlan;
	readonly reviews: () => PlanReview;
	readonly ownFailures: () => OwnFailures;
}

const ofNoTask = (
	events: readonly OrchestratorEvent[],
): readonly OrchestratorEvent[] =>
	events.filter((event) => eventTasks([event]).length === 0);

/** Who carries a leader's turn (`forks.ts`), and what comes of it. */
export class LeaderTurns {
	constructor(private readonly ports: LeaderTurnsPorts) {
		const { host } = this.ports;
		const { forks } = host;
		const read = (text: string) => readWords(host.wordsReading, text);
		const unread = (words: UnreadWords, taskId?: TaskId): void => {
			this.ports.troubles().unreadWords(words, taskId);
		};
		this.#routerWords = new RouterWords({
			turn: host.leaderTurn,
			read,
			tell: (agentId, text) => this.ports.memory.deliver(agentId, { text }),
			unread: (words) => {
				unread(words);
			},
			now: () => this.ports.now(),
			log: host.log,
		});
		this.forks = new ForkPool({
			...forks,
			readWords: read,
			unread,
			// The main leader still gets it with its own next message.
			start: (request) =>
				forks.start(
					request.purpose === undefined
						? {
								...request,
								text: this.ports.memory.withForkMemory(request.text),
							}
						: request,
				),
			enabled: () => host.settings().fork_deliveries,
			purposeFor: (events) =>
				deliveryPurpose(events.map((event) => event.type)),
			exhausted: () => {
				this.ports.observe();
			},
			started: (view) => {
				if (view.model === undefined) return;
				const how = `fork, profile ${view.model}`;
				this.ports.modes.note({
					type: "fork.started",
					line: `[fork.started] ${view.label}: ${how}`,
					event: {
						type: "fork.started",
						label: view.label,
						...(view.model === undefined ? {} : { model: view.model }),
					},
				});
			},
			// Never swallowed: kept on the tasks it was about; its delivery goes to the
			// router, at once or after its hold.
			failed: (failure) => {
				const what = reasonIn(
					failure.reason,
					(why) =>
						`リーダー (${failure.label}) ${failure.started ? "が異常終了しました" : "を起動できませんでした"}: ${why}`,
				);
				this.#leaderTurnFailed(
					`${failure.started ? "handler_failed" : "handler_start_failed"}:${failure.label}`,
					failure.events,
					what,
					"配信はリーダーに回した (失敗したものはしばらく置いてから)",
					() => {
						this.forks.retryHeld();
					},
					failure.routedAt,
				);
			},
			cap: (events) => this.forkCap(events),
			pinned: (events) => this.pinnedEvents(events),
			stale: (events, queuedAt) => this.#staleForFork(events, queuedAt),
			network: this.ports.network,
			heldBack: (events) =>
				this.ports.network.away
					? { kind: "no_network" }
					: // Off sends no plan review: one queued while on waits for the turn-on.
						this.ports.mode.mode === "off" &&
						  events.some((one) => one.type === "timer.review_plan")
						? { kind: "mode_off" }
						: undefined,
			// Whatever the mode: what asks for it (the person's words, a pinned task)
			// runs in off too. The start's own init, owed while off, is this one.
			needsSession: () => {
				const init = this.#initOwed ?? { type: "devhub.init" };
				this.#initOwed = undefined;
				this.ports.events.turn(init);
			},
			letGo: (events) => {
				this.ports.events.dropped(events, "released");
			},
			deliver: (agentId, message) =>
				this.ports.memory.deliver(agentId, message),
			router: () => this.ports.store.orchestratorAgentId,
			over: (events, how, by) => {
				this.#turnOver(events, how, by);
			},
			agents: () => this.ports.host.agents(),
			routerFailed: (kind, events, what) => {
				this.#routerTurnFailed(kind, events, what);
				this.ports.publish();
			},
			now: () => this.ports.now(),
			log: host.log,
			after: host.after,
			changed: () => {
				this.ports.publish();
			},
		});
	}

	readonly forks: ForkPool;

	readonly #routerWords: RouterWords;

	forkList(): readonly Fork[] {
		return this.forks.list();
	}

	/** Their own words only with `words`. */
	dropFork(key: string, words = false): void {
		const forks = this.forks;
		const outcome = forks.dropWaiting(key, { words });
		if (outcome === "unknown")
			throw new Refusal(
				`${key} は待っている配信でも、失敗して取ってある配信でもありません (orchestrator forks で一覧できます)。`,
			);
		if (outcome === "person")
			throw new Refusal(`${key} は捨てていません (${WORDS_DROPPED_ONLY})。`);
	}

	dropWaitingForks(): readonly string[] {
		return this.forks.dropAllWaiting();
	}

	#staleForFork(
		events: readonly OrchestratorEvent[],
		queuedAt = Number.POSITIVE_INFINITY,
	): boolean {
		if (events.length === 0) return false;
		return events.every((event) => {
			if (handledWhileQueued(event, queuedAt, this.#handledAt)) return true;
			if (isPersonInput(event)) return false;
			return !eventStands(event, {
				agent: this.ports.host.agent,
				store: this.ports.store,
				states: this.ports.states(),
				directTalk: this.ports.directTalk(),
			});
		});
	}

	/**
	 * The person handed `agentId` over to the orchestrator from DevHub's window.
	 * Not for `agent manage` (the orchestrator's own word) and never about the
	 * orchestrator itself. Called once the flag has moved. With no orchestrator it
	 * is told to no one.
	 */
	handedOver(agentId: AgentId, branch?: string): Promise<void> {
		return unlessLetGo(() => this.#handedOver(agentId, branch));
	}

	async #handedOver(agentId: AgentId, branch?: string): Promise<void> {
		if (agentId === this.ports.store.orchestratorAgentId) return;
		// Closed by the time its words are read: not told at all.
		const handed = standing(() => {
			const agent = this.ports.host.agent(agentId);
			if (agent === undefined) throw new LetGo();
			return agent;
		});
		const request = handed
			.after(
				await this.ports.host.personMessage(agentId).catch(() => undefined),
			)
			?.trim();
		const agent = handed.look();
		const task = this.ports.members.taskOf(agentId);
		this.ports.reviews().personActed();
		this.ports.events.dispatch({
			type: "person.manage_agent",
			agent: { id: agentId, name: agent.name },
			ws: this.ports.host.workspaceToken(agent.workspaceId),
			...(branch === undefined ? {} : { branch }),
			status: statusTold(agent),
			...(task === undefined
				? {}
				: { task: { id: task.id, number: task.number, title: task.title } }),
			...(request === undefined || request.length === 0 ? {} : { request }),
		});
	}

	/** One of `events` among them. */
	forkCap(events: readonly OrchestratorEvent[] = []): number {
		return leaderTurnCap(
			this.ports.mode.mode,
			events.some((event) => isPersonInput(event) || isScreening(event)),
		);
	}

	slotLimit(): number {
		return runningCap(
			this.ports.mode.mode,
			this.ports.host.settings().max_running,
		);
	}

	pinnedEvents(events: readonly OrchestratorEvent[]): boolean {
		// Off with a pin: the gates' check goes too (it carries only the gates before
		// pinned tasks, `PlanReview.readPlan`), but never the plan review.
		if (
			this.ports.mode.mode === "off" &&
			this.ports.tasks().anyPinned() &&
			events.some((one) => one.type === "gate.check")
		)
			return true;
		// A gate past its time is about the gate: pinned when it holds a
		// pinned task.
		if (
			events.some(
				(one) =>
					one.type === "devhub.gate_overdue" &&
					this.ports
						.reviews()
						.overdue.find((gate) => gate.id === one.gate.id)
						?.blockedIds.some((id) => this.ports.tasks().pinned(id)) === true,
			)
		)
			return true;
		return eventTasks(events).some((id) => this.ports.tasks().pinned(id));
	}

	/**
	 * The person's request, from the board's +: a task made with their words,
	 * delivered at once as theirs, off included — kept on the task until an
	 * orchestrator runs.
	 */
	request(text: string): Task {
		const trimmed = text.trim();
		const title =
			cutTo(
				firstSaid(trimmed)
					.replace(/^#+\s*/u, "")
					.trim(),
				TITLE_LIMIT,
			) || "依頼";
		const made = this.ports.store.createTask(
			{ title, request: trimmed },
			this.ports.now(),
		);
		this.releaseRequests();
		this.ports.publish();
		return made;
	}

	/**
	 * The person's requests not yet taken (`request.sentAt`) that no leader turn
	 * carries now and the dispatcher would take: a launch, one kept from before a
	 * restart, one let go with its orchestrator.
	 */
	releaseRequests(): void {
		for (const one of this.ports.store.tasks()) {
			const request = unsentRequest(one);
			if (request === undefined) continue;
			const event: OrchestratorEvent = {
				type: "person.new_request",
				task: { id: one.id, number: one.number, title: one.title },
				text: request.text,
			};
			if (
				!this.forks.carrying(
					(each) =>
						each.type === "person.new_request" && each.task.id === one.id,
				) &&
				this.ports.events.takes(event)
			)
				this.ports.events.dispatch(event);
		}
	}

	assign(agentId: AgentId, initPrompt?: string): void {
		this.ports.store.setOrchestrator(agentId);
		// What waits for a leader is this orchestrator's now: a clean restart's
		// carried queue, and anything left waiting for one that went without a
		// release. Its init is offered before what waits is tried, so a fork waits
		// for that turn and asks for no second init.
		this.#carrying = false;
		this.forks.retarget(agentId);
		// Init reads the board: the first review is an interval away.
		this.ports.reviews().started(this.ports.now());
		const upgraded = this.ports.upgraded();
		this.#initOwed = {
			type: "devhub.init",
			...(upgraded === undefined ? {} : { upgraded }),
			...(initPrompt === undefined ? {} : { prompt: initPrompt }),
		};
		this.sayInit();
		this.forks.pump();
		// Requests sent while none ran: after init, each as the person's words.
		this.releaseRequests();
	}

	/**
	 * The start's `devhub.init`, owed until it can go: assigned while off
	 * (a test's launch; the app turns the mode on before it assigns), it
	 * goes on the turn-on, first — or at once when a fork needs the
	 * router's session (`needsSession`). Nothing holds it but this one fact.
	 */
	#initOwed: OrchestratorEvent | undefined;

	sayInit(): void {
		const init = this.#initOwed;
		if (init === undefined || this.ports.mode.mode === "off") return;
		this.#initOwed = undefined;
		this.ports.events.turn(init);
	}

	release(): void {
		this.#initOwed = undefined;
		this.ports.store.setOrchestrator(undefined);
		this.forks.release({ keep: this.#carrying });
	}

	/** Between `carryAcrossRestart` and the next `assign`. */
	#carrying = false;

	requeueLeaderTurns(): number {
		return this.forks.requeueRunning();
	}

	/**
	 * What waits for a leader turn is kept through the `release` a clean restart
	 * makes, for the orchestrator `assign` names next.
	 */
	carryAcrossRestart(): void {
		this.#carrying = true;
	}

	/** On the person's word: fork `key`, which failed. */
	routeFork(key: string): void {
		if (!this.forks.routeFailed(key))
			throw new Refusal(
				`fork ${key} は、配信を取ってある失敗した fork ではありません`,
			);
	}

	readonly #handledAt = {
		tasks: new Map<TaskId, number>(),
		escalations: new Map<EscalationId, number>(),
	};

	/**
	 * A leader turn changed something about these subjects (`devhub --tell`, its
	 * own subject or another's): a delivery about them queued before now is
	 * dropped at dequeue rather than handled again (`#staleForFork`). An agent
	 * counts for the open task it is bound to (as it was typed: `named`, or `%T`).
	 */
	leaderTurnActed(
		acts: Partial<Omit<Subjects, "gates">> & {
			readonly agents?: readonly string[];
		},
	): void {
		const at = this.ports.now();
		const taskIds = new Set(acts.tasks ?? []);
		for (const agent of acts.agents ?? []) {
			const typed = parseMarkedTaskNumber(agent);
			const taskId = this.ports.store.tasks().find(
				typed !== undefined
					? (one) => one.number === typed
					: (one) =>
							named(
								one.agents,
								agent,
								(bound) => bound.agentId,
								(bound) => bound.name === agent,
							).length > 0,
			)?.id;
			if (taskId !== undefined) taskIds.add(taskId);
		}
		for (const id of taskIds) this.#handledAt.tasks.set(id, at);
		for (const id of acts.escalations ?? [])
			this.#handledAt.escalations.set(id, at);
	}

	isFork(agentId: AgentId): boolean {
		return this.forks.isFork(agentId);
	}

	leads(agentId: AgentId): boolean {
		return (
			agentId === this.ports.store.orchestratorAgentId || this.isFork(agentId)
		);
	}

	forkContext(agentId: AgentId): SessionContext | undefined {
		return this.forks.contextOf(agentId);
	}

	stopFork(key: string): boolean {
		return this.forks.stop(key);
	}

	/**
	 * What an escalation raised by `raisedBy` was raised in: the delivery the fork
	 * was handling; for the router, what the turns it carries now are on, never
	 * what an earlier, ended turn was on, else its conversation with the person;
	 * none when it is not known, never a guess.
	 */
	causeOf(raisedBy: AgentId | undefined): EscalationCause | undefined {
		const fork =
			raisedBy === undefined ? undefined : this.forks.deliveryOf(raisedBy);
		if (fork !== undefined) {
			const cause = deliveryCause(fork.events, this.ports.store);
			return cause === undefined ? undefined : { ...cause, fork: fork.key };
		}
		if (raisedBy !== undefined && raisedBy === this.ports.leader()) {
			const events = this.forks.routerEvents(raisedBy);
			const cause =
				events.length === 0
					? undefined
					: deliveryCause(events, this.ports.store);
			return cause === undefined
				? { kinds: ["router"], words: "リーダー (マスターとの会話)" }
				: { ...cause, words: `リーダー: ${cause.words}` };
		}
		return undefined;
	}

	/**
	 * Each task a leader turn made, and that turn's delivery key: 確認中 under it
	 * until its pass ends, so the owner it gives the task (`agent new --task`,
	 * `task bind`) in the same pass is never raced by a delivery about the new
	 * task to another leader turn. Set in the same store transaction that makes
	 * the task.
	 */
	readonly #madeIn = new Map<TaskId, string>();

	/** One whose handler is gone is forgotten. */
	madeHandling(): readonly TaskId[] {
		const out: TaskId[] = [];
		for (const [id, key] of this.#madeIn) {
			if (this.forks.handling(key)) out.push(id);
			else this.#madeIn.delete(id);
		}
		return out;
	}

	/** A timer's turn lets the router make an ephemeral task. */
	routerContext(): SessionContext {
		const router = this.ports.store.orchestratorAgentId;
		const events = router === undefined ? [] : this.forks.routerEvents(router);
		const screening =
			events.length === 0 ? undefined : screeningContext(events);
		return {
			role: "router",
			...(screening === undefined ? {} : { screening }),
			...(events.some((event) => event.type === "timer.elapsed")
				? { timer: true as const }
				: {}),
		};
	}

	/**
	 * A leader turn on `events` that failed, `what` in words: kept on each task it
	 * was about, tried again at its time or at `next`, when the router is given
	 * it. Of the events about no task it is DevHub's own failure `key`, with what
	 * DevHub `did` and 「再試行」 (`retry`) — unless the network was away, which
	 * `retry` waits for.
	 */
	#leaderTurnFailed(
		key: string,
		events: readonly OrchestratorEvent[],
		what: Reason,
		did: string,
		retry: () => void,
		next?: number,
	): void {
		for (const id of eventTasks(events))
			this.ports.acts.actFailed(id, "leader_turn", what, { next });
		const taskless = ofNoTask(events);
		if (taskless.length === 0) return;
		if (this.ports.network.excuses()) {
			// The network's doing: no failure to say. Tried once it is back; just
			// back, a pass later, as what failed on it may fail at once again.
			this.ports.host.log(
				`[network] ${key}: ${what.message.replaceAll("\n", "; ")}: tried again once the network is there`,
			);
			if (this.ports.network.away) this.ports.acts.whenBack(retry);
			else this.ports.host.after(SWEEP_INTERVAL_MS, retry);
			return;
		}
		this.ports.ownFailures().stepFailed({
			key,
			what,
			evidence: taskless.map(
				(event) => `渡したもの: ${this.ports.events.line(event)}`,
			),
			did,
			retry: () => {
				this.ports.ownFailures().failureOver(`step:${key}`);
				retry();
			},
		});
	}

	/**
	 * The rows it carried are marked failed (`#turnOver`), and told again on that
	 * rung — about a task at its failure's time, about none on its 「再試行」.
	 */
	#routerTurnFailed(
		kind: RouterTurnFault,
		events: readonly OrchestratorEvent[],
		what: Reason,
	): void {
		const taskless = ofNoTask(events);
		this.#leaderTurnFailed(
			`${kind}:${[...new Set(taskless.map((event) => event.type))].join(",")}`,
			events,
			what,
			"そのターンを閉じた。そのターンが運んだ通知は誰にも伝わっていない: 再試行まで次の段へは進めない",
			() => {
				// Its rows told on that rung again, by the next pass.
				this.ports
					.ledger()
					.tellAgain(taskless.flatMap((event) => conditionsOf(event)));
				this.ports.schedule(this.ports.now());
			},
		);
	}

	/**
	 * What a turn carries is consumed here (`ForkPorts.over`), in one write. Until
	 * then none of it is due (`ForkPool.carrying`): a restart, or a turn let go
	 * with its orchestrator, leaves it all due, and it is said again.
	 */
	#turnOver(
		events: readonly OrchestratorEvent[],
		how: TurnEnd,
		by?: RungTaker,
	): void {
		const store = this.ports.store;
		const now = this.ports.now();
		store.transaction(() => {
			// The person's words (answers, instructions, requests) and the plan review
			// were not read: due again, as when the router goes with words not taken.
			if (how !== "failed")
				for (const event of events) {
					if (event.type === "person.answered")
						store.answerTaken(event.task.id, event.escalationId);
					else if (event.type === "person.new_request")
						store.requestSent(event.task.id, now);
					else if (event.type === "person.instructed")
						store.wordsTaken(event.task.id, (one) =>
							saysWords(event, event.task.id, one),
						);
					// The review's time is when it was asked, and the plan it saw;
					// kept once it ran.
					else if (event.type === "timer.review_plan") {
						this.ports.reviews().reviewRan(now);
					}
				}
			// On the leader's rung, with the words that turn said; by a turn that
			// failed, marked so.
			const said =
				how === "stale"
					? []
					: events.flatMap((event) =>
							conditionsOf(event).map((condition) => ({
								...condition,
								text:
									"text" in event && typeof event.text === "string"
										? event.text
										: "",
							})),
						);
			this.ports.ledger().markTold(said, "leader", by, how === "failed");
		});
		if (how === "done")
			for (const id of eventTasks(events))
				this.ports.acts.actWorked(id, "leader_turn");
		// A failed turn is said by its own failure (`routerFailed`).
		if (how === "stale" || how === "dropped")
			this.ports.events.dropped(events, how === "stale" ? "stale" : "person");
	}

	/**
	 * For the person's answers in it, also the one telling of each to the main
	 * leader.
	 */
	forward(
		agentId: AgentId,
		texts: readonly string[],
		events: readonly OrchestratorEvent[],
	): void {
		const words =
			events.length === 1 && carriesPersonWords(events[0]!)
				? { words: texts.length }
				: {};
		// After the words, as DevHub's, not the person's.
		const next =
			this.forks.carrier(agentId, { texts, events }) === "router"
				? events.flatMap((event) =>
						event.type === "person.answered"
							? [answeredNext(event.number)]
							: [],
					)
				: [];
		const carrier = this.forks.offer(agentId, {
			texts: [...texts, ...next],
			events,
			...words,
		});
		for (const event of events) {
			if (event.type !== "person.answered") continue;
			// The main leader carrying it has the answer in this delivery; carried by a
			// fork, it is told in one message.
			if (carrier === "router")
				this.ports.answerCopies.leaderHasAnswer(event.escalationId);
			else
				this.ports.answerCopies.tellAnswered(
					event.escalationId,
					event.task.id,
					event.answers,
					"答えは別のリーダーの番が受けて動きます (中継は要りません)。",
				);
		}
	}

	madeBy(id: TaskId, by: string): void {
		const router = this.ports.store.orchestratorAgentId;
		this.#madeIn.set(
			id,
			by === ROUTER_KEY && router !== undefined
				? this.forks.routerTurnKey(router)
				: by,
		);
	}

	observe(agents: readonly Agent[]): void {
		this.forks.observe(agents);
		this.#routerWords.observe(
			agents.find((one) => one.id === this.ports.leader() && turnReadable(one)),
		);
	}

	keep(open: (id: TaskId) => boolean): void {
		const { tasks, escalations } = this.#handledAt;
		for (const id of [...tasks.keys()]) if (!open(id)) tasks.delete(id);
		for (const id of [...escalations.keys()])
			if (this.ports.store.escalation(id) === undefined) escalations.delete(id);
	}

	retained(): Readonly<Record<string, number>> {
		const { tasks, escalations } = this.#handledAt;
		return {
			handledAt: tasks.size + escalations.size,
			madeIn: this.#madeIn.size,
		};
	}
}

/**
 * Its event or state types, each with its subject in words — `gate.check (gate
 * 5 「Bob の承認」)`, `person.answered !3`.
 */
export function deliveryCause(
	events: readonly OrchestratorEvent[],
	store: Pick<TaskStore, "gate"> & Marks,
): Pick<EscalationCause, "kinds" | "words"> | undefined {
	if (events.length === 0) return undefined;
	const gate = (id: GateId) => {
		const one = store.gate(id);
		return `${store.gateMark(id)}${one === undefined ? "" : ` ${termsShort(one.conditions)}`}`;
	};
	const words = events.map((event): string => {
		if (event.type === "gate.check")
			return `gate.check (${gatesAsked(event).map(gate).join("、")})`;
		if (event.type === "person.answered")
			return `person.answered ${escalationRef(event.number)}`;
		if (event.type === "devhub.gate_overdue")
			return `${event.type} (${gate(event.gate.id)})`;
		if (isPersonInput(event))
			return `マスターの言葉 (${event.type} ${subjectWords(subjectOf(event), store)})`;
		const subject = subjectOf(event);
		return event.type === "devhub.init" || event.type === "timer.review_plan"
			? event.type
			: `${event.type} ${subjectWords(subject, store)}`;
	});
	return {
		kinds: [...new Set(events.map((event) => event.type))],
		words: words.join("、"),
	};
}

function subjectWords(subject: TurnSubject, marks: Marks): string {
	return subject.kind === "task"
		? marks.taskMark(subject.id)
		: turnSubjectKey(subject).replace(" ", "=");
}
