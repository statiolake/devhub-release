/**
 * A folder's dev container (`docs/container-workspaces.md`, "Attaching and
 * creating"): `Reopen in Container` from a `devcontainer.json`, and the
 * `shutdownAction` of one DevHub started.
 *
 * DevHub does not reimplement the spec. The person's `@devcontainers/cli` on
 * the Workspace's machine (resolved as `git` and `docker` are, and run in the
 * machine's login environment) builds and creates; DevHub finds the container
 * it made by its labels, `devcontainer.local_folder` (the folder) and
 * `devcontainer.config_file` (the definition), and attaches it by that ref,
 * never by its id, which a rebuild changes.
 *
 * - **Only an explicit act builds.** A container found is started if it is
 *   stopped; `devcontainer up` runs only when there is none, and only after
 *   the person said yes (`confirmBuild`), since it may pull and build for
 *   minutes. One `up` per dev container at a time: two would each create a
 *   container with the same labels, which `locateContainer` then refuses.
 * - **A build has a log file** (`buildLog.ts`), named when a bring-up fails.
 * - **A linked worktree** gets its repository's `.git` mounted
 *   (`worktreeMount.ts`), so git works for a toolchain that runs it.
 * - **`shutdownAction`** applies only to a container DevHub started
 *   (`ContainerAttachment.startedId`), and only while that same container
 *   runs: one found running, or rebuilt since by somebody else, is left alone.
 */

import { Buffer } from "node:buffer";
import { posix } from "node:path";
import {
	runtimeUnavailableMessage,
	type SettingsResolvedRuntimeWire,
} from "../../ipc/settings.js";
import type { ContainerAttachment, ContainerRef } from "../../model/domain.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken, portFailure } from "../terminal/ports.js";
import { BuildLogFile } from "./buildLog.js";
import {
	devContainerMetadata,
	findContainer,
	locateContainer,
	startIfStopped,
	type DockerOnMachine,
} from "./container.js";
import type { InspectedContainer } from "./dockerJson.js";
import { describeFailure, lastLine } from "./remoteShellRuntime.js";
import type { ExecLimits, ExecResult, Runtime } from "./runtime.js";
import {
	configArguments,
	containerLayout,
	mainCheckout,
	parseJsonc,
	parseRevParse,
	planWorkspace,
	planWorktreeMount,
	upArguments,
	writeWorktreeFiles,
	type ContainerLayout,
	type WorktreeMount,
} from "./worktreeMount.js";

/**
 * The machine a dev container is built on, as much of its runtime as that
 * needs: the CLI and git are run there, and the folder's files read there.
 */
export type DevContainerMachine = Pick<
	Runtime,
	| "id"
	| "where"
	| "environment"
	| "exec"
	| "resolveProgram"
	| "stat"
	| "readdir"
	| "readTextFile"
	| "writeTextFile"
>;

/**
 * The two names a default definition may have, in the order the CLI looks
 * for them when it is told none.
 */
export const DEV_CONTAINER_CONFIGS = [
	".devcontainer/devcontainer.json",
	".devcontainer.json",
] as const;

/**
 * Every definition a folder has, in the order the spec lists them: the two
 * default names, then `.devcontainer/<name>/devcontainer.json`, one level
 * deep, by name. Asked every time: a definition written since is one that
 * can be opened now.
 */
export async function devContainerConfigsIn(
	files: Pick<Runtime, "stat" | "readdir">,
	folder: string,
): Promise<string[]> {
	const found: string[] = [];
	for (const candidate of DEV_CONTAINER_CONFIGS) {
		const path = posix.join(folder, candidate);
		if ((await files.stat(path)) === "file") found.push(path);
	}
	const directory = posix.join(folder, ".devcontainer");
	if ((await files.stat(directory)) !== "directory") return found;
	const named = (await files.readdir(directory))
		.filter((entry) => entry.directory)
		.map((entry) => entry.name)
		.sort();
	for (const name of named) {
		const path = posix.join(directory, name, "devcontainer.json");
		if ((await files.stat(path)) === "file") found.push(path);
	}
	return found;
}

/** The spec's `shutdownAction`. */
export type ShutdownAction = "none" | "stopContainer" | "stopCompose";

/** The Compose project label, which `stopCompose` stops. */
const COMPOSE_PROJECT = "com.docker.compose.project";

/**
 * What the container's definition says to do with it when the Workspace
 * closes, from the `devcontainer.metadata` label the CLI wrote (the
 * definition and its features merged, later entries winning; checked in
 * `@devcontainers/cli` 0.91.0, whose metadata carries `shutdownAction`). The
 * spec's default is `stopCompose` for a Compose definition and
 * `stopContainer` otherwise. A container with no dev container metadata has
 * no definition to say so, and is left alone (`none`).
 */
export function shutdownActionOf(
	container: Pick<InspectedContainer, "labels" | "name">,
): ShutdownAction {
	const metadata = devContainerMetadata(container.labels);
	if (metadata === undefined) return "none";
	const stated = metadata.shutdownAction;
	if (stated === undefined) {
		return container.labels[COMPOSE_PROJECT] === undefined
			? "stopContainer"
			: "stopCompose";
	}
	if (
		stated === "none" ||
		stated === "stopContainer" ||
		stated === "stopCompose"
	) {
		return stated;
	}
	throw new Error(
		`The definition of the container ${container.name} says shutdownAction ${JSON.stringify(stated)}, which is not none, stopContainer or stopCompose.`,
	);
}

/** What `Reopen in Container` is asked. */
export interface ReopenRequest {
	readonly machine: DevContainerMachine;
	readonly docker: DockerOnMachine;
	/** The Workspace's folder on the machine. */
	readonly folder: string;
	/** The definition, absolute, on the machine. */
	readonly configFile: string;
	/** Where this dev container's build log goes, on this Mac. */
	readonly logPath: string;
	/** The Workspace's attachment now, for the `startedId` it carries. */
	readonly current: ContainerAttachment | undefined;
	/**
	 * Asked when there is no container, before anything is built: `true`
	 * builds it.
	 */
	readonly confirmBuild: (build: {
		readonly command: string;
		readonly logPath: string;
	}) => Promise<boolean>;
	/** Told when a build begins, and when it ends however it ends. */
	readonly onBuild?: (building: boolean) => void;
	/** The CLI's name or path, resolved on the machine; `devcontainer`. */
	readonly cli?: string;
}

/** What `Reopen in Container` came to. */
export type ReopenOutcome =
	| {
			readonly kind: "attach";
			readonly ref: ContainerRef;
			/** The container DevHub started (or built), for `shutdownAction`. */
			readonly startedId: string | undefined;
			readonly how: "found" | "started" | "built";
	  }
	| { readonly kind: "declined" };

/**
 * `Reopen in Container`: the folder's dev container for this definition,
 * found by its labels and started when stopped, or built by `devcontainer
 * up` after the person said yes. The ref it answers is attached by the
 * caller, through `verifiedAttachment`, like any other.
 */
export async function reopenInContainer(
	request: ReopenRequest,
): Promise<ReopenOutcome> {
	const ref: ContainerRef = {
		by: "devcontainer",
		configFile: request.configFile,
	};
	const found = await findContainer(request.docker, ref, request.folder);
	if (found !== undefined) {
		const started = await startIfStopped(request.docker, found);
		// A container DevHub started before (and still the same one) stays
		// DevHub's to stop; one found running is not.
		const kept =
			request.current?.ref.by === "devcontainer" &&
			request.current.ref.configFile === request.configFile &&
			request.current.startedId === found.id;
		return {
			kind: "attach",
			ref,
			startedId: started || kept ? found.id : undefined,
			how: started ? "started" : "found",
		};
	}
	const cli = await resolveCli(request.machine, request.cli ?? "devcontainer");
	const command = upCommandLine(request);
	if (!(await request.confirmBuild({ command, logPath: request.logPath }))) {
		return { kind: "declined" };
	}
	const key = [request.machine.id, request.folder, request.configFile].join(
		"\0",
	);
	let bringing = BRINGING_UP.get(key);
	if (bringing === undefined) {
		const pending = bringUp(request, cli);
		bringing = pending;
		BRINGING_UP.set(key, pending);
		const done = (): void => {
			if (BRINGING_UP.get(key) === pending) BRINGING_UP.delete(key);
		};
		pending.then(done, done);
	}
	const containerId = await bringing;
	// The labels must name what `up` made: the CLI can also adopt an older
	// container by its folder label alone, which DevHub would not find again.
	const located = await locateContainer(request.docker, ref, request.folder);
	if (located.id !== containerId) {
		throw portFailure("failed", {
			detail: `devcontainer up answered the container ${containerId.slice(0, 12)}, but the dev container labels of ${request.configFile} name ${located.name} (${located.id.slice(0, 12)}) on ${request.docker.machineLabel}. Its build log: ${request.logPath}`,
		});
	}
	return { kind: "attach", ref, startedId: containerId, how: "built" };
}

/** One `devcontainer up` per dev container at a time; later callers join it. */
const BRINGING_UP = new Map<string, Promise<string>>();

/** How long `devcontainer up` is given: an image pull plus post-create. */
const UP_TIMEOUT_MS = 10 * 60 * 1000;
/** How long `read-configuration` is given: a Node start and a file read. */
const READ_CONFIGURATION_TIMEOUT_MS = 60 * 1000;
/** `docker stop` waits ten seconds for a container before it kills it. */
const STOP_TIMEOUT_MS = 60 * 1000;

/** The CLI's output: its log on stderr (kept whole in the log file). */
const CLI_LIMITS: ExecLimits = {
	stdoutBytes: 4 * 1024 * 1024,
	stderrBytes: 64 * 1024,
	overflow: { kind: "truncate" },
};

/** The command a person would run, spelled for the question and the log. */
function upCommandLine(request: ReopenRequest): string {
	return `devcontainer up --workspace-folder ${request.folder} --config ${request.configFile}${request.machine.where}`;
}

/** The person's `devcontainer` on the machine, resolved as `git` is. */
async function resolveCli(
	machine: DevContainerMachine,
	program: string,
): Promise<string> {
	const searchPath = (await machine.environment())["PATH"] ?? "";
	const resolved: SettingsResolvedRuntimeWire = await machine.resolveProgram(
		program,
		searchPath,
	);
	if (resolved.kind === "unavailable") {
		throw portFailure("unavailable", {
			detail: `${runtimeUnavailableMessage(resolved)} DevHub builds a dev container with the Dev Containers CLI: install it on the machine (npm install -g @devcontainers/cli).`,
		});
	}
	return resolved.value;
}

/** `devcontainer up`, its log written as it goes; the container id it made. */
async function bringUp(request: ReopenRequest, cli: string): Promise<string> {
	request.onBuild?.(true);
	try {
		const env = await request.machine.environment();
		const run = (
			args: readonly string[],
			options: {
				readonly timeoutMs: number;
				readonly onOutput?: (chunk: Buffer) => void;
			},
		): Promise<ExecResult> =>
			request.machine.exec({
				argv: [cli, ...args],
				env,
				deadline: OperationDeadline.in(options.timeoutMs),
				cancel: new CancellationToken(),
				limits: CLI_LIMITS,
				onOutput: options.onOutput,
			});
		const common = [
			"--workspace-folder",
			request.folder,
			"--config",
			request.configFile,
			// The docker DevHub resolved, so the CLI and DevHub ask one daemon.
			"--docker-path",
			request.docker.program,
		];
		// Asked again for every `up`: the definition may have changed.
		const planned = await worktreePlan(request, (args) =>
			run(args, { timeoutMs: READ_CONFIGURATION_TIMEOUT_MS }),
		);
		const writing = await writeWorktreeFiles(request.machine, planned.mount);
		const mount = writing.mount;
		const notes = [
			...planned.notes,
			...(writing.unwritten === undefined ? [] : [writing.unwritten]),
		];
		const extra = [...configArguments(mount), ...upArguments(mount)];
		const log = BuildLogFile.begin(
			request.logPath,
			`${[cli, "up", ...common, ...extra].join(" ")}${request.machine.where}`,
		);
		for (const note of notes) log.write(`DevHub: ${note}\n`);
		let result: ExecResult;
		try {
			result = await run(["up", ...common, ...extra], {
				timeoutMs: UP_TIMEOUT_MS,
				onOutput: (chunk) => {
					log.write(chunk);
				},
			});
		} catch (failure: unknown) {
			log.end(`DevHub could not run it: ${describeFailure(failure)}`);
			throw failure;
		}
		log.end(
			result.code === 0
				? "exited 0"
				: `exited ${result.code === null ? `on ${result.signal ?? "a signal"}` : String(result.code)}`,
		);
		const stdout = result.stdout.toString("utf8");
		const outcome = parseUpOutcome(stdout);
		if (outcome === undefined) {
			throw portFailure("failed", {
				detail: `devcontainer up on ${request.docker.machineLabel} did not answer with an outcome DevHub understands: ${describeCliFailure(result, stdout)}. Its build log: ${request.logPath}`,
			});
		}
		if (outcome.outcome !== "success") {
			throw portFailure("failed", {
				detail: `The dev container of ${request.configFile} could not be built: ${outcome.message} Its build log: ${request.logPath}`,
			});
		}
		return outcome.containerId;
	} finally {
		request.onBuild?.(false);
	}
}

/**
 * What git needs mounted for the folder to be a repository in the container
 * (`worktreeMount.ts`), and what the log should say about it. Never a
 * failure of the build: a question here that cannot be answered means the
 * container is built without the mounts, and the log says why.
 */
async function worktreePlan(
	request: ReopenRequest,
	cli: (args: readonly string[]) => Promise<ExecResult>,
): Promise<{
	readonly mount: WorktreeMount;
	readonly notes: readonly string[];
}> {
	const { machine, folder, configFile } = request;
	const none = (note?: string) => ({
		mount: { kind: "none" } as const,
		notes: note === undefined ? [] : [note],
	});
	const env = await machine.environment();
	const git = await machine.resolveProgram("git", env["PATH"] ?? "");
	if (git.kind === "unavailable") {
		return none(
			`git is not on ${request.docker.machineLabel}'s PATH, so DevHub could not tell whether ${folder} is a git worktree, and mounts nothing for git.`,
		);
	}
	const revParse = await machine.exec({
		argv: [
			git.value,
			"-C",
			folder,
			"rev-parse",
			"--path-format=absolute",
			"--show-toplevel",
			"--git-dir",
			"--git-common-dir",
		],
		env,
		deadline: OperationDeadline.in(READ_CONFIGURATION_TIMEOUT_MS),
		cancel: new CancellationToken(),
		limits: CLI_LIMITS,
	});
	// Not a repository: nothing to mount, and nothing to say.
	if (revParse.code !== 0) return none();
	const facts = parseRevParse(revParse.stdout.toString("utf8"));
	// The main checkout: no `read-configuration`, which is a Node start.
	if (facts === undefined || facts.gitDir === facts.commonDir) return none();
	const read = async (path: string): Promise<string | undefined> => {
		try {
			return await machine.readTextFile(path, 1024 * 1024);
		} catch {
			return undefined;
		}
	};
	const dotGit = await read(posix.join(facts.toplevel, ".git"));
	const withDotGit = { ...facts, dotGit };
	const definition = await read(configFile);
	const raw = definition === undefined ? undefined : parseJsonc(definition);
	const notes: string[] = [];
	let note: { readonly unsupported: string } | undefined;
	if (raw === undefined) {
		notes.push(
			`${configFile} could not be read as JSON with comments, so the worktree is not placed where its main checkout would be.`,
		);
	} else if (raw["dockerComposeFile"] === undefined) {
		// Where the main checkout would be in its container, which is where
		// the worktree goes: see `planWorkspace`.
		const main = mainCheckout(facts.commonDir);
		const workspace =
			main === undefined
				? {
						unsupported: `the repository has no main checkout (${facts.commonDir}).`,
					}
				: planWorkspace(raw, folder, facts.toplevel, main, facts.gitDir);
		if (!("unsupported" in workspace)) {
			return {
				mount: planWorktreeMount(
					withDotGit,
					{ kind: "single", containerToplevel: workspace.containerToplevel },
					workspace,
				),
				notes,
			};
		}
		note = workspace;
		notes.push(
			`${folder} is a git worktree and is not placed where its main checkout would be: ${workspace.unsupported}`,
		);
	}
	// Where the definition puts the folder, so the `.git` file lands over the
	// worktree's own: a custom `workspaceMount` puts it anywhere.
	let layout: ContainerLayout | undefined;
	const configured = await cli([
		"read-configuration",
		"--workspace-folder",
		folder,
		"--config",
		configFile,
		"--docker-path",
		request.docker.program,
	]);
	const parsed = parseReadConfiguration(configured.stdout.toString("utf8"));
	if (parsed === undefined) {
		notes.push(
			`devcontainer read-configuration did not answer with a configuration: ${describeCliFailure(configured, configured.stdout.toString("utf8"))}.`,
		);
	} else {
		layout = containerLayout(
			folder,
			facts.toplevel,
			parsed.configuration,
			parsed.workspaceFolder,
		);
	}
	const mount = planWorktreeMount(withDotGit, layout, note);
	if (mount.kind === "unsupported") notes.push(mount.reason);
	return { mount, notes };
}

/**
 * Apply the definition's `shutdownAction` to a Workspace's container when the
 * Workspace closes, if DevHub started it (`startedId`), that same
 * container still runs and no other open Workspace's attachment finds it. Answers what it did, in a sentence, or nothing when
 * there was nothing to do; a stop that fails throws with Docker's own words.
 */
export async function applyShutdownAction(
	docker: DockerOnMachine,
	input: {
		readonly folder: string;
		readonly attachment: ContainerAttachment;
		/**
		 * The other open Workspaces' attachments on the same machine: a
		 * container one of them still uses is left running.
		 */
		readonly others?: readonly {
			readonly folder: string;
			readonly ref: ContainerRef;
		}[];
	},
): Promise<string | undefined> {
	const { attachment } = input;
	if (attachment.startedId === undefined) return undefined;
	const container = await findContainer(docker, attachment.ref, input.folder);
	if (
		container === undefined ||
		!container.running ||
		container.id !== attachment.startedId
	) {
		return undefined;
	}
	for (const other of input.others ?? []) {
		const theirs = await findContainer(docker, other.ref, other.folder);
		if (theirs?.id === container.id) return undefined;
	}
	const stop = async (args: readonly string[], what: string) => {
		const stopped = await docker.run(args, {
			deadline: OperationDeadline.in(STOP_TIMEOUT_MS),
		});
		if (stopped.code !== 0) {
			throw portFailure("failed", {
				detail: `DevHub could not stop ${what} on ${docker.machineLabel}: ${lastLine(stopped.stderr.toString("utf8"))}`,
			});
		}
	};
	switch (shutdownActionOf(container)) {
		case "none":
			return undefined;
		case "stopContainer":
			await stop(["stop", container.id], `the container ${container.name}`);
			return `Stopped the container ${container.name} on ${docker.machineLabel}.`;
		case "stopCompose": {
			const project = container.labels[COMPOSE_PROJECT];
			if (project === undefined) {
				throw portFailure("failed", {
					detail: `The definition of the container ${container.name} says stopCompose, but it has no Compose project label, so DevHub did not stop it.`,
				});
			}
			await stop(
				["compose", "--project-name", project, "stop"],
				`the Compose project ${project}`,
			);
			return `Stopped the Compose project ${project} on ${docker.machineLabel}.`;
		}
	}
}

/**
 * What DevHub reads of `devcontainer read-configuration`'s answer: the
 * definition as the CLI merged it, and where the CLI puts the folder inside
 * the container.
 */
export interface ReadConfiguration {
	readonly configuration: Record<string, unknown>;
	readonly workspaceFolder: string | undefined;
}

/**
 * `devcontainer read-configuration`'s answer (one JSON object, the last line
 * of stdout), or `undefined` for anything else.
 */
export function parseReadConfiguration(
	stdout: string,
): ReadConfiguration | undefined {
	const parsed = lastJsonLine(stdout);
	if (parsed === undefined) return undefined;
	const configuration = parsed["configuration"];
	const workspace = parsed["workspace"];
	if (
		typeof configuration !== "object" ||
		configuration === null ||
		Array.isArray(configuration)
	) {
		return undefined;
	}
	const folder =
		typeof workspace === "object" && workspace !== null
			? (workspace as { workspaceFolder?: unknown }).workspaceFolder
			: undefined;
	return {
		configuration: configuration as Record<string, unknown>,
		workspaceFolder:
			typeof folder === "string" && folder.length > 0 ? folder : undefined,
	};
}

/**
 * `devcontainer up`'s answer, as far as DevHub reads it: the CLI prints its
 * log on stderr and one JSON object on stdout (`{"outcome":"success",
 * "containerId":…}` or `{"outcome":"error","message":…,"description":…}`).
 * The last non-empty line is the one read.
 */
export function parseUpOutcome(
	stdout: string,
):
	| { readonly outcome: "success"; readonly containerId: string }
	| { readonly outcome: "error"; readonly message: string }
	| undefined {
	const parsed = lastJsonLine(stdout);
	if (parsed === undefined) return undefined;
	const outcome = parsed["outcome"];
	if (outcome === "error") {
		const message = parsed["message"];
		const description = parsed["description"];
		return {
			outcome: "error",
			message:
				typeof description === "string" && description.length > 0
					? description
					: typeof message === "string" && message.length > 0
						? message
						: "the devcontainer CLI gave no reason.",
		};
	}
	if (outcome !== "success") return undefined;
	const containerId = parsed["containerId"];
	if (typeof containerId !== "string" || containerId.length === 0) {
		return undefined;
	}
	return { outcome: "success", containerId };
}

function lastJsonLine(stdout: string): Record<string, unknown> | undefined {
	const last = stdout
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0)
		.at(-1);
	if (last === undefined) return undefined;
	let parsed: unknown;
	try {
		parsed = JSON.parse(last);
	} catch {
		return undefined;
	}
	return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
		? (parsed as Record<string, unknown>)
		: undefined;
}

/** What to say about a CLI that answered with something unreadable. */
function describeCliFailure(result: ExecResult, stdout: string): string {
	const stderr = lastLine(result.stderr.toString("utf8"));
	if (stderr.length > 0) return stderr;
	const said = lastLine(stdout);
	return said.length > 0 ? said : `it exited ${String(result.code)}`;
}
