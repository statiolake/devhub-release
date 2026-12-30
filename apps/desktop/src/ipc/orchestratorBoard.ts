/**
 * The Orchestrator's board as a page reads it (`docs/orchestrator.md`): its
 * tasks, each with its plan, its Agents, its questions and its troubles, what
 * needs action, and how the Orchestrator itself stands. What the pages ask of
 * it is `orchestrator.ts`'s.
 */

import type { TaskNumber } from "../model/orchestrationNumbers.js";
import type { AgentId, TaskId, WorkspaceId } from "../model/ids.js";
import type { GitHubStanding } from "../model/githubHealth.js";
import { type UsageOver } from "../model/usageClis.js";
import type { WaitJudged } from "../model/waitVerdict.js";
import type { NamedItem } from "../model/github.js";
import type { Agent } from "../model/agent.js";
import type { Addressee, Row } from "../model/row.js";
import type { GoingOn } from "../model/stoppedAgent.js";
import type { Escalation, EscalationState } from "../model/escalations.js";
import type { Trouble, TroubleRevision } from "../model/troubles.js";
import type { FailureShown } from "../model/failedAct.js";
import type { Fork } from "../model/forkWait.js";
import type { NeedsActionKind } from "../model/condition.js";
import {
	type OrchestratorMode,
	LAUNCH_MODE,
} from "../model/orchestratorModes.js";
import type { LessonFailure } from "../model/leaderMemory.js";
import type { TaskState } from "../model/taskState.js";
import type { CleanupHold, Leftover, Task, TaskWords } from "../model/tasks.js";
import type { TaskAgent } from "../model/taskAgents.js";
import type { WorkflowReading } from "../model/projectWorkflow.js";
import type { UnreadWait } from "../model/wait.js";
import type {
	Gate,
	GatePlanState,
	PlanRisk,
	LatestFinish,
	NodeRef,
} from "../model/plan.js";
import { family, state } from "./calls.js";
import type { SentFields, Sent } from "../model/sent.js";
import type { PurposeProfile } from "../model/orchestratorPurposes.js";

/** A `StateEvent`, as main says it to whoever asks (`BoardWire`). */
export interface NeedsActionWire {
	readonly kind: NeedsActionKind;
	/** The dispatcher's subject: `agent <id>`, `plan gate checks`. */
	readonly subject: string;
	/** Its words, as its change line says them (without the `[type]`). */
	readonly line: string;
	/** ms since the epoch. */
	readonly since: number;
}

export interface AgentOrchestrationWire {
	/** What is said of it is the task's own (`agentTask`). */
	readonly taskId?: TaskId;
	readonly needsAction?: NeedsActionKind;
	/** Why it, a task's work, could not be put under management. */
	readonly notManaged?: string;
	/** Its pane has the switch (`DirectTalk.canDirectTalk`). */
	readonly canDirectTalk?: true;
	/** As `AgentWire.direct`. */
	readonly direct?: true;
}

export const ESCALATION_FIELDS = {
	id: true,
	number: true,
	taskId: true,
	title: true,
	screener: { at: true, verdict: true, reason: { message: true, shown: true } },
	agentId: true,
	recommendation: { text: true, option: true, reversible: true, undo: true },
	question: { markdown: true, at: true, options: true },
	noVisualAppropriate: true,
	answer: {
		markdown: true,
		at: true,
		option: true,
		by: { agentId: true, reason: true, undo: true },
	},
	withdrawn: { at: true, note: true },
	links: true,
	linkLabels: true,
	cause: { kinds: true, words: true, fork: true, followUp: true },
	origin: true,
	kind: true,
	step: true,
	checks: true,
	suppress: { event: true, subject: true },
	createdAt: true,
} as const satisfies SentFields<Escalation>;

/** As main made it (`escalationWire`). */
export interface EscalationWire
	extends Sent<Escalation, typeof ESCALATION_FIELDS> {
	/** `escalationState`: neither a `draft` nor one in `screening` is on the board. */
	readonly state: EscalationState;
	/** What DevHub raised it on, when DevHub did (`conditionSaid` of `Escalation.condition`). */
	readonly subject?: string;
	/**
	 * A `credential_question`'s: the question of DevHub's it was raised on
	 * (`CredentialQuestionWire.id`, of `agentId`), answered where it is drawn.
	 */
	readonly credentialQuestion?: string;
	/**
	 * On its task, an `approval` waiting for the person: the task's pull
	 * request (its URL), updated by somebody else since the question was
	 * shown. It is said with the question and holds nothing back.
	 */
	readonly pullMoved?: string;
}

/**
 * And whether the answer took the recommendation: an Agent carries out what is
 * left of an answer, so it is told; a page draws the answer's words alone.
 */
export const ESCALATION_TOLD_FIELDS = {
	...ESCALATION_FIELDS,
	answer: { ...ESCALATION_FIELDS.answer, accepted: true },
} as const satisfies SentFields<Escalation>;

export interface EscalationTold extends EscalationWire {
	readonly answer?: Sent<Escalation, typeof ESCALATION_TOLD_FIELDS>["answer"];
	readonly returns?: Escalation["returns"];
}

/** A node of the plan and what it is called: 「%12」, 「gate=3」. */
export interface MarkedNode {
	readonly ref: NodeRef;
	readonly mark: string;
}

export interface PlanNodeWire extends MarkedNode {
	/** A task done, a gate met. */
	readonly satisfied: boolean;
	/** On the card: 「%7 の後」「#123 が閉じたら」. */
	readonly short: string;
	readonly words: string;
	readonly title?: string;
	/** A gate's satisfier. */
	readonly by?: string;
	/** A gate's targets that open (`GateWire` conditions' `urls`). */
	readonly urls?: readonly string[];
}

export const TASK_PLAN_FIELDS = {
	priority: true,
	estimate: true,
	scope: true,
	deadline: { at: true, setAt: true, weight0: true },
} as const satisfies SentFields<Task>;

export interface TaskPlanWire extends Sent<Task, typeof TASK_PLAN_FIELDS> {
	/** What of them holds it is `pendingBefore`. */
	readonly after: readonly PlanNodeWire[];
	readonly before: readonly MarkedNode[];
	/** The earliest of its own deadline and those derived from after it. */
	readonly latestFinish?: Pick<LatestFinish, "at"> & {
		/** The task whose deadline it comes from. */
		readonly from: MarkedNode;
	};
	/** The worst of what the plan says of it now. */
	readonly risk?: PlanRisk;
}

export const GATE_FIELDS = {
	id: true,
	number: true,
	note: true,
} as const satisfies SentFields<Gate>;

export interface GateWire extends Sent<Gate, typeof GATE_FIELDS> {
	readonly ref: NodeRef;
	readonly state: GatePlanState;
	readonly conditions: readonly {
		readonly words: string;
		readonly short: string;
		/**
		 * The condition in full, as the popover says it: `short` and `words`
		 * are cut for a node and a line (a long `external:`).
		 */
		readonly full: string;
		/** Where its target opens: an Issue, a pull request, its checks, a URL in it. */
		readonly urls?: readonly string[];
		/**
		 * Its Issue or pull request, with what DevHub last read of it: the
		 * popover names it by its title. Absent: not such a condition.
		 */
		readonly item?: NamedItem;
	}[];
	readonly by: string;
	readonly byPerson?: true;
	/** Once armed. */
	readonly expectAt?: number;
	readonly after: readonly MarkedNode[];
	readonly before: readonly MarkedNode[];
	/** Past its expected time, with work waiting on it. */
	readonly stalled?: true;
	/**
	 * A gate DevHub cannot check (an `external:` condition): how often the
	 * review asks about it, its last "still not" (`Gate.checked`) and when
	 * its next check is due (while it is armed).
	 */
	readonly check?: {
		readonly everyMs: number;
		readonly last?: Gate["checked"];
		readonly nextAt?: number;
	};
}

export const TASK_AGENT_FIELDS = {
	agentId: true,
	name: true,
	profileId: true,
	kind: true,
	model: true,
	runs: { model: true, effort: true },
	machine: true,
	folder: true,
	branch: true,
	directTalk: true,
} as const satisfies SentFields<TaskAgent>;

/** Named as it is called now while it is open. */
export interface TaskAgentWire
	extends Sent<TaskAgent, typeof TASK_AGENT_FIELDS>,
		// `status`: its Sidebar status, while it is open. `workspaceId`: where
		// it is, or where the folder it ran in is open.
		Partial<Sent<Agent, { status: true; workspaceId: true }>>,
		// While it is not open.
		Sent<TaskAgent, { stoppedAt: true }>,
		// Closed, whether it can be gone on with (`resumes`), and what is known
		// to be in the way, read by main once per board refresh.
		GoingOn {
	/** Open in the window now (`openAgentOf`), one being closed too. */
	readonly live: boolean;
	readonly closing?: true;
	readonly workspaceLabel?: string;
	/** The CLI session it last ran. */
	readonly session?: TaskAgent["sessions"][number];
}

export type TaskPullWire = NamedItem & {
	/**
	 * Its `ci_failing` is muted (`Task.suppressed`) until read false once:
	 * by the person's 「通知を止めてよい」 (`!N`), or a mute stored by a trouble
	 * report's former 「既知: 通知しない」 (`trouble N`), named.
	 */
	readonly ciMuted?: { readonly by: string };
};

export const AUTO_SAVING_FIELDS = {
	cli: true,
	window: true,
	durationMinutes: true,
	of: true,
	threshold: true,
	resetsAt: true,
} as const satisfies SentFields<UsageOver>;

export const TASK_FIELDS = {
	id: true,
	number: true,
	title: true,
	rev: true,
	ephemeral: true,
	pinned: true,
	request: { text: true, at: true, sentAt: true },
	createdAt: true,
	updatedAt: true,
} as const satisfies SentFields<Task>;

export const TASK_WORDS_FIELDS = {
	from: true,
	text: true,
	at: true,
} as const satisfies SentFields<TaskWords>;

export const TASK_EVENT_FIELDS = {
	text: true,
	at: true,
} as const satisfies SentFields<Row>;

export const CLEANUP_HOLD_FIELDS = {
	what: true,
	why: true,
	at: true,
} as const satisfies SentFields<CleanupHold>;

export const LEFTOVER_FIELDS = {
	root: true,
	reason: true,
} as const satisfies SentFields<Leftover>;

export interface TaskWire extends Sent<Task, typeof TASK_FIELDS> {
	/** The last verdict on how its member waits (`WaitChecks.verdictOf`). */
	readonly waitVerdict?: WaitJudged;
	/** Where it stands in its Project's workflow; absent: it follows none. */
	readonly workflow?: {
		readonly project: string;
		readonly reading: WorkflowReading;
		/** While no state is settled: those it can be settled in, by name (`workflowCandidates`). */
		readonly candidates?: readonly string[];
		/** While it is not read: what the reading of its cards waits on, as its state says it. */
		readonly unread?: UnreadWait;
	};
	/**
	 * `taskStateOf`, with why it waits or what acts on it next: the one place it
	 * is on the wire.
	 */
	readonly state: TaskState;
	readonly plan: TaskPlanWire;
	/** Oldest bound first. */
	readonly agents: readonly TaskAgentWire[];
	/** `Task.member`. */
	readonly memberAgentId?: AgentId;
	/**
	 * Its instruction waits with nobody to send it to: the task's agent is a
	 * terminal (待機, ターミナルのエージェント), which no instruction reaches.
	 */
	readonly instructionHeld?: true;
	/** Open: `MemberWords.wordsRecipient`. */
	readonly instructTo?: Addressee;
	/**
	 * Its member's question, asked while the mode is off, waits for it to be on.
	 */
	readonly questionQueued?: true;
	/**
	 * 処理中, and held for a member's run slot (`MemberRuns.queued`;
	 * docs/orchestrator.md, "What the board shows"). Absent: running, or not 処理中.
	 */
	readonly queued?: true;
	/** `Task.instruction`, oldest first. */
	readonly instruction?: readonly Sent<TaskWords, typeof TASK_WORDS_FIELDS>[];
	/** DevHub's observations about it waiting for its member (its ledger rows to it). */
	readonly events?: readonly Sent<Row, typeof TASK_EVENT_FIELDS>[];
	/** Its open troubles, as `openTroublesOn` orders them. Absent: none. */
	readonly troubles?: readonly TroubleWire[];
	/** Its reports that ended, oldest first: how, and when (`troubleEndWords`). Absent: none. */
	readonly pastTroubles?: readonly PastTroubleWire[];
	/**
	 * Its close or drop held at work left in its worktrees (`cleanupHeld`);
	 * absent of one whose cleanup runs.
	 */
	readonly cleanupHold?: Sent<CleanupHold, typeof CLEANUP_HOLD_FIELDS> & {
		readonly leftovers: readonly Sent<Leftover, typeof LEFTOVER_FIELDS>[];
	};
	/**
	 * What DevHub failed to do for it and does again (`shownFailure`), drawn
	 * whatever the state.
	 */
	readonly retry?: FailureShown;
	/**
	 * May no longer match reality (`staleness.ts`): a linked pull request
	 * merged or closed, a linked Issue closed. Open tasks only.
	 */
	readonly mayBeStale?: {
		readonly since: number;
		readonly reasons: readonly string[];
	};
	/** Its escalations, oldest first: the open ones, then its past Q&A. */
	readonly escalations: readonly EscalationWire[];
	/**
	 * Its controlling Issue, as last read: a fact not read is absent, and so is
	 * the whole of a task with no Issue (and no cards).
	 */
	readonly issue?: NamedItem;
	/** Its Issue's pull requests, as last read: a fact not read yet is absent. */
	readonly pulls?: readonly TaskPullWire[];
	/**
	 * Why its cards hold it, in words: `ブロック中`, or the name of the
	 * paused workflow state it is in; absent: they do not.
	 */
	readonly cardsHold?: string;
	/**
	 * The folder a start of its member waits on the person's trust answer
	 * for (the trust sheet is up): the start goes on once they answer.
	 * Absent: no start of it waits on trust.
	 */
	readonly trustWait?: string;
}

export interface TaskTold extends TaskWire {
	readonly escalations: readonly EscalationTold[];
}

export const TROUBLE_FIELDS = {
	id: true,
	taskIds: true,
	blocking: true,
	origin: true,
	title: true,
	markdown: true,
	record: true,
	reason: { message: true, shown: true },
	number: true,
	seen: { at: true },
	at: true,
} as const satisfies SentFields<Trouble>;

export type PastTroubleWire = Sent<
	Trouble,
	{ id: true; number: true; title: true }
> &
	NonNullable<Trouble["handled"]>;

export interface TroubleWire extends Sent<Trouble, typeof TROUBLE_FIELDS> {
	/** The tasks one cause holds, where they are more than one (`heldTogether`). */
	readonly together?: readonly TaskNumber[];
	/** A separate one: the task it was found at. */
	readonly about?: TaskNumber;
	/** DevHub's, of a notice neither the member nor the leader settled (`ranOut`). */
	readonly ranOut?: true;
	/**
	 * Its words were revised (`trouble edit`): by whom and when, the latest
	 * last; the words it had are kept on the report (`Trouble.revisions`).
	 */
	readonly revised?: readonly (Sent<TroubleRevision, { at: true; by: true }> & {
		/** What the Agent `by` is called; absent: no Agent, or one that has gone. */
		readonly name?: string;
	})[];
}

/** The check queue: the handlers running of their cap, and the deliveries waiting. */
export interface CheckQueueWire {
	readonly running: number;
	readonly limit: number;
	readonly waiting: number;
}

export interface OrchestratorBoardWire {
	readonly revision: number;
	/** Why there is no board in this run, for the person: it is empty then (`TaskStore.off`). */
	readonly off?: string;
	/**
	 * Managed Workspaces whose work is done that DevHub does not close by
	 * itself (`main/orchestrator/autoClose.ts`), by id: why
	 * (「エージェントが動作中」). Their row says 要整理; the person closes them.
	 */
	readonly tidy?: Readonly<Record<WorkspaceId, string>>;
	/**
	 * Workspaces prepared for a start that has not come up yet
	 * (`MemberRuns.startsIn`), by id: the task it is for.
	 */
	readonly startsIn?: Readonly<Record<WorkspaceId, TaskId>>;
	/**
	 * Each purpose's active profile now (`[orchestrator.purposes]`, the first
	 * usable, fallbacks included): `gate_checker` → `claude-haiku`, or that none
	 * is usable.
	 */
	readonly purposes?: readonly PurposeProfile[];
	/** `fork_deliveries`: as `ForkPool.list` gives them. */
	readonly forks: readonly Fork[];
	readonly orchestratorAgentId?: AgentId;
	/**
	 * What the window starts one from: `[orchestrator]` as DevHub runs on it.
	 */
	readonly start: {
		readonly root?: string;
		/** `[orchestrator] model`: the orchestrator runs Claude Code on it. */
		readonly model?: string;
	};
	/**
	 * The leader's memory (`model/leaderMemory.ts`), as the person reads and
	 * edits it: one lesson a line, the list's digest an edit is made on, and
	 * the last lesson reading that failed (`TasksFile.lessonFailure`;
	 * absent: none since the last that read).
	 */
	readonly memory: {
		readonly text: string;
		readonly digest: string;
		readonly failure?: Pick<LessonFailure, "at" | "reason"> & {
			/** The mark of the escalation whose answer was being read. */
			readonly from: string;
		};
	};
	/** While it is off only the person's words go. */
	readonly mode: OrchestratorMode;
	/**
	 * Saving entered by the usage readout: the window at or over
	 * `saving_threshold`, and when it resets. How much of it is used moves
	 * with every reading, and is the usage limits' to say
	 * (`UsageLimitsWire`). Absent when the person chose the mode, or it is
	 * not saving.
	 */
	readonly autoSaving?: Sent<UsageOver, typeof AUTO_SAVING_FIELDS>;
	/**
	 * The nightly switch (`[orchestrator.auto_off]`): `at`, the hour it
	 * turned the mode off (while it stays off, until the person chooses);
	 * `nextAt`, the next hour it will, while the mode is on.
	 */
	readonly autoOff?: { readonly at?: number; readonly nextAt?: number };
	/**
	 * The subjects that break the invariant now (`main/orchestrator/
	 * invariant.ts`): open tasks nobody is moving, items of mine and managed
	 * agents with no task. Each as its change line names it.
	 */
	readonly needsAction: readonly NeedsActionWire[];
	/**
	 * Each agent's task, and whether it needs action, for its row. Absent
	 * for an agent with neither.
	 */
	readonly agentStates: Readonly<Record<AgentId, AgentOrchestrationWire>>;
	/**
	 * Its tasks: the open ones, in the plan order (highest priority first).
	 * A view that files them does so by their state (`byState`).
	 */
	readonly tasks: readonly TaskWire[];
	/** The plan's gates (met ones only while something they hold is open). */
	readonly plan: {
		readonly gates: readonly GateWire[];
		/**
		 * `run_background`'s counts (`docs/orchestrator.md`, "Concurrency:
		 * `run_background`"), for the header alone.
		 */
		readonly run?: {
			/** The tasks counted against the members' limit (an agent at work, a run started). */
			readonly running: readonly TaskId[];
			/** The members' limit in this mode (`runningCap`). */
			readonly limit: number;
			/** The tasks with a member's run accepted and not started yet. */
			readonly accepted?: readonly TaskId[];
			/**
			 * Absent with `fork_deliveries` off.
			 */
			readonly checks?: CheckQueueWire;
			/**
			 * Every open task in the plan order (highest priority first): the 質問 tab's
			 * order and the グラフ's roots, top to bottom.
			 */
			readonly order: readonly TaskId[];
		};
	};
}

export const EMPTY_BOARD: OrchestratorBoardWire = {
	revision: 0,
	start: {},
	mode: LAUNCH_MODE,
	memory: { text: "", digest: "" },
	needsAction: [],
	agentStates: {},
	forks: [],
	tasks: [],
	plan: { gates: [] },
};

export const ORCHESTRATOR_BOARD_CALLS = family("orchestratorBoard", {
	onOrchestratorBoard: state<OrchestratorBoardWire>({
		phone: "hears",
		aside: "revision",
	}),
	onGitHubStatus: state<GitHubStanding>({ phone: "hears" }),
});
