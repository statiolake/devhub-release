/**
 * What `devhub --tell` asks of the app, and what the app answers with.
 *
 * The app implements `TellPorts` with the very calls its own window
 * makes (`shell/tell/tellPorts.ts`), so a command line and a click cannot
 * disagree about what an operation means.
 */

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
import type { BrowserAgents } from "../../browser/browserAgents.js";
import type { TellParts } from "../../shell/tell/tellPorts.js";

/**
 * Who a `devhub --tell` open is for (`TellPorts.openWorkspace`): the
 * orchestrator's side (managed, under the Orchestrator row) or the person
 * (theirs, among their rows).
 */
export type WorkspaceOpener = "orchestrator" | "person";

/**
 * An open Workspace as a command reads it: of the Workspace itself, what its
 * row in the window adds, and its repository as the Sidebar draws it. Made
 * anew for each reading and never written to: the Workspace
 * (`model/workspace.ts`) and the repository status are where these facts live.
 */
export interface TellWorkspace
	extends NamedWorkspace,
		Readonly<Pick<Workspace, "managed" | "agents">> {
	readonly selected: boolean;
	/** Its branch and what is out from it; undefined: not read yet. */
	readonly repository: WorkspaceRepository | undefined;
	/** When that was read, and why GitHub's last look was incomplete. */
	readonly repositoryAge: ReturnType<RepositoryStatusWatcher["ageOf"]>;
}

/** The repository of the code checked out in `space`, to give an Issue to; none in the scratch and the Orchestrator's. */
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
	/** An Agent as its row in the Sidebar draws it to who looks at DevHub. */
	drawn(agent: Agent): DrawnAgent;
	readonly profileModel: AgentProfiles["profileModel"];
	/** What `agent wait` waits by. */
	readonly moves: AgentMovesPort;
	/** The Workspaces' group chats (`docs/group-chat.md`). */
	readonly group: Pick<GroupService, "ask" | "sendRefusal" | "wire">;
	/** The Orchestrator: board, tasks, escalations, events. */
	readonly orchestrator: TellOrchestrator;
	readonly orchestratorRow: TellOrchestratorRow;
	/**
	 * Whether an Agent is a fork of the leader's, for as long as its row is
	 * open: a fork whose delivery is over (`LeaderTurns` no longer runs it) still
	 * asks as the leader, never as the person.
	 */
	readonly forks: Pick<OrchestratorForks, "isFork">;
	/** The Agents an Agent starts for a part of its own work (`agent child`). */
	readonly children: Pick<ChildAgents, "start" | "tellParent">;
	/** The model an Agent was given over its profile's own. */
	readonly modelOf: SessionMetaKeeper["modelOf"];
	/**
	 * The tasks and what is recorded with them, and what they are written with
	 * where the plan has no rule about it; what it has one about goes through
	 * `orchestrator.tasks`.
	 */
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
		| "troubles"
	>;
	/** What a stopped agent's resume found of it, on its record and its pill. */
	readonly endedTaskAgents: Pick<EndedTaskAgents, "sessionGone" | "folderGone">;
	/** An escalation's pictures, taken into its own folder. */
	readonly escalationFolders: Pick<EscalationFolders, "withFiles">;
	/** The agent profiles, in the agent picker's order: the first is the default. */
	readonly profiles: AgentProfiles["listed"];
	/**
	 * Why `profileId` cannot start an agent in `workspaceId` (or on this Mac,
	 * without one) — its program is not found there — or undefined when it can.
	 */
	profileProblem(
		profileId: AgentProfileId,
		workspaceId: WorkspaceId | undefined,
	): Promise<string | undefined>;
	/** The /devhub skill's SKILL.md, or the on-demand one's `name` beside it. */
	skill(name?: DevhubSkillName): ReturnType<typeof devhubSkillAnswer>;
	orchestratorSkill(): ReturnType<typeof orchestratorSkillAnswer>;
	configSkill(): ReturnType<typeof configSkillAnswer>;
	/** The settings file DevHub reads (`settings check` without `--file`). */
	settingsFile(): string;
	/** The settings tree's person layer DevHub reads, beside `settingsFile`. */
	editorSettingsFile(): string;
	/** What `settings check` holds a file to: the rules DevHub reads with. */
	readonly settingsRules: WorkspaceSettings["rules"];
	/**
	 * A Workspace's settings tree, read as its hosts read it with nothing
	 * done (nothing said or told): what of it could not be taken (`settings
	 * check --workspace`).
	 */
	workspaceSettingsProblems(
		workspace: WorkspaceId,
	): Promise<readonly SettingsProblem[]>;
	/** The enabled Issue actions, in Assign Issue's order. */
	issueActions(): readonly IssueAction[];
	/**
	 * Open (or select) the folder; answers the workspace's id. `opener`:
	 * who it is for. `"orchestrator"`: the orchestrator's side asked, so a
	 * folder this adds is managed (`Workspace.managed`); one open already is
	 * left as it is. `"person"`: the person asked, from a shell or through an
	 * Agent of their own, so the Workspace is theirs, listed among their
	 * rows (`Workspace.pinned`), whether it was open already or not.
	 * `folderName`: the worktree's folder beside the clone, taken exactly
	 * (`--worktree-name`); absent, named from the branch.
	 */
	openWorkspace(
		path: string,
		machine: MachineId,
		worktree: string | undefined,
		opener: WorkspaceOpener,
		folderName?: string,
	): Promise<WorkspaceId>;
	/**
	 * Whether the open Workspace's folder is a clone's main checkout, asked
	 * of git on the Workspace's own machine now (`readCheckout`): `unknown`,
	 * with git's reason, when git did not answer.
	 */
	checkoutOf(workspaceId: WorkspaceId): Promise<CheckoutAnswer>;
	/** The same, of a folder no Workspace has open, on `machine`. */
	checkoutAt(place: MachineFolder): Promise<CheckoutAnswer>;
	/**
	 * Start an Agent; answers its id once it is running. `model`: over the
	 * profile's own. `name`: the name it starts with, as a person's — what
	 * its trust question, asked before it is in the model, calls it.
	 */
	createAgent(
		workspaceId: WorkspaceId,
		profileId: AgentProfileId,
		model?: string,
		name?: string,
		/** What its session is for (`DEVHUB_CONTEXT`); absent: nothing in particular. */
		context?: SessionContext,
		/** Told what the start waits for, where that is the person's answer (`sayStartWaits`). */
		held?: AgentStart["held"],
	): Promise<AgentId>;
	/**
	 * The Agents whose launch waits on the person's trust answer now
	 * (`trustSheet.ts`): `launching` in `agent list`.
	 */
	startsAwaitingTrust(): readonly Pick<StartAwaitingTrust, "agent">[];
	/**
	 * Queue words for an Agent: sent once it is idle, through the same queue
	 * DevHub's own injections go through. Refused for an Agent whose state is
	 * never known (`unfollowedRefusal`).
	 */
	queueText(
		words: Pick<InjectionRequest, "agentId" | "text" | "pictures">,
	): void;
	readonly prepareIssue: IssueAssignments["prepareFromCli"];
	readonly assignIssue: IssueAssignments["assignFromCli"];
	/** A GUI Agent's conversation; undefined for a terminal Agent. */
	conversation(agentId: AgentId): Promise<TellConversation | undefined>;
	commands(): readonly {
		readonly id: string;
		readonly label: string;
		readonly category: string;
		readonly available: boolean;
	}[];
	/** Run a command the way the command line does; false if it had nothing to do. */
	runCommand(id: string): boolean;
	readonly sessionAgent: DevhubLinks["agentRunningSession"];
	notify(text: string): void;
	/** The last keys and where each went, every process's ring merged. */
	keyTrace(): Promise<string>;
	/** The perf record, the window's and main's (`model/perfRecord.ts`), as text. */
	perfReport(): Promise<string>;
	/** Main's CPU profile for `seconds`, written to a file. */
	cpuProfile(seconds: number): ReturnType<typeof captureCpuProfile>;
	/**
	 * The Sidebar's usage readout as it stands, each window with when it was
	 * last seen (`usageLimits.ts`). Reads nothing from a CLI.
	 */
	usage(): UsageReport;
	/**
	 * DevHub's secrets (`shell/secretsWiring.ts`): the store, the logins with
	 * what waits for approval, ssh's askpass, and the one call for a change.
	 */
	readonly secrets: Pick<
		SecretsWiring,
		"store" | "credentials" | "ssh" | "references" | "migrate" | "changed"
	>;
	/** The machine a caller runs on (`runtimeById`), for `secrets exec`'s program. */
	machine(id: MachineId): Pick<Runtime, "exec" | "names">;
	/** The extensions (`shell/enabledExtensions.ts`). */
	readonly extensions: Pick<EnabledExtensions, "status" | "forget">;
	/**
	 * Who used how many tokens (`main/tokenUsage/`), after a reading of the
	 * transcripts — SSH hosts' included, read now.
	 */
	tokens(query: TokenQuery): Promise<TokenReport>;
	/** `pane` and `term` (`main/pane/paneService.ts`): a line's words, as the `:` line and key bindings run them. */
	readonly panes: Pick<PaneService, "runWords" | "permitOverAgents"> &
		Pick<PaneServicePorts, "free">;
	/** The person's word for what an ssh host asks past itself (`beyondHost.ts`). */
	readonly askBeyondHost: AskBeyondHost;
	/** The Workspaces' browsers, and what each Agent may do in them and outside (`main/browser/`). */
	readonly browser: Pick<
		BrowserAgents,
		"run" | "grants" | "held" | "setGrant" | "resetGrants"
	>;
	/**
	 * The switch of profile: Restart Session (`restartAgent`) from another one
	 * of the agent's CLI (`restart_agent` with a profile), on the same
	 * session, the agent and its pane kept. Refused, in the person's words,
	 * before anything is touched: no such profile, another CLI's (a new
	 * agent is the way there), a session the profile's CLI does not keep.
	 */
	switchProfile(
		agentId: AgentId,
		profileId: AgentProfileId,
	): Promise<{ readonly busy: boolean } & TellSwitchedProfile>;
	readonly switchedModel: AgentProfiles["switchedModel"];
	/** The folder a session goes on in: open, or gone and made again from its clone. */
	readonly folders: Pick<ResumeFolders, "openAt" | "clonesFor">;
	readonly pathKind: typeof pathKindOn;
	readonly canonicalPath: typeof canonicalOn;
}

/** An Issue action, as Assign Issue offers it. */
export type IssueAction = Pick<
	ConfiguredAgentAction,
	"id" | "display_name" | "template"
>;

/** The parts of the Orchestrator's service, each as far as `Names` go. */
type Parts<Names extends { [Part in keyof OrchestratorService]?: unknown }> = {
	readonly [Part in keyof Names & keyof OrchestratorService]: Pick<
		OrchestratorService[Part],
		Names[Part] & keyof OrchestratorService[Part]
	>;
};

/**
 * The Orchestrator's service itself, narrowed to what a command line may
 * reach: what is the person's alone in the window is not here, so no verb can
 * call it. That is answering an escalation (a command answers one only for the
 * person, as DevHub's leader turn or router: `answerFor`, refused by rule for
 * what stays with the person, `leaderTurnAnswerRefusal`), entering or leaving
 * direct talk, pinning a task, and deleting one with its worktrees.
 */
export type TellOrchestrator = Pick<
	OrchestratorService,
	"orchestratorAgentId" | "closed"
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
			| "agentNow"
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
			| "nextEscalationId"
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

/** The Orchestrator row's own side of it: its folder, its agent, its page. */
export interface TellOrchestratorRow extends Pick<OrchestratorHome, "start"> {
	/** `[orchestrator] root`, for a refusal that names it. */
	configuredRoot(): string | undefined;
	/** How GitHub stands (`main/shell/githubStatus.ts`). */
	github(): GitHubStanding;
	/** Show the Orchestrator screen: the one focus this family has. */
	focus(): Promise<void>;
}

export interface TellAnswer {
	readonly message: string;
	readonly data: unknown;
}

export type TellClock = Pick<Clock, "now">;
