/** Where the folders' trust is put together, and handed over whole. */

import { join } from "node:path";
import { readFolderIdentity, readWorkTree } from "../trust/folderIdentity.js";
import { FolderTrust } from "../trust/folderTrust.js";
import { machineProbe } from "../trust/mcpProbe.js";
import { electron } from "../electron.js";
import type { Questions } from "../questions/questions.js";
import type { Runtime } from "../runtime/runtime.js";
import type { GitCommand } from "./git.js";
import type { LateServices } from "./lateServices.js";
import type { Notices } from "./notices.js";
import type { SettingsReader } from "./runningSettings.js";
import { shellWindow } from "./shellWindow.js";
import { askTrust, TrustSheet } from "./trustSheet.js";
import { STATE_FILES } from "../storage/recordFiles.js";
import { ownFolders } from "../trust/ownFolders.js";
import { activeProfile } from "../../model/profile.js";
import { findGit } from "./programs.js";
import type { childEnvironment } from "./loginEnvironment.js";

export interface FolderTrustParts {
	readonly stateFolder: string;
	readonly settings: SettingsReader;
	readonly launchEnvironment: typeof childEnvironment;
	readonly questions: Questions;
	readonly notices: Notices;
}

/**
 * There is no window-less fallback: with no window nobody can answer, and each
 * start says so.
 */
export function wireTrustSheet(
	questions: Questions,
	services: LateServices,
): TrustSheet {
	return new TrustSheet({
		questions,
		window: () => shellWindow().modals,
		changed: () => {
			queueMicrotask(() => services.orchestrator.board.publish());
		},
	});
}

export function wireFolderTrust(parts: FolderTrustParts): FolderTrust {
	const { stateFolder, settings, launchEnvironment, questions, notices } =
		parts;
	const gitOn = async (runtime: Runtime): Promise<GitCommand | undefined> => {
		const git = await findGit(settings.config, runtime);
		return git.kind === "unavailable" ? undefined : { runtime, git: git.value };
	};
	const locations = activeProfile();
	const { trust, refused, dropped } = FolderTrust.load(
		join(stateFolder, STATE_FILES.folderTrust),
		{
			ask: (request) => askTrust(questions, request),
			ownFolders: ownFolders([
				locations.configDirectory,
				locations.dataDirectory,
				locations.stateDirectory,
				// Elsewhere than the profile's when DevHub is run on a folder of its own.
				stateFolder,
			]),
			identify: async (runtime, root) =>
				readFolderIdentity(await gitOn(runtime), root),
			workTree: async (runtime, directory) =>
				readWorkTree(await gitOn(runtime), directory),
			probe: (runtime) =>
				machineProbe(runtime, {
					searchPath: launchEnvironment()["PATH"] ?? "",
					fetchJson: async (url, signal) => {
						const response = await electron.net.fetch(url, { signal });
						if (!response.ok)
							throw new Error(`${url} answered ${String(response.status)}`);
						return (await response.json()) as unknown;
					},
				}),
		},
	);
	for (const line of dropped) console.warn(`[devhub] folder trust: ${line}`);
	notices.fileSaid(refused);
	return trust;
}
