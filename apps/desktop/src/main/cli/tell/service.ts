/**
 * The app's answer to `devhub --tell`.
 *
 * Everything here is phrased against `TellPorts`, which the app controller
 * implements with the very calls its own window makes (`appController.ts`,
 * `tellPorts`), so a command line and a click cannot disagree about what an
 * operation means. This file only resolves names to ids, enforces what a
 * command line may not do, and words the answer twice: as a sentence for a
 * person, and as data for `--json`.
 */

import {
	visualRule,
	type VisualRule,
} from "../../../model/escalationVisuals.js";
import { PRIMARY_MEMBER } from "../../../model/primaryMember.js";
import { maskedData, type Redactions } from "../../../model/redactions.js";
import {
	goalRefused,
	type AgentGoal,
	type GoalControls,
	type GoalRequest,
} from "../../../model/goal.js";
import { memoryLines } from "../../../model/leaderMemory.js";
import type { GroupWire } from "../../../ipc/contract.js";
import {
	apiLimited,
	limitedWords,
	rateVerdict,
	rateWords,
} from "../../../model/githubBudget.js";
import { LEADER, spoken } from "../../orchestrator/memberMessages.js";
import { gateReconsiderWords } from "./gateReconsider.js";
import { storeSecret, type SecretStore } from "../../secrets/secretStore.js";
import { migrationWords, type MigrationReport } from "../../secrets/migrate.js";
import {
	secretRef,
	sourceOf,
	type DevhubRef,
} from "../../../model/secretRef.js";
import type { Credentials } from "../../secrets/credentials.js";
import type { SshSecrets } from "../../secrets/ssh/sshSecrets.js";
import {
	addLogin,
	matchLogins,
	type LoginRecord,
	unlistedSourceWords,
} from "../../secrets/logins.js";
import {
	closedQuestion,
	closedRecordLines,
	closedRefusal,
	type Closed,
} from "../../../model/archive.js";
import type {
	ExtensionStatusWire,
	UpdateAsk,
} from "../../../ipc/extensions.js";
import { readFile } from "node:fs/promises";
import {
	branchIssueMark,
	branchNamesIssue,
	parseGitHubItemUrl,
	parseGitHubRepositoryUrl,
	type GitHubItem,
	type RepositoryReference,
} from "../../../model/github.js";
import {
	checkSettingsText,
	settingsCheckMessage,
} from "../../../model/config.js";
import {
	settingsProblemText,
	type SettingsProblem,
} from "../../../model/settingsProblems.js";
import {
	fileLayer,
	USER_SETTINGS,
	type TreeRules,
} from "../../../model/workspaceSettings.js";
import {
	layerFileProblems,
	RULES_UNREAD,
	settingsFileKind,
} from "../../extensionHosts/workspaceSettings.js";
import {
	commandSubjects,
	contextWords,
	isReadOnly,
	judge,
	parseContext,
	ROUTER_KEY,
	memberContext,
	type SessionContext,
} from "../../orchestrator/sessionContext.js";
import type { StartCommand } from "../../../model/tasks.js";
import type { LoopMember } from "../../../model/loop.js";
import { worktreeNameProblem } from "../../../model/worktrees.js";
import { terminalRefusal, turnReadable } from "../../../model/turns.js";
import type { WorkspacePlaceWire } from "../../../ipc/contract.js";
import { parseBrowserWords } from "../../browser/cliCommand.js";
import {
	browserReach,
	grantCommand,
	grantLabel,
	grantsLine,
	programReach,
	type AgentGrant,
} from "../../../model/browserAccess.js";
import { commandById } from "../../../model/commands.js";
import type { Runtime } from "../../runtime/runtime.js";
import { execAnswer, execWithSecrets } from "../../secrets/exec.js";
import type { BrowserCommand } from "../../browser/driver.js";
import { type TerminalAccess } from "../../../model/terminalModes.js";
import { terminalAccessOf } from "../../../model/terminalModes.js";
import {
	parseSatisfier,
	type GateCondition,
	type Satisfier,
} from "../../../model/gateConditions.js";
import { CardStateRefusal, type NodeRef } from "../../../model/plan.js";
import { priorityWords, type PriorityPlace } from "../../../model/priority.js";
import { taskStateWords, workflowStepWords } from "../../../model/taskState.js";
import {
	causeWords,
	permissionRule,
	screenedKind,
	type EscalationKind,
	type EscalationOrigin,
	type EventSuppression,
	type AskedKind,
	type NewEscalation,
} from "../../../model/escalations.js";
import type { DecoyCounts } from "../../../model/decoys.js";
import {
	TROUBLE_IS,
	ESCALATION_IS,
	LEADERS_OWN,
	screenerLine,
	VERB_CARDS,
	type CardedVerb,
	type DecoyName,
} from "../../../model/ruleCards.js";
import { cardKey } from "../../../model/cardTree.js";
import { waitVerdictWords } from "../../../model/tasks.js";
import type { StandingKind } from "../../../model/standing.js";
import {
	TROUBLE_BUTTONS,
	TROUBLE_ACTIONS,
	troubleRef,
	type Trouble,
} from "../../../model/troubles.js";
import { whatStands } from "../../../model/forMaster.js";
import type {
	PendingRequest,
	PromptCache,
	Question,
	RequestAnswer,
	ToolOutput,
	TranscriptEntry,
	Usage,
} from "../../../model/conversation.js";
import type { PastSession } from "../../agent/conversation/resume.js";
import type {
	TroubleWire,
	EscalationWire,
	GateWire,
	OrchestratorBoardWire,
	OrchestratorForkWire,
	TaskWire,
	WorkspaceRepositoryWire,
} from "../../../ipc/contract.js";
import type { UsageReport } from "../../shell/usageLimits.js";
import type { CheckoutAnswer } from "../../shell/git.js";
import { usageJson, usageText } from "./usage.js";
import { tokensJson, tokensText } from "./tokens.js";
import type {
	TokenQueryWire,
	TokenReportWire,
} from "../../../ipc/tokenUsage.js";
import { ORCHESTRATOR_CANNOT_CLOSE } from "./windowActs.js";
import type { WordsChanges } from "../../../model/escalationRules.js";
import {
	ISSUE_LINK_KEY,
	itemLinkKey,
	startRefusal,
} from "../../orchestrator/invariant.js";
import {
	breachWords,
	clockAt,
	type Breach,
} from "../../orchestrator/events.js";
import type {
	StatusItem,
	SubjectStatus,
} from "../../orchestrator/orchestratorService.js";
import {
	DEVHUB_LINK_FORMS,
	formatDevhubLink,
	isDevhubLink,
	owningWorkspace,
	parseDevhubLink,
	type DevhubLink,
} from "../../../model/devhubLink.js";
import {
	AttachmentError,
	checkAttachments,
	type AttachmentFile,
} from "../../orchestrator/attachments.js";
import type { TellAttachment } from "./command.js";
import {
	type TaskRole,
	type TaskAgent,
	type TaskAgentPick,
} from "../../../model/tasks.js";
import { pollTimes } from "../../../model/orchestratorSettings.js";
import {
	modelKindProblem,
	type StartModel,
} from "../../../model/agentModel.js";
import {
	TELL_USAGE,
	type AgentWaitUntil,
	type AnswerPart,
	type TellCommand,
} from "./command.js";
import type { PaneCommandName } from "../../../model/paneCommands.js";
import { findWorkspace } from "../../../model/workspaceNames.js";
import {
	isFolderObstacle,
	ResumeRefused,
	type FolderObstacle,
	type ResumeObstacle,
} from "../../../model/resumeObstacle.js";
import type { PaneActor, PaneCaller } from "../../pane/paneService.js";
import { isQuitting } from "../../shell/lifecycle.js";

export interface TellAgent {
	readonly id: string;
	readonly name: string;
	readonly workspaceId: string;
	readonly profileId: string;
	/** `claude`, `codex`, or the profile's other kind. */
	readonly kind: string;
	readonly presentation: "gui" | "tui";
	/** working, background, waiting, idle, error, unknown. */
	readonly status: string;
	readonly unread: string | undefined;
	readonly activity: string | undefined;
	/** Its idle CLI is stopped to free memory (`ConversationReading.asleep`). */
	readonly asleep?: true;
	/** `running`, `stopping`, or `stop-failed` (its Stop did not finish). */
	readonly controlState: string;
	/** The refusal its pane is still showing: why it exited or broke. */
	readonly failure:
		| { readonly code: string; readonly detail: string | undefined }
		| undefined;
	/** Its prompt cache, for a GUI Claude Agent that has reported one. */
	readonly promptCache: PromptCache | undefined;
	/** Its own key/value pairs (`model/agentMeta.ts`). */
	readonly meta: Readonly<Record<string, string>>;
	/** Under the orchestrator's management (`Agent.managed`). */
	readonly managed: boolean;
	/**
	 * The model it runs on, as its arguments name it (`--model`): its
	 * profile's own or one chosen over it (`model/agentModel.ts`). Absent:
	 * they name none, and the CLI picks.
	 */
	readonly model?: string;
	/**
	 * The model its start chose (`--model`, `AgentProfile.chosenModel`);
	 * absent: none was, and `model` is its profile's, `[agents.<cli>]`'s
	 * default or a resumed session's.
	 */
	readonly chosenModel?: string;
	/** Its profile's own `--model`, as configured now; absent: none. */
	readonly profileModel?: string;
}

/** An agent profile, as the agent picker offers it. */
export interface TellProfile {
	readonly id: string;
	readonly name: string;
	/** `claude`, `codex`, `cursor` or `custom`. */
	readonly kind: string;
	/**
	 * How its agents are launched: a GUI wherever its kind has one, else a
	 * terminal (`profilePresentation`). Nothing chooses it.
	 */
	readonly presentation: "gui" | "tui";
	/** A Claude profile's own `--model`; absent: its arguments name none. */
	readonly model?: string;
	/** `description`: what it is good and bad at, for choosing a member's profile. */
	readonly description?: string;
	/** `hidden`: not in the person's pickers (still startable here). */
	readonly hidden?: true;
	/**
	 * `bare`: no tools, so no `devhub` CLI (`docs/agent-gui.md`, "Bare
	 * profiles"): never an agent that works on a task or for the orchestrator.
	 */
	readonly bare?: true;
	/** The purposes (`[orchestrator.purposes]`: DevHub's own launches) that list it. */
	readonly purposes?: readonly string[];
	/**
	 * What its CLI's plan has left, as the usage readout last read it
	 * (`devhub --tell usage`; nothing is read for this): `windows`, each
	 * plan window's share left (null: not known) and its reset; `none`, the
	 * CLI has no plan limits here (an API key). Absent: not known — nothing
	 * read yet, or a CLI DevHub reads no usage of.
	 */
	readonly left?:
		| {
				readonly kind: "windows";
				readonly windows: readonly {
					readonly window: string;
					readonly percent: number | null;
					readonly resetsAt: number | null;
				}[];
		  }
		| { readonly kind: "none" };
	/**
	 * Why it cannot start a session now, as the purposes' pick and a
	 * member's start read it
	 * (`purposeUsability`: a window at `[orchestrator] usage_limit_percent`,
	 * an agent of it stopped at its limit, not installed), with when it is
	 * expected back; absent: it can.
	 */
	readonly limited?: { readonly why: string; readonly until?: number };
}

/** An Issue action, as Assign Issue offers it. */
export interface TellIssueAction {
	readonly id: string;
	readonly label: string;
	readonly template: string;
}

/**
 * Who a `devhub --tell` open is for (`TellPorts.openWorkspace`): the
 * orchestrator's side (managed, under the Orchestrator row) or the person
 * (theirs, among their rows).
 */
export type WorkspaceOpener = "orchestrator" | "person";

export interface TellWorkspace {
	readonly id: string;
	readonly name: string;
	readonly root: string;
	/** `local`, or `ssh:<host>`. */
	readonly machine: string;
	readonly scratch: boolean;
	/** The Orchestrator row's Workspace (addressed as "orchestrator"). */
	readonly orchestrator?: boolean;
	/** Under the orchestrator's management (`Workspace.managed`). */
	readonly managed?: boolean;
	readonly selected: boolean;
	readonly branch: string | undefined;
	/** The main checkout, when this workspace is a worktree of one. */
	readonly worktreeOf: string | undefined;
	readonly repositoryUrl: string | undefined;
	readonly issue: string | undefined;
	readonly agents: readonly TellAgent[];
	/** Its Issue, pull request, review and CI, as the Sidebar row's tooltip has them. */
	readonly review: TellReview;
}

/**
 * What a Workspace's branch is about on GitHub: the facts the Sidebar row's
 * tooltip shows (`rowDescription.ts`), from the same projection
 * (`RepositoryStatusWire`) and nothing fetched for the command line. A
 * stable shape: every field is there, null when DevHub does not know it.
 */
export interface TellReview {
	/** The Issue the branch names, as GitHub last answered. */
	readonly issue: {
		readonly number: number;
		readonly title: string;
		readonly url: string;
		readonly state: "open" | "closed";
		/** The Projects boards it is on and its lane (Status) on each. */
		readonly projects: readonly {
			readonly project: string;
			readonly lane: string | null;
		}[];
	} | null;
	/** The pull request out from the branch (the live one, if several). */
	readonly pullRequest: {
		readonly number: number;
		readonly title: string;
		readonly url: string;
		readonly state: "open" | "closed" | "merged";
		readonly draft: boolean;
		/** GitHub's review decision; `none` when it has none. */
		readonly review:
			| "approved"
			| "changes_requested"
			| "review_required"
			| "none";
	} | null;
	/**
	 * Its review conversations nobody has resolved. `uncounted`: threads past
	 * the page the count was read from (nought under a hundred), so
	 * `unresolved` is then a lower bound. Null without a pull request.
	 */
	readonly conversations: {
		readonly unresolved: number;
		readonly uncounted: number;
	} | null;
	/**
	 * Its CI on the head commit: GitHub's rollup verdict, and how many of
	 * `total` checks fail and have not finished. `passedOrSkipped` is the rest:
	 * DevHub does not count passed apart from skipped or neutral. Null when
	 * nothing has reported on that commit (or there is no pull request).
	 */
	readonly checks: {
		readonly state: "passing" | "failing" | "pending";
		readonly total: number;
		readonly failing: number;
		readonly pending: number;
		readonly passedOrSkipped: number;
	} | null;
	/** The branch names this Issue, and GitHub has not answered about it yet. */
	readonly pendingIssue: number | null;
	/** Why DevHub cannot say what the branch is about (GitHub's or git's words). */
	readonly unavailable: string | null;
	/** When DevHub last finished a look at this Workspace (git and GitHub). */
	readonly fetchedAt: string | null;
	/** Why the last look was incomplete, if it was: what is shown may be older. */
	readonly stale: string | null;
}

/** `TellReview` from the Sidebar's projection of one Workspace. */
export function tellReview(
	repository: WorkspaceRepositoryWire | undefined,
	fetchedAt: string | undefined,
	stale: string | undefined,
): TellReview {
	const issue = repository?.issue;
	const pullRequest = repository?.pullRequest;
	const checks = pullRequest?.checks;
	return {
		issue:
			issue === undefined
				? null
				: {
						number: issue.number,
						title: issue.title,
						url: issue.url,
						state: issue.state,
						projects: (issue.projects ?? []).map((one) => ({
							project: one.project,
							lane: one.status ?? null,
						})),
					},
		pullRequest:
			pullRequest === undefined
				? null
				: {
						number: pullRequest.number,
						title: pullRequest.title,
						url: pullRequest.url,
						state: pullRequest.state === "draft" ? "open" : pullRequest.state,
						draft: pullRequest.state === "draft",
						review: pullRequest.review ?? "none",
					},
		conversations:
			pullRequest === undefined ? null : { ...pullRequest.conversations },
		checks:
			checks === undefined
				? null
				: {
						state: checks.state,
						total: checks.total,
						failing: checks.failing,
						pending: checks.pending,
						passedOrSkipped: Math.max(
							0,
							checks.total - checks.failing - checks.pending,
						),
					},
		pendingIssue: repository?.pending?.number ?? null,
		unavailable: repository?.unavailable?.reason ?? null,
		fetchedAt: fetchedAt ?? null,
		stale: stale ?? null,
	};
}

/** `workspace close`'s answers to the window's questions, as flags. */
export interface TellCloseAnswers {
	/** The worktree folder: kept, or removed (the window's two answers). */
	readonly worktree: "keep" | "remove" | undefined;
	/** Busy agents: stopped with the close. */
	readonly agents: "stop" | undefined;
	/** Running terminals: ended with the close. */
	readonly terminals: "close" | undefined;
	/** Unsaved editors: their changes discarded. */
	readonly discardUnsaved: boolean;
}

/** One question the window would ask about a close, as the flag that answers it. */
export interface TellCloseQuestion {
	readonly flag: string;
	/** Its values; empty for a switch. */
	readonly values: readonly string[];
	readonly why: string;
}

/** What `workspace close` came to. */
export type TellClosed =
	| {
			readonly kind: "closed";
			/** `none`: not a worktree; `kept` or `removed`: its folder. */
			readonly worktree: "none" | "kept" | "removed";
			readonly busyTerminalProcesses: number;
			/** The unsaved editors whose changes were discarded. */
			readonly discarded: readonly string[];
	  }
	| {
			/** Nothing was done: these are open. */
			readonly kind: "questions";
			readonly questions: readonly TellCloseQuestion[];
	  };

/** One GUI Agent's conversation, as far as a command line reaches into it. */
export interface TellConversation {
	entries(): readonly TranscriptEntry[];
	requests(): readonly PendingRequest[];
	/** `none`, `running`, `rewinding`, `connecting` or `broken`. */
	turn(): string;
	/** Why it is `broken`, in the failing side's words; else undefined. */
	failure(): string | undefined;
	usage(): Usage | undefined;
	/** The person's words, held while a turn runs — the composer's own path. */
	submit(text: string): Promise<void>;
	interrupt(): Promise<void>;
	answer(request: string, answer: RequestAnswer): Promise<void>;
	/** What its goal takes beyond set and clear; undefined for a CLI with no goal. */
	goals(): GoalControls | undefined;
	/** The goal as its CLI last reported it. */
	goalNow(): AgentGoal | undefined;
	/** Ask its CLI about its goal, at once (`model/goal.ts`). */
	goal(request: GoalRequest): Promise<void>;
}

/** What `prepareIssue` settled: the folder the agent will work in. */
export interface PreparedIssue {
	readonly place: WorkspacePlaceWire;
	readonly origin: "fetched" | "on-disk" | undefined;
}

export interface IssueAssignRequest {
	readonly url: string;
	/**
	 * The code repository: `--repo`, else the task's Workspace's, else the
	 * Issue's own. Which clone of it is the app's one rule
	 * (`shell/issues.ts` `cloneForAssignment`).
	 */
	readonly repository: RepositoryReference;
	/** `--workspace`, resolved: the open Workspace whose clone to use. */
	readonly workspace: string | undefined;
	readonly branch: string | undefined;
	/** `--worktree-name`: the worktree's folder beside the clone, exactly. */
	readonly worktreeName?: string;
	readonly place: "worktree" | "root";
	readonly profile: string | undefined;
	readonly action: string | undefined;
	readonly editorOnly: boolean;
	/** The agent's name from the start, as `agent new --name`; absent: DevHub's label. */
	readonly name?: string;
	/**
	 * `--offline`: when the fetch `origin` gets first fails, go on from the
	 * copy on disk rather than stop. Without it a failed fetch is the answer.
	 */
	readonly offline: boolean;
	/**
	 * The orchestrator's side asked (`TellService.callerIsOrchestratorSide`):
	 * a folder this opens is managed (`Workspace.managed`).
	 */
	readonly managed?: true;
	/** `--model`: the model over the profile's own (`model/agentModel.ts`). */
	readonly model?: string;
}

/** One earlier session, as the agent picker lists it. */
export type TellPastSession = PastSession;

/** What an `agent stop` did. */
export interface TellStopped {
	/** It was not idle: the window would have asked, and its turn stopped with it. */
	readonly busy: boolean;
	/** Its earlier Stop had failed: this was the row's Retry Stop. */
	readonly retried: boolean;
}

/**
 * What a switch of profile (`agent restart <a> --profile <p>`) did besides
 * the restart, for its answer to say: whether the conversation went on, and
 * the model it runs on now.
 */
export interface TellSwitchedProfile {
	/**
	 * `carried`: the CLI resumed its session. `none`: it had none yet, so
	 * it starts afresh. `acp`: an ACP agent, handed its session in the
	 * handshake where it offers `session/resume` (the conversation says when
	 * it does not). `unfollowed`: DevHub resumes no session of this CLI, so
	 * it starts afresh.
	 */
	readonly conversation: "carried" | "none" | "acp" | "unfollowed";
	/** The model it starts on (Claude only): the new profile's. */
	readonly model?: string;
	/** A model chosen for it before (`--model`), not carried over. */
	readonly dropped?: string;
}

/**
 * The Workspaces' group chats (`main/group/groupService.ts`,
 * `docs/group-chat.md`), as `group ask`, `group show` and `agent send`
 * reach them.
 */
export interface TellGroupPorts {
	/** `group ask` from `callerId`: the answer, one line per handle. Throws its refusal. */
	ask(callerId: string | undefined, handles: readonly string[]): string;
	/** Why `callerId` may not `agent send` to `targetId` (both of one group); undefined: it may. */
	sendRefusal(
		callerId: string | undefined,
		targetId: string,
	): string | undefined;
	/** The group of `workspaceId`, as its tab has it. */
	show(workspaceId: string): GroupWire;
}

export interface TellPorts {
	workspaces(): readonly TellWorkspace[];
	/** The Workspaces' group chats. */
	readonly group: TellGroupPorts;
	/** The Orchestrator row: board, escalations, events. */
	readonly orchestrator: TellOrchestratorPorts;
	/** The agent profiles, in the agent picker's order: the first is the default. */
	profiles(): readonly TellProfile[];
	/**
	 * Why `profileId` cannot start an agent in `workspaceId` (or on this Mac,
	 * without one) — its program is not found there — or undefined when it can.
	 */
	profileProblem(
		profileId: string,
		workspaceId: string | undefined,
	): Promise<string | undefined>;
	/** The /devhub skill's SKILL.md, for this DevHub's launcher, and the launcher. */
	/** The /devhub skill, or the on-demand one `name` beside it. */
	skill(name?: string): { readonly text: string; readonly cli: string };
	/** The /devhub-orchestrator skill's SKILL.md, the launcher it names, and where it is. */
	orchestratorSkill(): {
		readonly text: string;
		readonly cli: string;
		readonly skillFile: string;
	};
	/** The /devhub-config skill's SKILL.md (`agent/configSkill.ts`), the launcher it names, and where it is. */
	configSkill(): {
		readonly text: string;
		readonly cli: string;
		readonly skillFile: string;
	};
	/** The settings file DevHub reads (`settings check` without `--file`). */
	settingsFile(): string;
	/** The settings tree's person layer DevHub reads, beside `settingsFile`. */
	editorSettingsFile(): string;
	/**
	 * What the settings tree's merge holds a file to but trust (the declared
	 * types, the person-only keys): the one DevHub reads with, so `settings
	 * check` says what a read would.
	 */
	settingsRules(): Omit<TreeRules, "trusted">;
	/**
	 * A Workspace's settings tree, read as its hosts read it with nothing
	 * done (nothing said or told): what of it could not be taken (`settings
	 * check --workspace`).
	 */
	workspaceSettingsProblems(
		workspace: string,
	): Promise<readonly SettingsProblem[]>;
	/** The enabled Issue actions, in Assign Issue's order. */
	issueActions(): readonly TellIssueAction[];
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
		machine: string,
		worktree: string | undefined,
		opener: WorkspaceOpener,
		folderName?: string,
	): Promise<string>;
	/**
	 * Whether the open Workspace's folder is a clone's main checkout, asked
	 * of git on the Workspace's own machine now (`readCheckout`): `unknown`,
	 * with git's reason, when git did not answer.
	 */
	checkoutOf(workspaceId: string): Promise<CheckoutAnswer>;
	/** The same, of a folder no Workspace has open, on `machine`. */
	checkoutAt(root: string, machine: string): Promise<CheckoutAnswer>;
	/**
	 * Start an Agent; answers its id once it is running. `model`: over the
	 * profile's own. `name`: the name it starts with, as a person's — what
	 * its trust question, asked before it is in the model, calls it.
	 */
	createAgent(
		workspaceId: string,
		profileId: string,
		model?: string,
		name?: string,
		/** What its session is for (`DEVHUB_CONTEXT`); absent: nothing in particular. */
		context?: SessionContext,
	): Promise<string>;
	/**
	 * The Agents whose launch waits on the person's trust answer now
	 * (`trustBroker.ts`): not yet in the model, so not in `agent list`.
	 */
	startsAwaitingTrust(): readonly {
		readonly workspaceId: string;
		readonly agentId: string;
		readonly profileId: string;
		readonly name: string | undefined;
	}[];
	renameAgent(agentId: string, name: string): Promise<void>;
	/** Back to the label DevHub gives it (`reset_agent_name`). */
	resetAgentName(agentId: string): Promise<void>;
	/**
	 * Put an agent under the orchestrator's management; its workspace is too
	 * (`AppModel.setAgentManaged`).
	 */
	manageAgent(agentId: string): Promise<void>;
	/** Put a workspace under the orchestrator's management (`AppModel.setWorkspaceManaged`). */
	manageWorkspace(workspaceId: string): Promise<void>;
	/** Set (or, with undefined, remove) one of an agent's own pairs. */
	setAgentMeta(
		agentId: string,
		key: string,
		value: string | undefined,
	): Promise<void>;
	/**
	 * Queue words for an Agent: sent once it is idle, through the same queue
	 * DevHub's own injections go through. The one way to reach a terminal Agent.
	 * With `interrupts` they are not waited for: the turn is interrupted and
	 * the words typed.
	 */
	queueText(
		agentId: string,
		text: string,
		interrupts?: boolean,
		/** The person's pictures (`personPictures.ts`): its image blocks. */
		pictures?: readonly string[],
	): void;
	/**
	 * The first half of `issue assign`: the clone, the fetch and the
	 * branch's folder, settled when the command is typed — whether or not a
	 * slot is free. A wrong argument is refused here, not when the start runs.
	 */
	prepareIssue(request: IssueAssignRequest): Promise<PreparedIssue>;
	/** The second half: open the prepared folder and start the agent in it. */
	assignIssue(
		request: IssueAssignRequest,
		prepared: PreparedIssue,
		/** As `createAgent`'s. */
		context?: SessionContext,
	): Promise<{
		readonly workspaceId: string;
		readonly agentId: string | undefined;
		/**
		 * What became of the fetch `origin` got first: `on-disk` when it failed
		 * and `--offline` went on anyway (or there is no `origin`); absent when
		 * nothing was fetched — the clone as it stands.
		 */
		readonly origin?: "fetched" | "on-disk";
	}>;
	/** A GUI Agent's conversation; undefined for a terminal Agent. */
	conversation(agentId: string): Promise<TellConversation | undefined>;
	commands(): readonly {
		readonly id: string;
		readonly label: string;
		readonly category: string;
		readonly available: boolean;
	}[];
	/** Run a command the way the command line does; false if it had nothing to do. */
	runCommand(id: string): boolean;
	focusWorkspace(workspaceId: string): Promise<void>;
	focusAgent(agentId: string): Promise<void>;
	/**
	 * What is at `path` on `machine` (`local`, `ssh:<host>`): a `devhub:file`
	 * link must name a file. Absent: not checked (the window checks it again
	 * when the link is followed).
	 */
	fileKind?(
		machine: string,
		path: string,
	): Promise<"file" | "directory" | "absent">;
	/** The agent running `session` (an id, or a unique prefix of one), if one is. */
	sessionAgent?(session: string): Promise<string | undefined>;
	notify(text: string): void;
	/** The last keys and where each went, every process's ring merged. */
	keyTrace?(): Promise<string>;
	/** The perf record, the window's and main's (`model/perfRecord.ts`), as text. */
	perfReport?(): Promise<string>;
	/** Main's CPU profile for `seconds`, written to a file (`diagnostics/cpuProfile.ts`); its path. */
	cpuProfile?(seconds: number): Promise<{ path: string; samples: number }>;
	/**
	 * The Sidebar's usage readout as it stands, each window with when it was
	 * last seen (`usageLimits.ts`). Reads nothing from a CLI.
	 */
	usage(): UsageReport;
	/** DevHub's secret store (`main/secrets/secretStore.ts`); absent: none here. */
	readonly secrets?: Pick<SecretStore, "label" | "set" | "list" | "delete">;
	/** Every reference the settings make, with where (`secretReferencesOf`). */
	secretRefs?(): readonly {
		readonly ref: string;
		readonly paths: readonly string[];
	}[];
	/** `secrets migrate` (`main/secrets/migrate.ts`), the settings reloaded after. */
	migrateSecrets?(): Promise<MigrationReport>;
	/**
	 * Logins an Agent's browser fills (`main/secrets/credentials.ts`): the
	 * person's entries, approvals from a terminal and the fills' log.
	 */
	readonly credentials?: Credentials;
	/**
	 * The machine a caller runs on (`runtimeById`), for `secrets exec`'s
	 * program; absent: no program is run here.
	 */
	machine?(id: string): Pick<Runtime, "exec" | "where">;
	/**
	 * ssh's askpass (`main/secrets/ssh/sshSecrets.ts`), for `secrets
	 * askpass`; absent: no ssh question is answered here.
	 */
	readonly ssh?: Pick<SshSecrets, "askpass">;
	/** The extensions (`main/extensions/service.ts`); absent: none here. */
	readonly extensions?: {
		status(updates: UpdateAsk): Promise<readonly ExtensionStatusWire[]>;
		/** Whether the lock held one; the broker is told. */
		forget(repository: string): boolean;
	};
	/**
	 * A secret was stored or deleted: whatever reads a key from the store
	 * (the key probe, the API spend, the Usage readout, Settings) looks again
	 * now rather than at its next round.
	 */
	secretsChanged?(ref: string): void;
	/**
	 * Main's redaction set (`model/redactions.ts`): every secret value DevHub
	 * resolved, masked in each answer and error before it leaves (`run`).
	 */
	readonly redactions?: Redactions;
	/**
	 * Who used how many tokens (`main/tokenUsage/`), after a reading of the
	 * transcripts — SSH hosts' included, read now.
	 */
	tokens?(query: TokenQueryWire): Promise<TokenReportWire>;
	/**
	 * `pane` and `term` (`main/pane/paneService.ts`): a line's words, run for
	 * the caller as the `:` line and key bindings run them.
	 */
	readonly panes?: {
		run(
			name: PaneCommandName,
			words: readonly string[],
			caller: PaneCaller,
		): Promise<TellAnswer>;
	};
	/** The Workspaces' browsers (`main/browser/`); absent where none runs. */
	readonly browser?: {
		run(
			agentId: string,
			command: BrowserCommand,
			caller: {
				readonly local: boolean;
				readonly cwd: string;
				readonly gone?: AbortSignal;
			},
		): Promise<TellAnswer>;
		/** An Agent's grants, the browser's and the others (`BrowserHost.grants`). */
		grants(agentId: string): readonly AgentGrant[];
		setGrant(agentId: string, grant: AgentGrant, on: boolean): void;
	};
	/** A Workspace's terminal access (`TerminalAccessStore`). */
	readonly terminalAccess: {
		access(workspaceId: string): TerminalAccess;
		set(workspaceId: string, access: TerminalAccess): void;
	};
	/**
	 * Stop Agent, as its row does (`stop_agent`, or `retry_stop_agent` after a
	 * failed one), with the confirmation the window would draw taken as given:
	 * the command is the decision. Refused where the window refuses.
	 */
	stopAgent(agentId: string): Promise<TellStopped>;
	/** Restart Session, as the row menu does (`restart_agent`), likewise. */
	restartAgent(agentId: string): Promise<{ readonly busy: boolean }>;
	/**
	 * The switch of profile, likewise: Restart Session from another profile
	 * of the agent's CLI (`restart_agent` with a profile), on the same
	 * session, the agent and its pane kept. Refused, in the person's words,
	 * before anything is touched: no such profile, another CLI's (a new
	 * agent is the way there), a session the profile's CLI does not keep.
	 */
	switchProfile(
		agentId: string,
		profileId: string,
	): Promise<{ readonly busy: boolean } & TellSwitchedProfile>;
	/**
	 * Close Workspace, as the window does (`tell/windowActs.ts`): every
	 * question its sheets ask answered by `answers`, or nothing done and the
	 * open ones answered back. Never draws a sheet or moves the selection
	 * itself; the model's own rule picks the next row when it was selected.
	 */
	closeWorkspace(
		workspaceId: string,
		answers: TellCloseAnswers,
	): Promise<TellClosed>;
	/** The agent picker's earlier sessions of a profile, for a Workspace. */
	pastSessions(
		workspaceId: string,
		profileId: string,
	): Promise<readonly TellPastSession[]>;
	/**
	 * Go on with one in a new GUI Agent, as the picker does: here, or in its
	 * own worktree (opened, or checked out again). Answers the new Agent's id.
	 */
	resumeSession(
		workspaceId: string,
		profileId: string,
		session: TellPastSession,
		/** Absent: the model the session ran on, else the profile's. */
		model?: StartModel,
		/** As `createAgent`'s. */
		context?: SessionContext,
	): Promise<string>;
	/**
	 * The agent picker's listing for `folder` on `machine`, whether or not a
	 * Workspace has it open (`here`), or every folder's sessions as the CLIs
	 * keep them, newest first and bounded by each listing (`everywhere`).
	 */
	pastSessionsIn(
		folder: string,
		machine: string,
		profileId: string,
		scope: "here" | "everywhere",
	): Promise<readonly TellPastSession[]>;
	/**
	 * Whether `profileId`'s CLI still keeps `session`, which ran in `folder`
	 * on `machine`: asked of the CLI's store by the id (`sessionPresent`),
	 * whatever a listing of the newest would show.
	 */
	sessionPresent(
		folder: string,
		machine: string,
		profileId: string,
		session: string,
	): Promise<boolean>;
	/**
	 * The model a session goes on on once it is switched to `profileId`
	 * (resumed under a profile other than the one it ran as): the profile's
	 * own `--model`, else `[agents.claude]`'s. A resumed Claude session
	 * keeps its transcript's model unless one is named, so it is named.
	 * Undefined for another CLI's profile: DevHub names no model there.
	 */
	switchedModel(profileId: string): string | undefined;
	/**
	 * What DevHub keeps of `session` of `profileId`'s CLI
	 * (`session-meta.json`, and the open Agent running it now, if one is).
	 */
	knownSession(
		profileId: string,
		session: string,
	): {
		readonly meta?: Readonly<Record<string, string>>;
		readonly managed?: boolean;
		readonly model?: string;
		readonly liveAgentId?: string;
	};
	/**
	 * Go on with one in `folder`, opened as a Workspace if it is not open —
	 * in the Sidebar, unselected, nothing focused — or, for a session of
	 * another worktree (`session.worktree`), in that worktree of the clone at
	 * `folder`, opened or checked out again as the picker does.
	 */
	resumeSessionIn(
		folder: string,
		machine: string,
		profileId: string,
		session: TellPastSession,
		/** As `resumeSession`'s. */
		model?: StartModel,
		/** As `createAgent`'s. */
		context?: SessionContext,
	): Promise<string>;
	/** What `path` is on `machine`: a folder, a file, or nothing. */
	pathKind(
		path: string,
		machine: string,
	): Promise<"directory" | "file" | "absent">;
	/**
	 * The worktree DevHub removed that `folder` is (or is in) on `machine`,
	 * and the clone it was of (`model/removedWorktrees.ts`); undefined when
	 * DevHub removed none there.
	 */
	removedWorktree(
		folder: string,
		machine: string,
	): { readonly clone: string; readonly worktree: string } | undefined;
	/**
	 * Set (or, with undefined, remove) one pair of a session no agent runs
	 * now, checked as an agent's are (`model/sessionMeta.ts`); answers its
	 * pairs. Refused for a session an agent runs: that is `agent meta`'s.
	 */
	setSessionMeta(
		profileId: string,
		session: string,
		key: string,
		value: string | undefined,
	): Promise<Readonly<Record<string, string>>>;
}

/**
 * The orchestrator's request for `escalation new`'s `request`: every field
 * as the tell service gave it — a field added here reaches the store with
 * nothing else to change — with its attachments drawn into `markdown` by
 * the caller (statiolake/project-items#168: a port that listed the fields
 * by hand left a suppress_event's `--event` and `--pr` out).
 */
export function escalationRequest(
	request: TellNewEscalation,
	markdown: string,
): NewEscalation & {
	readonly raisedBy?: string;
	readonly visual?: VisualRule;
} {
	const { attachments: _attachments, ...rest } = request;
	void _attachments;
	return { ...rest, markdown };
}

/** A new escalation, as `escalation new` asks for one. */
export interface TellNewEscalation {
	readonly taskId: number;
	/** The agent that ran `escalation new`: what it was raised in is found from it. */
	readonly raisedBy?: string;
	readonly title: string;
	readonly markdown: string;
	/** What it is, named by what it carries (`askedKind`). */
	readonly kind: AskedKind;
	/** `--step S`: an approval's workflow step. */
	readonly step?: string;
	/** `--event E [--pr URL]`: a suppress_event's event and its subject. */
	readonly suppress?: EventSuppression;
	readonly options?: readonly string[];
	/** Who raised it: a member, else the leader (or an outside caller). */
	readonly origin: "member" | "leader";
	readonly links: readonly string[];
	/** What each link is, by the link as checked. */
	readonly linkLabels?: Readonly<Record<string, string>>;
	/** `--attach`: each placed in the body by its file name (`model/escalationVisuals.ts`). */
	readonly attachments?: readonly AttachmentFile[];
	/** The body's rule on a visual (`OrchestratorService.raise`). */
	readonly visual?: VisualRule;
	/** `--agent`: the contact agent, by full id. */
	readonly agentId?: string;
	/** What the CLI noticed taking it (`Escalation.checks`): a `--link` left out. */
	readonly checks?: readonly string[];
}

/**
 * A leader proxy turn's release of a member's escalation (`escalation
 * screen N release`); its `answer` goes through `answerFor`.
 */
export interface TellScreenVerdict {
	readonly verdict: "release";
	readonly by: string;
	readonly reason: string;
}

/** A new task, as `task new` (or `issue assign`) asks for one. */
export interface TellNewTask {
	readonly title: string;
	/** Its controlling Issue (`Task.issue`): given now or never. */
	readonly issue?: string;
	readonly after?: readonly NodeRef[];
	readonly before?: readonly NodeRef[];
	readonly deadline?: number;
	readonly estimate?: "S" | "M" | "L";
	readonly scope?: readonly string[];
	/** Its priority; absent: below the lowest open task. */
	readonly priority?: PriorityPlace;
	/** `--ephemeral`: a custom timer's scratch task. */
	readonly ephemeral?: true;
	/** A request's tracking task (`Task.tracking`): made by `escalation new`. */
	readonly tracking?: true;
}

/** A gate, as `task gate new` asks for one. */
export interface TellNewGate {
	readonly conditions: readonly GateCondition[];
	readonly by: Satisfier | undefined;
	readonly before: readonly NodeRef[];
	readonly after?: readonly NodeRef[];
	readonly note?: string;
	readonly expectMs?: number;
	readonly expectAt?: number;
}

/**
 * The Orchestrator row, as far as a command line reaches into it.
 *
 * The person answers an escalation in DevHub's window
 * (`OrchestratorActionsBridge.answerEscalation`). A command answers one only
 * for the person, as DevHub's leader turn or router (`answerFor`): refused by
 * rule for what stays with the person — irreversible, a review, a request
 * for a secret, DevHub's own question (`leaderTurnAnswerRefusal`).
 */
export interface TellOrchestratorPorts {
	/** The board, as the Orchestrator screen draws it. */
	board(): OrchestratorBoardWire;
	/**
	 * Whether `agentId` is a fork DevHub made of the orchestrator's session
	 * for one delivery (`orchestrator/forks.ts`): it acts for the
	 * orchestrator. Absent: none is.
	 */
	isFork?(agentId: string): boolean;
	/**
	 * A leader turn changed something about these subjects: what still waits
	 * about them, queued before, is dropped at dequeue. Absent: nothing.
	 */
	leaderTurnActed?(acts: {
		readonly tasks?: readonly number[];
		readonly escalations?: readonly number[];
		readonly agents?: readonly string[];
	}): void;
	/** A running handler's context, from its delivery (`sessionContext.ts`). */
	forkContext?(agentId: string): SessionContext | undefined;
	/** The tasks the store holds: the open ones (DevHub keeps no other). */
	tasks(): readonly TaskWire[];
	/**
	 * `madeIn`: the leader turn making it (its delivery key, or `router`): the
	 * task is that leader turn's until its pass ends (never nagged meanwhile).
	 */
	newTask(request: TellNewTask, madeIn?: string): TaskWire;
	/** The router's context: its turn on a `timer.elapsed` says `timer`. */
	routerContext?(): SessionContext;
	editTask(
		id: number,
		edit: {
			readonly title?: string;
			readonly estimate?: "S" | "M" | "L";
			readonly scope?: readonly string[];
		},
	): TaskWire;
	/** Its own deadline set now, or taken away (`undefined`). */
	setDeadline(id: number, at: number | undefined): TaskWire;
	/**
	 * The graph edited as one change: `remove` taken out, `add` (`to` after
	 * `from`) put in, checked as a whole and written at once.
	 */
	editEdges(change: {
		readonly add: readonly { readonly from: NodeRef; readonly to: NodeRef }[];
		readonly remove: readonly {
			readonly from: NodeRef;
			readonly to: NodeRef;
		}[];
	}): void;
	newGate(request: TellNewGate): GateWire;
	/**
	 * `fn` (plan edits) run as a check: refused as it would be, nothing
	 * written (`TaskStore.dryRun`). Whether it would have written.
	 */
	dryRun?(fn: () => void): boolean;
	/**
	 * The cards an operation needs, read from GitHub first when unread, or
	 * all of them when `fresh` (`OrchestratorService.readCards`); throws the
	 * reason when one cannot be read (raised as a DevHub problem). Absent:
	 * nothing read.
	 */
	readCards?(request: {
		readonly operation: string;
		readonly tasks?: readonly number[];
		readonly links?: readonly string[];
		readonly fresh?: true;
		readonly tolerate?: true;
	}): Promise<readonly { readonly url: string; readonly reason: string }[]>;
	/** A card's state as last read (`readCards` reads it); undefined: unread. */
	cardState(url: string): "open" | "closed" | "merged" | undefined;
	passGate(id: number, note: string | undefined): GateWire;
	editGate(
		id: number,
		edit: {
			readonly until?: readonly GateCondition[];
			readonly by?: Satisfier;
			readonly note?: string;
			readonly expectMs?: number;
			readonly expectAt?: number;
		},
	): GateWire;
	/**
	 * Why a task as `task new` would make it (or `task edit --scope` leave
	 * it) cannot be in the plan: an unordered scope overlap.
	 */
	placementProblem(request: {
		readonly id?: number;
		readonly title?: string;
		readonly scope?: readonly string[];
		readonly after?: readonly NodeRef[];
		readonly before?: readonly NodeRef[];
	}): string | undefined;
	/** Set every open task's priority, in descending order. */
	setPriorityOrder(order: readonly number[]): void;
	/**
	 * `run_background` (`OrchestratorService.runBackground`): a start of
	 * task `task` (`agent new --task`, `issue assign --task`, `agent resume`
	 * with a prompt), accepted at once and carried out when the members'
	 * limit allows. The task is 処理中 from now on, whether it waited or not.
	 * Absent: the start runs inline (tests of the CLI alone).
	 */
	runBackground?(task: number, start: StartCommand): void;
	/**
	 * The leader's words for task `task`'s member (`Task.instruction`): the
	 * loop sends them into its conversation, even while it works. Returns
	 * the loop's reach of the member (`LoopMember`): the words are kept on
	 * the task whatever it is, and wait while it is not live.
	 */
	instructMember?(task: number, text: string): LoopMember;
	/**
	 * Which open task holds agent `agentId` now, and how (`holderOf`): its
	 * member, or a terminal bound to it. One reading with the loop's.
	 */
	taskHeldBy(
		agentId: string,
	): { readonly task: number; readonly as: "member" | "terminal" } | undefined;
	/** `task gate wait`: checked, not met yet — what was checked. */
	waitGate(id: number, note: string): GateWire;
	removeGate(id: number): void;
	/** `task link T <pr>`: a pull request of T's work, on its record (`OrchestratorService.linkPull`). */
	linkPull(id: number, pull: string): TaskWire;
	/** `task unlink T <pr>`: taken off it (`OrchestratorService.unlinkPull`). */
	unlinkPull(id: number, pull: string): TaskWire;
	/** Bound (by full id) as `role`: each leaves the other open task it was on. */
	bindTask(id: number, agentIds: readonly string[], role: TaskRole): TaskWire;
	/**
	 * `agentId` going on with the conversation of task `id`'s agent `was`
	 * (`OrchestratorService.succeedTaskAgent`): in its entry's place, its
	 * role kept.
	 */
	succeedTaskAgent(id: number, was: string, agentId: string): TaskWire;
	/** `task primary T <agent>` (`OrchestratorService.choosePrimary`). */
	choosePrimary(id: number, agentId: string): TaskWire;
	unbindTask(id: number, agentId: string): TaskWire;
	/**
	 * A start of an agent for `task` begins (`OrchestratorService.beginStart`):
	 * the agent it makes is read as the task's until the returned function
	 * ends it, so it is never untasked between its creation and its bind.
	 */
	beginStart?(task: number | undefined): () => void;
	/** What met gate `id`, when it was met and deleted; else undefined. */
	gateMetHow?(id: number): string | undefined;
	/**
	 * The closed one of `kind` numbered `id`, from the archive
	 * (`model/archive.ts`, statiolake/project-items#207): what it was;
	 * undefined when there is none.
	 */
	closed?(kind: Closed["kind"], id: number): Closed | undefined;
	/**
	 * `task done`: the work declared done — the task's `done` escalation
	 * raised (`escalation`), or an ephemeral or tracking task closed at once
	 * (`closed`); refused where its workflow does not allow it.
	 */
	finishTask(
		id: number,
		report: {
			readonly title?: string;
			readonly markdown: string;
			readonly links: readonly string[];
			readonly linkLabels?: Readonly<Record<string, string>>;
			readonly attachments?: readonly AttachmentFile[];
			readonly agentId?: string;
			/** `--agent`: the contact named (`OrchestratorService.finishTask`). */
			readonly contact?: string;
			readonly raisedBy?: string;
			/** The report's rule on a visual, where it raises one (`OrchestratorService.raise`). */
			readonly visual?: VisualRule;
		},
	): Promise<
		| {
				readonly closed: TaskWire;
				readonly escalation?: undefined;
				/** Closed unconfirmed in this workflow state (`Project の「name」`), by its `done`. */
				readonly unconfirmed?: {
					readonly state: string;
					readonly done: "self" | "auto";
				};
		  }
		| {
				readonly escalation: EscalationWire;
				readonly closed?: undefined;
				/** What the master is told of its workflow state, at the report's head. */
				readonly note?: string;
		  }
		| {
				/** Nothing done: the task is done already, or being cleaned up. */
				readonly already: "done" | "ending";
				readonly escalation?: undefined;
				readonly closed?: undefined;
		  }
	>;
	enterWorkflow?(id: number, state?: string, project?: string): Promise<string>;
	/**
	 * `task drop`: gives up a task, whatever its cards (the leader's: the
	 * main leader or a fork). Nothing may be running; its agents are
	 * stopped and its worktrees removed.
	 */
	/** The cleanup's steps (`finishTaskWork`); none when nothing puts work away. */
	dropTask(id: number): Promise<{ readonly steps?: readonly string[] }>;
	/**
	 * `task cleanup`: the close or drop held at the task's worktrees'
	 * leftovers run again, what is left discarded with `discard`; settles
	 * with what it was (完了 or 外す), throws while work is left.
	 */
	cleanupTask(id: number, discard: boolean): Promise<"完了" | "外す">;
	/** Every escalation the store holds: drafts, the pending, the last closed. */
	escalations(): readonly EscalationWire[];
	raise(request: TellNewEscalation): EscalationWire;
	/**
	 * Words for the leader about a task, in a turn of their own
	 * (`OrchestratorService.tellLeader`): a member's act outside its lane,
	 * or its request of the leader.
	 */
	tellLeader(taskId: number, text: string): void;
	/**
	 * `trouble "…" [--blocking]`: an agent's trouble, checked against the
	 * open ones first (`OrchestratorService.raiseTrouble`): filed, or not
	 * filed as the same defect as an open one.
	 */
	raiseTrouble(request: {
		readonly taskId: number;
		readonly blocking: boolean;
		readonly title: string;
		readonly markdown: string;
		readonly agentId?: string;
	}): Promise<
		| { readonly kind: "raised"; readonly report: Trouble }
		| { readonly kind: "same"; readonly report: Trouble }
	>;
	/** `trouble separate N`: a blocking report moved to a task of its own. */
	separateTrouble(
		id: number,
		moved: { readonly by: string; readonly reason?: string },
	): Trouble;
	/** `trouble resolve N`: an agent's report settled by the leader's review (`OrchestratorService.resolveTrouble`). */
	resolveTrouble(id: number, by: string, reason: string): Trouble;
	/** `trouble pass N`: an agent's report raised to the master by the leader's review (`OrchestratorService.passTrouble`). */
	passTrouble(id: number, by: string, reason: string): Trouble;
	/** `trouble edit N`: an open report's words revised, by anyone (`OrchestratorService.reviseTrouble`). */
	reviseTrouble(
		id: number,
		change: { readonly title?: string; readonly markdown?: string },
		by: string,
	): Trouble;
	/** `escalation reraise N`: a withdrawn one raised again (`OrchestratorService.reraiseEscalation`). */
	reraiseEscalation(id: number, raisedBy: string | undefined): EscalationWire;
	/**
	 * `escalation edit ID`: `--agent A`, its contact agent (full id);
	 * `--title`, `--body`, the draft amended by its raiser `by`.
	 */
	editEscalation(
		id: number,
		change: Omit<WordsChanges, "noVisualAppropriate"> & {
			readonly agentId?: string;
			/** `--attach`, with `--body`: placed in the new body by their file names. */
			readonly attachments?: readonly AttachmentFile[];
			/** The new body's rule on a visual (`OrchestratorService.raise`). */
			readonly visual?: VisualRule;
		},
		by: string | undefined,
	): EscalationWire;
	withdraw(id: number, note: string | undefined): EscalationWire;
	/**
	 * `memory edit|forget`: the leader's memory as `text` (a line each), made
	 * on the list whose digest was `digest` (`OrchestratorService.editMemory`,
	 * the person's own save): refused in words when it changed meanwhile or
	 * does not fit. `by`: who, for the log.
	 */
	editMemory(text: string, digest: string, by: string): void;
	/** `agent forward A REQUEST`: a member's question onto the board. */
	forwardQuestion(
		agentId: string,
		request: string,
		note: string | undefined,
	): EscalationWire;
	/** `escalation screen ID release`: the leader's proxy turn releases a member's escalation. */
	screen(id: number, verdict: TellScreenVerdict): EscalationWire;
	/**
	 * A named wrong turn chosen (`model/decoys.ts`): logged and counted by
	 * the role that chose it; its answer, to refuse with.
	 */
	decoy(
		name: DecoyName,
		role: string,
		values: Readonly<Record<string, string>>,
	): string;
	/** How often each decoy was chosen, by role (`decoy by role` → count). */
	decoyCounts(): DecoyCounts;
	/**
	 * `escalation screen ID answer --text … --reason …`: the screening
	 * leader turn settles a member's escalation itself
	 * (`OrchestratorService.answerFor`). Absent: no command answers.
	 */
	answerFor?(
		id: number,
		markdown: string,
		by: {
			readonly agentId: string;
			readonly reason: string;
			/** `--text`: the leader's words for the member. */
			readonly text?: string;
		},
	): Promise<{
		readonly escalation: EscalationWire;
		readonly outcome: string;
		readonly stale?: readonly string[];
	}>;
	/**
	 * The orchestrator has been shown escalation `id` with its answer
	 * (`escalation show`, `task show`): `agent wait --any` stops owing it.
	 */
	acknowledge?(id: number): void;
	/** `[orchestrator] root`, for a refusal that names it. */
	configuredRoot(): string | undefined;
	start(request: {
		readonly root: string;
		readonly prompt: string | undefined;
	}): Promise<string>;
	/** Mode off. */
	pause(): void;
	/** Mode full: what stands is said by the pass the change runs. */
	resume(): void;
	/** The mode, and the window that made it saving when that was automatic. */
	mode(): {
		readonly mode: "full" | "saving" | "off";
		readonly auto?: {
			readonly cli: string;
			readonly window: string;
			readonly usedPercent: number;
			readonly threshold: number;
			readonly resetsAt?: number;
		};
	};
	/** The person chooses a mode. Nothing was held: nothing is released. */
	setMode(mode: "full" | "saving" | "off"): void;
	/** 「一括再確認」 (`OrchestratorService.recheck`). */
	recheck(): {
		readonly withdrawn: readonly number[];
		readonly reviewed: boolean;
	};
	/** When the last plan review went, and the next is due. */
	planReview(): { readonly lastAt?: number; readonly nextAt?: number };
	/** The last `last` events, oldest first, each with what came of it. */
	events(last: number): readonly TellEventEntry[];
	/** The forks: waiting, running, the last few that ended. */
	forks(): readonly OrchestratorForkWire[];
	/** Drop a waiting delivery (or a failed one held); refused with why. */
	dropFork(key: string, words: boolean): void;
	/** `orchestrator forks stop`: a running handler stopped; whether one was. */
	stopFork?(key: string): boolean;
	/** Every waiting delivery but the person's own words: their keys. */
	dropWaitingForks(): readonly string[];
	/**
	 * A script's `custom.*` line: delivered now, or kept until it can go
	 * (`OrchestratorService.emit`); refused (thrown) when it never would.
	 */
	emit(
		type: string,
		text: string,
	): {
		readonly type: string;
		readonly line: string;
		readonly fate: "delivered" | "kept";
		readonly reason?: "off" | "no orchestrator";
	};
	timers(): readonly TellTimer[];
	/** Show the Orchestrator screen: the one focus this family has. */
	focus(): Promise<void>;
	/** How an agent stands against the invariant (`orchestrator/invariant.ts`). */
	standing(agentId: string): TellStanding | undefined;
	/**
	 * `status`: one subject's whole state now — a task, an item (URL or
	 * `owner/repo#N`) or an agent. Undefined when DevHub has not read it.
	 */
	status(
		target:
			| { readonly task: number }
			| { readonly item: string }
			| { readonly agentId: string },
	): SubjectStatus | undefined;
	/**
	 * The bound agent `agent resume <task|agent>` names: the task's latest,
	 * or a task's agent by id or name; undefined when the text names
	 * neither (a session id).
	 */
	resumeTarget?(text: string): TellResumeTarget | undefined;
	/**
	 * A resume found that the CLI no longer keeps `session`, the stopped
	 * agent `agentId`'s: its record says so (`TaskAgent.sessionGone`), and
	 * the board's pill stops offering it.
	 */
	sessionGone?(agentId: string, session: string): void;
	/**
	 * A resume found what the stopped agent `agentId`'s folder `folder` is:
	 * a file or of no one clone (`gone`), or one that serves (undefined). Its
	 * record says so (`TaskAgent.folderGone`), and the board's pill follows.
	 */
	folderGone?(
		agentId: string,
		folder: string,
		gone: FolderObstacle | undefined,
	): void;
	/**
	 * The agent `%T` names (its primary, `primaryOf`); `liveOnly`: only
	 * when it is open now. Undefined: none.
	 */
	pickAgent?(taskId: number, liveOnly: boolean): TaskAgentPick | undefined;
}

export interface TellResumeTarget {
	readonly task: TaskWire;
	readonly agent: TaskAgent;
	/** The agent running that conversation now. */
	readonly live?: string;
	/** `%T`'s primary, and the task's others. */
	readonly pick?: TaskAgentPick;
}

/** An agent's standing against the invariant, as `agent show` reads it. */
export interface TellStanding {
	readonly settled: boolean;
	/** The clause it fails itself (a managed agent with no task: `no_task`). */
	readonly breach?: Breach;
	/** The open task it is bound to. */
	readonly task?: number;
	/** That task's clause, when the task needs action. */
	readonly taskBreach?: Breach;
}

/** One event in the orchestrator's log (`orchestrator events`). */
export interface TellEventEntry {
	readonly seq: number;
	/** ms since the epoch. */
	readonly at: number;
	readonly type: string;
	/** delivered, filtered, dropped-stale, dropped. */
	readonly fate: string;
	/** Why it was dropped (`off`) or dropped-stale. */
	readonly reason?: string;
	/** What `{EVENT}` holds for it. */
	readonly line: string;
	/** The event's fields, as `{EVENT_JSON}` carries them. */
	readonly event: Record<string, unknown>;
}

export interface TellTimer {
	readonly name: string;
	readonly interval: string;
	readonly source: "settings";
	/** ms since the epoch. */
	readonly nextAt: number;
}

/** Which Agent is asking, from its pane's `DEVHUB_ORIGIN`. */
export interface TellCaller {
	readonly machine: string;
	readonly agentId: string | undefined;
	readonly workspaceId: string | undefined;
	/**
	 * Not a DevHub pane: a process DevHub did not start (Claude Desktop, a
	 * script, a login shell), known at most by `DEVHUB_MACHINE`. It has no
	 * workspace and no agent, and is credited by its `--as` label.
	 */
	readonly paneless?: true;
	/** `--as NAME`: what an outside caller is called, here and in answers. */
	readonly label?: string;
	/**
	 * Its session's `DEVHUB_CONTEXT`, read: the start-time hint of what it
	 * is for. The live state wins over it (`TellService.sessionContext`).
	 */
	readonly context?: SessionContext;
	/**
	 * Aborts when the asking command goes away before its answer
	 * (interrupted, killed, its connection closed): what waits for it — a
	 * `browser ask` — is withdrawn.
	 */
	readonly gone?: AbortSignal;
}

/** The verbs that act on an agent: refused to the orchestrator in direct talk. */
const DIRECT_GUARDED: ReadonlySet<TellCommand["verb"]> = new Set([
	"agent-send",
	"agent-interrupt",
	"agent-goal",
	"agent-answer",
	"agent-stop",
	"agent-restart",
	"agent-resume",
	"agent-rename",
]);

/** What an outside caller with no `--as` is, in `TellMemory` and in answers. */
export const OUTSIDE_LABEL = "external";

/**
 * What DevHub noticed taking an escalation and took it anyway
 * (`Escalation.checks`), said to its raiser after the rest: "" for none.
 */
function checksWords(checks: readonly string[] | undefined): string {
	return checks === undefined || checks.length === 0
		? ""
		: `\n上げましたが、次の点に気づきました (スクリーナーも確かめます):\n${checks.map((one) => `- ${one}`).join("\n")}`;
}

/** How verb `verb` is typed (`VerbCard.spelled`), or its name when it has no card. */
function spelledVerb(verb: string): string {
	return Object.hasOwn(VERB_CARDS, verb)
		? VERB_CARDS[verb as CardedVerb].spelled
		: verb;
}

export interface TellAnswer {
	readonly message: string;
	readonly data: unknown;
}

export interface TellClock {
	now(): number;
	sleep(ms: number): Promise<void>;
}

const REAL_CLOCK: TellClock = {
	now: () => Date.now(),
	sleep: (ms) =>
		new Promise((resolve) => {
			setTimeout(resolve, ms);
		}),
};

const WAIT_POLL_MS = 500;
/** The CLIs whose sessions DevHub lists and resumes (`resume.ts`). */
const RESUMABLE_KINDS: ReadonlySet<string> = new Set([
	"claude",
	"codex",
	"opencode",
]);
const DEFAULT_READ_LAST = 20;
/** The longest a transcript line gets in text: a tool's output is a summary. */
const LINE_LIMIT = 2000;

/** `<machine>\t<workspace | "scratch">\t<agent | "none">`, as tmux.ts writes it. */
export function callerFromOrigin(
	origin: string | undefined,
): TellCaller | undefined {
	if (origin === undefined) return undefined;
	const [machine, workspace, agent] = origin.split("\t");
	if (machine === undefined || workspace === undefined || agent === undefined)
		return undefined;
	return {
		machine,
		workspaceId: workspace === "scratch" ? undefined : workspace,
		agentId: agent === "none" ? undefined : agent,
	};
}

/**
 * Who is asking, from both things a request can carry: the pane's
 * `DEVHUB_ORIGIN` (machine, workspace, agent) and the shim's `DEVHUB_MACHINE`.
 * The origin wins where it is there; a `devhub` on a host run from somewhere
 * that is not a DevHub pane — an Agent's own subshell that dropped the
 * variable, a script — still says which machine its paths are on.
 */
export function tellCaller(
	origin: string | undefined,
	machine: string | undefined,
	label?: string,
	context?: string,
): TellCaller {
	const fromOrigin = callerFromOrigin(origin);
	if (fromOrigin !== undefined) {
		// A DevHub pane is already somebody: its agent, or its terminal.
		if (label !== undefined)
			throw new Error(
				`--as は DevHub が起動していない呼び出し元のためのものです。ここは DevHub の中 (${fromOrigin.agentId === undefined ? "ターミナル" : `エージェント ${fromOrigin.agentId}`}) なので、--as を外して実行してください。`,
			);
		const hint = parseContext(context);
		return hint === undefined ? fromOrigin : { ...fromOrigin, context: hint };
	}
	// Everybody else: a process DevHub did not start. Its paths are this
	// Mac's unless the shim on a host said otherwise.
	return {
		machine: machine === undefined || machine.length === 0 ? "local" : machine,
		agentId: undefined,
		workspaceId: undefined,
		paneless: true,
		...(label === undefined ? {} : { label }),
	};
}

/** What one caller has read of one Agent: the acknowledgement `wait --any` reads. */
export interface TellSeen {
	/** The last entry `agent read` showed it. */
	readonly cursor: string | undefined;
	/** The open requests it has been shown (`agent read`, `agent requests`). */
	readonly requests: ReadonlySet<string>;
	/** The failure it was shown, as `failureKey` words it. */
	readonly failure: string | undefined;
}

/**
 * What the app keeps between two `--tell` calls; one per app, in memory.
 *
 * - **What each caller has read of each Agent** (`TellSeen`). An orchestrator
 *   loops `wait --any` → `read --since` → `answer`/`send` → `wait --any`, and
 *   something can happen between any two of those calls. So `wait --any` does
 *   not report a change of state, which could come and go between two waits;
 *   it reports what the caller has *not read yet* — output after the last
 *   entry its `agent read` showed it, a request it has not been shown, a
 *   failure it has not been shown — and that stays reported until it is read.
 *   Reading is the one acknowledgement. A caller is its Agent, or the
 *   terminal it runs in.
 * - **Since when each Agent has been in its status**, and when its status or
 *   its activity last changed, as DevHub saw it: the app observes every
 *   snapshot (`observe`), so these are the app's clock, not the CLI's.
 */
export class TellMemory {
	readonly #seen = new Map<string, Map<string, TellSeen>>();
	readonly #times = new Map<
		string,
		{
			status: string;
			since: number;
			activity: string | undefined;
			activityAt: number;
		}
	>();

	observe(
		agents: readonly {
			readonly id: string;
			readonly status: string;
			readonly activity: string | undefined;
		}[],
		now: number,
	): void {
		const live = new Set<string>();
		for (const agent of agents) {
			live.add(agent.id);
			const known = this.#times.get(agent.id);
			if (known === undefined) {
				this.#times.set(agent.id, {
					status: agent.status,
					since: now,
					activity: agent.activity,
					activityAt: now,
				});
				continue;
			}
			if (known.status !== agent.status) {
				known.status = agent.status;
				known.since = now;
				known.activityAt = now;
			}
			if (known.activity !== agent.activity) {
				known.activity = agent.activity;
				known.activityAt = now;
			}
		}
		for (const id of [...this.#times.keys()])
			if (!live.has(id)) this.#times.delete(id);
		for (const seen of this.#seen.values())
			for (const id of [...seen.keys()]) if (!live.has(id)) seen.delete(id);
	}

	/** Since when `agentId` has been in its status, and its last change. */
	times(
		agentId: string,
	): { readonly since: number; readonly activityAt: number } | undefined {
		return this.#times.get(agentId);
	}

	readonly #answers = new Map<string, Set<number>>();

	/** Whether the caller has been shown escalation `id`'s answer. */
	answerSeen(caller: string, id: number): boolean {
		return this.#answers.get(caller)?.has(id) === true;
	}

	/** The caller has been shown escalation `id` (its answer, if it had one). */
	markAnswerSeen(caller: string, id: number): void {
		const ids = this.#answers.get(caller) ?? new Set<number>();
		this.#answers.set(caller, ids);
		ids.add(id);
	}

	seen(caller: string, agentId: string): TellSeen | undefined {
		return this.#seen.get(caller)?.get(agentId);
	}

	/** `caller` has been shown this of `agentId`; what is left out stays as it was. */
	mark(caller: string, agentId: string, seen: Partial<TellSeen>): void {
		const byAgent = this.#seen.get(caller) ?? new Map<string, TellSeen>();
		this.#seen.set(caller, byAgent);
		const before = byAgent.get(agentId);
		byAgent.set(agentId, {
			cursor: "cursor" in seen ? seen.cursor : before?.cursor,
			requests: seen.requests ?? before?.requests ?? new Set(),
			failure: "failure" in seen ? seen.failure : before?.failure,
		});
	}
}

/** Who `TellMemory` keeps a caller's reading under: its Agent, or its terminal. */
export function callerKey(caller: TellCaller | undefined): string {
	if (caller === undefined || caller.paneless === true)
		// One reader per label, wherever it runs: `--as reviewer-bot` twice is
		// the same reader, and every unlabelled outside caller shares one.
		return `outside:${caller?.label ?? OUTSIDE_LABEL}`;
	if (caller.agentId !== undefined) return `agent:${caller.agentId}`;
	return `pane:${caller.machine}:${caller.workspaceId ?? "scratch"}`;
}

/** Output a reader is owed: what the Agent did, not what it was told. */
function isOutput(entry: TranscriptEntry): boolean {
	return entry.kind !== "user" && entry.kind !== "answer";
}

/** The entries after `cursor`; a cursor that is gone (a rewind, a compaction) leaves them all. */
function entriesAfter(
	entries: readonly TranscriptEntry[],
	cursor: string | undefined,
): readonly TranscriptEntry[] {
	if (cursor === undefined) return entries;
	const at = entries.findIndex((entry) => entry.id === cursor);
	return at < 0 ? entries : entries.slice(at + 1);
}

/** An Agent's failure as one key, so "the same failure" is one comparison. */
function failureKey(
	agent: TellAgent,
	conversation: TellConversation | undefined,
): string | undefined {
	const broken = conversation?.failure();
	if (broken !== undefined) return `broken: ${broken}`;
	if (agent.failure === undefined) return undefined;
	return `${agent.failure.code}${agent.failure.detail === undefined ? "" : `: ${agent.failure.detail}`}`;
}

function iso(ms: number | undefined): string | null {
	return ms === undefined ? null : new Date(ms).toISOString();
}

/** `45s`, `12m`, `3h`, `2d`: how long, for a line of text. */
function span(ms: number): string {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 120) return `${String(seconds)}s`;
	if (seconds < 3600) return `${String(Math.round(seconds / 60))}m`;
	if (seconds < 172800) return `${String(Math.round(seconds / 3600))}h`;
	return `${String(Math.round(seconds / 86400))}d`;
}

/**
 * One Agent as `agent show --json` writes it, and `agent list --json` as each
 * row's `state`. A stable shape: every key is always there, `null` where
 * there is nothing to say (a terminal Agent has no transcript; a CLI that
 * reports no context has none).
 */
export interface TellAgentStatus {
	readonly agentId: string;
	readonly name: string;
	readonly kind: string;
	readonly profile: string;
	readonly presentation: "gui" | "tui";
	/** Its own key/value pairs; `{}` when it has none. */
	readonly meta: Readonly<Record<string, string>>;
	/** Under the orchestrator's management (`agent manage`, `--managed`). */
	readonly managed: boolean;
	/** Its idle CLI is stopped to free memory (`ConversationReading.asleep`). */
	readonly asleep: boolean;
	/** The model it runs on (`--model`); null: its arguments name none. */
	readonly model: string | null;
	/** The model its start chose (`--model`); null: none was. */
	readonly chosenModel: string | null;
	/** Its profile's own `--model`; null: none. */
	readonly profileModel: string | null;
	/**
	 * How it stands against the invariant: settled or not, the clause it
	 * (or its task) fails as its change line says it, and the open
	 * task it is bound to. Null while no
	 * orchestrator service reads it. Its whole state: `status`.
	 */
	readonly invariant: {
		readonly settled: boolean;
		/** The clause it, or its task, fails. */
		readonly needsAction: string | null;
		/** The open task it is bound to. */
		readonly task: number | null;
	} | null;
	readonly workspace: {
		readonly id: string;
		readonly name: string;
		readonly root: string;
	};
	/** working, background, waiting, idle, error, unknown. */
	readonly status: string;
	/** Since when it has been in `status`, as DevHub saw it. */
	readonly statusSince: string | null;
	/** When its status or its activity last changed, as DevHub saw it. */
	readonly lastActivityAt: string | null;
	readonly activity: string | null;
	/** A GUI Agent's turn: none, running, rewinding, connecting, broken. */
	readonly turn: string | null;
	/** running, stopping, stop-failed. */
	readonly control: string;
	/** Why it exited or broke, when it did. */
	readonly failure: string | null;
	readonly requests: {
		readonly questions: number;
		/** Answered in DevHub, by the person, only. */
		readonly permissions: number;
		readonly open: readonly {
			readonly id: string;
			readonly kind: string;
			readonly answerable: boolean;
			readonly text: string;
		}[];
	} | null;
	/** Output entries after what the caller last read, and where to read from. */
	readonly unread: {
		readonly entries: number;
		/** Pass to `agent read --since`; null: read with --last. */
		readonly since: string | null;
		readonly cursor: string | null;
	} | null;
	readonly context: {
		readonly tokens: number;
		readonly window: number | null;
		readonly percent: number | null;
	} | null;
	readonly promptCache: {
		readonly ttlSeconds: number;
		readonly expiresAt: string | null;
		readonly cold: boolean | null;
		readonly hitRatio: number | null;
		readonly misses: number;
		readonly autoCompactAt: string | null;
	} | null;
	/** The open task it is bound to, and its state. Null: none. */
	readonly task: {
		readonly id: number;
		readonly title: string;
		readonly state: string;
	} | null;
}

export class TellService {
	/** The caller of the command being run, for the names it uses. */
	private caller: TellCaller | undefined;

	constructor(
		private readonly ports: TellPorts,
		private readonly clock: TellClock = REAL_CLOCK,
		private readonly memory: TellMemory = new TellMemory(),
	) {}

	/**
	 * What the caller's session is for, the live state first: the router;
	 * a running leader turn, from its delivery; an agent bound to an open task,
	 * that task's member (whatever its environment said at its start); else
	 * its `DEVHUB_CONTEXT` hint; else none (a person's terminal, an outside
	 * caller), which the rule table does not limit.
	 */
	sessionContext(caller = this.caller): SessionContext | undefined {
		const id = caller?.agentId;
		if (id === undefined || caller?.paneless === true) return undefined;
		const o = this.ports.orchestrator;
		if (id === o.board().orchestratorAgentId)
			return o.routerContext?.() ?? { role: "router" };
		const fork = o.forkContext?.(id);
		if (fork !== undefined) return fork;
		const bound = o
			.tasks()
			.find(
				(one) =>
					one.state !== "done" &&
					one.agents.some((agent) => agent.agentId === id),
			);
		if (bound !== undefined) {
			const item = taskIssue(bound);
			return {
				role: "worker",
				task: bound.id,
				...(item === undefined ? {} : { item }),
			};
		}
		return caller?.context;
	}

	async run(
		command: TellCommand,
		caller: TellCaller | undefined,
	): Promise<TellAnswer> {
		// DevHub quitting (`shell/lifecycle.ts`): a request already on a
		// connection the control socket's close left open still arrives. What
		// it would change could not be carried through the shutdown (an Agent
		// started as the runtimes go, a task changed after the Orchestrator
		// stopped), so it is refused, saying why; reading is still answered.
		if (isQuitting() && !isReadOnly(command))
			throw new Error(
				"DevHub は終了中なので、何も変えていません。起動してからもう一度実行してください。",
			);
		// A verb the person's alone (its card for the person, a deed, `act`):
		// never an Agent's — secrets, extensions, DevHub's own debugging.
		if (caller?.agentId !== undefined && personActs(command.verb))
			throw new Error(
				`${VERB_CARDS[command.verb as CardedVerb].spelled} はマスターだけの操作で、エージェントは実行できません (DevHub とマスターだけのものを読み書きします)。要るならエスカレーションでマスターに頼んでください。`,
			);
		const redactions = this.ports.redactions;
		if (redactions === undefined) return this.runChecked(command, caller);
		// `secrets askpass`'s answer is the one not masked: it is the value,
		// printed to ssh's pipe and nowhere else (`docs/secrets.md`, "SSH").
		// Its refusals are masked as any.
		if (command.verb === "secrets-askpass")
			try {
				return await this.runChecked(command, caller);
			} catch (failure: unknown) {
				if (failure instanceof Error)
					failure.message = redactions.apply(failure.message);
				throw failure;
			}
		// Every answer and error is masked here, the one place each leaves
		// (`docs/secrets.md`, "Masking").
		try {
			const answer = await this.runChecked(command, caller);
			const data = maskedData(answer.data, redactions);
			return { message: redactions.apply(answer.message), data };
		} catch (failure: unknown) {
			if (failure instanceof Error)
				failure.message = redactions.apply(failure.message);
			throw failure;
		}
	}

	/**
	 * The second look at the gate `command` added, when it added one
	 * (`task gate new`, a gate put before work by `task after` / `task
	 * before` / `task new --after g`), per condition kind: said after the
	 * answer, the gate made already (nothing is held for a confirmation);
	 * none for anything else.
	 */
	private gateKinds(command: TellCommand): readonly string[] | undefined {
		const existing = (refs: readonly NodeRef[]) => {
			const ids = new Set(
				refs
					.filter((ref) => ref.startsWith("g"))
					.map((ref) => `g${ref.slice(1)}`),
			);
			if (ids.size === 0) return undefined;
			return this.ports.orchestrator
				.board()
				.plan.gates.filter((gate) => ids.has(gate.ref))
				.flatMap((gate) =>
					gate.conditions.map((one) => one.words.split(" ")[0] ?? ""),
				);
		};
		switch (command.verb) {
			case "task-gate-new":
				return command.until.map((one) => one.kind);
			case "task-gate-edit":
				return command.until?.map((one) => one.kind);
			case "task-after":
				return command.remove === true ? undefined : existing(command.refs);
			case "task-before":
				return command.remove === true ? undefined : existing(command.refs);
			case "task-new":
				return existing(command.after ?? []);
			default:
				return undefined;
		}
	}

	/** `answer`, with the second look at a gate an agent just made (`gateKinds`). */
	private withGateLook(
		command: TellCommand,
		caller: TellCaller | undefined,
		answer: TellAnswer,
	): TellAnswer {
		if (caller?.agentId === undefined || caller.paneless === true)
			return answer;
		const kinds = this.gateKinds(command);
		const words = kinds === undefined ? [] : gateReconsiderWords(kinds);
		if (words.length === 0) return answer;
		return {
			...answer,
			message: [
				answer.message,
				command.verb === "task-gate-edit"
					? "ゲートの条件を直しました。見直してください:"
					: "ゲートを作りました。見直してください:",
				...words,
				"要らないゲートなら task gate remove で外してください。--expect の時刻を過ぎても満たされなければ DevHub が知らせます。",
			].join("\n"),
		};
	}

	private async runChecked(
		command: TellCommand,
		caller: TellCaller | undefined,
	): Promise<TellAnswer> {
		this.caller = caller;
		// The rule table (`sessionContext.ts`): what the caller's role's act
		// leads to — refused only when it is the master's alone; a member's
		// act outside its lane runs and the leader is told, or is the
		// leader's to do and asked of it; an act on another subject than its
		// own is recorded as also acted on.
		const context = this.#background ? undefined : this.sessionContext();
		const over = this.#background ? undefined : this.turnOverRefusal(command);
		if (over !== undefined) throw new Error(over);
		const verdict = context === undefined ? undefined : judge(context, command);
		if (verdict?.refusal !== undefined) throw new Error(verdict.refusal);
		const direct = this.#background ? undefined : this.directRefusal(command);
		if (direct !== undefined) throw new Error(direct);
		// The leader's and the master's alone (`LEADERS_OWN`): any other
		// agent's is refused, whatever its role.
		if (
			caller?.agentId !== undefined &&
			LEADERS_OWN.has(command.verb as CardedVerb) &&
			!this.callerIsOrchestrator() &&
			!this.callerIsFork()
		)
			throw new Error(
				`${VERB_CARDS[command.verb as CardedVerb].spelled} はリーダーとマスターの操作で、ほかのエージェントは実行できません。要ることはリーダーかマスターに伝えてください。`,
			);
		if (verdict?.route === "request" && context !== undefined)
			return this.askLeader(command, context);
		this.#context =
			context === undefined || isReadOnly(command)
				? undefined
				: {
						context,
						also: verdict?.also === true,
						tasks: commandSubjects(command).tasks,
					};
		const handler =
			caller?.agentId !== undefined && this.callerIsFork()
				? caller.agentId
				: undefined;
		const needs = cardNeeds(command);
		const readCards = this.ports.orchestrator.readCards?.bind(
			this.ports.orchestrator,
		);
		if (needs !== undefined && readCards !== undefined)
			await readCards({
				operation: needs.operation,
				...(needs.tasks === undefined ? {} : { tasks: needs.tasks }),
				...(needs.links === undefined ? {} : { links: needs.links }),
			});
		const executed = await this.executeJudged(
			command,
			caller,
			needs,
			readCards,
		);
		const looked = this.withGateLook(command, caller, executed);
		const answer =
			verdict?.route === "tell" && context !== undefined
				? this.toldLeader(command, context, looked)
				: looked;
		if (
			(handler !== undefined || context?.role === "handler") &&
			!isReadOnly(command)
		)
			this.leaderTurnActed(command);
		return answer;
	}

	/** Who the caller is, for the leader's words: its agent id, or the person's CLI. */
	private callerWords(): string {
		const id = this.caller?.agentId;
		return id === undefined ? "マスターの CLI" : `メンバー ${id}`;
	}

	/** The task a member's words to the leader go on: its own, else the one it named. */
	private leaderTaskOf(
		command: TellCommand,
		context: SessionContext,
	): number | undefined {
		return context.task ?? commandSubjects(command).tasks[0];
	}

	/**
	 * A member's act outside its own lane, run (`judge`'s `tell`): the
	 * leader told what it did, and the member that the leader was told.
	 */
	private toldLeader(
		command: TellCommand,
		context: SessionContext,
		answer: TellAnswer,
	): TellAnswer {
		const task = this.leaderTaskOf(command, context);
		const spelled = spelledVerb(command.verb);
		const subjects = commandSubjects(command);
		const about = [
			...subjects.tasks.map((one) => `%${String(one)}`),
			...subjects.escalations.map((one) => `!${String(one)}`),
			...subjects.gates.map((one) => `gate=${String(one)}`),
		].join(", ");
		if (task !== undefined)
			this.ports.orchestrator.tellLeader(
				task,
				`${this.callerWords()} が ${spelled}${about === "" ? "" : ` (${about})`} を実行しました。ふだんリーダーが行う操作です。結果: ${answer.message.split("\n")[0] ?? ""}\n計画に合わないなら直し、メンバーに伝えてください。`,
			);
		return {
			...answer,
			message: `${answer.message}\nこれはふだんリーダーが行う操作なので、リーダーにも伝えました。`,
		};
	}

	/**
	 * A member's `task drop` / `task cleanup` (`judge`'s `request`): it
	 * discards a task's agents and worktrees, so it is not run — the leader
	 * is asked, and decides.
	 */
	private askLeader(command: TellCommand, context: SessionContext): TellAnswer {
		const task = this.leaderTaskOf(command, context);
		const spelled = spelledVerb(command.verb);
		const target = commandSubjects(command).tasks[0];
		const typed = `devhub --tell ${spelled}${target === undefined ? "" : ` ${String(target)}`}${command.verb === "task-cleanup" && command.discard ? " --discard" : ""}`;
		if (task !== undefined)
			this.ports.orchestrator.tellLeader(
				task,
				`${this.callerWords()} が ${typed} を求めています (タスクのエージェントとワークツリーを片付ける操作なので、DevHub は実行していません)。よければ ${typed} を実行し、しないならメンバーにそう伝えてください。`,
			);
		return {
			message: `${typed} はタスクを片付ける操作なので、実行せずにリーダーに伝えました。リーダーが決めます。この番を終えるか、ほかの作業を続けてください。`,
			data: null,
		};
	}

	/**
	 * A leader turn's change marks its subjects handled (its own or another's):
	 * the tasks and escalations it names, and the task of an agent it
	 * nudged, resumed or stopped.
	 */
	private leaderTurnActed(command: TellCommand): void {
		const subjects = commandSubjects(command);
		const c = command as unknown as Record<string, unknown>;
		const agent = command.verb.startsWith("agent-") ? c["agent"] : undefined;
		this.ports.orchestrator.leaderTurnActed?.({
			tasks: subjects.tasks,
			escalations: subjects.escalations,
			agents: typeof agent === "string" ? [agent] : [],
		});
	}

	/** The caller's context for the command being run, when it changes something. */
	#context:
		| {
				readonly context: SessionContext;
				readonly also: boolean;
				readonly tasks: readonly number[];
		  }
		| undefined;

	/**
	 * `execute`, with the one rule for refusals that rest on a card's cached
	 * state (`CardStateRefusal`): refused on what DevHub last read, the
	 * cards of the tasks the command names are read again from GitHub
	 * (`fresh`) and the command is judged again, once; that second word
	 * stands. A refusal of anything else is final at once. Nothing is read
	 * for a command that is not refused; a card that cannot be read fails
	 * the command with GitHub's reason (`readCards`).
	 */
	private async executeJudged(
		command: TellCommand,
		caller: TellCaller | undefined,
		needs: ReturnType<typeof cardNeeds>,
		readCards:
			| ((request: CardsRequest) => Promise<readonly unknown[]>)
			| undefined,
	): Promise<TellAnswer> {
		try {
			try {
				return await this.execute(command, caller);
			} catch (error: unknown) {
				if (
					!(error instanceof CardStateRefusal) ||
					needs?.fresh !== true ||
					readCards === undefined
				)
					throw error;
				await readCards(needs);
				return await this.execute(command, caller);
			}
		} catch (error: unknown) {
			// A named wrong turn, final: logged and counted by who chose it.
			if (error instanceof CardStateRefusal && error.decoy !== undefined)
				this.ports.orchestrator.decoy(
					error.decoy,
					this.sessionContext()?.role ?? "unknown",
					{},
				);
			throw error;
		}
	}

	private async execute(
		command: TellCommand,
		caller: TellCaller | undefined,
	): Promise<TellAnswer> {
		this.observe();
		switch (command.verb) {
			case "help":
				return { message: TELL_USAGE, data: { usage: TELL_USAGE } };
			case "skill": {
				const skill =
					command.orchestrator === true
						? this.ports.orchestratorSkill()
						: command.config === true
							? this.ports.configSkill()
							: this.ports.skill(command.name);
				return { message: skill.text, data: skill };
			}
			case "settings-check":
				return this.settingsCheck(command.file, command.as, command.workspace);
			case "workspace-list":
				return this.listWorkspaces();
			case "workspace-open":
				return this.openWorkspace(
					command.path,
					command.typed,
					command.worktree,
					command.worktreeName,
					caller,
				);
			case "workspace-close":
				return this.closeWorkspace(command);
			case "workspace-show":
				return this.workspaceStatus(command.workspace);
			case "workspace-manage":
				return this.manageWorkspace(command.workspace);
			case "agent-list":
				return this.listAgents(command.workspace, command.meta);
			case "profile-list":
				return this.listProfiles();
			case "issue-actions":
				return this.listIssueActions();
			case "agent-rename":
				return this.rename(command.agent, command.name);
			case "agent-meta":
				return this.meta(command);
			case "agent-manage":
				return this.manage(command.agent);
			case "agent-new":
				return this.newAgent(command);
			case "issue-assign":
				return this.assignIssue(command);
			case "agent-read":
				return command.entry !== undefined
					? this.readEntry(command.agent, command.entry)
					: this.read(
							command.agent,
							command.last,
							command.since,
							command.full === true,
						);
			case "agent-send":
				return this.send(command.agent, command.text, command);
			case "group-ask": {
				const answer = this.ports.group.ask(
					caller?.paneless === true ? undefined : caller?.agentId,
					command.handles,
				);
				return { message: answer, data: { answer } };
			}
			case "group-show":
				return this.groupShow(command.workspace);
			case "agent-interrupt":
				return this.interrupt(command.agent);
			case "agent-goal":
				return this.goal(command);
			case "agent-requests":
				return this.requests(command.agent);
			case "agent-answer":
				return this.answer(command, caller);
			case "agent-forward": {
				// A member's runs too, and its leader is told (`judge`).
				const role = this.sessionContext()?.role;
				if (
					!(
						this.callerIsOrchestrator() ||
						this.callerIsFork() ||
						role === "handler" ||
						role === "worker"
					)
				)
					throw new Error(
						"agent forward はリーダーかタスクのメンバーが使います。マスターに聞くことは escalation new --task <タスク> で上げてください。",
					);
				const agent = this.agent(command.agent);
				const forwarded = this.ports.orchestrator.forwardQuestion(
					agent.id,
					command.request,
					command.note,
				);
				return {
					message: `${agent.name} の問いは !${String(forwarded.id)}「${forwarded.title}」としてマスターのボードに出ています。答えはその問いに返ります。`,
					data: forwarded,
				};
			}
			case "agent-wait":
				return this.wait(command.agent, command.until, command.timeoutSeconds);
			case "agent-wait-many":
				return command.mode === "any"
					? this.waitAny(command)
					: this.waitAll(command);
			case "agent-show":
				return this.status(command.agent);
			case "agent-stop":
				return this.stop(command.agent);
			case "agent-restart":
				return command.profile === undefined
					? this.restart(command.agent)
					: this.switchProfile(command.agent, command.profile);
			case "session-list":
				return this.sessions(command);
			case "agent-resume":
				return this.resumeAny(command);
			case "session-meta":
				return this.sessionMeta(command);
			case "command-list":
				return this.listCommands();
			case "secrets-set":
			case "secrets-list":
			case "secrets-delete":
			case "secrets-refs":
			case "secrets-migrate":
				return this.secrets(command);
			case "secrets-logins-add":
			case "secrets-logins-edit":
			case "secrets-logins-remove":
			case "secrets-logins-list":
				return this.logins(command);
			case "secrets-approve":
			case "secrets-log":
				return this.fills(command);
			case "secrets-exec":
				return this.secretsExec(command);
			case "secrets-askpass":
				return this.secretsAskpass(command);
			case "extensions-list":
			case "extensions-update":
			case "extensions-forget":
				return this.extensions(command);
			case "run":
				return this.runCommand(command.command);
			case "agent-access":
				return this.agentAccess(command);
			case "terminal-access":
				return this.terminalAccess(command);
			case "focus":
				return this.focus(command.target);
			case "link":
				return this.makeLink(command);
			case "perf": {
				const text =
					(await this.ports.perfReport?.()) ??
					"この DevHub には性能の記録がありません。";
				return { message: text, data: { report: text } };
			}
			case "debug-keys": {
				const text =
					(await this.ports.keyTrace?.()) ??
					"この DevHub にはキーの記録がありません。";
				return { message: text, data: { trace: text } };
			}
			case "debug-cpu-profile": {
				if (this.ports.cpuProfile === undefined)
					throw new Error("この DevHub では CPU プロファイルを取れません。");
				const { path, samples } = await this.ports.cpuProfile(command.seconds);
				return {
					message: `main プロセスの CPU プロファイル (${String(command.seconds)} 秒、${String(samples)} サンプル): ${path}`,
					data: { path, seconds: command.seconds, samples },
				};
			}
			case "notify":
				this.ports.notify(command.text);
				return { message: "DevHub に表示しました。", data: { ok: true } };
			case "browser":
				return this.browser(command);
			case "pane":
			case "pane-read":
			case "term":
			case "term-read":
				return this.pane(command, caller);
			case "usage": {
				const now = this.clock.now();
				const report = this.ports.usage();
				return {
					message: usageText(report, now),
					data: usageJson(report, now),
				};
			}
			case "usage-tokens":
				return this.tokens(command);
			case "board":
				return this.board();
			case "status":
				return this.subjectStatus(command.ref);
			case "escalation-new":
				return this.raise(command);
			case "trouble-new":
				return this.troubleNew(command);
			case "trouble-list":
				return this.troubleList(command.task);
			case "trouble-show":
				return this.troubleShow(command.id);
			case "memory-show":
				return this.memoryShow();
			case "memory-edit":
			case "memory-forget":
				return this.memoryChange(command);
			case "trouble-separate":
				return this.troubleSeparate(command);
			case "trouble-resolve": {
				const done = this.ports.orchestrator.resolveTrouble(
					command.id,
					this.caller?.agentId ?? "person",
					command.reason,
				);
				return {
					message: `trouble ${String(done.id)} を閉じました。理由はタスクに伝えます。`,
					data: done,
				};
			}
			case "trouble-pass": {
				const passed = this.ports.orchestrator.passTrouble(
					command.id,
					this.caller?.agentId ?? "person",
					command.reason,
				);
				return {
					message: `trouble ${String(passed.id)} をマスターに上げました。`,
					data: passed,
				};
			}
			case "trouble-edit":
				return this.troubleEdit(command);
			case "escalation-show":
				return this.showEscalation(command.id, command.body === true);
			case "escalation-reraise":
				return this.reraiseEscalation(command);
			case "escalation-list":
				return this.listEscalations(
					command.state,
					command.task,
					command.cause,
					command.kind,
				);
			case "escalation-edit": {
				const one = this.escalation(command.id);
				if (command.body !== undefined && command.body.trim() === "")
					throw new Error("本文が空です。書くことを --body に渡してください。");
				const attachments = this.attachedFiles(command.attachments);
				const edited = this.ports.orchestrator.editEscalation(
					command.id,
					{
						...(command.agent === undefined
							? {}
							: {
									agentId: this.boundAgentId(one.taskId, command.agent),
								}),
						...(command.title === undefined ? {} : { title: command.title }),
						...(command.body === undefined
							? {}
							: {
									markdown: command.body,
									visual: visualRule(command.noVisualAppropriate === true),
									...(attachments.length === 0 ? {} : { attachments }),
								}),
					},
					this.caller?.agentId,
				);
				return {
					message: [
						...(command.title === undefined && command.body === undefined
							? []
							: [
									`下書き !${String(edited.id)}「${edited.title}」を直しました。あなたの番が終わると出ます。`,
								]),
						...(command.agent === undefined
							? []
							: [
									`!${String(edited.id)}「${edited.title}」の窓口を ${edited.agentId ?? "なし"} にしました。答えはそのエージェントに届きます。`,
								]),
					].join(" "),
					data: edited,
				};
			}
			case "escalation-screen":
				return command.verdict === "answer"
					? this.answerFor(command)
					: this.screenEscalation(command);
			case "decoy":
				throw new Error(
					this.ports.orchestrator.decoy(
						command.name,
						this.sessionContext()?.role ?? "unknown",
						command.values ?? {},
					),
				);
			case "escalation-withdraw": {
				const withdrawn = this.ports.orchestrator.withdraw(
					command.id,
					command.note,
				);
				return {
					message: `!${String(withdrawn.id)}「${withdrawn.title}」(%${String(withdrawn.taskId)}) を取り下げました。`,
					data: withdrawn,
				};
			}
			case "task-new":
				return this.newTask(command);
			case "task-edit":
				return this.editTask(command);
			case "task-deadline": {
				const task = this.ports.orchestrator.setDeadline(
					command.id,
					command.at,
				);
				return {
					message: [taskLine(task), ...planLines(task, this.clock.now())].join(
						"\n",
					),
					data: task,
				};
			}
			case "task-after":
			case "task-before": {
				const self: NodeRef = `t${String(command.id)}` as NodeRef;
				const edges = command.refs.map((ref) =>
					command.verb === "task-after"
						? { from: ref, to: self }
						: { from: self, to: ref },
				);
				this.ports.orchestrator.editEdges(
					command.remove === true
						? { add: [], remove: edges }
						: { add: edges, remove: [] },
				);
				const task = this.task(command.id);
				return {
					message: [
						taskLine(task),
						...planLines(task, this.clock.now()),
						...conflictWarnings(this.ports.orchestrator.board(), command.id),
					].join("\n"),
					data: task,
				};
			}
			case "task-deps-set": {
				const add: { from: NodeRef; to: NodeRef }[] = [];
				const remove: { from: NodeRef; to: NodeRef }[] = [];
				for (const one of command.sets) {
					const to = `t${String(one.id)}` as NodeRef;
					const now = new Set(
						this.task(one.id)
							.plan.after.map((node) => node.ref)
							.filter((ref) => ref.startsWith("t")),
					);
					const wanted = new Set(one.after.map((id) => `t${String(id)}`));
					for (const ref of now)
						if (!wanted.has(ref)) remove.push({ from: ref as NodeRef, to });
					for (const ref of wanted)
						if (!now.has(ref)) add.push({ from: ref as NodeRef, to });
				}
				this.ports.orchestrator.editEdges({ add, remove });
				const words = (edges: readonly { from: NodeRef; to: NodeRef }[]) =>
					edges.map(
						(one) => `%${one.from.slice(1)} のあとに %${one.to.slice(1)}`,
					);
				return {
					message: [
						add.length === 0 && remove.length === 0
							? "依存はすでにそのとおりなので、何も変えていません。"
							: `依存を 1 つの変更として設定しました: ${[
									...words(add).map((one) => `+ ${one}`),
									...words(remove).map((one) => `- ${one}`),
								].join(", ")}。`,
						...command.sets.flatMap((one) => {
							const task = this.task(one.id);
							return [
								taskLine(task),
								...planLines(task, this.clock.now()),
								...conflictWarnings(this.ports.orchestrator.board(), one.id),
							];
						}),
					].join("\n"),
					data: command.sets.map((one) => this.task(one.id)),
				};
			}
			case "task-plan":
				return this.planAnswer();
			case "task-gate-new": {
				const gate = this.ports.orchestrator.newGate({
					conditions: command.until,
					by: command.by === undefined ? undefined : this.satisfier(command.by),
					before: command.before,
					...(command.after === undefined ? {} : { after: command.after }),
					...(command.note === undefined ? {} : { note: command.note }),
					...(command.expectMs === undefined
						? {}
						: { expectMs: command.expectMs }),
					...(command.expectAt === undefined
						? {}
						: { expectAt: command.expectAt }),
				});
				// Made on an item already closed: met at once, and nothing is
				// waited for (a gate never watches a closed item).
				const met = this.ports.orchestrator.gateMetHow?.(gate.id);
				if (met !== undefined)
					return {
						message: `作りました: ${gateLine(gate)}\nすぐに満たされました: ${met}。待つものはなく、あとのタスクを進めてかまいません。`,
						data: { ...gate, met },
					};
				return { message: `作りました: ${gateLine(gate)}`, data: gate };
			}
			case "task-gate-pass": {
				const gate = this.ports.orchestrator.passGate(command.id, command.note);
				return { message: `Met: ${gateLine(gate)}.`, data: gate };
			}
			case "task-priority": {
				this.ports.orchestrator.setPriorityOrder(command.order);
				const run = this.ports.orchestrator.board().plan.run;
				return {
					message: `優先度順: ${command.order.map((id) => `%${String(id)}`).join(" → ")}。`,
					data: { order: command.order, ...(run === undefined ? {} : { run }) },
				};
			}
			case "task-gate-wait": {
				const gate = this.ports.orchestrator.waitGate(command.id, command.note);
				return {
					message: `確かめましたが、まだ満たされていません: ${gateLine(gate)}。${gate.check?.nextAt === undefined ? "" : `次の確認は ${whenWords(gate.check.nextAt, this.clock.now())} です。`}`,
					data: gate,
				};
			}
			case "task-gate-edit": {
				const gate = this.ports.orchestrator.editGate(command.id, {
					...(command.until === undefined ? {} : { until: command.until }),
					...(command.by === undefined
						? {}
						: { by: this.satisfier(command.by) }),
					...(command.note === undefined ? {} : { note: command.note }),
					...(command.expectMs === undefined
						? {}
						: { expectMs: command.expectMs }),
					...(command.expectAt === undefined
						? {}
						: { expectAt: command.expectAt }),
				});
				// New conditions already true: met at once, as a new gate's.
				const met =
					command.until === undefined
						? undefined
						: this.ports.orchestrator.gateMetHow?.(gate.id);
				if (met !== undefined)
					return {
						message: `直しました: ${gateLine(gate)}\nすぐに満たされました: ${met}。待つものはなく、あとのタスクを進めてかまいません。`,
						data: { ...gate, met },
					};
				return { message: gateLine(gate), data: gate };
			}
			case "task-gate-remove":
				this.ports.orchestrator.removeGate(command.id);
				return {
					message: `gate=${String(command.id)} とその辺を外しました。`,
					data: { id: command.id },
				};
			case "task-link": {
				const task = this.task(command.id);
				// An Issue: a task's Issue is set when it is made, never after
				// (a named wrong turn, `model/decoys.ts`).
				const item = parseGitHubItemUrl(command.url);
				if (item?.kind === "issue") {
					if (
						task.issue !== undefined &&
						cardKey(task.issue.url) === cardKey(command.url)
					)
						return {
							message: `${taskLine(task)}\n${command.url} は作られたときから %${String(command.id)} の Issue なので、何も変えていません。${cardTreeWords(task)}`,
							data: task,
						};
					throw new Error(
						this.ports.orchestrator.decoy(
							"second_issue",
							this.sessionContext()?.role ?? "unknown",
							{ TASK: String(command.id), ISSUE: command.url },
						),
					);
				}
				const linked = this.ports.orchestrator.linkPull(
					command.id,
					command.url,
				);
				return {
					message: `${taskLine(linked)}${cardTreeWords(linked)}`,
					data: linked,
				};
			}
			case "task-unlink": {
				const unlinked = this.ports.orchestrator.unlinkPull(
					command.id,
					command.url,
				);
				return {
					message: `${taskLine(unlinked)}${cardTreeWords(unlinked)}`,
					data: unlinked,
				};
			}
			case "task-bind": {
				const ids = command.agents.map((name) => this.agent(name).id);
				const task = this.ports.orchestrator.bindTask(
					command.id,
					ids,
					command.role,
				);
				return {
					message: `${taskLine(task)}\nagents: ${agentsLine(task)}`,
					data: task,
				};
			}
			case "task-primary": {
				const id = this.boundAgentOf(command.id, command.agent);
				const task = this.ports.orchestrator.choosePrimary(command.id, id);
				return {
					message: `${taskLine(task)}\nagents: ${agentsLine(task)}`,
					data: task,
				};
			}
			case "task-unbind": {
				const id = this.boundAgentOf(command.id, command.agent);
				const task = this.ports.orchestrator.unbindTask(command.id, id);
				return {
					message: `${taskLine(task)}\nagents: ${agentsLine(task)}`,
					data: task,
				};
			}
			case "task-done": {
				if (command.body.trim() === "")
					throw new Error(
						"本文が空です。したこと、その証拠、残りがないことを書いてください。",
					);
				const { links } = await this.checkedLinks(command.links, command.body);
				const attachments = this.attachedFiles(command.attachments);
				const context = this.sessionContext();
				const done = await this.ports.orchestrator.finishTask(command.id, {
					...(command.title === undefined ? {} : { title: command.title }),
					markdown: command.body,
					links,
					...labelsFor(command.links, links, command.linkLabels),
					...(attachments.length === 0 ? {} : { attachments }),
					...(context?.role === "worker" && this.caller?.agentId !== undefined
						? { agentId: this.caller.agentId }
						: {}),
					...(command.agent === undefined
						? {}
						: { contact: this.boundAgentId(command.id, command.agent) }),
					...(this.caller?.agentId === undefined
						? {}
						: { raisedBy: this.caller.agentId }),
					visual: visualRule(command.noVisualAppropriate === true),
				});
				if ("already" in done)
					return {
						message:
							done.already === "done"
								? `%${String(command.id)} はすでに完了しています。何もしていません。`
								: `%${String(command.id)} はいま後片付けの途中です。終われば閉じます。何もしなくてかまいません。`,
						data: null,
					};
				if (done.closed !== undefined)
					return {
						message:
							done.unconfirmed === undefined
								? `${taskLine(done.closed)} をすぐに閉じました (使い捨てや追跡のタスクはマスターの作業項目ではありません)。${CLEANUP_SCOPE}`
								: `${taskLine(done.closed)} を完了のエスカレーションなしですぐに閉じました。ワークフローの状態 (${done.unconfirmed.state}) が done = "${done.unconfirmed.done}" なので、そこでの task done はマスターが確かめません。${CLEANUP_SCOPE}`,
						data: done.closed,
					};
				return {
					message: `完了を報告しました: !${String(done.escalation.id)}「${done.escalation.title}」が %${String(command.id)} の完了の下書きです。あなたの番が終わると (タスクにほかのエスカレーションが出ていなければ) マスターのボードに出て、マスターの「完了」でタスクが閉じます (エージェントは止まり、worktree は消えます)。それまでは escalation edit ${String(done.escalation.id)} --title <t> --body - で直せます。コミットしていない・push していない変更を残さないでください。${attachedWords(attachments)}${done.note === undefined ? "" : `\n${done.note} 完了の報告の先頭にこれを書いて、マスターに上げます。工程を進める作業が残っているなら、続けてください。`}`,
					data: done.escalation,
				};
			}
			case "task-drop": {
				// A member's is a request to its leader (`judge`), never here.
				if (!this.callerIsOrchestrator() && !this.callerIsFork())
					throw new Error(
						"task drop はリーダーが実行します。外したいタスクがあればリーダーに頼んでください。",
					);

				const task = this.task(command.id);
				const dropped = await this.ports.orchestrator.dropTask(command.id);
				return {
					message: `${taskLine(task)} を外しました (完了ではなく、マスターには何も伝えていません)。${cleanupWords(dropped.steps)}`,
					data: dropped.steps === undefined ? null : { steps: dropped.steps },
				};
			}
			case "task-cleanup": {
				// The leader's, or the person's own (no agent: a terminal of
				// theirs), as `task workflow enter` is: discarding is said by
				// one who may decide it, never by a member.
				if (
					this.caller?.agentId !== undefined &&
					!this.callerIsOrchestrator() &&
					!this.callerIsFork()
				)
					throw new Error(
						"task cleanup はリーダーかマスターが実行します。リーダーに頼んでください。",
					);
				const task = this.task(command.id);
				const what = await this.ports.orchestrator.cleanupTask(
					command.id,
					command.discard,
				);
				return {
					message: `${taskLine(task)} を${what === "完了" ? "閉じました" : "外しました"}。${command.discard ? "残っていた変更は捨てました (ブランチとそのコミットは残っています)。" : ""}${CLEANUP_SCOPE}`,
					data: null,
				};
			}
			case "task-show":
				return this.showTask(command.id);
			case "task-workflow-enter": {
				// A member's runs too, and its leader is told (`judge`).
				if (
					this.caller?.agentId !== undefined &&
					!this.callerIsOrchestrator() &&
					!this.callerIsFork() &&
					this.sessionContext()?.role !== "worker"
				)
					throw new Error(
						"task workflow enter はリーダーかタスクのメンバーが使います。リーダーに頼んでください。",
					);
				const enter = this.ports.orchestrator.enterWorkflow;
				if (enter === undefined)
					throw new Error(
						"この DevHub ではプロジェクトのワークフローを使えません。",
					);
				const state = await enter(command.id, command.state, command.project);
				return { message: `%${String(command.id)}: ${state}`, data: { state } };
			}
			case "task-list":
				return this.listTasks();
			case "orchestrator-start":
				return this.startOrchestrator(command);
			case "orchestrator-status":
				return this.orchestratorStatus();
			case "orchestrator-stop":
				return this.stop(this.orchestratorAgent("stop").id);
			case "orchestrator-restart":
				return this.restart(this.orchestratorAgent("restart").id);
			case "orchestrator-pause":
				this.ports.orchestrator.pause();
				return {
					message:
						"Orchestrator を止めました。届くのはマスターの言葉だけで、ほかは取っておかずに捨てます。GitHub は読み続けるので、ボードは最新のままです。orchestrator mode full (または保存、resume) で再開でき、最初のパスでいま成り立っていることを伝えます。",
					data: { paused: true, mode: "off" },
				};
			case "orchestrator-mode": {
				if (command.mode === undefined) {
					const now = this.ports.orchestrator.mode();
					const delivery = "fork";
					return {
						message: `${modeLine(now.mode, now.auto)}\ndelivery: fork — 配信ごとにリーダーの会話を fork します`,
						data: {
							mode: now.mode,
							auto: now.auto ?? null,
							delivery,
						},
					};
				}
				this.ports.orchestrator.setMode(command.mode);
				const now = this.ports.orchestrator.mode();
				return {
					message: modeLine(now.mode, now.auto),
					data: { mode: now.mode, auto: now.auto ?? null },
				};
			}
			case "orchestrator-resume": {
				this.ports.orchestrator.resume();
				return {
					message: "リーダーへのイベントをまた配信します。",
					data: { paused: false, mode: "full" },
				};
			}
			case "orchestrator-recheck": {
				const { withdrawn, reviewed } = this.ports.orchestrator.recheck();
				return {
					message: [
						withdrawn.length === 0
							? "エージェントが自分の言葉で上げた開いているエスカレーションはないので、何も取り下げていません。"
							: `取り下げ、上げたエージェントそれぞれに見直すよう伝えました: ${withdrawn.map((id) => `!${String(id)}`).join(", ")}。`,
						reviewed
							? "計画の見直しを送りました。"
							: "開いているタスクがないので、計画の見直しは送っていません。",
					].join("\n"),
					data: { withdrawn: [...withdrawn], reviewed },
				};
			}
			case "orchestrator-events":
				return this.orchestratorEvents(command.last);
			case "orchestrator-forks": {
				const forks = this.ports.orchestrator.forks();
				// Named wrong turns chosen again and again: a sign the
				// instructions need work (`docs/orchestrator.md`, "Named wrong turns").
				const decoys = this.ports.orchestrator.decoyCounts();
				const chosen = Object.entries(decoys).sort(
					(a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
				);
				return {
					message: [
						forks.length === 0
							? "配信中のリーダーはいません (待ち・実行中・最近終わったものなし)。"
							: forks
									.map(
										(one) =>
											`${one.key} ${one.state}${one.person === true ? " (マスターの言葉)" : ""}${one.model === undefined ? "" : ` (model ${one.model})`} ${one.label}${one.held === undefined ? "" : ` — waiting: ${one.held}`}${one.failure === undefined ? "" : ` — ${one.failure}${one.dropped === true ? " (dropped)" : one.routed === true ? " (メインのリーダーが扱います)" : ""}`}`,
									)
									.join("\n"),
						...(chosen.length === 0
							? []
							: [
									`decoys chosen: ${chosen.map(([key, count]) => `${key} ×${String(count)}`).join(", ")}`,
								]),
					].join("\n"),
					data: { forks, decoys },
				};
			}
			case "orchestrator-forks-stop": {
				const stopped =
					this.ports.orchestrator.stopFork?.(command.key) === true;
				if (!stopped)
					throw new Error(
						`${command.key} は実行中ではありません。実行中のものは orchestrator forks で見てください (待っているものは forks drop で捨てます)。`,
					);
				return {
					message: `${command.key} を止めました。したことはそのまま残ります。直すなら、それを変えるコマンド (task show、task plan) で直してください。`,
					data: { stopped: command.key },
				};
			}
			case "orchestrator-forks-drop": {
				if (command.allWaiting === true) {
					const keys = this.ports.orchestrator.dropWaitingForks();
					return {
						message:
							keys.length === 0
								? "捨てる待ちはありません (マスターの言葉はキーを指定したときだけ捨てます)。"
								: `${keys.join(", ")} を捨てました (マスターが捨てたと記録しました)。`,
						data: { dropped: keys },
					};
				}
				this.ports.orchestrator.dropFork(command.key!, command.words === true);
				return {
					message: `${command.key!} を捨てました (マスターが捨てたと記録しました)。`,
					data: { dropped: [command.key!] },
				};
			}
			case "orchestrator-emit": {
				const emitted = this.ports.orchestrator.emit(
					command.type,
					command.text,
				);
				return {
					message: `${emitted.line}\n-- ${emitted.fate === "delivered" ? "delivered" : `保留 (${emitted.reason ?? "off"}): Orchestrator が${emitted.reason === "no orchestrator" ? "動いていて有効" : "有効"}になったら一度だけ伝えます。同じ種類と文面のものは 1 つにまとめます`}`,
					data: emitted,
				};
			}
			case "orchestrator-timer-list":
				return this.timerList();
		}
	}

	// --- the Orchestrator row -----------------------------------------------

	private orchestratorAgent(act: string): TellAgent {
		const id = this.ports.orchestrator.board().orchestratorAgentId;
		if (id === undefined)
			throw new Error(
				`${act} する Orchestrator がありません。devhub --tell orchestrator start で始めてください。`,
			);
		return this.agent(id);
	}

	/**
	 * Whether the caller is the orchestrator's side: the orchestrator agent,
	 * or an agent it manages (a helper it started, `--managed`). A folder it
	 * opens for its work is managed (`Workspace.managed`); any other caller's
	 * is not.
	 */
	private callerIsOrchestratorSide(): boolean {
		if (this.callerIsOrchestrator() || this.callerIsFork()) return true;
		const id = this.caller?.agentId;
		if (id === undefined || this.caller?.paneless === true) return false;
		const agent = this.ports
			.workspaces()
			.flatMap((workspace) => workspace.agents)
			.find((one) => one.id === id);
		return agent?.managed === true;
	}

	/**
	 * Direct talk (`OrchestratorService.setDirectTalk`): the person talks to an
	 * agent the orchestrator manages, and asked not to be cut in on. The
	 * orchestrator's side may not act on that agent (it may still read
	 * it); the agent itself may not escalate to the orchestrator, nor
	 * write to it: the person is in front of it. Anyone else is as ever.
	 */
	private directRefusal(command: TellCommand): string | undefined {
		const states = this.ports.orchestrator.board().agentStates;
		const inDirect = (id: string | undefined) =>
			id !== undefined && states[id]?.direct === true;
		const self =
			this.caller?.paneless === true ? undefined : this.caller?.agentId;
		if (inDirect(self)) {
			if (
				command.verb === "escalation-new" ||
				command.verb === "escalation-reraise"
			)
				return "マスターと直接会話中です。エスカレーションせず、返答の中でここで聞いてください。直接会話が終わるとエスカレーションが使えるようになります。";
			if (
				command.verb === "agent-send" &&
				this.agentIdOf(command.agent) ===
					this.ports.orchestrator.board().orchestratorAgentId
			)
				return "マスターと直接会話中です。リーダーではなく、返答の中でマスターに伝えてください。";
		}
		if (!DIRECT_GUARDED.has(command.verb)) return undefined;
		if (!this.callerIsOrchestratorSide()) return undefined;
		const c = command as unknown as Record<string, unknown>;
		const named = c["agent"] ?? c["session"];
		if (typeof named !== "string") return undefined;
		const target = this.agentIdOf(named);
		if (!inDirect(target)) return undefined;
		return `エージェント ${named} はマスターと直接会話中です。割り込まないでください。必要なら読む (agent read) のはかまいませんが、送信・回答・中断・停止・再起動・再開はしないでください。会話が終わると direct_talk が届くので、そこで追いついてください。`;
	}

	/** `name`'s agent id, or undefined when it names none running. */
	private agentIdOf(name: string): string | undefined {
		try {
			return this.agent(name).id;
		} catch {
			return undefined;
		}
	}

	/**
	 * A fork whose turn is no longer DevHub's: its session says it handles a
	 * delivery (`DEVHUB_CONTEXT`, a leader turn's or a gate check's), and nothing
	 * live says otherwise (`sessionContext`): no running turn of the pool is
	 * it — a restart of DevHub forgot that turn
	 * (the pool is memory; its agent outlived DevHub) and says its rows again
	 * to a new one, or the turn was closed. What it would do, that turn does:
	 * it may read, and nothing else.
	 */
	private turnOverRefusal(command: TellCommand): string | undefined {
		const hint = this.caller?.context;
		if (hint?.role !== "handler" && hint?.role !== "gate-check")
			return undefined;
		// The live state wins (`sessionContext`): only a caller it reads as
		// its hint alone — no router, no running fork, bound to no task.
		if (this.sessionContext() !== hint) return undefined;
		if (isReadOnly(command)) return undefined;
		return `このリーダーの番${this.caller?.context?.delivery === undefined ? "" : ` (${this.caller.context.delivery})`}は終わっています (DevHub が再起動したか閉じました)。扱っていたことは、いまの状態で新しい番に届きます。ここではもう何もせず、番を終えてください。`;
	}

	/** Whether the caller is a fork of the orchestrator's session, acting for it. */
	private callerIsFork(): boolean {
		const id = this.caller?.agentId;
		return id !== undefined && this.ports.orchestrator.isFork?.(id) === true;
	}

	/**
	 * `text` as the orchestrator side's sessions send it to an agent: said by
	 * the leader (the router and every fork of it). Anyone else's goes as
	 * written.
	 */
	private bySpeaker(text: string): string {
		if (this.callerIsFork() || this.callerIsOrchestrator())
			return spoken(LEADER, text);
		return text;
	}

	/**
	 * Whether the caller is the orchestrator agent itself: the main leader,
	 * and the subagents of its CLI (they run in its process, so their
	 * commands carry the `DEVHUB_ORIGIN` DevHub gave it at its start). Read
	 * against the live orchestrator's id, never a role the caller states
	 * (`DEVHUB_CONTEXT`, an argument). A fork is an agent of its own.
	 */
	private callerIsOrchestrator(): boolean {
		const id = this.caller?.agentId;
		return (
			id !== undefined &&
			id === this.ports.orchestrator.board().orchestratorAgentId
		);
	}

	/**
	 * Escalation `id` as DevHub holds it; one closed and no longer held is
	 * refused with what it was (`closedRefusal`: the archive is read only).
	 */
	private escalation(id: number): EscalationWire {
		const found = this.ports.orchestrator
			.escalations()
			.find((one) => one.id === id);
		if (found !== undefined) return found;
		const closed = this.ports.orchestrator.closed?.("escalation", id);
		throw new Error(
			closed !== undefined
				? closedRefusal(closed)
				: `!${String(id)} はありません。devhub --tell escalation list で番号を確かめてください (困りごと trouble ${String(id)} は別の記録です: trouble show ${String(id)}、trouble list)。`,
		);
	}

	/**
	 * Task `id`, open; one closed is refused with what it was
	 * (`closedRefusal`: the archive is read only).
	 */
	private task(id: number): TaskWire {
		const found = this.ports.orchestrator.tasks().find((one) => one.id === id);
		if (found !== undefined) return found;
		const closed = this.ports.orchestrator.closed?.("task", id);
		throw new Error(
			closed !== undefined
				? closedRefusal(closed)
				: `%${String(id)} はありません。devhub --tell task list で番号を確かめてください。`,
		);
	}

	/** The closed one `kind` `id` names, when it is not open: shown from the archive. */
	private closedShown(
		kind: "task" | "escalation",
		id: number,
	): Closed | undefined {
		const open =
			kind === "task"
				? this.ports.orchestrator.tasks().some((one) => one.id === id)
				: this.ports.orchestrator.escalations().some((one) => one.id === id);
		return open ? undefined : this.ports.orchestrator.closed?.(kind, id);
	}

	/** The agents `task` holds that `name` names: by id, id prefix or name. */
	private heldAgents(taskId: number, name: string) {
		return this.task(taskId).agents.filter(
			(one) =>
				one.agentId === name ||
				one.name === name ||
				(name.length >= 4 && one.agentId.startsWith(name)),
		);
	}

	/** An agent named as `escalation edit` takes it: one the task holds, else an open one. */
	private boundAgentId(taskId: number, name: string): string {
		const held = this.heldAgents(taskId, name);
		return held.length === 1 ? held[0]!.agentId : this.agent(name).id;
	}

	/**
	 * An agent named as `task unbind` takes it: one the task's record holds,
	 * by id, id prefix or name, open or not. The record is what is being
	 * edited, so the agent need not be live (a closed fork stays bound).
	 */
	private boundAgentOf(taskId: number, name: string): string {
		const task = this.task(taskId);
		const bound = this.heldAgents(taskId, name);
		if (bound.length === 1) return bound[0]!.agentId;
		throw new Error(
			bound.length === 0
				? `${JSON.stringify(name)} は %${String(taskId)} のエージェントではありません (エージェント: ${task.agents.map((one) => one.agentId).join(", ") || "なし"})。`
				: `${JSON.stringify(name)} は %${String(taskId)} のエージェント ${String(bound.length)} 体に当たります。id で指定してください: ${bound.map((one) => one.agentId).join(", ")}。`,
		);
	}

	/** `usage --by …`: the token report, as a table or the whole of it. */
	private async tokens(
		command: Extract<TellCommand, { verb: "usage-tokens" }>,
	): Promise<TellAnswer> {
		if (this.ports.tokens === undefined)
			throw new Error("この DevHub はトークン使用量を読みません。");
		const now = this.clock.now();
		const { since } = command;
		const query: TokenQueryWire =
			"range" in since
				? { range: since.range, by: command.by }
				: {
						range: "custom",
						by: command.by,
						from: "agoMs" in since ? now - since.agoMs : since.at,
						...(command.until === undefined ? {} : { to: command.until }),
					};
		const report = await this.ports.tokens(query);
		return {
			message: tokensText(report, command.cache, now),
			data: tokensJson(report, command.cache),
		};
	}

	private board(): TellAnswer {
		const board = this.ports.orchestrator.board();
		const now = this.clock.now();
		const section = (
			title: string,
			tasks: readonly TaskWire[],
			extra: (task: TaskWire) => string[] = () => [],
		) => [
			`${title} (${String(tasks.length)}):`,
			...tasks.flatMap((task) => [
				`  ${taskLine(task)}`,
				...extra(task),
				...taskDetailLines(task, now).map((line) => `    ${line}`),
			]),
		];
		const lines = [
			`orchestrator: ${board.orchestratorAgentId ?? "none"}  (mode ${board.mode ?? "off"})`,
			...section("回答待ち answer — マスターの答え待ち", board.answer, (task) =>
				raisedLines(task, now).map((line) => `    ${line}`),
			),
			...section("処理中 in_progress", board.inProgress),
			...section("待機 waiting", board.waiting),
			...needsActionLines(board, now),
		];
		return {
			message: lines.join("\n"),
			data: {
				orchestratorAgentId: board.orchestratorAgentId ?? null,
				paused: board.paused,
				mode: board.mode ?? "off",
				answer: board.answer,
				inProgress: board.inProgress,
				waiting: board.waiting,
				needsAction: board.needsAction,
				planReview: board.planReview ?? {},
			},
		};
	}

	private async newTask(
		command: Extract<TellCommand, { verb: "task-new" }>,
	): Promise<TellAnswer> {
		if (command.ephemeral === true) this.refuseEphemeral();
		const problem = this.ports.orchestrator.placementProblem({
			title: command.title,
			...(command.after === undefined ? {} : { after: command.after }),
			...(command.before === undefined ? {} : { before: command.before }),
			...(command.scope === undefined ? {} : { scope: command.scope }),
		});
		if (problem !== undefined)
			throw new Error(
				`task new を断りました: ${problem}。何も作っていません。`,
			);
		const context = this.sessionContext();
		const madeIn =
			context?.role === "router"
				? ROUTER_KEY
				: context?.role === "handler"
					? context.delivery
					: undefined;
		const task = this.ports.orchestrator.newTask(
			{
				title: command.title,
				...(command.issue === undefined ? {} : { issue: command.issue }),
				...(command.after === undefined ? {} : { after: command.after }),
				...(command.before === undefined ? {} : { before: command.before }),
				...(command.deadline === undefined
					? {}
					: { deadline: command.deadline }),
				...(command.estimate === undefined
					? {}
					: { estimate: estimateOf(command.estimate) }),
				...(command.scope === undefined ? {} : { scope: command.scope }),
				...(command.priority === undefined
					? {}
					: { priority: command.priority }),
				...(command.ephemeral === true ? { ephemeral: true as const } : {}),
			},
			madeIn,
		);
		const order = this.ports.orchestrator.board().plan.run?.order ?? [];
		const placed = `優先度 ${task.plan.priority === undefined ? "なし" : priorityWords(task.plan.priority)}: 計画の順で ${String(order.indexOf(task.id) + 1)}/${String(order.length)}${command.priority === undefined ? ` (既定で最下位です。上げるなら task priority set <タスクを順に>)` : ""}。`;
		const next =
			task.plan.state === "waiting"
				? "計画の中で待ちます。前のものが満たされると、ループがリーダーにメンバーを始めるよう頼みます。"
				: // The same with the run slots free or full: a start given now
					// waits for a slot by itself (the queue is transparent).
					`エージェントは agent new --task ${String(task.id)} / issue assign --task ${String(task.id)} / task bind ${String(task.id)} <a> で付けてください。`;
		return {
			message: [
				`${taskLine(task)} を作りました。${next}${placed}`,
				...planLines(task, this.clock.now()),
				...conflictWarnings(this.ports.orchestrator.board(), task.id),
			].join("\n"),
			data: task,
		};
	}

	private editTask(
		command: Extract<TellCommand, { verb: "task-edit" }>,
	): TellAnswer {
		if (command.scope !== undefined) {
			const problem = this.ports.orchestrator.placementProblem({
				id: command.id,
				scope: command.scope,
			});
			if (problem !== undefined)
				throw new Error(
					`task edit を断りました: ${problem}。何も変えていません。`,
				);
		}
		const task = this.ports.orchestrator.editTask(command.id, {
			...(command.title === undefined ? {} : { title: command.title }),
			...(command.estimate === undefined
				? {}
				: { estimate: estimateOf(command.estimate) }),
			...(command.scope === undefined ? {} : { scope: command.scope }),
		});
		return {
			message: [
				taskLine(task),
				...(command.scope === undefined
					? []
					: conflictWarnings(this.ports.orchestrator.board(), task.id)),
			].join("\n"),
			data: task,
		};
	}

	/** `--by`: a task, a party, the clock, or an agent named by id or name. */
	private satisfier(text: string): Satisfier {
		const read = parseSatisfier(text);
		if (read.kind !== "agent") return read;
		const agent = this.agent(read.agentId);
		return { kind: "agent", agentId: agent.id, name: agent.name };
	}

	/** `task plan`: the DAG as text. */
	private planAnswer(): TellAnswer {
		const board = this.ports.orchestrator.board();
		const tasks = this.ports.orchestrator.tasks();
		return {
			message: planText(tasks, board, this.clock.now()),
			// `--json task plan` (docs/orchestrator.md, "The plan as data"):
			// what a review needs to read and edit the plan.
			data: {
				tasks: tasks
					.filter((one) => one.state !== "done")
					.map((one) => ({
						id: one.id,
						title: one.title,
						state: one.state,
						plan: one.plan,
						...(one.pinned === true ? { pinned: true } : {}),
						agents: one.agents.map((agent) => ({
							id: agent.agentId,
							name: agent.name,
							live: agent.live,
							...(agent.status === undefined ? {} : { status: agent.status }),
						})),
						questions: one.escalations
							.filter((esc) => esc.state === "open")
							.map((esc) => ({
								esc: esc.id,
								title: esc.title,
								...(esc.agentId === undefined ? {} : { agent: esc.agentId }),
							})),
					})),
				...(board.plan.run === undefined
					? {}
					: {
							run: {
								...board.plan.run,
								words: runWords(board.plan.run),
							},
						}),
				gates: board.plan.gates,
				...(board.plan.nextAt === undefined
					? {}
					: { nextAt: board.plan.nextAt }),
				needsAction: board.needsAction.filter((one) => one.kind === "plan"),
			},
		};
	}

	private showTask(id: number): TellAnswer {
		// A closed one: what it was, from the archive.
		const closed = this.closedShown("task", id);
		if (closed !== undefined)
			return { message: closedRecordLines(closed).join("\n"), data: closed };
		const task = this.task(id);
		const now = this.clock.now();
		// Being shown the answers is reading them: 'agent wait --any' stops
		// reporting them.
		for (const one of task.escalations) this.acknowledgeEscalation(one);
		const lines = [
			taskLine(task),
			...taskDetailLines(task, now),
			...(task.troubles ?? []).flatMap((one) => ["", ...troubleLines(one)]),
			...task.escalations.flatMap((one) => ["", ...escalationLines(one)]),
		];
		return { message: lines.join("\n"), data: task };
	}

	private listTasks(): TellAnswer {
		const tasks = this.ports.orchestrator.tasks();
		return {
			message:
				tasks.length === 0
					? `開いているタスクはありません。task new --title … で作れます。`
					: tasks.map(taskLine).join("\n"),
			data: { tasks },
		};
	}

	private acknowledgeEscalation(one: EscalationWire): void {
		this.memory.markAnswerSeen(callerKey(this.caller), one.id);
		// A fork handling the answer reads it for the orchestrator.
		if (
			(this.callerIsOrchestrator() || this.callerIsFork()) &&
			one.answer !== undefined
		)
			this.ports.orchestrator.acknowledge?.(one.id);
	}

	/**
	 * `escalation answer`: DevHub's leader turn (a fork) or
	 * the router answers an open question for the person. Only those, and
	 * only what `leaderTurnAnswerRefusal` leaves (checked again in the service).
	 */
	private async answerFor(
		command: Extract<TellCommand, { verb: "escalation-screen" }>,
	): Promise<TellAnswer> {
		const agentId = this.caller?.agentId;
		const port = this.ports.orchestrator.answerFor;
		if (port === undefined)
			throw new Error(
				"この DevHub はコマンドからエスカレーションに答えません。",
			);
		if (
			agentId === undefined ||
			!(
				this.callerIsOrchestrator() ||
				this.callerIsFork() ||
				this.sessionContext()?.role === "handler"
			)
		)
			throw new Error(
				"escalation screen はリーダーの代理判断の番が使います。マスターに聞くことは escalation new で上げてください。",
			);
		const markdown = command.text ?? "";
		const done = await port(command.id, markdown, {
			agentId,
			reason: command.reason,
			text: markdown,
		});
		const id = `#${String(done.escalation.id)} 「${done.escalation.title}」`;
		if (done.outcome === "unchanged")
			return {
				message: `${id} はもう閉じています (${done.escalation.state})。何も変えていません。`,
				data: done.escalation,
			};
		if (done.outcome === "stale")
			return {
				message: `${id} は前提が変わっていました (${(done.stale ?? []).join("; ")})。答えましたが何も記録せず、前提が変わったことをリーダーに伝えました。`,
				data: done.escalation,
			};
		const undo = done.escalation.recommendation?.undo;
		return {
			message:
				`${id} に自分で答えました: ${markdown}。理由は答えに残しました。` +
				(undo === undefined ? "" : `取り消すには: ${undo}。`) +
				(done.escalation.agentId === undefined ||
				done.escalation.agentId === agentId
					? "答えの残りは自分で進めてください。"
					: `${done.escalation.agentId} に伝えました。`),
			data: done.escalation,
		};
	}

	/**
	 * `task new --ephemeral` is a custom timer's: allowed only while
	 * handling a `timer.elapsed` — its fork, or the router in the turn the
	 * timer was sent to it itself (no fork took it) — and never inside an
	 * ephemeral task itself.
	 */
	private refuseEphemeral(): void {
		const context = this.sessionContext();
		const inside =
			context?.task === undefined
				? undefined
				: this.ports.orchestrator
						.tasks()
						.find((one) => one.id === context.task);
		if (inside?.ephemeral === true)
			throw new Error(
				`使い捨てのタスク %${String(inside.id)} の中では task new --ephemeral は使えません。--ephemeral を外して普通のタスクを作ってください (見つけたことをマスターに届けるのは普通のタスクです)。`,
			);
		if (
			(context?.role !== "handler" && context?.role !== "router") ||
			context.timer !== true
		)
			throw new Error(
				"task new --ephemeral は、マスターのタイマー (timer.elapsed) の配信を処理している間だけ使えます。普通のタスクを作ってください。",
			);
	}

	/**
	 * `escalation new` (`docs/orchestrator.md`, "Raising one: a draft"): an
	 * agent's question for the master — an approval when it names a step, a
	 * mute when it names an event — refused only for what cannot be an
	 * escalation at all — an empty body, no task, an attachment that cannot
	 * be read; what only looks wrong is raised with its pre-checks
	 * (`Escalation.checks`). Whoever raised it, the screener reads it on
	 * its way up one level (`screenedKind`): a member's to the leader, the
	 * leader's own — an outside caller's among them — to the master. A
	 * DevHub bug is no escalation: `trouble` reports it.
	 */
	private async raise(
		command: Extract<TellCommand, { verb: "escalation-new" }>,
	): Promise<TellAnswer> {
		if (command.body.trim() === "")
			throw new Error(
				"本文が空です。何をなぜしていたか、何が起きたか (証拠つき)、いま何が要るか、答えのあと何をするかを書いてください。",
			);
		const context = this.sessionContext();
		// Who raised it, said truthfully: a member is a member even where
		// its context is not read (a paneless call from its own process).
		const callerId = this.caller?.agentId;
		const member =
			context?.role === "worker" ||
			(context === undefined &&
				callerId !== undefined &&
				this.ports.orchestrator
					.tasks()
					.some(
						(one) =>
							one.state !== "done" &&
							one.agents.some((agent) => agent.agentId === callerId),
					));
		// The contact by default: a member is asking for itself.
		const memberId = member ? this.caller?.agentId : undefined;
		const task = this.task(command.task);
		const { links, dropped } = await this.checkedLinks(
			command.links,
			command.body,
		);
		const attachments = this.attachedFiles(command.attachments);
		// A task already done has no board to show it on: never refused —
		// its leader is given it to decide what comes of it.
		if (task.state === "done") {
			this.ports.orchestrator.tellLeader(
				task.id,
				[
					`${this.callerWords()} が、完了した %${String(task.id)} についてマスターへの問いを上げようとしました。続きの作業ならタスクを作り (task new)、マスターに聞くことならそのタスクで上げてください。`,
					`題: ${command.title}`,
					"本文:",
					command.body,
				].join("\n"),
			);
			return {
				message: `%${String(task.id)} は完了しているので、マスターへの問いにはせず、リーダーに伝えました。リーダーが続きを決めます。この番を終えるか、ほかの作業を続けてください。`,
				data: null,
			};
		}
		const made = this.ports.orchestrator.raise({
			taskId: task.id,
			kind: command.kind,
			...(command.step === undefined ? {} : { step: command.step }),
			...(command.options === undefined ? {} : { options: command.options }),
			...(command.suppress === undefined
				? {}
				: {
						suppress: {
							event: command.suppress.event as StandingKind,
							subject: command.suppress.pr ?? "",
						},
					}),
			origin: member ? "member" : "leader",
			title: command.title,
			markdown: command.body,
			links,
			...labelsFor(command.links, links, command.linkLabels),
			...(attachments.length === 0 ? {} : { attachments }),
			// The contact: the member itself by default.
			...(command.agent !== undefined
				? { agentId: this.boundAgentId(task.id, command.agent) }
				: memberId !== undefined
					? { agentId: memberId }
					: {}),
			...(this.caller?.agentId === undefined
				? {}
				: { raisedBy: this.caller.agentId }),
			...(dropped.length === 0 ? {} : { checks: dropped }),
			visual: visualRule(command.noVisualAppropriate === true),
		});
		this.memory.markAnswerSeen(callerKey(this.caller), made.id);
		return {
			message: `!${String(made.id)}「${made.title}」(${made.kind}) を %${String(task.id)} の下書きとして上げました。${draftWords(made.id, made.origin, screenedKind(made.kind), this.caller?.agentId !== undefined)}${attachedWords(attachments)}${checksWords(made.checks)}`,
			data: made,
		};
	}

	/**
	 * `trouble` (`docs/orchestrator.md`, "困りごと"): a report that DevHub is
	 * wrong, raised at once and cheaply — no draft, no screening; the
	 * caller goes on. Separate by default (a task of its own, naming the
	 * caller's task); `--blocking`, on the caller's task, its error state.
	 * The task is always said (`--task T`, or `--no-task`), never filled
	 * from the caller's context. A task already done never refuses it: the
	 * report goes separate, about no task, the task named in its body.
	 * One the `quick_text` check reads as the same defect as an open report
	 * is not raised: the answer names that one and how to add to it
	 * (statiolake/project-items#343) — an answer, not a refusal, so it
	 * does not end with the line that says to raise a 困りごと.
	 */
	private async troubleNew(
		command: Extract<TellCommand, { verb: "trouble-new" }>,
	): Promise<TellAnswer> {
		const callerId = this.caller?.agentId;
		const named =
			command.task === undefined ? undefined : this.task(command.task);
		const done = named?.state === "done" ? named : undefined;
		const task = done === undefined ? named : undefined;
		const blocking = command.blocking && task !== undefined;
		const raise = await this.ports.orchestrator.raiseTrouble({
			// A separate report from no task names none (0, as DevHub's own).
			taskId: task?.id ?? 0,
			blocking,
			title: command.title,
			markdown:
				done === undefined
					? command.body
					: `> %${String(done.id)}「${done.title}」(完了済み) から\n\n${command.body}`,
			...(callerId === undefined ? {} : { agentId: callerId }),
		});
		if (raise.kind === "same") {
			const same = raise.report;
			const n = String(same.id);
			return {
				message: `困りごとは上げていません: すでに開いている困りごと trouble ${n}「${same.title}」と同じ不具合だと判断しました (quick_text)。足すことがあれば trouble show ${n} で読み、trouble edit ${n} --body - で書き足してください (本文は置き換わるので、元の本文も含めて書く)。${blocking ? `%${String(task?.id ?? 0)} は止めていません。` : ""}作業を続けてください。`,
				data: same,
			};
		}
		const made = raise.report;
		const doneWords =
			done === undefined
				? ""
				: ` %${String(done.id)} は完了しているので、タスクから離して上げました。`;
		return {
			message: blocking
				? `困りごと trouble ${String(made.id)}「${made.title}」を %${String(made.taskId)} に上げました (--blocking)。タスクはマスターが扱うまで止まります。この番を終えてください。`
				: `困りごと trouble ${String(made.id)}「${made.title}」を別タスク %${String(made.taskId)}${made.about === undefined ? "" : ` (%${String(made.about)} について)`} に上げました。作業を続けてください。${doneWords}`,
			data: made,
		};
	}

	/** The open troubles, each with the task it is on, by number. */
	private openTroubles(): readonly {
		readonly report: TroubleWire;
		readonly task: TaskWire;
	}[] {
		return this.ports.orchestrator
			.tasks()
			.flatMap((task) =>
				(task.troubles ?? []).map((report) => ({ report, task })),
			)
			.sort((a, b) => a.report.id - b.report.id);
	}

	/**
	 * `trouble list [--task T]`: the open troubles, a line each, in the
	 * columns `escalation list` has (number, state, task, kind, age, title).
	 * An empty list says where the other record is (`escalation list`): the
	 * two are mistaken for each other (statiolake/devhub#255).
	 */
	private troubleList(task: number | undefined): TellAnswer {
		const all = this.openTroubles().filter(
			(one) => task === undefined || one.task.id === task,
		);
		const now = this.clock.now();
		return {
			message:
				all.length === 0
					? `${task === undefined ? "" : `%${String(task)} に`}開いている困りごとはありません (${TROUBLE_IS}。マスターへの問いはエスカレーションです: escalation list)。`
					: all
							.map(
								({ report, task: on }) =>
									`${troubleRef(report.id)}  open  %${String(on.id)}  ${report.blocking ? "blocking" : "separate"}  ${span(now - report.at)}  ${report.title}`,
							)
							.join("\n"),
			data: { troubles: all.map((one) => one.report) },
		};
	}

	/** `trouble show N`: one open trouble, whole, as `task show` prints it under its task. */
	private troubleShow(id: number): TellAnswer {
		const found = this.openTroubles().find((one) => one.report.id === id);
		if (found === undefined)
			throw new Error(
				`${troubleRef(id)} は開いている困りごとではありません (扱い済みか、その番号がない)。開いているものは trouble list で見てください。マスターへの問いはエスカレーションです: escalation show ${String(id)}。`,
			);
		return {
			message: [
				`task: ${taskLine(found.task)}`,
				...troubleLines(found.report),
			].join("\n"),
			data: found.report,
		};
	}

	/**
	 * `trouble separate N`: a blocking report moved to a task of its own — its
	 * raiser found a way around it, or the leader judges the work can go on
	 * (`--reason`). Never automatic.
	 */
	private troubleSeparate(
		command: Extract<TellCommand, { verb: "trouble-separate" }>,
	): TellAnswer {
		const by = this.caller?.agentId ?? "outside";
		const moved = this.ports.orchestrator.separateTrouble(command.id, {
			by,
			...(command.reason === undefined ? {} : { reason: command.reason }),
		});
		return {
			message: `trouble ${String(moved.id)} を別タスク %${String(moved.taskId)} に移しました。%${String(moved.about ?? 0)} はそのまま続きます。`,
			data: moved,
		};
	}

	/**
	 * `trouble edit N` (`docs/orchestrator.md`, "困りごと"): an open report's
	 * words revised into a better one — by anyone (the owner, #195): its
	 * raiser, another agent, the leader, the person. It stays standing, the
	 * same number in the same place; the words it had are kept on it.
	 */
	private troubleEdit(
		command: Extract<TellCommand, { verb: "trouble-edit" }>,
	): TellAnswer {
		const by = this.caller?.agentId ?? "person";
		const revised = this.ports.orchestrator.reviseTrouble(
			command.id,
			{
				...(command.title === undefined ? {} : { title: command.title }),
				...(command.body === undefined ? {} : { markdown: command.body }),
			},
			by,
		);
		return {
			message: `trouble ${String(revised.id)}「${revised.title}」を書き直しました。状態はそのままで、マスターには新しい文面が見えます (前の文面は版 ${String(revised.revisions?.length ?? 0)} として残っています)。`,
			data: revised,
		};
	}

	/** `escalation screen ID release`: the leader's proxy turn's release. */
	/** `memory show`: the leader's memory, a numbered line each. */
	private memoryShow(): TellAnswer {
		const lines = memoryLines(this.ports.orchestrator.board().memory.text);
		return {
			message:
				lines.length === 0
					? "リーダーの記憶は空です (0 行)。"
					: [
							`リーダーの記憶 (${String(lines.length)} 行。直すなら memory edit <n> --text "…"、消すなら memory forget <n>):`,
							...lines.map((line, at) => `${String(at + 1)}. ${line}`),
						].join("\n"),
			data: { lines },
		};
	}

	/**
	 * `memory edit N` / `memory forget N`: line N of the leader's memory
	 * rewritten or gone, through the person's own save
	 * (`OrchestratorService.editMemory`). The leader's and the master's
	 * alone (`LEADERS_OWN`, refused before this). The answer names the line as it was, so a number read from
	 * an older list is seen at once.
	 */
	private memoryChange(
		command: Extract<
			TellCommand,
			{ verb: "memory-edit" } | { verb: "memory-forget" }
		>,
	): TellAnswer {
		// No agent: the master's (a refused agent never gets here).
		const agentId =
			this.caller?.paneless === true ? undefined : this.caller?.agentId;
		const { text, digest } = this.ports.orchestrator.board().memory;
		const lines = memoryLines(text);
		const was = lines[command.line - 1];
		if (was === undefined)
			throw new Error(
				`リーダーの記憶に ${String(command.line)} 行目はありません (いま ${String(lines.length)} 行)。memory show で番号を確かめてください。`,
			);
		if (command.verb === "memory-edit" && /[\r\n]/u.test(command.text.trim()))
			throw new Error(
				"記憶は 1 行 1 件です。--text は 1 行で書いてください (分けるなら別の行を書き直してください)。",
			);
		const now =
			command.verb === "memory-edit" ? command.text.trim() : undefined;
		const next = lines.flatMap((line, at) =>
			at !== command.line - 1 ? [line] : now === undefined ? [] : [now],
		);
		this.ports.orchestrator.editMemory(
			next.join("\n"),
			digest,
			agentId === undefined ? "the master (CLI)" : `the leader (${agentId})`,
		);
		return {
			message:
				now === undefined
					? `リーダーの記憶の ${String(command.line)} 行目「${was}」を消しました (いま ${String(next.length)} 行)。`
					: `リーダーの記憶の ${String(command.line)} 行目「${was}」を「${now}」に書き直しました。`,
			data: { line: command.line, was, ...(now === undefined ? {} : { now }) },
		};
	}

	private async screenEscalation(
		command: Extract<TellCommand, { verb: "escalation-screen" }>,
	): Promise<TellAnswer> {
		const agentId = this.caller?.agentId;
		const context = this.sessionContext();
		if (
			agentId === undefined ||
			!(
				this.callerIsOrchestrator() ||
				this.callerIsFork() ||
				context?.role === "handler"
			)
		)
			throw new Error(
				"escalation screen はリーダーの代理判断の番が使います。マスターに聞くことは escalation new で上げてください。",
			);
		if (command.verdict === "answer")
			throw new Error("escalation screen … answer is answerFor's.");
		const done = this.ports.orchestrator.screen(command.id, {
			verdict: command.verdict,
			by: agentId,
			reason: command.reason,
		});
		const id = `!${String(done.id)} 「${done.title}」`;
		return {
			message: `${id} をそのままマスターのボードに出しました (${done.kind})。`,
			data: done,
		};
	}

	/**
	 * `--attach`'s pictures, bytes in hand, as the command sent them.
	 * Checked here, so a refusal comes before anything is written.
	 */
	private attachedFiles(
		all: readonly TellAttachment[] | undefined,
	): readonly AttachmentFile[] {
		const files = (all ?? []).map((one): AttachmentFile => {
			switch (one.kind) {
				case "file":
					return {
						name: posixBasename(one.path),
						bytes: Buffer.from(one.base64, "base64"),
						...(one.caption === undefined ? {} : { caption: one.caption }),
					};
				case "path":
					// The command sends the bytes before the words get here.
					throw new AttachmentError(`${one.path} は送っていません。`);
			}
		});
		checkAttachments(files);
		return files;
	}

	private showEscalation(id: number, bodyOnly = false): TellAnswer {
		// A closed one no longer held: what it was, from the archive.
		const closed = this.closedShown("escalation", id);
		if (closed?.kind === "escalation") {
			const question = closedQuestion(closed);
			return bodyOnly && question !== undefined
				? { message: question, data: { markdown: question } }
				: { message: closedRecordLines(closed).join("\n"), data: closed };
		}
		const one = this.escalation(id);
		if (bodyOnly)
			return {
				message: one.question.markdown,
				data: { markdown: one.question.markdown },
			};
		this.acknowledgeEscalation(one);
		return {
			message: [
				`task: ${(() => {
					// A closed one may name a task closed since.
					const task = this.ports.orchestrator
						.tasks()
						.find((each) => each.id === one.taskId);
					return task === undefined
						? `%${String(one.taskId)} (closed)`
						: taskLine(task);
				})()}`,
				...escalationLines(one),
			].join("\n"),
			data: one,
		};
	}

	/**
	 * `escalation reraise N` (`docs/orchestrator.md`, "Raising one: a draft"): a
	 * withdrawn escalation raised again as it was — the task's member or the
	 * leader. Changed words are a new escalation (`RAISE_NEW`).
	 */
	private reraiseEscalation(
		command: Extract<TellCommand, { verb: "escalation-reraise" }>,
	): TellAnswer {
		const raised = this.ports.orchestrator.reraiseEscalation(
			command.id,
			this.caller?.agentId,
		);
		return {
			message: `!${String(command.id)} を下書き !${String(raised.id)}「${raised.title}」(${raised.kind}) として上げ直しました。${draftWords(raised.id, raised.origin, screenedKind(raised.kind), this.caller?.agentId !== undefined)}`,
			data: raised,
		};
	}

	private listEscalations(
		state: "draft" | "screening" | "open" | undefined,
		task: number | undefined,
		cause: string | undefined,
		kind: EscalationKind | undefined,
	): TellAnswer {
		// Every pending one unless a state is named: open, and a member's
		// waiting for the leader's screening (screening) — that one is on no
		// board yet, so a list that left it out hid it.
		const all = this.ports.orchestrator
			.escalations()
			.filter(
				(one) =>
					(state === undefined
						? one.state === "open" || one.state === "screening"
						: one.state === state) &&
					(task === undefined || one.taskId === task) &&
					(kind === undefined || one.kind === kind) &&
					(cause === undefined ||
						(one.cause?.kinds ?? ["unknown"]).includes(cause)),
			);
		const now = this.clock.now();
		return {
			message:
				all.length === 0
					? `${cause === undefined ? "" : `${cause} で上がった`}${state === undefined ? "" : `${state} の`}エスカレーションはありません (${ESCALATION_IS}。困りごとは trouble list です)。`
					: all
							.map(
								(one) =>
									`!${String(one.id)}  ${one.state}  %${String(one.taskId)}  ${one.kind}  ${span(now - (one.answer?.at ?? one.withdrawn?.at ?? one.question.at))}  ${one.title}${one.screener === undefined ? "" : `  (スクリーナー: ${screenerLine(one.screener, one.origin)})`}${one.cause === undefined ? "" : `  (起票のきっかけ: ${causeWords(one.cause)})`}`,
							)
							.join("\n"),
			data: { escalations: all },
		};
	}

	private async startOrchestrator(
		command: Extract<TellCommand, { verb: "orchestrator-start" }>,
	): Promise<TellAnswer> {
		const missing: string[] = [];
		if (command.root === undefined) {
			const configured = this.ports.orchestrator.configuredRoot();
			missing.push(
				`--root <path> を付けてください: リーダーが動くフォルダです${configured === undefined ? "" : ` (orchestrator.root は ${configured})`}`,
			);
		}
		const running = this.ports.orchestrator.board().orchestratorAgentId;
		if (running !== undefined)
			missing.push(
				`リーダーはもう動いています (${running})。動かせるのは 1 つだけなので、先に orchestrator stop で止めてください`,
			);
		refuseMissing(missing);
		const agentId = await this.ports.orchestrator.start({
			root: command.root!,
			prompt: command.prompt,
		});
		return {
			message: `リーダー ${agentId} (Claude Code、GUI) を ${command.root!} で起動しています。準備ができたら ${command.prompt === undefined ? "init イベント" : "--prompt"} を送ります。devhub --tell focus orchestrator で表示できます。`,
			data: { agentId, root: command.root },
		};
	}

	private orchestratorEvents(last: number): TellAnswer {
		const entries = this.ports.orchestrator.events(last);
		return {
			message:
				entries.length === 0
					? "イベントはまだありません。"
					: entries
							.map(
								(entry) =>
									`${String(entry.seq).padStart(4)} ${new Date(entry.at).toISOString().slice(11, 19)} ${entry.fate.padEnd(9)} ${entry.line}`,
							)
							.join("\n"),
			data: { events: entries },
		};
	}

	private timerList(): TellAnswer {
		const timers = this.ports.orchestrator.timers();
		const lines =
			timers.length === 0
				? [
						"タイマーはありません。タイマーは設定の [[orchestrator.timers]] で作ります。",
					]
				: timers.map(
						(timer) =>
							`${timer.name}  every ${timer.interval}  (${timer.source})  next ${new Date(timer.nextAt).toISOString()}`,
					);
		return {
			message: lines.join("\n"),
			data: { timers },
		};
	}

	private orchestratorStatus(): TellAnswer {
		const board = this.ports.orchestrator.board();
		const agent =
			board.orchestratorAgentId === undefined
				? undefined
				: this.liveAgents().get(board.orchestratorAgentId);
		const counts = {
			answer: board.answer.length,
			inProgress: board.inProgress.length,
			waiting: board.waiting.length,
		};
		return {
			message: [
				agent === undefined
					? "リーダーは動いていません。"
					: `orchestrator: ${agent.name} (${agent.id}), ${agent.status}${agent.presentation === "gui" ? "" : ", terminal"}`,
				// The same counts as `task plan`'s header: the queue book's.
				board.plan.run === undefined
					? `tasks: 回答待ち ${String(counts.answer)}, 待機 ${String(counts.waiting)}`
					: `tasks: ${runWords(board.plan.run)} · 回答待ち ${String(counts.answer)} · 待機 ${String(counts.waiting)}`,
				modeLine(board.mode ?? "off", board.autoSaving),
				githubPollingLine(board),
			].join("\n"),
			data: {
				agentId: agent?.id ?? null,
				status: agent?.status ?? null,
				presentation: agent?.presentation ?? null,
				counts,
				paused: board.paused,
				mode: board.mode ?? "off",
				autoSaving: board.autoSaving ?? null,
				inProgressTasks: board.inProgressTasks ?? 0,
				github: board.github,
				root: this.ports.orchestrator.configuredRoot() ?? null,
			},
		};
	}

	// --- terminals --------------------------------------------------------

	/**
	 * The Agent a terminal command is about: the asker itself, and no other.
	 * There is no `--agent` for these on purpose — the terminal beside its pane
	 * is the asking Agent's own, and reaching into another Agent's shell is not
	 * something one Agent may do to another.
	 */
	private callerAgent(): TellAgent {
		const caller = this.caller;
		if (caller === undefined || caller.paneless === true)
			throw new Error(
				"terminal のコマンドは DevHub のエージェントの中からだけ使えます (尋ねるエージェント自身のターミナルについてのコマンドです)。この devhub はエージェントの中で動いていません。",
			);
		if (caller.agentId === undefined)
			throw new Error(
				"terminal のコマンドはエージェントのものです。エージェント自身のペインから実行してください (ここはターミナルで、エージェントではありません)。",
			);
		for (const workspace of this.ports.workspaces()) {
			const agent = workspace.agents.find((one) => one.id === caller.agentId);
			if (agent) return agent;
		}
		throw new Error(
			`尋ねているエージェント (${caller.agentId}) は、もう DevHub で開いていません。`,
		);
	}

	/**
	 * `devhub --tell browser …`: on the asking Agent's Workspace's browser.
	 * Always an Agent's, as the terminal is; from a host, the same verbs over
	 * the same socket — the files they write and read are this Mac's, and the
	 * answer says when a verb cannot reach them.
	 */
	private async browser(
		command: Extract<TellCommand, { verb: "browser" }>,
	): Promise<TellAnswer> {
		const agent = this.callerAgent();
		const browser = this.ports.browser;
		if (browser === undefined)
			throw new Error("この DevHub では DevHub のブラウザが動いていません。");
		const parsed = parseBrowserWords(
			command.words,
			command.stdin,
			command.files === undefined
				? undefined
				: Object.fromEntries(
						Object.entries(command.files).map(([path, base64]) => [
							path,
							Buffer.from(base64, "base64").toString("utf8"),
						]),
					),
		);
		const local = (this.caller?.machine ?? "local") === "local";
		const gone = this.caller?.gone;
		return browser.run(agent.id, parsed, {
			local,
			cwd: command.cwd ?? "/",
			...(gone === undefined ? {} : { gone }),
		});
	}

	/**
	 * `agent-access <agent> [<grant>=on|off]...`: an Agent's grants, the
	 * browser's and the others, said or set — the status bar's popup, from
	 * a command line. The person's (`VERB_CARDS`): an Agent never widens
	 * what it may do.
	 */
	private agentAccess(
		command: Extract<TellCommand, { verb: "agent-access" }>,
	): TellAnswer {
		const browser = this.ports.browser;
		if (browser === undefined)
			throw new Error(
				"この DevHub ではエージェントの許可を持つ DevHub のブラウザが動いていません。",
			);
		const agent = this.agent(command.agent);
		for (const one of command.set)
			browser.setGrant(agent.id, one.grant, one.on);
		const grants = browser.grants(agent.id);
		return {
			message: `${agent.name}: 許可は ${grantsLine(grants)} (ブラウザで届くもの: ${browserReach(grants)}。ブラウザの外: ${programReach(grants)})。`,
			data: { agent: agent.id, grants },
		};
	}

	/**
	 * `secrets exec`: a program run with secrets of `[secrets] for_agents`
	 * (`main/secrets/exec.ts`), on the caller's machine, in its directory.
	 * An Agent's needs `secrets_for_programs`; every run, whoever asks, is
	 * approved by the person. A program that ends other than with 0 is an
	 * error carrying the same output, so the `devhub` that asked fails too.
	 */
	private async secretsExec(
		command: Extract<TellCommand, { verb: "secrets-exec" }>,
	): Promise<TellAnswer> {
		const credentials = this.ports.credentials;
		const machine = this.ports.machine;
		if (credentials === undefined || machine === undefined)
			throw new Error(
				"この DevHub ではシークレットを渡してコマンドを実行できません (DevHub の保存先が開けていません)。マスターに伝えてください。",
			);
		const caller = this.caller;
		const agent =
			caller?.agentId === undefined ? undefined : this.callerAgent();
		const workspaceId =
			agent === undefined
				? (caller?.workspaceId ?? "scratch")
				: this.workspaceOf(agent).id;
		const outcome = await execWithSecrets(
			{
				credentials,
				grants: (agentId) => this.ports.browser?.grants(agentId) ?? [],
				toggle: (grant: AgentGrant) =>
					commandById(grantCommand(grant))?.label ?? grantLabel(grant),
				runtime: machine(caller?.machine ?? "local"),
			},
			{
				agentId: agent?.id,
				agentName:
					agent?.name ??
					(caller?.label === undefined
						? "エージェントでない端末"
						: `エージェントでない端末 (${caller.label})`),
				workspaceId,
				env: command.env,
				...(command.stdin === undefined ? {} : { stdin: command.stdin }),
				argv: command.argv,
				cwd: command.cwd ?? "/",
				...(caller?.gone === undefined ? {} : { gone: caller.gone }),
			},
		);
		const answer = execAnswer(outcome);
		if (outcome.code !== 0) throw new Error(answer.message);
		return answer;
	}

	/**
	 * `secrets askpass`: ssh's question answered (`main/secrets/ssh/`), the
	 * value alone as the answer's message, for the askpass program to print
	 * to ssh. DevHub's own ssh proves itself with `--own` and the token on
	 * stdin; an Agent is known by its origin; anything else is a terminal
	 * that is not an Agent, approved every time.
	 */
	private async secretsAskpass(
		command: Extract<TellCommand, { verb: "secrets-askpass" }>,
	): Promise<TellAnswer> {
		const ssh = this.ports.ssh;
		if (ssh === undefined)
			throw new Error(
				"この DevHub は ssh の問いに答えられません (DevHub の保存先が開けていません)。マスターに伝えてください。",
			);
		const caller = this.caller;
		const agent =
			command.own || caller?.agentId === undefined
				? undefined
				: this.callerAgent();
		const value = await ssh.askpass(
			command.prompt,
			command.own
				? {
						kind: "devhub",
						token: command.token,
						host: command.host,
					}
				: agent !== undefined
					? {
							kind: "agent",
							agentId: agent.id,
							agentName: agent.name,
							workspaceId: this.workspaceOf(agent).id,
						}
					: {
							kind: "terminal",
							name:
								caller?.label === undefined
									? "エージェントでない端末"
									: `エージェントでない端末 (${caller.label})`,
							workspaceId: caller?.workspaceId ?? "scratch",
						},
			caller?.gone,
		);
		return { message: value, data: {} };
	}

	/**
	 * `terminal-access [full|text|off]`: a Workspace's terminal access, said
	 * or set — the person's (`personActs`).
	 */
	private terminalAccess(
		command: Extract<TellCommand, { verb: "terminal-access" }>,
	): TellAnswer {
		const workspace = this.workspace(
			this.workspaceOrCallers(command.workspace),
		);
		const store = this.ports.terminalAccess;
		if (command.access !== undefined) store.set(workspace.id, command.access);
		const access = store.access(workspace.id);
		const found = terminalAccessOf(access);
		return {
			message: `${workspace.name}: ターミナルへのアクセスは ${found.label} (${access}) です。${found.hint}`,
			data: { workspace: workspace.id, terminalAccess: access },
		};
	}

	/** `pane …` / `term …`, for whoever asks: guarded for any caller but the person. */
	private async pane(
		command: Extract<
			TellCommand,
			{ verb: "pane" | "pane-read" | "term" | "term-read" }
		>,
		caller: TellCaller | undefined,
	): Promise<TellAnswer> {
		const panes = this.ports.panes;
		if (panes === undefined)
			throw new Error("この DevHub にはまだ操作できるターミナルがありません。");
		const name: PaneCommandName = command.verb.startsWith("pane")
			? "pane"
			: "term";
		return panes.run(name, command.words, paneCaller(caller, command));
	}

	// --- names -------------------------------------------------------------

	/** `<w>` as given, or the workspace of the pane asking when it is left out. */
	private workspaceOrCallers(name: string | undefined): string {
		if (name !== undefined) return name;
		if (this.caller !== undefined && this.caller.paneless !== true)
			return this.caller.workspaceId ?? "scratch";
		throw new Error(
			"ここでは --workspace <w> を付けてください。この devhub は DevHub のターミナルやエージェントの中で動いていないので、既定のワークスペースがありません。",
		);
	}

	/** `group show [W]`: the named Workspace's group, or the caller's own. */
	private groupShow(name: string | undefined): TellAnswer {
		const workspace =
			name !== undefined
				? this.workspace(name)
				: this.workspaceOf(this.callerAgent());
		const group = this.ports.group.show(workspace.id);
		const lines = [
			`group of ${workspace.name} (${workspace.id})`,
			group.members.length === 0
				? "no members"
				: `members: ${group.members.map((one) => `${one.handle} (${one.kind}, ${one.status})`).join(", ")}`,
			`answering: ${group.floor === undefined ? "なし (マスターの番)" : `${group.floor.handle} (${group.floor.state})`}`,
			`due: ${group.queue.length === 0 ? "none" : group.queue.join(" → ")}`,
			`held: ${group.held.length === 0 ? "none" : group.held.join(", ")}`,
			`この回の残り予算: ${String(group.left)} (回の始めは ${String(group.budget)})`,
			"",
			...group.log.flatMap((entry) => [
				entry.kind === "person"
					? `#${String(entry.n)} master → ${entry.drawn ? `everyone (order: ${entry.to.join(" → ")})` : entry.to.join(", ")}`
					: entry.kind === "said"
						? `#${String(entry.n)} ${entry.handle}${entry.asked.length === 0 ? "" : ` → asks ${entry.asked.join(", ")}`}`
						: `#${String(entry.n)} DevHub`,
				entry.text,
			]),
		];
		return { message: lines.join("\n"), data: group };
	}

	private workspace(name: string): TellWorkspace {
		return findWorkspace(this.ports.workspaces(), name, this.caller?.machine);
	}

	/**
	 * What `--workspace <w>` names, for every command that can act on a
	 * folder no Workspace has open (`agent new`, `session list`, `agent
	 * resume`): the one reading. An id, a name, `scratch` or `orchestrator`
	 * is an open Workspace (`findWorkspace`). A path (absolute by now:
	 * `./x`, `../x` and `~/x` were made so where they were typed) is the
	 * Workspace that has that folder open, and else that folder itself, on
	 * the machine the asking `devhub` runs on: an SSH Workspace's terminal
	 * names folders of its host, anything else this computer's. A path
	 * that is no folder there is refused here. The commands that act only
	 * on an open Workspace read the same names with `workspace`, which
	 * says how to open the folder.
	 */
	private async place(name: string): Promise<WorkspacePlace> {
		if (!name.startsWith("/"))
			return { kind: "workspace", workspace: this.workspace(name) };
		const root = stripSlashes(name);
		// Open somewhere this caller can mean (`findWorkspace`'s reading of a
		// folder: its machine's, or any machine's when it cannot say which,
		// where two is a refusal): that Workspace.
		const open = this.ports
			.workspaces()
			.some(
				(one) =>
					stripSlashes(one.root) === root &&
					(this.caller?.machine === undefined ||
						one.machine === this.caller.machine),
			);
		if (open) return { kind: "workspace", workspace: this.workspace(name) };
		const machine = this.callerMachine();
		const kind = await this.ports.pathKind(root, machine);
		if (kind !== "directory")
			throw new Error(
				kind === "absent"
					? `${root} は、この devhub が動くマシン ${machine} にありません。--workspace には開いているワークスペースの id か名前、またはそのマシンのフォルダのパスを渡してください。`
					: `${root} はフォルダではなくファイルです。--workspace には開いているワークスペースの id か名前、またはフォルダのパスを渡してください。`,
			);
		return { kind: "folder", root, machine };
	}

	/**
	 * `status <task|item|agent>`: one subject's whole state now, as one call —
	 * a task's status, links (as DevHub read them), agents and
	 * questions; an item's state, assignment, lanes and pull request and the
	 * tasks linking it; an agent's task, and its Workspace's facts as the
	 * Sidebar's tooltip has them.
	 */
	private subjectStatus(ref: string): TellAnswer {
		const now = this.clock.now();
		const typed = ref.trim();
		const taskMatch = /^(?:task=|%|#|T)(\d{1,9})$/u.exec(typed);
		if (taskMatch !== null) {
			const found = this.ports.orchestrator.status({
				task: Number(taskMatch[1]),
			});
			if (found === undefined) this.task(Number(taskMatch[1]));
			return {
				message: subjectText(found!, undefined, now),
				data: subjectJson(found!, undefined),
			};
		}
		const isItem =
			/^https?:\/\//iu.test(typed) || /^[\w.-]+\/[\w.-]+#\d+$/u.test(typed);
		if (isItem) {
			const found = this.ports.orchestrator.status({ item: ref });
			if (found === undefined) {
				// Say why here, with what GitHub polling says now: "see another
				// command" left the person guessing whether the item is off the
				// Projects or the Projects were never read.
				const github = this.ports.orchestrator.board().github;
				const why =
					github.assigned === undefined
						? "登録した Projects をまだ読んでいません"
						: `登録した Projects の開いている項目ではなく、開いているタスクもリンクしていません (そこで自分に割り当てられているもの ${String(github.assigned)} 件)`;
				throw new Error(
					`DevHub は ${ref} を読んでいません: ${why}。読むのは、リーダーが動いている間の [orchestrator.github] の Projects にある Issue と pull request、および開いているタスクがリンクしているものだけです。${githubPollingLine(this.ports.orchestrator.board())}`,
				);
			}
			return {
				message: subjectText(found, undefined, now),
				data: subjectJson(found, undefined),
			};
		}
		const agent = this.agent(ref);
		const found = this.ports.orchestrator.status({ agentId: agent.id });
		if (found === undefined)
			throw new Error(
				`${agent.name} (${agent.id}) は Orchestrator の不変条件で読んでいません (リーダー自身は読まず、DevHub の起動前は何も読みません)。`,
			);
		const workspace = this.ports
			.workspaces()
			.find((one) => one.agents.some((each) => each.id === agent.id));
		return {
			message: subjectText(found, workspace?.review, now),
			data: subjectJson(found, workspace?.review ?? null),
		};
	}

	private agent(name: string): TellAgent {
		const all = this.ports
			.workspaces()
			.flatMap((workspace) => workspace.agents);
		// `%T`: the task's primary member (`primaryOf`), open now.
		const typed = /^(?:task=|%|#|T)(\d{1,9})$/u.exec(name.trim());
		if (typed !== null && this.ports.orchestrator.pickAgent !== undefined) {
			const id = Number(typed[1]);
			const task = this.task(id);
			const pick = this.ports.orchestrator.pickAgent(id, true);
			const found =
				pick === undefined
					? undefined
					: all.find((agent) => agent.id === pick.agent.agentId);
			if (found === undefined)
				throw new Error(
					task.agents.length === 0
						? `%${String(id)} にはエージェントがいません。主担当を始めてください (agent new --task ${String(id)} --primary …)。`
						: task.primaryAgentId === undefined
							? `%${String(id)} には主担当がいません。エージェントから選ぶ (task primary ${String(id)} <agent>) か、始めてください (agent new --task ${String(id)} --primary …)。`
							: `%${String(id)} の主担当はいま開いていません。devhub --tell agent resume %${String(id)} で戻してください。`,
				);
			return found;
		}
		const exact = all.filter(
			(agent) => agent.id === name || agent.name === name,
		);
		if (exact.length === 1) return exact[0]!;
		if (exact.length > 1)
			throw new Error(
				`${JSON.stringify(name)} は ${String(exact.length)} 人のエージェントに当たります。id で指定してください: ${exact.map((agent) => agent.id).join(", ")}。`,
			);
		const prefixed = all.filter(
			(agent) => name.length >= 4 && agent.id.startsWith(name),
		);
		if (prefixed.length === 1) return prefixed[0]!;
		if (prefixed.length > 1)
			throw new Error(
				`${JSON.stringify(name)} は複数のエージェントの id の先頭に当たります。もっと長く指定してください。`,
			);
		throw new Error(
			`${JSON.stringify(name)} というエージェントはいません。devhub --tell agent list で確かめてください。`,
		);
	}

	/** A profile that has to be one of `profile list`. */
	private profile(id: string): string {
		const profiles = this.ports.profiles();
		if (!profiles.some((profile) => profile.id === id))
			throw new Error(noProfile(id, profiles));
		return id;
	}

	private async guiConversation(agent: TellAgent): Promise<TellConversation> {
		const conversation =
			agent.presentation === "gui"
				? await this.ports.conversation(agent.id)
				: undefined;
		if (!conversation)
			throw new Error(
				`${agent.name} はターミナルのエージェントです。ここから会話を読んだり答えたりできるのは GUI エージェントだけです。agent send と agent wait はどちらにも使えます。`,
			);
		return conversation;
	}

	// --- workspaces -------------------------------------------------------

	private listWorkspaces(): TellAnswer {
		const workspaces = this.ports.workspaces();
		const lines = workspaces.map((workspace) => {
			const facts = [
				workspace.machine === "local" ? undefined : workspace.machine,
				workspace.branch === undefined
					? undefined
					: `branch ${workspace.branch}`,
				workspace.worktreeOf === undefined
					? undefined
					: `worktree of ${workspace.worktreeOf}`,
				...reviewFacts(workspace),
				// The Orchestrator row's own folder is a row of its own: its
				// helpers may have marked it, and it is not under itself.
				workspace.managed === true && workspace.orchestrator !== true
					? "managed"
					: undefined,
				`${String(workspace.agents.length)} agent${workspace.agents.length === 1 ? "" : "s"}`,
			].filter((fact) => fact !== undefined);
			return `${workspace.selected ? "*" : " "} ${workspace.id}  ${workspace.scratch ? "Scratch" : workspace.name}  ${workspace.root}  (${facts.join(", ")})`;
		});
		return {
			message:
				lines.length === 0
					? "開いているワークスペースはありません。"
					: lines.join("\n"),
			data: { workspaces: workspaces.map(workspaceRow) },
		};
	}

	/**
	 * `workspace manage`: the same flag as `agent manage`, said of a folder.
	 * Never Scratch or the Orchestrator row's own: they are rows of their
	 * own.
	 */
	private async manageWorkspace(name: string): Promise<TellAnswer> {
		const workspace = this.workspace(name);
		if (workspace.scratch || workspace.orchestrator === true)
			throw new Error(
				`${workspace.scratch ? "Scratch" : "リーダー自身のワークスペース"} は独立した行で、Orchestrator の管理下には入りません。`,
			);
		await this.ports.manageWorkspace(workspace.id);
		return {
			message: `${workspace.name} (${workspace.id}) を Orchestrator の管理下に置きました。`,
			data: { workspaceId: workspace.id, managed: true },
		};
	}

	/**
	 * `settings check`: `settings.toml` through DevHub's parser, and the
	 * settings tree's files as its readers take them — `editor-settings.toml`
	 * beside it, and a Workspace's own with `workspace`; or `file` alone, by
	 * its name or as `as` says. Anything refused or not taken is an error, so the command
	 * exits non-zero; a language override in VS Code's file is listed, not
	 * an error.
	 */
	private async settingsCheck(
		only: string | undefined,
		as: string | undefined,
		workspaceName: string | undefined,
	): Promise<TellAnswer> {
		const read = async (file: string): Promise<string | undefined> => {
			try {
				return await readFile(file, "utf8");
			} catch (error: unknown) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT")
					return undefined;
				throw new Error(`${file} を読めません: ${String(error)}`);
			}
		};
		const lines: string[] = [];
		let failed = false;
		/** `problems` said, each as the file `where` names for it. */
		const tree = (
			where: (file: string) => string,
			ok: string,
			problems: readonly SettingsProblem[],
		): readonly string[] => {
			if (problems.some((one) => one.kind !== "unhonoured")) failed = true;
			const said = problems.map(
				(one) =>
					`${where(one.file)}: ${one.message}${one.kind === "unhonoured" ? " (そこではエラーではありません)" : ""}`,
			);
			lines.push(
				...(said.length === 0
					? [`${ok}: OK (DevHub はすべて受け付けます)。`]
					: said),
			);
			return problems.map(settingsProblemText);
		};
		const kind =
			only === undefined
				? undefined
				: settingsFileKind(only, as, posixBasename(this.ports.settingsFile()));
		if (only !== undefined && kind?.kind === "layer") {
			const text = await read(only);
			if (text === undefined) throw new Error(`${only} がないので読めません`);
			const problems = tree(
				() => only,
				only,
				// Whose folder the file is in is not known here: a person-only
				// key in a repository's file is said as left out unless trusted.
				layerFileProblems(kind.layer, text, {
					...this.ports.settingsRules(),
					trusted: {
						unknown:
							"settings check --file はファイルを読み、ワークスペースは読みません。フォルダについては --workspace W で確かめてください",
					},
				}),
			);
			const message = lines.join("\n");
			if (failed) throw new Error(message);
			return { message, data: { file: only, ok: true, problems } };
		}
		const file = only ?? this.ports.settingsFile();
		const text = await read(file);
		if (text === undefined) throw new Error(`${file} がないので読めません`);
		const check = checkSettingsText(text);
		lines.push(settingsCheckMessage(file, check));
		if (!check.ok) failed = true;
		let data: Record<string, unknown> = { file, ...check };
		if (only === undefined) {
			const editorSettings = this.ports.editorSettingsFile();
			const userText = await read(editorSettings);
			if (userText === undefined)
				lines.push(
					`${editorSettings}: ありません。全ワークスペース共通の設定はありません。`,
				);
			const user =
				userText === undefined
					? []
					: tree(
							() => editorSettings,
							editorSettings,
							layerFileProblems(fileLayer(USER_SETTINGS), userText, {
								...this.ports.settingsRules(),
								trusted: false,
							}),
						);
			data = {
				...data,
				editorSettings: { file: editorSettings, problems: user },
			};
			if (workspaceName !== undefined) {
				const workspace = this.workspace(workspaceName);
				const problems = (
					await this.ports.workspaceSettingsProblems(workspace.id)
				).filter(
					// A program left out is the Workspace's, whichever file set it.
					(one) => one.file !== USER_SETTINGS || one.kind === "program",
				);
				const said = tree(
					// The person's file and the extensions' rules are no
					// file of the Workspace's: each by its own name.
					(file) =>
						file === USER_SETTINGS
							? editorSettings
							: file === RULES_UNREAD
								? file
								: `${workspace.root}/${file}`,
					`${workspace.root} 自身の設定 (${workspace.id})`,
					problems,
				);
				data = { ...data, workspace: { id: workspace.id, problems: said } };
			}
		}
		const message = lines.join("\n");
		// Refused or not taken: an error, so the command exits non-zero.
		if (failed) throw new Error(message);
		return { message, data };
	}

	/** `workspace show W`: one Workspace, its branch's GitHub facts in full. */
	private workspaceStatus(name: string): TellAnswer {
		const workspace = this.workspace(name);
		const { review } = workspace;
		const lines = [
			`${workspace.scratch ? "Scratch" : workspace.name} (${workspace.id})  ${workspace.root}${workspace.machine === "local" ? "" : `  on ${workspace.machine}`}${workspace.selected ? "  [selected]" : ""}`,
			`branch: ${workspace.branch ?? "なし (リポジトリではないか、まだ読んでいません)"}`,
			...(workspace.worktreeOf === undefined
				? []
				: [`worktree of: ${workspace.worktreeOf}`]),
			review.issue !== null
				? `Issue #${String(review.issue.number)} (${review.issue.state}): ${review.issue.title}  ${review.issue.url}${review.issue.projects.length === 0 ? "" : `\nlane: ${review.issue.projects.map((one) => `${one.lane ?? "none"} (${one.project})`).join(", ")}`}`
				: review.pendingIssue !== null
					? `Issue #${String(review.pendingIssue)}: GitHub からまだ返事がありません`
					: "Issue: none",
			review.pullRequest === null
				? "pull request: none"
				: `pull request #${String(review.pullRequest.number)} (${review.pullRequest.draft ? "draft" : review.pullRequest.state}): ${review.pullRequest.title}  ${review.pullRequest.url}\nreview decision: ${review.pullRequest.review}`,
			...(review.conversations === null
				? []
				: [`review: ${conversationsText(review.conversations)}`]),
			...(review.pullRequest === null
				? []
				: [
						review.checks === null
							? "CI: head のコミットに報告はまだありません"
							: `CI: ${review.checks.state} - ${String(review.checks.total)} 件中 失敗 ${String(review.checks.failing)}、待ち ${String(review.checks.pending)}、成功・スキップ ${String(review.checks.passedOrSkipped)}`,
					]),
			...(review.unavailable === null
				? []
				: [`unknown: ${review.unavailable}`]),
			`as of: ${review.fetchedAt ?? "DevHub はまだ読み終えていません"}${review.stale === null ? "" : ` (前回の読み込みは途中まで: ${review.stale})`}`,
		];
		return { message: lines.join("\n"), data: workspaceRow(workspace) };
	}

	/**
	 * `workspace close W`: Close Workspace, with every question the window
	 * would ask answered by a flag. Not your own: that would stop you.
	 */
	private async closeWorkspace(
		command: Extract<TellCommand, { verb: "workspace-close" }>,
	): Promise<TellAnswer> {
		const workspace = this.workspace(command.workspace);
		if (workspace.scratch)
			throw new Error("Scratch は今日のフォルダで、閉じられません。");
		if (workspace.orchestrator === true)
			throw new Error(ORCHESTRATOR_CANNOT_CLOSE);
		const caller = this.caller;
		if (caller !== undefined && caller.paneless !== true) {
			const own =
				caller.workspaceId ??
				this.ports.workspaces().find((each) => each.scratch)?.id;
			if (own === workspace.id)
				throw new Error(
					`あなた${caller.agentId === undefined ? " (このターミナル)" : ""}は ${workspace.name} (${workspace.id}) の中で動いているので、閉じると自分も止まります。マスターか、別のワークスペースのエージェントに閉じてもらってください。`,
				);
		}
		const closed = await this.ports.closeWorkspace(workspace.id, {
			worktree: command.worktree,
			agents: command.agents,
			terminals: command.terminals,
			discardUnsaved: command.discardUnsaved,
		});
		if (closed.kind === "questions")
			throw new Error(
				[
					`${workspace.name} (${workspace.id}) は閉じていません。ウィンドウなら次を聞くので、答えをフラグで渡してください:`,
					...closed.questions.map(
						(question) =>
							`  ${question.flag}${question.values.length === 0 ? "" : ` ${question.values.join("|")}`}  - ${question.why}`,
					),
				].join("\n"),
			);
		const after = this.ports.workspaces();
		const next = after.find((each) => each.selected);
		const agents = workspace.agents.map((agent) => agent.id);
		const facts = [
			agents.length === 0
				? undefined
				: `エージェント ${String(agents.length)} 体を止めました (${workspace.agents.map((agent) => agent.name).join(", ")})`,
			closed.busyTerminalProcesses === 0
				? undefined
				: `ターミナルの実行中のプロセス ${String(closed.busyTerminalProcesses)} 個を終えました`,
			closed.discarded.length === 0
				? undefined
				: `${closed.discarded.join(", ")} の保存していない変更を捨てました`,
			closed.worktree === "removed"
				? `worktree ${workspace.root} を消しました`
				: closed.worktree === "kept"
					? `worktree ${workspace.root} はディスクに残しました`
					: undefined,
		].filter((fact) => fact !== undefined);
		const selection = workspace.selected
			? `選択中だったので、手で閉じたときと同じく次の行を選びました: ${next === undefined ? "なし" : `${next.scratch ? "Scratch" : next.name} (${next.id})`}。`
			: "";
		return {
			message: `${workspace.name} (${workspace.id}) を閉じました${facts.length === 0 ? "" : `: ${facts.join("、")}`}。${selection}`,
			data: {
				workspaceId: workspace.id,
				closed: true,
				worktree: closed.worktree,
				stoppedAgents: agents,
				busyTerminalProcesses: closed.busyTerminalProcesses,
				discarded: closed.discarded,
				wasSelected: workspace.selected,
				selected: workspace.selected && next !== undefined ? next.id : null,
			},
		};
	}

	private async openWorkspace(
		path: string,
		typed: string | undefined,
		worktree: string | undefined,
		worktreeName: string | undefined,
		caller: TellCaller | undefined,
	): Promise<TellAnswer> {
		// The orchestrator's side names every folder it makes: nothing is
		// derived from the branch (docs/orchestrator.md, "Managed agents").
		const missing: string[] = [];
		if (
			worktree !== undefined &&
			worktreeName === undefined &&
			this.callerIsOrchestratorSide()
		)
			missing.push(
				`リーダーの側からは --worktree-name <folder> を付けてください: クローンの隣に作る worktree のフォルダ名で、あなたが決めます (DevHub は ${worktree} から決めません)`,
			);
		worktreeNameProblems(worktreeName, missing);
		refuseMissing(missing);
		// An open Workspace's id is that Workspace's folder on its own machine
		// — an SSH Workspace's on its host, where its worktree's git runs —
		// never a folder of that name where `devhub` was typed. Anything else
		// is a path on the machine the asking `devhub` runs on.
		const named =
			typed === undefined
				? undefined
				: this.ports.workspaces().find((each) => each.id === typed);
		const root = named?.root ?? path;
		const machine = named?.machine ?? caller?.machine ?? "local";
		const id = await this.ports.openWorkspace(
			root,
			machine,
			worktree,
			this.callerIsOrchestratorSide() ? "orchestrator" : "person",
			worktreeName,
		);
		const workspace = this.ports.workspaces().find((each) => each.id === id);
		return {
			message: `ワークスペース ${id} を ${workspace?.root ?? root} で開きました。`,
			data: { workspaceId: id, root: workspace?.root ?? root },
		};
	}

	// --- agents -----------------------------------------------------------

	private async requestCount(agent: TellAgent): Promise<number | undefined> {
		if (agent.presentation !== "gui") return undefined;
		try {
			return (await this.ports.conversation(agent.id))?.requests().length;
		} catch {
			return undefined;
		}
	}

	private async listAgents(
		workspace: string | undefined,
		meta: readonly { readonly key: string; readonly value: string }[] = [],
	): Promise<TellAnswer> {
		const workspaces =
			workspace === undefined
				? this.ports.workspaces()
				: [this.workspace(workspace)];
		const rows = await Promise.all(
			workspaces.flatMap((each) =>
				each.agents
					.filter((agent) =>
						meta.every((pair) => agent.meta[pair.key] === pair.value),
					)
					.map(async (agent) => {
						const state = await this.statusOf(agent, each);
						return {
							...agent,
							workspace: each.scratch ? "Scratch" : each.name,
							requests: state.requests?.open.length,
							state,
						};
					}),
			),
		);
		const now = this.clock.now();
		const lines = rows.map(({ state, ...row }) =>
			[
				row.id,
				row.name,
				`${row.kind}/${row.presentation}`,
				state.statusSince === null
					? row.status
					: `${row.status} for ${span(now - Date.parse(state.statusSince))}`,
				row.unread === undefined ? undefined : "unread",
				row.requests ? `${String(row.requests)} request(s)` : undefined,
				state.unread?.entries
					? `${String(state.unread.entries)} new`
					: undefined,
				state.context?.percent === null || state.context === null
					? undefined
					: `ctx ${String(state.context.percent)}%`,
				state.failure === null ? undefined : "failed",
				`in ${row.workspace}`,
				row.model === undefined ? undefined : `model ${row.model}`,
				row.managed ? "managed" : undefined,
				metaWords(row.meta),
				row.activity === undefined ? undefined : `— ${row.activity}`,
			]
				.filter((part) => part !== undefined)
				.join("  "),
		);
		return {
			message:
				lines.length > 0
					? lines.join("\n")
					: meta.length > 0
						? `${meta.map((pair) => `${pair.key}=${pair.value}`).join(" ")} を持つエージェントはいません。`
						: "動いているエージェントはありません。",
			data: { agents: rows },
		};
	}

	// --- profiles and Issue actions --------------------------------------

	/**
	 * The agent picker's profiles, in its order, with the mode each starts in
	 * unless told otherwise and whether its program is there to start —
	 * asked on the machine of the workspace the caller is in.
	 */
	private async listProfiles(): Promise<TellAnswer> {
		const profiles = this.ports.profiles();
		const where =
			this.caller?.paneless === true ? undefined : this.caller?.workspaceId;
		const rows = await Promise.all(
			profiles.map(async (profile) => {
				const problem = await this.ports
					.profileProblem(profile.id, where)
					.catch((error: unknown) =>
						error instanceof Error ? error.message : String(error),
					);
				return {
					...profile,
					available: problem === undefined,
					unavailable: problem ?? null,
				};
			}),
		);
		const now = this.clock.now();
		const listed = rows.map((row) => {
			const problem = memberProfileProblem(row, now);
			return { ...row, member: problem === undefined ? null : problem.words };
		});
		return {
			message:
				listed.length === 0
					? "エージェントのプロファイルは設定されていません。"
					: listed.map((row) => profileRowText(row, now)).join("\n"),
			data: { profiles: listed },
		};
	}

	/** Assign Issue's actions: what `--action` takes, and what each says. */
	private listIssueActions(): TellAnswer {
		const rows = this.ports.issueActions().map((action) => ({
			...action,
			summary: promptSummary(action.template),
		}));
		return {
			message: [
				...rows.map((row) => `${row.id}  ${row.label}  — ${row.summary}`),
				`${NO_ACTION}  (エージェントを始めて何も伝えない)`,
			].join("\n"),
			data: { actions: rows, none: NO_ACTION },
		};
	}

	// --- rename and metadata ---------------------------------------------

	private async rename(
		name: string,
		to: string | undefined,
	): Promise<TellAnswer> {
		const agent = this.agent(name);
		if (to === undefined) await this.ports.resetAgentName(agent.id);
		else await this.ports.renameAgent(agent.id, to);
		const now = this.ports
			.workspaces()
			.flatMap((workspace) => workspace.agents)
			.find((one) => one.id === agent.id);
		return {
			message:
				to === undefined
					? `${agent.id} の名前を ${now?.name ?? "DevHub の表示名"} に戻しました。`
					: `${agent.id} の名前を ${to} にしました。`,
			data: { agentId: agent.id, name: now?.name ?? to ?? null },
		};
	}

	private async meta(
		command: Extract<TellCommand, { verb: "agent-meta" }>,
	): Promise<TellAnswer> {
		if (command.op === "set") checkLinkMeta(command.key, command.value);
		const agent = this.agent(command.agent);
		if (command.op !== "list" && command.key !== undefined)
			await this.ports.setAgentMeta(
				agent.id,
				command.key,
				command.op === "set" ? command.value : undefined,
			);
		const meta =
			this.ports
				.workspaces()
				.flatMap((workspace) => workspace.agents)
				.find((one) => one.id === agent.id)?.meta ?? {};
		const entries = Object.entries(meta);
		return {
			message:
				entries.length === 0
					? `${agent.name} にはメタデータがありません。`
					: entries.map(([key, value]) => `${key}=${value}`).join("\n"),
			data: { agentId: agent.id, meta },
		};
	}

	/** `agent manage`. Never the orchestrator itself. */
	private async manage(name: string): Promise<TellAnswer> {
		const agent = this.agent(name);
		if (agent.id === this.ports.orchestrator.board().orchestratorAgentId)
			throw new Error(
				"リーダーは自分の管理下には入りません (ほかを管理する側です)。",
			);
		if (!turnReadable(agent))
			throw new Error(
				`${terminalRefusal(`agent manage ${agent.name} はできません`)}何も変えていません。`,
			);
		await this.ports.manageAgent(agent.id);
		return {
			message: `${agent.name} (${agent.id}) を Orchestrator の管理下に置きました。`,
			data: { agentId: agent.id, managed: true },
		};
	}

	/** A `--model` the profile cannot take, as a line in `missing` (`agentModel.ts`). */
	private modelFits(
		profile: TellProfile | undefined,
		model: string | undefined,
		missing: string[],
	): void {
		if (model === undefined || profile === undefined) return;
		const problem = modelKindProblem(profile.kind, profile.id);
		if (problem !== undefined) missing.push(problem);
	}

	/**
	 * `--managed|--unmanaged`, which must be given; else a line in `missing`.
	 * A terminal (a profile with no GUI: `custom`) is never managed nor bound
	 * to a task (`turnReadable`).
	 */
	private requiredManaged(
		managed: boolean | undefined,
		profile: TellProfile | undefined,
		task: number | undefined,
		missing: string[],
		/** `issue assign`: its own refusal names the Issue's task. */
		issueTask = false,
	): void {
		const terminal = profile?.presentation === "tui";
		if (terminal && (managed === true || task !== undefined))
			missing.push(
				terminalRefusal(
					`${profile.id} は GUI のない ${profile.kind} のプロファイルでターミナルで動くので、${managed === true ? "--managed" : "--task"} とは使えません`,
				),
			);
		if (managed === undefined)
			missing.push(
				"--managed か --unmanaged を付けてください: --managed は Orchestrator の管理下に置き (不変条件で見張り、状態を報告します)、--unmanaged はマスターのものとして残します",
			);
		else if (managed === false && this.callerIsOrchestratorSide())
			missing.push(UNMANAGED_IS_THE_PERSONS);
		// A managed agent works on a task, named: never the caller's own
		// filled in (the CLI is strict).
		else if (managed && task === undefined && !terminal && !issueTask)
			missing.push(
				"--managed には --task <t> を付けてください: 管理下のエージェントはタスクの作業をします (メンバーの下請けなら --task <そのタスク>、新しい作業なら先に task new)",
			);
	}

	/**
	 * Add to `missing` the refusal of a start on an item an agent is on
	 * already (`startRefusal`). Part of every start's validation, so it runs
	 * before the start is held for a slot and again when a held one is carried
	 * out.
	 */
	private refuseSecondAgent(
		links: readonly (string | undefined)[],
		missing: string[],
	): void {
		const agents = this.ports
			.workspaces()
			.flatMap((workspace) => workspace.agents);
		for (const link of links) {
			const item = link === undefined ? undefined : parseGitHubItemUrl(link);
			const refusal =
				item === undefined ? undefined : startRefusal(agents, item);
			if (refusal !== undefined && !missing.includes(refusal))
				missing.push(refusal);
		}
	}

	/** Every `--meta` pair onto a new agent, in order. */
	/**
	 * The main leader's id, when the caller is a leader (the main leader or a
	 * fork): the parent DevHub records on every agent a leader starts or
	 * resumes (`tag`), so `agent list --meta parent=<id>` finds them all and
	 * no leader types it (statiolake/project-items#339). A fact DevHub
	 * holds, not an argument filled in.
	 */
	private leaderParent(): string | undefined {
		if (!this.callerIsOrchestrator() && !this.callerIsFork()) return undefined;
		return this.ports.orchestrator.board().orchestratorAgentId;
	}

	/**
	 * A leader's `--meta parent=`, whatever its id: refused, saying DevHub
	 * records it. Not even the main leader's own id is taken: an argument
	 * that is not needed is not accepted (statiolake/project-items#339).
	 */
	private parentProblem(
		meta: readonly { readonly key: string; readonly value: string }[] = [],
		missing: string[],
	): void {
		const parent = this.leaderParent();
		if (parent === undefined) return;
		const given = meta.find((pair) => pair.key === "parent");
		if (given === undefined) return;
		missing.push(
			`--meta parent=${given.value} は要りません: リーダーの側から始めたエージェントには、DevHub がメインリーダーの id (${parent}) を parent として自分で付けます。--meta parent= を外してやり直してください (ほかの --meta はそのままでかまいません)`,
		);
	}

	private async tag(
		agentId: string,
		meta: readonly { readonly key: string; readonly value: string }[] = [],
	): Promise<void> {
		for (const pair of meta)
			await this.ports.setAgentMeta(agentId, pair.key, pair.value);
		const parent = this.leaderParent();
		if (parent !== undefined)
			await this.ports.setAgentMeta(agentId, "parent", parent);
		// Who started it, for the board and the log (`contextWords`).
		const at = this.#context;
		if (at !== undefined)
			await this.ports.setAgentMeta(
				agentId,
				STARTED_BY_KEY,
				`${this.caller?.agentId ?? "?"} ${contextWords(at.context, at)}`,
			);
	}

	/** Carrying out a start `run_background` accepted: it is not accepted again. */
	#background = false;
	/** What the start settled when it was typed (`StartCommand.prepared`). */
	#prepared: Readonly<Record<string, unknown>> | undefined;

	/**
	 * A start `run_background` accepted, carried out now its limit allows:
	 * the same command, with the caller it was asked by.
	 */
	runStart(start: StartCommand): Promise<TellAnswer> {
		this.#background = true;
		this.#prepared = start.prepared;
		return this.run(
			start.command as unknown as TellCommand,
			start.caller as TellCaller | undefined,
		);
	}

	/**
	 * Run a start of an agent for `task` (none: one whose task is found once
	 * the agent is there) inside `OrchestratorService.beginStart`: the agent
	 * it makes is never read untasked before the start binds it.
	 */
	private async starting<T>(
		task: TaskWire | undefined,
		start: (context: SessionContext | undefined) => Promise<T>,
	): Promise<T> {
		const end = this.ports.orchestrator.beginStart?.(task?.id);
		try {
			// What its session is for, said by the start that makes it: the
			// one fact its launch reads (`DEVHUB_CONTEXT`), whatever else is
			// starting at the same time.
			return await start(
				task === undefined
					? undefined
					: memberContext({ id: task.id, issue: taskIssue(task) }),
			);
		} finally {
			end?.();
		}
	}

	/**
	 * Whether a start of `task` goes through `run_background` rather than
	 * running here: an open task's, from anyone but a start being carried
	 * out already. Every such start goes the same way, slots free or not.
	 */
	private background(task: TaskWire | undefined): boolean {
		return (
			task !== undefined &&
			!this.#background &&
			task.state !== "done" &&
			this.ports.orchestrator.runBackground !== undefined
		);
	}

	/**
	 * The start, handed to `run_background`: accepted at once, carried out
	 * whole when its limit allows (`runStart`). The reply is the same
	 * whether a slot was free or not: nothing outside observes the limiter.
	 */
	private accepted(
		task: TaskWire,
		command: Extract<
			TellCommand,
			{ verb: "agent-new" | "issue-assign" | "agent-resume" }
		>,
		prepared?: Readonly<Record<string, unknown>>,
	): TellAnswer {
		this.ports.orchestrator.runBackground!(task.id, {
			verb: command.verb,
			command: { ...command } as Record<string, unknown>,
			...(prepared === undefined ? {} : { prepared }),
			...(this.caller === undefined
				? {}
				: { caller: { ...this.caller } as Record<string, unknown> }),
		});
		const id = String(task.id);
		return {
			message: `開始しました: DevHub が %${id} の ${command.verb.replace("-", " ")} を実行し、エージェントは起動しだい %${id} に付きます。%${id} は処理中です (エージェントは task show ${id} で分かります)。`,
			data: { started: true, task: task.id },
		};
	}

	/**
	 * The Workspace a new agent starts in: the one named, or, in a clone's
	 * main checkout, the worktree of `--branch` in the folder
	 * `--worktree-name` (required there from the orchestrator's side:
	 * `agentNaming`). A start that was held settled it when it was typed; it is
	 * read back, and one that closed since is a failure of the launch.
	 */
	private async agentWorkspace(
		command: Extract<TellCommand, { verb: "agent-new" }>,
		/** `agentNaming`'s answer: the named Workspace is a clone's main checkout. */
		mainCheckout: boolean,
	): Promise<TellWorkspace> {
		const prepared = this.#prepared?.["workspaceId"];
		if (typeof prepared === "string") {
			const found = this.ports.workspaces().find((one) => one.id === prepared);
			if (found === undefined)
				throw new Error(
					`この開始を準備したワークスペース (${prepared}) は、待ちに入ったあとで閉じられました。`,
				);
			return found;
		}
		const place = await this.place(command.workspace!);
		const branch = mainCheckout ? command.branch : undefined;
		if (place.kind === "workspace" && branch === undefined)
			return place.workspace;
		// A clone's main checkout with `--branch`: the worktree is made from
		// the clone's folder, which need not be open as a Workspace itself.
		// A folder nobody has open, otherwise: opened as `workspace open`
		// opens one (unfocused, nothing run in it), and the agent starts
		// there. The start then asks the person's trust as any start does.
		const { root, machine } =
			place.kind === "workspace" ? place.workspace : place;
		const id = await this.ports.openWorkspace(
			root,
			machine,
			branch,
			this.startsFromOrchestratorSide() ? "orchestrator" : "person",
			branch === undefined ? undefined : command.worktreeName,
		);
		const opened = this.ports.workspaces().find((each) => each.id === id);
		if (opened === undefined)
			throw new Error(
				branch === undefined
					? `${root} をワークスペースとして開けませんでした。`
					: `${root} の ${branch} の worktree を開けませんでした。`,
			);
		return opened;
	}

	/**
	 * `agent new`'s names, which the orchestrator's side gives every one of
	 * (docs/orchestrator.md, "Managed agents"): `--name`, and in a clone's
	 * main checkout the worktree's `--branch` and `--worktree-name` (DevHub
	 * makes up neither). Anywhere else the two are refused: the Workspace is
	 * the worktree already. Answers whether the named Workspace is a clone's
	 * main checkout (`mainCheckout`), asked of git only when a flag or the
	 * orchestrator's side depends on it; a start prepared when it was typed
	 * is not asked again.
	 */
	private async agentNaming(
		command: Extract<TellCommand, { verb: "agent-new" }>,
		missing: string[],
	): Promise<boolean> {
		const orchestratorSide = this.startsFromOrchestratorSide();
		if (orchestratorSide && command.name === undefined)
			missing.push(
				"リーダーの側からは --name <name> を付けてください: エージェントの名前で、あなたが決めます (DevHub は決めません)",
			);
		worktreeNameProblems(command.worktreeName, missing);
		if (command.workspace === undefined) return false;
		if (typeof this.#prepared?.["workspaceId"] === "string") return false;
		let place: WorkspacePlace;
		try {
			place = await this.place(command.workspace);
		} catch {
			// What names nothing is refused where the start's place is settled
			// (`agentWorkspace`), after what is missing has been said.
			return false;
		}
		const workspace = place.kind === "workspace" ? place.workspace : place;
		const given = [
			command.branch === undefined ? undefined : "--branch",
			command.worktreeName === undefined ? undefined : "--worktree-name",
		].filter((one) => one !== undefined);
		if (given.length === 0 && !orchestratorSide) return false;
		const checkout = await this.mainCheckout(place);
		if (checkout.kind !== "main") {
			if (given.length > 0)
				missing.push(
					`${given.join(" と ")} はクローンのメインのチェックアウトの worktree を指しますが、${workspace.root} はそうではありません (${NOT_MAIN_CHECKOUT[checkout.why]})。外してください`,
				);
			return false;
		}
		if (orchestratorSide) {
			if (command.branch === undefined)
				missing.push(
					`クローンのメインのチェックアウト ${workspace.root} では、リーダーの側からは --branch <branch> を付けてください: エージェントはチェックアウトそのものではなく、そのブランチの worktree (まだなければ origin の既定から作ります) で作業します`,
				);
			if (command.worktreeName === undefined)
				missing.push(
					`${workspace.root} では、リーダーの側からは --worktree-name <folder> を付けてください: クローンの隣に作る worktree のフォルダ名で、あなたが決めます`,
				);
		} else if (given.length === 1)
			missing.push(
				"--branch と --worktree-name は一緒に付けてください (worktree のブランチとフォルダです)",
			);
		return true;
	}

	/**
	 * Is `workspace` a clone's main checkout? The one decision `agent new`'s
	 * `--branch` and `--worktree-name` rest on, asked of git on the
	 * Workspace's machine (`TellPorts.checkoutOf`, `readCheckout`). The
	 * Scratch and the orchestrator's Workspace never are. git that did not
	 * answer is thrown with its reason, never read as "no repository".
	 */
	private async mainCheckout(
		place: WorkspacePlace,
	): Promise<
		{ readonly kind: "main" } | { readonly kind: "not"; readonly why: NotMain }
	> {
		const workspace = place.kind === "workspace" ? place.workspace : place;
		if (place.kind === "workspace") {
			if (place.workspace.scratch) return { kind: "not", why: "scratch" };
			if (place.workspace.orchestrator === true)
				return { kind: "not", why: "orchestrator" };
		}
		const answer =
			place.kind === "workspace"
				? await this.ports.checkoutOf(place.workspace.id)
				: await this.ports.checkoutAt(place.root, place.machine);
		if (answer.kind === "unknown")
			throw new Error(
				`${workspace.root} (${workspace.machine}) がクローンのメインのチェックアウトか分からなかったので、何も始めていません: ${answer.reason}`,
			);
		return answer;
	}

	/**
	 * Refuse a start that is the same as one waiting on the person's trust
	 * answer — the same name, or with none the same profile, in the same
	 * Workspace: a retry of a start whose caller gave up waiting, which
	 * would be a second Agent once the person answers. Said with the id the
	 * first one will have, so the caller can wait for it instead.
	 */
	private refuseAwaitingTrust(
		workspace: TellWorkspace,
		profileId: string,
		name: string | undefined,
	): void {
		const waiting = this.ports
			.startsAwaitingTrust()
			.find(
				(start) =>
					start.workspaceId === workspace.id &&
					(name === undefined
						? start.name === undefined && start.profileId === profileId
						: start.name === name),
			);
		if (waiting === undefined) return;
		throw new Error(
			`${workspace.root} での ${name === undefined ? `${profileId} エージェント` : `“${name}”`}の開始が、DevHub でマスターの信頼の答えを待っています (エージェント ${waiting.agentId})。答えがあればそれが始まるので、これは始めていません。始まるのを待ってください (動き出せば devhub --tell agent list に出ます)。`,
		);
	}

	private async newAgent(
		command: Extract<TellCommand, { verb: "agent-new" }>,
	): Promise<TellAnswer> {
		// Every choice named: nothing here falls back on a setting or on the
		// first of a list, because an agent calling this must get the same
		// thing whatever the person's settings say. Checked before anything is
		// done, so a refusal changes nothing.
		for (const pair of command.meta ?? []) checkLinkMeta(pair.key, pair.value);
		const missing: string[] = [];
		this.parentProblem(command.meta, missing);
		if (command.workspace === undefined)
			missing.push(
				`--workspace を付けてください: ${this.workspaceChoices()} (devhub --tell workspace list で確かめられます)`,
			);
		const profile = this.requiredProfile(command.profile, missing);
		this.requiredGui(profile, missing);
		this.memberRefused(profile, command.task, missing);
		this.requiredManaged(command.managed, profile, command.task, missing);
		this.modelFits(profile, command.model, missing);
		const task =
			command.task === undefined ? undefined : this.task(command.task);
		if (task?.state === "done")
			missing.push(
				`%${String(task.id)} は完了しています。新しい作業は開いているタスクに付けてください (task new)`,
			);
		// A task waiting in the plan is started on all the same: its wait is
		// said with the answer, never a refusal (statiolake/project-items#336,
		// as `agent resume`). Said when typed, once: one given past the slots
		// and carried out now is not said again.
		const waits =
			task === undefined || this.#background ? "" : waitingWords(task);
		// Read again when a held start is carried out: the task's agents now.
		if (task !== undefined) sameMemberProblem(task, command.name, missing);
		// From the orchestrator's side a task's Issue is started the one way
		// that links it and makes its worktree: `issue assign`. Not a start
		// whose Workspace was settled before (`prepared`): one typed so was
		// refused here when typed, so the only one is DevHub's own
		// 「閉じて開き直す」, in the Workspace its stopped member ran in — the
		// Issue's worktree, made already.
		const issue =
			task === undefined ||
			!this.startsFromOrchestratorSide() ||
			typeof this.#prepared?.["workspaceId"] === "string"
				? undefined
				: taskIssue(task);
		if (issue !== undefined)
			missing.push(this.useIssueAssign(task!, issue, command));
		const mainCheckout = await this.agentNaming(command, missing);
		this.refuseSecondAgent(
			(command.meta ?? [])
				.filter((pair) => pair.key === ISSUE_LINK_KEY)
				.map((pair) => pair.value),
			missing,
		);
		refuseMissing(missing);
		// Everything that can be settled before the agent exists is settled
		// now, held or not (the worktree and its branch, from the
		// orchestrator's side): only the agent's start waits for a slot.
		// From the orchestrator's side an agent never works in a clone's main
		// checkout: a repository workspace is replaced by a worktree of its own
		// (made, or the one there already), of the --branch in the folder
		// --worktree-name the caller gave.
		const openBefore = new Set(this.ports.workspaces().map((one) => one.id));
		const workspace = await this.agentWorkspace(command, mainCheckout);
		// Opened for this start (a folder given by its path, or a worktree
		// made): said in the answer, never done silently.
		const opened = openBefore.has(workspace.id)
			? ""
			: ` (このためにワークスペース ${workspace.id} として開きました。表示もフォーカスもしていません)`;
		this.refuseAwaitingTrust(workspace, profile!.id, command.name);
		if (this.background(task)) {
			const accepted = this.accepted(task!, command, {
				workspaceId: workspace.id,
			});
			return { ...accepted, message: `${accepted.message}${waits}` };
		}
		// Bound as part of its start: from its creation to its bind it is the
		// task's (`beginStart`), and it is bound before anything else is done
		// to it — never a managed agent with no task, not for one reading.
		const { agentId, bound } = await this.starting(task, async (context) => {
			const agentId = await this.ports.createAgent(
				workspace.id,
				profile!.id,
				command.model,
				command.name,
				context,
			);
			const bound =
				task === undefined
					? undefined
					: this.ports.orchestrator.bindTask(
							task.id,
							[agentId],
							roleOf(command.role),
						);
			// Started from the orchestrator's side, it is the orchestrator's,
			// whatever it was asked (a held start carried out by DevHub
			// included).
			if (command.managed === true || this.callerIsOrchestratorSide())
				await this.ports.manageAgent(agentId);
			await this.tag(agentId, command.meta);
			return { agentId, bound };
		});
		if (command.prompt !== undefined)
			this.ports.queueText(agentId, this.bySpeaker(command.prompt));
		return {
			message: `エージェント ${agentId} (${profile!.id}、${profile!.presentation.toUpperCase()}${command.model === undefined ? "" : `、モデル ${command.model}`}) を ${workspace.root} で起動しています${opened}${bound === undefined ? "" : `。%${String(bound.id)} に付けました`}${command.prompt === undefined ? "" : "。準備ができたらプロンプトを伝えます"}。${waits}`,
			data: {
				agentId,
				workspaceId: workspace.id,
				profile: profile!.id,
				model: command.model ?? profile!.model ?? null,
				managed: command.managed === true,
				task: bound?.id ?? null,
			},
		};
	}

	private async assignIssue(
		command: Extract<TellCommand, { verb: "issue-assign" }>,
	): Promise<TellAnswer> {
		// As `agent new`: every choice the window would make from settings or
		// from the first row is an argument, all checked before anything runs.
		for (const pair of command.meta ?? []) checkLinkMeta(pair.key, pair.value);
		const missing: string[] = [];
		this.parentProblem(command.meta, missing);
		const managed =
			!command.editorOnly &&
			(command.managed === true || this.callerIsOrchestratorSide());
		// The code repository: `--repo`, else the one of the task's Workspace
		// (`--task`, never the caller's own filled in), else the Issue's own.
		const item = parseGitHubItemUrl(command.url);
		if (item === undefined)
			missing.push(
				`${command.url} は GitHub の Issue や pull request の URL ではありません`,
			);
		const repoTask = command.task;
		const repoUrl =
			command.repo ??
			(repoTask === undefined ? undefined : this.taskRepository(repoTask)) ??
			(item === undefined
				? undefined
				: `https://github.com/${item.owner}/${item.repository}`);
		const repository =
			repoUrl === undefined ? undefined : parseGitHubRepositoryUrl(repoUrl);
		if (repoUrl !== undefined && repository === undefined)
			missing.push(
				`--repo には GitHub リポジトリの URL (https://github.com/OWNER/NAME) を渡してください (${JSON.stringify(repoUrl)} ではなく)`,
			);
		// `--workspace`: the person names the clone; it must be one of the
		// code repository, or it is the wrong place, said so.
		const named =
			command.workspace === undefined
				? undefined
				: this.workspace(command.workspace);
		if (named !== undefined && repository !== undefined) {
			const its = parseGitHubRepositoryUrl(named.repositoryUrl ?? "");
			if (its === undefined || !sameRepository(its, repository))
				missing.push(
					`--workspace ${command.workspace!} は ${named.repositoryUrl ?? "GitHub リポジトリなし"} の ${named.root} で、https://github.com/${repository.owner}/${repository.repository} のものではありません`,
				);
		}
		if (
			command.branch !== undefined &&
			item !== undefined &&
			repository !== undefined
		)
			trackerBranchProblem(command.branch, item, repository, missing);
		if (command.branch === undefined && command.place !== "root")
			missing.push(
				"--branch <name> か --root を付けてください: --branch NAME は NAME の worktree (なければ作る) で、--root はクローンそのもので作業します (--branch があれば NAME に切り替え、なければそのまま)",
			);
		let profile: TellProfile | undefined;
		let action: string | undefined;
		if (command.editorOnly) {
			const extra = [
				command.profile === undefined ? undefined : "--profile",
				command.action === undefined ? undefined : "--action",
				command.meta === undefined ? undefined : "--meta",
				command.prompt === undefined ? undefined : "--prompt",
				command.name === undefined ? undefined : "--name",
				command.managed === undefined ? undefined : "--managed/--unmanaged",
				command.model === undefined ? undefined : "--model",
			].filter((flag) => flag !== undefined);
			if (extra.length > 0)
				missing.push(
					`${extra.join(", ")} はエージェントについてのもので、--editor-only はエージェントを始めません。外してください`,
				);
		} else {
			profile = this.requiredProfile(command.profile, missing);
			this.requiredGui(profile, missing);
			this.memberRefused(profile, command.task, missing);
			this.requiredManaged(
				command.managed,
				profile,
				command.task,
				missing,
				true,
			);
			this.modelFits(profile, command.model, missing);
			const actions = this.ports.issueActions();
			const choices = issueActionChoices(actions);
			if (command.action === undefined)
				missing.push(
					`--action <id> を付けてください: 新しいエージェントに最初に伝えることです。次から選んでください: ${choices}`,
				);
			else if (
				command.action !== NO_ACTION &&
				!actions.some((one) => one.id === command.action)
			)
				missing.push(
					`'${command.action}' という Issue のアクションはありません。--action は次から選んでください: ${choices}`,
				);
			else if (command.action !== NO_ACTION) action = command.action;
		}
		if (command.name !== undefined && command.name.trim().length === 0)
			missing.push("--name に名前を渡してください");
		// A managed Issue start names the branch, the
		// worktree's folder and the agent (docs/orchestrator.md, "Managed
		// agents"). Nothing is derived from the Issue or the branch.
		worktreeNameProblems(command.worktreeName, missing);
		if (command.place === "root" && command.worktreeName !== undefined)
			missing.push(
				"--worktree-name は worktree の名前で、--root はクローンそのもので作業します。--worktree-name を外してください",
			);
		if (managed || (command.editorOnly && this.startsFromOrchestratorSide())) {
			if (command.branch === undefined && command.place === "root")
				missing.push(
					"リーダーの側からは --root でも --branch <branch> を付けてください: クローンを切り替えるブランチで、あなたが決めます",
				);
			if (command.place !== "root" && command.worktreeName === undefined)
				missing.push(
					"リーダーの側からは --worktree-name <folder> を付けてください: クローンの隣に作る worktree のフォルダ名で、あなたが決めます (DevHub は Issue やブランチから決めません)",
				);
			if (!command.editorOnly && command.name === undefined)
				missing.push(
					"リーダーの側からは --name <name> を付けてください: エージェントの名前で、あなたが決めます (DevHub は決めません)",
				);
		}
		if (managed && command.task === undefined)
			missing.push(
				"管理下で Issue を始めるには --task <id> を付けてください: この Issue のために作ったタスクです (task new --issue)",
			);
		if (command.editorOnly && command.task !== undefined)
			missing.push(
				"--task はエージェントを付けるもので、--editor-only はエージェントを始めません。どちらかを外してください",
			);
		const given =
			command.task === undefined ? undefined : this.task(command.task);
		if (given?.state === "done")
			missing.push(
				`%${String(given.id)} は完了しています。新しい作業は開いているタスクに付けてください`,
			);
		// A task waiting in the plan is assigned all the same: its wait is said
		// with the answer, never a refusal (statiolake/project-items#336, as
		// `agent resume`). Said when typed, once.
		const waits =
			given === undefined || this.#background ? "" : waitingWords(given);
		if (given !== undefined) {
			sameMemberProblem(given, command.name, missing);
			// A task's Issue is set when it is made: assign only what it is
			// for — its Issue, or one of that Issue's pull requests.
			const key = itemLinkKey(command.url);
			const own = [
				...(given.issue === undefined ? [] : [given.issue.url]),
				...(given.pulls ?? []).map((one) => one.url),
			];
			if (key !== undefined && !own.some((link) => itemLinkKey(link) === key))
				missing.push(
					given.issue === undefined
						? `%${String(given.id)} には Issue がありません。タスクの Issue は作るときにだけ決まります。${command.url} のタスクを作り (task new --title … --issue ${command.url})、そこで割り当ててください (作業は task bind で移せます)`
						: `%${String(given.id)} は ${given.issue.url} のタスクで、${command.url} はその Issue でもその pull request でもありません。タスクの Issue は変わりません。${command.url} の作業は別のタスクにしてください (task new --title … --issue <その Issue>)`,
				);
		}
		if (
			managed &&
			(command.meta ?? []).some(
				({ key, value }) =>
					key === ISSUE_LINK_KEY &&
					itemLinkKey(value) !== itemLinkKey(command.url),
			)
		)
			missing.push(
				"管理下の Issue の開始では、--meta issue で項目を変えられません。外してください",
			);

		if (!command.editorOnly)
			this.refuseSecondAgent(
				[
					command.url,
					...(command.meta ?? [])
						.filter((pair) => pair.key === ISSUE_LINK_KEY)
						.map((pair) => pair.value),
				],
				missing,
			);
		refuseMissing(missing);
		// The clone, the fetch and the branch's folder are settled now, held or
		// not (a wrong `--repo` or `--branch` is refused here, as it would be
		// with a free slot): only the agent's start waits for a slot.
		const request: IssueAssignRequest = {
			url: command.url,
			repository: repository!,
			workspace: named?.id,
			branch: command.branch,
			...(command.worktreeName === undefined
				? {}
				: { worktreeName: command.worktreeName }),
			place: command.place,
			profile: profile?.id,
			action,
			editorOnly: command.editorOnly,
			...(command.name === undefined ? {} : { name: command.name.trim() }),
			offline: command.offline === true,
			...(managed ? { managed: true as const } : {}),
			...(command.model === undefined ? {} : { model: command.model }),
		};
		const prepared =
			this.#prepared === undefined
				? await this.ports.prepareIssue(request)
				: (this.#prepared as unknown as PreparedIssue);
		const target = given;
		if (this.background(target)) {
			const accepted = this.accepted(
				target!,
				command,
				prepared as unknown as Record<string, unknown>,
			);
			return { ...accepted, message: `${accepted.message}${waits}` };
		}
		// Bound as part of its start (`starting`), before it is made managed
		// or tagged.
		const { assigned, task } = await this.starting(target, async (context) => {
			const assigned = await this.ports.assignIssue(request, prepared, context);
			const task =
				assigned.agentId === undefined || target === undefined
					? undefined
					: this.ports.orchestrator.bindTask(
							target.id,
							[assigned.agentId],
							roleOf(command.role),
						);
			if (assigned.agentId !== undefined && managed)
				await this.ports.manageAgent(assigned.agentId);
			if (assigned.agentId !== undefined)
				await this.tag(assigned.agentId, command.meta);
			return { assigned, task };
		});
		const workspace = this.ports
			.workspaces()
			.find((each) => each.id === assigned.workspaceId);
		// A tracker's Issue: the member is told where the code and the PR go.
		const tracker = crossRepository(command.url, workspace?.repositoryUrl)
			? trackerNote(command.url, workspace!.repositoryUrl!)
			: undefined;
		if (assigned.agentId !== undefined) {
			const leader =
				command.prompt !== undefined
					? this.bySpeaker(
							tracker === undefined
								? command.prompt
								: `${tracker}\n\n${command.prompt}`,
						)
					: tracker === undefined
						? undefined
						: this.bySpeaker(tracker);
			if (leader !== undefined) this.ports.queueText(assigned.agentId, leader);
		}
		// Said, because it is the one thing about the branch that may be old.
		const stale =
			command.offline === true && assigned.origin === "on-disk"
				? " origin は fetch していません。このマシンにあるブランチから始めました。"
				: "";
		return {
			message:
				(assigned.agentId === undefined
					? `${command.url} のために ${workspace?.root ?? "ワークスペース"} を開きました。`
					: `エージェント ${assigned.agentId}${command.name === undefined ? "" : ` (${command.name.trim()})`} が ${workspace?.root ?? "そのワークスペース"} で ${command.url} に取りかかります (${task === undefined ? "タスクなし" : taskLine(task)})。`) +
				stale +
				waits,
			data: { ...assigned, root: workspace?.root, task: task?.id ?? null },
		};
	}

	/**
	 * The refusal of `agent new` for a task with an Issue: the `issue assign`
	 * to run instead. Its `--repo` and `--workspace` are the code repository
	 * the task's work is in — the `--workspace` given and its repository,
	 * whatever repository the Issue is in (a tracker's Issue is worked on in
	 * a code repository).
	 */
	private useIssueAssign(
		task: TaskWire,
		issue: string,
		command: Extract<TellCommand, { verb: "agent-new" }>,
	): string {
		const space =
			command.workspace === undefined
				? undefined
				: this.ports
						.workspaces()
						.find(
							(one) =>
								one.id === command.workspace ||
								one.root === command.workspace ||
								one.name === command.workspace,
						);
		const code =
			space === undefined ||
			space.scratch ||
			space.orchestrator === true ||
			space.repositoryUrl === undefined
				? undefined
				: `${space.repositoryUrl} --workspace ${space.id}`;
		const profile =
			command.profile === undefined
				? " --profile <profile>"
				: ` --profile ${command.profile}`;
		const head = `%${String(task.id)} は Issue ${issue} をリンクしています。メンバーは issue assign で始めてください (メンバーを付け、コードのリポジトリに worktree を作ります)`;
		if (code === undefined)
			return `${head}。--workspace ${command.workspace ?? "-"} はそのクローンではないので、コードのリポジトリを指定してください — devhub --tell issue assign ${issue} --task ${String(task.id)} --repo <作業するコードのリポジトリの GitHub URL> --branch <branch> --worktree-name <folder> --name <name>${profile} --action <id|none> --managed`;
		return `${head} — devhub --tell issue assign ${issue} --task ${String(task.id)} --repo ${code} --branch <branch> --worktree-name <folder> --name <name>${profile} --action <id|none> --managed (リーダーの側からは、Issue のあるタスクを agent new で始めません)`;
	}

	/**
	 * The code repository a task's work is in: the GitHub URL of the
	 * repository Workspace its agents are in, when there is one.
	 */
	private taskRepository(id: number): string | undefined {
		const task = this.ports.orchestrator.tasks().find((one) => one.id === id);
		if (task === undefined) return undefined;
		const ids = new Set(task.agents.map((one) => one.agentId));
		const space = this.ports
			.workspaces()
			.find(
				(one) =>
					!one.scratch &&
					one.orchestrator !== true &&
					one.repositoryUrl !== undefined &&
					one.agents.some((agent) => ids.has(agent.id)),
			);
		return space?.repositoryUrl;
	}

	/** The workspaces a `--workspace` can name, for a refusal. */
	private workspaceChoices(): string {
		const all = this.ports.workspaces();
		return all.length === 0
			? "開いているものはありません (devhub --tell workspace open <path> で開けます)"
			: all
					.map((one) =>
						one.scratch ? `scratch (${one.id})` : `${one.name} (${one.id})`,
					)
					.join(", ");
	}

	/**
	 * `--profile`, which must be given and be one of `profile list`; else a
	 * line in `missing`. Nothing chooses it for anyone: from the
	 * orchestrator's side the leader chooses a member's profile at every
	 * start, so the refusal there lists the profiles a member may run on now
	 * with what each is good at and has left (`memberCandidates`).
	 */
	private requiredProfile(
		id: string | undefined,
		missing: string[],
	): TellProfile | undefined {
		const profiles = this.ports.profiles();
		const names = profiles.map((one) => one.id).join(", ") || "なし";
		if (id === undefined) {
			missing.push(
				this.startsFromOrchestratorSide()
					? `--profile を付けてください: それぞれの得手不得手とプランの残りを見て、メンバーのプロファイルを自分で選んでください。${this.memberCandidates()}`
					: `--profile を付けてください: ${names} (devhub --tell profile list で確かめられます)`,
			);
			return undefined;
		}
		const profile = profiles.find((one) => one.id === id);
		if (profile === undefined) missing.push(noProfile(id, profiles));
		return profile;
	}

	/**
	 * The orchestrator's side (the orchestrator, its leader turns, a managed
	 * agent) or DevHub carrying out a queued start: a start from there is
	 * GUI only (`requiredGui`).
	 */
	private startsFromOrchestratorSide(): boolean {
		return this.#background || this.callerIsOrchestratorSide();
	}

	/**
	 * From the orchestrator's side, a profile with a GUI: DevHub reads, waits
	 * on and forks GUI agents only, so a terminal one would be work nobody
	 * sees. Whether an agent is a GUI is its profile's kind's, never a flag
	 * (statiolake/project-items#337).
	 */
	private requiredGui(
		profile: TellProfile | undefined,
		missing: string[],
	): void {
		if (
			this.startsFromOrchestratorSide() &&
			profile !== undefined &&
			profile.presentation !== "gui"
		)
			missing.push(
				`リーダーの側から始めるのは GUI エージェントだけですが、${profile.id} は GUI のない ${profile.kind} のプロファイルです (ターミナルでしか動きません)。GUI のあるプロファイルを指定してください (devhub --tell profile list)`,
			);
	}

	/**
	 * A profile a member cannot run on now (`memberProfileProblem`),
	 * refused with why and the profiles it may run on. From the
	 * orchestrator's side every problem counts: bare, no GUI, at its limit
	 * now — the leader chose it and chooses again. A start for a task from
	 * the person's own terminal is refused only on a bare profile (it could
	 * never report); the person's own GUI Agent may start on one, and on a
	 * profile at its limit (theirs to judge).
	 */
	private memberRefused(
		profile: TellProfile | undefined,
		task: number | undefined,
		missing: string[],
	): void {
		if (profile === undefined) return;
		const orchestrator = this.startsFromOrchestratorSide();
		if (!orchestrator && (task === undefined || profile.bare !== true)) return;
		const problem = memberProfileProblem(profile, this.clock.now());
		// No GUI from the orchestrator's side is `requiredGui`'s to say.
		if (problem === undefined || problem.kind === "no_gui") return;
		missing.push(
			`${profile.id} ではいまメンバーを動かせません: ${problem.words}。得手不得手とプランの残りを見て、別のものを選んでください。${this.memberCandidates()}`,
		);
	}

	/**
	 * The profiles a member may run on now (`memberProfileProblem` finds
	 * nothing), each as `profile list` shows it — what its plan has left
	 * and its description — for a refusal that asks the leader to choose.
	 */
	private memberCandidates(): string {
		const now = this.clock.now();
		const rows = this.ports
			.profiles()
			.filter((one) => memberProfileProblem(one, now) === undefined);
		return rows.length === 0
			? "いまメンバーを動かせるプロファイルはありません (どれも bare か、GUI がないか、上限です。どれがいつまでかは devhub --tell profile list で分かります)。"
			: `いまメンバーを動かせるプロファイル:\n${rows.map((row) => profileRowText(row, now)).join("\n")}`;
	}

	// --- one agent ----------------------------------------------------------

	private async read(
		name: string,
		last: number | undefined,
		since: string | undefined,
		full = false,
	): Promise<TellAnswer> {
		const agent = this.agent(name);
		const conversation = await this.guiConversation(agent);
		const entries = conversation.entries();
		let from = Math.max(0, entries.length - (last ?? DEFAULT_READ_LAST));
		if (since !== undefined) {
			const at = entries.findIndex((entry) => entry.id === since);
			// A cursor that is gone (a rewind, a compaction) reads from the tail.
			if (at >= 0) from = at + 1;
			if (last !== undefined) from = Math.max(from, entries.length - last);
		}
		const shown = entries.slice(from);
		const cursor = entries.at(-1)?.id ?? since ?? "";
		const views = shown.map((entry) => ({
			entry,
			view: entryView(entry, full, agent.id),
		}));
		const lines = views
			.map(({ view }) => view?.text)
			.filter((line) => line !== undefined);
		const requests = conversation.requests().length;
		// Read to the end: what `wait --any` owes this caller is what came after.
		this.memory.mark(callerKey(this.caller), agent.id, {
			cursor: entries.at(-1)?.id ?? since,
			requests: new Set(conversation.requests().map((request) => request.id)),
			failure: failureKey(agent, conversation),
		});
		return {
			message: [
				...lines,
				`-- ${agent.name}: ${agent.status}, turn ${conversation.turn()}${requests > 0 ? `、開いている依頼 ${String(requests)} 件` : ""}; cursor ${cursor}`,
			].join("\n"),
			data: {
				agentId: agent.id,
				status: agent.status,
				turn: conversation.turn(),
				requests,
				cursor,
				entries: views.map(({ entry, view }) => ({
					id: entry.id,
					kind: entry.kind,
					text: view?.json,
					truncated: view?.truncated ?? false,
					length: view?.length ?? 0,
				})),
			},
		};
	}

	/**
	 * `agent read <a> --entry <id>`: one entry, in full. What the caller has
	 * read (`TellMemory`) is left as it was: this is a look back, and moves
	 * no cursor.
	 */
	private async readEntry(name: string, id: string): Promise<TellAnswer> {
		const agent = this.agent(name);
		const conversation = await this.guiConversation(agent);
		const entry = conversation.entries().find((one) => one.id === id);
		if (entry === undefined)
			throw new Error(
				`${agent.name} に項目 ${JSON.stringify(id)} はありません (巻き戻しか圧縮で消えたかもしれません)。devhub --tell agent read ${agent.id} で確かめてください。`,
			);
		const view = entryView(entry, true, agent.id);
		return {
			message: view?.text ?? `(項目 ${entry.id} に文はありません)`,
			data: {
				agentId: agent.id,
				entry: {
					id: entry.id,
					kind: entry.kind,
					text: view?.json,
					truncated: false,
					length: view?.length ?? 0,
				},
			},
		};
	}

	private async send(
		name: string,
		text: string,
		command?: Extract<TellCommand, { verb: "agent-send" }>,
	): Promise<TellAnswer> {
		const agent = this.agent(name);
		// Between two members of one group the floor goes by `group ask`.
		const grouped = this.ports.group.sendRefusal(
			this.caller?.paneless === true ? undefined : this.caller?.agentId,
			agent.id,
		);
		if (grouped !== undefined) throw new Error(grouped);
		// The leader's words to a task's member are the task's instruction
		// (`Task.instruction`): the loop sends them into its conversation,
		// even while it works — one way for every word to the member.
		// Only the member the task names (`%T`): words for another agent of
		// it (a reviewer, a second member) go to that agent directly.
		// A terminal a task holds takes nothing from the orchestrator's side:
		// the same door refuses it, saying why (`instructMember`). The
		// person's own `agent send` to it interrupts its turn and is typed at
		// once (the owner's decision: nobody edits at that prompt anyway;
		// `unreachableRefusal` says so).
		const held = this.ports.orchestrator.taskHeldBy(agent.id);
		const task =
			command === undefined || !this.callerIsOrchestratorSide()
				? undefined
				: held === undefined
					? undefined
					: { id: held.task };
		const instruct = this.ports.orchestrator.instructMember;
		// Words for a task's member go one way: never typed past the task
		// by a DevHub that cannot give them to it.
		if (task !== undefined && instruct === undefined)
			throw new Error(
				`%${String(task.id)} のメンバー ${agent.name} にはリーダーの言葉をタスクへの指示として渡しますが、この DevHub ではできません。何も送っていません。`,
			);
		if (task !== undefined && instruct !== undefined) {
			// Whether it goes now is the loop's to say (its reach of the
			// member): the wire shows no stop of an agent listed open.
			const reach = instruct.call(this.ports.orchestrator, task.id, text);
			const kept = `%${String(task.id)} への指示として取っておきました (まだ何も送っていません)。`;
			return {
				message:
					reach === "live"
						? `%${String(task.id)} のメンバー ${agent.name} に渡しました。DevHub が次の入力の区切りで (作業中でも) 会話に送ります。`
						: reach === "resumable"
							? `${kept}メンバーが開いていないので、DevHub がこの言葉でセッションを再開します。`
							: reach === "unfollowed"
								? `${kept}DevHub は ${agent.name} を追っていません (管理下でないか、追えない種類です)。追えるようになるまで言葉はタスクで待ちます。`
								: reach === "sessionsNotRead"
									? `${kept}DevHub は起動したばかりで、開いているエージェントのセッションをまだ読んでいません。読み終えるまで言葉はタスクで待ちます。`
									: `${kept}タスクには DevHub が届けられる動いているエージェントがいません。いるようになるまで言葉はタスクで待ちます。`,
				data: {
					agentId: agent.id,
					task: task.id,
					instruction: true,
					// The wire's word (`--json`), kept.
					reach: reach === "sessionsNotRead" ? "unread" : reach,
				},
			};
		}
		// The leader's instruction is nobody's to edit and does not wait behind
		// the turn it is about: it interrupts (project-items#58). So do the
		// person's words for a terminal a task holds (the owner's decision).
		const interrupts =
			this.callerIsFork() ||
			this.callerIsOrchestrator() ||
			held?.as === "terminal";
		if (agent.presentation === "gui") {
			const conversation = await this.guiConversation(agent);
			if (interrupts && conversation.turn() === "running")
				await conversation.interrupt();
			await conversation.submit(this.bySpeaker(text));
			return {
				message: `${agent.name} に送りました${conversation.turn() === "running" ? " (番が終わるまで保留)" : ""}。`,
				data: { agentId: agent.id, queued: conversation.turn() === "running" },
			};
		}
		this.ports.queueText(agent.id, this.bySpeaker(text), interrupts);
		return {
			message: interrupts
				? `${agent.name} に送り、そのために番を中断しました。`
				: `${agent.name} 宛てに並べました。エージェントが手すきになったら入力します。`,
			data: { agentId: agent.id, queued: true },
		};
	}

	private async interrupt(name: string): Promise<TellAnswer> {
		const agent = this.agent(name);
		const conversation = await this.guiConversation(agent);
		await conversation.interrupt();
		return {
			message: `${agent.name} を中断しました。`,
			data: { agentId: agent.id },
		};
	}

	/**
	 * Ask a GUI Agent's CLI about its goal, as the composer's `/goal` does:
	 * at once, whatever its turn is doing. Refused, with the reason, for a CLI
	 * with no goal or one that does not take what was asked.
	 */
	private async goal(
		command: Extract<TellCommand, { verb: "agent-goal" }>,
	): Promise<TellAnswer> {
		const agent = this.agent(command.agent);
		if (this.caller?.agentId !== undefined && this.caller.agentId === agent.id)
			throw new Error(
				"エージェントは自分の目標を変えられません。目標は人がコンポーザーの /goal で、またはリーダーが agent goal で決めます。変えてほしいなら、そう答えに書いて人に頼んでください。",
			);
		const objective = command.text?.trim() ?? "";
		if (command.action === "set" && objective === "")
			throw new Error("--text に目標を付けてください。");
		const request: GoalRequest =
			command.action === "set"
				? { action: "set", objective, tokenBudget: command.budget }
				: { action: command.action };
		const conversation = await this.guiConversation(agent);
		const controls = conversation.goals();
		if (controls === undefined)
			throw new Error(
				`${agent.name} の CLI には目標がありません (目標を持つのは Codex と、/goal を一覧に出す Claude Code の GUI エージェントです)。目標の代わりに agent send で頼んでください。`,
			);
		const refused = goalRefused(request, controls);
		if (refused !== undefined) throw new Error(refused);
		await conversation.goal(request);
		return {
			message:
				request.action === "set"
					? `${agent.name} に目標を伝えました。`
					: request.action === "clear"
						? `${agent.name} の目標を外すよう伝えました。`
						: `${agent.name} の目標を${request.action === "pause" ? "一時停止" : "再開"}するよう伝えました。`,
			data: { agentId: agent.id, goal: conversation.goalNow() ?? null },
		};
	}

	private async requests(name: string): Promise<TellAnswer> {
		const agent = this.agent(name);
		const conversation = await this.guiConversation(agent);
		const requests = conversation.requests().map(requestView);
		this.memory.mark(callerKey(this.caller), agent.id, {
			requests: new Set(requests.map((request) => request.id)),
		});
		return {
			message:
				requests.length === 0
					? `${agent.name} は何も待っていません。`
					: requests.map((request) => request.text).join("\n\n"),
			data: { agentId: agent.id, requests },
		};
	}

	private async answer(
		command: Extract<TellCommand, { verb: "agent-answer" }>,
		caller: TellCaller | undefined,
	): Promise<TellAnswer> {
		const agent = this.agent(command.agent);
		if (caller?.agentId !== undefined && caller.agentId === agent.id)
			throw new Error("エージェントは自分の問いに答えられません。");
		const conversation = await this.guiConversation(agent);
		const request = conversation
			.requests()
			.find((each) => each.id === command.request);
		if (!request)
			throw new Error(
				`${agent.name} に開いている依頼 ${command.request} はありません。devhub --tell agent requests ${agent.id} で確かめてください。`,
			);
		if (request.subject.kind !== "question")
			return this.answerPermission(command, agent, conversation, request);
		// The orchestrator is the person's stand-in (project-items#49): its
		// answer reads to the member as the person's own, with no "answered
		// via devhub CLI by …" to tell them apart.
		const note =
			this.callerIsOrchestrator() || this.callerIsFork()
				? undefined
				: answeredBy(caller, this.ports.workspaces());
		const answer =
			command.questions === undefined
				? questionAnswer(
						request.subject.questions,
						command.options,
						command.text,
						note,
					)
				: questionAnswerByPart(
						request.subject.questions,
						command.questions,
						note,
					);
		await conversation.answer(request.id, answer);
		return {
			message: `${agent.name} の質問に答えました。`,
			data: { agentId: agent.id, request: request.id, answer },
		};
	}

	/**
	 * `agent answer` to a CLI's permission prompt: the leader (the router or
	 * a fork) passes on the person's answer, never its own — refused unless
	 * the person answered the escalation DevHub raised on this very prompt
	 * (its own condition; the latest such answer). A button the person
	 * pressed that is one of the CLI's choices is the only choice passed;
	 * words are the leader's to read. The choice by its number (`agent
	 * requests`), `--text` the reason a choice that takes one carries.
	 */
	private async answerPermission(
		command: Extract<TellCommand, { verb: "agent-answer" }>,
		agent: TellAgent,
		conversation: TellConversation,
		request: PendingRequest,
	): Promise<TellAnswer> {
		if (request.subject.kind === "elicitation")
			throw new Error(
				`依頼 ${command.request} は ${requestKind(request)} で、マスターが DevHub で答えます。`,
			);
		if (!(this.callerIsOrchestrator() || this.callerIsFork()))
			throw new Error(
				`依頼 ${command.request} は権限の確認です。ツールを実行してよいかはマスターが決めます。マスターが DevHub の上げたエスカレーションに答えたあと、その答えをリーダーが渡します。`,
			);
		const subject = `permission ${permissionRule(agent.id, request.id)}`;
		const answered = this.ports.orchestrator
			.escalations()
			.filter(
				(one) =>
					one.state === "answered" &&
					// The person's own answer: one a turn gave for them
					// (`escalation answer`) never passes a tool call.
					one.answer?.by === undefined &&
					one.subject === subject,
			)
			.sort((a, b) => (b.answer?.at ?? 0) - (a.answer?.at ?? 0))[0];
		if (answered === undefined)
			throw new Error(
				`${agent.name} の許可の確認 ${request.id} にマスターはまだ答えていません。そのままにしてください。待つ間 DevHub がマスターに上げます (メンバーのタスクで、その枠が埋まっていればそのための追跡タスクで)。答えはあなたに届くので、届いたら agent answer で渡してください。`,
			);
		if (command.questions !== undefined || command.options.length !== 1)
			throw new Error(
				`権限の確認には --option <n> を 1 つ付けてください: ${request.choices.map((one, index) => `${String(index + 1)}. ${one.label}`).join(", ")}。`,
			);
		const choice = request.choices[command.options[0]! - 1];
		if (choice === undefined)
			throw new Error(
				`--option ${String(command.options[0])} は選択肢にありません: ${request.choices.map((one, index) => `${String(index + 1)}. ${one.label}`).join(", ")}。`,
			);
		const pressed = answered.answer?.option;
		if (
			pressed !== undefined &&
			request.choices.some((one) => one.label === pressed) &&
			choice.label !== pressed
		)
			throw new Error(
				`マスターは !${String(answered.id)} で「${pressed}」を選びました。「${choice.label}」ではなく、その選択 (--option ${String(request.choices.findIndex((one) => one.label === pressed) + 1)}) を渡してください。`,
			);
		if (command.text !== undefined && !choice.takesText)
			throw new Error(
				`「${choice.label}」には --text を付けられません。付けられる選択肢を選ぶか、--text を外してください。`,
			);
		await conversation.answer(request.id, {
			kind: "choice",
			choiceId: choice.id,
			text: command.text,
		});
		return {
			message: `${agent.name} の許可の確認に「${choice.label}」で答えました (マスターの !${String(answered.id)} への答えのとおり)。`,
			data: {
				agentId: agent.id,
				request: request.id,
				choice: choice.label,
				escalation: answered.id,
			},
		};
	}

	private async wait(
		name: string,
		until: "idle" | "waiting" | "any",
		timeoutSeconds: number,
	): Promise<TellAnswer> {
		const id = this.agent(name).id;
		const deadline = this.clock.now() + timeoutSeconds * 1000;
		for (;;) {
			const agent = this.ports
				.workspaces()
				.flatMap((workspace) => workspace.agents)
				.find((each) => each.id === id);
			if (!agent)
				return {
					message: `エージェント ${id} はいなくなりました。`,
					data: { agentId: id, status: "gone", reached: true },
				};
			const { reached, requests } = await this.reached(agent, until);
			if (reached || this.clock.now() >= deadline)
				return {
					message: `${agent.name} は ${agent.status}${requests > 0 ? ` (開いている依頼 ${String(requests)} 件)` : ""}${reached ? "" : ` (${String(timeoutSeconds)} 秒たっても変わらず)`}。`,
					data: { agentId: id, status: agent.status, requests, reached },
				};
			await this.clock.sleep(WAIT_POLL_MS);
		}
	}

	/** Whether `agent` is in the state `until` names: `agent wait`'s one rule. */
	private async reached(
		agent: TellAgent,
		until: AgentWaitUntil,
	): Promise<{ readonly reached: boolean; readonly requests: number }> {
		const requests = (await this.requestCount(agent)) ?? 0;
		const waiting = agent.status === "waiting" || requests > 0;
		const idle = agent.status === "idle" || agent.status === "error";
		return {
			reached:
				until === "idle"
					? idle
					: until === "waiting"
						? waiting
						: idle || waiting,
			requests,
		};
	}

	// --- several agents ---------------------------------------------------

	/** Every Agent DevHub has, by id, as it is now. */
	private liveAgents(): Map<string, TellAgent> {
		return new Map(
			this.ports
				.workspaces()
				.flatMap((workspace) => workspace.agents)
				.map((agent) => [agent.id, agent]),
		);
	}

	/**
	 * The Agents a `wait --any|--all` is about: the ones named, or every one
	 * but the caller (of `--workspace`, when given). `--any` follows
	 * transcripts, so it takes GUI Agents only.
	 */
	private waitTargets(
		command: Extract<TellCommand, { verb: "agent-wait-many" }>,
	): readonly TellAgent[] {
		const self = this.caller?.agentId;
		const gui = command.mode === "any";
		if (command.agents.length > 0) {
			if (command.workspace !== undefined)
				throw new Error(
					"エージェントを名指すか --workspace を付けるか、どちらか一方にしてください (--workspace はその中のすべてのエージェントです)。",
				);
			const named = new Map<string, TellAgent>();
			for (const name of command.agents) {
				const agent = this.agent(name);
				if (agent.id === self)
					throw new Error("エージェントは自分自身を待てません。");
				if (gui && agent.presentation !== "gui")
					throw new Error(
						`${agent.name} はターミナルのエージェントで、wait --any が追うのは GUI エージェントの記録です。agent wait ${agent.id} で単独で待つか、--all で待ってください。`,
					);
				named.set(agent.id, agent);
			}
			return [...named.values()];
		}
		const pool =
			command.workspace === undefined
				? this.ports.workspaces().flatMap((workspace) => workspace.agents)
				: this.workspace(command.workspace).agents;
		const targets = pool.filter(
			(agent) => agent.id !== self && (!gui || agent.presentation === "gui"),
		);
		// The orchestrator waits on its board too, so it may wait with no
		// other agent to wait on.
		if (targets.length === 0 && !(gui && this.callerIsOrchestrator()))
			throw new Error(
				`${command.workspace === undefined ? "" : `${command.workspace} に`}待てるほかの${gui ? " GUI " : ""}エージェントはいません。`,
			);
		return targets;
	}

	/**
	 * What `agent` has for this caller that it has not read (`TellMemory`):
	 * output after its last read while the turn is over, a request it has not
	 * been shown, a failure it has not been shown. Nothing: undefined.
	 */
	private async news(agent: TellAgent, until: AgentWaitUntil) {
		let conversation: TellConversation | undefined;
		try {
			conversation = await this.ports.conversation(agent.id);
		} catch {
			conversation = undefined;
		}
		if (conversation === undefined) return undefined;
		const seen = this.memory.seen(callerKey(this.caller), agent.id);
		const entries = conversation.entries();
		const unread = entriesAfter(entries, seen?.cursor).filter(isOutput);
		const requests = conversation
			.requests()
			.filter((request) => seen?.requests.has(request.id) !== true);
		const failure = failureKey(agent, conversation);
		const newFailure = failure !== undefined && failure !== seen?.failure;
		// The conversation's own turn, not the Sidebar's status: that is read
		// a round later, and output streamed in the meantime is not the end.
		const turn = conversation.turn();
		const over = turn === "none" || turn === "broken";
		const reasons = [
			...(until !== "waiting" && over && unread.length > 0 ? ["output"] : []),
			...(until !== "idle" && requests.length > 0 ? ["request"] : []),
			...(until !== "waiting" && newFailure ? ["failure"] : []),
		];
		if (reasons.length === 0) return undefined;
		return {
			agentId: agent.id,
			name: agent.name,
			status: agent.status,
			turn,
			reasons,
			unread: unread.length,
			since: seen?.cursor ?? null,
			cursor: entries.at(-1)?.id ?? null,
			requests: requests.map(requestView).map(({ id, kind, answerable }) => ({
				id,
				kind,
				answerable,
			})),
			failure: newFailure ? failure : null,
		};
	}

	private async waitAny(
		command: Extract<TellCommand, { verb: "agent-wait-many" }>,
	): Promise<TellAnswer> {
		const targets = this.waitTargets(command);
		const deadline = this.clock.now() + command.timeoutSeconds * 1000;
		for (;;) {
			this.observe();
			const live = this.liveAgents();
			const ready: NonNullable<Awaited<ReturnType<TellService["news"]>>>[] = [];
			const gone: { agentId: string; name: string }[] = [];
			for (const target of targets) {
				const agent = live.get(target.id);
				if (agent === undefined) {
					gone.push({ agentId: target.id, name: target.name });
					continue;
				}
				const news = await this.news(agent, command.until);
				if (news !== undefined) ready.push(news);
			}
			const reached = ready.length > 0 || gone.length > 0;
			if (reached || this.clock.now() >= deadline) {
				const lines = [
					...ready.map((one) => newsLine(one)),
					...gone.map(
						(one) => `${one.name} (${one.agentId}) はいなくなりました。`,
					),
				];
				return {
					message: reached
						? lines.join("\n")
						: `${String(command.timeoutSeconds)} 秒待ちましたが、${String(targets.length)} 体のどれにも新しいことはありません (until ${command.until})。`,
					data: {
						reached,
						mode: "any",
						until: command.until,
						ready,
						gone,
						agents: targets.map((target) => target.id),
					},
				};
			}
			await this.clock.sleep(WAIT_POLL_MS);
		}
	}

	private async waitAll(
		command: Extract<TellCommand, { verb: "agent-wait-many" }>,
	): Promise<TellAnswer> {
		const targets = this.waitTargets(command);
		const deadline = this.clock.now() + command.timeoutSeconds * 1000;
		for (;;) {
			const live = this.liveAgents();
			const states = await Promise.all(
				targets.map(async (target) => {
					const agent = live.get(target.id);
					if (agent === undefined)
						return {
							agentId: target.id,
							name: target.name,
							status: "gone",
							requests: 0,
							reached: true,
						};
					return {
						agentId: agent.id,
						name: agent.name,
						status: agent.status,
						...(await this.reached(agent, command.until)),
					};
				}),
			);
			const reached = states.every((state) => state.reached);
			if (reached || this.clock.now() >= deadline)
				return {
					message: [
						...(reached
							? []
							: [
									`${String(command.timeoutSeconds)} 秒待ちましたが、まだそろっていません (until ${command.until}):`,
								]),
						...states.map(
							(state) =>
								`${state.reached ? " " : "-"} ${state.name} (${state.agentId}): ${state.status}${state.requests > 0 ? ` (開いている依頼 ${String(state.requests)} 件)` : ""}`,
						),
					].join("\n"),
					data: { reached, mode: "all", until: command.until, agents: states },
				};
			await this.clock.sleep(WAIT_POLL_MS);
		}
	}

	// --- status -----------------------------------------------------------

	private observe(): void {
		this.memory.observe(
			this.ports.workspaces().flatMap((workspace) => workspace.agents),
			this.clock.now(),
		);
	}

	/** One Agent, as `agent show` and `agent list --json` give it. */
	private async statusOf(
		agent: TellAgent,
		workspace: TellWorkspace,
	): Promise<TellAgentStatus> {
		let conversation: TellConversation | undefined;
		try {
			conversation =
				agent.presentation === "gui"
					? await this.ports.conversation(agent.id)
					: undefined;
		} catch {
			conversation = undefined;
		}
		const now = this.clock.now();
		const times = this.memory.times(agent.id);
		const requests = conversation?.requests().map(requestView);
		const entries = conversation?.entries();
		const seen = this.memory.seen(callerKey(this.caller), agent.id);
		const usage = conversation?.usage();
		const cache = agent.promptCache ?? usage?.promptCache;
		const tokens = usage?.contextTokens;
		const window = usage?.contextWindow;
		const task = this.ports.orchestrator
			.tasks()
			.find(
				(one) =>
					one.state !== "done" &&
					one.agents.some((bound) => bound.agentId === agent.id),
			);
		return {
			task:
				task === undefined
					? null
					: {
							id: task.id,
							title: task.title,
							state: task.state,
						},
			agentId: agent.id,
			name: agent.name,
			kind: agent.kind,
			profile: agent.profileId,
			presentation: agent.presentation,
			meta: agent.meta,
			managed: agent.managed,
			model: agent.model ?? null,
			chosenModel: agent.chosenModel ?? null,
			profileModel: agent.profileModel ?? null,
			workspace: {
				id: workspace.id,
				name: workspace.scratch ? "Scratch" : workspace.name,
				root: workspace.root,
			},
			status: agent.status,
			statusSince: iso(times?.since),
			lastActivityAt: iso(times?.activityAt),
			activity: agent.activity ?? null,
			asleep: agent.asleep === true,
			turn: conversation?.turn() ?? null,
			control: agent.controlState,
			failure: failureKey(agent, conversation) ?? null,
			requests:
				requests === undefined
					? null
					: {
							questions: requests.filter((one) => one.answerable).length,
							permissions: requests.filter((one) => !one.answerable).length,
							open: requests.map(({ id, kind, answerable, text }) => ({
								id,
								kind,
								answerable,
								text,
							})),
						},
			unread:
				entries === undefined
					? null
					: {
							entries: entriesAfter(entries, seen?.cursor).filter(isOutput)
								.length,
							since: seen?.cursor ?? null,
							cursor: entries.at(-1)?.id ?? null,
						},
			context:
				tokens === undefined
					? null
					: {
							tokens,
							window: window ?? null,
							percent:
								window === undefined || window === 0
									? null
									: Math.round((tokens / window) * 100),
						},
			promptCache:
				cache === undefined
					? null
					: {
							ttlSeconds: cache.ttlSeconds,
							expiresAt: iso(cache.expiresAt),
							cold:
								cache.expiresAt === undefined ? null : cache.expiresAt <= now,
							hitRatio: cache.hitRatio ?? null,
							misses: cache.misses,
							autoCompactAt: iso(cache.autoCompactAt),
						},
			invariant: invariantOf(this.ports.orchestrator.standing(agent.id)),
		};
	}

	private workspaceOf(agent: TellAgent): TellWorkspace {
		const workspace = this.ports
			.workspaces()
			.find((each) => each.agents.some((one) => one.id === agent.id));
		if (workspace === undefined)
			throw new Error(
				`エージェント ${agent.id} は開いているワークスペースのどれにもいません。`,
			);
		return workspace;
	}

	private async status(name: string): Promise<TellAnswer> {
		const agent = this.agent(name);
		const state = await this.statusOf(agent, this.workspaceOf(agent));
		return {
			message: statusLines(state, this.clock.now()).join("\n"),
			data: state,
		};
	}

	// --- stop and restart ---------------------------------------------------

	/** What an Agent may do to others and not to itself. */
	private notSelf(agent: TellAgent, act: string): void {
		if (this.caller?.agentId !== undefined && this.caller.agentId === agent.id)
			throw new Error(
				`エージェントは自分自身を ${act} できません。マスターかほかのエージェントに頼んでください。`,
			);
	}

	private async stop(name: string): Promise<TellAnswer> {
		const agent = this.agent(name);
		this.notSelf(agent, "stop");
		const stopped = await this.ports.stopAgent(agent.id);
		return {
			message: [
				`${agent.name} (${agent.id}) を止めました${stopped.retried ? " (失敗した停止のやり直し)" : ""}`,
				stopped.busy
					? `。${agent.status} だったので、していたことも止まりました`
					: "",
				"。",
			].join(""),
			data: { agentId: agent.id, stopped: true, ...stopped },
		};
	}

	private async restart(name: string): Promise<TellAnswer> {
		const agent = this.agent(name);
		this.notSelf(agent, "restart");
		const { busy } = await this.ports.restartAgent(agent.id);
		return {
			message: `${agent.name} のセッション (${agent.id}) を再起動しました${busy ? `。${agent.status} だったので、その番も止まりました` : ""}。`,
			data: { agentId: agent.id, restarted: true, busy },
		};
	}

	/**
	 * `agent restart <a> --profile <p>`: the switch of profile, Restart
	 * Session from another profile of its CLI (`ports.switchProfile`), the
	 * window's question taken as answered — a busy agent's turn stops with
	 * it, as `agent stop`'s does. A task's agent that is not open is resumed
	 * under the profile (`agent resume --profile`): the same one table
	 * refuses what cannot be.
	 */
	private async switchProfile(
		name: string,
		profile: string,
	): Promise<TellAnswer> {
		if (
			this.agentIdOf(name) === undefined &&
			this.ports.orchestrator.resumeTarget?.(name) !== undefined
		)
			return this.resumeAny({ verb: "agent-resume", session: name, profile });
		const agent = this.agent(name);
		this.notSelf(agent, "restart");
		const switched = await this.ports.switchProfile(agent.id, profile);
		const handle = agent.id.slice(0, 8);
		return {
			message: [
				`${agent.name} (${handle}) をプロファイル ${profile} で起動し直した`,
				switchedConversation(switched.conversation),
				switched.model === undefined
					? ""
					: `。モデルはプロファイルの ${switched.model}`,
				switched.dropped === undefined
					? ""
					: ` (前に --model で選んだ ${switched.dropped} は引き継がない)`,
				switched.busy
					? `。${agent.status} だったので、そのターンはここで止まった`
					: "",
				"。",
			].join(""),
			data: {
				agentId: agent.id,
				restarted: true,
				profile,
				busy: switched.busy,
				conversation: switched.conversation,
				...(switched.model === undefined ? {} : { model: switched.model }),
				...(switched.dropped === undefined
					? {}
					: { dropped: switched.dropped }),
			},
		};
	}

	// --- earlier sessions -------------------------------------------------

	/**
	 * The agent picker's earlier sessions where `where` says: every resumable
	 * profile's (or `profileId`'s), newest first, one row per session of a
	 * CLI. A profile whose listing failed is said, as the picker says it.
	 */
	private async pastSessions(
		where: TellWorkspace | SessionsWhere,
		profileId: string | undefined,
	): Promise<{
		readonly sessions: readonly {
			readonly profile: string;
			readonly session: TellPastSession;
		}[];
		readonly failures: readonly {
			readonly profile: string;
			readonly reason: string;
		}[];
	}> {
		const place: SessionsWhere =
			"kind" in where ? where : { kind: "workspace", workspace: where };
		const profiles = this.ports
			.profiles()
			.filter((profile) => profileId === undefined || profile.id === profileId);
		if (profileId !== undefined) this.profile(profileId);
		const resumable = profiles.filter((profile) =>
			RESUMABLE_KINDS.has(profile.kind),
		);
		if (resumable.length === 0)
			throw new Error(
				profileId === undefined
					? "DevHub がセッションを再開できる Claude や Codex のプロファイルがありません。"
					: `プロファイル '${profileId}' は ${profiles[0]?.kind ?? "?"} CLI で、DevHub はそのセッションを再開できません。`,
			);
		const listed = await Promise.allSettled(
			resumable.map((profile) =>
				place.kind === "workspace"
					? this.ports.pastSessions(place.workspace.id, profile.id)
					: this.ports.pastSessionsIn(
							place.root,
							place.machine,
							profile.id,
							place.kind === "all" ? "everywhere" : "here",
						),
			),
		);
		const offered = new Set<string>();
		const sessions: { profile: string; session: TellPastSession }[] = [];
		const failures: { profile: string; reason: string }[] = [];
		listed.forEach((result, index) => {
			const profile = resumable[index]!;
			if (result.status === "rejected") {
				failures.push({
					profile: profile.id,
					reason:
						result.reason instanceof Error
							? result.reason.message
							: String(result.reason),
				});
				return;
			}
			for (const session of result.value) {
				const same = `${profile.kind}\u0000${session.id}`;
				if (offered.has(same)) continue;
				offered.add(same);
				sessions.push({ profile: profile.id, session });
			}
		});
		if (sessions.length === 0 && failures.length > 0)
			throw new Error(
				failures.map((one) => `${one.profile}: ${one.reason}`).join("; "),
			);
		// Newest first across profiles; stable, so a CLI's own order stays.
		sessions.sort(
			(a, b) =>
				(b.session.updatedAt ?? Number.NEGATIVE_INFINITY) -
					(a.session.updatedAt ?? Number.NEGATIVE_INFINITY) || 0,
		);
		return { sessions, failures };
	}

	/** The machine a folder named by path (or `--all`) is on: the asking `devhub`'s. */
	private callerMachine(): string {
		return this.caller?.machine ?? "local";
	}

	/** The open workspace whose folder is `folder` on `machine`, if one is. */
	private openAt(folder: string, machine: string): TellWorkspace | undefined {
		const root = stripSlashes(folder);
		return this.ports
			.workspaces()
			.find(
				(workspace) =>
					workspace.machine === machine &&
					stripSlashes(workspace.root) === root,
			);
	}

	/**
	 * Where `session list` / `agent resume` look: `--workspace W` (a Workspace as
	 * every `--workspace` names one; else, spelled as an absolute path, a
	 * folder that is not open)
	 * (an open workspace's when one has it open), `--all`, or the caller's
	 * own workspace — never a setting.
	 */
	private async sessionsWhere(asked: {
		readonly workspace?: string;
		readonly all?: true;
	}): Promise<SessionsWhere> {
		if (asked.all === true) {
			const machine = this.callerMachine();
			const all = this.ports
				.workspaces()
				.filter((workspace) => workspace.machine === machine);
			// The listing is read from somewhere: the caller's own workspace
			// (whose repository's worktrees it then places), else Scratch.
			const base =
				all.find(
					(workspace) =>
						this.caller?.paneless !== true &&
						workspace.id === (this.caller?.workspaceId ?? "") &&
						!workspace.scratch,
				) ??
				all.find((workspace) => workspace.scratch) ??
				all[0];
			if (base === undefined)
				throw new Error(
					`devhub が動くマシン ${machine} に、セッションを一覧するワークスペースが開いていません。1 つ開くか、--workspace <path> を付けてください。`,
				);
			return { kind: "all", root: base.root, machine, base };
		}
		return this.place(this.workspaceOrCallers(asked.workspace));
	}

	private async sessions(
		command: Extract<TellCommand, { verb: "session-list" }>,
	): Promise<TellAnswer> {
		const where = await this.sessionsWhere(command);
		const listed = await this.pastSessions(where, command.profile);
		const failures = listed.failures;
		const meta = command.meta ?? [];
		const sessions = listed.sessions.filter(({ session }) =>
			meta.every((pair) => session.meta?.[pair.key] === pair.value),
		);
		const shown = sessions.slice(0, command.limit);
		const now = this.clock.now();
		const listedRoot =
			where.kind === "workspace"
				? where.workspace.root
				: where.kind === "folder"
					? where.root
					: undefined;
		const machine =
			where.kind === "workspace" ? where.workspace.machine : where.machine;
		const rows = shown.map(({ profile, session }) => {
			const folder = sessionFolder(where, session);
			const open =
				folder === undefined ? undefined : this.openAt(folder, machine);
			return { profile, session, folder, open };
		});
		const named =
			where.kind === "all"
				? `${machine} のどのフォルダ`
				: `${listedRoot ?? ""}${where.kind === "folder" ? " (開いていない)" : ""}`;
		return {
			message: [
				...(shown.length === 0
					? [
							meta.length > 0
								? `${named} に ${meta.map((pair) => `${pair.key}=${pair.value}`).join(" ")} を持つ以前のセッションはありません。`
								: `${named} に以前のセッションはありません。`,
						]
					: rows.map((row) =>
							sessionLine(row.profile, row.session, now, {
								listedRoot,
								folder: row.folder,
								open: row.open?.id,
							}),
						)),
				...failures.map(
					(one) =>
						`(${one.profile} のセッションを読めませんでした: ${one.reason})`,
				),
				...(sessions.length > shown.length
					? [`(ほかに ${String(sessions.length - shown.length)} 件: --limit)`]
					: []),
			].join("\n"),
			data: {
				scope: where.kind,
				workspaceId: where.kind === "workspace" ? where.workspace.id : null,
				folder: listedRoot ?? null,
				machine,
				sessions: rows.map(({ profile, session, folder, open }) => ({
					id: session.id,
					profile,
					title: session.title,
					agentName: session.agentName ?? null,
					meta: session.meta ?? {},
					managed: session.managed === true,
					liveAgentId: session.liveAgentId ?? null,
					updatedAt: iso(session.updatedAt),
					cwd: session.cwd ?? null,
					folder: folder ?? null,
					openWorkspaceId: open?.id ?? null,
					branch: session.worktree?.branch ?? session.branch ?? null,
					worktree: session.worktree ?? null,
					resumable: folder !== undefined,
				})),
				more: sessions.length - shown.length,
				failures,
			},
		};
	}

	private async resume(
		command: Extract<TellCommand, { verb: "agent-resume" }>,
	): Promise<TellAnswer> {
		const { where, profile, session, clone } =
			await this.sessionToResume(command);
		// `--profile` names the profile it goes on under, and so its model, as
		// a switch of profile does (`agent restart --profile`): the profile's
		// (`switchedModel`), never the one the session ran on, unless
		// `--model` names one.
		if (command.profile === undefined || command.model !== undefined)
			return this.resumeFound(
				command,
				where,
				profile,
				session,
				undefined,
				undefined,
				clone,
			);
		const { model: ran, ...rest } = session;
		const model = this.ports.switchedModel(profile);
		const answer = await this.resumeFound(
			command,
			where,
			profile,
			model === undefined ? rest : { ...rest, model },
			undefined,
			undefined,
			clone,
		);
		if (ran === undefined || ran === model) return answer;
		return {
			...answer,
			message: `${answer.message}セッションが動いていたモデル ${ran} は引き継がず、プロファイル ${profile} のモデル${model === undefined ? "" : ` ${model} `}で動きます。`,
			data: { ...(answer.data as object), dropped: ran },
		};
	}

	/** Go on with `session`, listed `where`, as `profile`: the new agent's answer. */
	private async resumeFound(
		command: Extract<TellCommand, { verb: "agent-resume" }>,
		where: SessionsWhere,
		profile: string,
		session: TellPastSession,
		/** Its task's bind, done first thing once the agent is there. */
		bind?: (agentId: string) => void,
		/** What its session is for (`starting`). */
		context?: SessionContext,
		/** The clone `--workspace` named, for a session whose folder is gone. */
		clone?: string,
	): Promise<TellAnswer> {
		// Two profiles of one kind both list the session (the listing shows it
		// once, under the first): which one goes on with it is the caller's.
		if (command.profile === undefined) {
			const kind = this.ports
				.profiles()
				.find((one) => one.id === profile)?.kind;
			const same = this.ports
				.profiles()
				.filter((one) => one.kind === kind)
				.map((one) => one.id);
			if (same.length > 1)
				throw new Error(
					`--profile を付けてください: セッション ${session.id} は ${kind ?? "?"} のセッションで、${same.join(", ")} のどれもが ${kind ?? "それ"} を動かします (devhub --tell profile list で確かめられます)`,
				);
		}
		// From the orchestrator's side it goes on as a GUI agent, whatever it
		// was (the CLI resumes every session in the GUI); a profile with no
		// GUI is refused.
		if (this.startsFromOrchestratorSide()) {
			const one = this.ports.profiles().find((each) => each.id === profile);
			if (one !== undefined && one.presentation !== "gui")
				throw new Error(
					`リーダーの側から始めるのは GUI エージェントだけですが、${one.id} は GUI のない ${one.kind} のプロファイルです (ターミナルでしか動きません)。`,
				);
		}
		// Its model: the one asked for, else the one it ran on (main reads
		// that from the session's record), else the profile's.
		if (command.model !== undefined) {
			const kind =
				this.ports.profiles().find((one) => one.id === profile)?.kind ?? "?";
			const problem = modelKindProblem(kind, profile);
			if (problem !== undefined) throw new Error(problem);
		}
		// Chosen when asked for; else the one its record or its task carries
		// on (`session.model`), never shown as a choice.
		const agentId = await this.resumeWhere(
			where,
			profile,
			session,
			command.model !== undefined
				? { name: command.model, chosen: true }
				: session.model === undefined
					? undefined
					: { name: session.model, chosen: false },
			context,
			clone,
		);
		bind?.(agentId);
		const model = command.model ?? session.model;
		// The name and the pairs it had go on with it, as the window gives
		// them back; --name is the caller's own.
		const name = command.name ?? session.agentName;
		if (name !== undefined) await this.ports.renameAgent(agentId, name);
		const meta = session.meta ?? {};
		// So does being under the orchestrator's management; and resumed
		// from the orchestrator's side, it is the orchestrator's.
		if (session.managed === true || this.callerIsOrchestratorSide())
			await this.ports.manageAgent(agentId);
		await this.tag(
			agentId,
			Object.entries(meta).map(([key, value]) => ({ key, value })),
		);
		const placed = this.ports
			.workspaces()
			.find((each) => each.agents.some((one) => one.id === agentId));
		const root =
			placed?.root ??
			session.worktree?.root ??
			sessionFolder(where, session) ??
			"";
		return {
			message: `エージェント ${agentId} (${profile}${model === undefined ? "" : `、モデル ${model}`}) が ${root} で ${JSON.stringify(sessionTitle(session))} (${session.id}) を続けます${Object.keys(meta).length === 0 ? "" : ` (${metaWords(meta) ?? ""})`}。`,
			data: {
				agentId,
				session: session.id,
				profile,
				workspaceId: placed?.id ?? null,
				root,
				name: name ?? null,
				meta,
				managed: session.managed === true,
				model: model ?? null,
			},
		};
	}

	/**
	 * The session `agent resume` names, and where it was listed: where
	 * `--workspace` says, or the caller's workspace and then
	 * every folder's sessions (`session list --all`).
	 */
	private async sessionToResume(
		command: Extract<TellCommand, { verb: "agent-resume" }>,
	): Promise<{
		readonly where: SessionsWhere;
		readonly profile: string;
		readonly session: TellPastSession;
		/** The clone `--workspace` named, for a session whose folder is gone. */
		readonly clone?: string;
	}> {
		const explicit =
			command.workspace !== undefined ||
			(this.caller !== undefined && this.caller.paneless !== true);
		let named: string | undefined;
		if (explicit) {
			const where = await this.sessionsWhere(command);
			const { sessions } = await this.pastSessions(where, command.profile);
			const found = matchSession(sessions, command.session);
			if (found !== undefined) return { where, ...found };
			// Not listed there: a session of a worktree of it that is gone —
			// which is what a refusal asks --workspace <clone> for — is
			// looked up everywhere, and made again from that clone.
			if (command.workspace !== undefined && where.kind !== "all")
				named = where.kind === "workspace" ? where.workspace.root : where.root;
		}
		const where = await this.sessionsWhere({ all: true });
		const { sessions } = await this.pastSessions(where, command.profile);
		const found = matchSession(sessions, command.session);
		if (found !== undefined)
			return {
				where,
				...found,
				...(named === undefined ? {} : { clone: named }),
			};
		throw new Error(
			named !== undefined
				? `${named} にも、${this.callerMachine()} の各フォルダの最新のものにも、以前のセッション ${JSON.stringify(command.session)} はありません。devhub --tell session list --workspace ${named} で確かめてください。`
				: `ここにも、${this.callerMachine()} の各フォルダの最新のものにも、以前のセッション ${JSON.stringify(command.session)} はありません。devhub --tell session list --all で確かめるか、古いものなら --workspace <path> を付けてください。`,
		);
	}

	/**
	 * Start the new Agent on `session` where it belongs: the listed
	 * workspace, its worktree (opened, or checked out again), or its own
	 * folder — opened unfocused when no workspace has it open, and its
	 * worktree checked out again when it was one that is gone.
	 */
	private async resumeWhere(
		where: SessionsWhere,
		profile: string,
		session: TellPastSession,
		model?: StartModel,
		/** What its session is for (`starting`). */
		context?: SessionContext,
		/** The clone `--workspace` named, for a session whose folder is gone. */
		clone?: string,
	): Promise<string> {
		const workspace =
			where.kind === "workspace"
				? where.workspace
				: where.kind === "all"
					? where.base
					: undefined;
		if (session.worktree !== undefined || session.resumableHere) {
			if (
				workspace !== undefined &&
				(where.kind !== "all" || session.worktree !== undefined)
			)
				return this.ports.resumeSession(
					workspace.id,
					profile,
					session,
					model,
					context,
				);
			if (
				where.kind === "folder" &&
				(session.worktree !== undefined ||
					(await this.ports.pathKind(where.root, where.machine)) ===
						"directory")
			)
				return this.ports.resumeSessionIn(
					where.root,
					where.machine,
					profile,
					session,
					model,
					context,
				);
		}
		const machine =
			where.kind === "workspace" ? where.workspace.machine : where.machine;
		const folder = sessionFolder(where, session);
		if (folder === undefined)
			throw new Error(
				`セッション ${session.id} はどのフォルダで動いたか分かりません。--workspace <path> を付けて、そこで再開してください。`,
			);
		const here = { ...session, resumableHere: true, worktree: undefined };
		const open = this.openAt(folder, machine);
		if (open !== undefined)
			return this.ports.resumeSession(open.id, profile, here, model, context);
		const kind = await this.ports.pathKind(folder, machine);
		if (kind === "directory")
			return this.ports.resumeSessionIn(
				folder,
				machine,
				profile,
				here,
				model,
				context,
			);
		const from = await this.goneFolderClone(
			session.id,
			folder,
			machine,
			kind,
			clone,
		);
		// Made again on its branch; one it never recorded is cut anew, named
		// after its folder (`shell/sessionWorktree.ts`).
		return this.ports.resumeSessionIn(
			from.root,
			machine,
			profile,
			{
				...session,
				resumableHere: false,
				worktree: {
					root: from.worktree,
					...(session.branch === undefined ? {} : { branch: session.branch }),
					present: false,
				},
			},
			model,
			context,
		);
	}

	/**
	 * The one clone a folder that is not there (`kind`, as `pathKind` said
	 * it) is a worktree of, to be checked out again from; refused, saying
	 * what is missing, when it is a file now, or no clone or more than one
	 * could make it again.
	 */
	private async goneFolderClone(
		session: string,
		folder: string,
		machine: string,
		kind: "file" | "absent",
		/**
		 * The clone `--workspace` names, which the refusals below ask for:
		 * it is the one, whatever its folder is called.
		 */
		named?: string,
	): Promise<{ readonly root: string; readonly worktree: string }> {
		if (kind === "file")
			throw new ResumeRefused(
				{ kind: "folder_file", folder },
				`セッション ${session} が動いた ${folder} はいまはファイルなので、再開するフォルダがありません。`,
			);
		if (named !== undefined)
			return {
				root: stripSlashes(named),
				worktree: worktreeFolderOf(named, folder) ?? folder,
			};
		// Gone: a DevHub worktree of a clone is made again, as the picker does.
		const clones = await this.clonesFor(folder, machine);
		if (clones.length === 0)
			throw new ResumeRefused(
				{ kind: "clone_unknown", folder, clones: [] },
				`セッション ${session} が動いた ${folder} は ${machine} にもうなく、DevHub が見つけられるクローン (開いているワークスペースのリポジトリか、その隣の ${folder.slice(0, folder.lastIndexOf("_") + 1) || "<clone>_"} のような名前のフォルダ) の worktree でもないので、チェックアウトし直せません。あるクローンの worktree だったなら --workspace <clone> を付けてください。`,
			);
		if (clones.length > 1)
			throw new ResumeRefused(
				{
					kind: "clone_unknown",
					folder,
					clones: clones.map((clone) => clone.root),
				},
				`--workspace を付けてください: セッション ${session} が動いた ${folder} はもうなく、チェックアウトし直せるクローンが複数あります:\n${clones.map((clone) => `  --workspace ${clone.root}`).join("\n")}`,
			);
		return clones[0]!;
	}

	/**
	 * The clones `folder` would be one of DevHub's worktrees of
	 * (`worktreeSiblingPrefix`: `<clone>_<name>`), with the worktree's own
	 * folder: open workspaces' repositories, and folders beside it that are
	 * there and named like one.
	 */
	private async clonesFor(
		folder: string,
		machine: string,
	): Promise<readonly { readonly root: string; readonly worktree: string }[]> {
		const removed = this.removedClone(folder, machine);
		if (removed !== undefined) return [removed];
		const found = this.openClones(folder, machine);
		const worktreeOf = (clone: string) => worktreeFolderOf(clone, folder);
		const parts = folder.split("/");
		for (let at = 1; at < parts.length; at += 1) {
			const part = parts[at]!;
			for (
				let cut = part.indexOf("_");
				cut > 0;
				cut = part.indexOf("_", cut + 1)
			) {
				const clone = [...parts.slice(0, at), part.slice(0, cut)].join("/");
				if (found.has(clone)) continue;
				const worktree = worktreeOf(clone);
				if (worktree === undefined) continue;
				if ((await this.ports.pathKind(clone, machine)) === "directory")
					found.set(clone, worktree);
			}
		}
		return [...found].map(([root, worktree]) => ({ root, worktree }));
	}

	/** DevHub removed `folder`: whose it was is on record, whatever it was named. */
	private removedClone(
		folder: string,
		machine: string,
	): { readonly root: string; readonly worktree: string } | undefined {
		const removed = this.ports.removedWorktree(folder, machine);
		return removed === undefined
			? undefined
			: { root: removed.clone, worktree: removed.worktree };
	}

	/**
	 * The open workspaces' repositories `folder` would be a worktree of, by
	 * clone, with the worktree's folder: held in memory, nothing asked.
	 */
	private openClones(folder: string, machine: string): Map<string, string> {
		const found = new Map<string, string>();
		for (const workspace of this.ports.workspaces()) {
			if (workspace.scratch || workspace.machine !== machine) continue;
			const clone = workspace.worktreeOf ?? workspace.root;
			const worktree = worktreeFolderOf(clone, folder);
			if (worktree !== undefined) found.set(stripSlashes(clone), worktree);
		}
		return found;
	}

	// --- resuming the agent that did the work -------------------------------------

	/**
	 * `agent resume`: a task's latest agent (`%12`), or a task's agent by
	 * id or name, on its latest session in its own folder, bound to the task
	 * again; else a session by its id, as before.
	 */
	private async resumeAny(
		command: Extract<TellCommand, { verb: "agent-resume" }>,
	): Promise<TellAnswer> {
		const o = this.ports.orchestrator;
		const target =
			command.workspace === undefined
				? o.resumeTarget?.(command.session)
				: undefined;
		if (target === undefined) {
			const answer = await this.resume(command);
			const data = answer.data as { agentId: string };
			if (command.prompt !== undefined)
				this.ports.queueText(
					data.agentId,
					this.bySpeaker(command.prompt),
					false,
					command.pictures,
				);
			return answer;
		}
		const token = `%${String(target.task.id)}`;
		const agent = target.agent;
		const session = agent.sessions.at(-1);
		// Who runs its conversation now: its own row, or another open row
		// known to run the session (an earlier resume, Reopen Closed).
		const holderId =
			target.live ??
			(session === undefined || agent.profileId === undefined
				? undefined
				: this.ports.knownSession(agent.profileId, session).liveAgentId);
		const holder =
			holderId === undefined
				? undefined
				: this.ports
						.workspaces()
						.flatMap((workspace) => workspace.agents)
						.find((one) => one.id === holderId);
		// Open and well: nothing to resume. Its model cannot change while it
		// runs (statiolake/project-items#316): what changes it is said too.
		// One that broke (a failure on its row, a Stop that did not finish)
		// is torn down below and its conversation started afresh.
		if (holder !== undefined && !brokenRow(holder)) {
			const handle = holder.id.slice(0, 8);
			const chosen = pickedWords(target.pick, "は開いている");
			return {
				message: `${chosen}${token} のエージェント ${holder.name} (${handle}) は起動中で、再開するものはない。話しかけるには devhub --tell agent send ${handle} --text "…" を使う。プロファイルを替えるには devhub --tell agent restart ${handle} --profile <プロファイル> (同じ会話のまま、同じ CLI のプロファイルに切り替わる: devhub --tell profile list)。モデルを替えるには devhub --tell agent stop ${handle} で止めてから、devhub --tell agent resume ${handle} --model <モデル> で再開する。`,
				data: {
					agentId: holder.id,
					task: target.task.id,
					alreadyRunning: true,
				},
			};
		}
		const chosen = pickedWords(target.pick, "を再開");
		// A task waiting in the plan is resumed all the same: its wait is said
		// with the answer, never a refusal (statiolake/project-items#336: a
		// resume refused for a gate left the leader stuck; how gates are used
		// is reviewed by the master later).
		const waits = command.byPerson === true ? "" : waitingWords(target.task);
		// Resumable is one fact: the CLI's session id, a CLI that resumes, a
		// profile of that CLI and a folder that is there or made again. Each
		// one missing is an obstacle of the one table, said in the person's
		// words (`obstacleSaid`) and in the program's.
		if (session === undefined)
			throw new ResumeRefused(
				{ kind: "no_session", agent: agent.name },
				`${token} のエージェント ${agent.name} (${agent.agentId}) は CLI がセッションを決める前に止まったので、続ける会話がありません。新しいエージェントを始めてください (agent new --task ${String(target.task.id)})。`,
			);
		if (
			agent.folder === undefined ||
			agent.machine === undefined ||
			agent.profileId === undefined
		)
			throw new ResumeRefused(
				{ kind: "place_unknown", agent: agent.name },
				`${token} のエージェント ${agent.name} (${agent.agentId}) はフォルダかプロファイルなしで記録されたので、セッション ${session} をどこで続けるか分かりません。新しいエージェントを始めてください (agent new --task ${String(target.task.id)})。`,
			);
		if (!RESUMABLE_KINDS.has(agent.kind ?? ""))
			throw new ResumeRefused(
				{ kind: "cli_unresumable", cli: agent.kind ?? "この CLI" },
				`${token} のエージェント ${agent.name} は ${agent.kind ?? "CLI"} で動いていて、DevHub はそのセッションを再開できません。新しいエージェントを始めてください。`,
			);
		// --profile: the profile it goes on under, over the one it ran as.
		let profileId = agent.profileId;
		if (command.profile !== undefined) {
			const picked = this.ports
				.profiles()
				.find((one) => one.id === this.profile(command.profile!))!;
			if (picked.kind !== agent.kind)
				throw new ResumeRefused(
					{
						kind: "profile_cli_mismatch",
						profile: picked.id,
						ran: agent.kind ?? "?",
						runs: picked.kind,
					},
					`${token} のエージェント ${agent.name} は ${agent.kind ?? "CLI"} で、プロファイル '${picked.id}' は ${picked.kind} です。セッションは別の CLI では続けられません。${agent.kind ?? "同じ種類"} のプロファイルで再開するか、新しいエージェントを始めてください。`,
				);
			profileId = picked.id;
		} else if (!this.ports.profiles().some((one) => one.id === profileId))
			throw new ResumeRefused(
				{ kind: "profile_gone", profile: profileId },
				`${token} のエージェント ${agent.name} のプロファイル '${agent.profileId}' はもう設定にありません。新しいエージェントを始めるか、--profile を付けて再開してください。`,
			);
		// A prompt starts a turn: the resume goes through `run_background`
		// (opening the conversation alone, to read it, never waits). The
		// person's own resume is theirs, and goes now.
		if (
			command.prompt !== undefined &&
			command.byPerson !== true &&
			this.background(target.task)
		) {
			const accepted = this.accepted(target.task, command);
			return { ...accepted, message: `${accepted.message}${waits}` };
		}
		// What the board's pill reads (`taskAgentObstacle`) refuses this
		// resume in the same terms: a folder that is a file or of no one
		// clone in `workPlace`, a session its CLI no longer keeps below.
		// What it finds of the folder is the record's from now on
		// (`TaskAgent.folderGone`): the board's pill follows it.
		const named =
			command.workspace === undefined
				? undefined
				: await this.namedRoot(command.workspace);
		let place: Awaited<ReturnType<TellService["workPlace"]>>;
		try {
			place = await this.workPlace(agent.folder, agent.machine, session, named);
		} catch (error: unknown) {
			if (error instanceof ResumeRefused && isFolderObstacle(error.obstacle))
				o.folderGone?.(agent.agentId, agent.folder, error.obstacle);
			throw error;
		}
		o.folderGone?.(agent.agentId, agent.folder, undefined);
		const { where, gone } = place;
		// Asked of the CLI by the id, never looked for in a listing: a
		// listing offers the newest few, and an older session is still the
		// CLI's to go on with (statiolake/project-items#317). Asked again
		// now, whatever the record says (`TaskAgent.sessionGone`): a resume is
		// when it matters. Gone, the record says so, and the pill goes.
		if (
			!(await this.ports.sessionPresent(
				agent.folder,
				agent.machine,
				profileId,
				session,
			))
		) {
			o.sessionGone?.(agent.agentId, session);
			throw new ResumeRefused(
				{
					kind: "session_gone",
					cli:
						this.ports.profiles().find((one) => one.id === profileId)?.name ??
						profileId,
					folder: agent.folder,
				},
				`${token} のエージェント ${agent.name} のセッション ${session} (${agent.folder}${agent.machine === "local" ? "" : `、${agent.machine}`}) は、CLI にもうありません (消されたか整理されました)。続ける会話がないので、新しいエージェントを始めてください。`,
			);
		}
		// Nothing in the way: what is left of it goes first — a broken row
		// running the session is stopped (its pane and CLI ended) — so the
		// conversation is started afresh on its session, never beside a
		// leftover of itself.
		if (holder !== undefined) await this.ports.stopAgent(holder.id);
		// The session as DevHub keeps it: what the record says, with the
		// pairs, management and model kept under the session.
		const known = this.ports.knownSession(profileId, session);
		// The model it ran on, when its session's record has none: the task's —
		// carried on with the session, not chosen. Under another profile
		// than the one it ran as, that profile's model instead: a switch of
		// profile is one of model too (statiolake/project-items#332).
		const switched = profileId !== agent.profileId;
		const carried = switched
			? this.ports.switchedModel(profileId)
			: (known.model ?? agent.model);
		// A removed worktree is made again on the branch the task's record
		// names (`resumeFolder`).
		const resumed: TellPastSession = {
			id: session,
			title: agent.name,
			updatedAt: undefined,
			cwd: agent.folder,
			branch: agent.branch,
			resumableHere: gone === undefined,
			...(gone === undefined
				? {}
				: {
						worktree: {
							root: gone.worktree,
							...(agent.branch === undefined ? {} : { branch: agent.branch }),
							present: false,
						},
					}),
			...(known.meta === undefined || Object.keys(known.meta).length === 0
				? {}
				: { meta: known.meta }),
			...(known.managed === true ? { managed: true as const } : {}),
			...(carried === undefined ? {} : { model: carried }),
		};
		// The same conversation is the same agent: it takes the old entry's
		// place on its task (`succeedTaskAgent`: never an entry beside it,
		// which would leave the old one 「再開できる」 and its role behind),
		// as part of its start (`starting`) before it is named, made managed
		// or tagged. A done task stays done: the work goes on under the open
		// task it is bound to.
		const open = target.task.state !== "done";
		let task = target.task;
		const answer = await this.starting(
			open ? target.task : undefined,
			async (context) => {
				const answer = await this.resumeFound(
					{
						...command,
						session,
						profile: profileId,
					},
					where,
					profileId,
					resumed,
					(agentId) => {
						if (open)
							task = o.succeedTaskAgent(target.task.id, agent.agentId, agentId);
					},
					context,
				);
				const data = answer.data as { agentId: string };
				if (command.name === undefined && agent.named === true)
					await this.ports.renameAgent(data.agentId, agent.name);
				return answer;
			},
		);
		const data = answer.data as { agentId: string };
		if (command.prompt !== undefined)
			this.ports.queueText(
				data.agentId,
				this.bySpeaker(command.prompt),
				false,
				command.pictures,
			);
		return {
			message: `${chosen}${answer.message}\n${token} のエージェント ${agent.name} (前は ${agent.agentId}) として会話に戻りました。${command.prompt === undefined ? "" : "準備ができたらプロンプトを伝えます。"}${waits}`,
			data: {
				...(answer.data as object),
				task: task.id,
				was: agent.agentId,
			},
		};
	}

	/**
	 * Where a task agent goes on with `session`: its folder, open or not.
	 * One that is not there is made again from the one clone it was a
	 * worktree of, and refused, saying what is missing, when there is no
	 * such clone (`goneFolderClone`). Asked before anything is opened.
	 */
	private async workPlace(
		folder: string,
		machine: string,
		session: string,
		/** The clone `--workspace` named (`goneFolderClone`). */
		named?: string,
	): Promise<{
		readonly where: SessionsWhere;
		/** The folder is gone: the clone and the worktree made again from it. */
		readonly gone?: { readonly root: string; readonly worktree: string };
	}> {
		const open = this.openAt(folder, machine);
		if (open !== undefined)
			return { where: { kind: "workspace", workspace: open } };
		const root = stripSlashes(folder);
		const kind = await this.ports.pathKind(root, machine);
		if (kind === "directory")
			return { where: { kind: "folder", root, machine } };
		const clone = await this.goneFolderClone(
			session,
			root,
			machine,
			kind,
			named,
		);
		const openClone = this.openAt(clone.root, machine);
		return {
			where:
				openClone !== undefined
					? { kind: "workspace", workspace: openClone }
					: { kind: "folder", root: clone.root, machine },
			gone: clone,
		};
	}

	/** The folder `--workspace` names: an open Workspace's, or a path's. */
	private async namedRoot(workspace: string): Promise<string> {
		const where = await this.sessionsWhere({ workspace });
		return where.kind === "workspace" ? where.workspace.root : where.root;
	}

	/**
	 * What stands in the way of resuming a task's stopped agent, from its
	 * record and what main holds in memory, never the filesystem or a CLI's
	 * store: where it ran, its CLI, its profile, whether its CLI was found no
	 * longer to keep the session (`sessionGone`) and what its folder was
	 * found to be (`folderGone`) — each asked when it stopped and again when
	 * its resume is asked for, which writes the record. A folder found gone
	 * counts the clones known now too (an open workspace of one, a worktree
	 * DevHub removed), so opening the clone is seen at once. Undefined:
	 * nothing known is in the way. The checks `agent resume %T` makes before
	 * it opens anything, as one answer: the board reads it for each stopped
	 * agent (`TaskAgentWire.obstacle`), so a pill offers no resume known to
	 * be refused.
	 */
	taskAgentObstacle(agent: {
		readonly name: string;
		readonly kind: string | undefined;
		readonly session: string | undefined;
		/** The record says its CLI no longer keeps `session`. */
		readonly sessionGone: boolean;
		/** What the record says its folder was found to be. */
		readonly folderGone: FolderObstacle | undefined;
		readonly folder: string | undefined;
		readonly machine: string | undefined;
		readonly profileId: string | undefined;
	}): ResumeObstacle | undefined {
		if (agent.session === undefined)
			return { kind: "no_session", agent: agent.name };
		if (
			agent.folder === undefined ||
			agent.machine === undefined ||
			agent.profileId === undefined
		)
			return { kind: "place_unknown", agent: agent.name };
		if (!RESUMABLE_KINDS.has(agent.kind ?? ""))
			return { kind: "cli_unresumable", cli: agent.kind ?? "この CLI" };
		const profile = this.ports
			.profiles()
			.find((one) => one.id === agent.profileId);
		if (profile === undefined)
			return { kind: "profile_gone", profile: agent.profileId };
		const root = stripSlashes(agent.folder);
		if (agent.sessionGone)
			return { kind: "session_gone", cli: profile.name, folder: root };
		const gone = agent.folderGone;
		if (
			gone === undefined ||
			stripSlashes(gone.folder) !== root ||
			this.openAt(root, agent.machine) !== undefined
		)
			return undefined;
		if (gone.kind === "folder_file") return { ...gone, folder: root };
		if (this.removedClone(root, agent.machine) !== undefined) return undefined;
		const clones = new Set([
			...gone.clones.map(stripSlashes),
			...this.openClones(root, agent.machine).keys(),
		]);
		return clones.size === 1
			? undefined
			: { kind: "clone_unknown", folder: root, clones: [...clones] };
	}

	/**
	 * What `folder` is on `machine` for a stopped task agent to go on in,
	 * asked of the filesystem once, when it stops (`TaskAgent.folderGone`):
	 * a file, or gone with no one clone to make it again; undefined when it
	 * serves (open, there, or made again from the one clone). The checks of
	 * `workPlace`, without `--workspace`.
	 */
	async folderObstacle(
		folder: string,
		machine: string,
	): Promise<FolderObstacle | undefined> {
		const root = stripSlashes(folder);
		if (this.openAt(root, machine) !== undefined) return undefined;
		const kind = await this.ports.pathKind(root, machine);
		if (kind === "directory") return undefined;
		if (kind === "file") return { kind: "folder_file", folder: root };
		const clones = await this.clonesFor(root, machine);
		return clones.length === 1
			? undefined
			: {
					kind: "clone_unknown",
					folder: root,
					clones: clones.map((one) => one.root),
				};
	}

	/** `session meta`: a session's pairs, kept past its agent; set or unset one. */
	private async sessionMeta(
		command: Extract<TellCommand, { verb: "session-meta" }>,
	): Promise<TellAnswer> {
		const workspace = this.workspace(
			this.workspaceOrCallers(command.workspace),
		);
		const { profile, session } = await this.findSession(
			workspace,
			command.session,
			command.profile,
		);
		if (command.op === "set") checkLinkMeta(command.key, command.value);
		if (command.op !== "list" && session.liveAgentId !== undefined)
			throw new Error(
				`セッション ${session.id} はいま動いているエージェント ${session.liveAgentId} のものです。agent meta ${session.liveAgentId} を使ってください。`,
			);
		const meta =
			command.op === "list" || command.key === undefined
				? (session.meta ?? {})
				: await this.ports.setSessionMeta(
						profile,
						session.id,
						command.key,
						command.op === "set" ? command.value : undefined,
					);
		const entries = Object.entries(meta);
		return {
			message:
				entries.length === 0
					? `セッション ${session.id} にはメタデータがありません。`
					: entries.map(([key, value]) => `${key}=${value}`).join("\n"),
			data: {
				session: session.id,
				profile,
				liveAgentId: session.liveAgentId ?? null,
				meta,
			},
		};
	}

	/** The one earlier session `id` (or a unique prefix of one) names in `workspace`. */
	private async findSession(
		workspace: TellWorkspace,
		id: string,
		profileId: string | undefined,
	): Promise<{ readonly profile: string; readonly session: TellPastSession }> {
		const { sessions } = await this.pastSessions(workspace, profileId);
		const found = matchSession(sessions, id);
		if (found === undefined)
			throw new Error(
				`${workspace.root} に以前のセッション ${JSON.stringify(id)} はありません。devhub --tell session list --workspace ${workspace.id} で確かめてください。`,
			);
		return found;
	}

	// --- the app ------------------------------------------------------------

	/**
	 * `secrets set|list|delete|refs|migrate`: the person's, from a terminal.
	 * An Agent may not touch the store. No answer, message or datum carries
	 * a value.
	 */
	private async secrets(
		command: Extract<
			TellCommand,
			{
				verb:
					| "secrets-set"
					| "secrets-list"
					| "secrets-delete"
					| "secrets-refs"
					| "secrets-migrate";
			}
		>,
	): Promise<TellAnswer> {
		// An Agent is refused before (`personActs`).
		if (command.verb === "secrets-refs") {
			const refs = this.ports.secretRefs?.() ?? [];
			return {
				message:
					refs.length === 0
						? "設定はシークレットの参照を 1 つも名指していません。"
						: refs
								.map(({ ref, paths }) => `${ref}  ${paths.join(", ")}`)
								.join("\n"),
				data: { refs },
			};
		}
		if (command.verb === "secrets-migrate") {
			if (this.ports.migrateSecrets === undefined)
				throw new Error("この DevHub にはシークレットの保存先がありません。");
			const report = await this.ports.migrateSecrets();
			return { message: migrationWords(report), data: report };
		}
		const store = this.ports.secrets;
		if (store === undefined)
			throw new Error("この DevHub にはシークレットの保存先がありません。");
		switch (command.verb) {
			case "secrets-set": {
				const value = command.value ?? "";
				if (value === "")
					throw new Error(
						`何もパイプで渡されていません: devhub --tell secrets set ${command.ref} < file のように渡してください`,
					);
				const message = await storeSecret(store, stored(command.ref), value);
				this.ports.secretsChanged?.(command.ref);
				return {
					message,
					data: { ref: command.ref, store: store.label },
				};
			}
			case "secrets-list": {
				const refs = (await store.list(command.namespace)).map(
					(ref) => ref.uri,
				);
				return {
					message:
						refs.length === 0
							? `${store.label} に${command.namespace === undefined ? "" : `名前空間 ${command.namespace} の`}シークレットはありません。`
							: refs.join("\n"),
					data: { store: store.label, refs },
				};
			}
			case "secrets-delete": {
				const deleted = await store.delete(stored(command.ref));
				if (deleted) this.ports.secretsChanged?.(command.ref);
				return {
					message: deleted
						? `${command.ref} を ${store.label} から消しました。`
						: `${store.label} に ${command.ref} はありません。`,
					data: { ref: command.ref, deleted },
				};
			}
		}
	}

	/**
	 * `secrets logins add|edit|remove|list`: DevHub's own login entries, the
	 * record in `logins.json` and the password in the store at its
	 * reference. No answer holds a password.
	 */
	private async logins(
		command: Extract<
			TellCommand,
			{
				verb:
					| "secrets-logins-add"
					| "secrets-logins-edit"
					| "secrets-logins-remove"
					| "secrets-logins-list";
			}
		>,
	): Promise<TellAnswer> {
		// An Agent is refused before (`personActs`).
		const credentials = this.ports.credentials;
		const store = this.ports.secrets;
		if (credentials === undefined || store === undefined)
			throw new Error("この DevHub にはログイン情報の保存先がありません。");
		const book = credentials.book;
		const line = (record: LoginRecord): string =>
			[
				record.ref,
				record.user,
				record.origins.join(", "),
				...record.hints.map((hint) => `「${hint}」`),
			].join("  ");
		switch (command.verb) {
			case "secrets-logins-add": {
				const value = command.value ?? "";
				if (value === "")
					throw new Error(
						`パスワードがパイプで渡されていません: devhub --tell secrets logins add ${command.ref} --origin <オリジン> --user <ID> < password.txt のように渡してください。何も登録していません。`,
					);
				const added = await addLogin(
					book,
					store,
					{
						ref: command.ref,
						origins: command.origins,
						user: command.user,
						hints: command.hints,
					},
					value,
				);
				this.ports.secretsChanged?.(command.ref);
				return {
					message: `${line(added)} を登録しました (パスワード ${String(value.length)} 文字は ${store.label} に)。${this.loginSourceWords(command.ref)}`,
					data: { login: added, store: store.label },
				};
			}
			case "secrets-logins-edit": {
				if (command.password && (command.value ?? "") === "")
					throw new Error(
						`新しいパスワードがパイプで渡されていません: devhub --tell secrets logins edit ${command.ref} --password < password.txt のように渡してください。何も変えていません。`,
					);
				const edited = book.edit(stored(command.ref).uri, {
					...(command.origins === undefined
						? {}
						: { origins: command.origins }),
					...(command.user === undefined ? {} : { user: command.user }),
					...(command.hints === undefined ? {} : { hints: command.hints }),
				});
				if (command.password) {
					await store.set(stored(command.ref), command.value!);
					this.ports.secretsChanged?.(command.ref);
				}
				// An approval remembered for what it was is not one for what it is.
				credentials.forget();
				return {
					message: `${line(edited)} に変えました${command.password ? ` (パスワードも ${String(command.value!.length)} 文字のものに)` : ""}。`,
					data: { login: edited, password: command.password },
				};
			}
			case "secrets-logins-remove": {
				const ref = stored(command.ref);
				const removed = book.remove(ref.uri);
				credentials.forget();
				const deleted = await store.delete(ref);
				if (deleted) this.ports.secretsChanged?.(command.ref);
				return {
					message:
						removed || deleted
							? `${command.ref} のログイン情報を消しました${deleted ? ` (パスワードも ${store.label} から)` : ""}。`
							: `${command.ref} のログイン情報はありません。`,
					data: { ref: command.ref, removed, deleted },
				};
			}
			case "secrets-logins-list": {
				const all = book.list();
				const shown =
					command.origin === undefined
						? all
						: matchLogins(all, command.origin).matches.map(
								(match) => match.item,
							);
				const refused = book.refused === undefined ? "" : `\n${book.refused}`;
				return {
					message:
						(shown.length === 0
							? command.origin === undefined
								? "DevHub に登録したログイン情報はありません。"
								: `${command.origin} に合うログイン情報は DevHub にありません。`
							: shown.map(line).join("\n")) + refused,
					data: { logins: shown },
				};
			}
		}
	}

	/** Said after `logins add` when `[credentials] sources` does not read its namespace. */
	private loginSourceWords(text: string): string {
		const credentials = this.ports.credentials;
		if (credentials === undefined) return "";
		const words = unlistedSourceWords(
			sourceOf(stored(text)),
			credentials.sources(),
		);
		return words === "" ? "" : ` ${words}`;
	}

	/** `secrets approve` and `secrets log`: the person's side of an Agent's fills. */
	private fills(
		command: Extract<TellCommand, { verb: "secrets-approve" | "secrets-log" }>,
	): TellAnswer {
		// An Agent is refused before (`personActs`).
		const credentials = this.ports.credentials;
		if (credentials === undefined)
			throw new Error("この DevHub にはログイン情報の入力がありません。");
		if (command.verb === "secrets-log") {
			const entries = credentials.log();
			return {
				message:
					entries.length === 0
						? "ログイン情報の入力も、シークレットを渡したコマンドの実行も、まだ 1 度もありません。"
						: entries
								.map((entry) =>
									[
										new Date(entry.at).toISOString(),
										entry.agentId,
										entry.action,
										entry.url,
										entry.target,
										entry.outcome,
										entry.detail,
									]
										.filter((part) => part !== undefined && part !== "")
										.join("  "),
								)
								.join("\n"),
				data: { entries },
			};
		}
		if (command.request === undefined) {
			const waiting = credentials.pending();
			return {
				message:
					waiting.length === 0
						? "承認を待っているものはありません。"
						: waiting
								.map(
									(one) =>
										`${one.id}  ${one.agent}  ${one.where}  ${one.what}  ${one.choices.join("、")}`,
								)
								.join("\n"),
				data: { pending: waiting },
			};
		}
		const message = credentials.approveFromCli(command.request, command.user);
		return { message, data: { request: command.request } };
	}

	/** `extensions list|update|forget`: the person's trust decisions are not an Agent's. */
	private async extensions(
		command: Extract<
			TellCommand,
			{ verb: "extensions-list" | "extensions-update" | "extensions-forget" }
		>,
	): Promise<TellAnswer> {
		// An Agent is refused before (`personActs`).
		const extensions = this.ports.extensions;
		if (extensions === undefined)
			throw new Error("この DevHub には拡張機能がありません。");
		if (command.verb === "extensions-forget") {
			const forgotten = extensions.forget(command.repository);
			return {
				message: forgotten
					? `${command.repository} を忘れました。承認と固定した中身を消したので、次のインストールでまた確認します。`
					: `ロックに ${command.repository} はありません。`,
				data: { repository: command.repository, forgotten },
			};
		}
		const rows = await extensions.status(
			command.verb === "extensions-update" ? "now" : "daily",
		);
		return {
			message:
				rows.length === 0
					? "拡張機能はありません。"
					: rows
							.map((row) =>
								[
									row.repository,
									row.version,
									row.state,
									row.enabled ? "enabled" : "disabled",
									row.available === undefined
										? undefined
										: `${row.available} available`,
									row.updateError === undefined
										? undefined
										: `更新の確認に失敗: ${row.updateError}`,
									...row.problems,
								]
									.filter((part) => part !== undefined)
									.join("  "),
							)
							.join("\n"),
			data: { extensions: rows },
		};
	}

	private listCommands(): TellAnswer {
		const commands = this.ports.commands();
		return {
			message: commands
				.map(
					(command) =>
						`${command.available ? " " : "-"} ${command.id}  ${command.category}: ${command.label}`,
				)
				.join("\n"),
			data: { commands },
		};
	}

	private runCommand(id: string): TellAnswer {
		const known = this.ports.commands().find((command) => command.id === id);
		if (!known)
			throw new Error(
				`コマンド ${JSON.stringify(id)} はありません。devhub --tell command list で確かめてください。`,
			);
		const secrets = THE_PERSONS_SECRETS[id];
		if (secrets !== undefined)
			throw new Error(
				`${known.category}: ${known.label} は DevHub のシークレットの保存先を変えるもので、マスター本人が DevHub のウィンドウで実行します。run からはしません。${secrets}`,
			);
		const instead = ASKS_IN_THE_WINDOW[id];
		if (instead !== undefined)
			throw new Error(
				`${known.category}: ${known.label} は DevHub のウィンドウで選択や質問を出すもので、コマンドラインからはしません。${instead}`,
			);
		if (!FOCUS_FREE_COMMANDS.has(id))
			throw new Error(
				`${known.category}: ${known.label} は DevHub のウィンドウの表示やキーボードの位置を変えるもので、マスターがほかのことをしている間にコマンドラインからは変えません。移動するコマンドは focus <agent|workspace> だけで、run で使えるのは ${[...FOCUS_FREE_COMMANDS].join(", ")} だけです。`,
			);
		const ran = this.ports.runCommand(id);
		return {
			message: ran
				? `${known.category}: ${known.label} を実行しました。`
				: `${known.category}: ${known.label} はいますることがありません。`,
			data: { command: id, ran },
		};
	}

	// --- devhub: links (`model/devhubLink.ts`) ---------------------------------

	/**
	 * An escalation's `--link`s, each `devhub:` one checked against what is
	 * open and written canonically (an http(s) one is the model's to check),
	 * and the `devhub:` links its Markdown body makes, checked the same way.
	 * A link that is not a `devhub:` link's shape is refused (how it is
	 * written); one that leads nowhere now is never a refusal of the whole
	 * report: a `--link` is left out, a link in the body left as written,
	 * and each is said (`dropped`, in words) to the caller and the screener.
	 */
	private async checkedLinks(
		links: readonly string[],
		markdown: string,
	): Promise<{
		readonly links: readonly string[];
		readonly dropped: readonly string[];
	}> {
		const checked: string[] = [];
		const dropped: string[] = [];
		for (const link of links) {
			if (!isDevhubLink(link)) {
				checked.push(link);
				continue;
			}
			const target = await this.checkedLink(link);
			if (target.ok) checked.push(target.link);
			else
				dropped.push(
					`--link ${link} は行き先がない (${target.why}) ので、リンクから外しました。`,
				);
		}
		for (const link of devhubLinksIn(markdown)) {
			const target = await this.checkedLink(link);
			if (!target.ok)
				dropped.push(
					`本文のリンク ${link} は行き先がありません (${target.why})。`,
				);
		}
		return { links: checked, dropped };
	}

	/**
	 * A `devhub:` link to something open, canonically; refused when it is
	 * not a link's shape, and said (`ok: false`) when it leads nowhere now.
	 */
	private async checkedLink(
		text: string,
	): Promise<
		| { readonly ok: true; readonly link: string }
		| { readonly ok: false; readonly why: string }
	> {
		const parsed = parseDevhubLink(text);
		if (!parsed.ok)
			throw new Error(
				`${JSON.stringify(text)} は正しい devhub: リンクではありません: ${parsed.problem} devhub: リンクは次のどれかです:\n${DEVHUB_LINK_FORMS.map((form) => `  ${form}`).join("\n")}\ndevhub --tell link ... で作れます。`,
			);
		try {
			return {
				ok: true,
				link: formatDevhubLink(await this.linkTarget(parsed.link)),
			};
		} catch (error: unknown) {
			return {
				ok: false,
				why: error instanceof Error ? error.message : String(error),
			};
		}
	}

	/** The link, naming what is open by its id; refused when nothing is. */
	private async linkTarget(link: DevhubLink): Promise<DevhubLink> {
		switch (link.kind) {
			case "agent":
				return { kind: "agent", agent: this.agent(link.agent).id };
			case "workspace":
				return {
					kind: "workspace",
					workspace: this.workspace(link.workspace).id,
				};
			case "task":
				return { kind: "task", id: this.task(link.id).id };
			case "escalation":
				return { kind: "escalation", id: this.escalation(link.id).id };
			case "orchestrator":
				return link;
			case "session": {
				const agentId = await this.ports.sessionAgent?.(link.session);
				if (agentId === undefined)
					throw new Error(
						`セッション ${JSON.stringify(link.session)} を動かしているエージェントはいません。devhub:session リンクはそれを動かすエージェントを表示します。エージェントは devhub --tell agent list で見てください。`,
					);
				return link;
			}
			case "file": {
				const all = this.ports.workspaces();
				const machine = this.caller?.machine;
				const here =
					machine === undefined
						? all
						: all.filter((workspace) => workspace.machine === machine);
				const owner = owningWorkspace(
					link.path,
					(here.length === 0 ? all : here).map((workspace) => ({
						...workspace,
						label: workspace.name,
						local: workspace.machine === "local",
						agents: [],
					})),
				);
				if (owner === undefined)
					throw new Error(
						`${link.path} を含む開いているワークスペースはありません。devhub:file リンクは、それを含むフォルダのワークスペースで開きます: ${all.map((workspace) => workspace.root).join(", ") || "開いているものなし"}。`,
					);
				const kind = await this.ports.fileKind?.(owner.machine, link.path);
				if (kind === "absent")
					throw new Error(`ファイル ${link.path} はありません。`);
				if (kind === "directory")
					throw new Error(
						`${link.path} はフォルダです。devhub:file リンクにはファイルを渡してください (フォルダのワークスペースは devhub:workspace/<w>)。`,
					);
				return link;
			}
		}
	}

	private async makeLink(
		command: Extract<TellCommand, { verb: "link" }>,
	): Promise<TellAnswer> {
		const asked: DevhubLink = (() => {
			const target = command.target ?? "";
			switch (command.kind) {
				case "agent":
					return { kind: "agent", agent: target };
				case "workspace":
					return { kind: "workspace", workspace: target };
				case "task":
					return { kind: "task", id: Number(target) };
				case "escalation":
					return { kind: "escalation", id: Number(target) };
				case "orchestrator":
					return { kind: "orchestrator" };
				case "session":
					return { kind: "session", session: target };
				case "file":
					return {
						kind: "file",
						path: target,
						...(command.line === undefined ? {} : { line: command.line }),
						...(command.column === undefined ? {} : { column: command.column }),
					};
			}
		})();
		const link = formatDevhubLink(await this.linkTarget(asked));
		return { message: link, data: { link } };
	}

	private async focus(target: string): Promise<TellAnswer> {
		if (target === "orchestrator") {
			await this.ports.orchestrator.focus();
			return {
				message: "Orchestrator の画面を表示しました。",
				data: { orchestrator: true },
			};
		}
		let agent: TellAgent | undefined;
		try {
			agent = this.agent(target);
		} catch {
			agent = undefined;
		}
		if (agent) {
			await this.ports.focusAgent(agent.id);
			return {
				message: `${agent.name} を選択しました。`,
				data: { agentId: agent.id },
			};
		}
		const workspace = this.workspace(target);
		await this.ports.focusWorkspace(workspace.id);
		return {
			message: `${workspace.scratch ? "Scratch" : workspace.name} を選択しました。`,
			data: { workspaceId: workspace.id },
		};
	}
}

// --- words ------------------------------------------------------------------

/**
 * The `devhub:` links a Markdown body makes: `[text](devhub:…)`,
 * `[text](<devhub:…>)` and `<devhub:…>`.
 */
export function devhubLinksIn(markdown: string): readonly string[] {
	const found: string[] = [];
	for (const match of markdown.matchAll(
		/\]\(\s*<?(devhub:[^\s)>]+)>?|<(devhub:[^\s>]+)>/giu,
	))
		found.push((match[1] ?? match[2])!);
	return found;
}

/** A session's name in a line: its title, or the agent's name it ran under. */
/** A profile's plan left, in a line of `profile list`: `left: 5-hour 84% (resets 19:20), 7-day 61%`. */
/**
 * Why a member cannot run on `profile` now; undefined: it can. One rule for
 * every start from the orchestrator's side (`memberRefused`) and for
 * `profile list`'s mark: a bare profile has no tools and so no `devhub`
 * CLI, so a member on it could never report; DevHub starts, reads and
 * forks GUI agents only; and a profile at its limit now
 * (`TellProfile.limited`: a window at `[orchestrator] usage_limit_percent`,
 * an agent of its CLI stopped at its limit, not installed) would stop at
 * once.
 */
export function memberProfileProblem(
	profile: Pick<TellProfile, "kind" | "bare" | "presentation" | "limited">,
	now: number,
):
	| { readonly kind: "bare" | "no_gui" | "limited"; readonly words: string }
	| undefined {
	if (profile.bare === true)
		return {
			kind: "bare",
			words:
				"bare です (ツールがなく devhub CLI も使えないので、メンバーが報告できません)",
		};
	if (profile.presentation !== "gui")
		return {
			kind: "no_gui",
			words: `GUI のない ${profile.kind} のプロファイルです (ターミナルでしか動きません。リーダーの側から始めるのは GUI エージェントだけです)`,
		};
	if (profile.limited !== undefined)
		return {
			kind: "limited",
			words: `上限です: ${profile.limited.why}${profile.limited.until === undefined ? "" : ` (${clockAt(profile.limited.until, now)} まで)`}`,
		};
	return undefined;
}

/**
 * One profile as `profile list` shows it: its line (id, name, kind, GUI or TUI,
 * model, purposes, bare, hidden, whether it can start here), then what its
 * plan has left and why it cannot start now, whether a member may run on
 * it (`member`, when known), then its description.
 */
function profileRowText(
	row: TellProfile & {
		readonly unavailable?: string | null;
		readonly member?: string | null;
	},
	now: number,
): string {
	return (
		[
			row.id,
			row.name,
			row.kind,
			row.presentation.toUpperCase(),
			...(row.model === undefined ? [] : [`model ${row.model}`]),
			...(row.purposes === undefined
				? []
				: [`purpose ${row.purposes.join("/")}`]),
			...(row.bare === true ? ["bare"] : []),
			...(row.hidden === true ? ["hidden"] : []),
			...(row.unavailable === undefined
				? []
				: [
						row.unavailable === null
							? "available"
							: `unavailable: ${row.unavailable}`,
					]),
		].join("  ") +
		`\n  ${leftWords(row.left, now)}${row.limited === undefined ? "" : `。いまは使えません: ${row.limited.why}${row.limited.until === undefined ? "" : ` (${clockAt(row.limited.until, now)} まで)`}`}` +
		(row.member === undefined
			? ""
			: `\n  ${row.member === null ? "member: yes" : `member: no — ${row.member}`}`) +
		(row.description === undefined ? "" : `\n  ${row.description}`)
	);
}

function leftWords(left: TellProfile["left"], now: number): string {
	switch (left?.kind) {
		case undefined:
			return "left: 不明";
		case "none":
			return "left: プランの上限なし";
		case "windows":
			return left.windows.length === 0
				? "left: 不明"
				: `left: ${left.windows
						.map(
							(one) =>
								`${one.window} ${one.percent === null ? "?" : `${String(Math.round(one.percent))}%`}${one.resetsAt === null ? "" : ` (${clockAt(one.resetsAt, now)} にリセット)`}`,
						)
						.join(", ")}`;
	}
}

/** What `--workspace` names (`TellService.place`). */
type WorkspacePlace =
	| { readonly kind: "workspace"; readonly workspace: TellWorkspace }
	/** A folder no workspace has open. */
	| {
			readonly kind: "folder";
			readonly root: string;
			readonly machine: string;
	  };

/** Where `session list` and `agent resume` look (`TellService.sessionsWhere`). */
type SessionsWhere =
	| WorkspacePlace
	/** Every folder's, read from `base` (whose repository's worktrees are placed). */
	| {
			readonly kind: "all";
			readonly root: string;
			readonly machine: string;
			readonly base: TellWorkspace;
	  };

function stripSlashes(path: string): string {
	return path.length > 1 ? path.replace(/\/+$/u, "") : path;
}

/**
 * The DevHub worktree of `clone` that `folder` is in (`<clone>_<name>`,
 * `worktreeSiblingPrefix`); undefined when it is named otherwise.
 */
function worktreeFolderOf(clone: string, folder: string): string | undefined {
	const prefix = `${stripSlashes(clone)}_`;
	if (!folder.startsWith(prefix)) return undefined;
	const segment = folder.slice(prefix.length).split("/")[0] ?? "";
	return segment.length === 0 ? undefined : `${prefix}${segment}`;
}

/**
 * The folder a listed session is gone on with in: its worktree's, the
 * listed folder's when its CLI resumes it there, else the one it ran in.
 */
function sessionFolder(
	where: SessionsWhere,
	session: TellPastSession,
): string | undefined {
	if (session.worktree !== undefined) return session.worktree.root;
	if (session.resumableHere)
		return where.kind === "workspace" ? where.workspace.root : where.root;
	return session.cwd === undefined ? undefined : stripSlashes(session.cwd);
}

/** The one session `id` (or a unique prefix of one) names; undefined for none. */
function matchSession(
	sessions: readonly {
		readonly profile: string;
		readonly session: TellPastSession;
	}[],
	id: string,
): { readonly profile: string; readonly session: TellPastSession } | undefined {
	const exact = sessions.filter(({ session }) => session.id === id);
	const matches =
		exact.length > 0
			? exact
			: sessions.filter(
					({ session }) => id.length >= 4 && session.id.startsWith(id),
				);
	if (new Set(matches.map(({ session }) => session.id)).size > 1)
		throw new Error(
			`${JSON.stringify(id)} で始まるセッションの id が複数あります: ${matches.map(({ session }) => session.id).join(", ")}。もっと長く指定してください。`,
		);
	return matches[0];
}

function sessionTitle(session: TellPastSession): string {
	return session.title.length > 0 ? session.title : (session.agentName ?? "");
}

function sessionLine(
	profile: string,
	session: TellPastSession,
	now: number,
	place: {
		/** The folder listed (absent for --all): rows there say nothing more. */
		readonly listedRoot: string | undefined;
		readonly folder: string | undefined;
		/** The open workspace that has `folder`, if one does. */
		readonly open: string | undefined;
	},
): string {
	const worktree = session.worktree;
	const elsewhere =
		place.folder !== undefined && place.folder !== place.listedRoot;
	return [
		session.id,
		profile,
		session.updatedAt === undefined
			? "-"
			: `${span(now - session.updatedAt)} 前`,
		JSON.stringify(clip(session.title).slice(0, 80)),
		session.agentName === undefined ? undefined : `(${session.agentName})`,
		worktree !== undefined
			? `worktree ${worktree.root}${worktree.branch === undefined ? "" : ` (${worktree.branch})`}${worktree.present ? "" : "、なし: 再開で作り直します"}`
			: session.branch === undefined
				? undefined
				: `branch ${session.branch}`,
		place.folder === undefined
			? "フォルダ不明: --workspace <path> を付けて再開してください"
			: elsewhere && worktree === undefined
				? `in ${place.folder}`
				: undefined,
		!elsewhere || worktree?.present === false
			? undefined
			: place.open === undefined
				? "not open"
				: `open as ${place.open}`,
		session.liveAgentId === undefined
			? undefined
			: `エージェント ${session.liveAgentId} で動作中`,
		session.managed === true ? "managed" : undefined,
		metaWords(session.meta ?? {}),
	]
		.filter((part) => part !== undefined)
		.join("  ");
}

/** One `wait --any` answer, as a line: who, why, and how to read it. */
function newsLine(news: {
	readonly agentId: string;
	readonly name: string;
	readonly status: string;
	readonly reasons: readonly string[];
	readonly unread: number;
	readonly since: string | null;
	readonly cursor: string | null;
	readonly requests: readonly {
		readonly id: string;
		readonly kind: string;
		readonly answerable: boolean;
	}[];
	readonly failure: string | null;
}): string {
	const why = [
		news.reasons.includes("output")
			? `新しい項目 ${String(news.unread)} 件、番が終了`
			: undefined,
		...news.requests.map((request) =>
			request.answerable
				? `質問 ${request.id}`
				: `${request.kind === "tool" || request.kind === "command" || request.kind === "file-change" ? "許可の確認" : request.kind} ${request.id} (DevHub で答えるものです。マスターに伝えてください)`,
		),
		news.failure === null ? undefined : `失敗: ${news.failure}`,
	].filter((part) => part !== undefined);
	return `${news.name} (${news.agentId}) は ${news.status}: ${why.join("; ")}。cursor ${news.cursor ?? "-"}。読むには: devhub --tell agent read ${news.agentId} ${news.since === null ? "--last 20" : `--since ${news.since}`}`;
}

/** `agent show`, as lines of text. */
/** `--action none`: start the agent and tell it nothing. */
export const NO_ACTION = "none";

/** The meta key on a started agent naming who started it, and in what context. */
export const STARTED_BY_KEY = "started-by";

/** The task's controlling Issue's URL; undefined: a task with no Issue. */
export function taskIssue(task: TaskWire): string | undefined {
	return task.issue?.url;
}

/** `owner/repo` of an Issue or pull request URL. */
function itemRepository(url: string): string | undefined {
	return /github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\//u.exec(url)?.[1];
}

/** `owner/name` of a repository URL (`https://github.com/o/r(.git)`). */
function repositoryOf(url: string | undefined): string | undefined {
	return url === undefined
		? undefined
		: /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/u.exec(url)?.[1];
}

/** One GitHub repository: GitHub's names do not care about case. */
function sameRepository(
	left: RepositoryReference,
	right: RepositoryReference,
): boolean {
	return (
		left.owner.toLowerCase() === right.owner.toLowerCase() &&
		left.repository.toLowerCase() === right.repository.toLowerCase()
	);
}

/** The Issue's repository is not the code repository (a tracker's Issue). */
export function crossRepository(
	issue: string,
	codeRepositoryUrl: string | undefined,
): boolean {
	const tracker = itemRepository(issue);
	const code = repositoryOf(codeRepositoryUrl);
	return (
		tracker !== undefined &&
		code !== undefined &&
		tracker.toLowerCase() !== code.toLowerCase()
	);
}

/** What a member on a tracker's Issue is told: where the code and the PR go. */
export function trackerNote(issue: string, codeRepositoryUrl: string): string {
	const tracker = itemRepository(issue)!;
	const number = /\/(?:issues|pull)\/(\d+)/u.exec(issue)?.[1] ?? "";
	const code = repositoryOf(codeRepositoryUrl) ?? codeRepositoryUrl;
	return `Issue ${issue} はトラッカーのリポジトリ ${tracker} にあります。コードの変更と pull request はコードのリポジトリ ${code} (この worktree) に置いてください。pull request では Issue を #${number} ではなく ${tracker}#${number} (または URL) と完全な形で参照してください。ブランチ名も完全な形 (${tracker}#${number}) で Issue を指します。DevHub はそれでこの worktree の Issue を読むので、ブランチ名を変えるときも残してください (${number} だけだと ${code}#${number} と読まれます)。`;
}

/**
 * A tracker's Issue started in another repository's clone (`issue assign
 * --repo`): its `--branch` must name it in full (`branchIssueMark`), because
 * the branch is how DevHub reads a worktree's Issue (`issueFromBranch`), and
 * a bare number there is the code repository's own Issue of that number.
 * A pull request is its head branch, whatever it is called, and an Issue in
 * the code repository itself needs no repository in its branch.
 */
function trackerBranchProblem(
	branch: string,
	item: GitHubItem,
	code: RepositoryReference,
	missing: string[],
): void {
	if (item.kind !== "issue" || sameRepository(item, code)) return;
	if (branchNamesIssue(branch, item, code)) return;
	const mark = branchIssueMark(item);
	missing.push(
		`--branch ${branch} に ${mark} が入っていません。別のリポジトリの Issue のための ${code.owner}/${code.repository} のブランチは、DevHub が worktree の Issue を読めるよう完全な形で指します (番号だけだと ${code.owner}/${code.repository} 自身の Issue です)。${mark} を入れてください。例: --branch feature/${mark}-<短い説明>`,
	);
}

/** `--worktree-name`'s problem, when one is given, onto `missing`. */
function worktreeNameProblems(
	name: string | undefined,
	missing: string[],
): void {
	if (name === undefined) return;
	const problem = worktreeNameProblem(name);
	if (problem !== undefined) missing.push(problem);
}

/** Why a Workspace is not a clone's main checkout: git's answer, or DevHub's own. */
type NotMain =
	| Extract<CheckoutAnswer, { kind: "not" }>["why"]
	| "scratch"
	| "orchestrator";

/** `NotMain`, as `agent new` refuses it. */
const NOT_MAIN_CHECKOUT: Readonly<Record<NotMain, string>> = {
	"no-repository": "git によればリポジトリではありません",
	worktree: "それ自体が worktree です",
	subfolder: "チェックアウトの最上位ではなく、中のフォルダです",
	bare: "bare リポジトリです",
	"no-origin": "リポジトリに origin のリモートがありません",
	scratch: "Scratch です",
	orchestrator: "リーダーのワークスペースです",
};

/** A Workspace as `workspace list --json` and `workspace show --json` give it: one schema. */
function workspaceRow({ agents, review, ...workspace }: TellWorkspace) {
	return {
		...workspace,
		agents: agents.map((agent) => agent.id),
		/** `issue` above is the URL the branch's number makes; this is GitHub's answer. */
		github: review,
	};
}

function conversationsText(conversations: {
	readonly unresolved: number;
	readonly uncounted: number;
}): string {
	const { unresolved, uncounted } = conversations;
	const count = uncounted > 0 ? `${String(unresolved)}+` : String(unresolved);
	return `未解決の会話 ${count} 件`;
}

/** The row's GitHub facts, short, for the `workspace list` list. */
function reviewFacts(
	workspace: TellWorkspace,
): readonly (string | undefined)[] {
	const { review } = workspace;
	const pr = review.pullRequest;
	return [
		review.issue !== null
			? `Issue #${String(review.issue.number)} ${review.issue.state}`
			: review.pendingIssue !== null
				? `Issue #${String(review.pendingIssue)} (GitHub に問い合わせ中)`
				: workspace.issue,
		pr === null
			? undefined
			: `PR #${String(pr.number)} ${pr.draft ? "draft" : pr.state}`,
		review.conversations === null || review.conversations.unresolved === 0
			? undefined
			: conversationsText(review.conversations),
		review.checks === null
			? undefined
			: review.checks.state === "passing"
				? "CI passing"
				: `CI ${review.checks.state} (${String(review.checks.state === "failing" ? review.checks.failing : review.checks.pending)} of ${String(review.checks.total)})`,
	];
}

/** Every missing or wrong choice of one command, refused together and before anything runs. */
function refuseMissing(missing: readonly string[]): void {
	if (missing.length === 0) return;
	throw new Error(missing.join("\n"));
}

/** `role=reviewer parent=ab12`, or nothing for an agent with no metadata. */
function metaWords(meta: Readonly<Record<string, string>>): string | undefined {
	const entries = Object.entries(meta);
	return entries.length === 0
		? undefined
		: entries.map(([key, value]) => `${key}=${value}`).join(" ");
}

/** A template's first line that says something, for a listing. */
/**
 * What `--action` takes, said in a refusal: each action's id, label and
 * the gist of its wording, then `none` — so the refusal alone is enough
 * to choose (`issue actions` lists the same).
 */
function issueActionChoices(actions: readonly TellIssueAction[]): string {
	return [
		...actions.map(
			(one) => `${one.id} (${one.label}: ${promptSummary(one.template)})`,
		),
		`${NO_ACTION} (エージェントを始めて何も伝えない)`,
	].join("; ");
}

function promptSummary(template: string): string {
	const line =
		template
			.split("\n")
			.map((each) => each.trim())
			.find((each) => each.length > 0) ?? "";
	return [...line].length > 80 ? `${[...line].slice(0, 79).join("")}…` : line;
}

/**
 * The commands that put a picker or a question up in the window, and
 * what to run instead. `run` refuses them: a command line never leaves a
 * sheet over the person's window that nobody there asked for.
 */
/**
 * The commands `run` runs: those that change neither the selection,
 * nor what the window shows, nor the keyboard, nor which window is in front.
 * Every other one moves something the person is using, and only `focus`
 * (or an explicit `--focus`) may do that from a command line.
 */
const FOCUS_FREE_COMMANDS: ReadonlySet<string> = new Set([
	"refresh_repositories",
	"mark_agent_unread",
]);

/**
 * The commands that act on DevHub's secret store: the person's, run from
 * the window. `run` refuses them, saying what to run from a terminal
 * instead (where the store's verbs refuse an Agent, `personActs`).
 */
const THE_PERSONS_SECRETS: Readonly<Record<string, string>> = {
	save_clipboard_as_secret:
		"ターミナルからなら、値を secrets set <参照> にパイプで渡してください。エージェントは、どの参照に何のキーが要るかをマスターに伝えて、保存を頼んでください。",
	migrate_secrets:
		"ターミナルからなら secrets migrate を実行してください。エージェントは、マスターに実行を頼んでください。",
};

const ASKS_IN_THE_WINDOW: Readonly<Record<string, string>> = {
	add_workspace: "workspace open <path> を使ってください。",
	add_agent:
		"agent new --workspace <w> --profile <p> --managed|--unmanaged を使ってください (プロファイルは profile list)。",
	open_issue_picker:
		"issue assign <url> を使ってください (アクションは issue actions)。",
	open_tab_picker: "focus <agent|workspace> を使ってください。",
	send_agent_action: "agent send <a> --text <t> を使ってください。",
	rename_selection:
		"エージェントなら agent rename <a> <name>、画面のタブなら pane tab rename <name> を使ってください。",
	close_selection:
		"エージェントなら agent stop <a>、自分のターミナルのペインなら pane close <pane> を使ってください。",
	close_workspace: "ワークスペースは DevHub で閉じてください。",
	restart_agent: "agent restart <a> を使ってください。",
	open_recently_closed: "最新のものなら run reopen_closed を使ってください。",
	attach_container: "コンテナは DevHub で選んでください。",
	detach_container: "コンテナは DevHub で切り離してください。",
	reopen_in_container: "dev container での開き直しは DevHub でしてください。",
	open_container_terminal: "コンテナのターミナルは DevHub で開いてください。",
	preview_color_theme: "テーマは DevHub で選んでください。",
	show_chord_help: "一覧は command list で見てください。",
	open_command_line: "command list と run <command-id> を使ってください。",
	import_from_browser:
		"Cookie とパスワードの取り込みは、マスター本人が DevHub でプロファイルとサイトを選び、macOS ではキーチェーンの許可に答えて行うもので、エージェントからはできません。必要なら、マスターに頼んでください (そのまま伝えられる文: 「Chrome / Edge から Cookie とパスワードを DevHub に取り込んでください。DevHub のコマンドラインの『Chrome / Edge から Cookie とパスワードを取り込む…』です」)。再試行しても結果は変わりません。",
};

/**
 * `agent show`'s model line: the model, and where it came from — said
 * only as far as it is known. A start that chose one (`--model`) is
 * recorded (`chosenModel`); any other model was put on its command line
 * by its profile, by `[agents.<cli>]`'s default or by the session it
 * resumes, which its arguments cannot tell apart once the profile changed.
 */
function modelLine(
	model: string | null,
	chosen: string | null,
	profile: string | null,
): string {
	if (model === null)
		return `CLI 自身の既定 (引数で指定なし。いまのプロファイルの値: ${String(profile)})`;
	if (chosen === model)
		return `${model} (開始時に --model で、プロファイルの ${profile ?? "なし"} に代えて選んだもの)`;
	if (model === profile) return `${model} (プロファイルのもの)`;
	return `${model} (開始時の指定: 当時のプロファイル、DevHub の既定 (settings.toml の [agents]) か再開したセッションのもの。いまのプロファイルは ${profile ?? "なし"}、--model の指定なし)`;
}

function statusLines(state: TellAgentStatus, now: number): string[] {
	const since =
		state.statusSince === null
			? ""
			: ` for ${span(now - Date.parse(state.statusSince))} (since ${state.statusSince})`;
	const cache = state.promptCache;
	return [
		`${state.name} (${state.agentId})  ${state.kind}/${state.presentation}, profile ${state.profile}, in ${state.workspace.name} (${state.workspace.root})`,
		`status    ${state.status}${since}${state.turn === null ? "" : `, turn ${state.turn}`}${state.control === "running" ? "" : `, ${state.control}`}${state.asleep ? ", asleep" : ""}`,
		...(state.model === null && state.profileModel === null
			? []
			: [
					`model     ${modelLine(state.model, state.chosenModel, state.profileModel)}`,
				]),
		...(state.managed ? ["managed   yes: Orchestrator の管理下"] : []),
		...(state.invariant === null
			? []
			: [
					...(state.invariant.needsAction === null
						? []
						: [`needs     action: ${state.invariant.needsAction}`]),
				]),
		...(Object.keys(state.meta).length === 0
			? []
			: [`meta      ${metaWords(state.meta) ?? ""}`]),
		`activity  ${state.activity ?? "-"}${state.lastActivityAt === null ? "" : ` (最後の変化は ${span(now - Date.parse(state.lastActivityAt))} 前)`}`,
		...(state.requests === null
			? []
			: [
					`requests  ${
						state.requests.open.length === 0
							? "none"
							: state.requests.open
									.map((request) =>
										request.answerable
											? `質問 ${request.id}`
											: `${request.kind} ${request.id} (DevHub で答えるもの)`,
									)
									.join(", ")
					}`,
				]),
		...(state.unread === null
			? []
			: [
					`unread    まだ読んでいない項目 ${String(state.unread.entries)} 件。cursor ${state.unread.cursor ?? "-"}${state.unread.since === null ? "" : `, --since ${state.unread.since}`}`,
				]),
		...(state.context === null
			? []
			: [
					`context   ${String(state.context.tokens)}${state.context.window === null ? "" : ` / ${String(state.context.window)}`} tokens${state.context.percent === null ? "" : ` (${String(state.context.percent)}%)`}`,
				]),
		...(cache === null
			? []
			: [
					`cache     ${cache.cold === null ? "キャッシュした前置きなし" : cache.cold ? "cold" : `${cache.expiresAt ?? "-"} まで warm`} (TTL ${String(cache.ttlSeconds)}s)${cache.hitRatio === null ? "" : `、ヒット ${String(Math.round(cache.hitRatio * 100))}%`}、ミス ${String(cache.misses)} 回${cache.autoCompactAt === null ? "" : `、${cache.autoCompactAt} に圧縮`}`,
				]),
		...(state.failure === null ? [] : [`failure   ${state.failure}`]),
		...(state.task === null
			? []
			: [`task      %${String(state.task.id)}「${state.task.title}」`]),
	];
}

function clip(text: string): string {
	const flat = text.trim();
	return flat.length > LINE_LIMIT ? `${flat.slice(0, LINE_LIMIT)}…` : flat;
}

/**
 * One entry as `agent read` shows it. `text` is its line: clipped, unless
 * `full`, and then saying so and how to read it whole (`--entry`); `json`
 * is the same without that note. `length` is the whole text's, in
 * characters, and `truncated` whether `text` is less than it.
 */
export function entryView(
	entry: TranscriptEntry,
	full: boolean,
	agentId: string,
):
	| {
			readonly text: string;
			readonly json: string;
			readonly truncated: boolean;
			readonly length: number;
	  }
	| undefined {
	const whole = entryText(entry, true);
	if (whole === undefined) return undefined;
	const length = [...whole].length;
	if (full) return { text: whole, json: whole, truncated: false, length };
	const short = entryText(entry, false) ?? "";
	if (short === whole)
		return { text: whole, json: whole, truncated: false, length };
	return {
		text: `${short} (省略。全 ${length.toLocaleString("en-US")} 文字: devhub --tell agent read ${agentId} --entry ${entry.id})`,
		json: short,
		truncated: true,
		length,
	};
}

/** One transcript entry, as a line or two of text. */
export function entryLine(entry: TranscriptEntry): string | undefined {
	return entryText(entry, false);
}

/** A tool's output as text: what it printed, said once each. */
function toolOutputText(output: ToolOutput | undefined): string {
	if (output === undefined) return "";
	return output
		.map((part) => {
			switch (part.kind) {
				case "text":
					return part.text;
				case "image":
					return "[image]";
				case "reference":
					return `[tool ${part.name}]`;
				case "command":
					return [
						part.output,
						part.stderr === undefined || part.stderr.length === 0
							? undefined
							: `[stderr]\n${part.stderr}`,
						part.interrupted
							? "[interrupted]"
							: part.exitCode === undefined
								? undefined
								: `[exit ${String(part.exitCode)}]`,
					]
						.filter((piece) => piece !== undefined)
						.join("\n");
				case "persisted":
					return `${part.preview}\n[${part.note}]`;
			}
		})
		.join("\n")
		.trim();
}

/** An entry's text: clipped, or (`whole`) all of it, a tool's output too. */
function entryText(entry: TranscriptEntry, whole: boolean): string | undefined {
	const cut = whole ? (text: string) => text.trim() : clip;
	switch (entry.kind) {
		case "user":
			return `> ${cut(entry.text)}`;
		case "answer":
			return `> (answered) ${entry.answers
				.map((answer) =>
					[
						answer.question,
						"→",
						[...answer.chosen, answer.written ?? ""].filter(Boolean).join(", "),
					].join(" "),
				)
				.join("; ")}`;
		case "command":
			return `$ ${entry.line ?? ""}${entry.output === undefined ? "" : `\n${cut(entry.output)}`}`;
		case "assistant": {
			const text = entry.blocks
				.filter((block) => block.kind === "text")
				.map((block) => block.markdown)
				.join("\n");
			return text.trim().length === 0 ? undefined : cut(text);
		}
		case "tool": {
			const line = `[${entry.tool}] ${cut(entry.title)} (${entry.status})`;
			const output = toolOutputText(entry.output);
			return whole && output.length > 0 ? `${line}\n${output}` : line;
		}
		case "notice":
			return `! ${cut(entry.text)}`;
		case "compaction":
			return "-- compacted --";
		case "turn-end":
			return `-- turn ${entry.outcome}${entry.detail === undefined ? "" : `: ${cut(entry.detail)}`} --`;
	}
}

function requestKind(request: PendingRequest): string {
	switch (request.subject.kind) {
		case "question":
			return "質問";
		case "elicitation":
			return `MCP サーバーの依頼 (${request.subject.server})`;
		default:
			return "許可の確認";
	}
}

/** A request as `agent requests` shows it. Permission prompts are listed, not offered. */
export function requestView(request: PendingRequest): {
	readonly id: string;
	readonly kind: string;
	readonly answerable: boolean;
	readonly questions?: readonly {
		/** 1-based: what `--q` takes, as does `id` and `header`. */
		readonly index: number;
		readonly id: string;
		readonly header: string;
		readonly text: string;
		readonly multiSelect: boolean;
		readonly allowsOther: boolean;
		readonly options: readonly {
			readonly n: number;
			readonly label: string;
			readonly description: string;
		}[];
	}[];
	readonly text: string;
} {
	const subject = request.subject;
	if (subject.kind !== "question") {
		const what =
			subject.kind === "tool"
				? `${subject.tool}: ${subject.title}`
				: subject.kind === "command"
					? `run ${subject.command}`
					: subject.kind === "file-change"
						? `change ${subject.files.map((file) => file.path).join(", ")}`
						: subject.message;
		return {
			id: request.id,
			kind: subject.kind,
			answerable: false,
			text:
				subject.kind === "elicitation"
					? `${request.id}  ${requestKind(request)}: ${clip(what)}\n  (DevHub で答えるもの)`
					: `${request.id}  ${requestKind(request)}: ${clip(what)}\n  choices: ${request.choices.map((one, index) => `${String(index + 1)}. ${one.label}`).join("  ")}\n  (マスターが答えるもの: そのエスカレーションに答えがあれば、リーダーが --option <n> で渡します)`,
		};
	}
	const questions = subject.questions.map((question, index) => ({
		index: index + 1,
		id: question.id,
		header: question.header,
		text: question.text,
		multiSelect: question.multiSelect,
		allowsOther: question.allowsOther,
		options: question.options.map((option, index) => ({
			n: index + 1,
			label: option.label,
			description: option.description,
		})),
	}));
	return {
		id: request.id,
		kind: "question",
		answerable: true,
		questions,
		text: [
			`${request.id}  質問${questions.length > 1 ? ` (${String(questions.length)} 件、すべてに答えてください)` : ""}`,
			...questions.flatMap((question) => [
				`  --q ${String(question.index)}  ${question.header}: ${question.text}  [${question.multiSelect ? "multiSelect: --option を複数" : "答えは 1 つ"}${question.allowsOther ? "、または --text" : ""}]`,
				...question.options.map(
					(option) =>
						`    ${String(option.n)}. ${option.label}${option.description ? ` — ${option.description}` : ""}`,
				),
			]),
			`  answer: agent answer <a> ${request.id} ${questions
				.map(
					(question) =>
						`--q ${String(question.index)} ${question.allowsOther && question.options.length === 0 ? "--text <t>" : "--option <n>"}`,
				)
				.join(" ")}`,
		].join("\n"),
	};
}

/**
 * The answer to a question request, built from option numbers and words.
 *
 * Options number the questions' options in order across all of them — for
 * the usual single question that is simply 1…n. Every question must get an
 * answer, as the window's card requires.
 */
export function questionAnswer(
	questions: readonly Question[],
	options: readonly number[],
	text: string | undefined,
	note: string | undefined,
): RequestAnswer {
	const values: Record<string, string | readonly string[]> = {};
	const notes: Record<string, string> = {};
	const total = questions.reduce((sum, each) => sum + each.options.length, 0);
	if (options.some((n) => n < 1 || n > total))
		throw new Error(
			`選べる選択肢は ${String(total)} 個です。その範囲の番号を --option に渡してください。`,
		);
	let offset = 0;
	for (const question of questions) {
		const chosen = options
			.filter((n) => n > offset && n <= offset + question.options.length)
			.map((n) => question.options[n - offset - 1]!.label);
		offset += question.options.length;
		const written = questions.length === 1 ? text : undefined;
		if (written !== undefined && !question.allowsOther && chosen.length === 0)
			throw new Error(
				`"${question.header}" は選択肢から選ぶもので、自由な文は使えません。--option <n> で選んでください。`,
			);
		const given = [...chosen, ...(written === undefined ? [] : [written])];
		if (given.length === 0)
			throw new Error(
				`"${question.header}" に答えがありません。--option <n> で選んでください。`,
			);
		if (!question.multiSelect && given.length > 1)
			throw new Error(`"${question.header}" の答えは 1 つです。`);
		values[question.id] = question.multiSelect ? given : given[0]!;
		if (note !== undefined) notes[question.id] = note;
	}
	return { kind: "answers", values, notes };
}

/**
 * The answer to a request of one or more questions, each given by its own
 * `--q`: its options numbered within it, its own words where it takes them.
 * Every question has to be answered, once; anything else is refused before
 * anything is sent, naming the question.
 */
export function questionAnswerByPart(
	questions: readonly Question[],
	parts: readonly AnswerPart[],
	note: string | undefined,
): RequestAnswer {
	const name = (index: number) =>
		`question ${String(index + 1)} ("${questions[index]!.header}")`;
	const find = (given: string): number => {
		const byIndex = /^\d+$/u.test(given) ? Number(given) - 1 : -1;
		if (byIndex >= 0 && byIndex < questions.length) return byIndex;
		const byId = questions.findIndex((question) => question.id === given);
		if (byId >= 0) return byId;
		const byHeader = questions.findIndex(
			(question) => question.header.toLowerCase() === given.toLowerCase(),
		);
		if (byHeader >= 0) return byHeader;
		throw new Error(
			`--q ${given} はこの依頼の質問ではありません。質問は ${questions.map((_, index) => name(index)).join(", ")} です。`,
		);
	};
	const answered = new Map<number, AnswerPart>();
	for (const part of parts) {
		const index = find(part.question);
		if (answered.has(index))
			throw new Error(
				`${name(index)} に 2 回答えています。1 回にしてください。`,
			);
		answered.set(index, part);
	}
	const missing = questions
		.map((_, index) => index)
		.filter((index) => !answered.has(index));
	if (missing.length > 0)
		throw new Error(
			`すべての質問に答えてください。${missing.map(name).join(", ")} に --q がありません。agent requests で確かめてください。`,
		);
	const values: Record<string, string | readonly string[]> = {};
	const notes: Record<string, string> = {};
	questions.forEach((question, index) => {
		const part = answered.get(index)!;
		const bad = part.options.find((n) => n > question.options.length);
		if (bad !== undefined)
			throw new Error(
				`${name(index)} の選択肢は ${String(question.options.length)} 個で、${String(bad)} はありません。`,
			);
		if (part.text !== undefined && !question.allowsOther)
			throw new Error(
				`${name(index)} は選択肢から選ぶもので、自由な文は使えません。`,
			);
		const given = [
			...new Set(part.options.map((n) => question.options[n - 1]!.label)),
			...(part.text === undefined ? [] : [part.text]),
		];
		if (!question.multiSelect && given.length > 1)
			throw new Error(
				`${name(index)} の答えは 1 つです: --option を 1 つか --text。`,
			);
		values[question.id] = question.multiSelect ? given : given[0]!;
		if (note !== undefined) notes[question.id] = note;
	});
	return { kind: "answers", values, notes };
}

/** "answered via devhub CLI by <agent>", the line the target's transcript keeps. */
export function answeredBy(
	caller: TellCaller | undefined,
	workspaces: readonly TellWorkspace[],
): string {
	const agent =
		caller?.agentId === undefined
			? undefined
			: workspaces
					.flatMap((workspace) => workspace.agents)
					.find((each) => each.id === caller.agentId);
	const who =
		agent !== undefined
			? `${agent.name} (${agent.id})`
			: caller?.agentId !== undefined
				? caller.agentId
				: caller === undefined || caller.paneless === true
					? (caller?.label ?? OUTSIDE_LABEL)
					: "エージェント外のターミナル";
	return `devhub CLI で ${who} が回答`;
}

/** `orchestrator status`'s GitHub line: polling (in every mode), or idle and why. */
/** The mode in words: what it does, and why when saving was automatic. */
function modeLine(
	mode: "full" | "saving" | "off",
	auto: OrchestratorBoardWire["autoSaving"],
): string {
	switch (mode) {
		case "full":
			return "mode: full (イベントごとにすぐ、それぞれリーダーの番で扱う)";
		case "off":
			return "mode: off (届くのはマスターの言葉とピン留めしたタスクだけ。いま成り立っていることは再開時に一度伝える。GitHub は読み続ける。起動時はいつも off)";
		case "saving":
			return auto === undefined
				? "mode: saving (選択): 並列を抑えた full (リーダーの番は最大 2、実行中のタスクは最大 2)"
				: `mode: saving (自動: ${auto.cli} ${auto.window} が ${String(Math.round(auto.usedPercent))}%、saving_threshold ${String(auto.threshold)}%): 並列を抑えた full (リーダーの番は最大 2、実行中のタスクは最大 2)。リセットされると full に戻る`;
	}
}

function githubPollingLine(board: OrchestratorBoardWire): string {
	const {
		state,
		apis,
		restPoll,
		boards,
		assigned,
		problem,
		problemAt,
		reading,
	} = board.github;
	const now = Date.now();
	const iso = (at: number) => new Date(at).toISOString();
	const { last, next } = pollTimes(board.github);
	const why =
		state === "idle"
			? board.orchestratorAgentId === undefined
				? " (リーダーなし)"
				: " (まだ追っていない)"
			: "";
	return [
		`GitHub polling: ${state}${why}`,
		...(assigned !== undefined
			? [
					boards.length === 0
						? "自分への割り当てなし: Project の登録なし (タスクがリンクするカードは読みます)"
						: `Projects で自分に割り当てられた開いている項目 ${String(assigned)} 件`,
				]
			: state === "idle"
				? []
				: [
						`対象はまだ分かっていません${reading === undefined ? "" : `: ${reading}`}`,
					]),
		...(boards.length === 0
			? []
			: [`Projects ${boards.map((one) => one.ref).join(" ")}`]),
		...(last === undefined
			? []
			: [
					`last GraphQL poll ${new Date(last.at).toISOString()} (${last.outcome === "failed" && problem !== undefined ? `failed: ${problem}` : last.outcome})`,
				]),
		...(restPoll === undefined
			? []
			: [
					`last REST poll ${iso(restPoll.at)} (${restPoll.outcome === "in_flight" ? "in flight" : restPoll.outcome}${restPoll.problem === undefined ? "" : `: ${restPoll.problem}`})`,
				]),
		...(next === undefined
			? []
			: [
					`next poll ${typeof next === "number" ? new Date(next).toISOString() : next}`,
				]),
		...(apis === undefined
			? []
			: (
					[
						["REST", apis.rest],
						["GraphQL", apis.graphql],
					] as const
				).flatMap(([name, api]) => {
					const limited = apiLimited(api, now);
					return [
						...(api.lastFailure === undefined
							? []
							: [
									`${name} last failure ${iso(api.lastFailure.at)}: ${api.lastFailure.reason}`,
								]),
						...api.rates.map(
							(rate) =>
								`${name} rate limit (${rate.resource}) ${rateWords(rate, rateVerdict(api, rate, now), iso)}`,
						),
						...(api.rates.length === 0 && limited !== undefined
							? [
									`${name} rate limit: 使える枠なし: ${limitedWords(limited, iso)}`,
								]
							: []),
					];
				})),
		...(problem === undefined
			? []
			: [
					`last error${problemAt === undefined ? "" : ` (since ${new Date(problemAt).toISOString()})`}: ${problem}`,
				]),
	].join(", ");
}

/** An item as `status --json` carries it: every field there, null when unknown. */
function itemJson(item: StatusItem): Record<string, unknown> {
	return {
		kind: item.kind,
		ref: item.ref,
		url: item.url ?? null,
		title: item.title ?? null,
		state: item.state,
		assigned: item.assigned,
		inPopulation: item.inPopulation,
		projects: item.projects,
		pullRequest:
			item.pull === undefined
				? null
				: {
						number: item.pull.number,
						url: item.pull.url ?? null,
						state: item.pull.state,
						// Its details not read yet: null (unknown), never none.
						review: item.pull.review ?? null,
						unresolved: item.pull.unresolved ?? null,
						checks: item.pull.checks ?? null,
					},
	};
}

/** `status --json`: one stable shape for a task, an item and an agent. */
function subjectJson(
	found: SubjectStatus,
	workspace: TellReview | null | undefined,
): Record<string, unknown> {
	const needsAction =
		found.needsAction === undefined
			? null
			: {
					clause: found.needsAction.clause,
					line: found.needsAction.line,
					since: iso(found.needsAction.since),
				};
	const agentJson = (
		agent: (typeof found & { subject: "agent" })["agent"],
	) => ({
		id: agent.id,
		name: agent.name,
		ws: agent.ws,
		workspaceId: agent.workspaceId,
		status: agent.status,
		managed: agent.managed,
		issue: agent.issue ?? null,
		needsAction: agent.needsAction ?? null,
	});
	switch (found.subject) {
		case "task":
			return {
				subject: "task",
				task: found.task,
				needsAction,
				items: found.items.map(itemJson),
				agents: found.agents.map(agentJson),
			};
		case "item":
			return {
				subject: "item",
				item: itemJson(found.item),
				needsAction,
				tasks: found.tasks,
			};
		case "agent":
			return {
				subject: "agent",
				agent: agentJson(found.agent),
				task: found.task ?? null,
				workspace: workspace ?? null,
				needsAction,
			};
	}
}

function itemLines(item: StatusItem): string[] {
	const pull = item.pull;
	return [
		`${item.ref}${item.title === undefined ? "" : `「${item.title}」`}  ${item.state}, ${item.assigned ? "自分に割り当て" : "自分に割り当てなし"}, ${item.inPopulation ? "対象内" : "対象外"}${item.url === undefined ? "" : `  ${item.url}`}`,
		`  lanes      ${item.projects.length === 0 ? "-" : item.projects.map((one) => `${one.project} ${one.lane ?? "(none)"}`).join(", ")}`,
		`  pull req.  ${pull === undefined ? "none" : `#${String(pull.number)} ${pull.state}, review ${pull.review ?? "未読"}, unresolved ${pull.unresolved === undefined ? "未読" : String(pull.unresolved)}, checks ${pull.checks ?? "未読"}`}`,
	];
}

/** `status`, as text: the same facts as `--json`. */
function subjectText(
	found: SubjectStatus,
	workspace: TellReview | undefined,
	now: number,
): string {
	const needs =
		found.needsAction === undefined
			? "needs action: no"
			: `needs action: ${found.needsAction.clause} (${span(now - found.needsAction.since)} 前から)`;
	const agentLine = (agent: (typeof found & { subject: "agent" })["agent"]) =>
		`${agent.name} (${agent.id}) ws=${agent.ws} ${agent.status}${agent.managed ? ", managed" : ""}${agent.needsAction === undefined ? "" : `, needs action: ${agent.needsAction}`}`;
	const taskRef = (task: { id: number; title: string; state: string }) =>
		`%${String(task.id)}「${task.title}」`;
	switch (found.subject) {
		case "task":
			return [
				taskLine(found.task),
				...raisedLines(found.task, now),
				...taskDetailLines(found.task, now),
				needs,
				...found.items.flatMap(itemLines),
				...(found.agents.length === 0
					? []
					: [
							"agents open:",
							...found.agents.map((one) => `  ${agentLine(one)}`),
						]),
				...found.task.escalations.flatMap((one) =>
					one.state === "open"
						? [`open question: !${String(one.id)} 「${one.title}」`]
						: [],
				),
			].join("\n");
		case "item":
			return [
				...itemLines(found.item),
				needs,
				found.tasks.length === 0
					? "tasks: リンクしているタスクなし"
					: `tasks: ${found.tasks.map(taskRef).join(", ")}`,
			].join("\n");
		case "agent": {
			const review = workspace;
			return [
				agentLine(found.agent),
				found.task === undefined
					? "task: なし (task bind T A で付けてください)"
					: `task: ${taskRef(found.task)}`,
				...(found.agent.issue === undefined
					? []
					: [`${found.agent.issue} で開始`]),
				...(review === undefined
					? []
					: [
							`workspace  issue ${review.issue === null ? "none" : `#${String(review.issue.number)} ${review.issue.state}`}, pull request ${review.pullRequest === null ? "none" : `#${String(review.pullRequest.number)} ${review.pullRequest.draft ? "draft" : review.pullRequest.state}, review ${review.pullRequest.review}`}, unresolved ${review.conversations === null ? "-" : String(review.conversations.unresolved)}, checks ${review.checks === null ? "none" : review.checks.state}`,
						]),
				needs,
			].join("\n");
		}
	}
}

/** `board`'s invariant part: every subject that needs action now, and why. */
function needsActionLines(board: OrchestratorBoardWire, now: number): string[] {
	const list = board.needsAction;
	return [
		`needs action (${String(list.length)}):`,
		...list.map((one) => `  ${one.line}  [${span(now - one.since)}]`),
	];
}

/**
 * The meta key `issue assign` writes (`issue=`), set by hand: the URL of an
 * Issue or a pull request, the item the agent was started on.
 */
function checkLinkMeta(
	key: string | undefined,
	value: string | undefined,
): void {
	if (key !== ISSUE_LINK_KEY) return;
	if (
		!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/\d+\/?$/u.test(
			value?.trim() ?? "",
		)
	)
		throw new Error(
			`${ISSUE_LINK_KEY}= にはエージェントを始めた項目の URL を、issue assign が書くとおりに渡してください (https://github.com/OWNER/REPO/issues/N か …/pull/N)。${JSON.stringify(value ?? "")} は使えません。まだ Issue のない作業はリンクのないタスクにしてください (task new、agent new --task)。`,
		);
}

/** `agent show`'s `invariant`, from the service's standing. */
function invariantOf(
	standing: TellStanding | undefined,
): TellAgentStatus["invariant"] {
	if (standing === undefined) return null;
	const breach = standing.breach ?? standing.taskBreach;
	return {
		settled: standing.settled,
		needsAction: breach === undefined ? null : breachWords(breach),
		task: standing.task ?? null,
	};
}

/** `%12 確認中 「…」 △ idle`: a task on one line, its state by the one function. */
function taskLine(task: TaskWire): string {
	return [
		`%${String(task.id)}`,
		taskStateWords(task.plan.place),
		`「${task.title}」`,
		...(task.needsAction === undefined ? [] : [`△ ${task.needsAction}`]),
	].join(" ");
}

/** A task's agents, its primary marked (主担当), or that it has none. */
function agentsLine(task: TaskWire): string {
	if (task.agents.length === 0) return "none";
	const line = task.agents
		.map(
			(one) =>
				`${one.agentId === task.primaryAgentId ? `${PRIMARY_MEMBER} ` : ""}${one.name} (${one.agentId.slice(0, 8)}, ${one.live ? (one.status ?? "open") : one.resumable ? "停止、再開可" : "stopped"})`,
		)
		.join(", ");
	return task.primaryAgentId === undefined
		? `${line} — 主担当なし: task primary ${String(task.id)} <agent> で決めてください`
		: line;
}

/** `M/D HH:MM`, in local time. */
function clockWords(at: number): string {
	const date = new Date(at);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${String(date.getMonth() + 1)}/${String(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** A task's links, agents, wait and staleness, a line each. */
function taskDetailLines(task: TaskWire, now: number): string[] {
	return [
		...(task.workflow === undefined
			? []
			: [
					`workflow (${task.workflow.project}): ${workflowStepWords(task.workflow)?.step ?? ""}`,
					...(task.workflow.instruction === undefined
						? []
						: [task.workflow.instruction]),
					...(task.workflow.done === undefined
						? []
						: [
								task.workflow.done === "confirm"
									? "task done: ここで使える (マスターの「完了」でタスクが閉じる)"
									: task.workflow.done === "self"
										? 'task done: ここで使え、すぐにタスクを閉じる (done = "self": マスターは確かめない)'
										: 'done = "auto": この状態で DevHub がタスクを自分で閉じる (ここでの task done もすぐ閉じる)',
							]),
					...((task.workflow.candidates?.length ?? 0) === 0
						? []
						: [`workflow candidates: ${task.workflow.candidates!.join(", ")}`]),
				]),
		...(task.issue === undefined
			? []
			: [
					`issue: ${task.issue.url}`,
					...((task.pulls ?? []).length === 0
						? []
						: [
								`pull requests: ${task.pulls!.map((one) => one.url).join(" ")}`,
							]),
				]),
		`agents: ${agentsLine(task)}`,
		...(task.trustWait === undefined
			? []
			: [`start: ${task.trustWait} の信頼の答え待ち`]),
		...planLines(task, now),
		...(task.request === undefined
			? []
			: [
					`マスターの依頼${task.request.sentAt === undefined ? " (まだ届けていない)" : ""}: ${task.request.text.replace(/\s+/gu, " ").slice(0, 200)}`,
				]),
		...(task.mayBeStale === undefined
			? []
			: [
					`古いかもしれません: ${task.mayBeStale.reasons.join("; ")} — task done か task drop で片付けてください`,
				]),
		...(task.cleanupHold === undefined
			? []
			: [
					`後片付けを保留 (${task.cleanupHold.what}: ${task.cleanupHold.why}): worktree に作業が残っています — task cleanup ${String(task.id)} --discard で捨てるか、コミットと push をしてから task cleanup ${String(task.id)}`,
					...task.cleanupHold.leftovers.map((one) => `  ${one}`),
				]),
		...(task.waitVerdict === undefined
			? []
			: [
					`${waitVerdictWords(task.waitVerdict, (at) => new Date(at).toISOString())} (agent=${task.waitVerdict.agentId.slice(0, 8)})`,
				]),
		...(task.done === undefined
			? []
			: [
					`done ${new Date(task.done.at).toISOString()}${task.done.note === undefined ? "" : `: ${task.done.note}`}`,
				]),
	];
}

/**
 * An open row whose conversation cannot go on as it is: a failure stands on
 * it (its CLI exited, its host or journal was lost), or its Stop did not
 * finish. Resuming its session tears it down first (`resumeAny`); a row
 * that is well is never touched.
 */
/**
 * The role a start binds its agent as, given with `--task` (the parser
 * requires it there, `roleOnTask`, `issueRole`): a start that binds with
 * none given is DevHub's own trouble, never a guess.
 */
function roleOf(role: TaskRole | undefined): TaskRole {
	if (role === undefined)
		throw new Error(
			"--primary or --secondary is required to bind the agent to its task (DevHub reached the bind without it).",
		);
	return role;
}

function brokenRow(agent: TellAgent): boolean {
	return agent.failure !== undefined || agent.controlState === "stop-failed";
}

/**
 * Which of a task's agents `%T` named (its primary), and how to name
 * another, as the first lines of a reply; empty when it named one itself.
 */
function pickedWords(
	pick: TaskAgentPick | undefined,
	verb: "を再開" | "は開いている",
): string {
	if (pick === undefined) return "";
	const agent = pick.agent;
	const head = `agent=${agent.agentId.slice(0, 8)} (${agent.name}) ${verb}: ${PRIMARY_MEMBER}。`;
	if (pick.others.length === 0) return `${head}\n`;
	return `${head}タスクのほかのエージェント (指定するなら id で): ${pick.others.map((one) => `agent=${one.agentId.slice(0, 8)} (${one.name})`).join(", ")} (agent resume <id> / agent send <id>)。\n`;
}

/** An escalation, its question and its answer, as `escalation show` prints it. */
/** Who raised it and as what: `origin: devhub (devhub_bug …)`, `origin: member (proceed, step publish)`. */
function originWords(one: EscalationWire): string {
	// A row's subject is the ledger's `<kind> <marks>`, its kind first: it
	// says the kind, which beside it would be said twice.
	const kind = [
		one.subject ?? one.kind,
		one.step === undefined ? undefined : `step ${one.step}`,
	].filter((part) => part !== undefined);
	return `origin: ${one.origin} (${kind.join(" ")})`;
}

/**
 * What stands on a task for the master (`whatStands`: its one trouble,
 * else its open escalations), one line each, in one form whatever it is
 * (statiolake/project-items#191): `? !N 「…」 asked 3m ago`,
 * `? trouble N 「…」 asked 3m ago`.
 */
function raisedLines(task: TaskWire, now: number): string[] {
	const stands = whatStands(
		task.escalations.filter((one) => one.state === "open"),
		task.troubles ?? [],
	);
	return [
		...stands.troubles.map(
			(one) =>
				`? ${troubleRef(one.id)} 「${one.title}」 asked ${span(now - one.at)} ago`,
		),
		...stands.escalations.map(
			(one) =>
				`? !${String(one.id)} 「${one.title}」 asked ${span(now - one.question.at)} ago`,
		),
	];
}

/**
 * A trouble, as `task show` prints it: the form of an escalation's
 * (`escalationLines`) — its number and title, where it came from, its body,
 * and its buttons (its special actions, an escalation's options) — so the
 * two read alike (statiolake/project-items#191).
 */
function troubleLines(one: TroubleWire): string[] {
	const how = [
		one.blocking
			? "blocking: タスクを止めている"
			: one.about === undefined
				? "separate"
				: `separate, from %${String(one.about)}`,
	].filter((part) => part !== undefined);
	const actions = TROUBLE_ACTIONS.map((button) => TROUBLE_BUTTONS[button]);
	return [
		`${troubleRef(one.id)} ${one.title}  [open]`,
		`origin: ${one.origin} (${how.join(", ")})`,
		...(one.revised ?? []).map(
			(each) => `revised: by ${each.by}, ${new Date(each.at).toISOString()}`,
		),
		`--- the report, ${new Date(one.at).toISOString()}`,
		one.markdown,
		`actions: ${actions.map((action) => JSON.stringify(action)).join(", ")}`,
	];
}

function escalationLines(one: EscalationWire): string[] {
	return [
		`!${String(one.id)} ${one.title}  [${one.state}]`,
		originWords(one),
		...(one.cause === undefined
			? []
			: [`起票のきっかけ: ${causeWords(one.cause)}`]),
		...(one.screener === undefined
			? []
			: [`スクリーナー: ${screenerLine(one.screener, one.origin)}`]),
		...(one.links.length === 0 ? [] : [`links: ${one.links.join(" ")}`]),
		`--- the question, ${new Date(one.question.at).toISOString()}`,
		one.question.markdown,
		...(one.question.options === undefined
			? []
			: [
					`options: ${one.question.options.map((option) => JSON.stringify(option)).join(", ")}`,
				]),
		...(one.answer === undefined
			? []
			: [
					`--- マスターの答え、${new Date(one.answer.at).toISOString()}${one.answer.option === undefined ? "" : ` (option ${JSON.stringify(one.answer.option)})`}`,
					one.answer.markdown,
				]),
		...(one.withdrawn === undefined
			? []
			: [
					`--- withdrawn ${new Date(one.withdrawn.at).toISOString()}${one.withdrawn.note === undefined ? "" : `: ${one.withdrawn.note}`}`,
				]),
	];
}

/** The labels given, keyed by each link as it was checked. */
function labelsFor(
	given: readonly string[],
	checked: readonly string[],
	labels: Readonly<Record<string, string>> | undefined,
): { readonly linkLabels?: Readonly<Record<string, string>> } {
	if (labels === undefined) return {};
	const out: Record<string, string> = {};
	given.forEach((link, index) => {
		const label = labels[link];
		if (label !== undefined) out[checked[index] ?? link] = label;
	});
	return Object.keys(out).length === 0 ? {} : { linkLabels: out };
}

function attachedWords(files: readonly AttachmentFile[]): string {
	return files.length === 0
		? ""
		: ` 画像を ${String(files.length)} 枚、本文の置いた箇所に添付しました。`;
}

function posixBasename(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}

/**
 * A start of an agent for `task` under the name one of its agents has,
 * open or resumable: the same member started twice (two
 * "member-1" on one task, from one notice given twice). Refused, with the
 * way on to the one there; another role is another `--name`.
 */
function sameMemberProblem(
	task: TaskWire,
	name: string | undefined,
	missing: string[],
): void {
	if (name === undefined || task.state === "done") return;
	const same = task.agents.find(
		(one) => one.name === name && (one.live || one.resumable),
	);
	if (same === undefined) return;
	const id = String(task.id);
	missing.push(
		`%${id} にはもうエージェント “${name}” がいます (${same.agentId.slice(0, 8)}${same.agentId === task.primaryAgentId ? `、${PRIMARY_MEMBER}` : ""}、${same.live ? `開いている: agent send ${same.agentId.slice(0, 8)} で届きます` : `停止: agent resume ${same.agentId.slice(0, 8)} で続けられます`})。同じ名前のエージェントは 2 体目を始めません。別の役割なら別の --name にしてください`,
	);
}

/**
 * What a close's or a held cleanup's put-away covers, where its steps are
 * not carried to the answer: only what is still the task's
 * (statiolake/project-items#341).
 */
const CLEANUP_SCOPE =
	"このタスクに付いているエージェントは止め、このタスクだけのワークスペースの worktree は消しました (なければ何もしていません)。ほかのタスクに移したエージェントとその worktree には触れていません。";

/**
 * What a drop's cleanup did, as it did it (`finishTaskWork`'s steps): each
 * stop, removal and what was left, or that there was none — never a stop
 * or a removal that did not happen (statiolake/project-items#341). An
 * agent moved to another task is no longer the dropped one's: said, as
 * what was not touched. No steps at all: nothing puts work away here.
 */
function cleanupWords(steps: readonly string[] | undefined): string {
	if (steps === undefined) return "";
	const untouched =
		"ほかのタスクに移したエージェントとその worktree には触れていません。";
	if (steps.length === 0)
		return `止めたエージェントも消した worktree もありません (このタスクに付いて動いているエージェントはいませんでした)。${untouched}`;
	return `後片付け: ${steps.map((one) => `${one}。`).join("")}${untouched}`;
}

/**
 * What an open task waits on in the plan, said beside a start, an assign or
 * a resume that goes on all the same (`agent new`, `issue assign`,
 * `resumeAny`); empty when it waits on nothing.
 */
function waitingWords(task: TaskWire): string {
	if (task.state === "done" || task.plan.state !== "waiting") return "";
	const pending = task.plan.after.filter((one) => !one.satisfied);
	return `\n%${String(task.id)} は計画の中で ${pending.map((one) => one.words).join(", ")} を待っています。待ちがもう要らなければ計画を直してください (task gate remove <g>、task after ${String(task.id)} <node> --remove)。`;
}

/**
 * Why the orchestrator's side does not start an agent for the person: an
 * agent it starts, resumes or manages is the orchestrator's, shown under the
 * Orchestrator row; one the person started is theirs. The person:
 * 「オーケストレーターで動かしてるエージェントはサイドバーの下には出ない想定」.
 */
/** The refusal of a profile `id` that is not one of `profiles`. */
function noProfile(id: string, profiles: readonly TellProfile[]): string {
	return `プロファイル '${id}' はありません。あるのは ${profiles.map((profile) => profile.id).join(", ") || "なし"} です (devhub --tell profile list で確かめてください)。`;
}

const UNMANAGED_IS_THE_PERSONS =
	"リーダーの側が始めたり残したりするエージェントは Orchestrator のもの (Orchestrator 行の下に出る) です。マスター自身のものを始めるのはマスターだけなので、--managed を付けてください";

/** `--estimate`: S, M or L. */
function estimateOf(text: string): "S" | "M" | "L" {
	const upper = text.trim().toUpperCase();
	if (upper !== "S" && upper !== "M" && upper !== "L")
		throw new Error(
			`--estimate には S、M、L のどれかを渡してください (0.5、1、2 単位。1 単位はエージェントの作業で約 2 時間)。${JSON.stringify(text)} は使えません。`,
		);
	return upper;
}

/** `11-20 18:00` (local), and how far from now. */
function whenWords(at: number, now: number): string {
	const ms = at - now;
	const hours = Math.round(Math.abs(ms) / 3_600_000);
	const far =
		hours >= 48
			? `${String(Math.round(hours / 24))}日`
			: `${String(hours)}時間`;
	return `${clockWords(at)} (${ms >= 0 ? `あと ${far}` : `${far}前`})`;
}

/**
 * The header: 「メンバー n/m of k · リーダー h/cap of j」 — `run_background`'s
 * counts, globally: the one place its limits show. No task's state says
 * it waits for a slot.
 */
export function runWords(
	run: NonNullable<OrchestratorBoardWire["plan"]["run"]>,
): string {
	const accepted = (run.accepted ?? []).length;
	return [
		`メンバー ${String(run.running.length)}/${String(run.limit)} of ${String(run.running.length + accepted)}`,
		...(run.checks === undefined
			? []
			: [
					`リーダー ${String(run.checks.running)}/${String(run.checks.limit)} of ${String(run.checks.running + run.checks.waiting)}`,
				]),
		...((run.neglected ?? []).length === 0
			? []
			: [`放置 ${String(run.neglected!.length)}`]),
	].join(" · ");
}

const RISK_WORDS: Readonly<
	Record<NonNullable<TaskWire["plan"]["risk"]>, string>
> = {
	overdue: "期限超過",
	late: "間に合わない",
	behind: "遅れ気味",
	scope_conflict: "範囲衝突",
};

/** A task's place in the plan, a line each: what it waits on, its deadline, its risk. */
function planLines(task: TaskWire, now: number): string[] {
	const plan = task.plan;
	const pending = plan.after.filter((one) => !one.satisfied);
	return [
		...(plan.after.length === 0
			? []
			: [
					`after: ${plan.after.map((one) => `${one.words}${one.kind === "task" && one.title !== undefined ? `「${one.title}」` : ""}${one.urls === undefined ? "" : ` ${one.urls.join(" ")}`}${one.by === undefined ? "" : ` (by ${one.by})`}${one.satisfied ? " [satisfied]" : ""}`).join("; ")}`,
				]),
		...(plan.before.length === 0 ? [] : [`before: ${plan.before.join(" ")}`]),
		...(task.state === "done"
			? []
			: [
					`plan: ${plan.state === "waiting" ? `${pending.map((one) => one.words).join(", ")} 待ち` : plan.state}${plan.priority === undefined ? "" : `, priority ${priorityWords(plan.priority)}`}${plan.estimate === undefined ? "" : `, estimate ${plan.estimate}`}${plan.scope === undefined ? "" : `, scope ${plan.scope.join(" ")}`}`,
				]),
		...(task.pinned === true
			? [
					"ピン留め (マスター): モードによらず full と同じに配信・開始し、上限を越えても進む (上限には数える) — 最後までやり切ってください",
				]
			: []),
		...(task.waitingWhy === undefined ? [] : [`待機: ${task.waitingWhy}`]),
		// Beside 回答待ち for the person's own escalation, the queued question
		// is said on a line of its own (in 待機 it is in its reason).
		...(task.questionQueued === true && task.waitingWhy === undefined
			? [
					"保留中の質問: メンバーがオフの間に聞いた (オンにするとリーダーに届く)",
				]
			: []),
		...(task.instruction === undefined
			? []
			: task.instruction.map(
					(one) =>
						`指示 (${one.from === "person" ? "マスター" : one.from === "devhub" ? "DevHub" : "リーダー"}, 担当に届け中): ${one.text}`,
				)),
		...(task.events ?? []).map((one) => `知らせ (担当に届け中): ${one.text}`),
		...(plan.deadline === undefined
			? []
			: [`deadline: ${whenWords(plan.deadline.at, now)}`]),
		...(plan.latestFinish === undefined ||
		plan.latestFinish.from === task.id ||
		task.state === "done"
			? []
			: [
					`latest finish: ${whenWords(plan.latestFinish.at, now)} (%${String(plan.latestFinish.from)} の期限から)`,
				]),
		...(plan.risk === undefined
			? []
			: [`risk: ${RISK_WORDS[plan.risk]} (${plan.risk})`]),
	];
}

/** The scope conflicts a task is in now, as warnings. */
function conflictWarnings(board: OrchestratorBoardWire, id: number): string[] {
	return board.needsAction
		.filter(
			(one) =>
				one.kind === "plan" &&
				one.clause === "scope_conflict" &&
				one.key.includes(`t${String(id)}`),
		)
		.map(
			(one) => `flagged: ${one.clause}: ${one.line.replace(/^[^—]*— /u, "")}`,
		);
}

/** `gate=3 open (#123 が閉じたら) by upstream maintainer → t7`. */
function gateLine(gate: GateWire): string {
	const check =
		gate.check === undefined
			? ""
			: ` — ${String(Math.round(gate.check.everyMs / 60_000))} 分ごとに確認${gate.check.lastAt === undefined ? "、まだ一度もなし" : `、最後は ${new Date(gate.check.lastAt).toISOString()}`}`;
	const unmet = gate.conditions.flatMap((one) =>
		one.unmet === undefined
			? []
			: [
					` — ${one.short} は ${new Date(one.unmet.at).toISOString()} に満たされていません: ${one.unmet.words}`,
				],
	);
	return `gate=${String(gate.id)} ${gate.state} (${gate.conditions.map((one) => one.words).join(" | ")}) by ${gate.by}${gate.before.length === 0 ? "" : ` → ${gate.before.join(" ")}`}${check}${unmet.join("")}${gate.stalled === true ? " — stalled" : ""}`;
}

/**
 * `task plan`: the DAG as text — each tree from its goals (a node with no
 * open successor) down through what it comes after, one node a line,
 * marked ▶ runnable, ⏸ waiting, ◇ gate (◆ met), ✓ done, with deadlines,
 * risk and stalls; a node reached twice (a join) is named again with ↑.
 * Then the deadlines at risk, the scope conflicts and the stalled roots.
 */
export function planText(
	tasks: readonly TaskWire[],
	board: OrchestratorBoardWire,
	now: number,
): string {
	const byRef = new Map<string, TaskWire>();
	for (const task of tasks) byRef.set(`t${String(task.id)}`, task);
	const gates = new Map(board.plan.gates.map((one) => [one.ref, one]));
	const open = tasks.filter((one) => one.state !== "done");
	const shown = new Set<string>();
	const lines: string[] = [];
	const preds = (ref: string): string[] => {
		const task = byRef.get(ref);
		if (task !== undefined) return task.plan.after.map((one) => one.ref);
		return [...(gates.get(ref)?.after ?? [])];
	};
	const succs = (ref: string): string[] => {
		const task = byRef.get(ref);
		if (task !== undefined) return [...task.plan.before];
		return [...(gates.get(ref)?.before ?? [])];
	};
	const visible = (ref: string) => {
		const task = byRef.get(ref);
		if (task !== undefined) return task.state !== "done";
		const gate = gates.get(ref);
		return gate !== undefined;
	};
	const nodeLine = (ref: string): string => {
		const task = byRef.get(ref);
		if (task !== undefined) {
			const mark =
				task.state === "done"
					? "✓"
					: task.plan.state === "waiting"
						? "⏸"
						: "▶";
			const deadline =
				task.plan.deadline !== undefined
					? ` ⏰ ${whenWords(task.plan.deadline.at, now)}`
					: task.plan.latestFinish !== undefined && task.state !== "done"
						? ` (遅くとも ${whenWords(task.plan.latestFinish.at, now)})`
						: "";
			const risk =
				task.plan.risk === undefined ? "" : ` ⚠ ${RISK_WORDS[task.plan.risk]}`;
			return `${mark} %${String(task.id)} ${taskStateWords(task.plan.place)} 「${task.title}」${task.plan.priority === undefined ? "" : ` 優先度 ${priorityWords(task.plan.priority)}`}${task.plan.estimate === undefined ? "" : ` [${task.plan.estimate}]`}${deadline}${risk}${task.pinned === true ? " · ピン留め" : ""}`;
		}
		const gate = gates.get(ref);
		if (gate === undefined) return `◇ ${ref}`;
		const urls = gate.conditions.flatMap((one) => one.urls ?? []);
		return `◇ gate=${String(gate.id)} ${gate.state} 「${gate.conditions.map((one) => one.short).join(" / ")}」${urls.length === 0 ? "" : ` ${urls.join(" ")}`} by ${gate.by}${gate.expectAt === undefined ? "" : ` (予定 ${whenWords(gate.expectAt, now)})`}${gate.check === undefined ? "" : ` (確認 ${gate.check.lastAt === undefined ? "まだ" : whenWords(gate.check.lastAt, now)}${gate.check.nextAt === undefined ? "" : ` → 次 ${whenWords(gate.check.nextAt, now)}`})`}${gate.stalled === true ? " ⚠ 予定超過" : ""}`;
	};
	const walk = (ref: string, depth: number) => {
		const indent = "  ".repeat(depth);
		if (shown.has(ref)) {
			lines.push(
				`${indent}↑ ${ref.startsWith("t") ? "%" : "gate="}${ref.slice(1)} (上に)`,
			);
			return;
		}
		shown.add(ref);
		lines.push(`${indent}${nodeLine(ref)}`);
		for (const pred of preds(ref)) if (visible(pred)) walk(pred, depth + 1);
	};
	const goals = [
		...open.map((one) => `t${String(one.id)}`),
		...[...gates.keys()].filter(visible),
	].filter((ref) => !succs(ref).some(visible));
	// The roots in the plan order (highest priority first), then the gates.
	const rankOf = new Map(
		(board.plan.run?.order ?? []).map((id, at) => [`t${String(id)}`, at]),
	);
	const rank = (ref: string) => rankOf.get(ref) ?? Infinity;
	for (const goal of goals.sort(
		(a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0),
	))
		walk(goal, 0);
	const plan = board.needsAction.filter((one) => one.kind === "plan");
	const of = (clause: string) => plan.filter((one) => one.clause === clause);
	const section = (head: string, items: readonly { line: string }[]) =>
		items.length === 0
			? []
			: ["", head, ...items.map((one) => `  ${one.line}`)];
	const task = (id: number) => byRef.get(`t${String(id)}`);
	const risky = (risk: string) =>
		open
			.filter((one) => one.plan.risk === risk)
			.map((one) => ({ line: `%${String(one.id)}「${one.title}」` }));
	const run = board.plan.run;
	return [
		...(run === undefined
			? []
			: [
					`${runWords(run)}${(() => {
						const lists = ([["実行中", run.running]] as const).flatMap(
							([word, ids]) =>
								ids === undefined || ids.length === 0
									? []
									: [`${word} ${ids.map((id) => `%${String(id)}`).join(", ")}`],
						);
						return lists.length === 0 ? "" : ` (${lists.join("; ")})`;
					})()}`,
					`優先度順: ${run.order.length === 0 ? "なし" : run.order.map((id) => `%${String(id)}${task(id)?.plan.priority === undefined ? "" : ` (${priorityWords(task(id)!.plan.priority!)})`}`).join(" → ")}`,
					"",
				]),
		...(lines.length === 0
			? ["計画は空です。task new でノードを作れます。"]
			: lines),
		...section("期限が危ういもの:", [
			...risky("behind"),
			...risky("late"),
			...risky("overdue"),
		]),
		...section("スコープの衝突:", risky("scope_conflict")),
		...section(
			"止まっているゲート (待っている側ではなく、これを動かしてください):",
			of("stalled"),
		),
		...(board.plan.nextAt === undefined
			? []
			: ["", `次の確認: ${whenWords(board.plan.nextAt, now)}`]),
	].join("\n");
}

/**
 * A task's cards as lines (`model/cardTree.ts`): its Issue with its pull
 * requests under it, each with its class as last read. Nothing for a task
 * with no Issue.
 */
export function cardTreeWords(task: TaskWire): string {
	const issue = task.issue;
	if (issue === undefined) return "";
	const cls = (one: { readonly cardClass?: string }) =>
		one.cardClass === undefined ? " (未読)" : ` (${one.cardClass})`;
	const lines = ["cards:", `  ${issue.url}${cls(issue)}`];
	for (const pull of task.pulls ?? [])
		lines.push(
			`    └ ${pull.url}${cls(pull)}${
				pull.ciMuted === undefined
					? ""
					: ` — CI の失敗は通知しない (${pull.ciMuted.by} で承認、失敗が一度消えるまで)`
			}`,
		);
	return `\n${lines.join("\n")}${task.cardsHold === undefined ? "" : `\n待機: ${task.cardsHold}`}`;
}

/** What `cardNeeds` asks `readCards` for. */
type CardsRequest = NonNullable<ReturnType<typeof cardNeeds>>;

/**
 * The cards `command` needs the facts of (`readCards`): the gate rule's
 * tasks (a gate made, or put before work; `sure` runs it again), the tasks
 * `task link` adds a pull request to, with it, the Issue `task new
 * --issue` is made for, and `task show`'s card tree. Undefined: none.
 * `fresh`: the commands that may refuse by a card's state or lane (`task
 * done`, `task drop`, the gate rule): when one is refused (`CardStateRefusal`)
 * the cards of the tasks it names are read again from GitHub and it is
 * judged once more (`executeJudged`), so the cache lagging behind GitHub
 * never refuses what GitHub allows.
 * `task plan` is not here: it would read every unread card of every task
 * (it shows 「カード未読」 instead).
 */
export function cardNeeds(command: TellCommand):
	| {
			readonly operation: string;
			readonly tasks?: readonly number[];
			readonly links?: readonly string[];
			readonly fresh?: true;
	  }
	| undefined {
	const tasksOf = (refs: readonly NodeRef[] | undefined) =>
		(refs ?? [])
			.filter((ref) => ref.startsWith("t"))
			.map((ref) => Number(ref.slice(1)));
	switch (command.verb) {
		case "task-gate-new":
			return {
				operation: "task gate new",
				tasks: tasksOf(command.before),
				fresh: true,
			};
		case "task-deps-set":
			return {
				operation: "task deps set",
				tasks: [
					...new Set(command.sets.flatMap((one) => [one.id, ...one.after])),
				],
				fresh: true,
			};
		case "task-after":
		case "task-before":
			return command.remove === true
				? undefined
				: {
						operation: command.verb.replace("-", " "),
						tasks: [command.id, ...tasksOf(command.refs)],
						fresh: true,
					};
		case "task-new":
			return command.issue === undefined
				? undefined
				: { operation: "task new", links: [command.issue] };
		case "task-link":
			// The pull request is read: one GitHub does not have, or not this
			// token's to read, is not attached.
			return {
				operation: "task link",
				tasks: [command.id],
				links: [command.url],
			};
		case "task-unlink":
			// Whether GitHub relates it to the Issue (then the sync would
			// attach it again): judged on a fresh reading.
			return {
				operation: "task unlink",
				tasks: [command.id],
				links: [command.url],
				fresh: true,
			};
		case "task-done":
		case "task-drop":
			return {
				operation: command.verb.replace("-", " "),
				tasks: [command.id],
				fresh: true,
			};
		case "task-show":
			return { operation: "task show", tasks: [command.id] };
		default:
			return undefined;
	}
}

/** A reference the command line checked (`command.ts`), as DevHub's store takes it. */
function stored(text: string): DevhubRef {
	const ref = secretRef(text);
	if (ref.scheme !== "devhub")
		throw new Error(`${text} は DevHub の保存先の参照ではありません。`);
	return ref;
}

/**
 * Whether `verb` is the person's alone: its card is for the person only
 * and acts (`VerbCard.class` `act`) — an Agent is refused it.
 */
function personActs(verb: string): boolean {
	if (!Object.hasOwn(VERB_CARDS, verb)) return false;
	const card = VERB_CARDS[verb as CardedVerb];
	const readers = card.for as readonly string[];
	return (
		card.class === "act" && readers.length === 1 && readers[0] === "person"
	);
}

/**
 * What becomes of draft `id` (docs/orchestrator.md, "Drafts"): shown once
 * its raiser's turn ends, its task's member is not running and the task
 * shows no other — `screened`, to a leader turn first. `byAgent`: an
 * agent raised it; one raised by no agent has no turn to wait for, nor
 * a raiser to amend it.
 */
function draftWords(
	id: number,
	origin: EscalationOrigin,
	screened: boolean,
	byAgent: boolean,
): string {
	// Where the screener sends it on: one level up from whoever raised it.
	const next = !screened
		? "マスターのボードに出ます"
		: origin === "member"
			? "スクリーナーが読み、リーダーかマスターが答えます"
			: "スクリーナーが読み、マスターにしか決められないものだけがマスターのボードに出ます (差し戻し、リーダーが決められるとされたものはリーダーに返ります)";
	if (!byAgent)
		return `タスクのメンバーが動いておらず、ほかのエスカレーションが出ていなければ、${next}。答えはリーダーに届き、リーダーが続きを決めます。`;
	return `下書きです。あなたの番が終わると${next}。それまでは escalation edit ${String(id)} --title <t> --body - で直せます。ほかの作業を続けてください (答えはリーダーに届きます)。`;
}

/**
 * Who asks a `pane` / `term` line, as the pane service tells callers apart:
 * an Agent, a program DevHub did not start (by its `--as` label), or else
 * the person — their own terminal in DevHub. No caller at all is DevHub's
 * own window acting for the person.
 */
export function paneCaller(
	caller: TellCaller | undefined,
	command: {
		readonly tty?: string;
		readonly stdin?: string;
		readonly cwd?: string;
	},
): PaneCaller {
	const actor: PaneActor =
		caller?.agentId !== undefined
			? { kind: "agent", agentId: caller.agentId }
			: caller?.paneless === true
				? { kind: "external", label: caller.label ?? OUTSIDE_LABEL }
				: { kind: "person" };
	return {
		actor,
		...(caller?.machine === undefined ? {} : { machine: caller.machine }),
		...(caller?.workspaceId === undefined
			? {}
			: { workspaceId: caller.workspaceId }),
		// A pane DevHub did not start is not one of its terminal's panes.
		...(command.tty === undefined || caller?.paneless === true
			? {}
			: { selfTty: command.tty }),
		...(command.stdin === undefined ? {} : { stdin: command.stdin }),
		...(command.cwd === undefined ? {} : { cwd: command.cwd }),
		...(caller?.gone === undefined ? {} : { gone: caller.gone }),
	};
}

/** What a switch of profile did with the conversation, in the answer's words. */
function switchedConversation(
	conversation: TellSwitchedProfile["conversation"],
): string {
	switch (conversation) {
		case "carried":
			return "。同じ会話を新しいプロファイルで続けている";
		case "none":
			return "。まだ会話がなかったので、新しい会話として始まった";
		case "acp":
			return "。会話は ACP の session/resume で引き継ぐ。CLI がそれに対応していなければ引き継げず、新しい会話として始まり、会話の中にそう出る";
		case "unfollowed":
			return "。DevHub はこの CLI の会話を引き継げないため、前の会話は引き継がれず、新しい会話として始まった";
	}
}
