/**
 * The Orchestrator row's main-process half (`docs/orchestrator.md`): the tasks,
 * their escalations, the board, and the events the orchestrator agent is told,
 * each with a part of its own, made and handed to one another here.
 *
 * It owns no window and no agent. The controller hands it what it reads and
 * what it may do, and pushes the board to the pages whenever it moves. The
 * person's answer arrives from the Agents page's bridge (`answer`), and that is
 * the only door it has; the `--tell` commands reach the tasks and `raise` /
 * `withdraw`, never `answer`.
 *
 * A maintenance turn (`isMaintenanceTurn`: a `/compact`) is not work: every
 * reading here goes by the status the agent had before it (`workStatus`).
 */

import type { TaskNumber } from "../../model/orchestrationNumbers.js";
import type { OrchestratorLoop } from "./orchestratorLoop.js";
import {
	type CleanupHold,
	hasPersonWords,
	type Leftover,
	type Task,
	type TaskWords,
	type TaskWorktree,
} from "../../model/tasks.js";
import type { StartAwaitingTrust } from "../shell/askedAgent.js";
import type { ItemNames } from "../../model/itemRenames.js";
import type { Clock } from "../../model/clock.js";
import type { AnswerForRelated } from "./quickAsk.js";
import { type UsageOver } from "../../model/usageClis.js";
import { pullKeysOf } from "../../model/cardTree.js";
import type { RunningWork } from "../../model/runningWork.js";
import {
	type GitHubItem,
	type KnownItem,
	gitHubItemUrl,
	linkId,
} from "../../model/github.js";
import { type OrchestratorMode } from "../../model/orchestratorModes.js";
import type { Workspace } from "../../model/workspace.js";
import type { Agent } from "../../model/agent.js";
import type {
	AgentId,
	EscalationId,
	TaskId,
	WorkspaceId,
} from "../../model/ids.js";
import type {
	BoardRef,
	Closed,
	KeptLabel,
	KeptRef,
} from "../../model/archive.js";
import { type OtherEscalation, isPending } from "../../model/escalations.js";
import type { WordsOutcome } from "../agent/conversation/heldRecord.js";
import type { StartCommand } from "../cli/tell/call.js";
import { isAmong } from "../../model/condition.js";
import type { Credentials } from "../secrets/credentials.js";
import type { BrowserAgents } from "../browser/browserAgents.js";
import type { RequestAnswer, RequestId } from "../../model/conversation.js";
import { SWEEP_INTERVAL_MS } from "../../model/passTimes.js";
import { type DuePart, HeldTimers } from "./heldTimers.js";
import type { TurnWords } from "../../model/turns.js";
import { spokenBy, leaderTo, MASTER, systemNotice } from "./memberMessages.js";
import { timed } from "./perfProbe.js";
import type { OrchestratorBoardWire } from "../../ipc/orchestratorBoard.js";
import { holderOpen, recordOf, holderOf } from "../../model/taskPresence.js";
import { type OpenTasks, TaskStates } from "./taskStates.js";
import {
	memberWorks,
	type TaskMoment,
	isEnding,
	backgroundWatched,
	notReadKinds,
} from "../../model/taskMoment.js";
import {
	actsOf,
	judge,
	loopStep,
	tellsSomeone,
	type LoopAction,
	leadersAnswer,
} from "../../model/loop.js";
import { MemberRuns } from "./runBackground.js";
import type { LinkedDue, GitHubItemSource } from "./githubItems.js";
import { NetworkWatch } from "./networkWatch.js";
import { type Trouble } from "../../model/troubles.js";
import type { OrchestratorConfig } from "../../model/configTables/orchestrator.js";
import type { Marks, TaskStore } from "./taskStore.js";
import { answeredEvent, type DevHubVersionChange } from "./events.js";
import { EventDispatcher } from "./eventDispatcher.js";
import { picturesWords } from "./eventWords.js";
import { InvariantWatch } from "./invariantWatch.js";
import { ISSUE_LINK_KEY, readInvariant } from "./invariant.js";
import { OrchestratorTimers } from "./timers.js";
import { OrchestratorModeControl, type ModeChange } from "./mode.js";
import type { AgentMessage, ForkPorts } from "./forks.js";
import type { LeaderTurn } from "./leaderWords.js";
import { Members } from "./members.js";
import { MemberStops } from "./memberStops.js";
import { MemberWords } from "./memberWords.js";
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
import type { MachineFolder } from "../../model/machineId.js";
import type { PurposeProfile } from "../../model/orchestratorPurposes.js";
import type { CliTell } from "../shell/tell/cliTell.js";
import type { EscalationFolders } from "../shell/escalationFolders.js";
import type { FailureAnswers } from "../shell/failureAnswers.js";
import type { FinishedWork } from "../shell/finishedWork.js";
import type { CredentialCards } from "../shell/credentialCards.js";
import type { OrchestratorFeed } from "../shell/orchestratorFeed.js";
import type { AppModel } from "../../model/appModel.js";
import type { EngineClient } from "../agentEngine/client.js";
import type { CloseQuestions } from "../shell/closeQuestions.js";

export interface TaskWork {
	readonly id: TaskId;
	readonly agentIds: readonly AgentId[];
	readonly worktrees: readonly TaskWorktree[];
}

export type LastWords =
	| { readonly kind: "turn"; readonly turn: TurnWords }
	/** No message carries them. */
	| { readonly kind: "not_found" }
	/** It has no conversation to read (closed). */
	| { readonly kind: "gone" };

/**
 * What the service is made with: every port is there from the start, so no
 * part asks whether it is. What may be missing (no usable profile, no network,
 * a conversation gone) is an answer of the port's.
 */
export interface OrchestratorServicePorts {
	readonly store: TaskStore;
	/** A one-shot `quick_text` step. Rejected: the caller goes without it. */
	readonly summarize: (prompt: string) => Promise<string>;
	/**
	 * The `quick_text` step before the person is alerted
	 * (`Troubles.#readThenAlert`): its reply; undefined, no usable profile.
	 * Rejected: the reason.
	 */
	readonly troubleReading: (prompt: string) => Promise<string | undefined>;
	/** As `troubleReading`, for `LeaderMemory.learnFrom`. */
	readonly memoryReading: (prompt: string) => Promise<string | undefined>;
	/** As `troubleReading`, for `leaderWords.ts`. */
	readonly wordsReading: (prompt: string) => Promise<string | undefined>;
	/** As `troubleReading`, for `raiseTrouble`. */
	readonly troubleSame: (prompt: string) => Promise<string | undefined>;
	/** The main leader's; undefined: none to read. */
	readonly leaderTurn: (agentId: AgentId) => Promise<LeaderTurn | undefined>;
	readonly changeWorkflowPlacement: GitHubItemSource["changeWorkflowPlacement"];
	/**
	 * `Drafts.answering`, written out: `--tell` reads this service's types, and
	 * nothing it reaches may name the keeper of what is not sent
	 * (`drafts/drafts.guard.test.ts`).
	 */
	readonly answering: () => ReadonlySet<EscalationId>;
	readonly agents: () => readonly Agent[];
	/**
	 * Undefined: it is not open. One is asked for here: the whole roster is made
	 * at each `agents()`.
	 */
	readonly agent: AppModel["agent"];
	readonly workspaceLabel: AppModel["workspaceLabel"];
	readonly workspaceToken: OrchestratorFeed["workspaceToken"];
	readonly workspacePull: OrchestratorFeed["workspacePull"];
	readonly browserAsk: BrowserAgents["askOf"];
	readonly credentialQuestions: CredentialCards["asks"];
	/**
	 * False at a launch until the first save reads them, while a closed record is
	 * not judged (`holderOf`: `sessionsNotRead`).
	 */
	readonly sessionsRead: () => boolean;
	readonly online: () => boolean;
	/** The task each is started for (its `DEVHUB_CONTEXT`), and its Workspace. */
	readonly startsAwaitingTrust: () => readonly (Pick<
		StartAwaitingTrust,
		"taskId"
	> & { readonly workspace: Pick<Workspace, "root"> })[];
	readonly settings: () => OrchestratorConfig;
	/**
	 * For an operation that needs its facts and finds it unread
	 * (`GitHubItemSource.readNow`). Settles once the card is kept (what
	 * `invariant().items` gives has it); throws GitHub's reason when it cannot be
	 * read.
	 */
	readonly readCard: (item: GitHubItem) => Promise<unknown>;
	readonly writeBlockedBy: GitHubItemSource["writeBlockedBy"];
	readonly blockedByProblem: () => string | undefined;
	/** Words into an agent's conversation, held there until its next input point. */
	readonly deliver: (
		agentId: AgentId,
		message: AgentMessage,
		/** Aborted: the words are not to be said any more; those not written yet are taken back. */
		noLonger?: AbortSignal,
	) => WordsOutcome | Promise<WordsOutcome>;
	readonly keepPictures: MemberWords["keepPictures"];
	/** `personPictures.releaseFolders`: `held` says which are not known to be over. */
	readonly releaseFolders: (held: (subject: BoardRef) => boolean) => void;
	readonly publish: (board: OrchestratorBoardWire) => void;
	/**
	 * Read off by `invariant.ts`: the registered Projects' items and the ones
	 * tasks link (undefined while not known in full), and every agent.
	 */
	readonly invariant: () => {
		readonly items: readonly KnownItem[] | undefined;
		/** Read by the loop (`readCards`). */
		readonly due?: LinkedDue;
		/** `GitHubItemSource.onDemandItems`, before the first pass too. */
		readonly cards?: readonly KnownItem[];
		readonly renamed?: ItemNames;
	};
	readonly cardReadAt: GitHubItemSource["readAt"];
	/** Read off its conversation; undefined: none. */
	readonly personMessage: (agentId: AgentId) => Promise<string | undefined>;
	/** Its version and commit; undefined: not known (a source run). */
	readonly devhubVersion: () => string | undefined;
	/** `activityExcerpt`, for `WaitChecks.watchWaiting`. */
	readonly activity: (
		agentId: AgentId,
	) => Promise<string | undefined> | string | undefined;
	readonly transcript: (
		agentId: AgentId,
	) => Promise<string | undefined> | string | undefined;
	/** The turn that took words `told` (`wordsAfterTold`). */
	readonly lastWords: (
		agentId: AgentId,
		told: string,
	) => Promise<LastWords> | LastWords;
	/** At a launch, `LAUNCH_MODE`. */
	readonly mode: OrchestratorMode;
	/** By the person, or by the usage readout. */
	readonly modeChanged: (
		change: ModeChange,
		auto: UsageOver | undefined,
	) => void;
	/** For a stopped agent's chip. */
	readonly workspaceAt: (place: MachineFolder) => WorkspaceId | undefined;
	readonly forks: Pick<
		ForkPorts,
		"problem" | "start" | "finished" | "close" | "activity"
	>;
	/**
	 * Of `branches` (`HEAD`: `CardHeads.readHead`), by name, read by git in the
	 * folder of the task's agent; one that cannot be read is left out.
	 */
	readonly branchHeads: (
		taskId: TaskId,
		branches: readonly string[],
	) => Promise<Readonly<Record<string, string>>>;
	readonly now: () => number;
	readonly after: Clock["after"];
	readonly log: (line: string) => void;
	/**
	 * DevHub's own failure (docs/orchestrator.md, "DevHub's own failures"), level:
	 * reported under its key (`orchestrator:<what>:<subject>`) on every change;
	 * resolved once the operation succeeded or its subject is gone.
	 */
	readonly report: (key: string, failure: OwnFailure) => void;
	readonly resolve: (key: string) => void;
	readonly troubleRaised: (report: Trouble) => void;
	/**
	 * A start `run_background` accepted, through its command's own path
	 * (`TellService.runStart`): the reply's words, or a rejection with why.
	 */
	readonly runStart: (taskId: TaskId, start: StartCommand) => Promise<string>;
	readonly resumeMember: CliTell["resumeMember"];
	/**
	 * The `quick_text` step after a worded answer has gone, when many escalations
	 * are open: which of `candidates` the words touch; undefined when it could not
	 * tell (then every one goes).
	 */
	readonly relatedEscalations: (
		answer: AnswerForRelated,
		candidates: readonly OtherEscalation[],
	) => Promise<readonly EscalationId[] | undefined>;
	/** As last picked: for the board. */
	readonly purposesActive: () => readonly PurposeProfile[];
	/**
	 * Settles once the interrupt is written; the turn ends at the CLI's next
	 * checkpoint.
	 */
	readonly interruptTurn: (agentId: AgentId) => Promise<void>;
	/** For `LeaderWaits`. */
	readonly runningWork: (agentId: AgentId) => Promise<readonly RunningWork[]>;
	/**
	 * Through its CLI: the turn interrupted, or the background task stopped.
	 * Rejects when the CLI has no way to stop it.
	 */
	readonly stopWork: (agentId: AgentId, work: RunningWork) => Promise<void>;
	/** Evidence too (`--attach`). */
	readonly attachmentCount: EscalationFolders["fileCount"];
	/**
	 * Asked in a fresh session (`model/screener.ts`): its reply; undefined when no
	 * profile is usable; a rejection says why.
	 */
	readonly screener: (prompt: string) => Promise<string | undefined>;
	/**
	 * A close or a drop's cleanup (`TaskEndings.#cleanup`): refused, before
	 * anything is stopped, by throwing `LeftoverWork` while one of its worktrees
	 * holds uncommitted or untracked files or commits not pushed; with `discard`,
	 * what is left is discarded (said in the steps; the branches and their commits
	 * stay), and only commits no branch has refuse it, but for those the person
	 * was told of (`TaskWorktree.looseTold`). Then its agents stopped and its
	 * worktrees removed: `worktrees`, as the decision holds them
	 * (`taskWorktrees`). Settles with the steps done, in words; throws the step
	 * that failed. Safe to run again after one that failed half way: what is gone
	 * already is done.
	 */
	readonly finishTaskWork: (
		task: TaskWork &
			Pick<CleanupHold, "keepWorktrees"> & { readonly discard?: true },
	) => Promise<readonly string[]>;
	readonly taskWorktrees: FinishedWork["cleanupWorktrees"];
	/**
	 * Read from git and nothing done: what `finishTaskWork`'s `LeftoverWork` would
	 * carry.
	 */
	readonly readLeftovers: (task: TaskWork) => Promise<readonly Leftover[]>;
	/**
	 * The open tasks' members, each pass (docs/orchestrator.md, "Usage limits"):
	 * the orchestrator resumes one stopped at a limit, so its conversation leaves
	 * that to it for as long as it is among them.
	 */
	readonly membersAre: EngineClient["membersAre"];
	/** Once its usage limit is over (`[agents] resume_after_limit_message`). */
	readonly limitResumeWords: () => string;
	/** The item an Agent was started on (`ISSUE_LINK_KEY`) is at `url` now. */
	readonly agentItemRenamed: (agentId: AgentId, url: string) => void;
	readonly closeAgent: CloseQuestions["closeAgent"];
	readonly retryAgent: FailureAnswers["retryStopped"];
	readonly declineCredentialQuestion: Credentials["refuse"];
	readonly declineBrowserAsk: BrowserAgents["declineAsk"];
	/**
	 * `declineQuestions` (`model/conversationReadings.ts`). Resolves whether that
	 * question was still open; rejects with why it could not be declined.
	 */
	readonly declineQuestion: (
		agentId: AgentId,
		requestId: RequestId,
		words: string,
	) => Promise<boolean>;
	readonly declining: AppModel["declineAgentQuestion"];
	/**
	 * With the person's choice, as the card in its conversation answers it.
	 * Resolves whether that prompt was still open; rejects with why it could not
	 * be answered.
	 */
	readonly answerPermission: (
		agentId: AgentId,
		requestId: RequestId,
		answer: Extract<RequestAnswer, { kind: "choice" }>,
	) => Promise<boolean>;
}

export class OrchestratorService {
	readonly events: EventDispatcher;
	/** `[[orchestrator.timers]]`, and `orchestrator timer` for this session. */
	readonly timers: OrchestratorTimers;
	#timer: (() => void) | undefined;
	readonly #invariant: InvariantWatch;
	/** As the invariant was last read with them. */
	#invariantAgents: readonly Agent[] = [];
	readonly #mode: OrchestratorModeControl;
	readonly members: Members;

	readonly stops: MemberStops;

	readonly memberWords: MemberWords;

	readonly waitChecks: WaitChecks;

	readonly leaderWaits: LeaderWaits;
	readonly sifting: AnswerSifting;

	readonly leaderTurns: LeaderTurns;

	readonly telling: TaskTelling;

	readonly lines: LeaderLines;

	readonly cards: TaskCards;

	readonly heads: CardHeads;

	readonly ownFailures: OwnFailures;

	readonly ledger: Ledger;

	readonly acts: TaskActs;

	readonly cardReads: CardReads;

	readonly rereads: CardRereads;

	readonly moves: WorkflowMoves;

	readonly modes: ModeSwitch;

	readonly dependencies: DependencySync;

	readonly states: TaskStates;

	readonly stalls: StalledTasks;

	readonly notices: LeaderNotices;

	readonly memory: LeaderMemory;
	readonly #leaderRoom: LeaderRoom;

	readonly directTalk: DirectTalk;

	readonly cliAsks: CliAsks;

	readonly decoys: Decoys;

	readonly answerCopies: AnswerCopies;

	readonly escalations: Escalations;

	readonly conditions: Conditions;

	readonly shownEscalations: ShownEscalations;

	readonly screening: ScreeningRounds;

	readonly answers: Answers;

	readonly tasks: TaskPlan;

	readonly reviews: PlanReview;

	readonly gates: Gates;

	readonly endings: TaskEndings;

	readonly troubles: Troubles;

	readonly board: BoardWire;

	readonly doneWork: DoneWork;

	/** As handed, its timers held (`#held`). */
	private readonly ports: OrchestratorServicePorts;
	readonly #held: HeldTimers;

	constructor(handed: OrchestratorServicePorts) {
		this.#held = new HeldTimers(handed);
		const ports: OrchestratorServicePorts = {
			...handed,
			after: this.#held.after,
		};
		this.ports = ports;
		// Each part is made after those it is handed. `() => this.x` stands only
		// where two parts call each other, whichever is made first (a stop
		// raises a trouble, and what the person answers of it retries the stop).
		const loop: OrchestratorLoop = {
			now: () => this.#now(),
			observe: () => {
				this.observe();
			},
			publish: () => {
				this.board.publish();
			},
			schedule: (now) => {
				this.#schedule(now);
			},
			leader: () => this.orchestratorAgentId,
			agents: () => this.#invariantAgents,
		};
		this.decoys = new Decoys({
			...loop,
			host: ports,
		});
		this.network = new NetworkWatch({
			online: ports.online,
			now: loop.now,
			after: ports.after,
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
				return task !== undefined && !this.endings.ending(task);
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
			markOf: (id) => this.#store().taskMark(id),
			now: loop.now,
			// A send's words are read back once the agent's facts reach where
			// they were written: its status says the rest.
			written: (agentId) => {
				const one = this.ports.agent(agentId);
				return one === undefined
					? undefined
					: (one.reading.injection.written ?? 0);
			},
			started: (id) => this.members.startedTurn(id),
			lapsed: (id, label, waited) => {
				this.memberWords.startLapsed(id, label, waited);
			},
			// The board says it. The loop looks again on the change it made (an agent at
			// work, a field cleared) — never at once on a run that failed, which would
			// only fail again.
			changed: loop.publish,
		});
		this.members = new Members({
			...loop,
			ledger: () => this.ledger,
			host: ports,
			store: ports.store,
			runs: this.#memberRuns,
			stops: () => this.stops,
		});
		this.modes = new ModeSwitch({
			...loop,
			host: ports,
			mode: this.#mode,
			network: this.network,
			apply: (changes) => {
				this.#apply(changes);
			},
		});
		this.stops = new MemberStops({
			...loop,
			ledger: () => this.ledger,
			host: ports,
			store: ports.store,
			network: this.network,
			members: this.members,
			runs: this.#memberRuns,
			troubles: () => this.troubles,
			telling: () => this.telling,
			memberWords: () => this.memberWords,
		});
		this.events = new EventDispatcher({
			mode: () => this.#mode.mode,
			orchestrator: loop.leader,
			settings: () => this.ports.settings(),
			forward: (agentId, texts, events) => {
				this.leaderTurns.forward(agentId, texts, events);
			},
			pinned: (event) => this.leaderTurns.pinnedEvents([event]),
			changed: loop.publish,
			now: loop.now,
			log: ports.log,
		});
		this.memory = new LeaderMemory({
			...loop,
			host: ports,
			store: ports.store,
			network: this.network,
			mode: this.#mode,
			directTalk: () => this.directTalk,
		});
		this.#leaderRoom = new LeaderRoom({
			...loop,
			host: ports,
			network: this.network,
			mode: this.#mode,
			directTalk: () => this.directTalk,
		});
		this.answerCopies = new AnswerCopies({
			...loop,
			host: ports,
			store: ports.store,
			network: this.network,
			memory: this.memory,
		});
		this.acts = new TaskActs({
			...loop,
			host: ports,
			store: ports.store,
			network: this.network,
			states: () => this.states,
		});
		this.leaderTurns = new LeaderTurns({
			...loop,
			host: ports,
			store: ports.store,
			ledger: () => this.ledger,
			network: this.network,
			acts: this.acts,
			mode: this.#mode,
			members: this.members,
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
			...loop,
			host: ports,
			network: this.network,
			forks: this.leaderTurns.forks,
			directTalk: () => this.directTalk,
			memory: this.memory,
			troubles: () => this.troubles,
		});
		this.memberWords = new MemberWords({
			...loop,
			ledger: () => this.ledger,
			host: ports,
			store: ports.store,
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
			...loop,
			host: ports,
			leaderTurns: this.leaderTurns,
			reviews: () => this.reviews,
		});
		this.cards = new TaskCards({
			...loop,
			host: ports,
			store: ports.store,
			mode: this.#mode,
			moves: () => this.moves,
		});
		this.telling = new TaskTelling({
			...loop,
			host: ports,
			store: ports.store,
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
			...loop,
			host: ports,
			store: ports.store,
			cards: this.cards,
		});
		this.#invariant = new InvariantWatch({
			now: loop.now,
			since: (subject) =>
				this.#store()
					.rows()
					.find((one) => isAmong(subject.conditions, one))?.at,
		});
		this.ledger = new Ledger({
			...loop,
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
		});
		this.cardReads = new CardReads({
			...loop,
			host: ports,
			store: ports.store,
			ledger: this.ledger,
			network: this.network,
			cards: this.cards,
			acts: this.acts,
			ownFailures: this.ownFailures,
			rereads: () => this.rereads,
		});
		this.moves = new WorkflowMoves({
			...loop,
			host: ports,
			store: ports.store,
			cards: this.cards,
			cardReads: this.cardReads,
			ledger: this.ledger,
		});
		this.rereads = new CardRereads({
			...loop,
			host: ports,
			store: ports.store,
			network: this.network,
			cards: this.cards,
			acts: this.acts,
			cardReads: this.cardReads,
			overdueBlocks: (gateId) =>
				this.reviews.overdue.find((one) => one.id === gateId)?.blockedIds,
			githubPolled: () => {
				this.githubPolled();
			},
		});
		this.stalls = new StalledTasks({
			...loop,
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
			troubles: () => this.troubles,
		});
		this.tasks = new TaskPlan({
			...loop,
			host: ports,
			store: ports.store,
			cards: this.cards,
			leaderTurns: this.leaderTurns,
			events: this.events,
			reviews: () => this.reviews,
			endings: () => this.endings,
		});
		this.waitChecks = new WaitChecks({
			...loop,
			host: ports,
			store: ports.store,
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
			...loop,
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
			endings: () => this.endings,
			answers: () => this.answers,
			screening: () => this.screening,
			stalls: this.stalls,
		});
		this.reviews = new PlanReview({
			...loop,
			host: ports,
			store: ports.store,
			mode: this.#mode,
			tasks: this.tasks,
			cards: this.cards,
			states: this.states,
			events: this.events,
			reading: () => this.#invariant.reading,
		});
		this.lines = new LeaderLines({
			...loop,
			host: ports,
			store: ports.store,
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
			...loop,
			host: ports,
			store: ports.store,
			ledger: this.ledger,
			tasks: this.tasks,
			cards: this.cards,
		});
		this.timers = new OrchestratorTimers({
			defaults: () => this.ports.settings().timers,
			dispatch: (event) => {
				if (!this.directTalk.heldByDirectTalk(event))
					this.events.dispatch(event);
			},
			now: loop.now,
			after: ports.after,
		});
		this.timers.sync();
		this.modes.start();
		this.notices = new LeaderNotices({
			...loop,
			store: ports.store,
			cards: this.cards,
			heads: this.heads,
			moves: this.moves,
			ledger: this.ledger,
			invariant: this.#invariant,
			members: this.members,
			memberWords: this.memberWords,
		});
		this.dependencies = new DependencySync({
			...loop,
			host: ports,
			store: ports.store,
			network: this.network,
			mode: this.#mode,
			modes: this.modes,
			cards: this.cards,
			ownFailures: this.ownFailures,
			ledger: this.ledger,
			lines: this.lines,
		});
		this.directTalk = new DirectTalk({
			...loop,
			host: ports,
			store: ports.store,
			memory: this.memory,
			members: this.members,
			memberWords: this.memberWords,
			ledger: this.ledger,
			leaderTurns: this.leaderTurns,
			heads: this.heads,
			reviews: this.reviews,
		});
		this.cliAsks = new CliAsks({
			...loop,
			states: this.states,
			host: ports,
			store: ports.store,
			directTalk: this.directTalk,
			members: this.members,
			acts: this.acts,
			ledger: this.ledger,
			telling: this.telling,
			events: this.events,
		});
		this.escalations = new Escalations({
			...loop,
			host: ports,
			store: ports.store,
			cards: this.cards,
			leaderTurns: this.leaderTurns,
			reviews: this.reviews,
			ledger: this.ledger,
			lines: this.lines,
			memberWords: this.memberWords,
		});
		this.endings = new TaskEndings({
			...loop,
			host: ports,
			ledger: this.ledger,
			store: ports.store,
			cards: this.cards,
			cardReads: this.cardReads,
			acts: this.acts,
			moves: this.moves,
			modes: this.modes,
			members: this.members,
			stops: this.stops,
			escalations: this.escalations,
			events: this.events,
			runs: this.#memberRuns,
			taskLeft: (id) => {
				this.leaderTurns.forks.taskLeft(id);
			},
		});
		this.answers = new Answers({
			...loop,
			ledger: this.ledger,
			host: ports,
			store: ports.store,
			cards: this.cards,
			memory: this.memory,
			cliAsks: this.cliAsks,
			escalations: this.escalations,
			copies: this.answerCopies,
			leaderTurns: this.leaderTurns,
			reviews: this.reviews,
			stops: this.stops,
			memberWords: this.memberWords,
			endings: this.endings,
		});
		this.sifting = new AnswerSifting({
			...loop,
			host: ports,
			store: ports.store,
			memberWords: this.memberWords,
		});
		this.screening = new ScreeningRounds({
			...loop,
			host: ports,
			store: ports.store,
			network: this.network,
			cards: this.cards,
			escalations: this.escalations,
			modes: this.modes,
			acts: this.acts,
			ledger: this.ledger,
			telling: this.telling,
			events: this.events,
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
			...loop,
			host: ports,
			store: ports.store,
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
			...loop,
			host: ports,
			store: ports.store,
			ledger: this.ledger,
			network: this.network,
			reviews: this.reviews,
			endings: this.endings,
			acts: this.acts,
			stops: this.stops,
			stalls: this.stalls,
			memberWords: this.memberWords,
			shownEscalations: this.shownEscalations,
			conditions: this.conditions,
			inPass: (act) => this.#inPass(act),
			events: this.events,
		});
		this.board = new BoardWire({
			...loop,
			waitChecks: this.waitChecks,
			host: ports,
			store: ports.store,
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
			observing: () => this.#observing,
		});
		this.doneWork = new DoneWork({
			...loop,
			store: ports.store,
			members: this.members,
			runs: this.#memberRuns,
			invariant: this.#invariant,
			directTalk: this.directTalk,
			board: this.board,
		});
		// A task linked, bound, parked or done changes what the invariant
		// reads: read it again, not on the next tick — unless a pass is
		// running: it read the invariant at its start, and what its own
		// writes change is read by the next observe (`#schedule` arms it at
		// the pass's end) or the sweep. No reading runs inside a pass's own
		// writes.
		ports.store.onChange(() => {
			if (!this.#observing) this.#watchInvariant();
			// The plan's next moment is armed again.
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

	readonly network: NetworkWatch;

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
	 * "The network away"): what waited for it is tried by the observation that
	 * finds it back.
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

	/** Done or dropped, and gone now. */
	taskFinished(id: TaskId): boolean {
		return this.#store().task(id) === undefined;
	}

	closed<K extends Closed["kind"]>(
		ref: Extract<KeptRef, { kind: K }>,
	): Extract<Closed, { kind: K }> | undefined {
		return this.#store().closed<K>(ref);
	}

	get marks(): Marks {
		return this.#store();
	}

	task(id: TaskId): Task | undefined {
		return this.#store().task(id);
	}

	/** By its number. */
	closedCalled(label: KeptLabel): Closed | undefined {
		return this.#store().closedCalled(label);
	}

	/**
	 * Of each of the service's keyed structures: bounded by the open work however
	 * much is finished (`#release`). Read by the growth test.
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

	/** A step of the start: from now on it observes, and acts on what it sees. */
	begin(): void {
		this.#begun = true;
	}
	#begun = false;

	/**
	 * Told it has started (`prompt` with it). Starting a leader is asking it to
	 * work: off (as at launch) turns on, as full; a mode already on is kept.
	 */
	startLeading(agentId: AgentId, prompt: string | undefined): void {
		if (this.modes.mode === "off") this.modes.setMode("full");
		this.leaderTurns.assign(agentId, prompt);
	}

	/** Called on every snapshot; cheap, and idempotent. */
	observe(): void {
		if (!this.#begun) return;
		// One pass at a time: none runs inside another (nothing calls it
		// from a pass; the store's listener reads only the invariant, and
		// not while one runs).
		if (this.#observing) return;
		this.#inPass(() => undefined);
	}

	/**
	 * `act`, done at the head of a projection: the board says it only with what
	 * the projection makes of it. Within one already: a part of it. With none to
	 * run (not begun, or DevHub quitting): the act alone.
	 */
	#inPass<T>(act: () => T): T {
		if (this.#observing || !this.#begun) return act();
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

	/** What it publishes meanwhile waits for its end. */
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
		this.screening.runScreeners();
		this.sifting.run();
		// An orchestrator restored with DevHub picks up the requests kept.
		this.leaderTurns.releaseRequests();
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

	readonly #memberRuns: MemberRuns;

	/**
	 * One pass of the loop (`docs/orchestrator.md`, "The loop"). Every open task,
	 * in the plan order, is decided on as it stands at the one moment read after
	 * what the members did, the readings and what holds are recorded: what is done
	 * on one is what the next pass reads of another. Idempotent.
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
	 * What waits too long is put before the person, then what the loop decides
	 * (`loopStep`) carried out — what is about to be told only once GitHub was
	 * read again for it.
	 */
	#passTask(moment: TaskMoment, now: OpenTasks): void {
		const { id } = moment.task;
		const told = this.stalls.step(moment);
		// Ended and not held at leftovers: nothing moves it, nothing goes to its
		// member. A tracking task closes with its escalation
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
				(fresh || !tellsSomeone(action)) &&
				actsOf(action).every((act) => this.acts.actDue(moment.task, act))
			)
				this.#act(action, moment, now.live);
	}

	/**
	 * Before the pass decides on any of them: its notices, the mutes that ended
	 * with their condition, the failures of acts it needs no more.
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
	 * What they wait on is raised first, so the pass sees its task 回答待ち; a
	 * member resumed at its reset is at work for it, never nagged as nobody
	 * moving.
	 */
	#observeMembers(agents: readonly Agent[]): readonly Agent[] {
		// Declined first: the pass tells nobody of it.
		this.cliAsks.declineQuestions(agents);
		this.#release(agents);
		const leaderId = this.#store().orchestratorAgentId;
		if (leaderId !== undefined && agents.some((one) => one.id === leaderId))
			this.telling.sawLeader(leaderId);
		this.conditions.raise(agents);
		this.stops.sayMembers(agents);
		this.stops.resumeAfterReset(agents);
		return agents;
	}

	/**
	 * Before the pass's moment is read, which shows it; no escalation is withdrawn
	 * by it.
	 */
	#applyReadings(): void {
		const store = this.#store();
		for (const id of store.planOrder) {
			const task = store.task(id);
			if (task === undefined) continue;
			// A move a guard forbids is no reading to apply: it is said.
			if (this.moves.guardWorkflow(task)) continue;
			this.moves.applyReading(task);
		}
	}

	/**
	 * What a failed turn of it carried, due on that rung once more (the mode
	 * holding the task, on the turn-on), and the person's words nobody else takes.
	 */
	#giveLeaderAgain(agents: readonly Agent[]): void {
		for (const task of this.#store().tasks()) {
			if (!this.modes.holds(task) && this.acts.actDue(task, "leader_turn"))
				this.ledger.tellAgain(this.ledger.failedRungs(task.id));
			if (this.memberWords.wordsDueToLeader(task, agents))
				this.memberWords.giveWords(task.id);
		}
	}

	#observeWords(agents: readonly Agent[]): void {
		this.ledger.recordEvents();
		this.memberWords.interruptsOver(agents);
		this.memberWords.takeBackStale();
	}

	#keepOpenTasks(): void {
		this.rereads.keepTasks(this.#isOpen);
		this.stalls.keep(this.#isOpen);
	}

	readonly #isOpen = (id: TaskId): boolean =>
		this.#store().task(id) !== undefined;

	/**
	 * What finished work held, let go (docs/orchestrator.md, "Completion": a done
	 * task holds nothing): every keyed structure keeps only what is still there.
	 * Level: read each pass, whatever closed it. The structures rebuilt on every
	 * reading (`PlanReview.#stale`, `PlanReview.#behind`, the workflow choices)
	 * and those that end with their own work (a start, a run, a cleanup) need
	 * nothing here.
	 */
	#release(agents: readonly Agent[]): void {
		const store = this.#store();
		const listed = new Set(agents.map((one) => one.id));
		this.heads.keep(this.#isOpen);
		this.stops.release(listed);
		this.leaderTurns.keep(this.#isOpen);
		const holding = new Set(store.tasks().flatMap((task) => pullKeysOf(task)));
		this.cardReads.keepPulls(holding);
		const now = this.#now();
		this.dependencies.forgetRefused(now);
		// On disk, the same. Read again only when what is there changed, and once at
		// the first pass, which lets go of what an earlier run left.
		const held = store.foldersHeld();
		if (held.key === this.#foldersHeld) return;
		this.#foldersHeld = held.key;
		this.ports.releaseFolders(held.holds);
	}

	/** What the folders were last released against. */
	#foldersHeld: string | undefined;

	#act(
		action: LoopAction,
		moment: TaskMoment,
		live: ReadonlyMap<AgentId, Agent>,
	): void {
		const store = this.#store();
		const task = store.task(moment.task.id);
		if (task === undefined) return;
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
					{
						text: instructionMessage(words, task.number, {
							ephemeral: task.ephemeral === true,
							kind: live.get(member.agentId)?.profile.kind,
						}),
						pictures: words.flatMap((one) => one.pictures ?? []),
						// The person's words among them.
						...(hasPersonWords(words) ? { origin: "person-words" } : {}),
					},
					() => {
						// Only what was sent is cleared: words given meanwhile stay.
						store.wordsTaken(task.id, (one) => words.includes(one));
					},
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
				// The oldest no leader turn carries: consumed when that turn is over
				// (`LeaderTurns.#turnOver`), never here.
				const answer = leadersAnswer(this.answers.answersDue(task));
				if (answer === undefined) return;
				this.events.turn(
					answeredEvent(task, answer, this.members.agentNames()),
				);
				return;
			}
		}
	}

	/**
	 * One reading at a time: what it writes does not read it again inside itself
	 * (the store's listener); the next pass reads that (`#schedule`).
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

	#readingInvariant = false;

	#readInvariant(): void {
		const source = this.ports.invariant();
		const orchestratorId = this.#store().orchestratorAgentId;
		// An agent a start is binding is its task's already; with no task
		// yet, it is not read until the start ends.
		const agents = this.ports.agents();
		const starting = this.members.startingAgents(agents);
		// `agent.untasked` is exempt.
		const contacts = new Set(
			this.#store()
				.escalations()
				.filter(isPending)
				.flatMap((one) => (one.agentId === undefined ? [] : [one.agentId])),
		);
		this.#invariantAgents = agents
			.filter((one) => one.id !== orchestratorId)
			.filter(
				(one) => !starting.has(one.id) || starting.get(one.id) !== undefined,
			);
		this.cards.read(source.items, source.cards ?? []);
		this.endings.completeDue();
		this.endings.closeTracking();
		this.endings.dropByWorkflow();
		const now = this.#now();
		// The gates first, by this same reading: one just met or taken off is not
		// said as due, nor the task behind it as waiting. Before the cards are ready
		// their time and commands are watched, no card.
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
			tasks: this.#store().tasks(),
			cardsOf: (task) => this.cards.cardsOf(task),
			cardsReady: this.cards.ready(),
			plan,
			planNeeds,
			starting,
			working: (id) => busy.has(id) || this.#memberRuns.working(id),
			entering: (id) => this.moves.entering(id),
		});
		this.#invariant.observe(reading);
		// Read now, as an operation reads them; only a read that failed is raised.
		if (source.due !== undefined) this.cardReads.readDue(source.due);
		this.cardReads.observeUnreadable(source.due);
		this.lines.noticeSharedIssues();
		if (!this.cards.ready()) {
			this.reviews.noneStale();
			return;
		}
		this.lines.noticeUntrackedIssues(reading.items);
		this.moves.resetToPrimaryEntry();
		this.reviews.observeStale();
	}

	/**
	 * The invariant read again, then the plan's dependencies synced
	 * (`DependencySync.sync`).
	 */
	githubPolled(): void {
		// First, so the reading below finds every card under the name it has.
		const { renamed } = this.ports.invariant();
		if (renamed !== undefined) {
			this.#store().itemsRenamed(renamed, this.#now());
			for (const agent of this.ports.agents()) {
				const now = renamed.get(linkId(agent.meta[ISSUE_LINK_KEY] ?? ""));
				if (now !== undefined)
					this.ports.agentItemRenamed(agent.id, gitHubItemUrl(now));
			}
		}
		this.observe();
		if (!this.cards.ready()) return;
		this.cardReads.syncPulls();
		this.dependencies.sync(this.ports.invariant().items);
	}

	/**
	 * The one timer of the passes: armed for the earliest moment any part says
	 * (`DuePart`), or the periodic sweep, whichever comes first — so for never
	 * longer than a sweep, however far a part's moment is. A moment already past
	 * is this pass's.
	 */
	#schedule(now: number): void {
		this.#timer?.();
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
		this.#timer = this.ports.after(at - now + 50, () => {
			this.#timer = undefined;
			// Before the pass, never in one: a change of the mode runs its own.
			this.modes.look();
			this.observe();
		});
	}

	/** At once: the person's act, DevHub quitting. */
	flushStore(): void {
		this.#store().writeNow();
	}

	/**
	 * DevHub is quitting: no pass runs from here, whatever still ends
	 * meanwhile. Nothing the quit waits for needs one: a cleanup under way
	 * closes its task itself once it ends (`TaskEndings`), and what else waits
	 * for a pass — a delivery held, a start for a slot, a cleanup cut short —
	 * stands in the tasks' file, and is the next DevHub's first pass's.
	 */
	dispose(): void {
		this.#begun = false;
		this.flushStore();
		this.#held.dispose();
		this.leaderTurns.forks.dispose();
	}
}

/**
 * In one message: the person's after their prefix, the leader's as the
 * leader's, DevHub's as its notice.
 */
function instructionMessage(
	words: readonly Pick<TaskWords, "from" | "text" | "pictures">[],
	task: TaskNumber,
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
					? systemNotice(one.text, task)
					: leaderTo(member, one.text),
		)
		.join("\n\n");
}
