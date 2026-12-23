/**
 * The orchestrator's own Agent and its folder: which Agent it is, started and
 * restarted from the window and the command line; the folder it runs in, or
 * would; and that folder's Workspace, which is the Orchestrator row's, opened
 * when the row is shown or a file is to be opened in it.
 *
 * What the orchestrator does is `OrchestratorService`'s, and what a restart
 * takes along `orchestrator/restart.ts`'s.
 */

import { THIS_MACHINE, type MachineId } from "../../model/machineId.js";
import { folderNotFile, fileNotFound } from "../../model/failure.js";
import { homedir } from "node:os";
import type { TellActs } from "./tell/acts.js";
import { rootsOn } from "./openNamed.js";
import type { SessionContext } from "../orchestrator/sessionContext.js";
import { realpathSync } from "node:fs";
import { type Notices } from "./notices.js";
import type { AppSnapshotWire } from "../../ipc/appShell.js";
import { boardAlone } from "../../model/snapshotReading.js";
import type { ResolvedPath } from "../cli/canonical.js";
import { notThereDetail } from "./fileGone.js";
import type { FileRange } from "../../ipc/conversation.js";
import { fileSelection } from "../agent/conversation/pathLinks.js";
import {
	agentId as parseAgentId,
	type AgentId,
	type WorkspaceId,
} from "../../model/ids.js";
import { ORCHESTRATOR_LAUNCH_ID } from "../../model/agentProfile.js";
import { requestedLocation, type UserIntent } from "../../model/intents.js";
import type { LateServices } from "./lateServices.js";
import type { CliOpens } from "./cliOpens.js";
import type { FolderOpens } from "./folderOpens.js";
import type { AppModel } from "../../model/appModel.js";
import type { Config } from "../../model/config.js";
import type { Questions } from "../questions/questions.js";
import { restartOrchestrator } from "../orchestrator/restart.js";
import { ensureOrchestratorRoot } from "../orchestrator/root.js";
import { runtimeById } from "../runtime/registry.js";
import { Refusal } from "../../model/refusal.js";
import { expandHome } from "../../model/homePath.js";

export interface OrchestratorHomePorts {
	readonly services: LateServices;
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	readonly config: () => Config;
	/** An intent of DevHub's own, applied to the model and carried out. */
	readonly apply: (intent: UserIntent) => void;
	readonly questions: Pick<Questions, "act" | "pick">;
	readonly notices: Notices;
	/** The menu's Restart Session and the row's close, asking nothing. */
	readonly acts: Pick<TellActs, "restartAgent" | "closeAgent" | "setAgentMeta">;
	readonly openFolder: FolderOpens["ask"];
	readonly startAgent: (
		workspaceId: string,
		start: { readonly profile: string },
		place: undefined,
		context: SessionContext | undefined,
		/** Told its id before it is launched. */
		asked: (id: AgentId) => void,
	) => Promise<AgentId>;
	/** The service sees the Agents as they are now. */
	readonly syncOrchestrator: () => void;
	/** The file `path` names on `machine`; throws when it cannot be read. */
	readonly checkLinked: (
		machine: MachineId,
		path: string,
	) => Promise<ResolvedPath>;
	readonly showInEditor: CliOpens["showInEditor"];
	readonly publishLayoutState: () => void;
}

export class OrchestratorHome {
	readonly #ports: OrchestratorHomePorts;
	/**
	 * The agent `start` is making, from its ask: it is launched
	 * with the orchestrator's skill before the row is assigned to it.
	 */
	#starting: AgentId | undefined;
	/**
	 * While `start` runs: the folder it opens, so the Workspace
	 * it opens there is the Orchestrator row's from the start, whatever
	 * `[orchestrator] root` says (`#rootPath`).
	 */
	#startingRoot: string | undefined;
	#rootSyncing = false;
	/** `#rootPath`'s last answer, by what it was asked about. */
	#rootCache: { readonly from: string; readonly path: string } | undefined;
	/** The folder a clean restart starts the new orchestrator in. */
	#restartRoot: string | undefined;
	/** The open in flight, so asking twice opens once. */
	#opening: Promise<WorkspaceId> | undefined;
	/** A root that would not open: not tried again until the tab is left. */
	#refused: string | undefined;

	constructor(ports: OrchestratorHomePorts) {
		this.#ports = ports;
	}

	/** Whether `agentId` is (or is being started as) the orchestrator agent. */
	isOrchestratorAgent(agentId: string): boolean {
		return (
			agentId === this.#ports.services.orchestrator.orchestratorAgentId ||
			agentId === this.#starting
		);
	}

	/**
	 * The orchestrator's folder on this Mac: the running orchestrator's
	 * Workspace, else `[orchestrator] root` — the folder it would start in.
	 */
	folder(): string {
		const agentId = this.#ports.services.orchestrator.orchestratorAgentId;
		const workspace =
			agentId === undefined
				? undefined
				: this.#ports.model().workspaceForAgent(parseAgentId(agentId));
		return workspace?.root ?? this.#settingsFolder();
	}

	/** `[orchestrator] root`: the folder one starts in. */
	#settingsFolder(): string {
		return expandHome(this.#ports.config().orchestrator.root, homedir());
	}

	/**
	 * The folder whose open Workspace is the Orchestrator row's while no
	 * orchestrator agent is assigned (`AppModel.orchestratorWorkspaceId`): the
	 * one an orchestrator is being started in, else `[orchestrator] root`,
	 * expanded and with its symlinks resolved as a Workspace's root is.
	 */
	#rootPath(): string {
		const from = this.#startingRoot ?? this.#settingsFolder();
		if (this.#rootCache?.from !== from) {
			let path = from;
			try {
				path = realpathSync(from);
			} catch {
				// Not there yet: the window's Start makes it, at this path.
			}
			this.#rootCache = { from, path };
		}
		return this.#rootCache.path;
	}

	/** The model's orchestrator root follows `#rootPath`. */
	syncRoot(): void {
		if (this.#rootSyncing) return;
		if (this.#ports.model().orchestratorRoot === this.#rootPath()) return;
		// After the projection that showed the difference, as `OrchestratorFeed.sync`.
		this.#rootSyncing = true;
		queueMicrotask(() => {
			this.#rootSyncing = false;
			const root = this.#rootPath();
			if (this.#ports.model().orchestratorRoot === root) return;
			this.#ports.apply({ type: "orchestrator_root_resolved", root });
		});
	}

	/** `start` as the settings have it, for who names nothing: the Start button and its command. */
	async startAsSet(): Promise<void> {
		const settings = this.#ports.config().orchestrator;
		await this.start({
			root: settings.root,
			prompt: undefined,
			// The window's Start makes the folder (the default ~/orchestrator
			// included); a command line's --root has to exist already.
			createRoot: true,
		});
	}

	/**
	 * Start the orchestrator: `root` opened as a Workspace (in the Sidebar,
	 * nothing selected), an agent of `profile` started in it unfocused, marked
	 * `role=orchestrator`, assigned to the row, and told it has started
	 * (`init`, or `prompt` when one is given). Refused while one is running.
	 */
	async start(request: {
		readonly root: string;
		readonly prompt: string | undefined;
		readonly createRoot?: boolean;
	}): Promise<AgentId> {
		const service = this.#ports.services.orchestrator;
		const running = service.orchestratorAgentId;
		if (running !== undefined)
			throw new Refusal(
				`リーダーはもう動いています (${running})。先に orchestrator stop で止めてください。`,
			);
		const root = ensureOrchestratorRoot(request.root, {
			create: request.createRoot === true,
		});
		// The Workspace opened there is the Orchestrator row's, never an
		// ordinary row, even before its agent is assigned: the model is told
		// the folder first, the window's Start having just made it.
		this.#startingRoot = root;
		this.#rootCache = undefined;
		this.syncRoot();
		try {
			const workspaceId = await this.#open(root);
			// Always Claude Code, on `[orchestrator] model` / `effort` / `env`.
			const agentId = await this.#ports.startAgent(
				workspaceId,
				{ profile: ORCHESTRATOR_LAUNCH_ID },
				undefined,
				undefined,
				(id) => {
					this.#starting = id;
				},
			);
			await this.#ports.acts.setAgentMeta(agentId, "role", "orchestrator");
			service.startLeading(agentId, request.prompt);
			this.#ports.syncOrchestrator();
			return agentId;
		} finally {
			this.#starting = undefined;
			this.#startingRoot = undefined;
			this.#rootCache = undefined;
		}
	}

	/**
	 * The Orchestrator row's 再起動 / クリーン再起動 and the command line's
	 * (`orchestrator/restart.ts`): Restart Session on it, or — asked first —
	 * its close and a fresh one in its folder, `init` delivered. The handlers
	 * at work wait again for the restarted one either way.
	 */
	async restart(clean: boolean): Promise<void> {
		const act = this.#ports.questions.act();
		const service = this.#ports.services.orchestrator;
		await restartOrchestrator(clean, {
			agentId: () => service.orchestratorAgentId,
			requeueLeaderTurns: () => service.leaderTurns.requeueLeaderTurns(),
			carryAcrossRestart: () => {
				service.leaderTurns.carryAcrossRestart();
			},
			confirmClean: async () =>
				(await this.#ports.questions.pick({
					act,
					title: "メインリーダーのクリーン再起動",
					question:
						"メインリーダーをクリーン再起動しますか？\n会話の履歴と Context は破棄され、新しいセッションで起動し直します（devhub.init から）。計画・タスク・エスカレーション・ゲート・判断ログはそのまま残ります。",
					rows: [
						{
							word: "cancel",
							label: "キャンセル",
							english: "Cancel",
							refuses: true,
						},
						{
							word: "restart",
							label: "クリーン再起動",
							english: "Clean Restart",
							// The conversation's history does not come back.
							destroys: true,
						},
					],
				})) === "restart",
			restartSession: async (agentId) => {
				await this.#ports.acts.restartAgent(agentId);
			},
			stop: async (agentId) => {
				this.#restartRoot = this.folder();
				await this.#ports.acts.closeAgent(agentId);
			},
			start: async () => {
				const root =
					this.#restartRoot ?? this.#ports.config().orchestrator.root;
				this.#restartRoot = undefined;
				return this.start({ root, prompt: undefined });
			},
		});
	}

	/**
	 * The Orchestrator row with no Workspace open at its folder: one is
	 * opened for it, unselected (`#openWorkspace`), and the row
	 * is that Workspace's locked tab once it is there
	 * (`model/agentSeats.ts`). Until then the board and Start are
	 * drawn alone.
	 */
	wantWorkspace(snapshot: AppSnapshotWire): void {
		if (snapshot.readiness !== "ready") return;
		if (!boardAlone(snapshot)) {
			this.#refused = undefined;
			return;
		}
		void this.#openWorkspace().catch(() => undefined);
	}

	/**
	 * The Orchestrator row's Workspace, opened (unselected) at the
	 * orchestrator's folder when none is open — the folder made if it is the
	 * setting's and missing, as the window's Start makes it. It is the
	 * Workspace the row is anyway (`AppModel.orchestratorWorkspaceId`), so its
	 * terminals are the orchestrator's own and live as long as their PTYs do.
	 */
	async #openWorkspace(): Promise<WorkspaceId> {
		const model = this.#ports.model();
		const open = model.orchestratorWorkspaceId;
		if (open !== undefined) return open;
		if (this.#opening !== undefined) return this.#opening;
		const root = this.folder();
		if (this.#refused === root)
			throw new Error(`the orchestrator's folder ${root} would not open`);
		const opening = (async () => {
			const path = ensureOrchestratorRoot(root, { create: true });
			return this.#open(path);
		})();
		this.#opening = opening;
		try {
			return await opening;
		} catch (error: unknown) {
			this.#refused = root;
			this.#ports.notices.sayFailure(
				`Orchestrator のフォルダ ${root} を開く処理`,
			)(error);
			throw error;
		} finally {
			this.#opening = undefined;
			this.#ports.publishLayoutState();
		}
	}

	/** Its folder's Workspace, DevHub's own open: nobody is taken there. */
	async #open(root: string): Promise<WorkspaceId> {
		const asked = await this.#ports.openFolder({
			location: requestedLocation({ kind: "local", path: root }),
			to: "nowhere",
			by: {},
		});
		return asked.opened;
	}

	/**
	 * A file an escalation names that no open Workspace holds: opened in the
	 * Editor of the Orchestrator row's Workspace, opened first (unselected)
	 * when there is none, on its board (`showOrchestratorEditor`), as a deliberate
	 * move (a place in Back and Forward at once). On this Mac only: an escalation's paths are
	 * resolved here.
	 */
	async openFile(path: string, range: FileRange | undefined): Promise<void> {
		const machine = THIS_MACHINE;
		const target = await this.#ports.checkLinked(machine, path);
		if (!target.exists)
			throw fileNotFound(
				path,
				await notThereDetail(runtimeById(machine), path, {
					roots: rootsOn(this.#ports.model(), machine),
				}),
			);
		if (target.isDirectory) throw folderNotFile(target.path);
		const workspaceId = await this.#openWorkspace();
		const workspace = this.#ports
			.model()
			.workspaces.find((one) => one.id === workspaceId);
		if (workspace === undefined)
			throw new Refusal("リーダーのフォルダはもう開いていません");
		await this.#ports.showInEditor(workspace, target, fileSelection(range), {
			focus: true,
			reason: "explicit",
		});
	}
}
