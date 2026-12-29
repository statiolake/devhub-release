/**
 * The ways a folder is opened: gone to as the person, with an Agent or
 * without; on the way to an Agent; for `devhub --tell`, nothing selected; from
 * a sheet the person may have left meanwhile; as a branch's worktree. What
 * differs is what is selected, where the row goes and what follows; the
 * opening itself is one (`workspaceOpenings.ts`).
 */

import type {
	BranchListWire,
	AgentLaunch,
} from "../../ipc/workspaceOpening.js";
import type { AppModel } from "../../model/appModel.js";
import {
	locationKey,
	workspaceLocation,
	type RequestedLocation,
} from "../../model/location.js";
import {
	requestedLocation,
	type RequestedWorkspaceLocation,
} from "../../model/intents.js";
import { failureText } from "../../model/failure.js";
import { baseName } from "../../model/pathNames.js";
import { type WorktreeWanted } from "../../model/worktrees.js";
import { runtimeFor } from "../runtime/registry.js";
import type { Runtime } from "../runtime/runtime.js";
import type { AskForAgent, AskedAgent } from "./askedAgent.js";
import { listBranchCandidates } from "./gitReadings.js";
import { type GitCommand } from "./git.js";
import type { KeyboardPlace } from "./keyboardPlace.js";
import type { Notices } from "./notices.js";
import type { OpenedFolders } from "./openedFolder.js";
import { repositoryWorktrees } from "./sessionWorktree.js";
import type { SheetAct } from "./sheetActs.js";
import type { HomeOf } from "./snapshotWire.js";
import { abbreviateHome } from "../../model/location.js";
import {
	BY_PERSON,
	type WorkspaceOpenings,
	type AskedWorkspace,
	type WorkspaceOpenedBy,
	type WorkspacePlacement,
} from "./workspaceOpenings.js";

export interface FolderOpensPorts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	readonly openings: WorkspaceOpenings;
	readonly keyboard: Pick<KeyboardPlace, "inSidebar">;
	readonly notices: Notices;
	/** `AskedAgents.ask`. */
	readonly askForAgent: (start: AskForAgent) => Promise<AskedAgent>;
	/** The person went to a place on this machine: what stands there is theirs to see. */
	readonly wentTo: (location: RequestedWorkspaceLocation) => void;
	/** `git` on a machine; none given, this one. */
	readonly gitCommand: (runtime?: Runtime) => Promise<GitCommand>;
	/** Where a worktree is to be expected, before git has said. */
	readonly worktrees: Pick<OpenedFolders, "expected">;
	readonly homeOf: HomeOf;
}

/** A folder to open, and what opening it does to whoever asks. */
export interface FolderWanted {
	readonly location: RequestedWorkspaceLocation;
	/** The folder is this worktree's, found or made first. */
	readonly worktree?: WorktreeWanted | undefined;
	/** Where its row goes; none given, `automatic`. */
	readonly placement?: WorkspacePlacement;
	/**
	 * Where it takes the person.
	 *
	 * `workspace`: there, selected. Somebody opened this Workspace (the
	 * Workspace picker, `Cmd+Q F`, a folder from the command line): its editor
	 * starts or wakes at once when that is what its editor area shows, and it
	 * is a place for Back and Forward the moment it is selected.
	 *
	 * `agent`: there, on the way to an Agent (a resumed session, an Issue's
	 * worktree, a reopened Agent, one asked for with the folder). Nothing
	 * starts: the editor area shows its placeholder until somebody asks
	 * (`docs/window-and-pages.md`), and the Agent it then makes is the place
	 * (`AppModel.addAgent`).
	 *
	 * `nowhere`: the Workspace is made (or found) and appears in the Sidebar,
	 * and nothing else happens: no selection, so nothing shown, no keyboard
	 * moved and no workbench asked for (it starts in the background, as any
	 * Workspace not on screen does).
	 */
	readonly to: "workspace" | "agent" | "nowhere";
	/** Whose it is (`openerOf`). */
	readonly by: WorkspaceOpenedBy;
}

/** What each destination is to the model (`open_folder`). */
const FOCUS = {
	workspace: { reason: "explicit" },
	agent: {},
	nowhere: { focus: "none" },
} as const;

/** Opening a folder, each way it is asked for. */
export class FolderOpens {
	readonly #ports: FolderOpensPorts;

	constructor(ports: FolderOpensPorts) {
		this.#ports = ports;
	}

	/**
	 * Ask for a folder's Workspace: answered once it is in the model, which for
	 * one on another machine, or whose worktree is made first, is before it is
	 * open (`workspaceOpenings.ts`).
	 */
	async ask({
		location,
		placement,
		to,
		by,
		worktree,
	}: FolderWanted): Promise<AskedWorkspace> {
		if (to !== "nowhere") {
			// Opening a folder is going there, keyboard and all: the selection it
			// makes is where the keys land, the Sidebar it may have been asked
			// from included. See `KeyboardPlace.arrive`.
			this.#ports.keyboard.inSidebar = false;
			this.#ports.wentTo(location);
		}
		return this.#ports.openings.ask(
			{
				location,
				...(worktree === undefined ? {} : { worktree }),
				...by,
				...FOCUS[to],
			},
			placement,
		);
	}

	/**
	 * Open a folder on the page's behalf: its Workspace, the Agent asked for with
	 * it in it.
	 *
	 * `withAgent` is the profile the person asked to start in it — the picker's
	 * Command gesture — and how they asked for it to be shown, and it is carried here rather than made a second call
	 * because it is one act: a folder opened for an agent that then failed to
	 * start would leave them looking at a workspace they did not ask for on its
	 * own. Every way of opening ends up here, so the gesture means the same
	 * thing on a folder that already existed, one a source offered to make, one
	 * just created and one just cloned.
	 *
	 * Who: always the person. This is the window's open — the picker, prefix `f`
	 * and `i`, a folder from the command line, a session resumed from the agent
	 * picker or `/resume`, a reopen — so the Workspace is theirs, listed among
	 * their rows (`Workspace.pinned`, `open_folder`'s `byPerson`).
	 */
	async open(
		wanted: Pick<FolderWanted, "location" | "placement" | "worktree">,
		withAgent?: AgentLaunch,
	): Promise<AskedWorkspace> {
		const asked = await this.ask({
			...wanted,
			to: withAgent === undefined ? "workspace" : "agent",
			by: BY_PERSON,
		});
		this.#ports.openings.sayEnd(asked);
		if (withAgent !== undefined)
			// In the model and selected: that is what the sheet waited for. How
			// its launch goes is said in its own pane.
			await this.#ports.askForAgent({
				workspaceId: asked.id,
				profileId: withAgent.profileId,
				// The person answered "which profile", not "where to put it". The
				// Agent gets the plain arrangement, the same one `devhub --agent`
				// gets, and the modifier they used to get here has already been spent
				// saying they wanted an agent at all.
			});
		return asked;
	}

	/**
	 * Open the folder a sheet's answer made (`SheetActs`): as any open from a
	 * sheet, or, for a person who has gone on meanwhile, without taking them
	 * there. `done` says then that it is there, with the way to it.
	 */
	async fromSheet(
		act: SheetAct,
		done: string,
		path: string,
		withAgent: AgentLaunch | undefined,
	): Promise<AskedWorkspace> {
		const location = requestedLocation({ kind: "local", path });
		if (!act.left)
			return this.open({ location, placement: "below-selection" }, withAgent);
		const asked = await this.ask({ location, to: "nowhere", by: BY_PERSON });
		const workspaceId = await asked.opened;
		this.#ports.notices.report({
			level: "info",
			summary: done,
			actions: [this.#ports.openings.show(workspaceId)],
		});
		if (withAgent !== undefined) {
			const agent = await this.#ports.askForAgent({
				workspaceId,
				profileId: withAgent.profileId,
				focus: "none",
			});
			await agent.started;
		}
		return asked;
	}

	/**
	 * The branches of the repository the selection's Workspace is in, for the
	 * workspace picker: nothing for Scratch, a folder git does not know, or a
	 * git that cannot be asked.
	 */
	async selectionBranches(): Promise<BranchListWire | undefined> {
		const model = this.#ports.model();
		const anchor = this.#ports.openings.placementAnchor();
		const workspace =
			anchor === undefined ? undefined : model.workspace(anchor);
		if (workspace === undefined) return undefined;
		const place = workspace.location;
		try {
			const runtime = runtimeFor(workspaceLocation(place));
			const command = await this.#ports.gitCommand(runtime);
			const branches = await listBranchCandidates(command, place.path);
			const repository = await repositoryWorktrees(command, place.path);
			const open = new Set(
				model.rows.map((each) => locationKey(each.location)),
			);
			// A Workspace's root is its real path; git lists the path it was given.
			const real = new Map(
				await Promise.all(
					branches.flatMap((branch) =>
						branch.worktree === undefined
							? []
							: [
									runtime
										.realpath(branch.worktree)
										.catch(() => branch.worktree!)
										.then((path) => [branch.worktree!, path] as const),
								],
					),
				),
			);
			const keyOf = (path: string) =>
				locationKey(
					workspaceLocation({ ...place, path: real.get(path) ?? path }),
				);
			return {
				place,
				repository: baseName(repository?.worktrees[0]?.path ?? place.path),
				branches: branches.map((branch) => ({
					...branch,
					...(branch.worktree === undefined
						? {}
						: {
								written: abbreviateHome(
									branch.worktree,
									this.#ports.homeOf(workspaceLocation(place)),
								),
							}),
					open:
						branch.worktree !== undefined && open.has(keyOf(branch.worktree)),
				})),
			};
		} catch (error: unknown) {
			console.warn(
				`[devhub] the branches of ${place.path} could not be listed: ${failureText(error)}`,
			);
			return undefined;
		}
	}

	/**
	 * A branch row of the workspace picker: its worktree opened (or focused),
	 * or made for it first, as a step of the opening (`openedFolder.ts`), and
	 * placed under the selection's Workspace like every opening from here.
	 * `create`: the New Branch row, a branch to start when it is nowhere yet.
	 */
	async openBranch(
		place: RequestedLocation,
		branch: string,
		create: boolean,
		withAgent: AgentLaunch | undefined,
		/** The folder the row had it checked out in. */
		listed: string | undefined,
	): Promise<AskedWorkspace> {
		const wanted: WorktreeWanted = {
			clone: place.path,
			work: { kind: "branch", create },
			branch,
		};
		return this.open(
			{
				location: this.#ports.worktrees.expected(place, wanted, listed),
				placement: "below-selection",
				worktree: wanted,
			},
			withAgent,
		);
	}
}
