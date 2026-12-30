/**
 * Every way a Workspace can be started, and the questions each one asks. One
 * family because the sheets that ask them all stand on the picker, and nothing
 * else in DevHub opens one.
 */

import type { Branch } from "../model/branch.js";
import {
	type GitHubItem,
	type GitHubLogin,
	isRepositorySpelled,
} from "../model/github.js";
import type { SshConfigHost } from "../model/sshConfig.js";
import { session, agentProfile } from "./takes.js";
import type { ItemState } from "../model/github.js";
import type { RequestedLocation } from "../model/location.js";
import type { Reason } from "../model/refusal.js";
import type { AppOutcomeWire } from "./appShell.js";
import { call, family, nothing, push } from "./calls.js";
import {
	count,
	flag,
	oneOf,
	optional,
	place,
	record,
	recordOf,
	such,
	type Take,
	type Taken,
	takes,
	text,
} from "./takes.js";
import type { OriginFetch } from "../model/worktrees.js";

const gitHubItem: Take<GitHubItem> = such(
	recordOf<GitHubItem>({
		owner: text,
		repository: text,
		number: count,
		kind: oneOf("issue", "pull"),
	}),
	isRepositorySpelled,
	"an Issue or a pull request of a GitHub repository",
);

/** To start once the Workspace is open. */
const agentToStart = record({ profileId: agentProfile });
export type AgentToStart = Taken<typeof agentToStart>;

export interface IssueRepository {
	/**
	 * The repository's own directory, and its identity: with its machine, because
	 * two hosts can both have `/srv/app`, and git run on this Mac against a
	 * directory of somebody's server would say it is not a repository.
	 */
	readonly place: RequestedLocation;
	/** On its machine, the repository itself first. */
	readonly worktrees: readonly RequestedLocation[];
}

interface FoundInSources {
	/**
	 * Which sources (and, of clones, which folders) did not answer, why, and what
	 * to do: what they have is not in the answer, so none found is not none.
	 */
	readonly unanswered: Reason | undefined;
}

export interface FoundClones extends FoundInSources {
	readonly repositories: readonly IssueRepository[];
}

/** As the person reads and types them: this Mac's home as `~`. */
export interface FoundFolders extends FoundInSources {
	readonly folders: readonly string[];
}

/**
 * The branch an Issue or a pull request already has, and what can be done with
 * it in one particular clone. Read in one call because each fact is worthless
 * without the others: a name with nowhere to fetch it from is a row that can
 * only fail, and one checked out somewhere is a different offer entirely.
 *
 * Everything absent is the ordinary case: an Issue nobody has started.
 */
export interface AssignmentBranchWire {
	readonly branch?: string;
	/**
	 * Where the branch lives, when that is not the repository being worked in:
	 * `alice/widget` for a pull request out of a fork. With `reachable` false the
	 * branch exists where this clone cannot see it, which the person is told:
	 * DevHub does not add a remote to somebody's repository on their behalf.
	 */
	readonly fork?: string;
	/** It is here, or on a remote this clone has. */
	readonly reachable: boolean;
	/** Opening that is the offer. */
	readonly checkedOutAt?: string;
	/**
	 * When GitHub said: a merged or closed one whose head is gone is stopped
	 * before the branch question with that reason.
	 */
	readonly pullRequestState?: ItemState;
	readonly home?: string;
}

/** Whether it can be worked on here. */
export const canBeHad = ({
	reachable,
	checkedOutAt,
}: AssignmentBranchWire): boolean => reachable || checkedOutAt !== undefined;

const originFetch: Take<OriginFetch> = oneOf("fetched", "on-disk");

/**
 * Where an Issue is to be worked on: a worktree DevHub makes, the one the
 * branch is already in, or the clone as it stands. When it is opened is
 * `shell/picker/IssueAssignmentPicker.tsx`'s to say.
 */
const issueFolder = record({
	item: gitHubItem,
	/** The clone's. */
	place,
	/**
	 * The branch whose worktree to open, made if it is not there yet. Absent: the
	 * clone's own folder, on whatever branch it is on.
	 */
	branch: optional(text),
	/**
	 * Check `branch` out in the clone's own folder instead: made from the default
	 * branch if need be, refused if the folder has uncommitted changes. Ignored
	 * without `branch`.
	 */
	inRoot: optional(flag),
	/**
	 * Start the branch from the `origin` already on disk: the fetch failed, and
	 * the person was asked and said to go on.
	 */
	allowStaleBase: optional(flag),
	/**
	 * What `fetchForAssignment` answered, so that `origin` is not fetched a second
	 * time. Absent, the folder step fetches first itself, as the command line's
	 * does.
	 */
	origin: optional(originFetch),
});
export type IssueFolderRequest = Taken<typeof issueFolder>;

export type IssueAssignment = IssueEditorOnly | IssueAgentAssignment;

const assignedTo = {
	item: gitHubItem,
	/** The folder `prepareIssueFolder` answered with. */
	place,
};

const issueEditorOnly = record({ ...assignedTo, editorOnly: oneOf(true) });
export type IssueEditorOnly = Taken<typeof issueEditorOnly>;

const issueAgent = record({
	...assignedTo,
	editorOnly: optional(oneOf(false)),
	profileId: agentProfile,
	/** From `agent_actions`. Absent: the agent is told nothing. */
	actionId: optional(text),
	/**
	 * Its given name from the start, as Rename… would give it. Only `devhub --tell
	 * issue assign --name` gives one; the Assign Issue sheet does not ask.
	 */
	name: optional(text),
	/**
	 * An earlier session of the profile's CLI in that folder, gone on with and
	 * then told about the Issue.
	 */
	resume: optional(session),
});
export type IssueAgentAssignment = Taken<typeof issueAgent>;

const issueAssignment: Take<IssueAssignment> = (given, what) =>
	(given as { readonly editorOnly?: unknown } | null | undefined)
		?.editorOnly === true
		? issueEditorOnly(given, what)
		: issueAgent(given, what);

/**
 * `score` is the rank main gave it by its `names`, so two sources that disagree
 * about ordering still merge into one list.
 */
export interface WorkspacePickerCandidate extends PickerStep {
	readonly label: string;
	readonly names: readonly string[];
	readonly path: string;
	/** As a person writes it (`~/work/calc`). */
	readonly written: string;
	readonly score: number;
	/** Absent: the path typed named it. */
	readonly sourceId?: string;
	/**
	 * The source's index in `workspace_sources`, which puts the merged list back
	 * in the order of Settings: sources run at once and answer at whatever speed
	 * they answer. What the path typed names comes before them all (-1).
	 */
	readonly sourceRank: number;
	/**
	 * The folder is not there yet, and choosing this row makes it. Only a date
	 * source that says `create_if_missing` and a path typed whole produce one.
	 */
	readonly missing: boolean;
	/** The very path typed, not there: the row is for this query alone. */
	readonly forQuery?: string;
	/**
	 * Its `.git` is a file pointing at another checkout's repository. Read from
	 * the folder, the same way for every source: a command source names paths
	 * without saying what they are, and a row's kind must not depend on which
	 * source happened to name it.
	 */
	readonly worktree: boolean;
}

/** It has asked every source, or was stopped. */
export function endsPicker(
	event: WorkspacePickerEvent,
): event is Extract<
	WorkspacePickerEvent,
	{ readonly kind: "completed" | "cancelled" }
> {
	return event.kind === "completed" || event.kind === "cancelled";
}

/**
 * `searchId` is `startWorkspacePicker`'s; `sequence` the order things were said
 * in.
 */
interface PickerStep {
	readonly searchId: string;
	readonly sequence: number;
}

export type WorkspacePickerEvent = PickerStep &
	(
		| {
				readonly kind: "started";
				/**
				 * Known before any source has answered: no sources configured is a
				 * different sentence from nothing found.
				 */
				readonly sourceCount: number;
		  }
		| ({ readonly kind: "candidate" } & WorkspacePickerCandidate)
		| {
				readonly kind: "source-completed";
				readonly sourceId: string;
				readonly candidateCount: number;
		  }
		| {
				readonly kind: "cancelled";
				readonly sourceId?: string;
		  }
		| ({
				readonly kind: "completed";
				readonly sourceId?: string;
				readonly candidateCount: number;
				readonly cancelled: boolean;
				/**
				 * The folders that match beyond what a list on screen is given
				 * (`MAX_CANDIDATES`, `main/shell/workspacePicker.ts`).
				 */
				readonly leftOut: number;
		  } & FoundInSources)
	);

export interface BranchListWire {
	/** The folder git was asked in: where a worktree is made from. */
	readonly place: RequestedLocation;
	readonly repository: string;
	/** Newest commit first. */
	readonly branches: readonly BranchWire[];
}

export interface BranchWire extends Branch {
	/** `worktree`, its home as `~`. */
	readonly written?: string;
	/** The folder it is checked out in is a Workspace now. */
	readonly open: boolean;
}

export const WORKSPACE_OPENING_CALLS = family("workspaceOpening", {
	/** The native folder picker; nothing when it is cancelled. */
	chooseWorkspaceFolder: call<() => string | undefined>({ heard: nothing }),
	startWorkspacePicker: call<(query: string) => string>({
		heard: takes(["query", text]),
	}),
	cancelWorkspacePicker: call<() => void>({ heard: nothing }),
	selectWorkspacePicker: call<
		(path: string, create: boolean, withAgent?: AgentToStart) => AppOutcomeWire
	>({
		heard: takes(
			["path", text],
			["create", flag],
			["withAgent", optional(agentToStart)],
		),
		phone: "acts",
	}),
	onWorkspacePicker: push<WorkspacePickerEvent>(),
	/**
	 * Of the repository the selection's Workspace is in. Nothing when the
	 * selection is in no repository (Scratch, a plain folder); refused, with why,
	 * when git did not answer.
	 */
	listSelectionBranches: call<() => BranchListWire | undefined>({
		heard: nothing,
	}),
	/**
	 * Open `branch` of the repository at `place` as a Workspace: its worktree
	 * when it has one (focused when it is open already), else a worktree made
	 * for it — a remote-only branch as a local branch tracking it — placed under
	 * the selection's Workspace. `create`: the New Branch row's branch
	 * (`model/worktrees.ts`); without it, that is refused. Answered once the
	 * Workspace has its row, which says how the rest goes: a refusal (a folder
	 * in the way, git's own) stands there with its reason. `listed`: the folder
	 * the branch was listed in (`BranchWire.worktree`), where it is expected.
	 */
	openBranchWorkspace: call<
		(
			place: RequestedLocation,
			branch: string,
			create: boolean,
			withAgent?: AgentToStart,
			listed?: string,
		) => AppOutcomeWire
	>({
		heard: takes(
			["place", place],
			["branch", text],
			["create", flag],
			["withAgent", optional(agentToStart)],
			["listed", optional(text)],
		),
		phone: "acts",
	}),
	/**
	 * Make a directory and open it, in one call: a folder created and not opened
	 * is litter, and a page that had to ask for the second half could fail between
	 * them. A failure is thrown with what to do about it, and the sheet that asked
	 * shows it and stays open.
	 */
	createProject: call<
		(path: string, withAgent?: AgentToStart) => AppOutcomeWire
	>({
		heard: takes(["path", text], ["withAgent", optional(agentToStart)]),
		phone: "acts",
	}),
	cloneProject: call<
		(
			url: string,
			parentDirectory: string,
			withAgent?: AgentToStart,
		) => AppOutcomeWire
	>({
		heard: takes(
			["url", text],
			["parentDirectory", text],
			["withAgent", optional(agentToStart)],
		),
		phone: "acts",
	}),
	/** `defaultProjectDirectory` (`main/shell/projects.ts`). */
	projectDefaultDirectory: call<() => string>({
		heard: nothing,
		phone: "reads",
	}),
	/**
	 * `collectParentDirectories` (`main/shell/workspacePicker.ts`), answered once,
	 * with all of them.
	 */
	cloneParentDirectories: call<() => FoundFolders>({
		heard: nothing,
		phone: "reads",
	}),
	/** Answers with the directory git made. Opens nothing. */
	cloneRepository: call<(url: string, parentDirectory: string) => string>({
		heard: takes(["url", text], ["parentDirectory", text]),
		phone: "acts",
	}),
	/**
	 * The person went back from a step of a sheet that was still running: a clone,
	 * a worktree. It goes on, and main says how it ended
	 * (`main/shell/sheetActs.ts`).
	 */
	leaveSheetAct: call<() => void>({ heard: nothing, phone: "acts" }),
	/**
	 * The machines `~/.ssh/config` names, read as it is asked, so one added five
	 * minutes ago is there. Empty without an SSH config.
	 */
	listSshHosts: call<() => readonly SshConfigHost[]>({
		heard: nothing,
		phone: "reads",
	}),
	/**
	 * Not `selectWorkspacePicker`'s, whose row can be a folder to *make*: there is
	 * no making a directory on a machine DevHub has not connected to.
	 */
	openSshWorkspace: call<
		(host: string, path: string, withAgent?: AgentToStart) => AppOutcomeWire
	>({
		heard: takes(
			["host", text],
			["path", text],
			["withAgent", optional(agentToStart)],
		),
		phone: "acts",
	}),
	/**
	 * Assigning an Issue is several calls, one for each of the flow's questions: a
	 * failure is answered by asking the question that led to it again.
	 */
	findIssueRepositories: call<(item: GitHubItem) => FoundClones>({
		heard: takes(["item", gitHubItem]),
		phone: "reads",
	}),
	/**
	 * Asked for a repository typed as a bare name, which is to mean what it means
	 * to `gh repo clone`. Does not throw when it cannot say (no `gh`, or one
	 * logged out): the owner typed answers it.
	 */
	githubLogin: call<() => GitHubLogin>({ heard: nothing, phone: "reads" }),
	/**
	 * Read from the refs `fetchForAssignment` left. Throws what to do about it (no
	 * token, no such pull request) for the step that asked to show.
	 */
	assignmentBranch: call<
		(item: GitHubItem, place: RequestedLocation) => AssignmentBranchWire
	>({ heard: takes(["item", gitHubItem], ["place", place]), phone: "reads" }),
	/**
	 * Fetch the clone's `origin`, once, before anything about the branch is asked.
	 * Throws `git_fetch_failed` with git's reason, for the flow to offer the copy
	 * on disk.
	 */
	fetchForAssignment: call<(place: RequestedLocation) => OriginFetch>({
		heard: takes(["place", place]),
		phone: "acts",
	}),
	/**
	 * Make or find the folder the Issue is worked in. A worktree that is made is a
	 * Workspace of the Sidebar from then on, which nobody is taken to. Throws what
	 * to do about it (a directory in the way, a fetch that failed) for the branch
	 * question to show.
	 */
	prepareIssueFolder: call<(request: IssueFolderRequest) => RequestedLocation>({
		heard: takes(["request", issueFolder]),
		phone: "acts",
	}),
	assignIssue: call<(request: IssueAssignment) => AppOutcomeWire>({
		heard: takes(["request", issueAssignment]),
		phone: "acts",
	}),
});
