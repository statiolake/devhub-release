/**
 * A file somebody else named, opened: by a link of an Agent's conversation, a
 * `devhub:file` link, an extension's `editor.open`.
 *
 * Each names a path on a machine, and it is looked at there first: a link to
 * a file that has gone is refused, never opened as a new, empty Editor
 * (`fileGone.ts`). Which Workspace it is opened in is the rule of
 * `cli/route.ts`, and the opening itself `cliOpens.ts`'s. What a path is
 * looked at against, the open Workspaces' folders and an Agent's, is asked
 * here by the others who look one up.
 */

import type { OpenSplit } from "../../ipc/editor.js";
import {
	namesOfMachine,
	type MachineId,
	isThisMachine,
} from "../../model/machineId.js";
import { folderNotFile, fileNotFound } from "../../model/failure.js";
import { rootsOn } from "./openNamed.js";
import type { ResolvedPath } from "../cli/canonical.js";
import { checkLinkedFile, notThereDetail } from "./fileGone.js";
import type { FileSelection } from "../cli/fileSelection.js";
import { workspaceRootFor } from "../cli/resolve.js";
import type { FileRange } from "../../ipc/conversation.js";
import { fileSelection } from "../agent/conversation/pathLinks.js";
import { routeAgentOpen } from "../cli/route.js";
import {
	agentId as parseAgentId,
	type AgentId,
	type WorkspaceId,
} from "../../model/ids.js";
import { Refusal } from "../../model/refusal.js";
import { runtimeById } from "../runtime/registry.js";
import type { AppModel } from "../../model/appModel.js";
import type { TreeLayout } from "../pane/treeLayout.js";
import type { CliOpens } from "./cliOpens.js";
import type { LeaderTurns } from "../orchestrator/leaderTurns.js";
import type { OrchestratorService } from "../orchestrator/orchestratorService.js";
import { AgentNotOpen } from "../../model/notOpen.js";
import { machineCalled } from "../../model/machineName.js";

export interface LinkedFilesPorts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	/** Every Workspace's tree of panes. */
	readonly layout: () => Pick<TreeLayout, "holder" | "push">;
	/** Where a file goes once it is known which: the one way it is put in an Editor. */
	readonly cliOpens: Pick<CliOpens, "openRouted" | "handToEditor">;
	/** The machine an open Agent runs on. */
	readonly machineOfAgent: (agentId: AgentId) => MachineId | undefined;
	readonly isOrchestratorAgent: (agentId: string) => boolean;
	readonly orchestrator: () => Pick<
		OrchestratorService,
		"orchestratorAgentId"
	> & { readonly leaderTurns: Pick<LeaderTurns, "isFork"> };
	/** A file offered to the extension that holds file links: whether it took it. */
	readonly offerFile: (
		workspaceId: WorkspaceId,
		path: string,
		line: number | undefined,
	) => Promise<boolean>;
	/** Show a Workspace's Editor, at its pane, for the person. */
	readonly showWorkspacePage: (
		workspaceId: WorkspaceId,
		page: "editor",
		options: { readonly focus: boolean },
	) => Promise<void>;
}

/** A file a link names, looked at on its machine and opened where it belongs. */
export class LinkedFiles {
	readonly #ports: LinkedFilesPorts;

	constructor(ports: LinkedFilesPorts) {
		this.#ports = ports;
	}

	/**
	 * A file link in a GUI Agent's conversation, clicked: the file, on the
	 * Agent's machine, opened where `routeAgentOpen` says — the Workspace
	 * that contains it, else beside the Agent in its own — at `selection`.
	 *
	 * A file that has gone since the link was drawn is refused rather than
	 * opened as a new, empty editor the way `devhub <new file>` is: the person
	 * followed a link to something that was there, and an empty editor would
	 * say it still is.
	 */
	async openFromConversation(
		agentId: AgentId,
		path: string,
		selection: FileSelection | undefined,
		over = false,
	): Promise<void> {
		const machine = this.agentMachine(agentId);
		const workspace = this.#ports.model().workspaceForAgent(agentId);
		if (!workspace) throw new AgentNotOpen(agentId);
		const runtime = runtimeById(machine);
		const target = await this.checkLinked(machine, path);
		if (!target.exists) {
			throw fileNotFound(
				path,
				await notThereDetail(runtime, path, {
					base: workspace.root,
					roots: rootsOn(this.#ports.model(), machine),
				}),
			);
		}
		if (target.isDirectory) {
			throw folderNotFile(target.path);
		}
		// A glance (Alt+click): an Editor window over the Agent's own pane,
		// which shows the conversation again when the window closes. An
		// Agent with no pane of the tree's opens the ordinary way.
		if (over && workspace.machine === machine) {
			const pane = await this.#ports
				.layout()
				.holder(workspace.id, "agent", (page) => page.id === agentId);
			if (pane !== undefined) {
				await this.#ports.layout().push(workspace.id, pane, {
					kind: "new",
					of: "editor",
					editor: {
						file: {
							path: target.path,
							...selection,
						},
					},
				});
				return;
			}
		}
		// A file of the Agent's own Workspace goes first to the extension
		// that holds file links (the Review extension, `docs/review.md`),
		// which takes it or passes it on to the Editor.
		if (
			!this.#ports.isOrchestratorAgent(agentId) &&
			workspaceRootFor(target.path, [workspace.root]) !== undefined &&
			(await this.#ports.offerFile(workspace.id, target.path, selection?.line))
		)
			return;
		const destination = routeAgentOpen(
			target.path,
			machine,
			this.#ports.model().workspaces,
			{ workspaceId: workspace.id, agentId },
		);
		await this.#ports.cliOpens.openRouted(
			destination,
			target,
			selection,
			undefined,
			this.#ports.model().selection,
		);
	}

	/**
	 * `editor.open` for an extension: the file, checked like a link's,
	 * handed to the Workspace's Editor at `at`; the エディタ page is shown
	 * (`showWorkspacePage`) only when `reveal`. The person did not ask, so it is no navigation
	 * move.
	 */
	async openForExtension(
		workspaceId: WorkspaceId,
		path: string,
		at: { readonly line: number; readonly column: number } | undefined,
		reveal: boolean,
		split?: OpenSplit,
	): Promise<void> {
		const workspace = this.#ports.model().workspace(workspaceId);
		if (workspace === undefined)
			throw new Refusal("このファイルのワークスペースはもう開いていません");
		const machine = workspace.machine;
		const target = await this.checkLinked(machine, path);
		if (!target.exists)
			throw fileNotFound(
				path,
				await notThereDetail(runtimeById(machine), path, {
					base: workspace.root,
					roots: rootsOn(this.#ports.model(), machine),
				}),
			);
		if (reveal)
			await this.#ports.showWorkspacePage(workspaceId, "editor", {
				focus: true,
			});
		this.#ports.cliOpens.handToEditor(workspace, target, at, undefined, {
			...(split === undefined ? {} : { split }),
		});
	}

	/**
	 * A `devhub:file` link, clicked (`model/devhubLink.ts`): the file, on the
	 * machine of the Workspace the page found holding it, opened in that
	 * Workspace's workbench the way \`devhub <file>\` opens one — an explicit
	 * move, so the Workspace is a place in Back and Forward at once. The
	 * Workspace must hold it: a link cannot open a file anywhere else.
	 */
	async openLinkedFile(
		workspaceId: string,
		path: string,
		range: FileRange | undefined,
	): Promise<void> {
		const workspace = this.#ports
			.model()
			.workspaces.find((one) => one.id === workspaceId);
		if (workspace === undefined)
			throw new Refusal("このファイルのワークスペースはもう開いていません");
		const machine = workspace.machine;
		const target = await this.checkLinked(machine, path);
		if (!target.exists)
			throw fileNotFound(
				path,
				await notThereDetail(runtimeById(machine), path, {
					base: workspace.root,
					roots: rootsOn(this.#ports.model(), machine),
				}),
			);
		if (target.isDirectory) throw folderNotFile(target.path);
		if (
			!this.#ports.model().workspaces.includes(workspace) ||
			workspaceRootFor(target.path, [workspace.root]) === undefined
		)
			throw new Refusal(
				`${target.path} is not in ${workspace.root}`,
				`${target.path} はワークスペースのフォルダ ${workspace.root} の中にありません。`,
			);
		// Beside one of the Workspace's Agents, the extension that holds
		// file links is asked first; it takes the link or passes it on to the
		// Editor.
		const context = this.#ports.model().selection.context;
		if (
			context.kind === "agent" &&
			!this.#ports.isOrchestratorAgent(context.agentId) &&
			this.#ports.model().workspaceForAgent(context.agentId)?.id ===
				workspace.id &&
			(await this.#ports.offerFile(
				workspace.id,
				target.path,
				fileSelection(range)?.line,
			))
		)
			return;
		await this.#ports.cliOpens.openRouted(
			{ kind: "workspace", workspace, reason: "containing" },
			target,
			fileSelection(range),
			undefined,
			this.#ports.model().selection,
			"explicit",
		);
	}

	/**
	 * Where a relative path in Agent `agentId`'s conversation is looked for
	 * after its directory, in order: its Workspace's folder; and for the
	 * orchestrator and its forks — whose words are about the members' files —
	 * each managed agent's folder on the same machine. The first that names
	 * a file is the one linked.
	 */
	conversationFolders(agentId: AgentId): readonly string[] {
		const model = this.#ports.model();
		const own = model.workspaceForAgent(parseAgentId(agentId));
		const folders: string[] = [];
		const add = (folder: string | undefined) => {
			if (folder !== undefined && !folders.includes(folder))
				folders.push(folder);
		};
		add(own?.root);
		const orchestrator = this.#ports.orchestrator();
		if (
			agentId === orchestrator.orchestratorAgentId ||
			orchestrator.leaderTurns.isFork(agentId)
		) {
			const machine = this.agentMachine(parseAgentId(agentId));
			for (const workspace of model.workspaces)
				if (
					workspace.machine === machine &&
					workspace.agents.some((agent) => agent.managed === true)
				)
					add(workspace.root);
		}
		return folders;
	}

	/** The machine an Agent runs on, which is its Workspace's. */
	agentMachine(agentId: AgentId): MachineId {
		const machine = this.#ports.machineOfAgent(agentId);
		if (machine === undefined) throw new AgentNotOpen(agentId);
		return machine;
	}

	/**
	 * A linked file, looked at on `machine`: there or not — or, when the
	 * machine, its connection or the probe failed, said as that
	 * (`fileUncheckable`), never as "not found".
	 */
	async checkLinked(machine: MachineId, path: string): Promise<ResolvedPath> {
		const names = namesOfMachine(machine);
		return checkLinkedFile(
			runtimeById(machine),
			path,
			isThisMachine(machine)
				? machineCalled(names, "のファイルシステム")
				: machineCalled(names, "への接続"),
		);
	}
}
