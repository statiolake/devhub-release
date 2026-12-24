/**
 * The Orchestrator's board as a page reads it (`docs/orchestrator.md`): its
 * tasks, each with its plan, its Agents, its questions and its troubles, what
 * needs action, and how the Orchestrator itself stands. What the pages ask of
 * it is `orchestrator.ts`'s.
 */

import { type UsageOver } from "../model/usageClis.js";
import type { AgentId } from "../model/ids.js";
import type { WaitJudged } from "../model/waitVerdict.js";
import type {
	GitHubBudgets,
	GitHubFirstReading,
	GitHubPollOutcome,
} from "../model/githubBudget.js";
import type { NamedItem } from "../model/github.js";
import type { SuppressedEvent } from "../model/escalationKinds.js";
import type { Agent } from "../model/agent.js";
import type { Addressee, Row } from "../model/row.js";
import type { GoingOn } from "../model/stoppedAgent.js";
import type { GateId, TaskId } from "../model/orchestrationIds.js";
import type { Escalation, EscalationState } from "../model/escalations.js";
import type { Trouble, TroubleRevision } from "../model/troubles.js";
import type { FailureShown } from "../model/failedAct.js";
import type { ForkWait } from "../model/forkWait.js";
import type { NeedsActionKind } from "../model/condition.js";
import type { OrchestratorMode } from "../model/orchestratorModes.js";
import type { LessonFailure } from "../model/leaderMemory.js";
import type { TaskState } from "../model/taskState.js";
import type { CleanupHold, Leftover, Task, TaskWords } from "../model/tasks.js";
import type { TaskAgent } from "../model/taskAgents.js";
import type { WorkflowReading } from "../model/projectWorkflow.js";
import type { UnreadWait } from "../model/wait.js";
import type { Gate, GatePlanState, NodeRef, PlanRisk } from "../model/plan.js";
import type { UnmetRun } from "../model/gateTerms.js";
import { family, state } from "./calls.js";
import type { SentFields, Sent } from "./sent.js";
import type { Reason } from "../model/refusal.js";

/** One subject that needs the leader's action (`StateEvent`), as main says it to whoever asks (`BoardWire`). */
export interface NeedsActionWire {
	/** What it needs it for. */
	readonly kind: NeedsActionKind;
	/** The dispatcher's subject: `agent <id>`, `plan gate checks`. */
	readonly subject: string;
	/** Its words, as its change line says them (without the `[type]`). */
	readonly line: string;
	/** Since when it has needed action (ms since the epoch). */
	readonly since: number;
}

/** An agent's standing for its row: see `OrchestratorBoardWire.agentStates`. */
export interface AgentOrchestrationWire {
	/** The open task it is bound to: what is said of it is the task's own (`agentTask`). */
	readonly taskId?: TaskId;
	/** What of it needs the leader's action. */
	readonly needsAction?: NeedsActionKind;
	/** Why it, a task's work, could not be put under management. */
	readonly notManaged?: string;
	/**
	 * The orchestrator answers for it (bound to an open task, or managed):
	 * its pane shows the direct-talk banner.
	 */
	readonly orchestrated?: true;
	/**
	 * Direct talk: the person talks with it themselves, and the
	 * orchestrator may not cut in (`DirectTalk.setDirectTalk`).
	 */
	readonly direct?: true;
}

/** What of an escalation a page is sent. */
export const ESCALATION_FIELDS = {
	id: true,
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

/** One question to the person, and their answer (`Escalation`), as main made it (`escalationWire`). */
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
 * What of an escalation a command says: a page's, and whether the answer took
 * the recommendation. An Agent carries out what is left of an answer, so it
 * is told; a page draws the answer's words alone.
 */
export const ESCALATION_TOLD_FIELDS = {
	...ESCALATION_FIELDS,
	answer: { ...ESCALATION_FIELDS.answer, accepted: true },
} as const satisfies SentFields<Escalation>;

/** An escalation as a command says it (`escalationTold`). */
export interface EscalationTold extends EscalationWire {
	readonly answer?: Sent<Escalation, typeof ESCALATION_TOLD_FIELDS>["answer"];
}

/** A predecessor of a task in the plan: a task or a gate. */
export interface PlanNodeWire {
	/** `t7`, `g3`. */
	readonly ref: NodeRef;
	readonly kind: "task" | "gate";
	/** A task done, a gate met. */
	readonly satisfied: boolean;
	/** On the card: 「#7 の後」「#123 が閉じたら」. */
	readonly short: string;
	/** As a line says it. */
	readonly words: string;
	readonly title?: string;
	/** A gate's satisfier. */
	readonly by?: string;
	/** A gate's targets that open (`GateWire` conditions' `urls`). */
	readonly urls?: readonly string[];
}

/** What the plan keeps on a task itself. */
export const TASK_PLAN_FIELDS = {
	priority: true,
	estimate: true,
	scope: true,
	deadline: { at: true, setAt: true, weight0: true },
} as const satisfies SentFields<Task>;

/** A task's place in the plan (`model/plan.ts`). */
export interface TaskPlanWire extends Sent<Task, typeof TASK_PLAN_FIELDS> {
	/** Its predecessors; what of them holds it is `pendingBefore`. */
	readonly after: readonly PlanNodeWire[];
	/** Its successors, by ref. */
	readonly before: readonly NodeRef[];
	/** The earliest of its own deadline and those derived from after it. */
	readonly latestFinish?: { readonly at: number; readonly from: TaskId };
	/** The worst of what the plan says of it now. */
	readonly risk?: PlanRisk;
	/** Gates before it that wait only on its own work, and so hold nothing. */
	readonly voidGates?: readonly GateId[];
}

/** What of a gate leaves main as the plan keeps it. */
export const GATE_FIELDS = {
	id: true,
	note: true,
} as const satisfies SentFields<Gate>;

/** A gate of the plan (`Gate`), as `task plan` and the board carry it (`BoardWire.gateWire`). */
export interface GateWire extends Sent<Gate, typeof GATE_FIELDS> {
	readonly ref: NodeRef;
	/** A met gate is deleted from the plan: there is no "met" one to carry. */
	readonly state: Exclude<GatePlanState, "met">;
	readonly conditions: readonly {
		readonly words: string;
		readonly short: string;
		/**
		 * The condition in full, as the popover says it: `short` and `words`
		 * are cut for a node and a line (a long `external:` or `cmd:`).
		 */
		readonly full: string;
		/** Where its target opens: an Issue, a pull request, its checks, a URL in it. */
		readonly urls?: readonly string[];
		/**
		 * Its Issue or pull request, with what DevHub last read of it: the
		 * popover names it by its title. Absent: not such a condition.
		 */
		readonly item?: NamedItem;
		/**
		 * A `cmd:` condition whose last run did not meet the gate: when, and
		 * why (`commandRunWords`: not found, an exit code, past its time,
		 * never ran). Absent: not run yet, or not such a condition.
		 */
		readonly unmet?: UnmetRun;
	}[];
	/** Who satisfies it. */
	readonly by: string;
	/** Its satisfier is the person. */
	readonly byPerson?: true;
	/** When it is expected to be met, once armed. */
	readonly expectAt?: number;
	readonly after: readonly NodeRef[];
	readonly before: readonly NodeRef[];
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

/** What of an agent's record on its task leaves main. */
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

/**
 * An agent bound to a task: its record (`TaskAgent`), named as it is called
 * now while it is open, and where it stands.
 */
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
	/** Open, and being closed now. */
	readonly closing?: true;
	readonly workspaceLabel?: string;
	/** The CLI session it last ran. */
	readonly session?: TaskAgent["sessions"][number];
}

/** A task's pull request: what was last read of it, and what the task holds of it. */
export type TaskPullWire = NamedItem & {
	/**
	 * Its `ci_failing` is muted (`Task.suppressed`) until read false once:
	 * by the person's 「通知を止めてよい」 (`!N`), or a mute stored by a trouble
	 * report's former 「既知: 通知しない」 (`trouble N`), named.
	 */
	readonly ciMuted?: Pick<SuppressedEvent, "by">;
};

/** What of the window that made it saving leaves main (`OrchestratorBoardWire.autoSaving`). */
export const AUTO_SAVING_FIELDS = {
	cli: true,
	window: true,
	threshold: true,
	resetsAt: true,
} as const satisfies SentFields<UsageOver>;

/** What of a task leaves main as the store keeps it. */
export const TASK_FIELDS = {
	id: true,
	title: true,
	rev: true,
	ephemeral: true,
	pinned: true,
	request: { text: true, at: true, sentAt: true },
	createdAt: true,
	updatedAt: true,
	done: { at: true, note: true },
} as const satisfies SentFields<Task>;

/** What of words waiting for a member leaves main. */
export const TASK_WORDS_FIELDS = {
	from: true,
	text: true,
	at: true,
} as const satisfies SentFields<TaskWords>;

/** What of an observation waiting for a task's member leaves main. */
export const TASK_EVENT_FIELDS = {
	text: true,
	at: true,
} as const satisfies SentFields<Row>;

/** What of a close or drop held at work left leaves main. */
export const CLEANUP_HOLD_FIELDS = {
	what: true,
	why: true,
	at: true,
} as const satisfies SentFields<CleanupHold>;

/** What of a thing left in a worktree leaves main. */
export const LEFTOVER_FIELDS = {
	root: true,
	reason: true,
} as const satisfies SentFields<Leftover>;

/**
 * A task as a page is sent it: what the store keeps of it, and what main
 * works out of it with all it knows (`BoardWire`). A command's is `TaskTold`.
 */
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
	 * Its state, by the one function (`taskStateOf`, `model/taskState.ts`),
	 * with why it waits or what acts on it next: the one place it is on the
	 * wire, which every view and the CLI say it from. Total: a task nothing
	 * holds is 放置, a done one 完了. No state says a task waits for a slot
	 * (`queued`).
	 */
	readonly state: TaskState;
	/** Its place in the plan. */
	readonly plan: TaskPlanWire;
	/** Oldest bound first. */
	readonly agents: readonly TaskAgentWire[];
	/**
	 * Its primary member (主担当, `Task.primary`): the one agent `%N` names
	 * (`agent resume %N`, `agent send %N`) and its events go to. Absent:
	 * none, and the leader is told to choose or start one.
	 */
	readonly primaryAgentId?: string;
	/**
	 * Its instruction waits with nobody to send it to: the task's agent is a
	 * terminal (待機, ターミナルのエージェント), which no instruction reaches.
	 */
	readonly instructionHeld?: true;
	/**
	 * Open: who receives the master's instruction about it now
	 * (`MemberWords.wordsRecipient`, the one decision) — its member
	 * when one is bound, else the leader, who owns the task. What the
	 * popover's composer names as its recipient.
	 */
	readonly instructTo?: Addressee;
	/**
	 * Its member's question waits queued: asked while the mode is off,
	 * given to the leader once it is on (待機 (オフ ·
	 * 保留中の質問あり), or beside 回答待ち for the person's own escalation).
	 */
	readonly questionQueued?: true;
	/**
	 * 処理中, and held for a member's run slot (`max_running`): a run of it
	 * accepted and not started, nothing of it at work (`MemberRuns.queued`,
	 * the same facts the limit counts). For the screen alone — 「Queued」
	 * beside its state, wherever it is drawn: its state, its counting and
	 * its notices are 処理中's. Absent: running, or not 処理中.
	 */
	readonly queued?: true;
	/** Words for its member waiting to be sent (`Task.instruction`), oldest first. */
	readonly instruction?: readonly Sent<TaskWords, typeof TASK_WORDS_FIELDS>[];
	/** DevHub's observations about it waiting for its member (its ledger rows to it). */
	readonly events?: readonly Sent<Row, typeof TASK_EVENT_FIELDS>[];
	/**
	 * Its open troubles (`docs/orchestrator.md`, "困りごと"): the one that
	 * stands before the person — a blocking one is its error state, a
	 * separate one stands on its own task —, drawn glowing red; then those
	 * the person said they know of (`TroubleWire.seen`). Absent: none.
	 */
	readonly troubles?: readonly TroubleWire[];
	/** Its reports that ended, oldest first: how, and when (`TROUBLE_ENDED`). Absent: none. */
	readonly pastTroubles?: readonly PastTroubleWire[];
	/**
	 * Its close or drop held at work left in its worktrees (`cleanupHeld`);
	 * absent of one whose cleanup runs.
	 */
	readonly cleanupHold?: Sent<CleanupHold, typeof CLEANUP_HOLD_FIELDS> & {
		readonly leftovers: readonly Sent<Leftover, typeof LEFTOVER_FIELDS>[];
	};
	/**
	 * What DevHub failed to do for it and does again (`Task.failedActs`,
	 * `shownFailure`): marked beside its state with the time of its next try,
	 * or that it goes again once the mode is on (`held`), whatever the state.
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
	 * Its controlling Issue (`docs/orchestrator.md`, "One controlling
	 * Issue"), on a row of its own above its pull requests, with what DevHub
	 * last read of it; absent: a task with no Issue (and no cards). A fact
	 * not read is absent.
	 */
	readonly issue?: NamedItem;
	/**
	 * Its Issue's pull requests, each on a row of its own in the task's view
	 * (a PR is what the person reviews most), with what DevHub last read of
	 * them — the title, the state, CI, the diff's size. A fact not read yet
	 * is absent.
	 */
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

/** A task as a command says it: a page's, its escalations as a command says them. */
export interface TaskTold extends TaskWire {
	readonly escalations: readonly EscalationTold[];
}

/** What of a trouble leaves main, for a page and for a command alike. */
export const TROUBLE_FIELDS = {
	id: true,
	blocking: true,
	origin: true,
	title: true,
	markdown: true,
	record: true,
	reason: { message: true, shown: true },
	about: true,
	tasks: true,
	seen: { at: true },
	at: true,
} as const satisfies SentFields<Trouble>;

/** A trouble that ended, as its task's history says it: which, and how it did (`Trouble.handled`). */
export type PastTroubleWire = Sent<Trouble, { id: true; title: true }> &
	NonNullable<Trouble["handled"]>;

/** An open trouble (`Trouble`), as main made it (`troubleWire`). */
export interface TroubleWire extends Sent<Trouble, typeof TROUBLE_FIELDS> {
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

/**
 * A fork DevHub made of the orchestrator's session for one delivery
 * (`main/orchestrator/forks.ts`), as the Orchestrator screen shows it among
 * the orchestrator's background work.
 */
export interface OrchestratorForkWire {
	/** `fork-N`: what `routeOrchestratorFork` names it by. */
	readonly key: string;
	/** Its agent, while it has one: shown in the leader's conversation. */
	readonly agentId?: AgentId;
	/** 「!12 の対応」. */
	readonly label: string;
	readonly state: "queued" | "starting" | "working" | "done" | "failed";
	readonly tasks: readonly number[];
	readonly queuedAt: number;
	readonly startedAt?: number;
	readonly endedAt?: number;
	/** Working: the tool it runs or the last line it wrote. */
	readonly activity?: string;
	/** Done: its summary, as the orchestrator is told it. */
	readonly summary?: string;
	/** Failed: why. */
	readonly failure?: Reason;
	/** Failed: the orchestrator itself has its delivery now. */
	readonly routed?: boolean;
	/** The person dropped it (取り消し): it went nowhere. */
	readonly dropped?: boolean;
	/** The person's own words: dropped only when they confirm it. */
	readonly person?: boolean;
	/** The purpose it runs on, when one chose its profile (`gate_checker`). */
	readonly model?: string;
	/** Queued: why it does not start now. */
	readonly held?: ForkWait;
}

/**
 * How GitHub stands: DevHub's polling of it, and how each of its APIs answers.
 * A state of its own, not a part of the board: its times and counts move with
 * every request, and the board is the same as before when only they moved.
 */
export interface GitHubStatusWire {
	/**
	 * Polling: `active` while an orchestrator runs, in every mode (off pauses
	 * what DevHub does, not what it reads); `idle` with no orchestrator.
	 */
	readonly state: "active" | "idle";
	/** When the last request was sent (ms since the epoch). */
	readonly lastAt?: number;
	/** How it went: answered, failed (`problem` says why), or still out. */
	readonly lastOutcome?: GitHubPollOutcome;
	/**
	 * When the next request is to be sent, while active; never before
	 * `lastAt` (`pollTimes` says both).
	 */
	readonly nextAt?: number;
	/**
	 * REST's last round of change detection (`GitHubFreshness`): when it
	 * began, how it ended, and what stands wrong with it (`problem`), which a
	 * round still out keeps from the one before.
	 */
	readonly restPoll?: {
		readonly at: number;
		readonly outcome: GitHubPollOutcome;
		readonly problem?: string;
	};
	/**
	 * How each of GitHub's APIs stands, as DevHub's requests of it left it
	 * (every caller's: the Workspace watcher's too). Raw times only: what
	 * is stale is judged when it is shown (`model/githubBudget.ts`).
	 */
	readonly apis?: GitHubBudgets;
	/**
	 * The open Issues and pull requests of the Projects assigned to the
	 * viewer (the population), once read in full.
	 */
	readonly assigned?: number;
	/**
	 * How many more open items assigned to the viewer GitHub's search counted
	 * and did not give (`notGivenWords`).
	 */
	readonly notGiven?: number;
	/**
	 * The registered Projects (`[orchestrator.github] projects`,
	 * `OWNER/NUMBER`), with their title when DevHub has one. Always
	 * sent: empty is "no Project registered", which every reader says.
	 */
	readonly boards: readonly {
		readonly ref: string;
		readonly title?: string;
	}[];
	/**
	 * What went wrong at the last request of the polling (REST's rounds say
	 * their own, `restPoll`), each complaint saying where it is
	 * from (`Project acme/7: …`, `pull request details: …`) in GitHub's
	 * words.
	 */
	readonly problem?: string;
	/** Since when `problem` has been so. */
	readonly problemAt?: number;
	/**
	 * While the population is not known: what is being read, which each
	 * reader says in its words (`firstReadingWords`).
	 */
	readonly reading?: GitHubFirstReading;
}

/** How GitHub stands before main has said it: nothing is polled. */
export const GITHUB_IDLE: GitHubStatusWire = { state: "idle", boards: [] };

/**
 * The Orchestrator screen's board: the tasks by status, the orchestrator,
 * and its mode. Pushed whenever any of it moves.
 */
export interface OrchestratorBoardWire {
	readonly revision: number;
	/** Why there is no board in this run, for the person: it is empty then (`TaskStore.off`). */
	readonly off?: string;
	/**
	 * Managed Workspaces whose work is done that DevHub does not close by
	 * itself (`main/orchestrator/autoClose.ts`), by id: why
	 * (「エージェントが動作中」). Their row says 要整理; the person closes them.
	 */
	readonly tidy?: Readonly<Record<string, string>>;
	/**
	 * Workspaces prepared for a start that has not come up yet
	 * (`MemberRuns.startsIn`), by id: the task it is for. That start holds it
	 * open, and while the task is `queued` its row says so.
	 */
	readonly startsIn?: Readonly<Record<string, TaskId>>;
	/**
	 * Each purpose's active profile now (`[orchestrator.purposes]`, the first
	 * usable, fallbacks included): `gate_checker` → `claude-haiku`, or that none is usable.
	 * The Orchestrator row's tooltip shows one line per purpose.
	 */
	readonly purposes?: readonly {
		readonly purpose: string;
		readonly profile: string;
	}[];
	/**
	 * DevHub's forks of the orchestrator's session (`fork_deliveries`), in
	 * the order their deliveries came: waiting, running, and those that
	 * failed and wait on the person (routed or dropped, they go; done ones
	 * go as they end, as a background task does).
	 */
	readonly forks: readonly OrchestratorForkWire[];
	/** The orchestrator agent, while one is assigned. */
	readonly orchestratorAgentId?: string;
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
		readonly failure?: LessonFailure;
	};
	/**
	 * Full, saving or off (`main/orchestrator/mode.ts`); off at every launch.
	 * While it is off only the person's words go.
	 */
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
	readonly agentStates: Readonly<Record<string, AgentOrchestrationWire>>;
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
		 * `run_background`"): the internals, for the header alone — no task's
		 * state says it waits for a slot.
		 */
		readonly run?: {
			/** The tasks counted against the members' limit (an agent at work, a run started). */
			readonly running: readonly TaskId[];
			/** The members' limit in this mode (`max_running`; saving and off: 2). */
			readonly limit: number;
			/** The tasks with a member's run accepted and not started yet. */
			readonly accepted?: readonly TaskId[];
			/**
			 * The check queue: the handlers running of their cap, and the
			 * deliveries waiting. Absent with `fork_deliveries` off.
			 */
			readonly checks?: {
				readonly running: number;
				readonly limit: number;
				readonly waiting: number;
			};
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
	mode: "off",
	memory: { text: "", digest: "" },
	needsAction: [],
	agentStates: {},
	forks: [],
	tasks: [],
	plan: { gates: [] },
};

/** The board and GitHub, kept current. The Sidebar's row and the Agents page. */
export const ORCHESTRATOR_BOARD_CALLS = family("orchestratorBoard", {
	onOrchestratorBoard: state<OrchestratorBoardWire>({
		phone: "hears",
		aside: "revision",
	}),
	/** The phone's board draws the GitHub card as the window's does. */
	onGitHubStatus: state<GitHubStatusWire>({ phone: "hears" }),
});
