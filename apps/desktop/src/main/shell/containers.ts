/**
 * Attaching a container to a Workspace (`docs/container-workspaces.md`,
 * "Attaching and creating"): which containers on its machine could be, and
 * the attachment made from one.
 *
 * Everything here asks the machine's `docker` and reads what it answers; the
 * choosing (the quick pick) and the writing (`set_workspace_container`) are
 * `appController`'s. Nothing in a container is changed: a stopped one is
 * attached as it is and started when its toolchain is first asked for
 * (`startIfStopped`).
 *
 * One path makes an attachment, for the quick pick and for an extension's
 * `workspace.attachContainer(ref)` alike: `verifiedAttachment` finds the
 * container the ref names and refuses it when it mounts nothing of the
 * folder.
 */

import {
	containerAttachment,
	abbreviateHome,
	type ContainerAttachment,
	type ContainerRef,
} from "../../model/domain.js";
import {
	canonicalMounts,
	ContainerToolchain,
	containerFilters,
	locateContainer,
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
import { portFailure, type PortFailure } from "../terminal/ports.js";

/** The labels Compose writes on every container it makes. */
const COMPOSE_PROJECT = "com.docker.compose.project";
const COMPOSE_SERVICE = "com.docker.compose.service";

/** One running container, as the quick pick offers it. */
export interface ContainerChoice {
	readonly id: string;
	readonly name: string;
	/** `compose-project/service`, when Compose made it. */
	readonly service: string | undefined;
	/**
	 * The definition it was built from, when it is this folder's dev
	 * container (`devcontainer.local_folder` is the folder).
	 */
	readonly devcontainer: string | undefined;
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
	if (listed.code !== 0) throw dockerFailed(docker, listed);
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
				service: composeServiceOf(container),
				devcontainer: devContainerConfigOf(container, input.folder),
				unavailable: mapped
					? undefined
					: `mounts nothing of ${abbreviateHome(input.folder, input.home)}`,
				attached: isAttached(container, input.current),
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
	if (choice.devcontainer !== undefined) {
		const devcontainer: ContainerRef = {
			by: "devcontainer",
			configFile: choice.devcontainer,
		};
		if (await namesOnly(docker, devcontainer, choice, folder)) {
			return devcontainer;
		}
	}
	const byName: ContainerRef = { by: "name", name: choice.name };
	const parts = choice.service?.split("/");
	if (parts === undefined) return byName;
	const [project, service] = parts;
	if (project === undefined || service === undefined) return byName;
	const compose: ContainerRef = { by: "compose", project, service };
	return (await namesOnly(docker, compose, choice, folder)) ? compose : byName;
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
	if (found.code !== 0) throw dockerFailed(docker, found);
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
): Promise<ContainerAttachment> {
	const container = await locateContainer(docker, input.ref, input.folder);
	const mounts = await canonicalMounts(docker.machine, container.mounts);
	if (pathMapFromMounts(mounts).toToolchain(input.folder) === undefined) {
		throw portFailure("unavailable", {
			detail: `The container ${container.name} on ${docker.machineLabel} mounts nothing of ${abbreviateHome(input.folder, input.home)}, so its toolchain would see other files. Choose a container that mounts the folder.`,
		});
	}
	return containerAttachment({
		ref: input.ref,
		user: input.user,
		// Only the container found now: an id DevHub started that is not it
		// any more is nothing DevHub may stop.
		startedId: input.startedId === container.id ? container.id : undefined,
	});
}

/**
 * The script the container terminal's `docker exec` runs: the shell of the
 * user it runs as (`getent passwd`, by uid), else `/bin/sh`. A user whose
 * shell is `nologin` or `false` (a service account) gets `/bin/sh` too, since
 * a person who asked for a terminal wants one. One argv word, with no part of
 * it from anywhere but here.
 */
export const CONTAINER_SHELL_SCRIPT =
	's=$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f7); ' +
	'case "$s" in ""|*/nologin|*/false) s=/bin/sh;; esac; ' +
	'[ -x "$s" ] || s=/bin/sh; exec "$s"';

/**
 * The command of a container terminal's tmux window: `docker exec -it [-u
 * <user>] -w <folder> <id> /bin/sh -c <script>`, with `docker` as the
 * machine resolved it. tmux runs it on the machine (this Mac, or the host
 * over ssh), so nothing is needed of the container: no tmux, no DevHub.
 * `folder` is the Workspace's folder as the container names it
 * (`PathMap.toToolchain`).
 */
export function containerTerminalArgv(input: {
	readonly docker: string;
	readonly containerId: string;
	readonly user: string | undefined;
	readonly folder: string;
}): readonly string[] {
	return [
		input.docker,
		"exec",
		"-it",
		...(input.user === undefined ? [] : ["-u", input.user]),
		"-w",
		input.folder,
		input.containerId,
		"/bin/sh",
		"-c",
		CONTAINER_SHELL_SCRIPT,
		"devhub-container-shell",
	];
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
}): ContainerTerminalWindow {
	const { toolchain } = input;
	if (!(toolchain instanceof ContainerToolchain)) {
		throw portFailure("unavailable", {
			detail: "The Workspace's toolchain is not a container.",
		});
	}
	const folder = toolchain.paths.toToolchain(input.folder);
	if (folder === undefined) {
		throw portFailure("unavailable", {
			detail: `The container ${toolchain.containerName} mounts nothing of ${input.folder}.`,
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
export interface ContainerTerminalWindow {
	readonly name: string;
	readonly argv: readonly string[];
	/** What `docker` reads of the person's environment, for the window (`dockerEnvironment`). */
	readonly env: Readonly<Record<string, string>>;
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
	const { toolchain } = input;
	if (!(toolchain instanceof ContainerToolchain)) {
		throw portFailure("unavailable", {
			detail: "The Workspace's toolchain is not a container.",
		});
	}
	const folder = input.inContainer ?? toolchain.paths.toToolchain(input.folder);
	if (folder === undefined) {
		throw portFailure("unavailable", {
			detail: `The container ${toolchain.containerName} on ${input.docker.machineLabel} mounts nothing of ${abbreviateHome(input.folder, input.home)}, so there is no folder to open its terminal in.`,
		});
	}
	return {
		env: dockerEnvironment(input.environment),
		name: `container ${toolchain.containerName}`,
		argv: containerTerminalArgv({
			docker: input.docker.program,
			containerId: toolchain.containerId,
			user: toolchain.user,
			folder,
		}),
	};
}

/** What the quick pick says under a container's name. */
export function choiceDetail(choice: ContainerChoice): string {
	return [
		choice.attached ? "attached" : undefined,
		choice.devcontainer === undefined ? undefined : "dev container",
		choice.service === undefined ? undefined : `Compose ${choice.service}`,
		choice.id.slice(0, 12),
	]
		.filter((part) => part !== undefined)
		.join(" · ");
}

/** The definition of this folder's dev container, or `undefined`. */
function devContainerConfigOf(
	container: InspectedContainer,
	folder: string,
): string | undefined {
	const configFile = container.labels["devcontainer.config_file"];
	return container.labels["devcontainer.local_folder"] === folder &&
		configFile?.startsWith("/") === true
		? configFile
		: undefined;
}

function composeServiceOf(container: InspectedContainer): string | undefined {
	const project = container.labels[COMPOSE_PROJECT];
	const service = container.labels[COMPOSE_SERVICE];
	return project === undefined || service === undefined
		? undefined
		: `${project}/${service}`;
}

/** Whether the Workspace's attachment names this container. */
function isAttached(
	container: InspectedContainer,
	current: ContainerAttachment | undefined,
): boolean {
	const ref = current?.ref;
	switch (ref?.by) {
		case undefined:
			return false;
		case "name":
			return ref.name === container.name;
		case "compose":
			return (
				container.labels[COMPOSE_PROJECT] === ref.project &&
				container.labels[COMPOSE_SERVICE] === ref.service
			);
		case "devcontainer":
			return container.labels["devcontainer.config_file"] === ref.configFile;
	}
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
	if (inspected.code !== 0) throw dockerFailed(docker, inspected);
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

function dockerFailed(
	docker: DockerOnMachine,
	result: {
		readonly code: number | null;
		readonly stderr: Buffer;
	},
): PortFailure {
	const lines = result.stderr
		.toString("utf8")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	const said = lines.at(-1) ?? "it said nothing";
	return portFailure("failed", {
		detail: `docker on ${docker.machineLabel} failed (exit ${String(result.code)}): ${said}`,
	});
}
