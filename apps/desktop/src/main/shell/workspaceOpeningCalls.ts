/**
 * What the workspace picker and the sheets that make a folder ask of main: the
 * folders found, one opened, made or cloned, a branch's or an Issue's.
 */

import { repositoryName } from "../../model/github.js";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import type { AppOutcomeWire } from "../../ipc/appShell.js";
import type { Pushed } from "../../ipc/calls.js";
import {
	type WorkspacePickerEvent,
	WORKSPACE_OPENING_CALLS,
} from "../../ipc/workspaceOpening.js";
import type { AppModel } from "../../model/appModel.js";
import type { Config } from "../../model/config.js";
import { abbreviateHome, workspaceLocation } from "../../model/location.js";
import { requestedLocation } from "../../model/intents.js";
import { namedFailure, workspaceFailure } from "../../model/failure.js";
import { type HomeOf } from "../../model/wire.js";
import { electron } from "../electron.js";
import { answerCalls, type PageIpc } from "../pageIpc.js";
import { runtimeFor } from "../runtime/registry.js";
import type { Runtime } from "../runtime/runtime.js";
import type { FolderOpens } from "./folderOpens.js";
import { fetchOriginFirst } from "./gitCheckouts.js";
import { type GitCommand } from "./git.js";
import { readGitHubLogin } from "./ghCli.js";
import { assignableItem, type IssueAssignments } from "./issueAssignments.js";
import { findClones } from "./issues.js";
import type { Notices } from "./notices.js";
import type { Operations } from "./operations.js";
import type { Projection } from "./projection.js";
import type { PickerLookups } from "./pickerLookups.js";
import {
	cloneParentChoices,
	cloneProject,
	createProject,
	defaultProjectDirectory,
	ensureWorkspaceFolder,
} from "./projects.js";
import { type SheetActs, cloneWords } from "./sheetActs.js";
import { shellWindow } from "./shellWindow.js";
import { readSshHosts } from "./sshHosts.js";
import type { WorkspaceOpenings } from "./workspaceOpenings.js";
import {
	collectParentDirectories,
	startWorkspacePicker,
} from "./workspacePicker.js";
import { expandHome } from "../../model/homePath.js";

export interface WorkspaceOpeningParts {
	readonly folders: FolderOpens;
	readonly projection: Pick<Projection, "done">;
	readonly issues: IssueAssignments;
	readonly operations: Pick<Operations, "askedAgain">;
	/** What a question of the picker waits for. */
	readonly lookups: PickerLookups;
	readonly sheetActs: SheetActs;
	readonly openings: Pick<WorkspaceOpenings, "show">;
	readonly notices: Notices;
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	readonly config: () => Config;
	readonly launchEnvironment: () => Readonly<Record<string, string>>;
	/** `git` on a machine; none given, this one. */
	readonly gitCommand: (runtime?: Runtime) => Promise<GitCommand>;
	readonly homeOf: HomeOf;
	/** To every page that draws from the model. */
	readonly tell: <T>(push: Pushed<T>, payload: NoInfer<T>) => void;
}

/** The system's own dialog for a folder. */
export async function pickFolder(): Promise<string | undefined> {
	const { window } = shellWindow();
	const options: Electron.OpenDialogOptions = {
		properties: ["openDirectory", "createDirectory"],
	};
	const picked = window.isDestroyed()
		? await electron.dialog.showOpenDialog(options)
		: await electron.dialog.showOpenDialog(window, options);
	return picked.canceled ? undefined : picked.filePaths[0];
}

/** What the picker and the Issue sheet ask, answered. */
export function answerWorkspaceOpenings(
	ipc: Pick<PageIpc, "handle" | "on">,
	parts: WorkspaceOpeningParts,
): void {
	/** Ends the search under way: one runs at a time. */
	let cancelPicker: (() => void) | undefined;
	const clone = async (url: string, parentDirectory: string) =>
		cloneProject({
			url,
			parentDirectory,
			command: await parts.gitCommand(),
		});

	/** A folder opened for the page: what it draws from once that is done. */
	const opened = async (opening: Promise<unknown>): Promise<AppOutcomeWire> => {
		await opening;
		return parts.projection.done();
	};

	answerCalls(ipc, WORKSPACE_OPENING_CALLS, {
		chooseWorkspaceFolder: () => pickFolder(),
		startWorkspacePicker: (query) => {
			cancelPicker?.();
			const config = parts.config();
			const operationId = randomUUID();
			cancelPicker = startWorkspacePicker(
				config,
				query,
				operationId,
				(pickerEvent: WorkspacePickerEvent) => {
					parts.tell(WORKSPACE_OPENING_CALLS.onWorkspacePicker, pickerEvent);
				},
			);
			return operationId;
		},
		cancelWorkspacePicker: () => {
			cancelPicker?.();
			cancelPicker = undefined;
		},
		// Picking a candidate is the same act as opening a folder, so it takes the
		// same path through the model: one way to add a Workspace, not two.
		selectWorkspacePicker: async (path, create, withAgent) => {
			cancelPicker?.();
			cancelPicker = undefined;
			// A date source offers today's folder before anything has made it —
			// see `ensureWorkspaceFolder`, which is the making, and is separate
			// from `createProject` because the two want opposite answers to "it
			// is already there".
			return await opened(
				parts.operations.askedAgain(async () =>
					parts.folders.open(
						{
							location: requestedLocation({
								kind: "local",
								path: create
									? await ensureWorkspaceFolder(path)
									: expandHome(path, homedir()),
							}),
							placement: "below-selection",
						},
						withAgent,
					),
				),
			);
		},
		listSelectionBranches: () => parts.folders.selectionBranches(),
		openBranchWorkspace: async (place, branch, create, withAgent, listed) => {
			cancelPicker?.();
			cancelPicker = undefined;
			return await opened(
				parts.operations.askedAgain(() =>
					parts.folders.openBranch(place, branch, create, withAgent, listed),
				),
			);
		},
		// Creating and cloning end where picking does — `FolderOpens.open` — because
		// they differ only in how the directory came to exist.
		// A refusal travels the way every other one does — as the structured
		// error inside the message — so the sheet that asked shows the sentence
		// and not the catch-all.
		createProject: async (path, withAgent) => {
			cancelPicker?.();
			cancelPicker = undefined;
			return opened(
				parts.sheetActs.run(
					{ failed: `${path} にプロジェクトを作成できませんでした。` },
					async (act) => {
						const made = await createProject(path);
						return parts.folders.fromSheet(
							act,
							`${abbreviateHome(made, homedir())} を作成し、ワークスペースとして開きました。`,
							made,
							withAgent,
						);
					},
				),
			);
		},
		cloneProject: async (url, parentDirectory, withAgent) => {
			cancelPicker?.();
			cancelPicker = undefined;
			return opened(
				parts.sheetActs.run(cloneWords(url), async (act) => {
					const made = await clone(url, parentDirectory);
					return parts.folders.fromSheet(
						act,
						`${abbreviateHome(made, homedir())} にクローンし、ワークスペースとして開きました。`,
						made,
						withAgent,
					);
				}),
			);
		},
		projectDefaultDirectory: () => defaultProjectDirectory(parts.config()),
		// The folders a clone can go into: see `cloneParentChoices`.
		cloneParentDirectories: async () => {
			const config = parts.config();
			// The same walk the workspace picker runs, so the same way of going
			// wrong: a source that is a command can hang, and the person is
			// looking at "Searching…" while it does. It is a lookup like the
			// others and is bounded like the others.
			const found = await parts.lookups.bounded(
				"クローン先の候補フォルダ",
				(cancel) => collectParentDirectories(config, cancel),
			);
			return { ...found, folders: cloneParentChoices(config, found.folders) };
		},
		cloneRepository: async (url, parentDirectory) => {
			return await parts.sheetActs.run(cloneWords(url), async (act) => {
				const made = await clone(url, parentDirectory);
				if (act.left)
					parts.notices.report({
						level: "info",
						summary: `${abbreviateHome(made, homedir())} にクローンしました。`,
					});
				return made;
			});
		},
		leaveSheetAct: () => {
			parts.sheetActs.goneBack();
		},
		// The two SSH doors. Listing is read fresh at the moment the picker opens,
		// so a host added five minutes ago is there; opening goes through
		// `FolderOpens.open`, which is where every way of opening a Workspace meets.
		listSshHosts: async () => {
			return await readSshHosts();
		},
		openSshWorkspace: async (host, path, withAgent) => {
			cancelPicker?.();
			cancelPicker = undefined;
			return await opened(
				parts.operations.askedAgain(() =>
					parts.folders.open(
						{
							location: requestedLocation({ kind: "ssh", host, path }),
							placement: "below-selection",
						},
						withAgent,
					),
				),
			);
		},
		// Assigning an Issue is four calls because it is four questions, and a
		// failure has to be answerable by re-asking the one that led to it.
		findIssueRepositories: async (issueUrl) => {
			const config = parts.config();
			// Either kind: which clones a repository has is a question about the
			// repository, and an Issue and a pull request name theirs the same way.
			const issue = assignableItem(issueUrl);
			return parts.lookups.bounded(repositoryName(issue), (cancel) =>
				findClones(
					config,
					(place) => parts.gitCommand(runtimeFor(workspaceLocation(place))),
					issue,
					// Every open Workspace, with the machine it is on. A remote
					// one used to arrive as a bare path and be read by this Mac's
					// git, which answered about a directory of the same name here
					// or about nothing at all.
					parts.model().workspaces.map((workspace) => workspace.location),
					cancel,
				),
			);
		},
		// Who `gh` says this person is, asked when a sheet needs it rather than
		// kept: a login that was switched or logged out of should stop being
		// DevHub's answer the moment it stops being true.
		githubLogin: () => readGitHubLogin(parts.launchEnvironment()),
		// The branch this Issue or pull request already has, in this clone's
		// terms. A refusal travels as the structured error inside the message, so
		// the step that asked shows GitHub's own sentence and not the catch-all.
		assignmentBranch: (url, place) =>
			// The longest wait in the flow before this was bounded: a `gh`
			// call, two GraphQL queries and up to two `git fetch`es, each of
			// which may take the network timeout — ten minutes — while a
			// person looks at a spinner. Bounded like every other lookup, and
			// for the same reason: the parts' own timeouts say nothing about
			// the sum, which is the number actually being waited out.
			parts.lookups.bounded(`${url} のブランチ`, (cancel) =>
				parts.issues.branchFor(url, place, cancel),
			),
		// The fetch an assignment begins with: once, before the branch is asked
		// about, and not under the lookup deadline — it is the one network step
		// that has to finish, and it gets git's own timeout. Escape still stops
		// it (`cancelPickerLookup`). A failure is `git_fetch_failed` with git's
		// reason, which the sheet turns into "use the copy on this machine".
		fetchForAssignment: async (place) => {
			return await parts.lookups.run(async (cancel) => {
				try {
					return await fetchOriginFirst(
						await parts.gitCommand(runtimeFor(workspaceLocation(place))),
						place.path,
						{},
						cancel,
					);
				} catch (error: unknown) {
					if (cancel.isCancelled)
						throw namedFailure(
							workspaceFailure("取得はキャンセルされました。"),
						);
					throw namedFailure(error);
				}
			});
		},
		prepareIssueFolder: async (request) => {
			return await parts.sheetActs.run(
				{
					failed: `${request.issueUrl} の作業フォルダを用意できませんでした。`,
				},
				async (act) => {
					const { place, workspaceId } =
						await parts.issues.prepareFolder(request);
					// The clone as it stands is nothing that was made.
					if (act.left && request.branch)
						parts.notices.report({
							level: "info",
							summary: `${request.branch} の作業フォルダを ${abbreviateHome(place.path, parts.homeOf(workspaceLocation(place)))} に用意しました。`,
							...(workspaceId === undefined
								? {}
								: { actions: [parts.openings.show(workspaceId)] }),
						});
					return place;
				},
			);
		},
		assignIssue: (request) => opened(parts.issues.assign(request)),
	});
}
