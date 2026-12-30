/**
 * DevHub's own programs on a machine it shells into (`docs/remote-ssh.md`), and
 * which of them are there.
 */

import { whyFailed } from "./machineScript.js";
import { posix } from "node:path";
import { reasonOf } from "../../model/failure.js";
import { Refusal } from "../../model/refusal.js";
import { programWhy } from "../../model/programSaid.js";
import { deliveredClaudeShell } from "./agentShell.js";
import {
	HOST_LIBC_PROBE,
	hostLibc,
	nodeBuildFor,
	type NodeBuild,
} from "./nodeBuild.js";
import type { RemoteMachine, ScriptExtra } from "./remoteShellRuntime.js";
import type {
	ExecResult,
	NodeProgram,
	TmuxProgram,
	ToolProgram,
	RunnableProgram,
} from "./runtime.js";
import { STAGED_FOLDER } from "./stagedFolder.js";
import {
	toolBinaryPath,
	toolVersionArgument,
	type HostTool,
	type ToolDelivery,
	type ToolTarball,
} from "./toolDelivery.js";
import { succeeded } from "../../model/endedWords.js";

/**
 * Node's archive is ~58 MB on the stdin of a `tar`, which over an SSH
 * connection to a far machine is minutes, not the seconds a probe gets. Ten of
 * them is a link of under 100 kB/s: slower than that, the person has a bigger
 * problem than this install, and an install that never ends is not a better
 * answer.
 */
export const TOOL_INSTALL_TIMEOUT_MS = 10 * 60_000;

function platformOf(uname: string, architecture: string): string {
	return `${uname.toLowerCase()}-${architecture}`;
}

/** What a machine is called: in a log, and to the person. */
export interface CalledMachine {
	readonly name: string;
	readonly shown: string;
}

export interface ToolMachine {
	name(): CalledMachine;
	/**
	 * Throws for a tool the runtime was built without, which is DevHub's bug: a
	 * sentence about the machine would send whoever reads it to look at the
	 * machine.
	 */
	delivery(tool: HostTool): ToolDelivery;
	describe(): Promise<RemoteMachine>;
	sh(script: string, extra?: ScriptExtra): Promise<ExecResult>;
}

export class DeliveredTools {
	readonly #machine: ToolMachine;
	readonly #installs = new Map<HostTool, Promise<RunnableProgram>>();

	constructor(machine: ToolMachine) {
		this.#machine = machine;
	}

	async tmux(): Promise<TmuxProgram> {
		return this.#answer("tmux");
	}

	async claudeShell(): Promise<Readonly<Record<string, string>>> {
		const bash = await this.program("bash");
		return deliveredClaudeShell(
			this.#machine.name(),
			bash.kind === "resolved"
				? { kind: "installed", path: bash.path }
				: { kind: "failed", reason: bash.reason },
		);
	}

	async program(tool: "bash" | "devhub" | "rg"): Promise<ToolProgram> {
		const answer = await this.#answer(tool);
		return answer.kind === "resolved"
			? { kind: "resolved", path: answer.path }
			: answer;
	}

	async node(): Promise<NodeProgram> {
		return this.#answer("node");
	}

	/**
	 * One install whichever asks first. A failure is tried again by the next that
	 * asks: a machine that had no route when the first window opened may have one
	 * by the second.
	 */
	installed(tool: HostTool): Promise<RunnableProgram> {
		const delivery = this.#machine.delivery(tool);
		const known = this.#installs.get(tool);
		if (known !== undefined) return known;
		const install = this.#install(tool, delivery);
		this.#installs.set(tool, install);
		install.catch(() => {
			this.#installs.delete(tool);
		});
		return install;
	}

	async #answer(
		tool: HostTool,
	): Promise<
		| ({ readonly kind: "resolved" } & RunnableProgram)
		| Extract<ToolProgram, { kind: "unavailable" }>
	> {
		const install = this.installed(tool);
		try {
			return { kind: "resolved", ...(await install) };
		} catch (failure: unknown) {
			return { kind: "unavailable", reason: reasonOf(failure) };
		}
	}

	async #install(
		tool: HostTool,
		delivery: ToolDelivery,
	): Promise<RunnableProgram> {
		if (tool === "node") return this.#installNode(delivery);
		const { directory, program } = await this.#installTool(delivery);
		return {
			path: program,
			environment:
				tool === "tmux" ? { TERMINFO: posix.join(directory, "terminfo") } : {},
		};
	}

	async #installNode(delivery: ToolDelivery): Promise<RunnableProgram> {
		const { home, platform, architecture } = await this.#machine.describe();
		let build: NodeBuild = {
			kind: "build",
			platform: platformOf(platform, architecture),
			suffix: "",
			libraryDirectory: undefined,
		};
		if (platform === "Linux") {
			const probe = await this.#machine.sh(HOST_LIBC_PROBE);
			build = nodeBuildFor(
				architecture,
				hostLibc(probe.stdout.toString("utf8")),
			);
		}
		if (build.kind === "unavailable") {
			throw new Refusal(
				`DevHub has no Node for ${this.#machine.name().name}: ${build.reason.message}`,
				`${this.#machine.name().shown} で動く Node.js がありません。${build.reason.shown}`,
			);
		}
		const version = `${delivery.version}${build.suffix}`;
		const environment: Record<string, string> =
			build.libraryDirectory === undefined
				? {}
				: {
						LD_LIBRARY_PATH: posix.join(
							home,
							delivery.directory,
							version,
							build.libraryDirectory,
						),
					};
		const { program } = await this.#installTool(delivery, {
			target: build.platform,
			version,
			environment,
		});
		return { path: program, environment };
	}

	/**
	 * The tool at `<home>/<directory>/<version>`, put there unless a binary there
	 * answers already, whoever installed it (this DevHub, an older one, a person
	 * by hand). The new one is asked too: one that will not run on that machine is
	 * caught here rather than at first use.
	 */
	async #installTool(
		delivery: ToolDelivery,
		build?: {
			/** The tarball's key, when not `<os>-<arch>` (Node's builds). */
			readonly target: string;
			/** The version directory's name, when not the delivery's version. */
			readonly version: string;
			readonly environment: Readonly<Record<string, string>>;
		},
	): Promise<{ readonly directory: string; readonly program: string }> {
		const { tool } = delivery;
		const version = build?.version ?? delivery.version;
		const { home, platform, architecture } = await this.#machine.describe();
		const target = build?.target ?? platformOf(platform, architecture);
		const directory = posix.join(home, delivery.directory, version);
		const program = posix.join(directory, toolBinaryPath(tool));
		const environment = Object.entries(build?.environment ?? {}).map(
			([name, value]) => `${name}=${value}`,
		);
		/** Why the binary does not answer, or undefined when it does. */
		const silence = async (): Promise<string | undefined> => {
			const run = await this.#machine.sh(
				[
					// When it was last asked for (`hostLauncher.ts`, `removeLeftOver`).
					"directory=$1; program=$2; asked=$3; shift 3",
					'touch -c -- "$directory" 2>/dev/null',
					'for one do export "$one"; done',
					'exec "$program" "$asked" >/dev/null',
				].join("\n"),
				{
					args: [directory, program, toolVersionArgument(tool), ...environment],
				},
			);
			return succeeded(run) ? undefined : whyFailed(run);
		};
		if ((await silence()) === undefined) return { directory, program };
		let tarball;
		try {
			tarball = await delivery.tarball(target);
		} catch (failure: unknown) {
			const why = reasonOf(failure);
			throw new Refusal(
				`DevHub could not get the ${tool} ${version} it installs on ` +
					`${this.#machine.name().name} (${target}): ${why.message}`,
				`${this.#machine.name().shown} に入れる DevHub の ${tool} を用意できませんでした。${why.shown}`,
				{ cause: failure },
			);
		}
		if (tarball.format === "binary") {
			await this.#installBinary(tool, version, tarball.bytes, directory);
		} else await this.#unpack(tool, version, tarball, directory);
		const said = await silence();
		if (said !== undefined) throw this.#cannotRun(tool, program, target, said);
		return { directory, program };
	}

	#cannotRun(
		tool: HostTool,
		program: string,
		target: string,
		said: string,
	): Refusal {
		return new Refusal(
			`DevHub put ${tool} on ${this.#machine.name().name}, but ` +
				`${program} ${toolVersionArgument(tool)} did not answer — ` +
				`the binary cannot run on that machine (${target}): ${said}`,
			`${this.#machine.name().shown}（${target}）に入れた DevHub の ${tool} が動きません（${said}）。${program} をマシンで実行できるか確かめてください（noexec でマウントされたホームフォルダでは動きません）。`,
		);
	}

	#couldNotPut(
		act: "unpack" | "write",
		tool: HostTool,
		version: string,
		directory: string,
		{ stderr }: { readonly stderr: Parameters<typeof programWhy>[0] },
	): Refusal {
		const said = programWhy(stderr);
		return new Refusal(
			`DevHub could not ${act} ${tool} ${version} into ${directory} ` +
				`on ${this.#machine.name().name}: ${said}`,
			`${this.#machine.name().shown} に DevHub の ${tool} を入れられませんでした（${said}）。${directory} に書き込めることと空き容量を確かめてから、もう一度試してください。`,
		);
	}

	async #unpack(
		tool: HostTool,
		version: string,
		tarball: ToolTarball,
		directory: string,
	): Promise<void> {
		const unpack = await this.#machine.sh(
			[
				"directory=$1; top=$2",
				STAGED_FOLDER,
				'tar xzf - -C "$staging" || give_up',
				'[ -d "$staging/$top" ] || give_up "no $top in the tarball"',
				'placed "$staging/$top"',
			].join("\n"),
			{
				args: [directory, tarball.topLevelDirectory],
				stdin: tarball.bytes,
				timeoutMs: TOOL_INSTALL_TIMEOUT_MS,
			},
		);
		if (!succeeded(unpack)) {
			throw this.#couldNotPut("unpack", tool, version, directory, unpack);
		}
	}

	async #installBinary(
		tool: HostTool,
		version: string,
		bytes: Uint8Array,
		directory: string,
	): Promise<void> {
		const written = await this.#machine.sh(
			[
				"directory=$1; tool=$2; bytes=$3",
				STAGED_FOLDER,
				'mkdir -- "$staging/bin" || give_up',
				'whole "$staging/bin/$tool" "$bytes"',
				'chmod 755 "$staging/bin/$tool" || give_up',
				'placed "$staging"',
			].join("\n"),
			{
				args: [directory, tool, String(bytes.byteLength)],
				stdin: bytes,
				timeoutMs: TOOL_INSTALL_TIMEOUT_MS,
			},
		);
		if (!succeeded(written)) {
			throw this.#couldNotPut("write", tool, version, directory, written);
		}
	}
}
