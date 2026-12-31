/**
 * A file somebody else named, opened: by a link of an Agent's conversation, a
 * `devhub:file` link, an extension's `editor.open`.
 *
 * Each names a path on a machine, and it is looked at there first: a link to a
 * file that has gone is refused, never opened as a new, empty Editor
 * (`fileGone.ts`), which would say it still is there. Which Workspace it is
 * opened in is the rule of `cli/route.ts`, and the opening itself
 * `cliOpens.ts`'s.
 */

import type { FilePlace } from "../../model/editorFileAt.js";
import { paneOfAgent } from "../pane/ports.js";
import type { OpenSplit } from "../../ipc/editor.js";
import {
	namesOfMachine,
	type MachineId,
	isThisMachine,
} from "../../model/machineId.js";
import { rootsOn } from "./openNamed.js";
import type { ResolvedPath } from "../cli/canonical.js";
import { checkLinkedFile, requireFile } from "./fileGone.js";
import { workspaceRootFor } from "../cli/resolve.js";
import { routeAgentOpen } from "../cli/route.js";
import { type AgentId, type WorkspaceId } from "../../model/ids.js";
import { Refusal } from "../../model/refusal.js";
import { runtimeById } from "../runtime/registry.js";
import type { AppModel } from "../../model/appModel.js";
import type { TreeLayout } from "../pane/treeLayout.js";
import type { CliOpens } from "./cliOpens.js";
import type { LeaderTurns } from "../orchestrator/leaderTurns.js";
import { AgentNotOpen, WorkspaceNotOpen } from "../../model/notOpen.js";
import { machineCalled } from "../../model/machineName.js";
import type { SourceLocation } from "../../model/amounts.js";
import type { ExtensionHosts } from "../extensionHosts/hosts.js";
import type { AgentHosts } from "./agentHosts.js";
import type { OrchestratorHome } from "./orchestratorHome.js";

export interface LinkedFilesPorts {
	readonly model: () => AppModel;
	readonly layout: () => Pick<TreeLayout, "holder" | "push">;
	readonly cliOpens: Pick<CliOpens, "openRouted" | "handToEditor">;
	readonly machineOfAgent: AgentHosts["machineOfAgent"];
	readonly isOrchestratorAgent: OrchestratorHome["isOrchestratorAgent"];
	readonly orchestrator: () => {
		readonly leaderTurns: Pick<LeaderTurns, "leads">;
	};
	readonly offerFile: ExtensionHosts["offerFile"];
	readonly showWorkspacePage: (
		workspaceId: WorkspaceId,
		page: "editor",
		options: { readonly focus: boolean },
	) => Promise<void>;
}

export class LinkedFiles {
	readonly #ports: LinkedFilesPorts;

	constructor(ports: LinkedFilesPorts) {
		this.#ports = ports;
	}

	/**
	 * A file link in a GUI Agent's conversation, clicked. `over`: a glance
	 * (Alt+click), an Editor window over the Agent's own pane. An Agent with no
	 * pane of the tree's opens the ordinary way.
	 */
	async openFromConversation(
		agentId: AgentId,
		path: string,
		selection: FilePlace | undefined,
		over = false,
	): Promise<void> {
		const machine = this.agentMachine(agentId);
		const workspace = this.#ports.model().workspaceForAgent(agentId);
		if (!workspace) throw new AgentNotOpen(agentId);
		const target = await this.#linked(machine, path, workspace.root);
		if (over && workspace.machine === machine) {
			const paneId = await paneOfAgent(
				this.#ports.layout(),
				workspace.id,
				agentId,
			);
			if (paneId !== undefined) {
				await this.#ports.layout().push(workspace.id, paneId, {
					kind: "new",
					start: {
						kind: "editor",
						editor: { on: { kind: "file", path: target.path, ...selection } },
					},
				});
				return;
			}
		}
		if (
			workspaceRootFor(target.path, [workspace.root]) !== undefined &&
			(await this.#offered(agentId, workspace.id, target.path, selection?.line))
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
	 * Whether the extension that holds file links took the file: beside an Agent,
	 * a file of its own Workspace goes to that one first (the Review extension,
	 * `docs/review.md`). The Orchestrator's are not its.
	 */
	async #offered(
		agentId: AgentId,
		...file: Parameters<LinkedFilesPorts["offerFile"]>
	): Promise<boolean> {
		return (
			!this.#ports.isOrchestratorAgent(agentId) &&
			(await this.#ports.offerFile(...file))
		);
	}

	async #linkedIn(workspaceId: WorkspaceId, path: string) {
		const workspace = this.#ports.model().workspace(workspaceId);
		if (workspace === undefined)
			throw new WorkspaceNotOpen(workspaceId, { of: "このファイル" });
		const target = await this.#linked(workspace.machine, path, workspace.root);
		return { workspace, target };
	}

	/**
	 * `editor.open` for an extension. The person did not ask, so it is no
	 * navigation move.
	 */
	async openForExtension(
		workspaceId: WorkspaceId,
		path: string,
		at: SourceLocation | undefined,
		reveal: boolean,
		split?: OpenSplit,
	): Promise<void> {
		const { workspace, target } = await this.#linkedIn(workspaceId, path);
		if (reveal)
			await this.#ports.showWorkspacePage(workspaceId, "editor", {
				focus: true,
			});
		this.#ports.cliOpens.handToEditor(workspace, target, at, undefined, {
			...(split === undefined ? {} : { split }),
		});
	}

	/**
	 * A `devhub:file` link, clicked. The Workspace must hold the file: a link
	 * cannot open one anywhere else.
	 */
	async openLinkedFile(
		workspaceId: WorkspaceId,
		path: string,
		range: FilePlace | undefined,
	): Promise<void> {
		const { workspace, target } = await this.#linkedIn(workspaceId, path);
		if (
			!this.#ports.model().workspaces.includes(workspace) ||
			workspaceRootFor(target.path, [workspace.root]) === undefined
		)
			throw new Refusal(
				`${target.path} is not in ${workspace.root}`,
				`${target.path} はワークスペースのフォルダ ${workspace.root} の中にありません。`,
			);
		const context = this.#ports.model().selection.context;
		if (
			context.kind === "agent" &&
			this.#ports.model().workspaceForAgent(context.agentId)?.id ===
				workspace.id &&
			(await this.#offered(
				context.agentId,
				workspace.id,
				target.path,
				range?.line,
			))
		)
			return;
		await this.#ports.cliOpens.openRouted(
			{ kind: "workspace", workspace, reason: "containing" },
			target,
			range,
			undefined,
			this.#ports.model().selection,
			"explicit",
		);
	}

	/**
	 * Where a relative path in Agent `agentId`'s conversation is looked for after
	 * its directory, in order: its Workspace's folder; and for the orchestrator
	 * and its forks, whose words are about the members' files, each managed
	 * agent's folder on the same machine.
	 */
	conversationFolders(agentId: AgentId): readonly string[] {
		const model = this.#ports.model();
		const own = model.workspaceForAgent(agentId);
		const folders: string[] = [];
		const add = (folder: string | undefined) => {
			if (folder !== undefined && !folders.includes(folder))
				folders.push(folder);
		};
		add(own?.root);
		if (this.#ports.orchestrator().leaderTurns.leads(agentId)) {
			const machine = this.agentMachine(agentId);
			for (const workspace of model.workspaces)
				if (
					workspace.machine === machine &&
					workspace.agents.some((agent) => agent.managed === true)
				)
					add(workspace.root);
		}
		return folders;
	}

	agentMachine(agentId: AgentId): MachineId {
		const machine = this.#ports.machineOfAgent(agentId);
		if (machine === undefined) throw new AgentNotOpen(agentId);
		return machine;
	}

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

	/**
	 * The refusal says why it is not there (a folder is none). `base`: the folder
	 * it was named from.
	 */
	async #linked(
		machine: MachineId,
		path: string,
		base: string,
	): Promise<ResolvedPath> {
		const target = await this.checkLinked(machine, path);
		await requireFile(target, runtimeById(machine), path, {
			base,
			roots: rootsOn(this.#ports.model(), machine),
		});
		return target;
	}
}
