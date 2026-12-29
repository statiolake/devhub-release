/**
 * Assigning an Issue or a pull request: the branch it has, the folder it is
 * worked in, and the Agent started there and told about it.
 *
 * The window's sheet asks each of the three in turn (`shell/picker/`), and
 * `devhub --tell issue assign` names them all at once: the steps are these,
 * whichever asked. The questions put to git and GitHub are `git.ts`'s and
 * `github.ts`'s, which clone is meant is `issues.ts`'s.
 */

import type { TellCommand } from "../cli/tell/command.js";
import { noIssueAction } from "../../model/configTables/agentActions.js";
import { domainRefusal } from "../../model/requestRefusals.js";
import { settingsProfile } from "../../model/configuredProfiles.js";
import { noSuchProfile } from "./agentProfiles.js";
import type {
	AssignmentBranchWire,
	IssueAssignment,
	IssueFolderRequest,
} from "../../ipc/workspaceOpening.js";
import {
	unfilledIn,
	variablesSaid,
	type ActionValues,
	enabledActions,
} from "../../model/agentActions.js";
import type { AppModel } from "../../model/appModel.js";
import type { Config } from "../../model/config.js";
import type { ConfiguredAgentAction } from "../../model/configTables/agentActions.js";
import {
	type AgentId,
	type WorkspaceId,
	type AgentProfileId,
} from "../../model/ids.js";
import { DomainErrorCode } from "../../model/domainError.js";
import {
	presentationOf,
	type AgentProfileKind,
} from "../../model/agentProfile.js";
import {
	workspaceLocation,
	type RequestedLocation,
} from "../../model/location.js";
import {
	gitHubItemUrl,
	branchNamesIssue,
	parseGitHubItemUrl,
	type GitHubItem,
	NOT_AN_ITEM_URL,
	sameRepositoryName,
	repositoryName,
} from "../../model/github.js";
import {
	requestedLocation,
	type IntentOutcome,
	type IntentFocus,
	type UserIntent,
} from "../../model/intents.js";
import { turnReadable, unfollowedRefusal } from "../../model/turns.js";
import type {
	OriginFetch,
	WorktreeTerms,
	WorktreeWanted,
} from "../../model/worktrees.js";
import { ISSUE_LINK_KEY, startRefusal } from "../orchestrator/invariant.js";
import type { SessionContext } from "../orchestrator/sessionContext.js";
import { runtimeFor } from "../runtime/registry.js";
import type { Runtime } from "../runtime/runtime.js";
import type { CancellationToken } from "../terminal/ports.js";
import type { AskedAgent, AskForAgent } from "./askedAgent.js";
import { fetchBranchFrom, prepareIssueCheckout } from "./gitCheckouts.js";
import {
	findBranch,
	remoteForRepository,
	listBranchCandidates,
	worktreeForBranch,
} from "./gitReadings.js";
import { workspaceFailure } from "../../model/failure.js";
import { type GitCommand } from "./git.js";
import { heldToken, readGitHubToken } from "./ghCli.js";
import { readIssueLinkedBranch, readPullRequestHead } from "./github.js";
import { cloneForAssignment, findClones } from "./issues.js";
import { deadlinedLookup } from "./pickerLookups.js";
import type { FolderOpens } from "./folderOpens.js";
import type { OpenedFolders } from "./openedFolder.js";
import {
	type AskedWorkspace,
	BY_PERSON,
	openerOf,
} from "./workspaceOpenings.js";
import { settingsPath } from "../../model/menuPath.js";
import { Refusal } from "../../model/refusal.js";
import type { RepositoryReference } from "../../model/github.js";

/** What `prepareIssue` settled: the folder the agent will work in. */
export interface PreparedIssue {
	readonly place: RequestedLocation;
	readonly origin: OriginFetch | undefined;
	/** The Workspace opened on it, when it is a worktree's. */
	readonly workspaceId?: WorkspaceId;
}

/** `issue assign`, as its line was read. */
type IssueAssignCommand = Extract<
	TellCommand,
	{ readonly verb: "issue-assign" }
>;

/** The same with what its words name found: the repository, the Workspace, the terms. */
export interface IssueAssignRequest
	extends Pick<
		IssueAssignCommand,
		"url" | "worktreeName" | "place" | "editorOnly" | "name" | "model"
	> {
	/**
	 * The code repository: `--repo`, else the task's Workspace's, else the
	 * Issue's own. Which clone of it is the app's one rule
	 * (`shell/issues.ts` `cloneForAssignment`).
	 */
	readonly repository: RepositoryReference;
	/** `--workspace`, resolved: the open Workspace whose clone to use. */
	readonly workspace: WorkspaceId | undefined;
	readonly branch: string | undefined;
	readonly profile: AgentProfileId | undefined;
	readonly action: string | undefined;
	/**
	 * `--offline`: when the fetch `origin` gets first fails, go on from the
	 * copy on disk rather than stop. Without it a failed fetch is the answer.
	 */
	readonly offline: boolean;
	/**
	 * The orchestrator's side asked (`TellCall.callerIsOrchestratorSide`):
	 * a folder this opens is managed (`Workspace.managed`).
	 */
	readonly managed?: true;
}

/**
 * How the Issue flow's first message goes out, where the caller decides it
 * rather than the action: `review` overrides its `confirm_before_send` (false
 * from `devhub --tell`, which draws no sheet).
 */
interface IssuePromptHow {
	readonly review?: boolean;
	/** `"none"` from `devhub --tell`: nothing is selected, shown or focused. */
	readonly focus?: IntentFocus;
	/** The orchestrator's side asked: a folder it opens is managed. */
	readonly managed?: true;
	/** `issue assign --model`: the model over the profile's own (`agentModel.ts`). */
	readonly model?: string;
	/** What its session is for (`DEVHUB_CONTEXT`); absent: nothing in particular. */
	readonly context?: SessionContext;
}

export interface IssueAssignmentPorts {
	readonly config: () => Config;
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	readonly launchEnvironment: () => Readonly<Record<string, string>>;
	/** `git` on a machine; none given, this one. */
	readonly gitCommand: (runtime?: Runtime) => Promise<GitCommand>;
	readonly dispatch: (intent: UserIntent) => Promise<IntentOutcome>;
	readonly openFolder: FolderOpens["ask"];
	/** Say how its opening ends, once the person is not at it (`WorkspaceOpenings.sayEnd`). */
	readonly sayEnd: (asked: AskedWorkspace) => void;
	/** What is known of that worktree, before it is made and after (`openedFolder.ts`). */
	readonly worktrees: Pick<OpenedFolders, "expected" | "fetchFor">;
	/** Ask for an Agent: answered once it is in the model, before it has started. */
	readonly askForAgent: (
		start: AskForAgent,
		context?: SessionContext,
	) => Promise<AskedAgent>;
	/** Compose an action for an Agent and queue it, behind the review sheet when `review`. */
	readonly sayToAgent: (
		agentId: AgentId,
		kind: AgentProfileKind,
		action: ConfiguredAgentAction,
		values: ActionValues,
		review: boolean,
	) => void;
}

/** The Issue or pull request `url` names; refused when it names none. */
export function assignableItem(url: string): GitHubItem {
	const item = parseGitHubItemUrl(url);
	if (item === undefined) throw workspaceFailure(NOT_AN_ITEM_URL);
	return item;
}

/** The folder an Issue is to be worked in. */
interface IssueFolder extends PreparedIssue {
	/** The Workspace opened on it, when it is a worktree's. */
	readonly workspaceId?: WorkspaceId;
}

/** Assigning an Issue or a pull request, from the window's sheet and from the command line. */
export class IssueAssignments {
	readonly #ports: IssueAssignmentPorts;

	constructor(ports: IssueAssignmentPorts) {
		this.#ports = ports;
	}

	/**
	 * Tell the Agent that was just started what it is for.
	 *
	 * The wording is a setting — `agent_actions`, see `model/agentActions.ts` —
	 * so this fills in the Issue and translates the skill notation for whichever
	 * agent it is being said to, and queues the text: the Agent's program is
	 * still starting, and it goes once the Agent is at its prompt
	 * (`agent/conversation/heldRecord.ts`).
	 *
	 * A message that cannot be composed is not an error worth stopping for. The
	 * workspace is open and the Agent is running, which is the whole of what the
	 * flow was for; the person types the URL themselves and nothing is lost.
	 *
	 * Held, not sent: the Agent has no conversation yet. When it goes is the
	 * conversation's to decide; this side only ever says what.
	 */
	#queuePrompt(
		agentId: AgentId,
		item: GitHubItem,
		actionId: string | undefined,
		how: IssuePromptHow = {},
	): void {
		// Closed meanwhile.
		const agent = this.#ports.model().agent(agentId);
		if (agent === undefined) return;
		// The action the person chose in the flow, and nothing else. No action
		// means they have none configured, which is a decision — the agent starts
		// and DevHub says nothing — rather than a gap to fill with a default.
		const action = this.#action(actionId);
		if (action === undefined) return;
		// One pair of names for either kind. A person's actions are their own
		// wording, written before pull requests were accepted at all, and a
		// second pair meaning the same thing would make every template that
		// wanted to work for both say everything twice. `{{ISSUE_URL}}` is
		// the URL of the thing that was assigned, whichever it was.
		const values = {
			ISSUE_URL: gitHubItemUrl(item),
			ISSUE_NO: String(item.number),
		};
		this.#ports.sayToAgent(
			agent.id,
			agent.profile.kind,
			action,
			values,
			issuePromptReview(action, how),
		);
	}

	/** The Issue action the person has on by this id. */
	#action(id: string | undefined): ConfiguredAgentAction | undefined {
		return enabledActions(this.#ports.config(), "issue").find(
			(one) => one.id === id,
		);
	}

	/**
	 * Refuse an Issue action whose message would keep a variable with no value,
	 * where no sheet is drawn to look at it on: before anything is started.
	 */
	#refuseUnfilled(actionId: string | undefined): void {
		const action = this.#action(actionId);
		if (action === undefined) return;
		const unfilled = unfilledIn(action.template, action.trigger);
		if (unfilled.length === 0) return;
		const why = `Issue のアクション「${action.display_name}」（${action.id}）の文面にある ${variablesSaid(unfilled)} には、Issue をアサインするときに入る値がありません。何も始めていません。`;
		throw new Refusal(
			`${why}settings.toml の agent_actions.${action.trigger}.${action.id}.template からそれを除くようマスターに頼むか、--action で別のアクションを選んで、もう一度実行してください。`,
			`${why}${settingsPath("Actions")} でこのアクションの文面からそれを除くか、別のアクションを選んで、もう一度実行してください。`,
		);
	}

	/**
	 * `--tell issue assign`, its first half: everything that can be settled
	 * before an agent is started — the repository (its clone the one rule's,
	 * `cloneForAssignment`, on whichever machine it is), the fetch and the
	 * branch's folder. It runs when the command is typed, whether or not a
	 * slot is free; only the start of the agent (`assignFromCli`) waits
	 * for one. Not `assign` in two halves, and so named for who asks: there
	 * what the person leaves open is chosen from the settings.
	 */
	async prepareFromCli(request: IssueAssignRequest): Promise<PreparedIssue> {
		// Everything is named (`tell/verbs/issue.ts` refuses a call that leaves a
		// choice open): no branch derived, no profile, mode or action taken
		// from the settings or the first of a list, and the clone is the one
		// rule's or a refusal. What the command line gets must not move when
		// the settings do.
		const config = this.#ports.config();
		assignableItem(request.url);
		this.#refuseUnfilled(request.action);
		// The clone is the one rule's (`cloneForAssignment`), out of every
		// clone the Assign Issue sheet would list — the open Workspaces with
		// their machines, so one on an SSH host is seen — and it keeps its
		// machine from here to the folder and the agent.
		const open = this.#ports.model().workspaces;
		const clone = cloneForAssignment(
			request.repository,
			await deadlinedLookup(repositoryName(request.repository), (cancel) =>
				findClones(
					config,
					(place) =>
						this.#ports.gitCommand(runtimeFor(workspaceLocation(place))),
					request.repository,
					open.map((workspace) => workspace.location),
					cancel,
				),
			),
			open,
			request.workspace,
		);
		// `origin` is fetched once, first, inside: a fetch that fails stops
		// here with git's reason unless `--offline` said to go on from the copy
		// on disk — the window's "Start from the copy on this machine".
		return this.#folder(
			{
				issueUrl: request.url,
				place: clone,
				...(request.branch === undefined
					? {}
					: { branch: request.branch, inRoot: request.place === "root" }),
				...(request.offline ? { allowStaleBase: true } : {}),
			},
			openerOf(request.managed),
			request.worktreeName,
		);
	}

	/**
	 * `--tell issue assign`, its second half: the Assign Issue sheet's steps
	 * after the folder is decided, with the person's choices given as
	 * arguments — open the folder, then the agent.
	 */
	async assignFromCli(
		request: IssueAssignRequest,
		prepared: PreparedIssue,
		context: SessionContext | undefined,
	): Promise<{
		readonly workspaceId: WorkspaceId;
		readonly agentId: AgentId | undefined;
		readonly origin?: OriginFetch | undefined;
	}> {
		const config = this.#ports.config();
		const { place: folder, origin } = prepared;
		if (request.editorOnly) {
			// The folder in the Sidebar, as `workspace open` puts it there.
			const asked = await this.#ports.openFolder({
				location: requestedLocation(folder),
				to: "nowhere",
				by: openerOf(request.managed),
			});
			return {
				workspaceId: await asked.opened,
				agentId: undefined,
				origin,
			};
		}
		const profile = settingsProfile(config, request.profile);
		if (profile === undefined) throw noSuchProfile(String(request.profile));
		const action = this.#action(request.action);
		if (request.action !== undefined && action === undefined)
			throw new Refusal(noIssueAction(request.action));
		const assigned = await this.assign(
			{
				issueUrl: request.url,
				place: folder,
				profileId: profile.id,
				...(action === undefined ? {} : { actionId: action.id }),
				...(request.name === undefined ? {} : { name: request.name }),
			},
			{
				review: false,
				focus: "none",
				...(request.managed === undefined ? {} : { managed: request.managed }),
				...(request.model === undefined ? {} : { model: request.model }),
				...(context === undefined ? {} : { context }),
			},
		);
		return {
			workspaceId: assigned.workspaceId,
			agentId: assigned.agentId,
			origin,
		};
	}

	/**
	 * The folder an Issue is worked in, made or found for the window's sheet,
	 * which asks for the agent next: that question is about a folder, whose
	 * earlier sessions, read by path on its machine, are what a person
	 * assigning review comments wants.
	 */
	async prepareFolder(request: IssueFolderRequest): Promise<IssueFolder> {
		return this.#folder(request, { byPerson: true });
	}

	/**
	 * The worktree, if one was asked for — or the one the branch is already in,
	 * which `ensureWorktree` switches to rather than duplicating — or the clone
	 * as it stands.
	 *
	 * A worktree is asked for as every one is, by opening its Workspace: its
	 * row says how far it is, and stays whatever becomes of the agent question.
	 * It takes nobody along, that question being asked still. A folder that
	 * was there already becomes a Workspace in `assign`, once an agent is
	 * chosen for it.
	 *
	 * `origin` is fetched once, first, before anything is decided about the
	 * branch (`prepareIssueCheckout`) — unless the window's flow already did
	 * and hands the result in, which is then all there is. The clone as it
	 * stands asks nothing of the remote, so it fetches nothing.
	 */
	async #folder(
		request: IssueFolderRequest,
		who: ReturnType<typeof openerOf>,
		folderName?: string,
	): Promise<IssueFolder> {
		const item = assignableItem(request.issueUrl);
		const { place, branch } = request;
		if (!branch) return { place, origin: request.origin };
		// Which work this is — an Issue, or a pull request whose branch
		// already exists — follows from the URL rather than from a second
		// field beside it, because two facts saying the same thing can
		// disagree. It also names the folder (`newWorktreeDirectory`).
		const work = { kind: item.kind, number: item.number };
		const terms: WorktreeTerms = {
			allowStaleBase: request.allowStaleBase,
			origin: request.origin,
			...(folderName === undefined ? {} : { folderName }),
			...(who.managed === true ? { forOrchestrator: true } : {}),
		};
		if (request.inRoot === true) {
			const { path, origin } = await prepareIssueCheckout(
				await this.#ports.gitCommand(runtimeFor(workspaceLocation(place))),
				place.path,
				work,
				branch,
				{ ...terms, inRoot: true },
			);
			return { place: { ...place, path }, origin };
		}
		const wanted: WorktreeWanted = {
			...terms,
			clone: place.path,
			work,
			branch,
		};
		const asked = await this.#ports.openFolder({
			location: this.#ports.worktrees.expected(place, wanted),
			worktree: wanted,
			to: "nowhere",
			by: who,
		});
		const workspaceId = await asked.opened;
		const workspace = this.#ports.model().workspace(workspaceId);
		if (workspace === undefined)
			throw domainRefusal(DomainErrorCode.UnknownWorkspace);
		return {
			place: workspace.location,
			origin: this.#ports.worktrees.fetchFor(wanted),
			workspaceId,
		};
	}

	/**
	 * Open the Issue's folder, start the agent chosen for it there, and tell it
	 * about the Issue — one act, because it is what choosing the agent means.
	 *
	 * Opening is going there, the same as opening any folder: the Workspace is
	 * selected (made, or the one already open for that folder) and the keyboard
	 * lands as `arrive` says. Which workspace it is comes from the selection
	 * rather than from matching the path back, because opening a folder *is*
	 * selecting it and the root is canonicalised on the way in.
	 *
	 * Nothing is written down about which Issue this workspace is for. The
	 * branch the flow made carries the number (`feature/128-…`), and the branch
	 * is the whole of the link — so a worktree made for the Issue shows it, and
	 * "in this workspace" on a branch that says nothing about an Issue shows
	 * nothing, which is the point: a record would have claimed the Issue while
	 * `master` was checked out.
	 */
	async assign(
		request: IssueAssignment,
		how: IssuePromptHow = {},
	): Promise<{
		readonly workspaceId: WorkspaceId;
		/** Undefined: only the editor was asked for. */
		readonly agentId: AgentId | undefined;
	}> {
		const item = assignableItem(request.issueUrl);
		const opening = requestedLocation(request.place);
		if (request.editorOnly === true) {
			// "Just open the editor": the folder becomes the selected Workspace
			// with its editor, and no agent is started or told anything.
			const asked = await this.#ports.openFolder({
				location: opening,
				to: "workspace",
				by: BY_PERSON,
			});
			this.#ports.sayEnd(asked);
			return {
				workspaceId: asked.id,
				agentId: undefined,
			};
		}
		// One agent per Issue: the Sidebar, the window's sheet and `issue
		// assign` all start here, so a second agent for work that already has
		// one is refused here and nowhere else — before anything is started.
		const refusal = startRefusal(this.#ports.model().agents, item);
		if (refusal !== undefined) throw workspaceFailure(refusal);
		// What it is started to do is words of DevHub's, and one whose state is
		// never known is told none.
		const profile = settingsProfile(this.#ports.config(), request.profileId);
		if (
			request.actionId !== undefined &&
			profile !== undefined &&
			!turnReadable({ presentation: presentationOf(profile.kind) })
		)
			throw workspaceFailure(
				`${unfollowedRefusal(`「${profile.display_name}」のエージェントには Issue で何をするかを伝えられません`)}何も始めていません。`,
			);
		if (how.review === false) this.#refuseUnfilled(request.actionId);
		const quiet = how.focus === "none";
		const asked = await this.#ports.openFolder({
			location: opening,
			to: quiet ? "nowhere" : "agent",
			// The window's own Assign Issue (prefix `i`) is the person's open.
			by: quiet ? openerOf(how.managed) : BY_PERSON,
		});
		const workspaceId = await asked.opened;
		// The name the person gave it, as Rename… gives one: kept with its
		// session, shown wherever a given name is — the one its folder's trust
		// question names it by, and the one the orchestrator hears it by.
		const name = request.name?.trim();
		// A past session is resumed and then told about the Issue, through the
		// same queue a new Agent's first message goes through.
		const agent = await this.#ports.askForAgent(
			{
				workspaceId,
				profileId: request.profileId,
				...(request.resume === undefined ? {} : { resume: request.resume }),
				...(quiet ? { focus: "none" as const } : {}),
				// `issue assign --model`: chosen.
				...(how.model === undefined
					? {}
					: { model: { name: how.model, chosen: true } }),
				...(name === undefined || name.length === 0 ? {} : { name }),
			},
			how.context,
		);
		// Its work is put with it now, not once it has started: a launch the
		// person tries again after it failed still has it.
		//
		// The item linkage, the one rule (`orchestrator/invariant.ts`): the
		// agent an Issue or a pull request is assigned to is linked to it by
		// its meta `issue=` (the item's URL, either kind), written here and
		// nowhere else.
		await this.#ports.dispatch({
			type: "set_agent_meta",
			agentId: agent.id,
			key: ISSUE_LINK_KEY,
			value: gitHubItemUrl(item),
		});
		this.#queuePrompt(agent.id, item, request.actionId, how);
		// `issue assign` answers once the Agent runs. The window's sheet has what
		// it asked for already: the Agent is on screen, and says itself how its
		// launch goes.
		if (quiet) await agent.started;
		return {
			workspaceId,
			agentId: agent.id,
		};
	}

	/**
	 * The branch this Issue or pull request already has, and what this clone can
	 * do with it.
	 *
	 * Two questions with one answer. GitHub is asked what the branch *is* — a
	 * pull request's head, an Issue's linked branch — and git is asked whether
	 * this checkout can have it: is there a remote it can be fetched from, is it
	 * here already, and is it already checked out somewhere.
	 *
	 * `origin` is not fetched here: the flow fetched it once, first
	 * (`fetchForAssignment`), and its refs are what this reads — a pull
	 * request's head, an Issue's linked branch, a branch named for the Issue.
	 * Only a fork's remote is fetched, best effort, for a pull request out of
	 * one. What is *not* softened is GitHub refusing to talk at all — no token,
	 * no such pull request — because then the flow is offering choices about
	 * something it never read.
	 */
	async branchFor(
		url: string,
		place: RequestedLocation,
		cancel?: CancellationToken,
	): Promise<AssignmentBranchWire> {
		// Every git question below runs where the repository is; only GitHub is
		// asked from here, because the token and the network are here.
		const directory = place.path;
		const item = assignableItem(url);
		const token = heldToken(
			await readGitHubToken(this.#ports.launchEnvironment()),
		);
		const git = await this.#ports.gitCommand(
			runtimeFor(workspaceLocation(place)),
		);
		if (item.kind === "pull") {
			const head = await readPullRequestHead(item, token);
			// A branch in somebody else's copy is reachable only through a remote
			// that is already there. DevHub does not add one: a flow that assigns
			// work is not the place to change the person's remotes, and the row it
			// would enable is one they can decline for a reason it can state.
			const sameRepository = sameRepositoryName(head, item);
			const remote = sameRepository
				? "origin"
				: await remoteForRepository(
						git,
						directory,
						head.owner,
						head.repository,
					);
			// `origin` was fetched as the flow began; a fork's copy was not.
			if (remote !== undefined && remote !== "origin")
				await fetchBranchFrom(git, directory, remote, head.branch, cancel);
			const whereabouts = await this.#branchWhereabouts(
				git,
				directory,
				head.branch,
				sameRepository ? undefined : repositoryName(head),
			);
			return head.state === undefined
				? whereabouts
				: { ...whereabouts, pullRequestState: head.state };
		}
		// GitHub's own record first — the branch its Create a branch button made
		// — and only then the convention, which is a guess about a name and is
		// consulted exactly because most Issues have no record to read.
		const linked = await readIssueLinkedBranch(item, token);
		// Both answers are looked for in refs the flow's first fetch brought up
		// to date, the linked one included: a branch GitHub's button made a
		// minute ago is on `origin`, and now in this clone's refs too.
		const branch =
			linked ?? (await this.#branchNamedFor(git, directory, item, cancel));
		if (branch === undefined) return { reachable: false };
		// One this clone cannot reach is said as that: what the flow then offers
		// is the sheet's to say (`IssueAssignmentPicker.tsx`).
		return await this.#branchWhereabouts(git, directory, branch, undefined);
	}

	/**
	 * A branch on this machine or on a remote that names the Issue, the one
	 * last committed to where several do.
	 *
	 * The fallback for an Issue GitHub has no linked branch for, and the same
	 * rule the Sidebar reads a branch by — so a worktree somebody made by hand,
	 * or on another machine, or in a DevHub session last week, is found by the
	 * name it already has rather than being made a second time under
	 * `feature/128-wip`.
	 */
	async #branchNamedFor(
		git: GitCommand,
		directory: string,
		item: GitHubItem,
		cancel?: CancellationToken,
	): Promise<string | undefined> {
		const branches = await listBranchCandidates(git, directory, cancel);
		// The flow works in a clone of the item's own repository, so a bare
		// number is the item's, and a branch naming another repository's Issue
		// of the same number (a tracker's) is not.
		return branches.find(({ name }) => branchNamesIssue(name, item, item))
			?.name;
	}

	/** The same three git questions, whichever kind the branch came from. */
	async #branchWhereabouts(
		git: GitCommand,
		directory: string,
		branch: string,
		fork: string | undefined,
	): Promise<AssignmentBranchWire> {
		const found = await findBranch(git, directory, branch);
		const checkedOutAt = await worktreeForBranch(git, directory, branch);
		return {
			branch,
			fork,
			reachable: found !== undefined,
			checkedOutAt,
		};
	}
}

/**
 * Whether an Issue action's first message is shown for review before it is
 * sent: the action's `confirm_before_send`, unless the caller says there is to
 * be no sheet.
 */
export function issuePromptReview(
	action: { readonly confirm_before_send: boolean },
	how: { readonly review?: boolean } = {},
): boolean {
	return how.review ?? action.confirm_before_send;
}
