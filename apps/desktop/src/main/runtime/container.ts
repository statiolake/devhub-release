/**
 * A container on a Workspace's machine, as that Workspace's toolchain
 * (`docs/container-workspaces.md`, "The toolchain runtime").
 *
 * The container is one more shell DevHub composes POSIX scripts for, so this
 * is a `RemoteShellRuntime` whose transport is `docker exec -i … /bin/sh -c
 * <script>` run *on the machine*, through the machine's own runtime: its
 * `exec` for a command, its `commandLaunch` for a stream. A container on an
 * SSH host is then `ssh` and then `docker exec`, with nothing here knowing
 * which; the scripts, the login environment, the files and the tool
 * deliveries (Node, and rg, tmux and bash on demand, under the container's
 * `~/.devhub-server` as on a host) are the base class's.
 *
 * What is the container's own is below:
 *
 * - **Which container.** `docker ps --all` by the attachment's ref (a name,
 *   Compose's labels, the dev container labels), then one `docker inspect`.
 *   Two matches are refused, naming both; none is "gone".
 * - **One id, one filesystem.** A `ContainerToolchain` is bound to the id it
 *   was made for (`ToolchainId` names it). Once a reconnect (a wake, or a
 *   container that went away under a command) finds another id, everything on
 *   this one refuses, the call that noticed included, and
 *   `ContainerToolchains` makes a new one.
 * - **Its paths.** The bind mounts' `Source`s, canonicalised on the machine,
 *   make the `PathMap` (`pathMap.ts` realpaths nothing).
 * - **Docker's words.** A daemon that does not answer, a container that is
 *   gone or stopped: `PortFailure("unavailable")` with what Docker said and
 *   the machine it said it on.
 */

import { asUser } from "../terminal/containerTerminal.js";
import { isMissing } from "../../model/isMissing.js";
import { endedAs } from "../../model/endedWords.js";
import { commandTitle } from "../../model/commands.js";
import {
	COMPOSE_PROJECT_LABEL,
	COMPOSE_SERVICE_LABEL,
	dockerRefusal as dockerRefusalOf,
	parseInspectedContainer,
	parsePs,
	type PsRow,
	PS_FORMAT,
	type ContainerMount,
	type DockerRefusal,
	type InspectedContainer,
} from "./dockerJson.js";
import { asRecord, isRecord } from "../../model/record.js";
import type { MachineFolder, MachineId } from "../../model/machineId.js";
import { MINUTE_MS } from "../../model/clock.js";
import { posix } from "node:path";
import { activityCounters, COUNTER } from "../diagnostics/counters.js";
import { RollingTally } from "../diagnostics/rollingTally.js";
import { runtimeUnavailable } from "../../model/runtimeMissing.js";
import {
	type ContainerAttachment,
	shortContainerId,
} from "../../model/container.js";
import type { ContainerRef } from "../../../../../packages/extension-api/devhub.js";
import { OperationDeadline } from "../terminal/command.js";
import {
	CancellationToken,
	type PortFailure,
	portFailure,
} from "../terminal/ports.js";
import {
	machineCalled,
	machineWhere,
	type MachineNames,
	containerCalled,
} from "../../model/machineName.js";
import type { StreamLaunch } from "./byteStream.js";
import { pathMapFromMounts, type PathMap } from "./pathMap.js";
import {
	type RemoteMachine,
	RemoteShellRuntime,
} from "./remoteShellRuntime.js";
import {
	PROBE_LIMITS,
	PROBE_TIMEOUT_MS,
	remoteScript,
	scriptRefusal,
} from "./remoteScript.js";
import {
	containerToolchainId,
	programOn,
	type ExecRequest,
	type ExecResult,
	type Runtime,
	type RuntimeCadence,
	type ToolchainId,
	type ToolchainReading,
	type ToolchainRuntime,
} from "./runtime.js";
import type { ToolMachine } from "./deliveredTools.js";
import type { HostTool, ToolDelivery } from "./toolDelivery.js";
import { programSaid, programWhy } from "../../model/programSaid.js";
import { failureText } from "../../model/failure.js";
import { isAbsolutePath } from "../../model/pathNames.js";

/** The label the dev container CLI writes the merged definition into. */
export const DEVCONTAINER_METADATA_LABEL = "devcontainer.metadata";

/**
 * The machine a container runs on, as much of its runtime as a container
 * needs: `docker` is run there, in its environment, and a stream into the
 * container is a stream there (`commandLaunch`, which `LocalRuntime` and
 * `RemoteShellRuntime` both answer).
 */
export type ContainerMachine = Pick<
	Runtime,
	| "id"
	| "names"
	| "cadence"
	| "environment"
	| "exec"
	| "resolveProgram"
	| "realpath"
	| "reading"
> & {
	commandLaunch(argv: readonly string[]): Promise<StreamLaunch>;
};

/** `docker`, the person's, on one machine. */
export class DockerOnMachine {
	constructor(
		readonly machine: ContainerMachine,
		/** The program, as the machine resolved it. */
		readonly program: string,
	) {}

	/** One `docker` command, in the machine's own environment. */
	async run(
		args: readonly string[],
		extra: Partial<
			Pick<ExecRequest, "stdin" | "deadline" | "cancel" | "limits" | "onOutput">
		> = {},
	): Promise<ExecResult> {
		return this.machine.exec({
			// No env: the machine's own, which `exec` runs in when none is
			// named — a docker without HOME finds neither its config nor the
			// person's context.
			argv: [this.program, ...args],
			stdin: extra.stdin,
			deadline: extra.deadline ?? OperationDeadline.in(PROBE_TIMEOUT_MS),
			cancel: extra.cancel ?? new CancellationToken(),
			limits: extra.limits ?? PROBE_LIMITS,
			onOutput: extra.onOutput,
		});
	}

	/** A long-lived `docker …` on the machine, as a launch. */
	launch(args: readonly string[]): Promise<StreamLaunch> {
		return this.machine.commandLaunch([this.program, ...args]);
	}

	/** For a sentence of the person's, with what follows the name. */
	machineShown(after: string): string {
		return machineCalled(this.machine.names, after);
	}

	/** One of its containers by `name`, for a sentence of the person's. */
	containerShown(name: string): string {
		return `${this.machineShown("の")}${containerCalled(name)}`;
	}

	/** For a log and whoever asked: `this machine`, or the host. */
	get machineLabel(): string {
		return this.machine.names.host ?? "this machine";
	}
}

/** A finished `docker` command, its output as it came. */
type DockerEnd = Pick<ExecResult, "code" | "stderr"> &
	Partial<Pick<ExecResult, "stdout">>;

/**
 * Whether a finished `docker` command is Docker refusing (the shared reader's
 * rule, `std/docker`'s): the result's buffers are read as text.
 */
export function dockerResultRefusal(
	result: DockerEnd,
): DockerRefusal | undefined {
	const refusal = dockerRefusalOf({
		code: result.code,
		stdout: result.stdout?.toString("utf8"),
		stderr: result.stderr.toString("utf8"),
	});
	return refusal && { ...refusal, said: programSaid(refusal.said) };
}

/**
 * A ref's own name, short, as the Editor marks a container file with it
 * (`api:`): the container's name, a Compose service's, or for a dev
 * container the folder its `devcontainer.json` is for.
 */
export function containerRefName(ref: ContainerRef): string {
	switch (ref.by) {
		case "name":
			return ref.name;
		case "compose":
			return ref.service;
		case "devcontainer": {
			const parts = ref.configFile.split("/").filter((part) => part !== "");
			const at = parts.lastIndexOf(".devcontainer");
			return (at > 0 ? parts[at - 1] : parts.at(-2)) ?? "dev container";
		}
	}
}

/** How a ref reads in a sentence, after its article. */
export function describeContainerRef(ref: ContainerRef): string {
	switch (ref.by) {
		case "name":
			return `container ${ref.name}`;
		case "compose":
			return `Compose service ${ref.project}/${ref.service}`;
		case "devcontainer":
			return `dev container of ${ref.configFile}`;
	}
}

/** How it reads in a sentence of the person's. */
export function containerRefShown(ref: ContainerRef): string {
	switch (ref.by) {
		case "name":
			return containerCalled(ref.name);
		case "compose":
			return `Compose サービス ${ref.project}/${ref.service}`;
		case "devcontainer":
			return `${ref.configFile} の Dev Container`;
	}
}

/** The labels the dev container CLI writes on the one it makes of a folder. */
const DEVCONTAINER_FOLDER_LABEL = "devcontainer.local_folder";
const DEVCONTAINER_CONFIG_LABEL = "devcontainer.config_file";

/**
 * The labels a container a ref names has (`container-workspaces.md`,
 * "Finding it"); none when it is named by its name. A dev container is the
 * folder's: `folder` is the Workspace's on the machine.
 */
function labelsOf(
	ref: Exclude<ContainerRef, { readonly by: "name" }>,
	folder: string,
): Readonly<Record<string, string>> {
	switch (ref.by) {
		case "compose":
			return {
				[COMPOSE_PROJECT_LABEL]: ref.project,
				[COMPOSE_SERVICE_LABEL]: ref.service,
			};
		case "devcontainer":
			return {
				[DEVCONTAINER_FOLDER_LABEL]: folder,
				[DEVCONTAINER_CONFIG_LABEL]: ref.configFile,
			};
	}
}

/** `docker ps`'s filters for a ref. */
export function containerFilters(
	ref: ContainerRef,
	folder: string,
): readonly string[] {
	// Docker reads the name as a regular expression, and a name may hold a `.`.
	if (ref.by === "name")
		return ["--filter", `name=^/${ref.name.replaceAll(".", "\\.")}$`];
	return Object.entries(labelsOf(ref, folder)).flatMap(([name, value]) => [
		"--filter",
		`label=${name}=${value}`,
	]);
}

/** Whether `container`, already inspected, is the one the ref names. */
export function refNames(
	ref: ContainerRef,
	folder: string,
	container: InspectedContainer,
): boolean {
	if (ref.by === "name") return ref.name === container.name;
	return Object.entries(labelsOf(ref, folder)).every(
		([name, value]) => container.labels[name] === value,
	);
}

/**
 * The refs `container`'s labels make, the one that survives most first:
 * `folder`'s dev container, by its definition, and its Compose service. None
 * says no other container has the same labels.
 */
export function labelledRefs(
	container: InspectedContainer,
	folder: string,
): readonly Exclude<ContainerRef, { readonly by: "name" }>[] {
	const { labels } = container;
	const configFile = labels[DEVCONTAINER_CONFIG_LABEL];
	const project = labels[COMPOSE_PROJECT_LABEL];
	const service = labels[COMPOSE_SERVICE_LABEL];
	return [
		...(labels[DEVCONTAINER_FOLDER_LABEL] === folder &&
		configFile !== undefined &&
		isAbsolutePath(configFile)
			? [{ by: "devcontainer" as const, configFile }]
			: []),
		...(project === undefined || service === undefined
			? []
			: [{ by: "compose" as const, project, service }]),
	];
}

/** What a dev container's definition says about who and in what environment. */
export interface DevContainerMetadata {
	readonly remoteUser?: string;
	readonly containerUser?: string;
	/**
	 * What to do with the container when the Workspace closes, as written
	 * (`none`, `stopContainer`, `stopCompose`); checked where it is used
	 * (`devcontainer.ts`, `shutdownActionOf`).
	 */
	readonly shutdownAction?: string;
	/** `null` unsets the variable (the spec's own meaning). */
	readonly remoteEnv: Readonly<Record<string, string | null>>;
}

/**
 * The `devcontainer.metadata` label the dev container CLI writes on every
 * container it makes: the definition and its features, merged, as a JSON
 * array whose later entries win (an object alone is one entry). Read here
 * instead of running `devcontainer read-configuration`, which needs the CLI
 * and the folder's `devcontainer.json` as they were at build time; the label
 * is what the container was made with. `undefined` when there is no label.
 */
export function devContainerMetadata(
	labels: Readonly<Record<string, string>>,
): DevContainerMetadata | undefined {
	const raw = labels[DEVCONTAINER_METADATA_LABEL];
	if (raw === undefined) return undefined;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (failure: unknown) {
		throw new Error(
			`the ${DEVCONTAINER_METADATA_LABEL} label is not JSON: ${failureText(failure)}`,
			{ cause: failure },
		);
	}
	const entries = Array.isArray(parsed) ? parsed : [parsed];
	let remoteUser: string | undefined;
	let containerUser: string | undefined;
	let shutdownAction: string | undefined;
	const remoteEnv: Record<string, string | null> = {};
	for (const one of entries) {
		const entry = asRecord(one);
		const remote = entry?.["remoteUser"];
		if (typeof remote === "string") remoteUser = remote;
		const container = entry?.["containerUser"];
		if (typeof container === "string") containerUser = container;
		const shutdown = entry?.["shutdownAction"];
		if (typeof shutdown === "string") shutdownAction = shutdown;
		const env = entry?.["remoteEnv"];
		if (isRecord(env)) {
			for (const [key, value] of Object.entries(env)) {
				if (typeof value === "string" || value === null) remoteEnv[key] = value;
			}
		}
	}
	return {
		...(remoteUser === undefined ? {} : { remoteUser }),
		...(containerUser === undefined ? {} : { containerUser }),
		...(shutdownAction === undefined ? {} : { shutdownAction }),
		remoteEnv,
	};
}

/**
 * The login environment with a dev container's `remoteEnv` on it:
 * `${containerEnv:NAME}` and `${containerEnv:NAME:default}` read from the
 * login environment itself, `null` unsets. Other variables
 * (`${localEnv:…}`) were the CLI's to substitute when it built the label,
 * and are left as written.
 */
export function withRemoteEnv(
	login: Readonly<Record<string, string>>,
	remoteEnv: Readonly<Record<string, string | null>>,
): Readonly<Record<string, string>> {
	const result: Record<string, string> = { ...login };
	for (const [key, value] of Object.entries(remoteEnv)) {
		if (value === null) {
			delete result[key];
			continue;
		}
		result[key] = value.replace(
			/\$\{containerEnv:([A-Za-z_][A-Za-z0-9_]*)(?::([^}]*))?\}/gu,
			(_whole, name: string, fallback: string | undefined) =>
				login[name] ?? fallback ?? "",
		);
	}
	return result;
}

/**
 * Who `docker exec` runs as (`container-workspaces.md`, "The user"): the
 * attachment's `user`, else the dev container's `remoteUser`, else its
 * `containerUser`, else nobody named, which is Docker's own default, the
 * image's `Config.User`.
 */
export function containerUser(
	attachment: ContainerAttachment,
	metadata: DevContainerMetadata | undefined,
): string | undefined {
	return attachment.user ?? metadata?.remoteUser ?? metadata?.containerUser;
}

/** What the person does about a container that is not there. */
const CHOOSE_ANOTHER = `「${commandTitle("attach_container")}」で別のコンテナを選ぶか、「${commandTitle("detach_container")}」で外してください。`;

/**
 * The container a ref names on the machine, inspected. Two are refused,
 * naming both; none is gone.
 */
export async function locateContainer(
	docker: DockerOnMachine,
	ref: ContainerRef,
	folder: string,
): Promise<InspectedContainer> {
	const found = await findContainer(docker, ref, folder);
	if (found === undefined) {
		throw portFailure("unavailable", {
			reason: {
				message: `There is no ${describeContainerRef(ref)} on ${docker.machineLabel}: it is gone. ${
					ref.by === "devcontainer"
						? "Build it with DevHub: Reopen in Container, choose another container, or detach it."
						: "Choose another container, or detach it."
				}`,
				shown: `${docker.machineShown("に")} ${containerRefShown(ref)} がありません。${
					ref.by === "devcontainer"
						? `「${commandTitle("reopen_in_container")}」でビルドするか、`
						: ""
				}${CHOOSE_ANOTHER}`,
			},
		});
	}
	return found;
}

/** The containers that run; with `filters`, those that pass them, stopped ones too. */
export async function listedContainers(
	docker: DockerOnMachine,
	filters?: readonly string[],
): Promise<PsRow[]> {
	const listed = await docker.run([
		"ps",
		...(filters === undefined ? [] : ["--all"]),
		"--no-trunc",
		...(filters ?? []),
		"--format",
		PS_FORMAT,
	]);
	if (listed.code !== 0) throw dockerFailure(docker, listed);
	return parsePs(listed.stdout.toString("utf8"));
}

/**
 * `locateContainer`, with none an answer (`undefined`) rather than a
 * refusal: what `Reopen in Container` asks before it offers to build one.
 */
export async function findContainer(
	docker: DockerOnMachine,
	ref: ContainerRef,
	folder: string,
): Promise<InspectedContainer | undefined> {
	const found = await listedContainers(docker, containerFilters(ref, folder));
	const [only, second] = found;
	if (only === undefined) return undefined;
	if (second !== undefined) {
		throw portFailure("unavailable", {
			reason: {
				message:
					`The ${describeContainerRef(ref)} names ${String(found.length)} containers on ${docker.machineLabel}: ` +
					`${found.map((each) => `${each.name} (${shortContainerId(each.id)})`).join(", ")}. ` +
					"DevHub attaches to one container; attach to one of them by name.",
				shown:
					`${docker.machineShown("に")} ${containerRefShown(ref)} が ${String(found.length)} 個あります（${found.map((each) => each.name).join("、")}）。` +
					`「${commandTitle("attach_container")}」で、そのうちの 1 つを選んでください。`,
			},
		});
	}
	return (await inspectContainers(docker, [only.id]))[0];
}

/** What docker says of each of `ids`. */
export async function inspectContainers(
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

/**
 * Make a found container usable: `docker start` when it is stopped (and
 * `true`, so that a `shutdownAction` knows DevHub started it), a refusal when
 * it is paused, nothing when it runs.
 */
export async function startIfStopped(
	docker: DockerOnMachine,
	container: InspectedContainer,
): Promise<boolean> {
	if (container.paused) throw notRunning(docker, container.name, container);
	if (container.running) return false;
	const started = await docker.run(["start", container.id], {
		deadline: OperationDeadline.in(START_TIMEOUT_MS),
	});
	if (started.code !== 0) {
		const said = programWhy(started.stderr);
		throw portFailure("unavailable", {
			reason: {
				message: `DevHub could not start the container ${container.name} on ${docker.machineLabel} (it was ${container.status}): ${said}`,
				shown: `${docker.containerShown(container.name)} を起動できませんでした（docker: ${said}）。`,
			},
		});
	}
	return true;
}

/** How long a `docker start` may take: a container's own entrypoint runs. */
const START_TIMEOUT_MS = 60_000;

/**
 * The container `name` runs nothing now, and what changes that: read from what
 * Docker said as it refused a command, or from how it says the container is.
 */
function notRunning(
	docker: DockerOnMachine,
	name: string,
	from:
		| (DockerRefusal & {
				readonly kind: Exclude<DockerRefusal["kind"], "daemon">;
		  })
		| Pick<InspectedContainer, "paused" | "status">,
): PortFailure {
	const [kind, why] =
		"kind" in from
			? [from.kind, `docker: ${from.said}`]
			: [from.paused ? "paused" : "stopped", from.status];
	const container = `The container ${name} on ${docker.machineLabel}`;
	const shown = docker.containerShown(name);
	const reason = {
		gone: {
			message: `${container} is gone (${why})`,
			shown: `${shown} がなくなりました（${why}）。${CHOOSE_ANOTHER}`,
		},
		stopped: {
			message: `${container} has stopped (${why}); start it (docker start ${name}) and DevHub will use it.`,
			shown: `${shown} は停止しています（${why}）。docker start ${name} で起動すると、DevHub から使えます。`,
		},
		paused: {
			message: `${container} is paused (${why}); unpause it (docker unpause ${name}) and DevHub will use it.`,
			shown: `${shown} は一時停止中です（${why}）。docker unpause ${name} で再開すると、DevHub から使えます。`,
		},
	}[kind];
	return portFailure("unavailable", { reason });
}

/**
 * A `docker` command that failed, in Docker's words and naming the machine:
 * a daemon that did not answer, or anything else it said.
 */
export function dockerFailure(
	docker: DockerOnMachine,
	result: Pick<ExecResult, "code" | "stdout" | "stderr">,
): PortFailure {
	const refusal = dockerResultRefusal(result);
	if (refusal?.kind === "daemon") return dockerSilent(docker, refusal.said);
	const said = programWhy(result.stderr);
	return portFailure("failed", {
		reason: {
			message: `docker on ${docker.machineLabel} failed (${endedAs(result)}): ${said}`,
			shown: `${docker.machineShown("の")} docker が失敗しました（docker: ${said}）。`,
		},
	});
}

/** Docker's daemon does not answer: the person starts it. */
function dockerSilent(docker: DockerOnMachine, said: string): PortFailure {
	return portFailure("unavailable", {
		reason: {
			message: `Docker on ${docker.machineLabel} is not answering: ${said}`,
			shown: `${docker.machineShown("の")} Docker が応答しません（docker: ${said}）。Docker を起動してから、もう一度試してください。`,
		},
	});
}

/**
 * The bind mounts' `Source`s as the machine names them canonically, so that
 * the map agrees with a Workspace's root (which is canonical). Docker keeps
 * the spelling a container was created with, cleaned of `.` and `..` but
 * with its symlinks (checked against Engine 29.9.3 on Linux: a `-v` through a
 * symlink is inspected as the symlink). A `Source` that is no longer on the
 * machine keeps Docker's spelling: nothing on the machine is under it to be
 * mapped either way. One that cannot be looked at keeps it too, and says so.
 */
export async function canonicalMounts(
	machine: Pick<ContainerMachine, "realpath" | "id">,
	mounts: readonly ContainerMount[],
): Promise<ContainerMount[]> {
	return Promise.all(
		mounts.map(async (mount) => {
			if (mount.type !== "bind") return mount;
			try {
				return { ...mount, source: await machine.realpath(mount.source) };
			} catch (failure: unknown) {
				if (isMissing(failure)) {
					return mount;
				}
				console.warn(
					`[devhub] ${machine.id}: the mount source ${mount.source} could not be resolved (${failureText(failure)}); mapping it as Docker spells it`,
				);
				return mount;
			}
		}),
	);
}

export interface ContainerToolchainOptions
	extends Pick<ContainerToolchainRequest, "folder" | "attachment"> {
	readonly docker: DockerOnMachine;
	readonly container: InspectedContainer;
	/** Whether finding it ran `docker start`. */
	readonly started: boolean;
	readonly paths: PathMap;
	/** Where each delivered tool comes from: the profile's (`registry.ts`). */
	readonly delivery: ToolMachine["delivery"];
}

/** How a container stands to its toolchain (`ContainerToolchain`). */
type ContainerStanding =
	/** The last command reached it. */
	| { readonly at: "up" }
	/** Docker refused the last command, or did not answer: the next one tries. */
	| { readonly at: "refusing" }
	/**
	 * It may be stopped, gone or made anew: this computer slept, or it went
	 * from under a command. Which one the ref names is asked before anything.
	 */
	| { readonly at: "unsure" }
	/** The ref names another container now: nothing more runs in this one, ever. */
	| { readonly at: "rebuilt"; readonly failure: PortFailure };

/**
 * One container's toolchain, bound to one Docker id. See the file comment.
 */
export class ContainerToolchain
	extends RemoteShellRuntime
	implements ToolchainRuntime
{
	readonly id: ToolchainId;
	readonly names: MachineNames;
	override readonly paths: PathMap;
	/** The Docker id this toolchain runs in, for as long as it lives. */
	readonly containerId: string;
	/** The name Docker gives it now, for a sentence. */
	readonly containerName: string;
	/**
	 * Who `docker exec` runs as; `undefined` is Docker's default, the image's
	 * `Config.User`.
	 */
	readonly user: string | undefined;
	/** Whether DevHub ran `docker start` to have it (for `shutdownAction`). */
	readonly started: boolean;

	readonly #docker: DockerOnMachine;
	readonly #ref: ContainerRef;
	readonly #folder: string;
	readonly #remoteEnv: Readonly<Record<string, string | null>> | undefined;
	readonly #delivery: ToolMachine["delivery"];
	readonly #recentExecs = new RollingTally(MINUTE_MS);
	/** Moved by `#moves` alone. */
	#standing: ContainerStanding = { at: "up" };
	#looking: Promise<InspectedContainer> | undefined;

	constructor(options: ContainerToolchainOptions) {
		super();
		this.#docker = options.docker;
		this.#ref = options.attachment.ref;
		this.#folder = options.folder;
		this.#delivery = options.delivery;
		this.containerId = options.container.id;
		this.containerName = options.container.name;
		this.started = options.started;
		this.paths = options.paths;
		const metadata = devContainerMetadata(options.container.labels);
		this.#remoteEnv = metadata?.remoteEnv;
		this.user = containerUser(options.attachment, metadata);
		this.id = containerToolchainId(
			options.docker.machine.id,
			options.container.id,
		);
		this.names = {
			...options.docker.machine.names,
			container: options.container.name,
		};
	}

	protected override get machineName(): string {
		return `the container ${this.containerName}${machineWhere(this.#docker.machine.names)}`;
	}

	override get machineShown(): string {
		return this.#docker.containerShown(this.containerName);
	}

	get cadence(): RuntimeCadence {
		return this.#docker.machine.cadence;
	}

	/** Whether another container now answers to this one's ref. */
	get superseded(): boolean {
		return this.#standing.at === "rebuilt";
	}

	/**
	 * What just happened to it. One it is not known which container is stays
	 * so until that is asked (`found`), whatever a command that was already out
	 * comes back with; and one that was rebuilt stays rebuilt.
	 */
	#moves(
		to:
			| "answered"
			| "refused"
			| "unsure"
			| "found"
			| { readonly rebuilt: PortFailure },
	): void {
		if (this.#standing.at === "rebuilt") return;
		if (typeof to === "object")
			this.#standing = { at: "rebuilt", failure: to.rebuilt };
		else if (to === "unsure") this.#standing = { at: "unsure" };
		else if (to === "found") this.#standing = { at: "up" };
		else if (this.#standing.at !== "unsure")
			this.#standing = { at: to === "answered" ? "up" : "refusing" };
	}

	/**
	 * The Mac woke up: the container may have been stopped, removed or
	 * rebuilt meanwhile, so the next command asks which it is first.
	 */
	resumed(): void {
		this.#moves("unsure");
	}

	/**
	 * A reconnect, as opening the Workspace makes one: asked again when
	 * something said to, and started when it is stopped. Rejects, as every
	 * later call will, when the ref now names another container. Whether it
	 * ran `docker start`.
	 */
	reconnect(): Promise<boolean> {
		return this.#bound(true);
	}

	reading(): ToolchainReading {
		const machine = this.#docker.machine.reading();
		return {
			id: this.id,
			connected: this.#standing.at === "up",
			// The transport's: a `docker exec` rides the machine's connection.
			masterPid: machine.masterPid,
			medianRoundTripMs: machine.medianRoundTripMs,
			reconcileIntervalMs: machine.reconcileIntervalMs,
			execsLastMinute: this.#recentExecs.count(),
			muxSessionsHeld: machine.muxSessionsHeld,
			muxSessionsWaiting: machine.muxSessionsWaiting,
			muxFallbacks: machine.muxFallbacks,
			loginEnvironmentNames: Object.keys(this.login ?? {}).sort(),
			lastFailure: this.lastFailure,
		};
	}

	/** The container's login environment, with a dev container's `remoteEnv`. */
	protected override async describeRemote(): Promise<RemoteMachine> {
		const remote = await super.describeRemote();
		if (this.#remoteEnv === undefined) return remote;
		const login = withRemoteEnv(remote.login, this.#remoteEnv);
		this.login = login;
		return { ...remote, login };
	}

	protected override delivery(tool: HostTool): ToolDelivery {
		return this.#delivery(tool);
	}

	protected override async run(request: ExecRequest): Promise<ExecResult> {
		await this.#bound(false);
		const script = remoteScript(request);
		activityCounters.record(
			COUNTER.process(`${this.id}/${posix.basename(request.argv[0] ?? "")}`),
		);
		this.#recentExecs.record();
		let result: ExecResult;
		try {
			result = await this.#docker.run(this.#execArgs(script), {
				stdin: request.stdin,
				deadline: request.deadline,
				cancel: request.cancel,
				limits: request.limits,
				onOutput: request.onOutput,
			});
		} catch (failure: unknown) {
			this.#moves("refused");
			this.lastFailure = failureText(failure);
			throw failure;
		}
		const refused = this.#refusal(result);
		if (refused !== undefined) throw refused;
		this.#moves("answered");
		const missing = scriptRefusal(result, this.names);
		if (missing !== undefined) throw missing;
		return result;
	}

	/**
	 * `docker exec -i` of the script, as the machine launches a long-lived
	 * command: on a host that is `ssh -T` and then this. The base class's
	 * `spawnStream` hands it the request's ends (`StreamEnds`), so a duplex
	 * stream or a link rides it unchanged.
	 */
	protected override async streamLaunch(script: string): Promise<StreamLaunch> {
		await this.#bound(false);
		activityCounters.record(COUNTER.process(`${this.id}/stream`));
		const launch = await this.#docker.launch(this.#execArgs(script));
		return {
			...launch,
			refusal: (end) =>
				launch.refusal?.(end) ??
				this.#refusal({ code: end.code, stderr: end.stderr }),
		};
	}

	#execArgs(script: string): readonly string[] {
		return [
			"exec",
			"-i",
			...asUser(this),
			this.containerId,
			"/bin/sh",
			"-c",
			script,
		];
	}

	/**
	 * Docker refusing a command, said with Docker's words and the machine; a
	 * container gone or stopped under it is asked about again next time.
	 */
	#refusal(result: DockerEnd): Error | undefined {
		const refusal = dockerResultRefusal(result);
		if (refusal === undefined) return undefined;
		this.lastFailure = refusal.said;
		if (refusal.kind === "daemon") {
			this.#moves("refused");
			return dockerSilent(this.#docker, refusal.said);
		}
		this.#moves(refusal.kind === "paused" ? "refused" : "unsure");
		return notRunning(this.#docker, this.containerName, {
			kind: refusal.kind,
			said: refusal.said,
		});
	}

	/**
	 * Every command's first step: refused when it was rebuilt, and asked which
	 * it is when that is not known. `start`: a reconnect, which starts it;
	 * whether it did is the answer.
	 */
	async #bound(start: boolean): Promise<boolean> {
		if (this.#standing.at === "rebuilt") throw this.#standing.failure;
		return this.#standing.at === "unsure" && (await this.#check(start));
	}

	/**
	 * Which container the ref names now. Another id supersedes this one, and
	 * this call throws with it: the command that noticed must not run in a
	 * filesystem that is not the one DevHub delivered into. The same id is
	 * this one still, started when `start` says a reconnect is under way;
	 * whether it was started is the answer.
	 */
	async #check(start: boolean): Promise<boolean> {
		const found = await this.#look();
		if (found.id !== this.containerId) {
			const failure = portFailure("unavailable", {
				reason: {
					message:
						`The ${describeContainerRef(this.#ref)} on ${this.#docker.machineLabel} is a new container now ` +
						`(${shortContainerId(found.id)}, was ${shortContainerId(this.containerId)}): nothing more runs in the old one, ` +
						"and DevHub delivers into the new one afresh.",
					shown: `${this.#docker.machineShown("の")} ${containerRefShown(this.#ref)} が作り直されたため、前のコンテナではもう何も実行しません。新しいコンテナを使います。`,
				},
			});
			this.#moves({ rebuilt: failure });
			throw failure;
		}
		const started = start && (await startIfStopped(this.#docker, found));
		if (!start && (!found.running || found.paused)) {
			const failure = notRunning(this.#docker, this.containerName, found);
			this.lastFailure = failureText(failure);
			throw failure;
		}
		this.#moves("found");
		return started;
	}

	/** The container the ref names now: one look at a time, whoever asks. */
	#look(): Promise<InspectedContainer> {
		this.#looking ??= locateContainer(
			this.#docker,
			this.#ref,
			this.#folder,
		).finally(() => {
			this.#looking = undefined;
		});
		return this.#looking;
	}
}

/** A container `ContainerToolchains` started while opening its toolchain. */
export interface ContainerStarted extends MachineFolder {
	readonly ref: ContainerRef;
	readonly containerId: string;
}

/** What `ContainerToolchains.toolchainFor` is asked. */
export interface ContainerToolchainRequest {
	readonly machine: ContainerMachine;
	/** The Workspace's folder on the machine. */
	readonly folder: string;
	readonly attachment: ContainerAttachment;
}

/**
 * Every container toolchain DevHub holds: one per machine, folder, ref and
 * user, made on first use and again once its container was rebuilt.
 */
export class ContainerToolchains {
	/** Per machine, by folder, ref and user (`#keyOf`). */
	readonly #entries = new Map<
		MachineId,
		Map<string, Promise<ContainerToolchain>>
	>();
	readonly #dockers = new Map<MachineId, Promise<string>>();
	readonly #delivery: ToolMachine["delivery"];
	readonly #dockerProgram: string;
	#onStarted: ((started: ContainerStarted) => void) | undefined;

	constructor(options: {
		readonly delivery: ToolMachine["delivery"];
		/** `docker`, or a path; resolved on each machine. */
		readonly docker?: string;
	}) {
		this.#delivery = options.delivery;
		this.#dockerProgram = options.docker ?? "docker";
	}

	static #keyOf(request: ContainerToolchainRequest): string {
		return [
			request.folder,
			JSON.stringify(request.attachment.ref),
			request.attachment.user ?? "",
		].join("\0");
	}

	#entryOf(
		request: ContainerToolchainRequest,
	): Promise<ContainerToolchain> | undefined {
		return this.#entries
			.get(request.machine.id)
			?.get(ContainerToolchains.#keyOf(request));
	}

	/**
	 * The toolchain for this attachment if one is open now and current;
	 * `undefined` otherwise. Nothing is started, reconnected or asked: for a
	 * look that must not open a container (`settings`, where a program is).
	 */
	async held(
		request: ContainerToolchainRequest,
	): Promise<ContainerToolchain | undefined> {
		const held = this.#entryOf(request);
		if (held === undefined) return undefined;
		const current = await held.catch(() => undefined);
		return current === undefined || current.superseded ? undefined : current;
	}

	/**
	 * Told each time opening a toolchain, or reconnecting one, ran `docker
	 * start` on its container, so the attachment can remember the id DevHub started
	 * (`startedId`, for `shutdownAction`). One listener: the app's.
	 */
	onStarted(listener: ((started: ContainerStarted) => void) | undefined): void {
		this.#onStarted = listener;
	}

	/**
	 * The toolchain for this attachment, found (and started) when there is
	 * none yet or its container was rebuilt; reconnected when it was told to
	 * ask again.
	 */
	async toolchainFor(
		request: ContainerToolchainRequest,
	): Promise<ContainerToolchain> {
		for (;;) {
			const held = this.#entryOf(request);
			if (held === undefined) break;
			const current = await held.catch(() => undefined);
			if (current === undefined || current.superseded) {
				this.#letGo(request, held);
				continue;
			}
			try {
				if (await current.reconnect())
					this.#started(request, current.containerId);
			} catch (failure: unknown) {
				if (!current.superseded) throw failure;
				this.#letGo(request, held);
				continue;
			}
			return current;
		}
		const pending = this.#open(request);
		const { id } = request.machine;
		this.#entries.set(
			id,
			(
				this.#entries.get(id) ?? new Map<string, Promise<ContainerToolchain>>()
			).set(ContainerToolchains.#keyOf(request), pending),
		);
		pending.catch(() => {
			this.#letGo(request, pending);
		});
		return pending;
	}

	/**
	 * `docker` on a machine, resolved as the toolchains resolve it (and held
	 * the same way): what lists containers before one is attached
	 * (`main/shell/containers.ts`).
	 */
	async docker(machine: ContainerMachine): Promise<DockerOnMachine> {
		return new DockerOnMachine(machine, await this.#docker(machine));
	}

	/** `request`'s toolchain is `gone`: let go of, unless another took its place. */
	#letGo(
		request: ContainerToolchainRequest,
		gone: Promise<ContainerToolchain>,
	): void {
		const its = this.#entries.get(request.machine.id);
		const key = ContainerToolchains.#keyOf(request);
		if (its?.get(key) === gone) its.delete(key);
	}

	/** Let go of every toolchain on a machine that is going away. */
	forgetMachine(id: MachineId): void {
		this.#entries.delete(id);
		this.#dockers.delete(id);
	}

	clear(): void {
		this.#entries.clear();
		this.#dockers.clear();
	}

	async #open(request: ContainerToolchainRequest): Promise<ContainerToolchain> {
		const docker = await this.docker(request.machine);
		const container = await locateContainer(
			docker,
			request.attachment.ref,
			request.folder,
		);
		const started = await startIfStopped(docker, container);
		if (started) this.#started(request, container.id);
		const mounts = await canonicalMounts(request.machine, container.mounts);
		return new ContainerToolchain({
			docker,
			folder: request.folder,
			attachment: request.attachment,
			container,
			started,
			paths: pathMapFromMounts(mounts),
			delivery: this.#delivery,
		});
	}

	#started(request: ContainerToolchainRequest, containerId: string): void {
		this.#onStarted?.({
			machine: request.machine.id,
			root: request.folder,
			ref: request.attachment.ref,
			containerId,
		});
	}

	/** `docker` on the machine, resolved as `git` is; asked again after a miss. */
	#docker(machine: ContainerMachine): Promise<string> {
		const held = this.#dockers.get(machine.id);
		if (held !== undefined) return held;
		const pending = (async () => {
			const resolved = await programOn(machine, this.#dockerProgram);
			if (resolved.kind === "unavailable") {
				throw portFailure("unavailable", {
					reason: runtimeUnavailable(resolved),
				});
			}
			return resolved.value;
		})();
		this.#dockers.set(machine.id, pending);
		pending.catch(() => {
			if (this.#dockers.get(machine.id) === pending) {
				this.#dockers.delete(machine.id);
			}
		});
		return pending;
	}
}
