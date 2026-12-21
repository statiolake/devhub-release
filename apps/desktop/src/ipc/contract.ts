/**
 * The one contract between the App Shell page and the main process.
 *
 * The page never touches Electron's IPC directly: the preload exposes exactly
 * the calls below as `window.devhub`, and every one of them is a request the
 * main process answers or an error it throws. There is no second style.
 *
 * This is the Tauri app's command surface with the transport swapped: what was
 * `invoke("dispatch_app_intent", …)` is `devhub.dispatch(intent)`, and what was
 * `listen("app://snapshot-changed", …)` is `devhub.onSnapshot(…)`. The payloads
 * are unchanged, so the App Shell components are the same components.
 */

import type { EditorCommandWire } from "./extensionBroker.js";
import type {
	ChildIdentity,
	LayoutRect,
	LayoutState,
	TreeEntry,
} from "../model/windowLayout.js";
import type { PageKind, WorkspaceLayout } from "../model/layoutTree.js";
import type { ResumeObstacle } from "../model/resumeObstacle.js";
import type { IssueContext } from "../model/issueReferences.js";
import type { IssueReference } from "../model/github.js";
import type { BrowserOpener } from "../model/fileOpeners.js";
import type { FallbackEncoding, TextEncoding } from "../model/textEncoding.js";
import type { LessonFailure } from "../model/leaderMemory.js";
import type { GroupEntry } from "../model/group.js";
import type {
	CardsUnread,
	TaskState,
	TaskStateKind,
} from "../model/taskState.js";
import type { EscalationKind } from "../model/escalations.js";
import type { EditorTheme } from "../model/themes/monacoTheme.js";
import type { EditorMode } from "../model/keybindings.js";
import type { PagePlaceName } from "../model/pagePlaces.js";
import type { AgentFailureRemedy } from "../model/agentFailureNotice.js";
import type { TransferWay } from "../model/fileTreeCommands.js";
import type { FileTreeCommandsWire } from "./extensionManifest.js";
import type { LineAnswer } from "../model/commandLine.js";
import type { FileValues, SettingDeclaration } from "../model/settingLayers.js";
import type { ExtensionHostStateWire } from "./extensionHost.js";
import type { ShellPalette } from "./palette.js";
import type { DevhubTerminalApi } from "./terminal.js";
import type {
	ConversationApi,
	EmbedFileWire,
	FileRange,
} from "./conversation.js";
import type { VoiceApi, VoiceConsentWire } from "./voice.js";
import type { ConversationEvent } from "../model/conversation.js";
import type { TrustAnswerWire, TrustReviewWire } from "./trust.js";
import type { CookieSiteRow, ImportChoice } from "../model/cookieSites.js";
import type {
	AgentAccessChangeWire,
	AgentLaunchWire,
	AgentProfiles,
	AgentStatusWire,
	AppAppearance,
	AppError,
	AppIntent,
	AppOutcome,
	AppSnapshot,
	ConfirmationPurposeWire,
	ReplayWire,
} from "./appShell.js";

/** One place work can happen: a repository itself, or one of its worktrees. */
export interface IssueWorktree {
	readonly path: string;
	/** What is checked out there, so two worktrees can be told apart. */
	readonly branch?: string;
	/** The repository itself, rather than one of its worktrees. */
	readonly isMainWorktree: boolean;
}

/**
 * A folder, and the machine it is on.
 *
 * The shape `requestedLocation` already takes, so a place that crossed the wire
 * becomes a `WorkspaceLocation` — and therefore a `Runtime` — without anything
 * in between having to ask which machine it was. A bare path would be the same
 * question asked again at every step, with a different answer each time
 * somebody forgot.
 */
export type WorkspacePlaceWire =
	| { readonly kind: "local"; readonly path: string }
	| { readonly kind: "ssh"; readonly host: string; readonly path: string };

/** A place as a person reads it: `host:path` when the machine is not this one. */
export function placeLabel(place: WorkspacePlaceWire): string {
	return place.kind === "ssh" ? `${place.host}:${place.path}` : place.path;
}

/**
 * One clone of the repository an Issue lives in, with everywhere it is checked
 * out.
 *
 * A repository and its worktrees used to arrive as a flat list of equals, and
 * the flow asked about them in two goes: which of these, then worktree or not.
 * That reads as two questions and is really one — worktrees of one repository
 * are not *different repositories*, they are the same repository in several
 * places, and asking somebody to pick one and then asking whether they wanted a
 * different one is asking twice.
 *
 * So the grouping happens where the facts are. The identity is the main
 * worktree's path, which is what git itself answers with, so two directories
 * are the same repository exactly when git says they are.
 */
export interface IssueRepository {
	/**
	 * The repository's own directory, and its identity — with the machine it is
	 * on, because a path alone is not one.
	 *
	 * Two hosts can both have `/srv/app`, and a flow that carried only the path
	 * would run git on this Mac against a directory on somebody's server and be
	 * told it is not a repository. So every step after this one carries the
	 * place, and the worktree it makes is a place on the same machine by
	 * construction.
	 */
	readonly place: WorkspacePlaceWire;
	/** Everywhere it is checked out, the repository itself first. */
	readonly worktrees: readonly IssueWorktree[];
}

/**
 * Who GitHub says this machine is, or why DevHub cannot say.
 *
 * Two answers and no default. A page that guessed an owner would clone
 * somebody else's repository under a name the person recognised, which is the
 * worst way to be wrong, so not knowing is carried as a reason to show.
 */
export type GitHubLoginWire =
	| { readonly kind: "login"; readonly login: string }
	| { readonly kind: "unknown"; readonly reason: string };

/** One thing DevHub can say to an agent, and what makes it say it. */
export interface AgentActionWire {
	readonly id: string;
	readonly displayName: string;
	/**
	 * What fires it. The Issue flow offers every `issue` action as a choice;
	 * every other trigger is a Smart Button's, drawn on an Agent's pane while
	 * its condition holds (`smartButtonTriggers` in `model/agentActions.ts`).
	 */
	readonly trigger: AgentActionTriggerWire;
	/**
	 * Whether it is drawn as a Smart Button when its trigger holds. Always false
	 * for an Issue action. The Agent actions sheet lists it either way.
	 */
	readonly button: boolean;
}

export type AgentActionTriggerWire =
	| "issue"
	| "commit"
	| "push"
	| "pull_request"
	| "draft_pull_request"
	| "unresolved_review_comments"
	| "ci_failing"
	| "always";

/**
 * The branch an Issue or a pull request already has, and what can be done with
 * it in one particular clone.
 *
 * Read in one call because the four facts are one question — *is there a branch
 * for this, and can this checkout have it?* — and each is worthless without the
 * others: a name with nowhere to fetch it from is a row that can only fail, and
 * a name already checked out somewhere is a different offer entirely.
 *
 * Everything absent is the ordinary case: an Issue nobody has started, whose
 * branch DevHub is about to invent.
 */
export interface AssignmentBranchWire {
	/** The branch that exists for it: a pull request's head, an Issue's link. */
	readonly branch?: string;
	/**
	 * Where the branch lives, when that is not the repository being worked in —
	 * `alice/widget` for a pull request out of a fork.
	 *
	 * Present *and* `reachable` false is the case worth saying out loud: the
	 * branch exists, and not anywhere this clone can see.
	 */
	readonly fork?: string;
	/** The branch is here, or on a remote this clone has, so it can be had. */
	readonly reachable: boolean;
	/** Where it is already checked out, when it is. Opening that is the offer. */
	readonly checkedOutAt?: string;
	/**
	 * A pull request's state, when GitHub said: a merged or closed one whose
	 * head is gone is stopped before the branch question with that reason.
	 */
	readonly pullRequestState?: "open" | "closed" | "merged";
}

/**
 * Where an Issue is to be worked on: the clone, and the branch that decides
 * which folder of it.
 *
 * The first half of assigning an Issue, and only the folder work: DevHub makes
 * the worktree, or finds the one the branch is already in, or takes the clone
 * as it stands, and answers with that folder. Nothing is opened. The agent
 * question is asked about the folder by its path — its earlier sessions are
 * read there — and the folder becomes a Workspace only when an agent is chosen
 * for it, so the question keeps the keyboard and no editor starts behind it.
 */
export interface IssueFolderRequest {
	readonly issueUrl: string;
	/** The clone to work in, and the machine it is on. */
	readonly place: WorkspacePlaceWire;
	/**
	 * The branch whose worktree to open, made if it is not there yet. Absent
	 * means the clone's own folder, on whatever branch it is on.
	 */
	readonly branch?: string;
	/**
	 * Check `branch` out in the clone's own folder instead of a worktree —
	 * made from the default branch if need be, refused if the folder has
	 * uncommitted changes. Ignored without `branch`.
	 */
	readonly inRoot?: boolean;
	/**
	 * Start the branch from the `origin` already on disk, the fetch having
	 * failed and the person having been asked and said to go on.
	 *
	 * Absent means no, which is what every first attempt sends: a stale base is
	 * only ever used deliberately.
	 */
	readonly allowStaleBase?: boolean;
	/**
	 * The fetch the flow began with (`fetchForAssignment`), handed on so that
	 * `origin` is not fetched a second time: `fetched` reads the refs as
	 * current, `on-disk` reads them as they are. Absent, the folder step
	 * fetches first itself, as the command line's does.
	 */
	readonly origin?: OriginFetchWire;
}

/**
 * What became of the fetch an Issue assignment starts with: `origin` fetched
 * just now, or the copy on this machine taken as it is — the fetch failed and
 * the person said to go on, or there is no `origin`.
 */
export type OriginFetchWire = "fetched" | "on-disk";

/**
 * The second half: open the folder as the selected Workspace, start an agent
 * in it, and tell it about the Issue — one act, taken once the agent is chosen.
 */
export type IssueAssignment = IssueEditorOnly | IssueAgentAssignment;

/** Fields both ways of assigning share. */
interface IssueAssignmentBase {
	readonly issueUrl: string;
	/** The folder `prepareIssueFolder` answered with, on its machine. */
	readonly place: WorkspacePlaceWire;
}

/** "Just open the editor": open the folder as the selected Workspace, no agent. */
export interface IssueEditorOnly extends IssueAssignmentBase {
	readonly editorOnly: true;
}

export interface IssueAgentAssignment extends IssueAssignmentBase {
	readonly editorOnly?: false;
	readonly profileId: string;
	/**
	 * Which action to start the agent with, from `agent_actions`.
	 *
	 * Absent when there are none configured, which is a person who has decided
	 * DevHub should start the agent and say nothing.
	 */
	readonly actionId?: string;
	/**
	 * The name to give the agent as it starts, as Rename… would: kept with
	 * its session and shown wherever a given name is. Absent keeps DevHub's
	 * own label. Only `devhub --tell issue assign --name` gives one; the
	 * Assign Issue sheet does not ask.
	 */
	readonly name?: string;
	/**
	 * An earlier session of the profile's CLI in that folder, which
	 * the agent goes on with and is then told about the Issue. Absent starts
	 * afresh.
	 */
	readonly resume?: string;
}

/**
 * What one workspace is working on: the branch, and the Issue it is about.
 *
 * A separate projection from the snapshot, on its own clock, because it is the
 * only thing in the window that is *observed* rather than decided — a branch
 * changes because somebody ran git, and an Issue closes because somebody
 * clicked a button on another continent. Folding it into the snapshot would
 * make every poll a revision of the whole application state.
 */
export interface WorkspaceRepositoryWire {
	readonly workspaceId: string;
	/** What is checked out, or nothing when the workspace is not a repository. */
	readonly branch?: string;
	/**
	 * The branch is checked out but nothing has been committed to it yet.
	 *
	 * A repository made on GitHub a minute ago and cloned. `branch` is set — git
	 * has a branch in mind and says so — but there is no commit under it, and
	 * every question about what is *in* the repository has no answer rather than
	 * a boring one. The row says so instead of showing a branch that looks like
	 * every other branch, because the two are not the same thing to a person
	 * deciding whether to cut a worktree from it.
	 */
	readonly unborn?: boolean;
	/**
	 * The repository this workspace belongs to: its main worktree's path.
	 *
	 * The identity git itself answers with, and the only honest way to tell that
	 * two open workspaces are the same repository in two places. The Sidebar
	 * sorts by it — worktrees under the repository they came from — because a
	 * flat list in the order folders happened to be opened puts a worktree three
	 * rows from the repository it is a worktree of.
	 */
	readonly mainWorktree?: string;
	/**
	 * The root of the checkout this workspace sits in.
	 *
	 * Equal to `mainWorktree` for the repository itself, different for one of its
	 * worktrees — the pair is what says which of the two a row is. The workspace's
	 * own path is neither when somebody opens a subdirectory, which is why this is
	 * a field rather than a comparison against the row's root: doing that made
	 * `repo/packages/app` read as a worktree of `repo`, drawn with a worktree's
	 * mark and offered a button that would have deleted the checkout around it.
	 */
	readonly worktree?: string;
	/**
	 * The repository's page, for a workspace whose `origin` is on GitHub.
	 *
	 * Only GitHub: a URL is built from a remote, and github.com is the only host
	 * DevHub knows the shape of. A remote it cannot build a page for has nothing
	 * here rather than a guess that leads somewhere wrong.
	 */
	readonly repositoryUrl?: string;
	/**
	 * Where this workspace's Issues and pull requests are numbered, for a
	 * workspace whose `origin` is on GitHub: `upstream` in a fork, else
	 * `origin` — the repository `issue` and `pullRequest` are read from.
	 *
	 * What a bare `#128` in a GUI Agent's conversation links to. Absent, it is
	 * not a link: a number without a repository names nothing.
	 */
	readonly issueRepository?: {
		readonly owner: string;
		readonly repository: string;
	};
	/**
	 * Work here that removing the folder would destroy, as of the last look.
	 *
	 * Tracked changes and untracked files alike. Absent when DevHub could not
	 * tell, which is not the same as clean.
	 *
	 * It decides whether removing the worktree is *asked about*, and never
	 * whether the removal is safe: it is a poll up to a minute old, so a removal
	 * DevHub believes is safe still goes to git without `--force` and git's
	 * refusal is the authority. Absent is treated as dirty — the question is the
	 * safe branch, and DevHub not knowing is not a reason to skip it.
	 */
	readonly dirty?: boolean;
	/**
	 * Commits here that the branch's upstream does not have.
	 *
	 * `0` when the branch is level with what it tracks, and absent when there is
	 * nothing to compare against — a branch nobody has pushed, or a repository
	 * with no remotes. Absent is not zero: "there is nothing to push" and "there
	 * is nowhere to push it" are different answers, and only one of them means a
	 * push would help.
	 */
	readonly ahead?: number;
	/**
	 * What `origin` calls its default branch, when the clone knows.
	 *
	 * Absent means not knowing, and the shortcut that reads it stays quiet then:
	 * it is how "this branch is the trunk" is decided, and offering to open a
	 * pull request from the trunk is a button with nothing to do.
	 */
	readonly defaultBranch?: string;
	readonly issue?: {
		readonly url: string;
		readonly number: number;
		readonly title: string;
		readonly state: "open" | "closed";
		/** Projects (v2) boards and Status lanes the Issue is on. */
		readonly projects?: readonly {
			readonly project: string;
			readonly status?: string;
			readonly color?: string;
		}[];
		/** The token cannot read Projects (`read:project` missing). */
		readonly projectsUnreadable?: boolean;
	};
	/**
	 * The pull request out from the checked-out branch.
	 *
	 * Found by asking the branch what is out from it, not by reading closing
	 * keywords out of open pull request bodies — so it is here for a branch that
	 * names no Issue at all, and it is here after the pull request is merged or
	 * closed. Where a branch has more than one, it is the live one, and the most
	 * recently updated of those.
	 */
	readonly pullRequest?: {
		readonly number: number;
		readonly url: string;
		readonly title: string;
		readonly state: "open" | "draft" | "closed" | "merged";
		/**
		 * Its review conversations nobody has resolved. `uncounted` is how many
		 * threads were past the page the count was read from — nought unless the
		 * pull request has more than a hundred — so a count that is only a lower
		 * bound is never drawn as the whole of it.
		 */
		readonly conversations: {
			readonly unresolved: number;
			readonly uncounted: number;
		};
		/** GitHub's review decision; absent when it has none. */
		readonly review?: "approved" | "changes_requested" | "review_required";
		/**
		 * What its CI says about its head commit: GitHub's own verdict, and how
		 * many of `total` checks are failing and how many have not finished.
		 * Absent when nothing has reported on that commit.
		 */
		readonly checks?: {
			readonly state: "passing" | "failing" | "pending";
			readonly total: number;
			readonly failing: number;
			readonly pending: number;
		};
	};
	/**
	 * Why this row cannot say what the workspace is working on.
	 *
	 * A branch called `feature/128-…` is a workspace that *is* about Issue 128
	 * whether or not GitHub answered. Without this the row looked exactly like a
	 * branch that names no Issue at all, and the reason — a number that is
	 * really a pull request, a private repository, a token without the scope,
	 * a rate limit — was one line at the foot of the whole Sidebar, attached to
	 * nothing. Two different facts drawn identically, with the explanation kept
	 * somewhere else, is how "it just does not link" becomes unanswerable.
	 *
	 * One field rather than one per failing step, because the row is asking a
	 * single question — *what is this working on?* — and every way of failing to
	 * answer it produces the same blank. A second channel for the failures that
	 * happen before an Issue number is known would be a second way of saying the
	 * one thing, and the two would drift: git refusing to run, an `origin` that
	 * is not a GitHub repository, and GitHub declining to answer all leave the
	 * person looking at the same empty line, and all of them belong here.
	 *
	 * `number` is present only when the branch actually named an Issue — the
	 * failures upstream of that (no git, no repository, a remote DevHub cannot
	 * resolve) know there is a question but not which one.
	 *
	 * It is never present alongside `issue`: what was last known outranks a look
	 * that failed, which is the same rule `diagnostic` follows. So this appears
	 * only when there is nothing known to show instead, and it is replaced the
	 * moment a later look succeeds.
	 */
	/**
	 * DevHub knows which Issue this is and has not heard back yet.
	 *
	 * The third answer to "what is this working on?", and it needs to exist
	 * because the branch is now read on a much faster clock than GitHub is
	 * asked. A branch you have just switched to appears at once; for the second
	 * or two before GitHub answers, the row would otherwise look like a branch
	 * that is about no Issue — the same blank that used to hide every failure,
	 * arriving now on every successful switch.
	 *
	 * Never present alongside `issue` or `unavailable`: those are answers, and
	 * this is the state of having none yet.
	 */
	readonly pending?: {
		readonly number: number;
	};
	readonly unavailable?: {
		/** The Issue the branch named, when the branch got far enough to name one. */
		readonly number?: number;
		/** GitHub's own words, git's own words, or DevHub's about not having asked. */
		readonly reason: string;
	};
}

/**
 * How much of each CLI's rate limits is used, as DevHub's background reader
 * and its GUI Agents last reported them. One entry per CLI with plan limits,
 * always; `windows` absent means nothing has reported one yet — not that
 * nothing is used. One window per
 * limit the CLI keeps (`5-hour`, `7-day`, …), in the order first reported.
 * See `main/shell/usageLimits.ts`.
 */
export interface UsageLimitsWire {
	readonly clis: readonly {
		readonly cli: "claude" | "codex";
		readonly windows?: readonly {
			/** Which window, in words: a label, never read for its length. */
			readonly window: string;
			/** How long the window is, in minutes; absent when the CLI does not say. */
			readonly durationMinutes?: number;
			/** 0–100. */
			readonly usedPercent?: number;
			/** Epoch milliseconds. */
			readonly resetsAt?: number;
		}[];
		/**
		 * What DevHub's own reader of the account last said besides windows:
		 * the sign-in has no plan limits (an API key, Bedrock), or the CLI's
		 * command is not on this Mac, so it cannot be asked.
		 */
		readonly note?: UsageNoteWire;
		/** Claude's extra usage this month, as its usage endpoint last said it. */
		readonly extraUsage?: ExtraUsageWire;
		/** Claude only, while `[claude] api_switch` is on: the Usage popup's API part (`main/agent/apiUsageLine.ts`). */
		readonly api?: ApiUsageLineWire;
		/**
		 * When this CLI's limits were last read, and by what: DevHub's own
		 * reader of the account, or a GUI Agent's rate-limit report that moved
		 * the readout. The one freshness of the readout, whichever source it
		 * came from. Absent: nothing has read them yet.
		 */
		readonly read?: {
			/** Epoch ms. */
			readonly at: number;
			readonly by: "reader" | "agent";
		};
		/**
		 * DevHub's reader's latest attempt, when that gave no reading: when it
		 * was (epoch ms), and why, in words. Absent once the reader reads again.
		 */
		readonly problem?: { readonly at: number; readonly text: string };
	}[];
}

export type UsageNoteWire = "no_plan_limits" | "cli_not_found";

/**
 * How to put a missing key in DevHub's secret store: the command for this
 * platform, with the secret name `[claude]` names. Never the key.
 */
export interface RegisterKeyWire {
	readonly command: string;
	/** The command reads the key from stdin: paste it, then Enter and Ctrl-D. */
	readonly stdin?: boolean;
	/** Where the key is made: "Console > Settings > API keys". */
	readonly console: string;
	readonly consoleUrl: string;
	/**
	 * The line to add under `[claude]` of the settings when `api_keys` names
	 * no key yet: without it the stored key is not used.
	 */
	readonly setting?: string;
}

/**
 * The API part of the Usage popup's Claude section, by the hard monthly limit
 * `[claude] api_monthly_limit_usd` (`docs/claude-billing.md`). Sent only while
 * `[claude] api_switch` is on. Figures and fixed words only, never a key.
 */
export type ApiUsageLineWire =
	/** No API key is registered: how to add one. */
	| { readonly kind: "no-api-key"; readonly register: RegisterKeyWire }
	/** The limit is $0, a limit reached: DevHub never runs Claude on the API. */
	| { readonly kind: "limit-zero" }
	/**
	 * The API refused a request for want of credit (at `at`): unusable until
	 * the month rolls over, a request succeeds again, or the re-check time.
	 */
	| { readonly kind: "credit-exhausted"; readonly at: number }
	/**
	 * DevHub's tracked spend this month against the limit: only DevHub's own
	 * use of the key, so an estimate (drawn hatched, `~`).
	 */
	| {
			readonly kind: "spend";
			readonly spendUsd: number;
			readonly limitUsd: number;
	  };

/**
 * A Pro or Max plan's extra usage ("usage credits") this month, from Claude's
 * usage endpoint (`GET /api/oauth/usage`'s `extra_usage`, through the CLI's
 * `get_usage`): Anthropic's own figures, not DevHub's estimate. Amounts in
 * minor units of `currency` (cents for USD).
 */
export interface ExtraUsageWire {
	/** false while extra usage cannot cover sends (off, out of balance, at the limit). */
	readonly enabled: boolean;
	/** The monthly spend limit; absent: none set, or not said. */
	readonly monthlyLimit?: number;
	readonly used?: number;
	/** 0–100, as the endpoint says it. */
	readonly utilization?: number;
	readonly currency?: string;
	/** When it was read (epoch ms). */
	readonly readAt: number;
}

export interface RepositoryStatusWire {
	readonly sequence: number;
	readonly workspaces: readonly WorkspaceRepositoryWire[];
	/**
	 * Why the last look was incomplete, if it was.
	 *
	 * It travels *beside* what is still known rather than replacing it: a
	 * network that dropped must not read as an Issue that closed. It is gone
	 * when a later round succeeds, and by no other rule.
	 */
	readonly diagnostic?: string;
}

/** One subject that breaks the invariant, as the board carries it. */
export interface NeedsActionWire {
	/** An open task, an Issue or a pull request item, or a managed agent. */
	readonly kind: "task" | "issue" | "pr" | "agent" | "plan";
	/** `task <id>`, `item <url>` or `agent <id>`. */
	readonly key: string;
	/** The dispatcher's subject: `task 12`, `item owner/repo#N`, `agent <id>`. */
	readonly subject: string;
	/** Its words, as its change line says them (without the `[type]`). */
	readonly line: string;
	/** The clause it fails: `no_agent`, `idle`, `no_task`. */
	readonly clause: string;
	/** Since when it has needed action (ms since the epoch). */
	readonly since: number;
}

/** An agent's standing for its row: see `OrchestratorBoardWire.agentStates`. */
export interface AgentOrchestrationWire {
	/** The open task it is bound to. */
	readonly task?: {
		readonly id: number;
		readonly title: string;
		readonly state: TaskStateKind;
		/** 処理中 held for a run slot (`TaskWire.queued`). */
		readonly queued?: true;
	};
	/**
	 * Needs action — its task's clause (`idle`, `no_agent`), or its own
	 * (`no_task`, a managed agent bound to no open task).
	 */
	readonly needsAction?: string;
	/**
	 * The orchestrator answers for it (bound to an open task, or managed):
	 * its pane shows the direct-talk banner.
	 */
	readonly orchestrated?: true;
	/**
	 * Direct talk: the person talks with it themselves, and the
	 * orchestrator may not cut in (`OrchestratorService.setDirectTalk`).
	 */
	readonly direct?: true;
}

/** One question to the person, and their answer. See `model/escalations.ts`. */
export interface EscalationWire {
	/** Its number (`!N`): one count for every escalation. */
	readonly id: number;
	/**
	 * The task it is on: always one. What names no task (DevHub itself, an
	 * agent on none) is on a tracking task made for it (`Task.tracking`).
	 */
	readonly taskId: number;
	readonly title: string;
	/**
	 * `draft`: an agent's raise not shown yet (it is shown once its raiser
	 * stops, its task's member is not running and the task has no other);
	 * `screening`: a member's escalation waiting for the screener, then the leader's screening
	 * turn. Neither is on the board.
	 */
	readonly state: "draft" | "screening" | "open" | "answered" | "withdrawn";
	/**
	 * The screener's verdict on a member's (`model/screener.ts`): back to
	 * its raiser, to the person, to the leader, or `failed` (it gave none,
	 * `reason` why: the leader screened it); `refused`: why DevHub could
	 * not carry out a `master`.
	 */
	readonly screener?: {
		readonly verdict: "return" | "master" | "leader" | "failed";
		readonly reason: string;
		readonly at: number;
		readonly refused?: string;
	};
	/** The task's agent it is from and the answer is for: the one pill it shows. */
	readonly agentId?: string;
	/** What "yes" does (`model/escalationRules.ts`). */
	readonly recommendation?: {
		readonly text: string;
		readonly option?: string;
		readonly reversible: boolean;
		readonly undo?: string;
	};
	readonly question: {
		readonly markdown: string;
		/** ms since the epoch. */
		readonly at: number;
		readonly options?: readonly string[];
	};
	/**
	 * Raised with `--no-visual-appropriate`: its raiser judged that no
	 * screenshot or diagram could help explain it (`model/escalationVisuals.ts`).
	 */
	readonly noVisualAppropriate?: true;
	readonly answer?: {
		readonly markdown: string;
		readonly at: number;
		readonly option?: string;
		/**
		 * Answered by DevHub (its handler or router) for the person, not by
		 * them (`escalation answer`): who, why, the decision it rests on and
		 * the undo. Drawn as 「DevHub (リーダー) が回答」, for the person to reverse.
		 */
		readonly by?: {
			readonly kind: "handler" | "router";
			readonly agentId: string;
			readonly reason: string;
			readonly decision?: string;
			readonly undo?: string;
		};
	};
	readonly withdrawn?: {
		readonly at: number;
		readonly note?: string;
	};
	readonly links: readonly string[];
	/** What a link is, in a line (`--link URL=LABEL`), by the link. */
	readonly linkLabels?: Readonly<Record<string, string>>;
	/**
	 * What it was raised in, as DevHub recorded it: the event or state kinds
	 * of the delivery (`gate.check`, `task.notice`), or `router` /
	 * `unknown`; their words; the fork; whether in a state's follow-up.
	 */
	readonly cause?: {
		readonly kinds: readonly string[];
		readonly words: string;
		readonly fork?: string;
		readonly followUp?: true;
	};
	/** Who raised it: a task's member, the leader (or an outside caller), DevHub. */
	readonly origin: "member" | "leader" | "devhub";
	/**
	 * What DevHub does by rule on its answer (`model/escalations.ts`,
	 * `KIND_CARDS`): `question` (nothing), `approval`, `done`,
	 * `suppress_event`, `usage_limit`, `browser_handover`.
	 */
	readonly kind: EscalationKind;
	/** What DevHub raised it on (its condition's kind and marks), when DevHub did. */
	readonly subject?: string;
	/** An `approval`'s workflow step. */
	readonly step?: string;
	/** What DevHub noticed when it took it (`Escalation.checks`). */
	readonly checks?: readonly string[];
	/** A `suppress_event`'s event and the pull request it is about (its card key). */
	readonly suppress?: { readonly event: string; readonly subject: string };
	readonly createdAt: number;
}

/** A predecessor of a task in the plan: a task or a gate. */
export interface PlanNodeWire {
	/** `t7`, `g3`. */
	readonly ref: string;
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

/** A task's place in the plan (`model/plan.ts`). */
export interface TaskPlanWire {
	readonly state: "runnable" | "waiting" | "done";
	/**
	 * Its priority (`model/priority.ts`): unique among the open tasks,
	 * higher first; absent on a done task.
	 */
	readonly priority?: number;
	/**
	 * Its state, by the one function (`taskStateOf`, `model/taskState.ts`):
	 * 処理中, 直接会話中, 確認中, 回答待ち, 待機, 放置 (完了 for a done task, not drawn).
	 * What every view says; total: a task nothing holds is 放置, which the
	 * loop's pass takes out. No state says a task waits for a slot.
	 */
	readonly place?: TaskState;
	/** Its predecessors. */
	readonly after: readonly PlanNodeWire[];
	/** Its successors, by ref. */
	readonly before: readonly string[];
	readonly estimate?: "S" | "M" | "L";
	readonly scope?: readonly string[];
	/** Its own deadline, with the denominators frozen when it was set. */
	readonly deadline?: {
		readonly at: number;
		readonly setAt: number;
		readonly weight0: number;
	};
	/** The earliest of its own deadline and those derived from after it. */
	readonly latestFinish?: { readonly at: number; readonly from: number };
	/** The worst of what the plan says of it now. */
	readonly risk?: "overdue" | "late" | "behind" | "scope_conflict";
	/** Gates before it that wait only on its own work, and so hold nothing. */
	readonly voidGates?: readonly number[];
}

/** A gate condition's Issue or pull request, as last read. */
export interface GateItemWire {
	readonly url: string;
	readonly kind: "issue" | "pr";
	readonly title?: string;
	readonly state: "open" | "closed" | "merged";
}

/** A gate of the plan, as `task plan` and the board carry it. */
export interface GateWire {
	readonly id: number;
	readonly ref: string;
	/** A met gate is deleted from the plan: there is no "met" one to carry. */
	readonly state: "waiting" | "open";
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
		 * Its Issue or pull request, as DevHub last read it (`ItemFacts`):
		 * the popover names it by its title. Absent: not such a condition, or
		 * not read yet.
		 */
		readonly item?: GateItemWire;
		/**
		 * A `cmd:` condition whose last run did not meet the gate: when, and
		 * why (`commandRunWords`: not found, an exit code, past its time,
		 * never ran). Absent: not run yet, or not such a condition.
		 */
		readonly unmet?: { readonly at: number; readonly words: string };
	}[];
	/** Who satisfies it. */
	readonly by: string;
	/** Its satisfier is the person. */
	readonly byPerson?: true;
	readonly note?: string;
	/** When it is expected to be met, once armed. */
	readonly expectAt?: number;
	readonly after: readonly string[];
	readonly before: readonly string[];
	/** Past its expected time, with work waiting on it. */
	readonly stalled?: true;
	/**
	 * A gate DevHub cannot check (an `external:` condition): how often the
	 * review asks about it, its last "still not" (`task gate wait`) and when
	 * its next check is due (while it is armed).
	 */
	readonly check?: {
		readonly everyMs: number;
		readonly lastAt?: number;
		readonly lastNote?: string;
		readonly nextAt?: number;
	};
}

/** A link of a terminal's output: a file its text names, or a web page. */
export type TerminalLinkWire =
	| {
			readonly kind: "file";
			readonly path: string;
			readonly range?: FileRange;
	  }
	| { readonly kind: "url"; readonly url: string };

/**
 * Where a link came from, as its page knows it (`openLink`): the Workspace
 * it is about (a task's, a row's, a terminal's), the Agent it came from, the
 * Workspace whose region (its page host, its terminal, its Editor) it was
 * clicked in — at least one. Main resolves its Workspace from this
 * (`linkWorkspace` in `main/shell/linkRoute.ts`, `docs/browser.md`); the
 * Agent is shown beside it when it is open there.
 */
export interface LinkTarget {
	readonly workspaceId?: string;
	readonly agentId?: string;
	readonly page?: string;
}

/** An agent bound to a task, as the board names it. */
/**
 * A task's ended agent's conversation (`readEndedConversation`): its events,
 * folded as a live one's are, or why DevHub cannot read it without its CLI.
 */
export type EndedConversationWire =
	| {
			readonly kind: "events";
			readonly events: readonly ConversationEvent[];
	  }
	| { readonly kind: "unreadable"; readonly why: string };

export interface TaskAgentWire {
	readonly agentId: string;
	readonly name: string;
	/** Open in the window now. */
	readonly live: boolean;
	/** Its Sidebar status, while it is open. */
	readonly status?: string;
	readonly workspaceId?: string;
	readonly workspaceLabel?: string;
	/**
	 * Stopped, with a Claude or Codex session to go on with, and nothing
	 * known in the way of going on with it (`obstacle`).
	 */
	readonly resumable: boolean;
	/**
	 * It has a session to go on with, and this is in the way: read by main
	 * once per board refresh (`model/resumeObstacle.ts`). Said where the
	 * agent is named, by `obstacleSaid`.
	 */
	readonly obstacle?: ResumeObstacle;
	readonly stoppedAt?: number;
	readonly profileId?: string;
	readonly kind?: string;
	/** The model it ran on over its profile's own (`model/agentModel.ts`). */
	readonly model?: string;
	/**
	 * The model and effort it runs on, as its conversation's pickers say
	 * them (`sessionRuns` in `model/conversation.ts`); stopped, what it last
	 * ran on. Of a terminal Agent only a model it was started on by name is
	 * known. Absent parts are not known, or the CLI has no such notion.
	 */
	readonly runs?: { readonly model?: string; readonly effort?: string };
	readonly machine?: string;
	readonly folder?: string;
	readonly branch?: string;
	/** The CLI session it last ran. */
	readonly session?: string;
	/** The person talks with it directly, since then (`TaskAgent.directTalk`). */
	readonly directTalk?: number;
}

/** A task, as the board and `--tell` carry it. See `model/tasks.ts`. */
export interface TaskPullWire {
	readonly url: string;
	/** Its card class as last read (closed, workable). */
	readonly cardClass?: CardClassWire;
	/** `owner/name`. */
	readonly repo: string;
	readonly number: number;
	readonly title?: string;
	readonly state?: "open" | "draft" | "closed" | "merged";
	readonly checks?: "passing" | "failing" | "pending";
	/**
	 * Its `ci_failing` is muted (`Task.suppressed`) until read false once:
	 * by the person's 「通知を止めてよい」 (`!N`), or a mute stored by a trouble
	 * report's former 「既知: 通知しない」 (`trouble N`), named.
	 */
	readonly ciMuted?: { readonly by: string };
	readonly additions?: number;
	readonly deletions?: number;
	/**
	 * Where it is to merge, when read: the branch, and the repository
	 * (`owner/name`) only when its head is in another one (a fork's).
	 */
	readonly base?: { readonly branch: string; readonly repo?: string };
}

/** A task's linked Issue, as its row shows it. */
export type CardClassWire = "closed" | "workable";

export interface TaskIssueWire {
	readonly url: string;
	/** Its card class as last read. */
	readonly cardClass?: CardClassWire;
	/** `owner/name`. */
	readonly repo: string;
	readonly number: number;
	readonly title?: string;
	readonly state?: "open" | "closed";
	/** Why it closed, when GitHub says: completed, not planned, duplicate. */
	readonly reason?: "completed" | "not_planned" | "duplicate";
	readonly assignees?: readonly string[];
	/** Its lane on each registered Project it is on (`ほぼ完了`); none: unset. */
	readonly lanes?: readonly string[];
}

/** Who receives the master's words about a task: its member, or the leader when it has none. */
export type WordsRecipient = "member" | "leader";

export interface TaskWire {
	readonly workflow?: {
		readonly project: string;
		readonly status: "matched" | "unmatched" | "unread" | "ambiguous";
		readonly name?: string;
		readonly work?: string;
		readonly instruction?: string;
		/**
		 * How the task is done in the state (its `done`): `confirm` — `task
		 * done` asks the master's 「完了」; `self` — `task done` closes it at
		 * once; `auto` — DevHub closes it by rule. Absent: `task done` is
		 * refused there.
		 */
		readonly done?: "confirm" | "self" | "auto";
		readonly candidates?: readonly string[];
		/**
		 * `unread` only: why — a fact it needs is being read from GitHub, the
		 * read failed (GitHub's words), or the rate limit holds it; as the
		 * task's state says it (`CardsUnread`).
		 */
		readonly unread?: CardsUnread;
	};
	readonly id: number;
	readonly title: string;
	/**
	 * What a decision about it rests on, counted (`Task.rev`): a plan edit
	 * may name the one it read (`--rev`), and is refused if it moved.
	 */
	readonly rev: number;
	/**
	 * Its state, by the one function (`taskStateOf`, `model/taskState.ts`):
	 * what every view and the CLI say (`done` for a done one).
	 */
	readonly state: TaskStateKind;
	/** 待機: why, in words (`waitReasonWords`): `端末エージェント`, `オフ`, `前が未了`, a paused workflow state's name, with `· 保留中の指示あり` / `· 保留中の質問あり`. */
	readonly waitingWhy?: string;
	/** A custom timer's scratch task (`Task.ephemeral`): never on the board. */
	readonly ephemeral?: true;
	/** Its place in the plan: 待機 is `plan.state` waiting. */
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
	 * terminal (待機, 端末エージェント), which no instruction reaches.
	 */
	readonly instructionHeld?: true;
	/**
	 * Open: who receives the master's instruction about it now
	 * (`OrchestratorService.#wordsRecipient`, the one decision) — its member
	 * when one is bound, else the leader, who owns the task. What the
	 * popover's composer names as its recipient.
	 */
	readonly instructTo?: WordsRecipient;
	/**
	 * Its member's question waits queued: asked while the mode is off (the
	 * owner's decision), given to the leader once it is on (待機 (オフ ·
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
	readonly instruction?: readonly {
		readonly from: "person" | "leader" | "devhub";
		readonly text: string;
		readonly at: number;
	}[];
	/** DevHub's observations about it waiting for its member (its ledger rows to it). */
	readonly events?: readonly {
		readonly key: string;
		readonly text: string;
		readonly at: number;
	}[];
	/**
	 * Its open troubles (`docs/orchestrator.md`, "困りごと"), oldest
	 * first: a blocking one is its error state, a separate one stands on
	 * its own task. Drawn glowing red. Absent: none.
	 */
	readonly troubles?: readonly TroubleWire[];
	/**
	 * Its close or drop held at work left in its worktrees
	 * (`Task.cleanupHold`): what was decided, why, and what is left.
	 */
	readonly cleanupHold?: {
		readonly what: "完了" | "外す";
		readonly why: string;
		readonly leftovers: readonly string[];
		readonly at: number;
	};
	/** The illegal-waiting watch's last verdict on its member (`Task.waitVerdict`). */
	readonly waitVerdict?: {
		readonly verdict: "background" | "foreground" | "progress" | "unclear";
		readonly agentId: string;
		readonly at: number;
		readonly stopped?: readonly string[];
	};
	/**
	 * Pinned by the person (`Task.pinned`): it goes as in full whatever the
	 * mode, past every cap, and counts toward them.
	 */
	readonly pinned?: true;
	/** Made from the person's request: their words; `sentAt` once delivered. */
	readonly request?: {
		readonly text: string;
		readonly at: number;
		readonly sentAt?: number;
	};
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly done?: { readonly at: number; readonly note?: string };
	/** 要対応: the clause it fails (`idle`, `no_agent`); absent when settled. */
	readonly needsAction?: string;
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
	readonly issue?: TaskIssueWire;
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

/** An open trouble, as the board shows it (`model/troubles.ts`). */
export interface TroubleWire {
	readonly id: number;
	readonly blocking: boolean;
	readonly origin: "rule" | "agent" | "devhub";
	readonly title: string;
	readonly markdown: string;
	/** A separate report's task of origin. */
	readonly about?: number;
	readonly at: number;
	/**
	 * Its words were revised (`trouble edit`): by whom and when, the latest
	 * last; the words it had are kept on the report (`Trouble.revisions`).
	 */
	readonly revised?: readonly { readonly at: number; readonly by: string }[];
}

/** The Orchestrator's mode, as the board and the commands say it. */
export type OrchestratorModeWire = "full" | "saving" | "off";

/**
 * The Orchestrator screen's board: the tasks by status, the orchestrator,
 * and its mode. Pushed whenever any of it moves.
 */
/**
 * A fork DevHub made of the orchestrator's session for one delivery
 * (`main/orchestrator/forks.ts`), as the Orchestrator screen shows it among
 * the orchestrator's background work.
 */
export interface OrchestratorForkWire {
	/** `fork-N`: what `routeOrchestratorFork` names it by. */
	readonly key: string;
	/** Its agent, while it has one: its pane is its transcript. */
	readonly agentId?: string;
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
	readonly failure?: string;
	/** Failed: the orchestrator itself has its delivery now. */
	readonly routed?: boolean;
	/** The person dropped it (取り消し): it went nowhere. */
	readonly dropped?: boolean;
	/** The person's own words: dropped only when they confirm it. */
	readonly person?: boolean;
	/** The purpose it runs on, when one chose its profile (`gate_checker`). */
	readonly model?: string;
	/** Queued: why it does not start now (its subject busy, every slot taken, …). */
	readonly held?: string;
}

/** One of GitHub's APIs, as DevHub's requests of it left it. */
export interface GitHubApiWire {
	/** When a request last ended, either way (ms since the epoch). */
	readonly lastAt?: number;
	/** When one last got an answer DevHub could read. */
	readonly lastOkAt?: number;
	/** The last request that did not: when, why, and whether a limit said so. */
	readonly lastFailure?: {
		readonly at: number;
		readonly reason: string;
		readonly rateLimited: boolean;
	};
	/**
	 * What GitHub's response headers said of each resource this API spends
	 * (`x-ratelimit-*`: REST's `core`, `search` …; `graphql`), and when the
	 * answer carrying it came.
	 */
	readonly rates: readonly {
		readonly resource: string;
		readonly limit: number;
		readonly remaining: number;
		readonly used: number;
		/** ms since the epoch. */
		readonly resetAt: number;
		/** ms since the epoch. */
		readonly readAt: number;
	}[];
	/** Until when a secondary limit's `retry-after` said to wait. */
	readonly retryAfterUntil?: number;
	/** REST: until when DevHub's client refuses to send (a limit it waits out), and why. */
	readonly backoffUntil?: number;
	readonly backoffWhy?: string;
}

export interface OrchestratorBoardWire {
	readonly revision: number;
	/**
	 * Managed Workspaces whose work is done that DevHub does not close by
	 * itself (`main/orchestrator/autoClose.ts`), by id: why (「未 push の
	 * コミット 2 件」). Their row says 要整理; the person closes them.
	 */
	readonly tidy?: Readonly<Record<string, string>>;
	/**
	 * Each purpose's active profile now (`[orchestrator.purposes]`, the first
	 * usable, fallbacks included): `gate_checker` → `claude-haiku`, or `exhausted`.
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
	 * go as they end, as a background task does). Absent: DevHub does not fork.
	 */
	readonly forks?: readonly OrchestratorForkWire[];
	/** The orchestrator agent, while one is assigned. */
	readonly orchestratorAgentId?: string;
	/**
	 * Whether the window can start one, and from what: `[orchestrator]` as
	 * DevHub runs on it. `problem` is why it cannot, in a sentence.
	 */
	readonly start: {
		readonly root?: string;
		/** `[orchestrator] model`: the orchestrator runs Claude Code on it. */
		readonly model?: string;
		readonly problem?: string;
	};
	/** `mode` is off: only the person's words go until it is turned on. */
	readonly paused: boolean;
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
	 * Full, saving or off (`main/orchestrator/mode.ts`). Off at every
	 * launch; absent reads as off.
	 */
	readonly mode?: OrchestratorModeWire;
	/**
	 * Saving entered by the usage readout: the window at or over
	 * `saving_threshold`, and when it resets. Absent when the person chose
	 * the mode, or it is not saving.
	 */
	readonly autoSaving?: {
		readonly cli: string;
		readonly window: string;
		readonly usedPercent: number;
		readonly threshold: number;
		readonly resetsAt?: number;
	};
	/**
	 * The nightly switch (`[orchestrator.auto_off]`): `at`, the hour it
	 * turned the mode off (while it stays off, until the person chooses);
	 * `nextAt`, the next hour it will, while the mode is on.
	 */
	readonly autoOff?: { readonly at?: number; readonly nextAt?: number };
	/** The tasks 処理中: saving's gate reads it. */
	readonly inProgressTasks?: number;
	/** When the last plan review (`timer.review_plan`) went to the orchestrator, and when the next is due. */
	readonly planReview?: { readonly lastAt?: number; readonly nextAt?: number };
	/**
	 * GitHub polling: `active` while an orchestrator runs, in every mode
	 * (off pauses what DevHub does, not what it reads); `idle` with no
	 * orchestrator.
	 */
	readonly github: {
		readonly state: "active" | "idle";
		/** When the last request was sent (ms since the epoch). */
		readonly lastAt?: number;
		/** How it went: answered, failed (`problem` says why), or still out. */
		readonly lastOutcome?: "ok" | "failed" | "in_flight";
		/**
		 * When the next request is to be sent, while active; never before
		 * `lastAt` (`pollTimes` says both).
		 */
		readonly nextAt?: number;
		/**
		 * REST's last round of change detection (`GitHubFreshness`): when it
		 * began, how it ended, and why it failed.
		 */
		readonly restPoll?: {
			readonly at: number;
			readonly outcome: "ok" | "failed" | "in_flight";
			readonly problem?: string;
		};
		/**
		 * How each of GitHub's APIs stands, as DevHub's requests of it left it
		 * (every caller's: the Workspace watcher's too). Raw times only: what
		 * is stale is judged when it is shown (`model/githubBudget.ts`).
		 */
		readonly apis?: {
			readonly rest: GitHubApiWire;
			readonly graphql: GitHubApiWire;
		};
		/**
		 * The open Issues and pull requests of the Projects assigned to the
		 * viewer (the population), once read in full.
		 */
		readonly assigned?: number;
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
		 * What went wrong at the last poll, each complaint saying where it is
		 * from (`Project acme/7: …`, `pull request details: …`) in GitHub's
		 * words.
		 */
		readonly problem?: string;
		/** Since when `problem` has been so. */
		readonly problemAt?: number;
		/**
		 * While the population is not known: what is being read (`searching
		 * the open items assigned to me, page 2`).
		 */
		readonly reading?: string;
	};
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
	/** 回答待ち: the oldest open question first. */
	readonly answer: readonly TaskWire[];
	/** 処理中: the longest untouched first. */
	readonly inProgress: readonly TaskWire[];
	/** 待機 (waiting in the plan): the soonest latest finish first, then the oldest. */
	readonly waiting: readonly TaskWire[];
	/**
	 * The plan's gates (met ones only while something they hold is open),
	 * and the next moment it can change by time alone.
	 */
	readonly plan: {
		readonly gates: readonly GateWire[];
		readonly nextAt?: number;
		/**
		 * `run_background`'s counts (`docs/orchestrator.md`, "Concurrency:
		 * `run_background`"): the internals, for the header alone — no task's
		 * state says it waits for a slot.
		 */
		readonly run?: {
			/** The tasks counted against the members' limit (an agent at work, a run started). */
			readonly running: readonly number[];
			/** The members' limit in this mode (`max_running`; saving and off: 2). */
			readonly limit: number;
			/** The tasks with a member's run accepted and not started yet. */
			readonly accepted?: readonly number[];
			/** The tasks 放置: what a pass finds before it acts (a moment at most). */
			readonly neglected?: readonly number[];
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
			readonly order: readonly number[];
		};
	};
}

export const EMPTY_BOARD: OrchestratorBoardWire = {
	revision: 0,
	start: {},
	paused: true,
	mode: "off",
	memory: { text: "", digest: "" },
	github: { state: "idle", boards: [] },
	needsAction: [],
	agentStates: {},
	answer: [],
	inProgress: [],
	waiting: [],
	plan: { gates: [] },
};

/** The board's tasks: 回答待ち, 処理中 and 待機. */
export function boardTasks(board: OrchestratorBoardWire): readonly TaskWire[] {
	return [...board.answer, ...board.inProgress, ...board.waiting];
}

/** Every escalation on the board: each is on one of its tasks. */
export function boardEscalations(
	board: OrchestratorBoardWire,
): readonly EscalationWire[] {
	return boardTasks(board).flatMap((task) => task.escalations);
}

/** The board, read and kept current. The Sidebar's row and the Agents page. */
export interface OrchestratorBoardBridge {
	getOrchestratorBoard(): Promise<OrchestratorBoardWire>;
	onOrchestratorBoard(
		listener: (board: OrchestratorBoardWire) => void,
	): () => void;
}

/**
 * Files the Orchestrator screen opens: in the Editor of the Orchestrator
 * row's Workspace (`docs/orchestrator.md`, `docs/editor.md` "Opening a
 * file from outside").
 */
export interface OrchestratorTerminalBridge {
	/**
	 * Open an absolute path on this Mac — a file in no open Workspace — in
	 * the Editor of the Orchestrator's Workspace, beside its Agent. The
	 * folder is opened (unselected) first when no Workspace is the
	 * Orchestrator row's yet.
	 */
	openOrchestratorFile(path: string, range?: FileRange): Promise<void>;
}

/**
 * What an escalation's thread draws from files — a screenshot, an SVG, a
 * diagram file — read the way a conversation reads its embeds (the same
 * readers, the same rules: absolute, a kind an embed draws) on this Mac,
 * so an escalation draws whether or not its agents are still there.
 */
export interface EscalationEmbedsBridge {
	resolveEscalationPaths(
		cwd: string | undefined,
		paths: readonly string[],
	): Promise<readonly (string | null)[]>;
	readEscalationEmbed(path: string): Promise<{
		readonly mediaType: string;
		readonly bytes: Uint8Array;
		readonly signature: string;
	} | null>;
	escalationEmbedSignature(path: string): Promise<string | null>;
}

/**
 * A picture the person attached to their words (an instruction, an answer):
 * its name and its own bytes, kept once in main (`personPictures.ts`). On
 * the phone's wire the bytes travel as `{ "$bytes": … }` (`webWire.ts`).
 */
export interface PictureUpload {
	readonly name: string;
	readonly bytes: Uint8Array;
}

/** What the Orchestrator screen does that no other page may. */
export interface OrchestratorActionsBridge {
	/**
	 * The person's answer to an escalation. **The only way an answer is
	 * written**: no `devhub --tell` command reaches it.
	 */
	answerEscalation(
		id: number,
		markdown: string,
		choice?: string,
		pictures?: readonly PictureUpload[],
	): Promise<void>;
	/**
	 * The escalations the person has an unsent answer for (every composer's
	 * draft), as the whole set each time. While one is in it, nothing
	 * answers or closes it for them: `escalation answer`, `withdraw` and
	 * the router's `return` are refused (`OrchestratorService.setTyping`).
	 */
	setEscalationDrafts(ids: readonly number[]): Promise<void>;
	/**
	 * The person's handling of a trouble (one of its two buttons,
	 * 「再試行」 or 「閉じる」, done in main; their words go by the task's
	 * bar): `OrchestratorService.handleTrouble`.
	 */
	handleTrouble(id: number, how: "retry" | "close"): Promise<void>;
	/**
	 * A task's stopped agent clicked (再開できる): brought back on its
	 * conversation, by the path `agent resume <id>` takes, and jumped to.
	 * The person's own act: never refused for the run queue, and it counts.
	 * Resolves with the agent now running it.
	 */
	resumeAgent(agentId: string): Promise<string | undefined>;
	/**
	 * Direct talk on or off for an agent the orchestrator manages, from its
	 * pane's switch: the person's own act.
	 */
	setAgentDirect(agentId: string, on: boolean): Promise<void>;
	/**
	 * Direct talk ended from the board, where the agent's composer is not in
	 * view: what it holds stays there, unsent, and a notice says so when it
	 * holds anything (its pane's switch sends it first instead).
	 */
	endDirectTalk(agentId: string): Promise<void>;
	/**
	 * What a Workspace's Agents may do with its browser or its terminals,
	 * from the status bar (the window's or the phone's sheet): the
	 * person's own act. The snapshot says it back (`WorkspaceWire.agentAccess`).
	 */
	setAgentAccess(
		workspaceId: string,
		change: AgentAccessChangeWire,
	): Promise<void>;
	/**
	 * A task's ended agent's conversation, read from its stored session
	 * without starting its CLI; sending needs `resumeAgent`.
	 */
	readEndedConversation(agentId: string): Promise<EndedConversationWire>;
	/** Start the orchestrator from `[orchestrator]`, as the board's button does. */
	startOrchestrator(): Promise<void>;
	/** Full, saving or off (`main/orchestrator/mode.ts`): the person's choice. */
	setOrchestratorMode(mode: OrchestratorModeWire): Promise<void>;
	/**
	 * 「一括再確認」, the person back to work: every escalation an agent
	 * raised re-checked by its raiser, and the plan reviewed now
	 * (`OrchestratorService.recheck`, as `orchestrator recheck`).
	 */
	recheckOrchestrator(): Promise<void>;
	/**
	 * A fork that failed: send its delivery to the orchestrator itself now,
	 * rather than when its hold runs out (`forks.ts`, `FAILED_HOLD_MS`).
	 */
	routeOrchestratorFork(key: string): Promise<void>;
	/**
	 * 取り消し: drop a waiting delivery, or a failed one held — logged as
	 * `dropped` (`person`). The person's own words are asked about first,
	 * in a native dialog.
	 */
	dropOrchestratorFork(key: string): Promise<void>;
	/** Move a graph task above or below another open task in the plan order. */
	moveOrchestratorTask(
		task: number,
		anchor: number,
		before: boolean,
	): Promise<void>;
	/**
	 * A node's pin (`TaskWire.pinned`): its deliveries and its start go as
	 * in full whatever the mode, past every cap, and count toward them.
	 */
	setOrchestratorTaskPinned(task: number, pinned: boolean): Promise<void>;
	/**
	 * The worktrees 「タスクとワークツリーを削除」 would remove with the task
	 * (`main/shell/taskDeletion.ts`): offered on its right-click only when
	 * there is one.
	 */
	orchestratorTaskWorktrees(task: number): Promise<readonly string[]>;
	/**
	 * 「タスクを削除」 / 「タスクとワークツリーを削除」 (`delete_task`,
	 * `delete_task_and_worktree`): main asks first, on the desktop, then
	 * stops its agents, drops the task and removes its worktrees when
	 * `worktree`. Settles when done or cancelled; a failure rejects, in words.
	 */
	deleteOrchestratorTask(task: number, worktree: boolean): Promise<void>;
	/**
	 * An extension's task entry (`command.task`) on a task, from its action
	 * area: main builds the task's context and runs the entry's subcommand
	 * (`model/taskCommands.ts`); one not offered on it is refused.
	 */
	runTaskCommand(task: number, repository: string, id: string): Promise<void>;
	/** The board's +: a 待機 task from the person's words, sent to the orchestrator. */
	sendOrchestratorRequest(text: string): Promise<void>;
	/**
	 * A task's popover: the person's instruction about the task, in their
	 * words and pictures: the task's `instruction`, sent by the loop to its
	 * member, logged as their decision.
	 */
	sendOrchestratorInstruction(
		task: number,
		text: string,
		pictures?: readonly PictureUpload[],
	): Promise<void>;
	/** `Cmd+Q +` / the palette: open the board's request composer. */
	onOpenOrchestratorRequest(listener: () => void): () => void;
	/**
	 * The person's edit of the leader's memory (the board's `memory`): its
	 * text, one lesson a line, made on the list whose digest was `digest`.
	 * Refused, in their words, when the list changed meanwhile or the text
	 * does not fit.
	 */
	saveOrchestratorMemory(text: string, digest: string): Promise<void>;
	/** 「リーダーの記憶…」 from the command line: open the board's memory editor. */
	onOpenOrchestratorMemory(listener: () => void): () => void;
	/** `focus_status_bar`: the keys go on the window's status bar. */
	onFocusStatusBar(listener: () => void): () => void;
	/** `resume_picker`: the last picker closed opens as it was. */
	onResumePicker(listener: () => void): () => void;
}

/**
 * What the page has put in the content area.
 *
 * Two things depend on this and they are not the same question, which is why
 * it is one word rather than a flag. *Is the native workbench view drawn?* —
 * yes for `workbench` and for `split`, where the workbench has part of the
 * area and an Agent has the rest. *Does the workbench hold the keyboard?* —
 * only for `workbench`: in a split the person selected an Agent and asked for
 * it beside its editor, so the Agent is what they are typing into.
 *
 * It used to be a boolean meaning "is a workbench visible", and main answered
 * both questions with it. So opening an Agent beside its workbench and then
 * clicking back onto DevHub put the keyboard in the editor, every time, on
 * every window focus — the Agent was on screen and selected, and the keys went
 * somewhere else.
 *
 * `page` covers everything the page draws for itself: an Agent with the whole
 * area, a message while a workspace is unavailable or an editor is restarting,
 * the wait before the model is ready. Main does not distinguish them, because
 * the answer to both questions is the same for all of them.
 */
/**
 * A Workspace's region whose page main keeps state for — its page host
 * (`side`) or its Editor — as one mount of it in the window's document.
 *
 * `instance` is the key every request and push of that region carries, in
 * place of the page that asked (`event.sender`), which is the window's one
 * document for all of them now. Main makes one when it decides the region
 * exists and ends it when it decides it goes, or when the document starts
 * over (`main/shell/regionInstances.ts`): a request that names an instance
 * main has ended is refused, so a region that went cannot be mistaken for
 * the one made in its place.
 */
export interface RegionInstanceWire {
	readonly workspaceId: string;
	readonly instance: number;
}

/** A Workspace's tree as the arrangement says it. */
export function treeOf(
	arrangement: WindowArrangementWire | undefined,
	workspaceId: string,
): WorkspaceLayout | undefined {
	return arrangement?.trees.find((one) => one.workspaceId === workspaceId)
		?.layout;
}

/**
 * What the window holds, as main says it (`windowArrangementChanged`): the
 * arrangement (`LayoutState`) and the regions it is made of. The document
 * lays each region out itself from these and its own size
 * (`model/windowLayout.ts`, `windowRegions`); main lays nothing out.
 */
export interface WindowArrangementWire {
	/**
	 * Which saying this is, counted up: one asked for
	 * (`getWindowArrangement`) and one pushed are told apart by it.
	 */
	readonly revision: number;
	readonly state: LayoutState;
	/**
	 * Every Workspace's layout tree, by its editor key: the one on screen
	 * shown, every other kept, hidden, but those whose pages are discarded
	 * (`TreeEntry.discarded`, `main/shell/livePages.ts`).
	 */
	readonly trees: readonly TreeEntry[];
	readonly sides: readonly RegionInstanceWire[];
	readonly editors: readonly RegionInstanceWire[];
}

/**
 * Where main put the keyboard (`placeKeyboard`): the region `keyboardChild`
 * answers, for the document to put its focus in.
 */
export interface KeyboardPlacementWire {
	readonly identity: ChildIdentity;
	/**
	 * Which placement this is: the document says it back once its focus is
	 * there (`keyboardLanded`), and the keys typed until then wait in main
	 * (`main/shell/heldKeys.ts`).
	 */
	readonly sequence: number;
}

/**
 * The region of the document that holds its focus (`contentFocused`).
 * `agents` with `terminal` is an Agent's own terminal in the Agents region;
 * `tree` a Workspace's layout tree's own UI and `page` one subject's
 * renderer in it (its editor area); `side` a page host's own
 * chrome (`chrome`) or what is in its page's place (`page`: the browser's
 * page, or what the area says instead of it); `editor` a Workspace's Editor.
 */
export type FocusedRegionWire =
	| { readonly kind: "shell" | "sidebar" | "conversations" | "modal" }
	| {
			readonly kind: "agents";
			readonly terminal: boolean;
	  }
	| { readonly kind: "tree" }
	| {
			readonly kind: "page";
			readonly of: PageKind;
			/** The focus is in a terminal (an Agent's may be a conversation). */
			readonly terminal: boolean;
	  }
	| { readonly kind: "editor"; readonly workspaceId: string };

/**
 * Where the document's focus went (`contentFocused`), each time it moves
 * from one region to another: main reads the keys' surface from it
 * (`main/shell/keySurface.ts`). One the person moved it to — a click, a
 * Tab — is also where they put the keyboard, and the model learns which
 * pane `Cmd+Q X` and `Cmd+Q O` start from; one the document made, placing
 * the keyboard where main said (`placed`), is not: told after main's answer
 * had moved on, it would take the keyboard back to where it was.
 */
export interface ContentFocusWire {
	readonly region: FocusedRegionWire;
	readonly placed: boolean;
}

/**
 * How a landed placement held, checked once the focus has settled
 * (`keyboardChecked`, `shell/window/keyboard.ts`). `missed`: the document
 * said it landed, yet the focus is not in the placed region's input (#288:
 * the pane looks placed, its cursor hollow, the keys go elsewhere): the
 * person's to know, never placed again behind their back. `held`: a check
 * held after a miss.
 */
export type KeyboardCheckWire =
	| { readonly kind: "held" }
	| {
			readonly kind: "missed";
			/** The placement's region (`regionKey`) and sequence. */
			readonly region: string;
			readonly sequence: number;
			/** Where the focus is instead: the element, and its region. */
			readonly active: string;
			/** Whether the window's document has the focus at all. */
			readonly documentFocused: boolean;
			/** The region's drawn input (`data-focus-home`), if it has one. */
			readonly home: string | undefined;
			/** Milliseconds from the placement landing to the check. */
			readonly afterMs: number;
	  };

/** One browser tab, by its Workspace and its id there. */
export interface BrowserTabRef {
	readonly workspaceId: string;
	readonly tab: number;
}

/**
 * Where the document lays each browser page it shows (`browserPlaces`): one
 * message for every page on screen, said again whenever any of it moved
 * (`shell/pageHost/browserPlaces.ts`). A page not in it is not on screen.
 * A page's view is a native view of main's (`main/browser/tabViews.ts`),
 * over everything the document draws; so while something of the
 * document's floats (a picker, a popover, a menu, a site's question: its
 * float layer shows anything, `shell/window/floats.ts`), every page is
 * covered (`show`): its view hidden at once, and the document draws a
 * still of it in its place, or a plain surface until the still comes.
 */
export interface BrowserPlacesWire {
	readonly pages: readonly BrowserPlaceWire[];
}

export interface BrowserPlaceWire {
	readonly workspaceId: string;
	readonly tab: number;
	/** Its slot, in the document's CSS pixels, whole. */
	readonly rect: PaneRect;
	/**
	 * `live`: nothing of the document's is over it, and its view is there.
	 * `covered`: something is; its view is hidden, whether or not its
	 * still has come (`main/browser/tabViews.ts`, rule f).
	 */
	readonly show: "live" | "covered";
}

/** A covered browser page's still (`BrowserPlaceWire.show`). */
export interface BrowserStillWire {
	readonly workspaceId: string;
	readonly tab: number;
	/** The place it was taken for (`BrowserPlaceWire.rect`): drawn only there. */
	readonly rect: PaneRect;
	/** The picture, as a `data:` URL, at the device's pixels. */
	readonly url: string;
}

/** The link under the pointer in a browser page: where it leads, `""` when none. */
export interface BrowserTargetUrlWire {
	readonly workspaceId: string;
	readonly tab: number;
	readonly url: string;
}

/** A box over a browser tab's page, in CSS pixels from its corner. */
export interface PaneRect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

/** The Agent's cursor over a page, as it is now (`main/browser/agentCursor.ts`). */
export interface CursorState {
	readonly shown: boolean;
	readonly cursor?: { readonly x: number; readonly y: number };
	readonly box?: PaneRect & { readonly label: string };
	/** Counts up: each press is one ripple. */
	readonly presses: number;
	readonly typing: boolean;
	/** Counts up: each read is one frame round the page. */
	readonly looks: number;
}

/** One comment's pin as drawn: its number in the list, and where its element is. */
export interface DrawnPin {
	readonly n: number;
	readonly rect: PaneRect;
}

/**
 * What one box of a browser page's overlay draws (`pageOverlay/`, laid by
 * `main/browser/tabViews.ts`, rule e). Over a page an Agent operates the
 * overlay is one box, the page's whole place (`over.kind` "guard"): the
 * guard, which takes the person's pointer and names who operates the page,
 * and, on the tab in front of its browser, the Agent's cursor gliding to
 * where it is for `glideMs`, and the person's comment pins
 * (`main/browser/agentCursor.ts`, `commentPins.ts`). Over a page no Agent
 * operates it is one box per pin's mark (`over.kind` "mark", at `at` in
 * the page's place, `model/pinMark.ts`): that mark, and nothing that takes
 * a press beside it.
 *
 * `glide` numbers the glide under way (0: none). The Agent's act there
 * waits for the overlay to say the cursor is drawn where it went
 * (`PageOverlayAct` "arrived"), not for a clock of main's own.
 */
export interface PageOverlayWire {
	readonly over:
		| {
				readonly kind: "guard";
				/** The Agent operating the page, by name. */
				readonly actor: string;
		  }
		| {
				readonly kind: "mark";
				/** Where the box is in the page's place, in the overlay's pixels. */
				readonly at: { readonly x: number; readonly y: number };
		  };
	readonly cursor?: {
		readonly state: CursorState;
		readonly glideMs: number;
		readonly glide: number;
	};
	readonly pins: readonly DrawnPin[];
}

/**
 * What a page's overlay says to main. Which page it is over is main's to
 * know (the overlay that sent it), never the overlay's to say.
 */
export type PageOverlayAct =
	/** It is drawn and hears what to draw: main says it now. */
	| { readonly kind: "listening" }
	/** The Agent's cursor is drawn at the end of glide `glide`. */
	| { readonly kind: "arrived"; readonly glide: number }
	/** The person moved the pointer over the page. */
	| { readonly kind: "person-moved" }
	/** The person pressed 引き継ぐ. */
	| { readonly kind: "take-over" };

/** A page overlay's bridge (`preload/pageOverlay.ts`): what it is for, no more. */
export interface PageOverlayApi {
	onOverlay(listener: (overlay: PageOverlayWire) => void): () => void;
	act(act: PageOverlayAct): Promise<void>;
}

/**
 * One item of a context menu a page asks main to put up.
 *
 * Only what the menu draws: the act stays with the page, which runs the item
 * whose id comes back (`main/shell/contextMenu.ts`).
 */
export interface ContextMenuItemWire {
	readonly id: string;
	readonly label: string;
	/** Draw a separator above this item (the destructive ones stand apart). */
	readonly separatorBefore?: true;
	/** Shown greyed, and cannot be chosen. */
	readonly enabled?: false;
	/**
	 * The key that does the same, as an Electron accelerator (`Ctrl+V`,
	 * `Shift+R`), shown in the menu's key column. Display only: the page
	 * keeps its keys.
	 */
	readonly accelerator?: string;
	/** Items under this one; it is not chosen itself. */
	readonly submenu?: readonly ContextMenuItemWire[];
}

/**
 * A context menu, and where the click that opened it was, in the window's
 * document — the window's own coordinates.
 */
export interface ContextMenuRequestWire {
	readonly items: readonly ContextMenuItemWire[];
	readonly at: { readonly x: number; readonly y: number };
}

/**
 * A tooltip a Sidebar row asks for: what to say, and the row's rectangle in
 * the window's document. Where the box goes beside it is `tooltipRect`'s to
 * decide (`model/windowLayout.ts`); the tooltip is drawn in the same document
 * (`shell/tooltip`).
 */
export interface TooltipRequestWire {
	readonly lines: readonly TooltipLineWire[];
	readonly anchor: LayoutRect;
}

/**
 * One fact, as a tooltip draws it: a mark, the fact itself, and how it is set.
 *
 * A tooltip used to be a string, and the string was a sentence about a row
 * composed out of label words — *widget workspace, path /projects/widget,
 * branch main*. Nobody reads that: the words "workspace", "path" and "branch"
 * are three quarters of the ink and they are the part the reader already knows,
 * because they are asking about a row in a list of workspaces.
 *
 * So a line is a fact and the mark in front of it is what the label word was:
 * the branch mark, then the branch. The reader recognises the mark the same way
 * they recognise it on the row, because it *is* the row's mark — `icon` is a
 * `GlyphName`, an identifier and never a drawing, so the tooltip page maps it
 * through the same `icons.tsx` the Sidebar draws from. Two pages, one set of
 * marks, and no SVG on the wire.
 *
 * `spoken` is what the words would have been. It is not sent — a screen reader
 * is never shown this — it is what the same composition produces for the row's
 * `aria-label`, which is the one place a label word still belongs. See
 * `shell/components/sidebar/rowDescription.ts`, where both come from one list
 * of facts, so the tooltip and the accessible name cannot come to disagree.
 *
 * A line is a fact in words (`TooltipFactLineWire`) or a measure drawn as a
 * bar (`TooltipMeterLineWire`), told apart by `kind`.
 */
export type TooltipLineWire = TooltipFactLineWire | TooltipMeterLineWire;

/** A fact in words, behind the mark the row would have drawn for it. */
export interface TooltipFactLineWire {
	/** Absent: a line is a fact unless it says it is something else. */
	readonly kind?: undefined;
	readonly icon?: GlyphNameWire;
	readonly text: string;
	/**
	 * How the line is set. The name of the thing is `name`; anything that
	 * qualifies it is `muted`; `note` is the stronger dim ink for a reason
	 * something is not happening; `danger` is a failure.
	 */
	readonly style?: "name" | "muted" | "note" | "danger";
	/**
	 * The status colour this line's mark and words take, when the line is about
	 * an Agent's status. Absent everywhere else, because nothing else in the
	 * Sidebar is coloured.
	 */
	readonly tone?: AgentStatusWire;
	/**
	 * Where this fact leads, when the fact is a place.
	 *
	 * Three of a row's facts name a page on GitHub — the repository, the Issue,
	 * the pull request — and the row's tooltip is where they are followed: the
	 * row's own marks carry no hover and the folder glyph is inert, so the box
	 * a person is reading is the thing they act on. Composed with the rest of
	 * the facts (`shell/components/sidebar/rowDescription.ts`) and only ever an
	 * `https://github.com/` page (`shell/githubPage.ts`), which the tooltip page
	 * checks again before it follows one. Absent on every fact that is not a
	 * place.
	 */
	readonly href?: string;
	/**
	 * A few subdued words after the fact, on the same line: where a Workspace
	 * is — `· SSH: host`, `· dev container: name` — beside its name in the
	 * tooltip's heading, or what a worktree was cut from —
	 * `(worktree of ~/src/widget)` — beside its path. Drawn as given.
	 */
	readonly qualifier?: string;
	/**
	 * The absolute path this fact's text names, when it names one: the box
	 * draws a quiet copy button inline right after it that puts this on the
	 * clipboard (`TooltipBridge.writeClipboard`). The text is `~`-abbreviated;
	 * this is not.
	 */
	readonly copy?: string;
	/** The same, for a path the `qualifier` names. */
	readonly qualifierCopy?: string;
	/**
	 * Where in the `qualifier` that path is written — the words the copy button
	 * for `qualifierCopy` follows, so it sits right after the path it copies
	 * (`(worktree of ~/src/widget⧉)`) rather than after the closing bracket.
	 * Absent, or not found in the qualifier: after the whole qualifier.
	 */
	readonly qualifierCopyAfter?: string;
}

/**
 * How much of something is used, drawn as a labelled bar: a CLI's rate-limit
 * window, today the only one.
 *
 * The line carries the numbers and not the words, because the words depend on
 * when the tooltip is read: "resets in 2h 10m" and whether the reading is
 * already history (its reset has passed, and nothing newer came in) are worked
 * out by the tooltip page as it draws, from its own clock. Composed at the
 * row, they would be as old as the Sidebar's last render.
 */
export interface TooltipMeterLineWire {
	readonly kind: "meter";
	/** What is measured, in words: "5-hour", "7-day", "primary". */
	readonly label: string;
	/** 0–100; absent when the CLI did not say. */
	readonly usedPercent?: number;
	/** When the measure starts again from zero, epoch milliseconds; absent when not said. */
	readonly resetsAt?: number;
	/** The words under the bar in place of the reset: the API part's supplement. */
	readonly note?: string;
	/** Being read: the bar is empty and the value says so. */
	readonly loading?: true;
	/** An estimate: the fill is hatched and the value reads `~41%`. */
	readonly estimate?: true;
	/** What the bar shows, in words, for its title and aria label. */
	readonly explain?: string;
	/** A key is missing: a "(how…)" link after `note` opens how to register it. */
	readonly register?: RegisterKeyWire;
}

/**
 * Which mark a tooltip line carries, by name.
 *
 * It is a plain string on the wire and is checked against the drawings the
 * tooltip page actually has: a name that does not resolve draws no mark rather
 * than throwing, because a missing icon beside a fact still says the fact.
 */
export type GlyphNameWire = string;

/**
 * A machine `~/.ssh/config` names, as the picker is told it.
 *
 * The alias is what travels back when the row is chosen: `ssh` resolves it,
 * and DevHub resolving it too would be a second answer that can disagree the
 * first time somebody edits a `HostName`. The rest is shown, so a person with
 * six aliases can tell which is which without opening the file.
 */
export interface SshHostWire {
	readonly alias: string;
	readonly hostName?: string;
	readonly user?: string;
}

/**
 * One candidate the workspace picker found. `searchText` is what the filter
 * matches against and `score` is the rank main assigned, so two sources that
 * disagree about ordering still merge into one list.
 *
 * `sourceRank` is where the source that named it sits in `workspace_sources`,
 * and it is what puts the merged list back in the order the person wrote in
 * Settings. Sources are run concurrently and answer at whatever speed they
 * answer, so arrival order is a race between a command and a directory walk —
 * which is why the rank travels with the candidate rather than the list being
 * assumed to arrive in it.
 */
export interface WorkspacePickerCandidate {
	readonly operationId: string;
	readonly sequence: number;
	readonly label: string;
	readonly searchText: string;
	readonly path: string;
	readonly score: number;
	readonly sourceId: string;
	/** The source's index in `config.workspace_sources`, from the top. */
	readonly sourceRank: number;
	/**
	 * The folder is not there yet, and choosing this row makes it.
	 *
	 * Only a date source that says `create_if_missing` produces one. Everything
	 * else offers folders it found, so this is false for them and there is no
	 * arrangement in which a row about a folder that exists is marked missing.
	 */
	readonly missing: boolean;
	/**
	 * The folder is a git worktree: its `.git` is a file pointing at another
	 * checkout's repository rather than a directory of its own.
	 *
	 * Read from the folder, the same way for every source, rather than from
	 * which `kinds` a source was told to look for — a command source names
	 * paths without saying what they are, and a row's kind must not depend on
	 * which source happened to name it. The sheet ranks a repository above a
	 * worktree the query matches equally well (`PickerItem.worktree`).
	 */
	readonly worktree: boolean;
}

/** Streamed progress for one picker run. */
export type WorkspacePickerEvent =
	| {
			readonly kind: "started";
			readonly operationId: string;
			readonly sequence: number;
			/**
			 * How many sources this run has to ask.
			 *
			 * Zero is a different sentence from "found nothing": a person with no
			 * `workspace_sources` has not searched an empty machine, they have not
			 * said where to look yet, and the sheet has to say which of the two it
			 * is. It travels on `started` so the sheet knows before any source has
			 * answered, rather than inferring it from a run that produced nothing.
			 */
			readonly sourceCount: number;
	  }
	| ({ readonly kind: "candidate" } & WorkspacePickerCandidate)
	| {
			readonly kind: "source-error";
			readonly operationId: string;
			readonly sequence: number;
			readonly sourceId: string;
			readonly errorCount: number;
			readonly truncated: boolean;
	  }
	| {
			readonly kind: "source-completed";
			readonly operationId: string;
			readonly sequence: number;
			readonly sourceId: string;
			readonly candidateCount: number;
			readonly errorCount: number;
			readonly stderrBytes: number;
	  }
	| {
			readonly kind: "cancelled";
			readonly operationId: string;
			readonly sequence: number;
			readonly sourceId?: string;
	  }
	| {
			readonly kind: "completed";
			readonly operationId: string;
			readonly sequence: number;
			readonly sourceId?: string;
			readonly candidateCount: number;
			readonly errorCount: number;
			readonly stderrBytes: number;
			readonly cancelled: boolean;
			readonly truncated: boolean;
	  };

/**
 * What a preload puts on `window.devhub` — one interface per page.
 *
 * There used to be one, `DevhubApi`, and every page got all of it. That was
 * not a convenience; it was the reason a page could take a subscription that
 * could never fire. `devhub:modals-changed` is sent to the `picker` view
 * directly rather than through `send()`, so `onModals` on any other page was a
 * listener on a channel nobody was ever going to write to — spellable, silent,
 * and indistinguishable from a trouble in the modal layer. The same shape of trap
 * was available for every other member a page had no business with.
 *
 * So the contract is the preload. Each page is loaded with a preload of its
 * own (`preload/<page>.ts`) that exposes exactly the members that page's
 * header declares, and a member a page does not own is not *refused* there —
 * it is absent, which is a thing TypeScript can say and a running page cannot
 * work around. A page cannot subscribe to what it does not own because there
 * is nothing on the bridge to subscribe with.
 *
 * The fragments below are the parts several pages genuinely share, written
 * once so that "the projection" means the same four calls everywhere it
 * appears. A page interface is what it extends plus what only it has.
 */

/** What every page can do, whatever else it can. */
export interface PageBridge {
	/**
	 * Say that a failure *began on this page*, so main can journal it and
	 * publish it to the page that draws failures.
	 *
	 * A page raises only what originated in it — its root handler's `error`
	 * and `unhandledrejection`, and the intents it started. Nothing comes
	 * back: main draws it on the `toasts` page, which draws only what main's
	 * notice board holds (`main/shell/noticeBoard.ts`).
	 * The Settings, Task Manager and Token Manager windows draw what their
	 * root handler catches themselves, where the person is looking, and raise
	 * only a crash of the page (`PageBoundary`); what they raise is drawn on
	 * the shell window's notices like any other page's.
	 *
	 * It answers nothing, and it cannot: a call that could reject would raise
	 * its own rejection through the very root handler that calls this, which is
	 * the same loop by another route. Telling main is not asking it.
	 */
	raiseFailure(error: AppError): void;
	/**
	 * The colours of the Workbench's theme, which DevHub's chrome wears too.
	 *
	 * Every page is served wearing the last palette main persisted, and this is
	 * what keeps it current. Separate from the appearance, and not folded into
	 * it, because it has a different source: appearance is what the person
	 * wrote in `config.toml`, and this is what the Workbench is wearing. A
	 * config that will not parse must not take the window's colours down with
	 * it.
	 */
	onTheme(listener: (palette: ShellPalette) => void): () => void;
}

/**
 * A page's notice as its document tells it (`ShellBridge.tellPageNotices`):
 * its words and its buttons' labels; what they do stays in the document.
 */
export interface PageNoticeSaidWire {
	/** The page's key (`StatusPage`): `page:<workspace>:<kind>:<page>`, `settings`, ... */
	readonly page: string;
	/** The trouble, unique within the page. */
	readonly key: string;
	readonly level: NoticeLevel;
	readonly summary: string;
	readonly detail?: string;
	/** The page's own buttons, in reading order. */
	readonly actions: readonly string[];
	/** The person may put it away (`PageNotice.close`). */
	readonly closable: boolean;
	/**
	 * Declared again as it was when its part was withdrawn (unmounted, or
	 * not shown): the same notice returning, seen already.
	 */
	readonly again?: true;
}

/** What was pressed on a page notice: button `press` of its own, or its close. */
export interface PageNoticePressWire {
	readonly page: string;
	readonly key: string;
	readonly press: number | "close";
}

/**
 * The model as main projects it, and the one way to ask for a change.
 *
 * Four members and not three: a page reads the snapshot once, replays whatever
 * it missed, is told about every move, and dispatches. Every page that draws
 * from the model takes all four, because a page that took fewer would be a
 * page whose picture of the model could be older than main's without anything
 * saying so.
 *
 * And one more for when the first of them fails. A page main cannot answer
 * with its own model, in its own process, is DevHub failing to start: the
 * page says so (`failedToStart`) and main shows the error and exits
 * (`main/diagnostics/mainErrors.ts`). No page draws a start failure.
 */
export interface ProjectionBridge {
	getSnapshot(): Promise<AppSnapshot>;
	replay(cursor: number): Promise<ReplayWire>;
	onSnapshot(listener: (snapshot: AppSnapshot) => void): () => void;
	dispatch(intent: AppIntent): Promise<AppOutcome>;
	/** One way: the end of the process does not answer. */
	failedToStart(error: AppError): void;
}

/** What the person wrote in `config.toml` about how DevHub should look. */
export interface AppearanceBridge {
	getAppearance(): Promise<AppAppearance>;
	onAppearance(listener: (appearance: AppAppearance) => void): () => void;
}

/** What each workspace is working on, re-read on its own clock. */
export interface RepositoryStatusBridge {
	getRepositoryStatus(): Promise<RepositoryStatusWire>;
	onRepositoryStatus(
		listener: (status: RepositoryStatusWire) => void,
	): () => void;
}

/** Claude's and Codex's rate limits, as the GUI Agents report them. */
export interface UsageLimitsBridge {
	getUsageLimits(): Promise<UsageLimitsWire>;
	onUsageLimits(listener: (limits: UsageLimitsWire) => void): () => void;
}

/** The agents Settings knows how to start, and whether discovery could say. */
export interface AgentProfilesBridge {
	getAgentProfiles(): Promise<AgentProfiles>;
	onAgentProfiles(listener: (profiles: AgentProfiles) => void): () => void;
}

/** The configured things one can say to a running agent. */
export interface AgentActionsBridge {
	/** The ways of starting an agent on an Issue, in the order Settings lists. */
	agentActions(): Promise<readonly AgentActionWire[]>;
	/**
	 * The same list again whenever the configuration changes. Reading once was
	 * enough while the actions were only read as a flow opened; a row of
	 * buttons stands for as long as its pane does, so it has to be told.
	 */
	onAgentActions(
		listener: (actions: readonly AgentActionWire[]) => void,
	): () => void;
	/**
	 * Say one of the configured actions to a running agent.
	 *
	 * Queued rather than sent, on the same terms as the Issue flow's first
	 * message: the injection waits for a settled idle screen, so a shortcut
	 * pressed while the agent is working lands when the agent is next listening
	 * rather than into the middle of its output.
	 */
	runAgentAction(agentId: string, actionId: string): Promise<AppOutcome>;
	/**
	 * A remedy pressed on an Agent's failure notice, in its page
	 * (`model/agentFailureNotice.ts`): carried out in main while the
	 * failure still offers it. Its own failure rejects.
	 */
	answerAgentFailure(
		agentId: string,
		remedy: AgentFailureRemedy,
	): Promise<void>;
}

/**
 * Every way a Workspace can be started, and the questions each one asks.
 *
 * One fragment because they are one page's job: the sheets that ask where a
 * Workspace is coming from all stand on the `picker` view, and nothing else in
 * DevHub opens one.
 */
export interface WorkspaceOpeningBridge {
	/** Opens the native folder picker; resolves to the pick, or nothing. */
	chooseWorkspaceFolder(): Promise<string | undefined>;
	startWorkspacePicker(query: string): Promise<string>;
	cancelWorkspacePicker(): Promise<void>;
	selectWorkspacePicker(
		path: string,
		create: boolean,
		withAgent?: AgentLaunchWire,
	): Promise<AppOutcome>;
	onWorkspacePicker(
		listener: (event: WorkspacePickerEvent) => void,
	): () => void;
	/**
	 * The branches of the repository the selection's Workspace is in, for the
	 * workspace picker to offer beside its folders. Nothing when the selection
	 * is in no repository (Scratch, a plain folder) or git cannot be asked.
	 */
	listSelectionBranches(): Promise<BranchListWire | undefined>;
	/**
	 * Open `branch` of the repository at `place` as a Workspace: its worktree
	 * when it has one (focused when it is open already), else a worktree made
	 * for it — a remote-only branch as a local branch tracking it — placed
	 * under the selection's Workspace. `create`: a branch that is nowhere yet
	 * is started from the remote's default branch (the New Branch row: work
	 * with no Issue yet); without it, that is refused. A refusal (a folder in
	 * the way, git's own) is thrown with its reason.
	 */
	openBranchWorkspace(
		place: WorkspacePlaceWire,
		branch: string,
		create: boolean,
		withAgent?: AgentLaunchWire,
	): Promise<AppOutcome>;

	/**
	 * The two ways a workspace can start that are not "find one that exists".
	 *
	 * Both make a directory and then open it, in one call, because they are one
	 * act: a folder created and not opened is litter, and a page that had to ask
	 * for the second half could fail between them. A failure — the folder is
	 * there already, git could not reach the URL — is thrown with what to do
	 * about it, and the sheet that asked shows it and stays open.
	 */
	createProject(path: string, withAgent?: AgentLaunchWire): Promise<AppOutcome>;
	cloneProject(
		url: string,
		parentDirectory: string,
		withAgent?: AgentLaunchWire,
	): Promise<AppOutcome>;
	/** Where a new project goes unless the person says otherwise. */
	projectDefaultDirectory(): Promise<string>;
	/**
	 * The folders a clone could go into: the parents of everything the workspace
	 * sources find, in the sources' own order. Answers once, with all of them.
	 */
	cloneParentDirectories(): Promise<readonly string[]>;
	/** Clone, and answer with the directory git made. Opens nothing. */
	cloneRepository(url: string, parentDirectory: string): Promise<string>;

	/**
	 * The machines `~/.ssh/config` already names.
	 *
	 * Read on demand rather than pushed with the snapshot, because it is not
	 * part of what DevHub *is* — it is what the picker offers, and it is asked
	 * for at the moment the picker opens so a host added five minutes ago is
	 * there. A machine with no SSH config answers with an empty list, which the
	 * picker draws as "no rows", not as a failure.
	 */
	listSshHosts(): Promise<readonly SshHostWire[]>;
	/**
	 * Open a folder on another machine as a Workspace.
	 *
	 * Beside `selectWorkspacePicker` rather than folded into it, because the
	 * two questions differ: a local row can be a folder a source is offering to
	 * *make*, and there is no making a directory on a machine DevHub has not
	 * connected to. They meet one call later, at `openFolder`, which is where
	 * "this is a Workspace now" is decided for every way of opening one.
	 */
	openSshWorkspace(
		host: string,
		path: string,
		withAgent?: AgentLaunchWire,
	): Promise<AppOutcome>;

	/**
	 * Assigning an Issue, one question at a time.
	 *
	 * Four calls rather than one, and the seams are where the flow's questions
	 * are: each can fail, and each failure is answered by re-asking the question
	 * that led to it — a URL git could not reach is corrected in the field that
	 * asked for the parent folder, not in the branch picker three steps later.
	 * A single call would have one failure for five questions.
	 */
	findIssueRepositories(issueUrl: string): Promise<readonly IssueRepository[]>;
	/**
	 * Which GitHub account this machine is signed in as, so a repository typed
	 * as a bare name means the same thing to DevHub as to `gh repo clone`.
	 *
	 * Answers with the reason rather than throwing when it cannot say. Not
	 * knowing is an ordinary state of the world — no `gh`, or a `gh` that is
	 * logged out — and it is answered by typing the owner, which is something
	 * the sheet can say while it stands there.
	 */
	githubLogin(): Promise<GitHubLoginWire>;
	/**
	 * The branch this Issue or pull request already has, in this clone's terms.
	 *
	 * Asked once the clone is known, because half the answer is about the clone:
	 * a pull request's head branch is a fact of GitHub's, and whether it can be
	 * checked out here — and whether it already is — is a fact of this
	 * repository's remotes and worktrees. Read from the refs
	 * `fetchForAssignment` left: `origin` is not fetched again here. Throws what
	 * to do about it — no token, no such pull request — because the step that
	 * asked shows the reason.
	 */
	assignmentBranch(
		url: string,
		place: WorkspacePlaceWire,
	): Promise<AssignmentBranchWire>;
	/**
	 * Fetch the clone's `origin`, once, before anything about the branch is
	 * asked: `assignmentBranch` and `prepareIssueFolder` read the refs it
	 * leaves and do not fetch it again. Throws `git_fetch_failed` with git's
	 * reason, for the flow to offer the copy on disk.
	 */
	fetchForAssignment(place: WorkspacePlaceWire): Promise<OriginFetchWire>;
	listBranches(place: WorkspacePlaceWire): Promise<readonly string[]>;
	/**
	 * Make or find the folder the Issue is worked in, and answer with it —
	 * opening nothing. Throws what to do about it — a directory in the way, a
	 * fetch that failed — because the branch question shows the reason.
	 */
	prepareIssueFolder(request: IssueFolderRequest): Promise<WorkspacePlaceWire>;
	/**
	 * Open that folder as the selected Workspace, start the agent in it, and
	 * queue the Issue's action for it.
	 */
	assignIssue(request: IssueAssignment): Promise<AppOutcome>;
}

/**
 * The window's own page — `index.html`.
 *
 * What is left of the window when the Sidebar, the Agents, the notices and the
 * questions are views of their own: the title bar, the states in which there
 * is no child view to show, and the seam of a split.
 */
export interface ShellPageBridge
	extends PageBridge,
		ProjectionBridge,
		AppearanceBridge {
	/**
	 * What this window is called, right now.
	 *
	 * The name is composed in main (`shellTitle.ts`) out of the model and what
	 * the workbench on screen calls itself, and it is *the* name — the one the
	 * OS shows in Mission Control and the window menu. When DevHub draws its
	 * own title bar the page has to letter that same string, and asking for it
	 * is the only way to do that without a second composition that could say
	 * something different from the window it is written on.
	 *
	 * Pushed by `onWindowTitle` whenever it moves; read once on mount, for the
	 * moments between two pushes.
	 */
	getWindowTitle(): Promise<string>;
	onWindowTitle(listener: (title: string) => void): () => void;
	/**
	 * Put a modal on screen. Resolves to the id that closes it again.
	 *
	 * A page never draws a modal itself: main owns the set that is open, and
	 * the `picker` view draws it. That is what makes stacking a fact about the
	 * window rather than something each page has to reconstruct.
	 */
	openModal(request: ModalRequest): Promise<string>;
	/**
	 * Get rid of a workspace, whatever kind of workspace it is.
	 *
	 * **The one path.** The sidebar's close button, `Cmd+Q Shift+W` and
	 * `Cmd+Q X` on a workspace row all come here, because "close this" has to
	 * mean one thing: an ordinary workspace is closed, and a worktree is
	 * deleted — without a question when there is nothing in it to lose, and with
	 * the three-way one when there is. It answers nothing, because what happens
	 * next may be a question; the projection says how it ended.
	 */
	closeWorkspace(workspaceId: string): Promise<void>;
	/** Opens the native folder picker; resolves to the pick, or nothing. */
	chooseWorkspaceFolder(): Promise<string | undefined>;
}

/** The Sidebar — `sidebar.html`. Its header states the whole of this. */
export interface SidebarBridge
	extends PageBridge,
		CommandRunBridge,
		ProjectionBridge,
		AppearanceBridge,
		RepositoryStatusBridge,
		UsageLimitsBridge,
		AgentProfilesBridge,
		OrchestratorBoardBridge {
	/**
	 * The menu commands whose subject is drawn here, and no others.
	 *
	 * `open_workspace_picker` and `focus_sidebar`. A command about
	 * something drawn on another page is delivered to that page: main addresses
	 * the view, so there is no longer a "whichever page happened to be
	 * listening".
	 */
	onMenuCommand(listener: (command: MenuCommand) => void): () => void;
	/** Put a modal on screen. Resolves to the id that closes it again. */
	openModal(request: ModalRequest): Promise<string>;
	/** Get rid of a workspace, whatever kind. **The one path**; see above. */
	closeWorkspace(workspaceId: string): Promise<void>;
	/**
	 * Carry an Agent on in its other presentation, resuming its session: a GUI
	 * Agent in a terminal, a terminal Claude or Codex Agent in the GUI. The
	 * row menu's Continue in Terminal / Continue in GUI.
	 */
	continueAgent(agentId: string): Promise<void>;
	/**
	 * Choose a container on the Workspace's machine and attach it as its
	 * toolchain: the row menu's Attach Container…, which main answers with
	 * the quick pick (`DevHub: Attach Container…`).
	 */
	attachContainer(workspaceId: string): Promise<void>;
	/**
	 * A link clicked: a web page in a Workspace's own browser — `target`'s,
	 * else the page's, else the selected one's — and anything else, or with
	 * no Workspace to show it, in the system's handler (`docs/browser.md`).
	 * `where` is `"system"` for システムブラウザで開く (the web only, as
	 * `outsideLinks.ts` says); none is 内蔵ブラウザで開く, what a click does.
	 */
	openLink(
		url: string,
		target?: LinkTarget,
		where?: BrowserOpener,
	): Promise<void>;
	/**
	 * Hand the keyboard back to whatever is on screen.
	 *
	 * Escape in the Sidebar. It is a request to main rather than a `blur()`
	 * here, because where the keyboard goes is the window's single answer
	 * (`ShellWindow.focusSurface`), and asking it is the only way not to write
	 * a second one.
	 */
	focusSurface(): Promise<void>;
	/**
	 * Whether the chord prefix (`Cmd+Q`) is armed. While it is, each row wears
	 * the digit that selects it in place of its folder mark.
	 */
	onChordArmed(listener: (armed: boolean) => void): () => void;
	/**
	 * Put a row's context menu up over the window, as a native menu.
	 *
	 * The Sidebar used to draw its own, and a box in this document is clipped
	 * by this view — on a collapsed rail, to nothing. Resolves to the id of
	 * the item chosen, or `undefined` when the menu was dismissed; the page
	 * runs the item itself, the way its own buttons would.
	 */
	showContextMenu(request: ContextMenuRequestWire): Promise<string | undefined>;
	/**
	 * The Orchestrator row's メインリーダーを再起動 (`clean` false: its
	 * session again, the same conversation) and
	 * メインリーダーをクリーン再起動 (true: asked first, then a new
	 * session, `devhub.init` delivered). See `main/orchestrator/restart.ts`.
	 */
	restartOrchestrator(clean: boolean): Promise<void>;
	/**
	 * The row menu's Copy Link / Copy Markdown Link: a
	 * `devhub:` link to a row (`model/devhubLink.ts`) on this Mac's clipboard,
	 * canonical or as `[name](devhub:…)`, and a short notice saying so. Main
	 * writes it and names the place, as `Cmd+Q Y` does for the selection.
	 */
	copyDevhubLink(link: string, markdown: boolean): Promise<void>;
}

/** Text and its HTML rendering, for `writeClipboardRich`. */
export interface RichClipboardWire {
	readonly text: string;
	readonly html: string;
}

/** A deck to print to PDF (`AgentsBridge.saveSlidesPdf`). */
export interface SlidesPdfRequestWire {
	/** A whole HTML document: the slides, one a page, and their CSS. */
	readonly html: string;
	/** A slide's size in CSS pixels, which is the page's. */
	readonly width: number;
	readonly height: number;
	/** The file name the dialog suggests, without `.pdf`. */
	readonly name: string;
}

/** Slides rasterised by the page (`AgentsBridge.saveSlideImages`). */
export interface SlideImagesRequestWire {
	readonly images: readonly Uint8Array[];
	/** The file name the dialog suggests, without `.png`. */
	readonly name: string;
}

/**
 * What a `devhub:` link (`model/devhubLink.ts`) asks of main that the
 * snapshot cannot answer. Every other kind goes through `dispatch`
 * (`select_context`, `reason: "explicit"`).
 */
/**
 * A task or escalation closed, as a `devhub:` link to it shows it: what it
 * was and how and when it closed (`model/archive.ts`). Read only.
 */
export interface ClosedLinkWire {
	readonly kind: "task" | "escalation";
	readonly id: number;
	readonly title: string;
	/** How it closed: 完了 / 外す (a task), 回答済み / 取り下げ (an escalation). */
	readonly how: string;
	/** When it closed (epoch ms). */
	readonly at: number;
	/** An escalation's task. */
	readonly taskId?: number;
}

export interface DevhubLinksBridge {
	/**
	 * Open `path` in the workbench of `workspaceId`, the open Workspace whose
	 * folder holds it, at `range` — as an explicit move (Back and Forward).
	 * Rejects, with the reason, when the file is gone or not in it.
	 */
	openLinkedFile(
		workspaceId: string,
		path: string,
		range: FileRange | undefined,
	): Promise<void>;
	/** The open Agent running `session` (an id or a 4+ prefix), or `null`. */
	devhubSessionAgent(session: string): Promise<string | null>;
	/**
	 * Task or escalation `id`, closed — what a link to it shows instead of
	 * nothing (`ClosedLinkWire`, statiolake/project-items#207) —, or
	 * `null`: it is open, or there never was one.
	 */
	devhubClosed(
		kind: "task" | "escalation",
		id: number,
	): Promise<ClosedLinkWire | null>;
	/**
	 * A link's menu's Copy Link / Copy Markdown Link on a `devhub:` chip
	 * (`shell/conversation/linkMenu.ts`): as the Sidebar's row menu copies one
	 * (`SidebarBridge.copyDevhubLink`), with the same notice.
	 */
	copyDevhubLink(link: string, markdown: boolean): Promise<void>;
	/**
	 * A link's menu's Copy Link or Copy Path on a URL, a file path or a
	 * picture's: `text` on this Mac's clipboard as it is, and the same short
	 * notice saying so that Copy Link shows.
	 */
	copyText(text: string): Promise<void>;
	/**
	 * A link's menu's 内蔵ブラウザで開く / システムブラウザで開く on an HTML
	 * file on this Mac (`model/fileOpeners.ts`): `path` (absolute) in the
	 * browser of the Workspace `target` names (its Agent's; none: the
	 * Orchestrator row's), on screen, or handed to the system browser. Rejects, with the reason, for a file
	 * that is gone, not HTML, or not on this Mac.
	 */
	openFileInBrowser(
		path: string,
		where: BrowserOpener,
		target: LinkTarget | undefined,
	): Promise<void>;
}

/**
 * What a mention-form reference (`#12`, `owner/repo#12`) is on GitHub: a
 * pull request, an Issue, no such number there (`none`), or not known now
 * (`unknown`: DevHub is not signed in to GitHub).
 */
export type ItemKindWire = "issue" | "pull" | "none" | "unknown";

/**
 * Which of GitHub's numbered things references are, so a reference drawn as
 * a link says, and opens, the one it is (`shell/conversation/itemKinds.ts`).
 */
export interface ItemKindsBridge {
	/**
	 * Each of `items`, in order (`readItemKinds`). Rejects, with GitHub's
	 * reason, when GitHub refused other than with "no such number".
	 */
	resolveItemKinds(
		items: readonly IssueReference[],
	): Promise<readonly ItemKindWire[]>;
}

/** Every Agent, in one view — `agents.html`. */
export interface AgentsBridge
	extends PageBridge,
		CommandRunBridge,
		DevhubLinksBridge,
		ProjectionBridge,
		AppearanceBridge,
		RepositoryStatusBridge,
		AgentActionsBridge,
		OrchestratorBoardBridge,
		OrchestratorActionsBridge,
		OrchestratorTerminalBridge,
		EscalationEmbedsBridge,
		ItemKindsBridge {
	/** Put a modal on screen — an injection to review. */
	openModal(request: ModalRequest): Promise<string>;
	/**
	 * Whether a lightbox is open on this page: while one is, Back and
	 * Forward close it (`onCloseLightbox`) rather than walk the history under
	 * it (the person: 「戻るとポップアップも消えて分かりづらい」).
	 */
	lightboxOpen(open: boolean): Promise<void>;
	/** Main asks for the top lightbox to close: a Back or a Forward came. */
	onCloseLightbox(listener: () => void): () => void;
	/**
	 * A link clicked: a web page in a Workspace's own browser — `target`'s,
	 * else the page's, else the selected one's — and anything else, or with
	 * no Workspace to show it, in the system's handler (`docs/browser.md`).
	 * `where` is `"system"` for システムブラウザで開く (the web only, as
	 * `outsideLinks.ts` says); none is 内蔵ブラウザで開く, what a click does.
	 */
	openLink(
		url: string,
		target?: LinkTarget,
		where?: BrowserOpener,
	): Promise<void>;
	/**
	 * Put text on the Mac's clipboard.
	 *
	 * A terminal surface's OSC 52 writes come through here rather than through
	 * `navigator.clipboard`: the browser API is gated on the document being
	 * focused, and the write arrives from tmux at a moment nobody chose
	 * (`ControlToPage` `clipboard`).
	 */
	writeClipboard(text: string): Promise<void>;
	/**
	 * Put a picture on the Mac's clipboard: a diagram of a GUI Agent's answer,
	 * rasterised by the page (`shell/conversation/diagramCopy.ts`). PNG bytes;
	 * main refuses anything that is not one. Main's clipboard for the same
	 * reason as `writeClipboard`: the page's is gated on focus.
	 */
	writeClipboardImage(png: Uint8Array): Promise<void>;
	/**
	 * Put text on the clipboard with an HTML rendering of it beside: a
	 * Markdown preview's copy, which pastes as its source into an editor and
	 * formatted into a document.
	 */
	writeClipboardRich(content: RichClipboardWire): Promise<void>;
	/**
	 * Save a Marp deck of a GUI Agent's answer as a PDF: main asks where, with
	 * a save dialog, and prints `html` — the deck's own markup, one slide a
	 * page — from a hidden window that runs no script and loads nothing
	 * (`main/shell/slideExport.ts`). Resolves to the path written, or
	 * `undefined` when the dialog was cancelled.
	 */
	saveSlidesPdf(request: SlidesPdfRequestWire): Promise<string | undefined>;
	/**
	 * Save slides as PNGs the page has rasterised: one file for one slide,
	 * `<name>-01.png`, `<name>-02.png`… beside the name chosen for several.
	 * Resolves to the paths written, or `[]` when the dialog was cancelled.
	 */
	saveSlideImages(request: SlideImagesRequestWire): Promise<readonly string[]>;
	/**
	 * Put a context menu up over the window, as a native menu — a right-click
	 * on a diagram in a GUI Agent's answer. Resolves to the id chosen, or
	 * `undefined`; the page runs it. `at` is in this page's coordinates.
	 */
	showContextMenu(request: ContextMenuRequestWire): Promise<string | undefined>;
	/**
	 * The Surface runtime.
	 *
	 * There is one, and there used to be two. An Agent had its own namespace
	 * because it had its own provider, its own framing and its own idea of a
	 * screen; now an Agent is a PTY like a pane of a Workspace's layout, so
	 * `agent:<uuid>` is simply another surface key this API answers about,
	 * alongside `page:<workspace>:<pane>`. What the key names is the
	 * resolver's business, not the page's.
	 */
	readonly terminal: DevhubTerminalApi;
	/**
	 * The GUI Agents' conversations. On this page only: it is the page that
	 * draws them, and a second page able to attach would be a second reader
	 * main sends every event to. See `ipc/conversation.ts`.
	 */
	readonly conversation: ConversationApi;
	/**
	 * Dictation into a GUI Agent's composer: the microphone permission, and
	 * the bundled recogniser that turns a recording into words on this Mac.
	 * See `ipc/voice.ts`.
	 */
	readonly voice: VoiceApi;
}

/**
 * What a terminal surface needs from whatever page it is mounted on: the
 * transport, and the two things a PTY can ask of the Mac — a link opened, a
 * copy put on the clipboard. Both the Agents and every terminal pane draw
 * terminals, so this is the fragment the surface reads (`shell/terminal`),
 * and neither page's own bridge has to be reachable from the other's.
 */
export interface TerminalSurfaceBridge {
	/**
	 * `terminal_scroll_mode`: the surface of this key enters its scrollback
	 * mode (`shell/terminal/control/scrollMode.ts`).
	 */
	onTerminalScrollMode(listener: (surfaceKey: string) => void): () => void;
	/**
	 * Whether `path`, a word of the surface's output that could name a file
	 * (`shell/terminal/control/links.ts`), names one: against the
	 * terminal's own directory, on its machine.
	 */
	terminalFileThere(surfaceKey: string, path: string): Promise<boolean>;
	/**
	 * What an Issue reference in the surface's output is resolved against
	 * (`model/issueReferences.ts`): its Workspace's GitHub repository, and
	 * the clones DevHub knows, as the repository status last read them.
	 */
	terminalIssueContext(surfaceKey: string): Promise<IssueContext>;
	/**
	 * A link in the surface's output followed. A file opens by the ordinary
	 * rule; `over`, the glance (Alt added to the click that opens): an
	 * Editor window for a file, a browser view for a web page, over the
	 * surface's own pane, which shows the terminal again when it closes.
	 */
	openTerminalLink(
		surfaceKey: string,
		link: TerminalLinkWire,
		over: boolean,
	): Promise<void>;
	/**
	 * A link clicked: a web page in a Workspace's own browser — `target`'s,
	 * else the page's, else the selected one's — and anything else, or with
	 * no Workspace to show it, in the system's handler (`docs/browser.md`).
	 * `where` is `"system"` for システムブラウザで開く (the web only, as
	 * `outsideLinks.ts` says); none is 内蔵ブラウザで開く, what a click does.
	 */
	openLink(
		url: string,
		target?: LinkTarget,
		where?: BrowserOpener,
	): Promise<void>;
	writeClipboard(text: string): Promise<void>;
	readonly terminal: DevhubTerminalApi;
}

/**
 * One terminal region — of the window's document per Agent terminal (named
 * by its id) and per Workspace's terminal (`ws:<workspace id>`, its layout
 * of panes).
 *
 * The region is its terminal surfaces and nothing else: no header,
 * no buttons. It reads the projection for its name and the appearance
 * for its font, like the Agents page, and asks nothing of its own; closing is
 * main's (`Cmd+Q X`, the shell exiting, `--tell pane close`).
 */
export interface PaneBridge
	extends PageBridge,
		ProjectionBridge,
		AppearanceBridge,
		TerminalSurfaceBridge {
	/**
	 * The Workspace's terminal page is on screen, its area this many cells
	 * (`main/pane/treeLayout.ts`, `shown`): its terminal starts if it has
	 * none. A failure rejects, and the page hands it to main.
	 */
	paneShown(workspaceId: string, area: PaneAreaWire): Promise<void>;
	/**
	 * The person's pointer on the Workspace's layout — a tab chosen, moved
	 * or made, a pane clicked: `pane` words (`model/paneCommands.ts`), run
	 * as the person's, as a binding's or the `:` line's are. A failure
	 * rejects.
	 */
	paneAct(workspaceId: string, words: readonly string[]): Promise<void>;
	/**
	 * A key or a press asked a locked tab for what it refuses: its lock
	 * mark answers, emphasised for a moment.
	 */
	onLockRefused(listener: () => void): () => void;
	/**
	 * A border dragged: the split at `path` of tab `tab` (0-based) shared out
	 * as `sizes`, each child's pixels (`model/layoutTree.ts`, `divide`). A
	 * failure rejects.
	 */
	paneDivide(
		workspaceId: string,
		tab: number,
		path: readonly number[],
		sizes: readonly number[],
	): Promise<void>;
}

/** A Workspace's terminal area, in cells of its font. */
export interface PaneAreaWire {
	readonly cols: number;
	readonly rows: number;
	/** The narrowest pane a split may leave, in the same cells (`LayoutArea.least`). */
	readonly least: { readonly cols: number };
	/** A cell's size in CSS pixels (`LayoutArea.cell`). */
	readonly cell: { readonly width: number; readonly height: number };
}

/** `general.notice_seconds`: how long a toast stays up; `0` is for ever. */
export const DEFAULT_NOTICE_SECONDS = 8;

/** `general.notice_seconds`, the one setting the notices page reads. */
export interface NoticeSettingsWire {
	/** `0` never hides a toast by itself. */
	readonly hideAfterSeconds: number;
}

/** A notice's level; what each means and does is `NOTICE_LEVELS` (`main/shell/noticeBoard.ts`). */
export type NoticeLevel = "error" | "info";

/**
 * A notice on screen, as main's notice board says it (`main/shell/noticeBoard.ts`).
 * The page draws these and holds nothing else: what a button does is a
 * closure in main, reached by the entry's `id` and the button's index.
 */
export interface ToastWire {
	readonly id: number;
	readonly summary: string;
	/** Why, and what to do, in the person's terms. */
	readonly detail?: string;
	readonly level: NoticeLevel;
	/** The buttons' labels, in reading order; the notice's own answer is the last. */
	readonly actions: readonly string[];
	/**
	 * Bound to a condition (`NoticeBoard.conditions`): on screen exactly
	 * while it holds, so neither the notice time nor a close puts it away.
	 */
	readonly bound: boolean;
}

/**
 * The notices' half of the window's bridge (`ShellBridge.notices`): the
 * toasts main's notice board holds, and the gestures on them. No model, by
 * design.
 */
export interface NoticesBridge {
	/**
	 * The toasts on screen, oldest first, whole, whenever they change — and
	 * in answer to `reportListening`, so a page that (re)starts draws what
	 * is up.
	 */
	onNotices(listener: (toasts: readonly ToastWire[]) => void): () => void;
	/** How long a toast stays up; pushed on listening and on every config. */
	onNoticeSettings(
		listener: (settings: NoticeSettingsWire) => void,
	): () => void;
	/** Button `index` of toast `id` was pressed. One way: main runs it. */
	act(id: number, index: number): void;
	/**
	 * Toast `id` left the screen: the person put it away (×, Escape,
	 * `Cmd+Q Shift+D` is main's own), or its time ran out. One way.
	 */
	hide(id: number, reason: "person" | "timeout"): void;
	/** The pointer or the keyboard reached toast `id`: it is read. */
	seen(id: number): void;
	/**
	 * The page is listening for notices: sent once its listeners are in
	 * place, on every (re)load. Main answers with what is on screen.
	 */
	reportListening(): void;
}

/** Everything DevHub stops to ask — `picker.html`. */
export interface PickerBridge
	extends PageBridge,
		ProjectionBridge,
		AppearanceBridge,
		AgentProfilesBridge,
		AgentActionsBridge,
		WorkspaceOpeningBridge {
	/**
	 * The modals that are open, newest last.
	 *
	 * On this bridge and on no other. Main sends `devhub:modals-changed` to
	 * this view directly rather than through `send()`, so the member's absence
	 * elsewhere is not a restriction — it is the truth about which page can
	 * ever hear it.
	 */
	onModals(listener: (modals: readonly OpenModal[]) => void): () => void;
	/**
	 * Take one modal off screen.
	 *
	 * `response` is the button a workbench's own question was answered with;
	 * every other modal has nothing to answer and passes nothing.
	 */
	closeModal(id: string, response?: number | string): Promise<void>;
	/**
	 * The wording, as the person settled on it. Nothing is sent by this call.
	 *
	 * Confirming only removes the reason the queue was refusing to send; the
	 * idle gate is untouched and still decides the instant. See
	 * `main/agent/injection.ts`.
	 */
	confirmInjection(
		agentId: string,
		injectionId: string,
		text: string,
	): Promise<AppOutcome>;
	/** Drop the intent without sending it. The agent keeps running. */
	cancelInjection(agentId: string, injectionId: string): Promise<AppOutcome>;
	/**
	 * Answer the three-way question about a worktree main is closing.
	 *
	 * The page answers a question main asked; it does not decide `--force`.
	 * This used to be `removeWorktree(workspaceId, force)` — a destructive verb
	 * of its own, with the renderer choosing the flag — beside a raw
	 * `request_close_workspace` for the other answer, so one question was
	 * carried out down two paths and only one of them went through the close
	 * rule. `cancel` is the third answer and is the sheet's own dismissal, so
	 * it is not sent.
	 */
	answerWorktreeClose(
		workspaceId: string,
		answer: "close" | "delete",
	): Promise<AppOutcome>;
	/**
	 * Answer the trust question (`trust-review`): the rows the person
	 * checked, each repository or folder with the scope chosen for it. Main
	 * closes the sheet; a row it did not ask about, or a parent not above
	 * the row, is refused.
	 */
	answerTrust(
		batchId: string,
		checked: readonly TrustAnswerWire[],
	): Promise<void>;
	/**
	 * Answer the import's sheet (`cookie-import`): the sites whose cookies
	 * and the sites whose passwords to import. Main closes the sheet; a site
	 * it did not offer, or a kind a site has none of, is refused.
	 */
	answerCookieImport(importId: string, choice: ImportChoice): Promise<void>;
	/**
	 * Stop the lookup a question is waiting for, and kill what it started.
	 *
	 * Any of them — which clones a repository has, which folders a clone could
	 * go into — because they are the same kind of thing and main bounds them all
	 * the same way. It is named for the picker rather than for any one of them
	 * so that the next question with something slow behind it does not arrive
	 * with a second way to say stop.
	 *
	 * On this bridge and on no other, because the picker is the only page that
	 * can start one: a lookup begins when a question is asked and there is never
	 * a second one in flight, so it needs no identifier — "the one that is
	 * running" is the whole of what there is to name.
	 *
	 * This exists because a deadline alone is not an answer to Escape. Main
	 * already bounds the lookup, so nothing runs forever either way; what this
	 * adds is that the `gh` or `git` child dies *when the person stops waiting*
	 * rather than up to twenty seconds later, which is the difference between a
	 * sheet that has let go and one that is still quietly holding on.
	 *
	 * Asking again is how "typing a new query" cancels the old lookup — main
	 * cancels whatever is in flight when a new lookup arrives — so the page only
	 * has to say this for the case where no new question follows.
	 */
	cancelPickerLookup(): Promise<void>;
	/**
	 * Theme: Preview…'s cursor is on this theme now: wear it, for the moment.
	 * Only while that sheet is open; main ignores it otherwise.
	 */
	previewColorTheme(name: string): Promise<void>;
	/**
	 * The earlier sessions of a profile's CLI that ran in `place`, newest
	 * first, read on its machine: the past-session rows of the agent picker.
	 * Throws the reason (`sessions_unreadable`, or the profile's own refusal)
	 * when they cannot be listed.
	 */
	listAgentSessions(
		place: WorkspacePlaceWire,
		profileId: string,
	): Promise<readonly PastSessionWire[]>;
	/** The last exchanges of one listed session, read on demand. */
	previewAgentSession(
		place: WorkspacePlaceWire,
		profileId: string,
		session: string,
		cwd: string,
	): Promise<readonly SessionPreviewLineWire[]>;
	/**
	 * Resume a listed session that ran in another worktree of the place's
	 * repository, in that worktree: its Workspace opened or focused (the
	 * worktree made again on its branch when it is gone) and an Agent of the
	 * profile started there on the session.
	 */
	resumeSessionElsewhere(request: ResumeElsewhereWire): Promise<AppOutcome>;
}

/**
 * The window's one bridge — `index.html`, the window's one document
 * (`docs/window-and-pages.md`).
 *
 * Every region of the window is drawn in this document, so what each of
 * them may ask is one object: the members every region shares are flat
 * (the projection, the appearance, the modals, the links, the clipboard),
 * and the regions main keeps state for per Workspace are reached through
 * an instance (`side`, `editor`, `RegionInstanceWire`), which every request
 * of theirs carries in place of the page that asked.
 */
export interface ShellBridge
	extends ShellPageBridge,
		SidebarBridge,
		AgentsBridge,
		PaneBridge,
		PickerBridge,
		CommandLineBridge {
	/** The notices (`NoticesBridge`). */
	readonly notices: NoticesBridge;
	/**
	 * The document's page notices, its whole set, whenever it moves
	 * (`shell/pageNotices/registry.ts`, `docs/page-notices.md`): said as
	 * DevHub's notices, each naming its page. One way: a press comes back
	 * on `onPageNoticePress`.
	 */
	tellPageNotices(notices: readonly PageNoticeSaidWire[]): void;
	/** A page notice's button, or its close, was pressed: the document runs it. */
	onPageNoticePress(listener: (press: PageNoticePressWire) => void): () => void;
	/** One page host's requests and pushes, bound to its instance. */
	pageHost(instance: number): PageHostBridge;
	/** One Editor's requests and pushes, bound to its instance. */
	editor(instance: number): EditorBridge;
	/**
	 * The key-binding table's part the Editor's engine resolves
	 * (`model/keybindings.ts`), every Editor's and every code view's: as it
	 * stands, then every change of the settings.
	 */
	onEditorKeybindings(
		listener: (keybindings: EditorKeybindingsWire) => void,
	): () => void;

	/**
	 * A DevHub command a binding of an engine the document itself owns names
	 * (the command line with no Editor, a page host's code views): run for the
	 * Workspace in view, as an Editor's `runBoundCommand` is for its own. A
	 * failure rejects, and the engine says it.
	 */
	runBoundCommand(command: string, args: readonly string[]): Promise<void>;
	/**
	 * The system clipboard's text: what the command line the document owns
	 * keeps as its `"+` (`shell/window/documentLine.ts`), as an Editor's
	 * `readClipboard` is its.
	 */
	readClipboard(): Promise<string>;

	/**
	 * The path on this machine of a file dropped from the OS
	 * (`shell/pageDrops/router.ts`): Electron's `webUtils.getPathForFile`,
	 * which only a preload can call; `""` for a `File` not backed by one on
	 * disk.
	 */
	pathForFile(file: File): string;
	/**
	 * Files from the OS dropped on an Agent's page (`docs/page-drops.md`):
	 * the person chooses, in the quick pick, how they go in — their paths as
	 * they are, copied into the Workspace's folder (`DROPPED_FILES`, each
	 * under a free name, never over a file; refused for a Workspace on
	 * another machine, with why), or, with `canAttach`, attached as
	 * pictures. Resolves to what was chosen and, for a copy, what it made.
	 * No Workspace (a task with none open on this Mac): the copy is offered
	 * unavailable, saying why.
	 */
	placeDroppedFiles(
		workspaceId: string | undefined,
		paths: readonly string[],
		canAttach: boolean,
	): Promise<DropPlacementWire>;

	/**
	 * The Editor's theme and font, as main publishes it, then each change:
	 * the document wears it (`wearEditorTheme`), so every Monaco it draws,
	 * the Editors and the command line included, is drawn as the Editor is.
	 */
	onEditorTheme(listener: (theme: EditorThemeWire) => void): () => void;
	/**
	 * The settings' global layers, as main has them, then each change: the
	 * settings of the command line the document opens itself (`<D-q>:`).
	 */
	onEditorSettings(listener: (layers: EditorSettingsWire) => void): () => void;

	/**
	 * What the window holds (`WindowArrangementWire`): as it is when the
	 * document starts listening, then each change.
	 */
	/** What the window holds now, asked (a tree read after a command's answer). */
	getWindowArrangement(): Promise<WindowArrangementWire>;
	onWindowArrangement(
		listener: (arrangement: WindowArrangementWire) => void,
	): () => void;
	/**
	 * Main placed the keyboard (`KeyboardPlacementWire`): the document puts
	 * its focus in that region. As it is when the document starts listening,
	 * then each placement.
	 */
	onPlaceKeyboard(
		listener: (placement: KeyboardPlacementWire) => void,
	): () => void;
	/** The document's focus moved to another region. One way. */
	contentFocused(focus: ContentFocusWire): void;
	/** The focus is where placement `sequence` put it. One way. */
	keyboardLanded(sequence: number): void;
	/** How a landed placement held, checked once settled. One way. */
	keyboardChecked(check: KeyboardCheckWire): void;
	/**
	 * The pointer rests on a link to the web (`statusBar/linkRest.ts`): main
	 * opens a connection to its origin in the profile a click opens it in —
	 * `inTab`'s, for a link in that browser tab's page — and loads nothing.
	 * One way.
	 */
	linkRested(url: string, inTab?: BrowserTabRef): void;
	/** Where every browser page on screen is laid (`BrowserPlacesWire`). One way. */
	browserPlaces(places: BrowserPlacesWire): void;
	/** A page's still, for its place while something is drawn over it. */
	onBrowserStill(listener: (still: BrowserStillWire) => void): () => void;
	/** Put the keys in a browser page (a placement on its pane). One way. */
	focusBrowserPage(page: BrowserTabRef): void;
	/**
	 * The document put its focus on one of its own elements while a browser
	 * page held the keys: main gives the document the keys back. One way.
	 */
	documentTookKeys(): void;
	/** The browser page that holds the keys now, or none. */
	onBrowserPageFocus(
		listener: (page: BrowserTabRef | undefined) => void,
	): () => void;
	/** The link under the pointer in a browser page (`BrowserTargetUrlWire`). */
	onBrowserTargetUrl(
		listener: (target: BrowserTargetUrlWire) => void,
	): () => void;
}

/** An earlier session to go on with in the worktree it ran in. */
export interface ResumeElsewhereWire {
	/** The folder the list was read for, on its machine: the repository, and the machine. */
	readonly place: WorkspacePlaceWire;
	readonly profileId: string;
	readonly session: string;
	readonly worktree: SessionWorktreeWire;
	/** Where the CLI said it ran. */
	readonly cwd?: string;
}

/** The branches the workspace picker offers, and the repository they are of. */
export interface BranchListWire {
	/** The folder git was asked in, on its machine: where a worktree is made from. */
	readonly place: WorkspacePlaceWire;
	/** The repository's name, for the rows to say whose branches they are. */
	readonly repository: string;
	/** Newest commit first. */
	readonly branches: readonly BranchWire[];
}

export interface BranchWire {
	readonly name: string;
	/** The remote it is only on, when there is no local branch of the name yet. */
	readonly remote?: string;
	/** Its tip's commit time, in ms since the epoch. */
	readonly committedAt: number;
	/** The folder it is checked out in, when it is. */
	readonly worktree?: string;
	/** That folder is open as a Workspace now. */
	readonly open: boolean;
}

/** Which earlier sessions a picker lists: the Workspace's directory's, or every directory's. */
export type SessionScopeWire = "here" | "everywhere";

/** One earlier session of an Agent's CLI, as the resume picker and the agent picker list it. */
export interface PastSessionWire {
	/**
	 * What resuming it hands the CLI — `/resume`, or a launch's `resume`:
	 * Claude's session id, Codex's thread id.
	 */
	readonly id: string;
	readonly title: string;
	/** When it last changed, in ms since the epoch, when the CLI says. */
	readonly updatedAt?: number;
	/** The directory it ran in, when the CLI says. */
	readonly cwd?: string;
	/** The git branch it was last on, when the CLI recorded one. */
	readonly branch?: string;
	/**
	 * Whether an Agent in the Workspace can go on with it. Claude resumes a
	 * session only in the directory it ran in; the picker shows another
	 * directory's and says so rather than offering it.
	 */
	readonly resumableHere: boolean;
	/**
	 * It ran in another worktree of the Workspace's repository, on another
	 * branch: which one. Choosing it resumes it there — that worktree's
	 * Workspace, opened or focused, or the worktree made again when it is
	 * gone — rather than in the Workspace the list was asked for.
	 */
	readonly worktree?: SessionWorktreeWire;
	/** The name a person gave the Agent that ran it, when one did. */
	readonly agentName?: string;
}

/** The worktree an earlier session ran in, when it is not the Workspace's own. */
export interface SessionWorktreeWire {
	/** The worktree's folder: where it is, or was. */
	readonly root: string;
	/** The branch checked out there, or the one the CLI last recorded. */
	readonly branch?: string;
	/**
	 * The folder is still a worktree of the repository. When it is not,
	 * choosing the row makes it again (`shell/sessionWorktree.ts`).
	 */
	readonly present: boolean;
}

/** One message of a session's last exchanges, as the resume picker previews it. */
export interface SessionPreviewLineWire {
	readonly role: "person" | "agent";
	readonly text: string;
}

/**
 * Channel names, for every page there is.
 *
 * Requests are `invoke`/`handle`, except the ones that answer nothing and
 * cannot (`raiseFailure`, `toastsSize`, `noticeAct`, `noticeHide`,
 * `noticeSeen`, `showTooltip`, `hideTooltip`, `releaseTooltip`,
 * `tooltipSize`, `tooltipPointer`); the rest
 * are pushes. No
 * page reaches all of them — which page may spell which is decided by the
 * preload it was loaded with, and stated by the bridge interfaces above.
 */
/**
 * One tab of a Workspace's browser, as its page host's strip draws it
 * (`docs/browser.md`).
 */
export interface BrowserTabWire {
	readonly id: number;
	readonly title: string;
	readonly url: string;
	readonly loading: boolean;
	readonly canGoBack: boolean;
	readonly canGoForward: boolean;
	/** Its session is not kept: an in-memory profile, gone when it closes. */
	readonly incognito: boolean;
	/** Its container: 0 the full session, 1, 2, 3 … a secret container. */
	readonly container: number;
	/**
	 * The trusted folder whose local files its container serves, by real
	 * path: that container is the folder's, not a secret one
	 * (`model/browserContainer.ts`).
	 */
	readonly folder?: string;
	/**
	 * The Agent whose container it is in, as the Sidebar names it, and the
	 * container's name there; absent: the person's.
	 */
	readonly owner?: string;
	readonly containerName?: string;
	/** The Agent operating it, by name (its turn acted on it, until the turn ends): the strip says so on the tab. */
	readonly actor?: string;
	/** Why its page shows nothing: the pane draws this, with a reload, in the page's place. */
	readonly problem?: BrowserPageProblemWire;
	/**
	 * Kept from the last run and not loaded yet (#389): `url` and `title`
	 * are as they were kept, and the pane says so in the page's place. It
	 * loads once it is shown.
	 */
	readonly unloaded?: true;
}

/**
 * Why a tab's page shows nothing (`docs/browser.md`). Electron draws neither
 * case itself — a failed navigation leaves an empty white document, a
 * renderer that went leaves no picture at all — so the pane says it.
 */
export type BrowserPageProblemWire =
	| {
			/** Its last main-frame navigation failed: DNS, refused, TLS, … */
			readonly kind: "failed";
			readonly url: string;
			/** Chromium's net error: -105 and `ERR_NAME_NOT_RESOLVED`. */
			readonly code: number;
			readonly error: string;
	  }
	| {
			/** Its renderer went: crashed, killed, out of memory. */
			readonly kind: "crashed";
			/** Electron's `render-process-gone` reason: `crashed`, `killed`, `oom`, … */
			readonly reason: string;
	  };

/**
 * A page's downloads, asked of the person as a site's permission
 * (`main/browser/session.ts`): the permission's name in a prompt, and
 * where what they said for good is kept.
 */
export const DOWNLOAD_PERMISSION = "download";

/** A Workspace's browser, as its page host's toolbar draws it. */
export interface BrowserChromeWire {
	/** Who has it: an Agent, or the person (they took over, or were asked). */
	readonly holder: "agent" | "person";
	/**
	 * The tab in front is operated: an Agent's turn acted on it, until the
	 * turn ends (`model/appModel.ts` `touches`). It takes none of the
	 * person's input until they take over.
	 */
	readonly operated: boolean;
	/** Which Agent, by name: the one operating the tab in front, or the one that asked. */
	readonly actor?: string;
	/** What it did last, in its words. */
	readonly lastAction?: string;
	/** What an Agent asked the person, while it waits for the hand-back. */
	readonly ask?: string;
	/** CDP connections open to this browser. */
	readonly connections: number;
	readonly tabs: readonly BrowserTabWire[];
	readonly activeTab?: number;
	/** The tab in front: its address, title and history. */
	readonly url: string;
	readonly title: string;
	readonly loading: boolean;
	readonly canGoBack: boolean;
	readonly canGoForward: boolean;
	/** A question a page asked, for the person only (`DOWNLOAD_PERMISSION` among them). */
	readonly prompt?:
		| {
				readonly id: number;
				readonly kind: "permission";
				/** The site; empty for a download whose page is on no site. */
				readonly origin: string;
				readonly permission: string;
				/** A download's file name (`permission` "download"). */
				readonly file?: string;
				/**
				 * Whether an answer for good is kept: a site of the kept
				 * profile. Elsewhere (a secret container, an incognito tab,
				 * a local folder, a page on no site) only this once is asked.
				 */
				readonly keepable: boolean;
		  }
		| { readonly id: number; readonly kind: "external"; readonly url: string }
		| BrowserDialogPromptWire;
	readonly downloads: readonly {
		readonly id: number;
		readonly name: string;
		readonly state: "progressing" | "completed" | "cancelled" | "interrupted";
		readonly received: number;
		readonly total: number;
		/** Paused while the person is asked whether the site may download. */
		readonly waiting?: true;
	}[];
	/** The person's comments on elements of the pages, waiting to be sent (`docs/browser.md`, "Comments on a page"). */
	readonly comments?: BrowserCommentsWire;
}

/**
 * A page's JavaScript dialog (`alert`, `confirm`, `prompt`) or its ask to
 * stay as it is left (`beforeunload`), as the pane's question
 * (`main/browser/pageDialogs.ts`): never a native box. Answered here by the
 * person, or by the Agent whose page it is, whichever comes first.
 */
export interface BrowserDialogPromptWire {
	readonly id: number;
	readonly kind: "dialog";
	readonly dialogType: "alert" | "confirm" | "prompt" | "beforeunload";
	/** The site that asks. */
	readonly origin: string;
	/** The page's words (empty for `beforeunload`). */
	readonly message: string;
	/** A prompt's field at first. */
	readonly defaultText?: string;
	/** The Agent whose page it is, by name: it may answer it too. */
	readonly agent?: string;
}

/** The comments drawer under the toolbar. */
export interface BrowserCommentsWire {
	/** Picking an element in the tab in front: hover highlights, a click adds a comment, Esc stops. */
	readonly picking: boolean;
	/** Picking one element for this extension (`browser.pickElement`), by its name: not a comment of the drawer's. */
	readonly for?: string;
	readonly items: readonly BrowserCommentWire[];
	/** The Agent Send delivers to, by name; absent when the Workspace has none. */
	readonly to?: string;
	/** What the last thing done to the comments came to. */
	readonly note?: {
		readonly tone: "done" | "error";
		readonly text: string;
	};
}

/** One comment in the drawer: its number is its pin's. */
export interface BrowserCommentWire {
	readonly id: string;
	readonly n: number;
	readonly url: string;
	readonly title: string;
	readonly tag: string;
	readonly text: string;
	readonly selector: string;
	readonly comment: string;
	/**
	 * `here`: on the page in front and found there (its pin is drawn);
	 * `detached`: on that page, and the page no longer has it; `elsewhere`:
	 * on another page.
	 */
	readonly where: "here" | "detached" | "elsewhere";
}

/** What a Workspace's browser panes draw: its browser's chrome (`BrowserPage`). */
export interface PageHostWire {
	readonly workspaceId: string;
	readonly browser: BrowserChromeWire;
}

/**
 * A Workspace's group chat as its グループ tab draws it
 * (`docs/group-chat.md`): the members, the log, who holds the floor and who
 * is due, what is held for the person, and the control's budget.
 */
export interface GroupWire {
	readonly workspaceId: string;
	readonly members: readonly GroupMemberWire[];
	/** The Workspace's agents not in the group: each joins, or says why not. */
	readonly others: readonly {
		readonly agentId: string;
		readonly name: string;
		/** Why it cannot join (a terminal, the orchestrator's); absent: it can. */
		readonly refusal?: string;
	}[];
	readonly log: readonly GroupEntry[];
	/** The turn handed out, by handle. */
	readonly floor?: {
		readonly agentId: string;
		readonly handle: string;
		/**
		 * `waiting`: its message waits for it to be at its prompt — `busy`
		 * at work on its own, `asking` the person something; `answering`:
		 * its group turn runs.
		 */
		readonly state: "waiting" | "busy" | "asking" | "answering";
		/** Its message is not written yet: the person may skip it. */
		readonly skippable: boolean;
	};
	/** The turns due after it, by handle, in order. */
	readonly queue: readonly string[];
	/** 指名 held for the person: `asker → asked`. */
	readonly held: readonly string[];
	/** Turns 指名 may still start this round. */
	readonly left: number;
	/** The control's value: the budget a round starts with. */
	readonly budget: number;
	/** A 発言 came while the tab was not on screen. */
	readonly unread: boolean;
}

export interface GroupMemberWire {
	readonly agentId: string;
	readonly handle: string;
	readonly name: string;
	readonly kind: string;
	readonly status: string;
}

/** Something the person did on the グループ tab. */
export type GroupAction =
	| { readonly kind: "send"; readonly text: string }
	| { readonly kind: "join"; readonly agentId: string }
	| { readonly kind: "leave"; readonly agentId: string }
	| {
			readonly kind: "rename";
			readonly agentId: string;
			readonly handle: string;
	  }
	| { readonly kind: "skip" }
	| { readonly kind: "continue"; readonly by: number }
	| { readonly kind: "stop" }
	| { readonly kind: "budget"; readonly budget: number }
	/** Show the member's pane (its whole turn). */
	| { readonly kind: "open-agent"; readonly agentId: string }
	/** The tab is on screen: what came is read. */
	| { readonly kind: "read" };

/**
 * Something the person did in a page host's page that acts on what was
 * pressed (a tab, a prompt, a comment) or answers what is in front of it
 * (the Agent's driving). A browser pane's acts on its page — Back, reload,
 * a new tab, … — are commands (`BrowserCommandId`), which its buttons run
 * as its keys do.
 */
export type PageHostAction =
	| { readonly kind: "navigate"; readonly url: string }
	| { readonly kind: "select-tab"; readonly id: number }
	| { readonly kind: "close-tab"; readonly id: number }
	| { readonly kind: "move-tab"; readonly id: number; readonly index: number }
	| { readonly kind: "take-over" }
	| { readonly kind: "hand-back" }
	| { readonly kind: "decline"; readonly words: string }
	| {
			readonly kind: "answer-prompt";
			readonly id: number;
			readonly allow: boolean;
			readonly remember: boolean;
			/** A page's prompt dialog: what the person typed. */
			readonly text?: string;
	  }
	| { readonly kind: "show-download"; readonly id: number }
	| { readonly kind: "focus-page" }
	| {
			readonly kind: "comment-edit";
			readonly id: string;
			readonly text: string;
	  }
	| { readonly kind: "comment-remove"; readonly id: string }
	/** Send every comment to the Agent, with the words as the drawer has them now. */
	| {
			readonly kind: "comment-send";
			readonly texts: readonly { readonly id: string; readonly text: string }[];
	  };

/**
 * A page host's page (`PageApp`): the tab strip
 * (ターミナル, ブラウザ), the browser's toolbar and its tabs, what the
 * browser says (an Agent driving, an Agent asking, a site asking), and the
 * terminal's empty state. Everything it draws is main's; everything it does
 * is an `act`.
 */
/**
 * A page host's half of the window's bridge, bound to one instance of it
 * (`ShellBridge.side`): its tab strip, its browser's chrome and what the
 * browser says.
 */
export interface PageHostBridge {
	getPageHost(): Promise<PageHostWire>;
	/** The Workspace's group chat (the グループ tab). */
	getGroup(): Promise<GroupWire>;
	onGroup(listener: (group: GroupWire) => void): () => void;
	groupAct(action: GroupAction): Promise<void>;
	onPageHost(listener: (side: PageHostWire) => void): () => void;
	act(action: PageHostAction): Promise<void>;
	/** `Cmd+L` from the page: put the keys in the address. */
	onFocusAddress(listener: () => void): () => void;
	/**
	 * The area (re)started and wants its port to the UI host, for its
	 * extension tabs: it arrives as a window message
	 * (`EXTENSION_HOST_PORT_MESSAGE`, the port transferred with it), posted
	 * by this preload, as the Editor page's do.
	 */
	startPageHostPages(): void;
	/**
	 * An extension page's question in the quick pick (a row's menu, `g?`):
	 * the row's index, the text typed, or -1 when cancelled.
	 */
	askPage(request: QuickPickRequestWire): Promise<number | string>;
	/**
	 * What a view of an extension page tells the person (a search that
	 * went round, a change refused in a read-only view): a notice, as
	 * everything DevHub says is.
	 */
	tellPage(said: PageSaidWire): Promise<void>;
	/** A view's `<D-c>`: main's clipboard, as the Editor's. */
	writeClipboard(text: string): Promise<void>;
	/** An extension page's web frames. */
	readonly frames: WebFramesBridge;
}

/** Main asks a page for a file of one of its web frames. */
export interface WebFrameReadWire {
	readonly id: number;
	/** The frame's token: the host of its `devhub-frame://` URL. */
	readonly token: string;
	/** Under the frame's directory, decoded. */
	readonly path: string;
}

/** The page's answer: the bytes, or why there are none. */
export type WebFrameAnswerWire =
	| { readonly id: number; readonly bytes: Uint8Array }
	| { readonly id: number; readonly error: string };

/**
 * A page's web frames (`main/shell/framesProtocol.ts`): a frame's
 * token is registered before its iframe loads (main serves
 * `devhub-frame://<token>/` only to the page that registered it), and main
 * asks the page for each file the frame loads.
 */
/**
 * What a frame whose token serves no more says in its place: closed (its
 * view went, or DevHub restarted the page), so the person opens the page
 * again. Main's refusal and the window's answer alike.
 */
export const FRAME_GONE =
	"このフレームは閉じられています。ページを開き直してください。";

export interface WebFramesBridge {
	register(token: string): Promise<void>;
	unregister(token: string): void;
	onRead(listener: (request: WebFrameReadWire) => void): () => void;
	answer(answer: WebFrameAnswerWire): void;
}

/**
 * What the Editor page starts from (`editor.html#<workspace id>`): the
 * Workspace's folder (Vim's cwd) and the session main kept for it
 * (`main/editorHost/session.ts`), as `serializeSession` wrote it.
 */
export interface EditorStartWire {
	/** The Workspace's id (`EditorSettingsWire.workspaces`). */
	readonly workspace: string;
	readonly root: string;
	/** The Workspace machine's home directory (`~` in file names). */
	readonly home: string;
	/**
	 * The Workspace's machine when it is not this Mac (an SSH or Tailscale
	 * host), as a sentence names it: a file dropped from this Mac's Finder
	 * cannot be opened there (`editor/page/drops.ts`). Absent: this Mac.
	 */
	readonly remote?: string;
	readonly session?: string;
	/**
	 * The values this Workspace's buffers and windows had when its page was
	 * last discarded (`OptionStore.locals`): kept in memory for this run.
	 */
	readonly settings?: EditorLocalSettingsWire;
	/** The enabled Editor extensions' ex commands: one `:Name` each, defined at start. */
	readonly commands: readonly EditorCommandWire[];
	/** Hot exit (`main/editorHost/hotExit.ts`): the modified buffers kept for this Workspace. */
	readonly hotExit?: readonly EditorHotExitBufferWire[];
	/**
	 * Where each window was scrolled when this Workspace's page was last
	 * discarded (`main/shell/livePages.ts`): kept in memory for this run.
	 */
	readonly views?: readonly EditorViewWire[];
	/**
	 * The file tree as this Workspace's page was last discarded
	 * (`FileTree.kept`): its folders open, its cursor and its scroll.
	 */
	readonly fileTree?: EditorFileTreeViewWire;
}

/**
 * The file tree as its page went (`FileTree.kept`): what the page made
 * again shows it from, the folders listed again.
 */
export interface EditorFileTreeViewWire {
	readonly root: string;
	/** The folders open, each an absolute path under `root`. */
	readonly expanded: readonly string[];
	/** The cursor's row's path. */
	readonly cursor?: string;
	/** How far its rows were scrolled, in pixels. */
	readonly scrollTop: number;
}

/** A window's view (Monaco's `ICodeEditorViewState`) as its page went, with the buffer it showed. */
export interface EditorViewWire {
	readonly window: number;
	readonly buffer: number;
	readonly state: unknown;
}

/** One entry of a directory the file tree lists. */
export interface EditorDirEntryWire {
	readonly name: string;
	readonly directory: boolean;
}

/** A directory's entries, as the file tree lists it (`main/editorHost/files.ts`). */
export type EditorListingWire =
	| {
			readonly kind: "entries";
			readonly entries: readonly EditorDirEntryWire[];
	  }
	| { readonly kind: "failed"; readonly reason: string };

/** A followed directory's entries changed. */
export interface EditorDirectoryChangeWire {
	readonly directory: string;
	readonly listing: EditorListingWire;
}

/** A create, rename or delete (a workspace edit's, `workspaceEdit.ts`): done, or why not. */
export type EditorPathDoneWire =
	| { readonly kind: "done" }
	| { readonly kind: "failed"; readonly reason: string };

/**
 * One file operation of the file tree's (`main/editorHost/files.ts`
 * `treeOp`), confined to `root`, the tree's root: every path it touches
 * resolves (symbolic links followed) under it, and the root itself is never
 * renamed, moved or trashed.
 *
 * - `create`: a directory or an empty file, and the directories on the way;
 * - `rename`: refused when `to` is taken;
 * - `transfer`: `paths` moved or copied into `folder`, each under a free
 *   name (`freeName`: `a copy.txt`), never overwriting; `outside`: files
 *   from the OS (a drop), copied in from outside the root;
 * - `trash`: to the Trash (`shell.trashItem`), never deleted for good: on
 *   another machine, refused.
 */
export type EditorTreeOpWire =
	| {
			readonly kind: "create";
			readonly root: string;
			readonly path: string;
			readonly directory: boolean;
	  }
	| {
			readonly kind: "rename";
			readonly root: string;
			readonly from: string;
			readonly to: string;
	  }
	| {
			readonly kind: "transfer";
			readonly root: string;
			readonly way: TransferWay;
			readonly paths: readonly string[];
			readonly folder: string;
			readonly outside?: true;
	  }
	| {
			readonly kind: "trash";
			readonly root: string;
			readonly paths: readonly string[];
	  };

/** What a tree operation did: each path it made (`from` where it came from), and each it could not, with why. */
export interface EditorTreeDoneWire {
	readonly done: readonly {
		readonly from?: string;
		readonly path: string;
	}[];
	readonly failed: readonly {
		readonly path: string;
		readonly reason: string;
	}[];
}

/**
 * How files dropped on an Agent's page went in (`placeDroppedFiles`):
 * their paths as they are, copied into the Workspace's folder (each copy
 * made, with where it came from, and each that could not be, with why),
 * attached as pictures, or not at all (the question cancelled).
 */
export type DropPlacementWire =
	| { readonly kind: "as-is" }
	| { readonly kind: "attach" }
	| { readonly kind: "cancelled" }
	| ({ readonly kind: "copied" } & EditorTreeDoneWire);

/**
 * A modified buffer as hot exit keeps it (`docs/editor.md` "Hot exit"):
 * its text, which buffer it was (its number, a file's path or untitled),
 * the hash of the disk version it was read at and its cursors.
 */
export interface EditorHotExitBufferWire {
	readonly number: number;
	readonly kind: "file" | "untitled";
	/** A file's absolute path: on the Workspace's machine, or in its container with `on`. */
	readonly path?: string;
	/** A container file's (`FileRef.on`); absent: the machine's. */
	readonly on?: "toolchain";
	/** Without the BOM; line ends as the buffer has them. */
	readonly text: string;
	/** The hash the buffer was read or last written at; `null`: not on disk then. */
	readonly base: string | null;
	readonly bom: boolean;
	/** The encoding it is written in (`editor.encoding`). */
	readonly encoding: TextEncoding;
	/** The primary cursor's place, a fallback for a buffer the session does not show. */
	readonly cursor: { readonly lineNumber: number; readonly column: number };
}

/**
 * A modified buffer the page sends to be kept (`main/editorHost/hotExit.ts`):
 * what `EditorHotExitBufferWire` says of it, and its text as the chunks of
 * its model's snapshot (`ITextModel.createSnapshot`), not one string.
 */
export type EditorBackupWire = Omit<EditorHotExitBufferWire, "text"> & {
	readonly chunks: readonly string[];
};

/**
 * What the Editor resolves of the key-binding table (`model/keybindings.ts`,
 * `editorKeybindingsWire`): the person's bindings in its modes, and the
 * keys main's layer takes before the Editor sees them.
 */
/** The Editor's settings' global layers (`OptionStore.setLayers`): by key. */
export interface EditorSettingsWire {
	/**
	 * The enabled extensions' settings, declared as DevHub's own are
	 * (`extensionSettingDeclarations`): keyed `<name>.<setting>`.
	 */
	readonly declarations: readonly SettingDeclaration[];
	/**
	 * The files' values: `settings.toml`'s (`[editor]` and
	 * `[language.<id>.editor]`), and the extensions' settings from the
	 * person's `editor-settings.toml` (the tree of what has no Workspace).
	 */
	readonly file: FileValues;
	/**
	 * The extensions' settings from each Workspace's settings tree (its own
	 * files over the person's, as trust lets them), by Workspace id: a
	 * Workspace's page reads these in place of the person's.
	 */
	readonly workspaces: Readonly<Record<string, FileValues>>;
	/** Set for this run (`:setglobal`, `:setlanguage`, an extension's `settings.set`). */
	readonly run: FileValues;
}

/** A page's buffers' and windows' own setting values, by id (`OptionStore.locals`). */
export interface EditorLocalSettingsWire {
	readonly buffers: readonly {
		readonly id: number;
		readonly values: Readonly<Record<string, boolean | number | string>>;
	}[];
	readonly windows: readonly {
		readonly id: number;
		readonly values: Readonly<Record<string, boolean | number | string>>;
	}[];
}

export interface EditorKeybindingsWire {
	readonly bindings: readonly {
		/** Vim notation. */
		readonly keys: string;
		readonly place: EditorMode;
		readonly command: string;
		readonly args: readonly string[];
		/** `keybindings[3]`. */
		readonly source: string;
	}[];
	/** Each `global` binding: its keys (Vim notation) and what it runs. */
	readonly taken: readonly {
		readonly keys: string;
		readonly command: string;
		readonly source: string;
	}[];
	/** Each page place's table (`model/pagePlaces.ts`): DevHub's defaults after the person's word. */
	readonly places: Readonly<
		Record<
			PagePlaceName,
			readonly {
				readonly keys: string;
				readonly command: string;
				readonly source: string;
			}[]
		>
	>;
}

/** The Editor's theme (`model/themes/monacoTheme.ts`) and DevHub's monospace font. */
export interface EditorThemeWire {
	readonly theme: EditorTheme;
	readonly fontFamily: string;
	readonly fontSize: number;
	/** `[appearance] terminal_line_height`: the row, as the terminal panes take it. */
	readonly lineHeight: number;
}

/**
 * Which file, and on which side of a Workspace (`docs/container-workspaces.md`,
 * "Path mapping"): `machine`, an absolute path on the Workspace's machine,
 * where its files are and what every buffer names today; `toolchain`, an
 * absolute path in its toolchain — a **container file**, outside every mount,
 * read and written through the toolchain runtime. Without a container the
 * toolchain is the machine, and a file is always `machine`.
 */
export interface FileRef {
	readonly on: "machine" | "toolchain";
	readonly path: string;
}

/**
 * How a read takes a file's bytes as text (`main/editorHost/textEncoding.ts`):
 * in `encoding` (`:reopen`), or in the one found, with `fallback`
 * (`editor.fallback_encoding`) when Shift_JIS and EUC-JP both read it.
 */
export interface EditorDecodingWire {
	readonly encoding?: TextEncoding;
	readonly fallback: FallbackEncoding;
}

/** A file as the Editor reads it (`main/editorHost/files.ts`). */
export type EditorFileReadWire =
	| {
			readonly kind: "text";
			/** Without the BOM; line ends as the file has them. */
			readonly text: string;
			readonly encoding: TextEncoding;
			readonly bom: boolean;
			/** The other encoding it reads in, when the fallback chose (`EditorDecodingWire`). */
			readonly ambiguous?: TextEncoding;
			/** sha256 of the file's bytes. */
			readonly hash: string;
	  }
	/** Nothing at the path: a new file. */
	| { readonly kind: "absent" }
	/**
	 * Past VS Code's large-file confirmation limit (10 MB on another
	 * machine): read only once the person says so (`readEditorFile`'s `large`).
	 */
	| { readonly kind: "large"; readonly bytes: number }
	/**
	 * Not opened, and why (`binary or not UTF-8, not opened`): the file's
	 * state, which the Editor says as Vim would. `failed` when the read
	 * itself failed (the machine, the connection): DevHub's failure, which
	 * the page hands to main's notices instead.
	 */
	| {
			readonly kind: "refused";
			readonly reason: string;
			readonly failed?: true;
	  };

/** `:w`: the text, and the hash the buffer was read at (`null`: the file was not there). */
export interface EditorFileWriteWire {
	readonly file: FileRef;
	/** Without the BOM; its line ends are written as they are. */
	readonly text: string;
	/** What it is written in: a character the encoding has not refuses the write. */
	readonly encoding: TextEncoding;
	readonly bom: boolean;
	readonly hash: string | null;
	/** `:w!`: write whatever is on disk now. */
	readonly force: boolean;
}

export type EditorFileWrittenWire =
	| {
			readonly kind: "written";
			readonly hash: string;
			/** The bytes written, BOM included. */
			readonly bytes: number;
			/** The file was not there before. */
			readonly created: boolean;
	  }
	/** The file is not what the buffer was read at (`E949`). */
	| { readonly kind: "changed" }
	| { readonly kind: "failed"; readonly reason: string };

/** A watched file changed on disk: what it reads now (`absent`: deleted). */
export interface EditorFileChangeWire {
	readonly file: FileRef;
	readonly read: EditorFileReadWire;
}

/** An extension's `info` or `log` for the Editor to show (the command line). */
export interface EditorShowExtensionWire {
	/** Its `owner/repo`. */
	readonly extension: string;
	readonly what: "info" | "log";
}

/**
 * A file main opens in the Editor (`docs/editor.md` "Opening a file from
 * outside"): an absolute path on the Workspace's machine, at a 1-based line
 * and column. `wait`: a `devhub --wait` follows it, so the page says when
 * it is closed (`tellEditorClosed`).
 */
export interface EditorOpenWire {
	readonly path: string;
	readonly line?: number;
	readonly column?: number;
	readonly wait: boolean;
	/** An extension's `editor.open`: a new window as `:sp`, `:vs` or `:tabe` makes it. */
	readonly split?: "horizontal" | "vertical" | "tab";
	/**
	 * `false`: an Agent's open (`devhub <file>` run in its pane), which never
	 * takes the person's keyboard (#335). Absent: a person's, which does.
	 */
	readonly focus?: false;
}

/**
 * One window of an Editor page, as the page says its windows
 * (`tellEditorWindows`): the subject of its place in the Workspace's tree
 * (`main/pane/editorPages.ts`), what the place is called (its buffer's
 * name), and its buffer, by number, with whether it is modified: closing
 * the last windows on a modified buffer is refused.
 */
export interface EditorWindowWire {
	/** The window's number, as the subject id its place shows. */
	readonly id: string;
	readonly label: string;
	readonly buffer: number;
	readonly modified?: true;
	/**
	 * Where its buffer's file lives (`PaneContext`): a container file's
	 * folder in the container, a machine file's folder; absent for a
	 * buffer of no file.
	 */
	readonly context?: { readonly container?: true; readonly cwd: string };
	/** It shows the file tree (`session/fileTree.ts`). */
	readonly files?: true;
}

/**
 * What the tree asks of an Editor page about its windows
 * (`onEditorPaneAsk`): a window for a new place (`open`: showing
 * `buffer` (`"new"`: a new empty one; `"files"`: the file tree's), else `from`'s, else a new empty
 * buffer; with `from`'s cursors),
 * or windows whose places closed (`close`; `force`: a modified buffer no
 * window shows any more is dropped). Answered by `answerEditorPane`.
 */
export type EditorPaneAskWire =
	| {
			readonly id: number;
			readonly kind: "open";
			readonly buffer?: number | "new" | "files";
			readonly from?: string;
			readonly file?: {
				readonly path: string;
				readonly line?: number;
				readonly column?: number;
			};
	  }
	| {
			readonly id: number;
			readonly kind: "close";
			readonly windows: readonly string[];
			readonly force: boolean;
	  };

/** An Editor page's answer to a place ask: the window made, done, or why not. */
export type EditorPaneAnswerWire =
	| { readonly window: string }
	| { readonly done: true }
	| { readonly error: string };

/** What the page takes once it is ready: the opens held for it, and the files still waited on. */
export interface EditorOpensWire {
	readonly opens: readonly EditorOpenWire[];
	readonly waited: readonly string[];
}

/**
 * The Editor page's bridge (`docs/editor.md` "The page"). Which Workspace
 * it edits is its fragment; main answers by the asking page.
 */
export interface ShellRequestWire {
	readonly command: string;
	readonly stdin?: string;
	/** `:machine`: on the Workspace's machine; otherwise in its toolchain. */
	readonly machine?: true;
	/** The machine's absolute paths `%` put in `command` (offsets), for the toolchain to rename. */
	readonly paths?: readonly { readonly start: number; readonly end: number }[];
}

/** What `:!` and its kin got back: each request's output (stdout and stderr as written) and exit, or why not. */
export type ShellOutcomeWire =
	| {
			readonly results: readonly {
				readonly output: string;
				readonly code: number | null;
				readonly signal: string | null;
			}[];
	  }
	| { readonly error: string };

/**
 * A search of the Workspace's folder on its machine (`main/editorHost/search.ts`):
 * its files, or the lines matching a pattern. `id` is the page's; a newer
 * request cancels the older one, whatever its id.
 */
export type EditorSearchRequestWire =
	| { readonly id: number; readonly kind: "files" }
	| {
			readonly id: number;
			readonly kind: "grep";
			/** A regex (ripgrep's), smart case. */
			readonly pattern: string;
			/** Only the files matching this glob (`rg -g`). */
			readonly glob?: string;
	  };

/** One match of a grep: `path` relative to the Workspace's folder, 1-based line and column. */
export interface EditorGrepMatchWire {
	readonly path: string;
	readonly line: number;
	readonly column: number;
	readonly text: string;
}

/**
 * What a search says, in order: `batch`es as results come, then one `done`
 * or `error`. Nothing follows a cancelled search.
 */
export type EditorSearchEventWire =
	| {
			readonly id: number;
			readonly kind: "files";
			/** Paths relative to the Workspace's folder. */
			readonly paths: readonly string[];
	  }
	| {
			readonly id: number;
			readonly kind: "matches";
			readonly matches: readonly EditorGrepMatchWire[];
	  }
	| {
			readonly id: number;
			readonly kind: "done";
			/** How many results were sent. */
			readonly count: number;
			/** The search was stopped at `count` results: there are more. */
			readonly capped: boolean;
			/** Results came, but the search met trouble on the way (an unreadable folder). */
			readonly warning?: string;
	  }
	| {
			readonly id: number;
			readonly kind: "error";
			/** Why there are no results: no `rg`, a pattern it refuses, the machine. */
			readonly message: string;
	  };

/**
 * Something the Editor page tells the person (`docs/editor.md` "The
 * chrome"): an error or a warning, raised in DevHub's notices as every
 * other (`main/shell/noticeBoard.ts`). Main keeps it under the page.
 */
/** What an extension page's view says to the person (`tellPage`). */
export interface PageSaidWire {
	readonly summary: string;
	/** `info`: an answer or a result, not a failure. */
	readonly level: "error" | "info";
}

export interface EditorNoticeWire {
	/**
	 * A fact of the document's, the same in every Editor (the person's
	 * bindings against the Editor's commands): one notice for all of them,
	 * held while any page says it, until `resolveEditorNotice(key)`; absent,
	 * an event (a search that found nothing). A fact of one page's (a
	 * buffer whose file changed on disk) is never one: it is that page's
	 * notice (`docs/page-notices.md`).
	 */
	readonly key?: string;
	readonly summary: string;
	readonly detail?: string;
	/** The program's own words about it (`Notice.technical`): never drawn. */
	readonly technical?: string;
	/**
	 * Not a failure (`NOTICE_LEVELS`); an error when absent.
	 */
	readonly level?: "info";
	/**
	 * The buttons' words: pressing one is told back to the page
	 * (`onEditorNoticeAction`) by the notice's `handle` and the button's
	 * index, and the page runs it.
	 */
	readonly actions?: readonly string[];
	/** Which notice's buttons these are, to the page: with `actions`. */
	readonly handle?: string;
}

/** A notice's button pressed (`EditorNoticeWire.actions`). */
export interface EditorNoticeActionWire {
	readonly handle: string;
	readonly index: number;
}

/**
 * An Editor's half of the window's bridge, bound to one instance of it
 * (`ShellBridge.editor`, `docs/editor.md` "The page").
 */
export interface EditorBridge {
	/** An extension page's web frames. */
	readonly frames: WebFramesBridge;
	getEditorStart(): Promise<EditorStartWire>;
	/**
	 * Run a command a key bound in the Editor names that is not the Editor's
	 * (DevHub's, an extension's, the person's `user:`): settles when it has
	 * run, rejects in its own words when it could not.
	 */
	runBoundCommand(command: string, args: readonly string[]): Promise<void>;
	/**
	 * A pane command of this Editor's Workspace (`pane …`, the words after
	 * the name): a window split, closed, the keyboard to another place.
	 * Settles once the tree has answered (its reading is sent as every
	 * snapshot is, not ordered before the answer: the page reads it after,
	 * `getSnapshot`); rejects in the tree's words. A close that would lose
	 * something asks the person (close anyway / cancel): it is their own.
	 * `byKey`: a key asked, so a locked tab's refusal is its mark.
	 */
	runEditorPane(words: readonly string[], byKey: boolean): Promise<void>;
	commandLineNow: CommandLineBridge["commandLineNow"];
	runCommandLine: CommandLineBridge["runCommandLine"];
	/**
	 * `:setglobal`, `:setlanguage`: a run-time value of a setting (`null`:
	 * dropped), global or (`language`) for that language, for every page.
	 */
	setEditorSetting(
		key: string,
		value: boolean | number | string | null,
		language: string | null,
	): void;
	/**
	 * `--persist`: a setting written to its file (`null`: the key removed)
	 * as the Settings window writes it, its plain key or (`language`) that
	 * language's section, its run-time value there dropped. Rejects with why
	 * not.
	 */
	persistEditorSetting(
		key: string,
		value: boolean | number | string | null,
		language: string | null,
	): Promise<void>;
	/** Keep the session (debounced and written by main). */
	saveEditorSession(session: string): void;
	/**
	 * The Editor's settings' global layers (`model/editorSettings.ts`): the
	 * file's and the run-time ones, as they stand, then every change.
	 */
	onEditorSettings(
		listener: (settings: EditorSettingsWire) => void,
	): () => void;
	/** The system clipboard (`"+`): main's, so a page out of focus can use it. */
	readClipboard(): Promise<string>;
	writeClipboard(text: string): Promise<void>;
	/**
	 * A right-click's menu in a window (`editor/page/editMenu.ts`), as a
	 * native menu over the window. Resolves to the id chosen, or
	 * `undefined`; the page runs it. `at` is in this page's coordinates.
	 */
	showContextMenu(request: ContextMenuRequestWire): Promise<string | undefined>;
	/**
	 * `:!` and its kin: run each request as `sh -c` on the Workspace's
	 * machine, in its folder (`main/editorHost/shell.ts`). `id` is the
	 * page's, for `cancelShell`.
	 */
	runShell(
		id: number,
		requests: readonly ShellRequestWire[],
	): Promise<ShellOutcomeWire>;
	/** CTRL-C: stop what `runShell(id)` started. */
	cancelShell(id: number): void;
	/**
	 * A web page a language server asked the Editor to show
	 * (`window/showDocument`, a URI that is not a file): opened as a link
	 * clicked in this Workspace is, in its own browser; another scheme by
	 * the system. Rejects in the failure's words.
	 */
	openEditorLink(url: string): Promise<void>;
	/**
	 * A file of the Workspace (`docs/editor.md` "Files"): on its machine, or
	 * a container file through its toolchain (refused without a
	 * container). `large`: read it even past the large-file confirmation
	 * limit (the person said so). `atMost`: a file of more bytes is said to
	 * be large, not read (the picker's preview). `decoding`: how its bytes
	 * are taken as text.
	 */
	readEditorFile(
		file: FileRef,
		decoding: EditorDecodingWire,
		large?: boolean,
		atMost?: number,
	): Promise<EditorFileReadWire>;
	/**
	 * The attached container's name (`api`), for a container file's
	 * breadcrumb; `null` with none attached.
	 */
	getEditorContainer(): Promise<string | null>;
	/** An error or a warning to the person, in DevHub's notices (`EditorNoticeWire`). */
	reportEditorNotice(notice: EditorNoticeWire): void;
	/** The fact `key` no longer holds: its notice closes. */
	resolveEditorNotice(key: string): void;
	/** A notice's button pressed, to be run by the page. */
	onEditorNoticeAction(
		listener: (action: EditorNoticeActionWire) => void,
	): () => void;
	/** Write a buffer, checked against the hash it was read at unless `force`. */
	writeEditorFile(request: EditorFileWriteWire): Promise<EditorFileWrittenWire>;
	/** Follow exactly these files (the loaded file buffers) for changes on disk. */
	watchEditorFiles(files: readonly FileRef[]): void;
	/** Every change on disk to a followed file. */
	onEditorFileChanged(
		listener: (change: EditorFileChangeWire) => void,
	): () => void;
	/**
	 * List the Workspace's files or grep them, on its machine, streamed
	 * through `onEditorSearch`. A newer request cancels the older.
	 */
	searchEditorFiles(request: EditorSearchRequestWire): void;
	/** Stop the search `id` (nothing more is said for it). */
	cancelEditorSearch(id: number): void;
	onEditorSearch(listener: (event: EditorSearchEventWire) => void): () => void;
	/** The modified buffers' names, whenever they change: what a Workspace close asks about. */
	tellEditorModified(names: readonly string[]): void;
	/**
	 * Every file main opens here (`EditorOpenWire`): those held until now,
	 * then each as it comes. Called once the page has its session; the
	 * answer also names the files a `--wait` still follows.
	 */
	onEditorOpen(
		listener: (open: EditorOpenWire) => void,
	): Promise<readonly string[]>;
	/** A file a `--wait` follows is closed here: the waiting `devhub` returns. */
	tellEditorClosed(path: string): void;
	/** The page's windows, whenever they or their labels or refusals change. */
	tellEditorWindows(windows: readonly EditorWindowWire[]): void;
	/**
	 * What the tree asks about the page's windows (`EditorPaneAskWire`):
	 * those held until now, then each as it comes. Called once the page has
	 * its session.
	 */
	onEditorPaneAsk(listener: (ask: EditorPaneAskWire) => void): void;
	answerEditorPane(id: number, answer: EditorPaneAnswerWire): void;
	/** Hot exit: keep this modified buffer as it is now (`main/editorHost/hotExit.ts`). */
	backupEditorBuffer(backup: EditorBackupWire): void;
	/** Hot exit: buffer `number` no longer needs keeping (written, undone, dropped). */
	discardEditorBackup(number: number): void;
	/**
	 * Main asks for what the page has not sent yet (quitting, or its page
	 * about to be discarded): send it, then `editorFlushed`.
	 */
	onEditorFlush(listener: () => void): () => void;
	onEditorShowExtension(
		listener: (show: EditorShowExtensionWire) => void,
	): void;
	/** `toggle_markdown_preview`: the Markdown preview's window, opened or closed. */
	onEditorToggleMarkdownPreview(listener: () => void): void;
	/**
	 * `open_in_builtin_browser` / `open_in_system_browser`: the current
	 * window's file, when it is an HTML file, goes to `openEditorFileInBrowser`.
	 */
	onEditorOpenInBrowser(listener: (where: BrowserOpener) => void): void;
	/**
	 * The Editor's HTML file `path`, on the Workspace's machine, in this
	 * Workspace's built-in browser or the system browser. Rejects, with the
	 * reason, when the machine is not this Mac or the file is not HTML.
	 */
	openEditorFileInBrowser(path: string, where: BrowserOpener): Promise<void>;
	/**
	 * The Markdown preview's links and pictures: which of `paths`
	 * (absolute, `~/…`, or relative to `cwd`) name a file on the
	 * Workspace's machine, each its absolute path or `null`.
	 */
	resolveEditorPaths(
		cwd: string,
		paths: readonly string[],
	): Promise<readonly (string | null)[]>;
	/** A picture the preview draws (an absolute path resolved), or `null` when it is gone. */
	readEditorEmbed(path: string): Promise<EmbedFileWire | null>;
	/** What changes when that file does, or `null` when it is gone. */
	editorEmbedSignature(path: string): Promise<string | null>;
	/**
	 * Everything is sent: with each window's view, the buffers' and windows'
	 * settings and the file tree as it is, for the page made again.
	 */
	editorFlushed(
		views: readonly EditorViewWire[],
		settings: EditorLocalSettingsWire,
		fileTree: EditorFileTreeViewWire,
	): void;
	/** The file tree: a directory's entries, on the Workspace's machine. */
	listEditorDirectory(path: string): Promise<EditorListingWire>;
	/** Make a directory or an empty file (and the directories on the way). */
	createEditorPath(
		path: string,
		directory: boolean,
	): Promise<EditorPathDoneWire>;
	renameEditorPath(from: string, to: string): Promise<EditorPathDoneWire>;
	/** Delete a file or a directory and everything in it (a workspace edit's: the tree trashes). */
	deleteEditorPath(path: string): Promise<EditorPathDoneWire>;
	/** One of the file tree's file operations, confined to its root (`EditorTreeOpWire`). */
	editorTreeOp(op: EditorTreeOpWire): Promise<EditorTreeDoneWire>;
	/** Show `path` in Finder (this Mac's Workspace only; elsewhere refused). */
	revealEditorPath(path: string): Promise<EditorPathDoneWire>;
	/** The enabled extensions' file tree entries (`command.fileTree`), in the configuration's order. */
	editorFileTreeEntries(): Promise<readonly FileTreeCommandsWire[]>;
	/**
	 * A file tree entry of `repository` chosen on `paths` (under `root`, the
	 * tree's): its subcommand run with them (`FileTreeCommandContextWire`).
	 */
	runEditorFileTreeEntry(
		repository: string,
		id: string,
		root: string,
		paths: readonly string[],
	): Promise<void>;
	/** Follow exactly these directories' entries (the tree's open ones). */
	watchEditorDirectories(paths: readonly string[]): void;
	onEditorDirectoryChanged(
		listener: (change: EditorDirectoryChangeWire) => void,
	): () => void;
	/** A question in DevHub's quick pick: the row's index, the text typed, or -1 when cancelled. */
	askEditor(request: QuickPickRequestWire): Promise<number | string>;
	/**
	 * The page (re)started and wants its Workspace's extension hosts
	 * (`main/extensionHosts/`): any it had end, new ones start. Each of the
	 * page's ends of the mesh then arrives as a window message
	 * (`EXTENSION_HOST_PORT_MESSAGE`, `ExtensionHostEndWire`, the port
	 * transferred with it), posted by this preload.
	 */
	startExtensionHosts(): void;
	/** The page's next request after a drop: a `disconnected` host starts again. */
	reconnectExtensionHosts(): void;
	/** Each of the Workspace's hosts' state, and the UI host's, as it changes. */
	onExtensionHostState(
		listener: (state: ExtensionHostStateWire) => void,
	): () => void;
}

export const CHANNELS = {
	/** An extension page's web frames (`WebFramesBridge`). */
	frameRegister: "devhub:frame:register",
	frameUnregister: "devhub:frame:unregister",
	frameRead: "devhub:frame:read",
	frameAnswer: "devhub:frame:answer",
	getSnapshot: "devhub:get-snapshot",
	getAppearance: "devhub:get-appearance",
	getWindowTitle: "devhub:get-window-title",
	getAgentProfiles: "devhub:get-agent-profiles",
	dispatch: "devhub:dispatch",
	replay: "devhub:replay",
	chooseWorkspaceFolder: "devhub:choose-workspace-folder",
	/** Every standing editor placeholder, said again to the page that asks. */
	startWorkspacePicker: "devhub:start-workspace-picker",
	cancelWorkspacePicker: "devhub:cancel-workspace-picker",
	selectWorkspacePicker: "devhub:select-workspace-picker",
	createProject: "devhub:create-project",
	findIssueRepositories: "devhub:find-issue-repositories",
	cancelPickerLookup: "devhub:cancel-picker-lookup",
	previewColorTheme: "devhub:preview-color-theme",
	listAgentSessions: "devhub:list-agent-sessions",
	resumeSessionElsewhere: "devhub:resume-session-elsewhere",
	listSelectionBranches: "devhub:list-selection-branches",
	openBranchWorkspace: "devhub:open-branch-workspace",
	previewAgentSession: "devhub:preview-agent-session",
	cloneRepository: "devhub:clone-repository",
	listBranches: "devhub:list-branches",
	prepareIssueFolder: "devhub:prepare-issue-folder",
	assignIssue: "devhub:assign-issue",
	getRepositoryStatus: "devhub:get-repository-status",
	getUsageLimits: "devhub:get-usage-limits",
	getOrchestratorBoard: "devhub:get-orchestrator-board",
	answerEscalation: "devhub:answer-escalation",
	handleTrouble: "devhub:handle-trouble",
	setEscalationDrafts: "devhub:set-escalation-drafts",
	resumeAgent: "devhub:resume-agent",
	setAgentDirect: "devhub:set-agent-direct",
	endDirectTalk: "devhub:end-direct-talk",
	setAgentAccess: "devhub:set-agent-access",
	startOrchestrator: "devhub:start-orchestrator",
	readEndedConversation: "devhub:read-ended-conversation",
	setOrchestratorMode: "devhub:set-orchestrator-mode",
	recheckOrchestrator: "devhub:recheck-orchestrator",
	routeOrchestratorFork: "devhub:route-orchestrator-fork",
	dropOrchestratorFork: "devhub:drop-orchestrator-fork",
	moveOrchestratorTask: "devhub:move-orchestrator-task",
	setOrchestratorTaskPinned: "devhub:set-orchestrator-task-pinned",
	orchestratorTaskWorktrees: "devhub:orchestrator-task-worktrees",
	deleteOrchestratorTask: "devhub:delete-orchestrator-task",
	runTaskCommand: "devhub:run-task-command",
	sendOrchestratorRequest: "devhub:send-orchestrator-request",
	sendOrchestratorInstruction: "devhub:send-orchestrator-instruction",
	openOrchestratorRequest: "devhub:open-orchestrator-request",
	saveOrchestratorMemory: "devhub:save-orchestrator-memory",
	openOrchestratorMemory: "devhub:open-orchestrator-memory",
	focusStatusBar: "devhub:focus-status-bar",
	resumePicker: "devhub:resume-picker",
	openOrchestratorFile: "devhub:open-orchestrator-file",
	openLinkedFile: "devhub:open-linked-file",
	openFileInBrowser: "devhub:open-file-in-browser",
	devhubSessionAgent: "devhub:devhub-session-agent",
	devhubClosed: "devhub:devhub-closed",
	resolveEscalationPaths: "devhub:resolve-escalation-paths",
	readEscalationEmbed: "devhub:read-escalation-embed",
	escalationEmbedSignature: "devhub:escalation-embed-signature",
	resolveItemKinds: "devhub:resolve-item-kinds",
	cloneProject: "devhub:clone-project",
	projectDefaultDirectory: "devhub:project-default-directory",
	listSshHosts: "devhub:list-ssh-hosts",
	openSshWorkspace: "devhub:open-ssh-workspace",
	continueAgent: "devhub:continue-agent",
	attachContainer: "devhub:attach-container",
	cloneParentDirectories: "devhub:clone-parent-directories",
	githubLogin: "devhub:github-login",
	assignmentBranch: "devhub:assignment-branch",
	fetchForAssignment: "devhub:fetch-for-assignment",
	answerWorktreeClose: "devhub:answer-worktree-close",
	answerTrust: "devhub:answer-trust",
	answerCookieImport: "devhub:answer-cookie-import",
	closeWorkspace: "devhub:close-workspace",
	runAgentAction: "devhub:run-agent-action",
	answerAgentFailure: "devhub:answer-agent-failure",
	confirmInjection: "devhub:confirm-injection",
	cancelInjection: "devhub:cancel-injection",
	agentActions: "devhub:agent-actions",
	openSettings: "devhub:open-settings",
	openLink: "devhub:open-link",
	writeClipboard: "devhub:write-clipboard",
	writeClipboardImage: "devhub:write-clipboard-image",
	writeClipboardRich: "devhub:write-clipboard-rich",
	saveSlidesPdf: "devhub:save-slides-pdf",
	saveSlideImages: "devhub:save-slide-images",
	/** A page says a lightbox is open on it, or none is (`reportLightboxes`). */
	lightboxOpen: "devhub:lightbox-open",
	/** Main asks a page to close its top lightbox: a Back or a Forward. */
	closeLightbox: "devhub:close-lightbox",
	focusSurface: "devhub:focus-surface",
	/** What the window holds (`WindowArrangementWire`): asked, then pushed. */
	getWindowArrangement: "devhub:get-window-arrangement",
	windowArrangementChanged: "devhub:window-arrangement-changed",
	/**
	 * Everything main said to the document in one turn, as `[channel, args]`
	 * in order (`main/shell/documentOutbox.ts`): handed to each channel's
	 * listeners in one task.
	 */
	documentBatch: "devhub:document-batch",
	/** Where main put the keyboard (`KeyboardPlacementWire`): asked, then pushed. */
	getKeyboardPlacement: "devhub:get-keyboard-placement",
	placeKeyboard: "devhub:place-keyboard",
	/** The person put the keyboard in a region (`ContentFocusWire`). */
	contentFocused: "devhub:content-focused",
	/** The document's focus is where a placement put it (its `sequence`). */
	keyboardLanded: "devhub:keyboard-landed",
	keyboardChecked: "devhub:keyboard-checked",
	/** The pointer rests on a link to the web (`linkRested`). */
	linkRested: "devhub:link-rested",
	/** Where the browser pages on screen are laid (`BrowserPlacesWire`). */
	browserPlaces: "devhub:browser-places",
	/** A browser page's still (`BrowserStillWire`). */
	browserStill: "devhub:browser-still",
	/** Put the keys in a browser page (`BrowserTabRef`). */
	focusBrowserPage: "devhub:focus-browser-page",
	/** The browser page that holds the keys (`BrowserTabRef`, or none). */
	browserPageFocus: "devhub:browser-page-focus",
	/** The document took the keys back from a browser page. */
	documentTookKeys: "devhub:document-took-keys",
	/** The link under the pointer in a browser page (`BrowserTargetUrlWire`). */
	browserTargetUrl: "devhub:browser-target-url",
	/** What a page's overlay draws (`PageOverlayWire`), to that overlay. */
	pageOverlay: "devhub:page-overlay",
	/** What a page's overlay says (`PageOverlayAct`). */
	pageOverlayAct: "devhub:page-overlay-act",

	snapshotChanged: "devhub:snapshot-changed",
	appearanceChanged: "devhub:appearance-changed",
	/** The Workbench changed colour theme, so DevHub's chrome changes with it. */
	themeChanged: "devhub:theme-changed",
	/** The window's name moved, and DevHub's own title bar letters it. */
	windowTitleChanged: "devhub:window-title-changed",
	agentProfilesChanged: "devhub:agent-profiles-changed",
	/**
	 * The actions changed, because the configuration they live in did.
	 *
	 * Pushed for the same reason the profiles are: a page that read them once
	 * would go on offering yesterday's buttons after somebody edited their
	 * wording in Settings, with nothing on screen to say the row was stale.
	 */
	agentActionsChanged: "devhub:agent-actions-changed",
	/** Main's notice board to the `toasts` page: the toasts on screen, whole. */
	notices: "devhub:notices",
	/** A page handing main a failure it has no place to draw. */
	raiseFailure: "devhub:raise-failure",
	/** A page could not get its first snapshot: DevHub exits (`ProjectionBridge`). */
	failedToStart: "devhub:failed-to-start",
	/** The chord prefix was armed or disarmed: the Sidebar numbers its rows. */
	chordArmedChanged: "devhub:chord-armed-changed",
	/** A terminal surface, by its key, enters its scrollback mode (`terminal_scroll_mode`). */
	terminalScrollMode: "devhub:terminal-scroll-mode",
	terminalFileThere: "devhub:terminal-file-there",
	terminalIssueContext: "devhub:terminal-issue-context",
	openTerminalLink: "devhub:open-terminal-link",
	/** A row's context menu, put up by main as a native menu. */
	showContextMenu: "devhub:show-context-menu",
	copyDevhubLink: "devhub:copy-devhub-link",
	/** The Orchestrator row's 再起動 / クリーン再起動 (`orchestrator/restart.ts`). */
	restartOrchestrator: "devhub:restart-orchestrator",
	copyText: "devhub:copy-text",
	/** A page host's page asks what it draws (`PageHostBridge.getPageHost`). */
	getPageHost: "devhub:page-host:get",
	/** What a page host's page draws, pushed whenever it moves. */
	pageHostChanged: "devhub:page-host:changed",
	/** Something the person did in a page host's page (`PageHostAction`). */
	pageHostAct: "devhub:page-host:act",
	/** A page host's page asks for its Workspace's group chat (`PageHostBridge.getGroup`). */
	getGroup: "devhub:page-host:group:get",
	/** The group chat a page host's page draws, pushed whenever it moves. */
	groupChanged: "devhub:page-host:group:changed",
	/** Something the person did on the グループ tab (`GroupAction`). */
	groupAct: "devhub:page-host:group:act",
	startPageHostPages: "devhub:page-host:start-pages",
	askPageHostPage: "devhub:page-host:ask-page",
	tellPageHostPage: "devhub:page-host:tell-page",
	/** `Cmd+L`: put the keys in the browser's address. */
	pageHostFocusAddress: "devhub:page-host:focus-address",
	getEditorStart: "devhub:editor:get-start",
	saveEditorSession: "devhub:editor:save-session",
	getEditorTheme: "devhub:editor:get-theme",
	getEditorKeybindings: "devhub:editor:get-keybindings",
	getEditorSettings: "devhub:editor:get-settings",
	editorSettingsChanged: "devhub:editor:settings-changed",
	setEditorSetting: "devhub:editor:set-setting",
	persistEditorSetting: "devhub:editor:persist-setting",
	editorKeybindingsChanged: "devhub:editor:keybindings-changed",
	runDocumentBoundCommand: "devhub:shell:run-bound-command",
	paneShown: "devhub:pane:shown",
	paneAct: "devhub:pane:act",
	paneDivide: "devhub:pane:divide",
	runBoundCommand: "devhub:editor:run-bound-command",
	runEditorPane: "devhub:editor:run-pane",
	commandLineNow: "devhub:command-line:now",
	runCommandLine: "devhub:command-line:run",
	getCommandLineHistory: "devhub:command-line:get-history",
	commandLineHistoryChanged: "devhub:command-line:history-changed",
	commandLineTyped: "devhub:command-line:typed",
	openCommandLine: "devhub:command-line:open",
	lockRefused: "devhub:pane:lock-refused",
	editorThemeChanged: "devhub:editor:theme-changed",
	readEditorFile: "devhub:editor:read-file",
	getEditorContainer: "devhub:editor:get-container",
	writeEditorFile: "devhub:editor:write-file",
	watchEditorFiles: "devhub:editor:watch-files",
	editorFileChanged: "devhub:editor:file-changed",
	searchEditorFiles: "devhub:editor:search",
	cancelEditorSearch: "devhub:editor:cancel-search",
	editorSearchEvent: "devhub:editor:search-event",
	editorModified: "devhub:editor:modified",
	editorNotice: "devhub:editor:notice",
	resolveEditorNotice: "devhub:editor:resolve-notice",
	editorNoticeAction: "devhub:editor:notice-action",
	takeEditorOpens: "devhub:editor:take-opens",
	editorOpen: "devhub:editor:open",
	editorClosed: "devhub:editor:closed",
	editorWindows: "devhub:editor:windows",
	editorPaneAsk: "devhub:editor:pane-ask",
	takeEditorPaneAsks: "devhub:editor:take-pane-asks",
	answerEditorPane: "devhub:editor:answer-pane",
	backupEditorBuffer: "devhub:editor:backup-buffer",
	discardEditorBackup: "devhub:editor:discard-backup",
	flushEditor: "devhub:editor:flush",
	editorShowExtension: "devhub:editor:show-extension",
	editorToggleMarkdownPreview: "devhub:editor:toggle-markdown-preview",
	editorOpenInBrowser: "devhub:editor:open-in-browser",
	openEditorFileInBrowser: "devhub:editor:open-file-in-browser",
	resolveEditorPaths: "devhub:editor:resolve-paths",
	readEditorEmbed: "devhub:editor:read-embed",
	editorEmbedSignature: "devhub:editor:embed-signature",
	editorFlushed: "devhub:editor:flushed",
	listEditorDirectory: "devhub:editor:list-directory",
	createEditorPath: "devhub:editor:create-path",
	renameEditorPath: "devhub:editor:rename-path",
	editorTreeOp: "devhub:editor:tree-op",
	revealEditorPath: "devhub:editor:reveal-path",
	editorFileTreeEntries: "devhub:editor:file-tree-entries",
	runEditorFileTreeEntry: "devhub:editor:run-file-tree-entry",
	deleteEditorPath: "devhub:editor:delete-path",
	watchEditorDirectories: "devhub:editor:watch-directories",
	editorDirectoryChanged: "devhub:editor:directory-changed",
	askEditor: "devhub:editor:ask",
	startExtensionHosts: "devhub:editor:start-extension-hosts",
	reconnectExtensionHosts: "devhub:editor:reconnect-extension-hosts",
	extensionHostPort: "devhub:editor:extension-host-port",
	extensionHostState: "devhub:editor:extension-host-state",
	readClipboard: "devhub:read-clipboard",
	placeDroppedFiles: "devhub:place-dropped-files",
	runShell: "devhub:editor:run-shell",
	cancelShell: "devhub:editor:cancel-shell",
	openEditorLink: "devhub:editor:open-link",
	/** The `toasts` page: a button pressed on toast `id`. */
	noticeAct: "devhub:notice-act",
	/** The window's document: its page notices, whole (`ShellBridge.tellPageNotices`). */
	pageNotices: "devhub:page-notices",
	/** To that document: a page notice's button pressed. */
	pageNoticePress: "devhub:page-notice-press",
	/** The `toasts` page: toast `id` put away, or its time up. */
	noticeHide: "devhub:notice-hide",
	/** The `toasts` page: toast `id` reached by the pointer or the keyboard. */
	noticeSeen: "devhub:notice-seen",
	/** The `toasts` page saying its notice listeners are in place. */
	noticesListening: "devhub:notices-listening",
	/** `general.notice_seconds`, to the `toasts` page. */
	noticeSettings: "devhub:notice-settings",
	workspacePicker: "devhub:workspace-picker",
	/** A menu command the page has to carry out itself, e.g. open the picker. */
	menuCommand: "devhub:menu-command",
	/** Put a modal on screen; answers with the id that closes it. */
	openModal: "devhub:open-modal",
	/** Take a modal off screen, with the answer if it asked for one. */
	closeModal: "devhub:close-modal",
	/** The set of open modals, pushed to the `picker` page whenever it moves. */
	/** The modals that are open now: what `modalsChanged` last said. */
	getModals: "devhub:get-modals",
	modalsChanged: "devhub:modals-changed",
	/** A workbench died unasked and is being built again in the same slot. */
	/** The branch, Issue and pull request each workspace is working on. */
	repositoryStatusChanged: "devhub:repository-status-changed",
	/** Claude's and Codex's rate limits, when a GUI Agent reports a change. */
	usageLimitsChanged: "devhub:usage-limits-changed",
	/** The Orchestrator board moved: an escalation, the pause. */
	orchestratorBoardChanged: "devhub:orchestrator-board-changed",
} as const;

/**
 * A modal DevHub is showing.
 *
 * Every one of them is drawn in the window's document, over every region
 * and every browser's page (`--z-sheet`, `tokens.css`).
 *
 * The set lives in main because two different things open modals — the App
 * Shell page, and a workbench asking its own question through Electron — and
 * the answer has to come back to whichever asked.
 */
/** One line of the help overlay: a chord, and what it does. */
export interface ChordHelpRowWire {
	readonly commandId: string;
	readonly label: string;
	/** Every chord that reaches it, written out in full: `Cmd+Q Shift+N`. */
	readonly chords: readonly string[];
	/** What must be selected for it to do anything, in words, or nothing. */
	readonly needs?: string;
}

/**
 * The command line's ports (`docs/keybindings.md` "The command line"): one
 * for every line of the document, whatever it runs in and whichever key
 * opened it.
 */
export interface CommandLineBridge {
	/**
	 * What the line names now besides an Editor's own: DevHub's commands,
	 * those that would do nothing now disabled (`model/commandLineEntries.ts`), and the
	 * enabled extensions' Editor commands (named where there is no Editor).
	 */
	commandLineNow(): Promise<CommandLineNowWire>;
	/**
	 * A line naming one of DevHub's commands: main reads and runs it through
	 * the path its key takes. Settles with what it says back (refused and
	 * why, or the command's `--help`), or `null` when it ran. `said`: the
	 * line was typed where there is no place for output (the document's
	 * line, no Editor): main says the `--help` itself, as an info notice,
	 * and settles with `null`.
	 */
	runCommandLine(line: string, said?: boolean): Promise<LineAnswer | null>;
	/** The lines typed (main keeps them for the window): as they are, then each change. */
	onCommandLineHistory(
		listener: (lines: readonly string[]) => void,
	): () => void;
	/** A `:` line typed and run: main puts it last in the history. */
	commandLineTyped(line: string): void;
	/** `<D-q>:`: open the command line in what has the keys. */
	onOpenCommandLine(listener: () => void): () => void;
}

/**
 * A press's command (`shell/window/runCommandLine.ts`): the pages the
 * phone shares (the Sidebar, the Agents page) run their buttons' commands
 * through it, in the window as `CommandLineBridge.runCommandLine` and on
 * the phone as its call (`main/web/webCalls.ts`), which runs only the
 * phone's commands (`model/phoneCommands.ts`).
 */
export type CommandRunBridge = Pick<CommandLineBridge, "runCommandLine">;

/** What the command line names now (`CommandLineBridge.commandLineNow`). */
export interface CommandLineNowWire {
	readonly entries: readonly CommandLineEntryWire[];
	/** The enabled extensions' Editor commands (`:review`), with the extension each is of. */
	readonly extensionEditorCommands: readonly EditorCommandWire[];
}

/** One of DevHub's commands the command line names (`model/commandLineEntries.ts`). */
export interface CommandLineEntryWire {
	/** As a binding names it: `new_workspace`, `ext:<owner/repo>:<id>`, `user:<id>`. */
	readonly name: string;
	/** What it does: `ワークスペースを追加…`; none for a command that declares none (the person's own). */
	readonly title?: string;
	/** The same in English, when the title is not: `Add Workspace…`. */
	readonly english?: string;
	/** Where it belongs: `ワークスペース`, `ページ`, an extension's title. */
	readonly category: string;
	/** Every key sequence that reaches it, written out: `⌘Q N`. */
	readonly keys: readonly string[];
	/** It takes the words after its name (an extension's or the person's command). */
	readonly words: boolean;
	/**
	 * It would do nothing now (the chord resolver has nothing for it to act
	 * on): listed all the same, drawn disabled, and refused, saying so, if
	 * its name is run.
	 */
	readonly disabled?: true;
}

/** One row of a quick pick a page asked for (the Editor's file tree). */
export interface QuickPickRowWire {
	readonly label: string;
	/**
	 * Why the row cannot be chosen, when it cannot: it is listed, with the
	 * reason under its name, and choosing it does nothing.
	 */
	readonly unavailable?: string;
	/** The second line, dimmer: what the asker said about the row. */
	readonly detail?: string;
	/**
	 * The label in English, when the label is DevHub's own words: shown
	 * under it and matched as it is (`Candidate.english`). A row whose
	 * label is data (a file, an extension's choice) has none.
	 */
	readonly english?: string;
	/**
	 * The row is an earlier session of an Agent's CLI: its last exchanges
	 * are previewed beside the list while the person is on it
	 * (`previewAgentSession`), in a question that declares
	 * `sessionPreview`.
	 */
	readonly session?: SessionRowWire;
}

/** An earlier session a row stands for: what its preview is read by. */
export interface SessionRowWire {
	readonly place: WorkspacePlaceWire;
	readonly profileId: string;
	/** The CLI's name, for what the preview says ("Claude"). */
	readonly cli: string;
	readonly session: string;
	/** The directory the listing said it ran in. */
	readonly cwd?: string;
	/** When it last changed, in ms since the epoch, when the CLI says. */
	readonly updatedAt?: number;
}

/**
 * A question a page asked DevHub to put to the person in its own quick
 * pick (`docs/native-picker.md`): rows to choose from (the answer is the
 * index chosen) or, with `input`, a line to type (the answer is the text).
 * The Editor's file tree asks its create, rename and delete this way.
 */
export interface QuickPickRequestWire {
	/** Who is asking: drawn as the title. */
	readonly title: string;
	/** The asker's prompt, as the question under the title. */
	readonly question: string;
	readonly rows: readonly QuickPickRowWire[];
	/**
	 * The question previews its rows' earlier sessions beside the list
	 * (`QuickPickRowWire.session`): declared by the asker when it puts the
	 * question up, so the column is there from the first frame, before the
	 * rows that carry a session have arrived (statiolake/project-items#320).
	 * Absent, the list is alone, and a row's `session` is not previewed.
	 */
	readonly sessionPreview?: boolean;
	/**
	 * A line to type, starting with `default`. `problem`: what was wrong with
	 * what was typed the last time it was asked, said on the field.
	 */
	readonly input?: { readonly default: string; readonly problem?: string };
}

/** One row of Theme: Preview…: a theme that can be worn. */
export interface ThemePreviewRowWire {
	/** What the settings name it by — what is previewed and chosen. */
	readonly name: string;
	readonly label: string;
	/** `Dark · VS Code`, `Light · DevHub library · publisher.name`. */
	readonly detail: string;
}

/** One row of the Recently Closed picker: what it was, and when it closed. */
export interface RecentlyClosedRowWire {
	/** `Workspace ~/src/app`, `Agent “Reviewer” in ~/src/app`. */
	readonly title: string;
	/** What came with it, and how long ago: `2 Agents · closed 5 min ago`. */
	readonly detail: string;
}

/**
 * One row of the notification history, as the popover draws it: what the
 * notice said, no more and no less.
 */
export interface NotificationHistoryRowWire {
	/** What the notice said. */
	readonly message: string;
	/** Its second line, if it had one. */
	readonly detail?: string;
	readonly level: NoticeLevel;
	/** When: `3 分前`. */
	readonly when: string;
	/** Its buttons' labels, as on the notice. */
	readonly actions: readonly string[];
	/** Not seen yet when the history opened. */
	readonly unread: boolean;
}

/**
 * What a popover on the questions page points at, in **window** coordinates:
 * the rectangle of a control in the window's own page. The questions page
 * covers the window from its corner, so these are its own coordinates too.
 */
export interface PopoverAnchorWire {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

/**
 * Whether an open modal is a popover — drawn beside what it points at, over
 * a layer that is not dimmed — rather than a sheet over a dimmed window. A
 * click outside it closes it as one outside a sheet does.
 */
export function isPopover(request: ModalRequest): boolean {
	return request.kind === "notification-history" && request.atBell === true;
}

export type ModalRequest =
	| { readonly kind: "workspace-picker" }
	| { readonly kind: "agent-picker"; readonly workspaceId: string }
	| { readonly kind: "issue-assignment" }
	| { readonly kind: "agent-rename"; readonly agentId: string }
	/**
	 * Which of an Agent's configured actions to send it.
	 *
	 * `Cmd+Q Shift+A`'s chooser: every enabled action under every trigger. What happens after
	 * the choice is not this sheet's business: it runs the same
	 * `runAgentAction`, so the wording still goes through the review the action
	 * asks for.
	 */
	| { readonly kind: "agent-actions"; readonly agentId: string }
	/**
	 * Every workspace and Agent, as a list to choose from.
	 *
	 * `Cmd+Q G`. Stepping (`Cmd+N`, `{`, `Shift+N`) is for the neighbour; this
	 * is for the one you can name. It is the ordinary picker, so `Return`
	 * activates and `Command-Shift-Return` mounts an Agent beside its workbench — the
	 * same two gestures, meaning the same two things, as in the workspace
	 * picker.
	 */
	| { readonly kind: "tab-picker" }
	/**
	 * Closing a worktree that has something in it to lose.
	 *
	 * Three answers, because there really are three, and a two-button dialog
	 * would have had to pick two of them: keep the folder and just close the
	 * workspace, delete it anyway, or do nothing. Cancel is the default, which
	 * is the rule for every question whose other answers destroy something.
	 *
	 * A *clean* worktree never gets here — it is removed without asking — so the
	 * question is only ever put in front of somebody when the answer is not
	 * obvious.
	 */
	| {
			readonly kind: "worktree-close";
			readonly workspaceId: string;
			/** What the row calls it, so the question names what it is about. */
			readonly label: string;
			/**
			 * The folder that is about to be deleted.
			 *
			 * Two worktrees of one repository are two rows with different labels
			 * and the same everything else, and a label is not enough to check you
			 * are about to destroy the right one.
			 */
			readonly root: string;
			readonly branch?: string;
			/** Nothing when DevHub could not read the working tree at all. */
			readonly dirty?: boolean;
	  }
	| { readonly kind: "chord-help"; readonly rows: readonly ChordHelpRowWire[] }
	/**
	 * A page's question in the quick pick (`QuickPickRequestWire`). Closes
	 * with the row's index (rows) or the text (an input) as its response;
	 * Escape answers -1.
	 */
	| ({ readonly kind: "quick-pick" } & QuickPickRequestWire)
	/**
	 * Turning voice input on from the microphone, where that downloads its
	 * model: what is downloaded, from where, to where, and that it runs on
	 * the Mac afterwards. Closes with 0 for ダウンロード; anything else,
	 * Escape included, is キャンセル and leaves voice input off.
	 */
	| { readonly kind: "voice-consent"; readonly consent: VoiceConsentWire }
	/**
	 * What `Cmd+Q Shift+T` would reopen, newest first, as a list to choose
	 * from. Closes with the chosen row's index; main
	 * reopens that entry (`model/recentlyClosed.ts`).
	 */
	| {
			readonly kind: "recently-closed";
			readonly rows: readonly RecentlyClosedRowWire[];
	  }
	/**
	 * The notification history: the toasts this run, newest first. Closes
	 * with the chosen row's index; the `toasts` page does what that toast
	 * offered, if it still can.
	 *
	 * `atBell`: the history is a popover pointing at the title bar's bell,
	 * whether the bell or the chord opened it, and the layer is not dimmed
	 * under it. Without it — the window was made with no title bar, so there
	 * is no bell — it is a sheet like every other list.
	 */
	| {
			readonly kind: "notification-history";
			readonly rows: readonly NotificationHistoryRowWire[];
			/**
			 * A popover pointing at the title bar's bell, where the document
			 * draws it; absent while there is no bar: a sheet.
			 */
			readonly atBell?: true;
			/**
			 * A button that was just pressed and left its entry as it was
			 * (詳細をコピー): the history is shown again with it saying so.
			 */
			readonly confirmed?: { readonly row: number; readonly action: number };
	  }
	/**
	 * Theme: Preview… — every theme that can be worn. The row under the
	 * cursor is worn while it is there (`previewColorTheme`); choosing one
	 * keeps it for the session, closing with its index; Escape puts back what
	 * was worn before. Nothing is written to the settings.
	 */
	| {
			readonly kind: "theme-preview";
			readonly rows: readonly ThemePreviewRowWire[];
			/** The row of the theme worn when it opened. */
			readonly current: number;
	  }
	| {
			/**
			 * The wording DevHub is about to say, before it says it.
			 *
			 * The agent is already starting behind this sheet — that is the point
			 * of it being a modal and not a step in the flow's picker chain: the
			 * two waits run at once, and whichever finishes second is the one that
			 * decides when the text goes.
			 */
			readonly kind: "injection-review";
			readonly agentId: string;
			/** The intent this sheet is reviewing, in `main/agent/injection.ts`. */
			readonly injectionId: string;
			/** What the action's name is, so the sheet says what is being sent. */
			readonly actionName: string;
			/** The template, rendered. The starting contents of the field. */
			readonly text: string;
	  }
	/**
	 * Everything waiting for the person's trust, on one sheet of checkboxes
	 * (`main/shell/trustBroker.ts`). Main redraws it as more joins; the page
	 * answers with `answerTrust`, and any other close is a no to all of it.
	 */
	| { readonly kind: "trust-review"; readonly review: TrustReviewWire }
	/**
	 * Which sites' cookies and which sites' saved passwords to import from
	 * the person's Chrome or Edge (`main/browser/cookieImport.ts`): the
	 * stores' sites and how many cookies and passwords each has, never a
	 * value. The page
	 * answers with `answerCookieImport`; any other close imports nothing.
	 */
	| {
			readonly kind: "cookie-import";
			readonly importId: string;
			/** The browser and profile read: `Google Chrome（仕事）`. */
			readonly source: string;
			readonly sites: readonly CookieSiteRow[];
			/** What the operating system will ask before the values are read (the Keychain on macOS). */
			readonly keyNote: string;
	  }
	| {
			readonly kind: "close-confirmation";
			readonly confirmationId: string;
			/**
			 * What is being asked, subject included.
			 *
			 * There used to be an `agentId` beside it, and the page recovered the
			 * identity by sniffing the request it had sent — which cannot work
			 * for a confirmation main raised on its own. The purpose says what it
			 * is about. See `ConfirmationPurposeWire`.
			 */
			readonly purpose: ConfirmationPurposeWire;
	  };

export interface OpenModal {
	readonly id: string;
	readonly request: ModalRequest;
}

/**
 * What the menu bar asks the page to do.
 *
 * Only the commands the page genuinely owns are here. Everything the model
 * owns — selecting an activity, hiding the sidebar, closing a workspace — is
 * dispatched in main as an ordinary intent, because routing it through the
 * page would be a second way to do what there is already one way to do.
 */
export type MenuCommand =
	| "open_workspace_picker"
	/**
	 * Put the keyboard on the Sidebar's selected row.
	 *
	 * Half of one act, and the half main cannot do: main moves the keyboard
	 * into the Sidebar's view, because no page can focus another page, and the
	 * Sidebar's page puts it on the selected row, because no one but that page
	 * knows which row that is.
	 *
	 * There used to be a `focus_agent_pane` beside this, for the other end of
	 * `Cmd+Q Cmd+J`. It is gone: the Agents are a view of their own now, so
	 * "put the keyboard in the Agent's pane" is a focus call in main like every
	 * other one, and there is nothing left for a page to be asked.
	 */
	| "focus_sidebar";
