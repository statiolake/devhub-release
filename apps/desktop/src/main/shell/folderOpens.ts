/**
 * The ways a folder is opened. What differs is what is selected, where the row
 * goes and what follows; the opening itself is one (`workspaceOpenings.ts`).
 */

import type {
	BranchListWire,
	AgentToStart,
} from "../../ipc/workspaceOpening.js";
import type { AppModel } from "../../model/appModel.js";
import {
	locationKey,
	workspaceLocation,
	type RequestedLocation,
	abbreviateHome,
} from "../../model/location.js";
import {
	requestedLocation,
	type RequestedWorkspaceLocation,
} from "../../model/intents.js";
import { baseName } from "../../model/pathNames.js";
import { type WorktreeWanted } from "../../model/worktrees.js";
import { runtimeFor } from "../runtime/registry.js";
import type { AskedAgents } from "./askedAgent.js";
import { listBranchCandidates } from "./gitReadings.js";
import { saysNoRepository, gitIn, type GitCommandOn } from "./git.js";
import type { KeyboardPlace } from "./keyboardPlace.js";
import type { Notices } from "./notices.js";
import type { OpenedFolders } from "./openedFolder.js";
import { repositoryWorktrees } from "./sessionWorktree.js";
import type { SheetAct } from "./sheetActs.js";
import type { HomeOf } from "./snapshotWire.js";
import {
	BY_PERSON,
	type WorkspaceOpenings,
	type AskedWorkspace,
	type WorkspaceOpenedBy,
	type WorkspacePlacement,
	type AskForWorkspace,
} from "./workspaceOpenings.js";

export interface FolderOpensPorts {
	readonly model: () => AppModel;
	readonly openings: WorkspaceOpenings;
	readonly keyboard: Pick<KeyboardPlace, "inSidebar">;
	readonly notices: Notices;
	readonly askForAgent: AskedAgents["ask"];
	readonly wentTo: (location: RequestedWorkspaceLocation) => void;
	readonly gitCommand: GitCommandOn;
	/** Where a worktree is to be expected, before git has said. */
	readonly worktrees: Pick<OpenedFolders, "expected">;
	readonly homeOf: HomeOf;
}

export interface FolderWanted
	extends Pick<AskForWorkspace, "location" | "worktree"> {
	/** None given: `automatic`. */
	readonly placement?: WorkspacePlacement;
	/**
	 * Where it takes the person.
	 *
	 * `workspace`: there, selected. Its editor starts or wakes at once when that
	 * is what its editor area shows, and it is a place for Back and Forward the
	 * moment it is selected.
	 *
	 * `agent`: there, on the way to an Agent (a resumed session, an Issue's
	 * worktree, a reopened Agent). Nothing starts: the editor area shows its
	 * placeholder until somebody asks (`docs/window-and-pages.md`), and the Agent
	 * it then makes is the place (`AppModel.addAgent`).
	 *
	 * `nowhere`: it appears in the Sidebar, and nothing else happens: no
	 * selection, so nothing shown and no keyboard moved.
	 */
	readonly to: "workspace" | "agent" | "nowhere";
	readonly by: WorkspaceOpenedBy;
}

const FOCUS = {
	workspace: { reason: "explicit" },
	agent: {},
	nowhere: { focus: "none" },
} as const;

export class FolderOpens {
	readonly #ports: FolderOpensPorts;

	constructor(ports: FolderOpensPorts) {
		this.#ports = ports;
	}

	async ask({
		location,
		placement,
		to,
		by,
		worktree,
	}: FolderWanted): Promise<AskedWorkspace> {
		if (to !== "nowhere") {
			// The selection it makes is where the keys land, the Sidebar it may have
			// been asked from included (`KeyboardPlace.arrive`).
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
	 * The window's open, so the Workspace is always the person's, listed among
	 * their rows.
	 *
	 * `withAgent`: the profile to start in it, one act with the opening
	 * (`ProjectSheetProps.withAgent`), whichever way the folder came.
	 */
	async open(
		wanted: Pick<FolderWanted, "location" | "placement" | "worktree">,
		withAgent?: AgentToStart,
	): Promise<AskedWorkspace> {
		const asked = await this.ask({
			...wanted,
			to: withAgent === undefined ? "workspace" : "agent",
			by: BY_PERSON,
		});
		this.#ports.openings.sayEnd(asked);
		if (withAgent !== undefined)
			// In the model and selected: that is what the sheet waited for.
			await this.#ports.askForAgent({
				workspaceId: asked.id,
				profileId: withAgent.profileId,
				// The plain arrangement, as `devhub --agent` gets: the modifier that would
				// choose where to put it was spent asking for an agent at all.
			});
		return asked;
	}

	/**
	 * The folder a sheet's answer made (`SheetActs`): a person who has gone on
	 * meanwhile is not taken there, and `done` says that it is there, with the way
	 * to it.
	 */
	async fromSheet(
		act: SheetAct,
		done: string,
		path: string,
		withAgent: AgentToStart | undefined,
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
	 * For the workspace picker. Nothing for Scratch and a folder in no repository;
	 * a git that did not answer is refused with why.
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
			const git = gitIn(await this.#ports.gitCommand(runtime), place.path);
			const branches = await listBranchCandidates(git);
			const repository = await repositoryWorktrees(git);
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
			if (saysNoRepository(error)) return undefined;
			throw error;
		}
	}

	/**
	 * A branch row of the workspace picker: its worktree opened, or made for it
	 * first, as a step of the opening (`openedFolder.ts`). `create`: the New
	 * Branch row, a branch to start when it is nowhere yet.
	 */
	async openBranch(
		place: RequestedLocation,
		branch: string,
		create: boolean,
		withAgent: AgentToStart | undefined,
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
