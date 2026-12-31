/**
 * What `devhub --tell` asks of the app, done by the very calls its window makes
 * (`shell/tell/tellPorts.ts`).
 */

import type { RunsOn } from "../../../model/agentModel.js";
import { isOwnRow } from "../../../model/workspaceNames.js";
import type { MachineFolder } from "../../../model/machineId.js";
import type { NamedWorkspace } from "../../../model/workspaceNames.js";
import type { TokenQuery, TokenReport } from "../../../model/tokenUsage.js";
import type { WorkspaceRepository } from "../../../model/workspaceRepository.js";
import type { GitHubStanding } from "../../../model/githubHealth.js";
import { type MachineId } from "../../../model/machineId.js";
import type { DrawnAgent } from "../../../model/drawnAgent.js";
import type {
	WorkspaceId,
	AgentId,
	AgentProfileId,
} from "../../../model/ids.js";
import type { ConfiguredAgentAction } from "../../../model/configTables/agentActions.js";
import type { GroupService } from "../../group/groupService.js";
import type {
	AgentProfiles,
	TellSwitchedProfile,
} from "../../shell/agentProfiles.js";
import type { IssueAssignments } from "../../shell/issueAssignments.js";
import type { DevhubLinks } from "../../shell/devhubLinks.js";
import type { pathKindOn, canonicalOn } from "../../shell/tellOpen.js";
import type { TellActs } from "../../shell/tell/acts.js";
import type { TellSessions } from "../../shell/tell/sessions.js";
import type { WorkspaceSettings } from "../../extensionHosts/workspaceSettings.js";
import type { captureCpuProfile } from "../../diagnostics/cpuProfile.js";
import type {
	DevhubSkillName,
	devhubSkillAnswer,
	configSkillAnswer,
} from "../../agent/devhubSkill.js";
import type { orchestratorSkillAnswer } from "../../orchestrator/orchestratorSkill.js";
import type { TellConversation } from "./conversation.js";
import type { Workspace } from "../../../model/workspace.js";
import type { Agent } from "../../../model/agent.js";
import type { Clock } from "../../../model/clock.js";
import type { AgentMovesPort } from "../../agent/agentMoves.js";
import type { SettingsProblem } from "../../../model/settingsProblems.js";
import type { TaskStore } from "../../orchestrator/taskStore.js";
import type { EndedTaskAgents } from "../../shell/endedTaskAgents.js";
import type { OrchestratorForks } from "../../shell/orchestratorForks.js";
import type { InjectionRequest } from "../../shell/adapters.js";
import type { StartAwaitingTrust } from "../../shell/askedAgent.js";
import type { ChildAgents } from "../../shell/childAgents.js";
import type { SessionMetaKeeper } from "../../shell/sessionMetaKeeper.js";
import type { EscalationFolders } from "../../shell/escalationFolders.js";
import type { OrchestratorHome } from "../../shell/orchestratorHome.js";
import type { OrchestratorService } from "../../orchestrator/orchestratorService.js";
import type { SessionContext } from "../../orchestrator/sessionContext.js";
import type { AgentStart } from "../../../model/paneCommands.js";
import type { Runtime } from "../../runtime/runtime.js";
import type { RepositoryStatusWatcher } from "../../shell/repositoryStatus.js";
import type { UsageReport } from "../../shell/usageLimits.js";
import type { CheckoutAnswer } from "../../shell/gitReadings.js";
import type { ResumeFolders } from "../../orchestrator/resumeFolders.js";
import type { SecretsWiring } from "../../shell/secretsWiring.js";
import type { EnabledExtensions } from "../../shell/enabledExtensions.js";
import type { PaneService, PaneServicePorts } from "../../pane/paneService.js";
import type { AskBeyondHost } from "./beyondHost.js";
import type { AgentPictures } from "../../browser/agentPictures.js";
import type { BrowserAgents } from "../../browser/browserAgents.js";
import type { TellParts } from "../../shell/tell/tellPorts.js";

/**
 * Who a `devhub --tell` open is for. `orchestrator`: its side asked, so a
 * folder the open adds is managed (`Workspace.managed`); one open already is
 * left as it is. `person`: they asked, from a shell or through an Agent of
 * their own, so the Workspace is listed among their rows (`Workspace.pinned`),
 * whether it was open already or not.
 */
export type WorkspaceOpener = "orchestrator" | "person";

/**
 * An open Workspace as a command reads it. Made anew for each reading and never
 * written to: the Workspace (`model/workspace.ts`) and the repository status
 * are where these facts live.
 */
export interface TellWorkspace
	extends NamedWorkspace,
		Readonly<Pick<Workspace, "managed" | "agents">> {
	readonly selected: boolean;
	/** Undefined: not read yet. */
	readonly repository: WorkspaceRepository | undefined;
	readonly repositoryAge: ReturnType<RepositoryStatusWatcher["ageOf"]>;
}

export function codeRepositoryOf(
	space: TellWorkspace | undefined,
): string | undefined {
	return space === undefined || isOwnRow(space)
		? undefined
		: space.repository?.repositoryUrl;
}

/**
 * Each part is what does it, narrowed, or its call by the type it has there:
 * what a call takes and answers is said where it is done.
 */
export interface TellPorts
	extends Omit<TellActs, "focusOrchestrator">,
		TellSessions {
	readonly workspaces: TellParts["workspaces"];
	drawn(agent: Agent): DrawnAgent;
	readonly profileRunsOn: AgentProfiles["profileRunsOn"];
	readonly moves: AgentMovesPort;
	readonly group: Pick<GroupService, "ask" | "sendRefusal" | "wire">;
	readonly orchestrator: TellOrchestrator;
	readonly orchestratorRow: TellOrchestratorRow;
	/**
	 * Whether an Agent is a fork of the leader's, for as long as its row is
	 * open: a fork whose delivery is over (`LeaderTurns` no longer runs it) still
	 * asks as the leader, never as the person.
	 */
	readonly forks: Pick<OrchestratorForks, "isFork">;
	readonly children: Pick<ChildAgents, "start" | "tellParent">;
	readonly runsOver: SessionMetaKeeper["runsOver"];
	/** What the plan has a rule about goes through `orchestrator.tasks`, not here. */
	readonly taskStore: Pick<
		TaskStore,
		| "edit"
		| "setDeadline"
		| "editEdges"
		| "linkPull"
		| "off"
		| "unbind"
		| "planOrder"
		| "presentItem"
		| "task"
		| "tasks"
		| "requireTask"
		| "taskCalled"
		| "escalationCalled"
		| "troubleCalled"
		| "gateCalled"
		| "troubles"
	>;
	readonly endedTaskAgents: Pick<EndedTaskAgents, "sessionGone" | "folderGone">;
	readonly escalationFolders: Pick<EscalationFolders, "withFiles">;
	/** The first is the default. */
	readonly profiles: AgentProfiles["listed"];
	/**
	 * Why `profileId` cannot start an agent in `workspaceId` (or on this Mac,
	 * without one): its program is not found there.
	 */
	profileProblem(
		profileId: AgentProfileId,
		workspaceId: WorkspaceId | undefined,
	): Promise<string | undefined>;
	skill(name?: DevhubSkillName): ReturnType<typeof devhubSkillAnswer>;
	orchestratorSkill(): ReturnType<typeof orchestratorSkillAnswer>;
	configSkill(): ReturnType<typeof configSkillAnswer>;
	settingsFile(): string;
	editorSettingsFile(): string;
	readonly settingsRules: WorkspaceSettings["rules"];
	/**
	 * What of a Workspace's settings tree could not be taken, read as its hosts
	 * read it, but with nothing said or told.
	 */
	workspaceSettingsProblems(
		workspaceId: WorkspaceId,
	): Promise<readonly SettingsProblem[]>;
	/** The enabled Issue actions, in Assign Issue's order. */
	issueActions(): readonly IssueAction[];
	/** Open (or select) the folder. `folderName`: `WorktreeTerms.folderName`. */
	openWorkspace(
		path: string,
		machine: MachineId,
		worktree: string | undefined,
		opener: WorkspaceOpener,
		folderName?: string,
	): Promise<WorkspaceId>;
	checkoutOf(workspaceId: WorkspaceId): Promise<CheckoutAnswer>;
	checkoutAt(place: MachineFolder): Promise<CheckoutAnswer>;
	/**
	 * Start an Agent; answers its id once it is running. `name`: as a person's;
	 * its trust question, asked before it is in the model, calls it so.
	 */
	createAgent(
		workspaceId: WorkspaceId,
		profileId: AgentProfileId,
		runsOn: RunsOn,
		name?: string,
		context?: SessionContext,
		held?: AgentStart["held"],
	): Promise<AgentId>;
	startsAwaitingTrust(): readonly Pick<StartAwaitingTrust, "agent">[];
	/**
	 * Queue words for an Agent, sent once it is idle, as DevHub's own injections
	 * are. Refused where its state is never known (`unfollowedRefusal`).
	 */
	queueText(
		words: Pick<InjectionRequest, "agentId" | "text" | "pictures">,
	): void;
	readonly prepareIssue: IssueAssignments["prepareFromCli"];
	readonly assignIssue: IssueAssignments["assignFromCli"];
	/** Undefined for a terminal Agent. */
	conversation(agentId: AgentId): Promise<TellConversation | undefined>;
	commands(): readonly {
		readonly id: string;
		readonly label: string;
		readonly category: string;
		readonly available: boolean;
	}[];
	/** False: it had nothing to do. */
	runCommand(id: string): boolean;
	readonly sessionAgent: DevhubLinks["agentRunningSession"];
	readonly agentNow: DevhubLinks["agentNow"];
	notify(text: string): void;
	keyTrace(): Promise<string>;
	perfReport(): Promise<string>;
	cpuProfile(seconds: number): ReturnType<typeof captureCpuProfile>;
	usage(): UsageReport;
	readonly secrets: Pick<
		SecretsWiring,
		"store" | "credentials" | "ssh" | "references" | "migrate" | "changed"
	>;
	machine(id: MachineId): Pick<Runtime, "exec" | "names">;
	readonly extensions: Pick<EnabledExtensions, "status" | "forget">;
	tokens(query: TokenQuery): Promise<TokenReport>;
	readonly panes: Pick<PaneService, "runWords" | "permitOverAgents"> &
		Pick<PaneServicePorts, "free">;
	readonly askBeyondHost: AskBeyondHost;
	readonly browser: Pick<
		BrowserAgents,
		"run" | "grants" | "held" | "setGrant" | "resetGrants"
	>;
	readonly agentPictures: Pick<AgentPictures, "write">;
	switchProfile(
		agentId: AgentId,
		profileId: AgentProfileId,
	): Promise<{ readonly busy: boolean } & TellSwitchedProfile>;
	readonly switchedOver: AgentProfiles["switchedOver"];
	readonly folders: Pick<ResumeFolders, "openAt" | "clonesFor">;
	readonly pathKind: typeof pathKindOn;
	readonly canonicalPath: typeof canonicalOn;
}

export type IssueAction = Pick<
	ConfiguredAgentAction,
	"id" | "display_name" | "template"
>;

type Parts<Names extends { [Part in keyof OrchestratorService]?: unknown }> = {
	readonly [Part in keyof Names & keyof OrchestratorService]: Pick<
		OrchestratorService[Part],
		Names[Part] & keyof OrchestratorService[Part]
	>;
};

/**
 * The Orchestrator's service itself, narrowed to what a command line may reach:
 * what is the person's alone in the window is not here, so no verb can call it.
 * That is answering an escalation (`answerFor` carries the person's answer, by
 * DevHub's leader turn or router, within `leaderTurnAnswerRefusal`), entering
 * or leaving direct talk, pinning a task, and deleting one with its worktrees.
 */
export type TellOrchestrator = Pick<
	OrchestratorService,
	"orchestratorAgentId" | "closedCalled" | "marks"
> &
	Parts<{
		board:
			| "wire"
			| "taskWire"
			| "taskRef"
			| "taskWires"
			| "troubleWire"
			| "gateWire"
			| "planRun"
			| "agentInTasks"
			| "status";
		tasks:
			| "askedTask"
			| "unlinkPull"
			| "bindTask"
			| "succeedTaskAgent"
			| "placementProblem"
			| "plan"
			| "setPriorityOrder"
			| "pickAgent"
			| "resumeTarget";
		gates:
			| "newGate"
			| "passGate"
			| "editGate"
			| "waitGate"
			| "removeGate"
			| "all"
			| "gateMetHow";
		escalations:
			| "all"
			| "nextNumber"
			| "raise"
			| "editEscalation"
			| "withdraw"
			| "screen"
			| "reraiseEscalation"
			| "returnsAnswered"
			| "recheck";
		answers: "answerFor";
		endings: "finishTask" | "dropTask" | "cleanupTask";
		troubles:
			| "raiseTrouble"
			| "separateTrouble"
			| "answerTrouble"
			| "releaseTrouble"
			| "reviseTrouble";
		leaderTurns:
			| "forkContext"
			| "forkList"
			| "leaderTurnActed"
			| "routerContext"
			| "stopFork"
			| "dropFork"
			| "dropWaitingForks";
		lines: "tellLeader" | "emit" | "eventLog";
		members: "agentsOf" | "beginStart" | "starting" | "taskHeldBy" | "taskOf";
		memberWords: "runBackground" | "instructAgent";
		cardReads: "readCards";
		cards: "cardState";
		moves: "enterWorkflow";
		cliAsks: "forwardQuestion";
		memory: "editMemory" | "lessons";
		directTalk: "isDirectTalk";
		decoys: "chosen" | "counts";
		modes: "mode" | "autoSaving" | "setMode";
		reviews: "planNextAt" | "lastReviewAt" | "nextReviewAt";
		timers: "list";
	}>;

export interface TellOrchestratorRow extends Pick<OrchestratorHome, "start"> {
	/** `[orchestrator] root`. */
	configuredRoot(): string | undefined;
	github(): GitHubStanding;
	focus(): Promise<void>;
}

export interface TellAnswer {
	readonly message: string;
	readonly data: unknown;
}

export type TellClock = Pick<Clock, "now">;
