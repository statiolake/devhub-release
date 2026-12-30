/**
 * A container as its Workspace's toolchain (`docs/container-workspaces.md`,
 * "The toolchain runtime"): a `RemoteShellRuntime` whose transport is `docker
 * exec`, run through the machine's own runtime.
 */

import { asUser } from "../terminal/containerTerminal.js";
import { isMissing } from "../../model/isMissing.js";
import { endedAs, succeeded } from "../../model/endedWords.js";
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
import { pathMapFromMounts, type PathMap, isBind } from "./pathMap.js";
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

export const DEVCONTAINER_METADATA_LABEL = "devcontainer.metadata";

/** The machine a container runs on, as much of its runtime as a container needs. */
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

export class DockerOnMachine {
	constructor(
		readonly machine: ContainerMachine,
		/** The program, as the machine resolved it. */
		readonly program: string,
	) {}

	async run(
		args: readonly string[],
		extra: Partial<
			Pick<ExecRequest, "stdin" | "deadline" | "cancel" | "limits" | "onOutput">
		> = {},
	): Promise<ExecResult> {
		return this.machine.exec({
			// No env is the machine's own: a docker without HOME finds neither its
			// config nor the person's context.
			argv: [this.program, ...args],
			stdin: extra.stdin,
			deadline: extra.deadline ?? OperationDeadline.in(PROBE_TIMEOUT_MS),
			cancel: extra.cancel ?? new CancellationToken(),
			limits: extra.limits ?? PROBE_LIMITS,
			onOutput: extra.onOutput,
		});
	}

	launch(args: readonly string[]): Promise<StreamLaunch> {
		return this.machine.commandLaunch([this.program, ...args]);
	}

	machineShown(after: string): string {
		return machineCalled(this.machine.names, after);
	}

	containerShown(name: string): string {
		return `${this.machineShown("の")}${containerCalled(name)}`;
	}

	/** For a log and whoever asked. */
	get machineLabel(): string {
		return this.machine.names.host ?? "this machine";
	}
}

type DockerEnd = Pick<ExecResult, "code" | "stderr"> &
	Partial<Pick<ExecResult, "stdout">>;

/** By the rule an extension reads a finished `docker` by (`std/docker`). */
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

/** Short, as the Editor marks a container file with it (`api:`). */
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

const DEVCONTAINER_FOLDER_LABEL = "devcontainer.local_folder";
const DEVCONTAINER_CONFIG_LABEL = "devcontainer.config_file";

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
 * The one that survives most first. Whether another container has the same
 * labels is not looked at.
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

export interface DevContainerMetadata {
	readonly remoteUser?: string;
	readonly containerUser?: string;
	/** As it is written: `shutdownActionOf` checks it. */
	readonly shutdownAction?: string;
	/** `null` unsets the variable, as the spec has it. */
	readonly remoteEnv: Readonly<Record<string, string | null>>;
}

/**
 * The definition and its features, merged, as a JSON array whose later entries
 * win (an object alone is one entry). Why this is read and not the definition:
 * `docs/container-workspaces.md`, "The user".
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
 * `${containerEnv:NAME}` and `${containerEnv:NAME:default}` are read from the
 * login environment itself. Others (`${localEnv:…}`) were the CLI's to
 * substitute when it built the label, and are left as written.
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

export function containerUser(
	attachment: ContainerAttachment,
	metadata: DevContainerMetadata | undefined,
): string | undefined {
	return attachment.user ?? metadata?.remoteUser ?? metadata?.containerUser;
}

const CHOOSE_ANOTHER = `「${commandTitle("attach_container")}」で別のコンテナを選ぶか、「${commandTitle("detach_container")}」で外してください。`;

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

/** With `filters`, stopped containers too. */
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
	if (!succeeded(listed)) throw dockerFailure(docker, listed);
	return parsePs(listed.stdout.toString("utf8"));
}

/** `locateContainer`, with none an answer rather than a refusal. */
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
	if (!succeeded(inspected)) throw dockerFailure(docker, inspected);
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

/** True when it ran `docker start`. A paused container is refused. */
export async function startIfStopped(
	docker: DockerOnMachine,
	container: InspectedContainer,
): Promise<boolean> {
	if (container.paused) throw notRunning(docker, container.name, container);
	if (container.running) return false;
	const started = await docker.run(["start", container.id], {
		deadline: OperationDeadline.in(START_TIMEOUT_MS),
	});
	if (!succeeded(started)) {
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

/** A container's own entrypoint runs in it. */
const START_TIMEOUT_MS = 60_000;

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

function dockerSilent(docker: DockerOnMachine, said: string): PortFailure {
	return portFailure("unavailable", {
		reason: {
			message: `Docker on ${docker.machineLabel} is not answering: ${said}`,
			shown: `${docker.machineShown("の")} Docker が応答しません（docker: ${said}）。Docker を起動してから、もう一度試してください。`,
		},
	});
}

/**
 * Each bind's `Source` made canonical (`docs/container-workspaces.md`, "Path
 * mapping"). Docker cleans one of `.` and `..` but keeps its symlinks (checked
 * against Engine 29.9.3 on Linux: a `-v` through a symlink is inspected as the
 * symlink). One that is no longer on the machine keeps Docker's spelling:
 * nothing on the machine is under it to be mapped.
 */
export async function canonicalMounts(
	machine: Pick<ContainerMachine, "realpath" | "id">,
	mounts: readonly ContainerMount[],
): Promise<ContainerMount[]> {
	return Promise.all(
		mounts.map(async (mount) => {
			if (!isBind(mount)) return mount;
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
	readonly started: boolean;
	readonly paths: PathMap;
	readonly delivery: ToolMachine["delivery"];
}

type ContainerStanding =
	/** The last command reached it. */
	| { readonly at: "up" }
	/** Docker refused the last command, or did not answer: the next one tries. */
	| { readonly at: "refusing" }
	/**
	 * Which container the ref names now is not known
	 * (`docs/container-workspaces.md`, "Stopped, gone, no daemon").
	 */
	| { readonly at: "unsure" }
	/** The ref names another container now: nothing more runs in this one. */
	| { readonly at: "rebuilt"; readonly failure: PortFailure };

export class ContainerToolchain
	extends RemoteShellRuntime
	implements ToolchainRuntime
{
	readonly id: ToolchainId;
	readonly names: MachineNames;
	override readonly paths: PathMap;
	readonly containerId: string;
	readonly containerName: string;
	/** Absent: Docker's default, the image's `Config.User`. */
	readonly user: string | undefined;
	/** DevHub ran `docker start` to have it. */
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

	get superseded(): boolean {
		return this.#standing.at === "rebuilt";
	}

	/**
	 * While it is not known which container it is, only asking settles it
	 * (`found`), whatever a command that was already out comes back with.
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

	resumed(): void {
		this.#moves("unsure");
	}

	/**
	 * As opening the Workspace makes one: a stopped container is started, and the
	 * answer is whether it was. Rejects, as every later call will, when the ref
	 * names another container now.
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
	 * Every command's first step. `start`: a reconnect; the answer is
	 * `reconnect`'s.
	 */
	async #bound(start: boolean): Promise<boolean> {
		if (this.#standing.at === "rebuilt") throw this.#standing.failure;
		return this.#standing.at === "unsure" && (await this.#check(start));
	}

	/**
	 * When the ref names another container now, this call throws too: the command
	 * that noticed must not run in a filesystem that is not the one DevHub
	 * delivered into.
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

	/** One look at a time, whoever asks. */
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

export interface ContainerStarted extends MachineFolder {
	readonly ref: ContainerRef;
	readonly containerId: string;
}

export interface ContainerToolchainRequest {
	readonly machine: ContainerMachine;
	/** The Workspace's folder on the machine. */
	readonly folder: string;
	readonly attachment: ContainerAttachment;
}

/** Each is made on first use, and again once its container was rebuilt. */
export class ContainerToolchains {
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
	 * `undefined` when none is open now and current. Nothing is started,
	 * reconnected or asked: for a look that must not open a container (`settings`,
	 * where a program is).
	 */
	async held(
		request: ContainerToolchainRequest,
	): Promise<ContainerToolchain | undefined> {
		return ContainerToolchains.#standing(this.#entryOf(request));
	}

	/** `undefined` when its opening failed or another container took its place. */
	static async #standing(
		entry: Promise<ContainerToolchain> | undefined,
	): Promise<ContainerToolchain | undefined> {
		const current = await entry?.catch(() => undefined);
		return current?.superseded === true ? undefined : current;
	}

	/**
	 * Told when opening a toolchain, or reconnecting one, ran `docker start`, for
	 * the attachment's `startedId`. One listener: the app's.
	 */
	onStarted(listener: ((started: ContainerStarted) => void) | undefined): void {
		this.#onStarted = listener;
	}

	async toolchainFor(
		request: ContainerToolchainRequest,
	): Promise<ContainerToolchain> {
		for (;;) {
			const held = this.#entryOf(request);
			if (held === undefined) break;
			const current = await ContainerToolchains.#standing(held);
			if (current === undefined) {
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

	async docker(machine: ContainerMachine): Promise<DockerOnMachine> {
		return new DockerOnMachine(machine, await this.#docker(machine));
	}

	/** Unless another took its place. */
	#letGo(
		request: ContainerToolchainRequest,
		gone: Promise<ContainerToolchain>,
	): void {
		const its = this.#entries.get(request.machine.id);
		const key = ContainerToolchains.#keyOf(request);
		if (its?.get(key) === gone) its.delete(key);
	}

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

	/** Asked again after a miss. */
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
