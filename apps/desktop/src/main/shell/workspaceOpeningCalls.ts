/**
 * What the workspace picker and the sheets that make a folder ask of main
 * (`WORKSPACE_OPENING_CALLS`).
 */

import { localRuntime } from "../runtime/registry.js";
import { gitHubItemUrl, repositoryName } from "../../model/github.js";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import type { AppOutcomeWire } from "../../ipc/appShell.js";
import {
	type WorkspacePickerEvent,
	WORKSPACE_OPENING_CALLS,
} from "../../ipc/workspaceOpening.js";
import type { AppModel } from "../../model/appModel.js";
import type { Config } from "../../model/config.js";
import { abbreviateHome, workspaceLocation } from "../../model/location.js";
import { requestedLocation } from "../../model/intents.js";
import { cancelledFailure, namedFailure } from "../../model/failure.js";
import { type HomeOf } from "./snapshotWire.js";
import { answerCalls, type PageAnswers } from "../pageIpc.js";
import type { FolderOpens } from "./folderOpens.js";
import { fetchOriginFirst } from "./gitCheckouts.js";
import { type GitCommandOn } from "./git.js";
import { readGitHubLogin } from "./ghCli.js";
import {
	gitAt,
	gitCommandAt,
	type IssueAssignments,
} from "./issueAssignments.js";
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
import { type SheetAct, type SheetActs, cloneWords } from "./sheetActs.js";
import { shellWindow } from "./shellWindow.js";
import { readSshHosts } from "./sshHosts.js";
import type { WorkspaceOpenings } from "./workspaceOpenings.js";
import {
	collectParentDirectories,
	startWorkspacePicker,
} from "./workspacePicker.js";
import { expandHome } from "../../model/homePath.js";
import { chosenInDialog } from "../openDialog.js";
import type { childEnvironment } from "./loginEnvironment.js";
import type { Pushes } from "./pushes.js";

export interface WorkspaceOpeningParts {
	readonly folders: FolderOpens;
	readonly projection: Pick<Projection, "done">;
	readonly issues: IssueAssignments;
	readonly operations: Pick<Operations, "askedAgain">;
	readonly lookups: PickerLookups;
	readonly sheetActs: SheetActs;
	readonly openings: Pick<WorkspaceOpenings, "show">;
	readonly notices: Notices;
	readonly model: () => AppModel;
	readonly config: () => Config;
	readonly launchEnvironment: typeof childEnvironment;
	readonly gitCommand: GitCommandOn;
	readonly homeOf: HomeOf;
	readonly tell: Pushes["tell"];
}

export async function pickFolder(): Promise<string | undefined> {
	const [picked] = await chosenInDialog(shellWindow().window, {
		properties: ["openDirectory", "createDirectory"],
	});
	return picked;
}

export function answerWorkspaceOpenings(
	ipc: PageAnswers,
	parts: WorkspaceOpeningParts,
): void {
	/** Ends the search under way: one runs at a time. */
	let cancelPicker: (() => void) | undefined;
	const stopPicker = (): void => {
		cancelPicker?.();
		cancelPicker = undefined;
	};
	const clone = async (url: string, parentDirectory: string) =>
		cloneProject({
			url,
			parentDirectory,
			command: await parts.gitCommand(localRuntime()),
		});

	const opened = async (opening: Promise<unknown>): Promise<AppOutcomeWire> => {
		await opening;
		return parts.projection.done();
	};

	const openMade = (
		act: SheetAct,
		made: string,
		how: string,
		withAgent: Parameters<FolderOpens["fromSheet"]>[3],
	) =>
		parts.folders.fromSheet(
			act,
			`${abbreviateHome(made, homedir())} ${how}し、ワークスペースとして開きました。`,
			made,
			withAgent,
		);
	answerCalls(ipc, WORKSPACE_OPENING_CALLS, {
		chooseWorkspaceFolder: () => pickFolder(),
		startWorkspacePicker: (query) => {
			stopPicker();
			const config = parts.config();
			const searchId = randomUUID();
			cancelPicker = startWorkspacePicker(
				config,
				query,
				searchId,
				(pickerEvent: WorkspacePickerEvent) => {
					parts.tell(WORKSPACE_OPENING_CALLS.onWorkspacePicker, pickerEvent);
				},
			);
			return searchId;
		},
		cancelWorkspacePicker: stopPicker,
		selectWorkspacePicker: async (path, create, withAgent) => {
			stopPicker();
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
			stopPicker();
			return await opened(
				parts.operations.askedAgain(() =>
					parts.folders.openBranch(place, branch, create, withAgent, listed),
				),
			);
		},
		createProject: async (path, withAgent) => {
			stopPicker();
			return opened(
				parts.sheetActs.run(
					{ failed: `${path} にプロジェクトを作成できませんでした。` },
					async (act) => {
						const made = await createProject(path);
						return openMade(act, made, "を作成", withAgent);
					},
				),
			);
		},
		cloneProject: async (url, parentDirectory, withAgent) => {
			stopPicker();
			return opened(
				parts.sheetActs.run(cloneWords(url), async (act) => {
					const made = await clone(url, parentDirectory);
					return openMade(act, made, "にクローン", withAgent);
				}),
			);
		},
		projectDefaultDirectory: () =>
			abbreviateHome(defaultProjectDirectory(parts.config()), homedir()),
		cloneParentDirectories: async () => {
			const config = parts.config();
			// A source that is a command can hang.
			const found = await parts.lookups.bounded(
				"クローン先の候補フォルダ",
				(cancel) => collectParentDirectories(config, cancel),
			);
			return {
				...found,
				folders: cloneParentChoices(config, found.folders).map((path) =>
					abbreviateHome(path, homedir()),
				),
			};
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
		listSshHosts: async () => {
			return await readSshHosts();
		},
		openSshWorkspace: async (host, path, withAgent) => {
			stopPicker();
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
		findIssueRepositories: async (item) => {
			const config = parts.config();
			return parts.lookups.bounded(repositoryName(item), (cancel) =>
				findClones(
					config,
					(place) => gitCommandAt(parts.gitCommand, place),
					item,
					// With the machine each is on, whose git answers for it.
					parts.model().workspaces.map((workspace) => workspace.location),
					cancel,
				),
			);
		},
		githubLogin: () => readGitHubLogin(parts.launchEnvironment()),
		assignmentBranch: (item, place) =>
			// A `gh` call, two GraphQL queries and up to two `git fetch`es, each of
			// which may take the whole network timeout: only the sum is what the person
			// waits out.
			parts.lookups.bounded(
				`${gitHubItemUrl(item)} のブランチ`,
				async (cancel) => ({
					...(await parts.issues.branchFor(item, place, cancel)),
					home: parts.homeOf(workspaceLocation(place)),
				}),
			),
		// Not under the lookup deadline: it is the one network step that has to
		// finish, and it gets git's own timeout. Escape still stops it.
		fetchForAssignment: async (place) => {
			return await parts.lookups.run(async (cancel) => {
				try {
					return await fetchOriginFirst(
						await gitAt(parts.gitCommand, place),
						{},
						cancel,
					);
				} catch (error: unknown) {
					if (cancel.isCancelled)
						throw cancelledFailure("取得はキャンセルされました。");
					throw namedFailure(error);
				}
			});
		},
		prepareIssueFolder: async (request) => {
			return await parts.sheetActs.run(
				{
					failed: `${gitHubItemUrl(request.item)} の作業フォルダを用意できませんでした。`,
				},
				async (act) => {
					const { place, workspaceId } =
						await parts.issues.prepareFolder(request);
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
