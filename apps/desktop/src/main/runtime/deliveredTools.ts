/**
 * DevHub's own programs on a machine it shells into: tmux, bash, the `devhub`
 * command, ripgrep and Node, each put there once and asked again only after a
 * failure. The state is which are there; what a tool's answer looks like is
 * its asker's (`TmuxProgram`, `ToolProgram`, ...).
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
} from "./runtime.js";
import {
	toolBinaryPath,
	toolVersionArgument,
	type HostTool,
	type ToolDelivery,
} from "./toolDelivery.js";

/**
 * How long putting a program there may take: tens of
 * megabytes on the stdin of a `tar`, which over an SSH connection to a far
 * machine is minutes, not the seconds a probe gets. Ten of them is a link of
 * under 200 kB/s — slower than that, the person has a bigger problem than
 * this install, and an install that never ends is not a better answer.
 */
export const TOOL_INSTALL_TIMEOUT_MS = 10 * 60_000;

/** `uname -s` as the download URL spells it. */
function platformName(uname: string): string {
	return uname.toLowerCase();
}

/** The machine the programs are put on, as its runtime reaches it. */
export interface ToolMachine {
	/** What it is called: in a log, and to the person. */
	name(): { readonly name: string; readonly shown: string };
	/** Where a tool comes from; throws for one the runtime was built without. */
	delivery(tool: HostTool): ToolDelivery;
	describe(): Promise<RemoteMachine>;
	sh(script: string, extra?: ScriptExtra): Promise<ExecResult>;
}

/** A program that is there, and what it is run with. */
interface DeliveredTool {
	readonly path: string;
	readonly environment: Readonly<Record<string, string>>;
}

export class DeliveredTools {
	readonly #machine: ToolMachine;
	readonly #installs = new Map<HostTool, Promise<DeliveredTool>>();

	constructor(machine: ToolMachine) {
		this.#machine = machine;
	}

	/**
	 * The tmux DevHub put on this machine, put there now if it is not already.
	 *
	 * The far machine's own tmux is never used, as this machine's PATH's is
	 * not here (`bundledTmux.ts`). That is a decision and not an oversight: tmux's control output — the
	 * `list-sessions` format, `capture-pane -e`, `display-message -p` — differs
	 * between versions in ways that surface as an Agent whose output is subtly
	 * wrong rather than as an error, and this adapter is written against one
	 * version. One version, published by DevHub, is the version the tests are
	 * about.
	 */
	async tmux(): Promise<TmuxProgram> {
		return this.#answer("tmux");
	}

	/**
	 * The environment a Claude Agent on this machine adds to its own: DevHub's
	 * own bash — delivered like tmux, under `~/.devhub-server/bash/<version>`
	 * — as `CLAUDE_CODE_SHELL`, for that Agent's process only,
	 * whatever shells the host has (`agentShell.ts`). When that bash cannot
	 * be had, a throw whose sentence names the machine and the reason.
	 */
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

	/**
	 * Node, in the build this host's C library runs (`nodeBuild.ts`): asked of
	 * the host first, then `~/.devhub-server/node/<version><suffix>`, binary
	 * `bin/node`. A glibc build needs nothing added to its environment; a musl
	 * one is given `LD_LIBRARY_PATH`, its own `lib/`, which holds the C++
	 * runtime a bare Alpine lacks.
	 */
	async node(): Promise<NodeProgram> {
		return this.#answer("node");
	}

	/**
	 * The program, installed: one install whichever asks first, and a failure
	 * is the asker's, tried again by the next — a machine that had no route
	 * when the first window opened may have one by the second.
	 *
	 * A missing delivery throws every time, as DevHub's bug: a sentence about
	 * the machine would send whoever reads it to look at the machine.
	 */
	installed(tool: HostTool): Promise<DeliveredTool> {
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
		| ({ readonly kind: "resolved" } & DeliveredTool)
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
	): Promise<DeliveredTool> {
		if (tool === "node") return this.#installNode(delivery);
		const { directory, program } = await this.#installTool(delivery);
		return {
			path: program,
			environment:
				tool === "tmux" ? { TERMINFO: posix.join(directory, "terminfo") } : {},
		};
	}

	async #installNode(delivery: ToolDelivery): Promise<DeliveredTool> {
		const { home, platform, architecture } = await this.#machine.describe();
		let build: NodeBuild = {
			kind: "build",
			platform: `${platformName(platform)}-${architecture}`,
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
	 * One of DevHub's tools on this machine — `<home>/<directory>/<version>`,
	 * with the binary at `bin/<tool>` — put there now if it is not already.
	 *
	 * Four steps, and every one of them names the machine when it fails: ask
	 * the version already there, fetch the tarball *here*, unpack it *there*
	 * from a stream on stdin, and ask the version again. The last step is the
	 * one that makes the first meaningful — an unpack that wrote something that
	 * will not run is caught on the way in rather than at first use.
	 *
	 * Idempotent by the same question it starts with: a version directory whose
	 * binary answers is an install that has happened, whether this DevHub did
	 * it, an older one did, or somebody unpacked the tarball by hand.
	 */
	async #installTool(
		delivery: ToolDelivery,
		build?: {
			/** The tarball's key, when not `<os>-<arch>` (Node's builds). */
			readonly target: string;
			/** The version directory's name, when not the delivery's version. */
			readonly version: string;
			/** What the binary is run with, as its users will run it. */
			readonly environment: Readonly<Record<string, string>>;
		},
	): Promise<{ readonly directory: string; readonly program: string }> {
		const { tool } = delivery;
		const version = build?.version ?? delivery.version;
		const { home, platform, architecture } = await this.#machine.describe();
		const target = build?.target ?? `${platformName(platform)}-${architecture}`;
		const directory = posix.join(home, delivery.directory, version);
		const program = posix.join(directory, toolBinaryPath(tool));
		const environment = Object.entries(build?.environment ?? {}).map(
			([name, value]) => `${name}=${value}`,
		);
		/** Why the binary does not answer, in its words, or undefined when it does. */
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
			return run.code === 0 ? undefined : whyFailed(run);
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
		const staging = `${directory}.unpacking`;
		if (tarball.format === "binary") {
			await this.#installBinary(
				tool,
				version,
				tarball.bytes,
				staging,
				directory,
			);
			const written = await silence();
			if (written !== undefined) {
				throw new Refusal(
					`DevHub wrote ${program} on ${this.#machine.name().name}, but ` +
						`${program} ${toolVersionArgument(tool)} did not answer — ` +
						`the binary cannot run on that machine (${target}): ${written}`,
					this.#cannotRun(tool, program, target, written),
				);
			}
			return { directory, program };
		}
		// `tar` reading a stream from stdin, into a directory of its own, and a
		// rename at the end. Not `--strip-components`, which is GNU's and
		// bsdtar's and not POSIX's, and not an unpack straight onto the version
		// directory, which would leave half an install behind a name that means
		// "installed" if the connection dropped in the middle.
		const unpack = await this.#machine.sh(
			[
				"staging=$1; directory=$2; top=$3; parent=$4",
				'rm -rf -- "$staging" "$directory"',
				'mkdir -p -- "$staging" || exit 1',
				'tar xzf - -C "$staging" || exit 1',
				'[ -d "$staging/$top" ] || { echo "no $top in the tarball" >&2; exit 1; }',
				'mkdir -p -- "$parent" || exit 1',
				'mv -- "$staging/$top" "$directory" || exit 1',
				'exec rm -rf -- "$staging"',
			].join("\n"),
			// Node's tarball is ~58 MB: more than a probe's time over a slow link.
			{
				args: [
					staging,
					directory,
					tarball.topLevelDirectory,
					posix.dirname(directory),
				],
				stdin: tarball.bytes,
				timeoutMs: TOOL_INSTALL_TIMEOUT_MS,
			},
		);
		if (unpack.code !== 0) {
			const said = programWhy(unpack.stderr.toString("utf8"));
			throw new Refusal(
				`DevHub could not unpack ${tool} ${version} into ${directory} ` +
					`on ${this.#machine.name().name}: ${said}`,
				this.#couldNotPut(tool, directory, said),
			);
		}
		const afterUnpack = await silence();
		if (afterUnpack !== undefined) {
			throw new Refusal(
				`DevHub unpacked ${tool} ${version} into ${directory} on ` +
					`${this.#machine.name().name}, but ${program} ${toolVersionArgument(tool)} ` +
					`did not answer — the binary that came out cannot run on that ` +
					`machine (${target}): ${afterUnpack}`,
				this.#cannotRun(tool, program, target, afterUnpack),
			);
		}
		return { directory, program };
	}

	/** To the person: DevHub's `tool` is on this machine and does not run. */
	#cannotRun(
		tool: HostTool,
		program: string,
		target: string,
		said: string,
	): string {
		return `${this.#machine.name().shown}（${target}）に入れた DevHub の ${tool} が動きません（${said}）。${program} をマシンで実行できるか確かめてください（noexec でマウントされたホームフォルダでは動きません）。`;
	}

	/** To the person: `tool` could not be written on this machine. */
	#couldNotPut(tool: HostTool, directory: string, said: string): string {
		return `${this.#machine.name().shown} に DevHub の ${tool} を入れられませんでした（${said}）。${directory} に書き込めることと空き容量を確かめてから、もう一度試してください。`;
	}

	/**
	 * A tool that is one static file (the app's own `devhub`): written to
	 * `bin/<tool>` from a stream on stdin, through the same staging directory
	 * and rename as an unpack, so a dropped connection never leaves half a
	 * binary behind the name that means "installed".
	 */
	async #installBinary(
		tool: HostTool,
		version: string,
		bytes: Uint8Array,
		staging: string,
		directory: string,
	): Promise<void> {
		const written = await this.#machine.sh(
			[
				"staging=$1; directory=$2; binary=$1/bin/$3; parent=$4",
				'rm -rf -- "$staging" "$directory"',
				'mkdir -p -- "$staging/bin" || exit 1',
				'cat > "$binary" || exit 1',
				'chmod 755 "$binary" || exit 1',
				'mkdir -p -- "$parent" || exit 1',
				'exec mv -- "$staging" "$directory"',
			].join("\n"),
			{
				args: [staging, directory, tool, posix.dirname(directory)],
				stdin: bytes,
				timeoutMs: TOOL_INSTALL_TIMEOUT_MS,
			},
		);
		if (written.code !== 0) {
			const said = programWhy(written.stderr.toString("utf8"));
			throw new Refusal(
				`DevHub could not write ${tool} ${version} into ${directory} ` +
					`on ${this.#machine.name().name}: ${said}`,
				this.#couldNotPut(tool, directory, said),
			);
		}
	}
}
