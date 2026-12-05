/**
 * The Orchestrator row's main-process half: the tasks, their escalations,
 * the board, and the events the orchestrator agent is told.
 *
 * It owns no window and no agent. The controller hands it what it reads —
 * the agents as the Sidebar has them, the settings — and what it may do —
 * queue a message for an agent — and pushes the board to the pages whenever
 * it moves (`OrchestratorBoardWire`). The person's answer arrives from the
 * Agents page's bridge (`answer`), and that is the only door it has; the
 * `--tell` commands reach the tasks and `raise` / `withdraw`, never
 * `answer`.
 *
 * Everything the orchestrator is told is about a **task** (`model/tasks.ts`):
 * the invariant (`invariant.ts`) is read here on every projection, and
 * every delivery carries the subjects that need action then (`standing`).
 * **The plan** (`model/plan.ts`) is read here too: a task's 待機 is derived
 * from it, a gate is met when DevHub sees its condition hold (an item's
 * state, a command's exit, a time) and a task it frees is said
 * (`task.runnable`); its nudges — unplaced, behind, a scope conflict, the
 * deepest stalled gate — are changes (`plan.*`, `gate_overdue`), and one timer is
 * armed for the next moment any of it can change by time alone (a
 * deadline's crossing, a stall, a time gate). A deadline that passes is an
 * escalation to the person. When the person writes from an agent's
 * own composer (`personSent`) to an agent the orchestrator is responsible
 * for — a managed one, or one bound to an open task — the orchestrator is
 * told (`task.human_direct`, a burst gathered into one): it is the person's
 * decision, and the orchestrator tidies its bookkeeping around it; a
 * question it settles is closed with their words (`resolve`). Nothing ever
 * proceeds by a deadline: an open question waits for the person.
 *
 * A maintenance turn (`isMaintenanceTurn`: a `/compact`) is not work: every
 * reading here goes by the status the agent had before it (`workStatus`).
 */

import { createHash } from "node:crypto";
import {
	agentWorks,
	memberStateOf,
	SILENT_TURN_MS,
	waitsOnPerson,
	type MemberState,
} from "../../model/memberState.js";
import { terminalRefusal, turnReadable } from "../../model/turns.js";
import {
	directEnterMessage,
	directLeaveMessage,
	eventsMessage,
	nagMessage,
	spoken,
	LEADER,
	MASTER,
	SYSTEM_NOTICE,
	workflowCorrectionMessage,
	decidedWords,
	returnedWords,
} from "./workerMessages.js";
import { describeFailure } from "../../model/describeFailure.js";
import {
	RETRY_OPTION,
	ruleEscalationMarkdown,
	transcriptSection,
} from "../../model/devhubEscalation.js";
import {
	screeningContext,
	ROUTER_KEY,
	type SessionContext,
} from "./sessionContext.js";
import {
	decisionPrompt,
	type DecisionLog,
	type DecisionSource,
	type NewDecision,
} from "./decisions.js";
import { withGrant } from "../../model/orchestratorPermissions.js";
import {
	deliveryPurpose,
	sameProject,
} from "../../model/orchestratorSettings.js";
import {
	primaryEntryPoint,
	readWorkflow,
	workflowEntries,
	type Approved,
	type ProjectWorkflows,
	type WorkflowFacts,
	type WorkflowPlacement,
	type WorkflowPlacementChange,
	type WorkflowReading,
} from "../../model/projectWorkflow.js";
import { agentAtWork } from "../../model/domain.js";
import { timed } from "./perfProbe.js";
import type {
	AgentOrchestrationWire,
	EscalationWire,
	OrchestratorBoardWire,
	GateItemWire,
	GateWire,
	OrchestratorNextDeliveryWire,
	PictureUpload,
	PlanNodeWire,
	TaskAgentWire,
	TaskPlanWire,
	TaskIssueWire,
	TaskPullWire,
	TaskWire,
	UsageLimitsWire,
} from "../../ipc/contract.js";
import {
	EscalationError,
	escalationState,
	TITLE_LIMIT,
	OPTIONS_MAX,
	handlerAnswerRefusal,
	isOpen,
	kindOptions,
	PROCEED_YES,
	DONE_YES,
	goesAhead,
	isPending,
	escalatedOn,
	stillRaisable,
	standsOnTask,
	THE_HOUR_MS,
	type Escalation,
	type EscalationCause,
	type EscalationKind,
	type NewEscalation,
	type Recommendation,
} from "../../model/escalations.js";
import {
	approvalsAfterReading,
	planOf,
	escalationsByTask,
	type LiveTaskAgent,
	type StartCommand,
	type Task,
	pickTaskAgent,
	holderOf,
	agentsTaken,
	agentsByTask,
	recordTaking,
	type Holder,
	pickWords,
	type TaskAgent,
	type TaskAgentPick,
	type TaskEdit,
} from "../../model/tasks.js";
import { isFollowedKind } from "../../model/sessionNames.js";
import {
	cardsHold,
	cardsHoldWords,
	suppressionWords,
	leftAlone,
	taskStateOf,
	type Suppression,
	type TaskState,
} from "../../model/taskState.js";
import {
	loopNotice,
	loopStep,
	type LoopAction,
	type LoopMember,
	type LoopNoticeFacts,
} from "../../model/loop.js";
import { MemberRuns } from "./runBackground.js";
import type { BlockedByWrite, LinkedBacklog } from "./githubItems.js";
import {
	pairKey,
	planDependencySync,
	type GitHubBlocker,
	type IssuePair,
} from "../../model/issueDependencies.js";
import {
	itemKey,
	Plan,
	normalizeScope,
	type PlanTask,
	gateRef,
	isTaskRef,
	refId,
	refWords,
	taskRef,
	type Gate,
	type NodeRef,
	type PlanEdge,
	type Ownership,
	CardStateRefusal,
	PlanError,
} from "../../model/plan.js";
import {
	cardClassOf,
	cardKey as cardKeyOf,
	isPullKey,
	cardRef,
	cardsStateOf,
	cardTreeOf,
	heldWords,
	openPrsUnderClosedIssues,
	type CardClass,
	type CardsState,
	type CardTree,
	type PrUnderClosedIssue,
} from "../../model/cardTree.js";
import {
	linkCheckLine,
	linkCheckOutcome,
} from "../../model/oneIssuePerTask.js";
import { releaseProblems } from "../../model/escalationBrief.js";
import {
	STANDING_KINDS,
	sameCondition,
	standingsDue,
	standingsExhausted,
	conditionOf,
	onBoard,
	turnedOnBoard,
	promoted,
	retryOf,
	standingsGiven,
	standingsTakenBack,
	standingsNow,
	taskStandings,
	type BoardRow,
	type Condition,
	type StandingKind,
	type Standing,
} from "../../model/standing.js";
import { parseSubject, subjectKey, taskSubject } from "../../model/subject.js";
import {
	countDecoy,
	decoyAnswer,
	decoyKey,
	type DecoyCounts,
	type DecoyName,
} from "../../model/decoys.js";
import type { TellScreenVerdict } from "../cli/tell/service.js";
import type { AnswerOutcome } from "../../model/escalationRules.js";
import type { PlanNeed } from "./invariant.js";
import { type NewGate, type NewPlannedTask } from "./taskStore.js";
import type { OrchestratorConfig } from "../../model/orchestratorSettings.js";
import {
	workStatus,
	type PermissionAsk,
	type QuestionAsk,
	type RequestAnswer,
} from "../../model/conversation.js";
import type { TaskStore } from "./taskStore.js";
import {
	answerWords,
	customTypeProblem,
	EventDispatcher,
	breachWords,
	shortId,
	eventJson,
	type EventLogEntry,
	type OrchestratorEvent,
	type RouterSend,
	clockAt,
	isState,
	conditionsOf,
	isHumanInput,
	subjectOf,
	SCREENING_EVENT,
	isQuestion,
	isScreening,
	QUESTION_EVENT,
	type OtherEscalation,
	relatedMessage,
	upgradedWords,
	picturesWords,
} from "./events.js";
import { PictureError, type PictureSubject } from "./personPictures.js";
import {
	InvariantWatch,
	itemsByKey,
	readInvariant,
	type AgentStanding,
	type InvariantAgent,
	type LeaderReason,
	type PullFacts,
	type ItemFacts,
	findItem,
	issueUrlKey,
	itemLinkKey,
	itemToken,
	type ItemStanding,
	type NeedsActionSubject,
	type NeedsActionView,
	eventOf,
} from "./invariant.js";
import { OrchestratorTimers } from "./timers.js";
import {
	autoOffDue,
	nextAutoOffAt,
	SAVING_MAX_RUNNING,
} from "../../model/orchestratorSettings.js";
import {
	LAUNCH_MODE,
	OrchestratorModeControl,
	SAVING_FORK_CAP,
	usageOver,
	type ModeChange,
	type OrchestratorMode,
	type UsageOver,
} from "./mode.js";
import {
	openLinks,
	staleReasons,
	staleWords,
	type OpenLink,
	type StaleItem,
	type StaleReason,
} from "./staleness.js";
import {
	BACKGROUND_WAIT_MS,
	BackgroundWaitWatch,
	nudgeMessage,
} from "./backgroundWait.js";
import { nextReviewAt, PLAN_REVIEW_EVERY_MS } from "./planReview.js";
import { injected } from "../../model/injectedTexts.js";
import {
	WAIT_CHECK_MS,
	waitPrompt,
	waitVerdict,
	type WaitVerdict,
} from "./waitWatch.js";
import {
	FORK_CAP,
	FORK_TURN_WAIT_MS,
	ForkPool,
	eventTasks,
	forkSubjects,
	handledWhileQueued,
	subjectTasks,
	summaryLine,
	routerSummaryMessage,
	type ForkPorts,
	type ForkView,
} from "./forks.js";
import {
	CMD_TIMEOUT_MS,
	conditionFull,
	conditionShort,
	conditionWords,
	changeWords,
	conditionUrls,
	itemConditionMet,
	type ItemChange,
	isPerson,
	satisfierWords,
	type GateCondition,
	type GateItemFacts,
	type Satisfier,
	GATE_CHECK_EVERY_MS,
} from "../../model/gateConditions.js";

/** One agent as the service reads it off the projection. */
export interface LiveAgent {
	readonly id: string;
	readonly name: string;
	readonly workspaceId: string;
	readonly workspaceLabel: string;
	readonly status: string;
	readonly stopping: boolean;
	/** Its turn running is upkeep, not work (`isMaintenanceTurn`). */
	readonly maintenance?: boolean;
	/** A message to it waits to be sent (`AgentInjection.queued`): at work. */
	readonly sending?: boolean;
	/**
	 * Which context a message sent to it now lands in (`contextKey` in
	 * `model/conversation.ts`); absent when DevHub cannot tell (a terminal).
	 */
	readonly contextKey?: string;
	/** The permission prompt its CLI waits on (`permissionAsk`); GUI only. */
	readonly permission?: PermissionAsk;
	/** The question it asks through its CLI's question tool (`questionAsk`). */
	readonly question?: QuestionAsk;
	/**
	 * A GUI agent's conversation DevHub reads; a terminal's screen it does
	 * not: nothing of a terminal's turns is known (`turnReadable`).
	 */
	readonly presentation: "gui" | "tui";
	/** Under the orchestrator's management (`followOf`). */
	readonly managed?: boolean;
	/** Its profile's CLI (`claude`, `codex`, …: `followOf`). */
	readonly kind?: string;
	/** The CLI session it runs, as the session-meta keeper knows it (`recordTakes`). */
	readonly session?: string;
	/**
	 * Since when a message written to it has waited untaken, with no turn
	 * open and nothing new (`ConversationFacts.silentSince`): timed by
	 * `memberStateOf`. Absent while none does, and for a terminal agent.
	 */
	readonly silentSince?: number;
}

export interface OrchestratorServicePorts {
	readonly store: TaskStore;
	/**
	 * The decision log (`decisions.ts`): the master's decisions, each
	 * summarised by `summarize`. Absent: none kept.
	 */
	readonly decisions?: DecisionLog;
	/**
	 * The `quick_text` step that summarises the master's words into one
	 * decision (`decisionPrompt`): its reply. Absent, or rejected: the
	 * words are recorded as written, and the failure logged.
	 */
	readonly summarize?: (prompt: string) => Promise<string>;
	readonly changeWorkflowPlacement?: (
		issue: string,
		project: string,
		change: WorkflowPlacementChange,
	) => Promise<void>;
	readonly agents: () => readonly LiveAgent[];
	/**
	 * Whether the open agents' sessions (`LiveAgent.session`) are read:
	 * false at a launch until the first save reads them, while a closed
	 * record is not judged (`holderOf`: `unread`). Absent: read.
	 */
	readonly sessionsRead?: () => boolean;
	/**
	 * The agents whose launch waits on the person's trust answer now: the
	 * task each is started for (its `DEVHUB_CONTEXT`), and the folder.
	 * Absent: none.
	 */
	readonly startsAwaitingTrust?: () => readonly {
		readonly task?: number;
		readonly folder: string;
	}[];
	readonly settings: () => OrchestratorConfig;
	/** False: the gate rule is not applied (tests with no board); absent: applied. */
	readonly gateRule?: () => boolean;
	/**
	 * Read one card from GitHub now (`GitHubItemSource.readNow`): for an
	 * operation that needs its facts and finds it unread. Settles once the
	 * card is kept (what `invariant().items` gives has it); throws GitHub's
	 * reason when it cannot be read. Absent: no on-demand read (tests).
	 */
	readonly readCard?: (url: string) => Promise<unknown>;
	/**
	 * Write GitHub's "blocked by" relations (`GitHubItemSource.writeBlockedBy`):
	 * the changes GitHub refused, by index; throws when none could be sent.
	 * Absent: the plan's dependencies are not written to GitHub (tests).
	 */
	readonly writeBlockedBy?: (
		changes: readonly BlockedByWrite[],
	) => Promise<readonly { readonly at: number; readonly reason: string }[]>;
	/** Why Issues are read without their blockers (`GitHubItemSource.blockedByProblem`). */
	readonly blockedByProblem?: () => string | undefined;
	/** Why the window cannot start one now, in a sentence; undefined when it can. */
	readonly startProblem: () => string | undefined;
	/** Queue `text` as the person's message to `agentId`, held while it is mid-turn. */
	/**
	 * Words into an agent's conversation (its injection queue: taken at its
	 * next input point). A promise says whether its CLI took them (`false`:
	 * dropped — the agent ended first); nothing returned: taken at once.
	 * `pictures`: the person's (`personPictures.ts`), the message's image
	 * blocks.
	 */
	readonly deliver: (
		agentId: string,
		text: string,
		pictures?: readonly string[],
	) => void | Promise<boolean>;
	/**
	 * Keep the person's pictures in the folder of what they are about
	 * (`personPictures.ts`): their copies' paths. Absent: pictures are
	 * refused.
	 */
	readonly keepPictures?: (
		subject: PictureSubject,
		prefix: string,
		pictures: readonly PictureUpload[],
	) => readonly string[];
	/** The board moved: push it. */
	readonly publish: (board: OrchestratorBoardWire) => void;
	/**
	 * The pause moved: the sources that cost something follow it. A resume
	 * delivers at once; what their catch-up finds goes with the next delivery.
	 */
	readonly paused?: (paused: boolean) => void;
	/** How GitHub polling stands, for the board's header. */
	readonly github?: () => OrchestratorBoardWire["github"];
	/**
	 * What the invariant is read off (`invariant.ts`): the registered
	 * Projects' items and the ones tasks link (undefined while not known in
	 * full), and every agent. Absent: no invariant is held (tests).
	 */
	readonly invariant?: () => {
		readonly items: readonly ItemFacts[] | undefined;
		readonly agents: readonly InvariantAgent[];
		/** Linked items unread for DevHub's own reasons (`GitHubItemSource.backlog`). */
		readonly unread?: LinkedBacklog;
		/** The cards read on demand (`GitHubItemSource.onDemandItems`), before the first pass too. */
		readonly cards?: readonly ItemFacts[];
	};
	/**
	 * The person's last message to `agentId`, read off its conversation: its
	 * cursor (`agent read --since`) and its text. Undefined when it has none.
	 */
	readonly personMessage?: (
		agentId: string,
	) => Promise<PersonMessage | undefined> | PersonMessage | undefined;
	/**
	 * The person's messages to `agentId`, in order, from the entry `from` on
	 * (it included): a burst, from the message that started it. Undefined,
	 * or `from` no longer there: the last one. Absent: `personMessage`'s.
	 */
	readonly personMessages?: (
		agentId: string,
		from: string,
	) =>
		| Promise<readonly PersonMessage[] | undefined>
		| readonly PersonMessage[]
		| undefined;
	/** DevHub's version now (`product.json`); absent: not known (a dev build). */
	readonly devhubVersion?: () => string | undefined;
	/** What a member is doing now (`activityExcerpt`), for `#watchWaiting`. */
	readonly activity?: (
		agentId: string,
	) => Promise<string | undefined> | string | undefined;
	readonly transcript?: (
		agentId: string,
	) => Promise<string | undefined> | string | undefined;
	/**
	 * The orchestrator `agentId` has been delivered escalation `id`'s answer
	 * in its event, whole: as read as if it had run `escalation show`
	 * (`agent wait --any` stops reporting it).
	 */
	readonly acknowledged?: (agentId: string, id: number) => void;
	/**
	 * Run a gate's `cmd:` condition once, on `machine` (`local`,
	 * `ssh:<host>`; absent: this one) in `folder`, at most `timeoutMs`: its
	 * exit code (null: it did not exit — timed out, killed, could not
	 * start). `cancel` stops it. Absent: `cmd:` conditions never run.
	 */
	readonly runWaitCommand?: (request: {
		readonly command: string;
		readonly machine?: string;
		readonly folder?: string;
		readonly timeoutMs: number;
	}) => { readonly exit: Promise<number | null>; cancel(): void };
	/** The mode it starts in (`mode.ts`). Absent: `LAUNCH_MODE`, off. */
	readonly mode?: OrchestratorMode;
	/** The mode moved: by the person, or by the usage readout. */
	readonly modeChanged?: (
		change: ModeChange,
		auto: UsageOver | undefined,
	) => void;
	/** The open Workspace at `folder` on `machine`, for a stopped agent's chip. */
	readonly workspaceAt?: (
		machine: string,
		folder: string,
	) => string | undefined;
	/**
	 * How DevHub forks the orchestrator's session for each delivery
	 * (`forks.ts`, `[orchestrator] fork_deliveries`): start, read and close
	 * a fork's agent. Absent: every delivery goes to the orchestrator itself.
	 */
	readonly forks?: Pick<
		ForkPorts,
		"problem" | "start" | "finished" | "close" | "activity"
	>;
	/**
	 * The heads of the branches escalations rest on (`--branch NAME@SHA`),
	 * read when "yes" arrives: by name, in the folder of task `taskId`'s
	 * agents. Absent: none can be read, and a "yes" resting on a branch is
	 * not carried out.
	 */
	readonly branchHeads?: (
		taskId: number,
		branches: readonly string[],
	) => Promise<Readonly<Record<string, string>>>;
	readonly now?: () => number;
	readonly setTimer?: (ms: number, run: () => void) => { cancel(): void };
	readonly log?: (line: string) => void;
	/**
	 * Carry out a start `run_background` accepted for task `task`
	 * (`runBackground`) through its command's own path (`TellService.runStart`):
	 * the reply's words, or a rejection with why. The loop's resume of a
	 * stopped member goes the same way (`agent resume` with its prompt).
	 */
	readonly runStart?: (task: number, start: StartCommand) => Promise<string>;
	/**
	 * The `quick_text` step after a worded answer has gone, when many
	 * escalations are open: which of `candidates` the person's words touch,
	 * by id; undefined when it could not tell (then every one goes). Absent:
	 * never asked.
	 */
	readonly relatedEscalations?: (
		answer: {
			readonly id: number;
			readonly title: string;
			readonly text: string;
		},
		candidates: readonly OtherEscalation[],
	) => Promise<readonly number[] | undefined>;
	/** Each purpose's profile as last picked (`[orchestrator.purposes]`): for the board. */
	readonly purposesActive?: () => readonly {
		readonly purpose: string;
		readonly profile: string;
	}[];
	/**
	 * End the turn of `agentId` (the router or reviewer) that waits on its
	 * own background work (`backgroundWait.ts`): stop every background task
	 * of it that can be stopped, and interrupt it. Absent: DevHub only logs.
	 */
	readonly stopBackground?: (agentId: string) => void;
	/**
	 * A member found waiting (`#watchWaiting`): interrupt its turn if one
	 * runs (which stops its running call), then stop every background task
	 * its CLI lists. What was stopped, in words. Absent: nothing is stopped
	 * (the instruction still goes).
	 */
	readonly stopWaiting?: (
		agentId: string,
		turn: boolean,
	) => Promise<readonly string[]>;
	/** How many files escalation `id`'s folder holds (`--attach`): evidence too. */
	readonly attachmentCount?: (id: number) => number;
	/**
	 * 完了 accepted on the board (`#finishByRule`): the task's work put
	 * away by rule — refused, before anything is stopped, while one of its
	 * worktrees holds uncommitted or unpushed work (saying which and what);
	 * else its agents stopped and its worktrees removed. Settles with the
	 * steps done, in words; throws the step that failed. Absent: nothing is
	 * put away (tests), the task closed as before.
	 */
	readonly finishTaskWork?: (task: {
		readonly id: number;
		readonly agentIds: readonly string[];
	}) => Promise<readonly string[]>;
	/**
	 * Answer the request `request` (a permission prompt, a question) that
	 * `agentId`'s CLI waits on, as the person's answer in its conversation
	 * would: settles once the conversation took it, throws why it could
	 * not. Absent: such an escalation cannot be answered on the board (said
	 * when tried).
	 */
	readonly answerRequest?: (
		agentId: string,
		request: string,
		answer: RequestAnswer,
	) => Promise<void>;
}

/** The person's last message to an agent, as `task.human_direct` carries it. */
export interface PersonMessage {
	readonly since?: string;
	readonly text?: string;
}

/**
 * How long the person's messages to one agent are gathered into one
 * `task.human_direct`: told once this long passes with no more of them
 * (`DIRECT_QUIET_MS`), and never later than `DIRECT_BURST_MS` after the
 * first. Two quick messages ("あ、それと…") are one instruction; a few
 * seconds is nothing to an orchestrator that acts on it in minutes.
 */
export const DIRECT_QUIET_MS = 10_000;

/** The notices read off the invariant each pass (`#noticeConditions`). */
const READ_NOTICES: readonly LeaderReason[] = [
	"gate_overdue",
	"wait_unrecorded",
	"workflow_unmatched",
];

/** The marks of the `dependency_sync` row of GitHub refusing the blockers' field. */
const BLOCKED_BY_REFUSED = "blockedBy refused";

/** A thing the dependency sync could not take in, about DevHub. */
function syncCondition(marks: string, text: string): Condition {
	return {
		subject: subjectKey({ kind: "devhub" }),
		kind: "dependency_sync",
		marks,
		text,
	};
}

/** A pair GitHub refused to write, about its blocked Issue. */
function refusedCondition(
	kind: "add" | "remove",
	pair: IssuePair,
	text: string,
): Condition {
	return {
		subject: subjectKey({ kind: "item", key: pair.blocked }),
		kind: "sync_refused",
		marks: `${kind} ${pair.blocker}`,
		text,
	};
}

/** A short digest of `text`: marks that say whether it changed, without it. */
function digestOf(text: string): string {
	return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/**
 * The marks of a managed agent's permission prompt's row of the ledger
 * (`permission`, docs/orchestrator.md "The ledger"): one per prompt.
 */
export function permissionRule(agentId: string, request: string): string {
	return `agent=${agentId} request=${request}`;
}

/**
 * The marks of a member's question's row of the ledger (`question`): one
 * per question.
 */
export function questionRule(agentId: string, request: string): string {
	return `member_question agent=${agentId} request=${request}`;
}

/** The CLI prompt a prompt's row stands for, by its marks (`permissionRule`, `questionRule`). */
function promptOf(
	row: Standing,
): { readonly agentId: string; readonly request: string } | undefined {
	const found = /agent=(\S+) request=(.+)$/u.exec(row.marks);
	return found === null
		? undefined
		: { agentId: found[1]!, request: found[2]! };
}

/** The questions in Markdown, their options numbered as `agent answer` takes them. */
function questionWords(ask: QuestionAsk): string {
	let n = 0;
	return ask.questions
		.map((one) =>
			[
				`**${one.header}** ${one.text}${one.multiSelect ? " (複数選べる)" : ""}${one.allowsOther ? " (自由記述も可)" : ""}`,
				...one.options.map((option) => {
					n += 1;
					return `${String(n)}. ${option.label}${option.description === "" ? "" : ` — ${option.description}`}`;
				}),
			].join("\n"),
		)
		.join("\n\n");
}

/** The line to the leader: the question, and how to answer or forward it. */
export function memberQuestionMessage(
	agent: { readonly id: string; readonly name: string },
	task: { readonly id: number; readonly title: string },
	ask: QuestionAsk,
	tries: number,
): string {
	return [
		`[member.question] %${String(task.id)}「${task.title}」のメンバー ${agent.name} (agent=${shortId(agent.id)}) が質問して待っている (${questionRule(agent.id, ask.request)})${tries > 0 ? ` — ${String(tries + 1)} 回目: まだ答えがない` : ""}:`,
		questionWords(ask),
		`あなたが答える: devhub --tell agent answer ${agent.id} ${ask.request} --option <番号>... [--text <文>] (質問が複数なら --q <質問> ごとに)。`,
		`マスターにしか決められないときだけボードに回す: devhub --tell agent forward ${agent.id} ${ask.request} [--note <なぜマスターか>]。答えずにターンを終えると、DevHub がまた送る。`,
	].join("\n\n");
}

/** The note on a report DevHub withdrew at the hour ("The hour"). */
export const HOUR_NOTE = "1 時間経過: 状況を再確認";

const PERMISSION_PERSON_ONLY =
	"is an agent's permission prompt: only the person answers it, on the board (it goes by itself once the prompt is answered or withdrawn). Leave it.";

/**
 * How often to revisit task handling when no projection arrives.
 */
export const SWEEP_INTERVAL_MS = 30_000;

export const DIRECT_BURST_MS = 30_000;

/** An item, as `status` gives it. */
export interface StatusItem {
	readonly kind: "issue" | "pr";
	/** `issue=acme/app#123`, `pr=acme/app#9`: as a line names it. */
	readonly ref: string;
	readonly url?: string;
	readonly title?: string;
	readonly state: "open" | "closed" | "merged";
	readonly assigned: boolean;
	/** Open, assigned to the viewer, on a registered Project. */
	readonly inPopulation: boolean;
	readonly projects: readonly {
		readonly project: string;
		readonly lane: string | null;
	}[];
	/** Its pull request (its own, or the one closing the Issue). */
	readonly pull?: PullFacts;
}

/** An agent, as `status` gives it. */
export interface StatusAgent {
	readonly id: string;
	readonly name: string;
	readonly ws: string;
	readonly workspaceId: string;
	/** working, background, waiting, idle, error, unknown, stopping. */
	readonly status: string;
	readonly managed: boolean;
	/** Its meta `issue=`: the item it was started on. */
	readonly issue?: string;
	/** The clause it (or its task) fails, when it does. */
	readonly needsAction?: string;
}

export interface StatusTaskRef {
	readonly id: number;
	readonly title: string;
	readonly state: TaskState["kind"];
}

export interface StatusNeedsAction {
	readonly clause: string;
	readonly line: string;
	readonly since: number;
}

/** One subject's whole state now: what `devhub --tell status` prints. */
export type SubjectStatus =
	| {
			readonly subject: "task";
			readonly task: TaskWire;
			readonly needsAction?: StatusNeedsAction;
			/** Its linked items, as DevHub read them. */
			readonly items: readonly StatusItem[];
			readonly agents: readonly StatusAgent[];
	  }
	| {
			readonly subject: "item";
			readonly item: StatusItem;
			readonly needsAction?: StatusNeedsAction;
			/** The open tasks that link it. */
			readonly tasks: readonly StatusTaskRef[];
	  }
	| {
			readonly subject: "agent";
			readonly agent: StatusAgent;
			readonly task?: StatusTaskRef;
			readonly needsAction?: StatusNeedsAction;
	  };

function statusItem(item: ItemStanding): StatusItem {
	const facts = item.facts;
	return {
		kind: facts.kind,
		ref: itemToken(facts.kind, facts.item),
		...(facts.item.url === undefined ? {} : { url: facts.item.url }),
		...(facts.item.title === undefined ? {} : { title: facts.item.title }),
		state: facts.state,
		assigned: facts.assignedToMe,
		inPopulation: item.inPopulation,
		projects: facts.projects,
		...(facts.pull === undefined ? {} : { pull: facts.pull }),
	};
}

function needsActionOf(view: NeedsActionView): StatusNeedsAction {
	return { clause: view.clause, line: view.line, since: view.since };
}

/** One event in the log, as `orchestrator events` shows it. */
export interface EventLogView {
	readonly seq: number;
	readonly at: number;
	readonly type: string;
	readonly fate: string;
	readonly line: string;
	readonly into?: number;
	readonly event: Record<string, unknown>;
}

/** A task's escalation as the board carries it. */
export function escalationWire(one: Escalation): EscalationWire {
	return {
		id: one.id,
		source: "escalation",
		taskId: one.taskId,
		title: one.title,
		state: escalationState(one),
		...(one.agentId === undefined ? {} : { agentId: one.agentId }),
		...(one.recommendation === undefined
			? {}
			: { recommendation: one.recommendation }),
		question: one.question,
		...(one.answer === undefined ? {} : { answer: one.answer }),
		...(one.withdrawn === undefined ? {} : { withdrawn: one.withdrawn }),
		links: one.links,
		...(one.linkLabels === undefined ? {} : { linkLabels: one.linkLabels }),
		...(one.cause === undefined ? {} : { cause: one.cause }),
		origin: one.origin,
		kind: one.kind,
		...(one.step === undefined ? {} : { step: one.step }),
		...(one.screened === undefined
			? {}
			: { screened: { by: one.screened.by, reason: one.screened.reason } }),
		createdAt: one.createdAt,
	};
}

/**
 * What a prompt's row on the board shows of the live prompt it stands for
 * (`rowWire`): the CLI's choices and DevHub's recommendation, and a
 * member's question in full (`title`, `markdown`; absent: the row's text).
 */
export interface BoardPrompt {
	readonly agentId: string;
	readonly title?: string;
	readonly markdown?: string;
	readonly options: readonly string[];
	readonly recommendation: Recommendation;
}

/**
 * A row of the ledger on the board (`onBoard`) as the board carries it:
 * the first line of its text the title, the rest the question. A CLI's
 * prompt (`permission`, a member's `question`) is a `prompt`, with what
 * its live prompt shows (`prompt`; absent, gone since the pass: its text
 * alone); any other DevHub's `alarm`, 「リトライ」 its recommendation
 * where its kind has one (`retryOf`). About a task, it is on the task;
 * about none, the board's own (`devhub`).
 */
export function rowWire(row: BoardRow, prompt?: BoardPrompt): EscalationWire {
	const rule = STANDING_KINDS[row.kind];
	const about = parseSubject(row.subject);
	const asks =
		row.kind === "permission"
			? "permission"
			: row.kind === "question"
				? "member_question"
				: undefined;
	// A row to the leader its sayings did not settle, turned to the person.
	const turned = promoted(row);
	const [title = "", ...rest] = turned
		? [
				`DevHub の不具合: ${about?.kind === "task" ? `%${String(about.id)} の ` : ""}${row.kind} がリーダーの ${String(rule.limit)} 回の番で片づかない`,
				`DevHub は ${row.kind} (${rule.title}) をリーダーに ${String(row.given)} 回知らせたが、条件が続いている。たいていは DevHub の不具合か設計の誤り。`,
				"",
				row.text,
			]
		: row.text.split("\n");
	const retry = asks === undefined ? retryOf(row) : undefined;
	const recommendation =
		prompt?.recommendation ??
		(retry === undefined
			? undefined
			: {
					text: `${RETRY_OPTION}: ${retry}`,
					option: RETRY_OPTION,
					reversible: true,
				});
	const options =
		prompt?.options ?? (retry === undefined ? [] : [RETRY_OPTION]);
	const agentId =
		prompt?.agentId ?? (about?.kind === "agent" ? about.id : undefined);
	return {
		id: row.board,
		source: asks === undefined ? "alarm" : "prompt",
		...(about?.kind === "task" ? { taskId: about.id } : {}),
		title: prompt?.title ?? title,
		state: "open",
		...(agentId === undefined ? {} : { agentId }),
		...(recommendation === undefined ? {} : { recommendation }),
		question: {
			markdown: prompt?.markdown ?? rest.join("\n").trim(),
			at: row.at,
			...(options.length === 0 ? {} : { options }),
		},
		links: [],
		origin: "devhub",
		kind: asks ?? "devhub_bug",
		// What it is, as the ledger marks it: `<kind> <marks>`.
		subject: `${row.kind} ${row.marks}`,
		createdAt: row.at,
	};
}

/** A member's question, in a line: the text of its row (`question`). */
function questionText(agent: LiveAgent, ask: QuestionAsk): string {
	return `${agent.name} (agent=${shortId(agent.id)}) が質問して待っている: ${ask.questions[0]?.header ?? "質問"}`;
}

/** The most "blocked by" changes one sync writes to GitHub; the rest wait. */
export const SYNC_WRITES = 10;
/** A change GitHub refused is tried again after this. */
export const SYNC_RETRY_MS = 60 * 60_000;
/** The longest the readings of an Issue we wrote are set aside, waiting for the write to show. */
export const SETTLE_MS = 30 * 60_000;

/**
 * One send to the router itself (`#routed`): queued, then taken by its CLI
 * (`takenAt`) — or never, a DevHub bug (`#routerWordsLost`) unless the
 * router they were for went first (`#watchRouterHandles`' `gone`).
 */
interface RouterWords {
	readonly queuedAt: number;
	/** The router they were sent to. */
	readonly router: string | undefined;
	takenAt?: number;
	/**
	 * The turn carrying them closed because its router went: what becomes
	 * of them says nothing more (`#routerWordsLost`).
	 */
	routerGone?: true;
}

/** Whether every one of `words` was taken by the router's CLI. */
function taken(words: readonly RouterWords[]): boolean {
	return words.every((one) => one.takenAt !== undefined);
}

/** The router's turn on what it was sent itself (`OrchestratorService.#routerTurn`). */
interface RouterTurn {
	/** The router it was sent to. */
	readonly router: string | undefined;
	readonly events: readonly OrchestratorEvent[];
	/** Its sends: at work on them counts only once all were taken. */
	readonly words: readonly RouterWords[];
	/** Since when the router is at rest with words of the turn not taken. */
	restSince: number | undefined;
	sawWorking: boolean;
	/** Its router was listed during the turn (`#watchRouterHandles`). */
	listed: boolean;
	readonly timer: boolean;
}

/**
 * Up to this many other open escalations are listed with an answer as they
 * are: past it, listing them all costs the handler more than a `quick_text`
 * run to pick from them (project-items#113).
 */
export const LISTED_WITHOUT_NARROWING = 5;

export class OrchestratorService {
	readonly events: EventDispatcher;
	/** `[[orchestrator.timers]]`, and `orchestrator timer` for this session. */
	readonly timers: OrchestratorTimers;
	/**
	 * The agents the person has just written to from their composer, until
	 * they are seen to take it up: `armed` once seen not working (a message
	 * held mid-turn starts the turn after the one running).
	 */
	readonly #direct = new Map<string, { armed: boolean }>();
	/**
	 * A burst of the person's messages to one agent, being gathered into one
	 * `task.human_direct` (`DIRECT_QUIET_MS`, `DIRECT_BURST_MS`).
	 */
	readonly #bursts = new Map<
		string,
		{
			readonly firstAt: number;
			/** The message that started it, as read when it did. */
			readonly first: Promise<string | undefined>;
			timer: { cancel(): void } | undefined;
		}
	>();
	/** The last of the person's messages told, per agent (its entry id). */
	readonly #toldUpTo = new Map<string, string>();
	/** Each agent's status at the last projection: what moved to working. */
	readonly #status = new Map<string, string>();
	#revision = 0;
	#timer: { cancel(): void } | undefined;
	readonly #backgroundWait = new BackgroundWaitWatch();
	/** The plan's nudges as last read (`#planNeeds`). */
	#planNeeds: readonly PlanNeed[] = [];
	/** Escalations the person has an unsent answer for (`setTyping`). */
	#typing: ReadonlySet<number> = new Set();
	/** The invariant's subjects and their time. */
	readonly #invariant: InvariantWatch;
	/** The agents the invariant was last read with. */
	#invariantAgents: readonly InvariantAgent[] = [];
	/** Full, saving or off, and why saving when it was automatic. */
	readonly #mode: OrchestratorModeControl;
	/** The usage readout as last seen, for the automatic switch. */
	#usage: UsageLimitsWire = { clis: [] };
	/** A look at the readout when the window that made saving resets. */
	#resetTimer: { cancel(): void } | undefined;
	/** The items as last read (`ports.invariant`): a task's PR rows read them. */
	#items: readonly ItemFacts[] | undefined;
	/** The cards read on demand (`readCards`), known before the first pass too. */
	#onDemandFacts: readonly ItemFacts[] = [];

	/**
	 * Whether GitHub's first complete pass is in (`#items` known). Until it
	 * is, the observe loop makes nothing from cards: no nag over them, no
	 * `wait_unrecorded`, no completion, no task made or linked, no
	 * unread-cards bug; a task with cards reads as unknown. Operations that
	 * need a card read it on demand meanwhile (`readCards`).
	 */
	#ready(): boolean {
		return this.#items !== undefined;
	}

	/** A task's cards' state as the loop and the views take it: unknown before the first pass. */
	#loopCards(task: Pick<Task, "issue" | "pulls">): CardsState {
		const cards = this.#cardsOf(task);
		return !this.#ready() && cards.tree.roots.length > 0
			? { kind: "unknown" }
			: cards.state;
	}
	/** The nightly switch's next hour (`[orchestrator.auto_off]`). */
	#autoOffTimer: { cancel(): void } | undefined;
	/** The hour whose switch was made (or was current at launch): once each. */
	#autoOffSlot: number | undefined;
	/** When the nightly switch last turned it off, until the person chooses. */
	#autoOffAt: number | undefined;
	/** The nightly switches, for `orchestrator events` (never delivered). */
	readonly #modeNotes: EventLogView[] = [];
	/** The requests handed to the dispatcher this run (held or delivered). */
	readonly #queuedRequests = new Set<number>();
	/**
	 * When the orchestrator was started this run (its `init` reads the
	 * board): the next review counts from it, or from the last review.
	 */
	#startedAt: number | undefined;
	/** The open tasks that may be stale, since when, and why. */
	#stale = new Map<
		number,
		{
			readonly since: number;
			readonly reasons: readonly StaleReason[];
		}
	>();
	/** Each deadline's risk as last read: the graph's flags, the review's lines. */
	#behind = new Map<number, "behind" | "late" | "overdue">();
	#behindWords = new Map<number, string>();
	/** When the plan review was last asked for (dispatched): asked once. */
	#reviewAskedAt: number | undefined;
	/** What the plan was at the last review: unchanged, the next is skipped. */
	/** The plan as the last review saw it (`reviewChanges`). */
	#reviewed: ReviewedState | undefined;
	/** The person's acts so far: one since the last review is a change. */
	#personActs = 0;
	/**
	 * The gates' `cmd:` conditions running, by `gateId␀command␀every`: the
	 * timer to its next run, and the run under way. Brought in line with the
	 * open gates on every projection (`#syncCommands`), stopped with
	 * `dispose`.
	 */
	readonly #commands = new Map<
		string,
		{
			timer: { cancel(): void } | undefined;
			run: { cancel(): void } | undefined;
		}
	>();

	/** The forks of the orchestrator's session, one per delivery (`forks.ts`). */
	readonly #forks: ForkPool | undefined;

	constructor(private readonly ports: OrchestratorServicePorts) {
		this.#mode = new OrchestratorModeControl(ports.mode ?? LAUNCH_MODE);
		ports.store.setAssignment(this.#ownership);
		const forks = ports.forks;
		this.#forks =
			forks === undefined
				? undefined
				: new ForkPool({
						...forks,
						enabled: () => this.ports.settings().fork_deliveries,
						// DevHub's fixed routing: a gate check alone on
						// `gate_checker`, anything else on the router's own model.
						purposeFor: (events) =>
							deliveryPurpose(events.map((event) => event.type)),
						exhausted: () => {
							this.#observeNoProfile();
						},
						started: (view) => {
							if (view.model === undefined) return;
							const how = `fork, profile ${view.model}`;
							this.#note({
								type: "fork.started",
								line: `[fork.started] ${view.label}: ${how}`,
								event: {
									type: "fork.started",
									label: view.label,
									...(view.model === undefined ? {} : { model: view.model }),
								},
							});
						},
						// Never swallowed: a handler that did not finish is a DevHub bug.
						failed: (failure) => {
							// A screening's delivery goes to the router after its hold.
							const taskId = eventTasks(failure.events)[0];
							this.#anomaly({
								kind: failure.started
									? "handler_failed"
									: "handler_start_failed",
								subject:
									taskId === undefined ? failure.label : `%${String(taskId)}`,
								...(taskId === undefined ? {} : { taskId }),
								what: failure.started
									? `リーダー (${failure.label}) が異常終了した`
									: `リーダー (${failure.label}) を起動できなかった`,
								evidence: [
									`理由: ${failure.reason}`,
									...(failure.agentId === undefined
										? []
										: [`リーダー: agent=${failure.agentId}`]),
									`開始: ${new Date(failure.startedAt).toISOString()}`,
								],
								did: "配信はリーダーに回した (失敗したものはしばらく置いてから)",
								...(failure.agentId === undefined
									? {}
									: { agentId: failure.agentId }),
							});
						},
						cap: (events) => this.#forkCap(events),
						pinned: (events) => this.#pinnedEvents(events),
						// The person talking with a task's agent (direct talk) holds
						// the turns about it until they are done — said once after,
						// never in the talk. One turn per subject is the pool's own.
						holds: (subjects) => {
							const direct = this.#directTalkTasks();
							return subjectTasks(subjects).some((id) => direct.has(id));
						},
						stale: (events, queuedAt) => this.#staleForFork(events, queuedAt),
						dropped: (events) => {
							this.events.droppedStale(events);
						},
						// No session to fork: init goes to the router first.
						needsSession: () => {
							this.events.initRouter();
						},
						droppedByPerson: (events) => {
							this.events.droppedByPerson(events);
						},
						deliver: (agentId, text, pictures) =>
							this.#deliver(agentId, text, pictures),
						routed: (events, sends) => {
							this.#routed(events, sends);
						},
						now: () => this.#now(),
						...(ports.log === undefined ? {} : { log: ports.log }),
						...(ports.setTimer === undefined
							? {}
							: { setTimer: ports.setTimer }),
						changed: () => {
							this.publish();
						},
					});
		this.events = new EventDispatcher({
			mode: () => this.#mode.mode,
			orchestrator: () => this.orchestratorAgentId,
			settings: () => this.ports.settings(),
			deliver: (agentId, text, pictures) =>
				this.#deliver(agentId, text, pictures),
			forward: (agentId, texts, events) => {
				const forked = this.#forks?.offer(agentId, { texts, events }) ?? false;
				// The person's answer goes to a fork: the main leader gets it too.
				if (forked)
					for (const event of events)
						if (event.type === "human.answered")
							this.#copyAnswer(
								event.escalationId,
								event.contact,
								(event.answers ?? []).map((one) => one.text).join(" / "),
								"別のリーダーが処理する",
							);
				return forked;
			},
			routed: (events, sends) => {
				this.#routed(events, sends);
			},
			pinned: (event) => this.#pinnedEvents([event]),
			relevant: (event) => this.#relevant(event),
			droppedStale: (event) => {
				this.#droppedStale(event);
			},
			delivered: (events) => {
				this.#deliveredRead(events);
			},
			...(ports.paused === undefined ? {} : { paused: ports.paused }),
			changed: () => {
				this.publish();
			},
			now: () => this.#now(),
			...(ports.log === undefined ? {} : { log: ports.log }),
			...(ports.setTimer === undefined ? {} : { setTimer: ports.setTimer }),
		});
		// The master's answers and requests, into the decision log as they arrive.
		const dispatch = this.events.dispatch.bind(this.events);
		this.events.dispatch = (event) => {
			this.#decideFrom(event);
			return dispatch(event);
		};
		this.timers = new OrchestratorTimers({
			defaults: () => this.ports.settings().timers,
			dispatch: (event) => {
				if (!this.#heldByDirectTalk(event)) this.events.dispatch(event);
			},
			now: () => this.#now(),
			// Without a clock (tests) a timer is listed and never fires.
			setTimer: ports.setTimer ?? (() => ({ cancel: () => undefined })),
		});
		this.timers.sync();
		// The hour it launches in counts as switched: a launch is off anyway,
		// and turning it on at 21:30 is the person's until 22:00.
		this.#autoOffSlot = autoOffDue(ports.settings().auto_off, this.#now());
		this.#armAutoOff();
		this.#invariant = new InvariantWatch({
			now: () => this.#now(),
			since: (subject) =>
				this.#store()
					.standings()
					.find((one) =>
						subject.conditions.some((each) => sameCondition(each, one)),
					)?.at,
		});
		this.#memberRuns = new MemberRuns({
			limit: () => this.#slotLimit(),
			open: (id) => {
				const task = this.#store().task(id);
				return task !== undefined && task.done === undefined;
			},
			busy: () => this.#busyTasks(),
			pinned: (id) => this.#pinned(id),
			order: (id) => {
				const at = this.#store().planOrder.indexOf(id);
				return at < 0 ? Number.MAX_SAFE_INTEGER : at;
			},
			...(ports.log === undefined ? {} : { log: ports.log }),
			now: () => this.#now(),
			// Seen at work since the handover: at work now, or a turn of one
			// of its agents recorded since (`workedAt`, set on each change
			// between working and not: a turn too short to be seen working
			// still records one).
			// A turn that reached its CLI's prompt has been taken up as well:
			// it waits on the person, and is not working (`agentWorks`).
			// Words queued for it are not a turn: the run's own are queued
			// until the round that sends them reports — taken by then — and
			// read as one they released it before its turn (the sim's F10:
			// stalled 0.3 s after the nag).
			// A start that came up and was never seen at work, with no agent
			// of the task there: a failed start, said to the leader as one
			// (`start_failed`), as a refused one is. One whose agent came up
			// and is bound is a member at rest: the loop's to nag.
			lapsed: (id, label, waited) => {
				const task = this.#store().task(id);
				if (
					task !== undefined &&
					agentsTaken(task, this.#store().tasks(), this.ports.agents()).some(
						(one) => !one.stopping,
					)
				)
					return;
				this.#startFailed(
					id,
					label,
					`came up, and its agent was never seen at work in ${String(Math.round(waited / 1000))}s (released)`,
				);
			},
			seen: (id, since) => {
				const task = this.#store().task(id);
				if (task === undefined) return false;
				const member = this.#memberState(
					task,
					this.ports.agents(),
					this.#store().escalationsOf(id),
					undefined,
				);
				return (
					member.working.has("turn") ||
					member.asks.prompt ||
					member.asks.question ||
					task.agents.some((one) => (one.workedAt ?? -Infinity) >= since)
				);
			},
			// A run started or ended: the board says it. The loop looks again
			// on the change it made (an agent at work, a field cleared) — never
			// at once on a run that failed, which would only fail again.
			changed: () => {
				this.publish();
			},
		});
		// A task linked, bound, parked or done changes what the invariant
		// reads: read it again, not on the next tick.
		ports.store.onChange(() => {
			this.#watchInvariant();
			// The graph moved: the plan's next moment is armed again.
			this.#schedule(this.#now());
			this.publish();
		});
	}

	#store(): TaskStore {
		return this.ports.store;
	}

	// --- events ---------------------------------------------------------------

	/** The forks: waiting, running, and the last few that ended. */
	forkList(): readonly ForkView[] {
		return this.#forks?.list() ?? [];
	}

	/**
	 * The person drops a waiting delivery, or a failed one held (取り消し,
	 * `orchestrator forks drop`). Their own words only with `words`.
	 */
	dropFork(key: string, words = false): void {
		const forks = this.#forks;
		const outcome = forks?.dropWaiting(key, { words }) ?? "unknown";
		if (outcome === "unknown")
			throw new Error(
				`${key} is not a waiting delivery or a failed one held (orchestrator forks lists them).`,
			);
		if (outcome === "person")
			throw new Error(
				`${key} is the person's own words: dropped only when said so (--words).`,
			);
	}

	/** Every waiting delivery but the person's own words: dropped. */
	dropWaitingForks(): readonly string[] {
		return this.#forks?.dropAllWaiting() ?? [];
	}

	/** The last `last` events, oldest first, with what came of each. */
	eventLog(last: number): readonly EventLogView[] {
		const all = [
			...this.events.recent(last).map((entry) => this.#view(entry)),
			...this.#modeNotes,
		].sort((a, b) => a.at - b.at);
		return all.slice(Math.max(0, all.length - last));
	}

	/** `orchestrator emit`: a `custom.*` event, like any source's. */
	emit(type: string, text: string): EventLogView {
		if (customTypeProblem(type))
			throw new Error(
				`--type is custom.NAME (lower-case letters, digits, - and _), not ${JSON.stringify(type)}.`,
			);
		return this.#view(
			this.events.dispatch({ type: type as `custom.${string}`, text }),
		);
	}

	#view(entry: EventLogEntry): EventLogView {
		return {
			seq: entry.seq,
			at: entry.at,
			type: entry.event.type,
			fate: entry.fate,
			line: this.events.line(entry.event),
			...(entry.into === undefined ? {} : { into: entry.into }),
			event: eventJson(entry.event),
		};
	}

	#now(): number {
		return (this.ports.now ?? Date.now)();
	}

	/**
	 * Whether a pending event still needs the orchestrator, by live state,
	 * just before it goes: an agent handed over and released by DevHub
	 * while it waited needs nothing any more.
	 */
	#relevant(event: OrchestratorEvent): boolean {
		switch (event.type) {
			// Handed over, and still so (it waited while off).
			case "human.manage_agent": {
				const agent = this.ports
					.invariant?.()
					.agents.find((one) => one.id === event.agent.id);
				return agent === undefined || agent.managed;
			}
			// DevHub's own turns about a task: only while what they say still
			// stands — level, read off the store now, whatever queue they
			// waited in (a fork's slot, a failed fork's hold). A notice turn
			// is all of its notices: one of them gone, or its action underway
			// (a start in flight since), and its text would ask what the CLI
			// now refuses; the next pass gives what still stands.
			case "task.notice": {
				const now = this.#taskRows(event.task.id, "leader");
				const underway = this.#underway(event.task.id);
				// A one-off is off the ledger once given: it never goes stale
				// (`KindRule.stale`).
				return (
					event.conditions.length > 0 &&
					event.conditions.every(
						(given) =>
							STANDING_KINDS[given.kind].stale === false ||
							(!underway.has(given.kind) &&
								now.some(
									(one) =>
										sameCondition(one, given) &&
										one.board === undefined &&
										one.answered === undefined,
								)),
					)
				);
			}
			default: {
				// A state: while every row it says still stands.
				if (isState(event)) {
					const now = this.#store().standings();
					return event.conditions.every((given) =>
						now.some((one) => sameCondition(one, given)),
					);
				}
				if (isScreening(event)) {
					const one = this.#store().escalation(event.escalationId);
					return one !== undefined && escalationState(one) === "screening";
				}
				if (isQuestion(event))
					return this.#taskRows(event.task.id, "leader").some(
						(one) =>
							one.kind === "question" &&
							one.board === undefined &&
							one.answered === undefined,
					);
				return true;
			}
		}
	}

	/**
	 * An event handed over, dropped as stale from a fork's queue or hold
	 * before a leader took it up: the rows it said that still stand get
	 * back the saying counted for it (`standingsTakenBack`), so the next
	 * pass says them as they are now, and they run out only on sayings a
	 * leader had. A one-off it said (off the ledger once said) goes back on
	 * it, to be said with what stands then.
	 */
	#droppedStale(event: OrchestratorEvent): void {
		const given = conditionsOf(event);
		if (given.length === 0) return;
		const now = this.#now();
		const before = this.#store().standings();
		const back = [
			...standingsTakenBack(before, given),
			...given
				.filter(
					(one) =>
						STANDING_KINDS[one.kind].stale === false &&
						!before.some((kept) => sameCondition(kept, one)),
				)
				.map((one) => ({ ...one, at: now, given: 0 })),
		];
		if (JSON.stringify(back) === JSON.stringify(before)) return;
		this.#store().setStandings(
			() => true,
			() => back,
		);
		this.ports.log?.(
			`[devhub] ${event.type}: ${given.map((one) => `${one.kind} (${one.subject})`).join(", ")} dropped before a leader saw it: its saying given back`,
		);
	}

	/**
	 * The notices that hold for open task `task` now (`docs/orchestrator.md`,
	 * "Notices to the leader"), from its own facts: the invariant's
	 * (`gate_overdue`, `wait_unrecorded`, `workflow_unmatched`), its start
	 * failure, a deadline passed, and the loop's — no member while it needs
	 * one (`start_member`), the nag answered with nothing changed
	 * (`stalled`). The one-off (`direct_talk`) is recorded when it happens
	 * (`#noticeOnce`).
	 */
	#noticeConditions(
		task: Task,
		/** The loop's facts for it, from which `loopNotice` reads its own. */
		facts: LoopNoticeFacts,
		/** The live agents, by id: its members' questions. */
		live: ReadonlyMap<string, LiveAgent>,
	): readonly Condition[] {
		const subject = taskSubject(task.id);
		const out: Condition[] = [];
		// Its member's question waits for the leader (the loop's `question`
		// gives it, to a turn of its own; twice unanswered, the board).
		for (const agent of agentsTaken(task, this.#store().tasks(), [
			...live.values(),
		])) {
			const ask = agent.question;
			if (ask === undefined) continue;
			out.push({
				subject,
				kind: "question",
				marks: questionRule(agent.id, ask.request),
				text: questionText(agent, ask),
			});
		}
		const breach = this.#ready()
			? this.#invariant.reading.leader.get(task.id)
			: undefined;
		if (breach !== undefined)
			for (const kind of READ_NOTICES) {
				if (!breach.reasons.includes(kind)) continue;
				const marks = JSON.stringify(
					Object.entries(breach.marks)
						.filter(
							([mark]) => mark.startsWith(kind) || mark.startsWith("workflow"),
						)
						.sort(),
				);
				out.push({
					subject,
					kind,
					marks,
					text: [breach.onset, breach.detail]
						.filter((line) => line !== "")
						.join("\n"),
				});
			}
		if (task.startFailure !== undefined)
			out.push({
				subject,
				kind: "start_failed",
				marks: "failing",
				text: `${task.startFailure.verb} が失敗した (${String(task.startFailure.count)} 回続けて): ${task.startFailure.reason}`,
			});
		const deadline = task.deadline?.at;
		if (
			deadline !== undefined &&
			deadline <= this.#now() &&
			task.ephemeral !== true &&
			!this.#quietWorkflow(task.id)
		) {
			const plan = this.plan();
			const remaining = plan.remaining(taskRef(task.id), this.#now());
			const when = (at: number) => new Date(at).toISOString();
			out.push({
				subject,
				kind: "deadline_passed",
				marks: String(deadline),
				text: `%${String(task.id)}「${task.title}」の期限 ${when(deadline)} を過ぎた。残りの作業は見積もりで約 ${String(Math.round(remaining / 3_600_000))} 時間分。task deadline ${String(task.id)} <日時> で期限を延ばすか、計画を変える (範囲を減らす、分ける)。期限はマスターが決めたもの: 延ばしたことはマスターへの要約に書く。`,
			});
		}
		// A member's escalation waits for the leader's screening (the loop's
		// `screen` gives it, gated or not; held while off or in direct talk).
		for (const one of this.#store().escalationsOf(task.id))
			if (escalationState(one) === "screening")
				out.push({
					subject,
					kind: "screening",
					marks: `!${String(one.id)}`,
					text: `!${String(one.id)}「${one.title}」(${one.kind}) をメンバー (${one.screening?.by ?? "member"}) が上げ、リーダーの審査 (escalation screen ${String(one.id)} …) を待っている`,
				});
		const loop = loopNotice(facts);
		if (loop === "start_member")
			out.push({
				subject,
				kind: "start_member",
				marks: "none",
				text: this.#startMemberText(task),
			});
		else if (loop === "stalled")
			out.push({
				subject,
				kind: "stalled",
				marks: facts.nag!.fingerprint,
				text: injected("stalled", { TASK: String(task.id) }),
			});
		return out;
	}

	/** What `start_member` names: the task, what waits for a member, its cards. */
	#startMemberText(task: Task): string {
		const waiting = [
			...(task.instruction ?? []).map(
				(one) =>
					`- ${one.from === "person" ? "マスター" : "リーダー"}の指示 (メンバーが付けば DevHub が届ける): ${one.text}`,
			),
			...this.#forMember(task.id).map(
				(one) =>
					`- メンバーに届ける知らせ (付けば DevHub が届ける): ${one.text.replace(/^- /u, "")}`,
			),
		];
		return injected("start_member", {
			TASK: String(task.id),
			TITLE: task.title,
			WAITING: waiting.length === 0 ? "" : `\n${waiting.join("\n")}`,
			CARDS:
				this.#loopCards(task).kind === "closed"
					? injected("cards_closed", { ID: String(task.id) })
					: "",
		});
	}

	/**
	 * A one-off notice on task `id` (`direct_talk`): given to
	 * the leader once, at the loop's next pass.
	 */
	#noticeOnce(id: number, kind: StandingKind, text: string): void {
		this.#recordOnce(id, kind, text);
		this.observe();
	}

	/** `#noticeOnce`'s row, written: from within a pass, which says it. */
	#recordOnce(id: number, kind: StandingKind, text: string): void {
		const at = this.#now();
		this.#setTaskRows(id, "leader", (rows) => [
			...rows.filter((one) => !(one.kind === kind && one.given === 0)),
			{ subject: taskSubject(id), kind, marks: String(at), text, at, given: 0 },
		]);
		this.ports.log?.(`[notice] %${String(id)}: ${kind} recorded`);
	}

	/**
	 * Task `task`'s notices after this pass (`noticesNow`), written when they
	 * changed: each condition holding now, with its count when its marks are
	 * the same.
	 */
	#recordNotices(
		task: Task,
		holding: readonly Condition[],
	): readonly Standing[] {
		const before = this.#taskRows(task.id, "leader");
		// At a launch, before the open agents' sessions are read, a member's
		// question may not show yet: its row is kept, so a question still
		// standing keeps its number (as `#watchPermissions` keeps a prompt's).
		const read = this.ports.sessionsRead?.() ?? true;
		const kept = read
			? holding
			: [
					...holding,
					...before.filter(
						(one) =>
							one.kind === "question" &&
							!holding.some((each) => sameCondition(each, one)),
					),
				];
		const next = standingsNow(before, kept, this.#now());
		if (JSON.stringify(next) !== JSON.stringify(before))
			this.#setTaskRows(task.id, "leader", () => next);
		return next;
	}

	/**
	 * The notices of task `task` whose leader action is underway now: what
	 * they ask is refused while it is (`startRefusal`: a start in flight —
	 * no second start, so neither `start_member` nor `start_failed`). They
	 * stand, their turns kept, and are neither given nor raised until it is
	 * over; then they are, as they are then.
	 */
	#underway(task: number): ReadonlySet<StandingKind> {
		return this.startRefusal(task) === undefined
			? new Set()
			: new Set<StandingKind>(["start_member", "start_failed"]);
	}

	/** Task `id`'s rows to its member waiting for it (`deliver`). */
	#forMember(id: number): readonly Standing[] {
		return standingsDue(this.#taskRows(id, "member"), "member");
	}

	/** Task `id`'s rows of the ledger to `to` (`model/standing.ts`). */
	#taskRows(id: number, to: "leader" | "member"): readonly Standing[] {
		return taskStandings(this.#store().standings(), id).filter(
			(one) => STANDING_KINDS[one.kind].to === to,
		);
	}

	/** Task `id`'s rows to `to`, replaced by what `change` makes of them. */
	#setTaskRows(
		id: number,
		to: "leader" | "member",
		change: (rows: readonly Standing[]) => readonly Standing[],
	): void {
		const subject = taskSubject(id);
		this.#store().setStandings(
			(one) => one.subject === subject && STANDING_KINDS[one.kind].to === to,
			change,
		);
	}

	/**
	 * The ledger's rows on the person's board (`onBoard`), about `subject`
	 * or any, the oldest first.
	 */
	#boardRows(subject?: string): readonly BoardRow[] {
		return this.#store()
			.standings()
			.filter(onBoard)
			.filter((one) => subject === undefined || one.subject === subject)
			.sort((a, b) => a.board - b.board);
	}

	/** Board row `row` as the board carries it, with its live prompt (`rowWire`). */
	#boardWire(row: BoardRow): EscalationWire {
		return rowWire(row, this.#promptView(row));
	}

	/**
	 * What prompt row `row` shows of its live prompt (`BoardPrompt`): a
	 * permission prompt's choices, the deny that takes words recommended; a
	 * member's question in full, its options the question's, why it is on
	 * the board (`Standing.note`). Undefined: no prompt's row, or its
	 * prompt gone since the pass (the next one takes the row off).
	 */
	#promptView(row: BoardRow): BoardPrompt | undefined {
		const about = promptOf(row);
		if (about === undefined) return undefined;
		const agent = this.ports.agents().find((one) => one.id === about.agentId);
		if (row.kind === "permission") {
			const ask = agent?.permission;
			if (ask?.request !== about.request) return undefined;
			const deny =
				ask.choices.find((one) => one.tone === "deny" && one.takesText) ??
				ask.choices.find((one) => one.tone === "deny");
			return {
				agentId: about.agentId,
				options: ask.choices.map((one) => one.label),
				recommendation: {
					text:
						deny === undefined
							? "内容を読んで選ぶ (DevHub は勧めない)"
							: `迷うなら「${deny.label}」(エージェントは別の方法を探すか、また聞く)`,
					...(deny === undefined ? {} : { option: deny.label }),
					reversible: true,
					undo: "拒否ならエージェントがもう一度聞ける",
				},
			};
		}
		const ask = row.kind === "question" ? agent?.question : undefined;
		const subject = parseSubject(row.subject);
		const task =
			subject?.kind === "task" ? this.#store().task(subject.id) : undefined;
		if (agent === undefined || ask?.request !== about.request || !task)
			return undefined;
		const single =
			ask.questions.length === 1 && !ask.questions[0]!.multiSelect
				? ask.questions[0]
				: undefined;
		const options = (single?.options ?? [])
			.map((one) => one.label)
			.slice(0, OPTIONS_MAX);
		return {
			agentId: agent.id,
			title:
				`${agent.name} の質問: ${ask.questions[0]?.header ?? "質問"}`.slice(
					0,
					TITLE_LIMIT,
				),
			markdown: [
				`%${String(task.id)}「${task.title}」のメンバー **${agent.name}** (agent=${shortId(agent.id)}) が質問して待っている。`,
				...(row.note === undefined ? [] : [`リーダーから: ${row.note}`]),
				questionWords(ask),
				`## 答え方`,
				single === undefined
					? "書いて送ると、その文がどの質問にもそのまま答えとして届く。"
					: `選択肢を押すとその答えが届く。${single.allowsOther ? "書いて送ると、その文が自由記述の答えとして届く。" : ""}`,
			].join("\n\n"),
			options,
			// DevHub does not judge the question: its "yes" is the member's
			// first option, said as such.
			recommendation: {
				text:
					options[0] === undefined
						? "メンバーの質問に答える (答えはメンバーの質問にそのまま届く)"
						: `メンバーが最初に挙げた案「${options[0]}」(DevHub の判断ではない)`,
				...(options[0] === undefined ? {} : { option: options[0] }),
				reversible: true,
				undo: "メンバーに伝え直せる",
			},
		};
	}

	/**
	 * Everything on the person's board, by its number: the open escalations
	 * and the ledger's rows to the person (`escalation list`).
	 */
	board(): readonly EscalationWire[] {
		return [
			...this.#store().escalations().map(escalationWire),
			...this.#boardRows().map((one) => this.#boardWire(one)),
		].sort((a, b) => a.id - b.id);
	}

	/** The ledger's rows of `kind`, about whatever subject. */
	#rows(kind: StandingKind): readonly Standing[] {
		return this.#store()
			.standings()
			.filter((one) => one.kind === kind);
	}

	/**
	 * Rule `kind`'s rows within `scope` once it found `holding` there
	 * (`standingsNow`); those due now are returned, for the caller to say
	 * (`#say`): under their limit, and not in a line that waits to go.
	 */
	#reconcile(
		kind: StandingKind,
		holding: readonly Condition[],
		scope: (one: Standing) => boolean = () => true,
	): readonly Standing[] {
		const select = (one: Standing) => one.kind === kind && scope(one);
		const before = this.#store().standings().filter(select);
		const rows = standingsNow(before, holding, this.#now());
		this.#store().setStandings(select, () => rows);
		const queued = this.events.held().flatMap(conditionsOf);
		return standingsDue(rows, STANDING_KINDS[kind].via).filter(
			(one) => !queued.some((each) => sameCondition(each, one)),
		);
	}

	/**
	 * Say `rows` of the ledger by `event`, which carries them
	 * (`conditions`): counted as said once it is handed to the leader
	 * (`#deliveredRead`), never before. Held (off), it is a line that waits,
	 * and its rows are not due meanwhile (`#reconcile`). A line nobody would
	 * take (no leader, filtered out) is not dispatched (`takes`): nothing
	 * counted, and a pass once it can be says it.
	 * Only while they are due still: as the rule found them, not queued.
	 */
	#say(rows: readonly Standing[], event: OrchestratorEvent): void {
		if (rows.length === 0) return;
		// A store write runs a pass of its own (the rule's own write among
		// them): rows a pass in between said, or queued, are not said again.
		const stored = this.#store().standings();
		const queued = this.events.held().flatMap(conditionsOf);
		const still = (row: Standing) =>
			stored.some(
				(one) => sameCondition(one, row) && one.given === row.given,
			) && !queued.some((one) => sameCondition(one, row));
		if (!rows.every(still) || !this.events.takes(event)) return;
		this.events.dispatch(event);
	}

	/** The ledger's rows of `kind`, replaced by what `change` makes of them. */
	#setRows(
		kind: StandingKind,
		change: (rows: readonly Standing[]) => readonly Standing[],
	): void {
		this.#store().setStandings((one) => one.kind === kind, change);
	}

	/** Task `task`'s notices due now (`noticesDue`), but those underway. */
	#noticesDue(task: Task, notices: readonly Standing[]): readonly Standing[] {
		const underway = this.#underway(task.id);
		return standingsDue(notices, "notice").filter(
			(one) => !underway.has(one.kind),
		);
	}

	/**
	 * The loop's `notify`: task `task`'s due notices in one leader turn
	 * (`task.notice`), each counted as given once the turn was accepted; a
	 * retry says it is the second time.
	 */
	#notify(task: Task): void {
		const due = this.#noticesDue(task, this.#taskRows(task.id, "leader"));
		if (due.length === 0) return;
		const text = due
			.map((one) =>
				injected("leader_notice", {
					TASK: String(task.id),
					TITLE: task.title,
					KIND: `${one.kind} (${STANDING_KINDS[one.kind].title})`,
					WHAT: one.text,
					AGAIN: one.given > 0 ? injected("notice_again") : "",
				}),
			)
			.join("\n\n");
		const sent = this.events.turn({
			type: "task.notice",
			task: { id: task.id, title: task.title },
			text,
			conditions: due.map(conditionOf),
		});
		if (!sent) return;
		this.ports.log?.(
			`[notice] %${String(task.id)}: ${due.map((one) => `${one.kind}${one.given > 0 ? " (again)" : ""}`).join(", ")} given to the leader`,
		);
	}

	/**
	 * The notices of task `task` the leader's turns did not settle
	 * (`standingsExhausted`; no leader turn about it runs): each turned to
	 * the person — on the board under its number as DevHub's alarm on the
	 * task, with its condition and the two turns (almost always a DevHub
	 * bug or a design error) — standing while it holds. A member's question
	 * goes there as the question it is (`#forwardExhausted`).
	 */
	#raiseExhausted(task: Task): void {
		const underway = this.#underway(task.id);
		const exhausted = standingsExhausted(
			this.#taskRows(task.id, "leader"),
		).filter((one) => !underway.has(one.kind));
		for (const notice of exhausted) {
			if (STANDING_KINDS[notice.kind].then === "forward") {
				this.#forwardExhausted(task, notice);
				continue;
			}
			this.#store().toBoard((one) => sameCondition(one, notice));
			this.ports.log?.(
				`[notice] %${String(task.id)}: ${notice.kind} not settled by the leader's turns: on the board`,
			);
		}
	}

	/**
	 * A member's question the leader's turns did not answer (`question`,
	 * exhausted; no leader turn about its task runs): its row onto the
	 * board, by DevHub.
	 */
	#forwardExhausted(task: Task, notice: Standing): void {
		const found = this.#questionOf(task, notice.marks);
		// The notice is read off the live questions this same pass.
		if (found === undefined) {
			this.#anomaly({
				kind: "question_lost",
				subject: `%${String(task.id)} ${notice.marks}`,
				taskId: task.id,
				what: `%${String(task.id)} のメンバーの質問の通知 (${notice.marks}) が待っている質問を指していない`,
				evidence: [`通知: ${notice.text}`],
				did: "ボードには回していない",
			});
			return;
		}
		this.#forwardQuestion(
			found.agent,
			task,
			found.ask,
			`リーダーに ${String(notice.given)} 回送ったが答えがなかった: DevHub がマスターに回した`,
		);
		this.ports.log?.(
			`[devhub] ${notice.marks}: sent to the leader ${String(notice.given)} times and not answered: forwarded to the board`,
		);
	}

	/**
	 * The leader as a member's question finds it: listed (`live`); assigned
	 * and not listed yet since DevHub started or since it was assigned
	 * (`starting`: the question waits for it); none assigned, or listed and
	 * gone since (`gone`: the board takes the question).
	 */
	#leaderReach(): "live" | "starting" | "gone" {
		const leader = this.#store().orchestratorAgentId;
		if (leader === undefined) return "gone";
		if (this.ports.agents().some((one) => one.id === leader)) return "live";
		return this.#leaderListed === leader ? "gone" : "starting";
	}

	/**
	 * The leader last seen listed (`#pass`): one not listed since is gone
	 * only once it was (`#leaderReach`). In memory: after a restart, the
	 * leader is waited for until it is listed.
	 */
	#leaderListed: string | undefined;

	/**
	 * Whether a `question` notice of `notices` is due for the loop (not on
	 * the board), and no leader still starting. One a leader turn about the
	 * task has now waits for it (`loopStep`).
	 */
	#questionDue(notices: readonly Standing[]): boolean {
		if (this.#leaderReach() === "starting") return false;
		return standingsDue(notices, "question").length > 0;
	}

	/**
	 * `agentId`'s transcript, just before the problem, appended to what
	 * `about` names (`add`: an alarm's row) once read.
	 * Not read: said so in it, never left silent.
	 */
	#attachTranscript(
		agentId: string,
		about: string,
		add: (text: string) => void,
	): void {
		const read = this.ports.transcript;
		const who = `agent=${shortId(agentId)}`;
		const append = (text: string): void => {
			try {
				add(text);
				this.publish();
			} catch (error: unknown) {
				this.ports.log?.(
					`[devhub] ${about}: its transcript could not be added: ${describeFailure(error)}`,
				);
			}
		};
		if (read === undefined) return;
		void Promise.resolve()
			.then(() => read(agentId))
			.then(
				(text) => {
					append(
						text === undefined
							? `\n\n(${who} のトランスクリプトは読めなかった)`
							: transcriptSection(who, text),
					);
				},
				(error: unknown) => {
					append(
						`\n\n(${who} のトランスクリプトを読めなかった: ${describeFailure(error)})`,
					);
				},
			);
	}

	/** The done Workspaces DevHub will not close by itself, and why (`AutoCloser`). */
	#tidy: Readonly<Record<string, string>> = {};

	/**
	 * The open agents that are a task's work and could not be put under
	 * management (`AppController.adoptTaskAgents`), with why: on the board
	 * for their rows (`agentStates`' needsAction) for as long as it fails,
	 * gone once it is done or no longer tried.
	 */
	readonly #adoptFailures = new Map<string, string>();

	/**
	 * Putting `agentId` under management failed (`why`): kept for its row.
	 * Whether it is new — not failing at the last try — for the caller to
	 * say once a failure, in the log and `orchestrator events`.
	 */
	adoptionFailed(agentId: string, why: string): boolean {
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
	adoptionDone(agentId: string): void {
		if (this.#adoptFailures.delete(agentId)) this.publish();
	}

	/** The 要整理 reasons changed: on the board, for their rows. */
	setTidy(reasons: ReadonlyMap<string, string>): void {
		this.#tidy = Object.fromEntries(reasons);
		this.publish();
	}

	/** A line of DevHub's own for `orchestrator events` (a Workspace auto-closed). */
	noteLine(type: string, line: string, event: Record<string, unknown>): void {
		this.#note({ type, line, event });
		this.ports.log?.(line);
		this.publish();
	}

	/** A line of DevHub's own in `orchestrator events`, beside the events. */
	#note(note: {
		type: string;
		line: string;
		event: Record<string, unknown>;
	}): void {
		this.#modeNotes.push({
			seq: 0,
			at: this.#now(),
			type: note.type,
			fate: "noted",
			line: note.line,
			event: note.event,
		});
		if (this.#modeNotes.length > 20) this.#modeNotes.shift();
	}

	#staleForFork(
		events: readonly OrchestratorEvent[],
		queuedAt = Number.POSITIVE_INFINITY,
	): boolean {
		if (events.length === 0) return false;
		return events.every((event) => {
			if (
				handledWhileQueued(event, queuedAt, (key) => this.#handledAt.get(key))
			)
				return true;
			if (isHumanInput(event)) return false;
			return !this.#relevant(event);
		});
	}

	/**
	 * The person handed `agentId` over to the orchestrator from DevHub's
	 * window (the row menu's Manage with Orchestrator, `Cmd+Q Shift+M`): the
	 * orchestrator is told, as a message of its own (`human.manage_agent`),
	 * with what it needs to adopt the agent — its name, Workspace and
	 * `branch`, its status, the task it is bound to, the person's last
	 * message to it. Not for `agent manage` (the orchestrator's own word)
	 * and never about the orchestrator itself. Called once the flag has
	 * moved.
	 */
	async handedOver(agentId: string, branch?: string): Promise<void> {
		if (agentId === this.#store().orchestratorAgentId) return;
		const agent = this.ports
			.invariant?.()
			.agents.find((one) => one.id === agentId);
		const live = this.ports.agents().find((one) => one.id === agentId);
		if (agent === undefined && live === undefined) return;
		const task = this.#taskOf(agentId);
		const message = await Promise.resolve(
			this.ports.personMessage?.(agentId),
		).catch(() => undefined);
		const request = message?.text?.trim();
		const status = agent ?? live!;
		this.#personActs += 1;
		this.events.dispatch({
			type: "human.manage_agent",
			agent: { id: agentId, name: agent?.name ?? live!.name },
			ws: agent?.ws ?? live!.workspaceLabel,
			...(branch === undefined ? {} : { branch }),
			status: status.stopping ? "stopping" : status.status,
			...(task === undefined
				? {}
				: { task: { id: task.id, title: task.title } }),
			...(request === undefined || request.length === 0 ? {} : { request }),
		});
	}

	/**
	 * DevHub's version against the one the leader last started on: changed,
	 * the leader is told (from, to) and closes the 「DevHub への要望:」 the
	 * new version settled. The first start on record tells nothing.
	 */
	#upgraded(): { readonly from: string; readonly to: string } | undefined {
		const to = this.ports.devhubVersion?.();
		if (to === undefined) return undefined;
		const from = this.#store().devhubVersion;
		this.#store().setDevhubVersion(to);
		return from === undefined || from === to ? undefined : { from, to };
	}

	get orchestratorAgentId(): string | undefined {
		const id = this.#store().orchestratorAgentId;
		return id !== undefined && this.ports.agents().some((one) => one.id === id)
			? id
			: undefined;
	}

	// --- the mode: full, saving, off --------------------------------------------

	get mode(): OrchestratorMode {
		return this.#mode.mode;
	}

	/** Why saving is in force, when the usage readout switched it on. */
	get autoSaving(): UsageOver | undefined {
		return this.#mode.auto;
	}

	/**
	 * The person chose `mode` (the board, the palette, `orchestrator mode`).
	 * How many held lines went out, turning it on.
	 */
	setMode(mode: OrchestratorMode): number {
		this.#autoOffAt = undefined;
		const changes = this.#mode.choose(mode, this.#over());
		const delivered = this.#apply(changes);
		// The note goes with the person's choice, whatever it changed.
		if (changes.length === 0) this.publish();
		return delivered;
	}

	/**
	 * The machine woke: a nightly switch whose hour passed in its sleep is
	 * made now, if the window still holds.
	 */
	wake(): void {
		this.#checkAutoOff();
	}

	/** When the nightly switch turned it off (still off), and the next. */
	get autoOff(): { readonly at?: number; readonly nextAt?: number } {
		const next =
			this.#mode.mode === "off"
				? undefined
				: nextAutoOffAt(this.ports.settings().auto_off, this.#now());
		return {
			...(this.#autoOffAt === undefined || this.#mode.mode !== "off"
				? {}
				: { at: this.#autoOffAt }),
			...(next === undefined ? {} : { nextAt: next }),
		};
	}

	/**
	 * The nightly switch (`[orchestrator.auto_off]`): at an hour on the hour
	 * in the window, a mode that is not off goes off, by the same path as
	 * the person choosing off. Each hour once: turned on again after it, it
	 * stays on until the next hour. Never on.
	 */
	#checkAutoOff(): void {
		const now = this.#now();
		const slot = autoOffDue(this.ports.settings().auto_off, now);
		if (slot !== undefined && slot !== this.#autoOffSlot) {
			this.#autoOffSlot = slot;
			const change = this.#mode.switchOff(slot);
			if (change !== undefined) {
				this.#autoOffAt = slot;
				const from = change.from;
				this.#apply([change]);
				const window = this.ports.settings().auto_off;
				this.#modeNotes.push({
					seq: 0,
					at: now,
					type: "mode.auto_off",
					fate: "noted",
					line: `[mode.auto_off] ${clockAt(slot, now)} に夜間の自動 Off (auto_off ${window.from}–${window.until}): ${from} → off。次に入れるのは人`,
					event: { type: "mode.auto_off", from, at: slot },
				});
				if (this.#modeNotes.length > 20) this.#modeNotes.shift();
			}
		}
		this.#armAutoOff();
	}

	#armAutoOff(): void {
		this.#autoOffTimer?.cancel();
		this.#autoOffTimer = undefined;
		const setTimer = this.ports.setTimer;
		const next = nextAutoOffAt(this.ports.settings().auto_off, this.#now());
		if (setTimer === undefined || next === undefined) return;
		// A timer late from a sleep is caught at the wake (`wake`), or here.
		this.#autoOffTimer = setTimer(Math.max(1_000, next - this.#now()), () => {
			this.#autoOffTimer = undefined;
			this.#checkAutoOff();
		});
	}

	// --- tasks ---------------------------------------------------------------------

	/** The plan as the file holds it now (`model/plan.ts`). */
	plan(): Plan {
		return planOf(this.#store().file, this.#ownership);
	}

	/**
	 * What the gate rule reads (`Plan.gateRefusal`): each task's cards, as
	 * GitHub was last read (`#cardsOf`).
	 */
	readonly #ownership: Ownership = {
		gateRule: () => this.ports.gateRule?.() !== false,
		cards: (id) => {
			const task = this.#store().task(id);
			if (task === undefined) return undefined;
			const cards = this.#cardsOf(task);
			return {
				cardKeys: cards.tree.cards,
				unread: cards.tree.roots.filter(
					(key) => cards.classes.get(key) === undefined,
				),
				state: cards.state,
			};
		},
	};

	/**
	 * What one reading of the items gives every task's cards: the items by key, and a memo of each task's cards, made again when
	 * the items or the lane settings change.
	 */
	#reading(): {
		readonly byKey: ReadonlyMap<string, ItemFacts> | undefined;
		readonly memo: WeakMap<object, CardsReading>;
	} {
		const items =
			this.#items ??
			(this.#onDemandFacts.length > 0 ? this.#onDemandFacts : undefined);
		const github = this.ports.settings().github;
		const known = this.#readingOf;
		if (
			known !== undefined &&
			known.items === items &&
			known.workflows === github.workflows &&
			known.projects === github.projects
		)
			return known;
		this.#readingOf = {
			items,
			workflows: github.workflows,
			projects: github.projects,
			byKey: items === undefined ? undefined : itemsByKey(items),
			memo: new WeakMap(),
		};
		return this.#readingOf;
	}

	#readingOf:
		| {
				readonly items: readonly ItemFacts[] | undefined;
				readonly workflows: unknown;
				readonly projects: unknown;
				readonly byKey: ReadonlyMap<string, ItemFacts> | undefined;
				readonly memo: WeakMap<object, CardsReading>;
		  }
		| undefined;

	/**
	 * Task `task`'s cards (`model/cardTree.ts`): its tree and lane set, each
	 * card's class as last read (undefined: not read), and its standing
	 * from them (`cardsStateOf`). The one reading every rule uses: the
	 * task's state, the gate rule, the start-time lane refusal, the nudges.
	 */
	#cardsOf(
		task: Pick<Task, "issue" | "pulls"> &
			Partial<Pick<Task, "approvals" | "premiseRev" | "metWaits">>,
	): CardsReading {
		const reading = this.#reading();
		const known = reading.memo.get(task);
		if (known !== undefined) return known;
		const tree = cardTreeOf(task.issue, task.pulls);
		const byKey = reading.byKey;
		const controller = controllingIssue(task);
		const issue = controller === undefined ? undefined : byKey?.get(controller);
		const workflow = this.#readWorkflow(task, issue);
		// Only the roots are judged: a pull request under an Issue has no class.
		const classes = new Map<string, CardClass | undefined>();
		for (const key of tree.roots)
			classes.set(
				key,
				byKey === undefined ? undefined : cardClassOf(laneItem(byKey, key)),
			);
		// A pull request under an Issue has no class, but an open one under a
		// closed Issue is said (`pr_under_closed_issue`).
		const orphans =
			byKey === undefined
				? []
				: openPrsUnderClosedIssues(tree, (key) => laneItem(byKey, key)?.state);
		const cards = {
			tree,
			classes,
			state:
				workflow === undefined
					? cardsStateOf([...classes.values()])
					: this.#workflowCardsState(workflow, issue!),
			orphans,
			workflow,
		};
		reading.memo.set(task, cards);
		return cards;
	}

	#readWorkflow(
		task: Pick<Task, "issue" | "pulls" | "metWaits"> &
			Partial<Pick<Task, "approvals" | "premiseRev">>,
		issue: ItemFacts | undefined,
		into?: string,
	): TaskWorkflow | undefined {
		if (issue === undefined || issue.item.url === undefined) return undefined;
		const github = this.ports.settings().github;
		const workflows = github.workflows;
		if (workflows === undefined) return undefined;
		// Its Project's workflow, else the configured default one (for an
		// Issue on no Project with a workflow), else none: its work is free.
		const onBoards = github.projects.filter(
			(project) =>
				Object.keys(workflows).some((key) => sameProject(key, project)) &&
				(issue.projects.some((one) => sameProject(one.project, project)) ||
					(into !== undefined && sameProject(into, project))),
		);
		const candidates =
			onBoards.length > 0
				? onBoards
				: github.default_workflow === undefined
					? []
					: [github.default_workflow];
		for (const project of candidates) {
			const board = issue.projects.find((one) =>
				sameProject(one.project, project),
			);
			const workflow = Object.entries(workflows).find(([key]) =>
				sameProject(key, project),
			);
			if (workflow === undefined) continue;
			const [, states] = workflow;
			const byKey = this.#reading().byKey;
			const pullKey = task.pulls
				.map(cardKeyOf)
				.find((key) => key !== undefined && isPullKey(key));
			const pull =
				pullKey === undefined ? undefined : byKey?.get(pullKey)?.pull;
			const facts: WorkflowFacts = {
				"issue.state": issue.state,
				"issue.lane": board?.lane ?? "",
				"issue.assigned":
					issue.assignedToMe || (issue.assignees?.length ?? 0) > 0,
				"issue.assigned_to_me": issue.assignedToMe,
				"pull.exists": pullKey !== undefined,
				"pull.state": pullKey === undefined ? "" : pull?.state,
				"pull.base": pull?.base,
				"pull.head_branch": pull?.headBranch,
				"pull.authored_by_me": pull?.authoredByMe,
				"pull.review": pull?.review,
				"pull.checks": pull?.checks,
				"pull.comments": pull?.commentMarkers,
				"wait.met": task.metWaits ?? [],
			};
			// A state's `approval`: the step proceeded (「すすめてよい」 on its
			// proceed, its premise checked then). Entering is gated; staying is
			// not: what moves after (a new head) never sends it back. Leaving
			// consumes it (`approvalsAfterReading`, in the pass).
			const approved = (step: string): boolean =>
				task.approvals?.[step] !== undefined;
			const url = issue.item.url;
			const signature = JSON.stringify([
				project,
				states,
				facts,
				pull?.head,
				task.approvals ?? {},
				task.premiseRev,
			]);
			let reading = readWorkflow(states, facts, approved);
			const previous = this.#workflowChoices.get(url);
			if (reading.kind === "ambiguous" && previous?.signature === signature) {
				const selected = reading.candidates.find(
					(one) => one.name === previous.name,
				);
				if (selected !== undefined)
					reading = { kind: "matched", state: selected };
			}
			return {
				project,
				reading,
				facts,
				states,
				url,
				signature,
				onProject: board !== undefined,
				approved,
				placement: {
					lane: board?.lane ?? null,
					assignees: (issue.assignees ?? [])
						.map((one) => one.toLowerCase())
						.sort(),
				},
			};
		}
		return undefined;
	}

	#workflowCardsState(workflow: TaskWorkflow, issue: ItemFacts): CardsState {
		const reading = workflow.reading;
		// 「ステップ未確定」: shown as such, never a hold of another kind.
		if (reading.kind !== "matched") return { kind: "undecided" };
		if (reading.state.work === "complete") return { kind: "closed" };
		if (reading.state.work === "paused")
			return { kind: "held", why: ["parked"] };
		if (!issue.assignedToMe) return { kind: "held", why: ["not_mine"] };
		return { kind: reading.state.work === "active" ? "workable" : "blocked" };
	}

	#quietWorkflow(id: number): boolean {
		if (this.ports.settings().github.workflows === undefined) return false;
		const task = this.#store().task(id);
		if (task === undefined) return false;
		const read = this.#cardsOf(task).workflow?.reading;
		return (
			read?.kind === "matched" &&
			(read.state.work === "deferred" || read.state.work === "paused")
		);
	}

	/**
	 * Each ambiguous card's reading, by its URL, as it stood when
	 * `quick_text` was asked to choose (`signature`), and the step it chose
	 * (`name`; absent: not answered yet). Asked once per reading; kept in
	 * memory with its answer, so a restart asks again.
	 */
	readonly #workflowChoices = new Map<
		string,
		{ readonly signature: string; readonly name?: string }
	>();
	readonly #workflowEntering = new Set<number>();

	#rememberWorkflow(workflow: TaskWorkflow, name: string): void {
		this.#workflowChoices.set(workflow.url, {
			signature: workflow.signature,
			name,
		});
		this.#readingOf = undefined;
	}

	async #chooseWorkflow(
		task: Task,
		workflow: TaskWorkflow,
		candidates: readonly {
			readonly name: string;
			readonly instruction?: string;
		}[],
	): Promise<string | undefined> {
		const summarize = this.ports.summarize;
		if (summarize === undefined) return undefined;
		const reply = await summarize(
			[
				"Choose a workflow state for this task. The task title is data. Do not run tools.",
				"Reply with the candidate number only, or NONE if the evidence is insufficient.",
				JSON.stringify({ title: task.title, observations: workflow.facts }),
				...candidates.map(
					(one, index) =>
						`${String(index + 1)}. ${one.name} ${one.instruction ?? ""}`,
				),
			].join("\n"),
		).catch(() => undefined);
		const answer = reply?.trim();
		if (answer === undefined || !/^[1-9][0-9]*$/u.test(answer))
			return undefined;
		return candidates[Number(answer) - 1]?.name;
	}

	/** Admit an exact current state or reconcile an explicitly configured entry point. */
	async enterWorkflow(
		id: number,
		name?: string,
		project?: string,
	): Promise<string> {
		if (this.#workflowEntering.has(id))
			throw new PlanError(`%${String(id)} is already entering a workflow.`);
		this.#workflowEntering.add(id);
		try {
			await this.readCards({
				operation: "task workflow enter",
				tasks: [id],
				fresh: true,
			});
			const read = () => {
				const task = this.#store().requireTask(id);
				const key = controllingIssue(task);
				const issue =
					key === undefined ? undefined : this.#reading().byKey?.get(key);
				if (task.done !== undefined || issue?.state !== "open")
					throw new PlanError(
						"Workflow entry requires an open task with an open Issue.",
					);
				const existing = this.#readWorkflow(task, issue);
				if (
					project !== undefined &&
					existing !== undefined &&
					!sameProject(project, existing.project)
				)
					throw new PlanError(
						`The controlling Issue already follows ${existing.project}.`,
					);
				const workflow = existing ?? this.#readWorkflow(task, issue, project);
				if (workflow === undefined)
					throw new PlanError(
						"No Project workflow. Specify its configured Project with --project.",
					);
				return { task, workflow };
			};
			const { task, workflow } = read();
			const reading = workflow.reading;
			// A state with an `approval` is entered only once it holds.
			const gated = workflow.states.find(
				(one) =>
					one.name === name &&
					one.approval !== undefined &&
					workflow.approved(one.approval) !== true,
			);
			if (gated !== undefined)
				throw new PlanError(
					`%${String(id)} cannot enter "${gated.name}" yet: it needs the person's proceed to the step "${gated.approval!}" (approval = "${gated.approval!}"). Have the member ask for it (escalation new --kind proceed --step ${gated.approval!}, with its evidence); the person's 「${PROCEED_YES}」 lets the task enter it.`,
				);
			if (
				workflow.onProject &&
				reading.kind === "matched" &&
				(name === undefined || reading.state.name === name)
			)
				return reading.state.name;
			const existing = readWorkflow(
				workflow.states,
				workflow.facts,
				workflow.approved,
			);
			const matching =
				workflow.onProject && existing.kind === "ambiguous"
					? existing.candidates
					: [];
			const entries = workflowEntries(
				workflow.states,
				workflow.facts,
				workflow.approved,
			);
			const candidates = matching.length === 0 ? entries : matching;
			const chosen =
				name ??
				(candidates.length === 1
					? candidates[0]?.name
					: candidates.length > 1
						? await this.#chooseWorkflow(task, workflow, candidates)
						: undefined);
			if (chosen === undefined)
				throw new PlanError(
					`No workflow state was selected. Candidates: ${candidates.map((one) => one.name).join(", ") || "none"}.`,
				);
			if (name === undefined && candidates.length > 1) {
				await this.readCards({
					operation: "task workflow enter",
					tasks: [id],
					fresh: true,
				});
				if (read().workflow.signature !== workflow.signature)
					throw new PlanError(
						"The Issue changed while choosing its workflow state. Read it again.",
					);
			}
			if (matching.some((one) => one.name === chosen)) {
				this.#rememberWorkflow(workflow, chosen);
				this.observe();
				return chosen;
			}
			const planned = entries.find((one) => one.name === chosen);
			if (planned === undefined)
				throw new PlanError(
					`"${chosen}" is neither a matching state nor an eligible entry point.`,
				);
			const enter = this.ports.changeWorkflowPlacement;
			if (enter === undefined)
				throw new Error("GitHub Project entry is unavailable.");
			await enter(workflow.url, workflow.project, {
				kind: "entry",
				entry: planned.entry,
				expected: workflow.placement,
				onProject: workflow.onProject,
			});
			await this.readCards({
				operation: "task workflow enter",
				tasks: [id],
				fresh: true,
			});
			this.observe();
			const observed = this.#cardsOf(this.#store().requireTask(id)).workflow
				?.reading;
			if (observed?.kind === "matched" && observed.state.name === chosen)
				return chosen;
			throw new PlanError(
				"GitHub accepted the entry changes, but the expected state has not been observed.",
			);
		} finally {
			this.#workflowEntering.delete(id);
		}
	}

	/** The tasks the store holds: the open ones, and a done one an open node still reads. */
	tasks(): readonly Task[] {
		return this.#store().tasks();
	}

	/** Each task as `--tell` carries it, read off one board moment. */
	taskWires(): readonly TaskWire[] {
		const moment = this.#moment();
		return this.tasks().map((task) => this.taskWire(task, moment));
	}

	task(id: number): Task | undefined {
		return this.#store().task(id);
	}

	requireTask(id: number): Task {
		return this.#store().requireTask(id);
	}

	/** The open task an agent is bound to. */
	taskOfAgent(agentId: string): Task | undefined {
		return this.#taskOf(agentId);
	}

	/**
	 * How many handlers may run at once now (saving runs fewer). Saving cuts
	 * work, never what the master waits on: the person's own words and a
	 * worker's escalation to screen (on no board until a leader passes it)
	 * get full's cap in saving too.
	 */
	#forkCap(events: readonly OrchestratorEvent[] = []): number {
		if (this.#mode.mode !== "saving") return FORK_CAP;
		return events.some((event) => isHumanInput(event) || isScreening(event))
			? FORK_CAP
			: SAVING_FORK_CAP;
	}

	/** The slot limit now: `max_running`, at most `SAVING_MAX_RUNNING` unless full. */
	#slotLimit(): number {
		const max = this.ports.settings().max_running;
		return this.#mode.mode === "full" ? max : Math.min(SAVING_MAX_RUNNING, max);
	}

	/**
	 * The person pinned task `id`, or took the pin off (`Task.pinned`): its
	 * deliveries and its start go as in full whatever the mode, past every
	 * cap, and count toward them. Looked at again at once: what was held
	 * for it goes now.
	 */
	setPinned(id: number, pinned: boolean): void {
		this.#store().setPinned(id, pinned);
		this.ports.log?.(
			`[run.pin] %${String(id)}: ${pinned ? "pinned" : "unpinned"}`,
		);
		this.observe();
	}

	/** Whether any open task is pinned. */
	#anyPinned(): boolean {
		return this.#store()
			.tasks()
			.some((one) => one.done === undefined && one.pinned === true);
	}

	/** Whether task `id` is open and pinned (`Task.pinned`). */
	#pinned(id: number): boolean {
		return this.#store().task(id)?.pinned === true;
	}

	/** Whether a delivery is about a pinned task: the one rule's test. */
	#pinnedEvents(events: readonly OrchestratorEvent[]): boolean {
		// Off with a pin: the plan review and the gates' check go too (the
		// check carries only the gates before pinned tasks, `#readPlan`).
		if (
			this.#mode.mode === "off" &&
			this.#anyPinned() &&
			events.some(
				(one) => one.type === "timer.review_plan" || one.type === "gate.check",
			)
		)
			return true;
		return eventTasks(events).some((id) => this.#pinned(id));
	}

	setPriorityOrder(order: readonly number[]): void {
		this.#store().setPriorityOrder(order);
		this.observe();
	}

	/**
	 * Why a task, as `task new` would make it (or `task edit --scope` would
	 * leave it), has no place in the plan, if it has none: no deadline of its
	 * own nor a task after it that has one (unplaced), or a scope two tasks
	 * that may run at once both change (an unordered overlap). The command
	 * line refuses it with this; DevHub's own (the person's request) is
	 * placed by the orchestrator afterwards.
	 */
	placementProblem(request: {
		readonly id?: number;
		readonly title?: string;
		readonly scope?: readonly string[];
		readonly after?: readonly NodeRef[];
		readonly before?: readonly NodeRef[];
		readonly deadline?: number;
	}): string | undefined {
		const file = this.#store().file;
		const now = this.#now();
		const id = request.id ?? file.nextTask;
		const scope = request.scope?.map(normalizeScope);
		const tasks: readonly PlanTask[] =
			request.id === undefined
				? [
						...file.tasks,
						{
							id,
							title: request.title ?? "",
							createdAt: now,
							...(scope === undefined || scope.length === 0 ? {} : { scope }),
							...(request.deadline === undefined
								? {}
								: {
										deadline: { at: request.deadline, setAt: now, weight0: 1 },
									}),
						},
					]
				: file.tasks.map((one): PlanTask => {
						if (one.id !== id || scope === undefined) return one;
						const { scope: _old, ...rest } = one;
						return scope.length === 0 ? rest : { ...rest, scope };
					});
		const self = taskRef(id);
		const plan = new Plan({
			tasks,
			gates: file.gates,
			edges: [
				...file.edges,
				...(request.after ?? []).map((from) => ({ from, to: self })),
				...(request.before ?? []).map((to) => ({ from: self, to })),
			],
		});
		if (request.id === undefined && plan.unplaced().includes(id))
			return `it has no place in the plan: no deadline of its own (--deadline <datetime>) and no task after it that has one (--before <task>, a goal or a task before one). Every task is placed when it is made`;
		const conflict = plan
			.scopeConflicts()
			.find((one) => one.a === id || one.b === id);
		if (conflict !== undefined) {
			const other = conflict.a === id ? conflict.b : conflict.a;
			return `its scope (${conflict.scopes.join(", ")}) overlaps %${String(other)}'s, and nothing orders the two: they could run at once on the same paths. Put it after or before that task (--after ${String(other)} / --before ${String(other)}), or change the scope`;
		}
		return undefined;
	}

	/**
	 * A task made. `madeIn`: the handler making it (its delivery key, or
	 * `router`), whose it is until its pass ends (`#madeIn`) — recorded in
	 * the same transaction, so nothing reads the task without its owner.
	 */
	newTask(request: NewPlannedTask, madeIn?: string): Task {
		const store = this.#store();
		return store.transaction(() => {
			const made = store.createTask(request, this.#now());
			if (madeIn !== undefined) {
				this.#madeIn.set(made.id, madeIn);
				// The router making it is in a turn now, seen or not.
				if (madeIn === ROUTER_KEY)
					this.#routerTurn = {
						router: store.orchestratorAgentId,
						events: this.#routerTurn?.events ?? [],
						words: this.#routerTurn?.words ?? [],
						restSince: undefined,
						sawWorking: true,
						listed: true,
						timer: this.#routerTurn?.timer === true,
					};
			}
			return made;
		});
	}

	editTask(id: number, edit: TaskEdit): Task {
		return this.#store().edit(id, edit, this.#now());
	}

	/** Its own deadline set now (its denominators frozen), or taken away. */
	setDeadline(id: number, at: number | undefined): Task {
		const task = this.#store().setDeadline(id, at, this.#now());
		return task;
	}

	/**
	 * `fn` (plan edits) run as a check (`TaskStore.dryRun`): refused as it
	 * would be, nothing written. Whether it would have written.
	 */
	dryRun(fn: () => void): boolean {
		return this.#store().dryRun(fn);
	}

	/** Edges added: `to` after `from`. */
	addEdges(edges: readonly PlanEdge[]): void {
		this.#store().addEdges(edges, this.#now());
	}

	/** The graph edited as one change (`TaskStore.editEdges`). */
	editEdges(change: {
		readonly add: readonly PlanEdge[];
		readonly remove: readonly PlanEdge[];
	}): void {
		this.#store().editEdges(change, this.#now());
	}

	gates(): readonly Gate[] {
		return this.#store().gates();
	}

	/**
	 * The cards an operation needs, read first (`docs/orchestrator.md`, "One
	 * controlling Issue"): each root card of `tasks`' trees, and each of `links`
	 * (the ones about to be linked), that GitHub has not been read for is
	 * read now, that one card (`readCard`), so the gate rule, the tree and
	 * the lane set run on real facts. A card that cannot be read is fatal:
	 * DevHub raises 「DevHub の不具合:」 for it on every open task linking it
	 * (or `tasks`), superseding what is pending there (`#cardReadFailed`),
	 * and this throws the reason. The observe loop never calls this.
	 *
	 * `fresh`, for an operation that refuses by a card's state or lane (`task
	 * done`, `task drop`, the gate rule): the first round reads every card of
	 * the tasks' lane sets again, read or not, so a reading that lags behind
	 * GitHub never refuses what GitHub allows. The one path of every such
	 * refusal; a card that cannot be read fails as above, never refused on
	 * the old reading.
	 */
	async readCards(request: {
		readonly operation: string;
		readonly tasks?: readonly number[];
		readonly links?: readonly string[];
		readonly fresh?: true;
		readonly linksOnly?: true;
		/**
		 * A card that cannot be read is no failure (nothing raised, nothing
		 * thrown): the reasons come back, for the caller to say them.
		 */
		readonly tolerate?: true;
	}): Promise<readonly { readonly url: string; readonly reason: string }[]> {
		const read = this.ports.readCard;
		if (
			read === undefined ||
			(request.fresh !== true && this.ports.gateRule?.() === false)
		)
			return [];
		const tried = new Set<string>();
		const unreadable: { url: string; reason: string }[] = [];
		const target =
			request.linksOnly === true ? { links: request.links ?? [] } : request;
		// Read the requested cards, reporting all failures from the same batch.
		for (let round = 0; round < 3; round += 1) {
			this.#takeCards();
			const wanted = (
				round === 0 && request.fresh === true
					? this.#freshCards(target)
					: this.#unreadCards(target)
			).filter(([key]) => !tried.has(key));
			if (wanted.length === 0) return unreadable;
			for (const [key] of wanted) tried.add(key);
			const failures: { url: string; key: string; error: unknown }[] = [];
			await Promise.all(
				wanted.map(async ([key, url]) => {
					try {
						await read(url);
					} catch (error: unknown) {
						failures.push({ url, key, error });
					}
				}),
			);
			this.#takeCards();
			if (failures.length > 0 && request.tolerate === true) {
				for (const failure of failures)
					unreadable.push({
						url: failure.url,
						reason: describeFailure(failure.error),
					});
				continue;
			}
			if (failures.length > 0) {
				for (const failure of failures) this.#cardReadFailed(request, failure);
				const first = failures[0]!;
				throw new Error(
					`${request.operation}: DevHub could not read ${first.url} from GitHub: ${describeFailure(first.error)}. Raised as a DevHub problem (「DevHub の不具合:」); check the token's scopes (repo, read:project), its access to the repository and the Project, and the URL.${failures.length > 1 ? ` ${String(failures.length - 1)} more card(s) could not be read either.` : ""}`,
				);
			}
		}
		return unreadable;
	}

	/** What the source knows of the items now, on-demand reads included. */
	#takeCards(): void {
		const source = this.ports.invariant?.();
		if (source === undefined) return;
		this.#items = source.items ?? this.#items;
		this.#onDemandFacts = source.cards ?? this.#onDemandFacts;
	}

	/** Every card of the lane sets of `request`'s open tasks, and its links: key → URL. */
	#freshCards(request: {
		readonly tasks?: readonly number[];
		readonly links?: readonly string[];
	}): [string, string][] {
		const out = new Map<string, string>();
		const consider = (key: string, links: readonly string[]) => {
			if (out.has(key)) return;
			const url =
				links
					.find((one) => cardKeyOf(one) === key)
					?.trim()
					.replace(/[#?].*$/u, "") ??
				(/^https?:\/\//u.test(key) ? key : undefined);
			if (url !== undefined) out.set(key, url);
		};
		for (const id of request.tasks ?? []) {
			const task = this.#store().task(id);
			if (task === undefined || task.done !== undefined) continue;
			for (const key of this.#cardsOf(task).tree.cards)
				consider(key, taskCardUrls(task));
		}
		for (const link of request.links ?? []) {
			const key = cardKeyOf(link);
			if (key !== undefined) consider(key, request.links ?? []);
		}
		return [...out];
	}

	/** The cards `request` needs that GitHub has not been read for: key → URL. */
	#unreadCards(request: {
		readonly tasks?: readonly number[];
		readonly links?: readonly string[];
	}): [string, string][] {
		const byKey = this.#reading().byKey;
		const out = new Map<string, string>();
		const consider = (key: string, links: readonly string[]) => {
			if (out.has(key)) return;
			if (byKey !== undefined && laneItem(byKey, key) !== undefined) return;
			const url =
				links
					.find((one) => cardKeyOf(one) === key)
					?.trim()
					.replace(/[#?].*$/u, "") ??
				(/^https?:\/\//u.test(key) ? key : undefined);
			if (url !== undefined) out.set(key, url);
		};
		for (const id of request.tasks ?? []) {
			const task = this.#store().task(id);
			if (task === undefined || task.done !== undefined) continue;
			const cards = this.#cardsOf(task);
			for (const key of cards.tree.roots)
				if (cards.classes.get(key) === undefined)
					consider(key, taskCardUrls(task));
		}
		for (const link of request.links ?? []) {
			const key = cardKeyOf(link);
			if (key !== undefined) consider(key, request.links ?? []);
		}
		return [...out];
	}

	/**
	 * A card an operation needed could not be read (`readCards`): fatal, a
	 * DevHub problem 「DevHub の不具合:」 on each open task linking it (else
	 * the operation's tasks), one per card and reason (`devhub_bug
	 * card-read <card> <reason> %N`; a repeat counts on it), superseding
	 * what is pending there. While the card is unread its task's cards are
	 * unknown: no nag over it.
	 */
	#cardReadFailed(
		request: { readonly operation: string; readonly tasks?: readonly number[] },
		failure: {
			readonly url: string;
			readonly key: string;
			readonly error: unknown;
		},
	): void {
		const said = describeFailure(failure.error);
		const reason = /rate limit/iu.test(said)
			? "rate-limit"
			: /did not answer within/iu.test(said)
				? "timeout"
				: /not found|no such|could not resolve/iu.test(said)
					? "not-found"
					: /forbidden|access|scope|permission|token/iu.test(said)
						? "no-access"
						: "github-error";
		const linking = this.#store()
			.tasks()
			.filter(
				(task) =>
					task.done === undefined &&
					cardTreeOf(task.issue, task.pulls).roots.includes(failure.key),
			)
			.map((task) => task.id);
		const on = linking.length > 0 ? linking : [...(request.tasks ?? [])];
		for (const taskId of on.length > 0 ? on : [undefined])
			this.#anomaly({
				kind: "card-read",
				subject: `${failure.key} ${reason}${taskId === undefined ? "" : ` %${String(taskId)}`}`,
				...(taskId === undefined ? {} : { taskId }),
				what: `カード ${failure.url} を GitHub から読めない (${request.operation})`,
				evidence: [
					`カード: ${failure.url}`,
					`操作: ${request.operation}`,
					`GitHub のエラー: ${said}`,
					"確認すること: トークンのスコープ (repo, read:project)、そのリポジトリと Project へのアクセス、URL が正しいか",
				],
				did: `操作 (${request.operation}) を理由つきで断った。カードは未読のまま (不明): そのカードからタスクを催促しない`,
				retry:
					"カードをもう一度読む (トークンのスコープとリポジトリ / Project へのアクセス、URL を直してから)",
			});
	}

	newGate(request: NewGate): Gate {
		const gate = this.#store().createGate(request, this.#now());
		// A condition already true is met at once.
		this.observe();
		return this.#store().gate(gate.id) ?? gate;
	}

	/** `task gate pass`: the orchestrator says the gate's condition came. */
	passGate(id: number, note: string | undefined): Gate {
		const how = `passed by the orchestrator${note === undefined || note.trim() === "" ? "" : `: ${note.trim().slice(0, 300)}`}`;
		const met = this.#store().gateMet(id, how, this.#now());
		this.#stopCommands(id);
		return met;
	}

	editGate(id: number, edit: Parameters<TaskStore["editGate"]>[1]): Gate {
		return this.#store().editGate(id, edit);
	}

	/**
	 * `task gate wait`: a gate DevHub cannot check, checked by the
	 * orchestrator and not met yet — the check recorded with what was
	 * checked; the next is its interval from now (`Plan.checkDueAt`).
	 */
	waitGate(id: number, note: string): Gate {
		return this.#store().gateChecked(id, note, this.#now());
	}

	removeGate(id: number): void {
		this.#stopCommands(id);
		this.#store().removeGate(id, this.#now());
	}

	/**
	 * `task link T <pr>`: a pull request GitHub relates to T's Issue — as
	 * read, either side (the Issue's closing references and Development
	 * connections, or the pull request's) — attached now. One GitHub does
	 * not relate to it, or not read in full, is refused, naming why.
	 */
	linkPull(id: number, pull: string): Task {
		const task = this.#store().requireTask(id);
		const issue = controllingIssue(task);
		const key = cardKeyOf(pull);
		if (issue !== undefined && key !== undefined && isPullKey(key)) {
			const facts = (one: string) => laneItem(this.#cardFacts(), one);
			const own = facts(issue);
			const theirs = facts(key);
			const related =
				own?.related?.includes(key) === true ||
				theirs?.related?.includes(issue) === true;
			if (!related)
				throw new CardStateRefusal(
					own?.relatedUnknown === true || theirs?.relatedUnknown === true
						? `DevHub could not read in full what GitHub relates ${cardRef(issue)} and ${cardRef(key)} to (${own?.relatedUnknown === true ? cardRef(issue) : cardRef(key)}: its closing references or Development links were cut short or not answered), so it cannot tell that the pull request is the Issue's. Nothing was linked; DevHub attaches it once it reads the relation.`
						: `${cardRef(key)} is not ${cardRef(issue)}'s pull request as GitHub says (neither closes the other nor is linked under Development): a task's pull requests are its Issue's. Have the pull request close the Issue (Fixes #n in its body) or link it under the Issue's Development, and DevHub attaches it; a pull request for other work belongs to that work's task. Nothing was linked.`,
				);
		}
		return this.#store().linkPull(id, pull, this.#now());
	}

	/** Every card's facts as known now: the last reading's and those read on demand. */
	#cardFacts(): ReadonlyMap<string, ItemFacts> {
		this.#takeCards();
		const out = new Map(this.#reading().byKey ?? []);
		for (const [key, one] of itemsByKey(this.#onDemandFacts)) out.set(key, one);
		return out;
	}

	/** Bind agents (by full id) to a task: each leaves the open task it was on. */
	bindTask(id: number, agentIds: readonly string[]): Task {
		// The leader (the router and its forks) works for every task and is
		// no task's agent: bound, it would be asked to report as a member.
		for (const agentId of agentIds)
			if (agentId === this.orchestratorAgentId || this.isFork(agentId))
				throw new Error(
					`agent ${agentId.slice(0, 8)} is the leader (the orchestrator or a fork of it) and is never a task's agent.`,
				);
		const live = this.ports.agents();
		for (const agentId of agentIds) {
			const agent = live.find((one) => one.id === agentId);
			if (agent !== undefined && !turnReadable(agent))
				throw new Error(
					terminalRefusal(
						`${agent.name} (${agentId.slice(0, 8)}) is not bound to %${String(id)}`,
					),
				);
		}
		const names = new Map(live.map((one) => [one.id, one.name]));
		const bound = this.#store().bind(
			id,
			agentIds.map((agentId) => ({
				agentId,
				name: names.get(agentId) ?? agentId.slice(0, 8),
			})),
			this.#now(),
		);
		return bound;
	}

	unbindTask(id: number, agentId: string): Task {
		return this.#store().unbind(id, agentId, this.#now());
	}

	/**
	 * Starts in flight (`beginStart`): the agents there when each began, and
	 * the task it binds its agent to, if any.
	 */
	readonly #starts = new Set<{
		readonly task?: number;
		readonly known: ReadonlySet<string>;
	}>();

	/**
	 * A start of an agent for task `task` begins (`agent new --task`, `issue
	 * assign`, `agent resume %T`, a queued one DevHub carries out, the
	 * person's own): until the returned function is called, an agent that
	 * appeared since and is bound to no open task is read as the start's —
	 * on `task`, or, with none, not read at all — so the invariant never
	 * sees it untasked between its creation and its bind (the person:
	 * 「agent new task で起動したら untasked になるらしい？」). The start binds
	 * it as soon as its id is known; the end reads the invariant again.
	 */
	beginStart(task: number | undefined): () => void {
		const start = {
			...(task === undefined ? {} : { task }),
			known: new Set(this.ports.agents().map((one) => one.id)),
		};
		this.#starts.add(start);
		return () => {
			if (this.#starts.delete(start)) this.observe();
		};
	}

	/** The agents a start in flight holds (`beginStart`): id → its task. */
	#startingAgents(
		agents: readonly { readonly id: string }[],
	): ReadonlyMap<string, number | undefined> {
		const out = new Map<string, number | undefined>();
		if (this.#starts.size === 0) return out;
		const bound = new Set(
			this.#store()
				.tasks()
				.filter((one) => one.done === undefined)
				.flatMap((one) => one.agents.map((agent) => agent.agentId)),
		);
		for (const agent of agents) {
			if (bound.has(agent.id)) continue;
			const start = [...this.#starts].find((one) => !one.known.has(agent.id));
			if (start !== undefined) out.set(agent.id, start.task);
		}
		return out;
	}

	/** Tasks whose cleanup runs now: completed or dropped (`#cleanup`). */
	readonly #cleaning = new Set<number>();

	/**
	 * Task `task`'s linked pull request (the first explicitly linked, as the
	 * workflow's `pull.*` facts read it), with its head as last read from
	 * GitHub; undefined: it links none.
	 */
	#taskPull(
		task: Pick<Task, "pulls">,
	): { readonly key: string; readonly head?: string } | undefined {
		const key = task.pulls
			.map(cardKeyOf)
			.find((one) => one !== undefined && isPullKey(one));
		if (key === undefined) return undefined;
		const head = this.#reading().byKey?.get(key)?.pull?.head;
		return { key, ...(head === undefined ? {} : { head }) };
	}

	/**
	 * Task `task`'s workflow, read now: its Project's, else the configured
	 * default one ("Workflows"); undefined: it has none, and its work is
	 * free.
	 */
	#taskWorkflow(task: Task):
		| {
				readonly project: string;
				readonly reading: WorkflowReading;
				readonly states: ProjectWorkflows[string];
		  }
		| undefined {
		const workflow = this.#cardsOf(task).workflow;
		return workflow === undefined
			? undefined
			: {
					project: workflow.project,
					reading: workflow.reading,
					states: workflow.states,
				};
	}

	/**
	 * What keeps task `task` from being closed by its workflow now, in
	 * words: the evaluator's two conditions (docs/orchestrator.md,
	 * "Completion") — its workflow reads `complete`, and every card (the
	 * controlling Issue and its pull requests) is read and closed or merged
	 * (`openLinks`, the one predicate). Empty: done. A task with no
	 * workflow is never closed by it: its `task done` raises `done`.
	 */
	#completionMissing(task: Task): CompletionMissing {
		const read = this.#taskWorkflow(task);
		const workflow: string[] = [];
		if (read === undefined)
			workflow.push(
				"ワークフローがない (作業は自由): 終わったら task done で完了を報告し、マスターの「完了」で閉じる",
			);
		else if (read.reading.kind !== "matched")
			workflow.push(
				`${read.project} の工程が未確定 (ステップ未確定: ${read.reading.kind === "unread" ? "まだ読めていない" : read.reading.kind === "ambiguous" ? "複数の工程に当てはまる" : "どの工程にも当てはまらない"})`,
			);
		else if (read.reading.state.work !== "complete")
			workflow.push(
				`工程は ${read.project} の「${read.reading.state.name}」で、完了 (work = "complete") の工程ではない`,
			);
		const items = this.#cardItems();
		const open = openLinks(this.#cardsOf(task).tree.cards, (key) =>
			items.get(key),
		);
		return { workflow, open };
	}

	/**
	 * Why `task done` is refused on task `task` now; undefined: it may
	 * declare the work done (docs/orchestrator.md, "Completion"): in a
	 * workflow state with `done_allowed`, or with no workflow. Elsewhere a
	 * named wrong turn (`done_not_allowed`), naming the states that allow
	 * it; an unread or undecided state refuses plainly.
	 */
	#doneRefusal(task: Task): PlanError | undefined {
		const read = this.#taskWorkflow(task);
		if (read === undefined) {
			// No workflow only once its Issue was read: an Issue not read yet
			// may be on a Project with one.
			const controller = controllingIssue(task);
			if (
				controller !== undefined &&
				this.#reading().byKey?.get(controller) === undefined
			)
				return new PlanError(
					`%${String(task.id)} の工程がまだ決まらない (Issue をまだ読めていない): 完了を報告できるかは工程で決まる。task show ${String(task.id)} で読み、工程が決まってからもう一度。`,
				);
			return undefined;
		}
		const reading = read.reading;
		if (reading.kind !== "matched")
			return new PlanError(
				`%${String(task.id)} の工程がまだ決まらない (${read.project}: ${reading.kind === "unread" ? "まだ読めていない" : reading.kind === "ambiguous" ? "複数の工程に当てはまる" : "どの工程にも当てはまらない"}): 完了を報告できるかは工程で決まる。task show ${String(task.id)} で読み、工程が決まってからもう一度。`,
			);
		if (reading.state.done_allowed === true) return undefined;
		const allowed = read.states
			.filter((one) => one.done_allowed === true)
			.map((one) => `「${one.name}」`);
		return new CardStateRefusal(
			decoyAnswer("done_not_allowed", {
				TASK: String(task.id),
				STATE: `${read.project} の「${reading.state.name}」`,
				ALLOWED:
					allowed.length === 0
						? `(${read.project} にはない: complete に届けば DevHub が閉じる)`
						: allowed.join("、"),
			}),
			"done_not_allowed",
		);
	}

	/**
	 * Whether a failed cleanup of task `id` waits on the person (its
	 * `devhub_bug` row, `task-cleanup`): not tried again meanwhile.
	 */
	#cleanupFailed(id: number): boolean {
		return this.#rows("devhub_bug").some((one) =>
			sameCondition(one, {
				subject: taskSubject(id),
				kind: "devhub_bug",
				marks: `task-cleanup %${String(id)}`,
			}),
		);
	}

	/**
	 * The cleanup that always follows completion and a drop
	 * (docs/orchestrator.md, "Completion"): the task's agents stopped and
	 * its worktrees removed (`finishTaskWork`) — refused, before anything is
	 * stopped, while a worktree holds uncommitted or unpushed work, saying
	 * which and what. Each step logged. A step that fails raises
	 * 「DevHub の不具合:」 on the task (`#anomaly`) and throws; the task stays
	 * open.
	 */
	async #cleanup(task: Task, what: "完了" | "外す"): Promise<void> {
		const tag = `%${String(task.id)}「${task.title}」`;
		const work = this.ports.finishTaskWork;
		if (work === undefined) return;
		this.ports.log?.(`[task.cleanup] ${tag}: ${what}の後片付けを始める`);
		let steps: readonly string[];
		try {
			steps = await work({
				id: task.id,
				agentIds: task.agents.map((one) => one.agentId),
			});
		} catch (error: unknown) {
			const why = describeFailure(error);
			this.ports.log?.(`[task.cleanup] ${tag}: 止まった: ${why}`);
			this.#note({
				type: "task.finish_failed",
				line: `[task.finish_failed] ${tag}: ${what}にできなかった: ${why}`,
				event: { type: "task.finish_failed", task: task.id, why },
			});
			this.#anomaly({
				kind: "task-cleanup",
				subject: `%${String(task.id)}`,
				taskId: task.id,
				what: `${tag} を${what}にする後片付けが止まった`,
				evidence: [why],
				did: `タスクは開いたまま (${what}にしていない)。エージェントも worktree もそのまま`,
				retry: "後片付けをもう一度試す (残っている作業を片付けてから)",
			});
			throw new CleanupFailed(`${tag} はまだ${what}にしていない: ${why}`);
		}
		for (const step of steps)
			this.ports.log?.(`[task.cleanup] ${tag}: ${step}`);
	}

	/**
	 * The one completion evaluator (`evaluateCompletion`,
	 * docs/orchestrator.md "Completion"), run at the start of every pass
	 * (`#completeDue`): the task's workflow reads `complete` and its cards
	 * are all read and closed or merged; then, always, the cleanup
	 * (`#closeNow`), and the task is closed. What is missing; empty: closed.
	 */
	async evaluateCompletion(
		id: number,
		how: {
			readonly why: string;
			readonly requested?: true;
			readonly note?: string;
		},
	): Promise<CompletionMissing & { readonly closed?: Task }> {
		const none = { workflow: [], open: [] };
		const task = this.#store().task(id);
		if (task === undefined || task.done !== undefined) return none;
		if (this.#cleaning.has(id)) {
			const words = `%${String(id)} は後片付けの途中 (完了か外すところ): 終わるのを待つ`;
			if (how.requested === true) throw new PlanError(words);
			return { workflow: [words], open: [] };
		}
		const missing = this.#completionMissing(task);
		if (missing.workflow.length > 0 || missing.open.length > 0) return missing;
		const reading = this.#taskWorkflow(task)?.reading;
		const closed = await this.#closeNow(
			task,
			how.why,
			how.note ??
				(reading?.kind === "matched" ? reading.state.name : undefined),
		);
		return closed === undefined ? none : { ...none, closed };
	}

	/**
	 * Task `task` closed now, whatever its workflow says: the cleanup
	 * (`#cleanup`), then the task leaves the store (docs/orchestrator.md,
	 * "Completion": its workflow complete, or the person's 「完了」 on its
	 * `done`, or an ephemeral or tracking task's `task done`).
	 */
	async #closeNow(
		task: Task,
		why: string,
		note: string | undefined,
	): Promise<Task | undefined> {
		const id = task.id;
		const tag = `%${String(id)}「${task.title}」`;
		this.ports.log?.(`[task.done] ${tag}: 閉じる (${why})`);
		this.#cleaning.add(id);
		try {
			await this.#cleanup(task, "完了");
		} finally {
			this.#cleaning.delete(id);
		}
		const left = this.#store().task(id);
		if (left === undefined || left.done !== undefined) return undefined;
		const closed = this.#store().complete(id, note, this.#now());
		this.ports.log?.(`[task.done] ${tag}: 完了にした`);
		// What waits on it may be runnable now.
		this.observe();
		return closed;
	}

	/**
	 * Work DevHub started by itself on task `taskId` (an evaluation, a drop
	 * by rule), not awaited: a failed cleanup is raised on the task already
	 * (`#cleanup`); anything else is logged and raised as
	 * 「DevHub の不具合:」 — never dropped.
	 */
	#unattended(taskId: number, what: string, work: Promise<unknown>): void {
		void work.catch((error: unknown) => {
			if (error instanceof CleanupFailed) return;
			this.#anomaly({
				kind: "task-completion",
				subject: `%${String(taskId)}`,
				taskId,
				what: `${what}が止まった`,
				evidence: [describeFailure(error)],
				did: "タスクは開いたまま",
				retry: "もう一度評価する",
			});
		});
	}

	/**
	 * The pass's evaluation (`evaluateCompletion`): every open task whose
	 * workflow is complete and whose cards are closed is closed, its
	 * cleanup run. A task whose last cleanup failed waits for its
	 * 「DevHub の不具合:」 to be answered (リトライ) or withdrawn — never
	 * retried on every pass.
	 */
	#completeDue(): void {
		const store = this.#store();
		for (const task of store.tasks()) {
			if (task.done !== undefined || this.#cleaning.has(task.id)) continue;
			if (this.#cleanupFailed(task.id)) continue;
			const missing = this.#completionMissing(task);
			if (missing.workflow.length > 0 || missing.open.length > 0) continue;
			this.#unattended(
				task.id,
				"完了の評価",
				this.evaluateCompletion(task.id, { why: "ワークフローが完了" }),
			);
		}
	}

	/**
	 * `task done T --body -` (docs/orchestrator.md, "Completion"): the work
	 * is declared done. Allowed in a workflow state with `done_allowed`, or
	 * with no workflow (`#doneRefusal`); it raises the task's `done`
	 * escalation straight to the board — the person's 「完了」 closes the
	 * task — and withdraws what else was pending on it. An ephemeral task
	 * and a DevHub bug's tracking task (not the person's work items) close
	 * at once, with no escalation.
	 */
	async finishTask(
		id: number,
		report: {
			readonly title?: string;
			readonly markdown: string;
			readonly links?: readonly string[];
			readonly linkLabels?: Readonly<Record<string, string>>;
			/** The agent that ran `task done`: the contact, when it is one of the task's. */
			readonly agentId?: string;
			readonly raisedBy?: string;
		},
	): Promise<
		| { readonly closed: Task; readonly escalation?: undefined }
		| { readonly escalation: Escalation; readonly closed?: undefined }
	> {
		const task = this.#store().requireTask(id);
		if (task.done !== undefined)
			throw new PlanError(`%${String(id)} は完了済み`);
		if (this.#cleaning.has(id))
			throw new PlanError(
				`%${String(id)} は後片付けの途中 (完了か外すところ): 終わるのを待つ`,
			);
		if (task.ephemeral === true || task.tracking === true) {
			const closed = await this.#closeNow(task, "task done", report.markdown);
			if (closed === undefined)
				throw new PlanError(`%${String(id)} は完了済み`);
			return { closed };
		}
		const refusal = this.#doneRefusal(task);
		if (refusal !== undefined) throw refusal;
		const member = task.agents.some((one) => one.agentId === report.agentId);
		const raised = this.raise({
			taskId: id,
			title:
				report.title ??
				`完了の報告: %${String(id)}「${task.title}」`.slice(0, TITLE_LIMIT),
			markdown: report.markdown,
			links: report.links ?? [],
			...(report.linkLabels === undefined
				? {}
				: { linkLabels: report.linkLabels }),
			kind: "done",
			origin: member ? "member" : "leader",
			options: kindOptions("done") ?? [],
			...(member && report.agentId !== undefined
				? { agentId: report.agentId }
				: {}),
			...(report.raisedBy === undefined ? {} : { raisedBy: report.raisedBy }),
		});
		this.ports.log?.(
			`[task.done] %${String(id)}: done declared: !${String(raised.id)} on the board`,
		);
		return { escalation: raised };
	}

	/**
	 * The agent `agent resume <task|agent>` brings back: the latest of the
	 * task's bound agents (`text` a task: `%12`, `#12`, `12`), or the
	 * bound agent `text` names (its id, a 4+ prefix, or its name), newest
	 * task first. Undefined: `text` names neither (it may be a session id).
	 * `live` is the agent running that conversation now, when one is.
	 */
	resumeTarget(text: string):
		| {
				readonly task: Task;
				readonly agent: TaskAgent;
				readonly live?: string;
				/** Why this one, for `%T` (`pickTaskAgent`), and the others. */
				readonly pick?: TaskAgentPick;
		  }
		| undefined {
		const liveIds = new Set(this.ports.agents().map((one) => one.id));
		const answer = (task: Task, agent: TaskAgent) => ({
			task,
			agent,
			...(liveIds.has(agent.agentId) ? { live: agent.agentId } : {}),
		});
		const typed = /^(?:task=|%|#|T)(\d{1,9})$/u.exec(text.trim());
		if (typed !== null) {
			const task = this.#store().requireTask(Number(typed[1]));
			const pick = this.#store().pickAgent(task.id);
			if (pick === undefined)
				throw new Error(
					`no agent has worked on %${String(task.id)}: start one (agent new --task ${String(task.id)} / issue assign --task ${String(task.id)}).`,
				);
			return { ...answer(task, pick.agent), pick };
		}
		const id = text.trim();
		const matches: { task: Task; agent: TaskAgent }[] = [];
		for (const task of [...this.#store().tasks()].reverse())
			for (const agent of task.agents)
				if (
					agent.agentId === id ||
					(id.length >= 4 && agent.agentId.startsWith(id)) ||
					agent.name === id
				)
					matches.push({ task, agent });
		if (matches.length === 0) return undefined;
		if (new Set(matches.map((one) => one.agent.agentId)).size > 1)
			throw new Error(
				`${JSON.stringify(id)} names more than one agent of a task: ${[...new Set(matches.map((one) => `${one.agent.agentId} (${one.agent.name})`))].join(", ")}.`,
			);
		return answer(matches[0]!.task, matches[0]!.agent);
	}

	/**
	 * The agent task `taskId` names (`pickTaskAgent`); `liveOnly`: among
	 * those open now (to send to or read). Undefined: none.
	 */
	pickAgent(taskId: number, liveOnly = false): TaskAgentPick | undefined {
		const live = new Set(this.ports.agents().map((one) => one.id));
		return this.#store().pickAgent(
			taskId,
			liveOnly ? (agent) => live.has(agent.agentId) : undefined,
		);
	}

	/**
	 * The managed agents open now (every save of the state): each bound
	 * agent's entry brought up to date, one continuing a recorded session
	 * taking its place.
	 */
	observeWork(
		live: readonly LiveTaskAgent[],
		/** Every Agent open now, followed or not (`TaskStore.observe`). */
		open: ReadonlySet<string>,
	): void {
		this.#store().observe(live, this.#now(), open);
	}

	// --- the person's requests ---------------------------------------------------

	/**
	 * The person's request, from the board's +: a task made with their
	 * words (its title their first line), and the words delivered at once as
	 * theirs — held while off, or until an orchestrator runs.
	 */
	request(text: string): Task {
		const trimmed = text.trim();
		const title =
			trimmed
				.split("\n")[0]!
				.replace(/^#+\s*/u, "")
				.trim()
				.slice(0, 120) || "依頼";
		const made = this.#store().createTask(
			{ title, request: trimmed },
			this.#now(),
		);
		this.#dispatchRequest(made);
		this.publish();
		return made;
	}

	#dispatchRequest(task: Task): void {
		if (task.request === undefined) return;
		const entry = this.events.dispatch({
			type: "human.new_request",
			task: { id: task.id, title: task.title },
			text: task.request.text,
		});
		if (entry.fate !== "dropped") this.#queuedRequests.add(task.id);
	}

	/**
	 * The requests waiting for an orchestrator (sent with none running, or
	 * kept from before a restart): to the dispatcher, now there is one.
	 */
	#releaseRequests(): void {
		if (this.orchestratorAgentId === undefined) return;
		for (const one of this.#store().tasks())
			if (
				one.request !== undefined &&
				one.request.sentAt === undefined &&
				one.done === undefined &&
				!this.#queuedRequests.has(one.id)
			)
				this.#dispatchRequest(one);
	}

	/** The usage readout moved: the automatic switch follows it. */
	observeUsage(limits: UsageLimitsWire): void {
		this.#usage = limits;
		this.#observeMode();
	}

	#over(): UsageOver | undefined {
		return usageOver(
			this.#usage,
			this.ports.settings().saving_threshold,
			this.#now(),
		);
	}

	#observeMode(): void {
		const change = this.#mode.observe(this.#over());
		this.#apply(change === undefined ? [] : [change]);
	}

	#apply(changes: readonly ModeChange[]): number {
		let delivered = 0;
		for (const change of changes) {
			// A review that came due while off goes with the turn-on's delivery.
			if (change.from === "off") this.#announceReview(this.#now());
			// The slots follow the mode: the states read again before they go.
			this.#watchInvariant();
			delivered += this.events.modeChanged();
			// The handlers' cap follows the mode: more may start in full.
			this.#forks?.pump();
			this.ports.log?.(
				`[devhub] orchestrator mode ${change.from} → ${change.to} (${change.by === "person" ? "chosen" : change.by === "clock" ? "auto_off: the nightly switch" : change.to === "saving" ? "usage over saving_threshold" : "usage back under"})`,
			);
		}
		this.#armReset();
		// The plan's next moment, the review's among it, armed again.
		if (changes.length > 0) {
			this.#pass(this.#agents());
			this.#schedule(this.#now());
		}
		if (changes.length > 0) {
			const last = changes.at(-1)!;
			this.ports.modeChanged?.(last, this.#mode.auto);
			this.publish();
		}
		return delivered;
	}

	/**
	 * Saving entered automatically comes back to full when its window resets;
	 * the readers will say so, and in case they are slow, a look at the reset.
	 */
	#armReset(): void {
		this.#resetTimer?.cancel();
		this.#resetTimer = undefined;
		const at = this.#mode.auto?.resetsAt;
		const setTimer = this.ports.setTimer;
		if (at === undefined || setTimer === undefined) return;
		this.#resetTimer = setTimer(
			Math.max(1_000, at - this.#now() + 1_000),
			() => {
				this.#resetTimer = undefined;
				this.#observeMode();
			},
		);
	}

	// --- the plan review ------------------------------------------------------------

	/** How often a gate DevHub cannot check is asked about: the same in every mode. */
	get #gateCheckEveryMs(): number {
		return GATE_CHECK_EVERY_MS;
	}

	/** When the last review went to the orchestrator (kept across launches). */
	get lastReviewAt(): number | undefined {
		return this.#store().reviewedAt;
	}

	/**
	 * When the next review is due (`planReview.ts`): `PLAN_REVIEW_EVERY_MS` after the
	 * last review, the orchestrator's start or the last ask, whichever is
	 * latest. Undefined while off, with the review off, or with no
	 * orchestrator.
	 */
	get nextReviewAt(): number | undefined {
		if (this.orchestratorAgentId === undefined) return undefined;
		const anchors = [
			this.#store().reviewedAt,
			this.#startedAt,
			this.#reviewAskedAt,
		].filter((at): at is number => at !== undefined);
		return nextReviewAt(
			// Off with a pin reviews as full does: the pinned tasks are driven.
			this.#mode.mode === "off" && this.#anyPinned() ? "full" : this.#mode.mode,
			anchors.length === 0 ? undefined : Math.max(...anchors),
			PLAN_REVIEW_EVERY_MS,
			this.#now(),
		);
	}

	/**
	 * Its time came: while any task is open, the plan review
	 * (`timer.review_plan`), an event — re-check the order and the deadlines,
	 * restructure, say what changed. No open task: nothing goes.
	 */
	#announceReview(now: number): void {
		const due = this.nextReviewAt;
		if (due === undefined || due > now) return;
		// Off with nothing pinned: a review would be wasted (nothing is
		// driven); the one on turning on is evaluated then. With a pin it
		// runs, whole: the pinned tasks are driven as in full.
		if (this.#mode.mode === "off" && !this.#anyPinned()) return;
		this.#reviewAskedAt = now;
		const open = this.#store()
			.tasks()
			.filter((one) => one.done === undefined).length;
		if (open === 0) return;
		this.#watchBehind(now);
		// Nothing moved since the last review: no task, edge, gate, risk or
		// order changed, nobody finished, the person did nothing — a review
		// would find what the last did (a night waiting on the person).
		const state: ReviewedState = {
			tasks: new Map(
				this.#store()
					.tasks()
					.map((one) => [
						one.id,
						{
							rev: one.rev,
							open: one.done === undefined,
							agents: one.agents.length,
						},
					]),
			),
			edges: JSON.stringify(this.#store().file.edges),
			// Met gates are deleted: their records on the file.
			met: new Set(
				(this.#store().file.emptiedGates ?? [])
					.filter((one) => one.how !== undefined)
					.map((one) => one.gate),
			),
			gates: this.#store().gates().length,
			risks: new Map(this.#behindWords),
			order: this.#store().planOrder,
			person: this.#personActs,
			states: new Map(
				[...this.taskStates()].map(([id, one]) => [id, one.kind] as const),
			),
			overdue: new Set(
				[...this.#overdueGates.values()].flatMap((gates) =>
					gates.map((one) => one.id),
				),
			),
		};
		const changed = reviewChanges(this.#reviewed, state);
		if (changed !== undefined && changed.length === 0) {
			this.ports.log?.(
				"[devhub] orchestrator plan review skipped: nothing changed since the last one",
			);
			return;
		}
		this.#reviewed = state;
		// What changed, in a line; the plan itself is read when the fork runs
		// (`task plan`), so nothing in the line goes stale while it waits.
		const plan = this.plan();
		const gates = this.#store()
			.gates()
			.filter((one) => one.satisfied === undefined)
			.slice(0, REVIEW_GATES_MAX)
			.map((gate) => {
				const held = plan
					.succs(gateRef(gate.id))
					.filter(isTaskRef)
					.map((ref) => `%${String(refId(ref))}`);
				return {
					id: gate.id,
					age: ageWords(now - gate.createdAt),
					words: `${gate.conditions.map(conditionShort).join(" / ")}, by ${satisfierWords(gate.by)}${held.length === 0 ? "" : `, ${held.join(", ")} の前`}`,
				};
			});
		const inversions = orderInversions(
			this.#store().planOrder,
			state.states ?? new Map(),
			this.#overdueGates,
		);
		this.events.dispatch({
			type: "timer.review_plan",
			open,
			changed: [...(changed ?? ["前回の見直しがない (起動後の最初)"])],
			...(gates.length === 0 ? {} : { gates }),
			...(inversions.length === 0 ? {} : { inversions }),
		});
	}

	// --- the orchestrator ----------------------------------------------------

	/** Assign the orchestrator agent, and tell it it has started. */
	assign(agentId: string, initPrompt?: string): void {
		this.#store().setOrchestrator(agentId);
		// What waits for a leader is this orchestrator's now: a clean
		// restart's carried queue, and anything left waiting for one that
		// went without a release (F23: a plan review queued for a router
		// that had ended stayed queued, with free slots, after `orchestrator
		// start`).
		// Its init goes now: a fork refused for want of a session waits for
		// that turn, and asks for no second init (F2). Said before what
		// waits is tried.
		this.#forks?.initSent(agentId);
		this.#carrying = false;
		this.#forks?.retarget(agentId);
		// `init` reads the board: the first review is an interval away.
		this.#startedAt = this.#now();
		const upgraded = this.#upgraded();
		if (initPrompt !== undefined)
			this.#deliver(
				agentId,
				withGrant(
					upgraded === undefined
						? initPrompt
						: `${initPrompt}\n\n${upgradedWords(upgraded)}`,
					this.ports.settings().permissions ?? [],
				),
			);
		else
			this.events.dispatch({
				type: "devhub.init",
				...(upgraded === undefined ? {} : { upgraded }),
			});
		// Requests sent while none ran: after init, each as the person's words.
		this.#releaseRequests();
	}

	release(): void {
		this.#store().setOrchestrator(undefined);
		this.#forks?.release({ keep: this.#carrying });
	}

	/** Between `carryAcrossRestart` and the next `assign`. */
	#carrying = false;

	/**
	 * The orchestrator is restarted (`restart.ts`): the handlers at work are
	 * stopped and their deliveries wait again, to go to the restarted one
	 * (`ForkPool.requeueRunning`). How many went back.
	 */
	requeueHandlers(): number {
		return this.#forks?.requeueRunning() ?? 0;
	}

	/**
	 * A clean restart is about to stop the orchestrator: what waits for a
	 * handler is kept through its `release`, for the one `assign` names next.
	 */
	carryAcrossRestart(): void {
		this.#carrying = true;
	}

	/**
	 * The person's "deliver to the router instead" on fork `key` that failed:
	 * the orchestrator itself is sent its delivery now.
	 */
	routeFork(key: string): void {
		if (this.#forks?.routeFailed(key) !== true)
			throw new Error(
				`fork ${key} is not one that failed with its delivery still held`,
			);
	}

	/** When a handler last acted on each subject (`task 7`, `escalation 5`). */
	readonly #handledAt = new Map<string, number>();

	/**
	 * A handler changed something about these subjects (`devhub --tell`, its
	 * own subject or another's): a delivery about them still waiting, queued
	 * before now, is dropped at dequeue rather than handled again
	 * (`#staleForFork`). An agent counts for the open task it is bound to
	 * (a full id or its prefix).
	 */
	handlerActed(acts: {
		readonly tasks?: readonly number[];
		readonly escalations?: readonly number[];
		readonly agents?: readonly string[];
	}): void {
		const at = this.#now();
		const tasks = new Set(acts.tasks ?? []);
		for (const agent of acts.agents ?? []) {
			if (agent.length === 0) continue;
			const task = this.#store()
				.tasks()
				.find(
					(one) =>
						one.done === undefined &&
						one.agents.some((bound) => bound.agentId.startsWith(agent)),
				);
			if (task !== undefined) tasks.add(task.id);
		}
		for (const id of tasks) this.#handledAt.set(`task ${String(id)}`, at);
		for (const id of acts.escalations ?? [])
			this.#handledAt.set(`escalation ${String(id)}`, at);
	}

	/** Whether `agentId` is a fork DevHub made of the orchestrator's session. */
	isFork(agentId: string): boolean {
		return this.#forks?.isFork(agentId) ?? false;
	}

	/** A running handler's context (`sessionContext.ts`). */
	forkContext(agentId: string): SessionContext | undefined {
		return this.#forks?.contextOf(agentId);
	}

	/** The forks running and waiting, and the summaries the router has not had. */
	forks(): {
		readonly forks: readonly ForkView[];
		readonly pending: readonly string[];
	} {
		return {
			forks: this.#forks?.list() ?? [],
			pending: this.#forks?.pending ?? [],
		};
	}

	// --- escalations ---------------------------------------------------------

	/**
	 * An escalation raised (`escalation new`, `task done`): a member's, held
	 * for the leader's screening; `done`; or a DevHub bug of the leader's.
	 * A `proceed` names a step of the task's workflow (`#proceedStep`); the
	 * workflow state it is raised in is kept (`workflowState`). On a task with agents it names its
	 * contact agent, one of them: the agent it is from, whose pill it shows,
	 * and whom the answer is for. DevHub's own takes the one the task names
	 * (`pickTaskAgent`).
	 */
	raise(
		request: NewEscalation & {
			/** The agent that ran `escalation new`: a fork, the router, another. */
			readonly raisedBy?: string;
			/** `--replaces N`: N withdrawn as merged into this one, in one write. */
			readonly replaces?: number;
		},
	): Escalation {
		const { raisedBy, replaces, ...given } = request;
		// A proceed names a step of its task's workflow (one: implied).
		const step =
			given.kind === "proceed"
				? this.#proceedStep(given.taskId, given.step)
				: undefined;
		const { step: _given, ...rest } = given;
		void _given;
		const asked: NewEscalation = {
			...rest,
			...(step === undefined ? {} : { step }),
		};
		// A done report and a DevHub bug are the person's to see; any other
		// waits on an answer no terminal would get.
		if (!stillRaisable(asked))
			this.#refuseUnreachable(asked.taskId, { kind: "raise" });
		const task = this.#store().task(asked.taskId);
		const reading =
			task === undefined ? undefined : this.#taskWorkflow(task)?.reading;
		request = {
			...asked,
			...optionalCause(this.#causeOf(raisedBy)),
			// The workflow state it is raised in: another withdraws it.
			...(reading?.kind === "matched"
				? { workflowState: reading.state.name }
				: {}),
		};
		const agentId = request.agentId;
		// A DevHub bug on a task nobody works on (the one made to track it)
		// is answered to whoever raised it: its contact, though not the
		// task's agent.
		const tracking =
			request.kind === "devhub_bug" && (task?.agents.length ?? 0) === 0;
		if (!tracking) this.#checkContact(request.taskId, agentId);
		// A proceed straight to the board (not a member's, which is held for
		// screening) takes its premise now, as a release does.
		const premise =
			request.kind === "proceed" && request.screeningBy === undefined
				? this.#proceedPremise({ taskId: request.taskId })
				: undefined;
		if (premise !== undefined && premise.problems.length > 0)
			throw new EscalationError(premise.problems.join("\n"));
		const { escalation: raised, withdrawn } = this.#store().raiseReplacing(
			{ ...request, ...(agentId === undefined ? {} : { agentId }) },
			this.#now(),
			{
				...(replaces === undefined ? {} : { replaces }),
				...(premise?.branches === undefined
					? {}
					: { branches: premise.branches }),
			},
		);
		for (const one of withdrawn)
			this.ports.log?.(
				`[escalation] !${String(one.id)} withdrawn by !${String(raised.id)} (${raised.kind}): ${one.withdrawn?.note ?? ""}`,
			);
		// A member's escalation goes to the leader's screening turn first,
		// never to the board: the loop screens it once nothing runs for its
		// task.
		return raised;
	}

	/**
	 * The loop's `screen`: task `task`'s escalation waiting for screening
	 * (its `screening` notice, `model/notices.ts`) sent to the leader's
	 * screening turn now, and counted as given once it went (with no
	 * orchestrator running it did not: the loop sends it again). A retry
	 * says it is the second time; a turn after that is not given — the
	 * notice is exhausted and DevHub raises it (`#raiseExhausted`).
	 */
	#screenNow(task: Task): void {
		const [due] = standingsDue(this.#taskRows(task.id, "leader"), "screening");
		if (due === undefined) return;
		const one = this.#store().escalation(Number(due.marks.slice(1)));
		// The notice is read off the escalations this same pass.
		if (one?.screening === undefined || escalationState(one) !== "screening") {
			this.#anomaly({
				kind: "screening_lost",
				subject: `%${String(task.id)} ${due.marks}`,
				what: `%${String(task.id)} の審査待ちの通知 ${due.marks} が審査待ちのエスカレーションを指していない`,
				evidence: [`通知: ${due.text}`],
				did: "審査には送っていない",
			});
			return;
		}
		const sent = this.events.turn({
			type: SCREENING_EVENT,
			task: { id: task.id, title: task.title },
			escalationId: one.id,
			text:
				injected("screening", {
					ID: String(one.id),
					TITLE: one.title,
					TASK: String(one.taskId),
					BY: one.screening.by,
					KIND: one.kind,
				}) + (due.given > 0 ? `\n${injected("notice_again")}` : ""),
			conditions: [conditionOf(due)],
		});
		if (!sent) return;
		this.ports.log?.(
			`[screen] !${String(one.id)} (%${String(task.id)}) given to the leader's screening turn${due.given > 0 ? " (again: the last turn gave no verdict)" : ""}`,
		);
	}

	/** `orchestrator forks stop`: a running handler stopped. */
	stopFork(key: string): boolean {
		return this.#forks?.stop(key) ?? false;
	}

	/**
	 * One of the master's decisions into the log, at once, as written — so
	 * it is searchable the moment it is said — then summarised by the
	 * `quick_text` step (what was decided, and its scope), which replaces
	 * the record's text. No step, or it failed or came back empty (logged):
	 * the words as written stay the record.
	 */
	#decide(
		source: DecisionSource,
		refs: Pick<NewDecision, "task" | "escalation">,
		summarizeDecision = true,
	): void {
		const log = this.ports.decisions;
		if (log === undefined || source.words.trim() === "") return;
		const summarize = this.ports.summarize;
		const raw = `決定 (マスターの言葉のまま): ${source.words.trim()}\n範囲: ${source.context}`;
		const summarizing =
			summarizeDecision &&
			summarize !== undefined &&
			(this.ports.settings().purposes.quick_text ?? []).length > 0;
		const record = log.append(
			{
				kind: source.kind,
				...refs,
				text: raw,
				words: source.words,
				...(summarizing ? { summarizing: true as const } : {}),
			},
			this.#now(),
		);
		if (!summarizing) {
			if (summarizeDecision)
				this.ports.log?.(
					"[devhub] decision log: no quick_text profile to summarise with: the master's words recorded as written",
				);
			return;
		}
		const keep = (why: string) => {
			this.ports.log?.(
				`[devhub] decision log: ${why}: #${String(record.id)} keeps the master's words as written`,
			);
			log.summarized(record.id, raw);
		};
		void summarize(decisionPrompt(source)).then(
			(reply) => {
				if (reply.trim() === "") keep("the summary came back empty");
				else log.summarized(record.id, reply);
			},
			(error: unknown) => {
				keep(`the summary failed (${describeFailure(error)})`);
			},
		);
	}

	/** The master's answers and requests, as they are dispatched. */
	#decideFrom(event: OrchestratorEvent): void {
		switch (event.type) {
			case "human.answered": {
				const words = [
					...(event.answers ?? []).map((piece) =>
						withPictureNote(answerWords(piece), piece.pictures ?? []),
					),
					...(event.accepted === undefined
						? []
						: [`推奨どおり: ${event.accepted.recommendation}`]),
				].join(" / ");
				const asked = this.#store().escalation(event.escalationId);
				this.#decide(
					{
						kind: "answer",
						words,
						context: `%${String(event.task.id)} のエスカレーション !${String(event.escalationId)}「${event.title}」への答え${asked === undefined ? "" : `。質問: ${asked.question.markdown.slice(0, 1500)}`}`,
					},
					{ task: event.task.id, escalation: event.escalationId },
				);
				return;
			}
			case "human.new_request":
				this.#decide(
					{
						kind: "instruction",
						words: event.text,
						context: `マスターからリーダーへの依頼 (%${String(event.task.id)})`,
					},
					{ task: event.task.id },
				);
				return;
			default:
				return;
		}
	}

	/** Whether escalation `id` was one, closed and gone now. */
	escalationClosed(id: number): boolean {
		return this.#store().wasClosed(id);
	}

	/** Whether task `id` was one, done or dropped and gone now. */
	taskFinished(id: number): boolean {
		return this.#store().wasFinished(id);
	}

	/** What met gate `id`, when it was met and deleted; else undefined. */
	gateMetHow(id: number): string | undefined {
		return (this.#store().file.emptiedGates ?? []).findLast(
			(one) => one.gate === id,
		)?.how;
	}

	/** `decisions search` / `show`: the log, for the CLI. */
	get decisions(): DecisionLog | undefined {
		return this.ports.decisions;
	}

	/**
	 * What an escalation raised by `raisedBy` was raised in: the delivery
	 * the fork was handling (and whether in its follow-up); for the router,
	 * what its turn now is on (`#routerTurn`) — never what an earlier,
	 * ended turn was on (the sim's F9a) — else its conversation with the person;
	 * none when it is not known — never a guess, never "unknown" shown to
	 * the person.
	 */
	#causeOf(raisedBy: string | undefined): EscalationCause | undefined {
		const fork =
			raisedBy === undefined ? undefined : this.#forks?.deliveryOf(raisedBy);
		if (fork !== undefined) {
			const cause = deliveryCause(fork.events, this.#store());
			return cause === undefined ? undefined : { ...cause, fork: fork.key };
		}
		if (raisedBy !== undefined && raisedBy === this.orchestratorAgentId) {
			const events = this.#routerTurn?.events ?? [];
			const cause =
				events.length === 0 ? undefined : deliveryCause(events, this.#store());
			return cause === undefined
				? { kinds: ["router"], words: "リーダー (マスターとの会話)" }
				: { ...cause, words: `リーダー: ${cause.words}` };
		}
		return undefined;
	}

	/**
	 * Events went to the router itself (no fork took them, or a failed
	 * fork's were routed to it), by `sends`: what it raises now was raised in
	 * them, it is their handler (確認中) until its turn on them ends, and a
	 * `timer.elapsed` among them is its turn's (`task new --ephemeral`).
	 * Each send is its words, taken by its CLI or not yet; words it never
	 * takes are a DevHub bug (`#routerWordsLost`).
	 */
	#routed(
		events: readonly OrchestratorEvent[],
		sends: readonly RouterSend[],
	): void {
		const now = this.#now();
		const router = this.#store().orchestratorAgentId;
		const words = sends.map((send): RouterWords => {
			if (send === undefined) return { queuedAt: now, router, takenAt: now };
			const one: RouterWords = { queuedAt: now, router };
			send.then(
				(taken) => {
					if (taken) one.takenAt = this.#now();
					else this.#routerWordsLost(one, events, "its CLI never took them");
				},
				(error: unknown) => {
					this.#routerWordsLost(one, events, describeFailure(error));
				},
			);
			return one;
		});
		for (const id of eventTasks(events))
			this.#routerHandles.set(id, {
				events: events.filter((event) => eventTasks([event]).includes(id)),
				words,
				sawWorking: false,
			});
		const timer = events.some((event) => event.type === "timer.elapsed");
		// Its turn on them is ahead: open until seen working, then not. What
		// it was sent while a turn was open is that turn's too.
		this.#routerTurn = {
			router: this.#store().orchestratorAgentId,
			events: [...(this.#routerTurn?.events ?? []), ...events],
			words: [...(this.#routerTurn?.words ?? []), ...words],
			restSince: undefined,
			sawWorking: false,
			listed: this.#routerTurn?.listed === true,
			timer: timer || this.#routerTurn?.timer === true,
		};
	}

	/**
	 * The router's turn on what it was sent itself (`#routed`), or the one it
	 * made a task in: open until it is seen working, once its words were all
	 * taken, and then not, or until that router is released
	 * (`#watchRouterHandles`) — or, provisionally until the turn is read
	 * off the router's conversation (the design audit's Step 1), until its
	 * words are lost or it is not seen at them in time: a DevHub bug
	 * (`#routerTurnLate`). What it is on — the
	 * events it was sent — is the turn's
	 * and ends with it: a call the router makes after it is about none of
	 * them. A task it makes meanwhile is its own (`#madeIn`), and a
	 * `timer.elapsed` it was sent lets it make an ephemeral one.
	 */
	#routerTurn: RouterTurn | undefined;

	/**
	 * Each task a handler made, and the handler (its delivery key, `fork-3`,
	 * or `router`): 確認中 under it — never 放置, never nagged — until
	 * its pass ends, so the owner it gives the task (`agent new --task`,
	 * `task bind`) in the same pass is never raced by a delivery about the
	 * new task to another handler. Set in the same store transaction that
	 * makes the task.
	 */
	readonly #madeIn = new Map<number, string>();

	/** Whether the handler that made a task (`#madeIn`) is still at it; one gone is forgotten. */
	#madeHandling(): readonly number[] {
		const out: number[] = [];
		for (const [id, key] of this.#madeIn) {
			const on =
				key === ROUTER_KEY
					? this.#routerTurn !== undefined
					: (this.#forks?.handling(key) ?? false);
			if (on) out.push(id);
			else this.#madeIn.delete(id);
		}
		return out;
	}

	/** The router's context for the CLI: a timer's turn lets it make an ephemeral task. */
	routerContext(): SessionContext {
		const screening =
			this.#routerTurn === undefined
				? undefined
				: screeningContext(this.#routerTurn.events);
		return {
			role: "router",
			...(screening === undefined ? {} : { screening }),
			...(this.#routerTurn?.timer === true ? { timer: true as const } : {}),
		};
	}

	/**
	 * The tasks whose state lines went to the router itself (no handler
	 * took them): 確認中 until the router is seen to end a turn after them;
	 * then the loop reads the task afresh, as after a handler's pass.
	 */
	readonly #routerHandles = new Map<
		number,
		{
			readonly events: readonly OrchestratorEvent[];
			/** The sends that carried them (`#routed`). */
			readonly words: readonly RouterWords[];
			sawWorking: boolean;
		}
	>();

	/** The router's turn, and its state lines, over once seen working and then not, or with their router gone. */
	#watchRouterHandles(agents: readonly LiveAgent[]): void {
		const router = this.#store().orchestratorAgentId;
		const status = agents.find((one) => one.id === router)?.status;
		const working = status !== undefined && agentAtWork(status);
		const turn = this.#routerTurn;
		// The router the turn was sent to is gone: released or replaced, or
		// listed during the turn and not now (stopped, exited) — it has no
		// turn to run. Not because a round does not list it yet: a router
		// still launching has its turn ahead. One predicate for the turn and
		// its state lines alike.
		const gone =
			router === undefined ||
			(turn !== undefined &&
				(router !== turn.router || (status === undefined && turn.listed)));
		if (turn !== undefined) {
			// Over once seen working on its words (all taken) and then not, or
			// with its router gone. With the turn go its events:
			// decided, or the loop asks again. At work before its words were
			// taken is at something else (the person's turn): the words wait.
			if (gone) {
				if (!taken(turn.words))
					this.ports.log?.(
						`[devhub] the router's turn closed with words not taken: its router is gone (${turn.events.map((event) => event.type).join(", ")})`,
					);
				this.#closeRouterTurn(turn.words, true);
			} else if (status !== undefined) {
				turn.listed = true;
				if (working && taken(turn.words)) turn.sawWorking = true;
				else if (!working && turn.sawWorking) this.#routerTurn = undefined;
			}
			if (this.#routerTurn === turn)
				this.#routerTurnLate(
					turn,
					agents.find((one) => one.id === router),
				);
		}
		for (const [id, one] of this.#routerHandles) {
			const task = this.#store().task(id);
			if (gone) {
				this.#closeRouterTurn(one.words, true);
				continue;
			}
			// Its task finished: the line is moot, the router's turn goes on.
			if (task === undefined || task.done !== undefined) {
				this.#routerHandles.delete(id);
				continue;
			}
			if (working && taken(one.words)) one.sawWorking = true;
			// Its turn after them ended: the leader turn is over.
			else if (!working && one.sawWorking) this.#routerHandles.delete(id);
		}
	}

	/**
	 * Provisional, until the router's turn is read off its conversation
	 * (the design audit's Step 1): a router turn whose words the router,
	 * at rest, does not take, or took and is never seen at, within
	 * `FORK_TURN_WAIT_MS` — closed, and said as a DevHub bug
	 * (`router_turn_unseen`), never left open for good nor closed silently.
	 */
	#routerTurnLate(turn: RouterTurn, agent: LiveAgent | undefined): void {
		const now = this.#now();
		const minutes = (ms: number) => String(Math.round(ms / 60_000));
		let why: string | undefined;
		if (!taken(turn.words)) {
			// The router at work or waiting on the person holds its words
			// back: that is a wait, not a failure.
			const atRest =
				agent === undefined ||
				(!agentAtWork(agent.status) && !waitsOnPerson(agent));
			if (!atRest) {
				turn.restSince = undefined;
				return;
			}
			turn.restSince ??= now;
			if (now - turn.restSince < FORK_TURN_WAIT_MS) return;
			why = `メインリーダーが ${minutes(now - turn.restSince)} 分手が空いているのに、渡した語を受け取っていない`;
		} else if (!turn.sawWorking) {
			const takenAt = Math.max(...turn.words.map((one) => one.takenAt!));
			if (now - takenAt < FORK_TURN_WAIT_MS) return;
			why = `メインリーダーは渡した語を受け取ったが、${minutes(now - takenAt)} 分のあいだ一度も働いているところを見ていない`;
		} else return;
		this.#closeRouterTurn(turn.words);
		this.#routerTurnFailed("router_turn_unseen", turn.events, why);
	}

	/**
	 * The router's turn and its state lines carried by any of `words`,
	 * closed. `routerGone`: closed because its router went — all their
	 * words with them, so what becomes of those later is not said again
	 * (`#routerWordsLost`).
	 */
	#closeRouterTurn(words: readonly RouterWords[], routerGone = false): void {
		const carries = (mine: readonly RouterWords[]) =>
			mine.some((one) => words.includes(one));
		const close = (mine: readonly RouterWords[]) => {
			if (routerGone) for (const one of mine) one.routerGone = true;
		};
		close(words);
		if (this.#routerTurn !== undefined && carries(this.#routerTurn.words)) {
			close(this.#routerTurn.words);
			this.#routerTurn = undefined;
		}
		for (const [id, one] of this.#routerHandles)
			if (carries(one.words)) {
				close(one.words);
				this.#routerHandles.delete(id);
			}
	}

	/**
	 * Words for the router that its CLI never took (it went, they were
	 * cancelled, or held back): the turn on them is closed, and it is a
	 * DevHub bug (`router_turn_lost`) — what they carried is in it, a
	 * person's answer included.
	 */
	#routerWordsLost(
		words: RouterWords,
		events: readonly OrchestratorEvent[],
		why: string,
	): void {
		// Its turn already over (its router gone, said there): nothing more.
		if (words.routerGone === true) return;
		// The router they were for went (stopped, replaced) before taking
		// them: the turn is over with it, as `#watchRouterHandles` closes it
		// — the person stopping a router is no DevHub bug.
		const router = this.ports.agents().find((one) => one.id === words.router);
		if (
			words.router !== this.#store().orchestratorAgentId ||
			router === undefined ||
			router.stopping
		) {
			this.ports.log?.(
				`[devhub] the router's turn closed with words not taken: its router is gone (${events.map((event) => event.type).join(", ")})`,
			);
			this.#closeRouterTurn([words], true);
			this.publish();
			return;
		}
		this.#closeRouterTurn([words]);
		this.#routerTurnFailed(
			"router_turn_lost",
			events,
			`メインリーダーに渡した語が届かなかった (${why})`,
		);
		this.publish();
	}

	/** A router turn that failed, as a DevHub bug on its first task (else a board note). */
	#routerTurnFailed(
		kind: "router_turn_unseen" | "router_turn_lost",
		events: readonly OrchestratorEvent[],
		what: string,
	): void {
		const tasks = eventTasks(events);
		this.#anomaly({
			kind,
			subject:
				tasks.length > 0
					? tasks.map((id) => `%${String(id)}`).join(",")
					: [...new Set(events.map((event) => event.type))].join(","),
			...(tasks[0] === undefined ? {} : { taskId: tasks[0] }),
			what,
			evidence: events.map((event) => `渡したもの: ${this.events.line(event)}`),
			did: "そのターンを閉じた。タスクは次のパスで読み直す (リーダーに渡した通知は 1 回と数えたまま。マスターの回答が含まれていれば上の行にある)",
			...(this.#store().orchestratorAgentId === undefined
				? {}
				: { agentId: this.#store().orchestratorAgentId }),
		});
	}

	/** `escalation edit ID --agent A`: another of the task's agents to contact. */
	editEscalation(id: number, change: { readonly agentId: string }): Escalation {
		const one = this.#store().requireEscalation(id);
		if (!isPending(one))
			throw new Error(
				`!${String(id)} is closed: only an open question's contact agent can change.`,
			);
		this.#checkContact(one.taskId, change.agentId);
		const edited = this.#store().setEscalationAgent(id, change.agentId);
		this.publish();
		return edited;
	}

	#checkContact(taskId: number, agentId: string | undefined): void {
		const agents = this.#store().task(taskId)?.agents ?? [];
		if (agents.length === 0) {
			if (agentId !== undefined)
				throw new Error(
					`%${String(taskId)} has no agent: --agent names one of the task's (bind or start one first, or leave --agent out).`,
				);
			return;
		}
		const names = agents
			.map((one) => `${one.agentId} (${one.name})`)
			.join(", ");
		if (agentId === undefined)
			throw new Error(
				`--agent is required: the agent this question is from and the answer is for, one of %${String(taskId)}'s: ${names}. The one the task names (${pickWords(this.#store().pickAgent(taskId)!)}): ${this.#store().pickAgent(taskId)!.agent.agentId}.`,
			);
		if (!agents.some((one) => one.agentId === agentId))
			throw new Error(
				`${agentId} is not an agent of %${String(taskId)}: --agent is one of ${names}.`,
			);
	}

	/**
	 * The escalations the person is typing an answer to, replaced whole. Their
	 * words are theirs to send: until the draft is sent or cleared, no command
	 * answers, withdraws or sends back that question (`#checkNotTyping`).
	 */
	setTyping(ids: readonly number[]): void {
		this.#typing = new Set(ids);
	}

	#checkNotTyping(id: number): void {
		if (this.#typing.has(id))
			throw new EscalationError(
				`!${String(id)} is being answered by the person right now (an unsent draft): leave it. It stays open until they send or clear it.`,
			);
	}

	withdraw(id: number, note: string | undefined): Escalation {
		this.#checkNotTyping(id);
		this.#refuseRow(id);
		return this.#store().withdraw(id, note, this.#now());
	}

	/**
	 * Refused: `id` is a row of the ledger on the person's board (a CLI's
	 * prompt, DevHub's alarm) — the person's alone to answer, and it goes
	 * with its condition, never by a command.
	 */
	#refuseRow(id: number): void {
		const row = this.#boardRows().find((one) => one.board === id);
		if (row === undefined) return;
		throw new EscalationError(
			row.kind === "permission"
				? `!${String(id)} ${PERMISSION_PERSON_ONLY}`
				: `!${String(id)} is DevHub's on the person's board (${row.kind}): only the person answers it, and it goes by itself once its condition does. Leave it.`,
		);
	}

	/**
	 * The screening leader turn's verdict on a member's escalation
	 * (`escalation screen`, `docs/orchestrator.md`, "Screening: the leader's
	 * turn"): released to the board as written, once it passes the release
	 * checks (`releaseProblems`; a proceed's premise read); or sent back to
	 * its member with what is missing (withdrawn; the reason is the task's
	 * `instruction`). Its `answer` is `answerFor`'s. Logged.
	 */
	screen(id: number, given: TellScreenVerdict): Escalation {
		this.#checkNotTyping(id);
		const store = this.#store();
		const asked = store.requireEscalation(id);
		if (asked.screening === undefined)
			throw new EscalationError(
				`!${String(id)} is ${escalationState(asked)}, not waiting for screening: only the person answers what is on the board.`,
			);
		const why = given.reason.trim();
		if (why === "")
			throw new EscalationError("--reason is required: why this verdict.");
		const now = this.#now();
		let done: Escalation;
		switch (given.verdict) {
			case "release": {
				const premise =
					asked.kind === "proceed"
						? this.#proceedPremise(asked)
						: { problems: [] };
				const problems = [
					...releaseProblems({
						kind: asked.kind,
						title: asked.title,
						body: asked.question.markdown,
						links: asked.links,
						attachments: this.ports.attachmentCount?.(id) ?? 0,
					}),
					...premise.problems,
				];
				if (problems.length > 0)
					throw new EscalationError(
						`!${String(id)} cannot be released: ${problems.join(" ")} Send it back to its member (escalation screen ${String(id)} send-back --reason "<what is missing>").`,
					);
				done = store.release(id, given.by, why, now, premise.branches ?? {});
				break;
			}
			case "send-back":
				done = store.withdraw(id, `リーダーが差し戻し: ${why}`, now);
				// Its words go to the task's member as the leader's
				// instruction, sent by the loop (`Task.instruction`).
				this.#words(asked.taskId, "leader", returnedWords(id, done.title, why));
				break;
		}
		this.ports.log?.(
			`[screen] !${String(id)} (%${String(asked.taskId)}): ${given.verdict} by ${shortId(given.by)}: ${why}`,
		);
		this.observe();
		return done;
	}

	/**
	 * A `proceed`'s step, checked against the task's workflow when it is
	 * raised: the `approval` of one of its states; with exactly one such
	 * step it may be left out. With no workflow, or one with no step, a
	 * `proceed` names none. The step, or the refusal.
	 */
	#proceedStep(taskId: number, step: string | undefined): string | undefined {
		const task = this.#store().task(taskId);
		if (task === undefined) return step;
		const name = `%${String(taskId)}`;
		const states = this.#taskWorkflow(task)?.states ?? [];
		const steps = [
			...new Set(
				states.flatMap((one) =>
					one.approval === undefined ? [] : [one.approval],
				),
			),
		];
		if (steps.length === 0) {
			if (step === undefined) return undefined;
			throw new EscalationError(
				`--step ${JSON.stringify(step)}: ${name}'s workflow has no gated state (no approval = "<step>"); leave --step out.`,
			);
		}
		const chosen = step ?? (steps.length === 1 ? steps[0] : undefined);
		if (chosen === undefined)
			throw new EscalationError(
				`a proceed in ${name}'s workflow names the step it asks to enter: --step ${steps.join(" | ")}.`,
			);
		if (!steps.includes(chosen))
			throw new EscalationError(
				`--step ${JSON.stringify(chosen)} is not a step of ${name}'s workflow (${steps.join(", ")}): a step is a state's approval = "<step>".`,
			);
		return chosen;
	}

	/**
	 * The premise DevHub records for a `proceed` at release: the task's pull
	 * request and its head as read from GitHub (docs/orchestrator.md, the
	 * release checks), kept in the escalation's premise by the pull
	 * request's key. A head not read yet refuses the release (and is read
	 * now), never recorded as missing.
	 */
	#proceedPremise(asked: Pick<Escalation, "taskId">): {
		readonly branches?: Readonly<Record<string, string>>;
		readonly problems: readonly string[];
	} {
		const task = this.#store().task(asked.taskId);
		const pull = task === undefined ? undefined : this.#taskPull(task);
		if (pull === undefined) return { problems: [] };
		if (pull.head === undefined) {
			void this.readCards({
				operation: "escalation screen",
				tasks: [asked.taskId],
				fresh: true,
			}).catch(() => undefined);
			return {
				problems: [
					`the head of its pull request ${pull.key} has not been read from GitHub yet (DevHub reads it now): try again in a moment.`,
				],
			};
		}
		return { branches: { [pull.key]: pull.head }, problems: [] };
	}

	/**
	 * A named wrong turn chosen (`model/decoys.ts`): logged as `decoy
	 * <name>` and counted by the role that chose it — repeated choices are a
	 * sign the instructions need work. Nothing is carried out: its answer is
	 * what the caller refuses with.
	 */
	decoy(
		name: DecoyName,
		role: string,
		values: Readonly<Record<string, string>> = {},
	): string {
		this.#decoys = countDecoy(this.#decoys, name, role);
		this.ports.log?.(
			`[decoy] decoy ${name} by ${role} (${String(this.#decoys[decoyKey(name, role)] ?? 0)} so far)`,
		);
		this.publish();
		return decoyAnswer(name, values);
	}

	/** How often each decoy was chosen, by role (`decoy`). */
	get decoyCounts(): DecoyCounts {
		return this.#decoys;
	}

	#decoys: DecoyCounts = {};

	/**
	 * `escalation reraise N` (docs/orchestrator.md, "Raising one"):
	 * withdrawn escalation `id` raised again, cheaply — its kind, step,
	 * title, body, links and contact kept, `changes` applied — by the path
	 * of its kind: a member's to the leader's screening, `done` to the board
	 * (re-checked as `task done` is).
	 */
	reraiseEscalation(
		id: number,
		changes: {
			readonly title?: string;
			readonly markdown?: string;
			readonly kind?: EscalationKind;
		},
		raisedBy?: string,
	): Escalation {
		const store = this.#store();
		const old = store.requireEscalation(id);
		const kind = changes.kind ?? old.kind;
		if (kind === "done") {
			const task = store.requireTask(old.taskId);
			const refusal = this.#doneRefusal(task);
			if (refusal !== undefined) throw refusal;
		}
		const screened = old.origin === "member" && kind !== "done";
		const task = store.requireTask(old.taskId);
		const reading = this.#taskWorkflow(task)?.reading;
		const step =
			kind === "proceed" ? this.#proceedStep(old.taskId, old.step) : undefined;
		const raised = store.reraise(id, changes, this.#now(), {
			...optionalCause(this.#causeOf(raisedBy)),
			...(screened ? { screeningBy: old.agentId ?? raisedBy ?? "member" } : {}),
			...(step === undefined ? {} : { step }),
			...(reading?.kind === "matched"
				? { workflowState: reading.state.name }
				: {}),
		});
		this.ports.log?.(
			`[escalation] !${String(id)} raised again as !${String(raised.id)} (${raised.kind})`,
		);
		this.observe();
		return raised;
	}

	/** Escalation `id`, open: the store keeps no other. */
	escalation(id: number): Escalation | undefined {
		return this.#store().escalation(id);
	}

	escalations(): readonly Escalation[] {
		return this.#store().escalations();
	}

	/** The id `raise` will give the next one: its pictures' folder is named for it. */
	nextEscalationId(): number {
		return this.#store().nextEscalationId;
	}

	/**
	 * The person's answer, from the window. "Yes" is checked against its
	 * premise — the branch heads read now — and carried out, or, the
	 * premise moved (an answer in the race with DevHub's withdrawal),
	 * nothing is carried out and it is withdrawn; words are the
	 * orchestrator's to act on. Either way the orchestrator is told as
	 * `human.answered`, with what moved when it had. An answer to one
	 * already closed changes nothing and tells nothing
	 * (`escalationRules.ts`).
	 *
	 * Closing it, recording the decision and telling who acts on it are one
	 * synchronous step: nothing is awaited once it is closed, so a restart
	 * cannot lose the answer, and one `transaction`, so the store's listeners
	 * (the invariant's rule-kind conditions) first look once the answer is
	 * recorded and on its way — never at a question closed with no answer.
	 */
	async answer(
		id: number,
		markdown: string,
		choice?: string,
		/** The person's pictures with it: kept in its folder, for the leader. */
		pictures: readonly PictureUpload[] = [],
	): Promise<Escalation | undefined> {
		// A row of the ledger on the board: answered, it is no escalation.
		// A prompt's answer goes to its CLI, in words alone.
		const row = this.#boardRows().find((one) => one.board === id);
		if (row !== undefined) {
			const prompt = row.kind === "permission" || row.kind === "question";
			if (prompt && pictures.length > 0)
				throw new EscalationError(
					`!${String(id)} の答えはエージェントの CLI の確認に直接届く: 届くのは言葉だけで、画像は付けられない。画像を外して答える。`,
				);
			if (row.kind === "permission")
				await this.#answerPermission(row, markdown, choice);
			else if (row.kind === "question")
				await this.#answerQuestion(row, markdown, choice);
			else this.#answerRow(row, markdown, choice, pictures);
			return undefined;
		}
		const asked = this.#store().escalation(id);
		if (asked !== undefined)
			this.#refuseUnreachableAnswer(asked, choice ?? markdown, "person");
		const heads = await this.#premiseHeads(id);
		const { escalation, observe, narrow, close } = this.#store().transaction(
			() => this.#answerNow(id, markdown, heads, choice, pictures),
		);
		// 「完了」 on the task's `done`: closed at once, by rule, with the
		// cleanup (a cleanup that fails is raised on the task by it).
		if (close !== undefined) {
			const task = this.#store().task(close);
			if (task !== undefined)
				this.#unattended(
					close,
					"「完了」の後の後片付け",
					this.#closeNow(task, "マスターの「完了」", undefined),
				);
		}
		if (observe) this.observe();
		// Not awaited: the answer is closed, recorded and sent already.
		if (narrow !== undefined) void this.#sendRelated(escalation, narrow);
		return escalation;
	}

	/**
	 * The person's answer to a row of the ledger on the board (a prompt's
	 * or an alarm's: docs/orchestrator.md, "Answers"). 「リトライ」: DevHub
	 * does again what it found (`#retryRow`). Words: the master's decision,
	 * for the leader's turn about its task as a report's are, or with no
	 * task for the main leader (none: refused); the row is answered (`Standing.answered`) and off the board while its
	 * condition stands (a failure's row, with no condition, goes). Pictures
	 * reach no one: refused.
	 */
	#answerRow(
		row: BoardRow,
		markdown: string,
		choice: string | undefined,
		pictures: readonly PictureUpload[],
	): void {
		const id = `!${String(row.board)}`;
		const [title = ""] = row.text.split("\n");
		const retry =
			choice === RETRY_OPTION ||
			(choice === undefined && markdown.trim() === RETRY_OPTION);
		if (pictures.length > 0)
			throw new EscalationError(
				`${id} は DevHub の警報で、画像を読む者がいない: 画像を外して答える。`,
			);
		if (retry && retryOf(row) === undefined)
			throw new EscalationError(
				`${id} には「${RETRY_OPTION}」がない: 言葉で答える。`,
			);
		const words = markdown.trim();
		if (!retry && words === "")
			throw new EscalationError(`${id} への答えに言葉がない。`);
		this.#personActs += 1;
		if (retry) {
			this.#retryRow(row);
			this.ports.log?.(
				`[devhub] ${id} (${row.kind} ${row.subject}) ${RETRY_OPTION}: run again`,
			);
			this.observe();
			return;
		}
		// The words go where a report's go: about a task, to the leader's
		// turn about it (its `escalation_answer`); about none, to the main
		// leader. With no one to take them, refused: nothing is consumed.
		const about = parseSubject(row.subject);
		const task =
			about?.kind === "task" ? this.#store().task(about.id) : undefined;
		const router = this.orchestratorAgentId;
		if (task === undefined && router === undefined)
			throw new EscalationError(
				`${id} への言葉を渡すメインリーダーがいない: メインリーダーを起動してから答えるか、「${RETRY_OPTION}」を選ぶ。`,
			);
		const now = this.#now();
		if (task !== undefined) {
			const names = new Map(
				this.ports.agents().map((one) => [one.id, one.name]),
			);
			const event: Extract<OrchestratorEvent, { type: "human.answered" }> = {
				type: "human.answered",
				task: { id: task.id, title: task.title },
				escalationId: row.board,
				title,
				agents: task.agents
					.filter((one) => names.has(one.agentId))
					.map((one) => ({ id: one.agentId, name: names.get(one.agentId)! })),
				answers: [{ text: words }],
			};
			this.#decideFrom(event);
			this.#store().setLoopFields(task.id, (was) => ({
				escalationAnswers: [
					...(was.escalationAnswers ?? []),
					{
						escalation: row.board,
						at: now,
						event: event as unknown as Readonly<Record<string, unknown>>,
					},
				],
			}));
		} else {
			this.#decide(
				{ kind: "answer", words, context: `${id}「${title}」` },
				{ escalation: row.board },
			);
			this.#deliver(
				router!,
				routerSummaryMessage([
					summaryLine(
						id,
						`マスターが DevHub の警報「${title}」に答えた: 「${words}」`,
					),
				]),
			);
		}
		// A failure has no condition that stands: answered, it is gone. A
		// condition's row stays answered, off the board, while it holds.
		this.#store().setStandings(
			(one) => sameCondition(one, row),
			(rows) =>
				STANDING_KINDS[row.kind].failure === true
					? []
					: rows.map((one) => ({ ...one, answered: now })),
		);
		this.ports.log?.(
			`[devhub] ${id} (${row.kind} ${row.subject}) answered in words: for ${task === undefined ? "the main leader" : `the leader (%${String(task.id)}'s escalation_answer)`}`,
		);
		this.observe();
	}

	/**
	 * 「リトライ」 on a row of the board: DevHub does again what it found.
	 * A notice turned to the person is the leader's again, counted afresh
	 * (`promoted`). A failure's row goes (`KindRule.failure`), as does the
	 * unread cards'
	 * (they are looked at afresh: still unread, a new row with a new
	 * number); no usable profile has its hold lifted now, its row standing
	 * while it still holds.
	 */
	#retryRow(row: BoardRow): void {
		// Turned to the person: its count starts again, for the leader.
		if (promoted(row))
			this.#store().setStandings(
				(one) => sameCondition(one, row),
				(rows) =>
					rows.map(({ board: _board, answered: _answered, ...rest }) => ({
						...rest,
						given: 0,
					})),
			);
		if (STANDING_KINDS[row.kind].failure === true)
			this.#store().setStandings(
				(one) => sameCondition(one, row),
				() => [],
			);
		// A condition's: what holds is tried again now, the row standing
		// while it still holds.
		if (row.kind === "github_unread") this.#setRows("github_unread", () => []);
		if (row.kind === "no_profile") this.#forks?.retryHeld();
	}

	/**
	 * The person's answer to a permission prompt's row on the board: the
	 * CLI's choice it names (a quick reply), or words alone — the deny that
	 * takes a message — delivered to the prompt; answered once delivered
	 * (off the board while the prompt still reads), gone with the prompt.
	 * Not the orchestrator's to act on: the agent goes on by itself.
	 * Refused with why when it cannot be delivered, never dropped.
	 */
	async #answerPermission(
		row: BoardRow,
		markdown: string,
		choice: string | undefined,
	): Promise<void> {
		const { agentId, request } = promptOf(row)!;
		const short = shortId(agentId);
		const live = this.ports.agents().find((one) => one.id === agentId);
		if (live === undefined)
			throw new EscalationError(
				`agent=${short} はもういない: この権限の確認には答えを届けられない (次の見回りで盤から消える)。`,
			);
		const ask = live.permission;
		if (ask?.request !== request)
			throw new EscalationError(
				`agent=${short} はもうこの権限の確認を待っていない (会話で答えられたか、取り下げられた): 答えは届けていない。`,
			);
		const words = markdown.trim();
		const picked =
			choice !== undefined
				? ask.choices.find((one) => one.label === choice)
				: ask.choices.find((one) => one.tone === "deny" && one.takesText);
		if (picked === undefined)
			throw new EscalationError(
				choice !== undefined
					? `「${choice}」は agent=${short} の CLI の選択肢にない: ${ask.choices.map((one) => `「${one.label}」`).join(" ")} のどれか。`
					: `agent=${short} の CLI は理由つきの拒否を受け付けない: ${ask.choices.map((one) => `「${one.label}」`).join(" ")} のどれかを選ぶ。`,
			);
		const text =
			picked.takesText && words !== "" && words !== picked.label
				? words
				: undefined;
		if (this.ports.answerRequest === undefined)
			throw new EscalationError(
				"この DevHub はエージェントの権限の確認に答えられない: エージェントの会話で答える。",
			);
		try {
			await this.ports.answerRequest(agentId, request, {
				kind: "choice",
				choiceId: picked.id,
				text,
			});
		} catch (error: unknown) {
			throw new EscalationError(
				`agent=${short} に答えを届けられなかった: ${describeFailure(error)}`,
			);
		}
		// Answered: off the board while its CLI still shows the prompt. One
		// gone while the answer was on its way (a pass saw the prompt go)
		// was delivered all the same.
		this.#answered(row);
		this.ports.log?.(
			`[devhub] permission !${String(row.board)} agent=${short} request=${request}: ${picked.label}${text === undefined ? "" : " (with a message)"}`,
		);
		this.publish();
	}

	/** Prompt row `row` answered on the board: off it while it still holds. */
	#answered(row: Standing): void {
		const now = this.#now();
		this.#store().setStandings(
			(one) => sameCondition(one, row),
			(rows) => rows.map((one) => ({ ...one, answered: now })),
		);
	}

	/**
	 * Each managed agent's permission prompt (docs/orchestrator.md, "The
	 * ledger"): a row to the person about the agent's task while the prompt
	 * is there (`permission`), on the board under its number, gone with
	 * the prompt (answered, here or in the conversation; withdrawn; the
	 * agent gone). Recorded before the loop looks. An agent on no task is
	 * left alone: its conversation shows the prompt.
	 */
	#watchPermissions(agents: readonly LiveAgent[]): void {
		const store = this.#store();
		const holding = agents.flatMap((agent): Condition[] => {
			const ask = agent.permission;
			const task =
				ask === undefined ? undefined : store.taskOfAgent(agent.id, agents);
			if (ask === undefined || task === undefined) return [];
			const deny = ask.choices.find(
				(one) => one.tone === "deny" && one.takesText,
			);
			return [
				{
					subject: taskSubject(task.id),
					kind: "permission",
					marks: permissionRule(agent.id, ask.request),
					text: [
						`権限の確認: ${agent.name} (agent=${shortId(agent.id)})`,
						`%${String(task.id)}「${task.title}」のエージェント **${agent.name}** (agent=${shortId(agent.id)}) が、CLI の権限の確認で止まっている。`,
						ask.what,
						`## 答え方`,
						`下の選択肢は CLI のもの。${deny === undefined ? "" : `選択肢を押さずに書いて送ると「${deny.label}」になり、書いたことが理由としてエージェントに届く。`}会話で答えても、盤から消える。`,
					].join("\n\n"),
				},
			];
		});
		const before = this.#rows("permission");
		for (const one of holding)
			if (!before.some((was) => sameCondition(was, one)))
				this.ports.log?.(
					`[devhub] permission ${one.subject} ${one.marks}: on the board`,
				);
		// At a launch, before the open agents' sessions are read, an agent
		// that outlived DevHub may not show its prompt yet: a row is not
		// cleared on that, so a prompt still standing keeps its number.
		const read = this.ports.sessionsRead?.() ?? true;
		this.#reconcile(
			"permission",
			holding,
			read
				? undefined
				: (one) => holding.some((each) => sameCondition(each, one)),
		);
	}

	/**
	 * Whether task `id`'s member has escalated — the one predicate for it
	 * ("One escalation per task"): one of its escalations is pending
	 * (`escalatedOn`: waiting for screening, on the board — never one sent
	 * back, answered or withdrawn), a row about it is on the board (a
	 * prompt, DevHub's alarm), or its CLI waits on the person now (a
	 * question or a permission prompt, even before its row is recorded).
	 * The loop's nag and a nag on its way read it. The loop's own notices
	 * (`stalled`, `start_member`) read it with `turned` false: a notice
	 * turned to the person (`turnedOnBoard`) is a condition said, not the
	 * member waiting on the person, and counting it would have a notice's
	 * own row clear it. Not the illegal-waiting watch: that skips only a
	 * turn waiting on the person (`agentWorks`).
	 */
	#escalated(
		id: number,
		escalations: readonly Escalation[] = this.#store().escalationsOf(id),
		turned = true,
	): boolean {
		const task = this.#store().task(id);
		const rows = this.#boardRows(taskSubject(id)).some(
			(one) => turned || !turnedOnBoard(one),
		);
		if (task === undefined) return rows || escalatedOn(escalations);
		const { asks } = this.#memberState(
			task,
			this.ports.agents(),
			escalations,
			undefined,
		);
		return asks.prompt || asks.question || rows || escalatedOn(escalations);
	}

	/**
	 * A managed agent on no task that asks (docs/orchestrator.md, "The
	 * ledger"). A task's member's question is a row on its task
	 * (`question`, `#noticeConditions`), given by the loop to a leader
	 * turn about the task, and onto the board as the question it is when
	 * no leader settles it; it goes with the question.
	 */
	#watchQuestions(agents: readonly LiveAgent[]): void {
		const store = this.#store();
		// A managed agent on no task that asks: no leader turn is about it,
		// so no one would ever answer — DevHub's alarm while it asks (the
		// ledger's `question_untasked`, about the agent), gone with it.
		const before = this.#rows("question_untasked");
		const holding = agents.flatMap((agent) =>
			agent.question !== undefined &&
			store.taskOfAgent(agent.id, agents) === undefined &&
			this.#managed(agent.id)
				? [
						{
							subject: subjectKey({ kind: "agent", id: agent.id }),
							kind: "question_untasked" as const,
							marks: agent.question.request,
							text: [
								`管理下のエージェント ${agent.name} (agent=${shortId(agent.id)}) がタスクなしで質問して待っている`,
								"",
								`- 質問: ${agent.question.questions[0]?.header ?? "質問"}`,
								"",
								"DevHub はリーダーにも盤の質問にも送っていない (タスクに付ければ、その質問はリーダーに届く)。",
							].join("\n"),
						},
					]
				: [],
		);
		for (const one of holding)
			if (!before.some((was) => sameCondition(was, one)))
				this.ports.log?.(
					`[devhub] question_untasked ${one.subject} request=${one.marks}: on the board`,
				);
		this.#reconcile("question_untasked", holding);
	}

	/** The live question a `question` notice's marks name (its rule), on task `task`. */
	#questionOf(
		task: Task,
		marks: string,
	): { readonly agent: LiveAgent; readonly ask: QuestionAsk } | undefined {
		const agents = this.ports.agents();
		for (const agent of agents) {
			const ask = agent.question;
			if (
				ask !== undefined &&
				questionRule(agent.id, ask.request) === marks &&
				this.#taskOf(agent.id, agents)?.id === task.id
			)
				return { agent, ask };
		}
		return undefined;
	}

	/**
	 * The loop's `question`: task `task`'s member's question due
	 * (`noticesDue`, `question`), to a leader turn of its own; counted once
	 * the turn was accepted, so a restart gives it no third send.
	 */
	#askQuestion(task: Task): void {
		const [due] = standingsDue(this.#taskRows(task.id, "leader"), "question");
		if (due === undefined) return;
		const found = this.#questionOf(task, due.marks);
		// The notice is read off the live questions this same pass.
		if (found === undefined) {
			this.#anomaly({
				kind: "question_lost",
				subject: `%${String(task.id)} ${due.marks}`,
				taskId: task.id,
				what: `%${String(task.id)} のメンバーの質問の通知 (${due.marks}) が待っている質問を指していない`,
				evidence: [`通知: ${due.text}`],
				did: "リーダーには送っていない",
			});
			return;
		}
		// No leader to take it — none assigned, or the one listed is gone:
		// the member would wait on nobody.
		const reach = this.#leaderReach();
		if (reach === "starting") return;
		if (reach === "gone") {
			this.#forwardQuestion(
				found.agent,
				task,
				found.ask,
				this.#store().orchestratorAgentId === undefined
					? "リーダーが割り当てられていない: DevHub がマスターに回した"
					: "リーダーが動いていない (止まった): DevHub がマスターに回した",
			);
			this.ports.log?.(
				`[devhub] ${due.marks}: no leader running: forwarded to the board`,
			);
			return;
		}
		const sent = this.events.turn({
			type: QUESTION_EVENT,
			task: { id: task.id, title: task.title },
			text: memberQuestionMessage(found.agent, task, found.ask, due.given),
			conditions: [conditionOf(due)],
		});
		// A leader is listed: the turn is never refused.
		if (!sent) {
			this.#anomaly({
				kind: "question_not_sent",
				subject: `%${String(task.id)} ${due.marks}`,
				taskId: task.id,
				what: `%${String(task.id)} のメンバーの質問 (${due.marks}) をリーダーのターンにできなかった (リーダーは一覧にいる)`,
				evidence: [`通知: ${due.text}`],
				did: "送っていない: 次のパスでもう一度試す",
			});
			return;
		}
		this.ports.log?.(
			`[devhub] ${due.marks}: given to the leader${due.given > 0 ? " again: its turn ended without an answer" : ""}`,
		);
	}

	/**
	 * Member `agent`'s question `ask` on task `task` onto the person's
	 * board: its row (`question`, made now when the pass has not yet), under
	 * its number, `why` the note it shows (`questionPrompt`). Already there:
	 * as it is. Its number.
	 */
	#forwardQuestion(
		agent: LiveAgent,
		task: Task,
		ask: QuestionAsk,
		why: string,
	): number {
		const marks = questionRule(agent.id, ask.request);
		const subject = taskSubject(task.id);
		const same = (one: Standing) =>
			one.subject === subject && one.kind === "question" && one.marks === marks;
		const now = this.#now();
		this.#setTaskRows(task.id, "leader", (rows) =>
			rows.some(same)
				? rows
				: [
						...rows,
						{
							subject,
							kind: "question",
							marks,
							text: questionText(agent, ask),
							at: now,
							given: 0,
						},
					],
		);
		this.#store().toBoard(same, why);
		this.publish();
		return this.#store().standings().find(same)!.board!;
	}

	/**
	 * `agent forward A REQUEST`: the leader passes a member's question to
	 * the master, on the board. Refused unless it is a managed member's
	 * open question.
	 */
	forwardQuestion(
		agentId: string,
		request: string,
		note: string | undefined,
	): EscalationWire {
		const agent = this.ports.agents().find((one) => one.id === agentId);
		const ask = agent?.question;
		if (agent === undefined || ask?.request !== request)
			throw new EscalationError(
				`${agentId} is not waiting on question ${request} (answered, or never asked): devhub --tell agent requests ${agentId}.`,
			);
		const task = this.#taskOf(agentId);
		if (task === undefined)
			throw new EscalationError(
				`${agentId} is on no task: only a managed member's question goes to the board.`,
			);
		const answered = this.#taskRows(task.id, "leader").find(
			(one) =>
				one.kind === "question" &&
				one.marks === questionRule(agentId, request) &&
				one.answered !== undefined,
		);
		if (answered !== undefined)
			throw new EscalationError(
				`the person answered ${agentId}'s question ${request} on the board already: the answer is on its way to it.`,
			);
		const why = note?.trim() ?? "";
		const id = this.#forwardQuestion(
			agent,
			task,
			ask,
			why === "" ? "マスターにしか決められない" : why,
		);
		return this.#boardWire(this.#boardRows().find((one) => one.board === id)!);
	}

	/**
	 * The person's answer to a member's question on the board: a quick
	 * reply is that option; words are the free answer to each question.
	 * Delivered to the member's pending question, then answered (off the
	 * board while it still reads); refused with why when it cannot be
	 * delivered.
	 */
	async #answerQuestion(
		row: BoardRow,
		markdown: string,
		choice: string | undefined,
	): Promise<void> {
		const { agentId, request } = promptOf(row)!;
		const short = shortId(agentId);
		const live = this.ports.agents().find((one) => one.id === agentId);
		const ask = live?.question;
		if (ask?.request !== request)
			throw new EscalationError(
				live === undefined
					? `agent=${short} はもういない: 質問には答えを届けられない (次の見回りで盤から消える)。`
					: `agent=${short} はもうこの質問を待っていない (会話で答えられたか、取り下げられた): 答えは届けていない。`,
			);
		const words = markdown.trim();
		const values: Record<string, string | readonly string[]> = {};
		for (const question of ask.questions) {
			const picked =
				choice !== undefined &&
				question.options.some((one) => one.label === choice)
					? choice
					: undefined;
			const given = picked ?? words;
			if (
				picked === undefined &&
				!question.allowsOther &&
				!question.options.some((one) => one.label === words)
			)
				throw new EscalationError(
					`「${question.header}」は選択肢 (${question.options.map((one) => `「${one.label}」`).join(" ")}) のどれかで答える。`,
				);
			values[question.id] = question.multiSelect ? [given] : given;
		}
		if (this.ports.answerRequest === undefined)
			throw new EscalationError(
				"この DevHub はエージェントの質問に答えられない: エージェントの会話で答える。",
			);
		try {
			await this.ports.answerRequest(agentId, request, {
				kind: "answers",
				values,
			});
		} catch (error: unknown) {
			throw new EscalationError(
				`agent=${short} に答えを届けられなかった: ${describeFailure(error)}`,
			);
		}
		// Answered: while its CLI still shows the question (the answer on its
		// way), it is not given or put on the board again — a second answer
		// would go to the same request.
		this.#answered(row);
		this.ports.log?.(
			`[devhub] question !${String(row.board)} agent=${short} request=${request}: answered on the board`,
		);
		this.publish();
	}

	/** `answer` once the premise is read. `observe`: recheck what can run. */
	#answerNow(
		id: number,
		markdown: string,
		heads: Readonly<Record<string, string>>,
		choice: string | undefined,
		pictures: readonly PictureUpload[],
	): {
		readonly escalation: Escalation;
		readonly observe: boolean;
		/** The related ones are to be picked and sent after it. */
		readonly narrow?: {
			readonly text: string;
			readonly candidates: readonly OtherEscalation[];
		};
		/** 「完了」 on this task's `done`: it is closed next. */
		readonly close?: number;
	} {
		const { escalation: answered, outcome } = this.#answerIn(
			id,
			markdown,
			heads,
			choice,
		);
		if (outcome.kind === "unchanged")
			return { escalation: answered, observe: false };
		const task = this.#store().task(answered.taskId);
		// What DevHub carries out by rule reaches no model: pictures with it
		// would be read by no one. Refused before anything is kept (the
		// transaction puts the answer back).
		if (
			pictures.length > 0 &&
			answered.kind === "done" &&
			outcome.kind === "accepted" &&
			task?.done === undefined
		)
			throw new EscalationError(
				`!${String(id)} のこの答えは DevHub が規則どおりに実行するだけで、リーダーには届かない: 画像は読まれないので付けられない。画像を外すか、言葉で答える。`,
			);
		this.#personActs += 1;
		// 「すすめてよい」 on a proceed, its premise unchanged: its step is
		// recorded (`Task.approvals`), which lets the task enter the state
		// that needs it. The answer still goes to the leader (below), like
		// 直してほしい, which records nothing; a premise that moved records
		// nothing either (the leader is told 「前提が変わっていた」).
		if (
			answered.kind === "proceed" &&
			outcome.kind === "accepted" &&
			task !== undefined &&
			task.done === undefined
		)
			this.#recordProceed(answered, task);
		// 「完了」 on the task's `done`: closed at once, by rule — the leader
		// is not asked; the main leader is told, and the decision log has it.
		if (
			answered.kind === "done" &&
			outcome.kind === "accepted" &&
			task !== undefined &&
			task.done === undefined
		) {
			// The person's words with 「完了」 are its supplement: kept.
			const said = answerWords({
				text: answered.answer?.markdown ?? markdown,
				...(answered.answer?.option === undefined
					? {}
					: { option: answered.answer.option }),
			});
			this.#decide(
				{
					kind: "answer",
					words: said,
					context: `!${String(answered.id)}「${answered.title}」`,
				},
				{ task: answered.taskId, escalation: answered.id },
			);
			this.#copyAnswer(
				answered.id,
				undefined,
				said,
				`%${String(answered.taskId)} の完了の報告。DevHub がタスクを閉じる`,
			);
			this.ports.log?.(
				`[task.done] !${String(answered.id)}: the person's 「${DONE_YES}」: %${String(answered.taskId)} is closed`,
			);
			return { escalation: answered, observe: true, close: task.id };
		}
		const moved =
			outcome.kind === "stale"
				? outcome.reasons
				: outcome.kind === "answered"
					? outcome.moved
					: undefined;
		const names = new Map(this.ports.agents().map((one) => [one.id, one.name]));
		// "Yes" to the recommendation, carried out, its contact agent running:
		// the answer goes straight to that agent — no handler session. A
		// recommendation is safe on its own; the person's answer settles no
		// other question by itself (words would). Logged as any answer; a
		// gate the question took off its task waits for the plan review.
		const open = this.#otherEscalations(answered);
		const narrow =
			open !== undefined && this.#narrows(open)
				? {
						text: answered.answer?.markdown ?? markdown,
						candidates: open,
					}
				: undefined;
		const others = narrow === undefined ? open : undefined;
		// Kept in the escalation's folder, beside its question's attachments:
		// the event holds their paths, and goes wherever the answer waits.
		const kept = this.#keepPictures(
			{ kind: "escalation", id: answered.id },
			`answer-${String(this.#now())}`,
			pictures,
		);
		const event: Extract<OrchestratorEvent, { type: "human.answered" }> = {
			type: "human.answered",
			task: {
				id: answered.taskId,
				...(task === undefined ? {} : { title: task.title }),
			},
			escalationId: answered.id,
			title: answered.title,
			// Named as the person sees them, with the id to address them by:
			// the contact agent alone when it runs, else the task's that run.
			agents: (task?.agents ?? [])
				.filter((one) => names.has(one.agentId))
				.filter(
					(one) =>
						answered.agentId === undefined ||
						!names.has(answered.agentId) ||
						one.agentId === answered.agentId,
				)
				.map((one) => ({ id: one.agentId, name: names.get(one.agentId)! })),
			...(answered.agentId === undefined ? {} : { contact: answered.agentId }),
			answers: [
				{
					text: answered.answer?.markdown ?? markdown,
					...(answered.answer?.option === undefined
						? {}
						: { option: answered.answer.option }),
					...(kept.length === 0 ? {} : { pictures: kept }),
				},
			],
			...(moved === undefined || moved.length === 0
				? {}
				: { premiseMoved: moved }),
			...(outcome.kind === "accepted" && answered.recommendation !== undefined
				? {
						accepted: { recommendation: answered.recommendation.text },
					}
				: {}),
			...(others === undefined ? {} : { others }),
			...(narrow === undefined ? {} : { othersFollow: true as const }),
		};
		// The person's answer goes to the leader, never straight to the
		// member (`docs/orchestrator.md`, "The person's answer, and the leader's"): the task's
		// `escalation_answer`, given by the loop to a leader turn about the
		// task, which acts on it — instructs the member, starts another,
		// re-plans. In the decision log at once.
		this.#decideFrom(event);
		// After any answer before it still on its way: each goes, in order.
		this.#store().setLoopFields(answered.taskId, (now) => ({
			escalationAnswers: [
				...(now.escalationAnswers ?? []),
				{
					escalation: answered.id,
					at: this.#now(),
					event: event as unknown as Readonly<Record<string, unknown>>,
				},
			],
		}));
		this.ports.log?.(
			`[devhub] !${String(answered.id)} answered by the person: for the leader (%${String(answered.taskId)}'s escalation_answer)`,
		);
		return {
			escalation: answered,
			observe: true,
			...(narrow === undefined ? {} : { narrow }),
		};
	}

	/**
	 * 「すすめてよい」 on proceed `answered`: its step recorded on `task`
	 * (`Task.approvals`), with the premise it was released on — the task's
	 * `premiseRev` and the pull request's head DevHub read then. A proceed
	 * with no step (no gated state) records nothing. Logged.
	 */
	#recordProceed(answered: Escalation, task: Task): void {
		const step = answered.step;
		if (step === undefined) return;
		const premiseRev =
			answered.premise?.tasks[String(task.id)] ?? task.premiseRev;
		const head = Object.entries(answered.premise?.branches ?? {}).find(
			([key]) => isPullKey(key),
		)?.[1];
		this.#store().setLoopFields(task.id, (now) => ({
			approvals: {
				...now.approvals,
				[step]: {
					escalation: answered.id,
					at: this.#now(),
					premiseRev,
					...(head === undefined ? {} : { head }),
				},
			},
		}));
		this.ports.log?.(
			`[proceed] %${String(task.id)}: the person let it proceed to the step "${step}" (!${String(answered.id)}${head === undefined ? "" : `, head ${head.slice(0, 7)}`})`,
		);
	}

	/**
	 * The main leader is told every answer of the person's, whoever it went
	 * to (`where`: to whom, and who acts on it), as a fork's work is
	 * (`[リーダー] !N: …` under `fork_summaries`): a record, answered 「了解」.
	 * Not when it is the answer's addressee itself (its own 「DevHub への要望:」),
	 * nor when the answer went to it as the delivery (no fork took it).
	 * Nothing of it goes to the decision log beyond what the answer does.
	 */
	#copyAnswer(
		id: number,
		addressee: string | undefined,
		words: string,
		where: string,
	): void {
		const router = this.orchestratorAgentId;
		if (router === undefined || addressee === router) return;
		this.#deliver(
			router,
			routerSummaryMessage([
				summaryLine(
					`!${String(id)}`,
					`マスターが答えた (${where}。中継は要らない): 「${words}」`,
				),
			]),
		);
	}

	/**
	 * The person's answer, given to the store: or, the escalation closed and
	 * gone (only ids below the counter were ever given), refused as closed —
	 * a duplicate or late answer changes nothing.
	 */
	#answerIn(
		id: number,
		markdown: string,
		heads: Readonly<Record<string, string>>,
		choice?: string,
	): {
		readonly escalation: Escalation;
		readonly outcome: AnswerOutcome;
	} {
		const asked = this.#store().escalation(id);
		if (asked === undefined) {
			const closed = this.#store().requireEscalation(id);
			return {
				escalation: closed,
				outcome: { kind: "unchanged", state: escalationState(closed) },
			};
		}
		return this.#store().answer(
			id,
			markdown,
			this.#now(),
			(name) => heads[name],
			undefined,
			choice,
		);
	}

	/** The branch heads `id`'s premise names, read now; none for a closed one. */
	async #premiseHeads(id: number): Promise<Readonly<Record<string, string>>> {
		const asked = this.#store().escalation(id);
		const names = Object.keys(asked?.premise?.branches ?? {});
		if (asked === undefined || names.length === 0) return {};
		// An approval's pull request (by its key): its head read from GitHub
		// now; one that cannot be read is left out (the premise is not known
		// to hold, so nothing is recorded).
		const pulls = names.filter(isPullKey);
		const branches = names.filter((one) => !isPullKey(one));
		const heads: Record<string, string> = {};
		if (pulls.length > 0) {
			const failed = await this.readCards({
				operation: "approval",
				links: pulls,
				fresh: true,
				tolerate: true,
			}).catch(() => undefined);
			this.#takeCards();
			if (failed !== undefined)
				for (const key of pulls) {
					const head = this.#reading().byKey?.get(key)?.pull?.head;
					if (
						head !== undefined &&
						!failed.some((one) => cardKeyOf(one.url) === key)
					)
						heads[key] = head;
				}
		}
		if (branches.length > 0 && this.ports.branchHeads !== undefined)
			Object.assign(
				heads,
				await this.ports.branchHeads(asked.taskId, branches).catch(() => ({})),
			);
		return heads;
	}

	/**
	 * DevHub's handler or router answers an open question for the person
	 * (`escalation answer`): only where `handlerAnswerRefusal` allows —
	 * not irreversible, not a review accepted as complete, not a request for
	 * a secret, not a DevHub bug report — enforced here, not only in the charter. A review sent back
	 * (直してほしい) and DevHub's rule-based questions are the handler's. "Yes" (`markdown` the recommendation's option
	 * or `はい`) is checked against its premise and its action carried out
	 * as the person's would be; recorded on the answer (`answer.by`), and told to
	 * the contact agent. No `human.answered` is dispatched: the session that
	 * answered is the one acting on it. The person can reverse it.
	 */
	async answerFor(
		id: number,
		markdown: string,
		by: {
			readonly agentId: string;
			readonly reason: string;
			readonly decision?: string;
			/** The leader's words for the member (`--text`). */
			readonly text?: string;
		},
	): Promise<{
		readonly escalation: Escalation;
		readonly outcome: AnswerOutcome;
	}> {
		this.#refuseRow(id);
		const asked = this.#store().escalation(id);
		// Closed and gone: an answer late or twice changes nothing.
		if (asked === undefined) {
			const closed = this.#store().requireEscalation(id);
			return {
				escalation: closed,
				outcome: { kind: "unchanged", state: escalationState(closed) },
			};
		}
		this.#checkNotTyping(id);
		this.#refuseUnreachableAnswer(asked, by.decision ?? markdown, "leader");
		const refusal = handlerAnswerRefusal(asked);
		if (refusal !== undefined) throw new EscalationError(refusal);
		if (by.reason.trim() === "")
			throw new EscalationError(
				"--reason is required: why, citing the person's answer or the decision it rests on (decisions search).",
			);
		const heads = await this.#premiseHeads(id);
		const kind = by.agentId === this.orchestratorAgentId ? "router" : "handler";
		const undo = asked.recommendation?.undo;
		const { escalation: answered, outcome } = this.#store().answer(
			id,
			markdown,
			this.#now(),
			(name) => heads[name],
			{
				kind,
				agentId: by.agentId,
				reason: by.reason.trim(),
				...(by.decision === undefined ? {} : { decision: by.decision }),
				...(undo === undefined ? {} : { undo }),
			},
		);
		if (outcome.kind === "unchanged") return { escalation: answered, outcome };
		// The leader's answer is its words to the task's member: the task's
		// instruction, sent by the loop (`Task.instruction`) — its `--text`,
		// or, for a member's report it decided, the decision. A rule kind
		// answered with no words tells the member nothing.
		const words = by.text?.trim();
		if (outcome.kind !== "stale" && words !== undefined && words !== "")
			this.#words(answered.taskId, "leader", words);
		else if (
			outcome.kind !== "stale" &&
			answered.agentId !== undefined &&
			answered.agentId !== by.agentId
		)
			this.#words(
				answered.taskId,
				"leader",
				decidedWords(
					id,
					answered.title,
					outcome.kind === "accepted"
						? (asked.recommendation?.text ?? markdown)
						: markdown,
					by.reason.trim(),
				),
			);
		this.observe();
		return { escalation: answered, outcome };
	}

	/**
	 * The open escalations other than `answered`: what an answer's handler is
	 * told of, to apply the same decision to.
	 */
	#otherEscalations(
		answered: Escalation,
	): readonly OtherEscalation[] | undefined {
		const all = this.#store()
			.escalations()
			.filter((one) => one.id !== answered.id && isOpen(one))
			.map((one) => ({ id: one.id, taskId: one.taskId, title: one.title }));
		return all.length === 0 ? undefined : all;
	}

	/**
	 * Whether `open` is too many to list as it is, and a `quick_text` profile
	 * can pick from them. Never on its fallbacks.
	 */
	#narrows(open: readonly OtherEscalation[]): boolean {
		return (
			open.length > LISTED_WITHOUT_NARROWING &&
			this.orchestratorAgentId !== undefined &&
			this.ports.relatedEscalations !== undefined &&
			(this.ports.settings().purposes.quick_text ?? []).length > 0
		);
	}

	/**
	 * Pick the open escalations the answer to `answered` touches and send
	 * them after it: to its handler, else the router. None: nothing is sent.
	 * The pick failing: every one.
	 */
	async #sendRelated(
		answered: Escalation,
		{
			text,
			candidates,
		}: {
			readonly text: string;
			readonly candidates: readonly OtherEscalation[];
		},
	): Promise<void> {
		const picked = await this.ports.relatedEscalations!(
			{ id: answered.id, title: answered.title, text },
			candidates,
		).catch(() => undefined);
		// Closed while it was being picked: nothing to say of it.
		const open = new Set(
			this.#store()
				.escalations()
				.filter(isOpen)
				.map((one) => one.id),
		);
		const related = candidates.filter(
			(one) => open.has(one.id) && (picked?.includes(one.id) ?? true),
		);
		const router = this.orchestratorAgentId;
		if (related.length === 0) return;
		const message = relatedMessage(answered.id, related);
		if (this.#forks?.followUp(answered.id, message) === true) return;
		if (router !== undefined) this.#deliver(router, message);
	}

	/**
	 * The person sent `agentId` a message from its own composer in the window
	 * — the conversation IPC's submit, and nothing else (`agent send`, the
	 * orchestrator's events and templates never come here). Told once the
	 * agent is seen to start working on it (`observe`).
	 */
	personSent(agentId: string): string | undefined {
		const live = this.ports.agents().find((one) => one.id === agentId);
		if (live === undefined) return undefined;
		this.#direct.set(agentId, { armed: live.status !== "working" });
		// Writing to an agent the orchestrator manages starts direct talk:
		// the notice goes before their words, in the same message.
		// On no task there is nothing to hold for it: the words just go.
		if (this.isDirectTalk(agentId) || !this.#canDirectTalk(agentId))
			return undefined;
		return this.setDirectTalk(agentId, true, { byInput: true });
	}

	// --- direct talk -----------------------------------------------------------

	/**
	 * Whether the orchestrator answers for `agentId`: bound to an open
	 * task, or managed — and not the orchestrator itself.
	 */
	#orchestrated(agentId: string): boolean {
		if (agentId === this.#store().orchestratorAgentId) return false;
		if (this.forkContext(agentId) !== undefined) return false;
		return this.#taskOf(agentId) !== undefined || this.#managed(agentId);
	}

	/** Whether direct talk can hold for `agentId`: orchestrated, on a task. */
	#canDirectTalk(agentId: string): boolean {
		return this.#orchestrated(agentId) && this.#taskOf(agentId) !== undefined;
	}

	/**
	 * The tasks whose agent the person is talking with now (direct talk,
	 * `TaskAgent.directTalk`): kept on the task, it outlives a restart.
	 */
	#directTalkTasks(): ReadonlySet<number> {
		return new Set(
			this.#store()
				.tasks()
				.filter(
					(task) =>
						task.done === undefined &&
						task.agents.some((one) => one.directTalk !== undefined),
				)
				.map((task) => task.id),
		);
	}

	/** The open task `agentId` is in direct talk on, and since when. */
	#directTalk(
		agentId: string,
	): { readonly task: Task; readonly since: number } | undefined {
		const found = this.#recordOf(agentId);
		const since = found?.record.directTalk;
		return found === undefined || since === undefined
			? undefined
			: { task: found.task, since };
	}

	/**
	 * The open task that takes `agentId` and the record of it that does
	 * (`recordTaking`): a continuation from the window included, before a
	 * save's observe takes the record to it.
	 */
	#recordOf(
		agentId: string,
	): { readonly task: Task; readonly record: TaskAgent } | undefined {
		const roster = this.ports.agents();
		const task = this.#taskOf(agentId, roster);
		const record =
			task === undefined ? undefined : recordTaking(task, agentId, roster);
		return task === undefined || record === undefined
			? undefined
			: { task, record };
	}

	/**
	 * DevHub's and the orchestrator's message to `agentId`: none reaches an
	 * agent in direct talk but direct talk's own notices.
	 */
	#deliver(
		agentId: string,
		text: string,
		pictures: readonly string[] = [],
	): RouterSend {
		if (
			this.isDirectTalk(agentId) &&
			!text.startsWith(directEnterMessage()) &&
			text !== directLeaveMessage()
		) {
			this.ports.log?.(
				`[devhub] agent=${shortId(agentId)} is in direct talk: a message to it held back`,
			);
			// Never sent: a router turn on it is lost (`#routed`).
			return Promise.resolve(false);
		}
		return this.ports.deliver(agentId, text, pictures);
	}

	/**
	 * Whether `event` is only about agents in direct talk, or their tasks:
	 * not dispatched while the person talks with them — a timer's firing,
	 * the sweep's 放置 lines. The person's own acts (`human.*`) and DevHub's
	 * go as ever. A state line that stands is held in the fork queue
	 * instead (`holds`), so what was said is not said again after.
	 */
	#heldByDirectTalk(event: OrchestratorEvent): boolean {
		if (
			event.type.startsWith("human.") ||
			event.type.startsWith("devhub.") ||
			event.type.startsWith("custom.")
		)
			return false;
		const direct = this.#store()
			.tasks()
			.filter((task) => task.done === undefined)
			.flatMap((task) =>
				task.agents
					.filter((one) => one.directTalk !== undefined)
					.map((one) => ({ agentId: one.agentId, taskId: task.id })),
			);
		if (direct.length === 0) return false;
		const agents = new Set(direct.map((one) => `agent ${one.agentId}`));
		const tasks = new Set(direct.map((one) => `task ${String(one.taskId)}`));
		const subjects = [...forkSubjects([event])];
		return (
			subjects.length > 0 &&
			subjects.every((one) => agents.has(one) || tasks.has(one))
		);
	}

	/** Whether the person talks with `agentId` directly (direct talk). */
	isDirectTalk(agentId: string): boolean {
		return this.#directTalk(agentId) !== undefined;
	}

	/**
	 * Direct talk on or off for `agentId`, the person's act (its pane's
	 * banner, or writing to it). On: a fact on the agent's entry on its task
	 * (`TaskAgent.directTalk`) — the loop delivers nothing to it and runs no
	 * leader turn about the task meanwhile, the orchestrator's acts on it
	 * are refused (`TellService.directRefusal`), and the agent told. Off: the
	 * fact cleared, the agent told, and the leader catches up (`direct_talk`).
	 * `byInput`: the notice is returned, for the caller to put before the
	 * person's words, instead of sent. The notice, when on.
	 */
	setDirectTalk(
		agentId: string,
		on: boolean,
		options: { readonly byInput?: boolean } = {},
	): string | undefined {
		const open = this.#directTalk(agentId);
		if (!on) {
			if (open !== undefined) this.#leaveDirectTalk(agentId, open.task);
			return undefined;
		}
		if (open !== undefined) return undefined;
		const found = this.#recordOf(agentId);
		if (found === undefined) {
			if (this.#managed(agentId))
				throw new Error(
					"direct talk needs the agent on a task: the orchestrator has none to hold for it",
				);
			throw new Error("the orchestrator does not manage this agent");
		}
		const { task } = found;
		this.#store().setDirectTalk(found.record.agentId, this.#now());
		this.ports.log?.(
			`[direct] %${String(task.id)}: the person talks with agent=${shortId(agentId)} directly: its deliveries held`,
		);
		if (options.byInput !== true) this.#deliver(agentId, directEnterMessage());
		this.publish();
		return directEnterMessage();
	}

	/** Direct talk over: the fact cleared, the agent told, the leader to catch up. */
	#leaveDirectTalk(agentId: string, task: Task): void {
		this.#store().setDirectTalk(
			this.#recordOf(agentId)?.record.agentId ?? agentId,
			undefined,
		);
		this.ports.log?.(
			`[direct] %${String(task.id)}: the person ended direct talk with agent=${shortId(agentId)}`,
		);
		this.#directTalkOver(agentId, task.id);
		this.observe();
	}

	/**
	 * Direct talk over: the member is told, as the task's `instruction` sent
	 * by the loop (which held its words while the person talked), and the
	 * leader catches up on the conversation by the notice `direct_talk`
	 * (the plan, the decision log).
	 */
	#directTalkOver(agentId: string, taskId: number): void {
		const store = this.#store();
		const task = store.task(taskId);
		if (task === undefined || task.done !== undefined) return;
		this.#words(taskId, "devhub", directLeaveMessage());
		const short = shortId(agentId);
		this.#noticeOnce(
			taskId,
			"direct_talk",
			`マスターが %${String(taskId)}「${task.title}」のメンバー agent=${short} と直接対話した (直接対話は終わった)。会話に追いつき (agent read ${short})、マスターの判断を計画と決定に取り込む。同じ指示をメンバーに送り直さない。`,
		);
	}

	/**
	 * Every agent that went from waiting (idle, or stopped on a question) to
	 * working since the last projection: when the person's own composer set
	 * it going and its task has an open question, the orchestrator is told
	 * (`task.human_direct`).
	 */
	#watchWorking(agents: readonly LiveAgent[], now: number): void {
		const before = new Map(this.#status);
		this.#status.clear();
		for (const agent of agents) {
			this.#status.set(agent.id, agent.status);
			// A turn of work started or ended: who did the work last
			// (`pickTaskAgent`). Upkeep is not work.
			const previous = before.get(agent.id);
			this.#watchWorkflowTurn(agent, previous);
			if (
				previous !== undefined &&
				(previous === "working") !== (agent.status === "working") &&
				agent.maintenance !== true
			) {
				this.#store().worked(agent.id, now);
				// A turn of a member ended: what it committed is read now.
				if (previous === "working") this.#readHead(agent.id);
			}
			const mark = this.#direct.get(agent.id);
			// The person's `/compact`: upkeep they asked for, not their words.
			if (agent.maintenance === true && mark?.armed === true)
				this.#direct.delete(agent.id);
			if (agent.status !== "working") {
				if (mark !== undefined) mark.armed = true;
				continue;
			}
			const was = before.get(agent.id);
			if (was !== "idle" && was !== "waiting") continue;
			const byPerson = mark?.armed === true;
			if (byPerson) this.#direct.delete(agent.id);
			this.#startedWorking(agent, byPerson, now);
		}
		for (const id of [...this.#direct.keys()])
			if (!this.#status.has(id)) this.#direct.delete(id);
		for (const id of this.#workflowTurns.keys())
			if (!this.#status.has(id)) this.#workflowTurns.delete(id);
	}

	/**
	 * Each open task's member worktree HEAD, read by git when a turn of one
	 * of its agents ends (`branchHeads`, "HEAD"): part of the nag's
	 * fingerprint, so a commit the member made counts as the task moving.
	 * Not kept: a restart reads it again at the next turn's end.
	 */
	readonly #localHeads = new Map<number, string>();
	/** The tasks whose HEAD is being read: the turn's end not read yet. */
	readonly #headReads = new Set<number>();

	#readHead(agentId: string): void {
		const read = this.ports.branchHeads;
		const task = this.#taskOf(agentId);
		if (read === undefined || task === undefined) return;
		const id = task.id;
		this.#headReads.add(id);
		void read(id, ["HEAD"])
			.then(
				(heads) => {
					const head = heads["HEAD"];
					if (head === undefined) this.#localHeads.delete(id);
					else this.#localHeads.set(id, head);
				},
				(error: unknown) => {
					this.ports.log?.(
						`[loop] %${String(id)}: its worktree's HEAD could not be read: ${describeFailure(error)}`,
					);
				},
			)
			.finally(() => {
				this.#headReads.delete(id);
				this.observe();
			});
	}

	readonly #workflowTurns = new Map<
		string,
		{
			readonly task: number;
			readonly issue: string;
			readonly workflow: TaskWorkflow | undefined;
		}
	>();
	readonly #workflowRepairs = new Set<number>();

	#watchWorkflowTurn(agent: LiveAgent, previous: string | undefined): void {
		if (agent.maintenance === true) return;
		if (
			agent.status === "working" &&
			(previous === "idle" || previous === "waiting")
		) {
			const task = this.#taskOf(agent.id);
			if (task === undefined) return;
			const issue = controllingIssue(task);
			if (issue === undefined) return;
			const workflow = this.#cardsOf(task).workflow;
			this.#workflowTurns.set(agent.id, { task: task.id, issue, workflow });
			return;
		}
		if (agent.status !== "idle") return;
		let start = this.#workflowTurns.get(agent.id);
		if (
			start === undefined &&
			previous !== undefined &&
			agentAtWork(previous)
		) {
			const task = this.#taskOf(agent.id);
			const issue = task === undefined ? undefined : controllingIssue(task);
			if (task !== undefined && issue !== undefined)
				start = { task: task.id, issue, workflow: undefined };
		}
		if (start === undefined) return;
		this.#workflowTurns.delete(agent.id);
		const { task, issue, workflow } = start;
		if (this.#workflowRepairs.has(task)) return;
		this.#workflowRepairs.add(task);
		void this.#checkWorkflowTurn(agent.id, task, issue, workflow).finally(
			() => {
				this.#workflowRepairs.delete(task);
				this.observe();
			},
		);
	}

	async #checkWorkflowTurn(
		agent: string,
		id: number,
		issue: string,
		start: TaskWorkflow | undefined,
	): Promise<void> {
		const operation = "workflow turn check";
		const current = () => {
			const task = this.#store().task(id);
			if (
				task === undefined ||
				task.done !== undefined ||
				controllingIssue(task) !== issue ||
				this.#workflowEntering.has(id)
			)
				return undefined;
			const bound = new Set(task.agents.map((one) => one.agentId));
			if (
				!bound.has(agent) ||
				this.#agents().some((one) => bound.has(one.id) && one.status !== "idle")
			)
				return undefined;
			return this.#cardsOf(task).workflow;
		};
		let outcome: string | undefined;
		let unmatched = false;
		try {
			await this.readCards({
				operation,
				tasks: [id],
				fresh: true,
			});
			this.#takeCards();
			const end = current();
			if (end?.reading.kind !== "unmatched") return;
			unmatched = true;
			if (start === undefined || !sameProject(end.project, start.project)) {
				outcome =
					"現在の状態はどの工程にも当てはまりません。切り戻しに使える開始時の配置がありません。";
			} else if (sameWorkflowPlacement(end.placement, start.placement)) {
				outcome = "レーンとアサインはターン開始時のままです。";
			} else {
				const write = this.ports.changeWorkflowPlacement;
				if (write === undefined)
					throw new Error("GitHubへの書き込みを利用できません");
				await write(end.url, end.project, {
					kind: "restore",
					expected: end.placement,
					start: start.placement,
				});
				await this.readCards({
					operation,
					tasks: [id],
					links: [issue],
					fresh: true,
					linksOnly: true,
				});
				this.#takeCards();
				const after = current();
				outcome =
					after !== undefined &&
					sameWorkflowPlacement(after.placement, start.placement)
						? "レーンとアサインをターン開始時の状態に戻しました。"
						: "切り戻し後のレーンとアサインを確認できていません。";
			}
		} catch (error) {
			if (!unmatched) return;
			outcome = `GitHubで状態の確認または切り戻しができませんでした (${describeFailure(error)})。`;
		}
		// An event of the task's: the loop delivers it to its member.
		if (outcome !== undefined)
			this.#tellMemberOnce(
				id,
				"workflow_check",
				issue,
				workflowCorrectionMessage(id, outcome),
			);
	}

	#startedWorking(agent: LiveAgent, byPerson: boolean, now: number): void {
		// The person's words to the orchestrator: logged, nothing closed or told.
		if (agent.id === this.#store().orchestratorAgentId) {
			if (byPerson) this.#gatherDirectTalk(agent.id, now);
			return;
		}
		const task = this.#taskOf(agent.id);
		// The orchestrator's own: bound to an open task, or managed.
		if (!byPerson || (task === undefined && !this.#managed(agent.id))) return;
		// The person set it to work: the nag was for the condition before.
		if (task !== undefined)
			this.#store().setLoopFields(task.id, () => ({ nag: undefined }));
		this.#gatherDirectTalk(agent.id, now);
	}

	/** Whether `agentId` is under the orchestrator's management, as the roster says now. */
	#managed(agentId: string): boolean {
		return this.ports
			.agents()
			.some((one) => one.id === agentId && one.managed === true);
	}

	/**
	 * The open task whose record takes `agentId` now (`taskTaking`, over
	 * `roster`): the one reading of an agent's task, a continuation from
	 * the window included, before a save's observe takes the record to it.
	 */
	#taskOf(
		agentId: string,
		roster: readonly LiveAgent[] = this.ports.agents(),
	): Task | undefined {
		return this.#store().taskOfAgent(agentId, roster);
	}

	/**
	 * The person set `agentId` going from its composer: gathered with any
	 * more of their messages to it (`DIRECT_QUIET_MS`, at most
	 * `DIRECT_BURST_MS`), then told as one `task.human_direct`. With no
	 * clock (tests), told at once.
	 */
	#gatherDirectTalk(agentId: string, now: number): void {
		const setTimer = this.ports.setTimer;
		if (setTimer === undefined) {
			void this.#tellDirectTalk(agentId, undefined);
			return;
		}
		const burst = this.#bursts.get(agentId) ?? {
			firstAt: now,
			first: Promise.resolve(this.ports.personMessage?.(agentId))
				.then((one) => one?.since)
				.catch(() => undefined),
			timer: undefined,
		};
		this.#bursts.set(agentId, burst);
		burst.timer?.cancel();
		const wait = Math.max(
			0,
			Math.min(DIRECT_QUIET_MS, burst.firstAt + DIRECT_BURST_MS - now),
		);
		burst.timer = setTimer(wait, () => {
			if (this.#bursts.get(agentId) !== burst) return;
			this.#bursts.delete(agentId);
			void this.#tellDirectTalk(agentId, burst.first);
		});
	}

	/**
	 * Tell the orchestrator what the person wrote to `agentId` since it was
	 * last told: their words in order, the task it is on (as it is now) with
	 * its open questions and other agents — what it tidies up.
	 */
	async #tellDirectTalk(
		agentId: string,
		first: Promise<string | undefined> | undefined,
	): Promise<void> {
		const from = await first;
		const read = await Promise.resolve(
			this.ports.personMessages !== undefined && from !== undefined
				? this.ports.personMessages(agentId, from)
				: Promise.resolve(this.ports.personMessage?.(agentId)).then((one) =>
						one === undefined ? [] : [one],
					),
		).catch(() => undefined);
		// Each told once: a burst begun on a message told already goes on after it.
		const told = this.#toldUpTo.get(agentId);
		const at = (read ?? []).findIndex((one) => one.since === told);
		const messages =
			told === undefined || at < 0 ? (read ?? []) : (read ?? []).slice(at + 1);
		const last = messages.findLast((one) => one.since !== undefined)?.since;
		if (last !== undefined) this.#toldUpTo.set(agentId, last);
		const texts = messages
			.map((one) => one.text ?? "")
			.filter((text) => text.trim().length > 0);
		const since = messages.find((one) => one.since !== undefined)?.since;
		if (agentId === this.#store().orchestratorAgentId) {
			// The master's words to the leader: an instruction. Naming `!N` in
			// them closes nothing: a question ends by an answer or a withdrawal.
			if (texts.length > 0)
				this.#decide(
					{
						kind: "instruction",
						words: texts.join(" / "),
						context: "マスターからリーダーへの直接の指示",
					},
					{},
				);
			return;
		}
		const live = this.ports.agents().find((one) => one.id === agentId);
		const task = this.#taskOf(agentId);
		if (task === undefined && !this.#managed(agentId)) return;
		this.#personActs += 1;
		const short = shortId(agentId);
		// The master's words to a member: a correction of its work.
		if (texts.length > 0)
			this.#decide(
				{
					kind: "correction",
					words: texts.join(" / "),
					context: `マスターからメンバー ${live?.name ?? agentId} への直接の指示${task === undefined ? "" : ` (%${String(task.id)}「${task.title}」)`}`,
				},
				task === undefined ? {} : { task: task.id },
			);
		// The person talks to the agent itself: no event, direct talk instead
		// (`TaskAgent.directTalk`), whose end raises `direct_talk` for the
		// leader to catch up. Never ended by DevHub.
		if (task === undefined) {
			this.ports.log?.(
				`[devhub] the person talked to agent=${short}, on no task: agent.untasked covers it`,
			);
			return;
		}
		// Their words started direct talk (`personSent`): the fact stands
		// for the conversation, ended by the person.
		if (!this.isDirectTalk(agentId))
			this.ports.log?.(
				`[devhub] the person talked to agent=${short} outside direct talk${since === undefined ? "" : ` (since ${since})`}`,
			);
	}

	// --- live state ------------------------------------------------------------

	/** A new projection: called on every snapshot; cheap, and idempotent. */
	observe(): void {
		if (this.#observing) {
			this.#observe();
			return;
		}
		this.#observing = true;
		try {
			timed("observe", () => {
				this.#observe();
			});
		} finally {
			this.#observing = false;
		}
		this.publish();
	}

	/** A projection running (`observe`): what it publishes waits for its end. */
	#observing = false;

	#observe(): void {
		const now = this.#now();
		const agents = this.#agents();
		this.#watchWorking(agents, now);
		this.#watchRouterHandles(agents);
		this.#watchBackground(agents, now);
		this.#watchWaiting(agents, now);
		this.#forks?.observe(agents);
		this.#withdrawUnreachable(agents, now);
		this.#withdrawAtHour(now);
		// An orchestrator restored with DevHub picks up the requests kept.
		this.#releaseRequests();
		this.#watchInvariant();
		this.#resolveAmbiguousWorkflows();
		timed("pass", () => {
			this.#pass(agents);
		});
		this.#watchBehind(now);
		this.#announceReview(now);
		this.#syncCommands();
		this.#schedule(now);
		// The states as the pass leaves them, said just before what waits goes.
		this.#sayStates(this.#invariant.reading.needsAction);
		this.#sayOneOffs();
		// The orchestrator's status may have moved: what waits for it may go.
		this.events.flush();
		this.#watchRouterHandles(this.#agents());
	}

	// --- the loop (`docs/orchestrator.md`, "The loop") ----------------------

	/** `run_background` for members' runs (`runBackground.ts`). */
	readonly #memberRuns: MemberRuns;

	/**
	 * The tasks a leader turn is about now (`is_working()`, a leader's): a
	 * fork's delivery about it running, waiting for the cap, or failed and
	 * held for the person; what the router was sent itself and has not ended
	 * its turn on; a task a turn made and is still at. `running`: only the
	 * turns at work now (the hour's exemption) — a fork running, a router
	 * turn or handle seen working — not one accepted, waiting or held.
	 */
	#leaderTasks(running = false): Set<number> {
		const out = new Set<number>();
		const add = (events: readonly OrchestratorEvent[]) => {
			for (const id of eventTasks(events)) out.add(id);
		};
		const deliveries = this.#forks?.deliveries();
		for (const events of [
			...(deliveries?.running ?? []),
			// Accepted but not started, or failed and held: a turn, not one at it.
			...(running ? [] : (deliveries?.waiting ?? [])),
			...(running ? [] : (deliveries?.held ?? [])),
		])
			add(events);
		// The router's: sent and not over — at work only once seen working.
		for (const [id, one] of this.#routerHandles)
			if (!running || one.sawWorking) out.add(id);
		if (
			this.#routerTurn !== undefined &&
			(!running || this.#routerTurn.sawWorking)
		)
			add(this.#routerTurn.events);
		for (const id of this.#madeHandling()) out.add(id);
		return out;
	}

	/**
	 * Refuse what for task `id` could never reach its agent, nor come back
	 * from it: a terminal bound to it (`Suppression`: unreadable), to which
	 * the loop sends nothing. Said at the door, never held where nobody
	 * sees them (`unreachableRefusal`).
	 */
	#refuseUnreachable(id: number | undefined, what: Unreachable): void {
		if (id === undefined) return;
		const task = this.#store().task(id);
		if (task === undefined || task.done !== undefined) return;
		const terminal = this.#terminalOf(task, this.ports.agents());
		if (terminal !== undefined)
			throw new EscalationError(unreachableRefusal(task.id, terminal, what));
	}

	/**
	 * An answer to `asked` refused when it would go to a terminal's task's
	 * agent: not one to a DevHub bug (DevHub's to act on), nor 「完了」 on a
	 * done report (it closes the task, and says nothing to the agent) —
	 * 「直してほしい」 sends words back to the member, and is refused.
	 * `words`: the choice, or the words, of the answer.
	 */
	#refuseUnreachableAnswer(
		asked: Escalation,
		words: string,
		by: "person" | "leader",
	): void {
		if (asked.kind === "devhub_bug") return;
		if (asked.kind === "done" && goesAhead(asked, words)) return;
		this.#refuseUnreachable(asked.taskId, {
			kind: "answer",
			escalation: asked.id,
			by,
			done: asked.kind === "done",
		});
	}

	/**
	 * Withdraw what waits on the person for a task a terminal holds
	 * (`Suppression`: unreadable): no answer to it reaches the terminal,
	 * so it would wait for good. Not one the person is typing an answer
	 * to (its send is refused, saying why, and the next pass withdraws
	 * it); not one still raisable on such a task (`stillRaisable`: DevHub's
	 * own, a done report, a DevHub bug), the person's to see until the
	 * hour. New ones are refused at `raise`.
	 */
	#withdrawUnreachable(agents: readonly LiveAgent[], now: number): void {
		const store = this.#store();
		for (const one of store.escalations()) {
			if (!isPending(one) || stillRaisable(one)) continue;
			if (this.#typing.has(one.id)) continue;
			const task = store.task(one.taskId);
			if (task === undefined || task.done !== undefined) continue;
			const terminal = this.#terminalOf(task, agents);
			if (terminal === undefined) continue;
			store.withdraw(
				one.id,
				`端末エージェント: %${String(task.id)} の agent (${terminal.name}) は端末 (TUI) で動いているので、答えを DevHub から届けられない。端末で直接伝える`,
				now,
			);
			this.ports.log?.(
				`[escalation] !${String(one.id)} (%${String(task.id)}) withdrawn: its task's agent ${terminal.name} is a terminal, which no answer reaches`,
			);
		}
	}

	/**
	 * "The hour" (`docs/orchestrator.md`): a report open `THE_HOUR_MS` since
	 * its raise is withdrawn, its raiser told so — its member by the task's
	 * `instruction`, the leader by a notice (`report_withdrawn`) — to look
	 * again and raise it again only if it still needs the person; its task
	 * goes back through the loop. An alarm of a failure (`KindRule.failure`)
	 * goes at the same hour: it has no condition DevHub can read again, and
	 * what failed is tried again by the rule that found it. A fact of the
	 * stored raise and now, read on every pass: no timer, a restart
	 * included. One the person is typing an answer to stays until the draft
	 * is sent or cleared, as for every withdrawal (`setTyping`): the next
	 * pass after it withdraws it, if it is still unanswered.
	 */
	#withdrawAtHour(now: number): void {
		const store = this.#store();
		for (const one of store.escalations()) {
			if (!isPending(one) || now - one.createdAt < THE_HOUR_MS) continue;
			if (this.#typing.has(one.id)) continue;
			store.withdraw(one.id, HOUR_NOTE, now);
			this.ports.log?.(
				`[hour] !${String(one.id)} (%${String(one.taskId)}) open an hour: withdrawn, its ${one.origin} told to look again, the task goes back through the loop`,
			);
			if (store.task(one.taskId)?.done !== undefined) continue;
			const words = injected("hour_withdrawn", {
				ID: String(one.id),
				TITLE: one.title,
			});
			if (one.origin === "leader")
				this.#recordOnce(one.taskId, "report_withdrawn", words);
			else this.#words(one.taskId, "devhub", words);
		}
		for (const row of store.standings()) {
			if (!onBoard(row) || STANDING_KINDS[row.kind].failure !== true) continue;
			if (now - row.at < THE_HOUR_MS || this.#typing.has(row.board)) continue;
			store.setStandings(
				(one) => sameCondition(one, row),
				() => [],
			);
			this.ports.log?.(
				`[hour] !${String(row.board)} (${row.kind} ${row.subject}) open an hour: withdrawn`,
			);
		}
	}

	/**
	 * `is_suppressed()`: why the loop leaves task `task` alone — a terminal
	 * holding it, the mode off and it not pinned, a predecessor before it not satisfied, its
	 * cards holding it — or undefined. The one place the mode is read for
	 * a task.
	 */
	#suppression(
		task: Task,
		plan: Plan,
		agents: ReadonlyMap<string, LiveAgent>,
	): Suppression | undefined {
		const roster = [...agents.values()];
		const terminal = this.#terminalOf(task, roster);
		if (terminal !== undefined)
			return { kind: "unreadable", agent: terminal.id };
		if (this.#mode.mode === "off" && task.pinned !== true)
			return { kind: "off" };
		if (plan.taskState(task.id) === "waiting") return { kind: "plan" };
		const cards = this.#loopCards(task);
		if (cardsHold(cards) && !this.#waitUnrecorded(task, cards))
			return { kind: "cards", cards };
		// Last: its member open and not followed. Nothing goes to it, so it
		// says so (`MemberState` stuck, unfollowed) rather than reading 放置;
		// off and the gates come first, as before.
		const holder = this.#holderOf(
			task,
			this.#store().escalationsOf(task.id),
			roster,
		);
		if (holder.kind === "unfollowed")
			return { kind: "unfollowed", agent: holder.agent.id };
		return undefined;
	}

	/**
	 * A `waiting` workflow state with nothing recorded as waited on — no
	 * gate before the task (that would have suppressed it as `plan`): not a
	 * hold ("Each step", `is_suppressed()`). DevHub raises `wait_unrecorded`
	 * to the leader, and the loop still drives the task: its events and
	 * instructions reach its member, resumed if need be (F20/F6: after
	 * `task gate pass` such a task stayed 待機 for good, its comment never
	 * delivered and the leader's `agent send` never sent).
	 */
	#waitUnrecorded(task: Task, cards: CardsState): boolean {
		if (cards.kind !== "blocked") return false;
		const reading = this.#cardsOf(task).workflow?.reading;
		return reading?.kind === "matched" && reading.state.work === "waiting";
	}

	/**
	 * Every open task's loop facts and its state, by the one function
	 * (`taskStateOf`), read off one moment: what the board, the graph,
	 * `task plan` / `--json`, the Sidebar, the CLI and the loop all read.
	 */
	#loopMoment(agents: readonly LiveAgent[] = this.ports.agents()): LoopMoment {
		const store = this.#store();
		const plan = this.plan();
		const leader = this.#leaderTasks();
		const escalations = escalationsByTask(store.escalations());
		const states = new Map<number, TaskState>();
		const suppressed = new Map<number, Suppression | undefined>();
		const members = new Map<number, MemberState>();
		const live = new Map(agents.map((one) => [one.id, one]));
		const taken = agentsByTask(store.tasks(), agents);
		for (const task of store.tasks()) {
			if (task.done !== undefined) {
				states.set(task.id, { kind: "done" });
				continue;
			}
			const why = this.#suppression(task, plan, live);
			suppressed.set(task.id, why);
			const member = this.#memberState(
				task,
				agents,
				escalations.get(task.id) ?? [],
				why,
				taken.get(task.id) ?? [],
			);
			members.set(task.id, member);
			this.#saySilent(task.id, member);
			states.set(
				task.id,
				taskStateOf({
					done: false,
					member: member.working.size > 0,
					direct: task.agents.some((one) => one.directTalk !== undefined),
					leader: leader.has(task.id),
					// A question asked in off is queued, not the person's to
					// answer (the owner's decision); a permission prompt is the
					// person's in every mode.
					answer:
						member.asks.prompt ||
						(member.asks.question && !member.questionQueued) ||
						(escalations.get(task.id) ?? []).some((one) => isOpen(one)) ||
						this.#boardRows(taskSubject(task.id)).length > 0,
					suppressed: why,
				}),
			);
		}
		return { plan, states, suppressed, members, leader, escalations };
	}

	/**
	 * Task `task`'s member as this moment shows it (`memberStateOf`): who
	 * holds it, every open GUI agent its records name, DevHub's run on it
	 * (`MemberRuns`, words on their way), a turn's end being read, and the
	 * mode (`why`: off). The one reading of working and waiting.
	 */
	#memberState(
		task: Task,
		agents: readonly LiveAgent[],
		escalations: readonly Escalation[],
		why: Suppression | undefined,
		/** The agents it takes, when read for the whole moment (`agentsByTask`). */
		taken: readonly LiveAgent[] = agentsTaken(
			task,
			this.#store().tasks(),
			agents,
		),
	): MemberState {
		return memberStateOf({
			holder: this.#holderOf(task, escalations, agents).kind,
			agents: taken
				.filter(turnReadable)
				.map((one) =>
					one.silentSince === undefined
						? one
						: { ...one, quietFor: this.#now() - one.silentSince },
				),
			runs: this.#memberRuns.working(task.id),
			// A turn just ended, its commits being read (`#readHead`): the
			// nag waits for the fingerprint that includes them.
			headRead: this.#headReads.has(task.id),
			off: why?.kind === "off",
		});
	}

	/** The tasks whose member reads stuck (silent), said once each until it does not. */
	readonly #silentSaid = new Set<number>();

	/**
	 * A member a message written to which has waited silent for
	 * `SILENT_TURN_MS` reads stuck
	 * (`memberStateOf`): said once on the log while it lasts. Only said —
	 * raising it (`turn_late`, a DevHub bug) is not done yet.
	 */
	#saySilent(task: number, member: MemberState): void {
		if (member.stuck !== "silent") {
			this.#silentSaid.delete(task);
			return;
		}
		if (this.#silentSaid.has(task)) return;
		this.#silentSaid.add(task);
		this.ports.log?.(
			`[devhub] %${String(task)}: its member has not taken a message written to it, nor said anything, for ${String(SILENT_TURN_MS / 60_000)} minutes: stuck (silent)`,
		);
	}

	/**
	 * The open tasks an agent of which is at work now — a turn, or words
	 * queued for it unless `queued` is false (`MemberState.working`): what
	 * the limiter, the plan's running and a task drop read.
	 */
	#busyTasks(
		agents: readonly LiveAgent[] = this.ports.agents(),
		queued = true,
	): Set<number> {
		const busy = new Set<number>();
		const tasks = this.#store().tasks();
		const taken = agentsByTask(tasks, agents);
		for (const task of tasks) {
			if (task.done !== undefined) continue;
			const { working } = memberStateOf({
				holder: "none",
				agents: (taken.get(task.id) ?? []).filter(turnReadable),
				runs: false,
				headRead: false,
				off: false,
			});
			if (working.has("turn") || (queued && working.has("queued")))
				busy.add(task.id);
		}
		return busy;
	}

	/**
	 * Every open task's state, by the one function (`taskStateOf`): what
	 * the graph, `task plan` / `--json` and the header say.
	 */
	taskStates(): ReadonlyMap<number, TaskState> {
		return this.#loopMoment().states;
	}

	/**
	 * Who holds task `task` now (`holderOf`, over the roster `agents`): the
	 * one reading for the loop's member, the terminal a task holds
	 * (`#suppression`, the refusals) and `agent send` (`taskHeldBy`).
	 */
	#holderOf(
		task: Task,
		escalations: readonly Escalation[],
		agents: readonly LiveAgent[],
	): Holder<LiveAgent> {
		return holderOf(
			task,
			escalations,
			agents,
			this.orchestratorAgentId,
			this.ports.sessionsRead?.() ?? true,
		);
	}

	/** The open terminal a record of `task` takes, if any (`holderOf`: `terminal`). */
	#terminalOf(task: Task, agents: readonly LiveAgent[]): LiveAgent | undefined {
		const holder = this.#holderOf(
			task,
			this.#store().escalationsOf(task.id),
			agents,
		);
		return holder.kind === "terminal" ? holder.agent : undefined;
	}

	/**
	 * The task's member as the loop reaches it ("The task's member"), by who
	 * holds the task (`holderOf`): `live`, its agent open and followed (the
	 * record as the agent is now: one going on with its session takes its
	 * id); `unfollowed`, open and not followed; `unread`, closed while the
	 * sessions are not read yet; `resumable`; else none (a terminal holds the
	 * task: `#suppression` leaves it alone).
	 */
	#memberOf(
		task: Task,
		escalations: readonly Escalation[],
		agents: readonly LiveAgent[],
	): { readonly agent?: TaskAgent; readonly reach: LoopMember } {
		const holder = this.#holderOf(task, escalations, agents);
		switch (holder.kind) {
			case "live":
			case "unfollowed":
			case "resumable":
			case "unread":
				return { agent: holder.record, reach: holder.kind };
			case "terminal":
			case "none":
				return { reach: "none" };
		}
	}

	/**
	 * Which open task holds agent `agentId` now, and how (`holderOf`): as
	 * its member (`live` or `unfollowed`: the task's words for it are the
	 * task's instruction) or as a terminal bound to it (the loop sends it
	 * nothing; the person's `agent send` interrupts it). Undefined: none.
	 */
	taskHeldBy(
		agentId: string,
	): { readonly task: number; readonly as: "member" | "terminal" } | undefined {
		const store = this.#store();
		const agents = this.ports.agents();
		const escalations = escalationsByTask(store.escalations());
		for (const task of store.tasks()) {
			if (task.done !== undefined) continue;
			const holder = this.#holderOf(
				task,
				escalations.get(task.id) ?? [],
				agents,
			);
			if (holder.kind === "terminal" && holder.agent.id === agentId)
				return { task: task.id, as: "terminal" };
			if (
				(holder.kind === "live" || holder.kind === "unfollowed") &&
				holder.agent.id === agentId
			)
				return { task: task.id, as: "member" };
		}
		return undefined;
	}

	/**
	 * What would show that task `task` moved ("Nagging"): its substance
	 * (`premiseRev`), its cards' facts (state, head, checks, unresolved
	 * threads, lane, assignees), its workflow state, what before it is not
	 * satisfied, and its escalations. Plan bookkeeping and the member's own
	 * turns are not in it.
	 */
	#fingerprint(
		task: Task,
		escalations: readonly Escalation[],
		plan: Plan,
	): string {
		const cards = this.#cardsOf(task);
		const byKey = this.#reading().byKey;
		const facts = cards.tree.cards.map((key) => {
			const item = byKey?.get(key);
			return item === undefined
				? [key]
				: [
						key,
						item.state,
						item.pull?.head,
						item.pull?.checks,
						item.pull?.unresolved,
						item.projects.map((one) => one.lane),
						item.assignees,
					];
		});
		const workflow = cards.workflow?.reading;
		return JSON.stringify([
			task.premiseRev,
			facts,
			// The member's own commits (`#localHeads`): a `git commit` moved it.
			this.#localHeads.get(task.id) ?? null,
			workflow?.kind === "matched" ? workflow.state.name : workflow?.kind,
			plan.pending(taskRef(task.id)),
			escalations.map((one) => one.id),
		]);
	}

	/**
	 * DevHub's observations about each open task
	 * (`InvariantReading.observations`), recorded as its rows to its member
	 * (`standingsNow`): one not there yet, or a count past the highest
	 * recorded (more unresolved threads), waits for the member; one whose
	 * condition is gone is dropped, delivered or not. One that is quiet
	 * (DevHub's side wrote it), or a card's comments first read (a
	 * baseline, not news), is recorded as said. Nothing is recorded for a
	 * task the mode suppresses (off, not pinned), nor before GitHub's first
	 * complete reading.
	 */
	#recordEvents(
		suppressed: ReadonlyMap<number, Suppression | undefined>,
	): void {
		if (!this.#ready()) return;
		const observations = this.#invariant.reading.observations;
		const now = this.#now();
		for (const task of this.#store().tasks()) {
			if (task.done !== undefined) continue;
			if (leftAlone(suppressed.get(task.id))) continue;
			const seen = observations.get(task.id) ?? [];
			const before = this.#taskRows(task.id, "member");
			const next = standingsNow(
				before,
				seen.map(({ quiet: _quiet, ...one }) => one),
				now,
			).map((row) => {
				const was = before.find((old) => sameCondition(old, row));
				const fresh = was === undefined || (row.count ?? 0) > (was.count ?? 0);
				const quiet =
					seen.some((one) => one.quiet === true && sameCondition(one, row)) ||
					(row.kind === "comment" && was === undefined);
				return fresh && quiet
					? { ...row, given: STANDING_KINDS[row.kind].limit }
					: row;
			});
			if (JSON.stringify(next) === JSON.stringify(before)) continue;
			this.#setTaskRows(task.id, "member", () => next);
		}
	}

	/**
	 * A one-off for task `id`'s member (`workflow_check`): waiting for it,
	 * said once.
	 */
	#tellMemberOnce(
		id: number,
		kind: StandingKind,
		marks: string,
		text: string,
	): void {
		const row: Standing = {
			subject: taskSubject(id),
			kind,
			marks,
			text,
			at: this.#now(),
			given: 0,
		};
		this.#setTaskRows(id, "member", (rows) => [
			...rows.filter((one) => !sameCondition(one, row)),
			row,
		]);
	}

	/**
	 * One pass of the loop (`docs/orchestrator.md`, "The loop"): the field
	 * writers first (a CLI's prompt or question raised, DevHub's observations
	 * recorded as events), then every open task in the plan order — its
	 * workflow reading applied (a proceed in use or consumed, an escalation
	 * raised in another state withdrawn), its notices recorded — through
	 * `loopStep`, its actions carried out at once. Idempotent: everything it
	 * starts makes the task `is_working()`, or clears the field it acted on.
	 */
	#pass(agents: readonly LiveAgent[]): void {
		// A run handed over whose agent was seen at work since is over: the
		// pass reads the task as it is now, not as it was at the handover.
		this.#memberRuns.settle();
		// A prompt raised first: the pass then sees its task 回答待ち.
		this.#watchPermissions(agents);
		const leader = this.#store().orchestratorAgentId;
		if (leader !== undefined && agents.some((one) => one.id === leader))
			this.#leaderListed = leader;
		this.#watchQuestions(agents);
		this.#observeNoProfile();
		const first = this.#loopMoment(agents);
		this.#recordEvents(first.suppressed);
		const store = this.#store();
		for (const id of store.planOrder) {
			const task = store.task(id);
			if (task === undefined || task.done !== undefined) continue;
			this.#applyReading(task);
		}
		const moment = this.#loopMoment(agents);
		const live = new Map(agents.map((one) => [one.id, one]));
		for (const id of store.planOrder) {
			const was = store.task(id);
			if (was === undefined || was.done !== undefined) continue;
			const escalations = moment.escalations.get(id) ?? [];
			const member = this.#memberOf(was, escalations, agents);
			const suppressed = moment.suppressed.get(id);
			const fingerprint = this.#fingerprint(was, escalations, moment.plan);
			const pendingEvents = this.#forMember(id);
			const instruction =
				(was.instruction?.length ?? 0) > 0 &&
				!this.#memberRuns.fields(id).has("instruction");
			const pending = this.#escalated(id, escalations);
			const notices = this.#recordNotices(
				was,
				this.#noticeConditions(
					was,
					{
						suppressed,
						direct: was.agents.some((one) => one.directTalk !== undefined),
						instruction,
						events: pendingEvents.length > 0,
						escalated: this.#escalated(id, escalations, false),
						member: member.reach,
						memberWorking: (moment.members.get(id)?.working.size ?? 0) > 0,
						...(was.nag === undefined
							? {}
							: {
									nag: {
										count: was.nag.count,
										fingerprint: was.nag.fingerprint,
									},
								}),
						fingerprint,
					},
					live,
				),
			);
			const task = store.task(id) ?? was;
			const leaderWorking = moment.leader.has(id);
			if (!leaderWorking && !leftAlone(suppressed)) this.#raiseExhausted(task);
			const actions = loopStep({
				id,
				suppressed,
				direct: task.agents.some((one) => one.directTalk !== undefined),
				instruction,
				answer: (task.escalationAnswers?.length ?? 0) > 0,
				notices: this.#noticesDue(task, notices).length > 0,
				events: pendingEvents.length > 0,
				screening: standingsDue(notices, "screening").length > 0,
				question: this.#questionDue(notices),
				// Screening comes first in the loop (a leader turn): `escalated`
				// is the one predicate, screening included.
				escalated: pending,
				member: member.reach,
				memberWorking: (moment.members.get(id)?.working.size ?? 0) > 0,
				leaderWorking,
				...(task.nag === undefined
					? {}
					: {
							nag: {
								count: task.nag.count,
								fingerprint: task.nag.fingerprint,
							},
						}),
				fingerprint,
			});
			for (const action of actions)
				this.#act(action, member.agent, moment.plan, escalations, suppressed);
		}
		this.#memberRuns.pump();
	}

	/**
	 * Task `task`'s workflow reading applied (docs/orchestrator.md,
	 * "Workflows", "One escalation per task"): a proceeded step whose state
	 * it is in is in use, one whose states it left is consumed
	 * (`approvalsAfterReading`); a pending escalation raised in another
	 * workflow state is withdrawn — the task moved.
	 */
	#applyReading(task: Task): void {
		const reading = this.#taskWorkflow(task)?.reading;
		if (reading === undefined) return;
		const steps =
			reading.kind !== "matched"
				? undefined
				: reading.state.approval === undefined
					? []
					: [reading.state.approval];
		const approvals = approvalsAfterReading(task.approvals, steps);
		if (
			JSON.stringify(approvals ?? {}) !== JSON.stringify(task.approvals ?? {})
		) {
			this.#store().setLoopFields(task.id, () => ({ approvals }));
			this.ports.log?.(
				`[proceed] %${String(task.id)}: ${Object.keys(task.approvals ?? {})
					.filter((step) => approvals?.[step] === undefined)
					.map((step) => `"${step}" consumed (left its states)`)
					.concat(
						Object.keys(approvals ?? {})
							.filter((step) => task.approvals?.[step]?.entered !== true)
							.map((step) => `"${step}" in use`),
					)
					.join(", ")}`,
			);
		}
		if (reading.kind !== "matched") return;
		for (const one of this.#store().escalationsOf(task.id))
			if (
				isPending(one) &&
				one.workflowState !== undefined &&
				one.workflowState !== reading.state.name
			) {
				this.#store().withdraw(
					one.id,
					`工程が変わったので取り下げ (「${one.workflowState}」→「${reading.state.name}」)`,
					this.#now(),
				);
				this.ports.log?.(
					`[escalation] !${String(one.id)} (%${String(task.id)}) withdrawn: the workflow state moved to 「${reading.state.name}」`,
				);
			}
	}

	/**
	 * The loop puts task `task` back in progress (a delivery, an
	 * instruction, a nag, a resume): its pending escalations (reports, all
	 * of them) are withdrawn ("One escalation per task"), and the words that
	 * say so to its member, first in what it is sent; empty: none. One the
	 * person is typing an answer to stays (`setTyping`): their draft is
	 * theirs to send — an instruction from the popover's composer, beside
	 * that draft, does not throw it away.
	 */
	#withdrawMoved(task: Task, member: string): string {
		const said: string[] = [];
		for (const one of this.#store().escalationsOf(task.id)) {
			if (!isPending(one)) continue;
			if (this.#typing.has(one.id)) continue;
			this.#store().withdraw(
				one.id,
				"タスクが動いたので取り下げ (DevHub がメンバーに届けた)",
				this.#now(),
			);
			this.ports.log?.(
				`[escalation] !${String(one.id)} (%${String(task.id)}) withdrawn: the task is in progress again`,
			);
			if (one.agentId === member || one.agentId === undefined)
				said.push(
					injected("withdrawn_moved", { ID: String(one.id), TITLE: one.title }),
				);
		}
		return said.length === 0 ? "" : `${said.join("\n")}\n\n`;
	}

	/** One of the loop's actions for a task, carried out. */
	#act(
		action: LoopAction,
		member: TaskAgent | undefined,
		plan: Plan,
		escalations: readonly Escalation[],
		suppressed: Suppression | undefined,
	): void {
		const store = this.#store();
		const task = store.task(action.task);
		if (task === undefined || task.done !== undefined) return;
		switch (action.kind) {
			case "instruct": {
				const words = task.instruction ?? [];
				if (member === undefined || words.length === 0) return;
				const moved = this.#withdrawMoved(task, member.agentId);
				this.#toMember(
					task,
					member.agentId,
					action.via,
					"instruction",
					moved + instructionMessage(task, words),
					() => {
						// Only what was sent is cleared: words given meanwhile stay.
						store.setLoopFields(task.id, (now) => {
							const left = (now.instruction ?? []).filter(
								(one) => !words.includes(one),
							);
							return {
								instruction: left.length === 0 ? undefined : left,
								nag: undefined,
							};
						});
					},
					words.flatMap((one) => one.pictures ?? []),
				);
				return;
			}
			case "deliver": {
				const pending = this.#forMember(task.id);
				if (member === undefined || pending.length === 0) return;
				const moved = this.#withdrawMoved(task, member.agentId);
				this.#toMember(
					task,
					member.agentId,
					action.via,
					"events",
					moved +
						eventsMessage(
							task,
							pending,
							action.gated && suppressed !== undefined
								? suppressionWords(suppressed)
								: undefined,
						),
					() => {
						// Only what was sent is counted: one newer stays due. One write:
						// the rows counted and the nag cleared together.
						store.transaction(() => {
							this.#setTaskRows(task.id, "member", (rows) =>
								standingsGiven(
									rows,
									standingsDue(rows, "member").filter((one) =>
										pending.some(
											(sent) => sameCondition(sent, one) && sent.at === one.at,
										),
									),
								),
							);
							store.setLoopFields(task.id, () => ({ nag: undefined }));
						});
					},
				);
				return;
			}
			case "nag": {
				if (member === undefined) return;
				const fingerprint = this.#fingerprint(task, escalations, plan);
				const workflow = this.#cardsOf(task).workflow?.reading;
				this.#toMember(
					task,
					member.agentId,
					action.via,
					"nag",
					nagMessage(
						task,
						workflow?.kind === "matched"
							? {
									name: workflow.state.name,
									instruction: workflow.state.instruction,
								}
							: undefined,
					),
					() => {
						store.setLoopFields(task.id, (now) => ({
							nag: {
								count: (now.nag?.count ?? 0) + 1,
								fingerprint,
								at: this.#now(),
							},
						}));
					},
				);
				this.ports.log?.(
					`[loop] %${String(task.id)}: nobody moves it: its member ${shortId(member.agentId)} nagged`,
				);
				return;
			}
			case "notify":
				this.#notify(task);
				return;
			case "screen":
				this.#screenNow(task);
				return;
			case "question":
				this.#askQuestion(task);
				return;
			case "answer": {
				// The oldest first; the next goes once the leader took it.
				const answer = task.escalationAnswers?.[0];
				if (answer === undefined) return;
				const event = answer.event as unknown as OrchestratorEvent;
				if (this.events.turn(event))
					store.setLoopFields(task.id, (now) => {
						const rest = (now.escalationAnswers ?? []).filter(
							(one) =>
								one.escalation !== answer.escalation || one.at !== answer.at,
						);
						return {
							escalationAnswers: rest.length === 0 ? undefined : rest,
							// An answer acted on: the nag was for the condition before it.
							nag: undefined,
						};
					});
				return;
			}
		}
	}

	/**
	 * Words for task `task`'s member, `agentId`, by `via`: sent into its open
	 * conversation — an instruction at once, even while it works; events and
	 * a nag as a member's run (`run_background`) — or its stopped session
	 * resumed with them as its first message (a member's run). `delivered`
	 * runs once its CLI took them; a send that fails leaves the field, and
	 * the next pass tries again.
	 */
	#toMember(
		task: Task,
		agentId: string,
		via: "send" | "resume",
		field: "instruction" | "events" | "nag",
		text: string,
		delivered: () => void,
		/** The person's pictures with the words (`Task.instruction`): its image blocks. */
		pictures: readonly string[] = [],
	): void {
		const id = task.id;
		// A nag waits its turn behind `max_running`: one whose member has
		// escalated meanwhile is stale, and dropped — its text says no
		// escalation is out. So is one with anything else for the member or
		// the leader now — events, an instruction, the person's answer (F15:
		// a nag went while review comments waited): those go first, and the
		// next pass decides again. Read when it goes, not when it was decided.
		const staleNag = (): boolean => {
			if (field !== "nag") return false;
			const now = this.#store().task(id);
			const why = this.#escalated(id)
				? "an escalation of the task stands now"
				: this.#forMember(id).length > 0
					? "events wait for the member"
					: (now?.instruction ?? []).length > 0
						? "an instruction waits for the member"
						: (now?.escalationAnswers?.length ?? 0) > 0
							? "the person's answer waits for the leader"
							: this.#memberRuns.handedOver(id)
								? "words it took are not seen at work yet"
								: undefined;
			if (why === undefined) return false;
			this.ports.log?.(
				`[loop] %${String(id)}: nag to ${shortId(agentId)} dropped: ${why}`,
			);
			return true;
		};
		const send = (): Promise<boolean> => {
			// Direct talk holds DevHub's words, never drops them: the field
			// stays, and goes once the person is done.
			if (this.isDirectTalk(agentId)) return Promise.resolve(false);
			if (staleNag()) return Promise.resolve(false);
			const outcome = this.ports.deliver(agentId, text, pictures);
			return Promise.resolve(outcome ?? true).then(
				(took): boolean => {
					if (took) delivered();
					else
						this.ports.log?.(
							`[loop] %${String(id)}: ${field} to ${shortId(agentId)} not taken (the agent ended first): sent again on the next pass`,
						);
					this.publish();
					return took;
				},
				(error: unknown): boolean => {
					this.ports.log?.(
						`[loop] %${String(id)}: a send to ${shortId(agentId)} failed: ${describeFailure(error)}`,
					);
					return false;
				},
			);
		};
		if (via === "send") {
			const label = `${field} to ${shortId(agentId)}`;
			// An instruction goes even while the member works: a run that
			// starts past the limit, counted once handed over, so no pass nags
			// the member before its turn on it is seen.
			this.#memberRuns.accept(id, label, send, "send", {
				field,
				pastLimit: field === "instruction",
			});
			return;
		}
		const label = `resume ${shortId(agentId)} with the ${field}`;
		const accepted = this.#memberRuns.accept(
			id,
			label,
			() =>
				staleNag()
					? Promise.resolve(false)
					: this.#runStart(id, {
							verb: "agent-resume",
							command: {
								verb: "agent-resume",
								session: agentId,
								prompt: text,
								...(pictures.length === 0 ? {} : { pictures }),
							},
						}).then((ok) => {
							if (ok) delivered();
							return ok;
						}),
			"start",
		);
		// The loop never asks while the task is working, and a start in
		// flight is: one refused here is a DevHub bug, said, never dropped.
		if (!accepted)
			this.ports.log?.(
				`[devhub] DevHub bug: %${String(id)}: the loop asked to ${label} while ${this.#memberRuns.inFlightStart(id) ?? "a start"} is in flight`,
			);
	}

	/**
	 * `run_background` for a start the leader typed (`agent new --task`,
	 * `issue assign --task`, `agent resume` with a prompt): accepted at once,
	 * carried out through its command's own path when the members' limit
	 * allows. The task is 処理中 from now on either way.
	 */
	runBackground(task: number, start: StartCommand): void {
		const refused = this.startRefusal(task);
		if (refused !== undefined) throw new Error(refused);
		this.#memberRuns.accept(
			task,
			start.verb,
			() => this.#runStart(task, start),
			"start",
		);
		this.publish();
	}

	/**
	 * Why a start or resume of task `task` is refused now, or undefined:
	 * one in flight (`MemberRuns`) — a second would put two agents on its
	 * session or worktree. The one fact: `runBackground` refuses by it, and
	 * the loop's `start_member` never stands while it holds (the loop reads
	 * the task as working, `MemberRuns.working`).
	 */
	startRefusal(task: number): string | undefined {
		const other = this.#memberRuns.inFlightStart(task);
		return other === undefined
			? undefined
			: `%${String(task)} already has a start in flight (${other}): its agent is bound as it comes up (task show ${String(task)}). Wait for it, or stop it, before starting another.`;
	}

	/**
	 * A start carried out (`ports.runStart`): whether it came up. One that
	 * failed is counted on the task (`Task.startFailure`), which gives the
	 * leader the notice `start_failed` (its one retry, then `devhub_bug`).
	 * An agent bound clears it.
	 */
	async #runStart(id: number, start: StartCommand): Promise<boolean> {
		const run = this.ports.runStart;
		if (run === undefined) return false;
		try {
			const reply = await run(id, start);
			this.ports.log?.(
				`[run.start] %${String(id)}: ${start.verb}: ${reply.split("\n")[0] ?? ""}`,
			);
			return true;
		} catch (error: unknown) {
			const reason = describeFailure(error);
			this.ports.log?.(
				`[run.start] %${String(id)}: ${start.verb} failed: ${reason}`,
			);
			this.#startFailed(id, start.verb, reason);
			this.observe();
			return false;
		}
	}

	/**
	 * A start of task `id` failed (`verb`, `reason`): counted on the task
	 * (`Task.startFailure`), from which the notice `start_failed` is read
	 * (`#noticeConditions`); an agent bound clears it. The caller has the
	 * loop look again (a released run is read by the pass that settled it).
	 */
	#startFailed(id: number, verb: string, reason: string): void {
		const task = this.#store().task(id);
		if (task === undefined || task.done !== undefined) return;
		this.#store().setLoopFields(id, (now) => ({
			startFailure: {
				at: this.#now(),
				verb,
				reason,
				count: (now.startFailure?.count ?? 0) + 1,
			},
		}));
	}

	/**
	 * The person's words about task `id` from its popover's composer: the
	 * task's `instruction`, sent by the loop to its member even while it
	 * works, and in off. Their pictures are kept in the task's folder first
	 * (`personPictures.ts`) and go with the words as image blocks. Recorded
	 * in the decision log and copied to the main leader at once. A task that
	 * is not open, or neither words nor a picture, is refused.
	 */
	instruct(
		id: number,
		text: string,
		pictures: readonly PictureUpload[] = [],
	): void {
		const words = text.trim();
		if (words === "" && pictures.length === 0)
			throw new Error("an instruction needs words or a picture");
		const task = this.#store().task(id);
		if (task === undefined || task.done !== undefined)
			throw new Error(
				`%${String(id)} is not an open task: an instruction is about an open one`,
			);
		this.#refuseUnreachable(task.id, {
			kind: "words",
			what: "指示",
			by: "person",
		});
		const kept = this.#keepPictures(
			{ kind: "task", id: task.id },
			`instruction-${String(this.#now())}`,
			pictures,
		);
		this.#words(task.id, "person", words, kept);
		const said = withPictureNote(words, kept);
		this.#decide(
			{
				kind: "instruction",
				words: said,
				context: `マスターの、タスク %${String(task.id)}「${task.title}」のメンバーへの指示`,
			},
			{ task: task.id },
		);
		const router = this.orchestratorAgentId;
		if (router !== undefined)
			this.#deliver(
				router,
				routerSummaryMessage([
					summaryLine(
						`%${String(task.id)}`,
						injected("instruction_copy", {
							TASK: String(task.id),
							WORDS: said,
						}),
					),
				]),
			);
		this.observe();
	}

	/**
	 * The leader's words for task `id`'s member (`agent send` to it): the
	 * task's `instruction`, sent by the loop, even while it works. Returns
	 * the loop's reach of the member (`#memberOf`), as it is: the words are
	 * kept on the task whatever it is, and wait while it is not live.
	 */
	instructMember(id: number, text: string): LoopMember {
		this.#refuseUnreachable(id, {
			kind: "words",
			what: "メンバーへの言葉",
			by: "leader",
		});
		this.#words(id, "leader", text);
		const task = this.#store().task(id);
		const reach =
			task === undefined
				? "none"
				: this.#memberOf(
						task,
						escalationsByTask(this.#store().escalations()).get(id) ?? [],
						this.ports.agents(),
					).reach;
		this.observe();
		return reach;
	}

	#words(
		id: number,
		from: "person" | "leader" | "devhub",
		text: string,
		pictures: readonly string[] = [],
	): void {
		this.#store().setLoopFields(id, (task) => ({
			instruction: [
				...(task.instruction ?? []),
				{
					from,
					text,
					at: this.#now(),
					...(pictures.length === 0 ? {} : { pictures }),
				},
			],
		}));
	}

	/**
	 * The person's pictures kept in `subject`'s folder (`ports.keepPictures`):
	 * their copies' paths, the one record of them. None given: none kept.
	 */
	#keepPictures(
		subject: PictureSubject,
		prefix: string,
		pictures: readonly PictureUpload[],
	): readonly string[] {
		if (pictures.length === 0) return [];
		const keep = this.ports.keepPictures;
		if (keep === undefined)
			throw new PictureError(
				"this DevHub cannot keep pictures: send the words alone",
			);
		return keep(subject, prefix, pictures);
	}

	/** Each task member's last look by `#watchWaiting`: when, what it read, the verdict. */
	readonly #waitChecks = new Map<
		string,
		{ at: number; excerpt: string | undefined; verdict?: WaitVerdict }
	>();
	readonly #waitChecking = new Set<string>();

	/**
	 * Illegal waiting (`docs/orchestrator.md`, "Members: illegal waiting"):
	 * a member whose turn has been in progress for a whole `WAIT_CHECK_MS`
	 * (`waitWatch.ts`), and every interval after while it runs, is looked
	 * at: its transcript's tail goes to the `quick_text` profile. Never an
	 * idle member (the nag's), nor a turn waiting on the person (a
	 * permission prompt, its CLI's question); an escalation of its task
	 * does not exempt it (`agentWorks`). On BACKGROUND or FOREGROUND DevHub acts, then tells: it
	 * interrupts the member's turn and stops its running call and every
	 * background task (`stopWaiting`), then gives it the task's
	 * `instruction` (`illegal_wait`): do not wait — escalate, or go on with
	 * other work. One outstanding per member. The verdict is the task's
	 * (`Task.waitVerdict`). Not while the mode is off (but a pinned task's
	 * member), nor while the person talks to the member directly, nor when
	 * the transcript has not changed since the last look. Every check and
	 * every action is logged. A member told is the ledger's `illegal_wait`
	 * row about it, marked with the transcript as it stood then (a digest):
	 * nothing is sent to it again until it has taken a turn on it and its
	 * transcript changed since ("One outstanding at a time").
	 */
	#watchWaiting(agents: readonly LiveAgent[], now: number): void {
		const judge = this.ports.summarize;
		const read = this.ports.activity;
		if (judge === undefined || read === undefined) return;
		const live = new Set(agents.map((one) => one.id));
		for (const id of [...this.#waitChecks.keys()])
			if (!live.has(id)) this.#waitChecks.delete(id);
		this.#setRows("illegal_wait", (rows) =>
			rows.filter((one) => {
				const subject = parseSubject(one.subject);
				return subject?.kind === "agent" && live.has(subject.id);
			}),
		);
		// Read once a task is looked at: the mode off, a terminal bound.
		let plan: Plan | undefined;
		let byId: ReadonlyMap<string, LiveAgent> | undefined;
		for (const agent of agents) {
			const task = this.#taskOf(agent.id, agents);
			// Only a turn in progress: an idle member is the nag's, never this
			// watch's; a turn waiting on the person (a permission prompt, its
			// CLI's question) waits legitimately. Either ends the look: a turn
			// is judged only once it has run a whole interval since it began.
			if (!agentWorks(agent)) {
				if (!this.#waitChecking.has(agent.id))
					this.#waitChecks.delete(agent.id);
				continue;
			}
			if (
				task === undefined ||
				this.#waitChecking.has(agent.id) ||
				this.isDirectTalk(agent.id) ||
				leftAlone(
					this.#suppression(
						task,
						(plan ??= this.plan()),
						(byId ??= new Map(agents.map((one) => [one.id, one]))),
					),
				)
			)
				continue;
			const last = this.#waitChecks.get(agent.id);
			if (last === undefined) {
				// First seen: its first look is one interval on.
				this.#waitChecks.set(agent.id, { at: now, excerpt: undefined });
				continue;
			}
			if (now < last.at + WAIT_CHECK_MS) continue;
			const who = `agent=${shortId(agent.id)} %${String(task.id)}`;
			this.#waitChecking.add(agent.id);
			void (async () => {
				try {
					const excerpt = await read(agent.id);
					if (excerpt === undefined || excerpt === last.excerpt) {
						this.#waitChecks.set(agent.id, { ...last, at: now });
						this.ports.log?.(
							`[devhub] wait check ${who}: transcript ${excerpt === undefined ? "unreadable" : "unchanged"}: no question asked`,
						);
						return;
					}
					// Told already: not again until it took a turn on it.
					const subject = subjectKey({ kind: "agent", id: agent.id });
					const mine = (one: Standing) => one.subject === subject;
					const told = this.#rows("illegal_wait").find(mine);
					if (told !== undefined) {
						if (
							told.marks === digestOf(excerpt) ||
							(this.#store().task(task.id)?.instruction ?? []).length > 0
						) {
							this.#waitChecks.set(agent.id, { ...last, at: now });
							return;
						}
						this.#store().setStandings(
							(one) => one.kind === "illegal_wait" && mine(one),
							() => [],
						);
					}
					const verdict = waitVerdict(await judge(waitPrompt(excerpt)));
					this.#waitChecks.set(agent.id, {
						at: now,
						excerpt,
						...(verdict === undefined ? {} : { verdict }),
					});
					this.ports.log?.(
						`[devhub] wait check ${who}: ${verdict ?? "no verdict"}`,
					);
					if (verdict === undefined) return;
					// Read again when the verdict comes back: a turn that ended,
					// or now waits on the person, is not interrupted.
					const live = this.#agents().find((one) => one.id === agent.id);
					if (live === undefined || !agentWorks(live)) {
						this.ports.log?.(
							`[devhub] wait check ${who}: ${verdict.toUpperCase()}, but its turn ended or waits on the person now: not interrupted, nothing told`,
						);
						return;
					}
					if (verdict !== "background" && verdict !== "foreground") {
						this.#store().setLoopFields(task.id, () => ({
							waitVerdict: { verdict, agentId: agent.id, at: this.#now() },
						}));
						this.publish();
						return;
					}
					const stopped =
						(await this.ports.stopWaiting?.(agent.id, true)) ?? [];
					this.#store().setStandings(
						(one) => one.kind === "illegal_wait" && mine(one),
						() => [
							{
								subject,
								kind: "illegal_wait",
								marks: digestOf(excerpt),
								text: verdict.toUpperCase(),
								at: this.#now(),
								given: 1,
							},
						],
					);
					const what =
						stopped.length === 0 ? "停止できたものなし" : stopped.join("、");
					this.#store().setLoopFields(task.id, () => ({
						waitVerdict: {
							verdict,
							agentId: agent.id,
							at: this.#now(),
							...(stopped.length === 0 ? {} : { stopped }),
						},
					}));
					this.#words(
						task.id,
						"devhub",
						injected("illegal_wait", {
							TASK: String(task.id),
							VERDICT: verdict.toUpperCase(),
							STOPPED: what,
						}),
					);
					this.ports.log?.(
						`[devhub] wait check ${who}: ${verdict.toUpperCase()}: interrupted, stopped ${what}; told not to wait (illegal_wait)`,
					);
					this.observe();
				} catch (error) {
					this.#waitChecks.set(agent.id, { ...last, at: now });
					this.ports.log?.(
						`[devhub] wait check ${who} failed: ${error instanceof Error ? error.message : String(error)}`,
					);
				} finally {
					this.#waitChecking.delete(agent.id);
				}
			})();
		}
	}

	/**
	 * The orchestrator's side (the router or reviewer, and every running
	 * handler) waiting on its own background work (`backgroundWait.ts`):
	 * nudged once, then its pass ended — a handler as if its turn ended (its
	 * slot freed), the router stopped and
	 * interrupted. Each step logged: never a silent wait.
	 */
	#watchBackground(agents: readonly LiveAgent[], now: number): void {
		const ids = new Set([
			...(this.orchestratorAgentId === undefined
				? []
				: [this.orchestratorAgentId]),
			...(this.#forks?.handlerIds() ?? []),
		]);
		const sessions = agents
			.filter((agent) => ids.has(agent.id))
			.map((agent) => ({ id: agent.id, status: agent.status }));
		for (const action of this.#backgroundWait.observe(sessions, now)) {
			const short = shortId(action.id);
			const seconds = Math.round((now - action.since) / 1000);
			if (action.kind === "nudge") {
				this.ports.log?.(
					`[devhub] agent=${short} has waited ${String(seconds)}s on its background work: told to stop it and end its pass`,
				);
				this.#deliver(
					action.id,
					nudgeMessage(Math.round(BACKGROUND_WAIT_MS / 1000)),
				);
				continue;
			}
			this.ports.log?.(
				`[devhub] agent=${short} still waits on its background work ${String(seconds)}s in, after DevHub's nudge: DevHub ends its pass`,
			);
			if (this.#forks?.endStalled(action.id) === true) continue;
			this.ports.stopBackground?.(action.id);
		}
	}

	/**
	 * Every agent at the status work goes by: one on a maintenance turn keeps
	 * the status it was last seen with (`workStatus`).
	 */
	#agents(): readonly LiveAgent[] {
		return this.ports.agents().map((agent) =>
			agent.maintenance === true
				? {
						...agent,
						status: workStatus(agent, this.#status.get(agent.id) ?? "unknown"),
					}
				: agent,
		);
	}

	/** The orchestrator has read escalation `id` (`escalation show`). */
	acknowledge(id: number): void {
		const orchestrator = this.orchestratorAgentId;
		if (orchestrator !== undefined) this.ports.acknowledged?.(orchestrator, id);
	}

	/**
	 * Events just handed to the leader: the rows of the ledger they say,
	 * said (the one place a line to the leader is counted); an answer's
	 * delivery is the orchestrator's reading of it; a request's, its being
	 * sent; a plan review's, its time.
	 */
	#deliveredRead(events: readonly OrchestratorEvent[]): void {
		// The rows they say are said now: counted, all in one write.
		const said = events.flatMap(conditionsOf);
		if (said.length > 0)
			this.#store().setStandings(
				(one) => said.some((each) => sameCondition(each, one)),
				(rows) => standingsGiven(rows, said),
			);
		const orchestrator = this.orchestratorAgentId;
		for (const event of events) {
			if (event.type === "human.new_request") {
				this.#store().requestSent(event.task.id, this.#now());
				continue;
			}
			if (event.type === "timer.review_plan") {
				this.#store().setReviewedAt(this.#now());
				continue;
			}
			if (event.type === "human.answered" && orchestrator !== undefined)
				this.ports.acknowledged?.(orchestrator, event.escalationId);
		}
	}

	// --- the plan's deadlines ------------------------------------------------------

	/** The settings moved: what is read and delivered follows them now. */
	settingsChanged(): void {
		// `saving_threshold` may have moved.
		this.#observeMode();
		// And the nightly window: its next hour, not the one it is in now.
		this.#autoOffSlot = autoOffDue(this.ports.settings().auto_off, this.#now());
		this.#armAutoOff();
		this.observe();
	}

	// --- the invariant -----------------------------------------------------------

	/** Read the invariant now, and say what has come of it. */
	#watchInvariant(): void {
		const source = this.ports.invariant?.();
		if (source === undefined) return;
		const orchestrator = this.#store().orchestratorAgentId;
		// A maintenance turn is not work: the status before it (`#agents`).
		const statuses = new Map(this.#agents().map((one) => [one.id, one.status]));
		// An agent a start is binding is its task's already; with no task
		// yet, it is not read until the start ends.
		const starting = this.#startingAgents(source.agents);
		// The contacts of the open escalations: `agent.untasked` is exempt.
		const contacts = new Set(
			this.#store()
				.escalations()
				.filter(standsOnTask)
				.flatMap((one) => (one.agentId === undefined ? [] : [one.agentId])),
		);
		this.#invariantAgents = source.agents
			.filter((one) => one.id !== orchestrator)
			.filter(
				(one) => !starting.has(one.id) || starting.get(one.id) !== undefined,
			)
			.map((one) => ({
				...one,
				status: statuses.get(one.id) ?? one.status,
				...(contacts.has(one.id) ? { escalated: true } : {}),
			}));
		this.#items = source.items;
		this.#onDemandFacts = source.cards ?? [];
		this.#completeDue();
		this.#dropByWorkflow();
		const now = this.#now();
		const plan = this.plan();
		this.#planNeeds = this.#readPlan(now);
		// An agent of it at work, or a member's run on it (`is_working()`).
		const busy = this.#busyTasks();
		const running = (id: number) =>
			busy.has(id) || this.#memberRuns.working(id);
		const escalations = escalationsByTask(this.#store().escalations());
		const reading = readInvariant({
			items: source.items,
			agents: this.#invariantAgents,
			plan: this.#planNeeds,
			tasks: this.#store()
				.tasks()
				.filter((one) => one.done === undefined)
				.map((one) => ({
					id: one.id,
					title: one.title,
					cardUrls: taskCardUrls(one),
					agents: [
						...one.agents.map((agent) => agent.agentId),
						...[...starting]
							.filter(([, task]) => task === one.id)
							.map(([id]) => id),
					],
					escalations: (escalations.get(one.id) ?? [])
						.filter(standsOnTask)
						.map((escalation) => escalation.id),
					...(this.#overdueGates.has(one.id)
						? { overdueGates: this.#overdueGates.get(one.id)! }
						: {}),
					...(() => {
						const cards = this.#cardsOf(one);
						const workflow = cards.workflow;
						const state = workflow?.reading;
						if (cards.tree.cards.length === 0) return {};
						// Before the first complete pass: unknown, nothing from them.
						if (!this.#ready())
							return {
								cards: {
									cardKeys: cards.tree.cards,
									classes: cards.classes,
									state: { kind: "unknown" as const },
								},
							};
						// Blocked, and nothing recorded as waited on: neither a gate
						// nor a task before it that is not done yet.
						const gated = plan.pending(taskRef(one.id)).length > 0;
						return {
							cards: {
								cardKeys: cards.tree.cards,
								classes: cards.classes,
								state: cards.state,
								...(cards.orphans.length === 0
									? {}
									: {
											orphans: cards.orphans.map((one) => ({
												pr: cardRef(one.pr),
												issue: cardRef(one.issue),
											})),
										}),
							},
							// Not while an agent is at work on it (処理中).
							...(cards.state.kind === "blocked" &&
							(state?.kind !== "matched" || state.state.work !== "deferred") &&
							!gated &&
							!running(one.id)
								? { blockedNoGate: true as const }
								: {}),
							...(state?.kind !== "matched"
								? {}
								: {
										workflow: {
											name: state.state.name,
											instruction: state.state.instruction,
										},
									}),
							...(state?.kind === "unmatched" &&
							workflow?.facts["issue.assigned_to_me"] === true &&
							!running(one.id) &&
							!this.#workflowRepairs.has(one.id) &&
							!this.#workflowEntering.has(one.id)
								? { workflowUnmatched: true as const }
								: {}),
						};
					})(),
					...(() => {
						const voidGates = plan
							.preds(taskRef(one.id))
							.filter((ref) => !isTaskRef(ref))
							.map(refId)
							.filter((id) => plan.selfHeld(id) !== undefined);
						return voidGates.length === 0 ? {} : { voidGates };
					})(),
				})),
		});
		this.#invariant.observe(reading);
		this.#items = source.items;
		this.#onDemandFacts = source.cards ?? [];
		// Nothing from cards before GitHub's first complete pass (`#ready`):
		// gates are still watched (time, commands), cards are not.
		if (!this.#ready()) {
			this.#stale = new Map();
			this.#keepGatesConsistent(false);
			this.#watchGates(this.#waitFacts(), this.#now());
			return;
		}
		this.#noticeUntrackedIssues(reading.items);
		this.#resetToPrimaryEntry();
		this.#keepGatesConsistent(true);
		this.#observeStale();
		this.#observeUnread(source.unread);
	}

	/**
	 * The states read off the invariant (`agent.untasked`, `gate.check`),
	 * each a row of the ledger: an agent's said once while it stands; the
	 * gates' checks one line, said when any of them is due — a gate newly
	 * due, or one unanswered on its next slot (its marks) — listing every
	 * gate due, each counted.
	 */
	#sayStates(subjects: readonly NeedsActionSubject[]): void {
		const holding = subjects.flatMap((one) => one.conditions);
		const of = (kind: StandingKind) =>
			holding.filter((one) => one.kind === kind);
		const untasked = this.#reconcile("agent_untasked", of("agent_untasked"));
		const checks = this.#reconcile("gate_check", of("gate_check"));
		for (const subject of subjects) {
			const event = eventOf(subject);
			const said = (one: Standing) =>
				event.conditions.some((each) => sameCondition(each, one));
			const due =
				event.type === "gate.check"
					? checks.length === 0
						? []
						: this.#rows("gate_check").filter(said)
					: untasked.filter(said);
			this.#say(due, event);
		}
	}

	/**
	 * A GitHub poll was read (`GitHubSourcePorts.polled`): the invariant read
	 * again, then the plan's dependencies and GitHub's blocked-by brought
	 * together (`#syncDependencies`) — on a reading, never on a store change,
	 * so what the sync writes does not set it off again.
	 */
	githubPolled(): void {
		this.observe();
		if (!this.#ready()) return;
		this.#syncPulls();
		this.#syncDependencies(this.ports.invariant?.().items);
	}

	/**
	 * Every open task's pull requests made what GitHub relates to its Issue
	 * (`docs/orchestrator.md`, "One controlling Issue"): the Issue's closing
	 * pull requests and Development links, and a pull request kept that
	 * itself closes or links the Issue — attached and detached by DevHub, on
	 * a reading where the Issue's relations are known in full (never on a
	 * partial one). Then the migration's link checks, each carried out once
	 * its cards are read (`linkCheckOutcome`), the main leader told.
	 */
	#syncPulls(): void {
		const facts = this.#cardFacts();
		const store = this.#store();
		const now = this.#now();
		const known = (key: string): readonly string[] | undefined => {
			const one = laneItem(facts, key);
			return one === undefined || one.relatedUnknown === true
				? undefined
				: (one.related ?? []);
		};
		const urlOf = (key: string) => laneItem(facts, key)?.item.url ?? key;
		const checking = new Set(store.linkChecks().map((one) => one.task));
		for (const task of store.tasks()) {
			if (task.done !== undefined || checking.has(task.id)) continue;
			const issue = controllingIssue(task);
			if (issue === undefined) continue;
			const related = known(issue);
			if (related === undefined) continue;
			// A pull request kept is dropped only when it was read in full
			// and neither side relates it: never for being unread.
			const pulls = [
				...related.filter(isPullKey),
				...task.pulls
					.flatMap((one) => cardKeyOf(one) ?? [])
					.filter((key) => known(key)?.includes(issue) !== false),
			];
			store.syncPulls(task.id, [...new Set(pulls)].map(urlOf), now);
		}
		let told = false;
		const waiting: string[] = [];
		for (const check of store.linkChecks()) {
			const task = store.task(check.task);
			if (task === undefined || task.done !== undefined) {
				store.settleLinkCheck(check, { pulls: [] }, undefined, now);
				continue;
			}
			const outcome = linkCheckOutcome(
				check,
				controllingIssue(task),
				(key) => {
					if (laneItem(facts, key) !== undefined)
						return { related: known(key) };
					// GitHub said it cannot be read (deleted, transferred, no
					// access): it relates to nothing, and the reason is told.
					return this.#uncheckable.has(key) ? { related: [] } : undefined;
				},
				(issue) => store.openTaskLinking([issue], task.id) !== undefined,
			);
			if (outcome.kind === "wait") {
				waiting.push(
					...check.pulls.filter(
						(one) => laneItem(facts, cardKeyOf(one) ?? one) === undefined,
					),
				);
				continue;
			}
			const unreadable = outcome.dropped.flatMap((key) => {
				const why = this.#uncheckable.get(key);
				return why === undefined ? [] : [`${cardRef(key)}: ${why}`];
			});
			const line = linkCheckLine(task, outcome);
			const kept = outcome.kind === "none" ? [] : outcome.kept;
			store.settleLinkCheck(
				check,
				{
					...(outcome.kind === "issue" ? { issue: urlOf(outcome.issue) } : {}),
					pulls: kept.map(urlOf),
				},
				line === undefined || unreadable.length === 0
					? line
					: `${line} (GitHub から読めない: ${unreadable.join("; ")})`,
				now,
			);
			told = true;
		}
		this.#readUnchecked(waiting);
		if (told) this.observe();
	}

	/** The link checks' cards GitHub could not read, by key: why. */
	readonly #uncheckable = new Map<string, string>();
	/** The link checks' cards asked of GitHub on demand this launch, by key. */
	readonly #checkRead = new Set<string>();

	/**
	 * The link checks' cards no reading has (`urls`) read on demand, once
	 * each a launch: one GitHub cannot read is recorded with why
	 * (`#uncheckable`), so its check is carried out, not left waiting.
	 */
	#readUnchecked(urls: readonly string[]): void {
		const fresh = urls.filter((url) => {
			const key = cardKeyOf(url) ?? url;
			if (this.#checkRead.has(key)) return false;
			this.#checkRead.add(key);
			return true;
		});
		if (fresh.length === 0) return;
		void this.readCards({
			operation: "the link check",
			links: fresh,
			linksOnly: true,
			fresh: true,
			tolerate: true,
		}).then(
			(unreadable) => {
				for (const one of unreadable)
					this.#uncheckable.set(cardKeyOf(one.url) ?? one.url, one.reason);
				this.#syncPulls();
			},
			(error: unknown) => {
				this.ports.log?.(
					`[devhub] orchestrator: the link check could not read its cards: ${describeFailure(error)}`,
				);
			},
		);
	}

	/** Whether this launch has put its unmatched tasks at the primary entry point. */
	#primaryResetDone = false;

	/**
	 * Once per launch, at GitHub's first complete pass, in every mode:
	 * every open task whose Issue matches none of its workflow's states is
	 * entered into the workflow's primary entry point (`enterWorkflow`), so
	 * its members pick it up there (docs/orchestrator.md, "Reading and
	 * entering"). Never silent: each outcome is logged, and the main leader is
	 * told the list (`custom.workflow_reset`), the ones that could not be
	 * entered with why.
	 */
	#resetToPrimaryEntry(): void {
		if (this.#primaryResetDone) return;
		this.#primaryResetDone = true;
		if (this.ports.settings().github.workflows === undefined) return;
		const resets = this.#store()
			.tasks()
			.flatMap((task) => {
				if (task.done !== undefined) return [];
				const workflow = this.#cardsOf(task).workflow;
				if (workflow?.reading.kind !== "unmatched") return [];
				const primary = primaryEntryPoint(workflow.states);
				// Validated on load: a workflow has one. Settings made in code
				// (tests) may not, and then there is nowhere to put it.
				if (primary === undefined) return [];
				return [{ task, primary: primary.name }];
			});
		if (resets.length === 0) return;
		void Promise.all(
			resets.map(async ({ task, primary }) => {
				const who = `%${String(task.id)}「${task.title}」`;
				try {
					await this.enterWorkflow(task.id, primary);
					return `${who}: どの工程にも当てはまらなかったので、入口の工程「${primary}」に入れた`;
				} catch (error: unknown) {
					return `${who}: どの工程にも当てはまらず、入口の工程「${primary}」に入れられなかった (${describeFailure(error)})`;
				}
			}),
		).then((lines) => {
			for (const line of lines)
				this.ports.log?.(`[devhub] workflow reset at start: ${line}`);
			this.#store().addOneOff("workflow_reset", lines, this.#now());
			this.observe();
		});
	}

	#resolveAmbiguousWorkflows(): void {
		const settings = this.ports.settings();
		if (
			settings.github.workflows === undefined ||
			(settings.purposes.quick_text ?? []).length === 0 ||
			this.#mode.mode === "off" ||
			!this.#ready()
		)
			return;
		const seen = new Set<string>();
		for (const task of this.#store().tasks()) {
			if (task.done !== undefined) continue;
			const workflow = this.#cardsOf(task).workflow;
			if (workflow === undefined) continue;
			seen.add(workflow.url);
			if (
				workflow.reading.kind !== "ambiguous" ||
				this.#workflowEntering.has(task.id) ||
				this.#workflowChoices.get(workflow.url)?.signature ===
					workflow.signature
			)
				continue;
			this.#workflowChoices.set(workflow.url, {
				signature: workflow.signature,
			});
			void this.#chooseWorkflow(
				task,
				workflow,
				workflow.reading.candidates,
			).then((name) => {
				const current = this.#store().task(task.id);
				if (
					name === undefined ||
					current === undefined ||
					current.done !== undefined
				)
					return;
				const currentWorkflow = this.#cardsOf(current).workflow;
				if (
					currentWorkflow?.signature !== workflow.signature ||
					currentWorkflow.reading.kind !== "ambiguous"
				)
					return;
				this.#rememberWorkflow(workflow, name);
				this.observe();
			});
		}
		for (const url of this.#workflowChoices.keys())
			if (!seen.has(url)) this.#workflowChoices.delete(url);
	}

	/**
	 * A task whose Issue matches a workflow state marked `drop = true`
	 * (docs/orchestrator.md, "Workflows") is dropped by rule (`#drop`): its
	 * agents stopped and its worktrees removed as at completion, logged, and
	 * told to the main leader. GitHub is not touched. Only on facts read: a
	 * reading that is not a match does nothing. A task whose cleanup failed
	 * waits for its 「DevHub の不具合:」. It comes back only if the leader
	 * tracks its Issue again.
	 */
	#dropByWorkflow(): void {
		if (this.ports.settings().github.workflows === undefined || !this.#ready())
			return;
		const store = this.#store();
		for (const task of store.tasks()) {
			if (task.done !== undefined || this.#cleaning.has(task.id)) continue;
			if (this.#cleanupFailed(task.id)) continue;
			const reading = this.#cardsOf(task).workflow?.reading;
			if (reading?.kind !== "matched" || reading.state.drop !== true) continue;
			const why = `工程「${reading.state.name}」は drop: DevHub が外した (GitHub はそのまま)`;
			this.#unattended(task.id, "工程の drop", this.#drop(task, why, true));
		}
	}

	/**
	 * Task `task` dropped (`task drop`, docs/orchestrator.md "Completion"):
	 * the cleanup (`#cleanup`) first, then it leaves the store with its
	 * escalations withdrawn — not done, nothing said to the person. Logged;
	 * `tell` also tells the main leader (a summary line).
	 */
	async #drop(task: Task, why: string, tell: boolean): Promise<void> {
		const tag = `%${String(task.id)}「${task.title}」`;
		this.#cleaning.add(task.id);
		try {
			await this.#cleanup(task, "外す");
		} finally {
			this.#cleaning.delete(task.id);
		}
		const store = this.#store();
		const left = store.task(task.id);
		if (left === undefined || left.done !== undefined) return;
		store.drop([task.id], why, this.#now());
		this.ports.log?.(`[task.drop] ${tag}: ${why}`);
		const router = this.orchestratorAgentId;
		if (tell && router !== undefined)
			this.#deliver(
				router,
				routerSummaryMessage([
					summaryLine(`%${String(task.id)}`, `${tag} を外した — ${why}`),
				]),
			);
		this.observe();
	}

	/**
	 * Blocked Issues we wrote, not judged until a reading of theirs shows
	 * the write (each blocker present after an add, absent after a removal),
	 * for at most `SETTLE_MS`: an answer read before the write landed must
	 * not read as GitHub having changed it back.
	 */
	readonly #settling = new Map<
		string,
		{ readonly expect: Map<string, boolean>; until: number }
	>();
	/** A write to GitHub is out: no second one meanwhile. */
	#syncWriting = false;
	/** A pair GitHub refused, not tried again before then (epoch ms). */
	readonly #syncRefused = new Map<string, number>();

	/**
	 * The plan's task dependencies and GitHub's "blocked by" kept as one
	 * graph (`model/issueDependencies.ts`): what GitHub has that DevHub does
	 * not is put in the plan between explicitly linked tasks. Untracked
	 * blockers are reported to the leader. Plan dependencies are written
	 * to GitHub; a removal crosses only
	 * a pair once on both sides. The plan's side is one store transaction
	 * (one telling, as `task deps set`); GitHub's one request, at most
	 * `SYNC_WRITES` changes. A pair that would close a cycle, or that GitHub
	 * refused, is told to the main leader once and left (a refused one tried
	 * again after `SYNC_RETRY_MS`); never an escalation. What it tells is
	 * the ledger's: a `dependency_sync` row about DevHub per thing it could
	 * not take in, while it still cannot (read at each sync); a
	 * `sync_refused` row about the blocked Issue per pair GitHub refused,
	 * while the pair still waits to be written.
	 */
	#syncDependencies(items: readonly ItemFacts[] | undefined): void {
		const refused = this.ports.blockedByProblem?.();
		const said: Condition[] =
			refused === undefined ? [] : [syncCondition(BLOCKED_BY_REFUSED, refused)];
		// Not read: only the field's problem is known.
		if (items === undefined) {
			this.#sayOfSync(said, (one) => one.marks === BLOCKED_BY_REFUSED);
			return;
		}
		const store = this.#store();
		const issueOf = (task: Task): string | undefined =>
			task.issue === undefined ? undefined : cardKeyOf(task.issue);
		const open = store.tasks().filter((one) => one.done === undefined);
		const facts = new Map<string, ItemFacts>();
		for (const one of items) {
			const key =
				one.item.url === undefined ? undefined : cardKeyOf(one.item.url);
			if (key !== undefined) facts.set(key, one);
		}
		const github = new Map<string, readonly GitHubBlocker[]>();
		for (const [key, one] of facts)
			if (one.kind === "issue" && one.blockedBy !== undefined)
				github.set(
					key,
					one.blockedBy.flatMap((blocker) => {
						const at = cardKeyOf(blocker.url);
						return at === undefined
							? []
							: [
									{
										key: at,
										open: blocker.open,
										...(blocker.title === undefined
											? {}
											: { title: blocker.title }),
									},
								];
					}),
				);
		// Issues read, none with its blockers in full: unread, likewise. No
		// Issue read at all is not that: nothing blocks anything, and what
		// was said of blockers no longer holds.
		if (
			github.size === 0 &&
			[...facts.values()].some((one) => one.kind === "issue")
		) {
			this.#sayOfSync(said, (one) => one.marks === BLOCKED_BY_REFUSED);
			return;
		}
		const settling = new Set<string>();
		for (const [key, one] of this.#settling) {
			const blockers = github.get(key);
			if (blockers === undefined) {
				settling.add(key);
				continue;
			}
			const shown = [...one.expect].every(
				([blocker, present]) =>
					blockers.some((each) => each.key === blocker) === present,
			);
			if (shown || one.until <= this.#now()) this.#settling.delete(key);
			else settling.add(key);
		}
		const plan = planDependencySync({
			tasks: open.map((one) => {
				const issue = issueOf(one);
				return issue === undefined ? { id: one.id } : { id: one.id, issue };
			}),
			edges: store.file.edges,
			github,
			synced: store.file.issueDependencies ?? [],
			settling,
		});
		const now = this.#now();
		const writes = [
			...plan.writeAdd.map((pair) => ({ kind: "add" as const, pair })),
			...plan.writeRemove.map((pair) => ({ kind: "remove" as const, pair })),
		].filter(({ pair }) => (this.#syncRefused.get(pairKey(pair)) ?? 0) <= now);
		const sendable = this.#syncWriting
			? []
			: writes
					.map(({ kind, pair }) => ({
						kind,
						pair,
						write: { kind, blocked: pair.blocked, blocker: pair.blocker },
					}))
					.slice(0, SYNC_WRITES);
		// The provenance as it stands until GitHub says a write went: an add
		// not written is not on both sides; a removal not written still is.
		const unwrittenAdds = new Set(plan.writeAdd.map(pairKey));
		const unwrittenRemoves = plan.writeRemove;
		const synced: IssuePair[] = [
			...plan.synced.filter((one) => !unwrittenAdds.has(pairKey(one))),
			...unwrittenRemoves,
		];
		const dropped = new Set<string>();
		for (const blocker of plan.untrackedBlockers) {
			const after = String(blocker.before);
			said.push(
				syncCondition(
					`untracked blocker ${blocker.issue} %${after}`,
					`未追跡の Issue ${blocker.issue} が %${after} をブロックしている。task new --before ${after} --title <題名> --issue ${blocker.issue} で追跡する (タスクの Issue は作成時に決まり、後から付けない)。`,
				),
			);
		}
		const pairOf = (edge: PlanEdge): IssuePair | undefined => {
			const blocked = open.find((one) => taskRef(one.id) === edge.to);
			const blocker = open.find((one) => taskRef(one.id) === edge.from);
			const a = blocked === undefined ? undefined : issueOf(blocked);
			const b = blocker === undefined ? undefined : issueOf(blocker);
			return a === undefined || b === undefined
				? undefined
				: { blocked: a, blocker: b };
		};
		const changes = plan.addEdges.length + plan.removeEdges.length;
		if (changes > 0)
			store.transaction(() => {
				if (plan.removeEdges.length > 0)
					store.editEdges({ add: [], remove: plan.removeEdges }, now);
				for (const edge of plan.addEdges) {
					const cycle = planOf(store.file, undefined).cycleIf(
						edge.from,
						edge.to,
					);
					if (cycle !== undefined) {
						const pair = pairOf(edge);
						if (pair !== undefined) dropped.add(pairKey(pair));
						const line = `GitHub の blocked-by (%${edge.from.slice(1)} が %${edge.to.slice(1)} をブロック) は計画で循環になる (${cycle.join(" → ")}) ので取り込んでいない`;
						said.push(syncCondition(line, line));
						continue;
					}
					store.editEdges({ add: [edge], remove: [] }, now);
				}
				store.setIssueDependencies(
					synced.filter((one) => !dropped.has(pairKey(one))),
				);
			});
		else store.setIssueDependencies(synced);
		this.#sayOfSync(said);
		// A refused pair's row stands while the pair still waits to be
		// written, or is being written (settling: the plan holds it back).
		const waiting = [
			...plan.writeAdd.map((pair) => refusedCondition("add", pair, "")),
			...plan.writeRemove.map((pair) => refusedCondition("remove", pair, "")),
			...[...this.#settling].flatMap(([blocked, one]) =>
				[...one.expect].map(([blocker, present]) =>
					refusedCondition(
						present ? "add" : "remove",
						{ blocked, blocker },
						"",
					),
				),
			),
		];
		this.#reconcile(
			"sync_refused",
			this.#rows("sync_refused").filter((one) =>
				waiting.some((each) => sameCondition(each, one)),
			),
		);
		if (sendable.length === 0 || this.ports.writeBlockedBy === undefined)
			return;
		this.#syncWriting = true;
		for (const { kind, pair } of sendable) {
			const one = this.#settling.get(pair.blocked) ?? {
				expect: new Map<string, boolean>(),
				until: now + SETTLE_MS,
			};
			one.expect.set(pair.blocker, kind === "add");
			this.#settling.set(pair.blocked, one);
		}
		void this.ports
			.writeBlockedBy(sendable.map((one) => one.write))
			.then(
				(refused) => {
					const failed = new Map(refused.map((one) => [one.at, one.reason]));
					const all = refused.find((one) => one.at < 0);
					const went = sendable.filter(
						(_, at) => !failed.has(at) && all === undefined,
					);
					this.#afterSyncWrites(
						went,
						sendable.flatMap((one, at) => {
							const reason = failed.get(at) ?? all?.reason;
							return reason === undefined ? [] : [{ ...one, reason }];
						}),
					);
				},
				(error: unknown) => {
					this.#afterSyncWrites(
						[],
						sendable.map((one) => ({ ...one, reason: describeFailure(error) })),
					);
				},
			)
			.finally(() => {
				this.#syncWriting = false;
			});
	}

	/** The provenance after GitHub answered the sync's writes. */
	#afterSyncWrites(
		went: readonly {
			readonly kind: "add" | "remove";
			readonly pair: IssuePair;
		}[],
		failed: readonly {
			readonly kind: "add" | "remove";
			readonly pair: IssuePair;
			readonly reason: string;
		}[],
	): void {
		const store = this.#store();
		const now = this.#now();
		const keys = new Map(
			(store.file.issueDependencies ?? []).map((one) => [pairKey(one), one]),
		);
		for (const { kind, pair } of went)
			if (kind === "add") keys.set(pairKey(pair), pair);
			else keys.delete(pairKey(pair));
		store.setIssueDependencies([...keys.values()]);
		for (const { kind, pair, reason } of failed) {
			this.#syncRefused.set(pairKey(pair), now + SYNC_RETRY_MS);
			const settling = this.#settling.get(pair.blocked);
			settling?.expect.delete(pair.blocker);
			if (settling?.expect.size === 0) this.#settling.delete(pair.blocked);
			const what = `${pair.blocker} が ${pair.blocked} をブロック`;
			this.ports.log?.(
				`[devhub] orchestrator: GitHub blocked-by ${kind} refused (${what}): ${reason}`,
			);
			const one = refusedCondition(
				kind,
				pair,
				`GitHub の blocked-by に${kind === "add" ? "書けなかった" : "消せなかった"} (${what}): ${reason}。DevHub が ${String(SYNC_RETRY_MS / 60_000)} 分後にやり直す`,
			);
			for (const due of this.#reconcile("sync_refused", [one], (row) =>
				sameCondition(row, one),
			))
				this.#tellOfSync(due);
		}
	}

	/**
	 * What the sync could not take in, found holding within `scope` of the
	 * `dependency_sync` rows: each new one said once.
	 */
	#sayOfSync(
		holding: readonly Condition[],
		scope?: (one: Standing) => boolean,
	): void {
		for (const one of this.#reconcile("dependency_sync", holding, scope))
			this.#tellOfSync(one);
	}

	/** One row about the sync, to the leader as a turn of its own (held while off). */
	#tellOfSync(row: Standing): void {
		this.#say([row], {
			type: "custom.dependency_sync",
			text: injected("dependency_sync", { WHAT: row.text }),
			conditions: [conditionOf(row)],
		});
		this.ports.log?.(`[devhub] orchestrator: dependency sync: ${row.text}`);
	}

	/**
	 * Cards the tasks link that GitHub has not been read for, by DevHub's
	 * own limits (`GitHubItemSource.backlog`: the cap, the rate limit,
	 * GitHub's errors, not yet), are DevHub's alarm: the ledger's
	 * `github_unread` row, about DevHub — on the board while they stay
	 * unread, about no task. Its marks are the state: a new state is a new
	 * row, keeping its number while it is on the board. It says what (how
	 * many, the first URLs and their tasks), why, and when they are
	 * expected to be read; gone once every one is read. The tasks
	 * themselves wait meanwhile (「カード未読」), never nudged.
	 */
	#observeUnread(backlog: LinkedBacklog | undefined): void {
		const urls = [...(backlog?.unread ?? []), ...(backlog?.starved ?? [])];
		if (backlog === undefined || urls.length === 0) {
			this.#setRows("github_unread", () => []);
			return;
		}
		const marks = digestOf(
			JSON.stringify([
				[...urls].sort(),
				backlog.why.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z|\d+/gu, "#"),
			]),
		);
		const before = this.#rows("github_unread");
		if (before.some((one) => one.marks === marks)) return;
		const tasksOf = new Map<string, number[]>();
		for (const task of this.#store().tasks()) {
			if (task.done !== undefined) continue;
			for (const key of cardTreeOf(task.issue, task.pulls).cards)
				tasksOf.set(key, [...(tasksOf.get(key) ?? []), task.id]);
		}
		// The migration's link checks: their pull requests are their tasks'.
		for (const check of this.#store().linkChecks())
			for (const key of check.pulls.flatMap((one) => cardKeyOf(one) ?? []))
				tasksOf.set(key, [...(tasksOf.get(key) ?? []), check.task]);
		const tasks = (url: string) => tasksOf.get(issueUrlKey(url)) ?? [];
		const all = [...new Set(urls.flatMap(tasks))].sort((a, b) => a - b);
		const shown = urls.slice(0, 5).map((url) => {
			const on = tasks(url);
			return `${url} (${on.length === 0 ? "タスク不明" : on.map((id) => `%${String(id)}`).join(", ")})${backlog.starved.includes(url) ? " — 以前読んだきり古い" : ""}`;
		});
		const what = `タスクがリンクする ${String(urls.length)} 枚のカードを GitHub から読めていない`;
		const evidence = [
			...shown,
			...(urls.length > shown.length
				? [`ほか ${String(urls.length - shown.length)} 枚`]
				: []),
			`対象タスク: ${all.map((id) => `%${String(id)}`).join(", ")}`,
			`理由: ${backlog.why}`,
			`読める見込み: ${backlog.when}`,
		];
		const kept = before.find(onBoard)?.board;
		this.#setRows("github_unread", () => [
			{
				subject: subjectKey({ kind: "devhub" }),
				kind: "github_unread",
				marks,
				text: [
					what,
					"",
					...evidence.map((line) => `- ${line}`),
					"",
					"DevHub は未読のカードを作業可能ともブロックとも数えず (不明: 待機「カード未読」)、そのせいでタスクを催促しない。古い順に読み続ける。",
				].join("\n"),
				at: this.#now(),
				given: 1,
				...(kept === undefined ? {} : { board: kept }),
			},
		]);
		this.ports.log?.(`[devhub] github-unread: ${what}: ${evidence.join("; ")}`);
	}

	/**
	 * A DevHub bug, never swallowed: logged, and DevHub's alarm on the
	 * person's board — the ledger's `devhub_bug` row, about the task it
	 * happened on (else DevHub), marked `<kind> <subject>`: 「DevHub の不具
	 * 合: …」, what, the evidence, what DevHub did, and what 「リトライ」
	 * does. A failure has no condition that stands: the row stays until
	 * the person answers it or its task goes. A repeat while it stands is
	 * logged, not raised again.
	 */
	#anomaly(made: {
		readonly kind: string;
		readonly subject: string;
		readonly taskId?: number;
		readonly what: string;
		readonly evidence: readonly string[];
		readonly did: string;
		/** What 「リトライ」 runs again, when it is not the task's state delivered again. */
		readonly retry?: string;
		/** The agent whose transcript, just before, the row carries. */
		readonly agentId?: string;
	}): void {
		const now = this.#now();
		// About its task while it is open; its task gone (or none), about
		// DevHub — never dropped.
		const task =
			made.taskId === undefined ? undefined : this.#store().task(made.taskId);
		const row = {
			subject:
				task === undefined || task.done !== undefined
					? subjectKey({ kind: "devhub" })
					: taskSubject(task.id),
			kind: "devhub_bug" as const,
			marks: `${made.kind} ${made.subject}`,
		};
		const standing = this.#rows("devhub_bug").find((one) =>
			sameCondition(one, row),
		);
		this.ports.log?.(
			`[devhub] DevHub bug (${made.kind}) ${made.subject}: ${made.what}; ${made.did}; ${made.evidence.join("; ")}${standing?.board === undefined ? "" : ` (again: !${String(standing.board)} stands)`}`,
		);
		if (standing !== undefined) return;
		this.#store().setStandings(
			(one) => sameCondition(one, row),
			() => [
				{
					...row,
					text: [
						`DevHub の不具合: ${made.what}`.slice(0, 200),
						"",
						ruleEscalationMarkdown({
							problem: [
								`${made.subject}: ${made.what}`,
								"",
								...made.evidence.map((line) => `- ${line}`),
								`- 時刻: ${new Date(now).toISOString()}`,
								"",
								`DevHub がしたこと: ${made.did}`,
							],
							retry:
								made.retry ??
								"このタスクの状態を新しいリーダーにもう一度配信する (直らなければ DevHub の不具合として報告する)",
						}),
					].join("\n"),
					at: now,
					given: 1,
				},
			],
		);
		if (made.agentId !== undefined)
			this.#attachTranscript(
				made.agentId,
				`${row.kind} ${row.marks}`,
				(text) => {
					this.#store().setStandings(
						(one) => sameCondition(one, row),
						(rows) => rows.map((one) => ({ ...one, text: one.text + text })),
					);
				},
			);
	}

	/**
	 * Every profile of a delivery's purpose, and of its fallbacks, unusable
	 * (`PurposesExhausted`): the fork pool holds what waits (`ForkPool.held`),
	 * and while it does the person's board has the ledger's `no_profile`
	 * row, about DevHub — which providers are exhausted and until when. Gone
	 * once the pool is not held. Level: read each pass, and as the pool is held.
	 */
	#observeNoProfile(): void {
		const failure = this.#forks?.held();
		if (failure === undefined) {
			this.#setRows("no_profile", () => []);
			return;
		}
		if (this.#rows("no_profile").length > 0) return;
		const at = (ms: number | undefined) =>
			ms === undefined
				? "復帰時刻不明"
				: `${new Date(ms).toLocaleString()} まで`;
		this.ports.log?.(`[devhub] ${failure.message}`);
		this.#setRows("no_profile", () => [
			{
				subject: subjectKey({ kind: "devhub" }),
				kind: "no_profile",
				marks: "held",
				text: [
					"使えるプロファイルがない: リーダーを起動できず配信を保留中",
					"",
					"[orchestrator.purposes] のどのプロファイルも (フォールバック込みで) いま使えないため、DevHub は配信を保留している。",
					"",
					...failure.skipped.map(
						(one) =>
							`- ${one.profile} (${one.provider}): ${one.why}、${at(one.until)}`,
					),
					"",
					`DevHub は ${at(failure.until)} に自分で再開する。急ぐなら別のプロバイダのプロファイルを [orchestrator.purposes] に足す。`,
				].join("\n"),
				at: this.#now(),
				given: 1,
			},
		]);
	}

	/**
	 * Issues assigned to the viewer that no task tracks, brought to the
	 * leader once each while so: the ledger's `untracked_issue` rows, one
	 * per Issue (`item`), gone once it is tracked or no longer assigned.
	 */
	#noticeUntrackedIssues(items: ReadonlyMap<string, ItemStanding>): void {
		if (this.orchestratorAgentId === undefined || this.#mode.mode === "off")
			return;
		const holding: Condition[] = [];
		for (const [key, item] of items) {
			if (
				item.facts.kind !== "issue" ||
				!item.inPopulation ||
				item.tasks.length > 0
			)
				continue;
			// A paused state, or one whose tasks are dropped by rule, is not
			// the leader's to track.
			const workflow = this.#readWorkflow({ pulls: [] }, item.facts);
			if (
				workflow?.reading.kind === "matched" &&
				(workflow.reading.state.work === "paused" ||
					workflow.reading.state.drop === true)
			)
				continue;
			holding.push({
				subject: subjectKey({ kind: "item", key }),
				kind: "untracked_issue",
				marks: "",
				text: `${item.facts.item.url ?? key} ${item.facts.item.title ?? ""}`.trim(),
			});
		}
		const due = this.#reconcile("untracked_issue", holding);
		this.#say(due, {
			type: "custom.untracked_issues",
			text: [
				"担当になった未追跡の Issue。移管済み・作業中のタスクも確認し、追跡するなら task new --title <題名> --issue <URL> で作る (タスクの Issue は作成時に決まり、既存タスクに後から付けない)。必要なら task workflow enter T で工程に入れる。",
				...due.map((one) => one.text),
			].join("\n"),
			conditions: due.map(conditionOf),
		});
	}

	/**
	 * `task drop T` (docs/orchestrator.md, "Completion"): giving work up, not
	 * completing it. The leader drops a task that is not the person's —
	 * root cards, every one someone else's (`not_mine`), all read; the main
	 * leader (`mainLeader`) any task (its housekeeping: a duplicate, work
	 * merged or split elsewhere). Either way only with nothing running: no
	 * agent of it at work, no member's run or start on it. Then the cleanup
	 * (`#cleanup`: its agents stopped, its worktrees removed — refused while
	 * one holds work not pushed), and the task leaves with its escalations
	 * withdrawn; nothing is said to the person. An Issue still assigned to
	 * the viewer can be tracked again by the leader.
	 */
	async dropTask(id: number, mainLeader = false): Promise<void> {
		const task = this.#store().requireTask(id);
		const name = `%${String(id)}`;
		if (!mainLeader) {
			const classes = [...this.#cardsOf(task).classes.entries()];
			if (classes.length === 0)
				throw new PlanError(
					`${name} は外せない: カードがない。リーダーの task drop はマスターのものでないカードのタスク用。カードのないタスクはワークフローで完了する (重複などの片付けはメインリーダーの task drop)`,
				);
			const kept = classes.filter(([, one]) => one !== "not_mine");
			if (kept.length > 0)
				throw new CardStateRefusal(
					`${name} は外せない: マスターに割り当てられていないと言えないカードがある (${kept.map(([key, one]) => `${key}: ${one ?? "未読"}`).join("、")})。リーダーの task drop はすべてのルートカードが他の人の担当 (not_mine) のときだけ`,
				);
		}
		if (
			this.#busyTasks().has(id) ||
			this.#memberRuns.working(id) ||
			[...this.#starts].some((one) => one.task === id)
		)
			throw new PlanError(
				`${name} は外せない: 動いているものがある (メンバーの作業か起動)。終わってから外す (外すときに DevHub がエージェントを止め worktree を消す)`,
			);
		if (this.#cleaning.has(id))
			throw new PlanError(`${name} は後片付けの途中: 終わるのを待つ`);
		this.ports.log?.(
			mainLeader
				? `[devhub] orchestrator: %${String(id)}「${task.title}」dropped by the main leader`
				: `[devhub] orchestrator: %${String(id)}「${task.title}」dropped by the leader: every root card is assigned to someone else`,
		);
		await this.#drop(
			task,
			mainLeader
				? "タスクを外した (メインリーダーの片付け)"
				: "タスクを外した (担当が他の人)",
			false,
		);
	}

	/**
	 * No gate stands that the gate rule would not let stand (on startup, on
	 * every plan change and every reading). Removed, each with its reason:
	 * a gate with a kind that is gone (`checks-*:`) or a `--by` that waits on
	 * itself; before one task, a `changed:` on that task's own card, and any
	 * gate once its cards are read and no longer blocked. A task with no card
	 * keeps its gates (they are allowed there), and a card not read yet says
	 * nothing. `cards` is false before GitHub's first complete pass, when only
	 * what needs no card is judged. DevHub never moves a lane: a task blocked
	 * with every gate met is `wait_unrecorded`.
	 */
	#keepGatesConsistent(cards: boolean): void {
		// A removal is a plan change, which reads again: one pass at a time.
		if (this.#removingGates || this.ports.gateRule?.() === false) return;
		this.#removingGates = true;
		try {
			for (const { id } of this.#store().gates()) {
				const gate = this.#store().gate(id);
				if (gate === undefined || gate.satisfied !== undefined) continue;
				const plan = this.plan();
				const held = plan.succs(gateRef(id)).filter(isTaskRef).map(refId);
				const gone = gate.conditions.find((one) =>
					one.kind.startsWith("checks"),
				);
				const whole =
					gone === undefined
						? plan.satisfierLoop(id)
						: `${gone.kind}: は廃止された種類のゲート`;
				if (whole !== undefined) {
					this.#takeGateOff(gate, held, whole, true);
					continue;
				}
				for (const taskId of held) {
					const task = this.#store().task(taskId);
					if (task === undefined || task.done !== undefined) continue;
					if (this.#store().gate(id) === undefined) break;
					const why = this.#gateViolation(gate, task, cards);
					if (why !== undefined) this.#takeGateOff(gate, [taskId], why, false);
				}
			}
		} finally {
			this.#removingGates = false;
		}
	}

	#removingGates = false;

	/** Why `gate` may not stand before `task`, as far as its cards tell. */
	#gateViolation(gate: Gate, task: Task, read: boolean): string | undefined {
		const cards = this.#cardsOf(task);
		if (cards.tree.cards.length === 0) return undefined;
		const own = gate.conditions.find((one) => {
			if (one.kind !== "changed") return false;
			const key = itemKey(one.item);
			return key !== undefined && cards.tree.cards.includes(key);
		});
		if (own !== undefined)
			return `${conditionWords(own)} はタスク自身のカード (自分の変化を待つのは待ちではない)`;
		if (!read) return undefined;
		if ([...cards.classes.values()].some((one) => one === undefined))
			return undefined;
		if (cards.state.kind === "blocked") return undefined;
		return `カードがもうブロックされていない (${
			cards.state.kind === "workable"
				? "作業できるカードがある"
				: cards.state.kind === "held"
					? heldWords(cards.state.why)
					: cards.state.kind === "closed"
						? "ワークフローが完了"
						: cards.state.kind === "undecided"
							? "工程が未確定 (ステップ未確定)"
							: "カードがない"
		})`;
	}

	/** Take `gate` off `tasks` (or out of the plan, `whole`), and say so. */
	#takeGateOff(
		gate: Gate,
		tasks: readonly number[],
		why: string,
		whole: boolean,
	): void {
		const id = String(gate.id);
		const words = `gate=${id} (${gate.conditions.map(conditionWords).join("; ")}) を ${tasks.map((one) => `%${String(one)}`).join(", ") || "計画"} から外した: ${why}`;
		this.ports.log?.(`[devhub] orchestrator: ${words}`);
		// The notice is kept before the gate goes: a crash cannot lose it.
		this.#store().addOneOff("gate_removed", [words], this.#now());
		if (whole) this.#store().removeGate(gate.id, this.#now());
		else
			this.#store().removeEdges(
				tasks.map((one) => ({ from: gateRef(gate.id), to: taskRef(one) })),
				this.#now(),
			);
		if (this.#store().gate(gate.id) === undefined) this.#stopCommands(gate.id);
	}

	/**
	 * DevHub's one-offs for the main leader about no task, kept as rows of
	 * the ledger until said (`withOneOffs`): each gate it took off a line of
	 * its own (`custom.gate_removed`); the links it changed, all in one
	 * (`custom.links_changed`); the tasks put at their workflow's entry at
	 * start, all in one (`custom.workflow_reset`). Said when a leader takes
	 * them (`#say`), counted then, gone once said.
	 */
	#sayOneOffs(): void {
		for (const row of this.#reconcile("gate_removed", []))
			this.#say([row], {
				type: "custom.gate_removed",
				text: `${row.text}。まだ待つ理由があるか確かめ、なければ後ろのタスクを進める`,
				conditions: [conditionOf(row)],
			});
		const links = this.#reconcile("links_changed", []);
		if (links.length > 0)
			this.#say(links, {
				type: "custom.links_changed",
				text: injected("links_migrated", {
					LIST: links.map((one) => one.text).join("\n"),
				}),
				conditions: links.map(conditionOf),
			});
		const resets = this.#reconcile("workflow_reset", []);
		if (resets.length > 0)
			this.#say(resets, {
				type: "custom.workflow_reset",
				text: `DevHub の起動時に、ワークフローのどの工程にも当てはまらないタスクを入口の工程 (primary_entry_point) に入れた。担当のメンバーにその工程から進めさせる。入れられなかったものは task show で事実を確かめ、工程を直すか task workflow enter で入れる:\n${resets.map((one) => one.text).join("\n")}`,
				conditions: resets.map(conditionOf),
			});
	}

	/**
	 * The states the plan holds now (`model/plan.ts`): the external gates
	 * due (`gate.check`). A gate past its time is its tasks' notice
	 * `gate_overdue` (`#overdueGates`); a task whose cards all closed
	 * is the completion evaluator's (`evaluateCompletion`).
	 * Each line whole: what it is, why it matters, the facts, what to do,
	 * what settles it.
	 */
	/** Each task's gates past their time (`gate_overdue`), by task. */
	#overdueGates: ReadonlyMap<
		number,
		readonly { id: number; detail: string }[]
	> = new Map();

	#readPlan(now: number): PlanNeed[] {
		const plan = this.plan();
		const needs: PlanNeed[] = [];
		const stalledRoots = plan.stalledRoots(now);
		// A gate past its time is a reason of each task it holds
		// (`gate_overdue`), not a subject of its own.
		const overdue = new Map<number, { id: number; detail: string }[]>();
		for (const root of stalledRoots) {
			const gate = plan.gate(refId(root.ref))!;
			// A gate DevHub cannot check is asked by gate.check, past its
			// time too: only a mechanical one is overdue.
			if (plan.checkEvery(gate.id) !== undefined) continue;
			const id = String(gate.id);
			const detail = `このゲート (${gate.conditions.map(conditionShort).join(" / ")}; 満たすのは ${satisfierWords(gate.by)}) が予定を過ぎても満たされていない (${root.why})。待っている側ではなくここを動かす。${satisfierNudge(gate.by, gate.id, plan.checkEvery(gate.id) !== undefined)}。予定の見積もりが違っていたなら task gate edit ${id} --expect <期間>。解決: ゲートが満たされるか、予定が延びるか、計画から外れる (task gate remove ${id})`;
			for (const task of root.blocks) {
				if (this.#quietWorkflow(task)) continue;
				overdue.set(task, [
					...(overdue.get(task) ?? []),
					{ id: gate.id, detail },
				]);
			}
		}
		this.#overdueGates = overdue;
		// The gates DevHub cannot check whose check is due, as one state: one
		// look (a Slack search, a mailbox) often answers several — past their
		// expected time too.
		// Off: only the gates before pinned tasks are asked about (none
		// with no pin — nothing is driven, the check would be wasted).
		const off = this.#mode.mode === "off";
		const due = this.#store()
			.gates()
			.filter((gate) => {
				const at = plan.checkDueAt(gate.id, this.#gateCheckEveryMs);
				if (at === undefined || at > now) return false;
				return (
					!off ||
					plan
						.succs(gateRef(gate.id))
						.some((ref) => isTaskRef(ref) && this.#pinned(refId(ref)))
				);
			});
		if (due.length > 0) {
			const clock = (at: number) => clockAt(at, now);
			const lines = due.map((gate) => {
				const id = String(gate.id);
				const waiting = plan
					.succs(gateRef(gate.id))
					.filter((one) => !plan.satisfied(one))
					.map(refWords)
					.join(", ");
				return `gate=${id} ${gate.conditions.map(conditionShort).join(" / ")} by ${satisfierWords(gate.by)} — 待っているもの: ${waiting === "" ? "なし" : waiting}。前回の確認: ${gate.checked === undefined ? "まだ一度もない" : `${clock(gate.checked.at)}「${gate.checked.note}」`}。${String(Math.round(plan.checkEvery(gate.id, this.#gateCheckEveryMs)! / 60_000))}分ごとに聞く。task gate pass ${id} / task gate wait ${id} --note "…"`;
			});
			// Each gate due is a row; its marks are the slot it is on since it
			// fell due, so one still unanswered on its next slot is said again.
			const dueAt = (gate: Gate) =>
				plan.checkDueAt(gate.id, this.#gateCheckEveryMs)!;
			needs.push({
				key: "gate checks",
				node: gateRef(due[0]!.id),
				conditions: due.map((gate, at) => ({
					subject: subjectKey({ kind: "gate", id: gate.id }),
					kind: "gate_check",
					marks: `slot ${String(
						Math.floor(
							(now - dueAt(gate)) /
								plan.checkEvery(gate.id, this.#gateCheckEveryMs)!,
						),
					)}`,
					text: lines[at]!,
				})),
				since: Math.min(...due.map(dueAt)),
				breach: {
					clause: "check_due",
					detail: `外のこと (DevHub からは見えないもの) を待つゲート ${String(due.length)} 件の確認の時期: 満たされていますか？ 満たされたのに誰も言わないと、後ろの仕事が待ち続ける。下の各ゲートを確かめる (同じ所を探せば答えが揃うことが多いので、まとめて確かめてよい)。ゲートごとに、満たされていれば task gate pass G --note "<確かめたこと>"、まだなら task gate wait G --note "<何を確かめ、何が分かったか>"。解決: 答えたゲートはここから外れ (wait したものは次の確認時刻にまた並ぶ)、答えなかったものは次にもまた並ぶ`,
				},
				lines,
			});
		}
		return needs;
	}

	/**
	 * Each deadline at risk now — behind, late (a time gate makes it
	 * impossible) or overdue — with its numbers: the graph's red flags, and
	 * a line each in the plan review, where the re-plan acts on it. Not an
	 * event of its own: a fraction moving a little each hour is the plan's
	 * standing, read as a whole.
	 */
	#watchBehind(now: number): void {
		const plan = this.plan();
		const when = (at: number) => new Date(at).toISOString().slice(0, 16);
		const seen = new Map<number, "behind" | "late" | "overdue">();
		const words = new Map<number, string>();
		for (const root of plan.deadlineRoots()) {
			if (this.#quietWorkflow(root.id)) continue;
			const urgency = plan.urgency(root.id, now);
			if (urgency === undefined) continue;
			const clause = urgency.overdue
				? "overdue"
				: urgency.infeasible !== undefined
					? "late"
					: urgency.behind
						? "behind"
						: undefined;
			if (clause === undefined) continue;
			seen.set(root.id, clause);
			words.set(
				root.id,
				`%${String(root.id)}「${root.title}」 ${clause}: 期限 ${when(urgency.deadline.at)}、${
					clause === "overdue"
						? "過ぎた (マスターへの期限の相談を DevHub が出してある)"
						: clause === "late"
							? `${refWords(urgency.infeasible!)} (時刻のゲート) が開くのが最遅完了より後`
							: `残りの作業 ${String(Math.round(urgency.workShare * 100))}%、残り時間 ${String(Math.round(urgency.timeShare * 100))}%`
				}`,
			);
		}
		this.#behind = seen;
		this.#behindWords = words;
	}

	// --- may be stale ---------------------------------------------------------------

	/**
	 * Mark the open tasks whose linked pull request merged or closed, or
	 * whose linked Issue closed (`staleness.ts`), from what DevHub already
	 * reads: the items of the last GitHub reading and the agents' Workspace
	 * pull requests. Keeps since when each has been marked.
	 */
	#observeStale(): void {
		this.#observeStaleWith(this.#linkItems());
	}

	/**
	 * Every linked item's state DevHub has read, by URL key: the items of the
	 * last GitHub reading and the agents' Workspace pull requests.
	 */
	/**
	 * Every card's state as read now, by URL key: `#linkItems` with the
	 * current GitHub reading over it (the invariant's reading lags a pass) —
	 * what the completion evaluator's one predicate reads (`openLinks`).
	 */
	#cardItems(): Map<string, StaleItem> {
		const items = this.#linkItems();
		for (const [key, one] of this.#reading().byKey ?? [])
			items.set(key, {
				kind: one.kind,
				state: one.state,
				ref: `${one.item.repo}#${String(one.item.number)}`,
			});
		return items;
	}

	#linkItems(): Map<string, StaleItem> {
		const reading = this.#invariant.reading;
		const items = new Map<string, StaleItem>();
		for (const agent of this.#invariantAgents) {
			const pull = agent.pull;
			if (pull?.url === undefined) continue;
			const repo = /github\.com\/([^/]+\/[^/]+)\/pull\//u.exec(pull.url)?.[1];
			items.set(issueUrlKey(pull.url), {
				kind: "pr",
				state:
					pull.state === "merged" || pull.state === "closed"
						? pull.state
						: "open",
				ref: `${repo ?? ""}#${String(pull.number)}`,
			});
		}
		for (const [key, one] of reading.items)
			items.set(key, {
				kind: one.facts.kind,
				state: one.facts.state,
				ref: `${one.facts.item.repo}#${String(one.facts.item.number)}`,
			});
		return items;
	}

	#observeStaleWith(items: ReadonlyMap<string, StaleItem>): void {
		const now = this.#now();
		const next = new Map<
			number,
			{
				readonly since: number;
				readonly reasons: readonly StaleReason[];
			}
		>();
		const facts = this.#waitFacts();
		for (const task of this.#store().tasks()) {
			if (task.done !== undefined) continue;
			// Its lane set: its links and what the relations reach.
			const laneSet = this.#cardsOf(task).tree.cards;
			const reasons = staleReasons(laneSet, (key) => items.get(key));
			if (reasons.length === 0) continue;
			next.set(task.id, {
				since: this.#stale.get(task.id)?.since ?? now,
				reasons,
			});
		}
		this.#stale = next;
		this.#watchGates(facts, now);
	}

	/**
	 * What the gates' item conditions read: every item DevHub has read —
	 * the GitHub poll's (its pull request's review and checks with it) and
	 * the agents' Workspace pull requests — by URL key.
	 */
	#waitFacts(): Map<string, GateItemFacts> {
		const facts = new Map<string, GateItemFacts>();
		const pullFacts = (pull: PullFacts): GateItemFacts => ({
			state:
				pull.state === "merged" || pull.state === "closed"
					? pull.state
					: "open",
			review: pull.review,
			checks: pull.checks,
		});
		for (const agent of this.#invariantAgents)
			if (agent.pull?.url !== undefined)
				facts.set(issueUrlKey(agent.pull.url), pullFacts(agent.pull));
		for (const [key, one] of this.#invariant.reading.items)
			facts.set(
				key,
				one.facts.kind === "pr" && one.facts.pull !== undefined
					? { ...pullFacts(one.facts.pull), state: one.facts.state }
					: { state: one.facts.state },
			);
		return facts;
	}

	/**
	 * The open gates' conditions, read: an item's state (an Issue closed
	 * also when a done task links it: its work is done), a time come. The
	 * first met satisfies the gate, once (latched); a command is
	 * `#syncCommands`', a party's word `task gate pass`.
	 */
	#watchGates(facts: ReadonlyMap<string, GateItemFacts>, now: number): void {
		const plan = this.plan();
		const byKey =
			this.#items === undefined ? undefined : itemsByKey(this.#items);
		for (const gate of this.#store().gates()) {
			// Met already in this pass (a write of a reading reads again).
			if (this.#store().gate(gate.id) === undefined) continue;
			if (plan.gateState(gate.id) !== "open") {
				this.#closedItemMet(gate, byKey);
				continue;
			}
			// An item changed since the gate was armed: the first reading
			// once it is armed is what a change is from.
			const changed = gate.conditions.flatMap((condition) => {
				if (condition.kind !== "changed" || byKey === undefined) return [];
				const item = laneItem(byKey, condition.item);
				if (item === undefined) return [];
				const read = itemChange(item);
				if (condition.since === undefined) {
					this.#store().setChangedSince(gate.id, condition.item, read);
					return [];
				}
				const words = changeWords(condition.item, condition.since, read);
				return words === undefined
					? []
					: [`${this.#conditionRef(condition)}: ${words}`];
			})[0];
			if (changed !== undefined) {
				this.#gateMet(gate.id, changed);
				continue;
			}
			const met = gate.conditions.find((condition) =>
				conditionHolds(condition, facts, now),
			);
			if (met === undefined) {
				this.#closedItemMet(gate, byKey);
				continue;
			}
			this.#gateMet(gate.id, this.#conditionRef(met));
		}
	}

	/**
	 * Where a condition's target opens, a pull request named the short way
	 * by its own URL once read (`conditionUrls`).
	 */
	#conditionUrls(condition: GateCondition): readonly string[] {
		if (condition.kind !== "changed") return conditionUrls(condition);
		const read =
			this.#items === undefined
				? undefined
				: laneItem(itemsByKey(this.#items), condition.item)?.item.url;
		return [read ?? condition.item];
	}

	/**
	 * A condition's Issue or pull request as last read, for the popover to
	 * name it by its title; none for a condition on no item, or one unread.
	 */
	#conditionItem(condition: GateCondition): { item?: GateItemWire } {
		if (!("item" in condition) || this.#items === undefined) return {};
		const read = laneItem(itemsByKey(this.#items), condition.item);
		if (read === undefined) return {};
		return {
			item: {
				url: read.item.url ?? condition.item,
				kind: read.kind,
				...(read.item.title === undefined ? {} : { title: read.item.title }),
				state: read.state,
			},
		};
	}

	/**
	 * A condition as a met record and a delivered line say it: its words and
	 * where its target opens, so the line can be followed (`gh`, a browser).
	 */
	#conditionRef(condition: GateCondition): string {
		const urls = this.#conditionUrls(condition);
		return `${conditionWords(condition)}${urls.length === 0 ? "" : ` ${urls.join(" ")}`}`;
	}

	/**
	 * A gate never watches a closed item (the person: 「もうクローズされて
	 * るのに changed ゲートとかがつけられた場合、即座に resolve して。closed
	 * なものを監視することはないです、ほかのも」): one of its items read as
	 * closed or merged meets it at once — made on one, kept from before, or
	 * waiting behind something else — whatever its condition (`changed:`, a
	 * pull request's checks). One not read yet waits for the
	 * read. Whether it was met.
	 */
	#closedItemMet(
		gate: Gate,
		byKey: ReadonlyMap<string, ItemFacts> | undefined,
	): boolean {
		if (byKey === undefined || this.#store().gate(gate.id) === undefined)
			return false;
		for (const condition of gate.conditions) {
			if (!("item" in condition)) continue;
			const item = laneItem(byKey, condition.item);
			if (item === undefined || item.state === "open") continue;
			this.#gateMet(
				gate.id,
				`${this.#conditionRef(condition)}: #${String(item.item.number)} は既にクローズ済み (${item.state}) のためゲートを即座に解除 — 閉じたものは監視しない`,
			);
			return true;
		}
		return false;
	}

	/** Gate `id` met by `words`: latched, its commands stopped. */
	#gateMet(id: number, words: string): void {
		this.#stopCommands(id);
		this.#store().gateMet(id, words, this.#now());
	}

	/**
	 * The `cmd:` conditions of the open gates, each run every `every` while
	 * an orchestrator is assigned — on the machine and in the folder of the
	 * gate's satisfier (an agent, or a task's last agent), else here — met
	 * on exit 0. One that no longer stands (the gate met, removed, no longer
	 * open) is stopped: its timer cancelled, a run under way killed.
	 */
	#syncCommands(): void {
		const run = this.ports.runWaitCommand;
		const setTimer = this.ports.setTimer;
		const wanted = new Map<
			string,
			{ gate: Gate; condition: GateCondition & { kind: "cmd" } }
		>();
		if (
			run !== undefined &&
			setTimer !== undefined &&
			this.orchestratorAgentId !== undefined
		) {
			const plan = this.plan();
			for (const gate of this.#store().gates()) {
				if (plan.gateState(gate.id) !== "open") continue;
				for (const condition of gate.conditions)
					if (condition.kind === "cmd")
						wanted.set(commandKey(gate.id, condition), { gate, condition });
			}
		}
		for (const [key, entry] of [...this.#commands])
			if (!wanted.has(key)) {
				entry.timer?.cancel();
				entry.run?.cancel();
				this.#commands.delete(key);
			}
		for (const [key, { gate, condition }] of wanted) {
			if (this.#commands.has(key)) continue;
			const entry: {
				timer: { cancel(): void } | undefined;
				run: { cancel(): void } | undefined;
			} = { timer: undefined, run: undefined };
			this.#commands.set(key, entry);
			const arm = () => {
				entry.timer = setTimer!(condition.everyMs, () => {
					entry.timer = undefined;
					if (this.#commands.get(key) !== entry) return;
					const agent = this.#satisfierAgent(gate.by);
					const started = run!({
						command: condition.command,
						...(agent?.machine === undefined ? {} : { machine: agent.machine }),
						...(agent?.folder === undefined ? {} : { folder: agent.folder }),
						timeoutMs: CMD_TIMEOUT_MS,
					});
					entry.run = started;
					void started.exit
						.catch(() => null)
						.then((code) => {
							entry.run = undefined;
							if (this.#commands.get(key) !== entry) return;
							const now = this.#store().gate(gate.id);
							if (
								code === 0 &&
								now !== undefined &&
								now.satisfied === undefined
							) {
								this.#gateMet(gate.id, this.#conditionRef(condition));
								this.publish();
								return;
							}
							arm();
						});
				});
			};
			arm();
		}
	}

	/** Where a gate's satisfier works: its agent, or its task's last agent. */
	#satisfierAgent(by: Satisfier): TaskAgent | undefined {
		if (by.kind === "task")
			return this.#store().task(by.task) === undefined
				? undefined
				: this.#store().pickAgent(by.task)?.agent;
		if (by.kind !== "agent") return undefined;
		for (const task of [...this.#store().tasks()].reverse()) {
			const agent = task.agents.find((one) => one.agentId === by.agentId);
			if (agent !== undefined) return agent;
		}
		return undefined;
	}

	/** Stop the `cmd:` conditions of gate `id`. */
	#stopCommands(id: number): void {
		for (const [key, entry] of [...this.#commands])
			if (key.startsWith(`${String(id)}\0`)) {
				entry.timer?.cancel();
				entry.run?.cancel();
				this.#commands.delete(key);
			}
	}

	/** How many `cmd:` conditions are running (timers or runs): for tests. */
	get commandsRunning(): number {
		return this.#commands.size;
	}

	/**
	 * The item URLs of the open tasks' cards (each one's Issue and its pull
	 * requests), and of the pull requests the migration's link checks wait
	 * on: read by URL beside the population, so a merged or closed one is
	 * seen, a gate waiting on it is met and a check is carried out.
	 */
	taskItemLinks(): readonly string[] {
		const open = this.#store()
			.tasks()
			.filter((one) => one.done === undefined);
		const links = [
			...open.flatMap(taskCardUrls),
			...this.#store()
				.linkChecks()
				.flatMap((one) => one.pulls),
		].flatMap((link) => cardKeyOf(link) ?? []);
		// What an unmet gate is about is read the same way, linked or not.
		const watched = this.#store()
			.gates()
			.filter((one) => one.satisfied === undefined)
			.flatMap((one) =>
				one.conditions.flatMap((condition) =>
					"item" in condition ? [condition.item] : [],
				),
			);
		return [...new Set([...links, ...watched])];
	}

	/** How an agent stands against the invariant. */
	standing(agentId: string): AgentStanding | undefined {
		return this.#invariant.standing(agentId);
	}

	/** Every subject that needs action now. */
	needsAction(): readonly NeedsActionView[] {
		return this.#invariant.needsAction();
	}

	/**
	 * The state of the card at `url` as DevHub last read it (the polled
	 * items, or a read on demand: `readCards`); undefined when unread.
	 */
	cardState(url: string): "open" | "closed" | "merged" | undefined {
		return itemsByKey([...(this.#items ?? []), ...this.#onDemandFacts]).get(
			issueUrlKey(url),
		)?.state;
	}

	/**
	 * `devhub --tell status`: the whole state of one subject now — a task, an
	 * item (its URL, or `owner/repo#N`) or an agent — as far as DevHub knows
	 * it. Undefined when DevHub has read no such item (or has no such agent
	 * or task).
	 */
	status(
		target:
			| { readonly task: number }
			| { readonly item: string }
			| { readonly agentId: string },
	): SubjectStatus | undefined {
		this.observe();
		const reading = this.#invariant.reading;
		if ("task" in target) {
			const task = this.#store().task(target.task);
			if (task === undefined) return undefined;
			const view = this.#invariant.view(`task ${String(task.id)}`);
			return {
				subject: "task",
				task: this.taskWire(task),
				...(view === undefined ? {} : { needsAction: needsActionOf(view) }),
				items: taskCardUrls(task).flatMap((link) => {
					const key = itemLinkKey(link);
					const item = key === undefined ? undefined : reading.items.get(key);
					return item === undefined ? [] : [statusItem(item)];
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
			const view = this.#invariant.view(`item ${item.key}`);
			return {
				subject: "item",
				item: statusItem(item),
				...(view === undefined ? {} : { needsAction: needsActionOf(view) }),
				tasks: item.tasks.flatMap((id) => {
					const task = this.#store().task(id);
					return task === undefined ? [] : [this.#taskRef(task)];
				}),
			};
		}
		const agent = this.#statusAgent(target.agentId);
		if (agent === undefined) return undefined;
		const task = this.#taskOf(target.agentId);
		const view = this.#invariant.view(
			task === undefined
				? `agent ${target.agentId}`
				: `task ${String(task.id)}`,
		);
		return {
			subject: "agent",
			agent,
			...(task === undefined ? {} : { task: this.#taskRef(task) }),
			...(view === undefined ? {} : { needsAction: needsActionOf(view) }),
		};
	}

	#taskRef(task: Task): StatusTaskRef {
		return {
			id: task.id,
			title: task.title,
			state: this.taskStates().get(task.id)?.kind ?? "done",
		};
	}

	#statusAgent(id: string): StatusAgent | undefined {
		const agent = this.#invariantAgents.find((one) => one.id === id);
		if (agent === undefined) return undefined;
		const standing = this.#invariant.standing(id);
		const breach = standing?.breach;
		return {
			id: agent.id,
			name: agent.name,
			ws: agent.ws,
			workspaceId: agent.workspaceId,
			status: agent.stopping ? "stopping" : agent.status,
			managed: agent.managed,
			...(agent.issue === undefined ? {} : { issue: agent.issue }),
			...(breach === undefined ? {} : { needsAction: breachWords(breach) }),
		};
	}

	/**
	 * The next moment the plan can change by time alone — a deadline's
	 * crossing into behind (`Urgency.at`) or its passing, a node becoming
	 * stalled, a time gate opening — computed, never polled for.
	 */
	planNextAt(now: number): number | undefined {
		const plan = this.plan();
		const times: number[] = [];
		for (const root of plan.deadlineRoots()) {
			if (this.#quietWorkflow(root.id)) continue;
			const urgency = plan.urgency(root.id, now);
			if (urgency?.at !== undefined) times.push(urgency.at);
			if (root.deadline!.at > now) times.push(root.deadline!.at);
		}
		const stall = plan.nextStallAt(now);
		if (stall !== undefined) times.push(stall);
		const check = plan.nextCheckAt(now, this.#gateCheckEveryMs);
		if (check !== undefined) times.push(check);
		const gate = plan.nextGateTime(now);
		if (gate !== undefined) times.push(gate);
		const later = times.filter((at) => at > now);
		return later.length === 0 ? undefined : Math.min(...later);
	}

	/**
	 * One timer: for the plan's next moment or the review, whichever comes
	 * first. Armed again on every projection, so a change to the graph
	 * re-arms it.
	 */
	#schedule(now: number): void {
		this.#timer?.cancel();
		this.#timer = undefined;
		const setTimer = this.ports.setTimer;
		if (setTimer === undefined) return;
		const plan = this.planNextAt(now);
		const due = [
			...(plan === undefined ? [] : [plan]),
			...(this.nextReviewAt === undefined ? [] : [this.nextReviewAt]),
			...(this.#backgroundWait.nextAt() === undefined
				? []
				: [this.#backgroundWait.nextAt()!]),
			// The periodic sweep (`#sweep`).
			now + SWEEP_INTERVAL_MS,
		]
			.map((at) => at - now)
			.filter((ms) => ms > 0);
		if (due.length === 0) return;
		// A timer waits at most ~24 days (setTimeout's limit): a later moment
		// is armed for again from there.
		this.#timer = setTimer(Math.min(...due, 2_000_000_000) + 50, () => {
			this.#timer = undefined;
			this.observe();
		});
	}

	// --- the board -------------------------------------------------------------

	/** One task as the board and `--tell` carry it. */
	taskWire(task: Task, moment: BoardMoment = this.#moment()): TaskWire {
		const live = moment.live;
		const stale = this.#stale.get(task.id);
		const picked = pickTaskAgent(task, moment.escalations(task.id));
		const agents: TaskAgentWire[] = task.agents.map((agent) => {
			const now = live.get(agent.agentId);
			const workspaceId =
				now?.workspaceId ??
				(agent.machine === undefined || agent.folder === undefined
					? undefined
					: moment.workspaceAt(agent.machine, agent.folder));
			const session = agent.sessions.at(-1);
			return {
				agentId: agent.agentId,
				name: now?.name ?? agent.name,
				live: now !== undefined,
				...(now === undefined ? {} : { status: now.status }),
				...(workspaceId === undefined ? {} : { workspaceId }),
				...(now === undefined ? {} : { workspaceLabel: now.workspaceLabel }),
				resumable:
					now === undefined &&
					session !== undefined &&
					isFollowedKind(agent.kind),
				...(agent.stoppedAt === undefined || now !== undefined
					? {}
					: { stoppedAt: agent.stoppedAt }),
				...(agent.profileId === undefined
					? {}
					: { profileId: agent.profileId }),
				...(agent.kind === undefined ? {} : { kind: agent.kind }),
				...(agent.model === undefined ? {} : { model: agent.model }),
				...(agent.machine === undefined ? {} : { machine: agent.machine }),
				...(agent.folder === undefined ? {} : { folder: agent.folder }),
				...(agent.branch === undefined ? {} : { branch: agent.branch }),
				...(session === undefined ? {} : { session }),
				...(agent.directTalk === undefined
					? {}
					: { directTalk: agent.directTalk }),
			};
		});
		return {
			id: task.id,
			title: task.title,
			rev: task.rev,
			...(() => {
				const state = moment.loop.states.get(task.id) ?? {
					kind: "done" as const,
				};
				return {
					state: state.kind,
					...(state.kind === "waiting"
						? {
								waitingWhy:
									state.why.kind === "unreadable" &&
									(task.instruction?.length ?? 0) > 0
										? `${suppressionWords(state.why)} · 保留中の指示あり`
										: moment.loop.members.get(task.id)?.questionQueued === true
											? `${suppressionWords(state.why)} · 保留中の質問あり`
											: suppressionWords(state.why),
							}
						: {}),
					...(moment.loop.members.get(task.id)?.questionQueued === true
						? { questionQueued: true as const }
						: {}),
				};
			})(),
			...(task.ephemeral === true ? { ephemeral: true as const } : {}),
			plan: this.#taskPlanWire(task, moment),
			agents,
			...(picked === undefined ? {} : { pickedAgentId: picked.agent.agentId }),
			...(task.instruction === undefined
				? {}
				: { instruction: task.instruction }),
			...(() => {
				const state = moment.loop.states.get(task.id);
				return state?.kind === "waiting" &&
					state.why.kind === "unreadable" &&
					(task.instruction?.length ?? 0) > 0
					? { instructionHeld: true as const }
					: {};
			})(),
			...(() => {
				const events = this.#forMember(task.id);
				return events.length === 0
					? {}
					: {
							events: events.map((one) => ({
								key: one.marks === "" ? one.kind : `${one.kind} ${one.marks}`,
								text: one.text,
								at: one.at,
							})),
						};
			})(),
			...(task.nag === undefined
				? {}
				: { nag: { count: task.nag.count, at: task.nag.at } }),
			...(task.waitVerdict === undefined
				? {}
				: { waitVerdict: task.waitVerdict }),
			...(task.pinned === true ? { pinned: true as const } : {}),
			...(task.request === undefined ? {} : { request: task.request }),
			createdAt: task.createdAt,
			updatedAt: task.updatedAt,
			...(task.done === undefined ? {} : { done: task.done }),
			// 要対応 (△): 放置 — what a pass finds before it acts.
			...(task.done === undefined &&
			moment.loop.states.get(task.id)?.kind === "neglected"
				? { needsAction: "neglected" }
				: {}),
			...(stale === undefined || task.done !== undefined
				? {}
				: {
						mayBeStale: {
							since: stale.since,
							reasons: stale.reasons.map(staleWords),
						},
					}),
			...(() => {
				const workflow = this.#cardsOf(task).workflow;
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
								}
							: {
									project,
									status: reading.kind,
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
			escalations: [
				...moment.escalations(task.id).map(escalationWire),
				...this.#boardRows(taskSubject(task.id)).map((one) =>
					this.#boardWire(one),
				),
			],
			...(() => {
				const pulls = this.#pullsOf(task, moment.pulls());
				return pulls.length === 0 ? {} : { pulls };
			})(),
			...(() => {
				const issue = this.#issueOf(task, moment.items());
				return issue === undefined ? {} : { issue };
			})(),
			...(() => {
				if (task.done !== undefined) return {};
				const state = this.#loopCards(task);
				return cardsHold(state) ? { cardsHold: cardsHoldWords(state) } : {};
			})(),
			...(() => {
				const wait = this.ports
					.startsAwaitingTrust?.()
					.find((one) => one.task === task.id);
				return wait === undefined ? {} : { trustWait: wait.folder };
			})(),
		};
	}

	/**
	 * A task's controlling Issue (`#cardsOf`), with what was last read of it;
	 * undefined: a task with no Issue.
	 */
	#issueOf(
		task: Task,
		read: ReturnType<typeof itemsByKey>,
	): TaskIssueWire | undefined {
		const cards = this.#cardsOf(task);
		const key = cards.tree.issue;
		if (key === undefined) return undefined;
		return [key]
			.flatMap((key): TaskIssueWire[] => {
				const url = task.issue ?? read.get(key)?.item.url ?? key;
				const cardClass = cards.classes.get(key);
				const match =
					/^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)/u.exec(key);
				if (match === null) return [];
				const item = read.get(issueUrlKey(match[0]));
				const facts = item?.kind === "issue" ? item : undefined;
				return [
					{
						url,
						repo: match[1]!,
						number: Number(match[2]),
						...(facts?.item.title === undefined
							? {}
							: { title: facts.item.title }),
						...(cardClass === undefined ? {} : { cardClass }),
						...(facts === undefined
							? {}
							: { state: facts.state === "open" ? "open" : "closed" }),
						...(facts?.stateReason === undefined || facts.state === "open"
							? {}
							: { reason: facts.stateReason }),
						...(facts?.assignees === undefined || facts.assignees.length === 0
							? {}
							: { assignees: facts.assignees }),
						...(facts === undefined || facts.projects.length === 0
							? {}
							: {
									lanes: facts.projects.map(
										(one) => one.lane ?? "Status 未設定",
									),
								}),
					},
				];
			})
			.at(0);
	}

	/**
	 * A task's pull requests (its Issue's, `#cardsOf`), with what was last
	 * read of each.
	 */
	#pullsOf(task: Task, facts: ReadonlyMap<string, PullRead>): TaskPullWire[] {
		const cards = this.#cardsOf(task);
		const byKey = this.#reading().byKey ?? new Map<string, ItemFacts>();
		const urlOf = (key: string) =>
			task.pulls.find((link) => itemLinkKey(link) === key) ??
			byKey.get(key)?.item.url ??
			key;
		return cards.tree.prs.flatMap((key) => {
			const url = urlOf(key);
			const cardClass = cards.classes.get(key);
			const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/u.exec(
				key,
			);
			if (match === null) return [];
			const read = facts.get(url) ?? facts.get(byKey.get(key)?.item.url ?? "");
			return [
				{
					url,
					repo: match[1]!,
					number: Number(match[2]),
					...(cardClass === undefined ? {} : { cardClass }),
					...(read?.title === undefined ? {} : { title: read.title }),
					...(read === undefined ? {} : { state: read.state }),
					...(read === undefined || read.checks === "none"
						? {}
						: { checks: read.checks }),
					...(read?.additions === undefined
						? {}
						: { additions: read.additions }),
					...(read?.deletions === undefined
						? {}
						: { deletions: read.deletions }),
				},
			];
		});
	}

	/** What was last read of each pull request, by URL: once per board. */
	#pullFacts(): ReadonlyMap<string, PullRead> {
		const facts = new Map<string, PullRead>();
		for (const one of this.#invariantAgents)
			if (one.pull?.url !== undefined) facts.set(one.pull.url, one.pull);
		for (const one of this.#items ?? [])
			if (
				one.kind === "pr" &&
				one.item.url !== undefined &&
				one.pull !== undefined
			)
				facts.set(one.item.url, {
					...one.pull,
					...(one.item.title === undefined ? {} : { title: one.item.title }),
				});
		return facts;
	}

	/** A task's place in the plan, as the board and `task show` carry it. */
	#taskPlanWire(task: Task, moment: BoardMoment): TaskPlanWire {
		const { plan } = moment;
		const ref = taskRef(task.id);
		const now = this.#now();
		const latest = moment.latest().get(ref);
		const risks = new Set<string>();
		const behind = this.#behind.get(task.id);
		if (behind !== undefined) risks.add(behind);
		if (moment.unplaced().has(task.id)) risks.add("unplaced");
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
		// Its state, by the one function (`taskStateOf`).
		// Total: done is `done`, a task nothing holds is 放置.
		const place =
			task.done !== undefined
				? { kind: "done" as const }
				: moment.loop.states.get(task.id);
		return {
			state: plan.taskState(task.id),
			...(task.priority === undefined ? {} : { priority: task.priority }),
			...(place === undefined ? {} : { place }),
			after: plan.preds(ref).map((one) => this.#nodeWire(plan, one)),
			before: plan.succs(ref).map((one) => one as string),
			...(task.estimate === undefined ? {} : { estimate: task.estimate }),
			...(task.scope === undefined ? {} : { scope: task.scope }),
			...(task.deadline === undefined ? {} : { deadline: task.deadline }),
			...(latest === undefined
				? {}
				: { latestFinish: { at: latest.at, from: latest.from } }),
			...(risk === undefined ? {} : { risk }),
			...(risks.has("unplaced") ? { unplaced: true } : {}),
			...(() => {
				const voidGates = plan
					.preds(ref)
					.filter((one) => !isTaskRef(one))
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
			short: (gate?.conditions ?? []).map(conditionShort).join(" / "),
			words: `gate=${String(refId(ref))} ${(gate?.conditions ?? []).map(conditionWords).join("; ")}`,
			...(gate === undefined ? {} : { by: satisfierWords(gate.by) }),
			...(() => {
				const urls = (gate?.conditions ?? []).flatMap((one) =>
					this.#conditionUrls(one),
				);
				return urls.length === 0 ? {} : { urls };
			})(),
		};
	}

	/** Every gate, as `task plan` and the board carry it. */
	gateWire(gate: Gate, plan: Plan = this.plan()): GateWire {
		const ref = gateRef(gate.id);
		const expectAt = plan.expectAt(gate.id);
		return {
			id: gate.id,
			ref,
			state: plan.gateState(gate.id) === "waiting" ? "waiting" : "open",
			conditions: gate.conditions.map((one) => ({
				words: conditionWords(one),
				...(() => {
					const urls = this.#conditionUrls(one);
					return urls.length === 0 ? {} : { urls };
				})(),
				short: conditionShort(one),
				full: conditionFull(one),
				...this.#conditionItem(one),
			})),
			by: satisfierWords(gate.by),
			...(isPerson(gate.by) ? { byPerson: true } : {}),
			...(gate.note === undefined ? {} : { note: gate.note }),
			...(expectAt === undefined ? {} : { expectAt }),
			after: plan.preds(ref).map((one) => one as string),
			before: plan.succs(ref).map((one) => one as string),
			...(plan.stalledRoots(this.#now()).some((root) => root.ref === ref)
				? { stalled: true }
				: {}),
			...(gate.migrated === true ? { migrated: true } : {}),
			...(() => {
				const everyMs = plan.checkEvery(gate.id, this.#gateCheckEveryMs);
				if (everyMs === undefined) return {};
				const nextAt = plan.checkDueAt(gate.id, this.#gateCheckEveryMs);
				return {
					check: {
						everyMs,
						...(gate.checked === undefined
							? {}
							: { lastAt: gate.checked.at, lastNote: gate.checked.note }),
						...(nextAt === undefined ? {} : { nextAt }),
					},
				};
			})(),
		};
	}

	/**
	 * What one board reads, computed once for it and passed down: one Plan,
	 * one reading of the agents, the book from those two.
	 */
	#moment(): BoardMoment {
		const plan = this.plan();
		const agents = this.ports.agents();
		let latest: ReturnType<Plan["latestFinish"]> | undefined;
		let unplaced: ReadonlySet<number> | undefined;
		let conflicted: ReadonlySet<number> | undefined;
		const escalations = escalationsByTask(this.#store().escalations());
		let items: ReturnType<typeof itemsByKey> | undefined;
		let pulls: ReadonlyMap<string, PullRead> | undefined;
		// A stopped agent's folder, looked up once per folder for this board.
		const folders = new Map<string, string | undefined>();
		return {
			plan,
			items: () => (items ??= itemsByKey(this.#items)),
			pulls: () => (pulls ??= this.#pullFacts()),
			workspaceAt: (machine, folder) => {
				const key = `${machine}\0${folder}`;
				if (!folders.has(key))
					folders.set(key, this.ports.workspaceAt?.(machine, folder));
				return folders.get(key);
			},
			// The open ones: the store keeps no other.
			escalations: (id) => escalations.get(id) ?? [],
			loop: this.#loopMoment(agents),
			live: new Map(agents.map((agent) => [agent.id, agent])),
			// Read by the board's tasks, each: computed for the first.
			latest: () => (latest ??= plan.latestFinish()),
			unplaced: () => (unplaced ??= new Set(plan.unplaced())),
			conflicted: () =>
				(conflicted ??= new Set(
					plan.scopeConflicts().flatMap((one) => [one.a, one.b]),
				)),
		};
	}

	wire(): OrchestratorBoardWire {
		return timed("wire", () => this.#wire(this.#moment()));
	}

	#wire(moment: BoardMoment): OrchestratorBoardWire {
		const settings = this.ports.settings();
		const problem = this.ports.startProblem();
		const orchestrator = this.orchestratorAgentId;
		// Filed by the state (`taskStateOf`): 回答待ち, 待機, the rest in progress.
		const byStatus = new Map<"answer" | "in_progress" | "waiting", Task[]>();
		for (const task of this.#store().tasks()) {
			// A timer's scratch task is the leader's own: never on the board.
			if (task.done !== undefined || task.ephemeral === true) continue;
			const kind = moment.loop.states.get(task.id)?.kind;
			const status =
				kind === "answer"
					? "answer"
					: kind === "waiting"
						? "waiting"
						: "in_progress";
			const list = byStatus.get(status);
			if (list === undefined) byStatus.set(status, [task]);
			else list.push(task);
		}
		// Every list in the plan order: highest priority first.
		const place = new Map(
			this.#store().planOrder.map((id, at) => [id, at] as const),
		);
		const byPriority = (a: Task, b: Task) =>
			(place.get(a.id) ?? Infinity) - (place.get(b.id) ?? Infinity) ||
			a.id - b.id;
		const answer = (byStatus.get("answer") ?? []).sort(byPriority);
		const inProgress = (byStatus.get("in_progress") ?? []).sort(byPriority);
		const waiting = (byStatus.get("waiting") ?? []).sort(byPriority);
		const wire = (task: Task) => this.taskWire(task, moment);
		return {
			revision: this.#revision,
			...(orchestrator === undefined
				? {}
				: { orchestratorAgentId: orchestrator }),
			start: {
				root: settings.root,
				...(settings.model === undefined ? {} : { model: settings.model }),
				...(problem === undefined ? {} : { problem }),
			},
			paused: this.events.paused,
			mode: this.#mode.mode,
			...(this.#mode.auto === undefined ? {} : { autoSaving: this.#mode.auto }),
			autoOff: this.autoOff,
			inProgressTasks: inProgress.length,
			held: this.events.held().length,
			nextDelivery: this.#nextDelivery(),
			github: this.ports.github?.() ?? { state: "idle" },
			needsAction: this.#invariant.needsAction(),
			planReview: {
				...(this.lastReviewAt === undefined
					? {}
					: { lastAt: this.lastReviewAt }),
				...(this.nextReviewAt === undefined
					? {}
					: { nextAt: this.nextReviewAt }),
			},
			agentStates: this.#agentStates(moment),
			...(Object.keys(this.#tidy).length === 0 ? {} : { tidy: this.#tidy }),
			...((this.ports.purposesActive?.() ?? []).length === 0
				? {}
				: { purposes: this.ports.purposesActive!() }),
			...(this.#forks === undefined ? {} : { forks: this.#forks.list() }),
			answer: answer.map(wire),
			...(() => {
				const devhub = this.#boardRows().filter(
					(one) => parseSubject(one.subject)?.kind !== "task",
				);
				return devhub.length === 0
					? {}
					: { devhub: devhub.map((one) => this.#boardWire(one)) };
			})(),
			inProgress: inProgress.map(wire),
			waiting: waiting.map(wire),

			plan: {
				run: (() => {
					// The header's counts: `run_background`'s internals.
					const runs = this.#memberRuns.counts();
					const checks = this.#checkQueue();
					const open = this.#store().planOrder;
					const neglected = open.filter(
						(id) => moment.loop.states.get(id)?.kind === "neglected",
					);
					const accepted = this.#memberRuns.waiting().map((one) => one.task);
					return {
						...(checks === undefined ? {} : { checks }),
						running: open.filter(
							(id) =>
								(moment.loop.members.get(id)?.working.size ?? 0) > 0 &&
								!accepted.includes(id),
						),
						limit: runs.limit,
						order: open,
						...(accepted.length === 0 ? {} : { accepted }),
						...(neglected.length === 0 ? {} : { neglected }),
					};
				})(),
				gates: this.#store()
					.gates()
					.map((gate) => this.gateWire(gate, moment.plan)),
				...(() => {
					const next = this.planNextAt(this.#now());
					return next === undefined ? {} : { nextAt: next };
				})(),
			},
		};
	}

	/**
	 * The leader turns as the グラフ header counts them: the forks running of
	 * their cap, and the turns waiting. Absent with no forks
	 * (`fork_deliveries` off): nothing is capped.
	 */
	#checkQueue():
		| { running: number; limit: number; waiting: number }
		| undefined {
		if (this.#forks === undefined || !this.ports.settings().fork_deliveries)
			return undefined;
		const deliveries = this.#forks.deliveries();
		return {
			running: deliveries.running.length,
			limit: this.#forkCap(),
			waiting: deliveries.waiting.length + this.events.held().length,
		};
	}

	/** The mode control's hover card: what the next delivery would send. */
	#nextDelivery(): OrchestratorNextDeliveryWire {
		const preview = this.events.preview();
		return {
			human: preview.human,
			messages: preview.messages,
			lines: preview.events.length,
			more: preview.more,
			...(preview.when === undefined ? {} : { when: preview.when }),
		};
	}

	/** What each agent's row shows of the orchestration: its task, its flag. */
	#agentStates(moment: BoardMoment): Record<string, AgentOrchestrationWire> {
		const out: Record<string, AgentOrchestrationWire> = {};
		const roster = [...moment.live.values()];
		for (const agent of roster) {
			const bound = this.#taskOf(agent.id, roster);
			const task = bound?.ephemeral === true ? undefined : bound;
			const standing = this.#invariant.standing(agent.id);
			const breach = standing?.breach;
			const state: AgentOrchestrationWire = {
				...(task === undefined
					? {}
					: {
							task: {
								id: task.id,
								title: task.title,
								state: moment.loop.states.get(task.id)?.kind ?? "done",
							},
						}),
				...(breach !== undefined
					? { needsAction: breachWords(breach) }
					: this.#adoptFailures.has(agent.id)
						? {
								needsAction: `管理下に置けない: ${this.#adoptFailures.get(agent.id)!}`,
							}
						: {}),
				...(this.#canDirectTalk(agent.id)
					? { orchestrated: true as const }
					: {}),
				...(this.isDirectTalk(agent.id) ? { direct: true as const } : {}),
			};
			if (Object.keys(state).length > 0) out[agent.id] = state;
		}
		return out;
	}

	#last: string | undefined;

	publish(): void {
		// Inside a projection: once, at its end (`observe`).
		if (this.#observing) {
			return;
		}
		const next = this.wire();
		// Pushed only when something on it moved: `observe` runs on every
		// snapshot, and most of them move nothing here.
		const text = JSON.stringify({ ...next, revision: 0 });
		if (text === this.#last) return;
		this.#last = text;
		this.#revision += 1;
		this.ports.publish({ ...next, revision: this.#revision });
	}

	/** The task store's change still waiting to be written, written now (DevHub quitting). */
	flushStore(): void {
		this.#store().flush();
	}

	dispose(): void {
		this.flushStore();
		for (const entry of this.#commands.values()) {
			entry.timer?.cancel();
			entry.run?.cancel();
		}
		this.#commands.clear();
		for (const burst of this.#bursts.values()) burst.timer?.cancel();
		this.#bursts.clear();
		this.#timer?.cancel();
		this.#resetTimer?.cancel();
		this.#autoOffTimer?.cancel();
		this.events.dispose();
		this.#forks?.dispose();
		this.timers.stop();
	}
}

/** The plan as a review saw it: what the next says changed since. */
interface ReviewedState {
	readonly tasks: ReadonlyMap<
		number,
		{ readonly rev: number; readonly open: boolean; readonly agents: number }
	>;
	readonly edges: string;
	readonly met: ReadonlySet<number>;
	readonly gates: number;
	readonly risks: ReadonlyMap<number, string>;
	/** The plan order then. */
	readonly order: readonly number[];
	readonly person: number;
	/** Each open task's state then (`TaskState["kind"]`). */
	readonly states?: ReadonlyMap<number, string>;
	/** The gates past their expected time then. */
	readonly overdue?: ReadonlySet<number>;
}

/** The task states that cannot move now: held, waiting for the person. */
const STUCK_STATES: ReadonlySet<string> = new Set(["waiting", "answer"]);

/** A task state, as the order line says it. */
function stateShort(kind: string | undefined): string {
	switch (kind) {
		case "processing":
			return "処理中";
		case "direct":
			return "直接対話中";
		case "checking":
			return "確認中";
		case "answer":
			return "回答待ち";
		case "waiting":
			return "待機";
		default:
			return "放置";
	}
}

/**
 * The inversions of the plan order (docs/orchestrator.md, "The plan
 * review"): a task that cannot move now — 待機, 回答待ち, or behind a gate
 * past its expected time — ranked above one that can, a few words each
 * (at most six, then a count): what the review asks to reorder or explain.
 */
export function orderInversions(
	order: readonly number[],
	states: ReadonlyMap<number, string>,
	overdue: ReadonlyMap<number, readonly { readonly id: number }[]>,
): readonly string[] {
	const stuck = (id: number) =>
		STUCK_STATES.has(states.get(id) ?? "") ||
		(overdue.get(id)?.length ?? 0) > 0;
	const why = (id: number) => {
		const gates = overdue.get(id) ?? [];
		return gates.length > 0
			? `${stateShort(states.get(id))}: gate=${gates.map((one) => String(one.id)).join(",")} 予定超過`
			: stateShort(states.get(id));
	};
	const out: string[] = [];
	const open = order.filter((id) => states.has(id));
	open.forEach((id, at) => {
		if (!stuck(id)) return;
		const below = open.slice(at + 1).find((other) => !stuck(other));
		if (below !== undefined)
			out.push(
				`%${String(id)} (${why(id)}) が %${String(below)} (${stateShort(states.get(below))}) より上`,
			);
	});
	return out.length <= 6
		? out
		: [...out.slice(0, 6), `ほか ${String(out.length - 6)} 件`];
}

/**
 * What moved between two reviews, a few words each (at most 6, then a
 * count): `%7 完了`, `%9 追加`, `gate=3 満たされた`, `期限の危うさ
 * %21`, `人の行い 2 件`. Undefined: no review before this one.
 */
export function reviewChanges(
	before: ReviewedState | undefined,
	now: ReviewedState,
): readonly string[] | undefined {
	if (before === undefined) return undefined;
	const out: string[] = [];
	// Gone from the store (done, or dropped): finished since.
	for (const [id, was] of before.tasks)
		if (was.open && !now.tasks.has(id)) out.push(`%${String(id)} 完了`);
	for (const [id, task] of now.tasks) {
		const was = before.tasks.get(id);
		if (was === undefined) out.push(`%${String(id)} 追加`);
		else if (was.open && !task.open) out.push(`%${String(id)} 完了`);
		else if (task.open && was.rev !== task.rev) out.push(`%${String(id)} 変更`);
		else if (task.open && was.agents !== task.agents)
			out.push(`%${String(id)} の担当`);
	}
	for (const id of now.met)
		if (!before.met.has(id)) out.push(`gate=${String(id)} 満たされた`);
	if (now.gates > before.gates) out.push("ゲート追加");
	if (now.edges !== before.edges) out.push("依存の変更");
	const risky = [...now.risks.keys()].filter(
		(id) => before.risks.get(id) !== now.risks.get(id),
	);
	if (risky.length > 0)
		out.push(`期限の危うさ ${risky.map((id) => `%${String(id)}`).join(" ")}`);
	// The order among the tasks in both: a task added or done is not a move.
	const common = (order: readonly number[], other: readonly number[]) =>
		order.filter((id) => other.includes(id)).join(",");
	if (common(now.order, before.order) !== common(before.order, now.order))
		out.push("順番の変更");
	if (now.person > before.person)
		out.push(`マスターの行い ${String(now.person - before.person)} 件`);
	// A task's state moved (処理中 → 待機 / 回答待ち and back): the order may
	// want it elsewhere. A gate newly past its time, too.
	for (const [id, kind] of now.states ?? [])
		if (before.states?.has(id) === true && before.states.get(id) !== kind)
			out.push(`%${String(id)} ${stateShort(kind)}に`);
	for (const id of now.overdue ?? [])
		if (before.overdue?.has(id) !== true)
			out.push(`gate=${String(id)} 予定超過`);
	return out.length <= 6
		? out
		: [...out.slice(0, 6), `ほか ${String(out.length - 6)} 件`];
}

/**
 * A delivery as an escalation's cause: its event or state types, and each
 * with its subject in words — `gate.check (gate 5 「Bob の承認」)`,
 * `gate.check gate=5`, `human.answered !3`, the person's words.
 */
export function deliveryCause(
	events: readonly OrchestratorEvent[],
	store: TaskStore,
): { readonly kinds: readonly string[]; readonly words: string } | undefined {
	if (events.length === 0) return undefined;
	const gate = (id: number) => {
		const one = store.gate(id);
		return `gate ${String(id)}${one === undefined ? "" : ` ${one.conditions.map(conditionShort).join(" / ")}`}`;
	};
	const words = events.map((event): string => {
		if (event.type === "gate.check") {
			const ids = [
				...new Set(
					(event.lines ?? []).flatMap((line) => {
						const id = /^gate=(\d+)/u.exec(line)?.[1];
						return id === undefined ? [] : [Number(id)];
					}),
				),
			];
			return `gate.check (${ids.length === 0 ? "gate" : ids.map(gate).join("、")})`;
		}
		if (event.type === "human.answered")
			return `human.answered !${String(event.escalationId)}`;
		if (isHumanInput(event))
			return `マスターの言葉 (${event.type} ${subjectWords(subjectOf(event))})`;
		if (isState(event) && event.subject.kind === "plan") {
			const node = event.subject.node;
			return node.startsWith("g")
				? `${event.type} (${gate(Number(node.slice(1)))})`
				: `${event.type} %${node.slice(1)}`;
		}
		const subject = subjectOf(event);
		return subject === event.type || subject === "plan review"
			? event.type
			: `${event.type} ${subjectWords(subject)}`;
	});
	return {
		kinds: [...new Set(events.map((event) => event.type))],
		words: words.join("、"),
	};
}

/** `cause`, as an escalation's optional field. */
function optionalCause(cause: EscalationCause | undefined): {
	readonly cause?: EscalationCause;
} {
	return cause === undefined ? {} : { cause };
}

/** A subject (`task 7`, `agent a1`) as a line names it: `%7`, `agent=a1`. */
function subjectWords(subject: string): string {
	const task = /^task (\d+)$/u.exec(subject)?.[1];
	return task === undefined ? subject.replace(" ", "=") : `%${task}`;
}

function commandKey(
	gateId: number,
	condition: GateCondition & { kind: "cmd" },
): string {
	return `${String(gateId)}\0${condition.command}\0${String(condition.everyMs)}`;
}

/**
 * Whether one of a gate's conditions holds now: a pull request's checks
 * as read, a time come. A change (`changed:`, `#watchGates`), a command
 * and a party's word are not read here.
 */
function conditionHolds(
	condition: GateCondition,
	facts: ReadonlyMap<string, GateItemFacts>,
	now: number,
): boolean {
	if (condition.kind === "time") return condition.at <= now;
	if (condition.kind !== "checks-passed" && condition.kind !== "checks-failed")
		return false;
	return itemConditionMet(
		condition.kind,
		facts.get(issueUrlKey(condition.item)),
	);
}

/**
 * An item as a `changed:` condition compares it (`ItemChange`): its state,
 * GitHub's `updatedAt`, its pull request's review, unresolved threads and
 * checks, its assignees and its lanes.
 */
function itemChange(item: ItemFacts): ItemChange {
	return {
		state: item.state,
		...(item.updatedAt === undefined ? {} : { updatedAt: item.updatedAt }),
		...(item.kind === "pr" && item.pull !== undefined
			? {
					review: item.pull.review,
					unresolved: item.pull.unresolved,
					checks: item.pull.checks,
				}
			: {}),
		assignees: [...(item.assignees ?? [])].sort(),
		lanes: item.projects.map(
			(one) => `${one.project}: ${one.lane ?? "Status 未設定"}`,
		),
	};
}

/**
 * A gate's item as read. Named the short way (`owner/repo#N`) before it
 * was read, it is kept as an Issue's URL, and a pull request is read under
 * its own (`/pull/N`): either is it. It was looked up as an Issue only, so
 * a pull request named that way was never found once read, and its gate
 * held whatever lane it was in.
 */
function laneItem(
	byKey: ReadonlyMap<string, ItemFacts>,
	url: string,
): ItemFacts | undefined {
	const key = issueUrlKey(url);
	return (
		byKey.get(key) ?? byKey.get(key.replace(/\/issues\/(\d+)$/u, "/pull/$1"))
	);
}

/** A task's cards as one reading gives them (`OrchestratorService.#cardsOf`). */
interface CardsReading {
	readonly tree: CardTree;
	readonly classes: ReadonlyMap<string, CardClass | undefined>;
	readonly state: CardsState;
	/** Its open pull requests under a closed Issue. */
	readonly orphans: readonly PrUnderClosedIssue[];
	readonly workflow: TaskWorkflow | undefined;
}

/** A task's cleanup failed (`#cleanup`): raised on the task already. */
class CleanupFailed extends EscalationError {}

/** What keeps a task from being done (`#completionMissing`); both empty: done. */
interface CompletionMissing {
	/** The workflow not `complete`, in words. */
	readonly workflow: readonly string[];
	/** Its cards open or not read (`openLinks`). */
	readonly open: readonly OpenLink[];
}

interface TaskWorkflow {
	readonly project: string;
	readonly reading: WorkflowReading;
	readonly facts: WorkflowFacts;
	readonly states: ProjectWorkflows[string];
	readonly url: string;
	readonly signature: string;
	readonly onProject: boolean;
	readonly placement: WorkflowPlacement;
	/** The task's approvals as they stand now (`approval`). */
	readonly approved: Approved;
}

function sameWorkflowPlacement(
	a: WorkflowPlacement,
	b: WorkflowPlacement,
): boolean {
	return (
		a.lane === b.lane &&
		a.assignees.length === b.assignees.length &&
		a.assignees.every(
			(name, index) => name.toLowerCase() === b.assignees[index]?.toLowerCase(),
		)
	);
}

/** A task's cards' URLs: its Issue, then its pull requests. */
function taskCardUrls(task: Pick<Task, "issue" | "pulls">): string[] {
	return [...(task.issue === undefined ? [] : [task.issue]), ...task.pulls];
}

/** A task's controlling Issue, by key; undefined: a task with no Issue. */
function controllingIssue(task: Pick<Task, "issue">): string | undefined {
	return task.issue === undefined ? undefined : itemLinkKey(task.issue);
}

/** What a stalled gate's nudge asks, by who satisfies it. */
function satisfierNudge(by: Satisfier, gate: number, checked: boolean): string {
	const pass = checked
		? `確かめて、満たされていれば task gate pass ${String(gate)}、まだなら確かめたことを添えて task gate wait ${String(gate)} --note "…"`
		: `来ていれば task gate pass ${String(gate)}`;
	switch (by.kind) {
		case "task":
			return `満たすのは %${String(by.task)}: そちらを進める (待っている側ではなく)。${pass}`;
		case "agent":
			return `満たすのは agent=${by.agentId.slice(0, 8)}: そのエージェントに確かめる。${pass}`;
		case "clock":
			return "時刻のゲート: 時計が止まっていないか確かめる";
		case "party":
			return isPerson(by)
				? `満たすのはマスター (${by.name}): ゲートはマスターのボードに出ないので、待っていることが伝わらない。task gate remove ${String(gate)} で外し、担当のメンバーにエスカレーションで頼ませる (認証情報・機密情報も。審査係がボードに出す)`
				: `満たすのは外のマスター (${by.name}): 催促するか、計画を変える (別の道を task after で)。${pass}`;
	}
}

/** What one board reads (`OrchestratorService.#moment`). */
/** A pull request as last read, with its title when the item was read. */
type PullRead = PullFacts & { readonly title?: string };

interface BoardMoment {
	readonly plan: Plan;
	/** Every task's loop facts and state, read once for this board. */
	readonly loop: LoopMoment;
	/** A task's open escalations, oldest first, grouped once for this moment. */
	readonly escalations: (taskId: number) => readonly Escalation[];
	readonly live: ReadonlyMap<string, LiveAgent>;
	/** The GitHub items last read, by key: grouped once for this moment. */
	readonly items: () => ReturnType<typeof itemsByKey>;
	/** What was last read of each pull request, by URL. */
	readonly pulls: () => ReadonlyMap<string, PullRead>;
	/** The open Workspace at a folder, looked up once per folder. */
	readonly workspaceAt: (machine: string, folder: string) => string | undefined;
	readonly latest: () => ReturnType<Plan["latestFinish"]>;
	readonly unplaced: () => ReadonlySet<number>;
	readonly conflicted: () => ReadonlySet<number>;
}

/** One moment's loop facts (`OrchestratorService.#loopMoment`). */
interface LoopMoment {
	readonly plan: Plan;
	readonly states: ReadonlyMap<number, TaskState>;
	readonly suppressed: ReadonlyMap<number, Suppression | undefined>;
	/** Each open task's member, as this moment shows it (`memberStateOf`). */
	readonly members: ReadonlyMap<number, MemberState>;
	/** The tasks a leader turn is about. */
	readonly leader: ReadonlySet<number>;
	readonly escalations: ReadonlyMap<number, readonly Escalation[]>;
}

/**
 * The words for a member, in one message: the person's after their
 * prefix and the instruction's header, the leader's after the leader's.
 */
function instructionMessage(
	task: Pick<Task, "id" | "title">,
	words: readonly {
		readonly from: "person" | "leader" | "devhub";
		readonly text: string;
		readonly pictures?: readonly string[];
	}[],
): string {
	return words
		.map((one) =>
			one.from === "person"
				? spoken(
						MASTER,
						`${injected("instruction", { TASK: String(task.id), TITLE: task.title })}${picturesWords(one.pictures)}\n${one.text}`,
					)
				: one.from === "devhub"
					? spoken(SYSTEM_NOTICE, one.text)
					: spoken(LEADER, one.text),
		)
		.join("\n\n");
}

/**
 * The person's words as the decision log and the main leader's copy keep
 * them: with where their pictures are kept, when they gave any.
 */
function withPictureNote(words: string, pictures: readonly string[]): string {
	if (pictures.length === 0) return words;
	const note = `(添付画像 ${String(pictures.length)} 枚: ${pictures.join(", ")})`;
	return words === "" ? note : `${words}\n${note}`;
}

/** How many open gates the plan review lists. */
const REVIEW_GATES_MAX = 10;

/** A gate's age, short: 「5分」「3時間」「2日」. */
function ageWords(ms: number): string {
	const minutes = Math.max(0, Math.floor(ms / 60_000));
	if (minutes < 60) return `${String(minutes)}分`;
	const hours = Math.floor(minutes / 60);
	if (hours < 48) return `${String(hours)}時間`;
	return `${String(Math.floor(hours / 24))}日`;
}

/**
 * What `#refuseUnreachable` refuses: words for the task's agent (`what`:
 * 指示, メンバーへの言葉), an answer to an escalation on the task, or a
 * question raised for the person to answer. `by`: who is told — only the
 * person is pointed at `agent send`, which interrupts the terminal's turn
 * and types the words at once (the owner's decision).
 */
export type Unreachable =
	| {
			readonly kind: "words";
			readonly what: string;
			readonly by: "person" | "leader";
	  }
	| {
			readonly kind: "answer";
			readonly escalation: number;
			readonly by: "person" | "leader";
			/** A done report's: 「完了」 goes through. */
			readonly done: boolean;
	  }
	| { readonly kind: "raise" };

/** Why `what` for task `id` is refused: its agent `terminal` is a terminal. */
export function unreachableRefusal(
	id: number,
	terminal: { readonly id: string; readonly name: string },
	what: Unreachable,
): string {
	const task = `%${String(id)}`;
	const runs = (whose: string) =>
		`${whose} agent (${terminal.name}) は端末 (TUI) で動いているので`;
	const now = `今すぐなら端末で直接伝えるか、agent send ${shortId(terminal.id)} で端末に送る (今の作業を中断して、すぐ打ち込まれる。タスクの指示にはならない)`;
	const leader =
		"このタスクは人が端末で進めている: リーダーからは何も送らない (人が GUI で起動し直せば戻る)";
	const after = (one: Extract<Unreachable, { kind: "answer" }>) =>
		one.done
			? "「完了」なら通る (タスクを閉じるだけで、agent には何も届けない)。この報告は 1 時間で取り下げられる"
			: "この問いは DevHub が取り下げる";
	switch (what.kind) {
		case "words":
			return `${task} の${what.what}は届けられない: ${runs("このタスクの")}、DevHub からは何も届けられない (読めない会話に言葉を置いても、誰にも見えない)。${what.by === "person" ? `${now}。DevHub に任せるなら GUI で新しく起動する (agent new --gui、task bind)` : leader}。何も変えていない。`;
		case "answer":
			return `!${String(what.escalation)} への答えは届けられない: ${runs(`${task} の`)}、答えを DevHub から渡す先がない (読めない会話に置いても、誰にも見えない)。${what.by === "person" ? now : leader}。${after(what)}。何も変えていない。`;
		case "raise":
			return `${task} には問いを出せない: ${runs("このタスクの")}、人の答えを DevHub から届けられない。完了の報告 (task done) と DevHub の不具合 (devhub_bug) は出せる。人に聞くなら端末で直接聞く。何も変えていない。`;
	}
}
