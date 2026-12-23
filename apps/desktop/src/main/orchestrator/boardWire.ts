import {
	asShown,
	memberWorks,
	questionQueued,
} from "../../model/taskMoment.js";
import type { WorkspaceId, AgentId } from "../../model/ids.js";
import type { Agent } from "../../model/agent.js";
import { isClosing } from "../../model/close.js";
import { isGateRef } from "../../model/plan.js";
import { conditionSaid } from "../../model/condition.js";
import type { WaitChecks } from "./waitChecks.js";
import { ranOut } from "../../model/row.js";
import type { TaskId } from "../../model/orchestrationIds.js";
import {
	gitHubUrlKey,
	gitHubItemKey,
	type KnownItem,
} from "../../model/github.js";
import { workflowEntries } from "../../model/projectWorkflow.js";
import { timed } from "./perfProbe.js";
import { sent } from "../../ipc/sent.js";
import {
	CLEANUP_HOLD_FIELDS,
	ESCALATION_FIELDS,
	ESCALATION_TOLD_FIELDS,
	GATE_FIELDS,
	TASK_AGENT_FIELDS,
	TASK_EVENT_FIELDS,
	TASK_FIELDS,
	TASK_PLAN_FIELDS,
	TASK_WORDS_FIELDS,
	TROUBLE_FIELDS,
} from "../../ipc/orchestratorBoard.js";
import type {
	AgentOrchestrationWire,
	EscalationTold,
	EscalationWire,
	GateWire,
	NeedsActionWire,
	TroubleWire,
	OrchestratorBoardWire,
	PlanNodeWire,
	TaskAgentWire,
	TaskPlanWire,
	TaskTold,
	TaskWire,
} from "../../ipc/orchestratorBoard.js";
import {
	escalationState,
	isOpen,
	isDraft,
	type Escalation,
} from "../../model/escalations.js";
import {
	escalationsByTask,
	type Task,
	cleanupHeld,
} from "../../model/tasks.js";
import { primaryOf, type TaskAgent } from "../../model/taskAgents.js";
import { openAgentOf, resumes } from "../../model/taskPresence.js";
import type { TaskState } from "../../model/taskState.js";
import { cardsHold, holdWords } from "../../model/wait.js";
import {
	Plan,
	gateRef,
	isTaskRef,
	refId,
	type Gate,
	taskRef,
	type NodeRef,
} from "../../model/plan.js";
import { needsNetwork, shownFailure } from "../../model/failedAct.js";
import { troubleOpen, type Trouble } from "../../model/troubles.js";
import { forMaster } from "../../model/forMaster.js";
import type { TaskStore } from "./taskStore.js";
import type { NeedsActionKind } from "../../model/condition.js";
import { STATE_KINDS, subjectOf, type StateEvent } from "./events.js";
import { needsActionWords } from "./eventWords.js";
import { lessonsAsText, memoryDigest } from "../../model/leaderMemory.js";
import {
	itemsByKey,
	type AgentInTasks,
	findItem,
	type ItemInTasks,
} from "./invariant.js";
import { staleWords } from "./staleness.js";
import {
	GATE_CHECK_EVERY_MS,
	isPerson,
	termFull,
	termShort,
	termWords,
	satisfierWords,
} from "../../model/gateTerms.js";
import { taskCardUrls } from "./taskCards.js";
import { stateIn, type OpenTasks } from "./taskStates.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { OrchestratorModeControl } from "./mode.js";
import type { NetworkWatch } from "./networkWatch.js";
import type { InvariantWatch } from "./invariantWatch.js";
import type { MemberRuns } from "./runBackground.js";
import type { TaskPlan } from "./taskPlan.js";
import type { PlanReview } from "./planReview.js";
import type { Gates } from "./gates.js";
import type { TaskCards } from "./taskCards.js";
import type { CardReads } from "./cardReads.js";
import type { TaskStates } from "./taskStates.js";
import type { Ledger } from "./ledger.js";
import type { Members } from "./members.js";
import type { MemberWords } from "./memberWords.js";
import type { LeaderTurns } from "./leaderTurns.js";
import type { ModeSwitch } from "./modeSwitch.js";
import type { MachineId } from "../../model/machineId.js";
import type { DirectTalk } from "./directTalk.js";
import type { EventDispatcher } from "./eventDispatcher.js";

/** An agent of `status`: itself, and what the Orchestrator says of it. */
export interface StatusAgent {
	readonly agent: Agent;
	/** Its Workspace as `ws=` names it (`workspaceToken`). */
	readonly ws: string;
	/** What of it needs the leader's action, when something does. */
	readonly needsAction?: NeedsActionKind;
}

export type StatusTaskRef = Pick<TaskWire, "id" | "title" | "state">;

/** One subject's whole state now, read for `devhub --tell status`. */
export type SubjectStatus =
	| {
			readonly subject: "task";
			readonly task: TaskWire;
			/** Its linked items, as DevHub read them. */
			readonly items: readonly ItemInTasks[];
			readonly agents: readonly StatusAgent[];
	  }
	| {
			readonly subject: "item";
			readonly item: ItemInTasks;
			/** The open tasks that link it. */
			readonly tasks: readonly StatusTaskRef[];
	  }
	| {
			readonly subject: "agent";
			readonly agent: StatusAgent;
			readonly task?: StatusTaskRef;
			readonly needsAction?: NeedsActionWire;
	  };

/** What one board reads (`#moment`). */
interface BoardMoment {
	readonly plan: Plan;
	/** Every task's state and member, read once for this board. */
	readonly loop: OpenTasks;
	/** A task's open escalations, oldest first, grouped once for this moment. */
	readonly escalations: (taskId: TaskId) => readonly Escalation[];
	/** The GitHub items last read, by key: grouped once for this moment. */
	readonly items: () => ReadonlyMap<string, KnownItem>;
	/** The open Workspace at a folder, looked up once per folder. */
	readonly workspaceAt: (
		machine: MachineId,
		folder: string,
	) => WorkspaceId | undefined;
	readonly latest: () => ReturnType<Plan["latestFinish"]>;
	readonly conflicted: () => ReadonlySet<TaskId>;
}

export interface BoardWirePorts {
	readonly waitChecks: Pick<WaitChecks, "verdictOf">;
	/** What the service was handed. */
	readonly host: Pick<
		OrchestratorServicePorts,
		| "startsAwaitingTrust"
		| "agents"
		| "workspaceLabel"
		| "workspaceToken"
		| "workspacePull"
		| "workspaceAt"
		| "settings"
		| "purposesActive"
		| "forks"
		| "publish"
	>;
	readonly store: Pick<
		TaskStore,
		| "escalations"
		| "gates"
		| "lessonFailure"
		| "lessons"
		| "planOrder"
		| "task"
		| "tasks"
		| "troubles"
		| "troublesOf"
	>;
	readonly now: () => number;
	readonly mode: OrchestratorModeControl;
	readonly network: NetworkWatch;
	readonly invariant: InvariantWatch;
	readonly memberRuns: MemberRuns;
	readonly tasks: TaskPlan;
	readonly reviews: PlanReview;
	readonly gates: Gates;
	readonly cards: TaskCards;
	readonly cardReads: CardReads;
	readonly states: TaskStates;
	readonly ledger: Ledger;
	readonly members: Members;
	readonly memberWords: MemberWords;
	readonly leaderTurns: LeaderTurns;
	readonly modes: ModeSwitch;
	readonly directTalk: DirectTalk;
	/** Read everything again. */
	readonly observe: () => void;
	/** The orchestrator, while it is there. */
	readonly leader: () => string | undefined;
	/** The agents the invariant was last read with. */
	readonly agents: () => readonly Agent[];
	readonly events: EventDispatcher;
	/** A pass is running: it sends the board itself, once, at its end. */
	readonly observing: () => boolean;
}

/**
 * The board, a task's row and one subject's state, as the pages and
 * `--tell` get them: read off the other parts, nothing decided here. Sent
 * when something on it moved.
 */
export class BoardWire {
	constructor(private readonly ports: BoardWirePorts) {}

	#revision = 0;

	/** The done Workspaces DevHub will not close by itself, and why (`AutoCloser`). */
	#tidy: Readonly<Record<string, string>> = {};

	/**
	 * The open agents that are a task's work and could not be put under
	 * management (`OrchestratorFeed.adoptTaskAgents`), with why: on the board
	 * for their rows (`agentStates`' `notManaged`) for as long as it fails,
	 * gone once it is done or no longer tried.
	 */
	readonly #adoptFailures = new Map<string, string>();

	/**
	 * Putting `agentId` under management failed (`why`): kept for its row.
	 * Whether it is new — not failing at the last try — for the caller to
	 * say once a failure, in the log and `orchestrator events`.
	 */
	adoptionFailed(agentId: AgentId, why: string): boolean {
		const fresh = !this.#adoptFailures.has(agentId);
		if (this.#adoptFailures.get(agentId) === why) return fresh;
		this.#adoptFailures.set(agentId, why);
		this.publish();
		return fresh;
	}

	/** The agents still a task's work and not managed (`tried`): a failure of any other goes. */
	adoptionTried(tried: ReadonlySet<string>): void {
		let changed = false;
		for (const agentId of [...this.#adoptFailures.keys()])
			if (!tried.has(agentId)) {
				this.#adoptFailures.delete(agentId);
				changed = true;
			}
		if (changed) this.publish();
	}

	/** `agentId` was put under management: its failure, if any, goes. */
	adoptionDone(agentId: AgentId): void {
		if (this.#adoptFailures.delete(agentId)) this.publish();
	}

	/** The 要整理 reasons changed: on the board, for their rows. */
	setTidy(reasons: ReadonlyMap<string, string>): void {
		this.#tidy = Object.fromEntries(reasons);
		this.publish();
	}

	/** Each task as `--tell` carries it, read off one board moment. */
	taskWires(): readonly TaskTold[] {
		const moment = this.#moment();
		return this.ports.store.tasks().map((task) => this.taskWire(task, moment));
	}

	/** Each gate as `--tell` carries it, read off one plan. */
	gateWires(plan: Plan = this.ports.tasks.plan()): readonly GateWire[] {
		return this.ports.store.gates().map((gate) => this.gateWire(gate, plan));
	}

	/** One gate as `--tell` and the board carry it. */
	gateWire(gate: Gate, plan: Plan = this.ports.tasks.plan()): GateWire {
		const ref = gateRef(gate.id);
		const expectAt = plan.expectAt(gate.id);
		return {
			...sent(gate, GATE_FIELDS),
			ref,
			state: plan.gateState(gate.id) === "waiting" ? "waiting" : "open",
			conditions: gate.conditions.map((one) => ({
				words: termWords(one),
				...(() => {
					const unmet = this.ports.gates.unmet(gate.id, one);
					return unmet === undefined ? {} : { unmet };
				})(),
				...(() => {
					const urls = this.ports.cards.termUrls(one);
					return urls.length === 0 ? {} : { urls };
				})(),
				short: termShort(one),
				full: termFull(one),
				...this.ports.cards.conditionItem(one),
			})),
			by: satisfierWords(gate.by),
			...(isPerson(gate.by) ? { byPerson: true } : {}),
			...(expectAt === undefined ? {} : { expectAt }),
			after: plan.preds(ref),
			before: plan.succs(ref),
			...(plan.stalledRoots(this.ports.now()).some((root) => root.ref === ref)
				? { stalled: true }
				: {}),
			...(() => {
				const everyMs = plan.checkEvery(gate.id, GATE_CHECK_EVERY_MS);
				if (everyMs === undefined) return {};
				const nextAt = plan.checkDueAt(gate.id, GATE_CHECK_EVERY_MS);
				return {
					check: {
						everyMs,
						...(gate.checked === undefined ? {} : { last: gate.checked }),
						...(nextAt === undefined ? {} : { nextAt }),
					},
				};
			})(),
		};
	}

	/** The plan order, and the runs as the header counts them (`run_background`'s internals). */
	planRun(
		moment: BoardMoment = this.#moment(),
	): NonNullable<OrchestratorBoardWire["plan"]["run"]> {
		const runs = this.ports.memberRuns.counts();
		const checks = this.#checkQueue();
		const open = this.ports.store.planOrder;
		const accepted = this.ports.memberRuns.waiting().map((one) => one.task);
		return {
			...(checks === undefined ? {} : { checks }),
			// A task that waits on someone (a usage limit's reset, a
			// member stopped by a failure) holds no slot: not running
			// (`memberOf`).
			running: open.filter((id) => {
				const task = moment.loop.tasks.get(id);
				return (
					task !== undefined && memberWorks(task) && !accepted.includes(id)
				);
			}),
			limit: runs.limit,
			order: open,
			...(accepted.length === 0 ? {} : { accepted }),
		};
	}

	/** An agent, as the invariant last read it. */
	agentInTasks(agentId: AgentId): AgentInTasks | undefined {
		return this.ports.invariant.agent(agentId);
	}

	/** Every subject that needs action now. */
	needsAction(): readonly NeedsActionWire[] {
		return this.ports.invariant.reading.needsAction.map((state) =>
			this.#needsAction(state),
		);
	}

	#needsAction(state: StateEvent): NeedsActionWire {
		return {
			subject: subjectOf(state),
			kind: STATE_KINDS[state.type],
			line: needsActionWords(state),
			since: this.ports.invariant.sinceOf(state),
		};
	}

	/** The leader's memory as the person reads and edits it, with the last lesson reading that failed. */
	#memory(): OrchestratorBoardWire["memory"] {
		const lessons = this.ports.store.lessons();
		const failure = this.ports.store.lessonFailure();
		return {
			text: lessonsAsText(lessons),
			digest: memoryDigest(lessons),
			...(failure === undefined ? {} : { failure }),
		};
	}

	/**
	 * `devhub --tell status`: the whole state of one subject now — a task, an
	 * item (its URL, or `owner/repo#N`) or an agent — as far as DevHub knows
	 * it. Undefined when DevHub has read no such item (or has no such agent
	 * or task).
	 */
	status(
		target:
			| { readonly task: TaskId }
			| { readonly item: string }
			| { readonly agentId: AgentId },
	): SubjectStatus | undefined {
		this.ports.observe();
		const reading = this.ports.invariant.reading;
		if ("task" in target) {
			const task = this.ports.store.task(target.task);
			if (task === undefined) return undefined;
			return {
				subject: "task",
				task: this.taskWire(task),
				items: taskCardUrls(task).flatMap((link) => {
					const key = gitHubUrlKey(link);
					const item = key === undefined ? undefined : reading.items.get(key);
					return item === undefined ? [] : [item];
				}),
				agents: task.agents.flatMap((one) => {
					const agent = this.#statusAgent(one.agentId);
					return agent === undefined ? [] : [agent];
				}),
			};
		}
		if ("item" in target) {
			const item = findItem(reading, target.item);
			if (item === undefined) return undefined;
			return {
				subject: "item",
				item,
				tasks: item.tasks.flatMap((id) => {
					const task = this.ports.store.task(id);
					return task === undefined ? [] : [this.#taskRef(task)];
				}),
			};
		}
		const agent = this.#statusAgent(target.agentId);
		if (agent === undefined) return undefined;
		const task = this.ports.members.taskOf(target.agentId);
		const needs = this.ports.invariant.agent(target.agentId)?.needs;
		return {
			subject: "agent",
			agent,
			...(task === undefined ? {} : { task: this.#taskRef(task) }),
			...(needs === undefined ? {} : { needsAction: this.#needsAction(needs) }),
		};
	}

	#taskRef(task: Task): StatusTaskRef {
		return {
			id: task.id,
			title: task.title,
			state: stateIn(this.ports.states.moment(), task.id),
		};
	}

	#statusAgent(id: AgentId): StatusAgent | undefined {
		const agent = this.ports.agents().find((one) => one.id === id);
		if (agent === undefined) return undefined;
		const needs = this.ports.invariant.agent(id)?.needs;
		return {
			agent,
			ws: this.ports.host.workspaceToken(agent.workspaceId),
			...(needs === undefined ? {} : { needsAction: STATE_KINDS[needs.type] }),
		};
	}

	/** One task as `--tell` carries it: as the board does, its escalations as a command says them. */
	taskWire(task: Task, moment: BoardMoment = this.#moment()): TaskTold {
		return this.#task(task, moment, escalationTold);
	}

	/** One task, its escalations as `escalationOf` makes them for its reader. */
	#task<E extends EscalationWire>(
		task: Task,
		moment: BoardMoment,
		escalationOf: (one: Escalation) => E,
	): Omit<TaskWire, "escalations"> & { readonly escalations: readonly E[] } {
		const stale = this.ports.reviews.staleOf(task.id);
		const picked = primaryOf(task);
		const stands = forMaster(
			task.id,
			moment.escalations(task.id),
			this.ports.store.troubles(),
		);
		const taken = moment.loop.taken.get(task.id) ?? [];
		const openOf = (record: TaskAgent) =>
			openAgentOf(record, task, moment.loop.agents, taken);
		const agents: TaskAgentWire[] = task.agents.map((agent) => {
			const now = openOf(agent);
			const workspaceId =
				now?.workspaceId ??
				(agent.machine === undefined || agent.folder === undefined
					? undefined
					: moment.workspaceAt(agent.machine, agent.folder));
			const session = agent.sessions.at(-1);
			// Closed, it goes on or it does not by its record; what is in the
			// way of it is said beside (`obstacle`).
			const goesOn = now === undefined && resumes(agent);
			const obstacle = this.ports.members.resumeObstacle(agent.agentId);
			// The record follows the session (`observedAgent`); a terminal's
			// session says nothing, so only the model it was started on is known.
			const runs =
				agent.runs ??
				(agent.model === undefined ? undefined : { model: agent.model });
			return {
				...sent(agent, TASK_AGENT_FIELDS),
				// Named as it is called now, by the id of the agent that is it: one
				// going on with its session has another until the record takes it.
				...(now === undefined ? {} : { agentId: now.id, name: now.name }),
				live: now !== undefined,
				...(now === undefined ? {} : { status: now.status }),
				...(isClosing(now) ? { closing: true } : {}),
				...(workspaceId === undefined ? {} : { workspaceId }),
				...(now === undefined
					? {}
					: {
							workspaceLabel: this.ports.host.workspaceLabel(now.workspaceId),
						}),
				// One with something known in the way is not offered: it reads
				// as stopped, and says what (`setResumeObstacles`).
				resumable: goesOn && obstacle === undefined,
				...(goesOn && obstacle !== undefined ? { obstacle } : {}),
				...(agent.stoppedAt === undefined || now !== undefined
					? {}
					: { stoppedAt: agent.stoppedAt }),
				...(runs === undefined ? {} : { runs }),
				...(session === undefined ? {} : { session }),
			};
		});
		const waiting = this.ports.memberWords.wordsWaiting(task);
		// The one function's (`taskStateOf`); a task the store keeps no more was
		// done as it left.
		const state: TaskState = stateIn(moment.loop, task.id);
		return {
			...sent(task, TASK_FIELDS),
			state,
			...(() => {
				const waitVerdict =
					task.done === undefined
						? this.ports.waitChecks.verdictOf(task)
						: undefined;
				return waitVerdict === undefined ? {} : { waitVerdict };
			})(),
			...(() => {
				const now = moment.loop.tasks.get(task.id);
				return now !== undefined && questionQueued(now)
					? { questionQueued: true as const }
					: {};
			})(),
			// 処理中 held for a member's run slot (`max_running`): what
			// `run_background` counts, said on the screen alone.
			...(state.kind === "processing" && this.ports.memberRuns.queued(task.id)
				? { queued: true as const }
				: {}),
			plan: this.#taskPlanWire(task, moment),
			agents,
			...(picked === undefined
				? {}
				: {
						primaryAgentId: openOf(picked.agent)?.id ?? picked.agent.agentId,
					}),
			...(waiting.length === 0
				? {}
				: {
						instruction: waiting.map((one) => sent(one, TASK_WORDS_FIELDS)),
					}),
			...(state.kind === "waiting" &&
			state.on.kind === "terminal" &&
			waiting.length > 0
				? { instructionHeld: true as const }
				: {}),
			...(task.done === undefined
				? {
						instructTo: this.ports.memberWords.wordsRecipient(task, [
							...moment.loop.live.values(),
						]),
					}
				: {}),
			...(() => {
				const events = this.ports.ledger.forMember(task.id);
				return events.length === 0
					? {}
					: {
							events: events.map((one) => sent(one, TASK_EVENT_FIELDS)),
						};
			})(),
			...((hold) =>
				hold === undefined
					? {}
					: {
							cleanupHold: sent(hold, CLEANUP_HOLD_FIELDS),
						})(cleanupHeld(task)),
			// Without a network it is not tried at its time: the task says that
			// it waits for one (its state).
			...((failed) =>
				failed === undefined ||
				(this.ports.network.away && needsNetwork(failed.act))
					? {}
					: { retry: failed })(
				((failed) => {
					const at = moment.loop.tasks.get(task.id);
					return at === undefined ? failed : asShown(at, failed);
				})(shownFailure(task.failedActs)),
			),
			...(stale === undefined || task.done !== undefined
				? {}
				: {
						mayBeStale: {
							since: stale.since,
							reasons: stale.reasons.map(staleWords),
						},
					}),
			...(() => {
				const workflow = this.ports.cards.cardsOf(task).workflow;
				if (workflow === undefined) return {};
				const { project, reading } = workflow;
				return {
					workflow:
						reading.kind === "matched"
							? {
									project,
									status: reading.kind,
									name: reading.state.name,
									work: reading.state.work,
									instruction: reading.state.instruction,
									...(reading.state.done === undefined
										? {}
										: { done: reading.state.done }),
								}
							: {
									project,
									// The wire's word for a reading not decided for want of facts,
									// with why, as the task's state says it (`CardReads.unreadWait`).
									status: reading.kind === "notRead" ? "unread" : reading.kind,
									...(reading.kind === "notRead"
										? { unread: this.ports.cardReads.unreadWait(task) }
										: {}),
									candidates: (reading.kind === "ambiguous"
										? reading.candidates
										: workflowEntries(
												workflow.states,
												workflow.facts,
												workflow.approved,
											)
									).map((one) => one.name),
								},
				};
			})(),
			// What stands on it for the master (`forMaster`): its one trouble
			// report, else its escalations — never both; its escalations
			// closed (its past), never a draft (not the person's yet).
			...(() => {
				const open = [
					...stands.troubles,
					// Before the master no more, still what stops the task.
					...this.ports.store
						.troublesOf(task.id)
						.filter((one) => troubleOpen(one) && one.seen !== undefined),
				];
				return open.length === 0
					? {}
					: {
							troubles: open.map((one) =>
								troubleWire(one, (id) =>
									this.ports.members.agentNames().get(id),
								),
							),
						};
			})(),
			...(() => {
				const past = this.ports.store
					.troublesOf(task.id)
					.flatMap(({ id, title, handled }) =>
						handled === undefined ? [] : [{ id, title, ...handled }],
					);
				return past.length === 0 ? {} : { pastTroubles: past };
			})(),
			escalations: moment
				.escalations(task.id)
				.filter(
					(one) =>
						!isDraft(one) && (!isOpen(one) || stands.escalations.includes(one)),
				)
				.map((one) => {
					const moved = this.ports.cards.pullMoved(task, one);
					return {
						...escalationOf(one),
						...(moved === undefined ? {} : { pullMoved: moved }),
					};
				}),
			...(() => {
				const pulls = this.ports.cards.pullsOf(task, moment.items());
				return pulls.length === 0
					? {}
					: {
							pulls: pulls.map(({ item, ciMute }) =>
								ciMute === undefined
									? item
									: { ...item, ciMuted: { by: ciMute.by } },
							),
						};
			})(),
			...(() => {
				const issue = this.ports.cards.issueOf(task, moment.items());
				return issue === undefined ? {} : { issue };
			})(),
			...(() => {
				if (task.done !== undefined) return {};
				const hold = cardsHold(this.ports.cards.loopCards(task), () =>
					this.ports.cardReads.unreadWait(task),
				);
				return hold === undefined ? {} : { cardsHold: holdWords(hold) };
			})(),
			...(() => {
				const wait = this.ports.host
					.startsAwaitingTrust()
					.find((one) => one.task === task.id);
				return wait === undefined ? {} : { trustWait: wait.workspace.root };
			})(),
		};
	}

	/**
	 * What was last read of each item, by key: once per board. The items, and
	 * the Workspaces' pull requests, which a task may link before any pass
	 * has read them.
	 */
	#items(): ReadonlyMap<string, KnownItem> {
		const items = new Map<string, KnownItem>();
		for (const { workspaceId } of this.ports.agents()) {
			const pull = this.ports.host.workspacePull(workspaceId);
			if (pull !== undefined) items.set(gitHubItemKey(pull), pull);
		}
		for (const [key, item] of itemsByKey(this.ports.cards.items))
			items.set(key, item);
		return items;
	}

	/** A task's place in the plan, as the board and `task show` carry it. */
	#taskPlanWire(task: Task, moment: BoardMoment): TaskPlanWire {
		const { plan } = moment;
		const ref = taskRef(task.id);
		const now = this.ports.now();
		const latest = moment.latest().get(ref);
		const risks = new Set<string>();
		const behind = this.ports.reviews.behindOf(task.id);
		if (behind !== undefined) risks.add(behind);
		if (moment.conflicted().has(task.id)) risks.add("scope_conflict");
		if (
			task.done === undefined &&
			latest !== undefined &&
			latest.at < now &&
			!risks.has("overdue")
		)
			risks.add("overdue");
		const risk = (
			["overdue", "late", "behind", "scope_conflict"] as const
		).find((one) => risks.has(one));
		return {
			...sent(task, TASK_PLAN_FIELDS),
			after: plan.preds(ref).map((one) => this.#nodeWire(plan, one)),
			before: plan.succs(ref),
			...(latest === undefined
				? {}
				: { latestFinish: { at: latest.at, from: latest.from } }),
			...(risk === undefined ? {} : { risk }),
			...(() => {
				const voidGates = plan
					.preds(ref)
					.filter(isGateRef)
					.map(refId)
					.filter((id) => plan.selfHeld(id) !== undefined);
				return voidGates.length === 0 ? {} : { voidGates };
			})(),
		};
	}

	#nodeWire(plan: Plan, ref: NodeRef): PlanNodeWire {
		if (isTaskRef(ref)) {
			const task = plan.task(refId(ref));
			return {
				ref,
				kind: "task",
				satisfied: plan.satisfied(ref),
				short: `#${String(refId(ref))} の後`,
				words: `%${String(refId(ref))}`,
				...(task === undefined ? {} : { title: task.title }),
			};
		}
		const gate = plan.gate(refId(ref));
		return {
			ref,
			kind: "gate",
			satisfied: plan.satisfied(ref),
			short: (gate?.conditions ?? []).map(termShort).join(" / "),
			words: `gate=${String(refId(ref))} ${(gate?.conditions ?? []).map(termWords).join("; ")}`,
			...(gate === undefined ? {} : { by: satisfierWords(gate.by) }),
			...(() => {
				const urls = (gate?.conditions ?? []).flatMap((one) =>
					this.ports.cards.termUrls(one),
				);
				return urls.length === 0 ? {} : { urls };
			})(),
		};
	}

	/**
	 * What one board reads, computed once for it and passed down: one Plan,
	 * one reading of the agents, the book from those two.
	 */
	#moment(): BoardMoment {
		const plan = this.ports.tasks.plan();
		const agents = this.ports.host.agents();
		let latest: ReturnType<Plan["latestFinish"]> | undefined;
		let conflicted: ReadonlySet<TaskId> | undefined;
		const escalations = escalationsByTask(this.ports.store.escalations());
		let items: ReadonlyMap<string, KnownItem> | undefined;
		// A stopped agent's folder, looked up once per folder for this board.
		const folders = new Map<string, WorkspaceId | undefined>();
		return {
			plan,
			items: () => (items ??= this.#items()),
			workspaceAt: (machine, folder) => {
				const key = `${machine}\0${folder}`;
				if (!folders.has(key))
					folders.set(key, this.ports.host.workspaceAt(machine, folder));
				return folders.get(key);
			},
			// The open ones: the store keeps no other.
			escalations: (id) => escalations.get(id) ?? [],
			loop: this.ports.states.moment(agents),
			// Read by the board's tasks, each: computed for the first.
			latest: () => (latest ??= plan.latestFinish()),
			conflicted: () =>
				(conflicted ??= new Set<TaskId>(
					plan.scopeConflicts().flatMap((one) => [one.a, one.b]),
				)),
		};
	}

	wire(): OrchestratorBoardWire {
		return timed("wire", () => this.#wire(this.#moment()));
	}

	#wire(moment: BoardMoment): OrchestratorBoardWire {
		const settings = this.ports.host.settings();
		const orchestrator = this.ports.leader();
		const startsIn = this.ports.memberRuns.startsIn();
		// In the plan order: highest priority first.
		const place = new Map(
			this.ports.store.planOrder.map((id, at) => [id, at] as const),
		);
		const rank = (task: Task) => place.get(task.id) ?? Infinity;
		const tasks = this.ports.store
			.tasks()
			// A timer's scratch task is the leader's own: never on the board.
			.filter((task) => task.done === undefined && task.ephemeral !== true)
			.sort((a, b) => rank(a) - rank(b) || a.id - b.id);
		const saving = this.ports.mode.auto;
		const purposes = this.ports.host.purposesActive();
		return {
			revision: this.#revision,
			...(orchestrator === undefined
				? {}
				: { orchestratorAgentId: orchestrator }),
			start: {
				root: settings.root,
				...(settings.model === undefined ? {} : { model: settings.model }),
			},
			paused: this.ports.events.paused,
			mode: this.ports.mode.mode,
			memory: this.#memory(),
			...(saving === undefined
				? {}
				: {
						autoSaving: {
							cli: saving.cli,
							window: saving.window,
							threshold: saving.threshold,
							...(saving.resetsAt === undefined
								? {}
								: { resetsAt: saving.resetsAt }),
						},
					}),
			autoOff: this.ports.modes.autoOff,
			needsAction: this.needsAction(),
			agentStates: this.#agentStates(moment),
			...(Object.keys(this.#tidy).length === 0 ? {} : { tidy: this.#tidy }),
			...(startsIn.size === 0
				? {}
				: { startsIn: Object.fromEntries(startsIn) }),
			...(purposes.length === 0 ? {} : { purposes }),
			forks: this.ports.leaderTurns.forks.list(),
			tasks: tasks.map((task) => this.#task(task, moment, escalationWire)),
			plan: {
				run: this.planRun(moment),
				gates: this.gateWires(moment.plan),
			},
		};
	}

	/**
	 * The leader turns as the グラフ header counts them: the forks running of
	 * their cap, and the turns waiting. Absent with
	 * `fork_deliveries` off: nothing is capped.
	 */
	#checkQueue():
		| { running: number; limit: number; waiting: number }
		| undefined {
		if (!this.ports.host.settings().fork_deliveries) return undefined;
		const deliveries = this.ports.leaderTurns.forks.deliveries();
		return {
			running: deliveries.running.length,
			limit: this.ports.leaderTurns.forkCap(),
			waiting: deliveries.waiting.length,
		};
	}

	/** What each agent's row shows of the orchestration: its task, its flag. */
	#agentStates(moment: BoardMoment): Record<string, AgentOrchestrationWire> {
		const out: Record<string, AgentOrchestrationWire> = {};
		const roster = [...moment.loop.live.values()];
		for (const agent of roster) {
			const bound = this.ports.members.taskOf(agent.id, roster);
			const task = bound?.ephemeral === true ? undefined : bound;
			const needs = this.ports.invariant.agent(agent.id)?.needs;
			const state: AgentOrchestrationWire = {
				...(task === undefined ? {} : { taskId: task.id }),
				...(needs !== undefined
					? { needsAction: STATE_KINDS[needs.type] }
					: this.#adoptFailures.has(agent.id)
						? {
								notManaged: this.#adoptFailures.get(agent.id)!,
							}
						: {}),
				...(this.ports.directTalk.canDirectTalk(agent.id, roster)
					? { orchestrated: true as const }
					: {}),
				...(this.ports.directTalk.isDirectTalk(agent.id, roster)
					? { direct: true as const }
					: {}),
			};
			if (Object.keys(state).length > 0) out[agent.id] = state;
		}
		return out;
	}

	/** What the last board published said: all of it but its revision, as JSON. */
	#last: string | undefined;

	publish(): void {
		// Inside a projection: once, at its end (`observe`).
		if (this.ports.observing()) {
			return;
		}
		const next = this.wire();
		// Pushed only when something on it moved: `observe` runs on every
		// snapshot, and most of them move nothing here.
		const said = JSON.stringify({ ...next, revision: 0 });
		if (said === this.#last) return;
		this.#last = said;
		this.#revision += 1;
		this.ports.host.publish({ ...next, revision: this.#revision });
	}

	/** What each keyed structure holds (`OrchestratorService.retainedCounts`). */
	retained(): Readonly<Record<string, number>> {
		return { adoptFailures: this.#adoptFailures.size };
	}
}

/** A task's escalation as the board carries it. */
export function escalationWire(one: Escalation): EscalationWire {
	return { ...sent(one, ESCALATION_FIELDS), ...escalationStands(one) };
}

/** An escalation as a command says it (`EscalationTold`). */
export function escalationTold(one: Escalation): EscalationTold {
	return { ...sent(one, ESCALATION_TOLD_FIELDS), ...escalationStands(one) };
}

/** What main works out of an escalation, whoever reads it. */
function escalationStands(
	one: Escalation,
): Pick<EscalationWire, "state" | "subject"> {
	return {
		state: escalationState(one),
		...(one.condition === undefined
			? {}
			: { subject: conditionSaid(one.condition) }),
	};
}

/** A task's open trouble as the board carries it; `nameOf`: what an Agent is called now. */
export function troubleWire(
	one: Trouble,
	nameOf: (by: string) => string | undefined,
): TroubleWire {
	return {
		...sent(one, TROUBLE_FIELDS),
		...(ranOut(one) === undefined ? {} : { ranOut: true as const }),
		...(one.revisions === undefined
			? {}
			: {
					revised: one.revisions.map(({ at, by }) => {
						const name = nameOf(by);
						return { at, by, ...(name === undefined ? {} : { name }) };
					}),
				}),
	};
}
