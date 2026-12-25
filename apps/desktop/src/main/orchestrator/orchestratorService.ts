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
 * state, a command's exit, a time) and a task it frees goes on, or its
 * leader is asked for a member (`start_member`); its nudges — behind, a scope conflict, the deepest
 * stalled gate — are changes (`plan.*`, `gate_overdue`), and one timer is
 * armed for the next moment any of it can change by time alone (a
 * deadline's crossing, a stall, a time gate). A deadline that passes is an
 * escalation to the person. When the person writes from an agent's
 * own composer (`personSent`) to an agent the orchestrator is responsible
 * for — a managed one, or one bound to an open task — it is the person's
 * direct talk (the member's `directTalk`, `direct_talk` to the leader at
 * its end; a burst of their words gathered into one): it is the person's
 * decision, and the orchestrator tidies its bookkeeping around it; a
 * question it settles is closed with their words (`resolve`). Nothing ever
 * proceeds by a deadline: an open question waits for the person.
 *
 * A maintenance turn (`isMaintenanceTurn`: a `/compact`) is not work: every
 * reading here goes by the status the agent had before it (`workStatus`).
 */

import { type UsageOver } from "../../model/usageClis.js";
import { pullKeysOf } from "../../model/cardTree.js";
import type { RunningWork } from "../../model/runningWork.js";
import type { KnownItem } from "../../model/github.js";
import { type OrchestratorMode } from "../../model/orchestratorModes.js";
import type { Workspace } from "../../model/workspace.js";
import type { Agent } from "../../model/agent.js";
import type { WorkspaceId, AgentId } from "../../model/ids.js";
import { type Numbered } from "../../model/archive.js";
import type { OtherEscalation } from "../../model/escalations.js";
import type { StartCommand } from "../cli/tell/call.js";
import {
	type CredentialQuestionRef,
	sameCondition,
} from "../../model/condition.js";
import type { CredentialQuestion } from "../secrets/credentials.js";
import type { BrowserAskOf } from "../browser/browserAgents.js";
import type { TaskId, EscalationId } from "../../model/orchestrationIds.js";
import type { RequestAnswer } from "../../model/conversation.js";
import { SWEEP_INTERVAL_MS } from "../../model/passTimes.js";
import { type DuePart, HeldTimers, type SetTimer } from "./heldTimers.js";
import type { TurnWords } from "../../model/turns.js";
import { spokenBy, leaderTo, MASTER, systemNotice } from "./memberMessages.js";
import { type Closed } from "../../model/archive.js";
import { type WorkflowPlacementChange } from "../../model/projectWorkflow.js";
import { timed } from "./perfProbe.js";
import type { OrchestratorBoardWire } from "../../ipc/orchestratorBoard.js";
import type { PictureUpload } from "../../ipc/orchestrator.js";
import { isPending } from "../../model/escalations.js";
import type { Leftover, TaskWords, TaskWorktree } from "../../model/tasks.js";
import { holderOpen, recordOf, holderOf } from "../../model/taskPresence.js";
import type { OpenTasks } from "./taskStates.js";
import {
	memberWorks,
	type TaskMoment,
	isEnding,
	backgroundWatched,
	notReadKinds,
} from "../../model/taskMoment.js";
import { judge, loopStep, type LoopAction } from "../../model/loop.js";
import { MemberRuns } from "./runBackground.js";
import type { BlockedByWrite } from "./githubWrites.js";
import type { LinkedDue } from "./githubItems.js";
import { NetworkWatch } from "./networkWatch.js";
import type { TaskAct } from "../../model/failedAct.js";
import { type Trouble } from "../../model/troubles.js";
import type { OrchestratorConfig } from "../../model/configTables/orchestrator.js";
import type { TaskStore } from "./taskStore.js";
import { answeredEvent, type DevHubVersionChange } from "./events.js";
import { EventDispatcher, type RouterSend } from "./eventDispatcher.js";
import { picturesWords } from "./eventWords.js";
import type { PictureSubject } from "./personPictures.js";
import { InvariantWatch } from "./invariantWatch.js";
import { readInvariant } from "./invariant.js";
import { OrchestratorTimers } from "./timers.js";
import { OrchestratorModeControl, type ModeChange } from "./mode.js";
import type { ForkPorts, RouterOrigin } from "./forks.js";
import type { LeaderTurn } from "./leaderWords.js";
import type { Reason } from "../../model/refusal.js";
import { Members } from "./members.js";
import { MemberStops } from "./memberStops.js";
import { type MemberResume, MemberWords } from "./memberWords.js";
import { WaitChecks } from "./waitChecks.js";
import { LeaderWaits } from "./leaderWaits.js";
import { AnswerSifting } from "./answerSifting.js";
import { LeaderTurns } from "./leaderTurns.js";
import { TaskTelling } from "./taskTelling.js";
import { LeaderLines } from "./leaderLines.js";
import { TaskCards } from "./taskCards.js";
import { CardHeads } from "./cardHeads.js";
import { OwnFailures, type OwnFailure } from "./ownFailures.js";
import { Ledger } from "./ledger.js";
import { TaskActs } from "./taskActs.js";
import { CardReads } from "./cardReads.js";
import { CardRereads } from "./cardRereads.js";
import { WorkflowMoves } from "./workflowMoves.js";
import { ModeSwitch } from "./modeSwitch.js";
import { DependencySync } from "./dependencySync.js";
import { TaskStates } from "./taskStates.js";
import { StalledTasks } from "./stalledTasks.js";
import { LeaderNotices } from "./leaderNotices.js";
import { LeaderMemory } from "./leaderMemoryKeeper.js";
import { DirectTalk } from "./directTalk.js";
import { CliAsks } from "./cliAsks.js";
import { Decoys } from "./decoys.js";
import { AnswerCopies } from "./answerCopies.js";
import { LeaderRoom } from "./leaderRoom.js";
import { Escalations } from "./escalations.js";
import { Conditions } from "./conditions.js";
import { ShownEscalations } from "./shownEscalations.js";
import { ScreeningRounds } from "./screening.js";
import { Answers } from "./answers.js";
import { TaskPlan } from "./taskPlan.js";
import { PlanReview } from "./planReview.js";
import { Gates } from "./gates.js";
import { TaskEndings } from "./taskEndings.js";
import { Troubles } from "./troubles.js";
import { DoneWork } from "./doneWork.js";
import { BoardWire } from "./boardWire.js";
import type { MachineId } from "../../model/machineId.js";

/**
 * What the service is made with: every port is there from the start, so no
 * part asks whether it is. What may be missing (no usable profile, no network,
 * a conversation gone) is an answer of the port's.
 */
export interface OrchestratorServicePorts {
	readonly store: TaskStore;
	/**
	 * A one-shot `quick_text` step: its reply to `prompt` (the workflow
	 * state a task is in, a member's wait judged). Rejected: the caller goes
	 * without it.
	 */
	readonly summarize: (prompt: string) => Promise<string>;
	/**
	 * The `quick_text` step that reads a report DevHub raised by itself
	 * before the person is alerted (`Troubles.#readThenAlert`):
	 * its reply to `prompt`; undefined, no
	 * usable profile. Rejected: the reason.
	 */
	readonly troubleReading: (prompt: string) => Promise<string | undefined>;
	/**
	 * The `quick_text` step that reads the master's answer for a lesson for
	 * the leader's memory (`LeaderMemory.learnFrom`, `model/leaderMemory.ts`): its reply
	 * to `prompt`; undefined, no usable profile. Rejected: the reason.
	 */
	readonly memoryReading: (prompt: string) => Promise<string | undefined>;
	/**
	 * The `quick_text` step that reads a leader turn's last words, which
	 * the master does not read, for anything meant for them
	 * (`leaderWords.ts`): its reply to
	 * `prompt`; undefined, no usable profile. Rejected: the reason.
	 */
	readonly wordsReading: (prompt: string) => Promise<string | undefined>;
	/**
	 * The `quick_text` step that checks an agent's report against the
	 * reports open now before it is filed (`raiseTrouble`, `model/troubleSame.ts`):
	 * its reply to `prompt`; undefined, no
	 * usable profile. Rejected: the reason.
	 */
	readonly troubleSame: (prompt: string) => Promise<string | undefined>;
	/**
	 * The main leader's last turn, as its conversation says it
	 * (`leaderTurnOf`); undefined: none to read.
	 */
	readonly leaderTurn: (agentId: AgentId) => Promise<LeaderTurn | undefined>;
	readonly changeWorkflowPlacement: (
		issue: string,
		project: string,
		change: WorkflowPlacementChange,
	) => Promise<void>;
	/** The escalations the person has an unsent answer for (`Drafts.answering`). */
	readonly answering: () => ReadonlySet<EscalationId>;
	readonly agents: () => readonly Agent[];
	/** The open agent `id`; undefined: it is not open. One is asked for here: the whole roster is made at each `agents()`. */
	readonly agent: (id: AgentId) => Agent | undefined;
	/** What the Workspace `id` is called (`WorkspaceSnapshot.label`). */
	readonly workspaceLabel: (id: WorkspaceId) => string;
	/** The Workspace `id` as `ws=` names it (`workspaceToken`; Scratch: `scratch`). */
	readonly workspaceToken: (id: WorkspaceId) => string;
	/** The Workspace `id`'s pull request, as the Sidebar has it. */
	readonly workspacePull: (id: WorkspaceId) => KnownItem | undefined;
	/**
	 * What agent `agentId` asks of the person in DevHub's browser
	 * (`devhub --tell browser ask`) and waits for. A task's member's is raised
	 * as a `browser_handover` (docs/orchestrator.md, "Handing the browser to
	 * the person").
	 */
	readonly browserAsk: (agentId: AgentId) => BrowserAskOf | undefined;
	/**
	 * DevHub's questions about a secret that stand for agent `agentId`, each a
	 * card in its conversation. A task's member's are raised as
	 * `credential_question`s (docs/orchestrator.md, "A question about a
	 * secret").
	 */
	readonly credentialQuestions: (
		agentId: AgentId,
	) => readonly CredentialQuestion[];
	/**
	 * Whether the open agents' sessions (`Agent.session`) are read:
	 * false at a launch until the first save reads them, while a closed
	 * record is not judged (`holderOf`: `sessionsNotRead`).
	 */
	readonly sessionsRead: () => boolean;
	/** Whether this computer has a network now (`networkWatch.ts`). */
	readonly online: () => boolean;
	/**
	 * The agents whose launch waits on the person's trust answer now: the
	 * task each is started for (its `DEVHUB_CONTEXT`), and its Workspace.
	 */
	readonly startsAwaitingTrust: () => readonly {
		readonly task: TaskId | undefined;
		readonly workspace: Pick<Workspace, "root">;
	}[];
	readonly settings: () => OrchestratorConfig;
	/**
	 * Read one card from GitHub now (`GitHubItemSource.readNow`): for an
	 * operation that needs its facts and finds it unread. Settles once the
	 * card is kept (what `invariant().items` gives has it); throws GitHub's
	 * reason when it cannot be read.
	 */
	readonly readCard: (url: string) => Promise<unknown>;
	/**
	 * Write GitHub's "blocked by" relations (`GitHubItemSource.writeBlockedBy`):
	 * the changes GitHub refused, by index; throws when none could be sent.
	 */
	readonly writeBlockedBy: (
		changes: readonly BlockedByWrite[],
	) => Promise<readonly { readonly at: number; readonly reason: Reason }[]>;
	/** Why Issues are read without their blockers (`GitHubItemSource.blockedByProblem`). */
	readonly blockedByProblem: () => string | undefined;
	/**
	 * Words into an agent's conversation (held there until its next input
	 * point). A promise says what came of them (`RouterSend`): taken (`Taken`:
	 * written at the receipt its facts reach, `AgentInjection.written`),
	 * `withdrawn`, or `false` — the agent ended first; nothing returned: taken
	 * at once. `pictures`: the person's (`personPictures.ts`), the message's
	 * image blocks.
	 */
	readonly deliver: (
		agentId: AgentId,
		text: string,
		pictures?: readonly string[],
		/** Absent: `event` (`RouterOrigin`). */
		origin?: RouterOrigin,
		/** Aborted: the words are not to be said any more; those not written yet are taken back. */
		noLonger?: AbortSignal,
	) => RouterSend;
	/**
	 * Keep the person's pictures in the folder of what they are about
	 * (`personPictures.ts`): their copies' paths.
	 */
	readonly keepPictures: (
		subject: PictureSubject,
		prefix: string,
		pictures: readonly PictureUpload[],
	) => readonly string[];
	/**
	 * Let go of the subjects' folders that hold nothing any more
	 * (`personPictures.releaseFolders`): `held` says which are not known
	 * to be over.
	 */
	readonly releaseFolders: (held: (subject: PictureSubject) => boolean) => void;
	/** The board moved: push it. */
	readonly publish: (board: OrchestratorBoardWire) => void;
	/**
	 * What the invariant is read off (`invariant.ts`): the registered
	 * Projects' items and the ones tasks link (undefined while not known in
	 * full), and every agent.
	 */
	readonly invariant: () => {
		readonly items: readonly KnownItem[] | undefined;
		/**
		 * Linked items the passes have not read, and the ones due a read on
		 * demand now (`GitHubItemSource.due`): the loop reads them (`readCards`).
		 */
		readonly due?: LinkedDue;
		/** The cards read on demand (`GitHubItemSource.onDemandItems`), before the first pass too. */
		readonly cards?: readonly KnownItem[];
	};
	/**
	 * When GitHub last gave a card (`gitHubItemKey`), by whatever read;
	 * undefined: not since DevHub started.
	 */
	readonly cardReadAt: (key: string) => number | undefined;
	/** The person's last message to `agentId`, read off its conversation; undefined: none. */
	readonly personMessage: (agentId: AgentId) => Promise<string | undefined>;
	/** DevHub's version now (`product.json`); undefined: not known (a dev build). */
	readonly devhubVersion: () => string | undefined;
	/** What a member is doing now (`activityExcerpt`), for `WaitChecks.watchWaiting`. */
	readonly activity: (
		agentId: AgentId,
	) => Promise<string | undefined> | string | undefined;
	readonly transcript: (
		agentId: AgentId,
	) => Promise<string | undefined> | string | undefined;
	/**
	 * What agent `agentId` said back to words `told` it was written: the
	 * turn that took them (`wordsAfterTold`); "not_found": no message of its
	 * conversation carries them; "gone": it has no conversation to read
	 * (closed).
	 */
	readonly lastWords: (
		agentId: AgentId,
		told: string,
	) =>
		| Promise<TurnWords | "not_found" | "gone">
		| TurnWords
		| "not_found"
		| "gone";
	/**
	 * The orchestrator `agentId` has been delivered escalation `id`'s answer
	 * in its event, whole: as read as if it had run `escalation show`
	 * (`agent wait --any` stops reporting it).
	 */
	readonly acknowledged: (agentId: AgentId, id: EscalationId) => void;
	/** The mode it starts in (`mode.ts`): at a launch, `LAUNCH_MODE`. */
	readonly mode: OrchestratorMode;
	/** The mode moved: by the person, or by the usage readout. */
	readonly modeChanged: (
		change: ModeChange,
		auto: UsageOver | undefined,
	) => void;
	/** The open Workspace at `folder` on `machine`, for a stopped agent's chip. */
	readonly workspaceAt: (
		machine: MachineId,
		folder: string,
	) => WorkspaceId | undefined;
	/**
	 * How DevHub forks the orchestrator's session for each delivery
	 * (`forks.ts`, `[orchestrator] fork_deliveries`): start, read and close
	 * a fork's agent.
	 */
	readonly forks: Pick<
		ForkPorts,
		"problem" | "start" | "finished" | "close" | "activity"
	>;
	/**
	 * The heads of `branches` (`HEAD`: `CardHeads.readHead`), by name, read by git in
	 * the folder of task `taskId`'s agent; one that cannot be read is left
	 * out.
	 */
	readonly branchHeads: (
		taskId: TaskId,
		branches: readonly string[],
	) => Promise<Readonly<Record<string, string>>>;
	readonly now: () => number;
	readonly setTimer: SetTimer;
	readonly log: (line: string) => void;
	/**
	 * DevHub's own failure on the アプリ内通知 (docs/orchestrator.md,
	 * "DevHub's own failures"), level-triggered: reported under its key
	 * (`orchestrator:<what>:<subject>`) with its words and, when it can be
	 * tried again, 「再試行」 (`OwnFailure.retry`), on every change;
	 * resolved once the operation succeeded or its subject is gone. The
	 * app's notice board (`report` / `resolve`).
	 */
	readonly report: (key: string, failure: OwnFailure) => void;
	readonly resolve: (key: string) => void;
	/** A trouble raised: on the desktop, as an escalation shown is. */
	readonly troubleRaised: (report: Trouble) => void;
	/**
	 * Carry out a start `run_background` accepted for task `task`
	 * (`runBackground`) through its command's own path (`TellService.runStart`):
	 * the reply's words, or a rejection with why.
	 */
	readonly runStart: (task: TaskId, start: StartCommand) => Promise<string>;
	/**
	 * Go on with a member that stopped, to tell it something
	 * (`TellService.resumeMember`): the Agent it is now, or a rejection with why.
	 */
	readonly resumeMember: (resume: MemberResume) => Promise<AgentId>;
	/**
	 * The `quick_text` step after a worded answer has gone, when many
	 * escalations are open: which of `candidates` the person's words touch,
	 * by id; undefined when it could not tell (then every one goes).
	 */
	readonly relatedEscalations: (
		answer: {
			readonly id: EscalationId;
			readonly title: string;
			readonly text: string;
		},
		candidates: readonly OtherEscalation[],
	) => Promise<readonly EscalationId[] | undefined>;
	/** Each purpose's profile as last picked (`[orchestrator.purposes]`): for the board. */
	readonly purposesActive: () => readonly {
		readonly purpose: string;
		readonly profile: string;
	}[];
	/**
	 * The person's instruction for a member at work (`MemberWords.interruptFor`):
	 * interrupt `agentId`'s running turn through its CLI's own interrupt
	 * (Claude: the Agent SDK's `interrupt()`; Codex: app-server's
	 * `turn/interrupt`). Settles once the interrupt is written; the turn
	 * ends at the CLI's next checkpoint.
	 */
	readonly interruptTurn: (agentId: AgentId) => Promise<void>;
	/** What `agentId`'s own session runs now, for `LeaderWaits`. */
	readonly runningWork: (agentId: AgentId) => Promise<readonly RunningWork[]>;
	/**
	 * One of those stopped through its CLI: the turn interrupted, or the
	 * background task stopped. Rejects when the CLI has no way to stop it.
	 */
	readonly stopWork: (agentId: AgentId, work: RunningWork) => Promise<void>;
	/** How many files escalation `id`'s folder holds (`--attach`): evidence too. */
	readonly attachmentCount: (id: EscalationId) => number;
	/**
	 * The screener (`model/screener.ts`): `prompt` asked in a fresh
	 * session on `[orchestrator.purposes] screener`'s profile (unset:
	 * `quick_text`'s), as that profile is, its reply;
	 * undefined when no profile is usable; a rejection says why.
	 */
	readonly screener: (prompt: string) => Promise<string | undefined>;
	/**
	 * A close or a drop's cleanup (`TaskEndings.#cleanup`): the task's work put away —
	 * refused, before anything is stopped, while one of its worktrees holds
	 * uncommitted or untracked files or commits not pushed, by throwing
	 * `LeftoverWork` with what is left; with `discard`, what is left is
	 * discarded (said in the steps; the branches and their commits stay),
	 * and only commits no branch has refuse it, but for those the person was
	 * told of (`TaskWorktree.looseTold`).
	 * Then its agents stopped and its worktrees removed: `worktrees`, as
	 * the decision holds them (`taskWorktrees`). Settles with the steps
	 * done, in words; throws the step that failed. Safe to run again after
	 * one that failed half way: what is gone already is done.
	 */
	readonly finishTaskWork: (task: {
		readonly id: TaskId;
		readonly agentIds: readonly AgentId[];
		readonly worktrees: readonly TaskWorktree[];
		readonly discard?: true;
		/**
		 * The person's 「タスクを削除」 (`CleanupHold.keepWorktrees`): its
		 * agents stopped, its worktrees neither read nor removed.
		 */
		readonly keepWorktrees?: true;
	}) => Promise<readonly string[]>;
	/**
	 * The worktrees task `id`'s cleanup removes, as its agents and their
	 * Workspaces show them now: read before the cleanup stops any of them,
	 * and kept on the decision (`CleanupHold.worktrees`).
	 */
	readonly taskWorktrees: (id: TaskId) => Promise<readonly TaskWorktree[]>;
	/**
	 * What is left in the task's worktrees now, read from git and nothing
	 * done (what `finishTaskWork`'s `LeftoverWork` would carry): how a
	 * cleanup held at leftovers is read again (`TaskEndings.#readHeld`), so the hold
	 * stands while they are there and goes once they are not.
	 */
	readonly readLeftovers: (task: {
		readonly id: TaskId;
		readonly agentIds: readonly AgentId[];
		readonly worktrees: readonly TaskWorktree[];
	}) => Promise<readonly Leftover[]>;
	/**
	 * The open tasks' members, each pass: one stopped at a usage limit is the
	 * orchestrator's to resume (docs/orchestrator.md, "Usage limits"), through
	 * `max_running`, and its conversation leaves it to it for as long as it is
	 * among them (in place of the clock, `[agents] resume_after_limit`).
	 */
	readonly membersAre: (ids: ReadonlySet<AgentId>) => void;
	/** What an Agent is gone on with by once its usage limit is over (`[agents] resume_after_limit_message`). */
	readonly limitResumeWords: () => string;
	/** 「閉じて開き直す」: the agent stopped as its row's Stop does. */
	readonly closeAgent: (agentId: AgentId) => Promise<void>;
	/**
	 * A stopped member's 「再試行」: what the agent's own failure notice's
	 * does (`agentRetry`). Rejects with why it could not.
	 */
	readonly retryAgent: (agentId: AgentId) => Promise<void>;
	/**
	 * The person's 「断る」 on a `credential_question`: that question of
	 * DevHub's about a secret answered with their no, and only that one.
	 * Answers whether it still stood.
	 */
	readonly declineCredentialQuestion: (ref: CredentialQuestionRef) => boolean;
	/**
	 * The person's answer to a `browser_handover`: agent `agentId`'s
	 * `browser ask` made at `since` declined with their words, so the agent
	 * goes on at once. Answers whether that ask was still waiting.
	 */
	readonly declineBrowserAsk: (
		agentId: AgentId,
		since: number,
		words: string,
	) => boolean;
	/**
	 * Agent `agentId`'s question `request` (its CLI's question tool)
	 * declined with `words` (`declineQuestions`, `model/conversationReadings.ts`).
	 * Resolves whether that question was still open; rejects with why it
	 * could not be declined.
	 */
	readonly declineQuestion: (
		agentId: AgentId,
		request: string,
		words: string,
	) => Promise<boolean>;
	/** Agent `agentId`'s question `request` is being declined; undefined: no longer (`Agent.declining`). */
	readonly declining: (agentId: AgentId, request: string | undefined) => void;
	/**
	 * Agent `agentId`'s permission prompt `request` answered with the
	 * person's choice, as the card in its conversation answers it.
	 * Resolves whether that prompt was still open; rejects with why it
	 * could not be answered.
	 */
	readonly answerPermission: (
		agentId: AgentId,
		request: string,
		answer: Extract<RequestAnswer, { kind: "choice" }>,
	) => Promise<boolean>;
}

export class OrchestratorService {
	readonly events: EventDispatcher;
	/** `[[orchestrator.timers]]`, and `orchestrator timer` for this session. */
	readonly timers: OrchestratorTimers;
	#timer: { cancel(): void } | undefined;
	/** The invariant's subjects and their time. */
	readonly #invariant: InvariantWatch;
	/** The agents the invariant was last read with. */
	#invariantAgents: readonly Agent[] = [];
	/** Full, saving or off, and why saving when it was automatic. */
	readonly #mode: OrchestratorModeControl;
	/** Which agent is a task's, and what it does now (`members.ts`). */
	readonly members: Members;

	/** A member stopped, and when it goes on (`memberStops.ts`). */
	readonly stops: MemberStops;

	/** Words for a task's member (`memberWords.ts`). */
	readonly memberWords: MemberWords;

	/** A working member that waits where it should not (`waitChecks.ts`). */
	readonly waitChecks: WaitChecks;

	/** The leader's own sessions running something long (`leaderWaits.ts`). */
	readonly leaderWaits: LeaderWaits;
	/** The person's worded answers, judged for who reads them (`answerSifting.ts`). */
	readonly sifting: AnswerSifting;

	/** The leader's turns (`leaderTurns.ts`). */
	readonly leaderTurns: LeaderTurns;

	/** What is said about a task, and on which rung (`taskTelling.ts`). */
	readonly telling: TaskTelling;

	/** What is said to the leader about no task (`leaderLines.ts`). */
	readonly lines: LeaderLines;

	/** What a task's cards say, off the last reading of GitHub. */
	readonly cards: TaskCards;

	/** The members' own heads, read by git. */
	readonly heads: CardHeads;

	/** DevHub's own failures that stand now, on the アプリ内通知. */
	readonly ownFailures: OwnFailures;

	/** The rows of what was noticed, told, and is due. */
	readonly ledger: Ledger;

	/** Whether an act for a task may be tried now, and what a failed one leaves. */
	readonly acts: TaskActs;

	/** The cards read on demand, and those that cannot be read. */
	readonly cardReads: CardReads;

	/** The cards read again before a line that rests on them goes. */
	readonly rereads: CardRereads;

	/** A task's Issue entered into a workflow state, and its moves judged. */
	readonly moves: WorkflowMoves;

	/** The mode: full, saving or off, and what switches it. */
	readonly modes: ModeSwitch;

	/** The plan's dependencies and GitHub's "blocked by", one graph. */
	readonly dependencies: DependencySync;

	/** The state each task is in, and what holds it. */
	readonly states: TaskStates;

	/** The tasks nothing moves, since when, and for which cause. */
	readonly stalls: StalledTasks;

	/** The notices to the leader that hold for a task now. */
	readonly notices: LeaderNotices;

	/** What the leader remembers, and what is delivered to an agent with it (`leaderMemoryKeeper.ts`). */
	readonly memory: LeaderMemory;
	readonly #leaderRoom: LeaderRoom;

	/** Whether the person talks to an agent themself (`directTalk.ts`). */
	readonly directTalk: DirectTalk;

	/** What the agents' CLIs wait on (`cliAsks.ts`). */
	readonly cliAsks: CliAsks;

	/** The named wrong turns chosen (`decoys.ts`). */
	readonly decoys: Decoys;

	/** The main leader's copy of the person's answers (`answerCopies.ts`). */
	readonly answerCopies: AnswerCopies;

	/** What is done to an escalation until it is answered (`escalations.ts`). */
	readonly escalations: Escalations;

	/** What is true now of what stands for it, and what of it is raised (`conditions.ts`). */
	readonly conditions: Conditions;

	/** Which escalation stands before the person now (`shownEscalations.ts`). */
	readonly shownEscalations: ShownEscalations;

	/** What reads an escalation before the leader or the person does (`screening.ts`). */
	readonly screening: ScreeningRounds;

	/** The answers to escalations (`answers.ts`). */
	readonly answers: Answers;

	/** The tasks as the plan has them. */
	readonly tasks: TaskPlan;

	/** The plan's review, and what stands late in the plan. */
	readonly reviews: PlanReview;

	/** The plan's gates: what each waits on, read and run. */
	readonly gates: Gates;

	/** The end of a task: its close or drop, and the cleanup that follows. */
	readonly endings: TaskEndings;

	/** The reports that something is wrong (困りごと). */
	readonly troubles: Troubles;

	/** The board as the pages get it. */
	readonly board: BoardWire;

	/** In which of its Workspaces the work is over. */
	readonly doneWork: DoneWork;

	/** What the service was handed, its timers held (`#held`). */
	private readonly ports: OrchestratorServicePorts;
	/** Every timer of the service's and its parts', for `dispose`. */
	readonly #held: HeldTimers;

	constructor(handed: OrchestratorServicePorts) {
		this.#held = new HeldTimers(handed.setTimer);
		const ports: OrchestratorServicePorts = {
			...handed,
			setTimer: this.#held.set,
		};
		this.ports = ports;
		// Each part is made after those it is handed. `() => this.x` stands only
		// where two parts call each other, whichever is made first (a stop
		// raises a trouble, and what the person answers of it retries the stop).
		this.decoys = new Decoys({
			host: ports,
			publish: () => {
				this.board.publish();
			},
		});
		this.network = new NetworkWatch({
			online: ports.online,
			now: () => this.#now(),
			setTimer: ports.setTimer,
			changed: () => {
				queueMicrotask(() => {
					this.observe();
				});
			},
			log: ports.log,
		});
		this.#mode = new OrchestratorModeControl(ports.mode);
		this.#memberRuns = new MemberRuns({
			limit: () => this.leaderTurns.slotLimit(),
			// A task ended — its close or drop decided (`TaskEndings.ending`) — is not: a
			// run of it queued before is dropped, nothing goes to its member.
			open: (id) => {
				const task = this.#store().task(id);
				return (
					task !== undefined &&
					task.done === undefined &&
					!this.endings.ending(task)
				);
			},
			busy: () => this.members.busyTasks(),
			waits: () => {
				const agents = this.ports.agents();
				return (id) => this.members.waitsOnPerson(id, agents);
			},
			pinned: (id) => this.tasks.pinned(id),
			order: (id) => {
				const at = this.#store().planOrder.indexOf(id);
				return at < 0 ? Number.MAX_SAFE_INTEGER : at;
			},
			log: ports.log,
			now: () => this.#now(),
			// A send's words are read back once the agent's facts reach where
			// they were written: its status says the rest.
			written: (agent) => {
				const one = this.ports.agent(agent);
				return one === undefined
					? undefined
					: (one.reading.injection.written ?? 0);
			},
			started: (id) => this.members.startedTurn(id),
			lapsed: (id, label, waited) => {
				this.memberWords.startLapsed(id, label, waited);
			},
			// A run started or ended: the board says it. The loop looks again
			// on the change it made (an agent at work, a field cleared) — never
			// at once on a run that failed, which would only fail again.
			changed: () => {
				this.board.publish();
			},
		});
		this.members = new Members({
			ledger: () => this.ledger,
			host: ports,
			store: ports.store,
			now: () => this.#now(),
			observe: () => {
				this.observe();
			},
			leader: () => this.orchestratorAgentId,
			runs: this.#memberRuns,
			stops: () => this.stops,
		});
		this.modes = new ModeSwitch({
			host: ports,
			mode: this.#mode,
			network: this.network,
			apply: (changes) => {
				this.#apply(changes);
			},
			now: () => this.#now(),
			publish: () => {
				this.board.publish();
			},
			observe: () => {
				this.observe();
			},
		});
		this.stops = new MemberStops({
			ledger: () => this.ledger,
			host: ports,
			store: ports.store,
			now: () => this.#now(),
			observe: () => {
				this.observe();
			},
			network: this.network,
			members: this.members,
			runs: this.#memberRuns,
			troubles: () => this.troubles,
			telling: () => this.telling,
			memberWords: () => this.memberWords,
		});
		this.events = new EventDispatcher({
			mode: () => this.#mode.mode,
			orchestrator: () => this.orchestratorAgentId,
			settings: () => this.ports.settings(),
			forward: (agentId, texts, events) => {
				this.leaderTurns.forward(agentId, texts, events);
			},
			pinned: (event) => this.leaderTurns.pinnedEvents([event]),
			changed: () => {
				this.board.publish();
			},
			now: () => this.#now(),
			log: ports.log,
		});
		this.memory = new LeaderMemory({
			host: ports,
			store: ports.store,
			network: this.network,
			mode: this.#mode,
			now: () => this.#now(),
			leader: () => this.orchestratorAgentId,
			directTalk: () => this.directTalk,
			observe: () => {
				this.observe();
			},
		});
		this.#leaderRoom = new LeaderRoom({
			host: ports,
			network: this.network,
			mode: this.#mode,
			directTalk: () => this.directTalk,
			leader: () => this.orchestratorAgentId,
		});
		this.answerCopies = new AnswerCopies({
			host: ports,
			store: ports.store,
			network: this.network,
			memory: this.memory,
			now: () => this.#now(),
			leader: () => this.orchestratorAgentId,
		});
		this.acts = new TaskActs({
			host: ports,
			store: ports.store,
			network: this.network,
			now: () => this.#now(),
			orchestratorAgentId: () => this.orchestratorAgentId,
			states: () => this.states,
			schedule: (now) => {
				this.#schedule(now);
			},
			observe: () => {
				this.observe();
			},
		});
		this.leaderTurns = new LeaderTurns({
			host: ports,
			store: ports.store,
			ledger: () => this.ledger,
			now: () => this.#now(),
			observe: () => {
				this.observe();
			},
			publish: () => {
				this.board.publish();
			},
			schedule: () => {
				this.#schedule(this.#now());
			},
			network: this.network,
			acts: this.acts,
			mode: this.#mode,
			members: this.members,
			leader: () => this.orchestratorAgentId,
			events: this.events,
			memory: this.memory,
			modes: this.modes,
			troubles: () => this.troubles,
			answerCopies: this.answerCopies,
			states: () => this.states,
			directTalk: () => this.directTalk,
			upgraded: (...args) => this.#upgraded(...args),
			tasks: () => this.tasks,
			reviews: () => this.reviews,
			ownFailures: () => this.ownFailures,
		});
		this.leaderWaits = new LeaderWaits({
			host: ports,
			network: this.network,
			leader: () => this.orchestratorAgentId,
			forks: this.leaderTurns.forks,
			now: () => this.#now(),
			directTalk: () => this.directTalk,
			memory: this.memory,
			troubles: () => this.troubles,
		});
		this.memberWords = new MemberWords({
			ledger: () => this.ledger,
			host: ports,
			store: ports.store,
			now: () => this.#now(),
			observe: () => {
				this.observe();
			},
			publish: () => {
				this.board.publish();
			},
			members: this.members,
			stops: this.stops,
			runs: this.#memberRuns,
			events: this.events,
			forks: this.leaderTurns.forks,
			states: () => this.states,
			directTalk: () => this.directTalk,
			endings: () => this.endings,
			troubles: () => this.troubles,
			acts: this.acts,
		});
		this.ownFailures = new OwnFailures({
			host: ports,
			leaderTurns: this.leaderTurns,
			reviews: () => this.reviews,
			observe: () => {
				this.observe();
			},
		});
		this.cards = new TaskCards({
			host: ports,
			store: ports.store,
			mode: this.#mode,
			moves: () => this.moves,
			observe: () => {
				this.observe();
			},
		});
		this.telling = new TaskTelling({
			host: ports,
			store: ports.store,
			now: () => this.#now(),
			observe: () => {
				this.observe();
			},
			publish: () => {
				this.board.publish();
			},
			members: this.members,
			memberWords: this.memberWords,
			events: this.events,
			forks: this.leaderTurns.forks,
			states: () => this.states,
			ledger: () => this.ledger,
			cards: this.cards,
			cardReads: () => this.cardReads,
			rereads: () => this.rereads,
			cliAsks: () => this.cliAsks,
			troubles: () => this.troubles,
			acts: this.acts,
		});
		this.heads = new CardHeads({
			host: ports,
			store: ports.store,
			cards: this.cards,
			observe: () => {
				this.observe();
			},
		});
		this.#invariant = new InvariantWatch({
			now: () => this.#now(),
			since: (subject) =>
				this.#store()
					.rows()
					.find((one) =>
						subject.conditions.some((each) => sameCondition(each, one)),
					)?.at,
		});
		this.ledger = new Ledger({
			host: ports,
			store: ports.store,
			invariant: this.#invariant,
			telling: this.telling,
			held: (id) => {
				const task = this.#store().task(id);
				return (
					task !== undefined &&
					holderOpen(this.members.holderOf(task, ports.agents()))
				);
			},
			now: () => this.#now(),
			observe: () => {
				this.observe();
			},
		});
		this.cardReads = new CardReads({
			host: ports,
			store: ports.store,
			ledger: this.ledger,
			network: this.network,
			cards: this.cards,
			acts: this.acts,
			ownFailures: this.ownFailures,
			rereads: () => this.rereads,
			now: () => this.#now(),
			observe: () => {
				this.observe();
			},
		});
		this.moves = new WorkflowMoves({
			host: ports,
			store: ports.store,
			cards: this.cards,
			cardReads: this.cardReads,
			ledger: this.ledger,
			now: () => this.#now(),
			observe: () => {
				this.observe();
			},
		});
		this.rereads = new CardRereads({
			host: ports,
			store: ports.store,
			network: this.network,
			cards: this.cards,
			acts: this.acts,
			cardReads: this.cardReads,
			overdueBlocks: (gate) =>
				this.reviews.overdue.find((one) => one.id === gate)?.blocks,
			now: () => this.#now(),
			githubPolled: () => {
				this.githubPolled();
			},
			observe: () => {
				this.observe();
			},
		});
		this.stalls = new StalledTasks({
			host: ports,
			store: ports.store,
			network: this.network,
			leaderTurns: this.leaderTurns,
			telling: this.telling,
			cards: this.cards,
			cardReads: this.cardReads,
			rereads: this.rereads,
			heads: this.heads,
			acts: this.acts,
			ownFailures: this.ownFailures,
			orchestratorAgentId: () => this.orchestratorAgentId,
			troubles: () => this.troubles,
			now: () => this.#now(),
			publish: () => {
				this.board.publish();
			},
			observe: () => {
				this.observe();
			},
		});
		this.tasks = new TaskPlan({
			host: ports,
			store: ports.store,
			now: () => this.#now(),
			cards: this.cards,
			leaderTurns: this.leaderTurns,
			observe: () => {
				this.observe();
			},
			leader: () => this.orchestratorAgentId,
			events: this.events,
			reviews: () => this.reviews,
		});
		this.waitChecks = new WaitChecks({
			host: ports,
			store: ports.store,
			now: () => this.#now(),
			observe: () => {
				this.observe();
			},
			publish: () => {
				this.board.publish();
			},
			network: this.network,
			members: this.members,
			memberWords: this.memberWords,
			events: this.events,
			directTalk: () => this.directTalk,
			states: () => this.states,
			stalls: this.stalls,
			ledger: this.ledger,
			troubles: () => this.troubles,
			acts: this.acts,
		});
		this.states = new TaskStates({
			heads: this.heads,
			host: ports,
			store: ports.store,
			network: this.network,
			leaderTurns: this.leaderTurns,
			members: this.members,
			stops: this.stops,
			memberWords: this.memberWords,
			waitChecks: this.waitChecks,
			telling: this.telling,
			mode: this.#mode,
			runs: this.#memberRuns,
			cards: this.cards,
			cardReads: this.cardReads,
			rereads: this.rereads,
			tasks: this.tasks,
			orchestratorAgentId: () => this.orchestratorAgentId,
			endings: () => this.endings,
			answers: () => this.answers,
			screening: () => this.screening,
			stalls: this.stalls,
			now: () => this.#now(),
		});
		this.reviews = new PlanReview({
			host: ports,
			store: ports.store,
			now: () => this.#now(),
			mode: this.#mode,
			tasks: this.tasks,
			cards: this.cards,
			states: this.states,
			leader: () => this.orchestratorAgentId,
			agents: () => this.#invariantAgents,
			events: this.events,
			reading: () => this.#invariant.reading,
		});
		this.lines = new LeaderLines({
			host: ports,
			store: ports.store,
			now: () => this.#now(),
			observe: () => {
				this.observe();
			},
			leader: () => this.orchestratorAgentId,
			events: this.events,
			forks: this.leaderTurns.forks,
			mode: this.#mode,
			modes: this.modes,
			ledger: this.ledger,
			rereads: this.rereads,
			tasks: this.tasks,
			reviews: this.reviews,
			cards: this.cards,
		});
		this.gates = new Gates({
			host: ports,
			store: ports.store,
			ledger: this.ledger,
			now: () => this.#now(),
			tasks: this.tasks,
			cards: this.cards,
			observe: () => {
				this.observe();
			},
		});
		this.timers = new OrchestratorTimers({
			defaults: () => this.ports.settings().timers,
			dispatch: (event) => {
				if (!this.directTalk.heldByDirectTalk(event))
					this.events.dispatch(event);
			},
			now: () => this.#now(),
			setTimer: ports.setTimer,
		});
		this.timers.sync();
		this.modes.start();
		this.notices = new LeaderNotices({
			store: ports.store,
			cards: this.cards,
			heads: this.heads,
			moves: this.moves,
			ledger: this.ledger,
			invariant: this.#invariant,
			orchestratorAgentId: () => this.orchestratorAgentId,
			members: this.members,
			memberWords: this.memberWords,
			now: () => this.#now(),
		});
		this.dependencies = new DependencySync({
			host: ports,
			store: ports.store,
			network: this.network,
			mode: this.#mode,
			modes: this.modes,
			cards: this.cards,
			ownFailures: this.ownFailures,
			ledger: this.ledger,
			lines: this.lines,
			now: () => this.#now(),
		});
		this.directTalk = new DirectTalk({
			host: ports,
			store: ports.store,
			memory: this.memory,
			now: () => this.#now(),
			members: this.members,
			memberWords: this.memberWords,
			ledger: this.ledger,
			leaderTurns: this.leaderTurns,
			heads: this.heads,
			reviews: this.reviews,
			publish: () => {
				this.board.publish();
			},
			observe: () => {
				this.observe();
			},
		});
		this.cliAsks = new CliAsks({
			states: this.states,
			host: ports,
			store: ports.store,
			directTalk: this.directTalk,
			members: this.members,
			acts: this.acts,
			ledger: this.ledger,
			telling: this.telling,
			events: this.events,
			observe: () => {
				this.observe();
			},
		});
		this.escalations = new Escalations({
			host: ports,
			store: ports.store,
			now: () => this.#now(),
			cards: this.cards,
			leaderTurns: this.leaderTurns,
			reviews: this.reviews,
			ledger: this.ledger,
			lines: this.lines,
			memberWords: this.memberWords,
			publish: () => {
				this.board.publish();
			},
			observe: () => {
				this.observe();
			},
		});
		this.endings = new TaskEndings({
			host: ports,
			store: ports.store,
			now: () => this.#now(),
			cards: this.cards,
			cardReads: this.cardReads,
			acts: this.acts,
			moves: this.moves,
			modes: this.modes,
			members: this.members,
			stops: this.stops,
			escalations: this.escalations,
			observe: () => {
				this.observe();
			},
			events: this.events,
			runs: this.#memberRuns,
			taskLeft: (id) => {
				this.leaderTurns.forks.taskLeft(id);
			},
		});
		this.answers = new Answers({
			ledger: this.ledger,
			host: ports,
			store: ports.store,
			now: () => this.#now(),
			cards: this.cards,
			memory: this.memory,
			cliAsks: this.cliAsks,
			escalations: this.escalations,
			copies: this.answerCopies,
			leaderTurns: this.leaderTurns,
			leader: () => this.orchestratorAgentId,
			reviews: this.reviews,
			stops: this.stops,
			memberWords: this.memberWords,
			endings: this.endings,
			observe: () => {
				this.observe();
			},
		});
		this.sifting = new AnswerSifting({
			host: ports,
			store: ports.store,
			memberWords: this.memberWords,
			observe: () => {
				this.observe();
			},
		});
		this.screening = new ScreeningRounds({
			host: ports,
			store: ports.store,
			network: this.network,
			now: () => this.#now(),
			cards: this.cards,
			escalations: this.escalations,
			modes: this.modes,
			acts: this.acts,
			ledger: this.ledger,
			telling: this.telling,
			events: this.events,
			observe: () => {
				this.observe();
			},
		});
		this.conditions = new Conditions({
			host: ports,
			store: ports.store,
			members: this.members,
			kinds: {
				...this.cliAsks.kinds,
				...this.stops.kinds,
				...this.memberWords.kinds,
				...this.waitChecks.kinds,
				...this.leaderWaits.kinds,
				...this.stalls.kinds,
				...this.endings.kinds,
				unseen_words: { reads: "once" },
				trouble_same: { reads: "once" },
			},
		});
		this.shownEscalations = new ShownEscalations({
			host: ports,
			store: ports.store,
			now: () => this.#now(),
			escalations: this.escalations,
			conditions: this.conditions,
			asks: this.cliAsks,
			members: this.members,
			memberWords: this.memberWords,
			states: this.states,
			heads: this.heads,
			troubleOver: (id) => {
				this.troubles.troubleHandled(id, "over");
			},
		});
		this.troubles = new Troubles({
			host: ports,
			store: ports.store,
			ledger: this.ledger,
			now: () => this.#now(),
			network: this.network,
			reviews: this.reviews,
			endings: this.endings,
			acts: this.acts,
			stops: this.stops,
			stalls: this.stalls,
			memberWords: this.memberWords,
			shownEscalations: this.shownEscalations,
			conditions: this.conditions,
			observe: () => {
				this.observe();
			},
			inPass: (act) => this.#inPass(act),
			publish: () => {
				this.board.publish();
			},
			events: this.events,
			schedule: (now) => {
				this.#schedule(now);
			},
		});
		this.board = new BoardWire({
			waitChecks: this.waitChecks,
			host: ports,
			store: ports.store,
			now: () => this.#now(),
			mode: this.#mode,
			network: this.network,
			invariant: this.#invariant,
			memberRuns: this.#memberRuns,
			tasks: this.tasks,
			reviews: this.reviews,
			gates: this.gates,
			cards: this.cards,
			cardReads: this.cardReads,
			states: this.states,
			ledger: this.ledger,
			members: this.members,
			memberWords: this.memberWords,
			leaderTurns: this.leaderTurns,
			modes: this.modes,
			directTalk: this.directTalk,
			observe: () => {
				this.observe();
			},
			leader: () => this.orchestratorAgentId,
			agents: () => this.#invariantAgents,
			observing: () => this.#observing,
		});
		this.doneWork = new DoneWork({
			store: ports.store,
			members: this.members,
			runs: this.#memberRuns,
			invariant: this.#invariant,
			directTalk: this.directTalk,
			board: this.board,
			leader: () => this.orchestratorAgentId,
		});
		// A task linked, bound, parked or done changes what the invariant
		// reads: read it again, not on the next tick — unless a pass is
		// running: it read the invariant at its start, and what its own
		// writes change is read by the next observe (`#schedule` arms it at
		// the pass's end) or the sweep. No reading runs inside a pass's own
		// writes.
		ports.store.onChange(() => {
			if (!this.#observing) this.#watchInvariant();
			// The graph moved: the plan's next moment is armed again.
			this.#schedule(this.#now());
			this.board.publish();
		});
	}

	#store(): TaskStore {
		return this.ports.store;
	}

	#now(): number {
		return this.ports.now();
	}

	/** Whether this computer's network is there: what fails without it is not counted, nor tried. */
	readonly network: NetworkWatch;

	/**
	 * DevHub's version against the one the leader last started on. Init
	 * asks for a review if that record is missing or the version changed.
	 */
	#upgraded(): DevHubVersionChange | undefined {
		const to = this.ports.devhubVersion();
		const from = this.#store().devhubVersion;
		if (to === undefined || from === to) return undefined;
		this.#store().setDevhubVersion(to);
		return from === undefined ? { to } : { from, to };
	}

	get orchestratorAgentId(): AgentId | undefined {
		const id = this.#store().orchestratorAgentId;
		return id === undefined ? undefined : this.ports.agent(id)?.id;
	}

	/**
	 * The network is back, or the machine woke with one (docs/orchestrator.md,
	 * "The network away"): the time it was gone counts for nothing, and what
	 * waited for it is tried now — every act of a task's that failed
	 * (`TaskActs.#ableSince`), a leader turn that broke off, a member it stopped
	 * (`MemberStops.kinds`), a card not read — by the observation that finds it back.
	 */
	#networkBack(now: number): void {
		this.acts.networkBack(now);
		this.cardReads.networkBack(now);
		this.leaderTurns.forks.routeHeld();
		this.cardReads.readAllUnreadable();
		this.acts.runWaiting();
	}

	#apply(changes: readonly ModeChange[]): void {
		for (const change of changes) {
			// The slots follow the mode: the states read again before they go.
			this.#watchInvariant();
			this.events.modeChanged(change.from);
			// The start's init, owed while off, goes first on the turn-on;
			// a review that came due while off goes after it.
			this.leaderTurns.sayInit();
			if (change.from === "off") this.reviews.announceReview(this.#now());
			// The leader turns' cap follows the mode: more may start in full.
			this.leaderTurns.forks.pump();
			this.ports.log(
				`[devhub] orchestrator mode ${change.from} → ${change.to} (${change.by === "person" ? "chosen" : change.by === "clock" ? "auto_off: the nightly switch" : change.to === "saving" ? "usage over saving_threshold" : "usage back under"})`,
			);
		}
		// The plan's next moment, the review's among it, armed again.
		if (changes.length > 0) {
			this.#memberRuns.settle();
			this.#pass(this.ports.agents());
			this.#schedule(this.#now());
			// What was kept while off (`emit`, `gate_removed`, ...) is said on.
			this.lines.sayOneOffs();
		}
		if (changes.length > 0) {
			const last = changes.at(-1)!;
			this.ports.modeChanged(last, this.#mode.auto);
			this.board.publish();
		}
	}

	/** Whether task `id` was one, done or dropped and gone now. */
	taskFinished(id: TaskId): boolean {
		return this.#store().wasClosed({ kind: "task", id });
	}

	/** The closed one `ref` names (`TaskStore.closed`). */
	closed(ref: Numbered): Closed | undefined {
		return this.#store().closed(ref);
	}

	/**
	 * How many entries each of the service's keyed structures holds (by
	 * task, agent, escalation, card or condition): a closed task, a gone
	 * agent, an escalation the store no longer keeps hold nothing
	 * (`#release`), so these stay bounded by the open work however much is
	 * finished. Read by the growth test.
	 */
	retainedCounts(): Readonly<Record<string, number>> {
		return {
			...this.directTalk.retained(),
			...this.members.retained(),
			...this.reviews.retained(),
			...this.board.retained(),
			...this.cards.retained(),
			...this.moves.retained(),
			...this.leaderTurns.retained(),
			...this.heads.retained(),
			...this.waitChecks.retained(),
			...this.stalls.retained(),
			...this.cardReads.retained(),
			...this.dependencies.retained(),

			...this.endings.retained(),
		};
	}

	// --- live state ------------------------------------------------------------

	/** From now on it observes, and acts on what it sees: a step of the start. */
	begin(): void {
		this.#begun = true;
	}
	#begun = false;

	/**
	 * `agentId` leads from here, told it has started (`prompt` with it).
	 * Starting a leader is asking it to work: off (as at launch) turns on, as
	 * full; a mode already on is kept.
	 */
	startLeading(agentId: AgentId, prompt: string | undefined): void {
		if (this.modes.mode === "off") this.modes.setMode("full");
		this.leaderTurns.assign(agentId, prompt);
	}

	/** A new projection, once it has begun: called on every snapshot; cheap, and idempotent. */
	observe(): void {
		if (!this.#begun) return;
		// One pass at a time: none runs inside another (nothing calls it
		// from a pass; the store's listener reads only the invariant, and
		// not while one runs).
		if (this.#observing) return;
		this.#inPass(() => undefined);
	}

	/**
	 * `act`, done at the head of a projection: the board says it only with
	 * what the projection makes of it. Within one already: a part of it.
	 */
	#inPass<T>(act: () => T): T {
		if (this.#observing) return act();
		this.#observing = true;
		let done: T;
		try {
			done = timed("observe", () => {
				const result = act();
				this.#observe();
				return result;
			});
		} finally {
			this.#observing = false;
		}
		this.board.publish();
		return done;
	}

	/** A projection running (`observe`): what it publishes waits for its end. */
	#observing = false;

	#observe(): void {
		this.network.look();
		const { backAt } = this.network;
		if (backAt !== undefined && this.acts.isBack(backAt))
			this.#networkBack(backAt);
		const now = this.#now();
		this.rereads.observing(now);
		const agents = this.ports.agents();
		// A run handed over whose words the agent's facts read back is over:
		// the whole observation reads the member as it is now — a draft its
		// turn ended on is shown by this pass, not held a pass longer for a
		// run already over (`ShownEscalations.promoteDrafts`).
		this.#memberRuns.settle();
		this.directTalk.watchWorking(agents, now);
		// No escalation is shown on a task while something stronger stands
		// there (its member running, a trouble): level.
		this.shownEscalations.watchOverridden(agents, now);
		this.escalations.withdrawSettled(now);
		this.leaderWaits.watch(agents, now);
		this.memory.giveMemory(agents);
		this.#leaderRoom.look(agents);
		this.troubles.releaseOverdue(now);
		this.waitChecks.watchWaiting(agents, now);
		this.leaderTurns.observe(agents);
		// What stands for a condition read false is closed before anything
		// held is shown: never shown while false.
		this.shownEscalations.closeGone(agents, now);
		this.shownEscalations.promoteDrafts(agents, now);
		// What an agent raised is read by the screener on its way up.
		this.screening.runScreeners();
		this.sifting.run();
		// An orchestrator restored with DevHub picks up the requests kept.
		this.leaderTurns.releaseRequests();
		// And the answers' copies the main leader is still owed.
		this.answerCopies.sendOwedCopies();
		this.#watchInvariant();
		this.cards.resolveAmbiguousWorkflows();
		this.heads.readHeads();
		timed("pass", () => {
			this.#pass(agents);
		});
		// And as the pass leaves it: what the pass read false (a usage wait
		// over, a ledger row settled) is not left shown until the next — nor
		// is what it held back left waiting: shown, or told, by this one.
		if (this.shownEscalations.closeGone(agents, this.#now())) {
			const left = this.ports.agents();
			this.shownEscalations.promoteDrafts(left, this.#now());
			timed("pass", () => {
				this.#pass(left);
			});
			this.shownEscalations.closeGone(left, this.#now());
		}
		this.reviews.watchBehind(now);
		this.reviews.announceReview(now);
		this.#schedule(now);
		// The states as the pass leaves them, said just before what waits goes.
		this.lines.sayStates(this.#invariant.reading.needsAction);
		this.lines.sayGatesOverdue();
		this.lines.sayOneOffs();
	}

	// --- the loop (`docs/orchestrator.md`, "The loop") ----------------------

	/** `run_background` for members' runs (`runBackground.ts`). */
	readonly #memberRuns: MemberRuns;

	/**
	 * One pass of the loop (`docs/orchestrator.md`, "The loop"): what the
	 * members' CLIs ask and where they stopped is taken in, each task's
	 * workflow reading applied, what fell to the leader given back to it, and
	 * what holds of each task now recorded (`#record`). Then every open task, in
	 * the plan order, is decided on as it stands at the one moment read after
	 * that (`TaskStates.moment`): what is done on one is what the next pass
	 * reads of another.
	 * Idempotent: everything it starts makes the task `is_working()`, or
	 * clears the field it acted on.
	 */
	#pass(roster: readonly Agent[]): void {
		const agents = this.#observeMembers(roster);
		this.#applyReadings();
		this.#giveLeaderAgain(agents);
		this.#observeWords(agents);
		this.#record(agents);
		const now = this.states.moment(agents);
		this.stalls.passBegins();
		for (const id of this.#store().planOrder) {
			const moment = now.tasks.get(id);
			if (moment !== undefined) this.#passTask(moment, now);
		}
		this.stalls.sayCauses();
		this.#keepOpenTasks();
		this.#memberRuns.pump();
	}

	/**
	 * One task in the pass, as `now` has it: what waits too long put before the
	 * person, then what the loop decides on it (`loopStep`) carried out — what
	 * is about to be told only once GitHub was read again for it.
	 */
	#passTask(moment: TaskMoment, now: OpenTasks): void {
		const { id } = moment.task;
		const told = this.stalls.step(moment);
		// Ended — its close or drop decided and not held at leftovers: nothing
		// moves it, nothing goes to its member. A tracking task holds its
		// escalation and nothing else, and closes with it
		// (`TaskEndings.closeTracking`). Without a network nothing is told nor
		// raised: what stands is told once that is back.
		if (told || isEnding(moment) || moment.task.tracking === true || now.away)
			return;
		if (this.endings.ephemeralDone(moment, now.agents)) return;
		if (judge(moment) !== "quiescent") this.rereads.active(id);
		const actions = loopStep(moment);
		const fresh = this.rereads.freshBefore(
			id,
			this.telling.rowsTold(moment, actions),
		);
		for (const action of actions)
			if (
				(fresh || !tells(action)) &&
				actsOf(action).every((act) => this.acts.actDue(moment.task, act))
			)
				this.#act(action, moment, now.live);
	}

	/**
	 * What holds of each open task now, recorded before the pass decides on any
	 * of them: its notices, the mutes that ended with their condition, the
	 * failures of acts it needs no more.
	 */
	#record(agents: readonly Agent[]): void {
		const found = this.states.moment(agents);
		for (const moment of found.tasks.values()) {
			const { task } = moment;
			if (holderOpen(holderOf(task, moment.now)))
				this.ledger.startAnswered(task.id);
			if (!isEnding(moment) && task.tracking !== true) {
				const notRead = notReadKinds(moment);
				this.ledger.recordNotices(
					task,
					this.notices.conditions(moment),
					// Its member at work is not the task moving or not: that is read
					// when its turn ends, so `no_progress` stands meanwhile, its rungs
					// kept — a turn on it that moves nothing goes on up the ladder.
					// The same while it holds background work, which is the watch's
					// to judge (`WaitChecks.watchWaiting`).
					memberWorks(moment) || backgroundWatched(moment)
						? new Set([...notRead, "no_progress"])
						: notRead,
				);
				this.ledger.endMutes(task);
			}
			this.acts.actsOver(task.id, agents);
		}
	}

	/**
	 * What the members' CLIs ask and where they stopped, taken in: the agents
	 * as the pass reads them. What they wait on raised first, so the pass sees its task
	 * 回答待ち; a member resumed at its reset is at work for it, never nagged as
	 * nobody moving.
	 */
	#observeMembers(agents: readonly Agent[]): readonly Agent[] {
		// An orchestrated agent's question declined first: the pass tells
		// nobody of it.
		this.cliAsks.declineQuestions(agents);
		this.#release(agents);
		const leader = this.#store().orchestratorAgentId;
		if (leader !== undefined && agents.some((one) => one.id === leader))
			this.telling.sawLeader(leader);
		this.conditions.raise(agents);
		this.stops.sayMembers(agents);
		this.stops.resumeAfterReset(agents);
		return agents;
	}

	/**
	 * Each task's workflow reading applied (an approval used or consumed; no
	 * escalation is withdrawn by it) before the pass's moment is read, which
	 * shows it.
	 */
	#applyReadings(): void {
		const store = this.#store();
		for (const id of store.planOrder) {
			const task = store.task(id);
			if (task === undefined || task.done !== undefined) continue;
			// A move a guard forbids is no reading to apply: it is said.
			if (this.moves.guardWorkflow(task)) continue;
			this.moves.applyReading(task);
		}
	}

	/**
	 * What falls to the leader again: what a failed turn of it carried, due on
	 * that rung once more (the mode holding the task, on the turn-on), and the
	 * person's words nobody else takes.
	 */
	#giveLeaderAgain(agents: readonly Agent[]): void {
		for (const task of this.#store().tasks()) {
			if (task.done !== undefined) continue;
			if (!this.modes.holds(task) && this.acts.actDue(task, "leader_turn"))
				this.ledger.tellAgain(this.ledger.failedRungs(task.id));
			if (this.memberWords.wordsDueToLeader(task, agents))
				this.memberWords.giveWords(task.id);
		}
	}

	/** DevHub's observations recorded, and what became of the words on their way to members. */
	#observeWords(agents: readonly Agent[]): void {
		this.ledger.recordEvents();
		this.memberWords.interruptsOver(agents);
		this.memberWords.takeBackStale();
	}

	/** What is kept of a task from pass to pass goes with it. */
	#keepOpenTasks(): void {
		const store = this.#store();
		const open = (id: TaskId): boolean => {
			const task = store.task(id);
			return task !== undefined && task.done === undefined;
		};
		this.rereads.keepTasks(open);
		this.stalls.keep(open);
	}

	/**
	 * What finished work held, let go (docs/orchestrator.md, "Completion":
	 * a done task holds nothing): every keyed structure keeps only what is
	 * still there — a task still open, an agent still listed, an escalation
	 * the store still keeps, a card a link check still waits on, a refusal
	 * not yet over. Level: read each pass, whatever closed it (done, dropped,
	 * closed on GitHub). The structures rebuilt on every reading (`PlanReview.#stale`,
	 * `PlanReview.#behind`, the workflow choices) and those that end with their own
	 * work (a start, a run, a cleanup) need nothing here.
	 */
	#release(agents: readonly Agent[]): void {
		const store = this.#store();
		const open = (id: TaskId) => {
			const task = store.task(id);
			return task !== undefined && task.done === undefined;
		};
		const listed = new Set(agents.map((one) => one.id));
		this.heads.keep(open);
		this.stops.release(listed);
		this.leaderTurns.keep(open);
		// A pull request read on demand is remembered while an open task
		// holds it (`CardReads.#readUnreadPulls`).
		const holding = new Set(
			store
				.tasks()
				.filter((task) => task.done === undefined)
				.flatMap((task) => pullKeysOf(task)),
		);
		this.cardReads.keepPulls(holding);
		const now = this.#now();
		this.dependencies.forgetRefused(now);
		// On disk, the same: the folders of what is still there. Read again
		// only when what is there changed (a task closed, an escalation let
		// go), and once at the first pass, which lets go of what an earlier
		// run left.
		const held = store.foldersHeld();
		if (held.key === this.#foldersHeld) return;
		this.#foldersHeld = held.key;
		this.ports.releaseFolders(held.holds);
	}

	/** What the folders were last released against (`#release`). */
	#foldersHeld: string | undefined;

	/** One of the loop's actions for `moment`'s task, carried out. */
	#act(
		action: LoopAction,
		moment: TaskMoment,
		live: ReadonlyMap<AgentId, Agent>,
	): void {
		const store = this.#store();
		const task = store.task(moment.task.id);
		if (task === undefined || task.done !== undefined) return;
		switch (action.kind) {
			case "raise":
				this.telling.raiseExhausted(moment);
				return;
			case "instruct": {
				const words = this.memberWords.wordsWaiting(task);
				const member = recordOf(holderOf(moment.task, moment.now));
				if (member === undefined || words.length === 0) return;
				// The person's words first interrupt the turn at work: they
				// wait on the task until it has ended.
				if (
					action.via === "send" &&
					this.memberWords.interruptFor(task, member.agentId, words, live)
				)
					return;
				this.memberWords.toMember(
					task,
					member.agentId,
					action.via,
					"instruction",
					instructionMessage(words, {
						ephemeral: task.ephemeral === true,
						kind: live.get(member.agentId)?.profile.kind,
					}),
					() => {
						// Only what was sent is cleared: words given meanwhile stay.
						store.wordsTaken(task.id, (one) => words.includes(one));
					},
					words.flatMap((one) => one.pictures ?? []),
					words.some((one) => one.from === "person"),
				);
				return;
			}
			case "tell":
				this.telling.tell(task, action, holderOf(moment.task, moment.now));
				return;
			case "screen":
				this.screening.screenNow(task);
				return;
			case "question":
				this.cliAsks.askQuestion(task);
				return;
			case "answer": {
				// The oldest first; the next goes once the leader took it.
				// The oldest no leader turn carries: consumed when that turn
				// is over (`LeaderTurns.#turnOver`), never here.
				const answer = this.answers
					.answersDue(task)
					.find((one) => one.sifting !== true);
				if (answer === undefined) return;
				this.events.turn(
					answeredEvent(task, answer, this.members.agentNames()),
				);
				return;
			}
		}
	}

	// --- the invariant -----------------------------------------------------------

	/**
	 * Read the invariant now, and say what has come of it. One reading at a
	 * time: what it writes does not read it again inside itself (the
	 * store's listener); the next pass reads that (`#schedule`).
	 */
	#watchInvariant(): void {
		if (this.#readingInvariant) return;
		this.#readingInvariant = true;
		try {
			this.#readInvariant();
		} finally {
			this.#readingInvariant = false;
		}
	}

	/** A reading of the invariant running (`#watchInvariant`). */
	#readingInvariant = false;

	#readInvariant(): void {
		const source = this.ports.invariant();
		const orchestrator = this.#store().orchestratorAgentId;
		// An agent a start is binding is its task's already; with no task
		// yet, it is not read until the start ends.
		const agents = this.ports.agents();
		const starting = this.members.startingAgents(agents);
		// The contacts of the open escalations: `agent.untasked` is exempt.
		const contacts = new Set(
			this.#store()
				.escalations()
				.filter(isPending)
				.flatMap((one) => (one.agentId === undefined ? [] : [one.agentId])),
		);
		this.#invariantAgents = agents
			.filter((one) => one.id !== orchestrator)
			.filter(
				(one) => !starting.has(one.id) || starting.get(one.id) !== undefined,
			);
		this.cards.read(source.items, source.cards ?? []);
		this.endings.completeDue();
		this.endings.closeTracking();
		this.endings.dropByWorkflow();
		const now = this.#now();
		// The gates first, by this same reading: what the plan needs is read
		// off what they are now, so one just met or taken off is not said as
		// due, nor the task behind it as waiting. Before GitHub's first
		// complete pass (`TaskCards.ready`) their time and commands are watched, no card.
		this.gates.keepGatesConsistent(this.cards.ready());
		this.gates.watchGates(now);
		const plan = this.tasks.plan();
		const planNeeds = this.reviews.readPlan(now);
		const busy = this.members.busyTasks();
		const reading = readInvariant({
			items: source.items,
			agents: this.#invariantAgents,
			escalated: contacts,
			pullOf: this.ports.workspacePull,
			tokenOf: this.ports.workspaceToken,
			tasks: this.#store()
				.tasks()
				.filter((one) => one.done === undefined),
			cardsOf: (task) => this.cards.cardsOf(task),
			cardsReady: this.cards.ready(),
			plan,
			planNeeds,
			starting,
			// An agent of it at work, or a member's run on it (`is_working()`).
			working: (id) => busy.has(id) || this.#memberRuns.working(id),
			entering: (id) => this.moves.entering(id),
		});
		this.#invariant.observe(reading);
		// Linked cards the passes have not read are read now, on demand, as
		// an operation reads them; only a read that failed is raised
		// (`githubItems` `due`).
		if (source.due !== undefined) this.cardReads.readDue(source.due);
		this.cardReads.observeUnreadable(source.due);
		// Nothing from cards before GitHub's first complete pass (`TaskCards.ready`).
		if (!this.cards.ready()) {
			this.reviews.noneStale();
			return;
		}
		this.lines.noticeUntrackedIssues(reading.items);
		this.moves.resetToPrimaryEntry();
		this.reviews.observeStale();
	}

	/**
	 * A GitHub poll was read (`GitHubSourcePorts.polled`): the invariant read
	 * again, then the plan's dependencies and GitHub's blocked-by brought
	 * together (`DependencySync.sync`) — on a reading, never on a store change,
	 * so what the sync writes does not set it off again.
	 */
	githubPolled(): void {
		this.observe();
		if (!this.cards.ready()) return;
		this.cardReads.syncPulls();
		this.dependencies.sync(this.ports.invariant().items);
	}

	/**
	 * The one timer of the passes: armed for the earliest moment any part
	 * says it is next due at (`DuePart`), or the periodic sweep, whichever
	 * comes first — so for never longer than a sweep, however far a part's
	 * moment is. Armed again on every projection and every change of the
	 * store, so none has to be told of. A moment already past is this pass's.
	 */
	#schedule(now: number): void {
		this.#timer?.cancel();
		const parts: readonly DuePart[] = [
			this.reviews,
			this.leaderWaits,
			this.waitChecks,
			this.modes,
			this.acts,
		];
		const due = parts
			.flatMap((part) => part.moments(now).flatMap((at) => at ?? []))
			.filter((at) => at > now);
		const at = Math.min(...due, now + SWEEP_INTERVAL_MS);
		this.#timer = this.ports.setTimer(at - now + 50, () => {
			this.#timer = undefined;
			// Before the pass, never in one: a change of the mode runs its own.
			this.modes.look();
			this.observe();
		});
	}

	/** The tasks' change still waiting to be written, written now: the person's act, DevHub quitting. */
	flushStore(): void {
		this.#store().writeNow();
	}

	dispose(): void {
		this.flushStore();
		this.#held.dispose();
		this.leaderTurns.forks.dispose();
	}
}

/** Whether `action` tells someone something: a reprimand, never on the cache alone (`CardRereads.freshBefore`). */
function tells(action: LoopAction): boolean {
	return action.kind === "tell" || action.kind === "raise";
}

/** The acts of a task's that `action` is: not carried out before each is due (`TaskActs.actDue`). */
function actsOf(action: LoopAction): readonly TaskAct[] {
	switch (action.kind) {
		// A resume is a start: its failure is the start's (`Ledger.startFailed`).
		case "instruct":
			return action.via === "send" ? ["send"] : [];
		case "tell":
			return action.rung === "leader"
				? ["leader_turn"]
				: action.rung === "member" && action.via === "send"
					? ["send"]
					: [];
		case "answer":
			return ["leader_turn"];
		// A question given on is an act of its own, read as each is raised.
		case "raise":
			return [];
		case "screen":
			return ["leader_turn", "screening"];
		case "question":
			return ["leader_turn", "question"];
	}
}

/**
 * The words for a member, in one message: the person's after their
 * prefix, the leader's as the leader's (`leaderTo`), DevHub's as its notice
 * (`systemNotice`: after 「システム: 」).
 */
function instructionMessage(
	words: readonly Pick<TaskWords, "from" | "text" | "pictures">[],
	member: Parameters<typeof leaderTo>[0],
): string {
	return words
		.map((one) =>
			one.from === "person"
				? spokenBy(
						MASTER,
						picturesWords(one.pictures) === ""
							? one.text
							: `${picturesWords(one.pictures).trim()}\n${one.text}`,
					)
				: one.from === "devhub"
					? systemNotice(one.text)
					: leaderTo(member, one.text),
		)
		.join("\n\n");
}
