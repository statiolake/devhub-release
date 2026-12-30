/**
 * Assigning an Issue or a pull request: the branch it has, the folder it is
 * worked in, and the Agent started there and told about it. The window's sheet
 * asks each of the three in turn (`shell/picker/`), and `devhub --tell issue
 * assign` names them all at once: the steps are these, whichever asked.
 */

import { SETTINGS_FILE_NAME } from "../../model/workspaceSettings.js";
import { standing } from "../standing.js";
import type { TellCommand } from "../cli/tell/command.js";
import {
	noIssueAction,
	type ConfiguredAgentAction,
} from "../../model/configTables/agentActions.js";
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
	type GitHubItem,
	sameRepositoryName,
	repositoryName,
	type RepositoryReference,
} from "../../model/github.js";
import { requestedLocation, type IntentFocus } from "../../model/intents.js";
import { turnReadable, unfollowedRefusal } from "../../model/turns.js";
import type {
	OriginFetch,
	WorktreeTerms,
	WorktreeWanted,
} from "../../model/worktrees.js";
import { ISSUE_LINK_KEY, startRefusal } from "../orchestrator/invariant.js";
import type { SessionContext } from "../orchestrator/sessionContext.js";
import type { AgentStart } from "../../model/paneCommands.js";
import { runtimeFor } from "../runtime/registry.js";
import type { CancellationToken } from "../terminal/ports.js";
import type { AskedAgents } from "./askedAgent.js";
import { fetchBranchFrom, prepareIssueCheckout } from "./gitCheckouts.js";
import {
	findBranch,
	remoteForRepository,
	listBranchCandidates,
	worktreeForBranch,
} from "./gitReadings.js";
import { workspaceFailure } from "../../model/failure.js";
import {
	gitIn,
	type GitCommand,
	type GitCommandOn,
	type GitIn,
} from "./git.js";
import { tokenOf, readGitHubToken } from "./ghCli.js";
import { readIssueLinkedBranch, readPullRequestHead } from "./github.js";
import { cloneForAssignment, findClones } from "./issues.js";
import { deadlinedLookup } from "./pickerLookups.js";
import type { FolderOpens } from "./folderOpens.js";
import type { OpenedFolders } from "./openedFolder.js";
import {
	BY_PERSON,
	openerOf,
	type WorkspaceOpenings,
} from "./workspaceOpenings.js";
import { settingsPath } from "../../model/menuPath.js";
import { Refusal } from "../../model/refusal.js";
import type { Operations } from "./operations.js";
import type { childEnvironment } from "./loginEnvironment.js";

export interface PreparedIssue {
	readonly place: RequestedLocation;
	readonly origin: OriginFetch | undefined;
	/** Only when it is a worktree's. */
	readonly workspaceId?: WorkspaceId;
}

type IssueAssignCommand = Extract<
	TellCommand,
	{ readonly verb: "issue-assign" }
>;

export interface IssueAssignRequest
	extends Pick<
		IssueAssignCommand,
		"worktreeName" | "place" | "editorOnly" | "name" | "model"
	> {
	readonly item: GitHubItem;
	/**
	 * The code repository: `--repo`, else the task's Workspace's, else the Issue's
	 * own.
	 */
	readonly repository: RepositoryReference;
	readonly workspace: WorkspaceId | undefined;
	readonly branch: string | undefined;
	readonly profile: AgentProfileId | undefined;
	readonly action: string | undefined;
	/**
	 * When the fetch `origin` gets first fails, go on from the copy on disk rather
	 * than stop.
	 */
	readonly offline: boolean;
	/** The orchestrator's side asked (`TellCall.callerIsOrchestratorSide`). */
	readonly managed?: true;
}

/**
 * How the Issue flow's first message goes out, where the caller decides it
 * rather than the action.
 */
interface IssuePromptHow {
	readonly review?: boolean;
	readonly focus?: IntentFocus;
	readonly managed?: true;
	readonly model?: string;
	readonly context?: SessionContext;
	readonly held?: AgentStart["held"];
}

export interface IssueAssignmentPorts {
	readonly config: () => Config;
	readonly model: () => AppModel;
	readonly launchEnvironment: typeof childEnvironment;
	readonly gitCommand: GitCommandOn;
	readonly dispatch: Operations["dispatch"];
	readonly openFolder: FolderOpens["ask"];
	readonly itemNow: (item: GitHubItem) => GitHubItem;
	readonly sayEnd: WorkspaceOpenings["sayEnd"];
	readonly worktrees: Pick<OpenedFolders, "expected" | "fetchFor">;
	readonly askForAgent: AskedAgents["ask"];
	/** Queued, behind the review sheet when `review`. */
	readonly sayToAgent: (
		agentId: AgentId,
		kind: AgentProfileKind,
		action: ConfiguredAgentAction,
		values: ActionValues,
		review: boolean,
	) => void;
}

interface AssignedTo {
	readonly workspaceId: WorkspaceId;
	/** Undefined: only the editor was asked for. */
	readonly agentId: AgentId | undefined;
}

export const gitCommandAt = (
	command: GitCommandOn,
	place: RequestedLocation,
): Promise<GitCommand> => command(runtimeFor(workspaceLocation(place)));

export const gitAt = async (
	command: GitCommandOn,
	place: RequestedLocation,
): Promise<GitIn> => gitIn(await gitCommandAt(command, place), place.path);

export class IssueAssignments {
	readonly #ports: IssueAssignmentPorts;

	constructor(ports: IssueAssignmentPorts) {
		this.#ports = ports;
	}

	/**
	 * Tell the Agent that was just started what it is for.
	 *
	 * Queued, not sent: its program is still starting, and when it goes is the
	 * conversation's to decide (`agent/conversation/heldRecord.ts`). A message
	 * that cannot be composed is not an error worth stopping for: the Agent is
	 * running, and the person types the URL themselves.
	 */
	#queuePrompt(
		agentId: AgentId,
		item: GitHubItem,
		actionId: string | undefined,
		how: IssuePromptHow = {},
	): void {
		const agent = this.#ports.model().agent(agentId);
		if (agent === undefined) return;
		// No action means the person has none configured, which is a decision rather
		// than a gap to fill with a default.
		const action = this.#action(actionId);
		if (action === undefined) return;
		// One pair of names for either kind: a second pair would make every template
		// that wants to work for both say everything twice. `{{ISSUE_URL}}` is the
		// URL of the thing that was assigned, whichever it was.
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
			`${why}${SETTINGS_FILE_NAME} の agent_actions.${action.trigger}.${action.id}.template からそれを除くようマスターに頼むか、--action で別のアクションを選んで、もう一度実行してください。`,
			`${why}${settingsPath("Actions")} でこのアクションの文面からそれを除くか、別のアクションを選んで、もう一度実行してください。`,
		);
	}

	/**
	 * `--tell issue assign`, its first half: everything that can be settled before
	 * an agent is started. It runs when the command is typed, whether or not a
	 * slot is free; only `assignFromCli` waits for one.
	 */
	async prepareFromCli(request: IssueAssignRequest): Promise<PreparedIssue> {
		// Everything is named (`tell/verbs/issue.ts` refuses a call that leaves a
		// choice open): nothing is taken from the settings or the first of a list.
		const config = this.#ports.config();
		this.#refuseUnfilled(request.action);
		// Out of every clone the Assign Issue sheet would list, the open Workspaces'
		// on an SSH host too.
		const open = this.#ports.model().workspaces;
		const clone = cloneForAssignment(
			request.repository,
			await deadlinedLookup(repositoryName(request.repository), (cancel) =>
				findClones(
					config,
					(place) => gitCommandAt(this.#ports.gitCommand, place),
					request.repository,
					open.map((workspace) => workspace.location),
					cancel,
				),
			),
			open,
			request.workspace,
		);
		return this.#folder(
			{
				item: request.item,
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

	async assignFromCli(
		request: IssueAssignRequest,
		prepared: PreparedIssue,
		context: SessionContext | undefined,
		held?: AgentStart["held"],
	): Promise<AssignedTo & { readonly origin?: OriginFetch | undefined }> {
		const config = this.#ports.config();
		const { place: folder, origin } = prepared;
		if (request.editorOnly) {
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
				item: request.item,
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
				...(held === undefined ? {} : { held }),
			},
		);
		return {
			workspaceId: assigned.workspaceId,
			agentId: assigned.agentId,
			origin,
		};
	}

	/**
	 * For the window's sheet, which asks for the agent next: that question is
	 * about a folder, whose earlier sessions, read by path on its machine, are
	 * what a person assigning review comments wants.
	 */
	async prepareFolder(request: IssueFolderRequest): Promise<PreparedIssue> {
		return this.#folder(request, { byPerson: true });
	}

	/**
	 * The worktree, if one was asked for, or the one the branch is already in,
	 * which `ensureWorktree` switches to rather than duplicating; or the clone as
	 * it stands, which asks nothing of the remote.
	 *
	 * A worktree is asked for as every one is, by opening its Workspace: its row
	 * says how far it is, and stays whatever becomes of the agent question. It
	 * takes nobody along, that question being asked still. A folder that was there
	 * already becomes a Workspace in `assign`, once an agent is chosen for it.
	 */
	async #folder(
		request: IssueFolderRequest,
		who: ReturnType<typeof openerOf>,
		folderName?: string,
	): Promise<PreparedIssue> {
		const { item, place, branch } = request;
		if (!branch) return { place, origin: request.origin };
		const work = { kind: item.kind, number: item.number };
		const terms: WorktreeTerms = {
			allowStaleBase: request.allowStaleBase,
			origin: request.origin,
			...(folderName === undefined ? {} : { folderName }),
			...(who.managed === true ? { forOrchestrator: true } : {}),
		};
		if (request.inRoot === true) {
			const { path, origin } = await prepareIssueCheckout(
				await gitAt(this.#ports.gitCommand, place),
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
	 * about the Issue: one act, because it is what choosing the agent means.
	 */
	async assign(
		request: IssueAssignment,
		how: IssuePromptHow = {},
	): Promise<AssignedTo> {
		const { item } = request;
		const opening = requestedLocation(request.place);
		if (request.editorOnly === true) {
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
		// One agent per Issue: the Sidebar, the window's sheet and `issue assign` all
		// start here, so a second agent for work that already has one is refused here
		// and nowhere else, before anything is started.
		const alone = standing(() => {
			const refusal = startRefusal(
				this.#ports.model().agents,
				this.#ports.itemNow(item),
			);
			if (refusal !== undefined) throw workspaceFailure(refusal);
		});
		// What it is started to do is words of DevHub's, and one whose state is never
		// known is told none.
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
			by: quiet ? openerOf(how.managed) : BY_PERSON,
		});
		const workspaceId = alone.after(await asked.opened);
		const name = request.name?.trim();
		const agent = await this.#ports.askForAgent(
			{
				workspaceId,
				profileId: request.profileId,
				...(request.resume === undefined ? {} : { resume: request.resume }),
				...(quiet ? { focus: "none" as const } : {}),
				...(how.model === undefined
					? {}
					: { model: { name: how.model, chosen: true } }),
				...(name === undefined || name.length === 0 ? {} : { name }),
			},
			how.context,
			undefined,
			how.held,
		);
		// Put with it now, not once it has started: a launch the person tries again
		// after it failed still has it.
		//
		// The agent an Issue or a pull request is assigned to is linked to it by its
		// meta `issue=` (the item's URL, either kind), written here and nowhere else.
		await this.#ports.dispatch({
			kind: "set_agent_meta",
			agentId: agent.id,
			key: ISSUE_LINK_KEY,
			value: gitHubItemUrl(item),
		});
		this.#queuePrompt(agent.id, item, request.actionId, how);
		// The window's sheet has what it asked for already: the Agent is on screen,
		// and says itself how its launch goes.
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
	 * `origin` is not fetched here: the flow fetched it once, first
	 * (`fetchForAssignment`), and its refs are what this reads. What is not
	 * softened is GitHub refusing to talk at all (no token, no such pull request):
	 * the flow would offer choices about something it never read.
	 */
	async branchFor(
		item: GitHubItem,
		place: RequestedLocation,
		cancel?: CancellationToken,
	): Promise<AssignmentBranchWire> {
		const token = tokenOf(
			await readGitHubToken(this.#ports.launchEnvironment()),
		);
		const git = await gitAt(this.#ports.gitCommand, place);
		if (item.kind === "pull") {
			const head = await readPullRequestHead(item, token);
			// A branch in somebody else's copy is reachable only through a remote that
			// is already there. DevHub does not add one: a flow that assigns work is not
			// the place to change the person's remotes.
			const sameRepository = sameRepositoryName(head, item);
			const remote = sameRepository
				? "origin"
				: await remoteForRepository(git, head.owner, head.repository);
			if (remote !== undefined && remote !== "origin")
				await fetchBranchFrom(git, remote, head.branch, cancel);
			const whereabouts = await this.#branchWhereabouts(
				git,
				head.branch,
				sameRepository ? undefined : repositoryName(head),
			);
			return head.state === undefined
				? whereabouts
				: { ...whereabouts, pullRequestState: head.state };
		}
		// GitHub's own record first, and only then the convention, which is a guess
		// about a name.
		const linked = await readIssueLinkedBranch(item, token);
		const branch = linked ?? (await this.#branchNamedFor(git, item, cancel));
		if (branch === undefined) return { reachable: false };
		// One this clone cannot reach is said as that: what the flow then offers is
		// the sheet's to say (`IssueAssignmentPicker.tsx`).
		return await this.#branchWhereabouts(git, branch, undefined);
	}

	/**
	 * A branch here or on a remote that names the Issue, the one last committed to
	 * where several do: the rule the Sidebar reads a branch by. So a worktree
	 * somebody made by hand, or on another machine, is found by the name it
	 * already has rather than being made a second time.
	 */
	async #branchNamedFor(
		git: GitIn,
		item: GitHubItem,
		cancel?: CancellationToken,
	): Promise<string | undefined> {
		const branches = await listBranchCandidates(git, cancel);
		// The flow works in a clone of the item's own repository, so a bare number is
		// the item's, and a branch naming another repository's Issue of the same
		// number (a tracker's) is not.
		return branches.find(({ name }) => branchNamesIssue(name, item, item))
			?.name;
	}

	async #branchWhereabouts(
		git: GitIn,
		branch: string,
		fork: string | undefined,
	): Promise<AssignmentBranchWire> {
		const found = await findBranch(git, branch);
		const checkedOutAt = await worktreeForBranch(git, branch);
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
 * sent.
 */
export function issuePromptReview(
	action: { readonly confirm_before_send: boolean },
	how: { readonly review?: boolean } = {},
): boolean {
	return how.review ?? action.confirm_before_send;
}
