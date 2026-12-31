import type { OrchestratorLoop } from "./orchestratorLoop.js";
import type { ReportActor } from "../../model/screening.js";
import {
	asShown,
	memberWorks,
	questionQueued,
} from "../../model/taskMoment.js";
import {
	type AgentId,
	type TaskId,
	type WorkspaceId,
} from "../../model/ids.js";
import type { Agent } from "../../model/agent.js";
import { isClosing } from "../../model/close.js";
import {
	Plan,
	gateRef,
	isTaskRef,
	planRisk,
	type Gate,
	taskRef,
	type NodeRef,
} from "../../model/plan.js";
import {
	conditionSaid,
	credentialQuestionOf,
	type NeedsActionKind,
} from "../../model/condition.js";
import type { WaitChecks } from "./waitChecks.js";
import { ranOut } from "../../model/row.js";
import {
	type GitHubItemId,
	type KnownItem,
	gitHubItemUrl,
	itemId,
} from "../../model/github.js";
import { workflowCandidates } from "../../model/projectWorkflow.js";
import { timed } from "./perfProbe.js";
import { sent } from "../../model/sent.js";
import {
	type AgentOrchestrationWire,
	AUTO_SAVING_FIELDS,
	type CheckQueueWire,
	CLEANUP_HOLD_FIELDS,
	ESCALATION_FIELDS,
	ESCALATION_TOLD_FIELDS,
	type EscalationTold,
	type EscalationWire,
	GATE_FIELDS,
	type GateWire,
	LEFTOVER_FIELDS,
	type MarkedNode,
	type NeedsActionWire,
	type OrchestratorBoardWire,
	type PlanNodeWire,
	TASK_AGENT_FIELDS,
	TASK_EVENT_FIELDS,
	TASK_FIELDS,
	TASK_PLAN_FIELDS,
	TASK_WORDS_FIELDS,
	type TaskAgentWire,
	type TaskPlanWire,
	type TaskTold,
	type TaskWire,
	TROUBLE_FIELDS,
	type TroubleWire,
} from "../../ipc/orchestratorBoard.js";
import { escalationState, type Escalation } from "../../model/escalations.js";
import {
	escalationsByTask,
	type Task,
	cleanupHeld,
	cardItemsOf,
	onBoard,
} from "../../model/tasks.js";
import { memberAgentOf, lastSession } from "../../model/taskAgents.js";
import { agentsOfTask } from "../../model/taskPresence.js";
import type { TaskState } from "../../model/taskState.js";
import { cardsHold, holdWords } from "../../model/wait.js";
import { needsNetwork, shownFailure } from "../../model/failedAct.js";
import {
	heldTogether,
	type Trouble,
	troubleBody,
} from "../../model/troubles.js";
import {
	escalationsShown,
	forMaster,
	openTroublesOn,
} from "../../model/forMaster.js";
import type { Marks, TaskStore } from "./taskStore.js";
import {
	STATE_KINDS,
	subjectOf,
	type StateEvent,
	turnSubjectKey,
} from "./events.js";
import { needsActionWords } from "./eventWords.js";
import { lessonsAsText, memoryDigest } from "../../model/leaderMemory.js";
import {
	readByKey,
	type AgentInTasks,
	findItem,
	type ItemInTasks,
} from "./invariant.js";
import { staleWords } from "./staleness.js";
import {
	isPerson,
	termFull,
	termShort,
	termsShort,
	termWords,
	satisfierLabel,
} from "../../model/gateTerms.js";
import { stateIn, type OpenTasks, type TaskStates } from "./taskStates.js";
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
import type { Ledger } from "./ledger.js";
import type { Members } from "./members.js";
import type { MemberWords } from "./memberWords.js";
import type { LeaderTurns } from "./leaderTurns.js";
import type { ModeSwitch } from "./modeSwitch.js";
import { folderKey } from "../../model/location.js";
import type { DirectTalk } from "./directTalk.js";

/** And what the Orchestrator says of it. */
export interface StatusAgent {
	readonly agent: Agent;
	/** As `ws=` names it (`workspaceToken`). */
	readonly ws: string;
	readonly needsAction?: NeedsActionKind;
}

export type StatusTaskRef = Pick<TaskWire, "id" | "number" | "title" | "state">;

/** One subject's whole state now. */
export type SubjectStatus =
	| {
			readonly subject: "task";
			readonly task: TaskWire;
			readonly items: readonly ItemInTasks[];
			readonly agents: readonly StatusAgent[];
	  }
	| {
			readonly subject: "item";
			readonly item: ItemInTasks;
			readonly tasks: readonly StatusTaskRef[];
	  }
	| {
			readonly subject: "agent";
			readonly agent: StatusAgent;
			readonly task?: StatusTaskRef;
			readonly needsAction?: NeedsActionWire;
	  };

interface BoardMoment {
	readonly plan: Plan;
	readonly loop: OpenTasks;
	/** Oldest first, grouped once for this moment. */
	readonly escalations: (taskId: TaskId) => readonly Escalation[];
	/** Grouped once for this moment. */
	readonly items: () => ReadonlyMap<GitHubItemId, KnownItem>;
	/** Looked up once per folder. */
	readonly workspaceAt: OrchestratorServicePorts["workspaceAt"];
	readonly latest: () => ReturnType<Plan["latestFinish"]>;
	readonly conflicted: () => ReadonlySet<TaskId>;
}

export interface BoardWirePorts
	extends Pick<OrchestratorLoop, "now" | "observe" | "leader" | "agents"> {
	readonly waitChecks: Pick<WaitChecks, "verdictOf">;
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
		| "taskMark"
		| "taskNumber"
		| "raisedMark"
		| "escalations"
		| "gates"
		| "escalationMark"
		| "lessonFailure"
		| "lessons"
		| "off"
		| "planOrder"
		| "task"
		| "tasks"
		| "troubles"
		| "troublesOf"
	>;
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
	/** It sends the board itself, once, at its end. */
	readonly observing: () => boolean;
}

/**
 * The board, a task's row and one subject's state, as the pages and `--tell`
 * get them: read off the other parts, nothing decided here.
 */
export class BoardWire {
	constructor(private readonly ports: BoardWirePorts) {}

	#revision = 0;

	/** The done Workspaces DevHub will not close by itself (要整理), and why. */
	#tidy: Readonly<Record<string, string>> = {};

	/**
	 * The open agents that are a task's work and could not be put under
	 * management, with why: for as long as it fails, gone once it is done or no
	 * longer tried.
	 */
	readonly #adoptFailures = new Map<AgentId, string>();

	/**
	 * Kept for its row. Whether it is new — not failing at the last try — for the
	 * caller to say once a failure, in the log and `orchestrator events`.
	 */
	adoptionFailed(agentId: AgentId, why: string): boolean {
		const fresh = !this.#adoptFailures.has(agentId);
		if (this.#adoptFailures.get(agentId) === why) return fresh;
		this.#adoptFailures.set(agentId, why);
		this.publish();
		return fresh;
	}

	adoptionFailure(agentId: AgentId): string | undefined {
		return this.#adoptFailures.get(agentId);
	}

	/**
	 * `tried`: the agents still a task's work and not managed; a failure of any
	 * other goes.
	 */
	adoptionTried(tried: ReadonlySet<AgentId>): void {
		let changed = false;
		for (const agentId of [...this.#adoptFailures.keys()])
			if (!tried.has(agentId)) {
				this.#adoptFailures.delete(agentId);
				changed = true;
			}
		if (changed) this.publish();
	}

	adoptionDone(agentId: AgentId): void {
		if (this.#adoptFailures.delete(agentId)) this.publish();
	}

	setTidy(reasons: ReadonlyMap<WorkspaceId, string>): void {
		this.#tidy = Object.fromEntries(reasons);
		this.publish();
	}

	taskWires(): readonly TaskTold[] {
		const moment = this.#moment();
		return this.ports.store.tasks().map((task) => this.taskWire(task, moment));
	}

	gateWires(plan: Plan = this.ports.tasks.plan()): readonly GateWire[] {
		return this.ports.store.gates().map((gate) => this.gateWire(gate, plan));
	}

	gateWire(gate: Gate, plan: Plan = this.ports.tasks.plan()): GateWire {
		const ref = gateRef(gate.id);
		const expectAt = plan.expectAt(gate.id);
		return {
			...sent(gate, GATE_FIELDS),
			ref: ref,
			state: plan.gateState(gate.id),
			conditions: gate.conditions.map((one) => ({
				words: termWords(one),
				...(() => {
					const urls = this.ports.cards.termUrls(one);
					return urls.length === 0 ? {} : { urls };
				})(),
				short: termShort(one),
				full: termFull(one),
				...this.ports.cards.conditionItem(one),
			})),
			by: satisfierLabel(gate.by, (id) => this.ports.store.taskMark(id)),
			...(isPerson(gate.by) ? { byPerson: true } : {}),
			...(expectAt === undefined ? {} : { expectAt }),
			after: marked(plan, plan.preds(ref)),
			before: marked(plan, plan.succs(ref)),
			...(plan.stalledRoots(this.ports.now()).some((root) => root.ref === ref)
				? { stalled: true }
				: {}),
			...(() => {
				const everyMs = plan.checkEvery(gate.id);
				if (everyMs === undefined) return {};
				const nextAt = plan.checkDueAt(gate.id);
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

	planRun(
		moment: BoardMoment = this.#moment(),
	): NonNullable<OrchestratorBoardWire["plan"]["run"]> {
		const runs = this.ports.memberRuns.counts();
		const checks = this.#checkQueue();
		const open = this.ports.store.planOrder;
		const accepted = this.ports.memberRuns.waiting().map((one) => one.taskId);
		return {
			...(checks === undefined ? {} : { checks }),
			// A task that waits on someone holds no slot: not running (`memberOf`).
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

	agentInTasks(agentId: AgentId): AgentInTasks | undefined {
		return this.ports.invariant.agent(agentId);
	}

	needsAction(): readonly NeedsActionWire[] {
		return this.ports.invariant.reading.needsAction.map((state) =>
			this.#needsAction(state),
		);
	}

	#needsAction(state: StateEvent): NeedsActionWire {
		return {
			subject: turnSubjectKey(subjectOf(state)),
			kind: STATE_KINDS[state.type],
			line: needsActionWords(state),
			since: this.ports.invariant.sinceOf(state),
		};
	}

	#memory(): OrchestratorBoardWire["memory"] {
		const lessons = this.ports.store.lessons();
		const failure = this.ports.store.lessonFailure();
		return {
			text: lessonsAsText(lessons),
			digest: memoryDigest(lessons),
			...(failure === undefined
				? {}
				: {
						failure: {
							at: failure.at,
							reason: failure.reason,
							from: this.ports.store.escalationMark(failure.fromId),
						},
					}),
		};
	}

	/**
	 * `devhub --tell status`. Undefined when DevHub has read no such item (or has
	 * no such agent or task).
	 */
	status(
		target:
			| { readonly kind: "task"; readonly taskId: TaskId }
			| { readonly kind: "item"; readonly item: string }
			| { readonly kind: "agent"; readonly agentId: AgentId },
	): SubjectStatus | undefined {
		this.ports.observe();
		const reading = this.ports.invariant.reading;
		if (target.kind === "task") {
			const task = this.ports.store.task(target.taskId);
			if (task === undefined) return undefined;
			return {
				subject: "task",
				task: this.taskWire(task),
				items: cardItemsOf(task).flatMap(
					(one) => reading.items.get(itemId(one)) ?? [],
				),
				agents: task.agents.flatMap((one) => {
					const agent = this.#statusAgent(one.agentId);
					return agent === undefined ? [] : [agent];
				}),
			};
		}
		if (target.kind === "item") {
			const item = findItem(reading, target.item);
			if (item === undefined) return undefined;
			return {
				subject: "item",
				item,
				tasks: item.taskIds.flatMap((id) => {
					const task = this.ports.store.task(id);
					return task === undefined ? [] : [this.taskRef(task)];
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
			...(task === undefined ? {} : { task: this.taskRef(task) }),
			...(needs === undefined ? {} : { needsAction: this.#needsAction(needs) }),
		};
	}

	troubleWire(one: Trouble): TroubleWire {
		return troubleWire(one, this.ports.store, (by) => {
			return by.kind === "agent"
				? this.ports.members.agentNames().get(by.agentId)
				: undefined;
		});
	}

	taskRef(task: Task): StatusTaskRef {
		return {
			id: task.id,
			number: task.number,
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

	/** Its escalations as a command says them. */
	taskWire(task: Task, moment: BoardMoment = this.#moment()): TaskTold {
		return this.#task(task, moment, escalationTold);
	}

	/** Its escalations as `escalationOf` makes them for its reader. */
	#task<E extends EscalationWire>(
		task: Task,
		moment: BoardMoment,
		escalationOf: (one: Escalation) => E,
	): Omit<TaskWire, "escalations"> & { readonly escalations: readonly E[] } {
		const stale = this.ports.reviews.staleOf(task.id);
		const picked = memberAgentOf(task);
		const stands = forMaster(
			task.id,
			moment.escalations(task.id),
			this.ports.store.troubles(),
		);
		const bound = agentsOfTask(
			task,
			moment.loop.agents,
			moment.loop.taken.get(task.id) ?? [],
			this.ports.members.resumeObstacles,
			moment.workspaceAt,
		);
		const agents: TaskAgentWire[] = bound.map((one) => {
			const { record: agent, open: now, workspaceId } = one;
			const sessionId = lastSession(agent);
			// The record follows the session (`observedAgent`); a terminal's
			// session says nothing, so only the model it was started on is known.
			const runs =
				agent.runs ??
				(agent.model === undefined ? undefined : { model: agent.model });
			return {
				...sent(agent, TASK_AGENT_FIELDS),
				agentId: one.id,
				name: one.name,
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
				resumable: one.resumable,
				...(one.obstacle === undefined ? {} : { obstacle: one.obstacle }),
				...(agent.stoppedAt === undefined || now !== undefined
					? {}
					: { stoppedAt: agent.stoppedAt }),
				...(runs === undefined ? {} : { runs }),
				...(sessionId === undefined ? {} : { session: sessionId }),
			};
		});
		const waiting = this.ports.memberWords.wordsWaiting(task);
		const state: TaskState = stateIn(moment.loop, task.id);
		return {
			...sent(task, TASK_FIELDS),
			state,
			...(() => {
				const waitVerdict = this.ports.waitChecks.verdictOf(task);
				return waitVerdict === undefined ? {} : { waitVerdict };
			})(),
			...(() => {
				const now = moment.loop.tasks.get(task.id);
				return now !== undefined && questionQueued(now)
					? { questionQueued: true as const }
					: {};
			})(),
			// What `run_background` counts, said on the screen alone.
			...(state.kind === "processing" && this.ports.memberRuns.queued(task.id)
				? { queued: true as const }
				: {}),
			plan: this.#taskPlanWire(task, moment),
			agents,
			...(picked === undefined
				? {}
				: {
						memberAgentId: bound.find((one) => one.record === picked.agent)!.id,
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
			instructTo: this.ports.memberWords.wordsRecipient(task, [
				...moment.loop.live.values(),
			]),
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
							cleanupHold: {
								...sent(hold, CLEANUP_HOLD_FIELDS),
								leftovers: hold.leftovers.map((one) =>
									sent(one, LEFTOVER_FIELDS),
								),
							},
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
			...(stale === undefined
				? {}
				: {
						mayBeStale: {
							since: stale.since,
							reasons: stale.items.map(staleWords),
						},
					}),
			...(() => {
				const workflow = this.ports.cards.cardsOf(task).workflow;
				if (workflow === undefined) return {};
				const { project, reading } = workflow;
				return {
					workflow: {
						project,
						reading,
						...(reading.kind === "matched"
							? {}
							: {
									candidates: workflowCandidates(workflow, reading).map(
										(one) => one.name,
									),
								}),
						...(reading.kind === "notRead"
							? { unread: this.ports.cardReads.unreadWait(task) }
							: {}),
					},
				};
			})(),
			// Its one trouble report, else its escalations — never both (`forMaster`);
			// its past escalations, never a draft (not the person's yet).
			...(() => {
				const open = openTroublesOn(task.id, this.ports.store.troubles());
				return open.length === 0
					? {}
					: {
							troubles: open.map((one) => this.troubleWire(one)),
						};
			})(),
			...(() => {
				const past = this.ports.store
					.troublesOf(task.id)
					.flatMap(({ id, number, title, handled }) =>
						handled === undefined ? [] : [{ id, number, title, ...handled }],
					);
				return past.length === 0 ? {} : { pastTroubles: past };
			})(),
			escalations: escalationsShown(moment.escalations(task.id), stands).map(
				(one) => {
					const moved = this.ports.cards.pullMoved(task, one);
					return {
						...escalationOf(one),
						...(moved === undefined ? {} : { pullMoved: gitHubItemUrl(moved) }),
					};
				},
			),
			...(() => {
				const pulls = this.ports.cards.pullsOf(task, moment.items());
				return pulls.length === 0
					? {}
					: {
							pulls: pulls.map(({ item, ciMute }) =>
								ciMute === undefined
									? item
									: {
											...item,
											ciMuted: { by: this.ports.store.raisedMark(ciMute.by) },
										},
							),
						};
			})(),
			...(() => {
				const issue = this.ports.cards.issueOf(task, moment.items());
				return issue === undefined ? {} : { issue };
			})(),
			...(() => {
				const hold = cardsHold(this.ports.cards.loopCards(task), () =>
					this.ports.cardReads.unreadWait(task),
				);
				return hold === undefined ? {} : { cardsHold: holdWords(hold) };
			})(),
			...(() => {
				const wait = this.ports.host
					.startsAwaitingTrust()
					.find((one) => one.taskId === task.id);
				return wait === undefined ? {} : { trustWait: wait.workspace.root };
			})(),
		};
	}

	/** Once per board. */
	#items(): ReadonlyMap<GitHubItemId, KnownItem> {
		return readByKey(
			this.ports.cards.items,
			this.ports.agents(),
			this.ports.host.workspacePull,
		);
	}

	#taskPlanWire(task: Task, moment: BoardMoment): TaskPlanWire {
		const { plan } = moment;
		const ref = taskRef(task.id);
		const now = this.ports.now();
		const latest = moment.latest().get(ref);
		const risk = planRisk({
			deadline: this.ports.reviews.behindOf(task.id),
			finishPassed: latest !== undefined && latest.at < now,
			conflicted: moment.conflicted().has(task.id),
		});
		return {
			...sent(task, TASK_PLAN_FIELDS),
			after: plan.preds(ref).map((one) => this.#nodeWire(plan, one)),
			before: marked(plan, plan.succs(ref)),
			...(latest === undefined
				? {}
				: {
						latestFinish: {
							at: latest.at,
							from: markedNode(plan, taskRef(latest.fromId)),
						},
					}),
			...(risk === undefined ? {} : { risk }),
		};
	}

	#nodeWire(plan: Plan, ref: NodeRef): PlanNodeWire {
		if (isTaskRef(ref)) {
			const task = plan.task(ref.id);
			return {
				...markedNode(plan, ref),
				satisfied: plan.satisfied(ref),
				short: `${plan.mark(ref)} の後`,
				words: plan.words(ref),
				...(task === undefined ? {} : { title: task.title }),
			};
		}
		const gate = plan.gate(ref.id);
		return {
			...markedNode(plan, ref),
			satisfied: plan.satisfied(ref),
			short: termsShort(gate?.conditions ?? []),
			words: plan.words(ref),
			...(gate === undefined
				? {}
				: {
						by: satisfierLabel(gate.by, (id) => this.ports.store.taskMark(id)),
					}),
			...(() => {
				const urls = (gate?.conditions ?? []).flatMap((one) =>
					this.ports.cards.termUrls(one),
				);
				return urls.length === 0 ? {} : { urls };
			})(),
		};
	}

	/** Computed once for one board and passed down. */
	#moment(): BoardMoment {
		const plan = this.ports.tasks.plan();
		const agents = this.ports.host.agents();
		let latest: ReturnType<Plan["latestFinish"]> | undefined;
		let conflicted: ReadonlySet<TaskId> | undefined;
		const escalations = escalationsByTask(this.ports.store.escalations());
		let items: ReadonlyMap<GitHubItemId, KnownItem> | undefined;
		// Looked up once per folder for this board.
		const folders = new Map<string, WorkspaceId | undefined>();
		return {
			plan,
			items: () => (items ??= this.#items()),
			workspaceAt: (place) => {
				const key = folderKey(place.machine, place.root);
				if (!folders.has(key))
					folders.set(key, this.ports.host.workspaceAt(place));
				return folders.get(key);
			},
			// The open ones: the store keeps no other.
			escalations: (id) => escalations.get(id) ?? [],
			loop: this.ports.states.moment(agents),
			// Read by the board's tasks, each: computed for the first.
			latest: () => (latest ??= plan.latestFinish()),
			conflicted: () =>
				(conflicted ??= new Set<TaskId>(
					plan.scopeConflicts().flatMap((one) => one.taskIds),
				)),
		};
	}

	wire(): OrchestratorBoardWire {
		return timed("wire", () => this.#wire(this.#moment()));
	}

	#wire(moment: BoardMoment): OrchestratorBoardWire {
		const settings = this.ports.host.settings();
		const orchestratorId = this.ports.leader();
		const startsIn = this.ports.memberRuns.startsIn();
		// Highest priority first.
		const place = new Map(
			this.ports.store.planOrder.map((id, at) => [id, at] as const),
		);
		const rank = (task: Task) => place.get(task.id) ?? Infinity;
		const tasks = this.ports.store
			.tasks()
			.filter(onBoard)
			.sort((a, b) => rank(a) - rank(b) || a.number - b.number);
		const saving = this.ports.mode.auto;
		const purposes = this.ports.host.purposesActive();
		const { off } = this.ports.store;
		return {
			revision: this.#revision,
			...(off === undefined ? {} : { off: off.shown }),
			...(orchestratorId === undefined
				? {}
				: { orchestratorAgentId: orchestratorId }),
			start: {
				root: settings.root,
				...(settings.model === undefined ? {} : { model: settings.model }),
			},
			mode: this.ports.mode.mode,
			memory: this.#memory(),
			...(saving === undefined
				? {}
				: { autoSaving: sent(saving, AUTO_SAVING_FIELDS) }),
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

	/** Absent with `fork_deliveries` off: nothing is capped. */
	#checkQueue(): CheckQueueWire | undefined {
		if (!this.ports.host.settings().fork_deliveries) return undefined;
		const deliveries = this.ports.leaderTurns.forks.deliveries();
		return {
			running: deliveries.running.length,
			limit: this.ports.leaderTurns.forkCap(),
			waiting: deliveries.waiting.length,
		};
	}

	#agentStates(moment: BoardMoment): Record<AgentId, AgentOrchestrationWire> {
		const out: Record<AgentId, AgentOrchestrationWire> = {};
		const roster = [...moment.loop.live.values()];
		for (const agent of roster) {
			const bound = this.ports.members.taskOf(agent.id, roster);
			const task = bound !== undefined && onBoard(bound) ? bound : undefined;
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
					? { canDirectTalk: true as const }
					: {}),
				...(this.ports.directTalk.isDirectTalk(agent.id, roster)
					? { direct: true as const }
					: {}),
			};
			if (Object.keys(state).length > 0) out[agent.id] = state;
		}
		return out;
	}

	/** All of it but its revision, as JSON. */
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

	retained(): Readonly<Record<string, number>> {
		return { adoptFailures: this.#adoptFailures.size };
	}
}

export function escalationWire(one: Escalation): EscalationWire {
	return { ...sent(one, ESCALATION_FIELDS), ...escalationStands(one) };
}

export function escalationTold(one: Escalation): EscalationTold {
	return {
		...sent(one, ESCALATION_TOLD_FIELDS),
		...(one.returns === undefined ? {} : { returns: one.returns }),
		...escalationStands(one),
	};
}

/** Whoever reads it. */
function escalationStands(
	one: Escalation,
): Pick<EscalationWire, "state" | "subject" | "credentialQuestion"> {
	const asked = credentialQuestionOf(one);
	return {
		state: escalationState(one),
		...(one.condition === undefined
			? {}
			: { subject: conditionSaid(one.condition) }),
		...(asked === undefined ? {} : { credentialQuestion: asked.question }),
	};
}

/** `nameOf`: what an Agent is called now. */
const markedNode = (plan: Plan, ref: NodeRef): MarkedNode => ({
	ref,
	mark: plan.mark(ref),
});

const marked = (plan: Plan, refs: readonly NodeRef[]): readonly MarkedNode[] =>
	refs.map((ref) => markedNode(plan, ref));

export function troubleWire(
	one: Trouble,
	marks: Pick<Marks, "taskNumber">,
	nameOf: (by: ReportActor) => string | undefined,
): TroubleWire {
	const together = heldTogether(one)?.flatMap(
		(id) => marks.taskNumber(id) ?? [],
	);
	const about = one.aboutId && marks.taskNumber(one.aboutId);
	return {
		...(together === undefined ? {} : { together }),
		...(about === undefined ? {} : { about }),
		...sent({ ...one, markdown: troubleBody(one) }, TROUBLE_FIELDS),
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
