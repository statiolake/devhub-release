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

import { Buffer } from "node:buffer";
import { posix } from "node:path";
import { activityCounters, COUNTER } from "../diagnostics/counters.js";
import { RollingTally } from "../diagnostics/rollingTally.js";
import {
	runtimeUnavailableMessage,
	type SettingsResolvedRuntimeWire,
} from "../../ipc/settings.js";
import type { ContainerAttachment, ContainerRef } from "../../model/domain.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken, portFailure } from "../terminal/ports.js";
import type { Pty } from "../terminal/pty.js";
import type { StreamLaunch } from "./byteStream.js";
import {
	mountsFromInspect,
	pathMapFromMounts,
	type ContainerMount,
	type PathMap,
} from "./pathMap.js";
import { shellQuote } from "./quote.js";
import {
	describeFailure,
	lastLine,
	PROBE_LIMITS,
	PROBE_TIMEOUT_MS,
	RemoteShellRuntime,
	remoteScript,
	SCRIPT_MARKER,
	type RemoteMachine,
} from "./remoteShellRuntime.js";
import {
	containerToolchainId,
	RuntimeFileError,
	type ExecRequest,
	type ExecResult,
	type Runtime,
	type RuntimeCadence,
	type TerminalLauncher,
	type ToolchainId,
	type ToolchainReading,
	type ToolchainRuntime,
} from "./runtime.js";
import type { HostTool, ToolDelivery } from "./toolDelivery.js";

const A_MINUTE = 60 * 1000;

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
	| "where"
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
			argv: [this.program, ...args],
			// Always given: locally `exec` adds nothing, and a docker without
			// HOME finds neither its config nor the person's context.
			env: await this.machine.environment(),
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

	/** For a sentence: `this Mac`, or the host. */
	get machineLabel(): string {
		return this.machine.where === ""
			? "this Mac"
			: this.machine.where.replace(/^ on /u, "");
	}
}

/** What stopped a `docker` command before the container ran anything. */
export interface DockerRefusal {
	readonly kind: "daemon" | "gone" | "stopped" | "paused";
	/** Docker's own last line. */
	readonly said: string;
}

/**
 * Whether a `docker` command's ending is Docker refusing rather than the
 * program in the container answering.
 *
 * Read from Docker's own words, because the exit code cannot say it:
 * `docker exec` exits 1 for a missing container, a stopped one and a daemon
 * that is not there (checked against Engine 29.9.3), and 1 is also what half
 * the commands DevHub runs return for ordinary reasons. So only a failure
 * that wrote nothing to stdout and whose last stderr line is one of Docker's
 * sentences counts: `Error response from daemon: …` for the container, and
 * the client's own for a daemon it could not reach (`failed to connect to the
 * docker API` since 29, `Cannot connect to the Docker daemon` before, `error
 * during connect` on a remote context).
 */
export function dockerRefusal(result: {
	readonly code: number | null;
	readonly stdout?: Buffer;
	readonly stderr: Buffer;
}): DockerRefusal | undefined {
	if (result.code === 0 || result.code === null) return undefined;
	if (result.stdout !== undefined && result.stdout.length > 0) return undefined;
	const said = lastLine(result.stderr.toString("utf8"));
	if (
		/^(failed to connect to the docker API|Cannot connect to the Docker daemon|error during connect)/iu.test(
			said,
		)
	) {
		return { kind: "daemon", said };
	}
	if (!said.startsWith("Error response from daemon:")) return undefined;
	if (/No such container/iu.test(said)) return { kind: "gone", said };
	if (/is not running/u.test(said)) return { kind: "stopped", said };
	if (/is paused/u.test(said)) return { kind: "paused", said };
	return undefined;
}

/** How a ref reads in a sentence. */
export function describeContainerRef(ref: ContainerRef): string {
	switch (ref.by) {
		case "name":
			return `the container ${ref.name}`;
		case "compose":
			return `the Compose service ${ref.project}/${ref.service}`;
		case "devcontainer":
			return `the dev container of ${ref.configFile}`;
	}
}

/**
 * `docker ps`'s filters for a ref (`container-workspaces.md`, "Finding it").
 * A dev container is the folder's: `devcontainer.local_folder` is the
 * Workspace's folder on the machine.
 */
export function containerFilters(
	ref: ContainerRef,
	folder: string,
): readonly string[] {
	switch (ref.by) {
		case "name":
			return ["--filter", `name=^/${ref.name}$`];
		case "compose":
			return [
				"--filter",
				`label=com.docker.compose.project=${ref.project}`,
				"--filter",
				`label=com.docker.compose.service=${ref.service}`,
			];
		case "devcontainer":
			return [
				"--filter",
				`label=devcontainer.local_folder=${folder}`,
				"--filter",
				`label=devcontainer.config_file=${ref.configFile}`,
			];
	}
}

/** The `--format` `listContainers` asks `docker ps` for. */
export const PS_FORMAT = "{{.ID}}\t{{.Names}}";

/** One row of `docker ps --format PS_FORMAT --no-trunc`. */
export interface ListedContainer {
	readonly id: string;
	readonly name: string;
}

export function parseContainerList(stdout: string): ListedContainer[] {
	return stdout
		.split("\n")
		.filter((line) => line.trim().length > 0)
		.map((line) => {
			const tab = line.indexOf("\t");
			if (tab === -1) {
				throw new Error(
					`docker ps answered a line DevHub cannot read: ${line}`,
				);
			}
			return { id: line.slice(0, tab), name: line.slice(tab + 1) };
		});
}

/** What DevHub reads of one `docker inspect --type container`. */
export interface InspectedContainer {
	/** The full id. */
	readonly id: string;
	/** Without Docker's leading `/`. */
	readonly name: string;
	readonly running: boolean;
	readonly paused: boolean;
	/** `State.Status`, for a sentence. */
	readonly status: string;
	/** `Config.User`; empty is the image's default, root. */
	readonly user: string;
	readonly labels: Readonly<Record<string, string>>;
	readonly mounts: readonly ContainerMount[];
}

function field(value: unknown, key: string): unknown {
	return typeof value === "object" && value !== null
		? (value as Record<string, unknown>)[key]
		: undefined;
}

/** One element of `docker inspect`'s array, read. */
export function parseInspectedContainer(value: unknown): InspectedContainer {
	const id = field(value, "Id");
	const name = field(value, "Name");
	const state = field(value, "State");
	const config = field(value, "Config");
	if (typeof id !== "string" || typeof name !== "string") {
		throw new Error("docker inspect answered a container with no Id or Name");
	}
	const labels: Record<string, string> = {};
	const rawLabels = field(config, "Labels");
	if (typeof rawLabels === "object" && rawLabels !== null) {
		for (const [key, label] of Object.entries(rawLabels)) {
			if (typeof label === "string") labels[key] = label;
		}
	}
	const user = field(config, "User");
	const status = field(state, "Status");
	return {
		id,
		name: name.replace(/^\//u, ""),
		running: field(state, "Running") === true,
		paused: field(state, "Paused") === true,
		status: typeof status === "string" ? status : "unknown",
		user: typeof user === "string" ? user : "",
		labels,
		mounts: mountsFromInspect(field(value, "Mounts") ?? null),
	};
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
			`the ${DEVCONTAINER_METADATA_LABEL} label is not JSON: ${describeFailure(failure)}`,
			{ cause: failure },
		);
	}
	const entries = Array.isArray(parsed) ? parsed : [parsed];
	let remoteUser: string | undefined;
	let containerUser: string | undefined;
	let shutdownAction: string | undefined;
	const remoteEnv: Record<string, string | null> = {};
	for (const entry of entries) {
		const remote = field(entry, "remoteUser");
		if (typeof remote === "string") remoteUser = remote;
		const container = field(entry, "containerUser");
		if (typeof container === "string") containerUser = container;
		const shutdown = field(entry, "shutdownAction");
		if (typeof shutdown === "string") shutdownAction = shutdown;
		const env = field(entry, "remoteEnv");
		if (typeof env === "object" && env !== null) {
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
			detail: `There is no ${describeContainerRef(ref).replace(/^the /u, "")} on ${docker.machineLabel}: it is gone. ${
				ref.by === "devcontainer"
					? "Build it with DevHub: Reopen in Container, choose another container, or detach it."
					: "Choose another container, or detach it."
			}`,
		});
	}
	return found;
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
	const listed = await docker.run([
		"ps",
		"--all",
		"--no-trunc",
		...containerFilters(ref, folder),
		"--format",
		PS_FORMAT,
	]);
	if (listed.code !== 0) throw dockerFailure(docker, listed);
	const found = parseContainerList(listed.stdout.toString("utf8"));
	const [only, second] = found;
	if (only === undefined) return undefined;
	if (second !== undefined) {
		throw portFailure("unavailable", {
			detail:
				`${capitalised(describeContainerRef(ref))} names ${String(found.length)} containers on ${docker.machineLabel}: ` +
				`${found.map((each) => `${each.name} (${each.id.slice(0, 12)})`).join(", ")}. ` +
				"DevHub attaches to one container; attach to one of them by name.",
		});
	}
	const inspected = await docker.run([
		"inspect",
		"--type",
		"container",
		only.id,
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
	if (!Array.isArray(parsed) || parsed.length !== 1) {
		throw new Error(
			`docker inspect on ${docker.machineLabel} answered ${Array.isArray(parsed) ? String(parsed.length) : "no"} containers for ${only.id}`,
		);
	}
	return parseInspectedContainer(parsed[0]);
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
	if (container.paused) {
		throw portFailure("unavailable", {
			detail: `The container ${container.name} on ${docker.machineLabel} is paused; unpause it (docker unpause ${container.name}) and DevHub will use it.`,
		});
	}
	if (container.running) return false;
	const started = await docker.run(["start", container.id], {
		deadline: OperationDeadline.in(START_TIMEOUT_MS),
	});
	if (started.code !== 0) {
		throw portFailure("unavailable", {
			detail: `DevHub could not start the container ${container.name} on ${docker.machineLabel} (it was ${container.status}): ${lastLine(started.stderr.toString("utf8"))}`,
		});
	}
	return true;
}

/** How long a `docker start` may take: a container's own entrypoint runs. */
const START_TIMEOUT_MS = 60_000;

/**
 * A `docker` command that failed, in Docker's words and naming the machine:
 * a daemon that did not answer, or anything else it said.
 */
function dockerFailure(docker: DockerOnMachine, result: ExecResult): Error {
	const refusal = dockerRefusal(result);
	const said = lastLine(result.stderr.toString("utf8"));
	if (refusal?.kind === "daemon") {
		return portFailure("unavailable", {
			detail: `Docker on ${docker.machineLabel} is not answering: ${refusal.said}`,
		});
	}
	return portFailure("failed", {
		detail: `docker on ${docker.machineLabel} failed (exit ${String(result.code)}): ${said}`,
	});
}

function capitalised(sentence: string): string {
	return sentence.charAt(0).toUpperCase() + sentence.slice(1);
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
				if (failure instanceof RuntimeFileError && failure.code === "ENOENT") {
					return mount;
				}
				console.warn(
					`[devhub] ${machine.id}: the mount source ${mount.source} could not be resolved (${describeFailure(failure)}); mapping it as Docker spells it`,
				);
				return mount;
			}
		}),
	);
}

export interface ContainerToolchainOptions {
	readonly docker: DockerOnMachine;
	readonly ref: ContainerRef;
	/** The Workspace's folder on the machine. */
	readonly folder: string;
	readonly attachment: ContainerAttachment;
	readonly container: InspectedContainer;
	/** Whether finding it ran `docker start`. */
	readonly started: boolean;
	readonly paths: PathMap;
	/** Where each delivered tool comes from: the profile's (`registry.ts`). */
	readonly delivery: (tool: HostTool) => ToolDelivery;
}

/**
 * One container's toolchain, bound to one Docker id. See the file comment.
 */
export class ContainerToolchain
	extends RemoteShellRuntime
	implements ToolchainRuntime
{
	readonly id: ToolchainId;
	readonly where: string;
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
	readonly #delivery: (tool: HostTool) => ToolDelivery;
	readonly #recentExecs = new RollingTally(A_MINUTE);
	#connected = true;
	/** Set once another id is found for the ref: everything here refuses. */
	#superseded: Error | undefined;
	/** Set by a wake or a container gone from under a command: ask again first. */
	#recheck = false;
	#checking: Promise<void> | undefined;

	constructor(options: ContainerToolchainOptions) {
		super();
		this.#docker = options.docker;
		this.#ref = options.ref;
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
		this.where = ` in the container ${options.container.name}${options.docker.machine.where}`;
	}

	protected override get machineName(): string {
		return `the container ${this.containerName}${this.#docker.machine.where}`;
	}

	get cadence(): RuntimeCadence {
		return this.#docker.machine.cadence;
	}

	/** Whether another container now answers to this one's ref. */
	get superseded(): boolean {
		return this.#superseded !== undefined;
	}

	/**
	 * The Mac woke up: the container may have been stopped, removed or
	 * rebuilt meanwhile, so the next command asks which it is first.
	 */
	resumed(): void {
		this.#recheck = true;
	}

	/**
	 * A reconnect, as opening the Workspace makes one: asked again when
	 * something said to, and started when it is stopped. Rejects, as every
	 * later call will, when the ref now names another container.
	 */
	async reconnect(): Promise<void> {
		if (this.#superseded !== undefined) throw this.#superseded;
		if (!this.#recheck) return;
		await this.#check(true);
	}

	reading(): ToolchainReading {
		const machine = this.#docker.machine.reading();
		return {
			id: this.id,
			connected: this.#connected && this.#superseded === undefined,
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
		await this.#bound();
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
			this.#connected = false;
			this.lastFailure = describeFailure(failure);
			throw failure;
		}
		const refused = this.#refusal(result);
		if (refused !== undefined) throw refused;
		this.#connected = true;
		if (result.code === 127) {
			const stderr = result.stderr.toString("utf8");
			if (stderr.includes(SCRIPT_MARKER)) {
				throw portFailure("unavailable", { detail: lastLine(stderr) });
			}
		}
		return result;
	}

	/**
	 * `docker exec -i` of the script, as the machine launches a long-lived
	 * command: on a host that is `ssh -T` and then this. The base class's
	 * `spawnStream` hands it the request's ends (`streamEnds`), so a duplex
	 * stream or a link rides it unchanged.
	 */
	protected override async streamLaunch(script: string): Promise<StreamLaunch> {
		await this.#bound();
		activityCounters.record(COUNTER.process(`${this.id}/stream`));
		const launch = await this.#docker.launch(this.#execArgs(script));
		return {
			...launch,
			refusal: (end) =>
				launch.refusal?.(end) ??
				this.#refusal({ code: end.code, stderr: end.stderr }),
		};
	}

	/**
	 * A file written as `writeFile` writes one here: a new file gets `mode`,
	 * an existing one keeps its own (and its owner), since a container file
	 * (`/etc/hosts`) is the container's and not DevHub's to re-permission.
	 */
	override async writeTextFile(
		path: string,
		text: string,
		mode: number,
	): Promise<void> {
		const quoted = shellQuote(path);
		const result = await this.sh(
			[
				`if [ -e ${quoted} ]; then exec cat > ${quoted}; fi`,
				`: > ${quoted} && chmod ${mode.toString(8).padStart(4, "0")} ${quoted} && exec cat > ${quoted}`,
			].join("\n"),
			{ stdin: Buffer.from(text, "utf8") },
		);
		if (result.code !== 0) throw this.fileError(path, result);
	}

	/** Nothing opens a terminal in a toolchain: the container terminal is the machine's tmux running `docker exec -it`. */
	spawnPty(): Pty {
		throw new Error(
			`DevHub opens no pseudo-terminal${this.where}: a container terminal is a tmux window on the machine`,
		);
	}

	/** No `devhub` command is installed in a container. */
	override terminalLauncher(): Promise<TerminalLauncher> {
		return Promise.reject(
			new Error(`DevHub installs no devhub command${this.where}`),
		);
	}

	protected override publishControlSocket(): Promise<{
		readonly unreachable: string | undefined;
	}> {
		return Promise.reject(
			new Error(`DevHub publishes no control socket${this.where}`),
		);
	}

	#execArgs(script: string): readonly string[] {
		return [
			"exec",
			"-i",
			...(this.user === undefined ? [] : ["-u", this.user]),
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
	#refusal(result: {
		readonly code: number | null;
		readonly stdout?: Buffer;
		readonly stderr: Buffer;
	}): Error | undefined {
		const refusal = dockerRefusal(result);
		if (refusal === undefined) return undefined;
		this.#connected = false;
		this.lastFailure = refusal.said;
		const on = this.#docker.machineLabel;
		switch (refusal.kind) {
			case "daemon":
				return portFailure("unavailable", {
					detail: `Docker on ${on} is not answering: ${refusal.said}`,
				});
			case "gone":
				this.#recheck = true;
				return portFailure("unavailable", {
					detail: `The container ${this.containerName} on ${on} is gone: ${refusal.said}`,
				});
			case "stopped":
				this.#recheck = true;
				return portFailure("unavailable", {
					detail: `The container ${this.containerName} on ${on} has stopped: ${refusal.said}`,
				});
			case "paused":
				return portFailure("unavailable", {
					detail: `The container ${this.containerName} on ${on} is paused: ${refusal.said}`,
				});
		}
	}

	/** Every command's first step: refuse when superseded, ask again when told to. */
	async #bound(): Promise<void> {
		if (this.#superseded !== undefined) throw this.#superseded;
		if (!this.#recheck) return;
		await this.#check(false);
	}

	/**
	 * Which container the ref names now. Another id supersedes this one, and
	 * this call throws with it: the command that noticed must not run in a
	 * filesystem that is not the one DevHub delivered into. The same id is
	 * this one still, started when `start` says a reconnect is under way.
	 */
	#check(start: boolean): Promise<void> {
		const checking = (this.#checking ??= (async () => {
			const found = await locateContainer(
				this.#docker,
				this.#ref,
				this.#folder,
			);
			if (found.id !== this.containerId) {
				this.#superseded = portFailure("unavailable", {
					detail:
						`${capitalised(describeContainerRef(this.#ref))} on ${this.#docker.machineLabel} is a new container now ` +
						`(${found.id.slice(0, 12)}, was ${this.containerId.slice(0, 12)}): nothing more runs in the old one, ` +
						"and DevHub delivers into the new one afresh.",
				});
				this.#connected = false;
				throw this.#superseded;
			}
			if (start) await startIfStopped(this.#docker, found);
			else if (!found.running || found.paused) {
				throw portFailure("unavailable", {
					detail: `The container ${this.containerName} on ${this.#docker.machineLabel} is ${found.status}.`,
				});
			}
			this.#recheck = false;
			this.#connected = true;
		})().finally(() => {
			this.#checking = undefined;
		}));
		return checking;
	}
}

/** A container `ContainerToolchains` started while opening its toolchain. */
export interface ContainerStarted {
	/** The machine's `RuntimeId`. */
	readonly machine: string;
	readonly folder: string;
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
	readonly #entries = new Map<string, Promise<ContainerToolchain>>();
	readonly #dockers = new Map<string, Promise<string>>();
	readonly #delivery: (tool: HostTool) => ToolDelivery;
	readonly #dockerProgram: string;
	#onStarted: ((started: ContainerStarted) => void) | undefined;

	constructor(options: {
		readonly delivery: (tool: HostTool) => ToolDelivery;
		/** `docker`, or a path; resolved on each machine. */
		readonly docker?: string;
	}) {
		this.#delivery = options.delivery;
		this.#dockerProgram = options.docker ?? "docker";
	}

	/**
	 * Told each time opening a toolchain ran `docker start` on its
	 * container, so the attachment can remember the id DevHub started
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
		const key = [
			request.machine.id,
			request.folder,
			JSON.stringify(request.attachment.ref),
			request.attachment.user ?? "",
		].join("\0");
		for (;;) {
			const held = this.#entries.get(key);
			if (held === undefined) break;
			const current = await held.catch(() => undefined);
			if (current === undefined || current.superseded) {
				if (this.#entries.get(key) === held) this.#entries.delete(key);
				continue;
			}
			try {
				await current.reconnect();
			} catch (failure: unknown) {
				if (!current.superseded) throw failure;
				if (this.#entries.get(key) === held) this.#entries.delete(key);
				continue;
			}
			return current;
		}
		const pending = this.#open(request);
		this.#entries.set(key, pending);
		pending.catch(() => {
			if (this.#entries.get(key) === pending) this.#entries.delete(key);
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

	/** Let go of every toolchain on a machine that is going away. */
	forgetMachine(id: string): void {
		const prefix = `${id}\0`;
		for (const key of [...this.#entries.keys()]) {
			if (key.startsWith(prefix)) this.#entries.delete(key);
		}
		this.#dockers.delete(id);
	}

	clear(): void {
		this.#entries.clear();
		this.#dockers.clear();
	}

	async #open(request: ContainerToolchainRequest): Promise<ContainerToolchain> {
		const docker = new DockerOnMachine(
			request.machine,
			await this.#docker(request.machine),
		);
		const container = await locateContainer(
			docker,
			request.attachment.ref,
			request.folder,
		);
		const started = await startIfStopped(docker, container);
		if (started) {
			this.#onStarted?.({
				machine: request.machine.id,
				folder: request.folder,
				ref: request.attachment.ref,
				containerId: container.id,
			});
		}
		const mounts = await canonicalMounts(request.machine, container.mounts);
		return new ContainerToolchain({
			docker,
			ref: request.attachment.ref,
			folder: request.folder,
			attachment: request.attachment,
			container,
			started,
			paths: pathMapFromMounts(mounts),
			delivery: this.#delivery,
		});
	}

	/** `docker` on the machine, resolved as `git` is; asked again after a miss. */
	#docker(machine: ContainerMachine): Promise<string> {
		const held = this.#dockers.get(machine.id);
		if (held !== undefined) return held;
		const pending = (async () => {
			const searchPath = (await machine.environment())["PATH"] ?? "";
			const resolved: SettingsResolvedRuntimeWire =
				await machine.resolveProgram(this.#dockerProgram, searchPath);
			if (resolved.kind === "unavailable") {
				throw portFailure("unavailable", {
					detail: runtimeUnavailableMessage(resolved),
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
