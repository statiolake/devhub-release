/**
 * Where the settings tree of the extensions and the language servers is put
 * together (`WorkspaceSettings`), and handed over whole: the person's
 * `editor-settings.toml` under each Workspace's own files, read on the
 * Workspace's machine when its folder is trusted. What each
 * Editor resolves its settings with follows it here.
 */

import type { AppCoordinator } from "../../model/coordinator.js";
import { workspaceId as parseWorkspaceId } from "../../model/ids.js";
import { tomlChanges } from "../../model/settingsDiff.js";
import { settingsCondition } from "../../model/settingsProblems.js";
import {
	type FolderTrust,
	type ProgramToolchain,
} from "../trust/folderTrust.js";
import {
	type SettingsPlace,
	WorkspaceSettings,
} from "../extensionHosts/workspaceSettings.js";
import {
	localRuntime,
	runtimeFor,
	heldToolchainFor,
} from "../runtime/registry.js";
import { machineNote, machinePrefix } from "../../model/machineName.js";
import { joined } from "../../model/japaneseSpacing.js";
import type { EditorSettings } from "./editorSettings.js";
import type { EnabledExtensions } from "./enabledExtensions.js";
import type { ExtensionWorkspaces } from "./extensionWorkspaces.js";
import { FailedPackages } from "./failedPackages.js";
import { type Notices, openSettingsAction } from "./notices.js";
import type { RunningSettings } from "./runningSettings.js";
import { openSettingsWindow } from "./settingsWindow.js";
import { type UntrustedFolders, untrustedWords } from "./untrustedFolders.js";
import { heldSettingsFile } from "./settingsFilePending.js";
import { drawnLine } from "../../model/notice.js";

/** What the settings tree is made of. */
export interface WorkspaceSettingsParts {
	readonly settings: RunningSettings;
	/** Told each tree as it is read. */
	readonly editorSettings: EditorSettings;
	readonly coordinator: AppCoordinator;
	readonly extensions: EnabledExtensions;
	readonly extensionWorkspaces: ExtensionWorkspaces;
	readonly folderTrust: FolderTrust;
	readonly notices: Notices;
	/** Told what each Workspace goes without for want of trust. */
	readonly untrustedFolders: Pick<UntrustedFolders, "changed">;
	/** Every host told its servers again (`ExtensionHosts.serversAgain`). */
	serversAgain(): Promise<void>;
}

export function wireWorkspaceSettings(
	parts: WorkspaceSettingsParts,
): WorkspaceSettings {
	const {
		settings,
		editorSettings,
		coordinator,
		extensions,
		extensionWorkspaces,
		folderTrust,
		notices,
	} = parts;
	const failedPackages = new FailedPackages({
		notices,
		installAgain: () => parts.serversAgain(),
	});
	const file = heldSettingsFile(notices, {
		file: settings.editorSettingsFile,
		diff: tomlChanges,
		applied: () => store.checkUser(),
	});
	const folderOf = (workspaceId: string): string | undefined => {
		const workspace = coordinator.model.workspace(
			parseWorkspaceId(workspaceId),
		);
		return workspace && extensionWorkspaces.info(workspace).folder;
	};
	const store = new WorkspaceSettings({
		// async: a file that cannot be read is the store's to say.
		user: async () => file.text(),
		// `--persist` of an extension's setting: the file itself (through
		// a link, its target), as an editor writes it; the text DevHub
		// runs on from then.
		writeUser: (text) => file.write(text),
		place: (workspaceId) => {
			const workspace = coordinator.model.workspace(
				parseWorkspaceId(workspaceId),
			);
			if (workspace === undefined) return Promise.resolve(undefined);
			const folder = extensionWorkspaces.info(workspace).folder;
			const machine = runtimeFor(workspace.location);
			if (workspace.container === undefined)
				return Promise.resolve({ folder, machine });
			// Its servers run in the container: a program is that one's
			// path. Looked up, never opened, by a settings read.
			return heldToolchainFor(workspace).then((toolchain) => {
				const there = toolchain?.paths.toToolchain(folder);
				return {
					folder,
					machine,
					toolchain:
						toolchain === undefined
							? {
									unknown: `${joined(machinePrefix(machine.names), "コンテナが")}開いていないため、その中のプログラムの場所は調べられません`,
								}
							: there === undefined
								? {
										unknown: `${folder} はコンテナにマウントされていません${machineNote(toolchain.names)}`,
									}
								: {
										runtime: toolchain,
										folder: there,
										paths: toolchain.paths,
									},
				};
			});
		},
		trust: (place, root) =>
			root === undefined
				? folderTrust.trustOf(place.machine, place.machine.id, place.folder)
				: folderTrust.trustOfRoot(
						place.machine,
						place.machine.id,
						place.folder,
						root,
						knownToolchain(place),
					),
		programsCovered: (place, targets, delivered) => {
			const machine = place?.machine ?? localRuntime();
			return folderTrust.programsCovered(
				machine,
				machine.id,
				place?.folder,
				targets,
				knownToolchain(place),
				delivered,
			);
		},
		extensionRules: () => extensions.treeRules(),
		log: (line) => console.warn(`[workspace settings] ${line}`),
		// A standing condition per scope: up while it holds, down when mended.
		// The packages not installed are one, whatever Workspace met them.
		said: (scope, problems) => {
			if (scope !== null)
				failedPackages.of(
					scope.workspace,
					problems.filter((one) => one.kind === "package"),
				);
			const key = `settings-tree:${scope?.workspace ?? ""}`;
			// The folder is the model's to name: the store knows it only once
			// it has read, and a host's servers can be judged before that.
			const words = settingsCondition(
				scope === null
					? undefined
					: (folderOf(scope.workspace) ?? scope.folder),
				problems.filter((one) => one.kind !== "package"),
			);
			if (words === undefined) notices.resolve(key);
			else notices.report({ key, ...words, actions: [openSettingsAction] });
		},
	});
	// What a Workspace goes without for want of trust: a fact of its own, no
	// failure, said in its Editor and as a standing note.
	store.onDidChangeUntrusted((workspaceId, untrusted) => {
		parts.untrustedFolders.changed(workspaceId, untrusted);
		const said = untrusted && untrustedWords(untrusted);
		editorSettings.untrusted(workspaceId, said && drawnLine(said));
	});
	// The extensions' settings' file layer of every Editor page: each
	// tree as read, a first read too.
	store.onDidRead((workspaceId, tree) => {
		editorSettings.read(workspaceId, tree);
	});
	return store;
}

/** Where the servers of `place` run, when that is a container that is open. */
function knownToolchain(
	place: SettingsPlace | undefined,
): ProgramToolchain | undefined {
	const toolchain = place?.toolchain;
	return toolchain === undefined || "unknown" in toolchain
		? undefined
		: toolchain;
}

/**
 * Put to the person whether the folder of `workspaceId`, or another its
 * servers wait for (`folder`, as `untrusted` names it), which it goes without
 * something for want of, is trusted: the trust sheet's question. Where that
 * cannot be told there is nothing to ask, and Settings ▸ Trust says why.
 */
export async function askFolderTrust(
	store: Pick<WorkspaceSettings, "untrusted">,
	folderTrust: Pick<FolderTrust, "askFolder">,
	workspaceId: string,
	folder: string | null,
): Promise<void> {
	// Only what waits is asked about: a page names it, and decides nothing.
	const untrusted = store
		.untrusted()
		.find(
			(one) =>
				one.workspace === workspaceId &&
				(folder === null ? one.own : !one.own && one.folder === folder),
		);
	if (untrusted === undefined) return;
	if ("unknown" in untrusted.trust) {
		openSettingsWindow("Trust");
		return;
	}
	await folderTrust.askFolder(untrusted.trust, untrusted.folder, {
		name: "エディタ（言語サーバーと拡張機能を動かすため）",
		waits: "editor",
	});
}
