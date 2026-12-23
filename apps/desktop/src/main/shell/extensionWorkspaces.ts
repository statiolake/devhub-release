/**
 * The Workspaces as an extension has them (`docs/extensions.md`): which
 * it is told of, each one's facts, the machine and the toolchain its hosts and
 * its services run on, the Agent beside its pages, and a program run in its
 * terminal.
 */

import type { WorkspaceInfo } from "../../../../../packages/extension-api/devhub.js";
import {
	agentId as parseAgentId,
	workspaceId as parseWorkspaceId,
} from "../../model/ids.js";
import type { Workspace } from "../../model/workspace.js";
import { isClosing } from "../../model/close.js";
import { containerRunWindow } from "./containers.js";
import { dockerFor, runtimeFor, toolchainFor } from "../runtime/registry.js";
import type { AppModel } from "../../model/appModel.js";
import type { TerminalRunArgs } from "../../ipc/extensionBroker.js";
import type { PagesShown } from "./pagesShown.js";
import type { MemberWords } from "../orchestrator/memberWords.js";
import type { WorkspacePlaces } from "../extensionHosts/hosts.js";
import { WorkspaceNotOpen } from "../../model/notOpen.js";

export interface ExtensionWorkspacesPorts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	/** The Workspaces by the names the window gives them. */
	readonly labels: () => ReadonlyMap<string, string>;
	readonly memberWords: () => Pick<MemberWords, "extensionRecipient">;
	readonly pagesShown: Pick<PagesShown, "openTerminalTab">;
}

/** The Workspaces as an extension has them. */
export class ExtensionWorkspaces {
	readonly #ports: ExtensionWorkspacesPorts;

	constructor(ports: ExtensionWorkspacesPorts) {
		this.#ports = ports;
	}

	/**
	 * The open Workspaces as an extension has them (`workspaces.list`,
	 * `workspaces.get`, a Workspace's storage): every one whose hosts run
	 * (`followWorkspaces`), Scratch and the Orchestrator row's included,
	 * since an extension's page opens in their trees and its `onOpen` is
	 * told their Workspace: one it is told of is one it can ask about.
	 */
	open(): readonly WorkspaceInfo[] {
		return this.#ports
			.model()
			.workspaces.filter((one) => !isClosing(one))
			.map((one) => this.info(one));
	}

	/** A Workspace's facts as an extension has them: the folder the machine's. */
	info(workspace: Workspace): WorkspaceInfo {
		const location = workspace.location;
		return {
			id: workspace.id,
			label: this.#ports.labels().get(workspace.id) ?? workspace.id,
			folder: location.path,
			machine:
				location.kind === "local"
					? { kind: "local" }
					: { kind: "ssh", host: location.host },
			...(workspace.container === undefined
				? {}
				: { container: workspace.container.ref }),
		};
	}

	/** Every Agent of `workspaceId`, in the Sidebar's order: `agents.list`. */
	agentsOf(
		workspaceId: string,
	): readonly { readonly id: string; readonly name: string }[] {
		const model = this.#ports.model();
		return (model.workspace(parseWorkspaceId(workspaceId))?.agents ?? []).map(
			(agent) => ({ id: agent.id, name: agent.name }),
		);
	}

	/**
	 * What `agentsOf` and `agentBeside` rest on, as text to compare: read at
	 * every change of the model, those of DevHub's start included, so the
	 * model's alone.
	 */
	agentsReading(workspaceId: string): string {
		return JSON.stringify([
			this.agentsOf(workspaceId),
			this.#ports.model().agentBeside(parseWorkspaceId(workspaceId)),
		]);
	}

	/** The Agent beside `workspaceId`'s pages (`AppModel.agentBeside`): what `agents.beside` and the review's send go to. */
	agentBeside(
		workspaceId: string,
	): { readonly id: string; readonly name: string } | undefined {
		const model = this.#ports.model();
		const id = model.agentBeside(parseWorkspaceId(workspaceId));
		const agent = id === undefined ? undefined : model.agent(id);
		if (agent === undefined) return undefined;
		// A task's agent: what is sent to it goes to the task's primary
		// (`sendToAgent`), so the page names the primary — its open agent
		// when it runs here, else its name on this agent's handle.
		const recipient = this.#ports.memberWords().extensionRecipient(agent.id);
		if (recipient === undefined) return { id: agent.id, name: agent.name };
		const primary =
			recipient.id === undefined
				? undefined
				: model.agent(parseAgentId(recipient.id));
		if (
			primary !== undefined &&
			model.workspaceForAgent(primary.id)?.id === parseWorkspaceId(workspaceId)
		)
			return { id: primary.id, name: primary.name };
		return {
			id: agent.id,
			name: recipient.name ?? "リーダー（主担当なし）",
		};
	}

	/**
	 * `workspace.terminal.run`: a tab of the Workspace's terminal running
	 * `argv` on its machine, or in its container, its `title` the tab's
	 * until the program sets its own. `container` is that alone: with none
	 * attached any more it is refused, never run on the machine.
	 */
	async runTerminal(
		workspaceId: string,
		argv: readonly string[],
		options: TerminalRunArgs[2],
	): Promise<void> {
		const workspace = this.#ports
			.model()
			.workspace(parseWorkspaceId(workspaceId));
		if (workspace === undefined) throw new WorkspaceNotOpen(workspaceId);
		if (options.in === "container" && workspace.container === undefined)
			throw new Error(
				`${workspace.id} has no container any more, so ${argv[0] ?? "the program"} was not run`,
			);
		const { location } = workspace;
		const name = options.title ?? argv[0] ?? "extension";
		const toolchain = await toolchainFor(workspace);
		const window =
			options.in !== "machine" && workspace.container !== undefined
				? containerRunWindow({
						docker: await dockerFor(location),
						environment: await (
							await dockerFor(location)
						).machine.environment(),
						toolchain,
						folder: location.path,
						argv,
						name,
					})
				: { name, argv };
		await this.#ports.pagesShown.openTerminalTab(workspace.id, window);
	}

	/** What a Workspace's hosts and the services of its parts run on: refused when it is not open. */
	async places(workspaceId: string): Promise<WorkspacePlaces> {
		const workspace = this.#ports
			.model()
			.workspace(parseWorkspaceId(workspaceId));
		if (workspace === undefined) throw new WorkspaceNotOpen(workspaceId);
		return {
			info: this.info(workspace),
			machine: runtimeFor(workspace.location),
			toolchain: await toolchainFor(workspace),
		};
	}
}
