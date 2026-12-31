import { type Result, refused } from "../../model/result.js";
/**
 * A folder's dev container: `docs/container-workspaces.md`, "Attaching and
 * creating".
 */

import { wholeAnswer } from "./remoteScript.js";
import { textOrJson, jsonIn } from "../../model/jsonValue.js";
import { commandTitle } from "../../model/commands.js";
import { mainCheckout } from "../../model/worktrees.js";
import { COMPOSE_PROJECT_LABEL } from "./dockerJson.js";
import { asRecord, isRecord, isStringList } from "../../model/record.js";
import { WORK_TREE_ARGUMENTS } from "../shell/folderInGit.js";
import { saidNoRepository } from "../shell/git.js";
import { drawnIn, type DrawnIn } from "./devcontainerFiles.js";
import { readText } from "./wholeText.js";
import { posix } from "node:path";
import { runtimeUnavailable } from "../../model/runtimeMissing.js";
import {
	type ContainerAttachment,
	shortContainerId,
	sameContainerRef,
	type RequestedContainerAttachment,
} from "../../model/container.js";
import type { ContainerRef } from "../../../../../packages/extension-api/devhub.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken, portFailure } from "../terminal/ports.js";
import { BuildLogFile, builtContainerKey } from "./buildLog.js";
import {
	devContainerMetadata,
	findContainer,
	locateContainer,
	startIfStopped,
	type DockerOnMachine,
	type ContainerToolchainRequest,
} from "./container.js";
import type { InspectedContainer } from "./dockerJson.js";
import {
	programOn,
	type ExecResult,
	type Runtime,
	type ExecRequest,
} from "./runtime.js";
import {
	configArguments,
	containerLayout,
	parseDevcontainerJson,
	worktreeFacts,
	planWorkspace,
	planWorktreeMount,
	upArguments,
	writeWorktreeFiles,
	type ContainerLayout,
	type WorktreeMount,
	isCompose,
	isLinkedWorktree,
} from "./worktreeMount.js";
import { reasonIn } from "../../model/refusal.js";
import { endedAs, succeeded } from "../../model/endedWords.js";
import { whyFailed } from "./machineScript.js";
import { programSaid, programWhy } from "../../model/programSaid.js";
import { wordInLine } from "../../model/shellQuote.js";
import { machineWhere, containerCalled } from "../../model/machineName.js";
import { isOneOf } from "../../model/oneOf.js";
import { failureText } from "../../model/failure.js";
import { saidLines } from "../../model/cutText.js";
import { unseenSpelled } from "../../model/unseenCharacters.js";

export type DevContainerMachine = Pick<
	Runtime,
	| "id"
	| "names"
	| "environment"
	| "exec"
	| "resolveProgram"
	| "stat"
	| "readdir"
	| "readFile"
	| "saveFile"
>;

/** In the order the CLI looks for them when it is told none. */
export const DEV_CONTAINER_CONFIGS = [
	".devcontainer/devcontainer.json",
	".devcontainer.json",
] as const;

export const DEV_CONTAINER_PLACES = [
	...DEV_CONTAINER_CONFIGS,
	".devcontainer/<name>/devcontainer.json",
].join("、");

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

const SHUTDOWN_ACTIONS = ["none", "stopContainer", "stopCompose"] as const;
export type ShutdownAction = (typeof SHUTDOWN_ACTIONS)[number];

/**
 * A container with no dev container metadata has no definition to say so, and
 * is left alone. That the label carries `shutdownAction` was checked in
 * `@devcontainers/cli` 0.91.0.
 */
export function shutdownActionOf(
	container: Pick<InspectedContainer, "labels" | "name">,
): ShutdownAction {
	const metadata = devContainerMetadata(container.labels);
	if (metadata === undefined) return "none";
	const stated = metadata.shutdownAction;
	if (stated === undefined) {
		return container.labels[COMPOSE_PROJECT_LABEL] === undefined
			? "stopContainer"
			: "stopCompose";
	}
	if (isOneOf(SHUTDOWN_ACTIONS, stated)) return stated;
	throw portFailure("failed", {
		reason: {
			message: `The definition of the container ${container.name} says shutdownAction ${JSON.stringify(stated)}, which is not one of ${SHUTDOWN_ACTIONS.join(", ")}.`,
			shown: `コンテナ ${container.name} の定義の shutdownAction が ${JSON.stringify(stated)} になっているため、停止しませんでした。${SHUTDOWN_ACTIONS.join("、")} のどれかに直してください。`,
		},
	});
}

export interface ReopenRequest {
	readonly machine: DevContainerMachine;
	readonly docker: DockerOnMachine;
	readonly folder: string;
	readonly configFile: string;
	/** On this Mac (`containerBuildLogPath`). */
	readonly logPath: string;
	readonly current: ContainerAttachment | undefined;
	/**
	 * Asked before anything is built. `changed`: asked again, because what is
	 * built from is no longer what the answer was to.
	 */
	readonly confirmBuild: (build: {
		readonly command: string;
		readonly logPath: string;
		readonly onMachine: DefinitionReach;
		readonly changed: boolean;
		readonly unread: DrawnIn["unread"];
	}) => Promise<boolean>;
	readonly onBuild?: (building: boolean) => void;
	readonly cli?: string;
}

/**
 * One thing a definition runs or reaches on the machine, outside its container,
 * as it is written there. An `argument` is handed to `docker` as it is and may
 * be any of the others; what a `compose` file or a `feature` brings of its own
 * is not read.
 */
export interface HostReach {
	readonly what:
		| "command"
		| "mount"
		| "context"
		| "privilege"
		| "argument"
		| "port"
		| "variable"
		| "compose"
		| "feature";
	readonly value: string;
}

/**
 * `unread`: not a file DevHub can read, though the CLI, which reads past
 * mistakes, may.
 */
export type DefinitionReach =
	| { readonly kind: "read"; readonly reaches: readonly HostReach[] }
	| { readonly kind: "unread" };

const written = (value: unknown): string => unseenSpelled(textOrJson(value));

const entries = (value: unknown): readonly unknown[] =>
	value === undefined || value === null || value === false || value === ""
		? []
		: Array.isArray(value)
			? value
			: [value];

/**
 * A value of a shape the format does not have is told as it is written: nothing
 * said there is left out.
 */
export function reachOf(definition: string): DefinitionReach {
	const parsed = parseDevcontainerJson(definition);
	if (parsed === undefined) return { kind: "unread" };
	const reaches: HostReach[] = [];
	const add = (
		what: HostReach["what"],
		values: readonly unknown[],
		as: (value: unknown) => string = written,
	): void => {
		for (const value of values) {
			const told = as(value);
			if (told.trim() !== "") reaches.push({ what, value: told });
		}
	};
	// A line for the shell, an argv, or an object of either by name.
	const initialize = parsed["initializeCommand"];
	add(
		"command",
		isRecord(initialize)
			? Object.values(initialize)
			: initialize === undefined || initialize === null
				? []
				: [initialize],
		(one) =>
			isStringList(one)
				? one.map((word) => unseenSpelled(wordInLine(word))).join(" ")
				: written(one),
	);
	add("mount", entries(parsed["workspaceMount"]));
	add("mount", entries(parsed["mounts"]));
	const build = isRecord(parsed["build"]) ? parsed["build"] : {};
	add("context", entries(build["context"] ?? parsed["context"]));
	add("context", entries(build["dockerfile"] ?? parsed["dockerFile"]));
	for (const name of ["privileged", "capAdd", "securityOpt"])
		add("privilege", entries(parsed[name]), (value) =>
			value === true ? name : `${name} ${written(value)}`,
		);
	const wanted = parsed["hostRequirements"];
	add(
		"privilege",
		entries(isRecord(wanted) ? wanted["gpu"] : undefined),
		(value) => (value === true ? "GPU" : `GPU ${written(value)}`),
	);
	add("argument", entries(parsed["runArgs"]));
	add("argument", entries(build["options"]));
	add("port", entries(parsed["appPort"]));
	add("variable", [
		...new Set(
			Array.from(
				JSON.stringify(parsed).matchAll(/\$\{(?:localEnv|env):([^:}"]+)/gu),
				([, name]) => name,
			),
		),
	]);
	add("compose", entries(parsed["dockerComposeFile"]));
	const features = parsed["features"];
	add(
		"feature",
		isRecord(features) ? Object.keys(features) : entries(features),
	);
	return { kind: "read", reaches };
}

const DEFINITION_BYTES = 1024 * 1024;

export type ReopenOutcome =
	| ({
			readonly kind: "attach";
			readonly how: "found" | "started" | "built";
	  } & Pick<RequestedContainerAttachment, "ref" | "startedId">)
	| { readonly kind: "declined" };

/**
 * The ref it answers is the caller's to attach, through `verifiedAttachment`,
 * like any other.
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
		// One DevHub started before, and still the same container, stays DevHub's to
		// stop.
		const kept =
			request.current !== undefined &&
			sameContainerRef(request.current.ref, ref) &&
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
	const { machine, folder, configFile } = request;
	const key = builtContainerKey({
		machine: machine.id,
		root: folder,
		configFile,
	});
	let containerId: string | undefined;
	for (let changed = false; containerId === undefined; changed = true) {
		const asked = await drawnIn(machine, folder, configFile);
		if (
			!(await request.confirmBuild({
				command,
				logPath: request.logPath,
				onMachine:
					asked.definition === undefined
						? { kind: "unread" }
						: reachOf(asked.definition),
				changed,
				unread: asked.unread,
			}))
		) {
			return { kind: "declined" };
		}
		let bringing = BRINGING_UP.get(key);
		if (bringing === undefined) {
			const made = bringUp(request, cli, asked.digest);
			bringing = { digest: asked.digest, made };
			BRINGING_UP.set(key, bringing);
			const done = (): void => {
				BRINGING_UP.delete(key);
			};
			made.then(done, done);
		} else if (bringing.digest !== asked.digest)
			throw portFailure("conflict", {
				reason: {
					message: `${configFile} is being built on ${request.docker.machineLabel} from what it was before it changed, so it was not built again. Wait for that build to end, then Reopen in Container again.`,
					shown: `${configFile} は変わる前の内容でビルド中のため、いまの内容ではビルドしませんでした。そのビルドが終わってから「${commandTitle("reopen_in_container")}」をもう一度実行してください。`,
				},
			});
		containerId = await bringing.made;
	}
	const located = await locateContainer(request.docker, ref, request.folder);
	if (located.id !== containerId) {
		throw portFailure("failed", {
			reason: {
				message: `devcontainer up answered the container ${shortContainerId(containerId)}, but the dev container labels of ${request.configFile} name ${located.name} (${shortContainerId(located.id)}) on ${request.docker.machineLabel}. Its build log: ${request.logPath}`,
				shown: `${request.configFile} からビルドしたコンテナではなく、前からある ${located.name} が見つかりました。使わないコンテナなら docker rm で削除してから、「${commandTitle("reopen_in_container")}」をもう一度実行してください。ビルドのログ: ${request.logPath}`,
			},
		});
	}
	return { kind: "attach", ref, startedId: containerId, how: "built" };
}

/**
 * Two at a time would each create a container with the same labels, which
 * `locateContainer` then refuses.
 */
const BRINGING_UP = new Map<
	string,
	{
		readonly digest: DrawnIn["digest"];
		readonly made: ReturnType<typeof bringUp>;
	}
>();

/** An image pull plus post-create. */
const UP_TIMEOUT_MS = 10 * 60 * 1000;
/** A Node start and a file read. */
const READ_CONFIGURATION_TIMEOUT_MS = 60 * 1000;
/** `docker stop` waits ten seconds for a container before it kills it. */
const STOP_TIMEOUT_MS = 60 * 1000;

/** The CLI's output: its log on stderr (kept whole in the log file). */
const CLI_LIMITS = wholeAnswer(4 * 1024 * 1024);

function upCommandLine(request: ReopenRequest): string {
	return `devcontainer up --workspace-folder ${request.folder} --config ${request.configFile}${machineWhere(request.machine.names)}`;
}

async function resolveCli(
	machine: DevContainerMachine,
	program: string,
): Promise<string> {
	const resolved = await programOn(machine, program);
	if (resolved.kind === "unavailable") {
		throw portFailure("unavailable", {
			reason: reasonIn(
				runtimeUnavailable(resolved),
				(why) =>
					`${why} DevHub builds a dev container with the Dev Containers CLI: install it on the machine (npm install -g @devcontainers/cli).`,
				(why) =>
					`${why}Dev Container のビルドには Dev Containers の CLI が必要です。そのマシンに npm install -g @devcontainers/cli でインストールしてください。`,
			),
		});
	}
	return resolved.value;
}

/**
 * `undefined`, and nothing done, when what it is built from is no longer
 * `digest`.
 */
async function bringUp(
	request: ReopenRequest,
	cli: string,
	digest: string,
): Promise<string | undefined> {
	request.onBuild?.(true);
	try {
		const env = await request.machine.environment();
		const run = (
			args: readonly string[],
			options: {
				readonly timeoutMs: number;
				readonly onOutput?: ExecRequest["onOutput"];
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
		// The last thing before `up`, which reads them itself.
		const now = await drawnIn(
			request.machine,
			request.folder,
			request.configFile,
		);
		if (now.digest !== digest) return undefined;
		const log = BuildLogFile.begin(
			request.logPath,
			`${[cli, "up", ...common, ...extra].join(" ")}${machineWhere(request.machine.names)}`,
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
			log.end(`DevHub could not run it: ${failureText(failure)}`);
			throw failure;
		}
		log.end(`ended with ${endedAs(result)}`);
		const stdout = result.stdout.toString("utf8");
		const outcome = parseUpOutcome(stdout);
		if (outcome === undefined) {
			const said = describeCliFailure(result, stdout);
			throw portFailure("failed", {
				reason: {
					message: `devcontainer up on ${request.docker.machineLabel} did not answer with an outcome DevHub understands: ${said}. Its build log: ${request.logPath}`,
					shown: `${request.docker.machineShown("の")} devcontainer up が結果を返しませんでした（devcontainer: ${said}）。ビルドのログ: ${request.logPath}`,
				},
			});
		}
		if (outcome.outcome !== "success") {
			throw portFailure("failed", {
				reason: {
					message: `The dev container of ${request.configFile} could not be built: ${programSaid(outcome.message)} Its build log: ${request.logPath}`,
					shown: `${request.configFile} の Dev Container をビルドできませんでした（devcontainer: ${programSaid(outcome.message)}）。ビルドのログ: ${request.logPath}`,
				},
			});
		}
		return outcome.containerId;
	} finally {
		request.onBuild?.(false);
	}
}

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
	const git = await programOn(machine, "git");
	if (git.kind === "unavailable") {
		return none(
			`git is not on ${request.docker.machineLabel}'s PATH, so DevHub could not tell whether ${folder} is a git worktree, and mounts nothing for git.`,
		);
	}
	const revParse = await machine.exec({
		argv: [git.value, "-C", folder, ...WORK_TREE_ARGUMENTS],
		// Which refusal it is is read off its own words.
		env: { ...env, LANGUAGE: "C" },
		deadline: OperationDeadline.in(READ_CONFIGURATION_TIMEOUT_MS),
		cancel: new CancellationToken(),
		limits: CLI_LIMITS,
	});
	if (!succeeded(revParse)) {
		const said = revParse.stderr.toString("utf8");
		if (saidNoRepository(said)) return none();
		return none(
			`git could not say whether ${folder} is a git worktree, so DevHub mounts nothing for git: ${whyFailed(revParse)}`,
		);
	}
	const facts = worktreeFacts(revParse.stdout.toString("utf8"));
	// The main checkout: no `read-configuration`, which is a Node start.
	if (facts === undefined || !isLinkedWorktree(facts)) return none();
	const read = async (path: string): Promise<string | undefined> => {
		try {
			return await readText(machine, path, DEFINITION_BYTES);
		} catch {
			return undefined;
		}
	};
	const dotGit = await read(posix.join(facts.toplevel, ".git"));
	const withDotGit = { ...facts, dotGit };
	const definition = await read(configFile);
	const raw =
		definition === undefined ? undefined : parseDevcontainerJson(definition);
	const notes: string[] = [];
	let note: Result<never> | undefined;
	if (raw === undefined) {
		notes.push(
			`${configFile} could not be read as JSON with comments, so the worktree is not placed where its main checkout would be.`,
		);
	} else if (!isCompose(raw)) {
		const main = mainCheckout(facts.commonDir);
		const workspace =
			main === undefined
				? refused(`the repository has no main checkout (${facts.commonDir}).`)
				: planWorkspace(raw, folder, facts, main);
		if (workspace.kind === "ok") {
			return {
				mount: planWorktreeMount(
					withDotGit,
					{
						kind: "single",
						containerToplevel: workspace.value.containerToplevel,
					},
					workspace,
				),
				notes,
			};
		}
		note = workspace;
		notes.push(
			`${folder} is a git worktree and is not placed where its main checkout would be: ${workspace.refusal}`,
		);
	}
	// A custom `workspaceMount` puts the folder anywhere, and the `.git` file must
	// land over the worktree's own.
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
	const said = configured.stdout.toString("utf8");
	const parsed = parseReadConfiguration(said);
	if (parsed === undefined) {
		notes.push(
			`devcontainer read-configuration did not answer with a configuration: ${describeCliFailure(configured, said)}.`,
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

/** Answers what it did, in a sentence. */
export async function applyShutdownAction(
	docker: DockerOnMachine,
	input: Omit<ContainerToolchainRequest, "machine"> & {
		/** The other open Workspaces' on the same machine. */
		readonly others?: readonly (Pick<ContainerToolchainRequest, "folder"> &
			Pick<ContainerAttachment, "ref">)[];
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
	const stop = async (args: readonly string[], what: string, shown: string) => {
		const stopped = await docker.run(args, {
			deadline: OperationDeadline.in(STOP_TIMEOUT_MS),
		});
		if (!succeeded(stopped)) {
			const said = programWhy(stopped.stderr);
			throw portFailure("failed", {
				reason: {
					message: `DevHub could not stop ${what} on ${docker.machineLabel}: ${said}`,
					shown: `${docker.machineShown("の")}${shown}を停止できませんでした（docker: ${said}）。`,
				},
			});
		}
	};
	switch (shutdownActionOf(container)) {
		case "none":
			return undefined;
		case "stopContainer":
			await stop(
				["stop", container.id],
				`the container ${container.name}`,
				`${containerCalled(container.name)} `,
			);
			return `Stopped the container ${container.name} on ${docker.machineLabel}.`;
		case "stopCompose": {
			const project = container.labels[COMPOSE_PROJECT_LABEL];
			if (project === undefined) {
				throw portFailure("failed", {
					reason: {
						message: `The definition of the container ${container.name} says stopCompose, but it has no Compose project label, so DevHub did not stop it.`,
						shown: `コンテナ ${container.name} の定義は stopCompose を指定していますが、Compose プロジェクトのラベルがないため、停止しませんでした。`,
					},
				});
			}
			await stop(
				["compose", "--project-name", project, "stop"],
				`the Compose project ${project}`,
				` Compose プロジェクト ${project} `,
			);
			return `Stopped the Compose project ${project} on ${docker.machineLabel}.`;
		}
	}
}

/**
 * `configuration` is the definition as the CLI merged it, `workspaceFolder`
 * where the CLI puts the folder in the container.
 */
export interface ReadConfiguration {
	readonly configuration: Record<string, unknown>;
	readonly workspaceFolder: string | undefined;
}

export function parseReadConfiguration(
	stdout: string,
): ReadConfiguration | undefined {
	const parsed = lastJsonLine(stdout);
	if (parsed === undefined) return undefined;
	const configuration = parsed["configuration"];
	const workspace = parsed["workspace"];
	if (!isRecord(configuration)) {
		return undefined;
	}
	const folder = isRecord(workspace)
		? (workspace as { workspaceFolder?: unknown }).workspaceFolder
		: undefined;
	return {
		configuration: configuration as Record<string, unknown>,
		workspaceFolder:
			typeof folder === "string" && folder.length > 0 ? folder : undefined,
	};
}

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
						: "devcontainer CLI は理由を示しませんでした。",
		};
	}
	if (outcome !== "success") return undefined;
	const containerId = parsed["containerId"];
	if (typeof containerId !== "string" || containerId.length === 0) {
		return undefined;
	}
	return { outcome: "success", containerId };
}

/**
 * The CLI's answer is one JSON object, the last line of stdout that is not
 * empty; its log is on stderr.
 */
function lastJsonLine(stdout: string): Record<string, unknown> | undefined {
	const last = saidLines(stdout).at(-1);
	if (last === undefined) return undefined;
	return asRecord(jsonIn(last));
}

function describeCliFailure(result: ExecResult, stdout: string): string {
	const stderr = programWhy(result.stderr);
	if (stderr.length > 0) return stderr;
	const said = programWhy(stdout);
	return said.length > 0 ? said : `it ended with ${endedAs(result)}`;
}
