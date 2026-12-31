import type { OrchestratorLoop } from "./orchestratorLoop.js";
import type { CardHeads } from "./cardHeads.js";
import type { Agent } from "../../model/agent.js";
import type { TaskId } from "../../model/ids.js";
import type { TaskPlan } from "./taskPlan.js";
import type { TaskEndings } from "./taskEndings.js";
import type { Answers } from "./answers.js";
import type { ScreeningRounds } from "./screening.js";
import type { StalledTasks } from "./stalledTasks.js";
import type { Task } from "../../model/tasks.js";
import { agentsByTask } from "../../model/taskPresence.js";
import { taskStateOf, type TaskState } from "../../model/taskState.js";
import type { Moment, TaskMoment } from "../../model/taskMoment.js";
import type { MemberRuns } from "./runBackground.js";
import type { OrchestratorModeControl } from "./mode.js";
import { rowsOf } from "../../model/row.js";
import { NetworkWatch } from "./networkWatch.js";
import {
	troubleOpen,
	troubleOn,
	troubleRaisedOn,
} from "../../model/troubles.js";
import type { TaskStore } from "./taskStore.js";
import { factsRead } from "./invariant.js";
import { eventTasks } from "./forkDelivery.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { TaskCards } from "./taskCards.js";
import type { CardReads } from "./cardReads.js";
import type { CardRereads } from "./cardRereads.js";
import type { LeaderTurns } from "./leaderTurns.js";
import type { Members } from "./members.js";
import type { MemberStops } from "./memberStops.js";
import type { MemberWords } from "./memberWords.js";
import type { WaitChecks } from "./waitChecks.js";
import type { TaskTelling } from "./taskTelling.js";

/** By task, read once for every task of a moment. */
interface AtWork {
	/** `noProfile`: those whose turn no profile can run. */
	readonly leader: ReadonlySet<TaskId>;
	readonly noProfile: ReadonlySet<TaskId>;
	readonly screened: ReadonlySet<TaskId>;
}

/**
 * All of them read at that time: nothing in it changes with what is done on
 * them since.
 */
export interface OpenTasks extends Moment {
	readonly tasks: ReadonlyMap<TaskId, TaskMoment>;
}

export function stateIn(moment: OpenTasks, id: TaskId): TaskState {
	const task = moment.tasks.get(id);
	if (task === undefined)
		throw new Error(
			`DevHub bug: the state of task ${id}, which is not open, was asked for.`,
		);
	return taskStateOf(task);
}

export interface TaskStatesPorts
	extends Pick<OrchestratorLoop, "leader" | "now"> {
	readonly host: Pick<
		OrchestratorServicePorts,
		"agents" | "screener" | "sessionsRead" | "workspacePull"
	>;
	readonly store: Pick<
		TaskStore,
		"taskMark" | "escalation" | "escalationsOf" | "rows" | "tasks" | "troubles"
	>;
	readonly network: NetworkWatch;
	readonly leaderTurns: LeaderTurns;
	readonly members: Pick<Members, "resumeObstacles">;
	readonly stops: Pick<MemberStops, "networkStops">;
	readonly heads: Pick<CardHeads, "headNotRead" | "reading">;
	readonly memberWords: Pick<MemberWords, "wordsWaiting">;
	readonly runs: MemberRuns;
	readonly waitChecks: Pick<WaitChecks, "still">;
	readonly telling: Pick<TaskTelling, "leaderReach">;
	readonly mode: OrchestratorModeControl;
	readonly cards: TaskCards;
	readonly cardReads: CardReads;
	readonly rereads: CardRereads;
	readonly tasks: TaskPlan;
	readonly endings: () => TaskEndings;
	readonly answers: () => Answers;
	readonly screening: () => ScreeningRounds;
	readonly stalls: StalledTasks;
}

/** Read off one moment, never kept. */
export class TaskStates {
	constructor(private readonly ports: TaskStatesPorts) {}

	/**
	 * The tasks a leader turn is about now: a delivery about it carried now (a
	 * fork's, or the router's own), waiting for the cap or its subject, or failed
	 * and held for the person; a task a turn made and is still at.
	 */
	#leaderTasks(): ReadonlySet<TaskId> {
		const { running, waiting, held } =
			this.ports.leaderTurns.forks.deliveries();
		return new Set([
			...[...running, ...waiting, ...held].flatMap(eventTasks),
			...this.ports.leaderTurns.madeHandling(),
		]);
	}

	momentOf(
		task: Task,
		agents: readonly Agent[] = this.ports.host.agents(),
	): TaskMoment {
		return this.#read(task, this.#now(agents), this.#atWork());
	}

	#now(agents: readonly Agent[]): Moment {
		const {
			host,
			cards,
			cardReads,
			network,
			telling,
			waitChecks,
			members,
			stops,
		} = this.ports;
		return {
			at: this.ports.now(),
			agents,
			live: new Map(agents.map((one) => [one.id, one])),
			taken: agentsByTask(this.ports.store.tasks(), agents),
			sessionsRead: host.sessionsRead(),
			plan: this.ports.tasks.plan(),
			leaderId: this.ports.leader(),
			leaderStarting: telling.leaderReach() === "starting",
			off: this.ports.mode.mode === "off",
			away: network.away,
			cardsReady: cards.ready(),
			readsHeld: cardReads.held,
			still: waitChecks.still,
			obstacles: members.resumeObstacles,
			networkStops: new Set(stops.networkStops),
		};
	}

	#atWork(): AtWork {
		return {
			leader: this.#leaderTasks(),
			noProfile: new Set(
				this.ports.leaderTurns.forks.heldEvents().flatMap(eventTasks),
			),
			screened: new Set(
				[...this.ports.screening().running()].flatMap(
					(id) => this.ports.store.escalation(id)?.taskId ?? [],
				),
			),
		};
	}

	/** The one place what the rules about a task decide on is read. */
	#read(
		task: Task,
		now: Moment,
		{ leader, noProfile, screened }: AtWork,
	): TaskMoment {
		const { store, cards, heads } = this.ports;
		const taken = now.taken.get(task.id) ?? [];
		const rows = rowsOf(store.rows(), task.id);
		const forks = this.ports.leaderTurns.forks;
		return {
			task,
			now,
			taken,
			rows,
			carried: new Set(rows.filter((one) => forks.carries(one))),
			words: this.ports.memberWords.wordsWaiting(task),
			answers: this.ports.answers().answersDue(task),
			escalations: store.escalationsOf(task.id),
			troubles: store
				.troubles()
				.filter(
					(one) =>
						troubleOpen(one) &&
						(troubleOn(one, task.id) || troubleRaisedOn(one, task.id)),
				),
			cleaning: this.ports.endings().cleaning(task.id),
			runs: this.ports.runs.fields(task.id),
			running: this.ports.runs.working(task.id),
			head: {
				read: !heads.headNotRead(task),
				reading: heads.reading(task.id),
			},
			cards: cards.loopCards(task),
			workflow: cards.cardsOf(task).workflow?.reading,
			unreadFailure: this.ports.cardReads.unreadFailure(task),
			leaderTurn: noProfile.has(task.id)
				? "no_profile"
				: leader.has(task.id)
					? "going"
					: undefined,
			screener: screened.has(task.id),
			reread: this.ports.rereads.of({ kind: "task", id: task.id }),
			factsRead: factsRead(
				cards.cardsOf(task).tree.cards,
				cards.reading().byKey ?? new Map(),
				taken.map((one) => this.ports.host.workspacePull(one.workspaceId)),
			),
			stood: this.ports.stalls.stood(task.id),
		};
	}

	moment(agents: readonly Agent[] = this.ports.host.agents()): OpenTasks {
		const now = this.#now(agents);
		const atWork = this.#atWork();
		return {
			...now,
			tasks: new Map(
				this.ports.store
					.tasks()
					.map((task) => [task.id, this.#read(task, now, atWork)]),
			),
		};
	}

	/** What the graph, `task plan` / `--json` and the header say. */
	all(): ReadonlyMap<TaskId, TaskState> {
		const moment = this.moment();
		return new Map(
			this.ports.store
				.tasks()
				.map((task) => [task.id, stateIn(moment, task.id)]),
		);
	}
}
