/** The Workspaces as an extension has them (`docs/extensions.md`). */

import { machinePlace } from "../../model/machineId.js";
import type { Workspace } from "../../model/workspace.js";
import { isClosing } from "../../model/close.js";
import { containerRunWindow } from "./containers.js";
import { dockerFor, runtimeFor, toolchainFor } from "../runtime/registry.js";
import type { AppModel } from "../../model/appModel.js";
import type {
	TerminalRunArgs,
	OpenWorkspaceInfo,
} from "../../ipc/extensionBroker.js";
import type { PagesShown } from "./pagesShown.js";
import type { MemberWords } from "../orchestrator/memberWords.js";
import type { WorkspacePlaces } from "../extensionHosts/hosts.js";
import type { AgentInfo } from "../../../../../packages/extension-api/devhub.js";
import { type WorkspaceId } from "../../model/ids.js";
import type { Agent } from "../../model/agent.js";
import { openWorkspace } from "./openNamed.js";
import type { Projection } from "./projection.js";

export interface ExtensionWorkspacesPorts {
	readonly model: () => AppModel;
	readonly labels: Projection["labels"];
	readonly memberWords: () => Pick<MemberWords, "extensionRecipient">;
	readonly pagesShown: Pick<PagesShown, "openTerminalTab">;
}

const infoOf = ({ id, name }: Pick<Agent, "id" | "name">): AgentInfo => ({
	id,
	name,
});

export class ExtensionWorkspaces {
	readonly #ports: ExtensionWorkspacesPorts;

	constructor(ports: ExtensionWorkspacesPorts) {
		this.#ports = ports;
	}

	open(): readonly OpenWorkspaceInfo[] {
		return this.#ports
			.model()
			.workspaces.filter((one) => !isClosing(one))
			.map((one) => this.info(one));
	}

	info(workspace: Workspace): OpenWorkspaceInfo {
		return {
			id: workspace.id,
			label: this.#ports.labels().get(workspace.id) ?? workspace.id,
			folder: workspace.location.path,
			machine: machinePlace(workspace.machine),
			...(workspace.container === undefined
				? {}
				: { container: workspace.container.ref }),
		};
	}

	agentsOf(workspaceId: WorkspaceId): readonly AgentInfo[] {
		const model = this.#ports.model();
		return (model.workspace(workspaceId)?.agents ?? []).map(infoOf);
	}

	/**
	 * What `agentsOf` and `agentBeside` rest on, as text to compare. Read at every
	 * change of the model, those of DevHub's start included, so the model's alone.
	 */
	agentsReading(workspaceId: WorkspaceId): string {
		return JSON.stringify([
			this.agentsOf(workspaceId),
			this.#ports.model().agentBeside(workspaceId),
		]);
	}

	agentBeside(workspaceId: WorkspaceId): AgentInfo | undefined {
		const model = this.#ports.model();
		const id = model.agentBeside(workspaceId);
		const agent = id === undefined ? undefined : model.agent(id);
		if (agent === undefined) return undefined;
		// What is sent to a task's agent goes to the task's member (`sendToAgent`),
		// so the page names the member: its open agent when it runs here, else its
		// name on this agent's handle.
		const recipient = this.#ports.memberWords().extensionRecipient(agent.id);
		if (recipient === undefined) return infoOf(agent);
		const member =
			recipient.id === undefined ? undefined : model.agent(recipient.id);
		if (
			member !== undefined &&
			model.workspaceForAgent(member.id)?.id === workspaceId
		)
			return infoOf(member);
		return {
			id: agent.id,
			name: recipient.name ?? "リーダー（担当なし）",
		};
	}

	/**
	 * `workspace.terminal.run`. `options.title` is the tab's until the program
	 * sets its own. In `container` with none attached any more it is refused,
	 * never run on the machine.
	 */
	async runTerminal(
		workspaceId: WorkspaceId,
		argv: readonly string[],
		options: TerminalRunArgs[2],
	): Promise<void> {
		const workspace = openWorkspace(this.#ports.model(), workspaceId);
		if (options.in === "container" && workspace.container === undefined)
			throw new Error(
				`${workspace.id} has no container any more, so ${argv[0] ?? "the program"} was not run`,
			);
		const { location } = workspace;
		const title = options.title ?? argv[0] ?? "extension";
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
						command: argv,
						title,
					})
				: { title, command: argv };
		await this.#ports.pagesShown.openTerminalTab(workspace.id, window);
	}

	async places(workspaceId: WorkspaceId): Promise<WorkspacePlaces> {
		const workspace = openWorkspace(this.#ports.model(), workspaceId);
		return {
			info: this.info(workspace),
			machine: runtimeFor(workspace.location),
			toolchain: await toolchainFor(workspace),
		};
	}
}
