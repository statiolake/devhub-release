/**
 * Where what an extension asks of DevHub is put together
 * (`ExtensionServices`, `docs/extensions.md`), and handed over whole:
 * each member over the part of DevHub that has it.
 */

import type { MachineId } from "../../model/machineId.js";
import type { FileSaid } from "../storage/fileSaid.js";
import { join } from "node:path";
import type { AppCoordinator } from "../../model/coordinator.js";
import {
	agentId as parseAgentId,
	workspaceId as parseWorkspaceId,
} from "../../model/ids.js";
import type { BrowserHost } from "../browser/browserHost.js";
import { electron } from "../electron.js";
import type { WorkspaceSettings } from "../extensionHosts/workspaceSettings.js";
import {
	convertReviewFile,
	REVIEW_EXTENSION,
	REVIEW_IMPORT_KEY,
	settleReviewImports,
} from "../extensions/reviewMigration.js";
import { ExtensionSecrets } from "../extensions/secrets.js";
import {
	type ExtensionServicesPorts,
	ExtensionServices,
} from "../extensions/services.js";
import { ExtensionStorage } from "../extensions/storage.js";
import { failureText } from "../../model/failure.js";
import type { Questions } from "../questions/questions.js";
import { runtimeById } from "../runtime/registry.js";
import type { Runtime } from "../runtime/runtime.js";
import type { DevhubLinks } from "./devhubLinks.js";
import type { EnabledExtensions } from "./enabledExtensions.js";
import type { ExtensionWorkspaces } from "./extensionWorkspaces.js";
import { runGit, type GitCommand } from "./git.js";
import type { LateServices } from "./lateServices.js";
import type { LinkedFiles } from "./linkedFiles.js";
import type { Notices } from "./notices.js";
import { followForExtension } from "./openFromUrl.js";
import type { OrchestratorHome } from "./orchestratorHome.js";
import type { PagesShown } from "./pagesShown.js";
import { type Panes, PERSON } from "./panes.js";
import type { SecretsWiring } from "./secretsWiring.js";
import { openOutside } from "./systemHandoff.js";
import { themePublicationIfInstalled } from "./themePublication.js";
import type { WindowLook } from "./windowLook.js";
import type { Containers } from "./workspaceContainers.js";
import { STATE_FOLDERS } from "../storage/recordFiles.js";

/** What an extension's questions are answered from. */
export interface ExtensionServiceParts {
	/** Where DevHub's state is: `state.json`'s folder. */
	readonly stateFolder: string;
	readonly secrets: SecretsWiring;
	/** The one register of what the person is asked. */
	readonly questions: Questions;
	readonly coordinator: AppCoordinator;
	/** The Agents an extension sends to. */
	readonly services: LateServices;
	readonly orchestratorHome: OrchestratorHome;
	readonly extensions: EnabledExtensions;
	readonly extensionWorkspaces: ExtensionWorkspaces;
	readonly workspaceSettings: WorkspaceSettings;
	readonly windowLook: WindowLook;
	readonly browsers: BrowserHost;
	readonly panes: Panes;
	readonly containers: Containers;
	readonly pagesShown: PagesShown;
	readonly linkedFiles: LinkedFiles;
	readonly devhubLinks: DevhubLinks;
	readonly gitCommand: (runtime: Runtime) => Promise<GitCommand>;
	readonly notices: Notices;
	readonly extensionCommands: ExtensionServicesPorts["commands"];
}

/**
 * What extensions keep (`ExtensionStorage`): no part reads or writes it until
 * the Review tab's `review.json` is converted into it (`docs/review.md`).
 */
function keptByExtensions(
	parts: ExtensionServiceParts,
): ExtensionServicesPorts["storage"] {
	const { stateFolder, gitCommand, notices } = parts;
	const storage = new ExtensionStorage(
		join(stateFolder, STATE_FOLDERS.extensionStorage),
		(repository, workspace, key) => {
			if (
				repository === REVIEW_EXTENSION &&
				key === REVIEW_IMPORT_KEY &&
				workspace !== undefined
			)
				void settleReviewImports(reviewMigration, workspace);
		},
	);
	const reviewMigration = {
		userData: stateFolder,
		storage,
		git: async (machine: MachineId, folder: string, args: readonly string[]) =>
			runGit(await gitCommand(runtimeById(machine)), args, {
				cwd: folder,
			}),
		log: (line: string) => console.error(`[review] ${line}`),
		said: (what: FileSaid) => notices.fileSaid(what),
	};
	const reviewConverted = convertReviewFile(reviewMigration).then(
		// Not waited for: it runs git on each folder's machine, which may
		// be out of reach.
		() => void settleReviewImports(reviewMigration),
		(failure: unknown) =>
			reviewMigration.said({
				summary: "以前のレビューを Review 拡張に移せませんでした。",
				detail: `${join(stateFolder, "review.json")} はそのまま残し、次の起動でもう一度移します。`,
				technical: failureText(failure),
			}),
	);
	return {
		get: async (...args) => {
			await reviewConverted;
			return storage.get(...args);
		},
		set: async (...args) => {
			await reviewConverted;
			return storage.set(...args);
		},
	};
}

export function wireExtensionServices(
	parts: ExtensionServiceParts,
): ExtensionServices {
	const {
		secrets,
		questions,
		coordinator,
		services,
		orchestratorHome,
		extensions,
		extensionWorkspaces,
		workspaceSettings,
		windowLook,
		browsers,
		panes,
		containers,
		pagesShown,
		linkedFiles,
		devhubLinks,
		notices,
		extensionCommands,
	} = parts;
	return new ExtensionServices({
		commands: extensionCommands,
		settings: workspaceSettings,
		secrets: new ExtensionSecrets(
			secrets.resolver,
			secrets.store,
			secrets.credentials.book,
			() => secrets.changed(),
		),
		storage: keptByExtensions(parts),
		workspaces: () => extensionWorkspaces.open(),
		places: (workspaceId) => extensionWorkspaces.places(workspaceId),
		theme: () => themePublicationIfInstalled()?.current(),
		font: () => windowLook.editorFont(),
		nameOf: (repository) =>
			extensions.running
				.config()
				.extensions.find((one) => one.repository === repository)?.manifest
				.name ?? repository,
		showPage: (workspaceId, repository) =>
			pagesShown.pageShown(parseWorkspaceId(workspaceId), repository),
		// What an extension says is an event of its own: drawn, and gone
		// with its toast.
		notify: (_repository, name, kind, text) => {
			// The extension's words are the sentence; whose they are is
			// under it. An info is one line: the words alone.
			notices.report(
				kind === "error"
					? { summary: text, detail: `拡張機能 ${name} からの通知です。` }
					: { summary: text, level: "info" },
			);
		},
		questions,
		agentBeside: (workspaceId) => extensionWorkspaces.agentBeside(workspaceId),
		agentsOf: (workspaceId) => extensionWorkspaces.agentsOf(workspaceId),
		workspaceOfAgent: (agentId) => {
			const id = parseAgentId(agentId);
			if (orchestratorHome.isOrchestratorAgent(id)) return undefined;
			return coordinator.model.workspaceForAgent(id)?.id;
		},
		sendToAgent: (named, text) => {
			const agentId = parseAgentId(named);
			// A task's agent: the task's primary member, by the master's
			// words' one path (`sendFromExtension`), whichever agent of it
			// the page had beside it.
			if (services.orchestrator.memberWords.sendFromExtension(agentId, text))
				return;
			services.agents.adapter.queueInjection({
				agentId,
				text,
				origin: "extension",
			});
		},
		openInEditor: (workspaceId, path, at, reveal, split) =>
			linkedFiles.openForExtension(
				parseWorkspaceId(workspaceId),
				path,
				at,
				reveal,
				split,
			),
		writeClipboard: (text) => electron.clipboard.writeText(text),
		readClipboard: () => electron.clipboard.readText(),
		openExternal: (url) => openOutside(url, "an extension's browser.open"),
		pickElement: (workspaceId, title) =>
			browsers.comments.pickFor(workspaceId, title),
		openDevhubLink: (url) =>
			followForExtension(
				url,
				(link) => devhubLinks.openDevhubUrl(link),
				(error) => {
					notices.noteFailure(error);
				},
			),
		runTerminal: (workspaceId, argv, options) =>
			extensionWorkspaces.runTerminal(workspaceId, argv, options),
		runPane: (words, workspaceId) =>
			panes.service().runWords("pane", words, {
				...PERSON,
				...(workspaceId === undefined ? {} : { workspaceId }),
				proof: {
					kind: "none",
					reason:
						"拡張機能かユーザーコマンドが頼んだもので、マスターの操作だとは確かめられません",
				},
			}),
		attachContainer: (workspaceId, ref, agreed) =>
			containers.attachContainerRef(workspaceId, ref, agreed),
	});
}
