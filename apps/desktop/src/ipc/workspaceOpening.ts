/**
 * Every way a Workspace can be started, and the questions each one asks: a
 * folder found, a branch, a new project, a clone, a machine, an Issue. One
 * family because the sheets that ask them all stand on the picker, and
 * nothing else in DevHub opens one.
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

/** The Issue or pull request being assigned. */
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

/**
 * An Agent a Workspace opening should start once it is open: which profile.
 * How it is shown is DevHub's (a GUI wherever the kind has one).
 */
const agentToStart = record({ profileId: agentProfile });
export type AgentToStart = Taken<typeof agentToStart>;

/**
 * One clone of the repository an Issue lives in, with everywhere it is checked
 * out: worktrees are the same repository in several places, never a choice
 * between repositories.
 *
 * The grouping happens where the facts are. The identity is the main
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
	readonly place: RequestedLocation;
	/** Everywhere it is checked out, on its machine, the repository itself first. */
	readonly worktrees: readonly RequestedLocation[];
}

/** What every answer made of a search of the Workspace sources says beside it. */
interface FoundInSources {
	/**
	 * Which sources (and, of clones, which folders) did not answer, why, and
	 * what to do: what they have is not in the answer, so none found is not none. Undefined when they all
	 * answered.
	 */
	readonly unanswered: Reason | undefined;
}

/** The clones of a repository a search found. */
export interface FoundClones extends FoundInSources {
	readonly repositories: readonly IssueRepository[];
}

/** The folders a clone could go into, as a search found them and as the person reads and types them: this Mac's home as `~`. */
export interface FoundFolders extends FoundInSources {
	readonly folders: readonly string[];
}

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
	readonly pullRequestState?: ItemState;
	/** The home folder of the clone's machine, which its folders are written from. */
	readonly home?: string;
}

/**
 * What became of the fetch an Issue assignment starts with: `origin` fetched
 * just now, or the copy on this machine taken as it is — the fetch failed and
 * the person said to go on, or there is no `origin`.
 */
const originFetch: Take<OriginFetch> = oneOf("fetched", "on-disk");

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
const issueFolder = record({
	item: gitHubItem,
	/** The clone to work in, and the machine it is on. */
	place,
	/**
	 * The branch whose worktree to open, made if it is not there yet. Absent
	 * means the clone's own folder, on whatever branch it is on.
	 */
	branch: optional(text),
	/**
	 * Check `branch` out in the clone's own folder instead of a worktree —
	 * made from the default branch if need be, refused if the folder has
	 * uncommitted changes. Ignored without `branch`.
	 */
	inRoot: optional(flag),
	/**
	 * Start the branch from the `origin` already on disk, the fetch having
	 * failed and the person having been asked and said to go on.
	 *
	 * Absent means no, which is what every first attempt sends: a stale base is
	 * only ever used deliberately.
	 */
	allowStaleBase: optional(flag),
	/**
	 * The fetch the flow began with (`fetchForAssignment`), handed on so that
	 * `origin` is not fetched a second time: `fetched` reads the refs as
	 * current, `on-disk` reads them as they are. Absent, the folder step
	 * fetches first itself, as the command line's does.
	 */
	origin: optional(originFetch),
});
export type IssueFolderRequest = Taken<typeof issueFolder>;

/**
 * The second half: open the folder as the selected Workspace, start an agent
 * in it, and tell it about the Issue — one act, taken once the agent is chosen.
 */
export type IssueAssignment = IssueEditorOnly | IssueAgentAssignment;

/** Fields both ways of assigning share. */
const assignedTo = {
	item: gitHubItem,
	/** The folder `prepareIssueFolder` answered with, on its machine. */
	place,
};

/** "Just open the editor": open the folder as the selected Workspace, no agent. */
const issueEditorOnly = record({ ...assignedTo, editorOnly: oneOf(true) });
export type IssueEditorOnly = Taken<typeof issueEditorOnly>;

const issueAgent = record({
	...assignedTo,
	editorOnly: optional(oneOf(false)),
	profileId: agentProfile,
	/**
	 * Which action to start the agent with, from `agent_actions`.
	 *
	 * Absent when there are none configured, which is a person who has decided
	 * DevHub should start the agent and say nothing.
	 */
	actionId: optional(text),
	/**
	 * The name to give the agent as it starts, as Rename… would: kept with
	 * its session and shown wherever a given name is. Absent keeps DevHub's
	 * own label. Only `devhub --tell issue assign --name` gives one; the
	 * Assign Issue sheet does not ask.
	 */
	name: optional(text),
	/**
	 * An earlier session of the profile's CLI in that folder, which
	 * the agent goes on with and is then told about the Issue. Absent starts
	 * afresh.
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
 * One candidate the workspace picker found. `names` are what the filter
 * matches against (`model/fuzzy.ts` `searchNames`) and `score` is the rank main assigned, so two sources that
 * disagree about ordering still merge into one list.
 *
 * `sourceRank` is where the source that named it sits in `workspace_sources`,
 * and it is what puts the merged list back in the order the person wrote in
 * Settings. Sources are run concurrently and answer at whatever speed they
 * answer, so arrival order is a race between a command and a directory walk —
 * which is why the rank travels with the candidate rather than the list being
 * assumed to arrive in it.
 */
export interface WorkspacePickerCandidate extends PickerStep {
	readonly label: string;
	readonly names: readonly string[];
	readonly path: string;
	/** The path as a person writes it (`~/work/calc`). */
	readonly written: string;
	readonly score: number;
	/** The source that named it; none: the path typed did. */
	readonly sourceId?: string;
	/**
	 * The source's index in `config.workspace_sources`, from the top; what the
	 * path typed names comes before them all (-1).
	 */
	readonly sourceRank: number;
	/**
	 * The folder is not there yet, and choosing this row makes it.
	 *
	 * Only a date source that says `create_if_missing` and a path typed whole
	 * produce one. Everything else offers folders it found, so this is false
	 * for them and there is no arrangement in which a row about a folder that
	 * exists is marked missing.
	 */
	readonly missing: boolean;
	/** The very path typed, not there: the row is for this query alone. */
	readonly forQuery?: string;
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

/** Whether `event` is a picker run's last: it has asked every source, or was stopped. */
export function endsPicker(
	event: WorkspacePickerEvent,
): event is Extract<
	WorkspacePickerEvent,
	{ readonly kind: "completed" | "cancelled" }
> {
	return event.kind === "completed" || event.kind === "cancelled";
}

/** Where in a picker run something was said: the search it answers (`startWorkspacePicker`), and its place in order. */
interface PickerStep {
	readonly searchId: string;
	readonly sequence: number;
}

/** Streamed progress for one picker run. */
export type WorkspacePickerEvent = PickerStep &
	(
		| {
				readonly kind: "started";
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
				 * How many more folders match than a list on screen is given
				 * (`MAX_CANDIDATES`, `main/shell/workspacePicker.ts`): the sheet says
				 * so, and that typing more reaches them.
				 */
				readonly leftOut: number;
		  } & FoundInSources)
	);

/** The branches the workspace picker offers, and the repository they are of. */
export interface BranchListWire {
	/** The folder git was asked in, on its machine: where a worktree is made from. */
	readonly place: RequestedLocation;
	/** The repository's name, for the rows to say whose branches they are. */
	readonly repository: string;
	/** Newest commit first. */
	readonly branches: readonly BranchWire[];
}

/** A branch the picker offers. */
export interface BranchWire extends Branch {
	/** `worktree` as the person reads it, its home as `~`; absent without one. */
	readonly written?: string;
	/** The folder it is checked out in is open as a Workspace now. */
	readonly open: boolean;
}

export const WORKSPACE_OPENING_CALLS = family("workspaceOpening", {
	/** Opens the native folder picker; resolves to the pick, or nothing. */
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
	 * The branches of the repository the selection's Workspace is in, for the
	 * workspace picker to offer beside its folders. Nothing when the selection
	 * is in no repository (Scratch, a plain folder); refused, with why, when
	 * git did not answer.
	 */
	listSelectionBranches: call<() => BranchListWire | undefined>({
		heard: nothing,
	}),
	/**
	 * Open `branch` of the repository at `place` as a Workspace: its worktree
	 * when it has one (focused when it is open already), else a worktree made
	 * for it — a remote-only branch as a local branch tracking it — placed
	 * under the selection's Workspace. `create`: a branch that is nowhere yet
	 * is started from the remote's default branch (the New Branch row: work
	 * with no Issue yet); without it, that is refused. Answered once the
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
	 * The two ways a workspace can start that are not "find one that exists".
	 *
	 * Both make a directory and then open it, in one call, because they are one
	 * act: a folder created and not opened is litter, and a page that had to ask
	 * for the second half could fail between them. A failure — the folder is
	 * there already, git could not reach the URL — is thrown with what to do
	 * about it, and the sheet that asked shows it and stays open.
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
	/** Where a new project goes unless the person says otherwise. */
	projectDefaultDirectory: call<() => string>({
		heard: nothing,
		phone: "reads",
	}),
	/**
	 * The folders a clone could go into: the parents of everything the workspace
	 * sources find, in the sources' own order. Answers once, with all of them.
	 */
	cloneParentDirectories: call<() => FoundFolders>({
		heard: nothing,
		phone: "reads",
	}),
	/** Clone, and answer with the directory git made. Opens nothing. */
	cloneRepository: call<(url: string, parentDirectory: string) => string>({
		heard: takes(["url", text], ["parentDirectory", text]),
		phone: "acts",
	}),
	/**
	 * The person went back from a step of a sheet that was still running: a
	 * clone, a worktree. It goes on, and main says how it ended, since no
	 * question is waiting for it (`main/shell/sheetActs.ts`). A sheet that is
	 * closed needs no word: main closed it.
	 */
	leaveSheetAct: call<() => void>({ heard: nothing, phone: "acts" }),
	/**
	 * The machines `~/.ssh/config` already names.
	 *
	 * Read on demand rather than pushed with the snapshot, because it is not
	 * part of what DevHub *is* — it is what the picker offers, and it is asked
	 * for at the moment the picker opens so a host added five minutes ago is
	 * there. A machine with no SSH config answers with an empty list, which the
	 * picker draws as "no rows", not as a failure.
	 */
	listSshHosts: call<() => readonly SshConfigHost[]>({
		heard: nothing,
		phone: "reads",
	}),
	/**
	 * Open a folder on another machine as a Workspace.
	 *
	 * Beside `selectWorkspacePicker` rather than folded into it, because the
	 * two questions differ: a local row can be a folder a source is offering to
	 * *make*, and there is no making a directory on a machine DevHub has not
	 * connected to. They meet one call later, at `openFolder`, which is where
	 * "this is a Workspace now" is decided for every way of opening one.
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
	 * Assigning an Issue, one question at a time.
	 *
	 * Four calls rather than one, and the seams are where the flow's questions
	 * are: each can fail, and each failure is answered by re-asking the question
	 * that led to it — a URL git could not reach is corrected in the field that
	 * asked for the parent folder, not in the branch picker three steps later.
	 * A single call would have one failure for five questions.
	 */
	findIssueRepositories: call<(item: GitHubItem) => FoundClones>({
		heard: takes(["item", gitHubItem]),
		phone: "reads",
	}),
	/**
	 * Which GitHub account this machine is signed in as, so a repository typed
	 * as a bare name means the same thing to DevHub as to `gh repo clone`.
	 *
	 * Answers with the reason rather than throwing when it cannot say. Not
	 * knowing is an ordinary state of the world — no `gh`, or a `gh` that is
	 * logged out — and it is answered by typing the owner, which is something
	 * the sheet can say while it stands there.
	 */
	githubLogin: call<() => GitHubLogin>({ heard: nothing, phone: "reads" }),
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
	assignmentBranch: call<
		(item: GitHubItem, place: RequestedLocation) => AssignmentBranchWire
	>({ heard: takes(["item", gitHubItem], ["place", place]), phone: "reads" }),
	/**
	 * Fetch the clone's `origin`, once, before anything about the branch is
	 * asked: `assignmentBranch` and `prepareIssueFolder` read the refs it
	 * leaves and do not fetch it again. Throws `git_fetch_failed` with git's
	 * reason, for the flow to offer the copy on disk.
	 */
	fetchForAssignment: call<(place: RequestedLocation) => OriginFetch>({
		heard: takes(["place", place]),
		phone: "acts",
	}),
	/**
	 * Make or find the folder the Issue is worked in, and answer with it —
	 * opening nothing. Throws what to do about it — a directory in the way, a
	 * fetch that failed — because the branch question shows the reason.
	 */
	prepareIssueFolder: call<(request: IssueFolderRequest) => RequestedLocation>({
		heard: takes(["request", issueFolder]),
		phone: "acts",
	}),
	/**
	 * Open that folder as the selected Workspace, start the agent in it, and
	 * queue the Issue's action for it.
	 */
	assignIssue: call<(request: IssueAssignment) => AppOutcomeWire>({
		heard: takes(["request", issueAssignment]),
		phone: "acts",
	}),
});
