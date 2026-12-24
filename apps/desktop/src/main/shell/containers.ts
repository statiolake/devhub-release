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

import { randomUUID } from "node:crypto";
import {
	containerAttachment,
	type ContainerAttachment,
} from "../../model/container.js";
import { abbreviateHome } from "../../model/location.js";
import type { Reason } from "../../model/refusal.js";
import type { ContainerRef } from "../../../../../packages/extension-api/devhub.js";
import {
	canonicalMounts,
	ContainerToolchain,
	containerFilters,
	dockerFailure,
	labelledRefs,
	locateContainer,
	refNames,
	type DockerOnMachine,
} from "../runtime/container.js";
import {
	parseInspectedContainer,
	parsePs,
	PS_FORMAT,
	type InspectedContainer,
} from "../runtime/dockerJson.js";
import { pathMapFromMounts } from "../runtime/pathMap.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import {
	type ContainerTerminal,
	containerTerminalArgv,
} from "../terminal/containerTerminal.js";
import { portFailure } from "../terminal/ports.js";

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
 * are, the others are listed with the reason (`mounts nothing of ~/src/app`),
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
	input: {
		readonly folder: string;
		/** The machine's home, to write the folder as a person does. */
		readonly home: string | undefined;
		readonly current: ContainerAttachment | undefined;
	},
): Promise<ContainerChoice[]> {
	const listed = await docker.run(["ps", "--no-trunc", "--format", PS_FORMAT]);
	if (listed.code !== 0) throw dockerFailure(docker, listed);
	const ids = parsePs(listed.stdout.toString("utf8")).map((row) => row.id);
	if (ids.length === 0) return [];
	const inspected = await inspectAll(docker, ids);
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
					: `mounts nothing of ${abbreviateHome(input.folder, input.home)}`,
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
	const found = await docker.run([
		"ps",
		"--all",
		"--no-trunc",
		...containerFilters(ref, folder),
		"--format",
		PS_FORMAT,
	]);
	if (found.code !== 0) throw dockerFailure(docker, found);
	const only = parsePs(found.stdout.toString("utf8"));
	return only.length === 1 && only[0]?.id === choice.id;
}

/**
 * The attachment a ref makes on a machine: the container it names is found,
 * and it is refused (`unavailable`, with the reason) when it mounts nothing of
 * the folder. The one place an attachment is made, so what the quick pick
 * offers and what an extension asks for cannot differ.
 */
export async function verifiedAttachment(
	docker: DockerOnMachine,
	input: {
		readonly folder: string;
		readonly home: string | undefined;
		readonly ref: ContainerRef;
		readonly user?: string | undefined;
		/** The id DevHub started, for `shutdownAction` (`devcontainer.ts`). */
		readonly startedId?: string | undefined;
	},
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
	at: { readonly folder: string; readonly home?: string | undefined },
	so: Reason,
): Error {
	const folder = abbreviateHome(at.folder, at.home);
	return portFailure("unavailable", {
		reason: {
			message: `The container ${name} on ${docker.machineLabel} mounts nothing of ${folder}, so ${so.message}`,
			shown: `${docker.machineShown("の")}コンテナ ${name} には ${folder} がマウントされていないため、${so.shown}`,
		},
	});
}

/**
 * The window `terminal.run` opens in a Workspace's container: `argv`
 * itself, as the container's user in the Workspace's folder, never through
 * a shell string.
 */
export function containerRunWindow(input: {
	readonly environment: Readonly<Record<string, string>>;
	readonly docker: DockerOnMachine;
	readonly toolchain: ToolchainRuntime;
	readonly folder: string;
	readonly argv: readonly string[];
	readonly name: string;
}): ContainerWindow {
	const toolchain = containerOf(input.toolchain);
	const folder = toolchain.paths.toToolchain(input.folder);
	if (folder === undefined) {
		throw notMounted(input.docker, toolchain.containerName, input, {
			message: "there is no folder to open its terminal in.",
			shown: "ターミナルを開くフォルダがありません。",
		});
	}
	return {
		env: dockerEnvironment(input.environment),
		name: input.name,
		argv: [
			input.docker.program,
			"exec",
			"-it",
			...(toolchain.user === undefined ? [] : ["-u", toolchain.user]),
			"-w",
			folder,
			toolchain.containerId,
			...input.argv,
		],
	};
}

/** A window to open in a Workspace's terminal: its name and what it runs. */
export interface ContainerWindow {
	readonly name: string;
	readonly argv: readonly string[];
	/** What `docker` reads of the person's environment, for the window (`dockerEnvironment`). */
	readonly env: Readonly<Record<string, string>>;
}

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
export function containerTerminalWindow(input: {
	/** The machine's login environment (`Runtime.environment`). */
	readonly environment: Readonly<Record<string, string>>;
	readonly docker: DockerOnMachine;
	readonly toolchain: ToolchainRuntime;
	/** The Workspace's folder on the machine. */
	readonly folder: string;
	/** A folder of the container's own to start in instead (a container file's). */
	readonly inContainer?: string;
	readonly home: string | undefined;
}): ContainerTerminalWindow {
	const toolchain = containerOf(input.toolchain);
	const folder = input.inContainer ?? toolchain.paths.toToolchain(input.folder);
	if (folder === undefined) {
		throw notMounted(input.docker, toolchain.containerName, input, {
			message: "there is no folder to open its terminal in.",
			shown: "ターミナルを開くフォルダがありません。",
		});
	}
	const terminal: ContainerTerminal = {
		docker: input.docker.program,
		containerId: toolchain.containerId,
		...(toolchain.user === undefined ? {} : { user: toolchain.user }),
		mark: randomUUID(),
	};
	return {
		env: dockerEnvironment(input.environment),
		name: `container ${toolchain.containerName}`,
		terminal,
		argv: containerTerminalArgv(terminal, folder),
	};
}

/** What the quick pick says under a container's name. */
export function choiceDetail(choice: ContainerChoice): string {
	return [
		choice.attached ? "attached" : undefined,
		...choice.refs.map((ref) =>
			ref.by === "compose"
				? `Compose ${ref.project}/${ref.service}`
				: "dev container",
		),
		choice.id.slice(0, 12),
	]
		.filter((part) => part !== undefined)
		.join(" · ");
}

async function inspectAll(
	docker: DockerOnMachine,
	ids: readonly string[],
): Promise<InspectedContainer[]> {
	const inspected = await docker.run([
		"inspect",
		"--type",
		"container",
		...ids,
	]);
	if (inspected.code !== 0) throw dockerFailure(docker, inspected);
	let parsed: unknown;
	try {
		parsed = JSON.parse(inspected.stdout.toString("utf8"));
	} catch (failure: unknown) {
		throw new Error(
			`docker inspect on ${docker.machineLabel} answered something that is not JSON`,
			{ cause: failure },
		);
	}
	if (!Array.isArray(parsed) || parsed.length !== ids.length) {
		throw new Error(
			`docker inspect on ${docker.machineLabel} answered ${Array.isArray(parsed) ? String(parsed.length) : "no"} containers for ${String(ids.length)} asked`,
		);
	}
	return parsed.map(parseInspectedContainer);
}
