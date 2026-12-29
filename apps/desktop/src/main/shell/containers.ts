/**
 * Attaching a container to a Workspace (`docs/container-workspaces.md`,
 * "Attaching and creating"): which containers on its machine could be, and
 * the attachment made from one.
 *
 * Everything here asks the machine's `docker` and reads what it answers; the
 * choosing (the quick pick) and the writing (`set_workspace_container`) are
 * `workspaceContainers.ts`'s. Nothing in a container is changed: a stopped one is
 * attached as it is and started when its toolchain is first asked for
 * (`startIfStopped`).
 *
 * One path makes an attachment, for the quick pick and for an extension's
 * `workspace.attachContainer(ref)` alike: `verifiedAttachment` finds the
 * container the ref names and refuses it when it mounts nothing of the
 * folder.
 */

import type { NewTerminalTab } from "./pagesShown.js";
import { randomUUID } from "node:crypto";
import {
	containerAttachment,
	type ContainerAttachment,
	shortContainerId,
	type RequestedContainerAttachment,
} from "../../model/container.js";
import { abbreviateHome } from "../../model/location.js";
import type { Reason } from "../../model/refusal.js";
import type { ContainerRef } from "../../../../../packages/extension-api/devhub.js";
import {
	inspectContainers,
	canonicalMounts,
	ContainerToolchain,
	containerFilters,
	labelledRefs,
	locateContainer,
	refNames,
	type DockerOnMachine,
	listedContainers,
} from "../runtime/container.js";
import { type InspectedContainer } from "../runtime/dockerJson.js";
import { pathMapFromMounts } from "../runtime/pathMap.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import {
	type ContainerTerminal,
	containerTerminalArgv,
	asUser,
} from "../terminal/containerTerminal.js";
import { portFailure } from "../terminal/ports.js";

/** A Workspace's folder as its machine names it, and as it is said to the person. */
interface SaidFolder {
	readonly folder: string;
	/** The machine's home folder, `~` in what is said of `folder`. */
	readonly home: string | undefined;
}

/** One running container, as the quick pick offers it. */
export interface ContainerChoice {
	readonly id: string;
	readonly name: string;
	/**
	 * What its labels say it is (`labelledRefs`): this folder's dev container,
	 * a Compose service.
	 */
	readonly refs: ReturnType<typeof labelledRefs>;
	/** Why it cannot be attached, when it cannot. */
	readonly unavailable: string | undefined;
	/** The Workspace's container now (by name, or by its Compose service). */
	readonly attached: boolean;
}

/**
 * The running containers on a machine, each marked attachable or not for a
 * Workspace's folder: those that bind-mount the folder or an ancestor of it
 * are, the others are listed with the reason (`~/src/app をマウントしていません`),
 * since their toolchain would see other files. Attachable first, each group in
 * `docker ps`'s order.
 *
 * `docker ps` lists the running ones only: a container to attach to is one the
 * person is using. Two `docker` commands however many there are: `ps`, then one
 * `inspect` of all of them. A container that vanished between the two, or any
 * failure of either, is the command's failure and is not dropped from the list.
 */
export async function listAttachable(
	docker: DockerOnMachine,
	input: SaidFolder & { readonly current: ContainerAttachment | undefined },
): Promise<ContainerChoice[]> {
	const ids = (await listedContainers(docker)).map((row) => row.id);
	if (ids.length === 0) return [];
	const inspected = await inspectContainers(docker, ids);
	const choices = await Promise.all(
		inspected.map(async (container): Promise<ContainerChoice> => {
			const mounts = await canonicalMounts(docker.machine, container.mounts);
			const mapped =
				pathMapFromMounts(mounts).toToolchain(input.folder) !== undefined;
			return {
				id: container.id,
				name: container.name,
				refs: labelledRefs(container, input.folder),
				unavailable: mapped
					? undefined
					: `${abbreviateHome(input.folder, input.home)} をマウントしていません`,
				attached:
					input.current !== undefined &&
					refNames(input.current.ref, input.folder, container),
			};
		}),
	);
	return [
		...choices.filter((choice) => choice.unavailable === undefined),
		...choices.filter((choice) => choice.unavailable !== undefined),
	];
}

/**
 * The ref that names a chosen container, by what survives a rebuild: this
 * folder's dev container by its definition when it is the only one with
 * those labels, else its Compose service when it has the labels and is the
 * only container of that service, else its name. A service that is scaled,
 * or has a stopped old replica, would be refused by `locateContainer` as
 * naming two, so it is attached by name.
 */
export async function refFor(
	docker: DockerOnMachine,
	choice: ContainerChoice,
	folder: string,
): Promise<ContainerRef> {
	for (const ref of choice.refs)
		if (await namesOnly(docker, ref, choice, folder)) return ref;
	return { by: "name", name: choice.name };
}

/** Whether `ref` names this container and no other (`ps --all`). */
async function namesOnly(
	docker: DockerOnMachine,
	ref: ContainerRef,
	choice: ContainerChoice,
	folder: string,
): Promise<boolean> {
	const only = await listedContainers(docker, containerFilters(ref, folder));
	return only.length === 1 && only[0]?.id === choice.id;
}

/** An attachment asked for a Workspace's folder, as its machine names it. */
export interface AskedAttachment
	extends RequestedContainerAttachment,
		SaidFolder {}

/**
 * The attachment a ref makes on a machine: the container it names is found,
 * and it is refused (`unavailable`, with the reason) when it mounts nothing of
 * the folder. The one place an attachment is made, so what the quick pick
 * offers and what an extension asks for cannot differ.
 */
export async function verifiedAttachment(
	docker: DockerOnMachine,
	input: AskedAttachment,
): Promise<{
	readonly attachment: ContainerAttachment;
	/** The container the ref names now. */
	readonly container: InspectedContainer;
}> {
	const container = await locateContainer(docker, input.ref, input.folder);
	const mounts = await canonicalMounts(docker.machine, container.mounts);
	if (pathMapFromMounts(mounts).toToolchain(input.folder) === undefined) {
		throw notMounted(docker, container.name, input, {
			message:
				"its toolchain would see other files. Choose a container that mounts the folder.",
			shown:
				"同じファイルを使えません。このフォルダをマウントしているコンテナを選んでください。",
		});
	}
	return {
		attachment: containerAttachment({
			ref: input.ref,
			user: input.user,
			// Only the container found now: an id DevHub started that is not it
			// any more is nothing DevHub may stop.
			startedId: input.startedId === container.id ? container.id : undefined,
		}),
		container,
	};
}

/** The container a Workspace's toolchain is; a caller asks of one that is no container only by mistake. */
function containerOf(toolchain: ToolchainRuntime): ContainerToolchain {
	if (toolchain instanceof ContainerToolchain) return toolchain;
	throw portFailure("unavailable", {
		reason: {
			message: "The Workspace's toolchain is not a container.",
			shown: "このワークスペースはコンテナを使っていません。",
		},
	});
}

/** The container called `name` mounts nothing of the folder, `so` what cannot be done. */
function notMounted(
	docker: DockerOnMachine,
	name: string,
	at: Pick<SaidFolder, "folder"> & Partial<SaidFolder>,
	so: Reason,
): Error {
	const folder = abbreviateHome(at.folder, at.home);
	return portFailure("unavailable", {
		reason: {
			message: `The container ${name} on ${docker.machineLabel} mounts nothing of ${folder}, so ${so.message}`,
			shown: `${docker.containerShown(name)} には ${folder} がマウントされていないため、${so.shown}`,
		},
	});
}

/** What a terminal in the container goes without where nothing is mounted. */
const NO_TERMINAL_FOLDER: Reason = {
	message: "there is no folder to open its terminal in.",
	shown: "ターミナルを開くフォルダがありません。",
};

/** What a window in a Workspace's container is made from. */
interface InWorkspaceContainer {
	/** The machine's login environment (`Runtime.environment`). */
	readonly environment: Readonly<Record<string, string>>;
	readonly docker: DockerOnMachine;
	readonly toolchain: ToolchainRuntime;
	/** The Workspace's folder on the machine. */
	readonly folder: string;
}

/**
 * The window `terminal.run` opens in a Workspace's container: `command`
 * itself, as the container's user in the Workspace's folder, never through
 * a shell string.
 */
export function containerRunWindow(
	input: InWorkspaceContainer & Pick<ContainerWindow, "command" | "title">,
): ContainerWindow {
	const toolchain = containerOf(input.toolchain);
	const folder = toolchain.paths.toToolchain(input.folder);
	if (folder === undefined) {
		throw notMounted(
			input.docker,
			toolchain.containerName,
			input,
			NO_TERMINAL_FOLDER,
		);
	}
	return {
		env: dockerEnvironment(input.environment),
		title: input.title,
		command: [
			input.docker.program,
			"exec",
			"-it",
			...asUser(toolchain),
			"-w",
			folder,
			toolchain.containerId,
			...input.command,
		],
	};
}

/** A window to open in a Workspace's terminal: its name and what it runs. */
export type ContainerWindow = Required<Omit<NewTerminalTab, "cwd">>;

/** The window of a container terminal, and what the terminal is. */
export interface ContainerTerminalWindow extends ContainerWindow {
	readonly terminal: ContainerTerminal;
}

/**
 * The variables `docker` reads that the person set (`DOCKER_HOST`,
 * `DOCKER_CONTEXT`, `DOCKER_CONFIG`, `DOCKER_CERT_PATH`, `DOCKER_TLS_VERIFY`,
 * and the rest of `DOCKER_*`), from the machine's login environment. A tmux
 * window starts from the tmux server's environment, which has none of them
 * when the server was started apart from the person's shell; every other
 * `docker` DevHub runs is given the whole login environment already
 * (`DockerOnMachine`). A current context in `~/.docker/config.json` needs
 * none of this, only the `HOME` every window has. Values are not logged.
 */
export function dockerEnvironment(
	environment: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
	return Object.fromEntries(
		Object.entries(environment).filter(([name]) => name.startsWith("DOCKER_")),
	);
}

/**
 * The window `DevHub: Open Container Terminal` and `:terminal` open, for the
 * Workspace's toolchain as `toolchainFor` answered it (a container found, and
 * started when it was stopped). A toolchain that is not a container is the
 * caller's mistake (it checks the attachment first), and a folder the
 * container does not mount is refused, as attaching refuses it.
 */
export function containerTerminalWindow(
	input: InWorkspaceContainer &
		SaidFolder & {
			/** A folder of the container's own to start in instead (a container file's). */
			readonly inContainer?: string;
		},
): ContainerTerminalWindow {
	const toolchain = containerOf(input.toolchain);
	const folder = input.inContainer ?? toolchain.paths.toToolchain(input.folder);
	if (folder === undefined) {
		throw notMounted(
			input.docker,
			toolchain.containerName,
			input,
			NO_TERMINAL_FOLDER,
		);
	}
	const terminal: ContainerTerminal = {
		docker: input.docker.program,
		containerId: toolchain.containerId,
		...(toolchain.user === undefined ? {} : { user: toolchain.user }),
		mark: randomUUID(),
	};
	return {
		env: dockerEnvironment(input.environment),
		title: `container ${toolchain.containerName}`,
		terminal,
		command: containerTerminalArgv(terminal, folder),
	};
}

/** What the quick pick says under a container's name. */
export function choiceDetail(choice: ContainerChoice): string {
	return [
		choice.attached ? "接続中" : undefined,
		...choice.refs.map((ref) =>
			ref.by === "compose"
				? `Compose ${ref.project}/${ref.service}`
				: "dev container",
		),
		shortContainerId(choice.id),
	]
		.filter((part) => part !== undefined)
		.join(" · ");
}
