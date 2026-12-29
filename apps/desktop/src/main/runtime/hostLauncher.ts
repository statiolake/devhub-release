/**
 * The `devhub` launcher of an ssh host: the command, its shim and the
 * `/devhub` skill, written there once. A container has none (`container.ts`).
 */

import { skillFileIn } from "../../model/skillFile.js";
import { Buffer } from "node:buffer";
import { posix } from "node:path";
import { failureText } from "../../model/failure.js";
import { programWhy } from "../../model/programSaid.js";
import {
	REMOTE_CLI_DIRECTORY_PREFIX,
	REMOTE_CLI_NAME,
	remoteCliScript,
	remoteTerminalPaths,
	type RemoteTerminalPaths,
} from "../terminal/launcher.js";
import { privateDirectoryLines } from "./privateDirectory.js";
import { saidFileError } from "./remoteScript.js";
import type { Forwarding } from "./controlForward.js";
import type {
	Runtime,
	TerminalLauncher,
	TerminalLauncherSpec,
} from "./runtime.js";
import { EVERY_PROCESS_FUNCTION } from "./machineScript.js";
import type { ToolMachine } from "./deliveredTools.js";

/** The folder at `path` made or taken (`privateDirectory.ts`), or `fail code`. */
const ownFolder = (path: string, code: number): readonly string[] => [
	"(",
	...privateDirectoryLines(`"${path}"`, "other"),
	`) || fail ${String(code)}`,
];

/**
 * The launcher written: `$1` its folder, `$2` the commands' in it, `$3` the
 * command and `$4` its text. Then, where there are skills: `$5` their root,
 * `$6` DevHub's own skill's folder and `$7` its file, whose text is stdin;
 * then each other's folder, file and text.
 */
const WRITE_SCRIPT = [
	// A failure before the skill is written still reads the skill from stdin:
	// a command that stops reading its input early is a failed write to the
	// ssh carrying it.
	'if [ "$#" -gt 4 ]; then fail() { cat >/dev/null; exit "$1"; }; else fail() { exit "$1"; }; fi',
	...ownFolder("$1", 11),
	...ownFolder("$2", 11),
	// Subshells: a redirection `:` cannot make ends the shell itself.
	`( : > "$3" && chmod 0755 "$3" && printf '%s' "$4" > "$3" ) || fail 12`,
	'[ "$#" -gt 4 ] || exit 0',
	...ownFolder("$5", 13),
	'mkdir -p -- "$6" || fail 13',
	'( : > "$7" && chmod 0600 "$7" && cat > "$7" ) || fail 14',
	"shift 7",
	'while [ "$#" -gt 0 ]; do',
	`  ( mkdir -p -- "$1" && : > "$2" && chmod 0600 "$2" && printf '%s' "$3" > "$2" ) || fail 14`,
	"  shift 3",
	"done",
].join("\n");

/** How long nobody has asked for a build's command before it can be left over. */
const LEFT_OVER_DAYS = 30;

/**
 * Removes, from `$1`, the version directories of builds nothing on the
 * host uses, and prints each one's name.
 *
 * What uses one: a launcher (`$2`'s `bin-<tag>/devhub`, one per DevHub
 * that reaches this host) that names it, which is all a pane has of it; or a
 * process that runs it (a DevHub's hub). Both are asked, and a host that
 * cannot answer loses nothing. The days are for what neither shows: a DevHub
 * between asking for its command and naming it (`DeliveredTools` marks the
 * directory when it asks), or one whose launcher another DevHub at the same
 * socket path has written over.
 */
const REMOVE_LEFT_OVER = [
	'cd -- "$1" || exit 1',
	EVERY_PROCESS_FUNCTION,
	"running=$(every_process -o args 2>/dev/null) || exit 0",
	"for version in *; do",
	// A folder without the command is none DevHub delivered it in.
	`\t[ -f "$version/bin/${REMOTE_CLI_NAME}" ] || continue`,
	`\t[ -n "$(find "$version" -prune -type d -mtime +${String(LEFT_OVER_DAYS)})" ] || continue`,
	'\tcase $running in *"/$version/"*) continue ;; esac',
	// 1 is "no launcher names it"; 2 is a launcher that could not be read.
	`\tgrep -qF -- "/$version/" "$2"/${REMOTE_CLI_DIRECTORY_PREFIX}-*/${REMOTE_CLI_NAME} 2>/dev/null`,
	"\t[ $? -eq 1 ] || continue",
	'\trm -rf -- "$version" && echo "$version"',
	"done",
	"exit 0",
].join("\n");

/** What the launcher asks of the host it is written on. */
export interface LauncherHost extends Pick<Runtime, "id" | "home"> {
	readonly sh: ToolMachine["sh"];
	/** The `devhub` command's path there, installed; throws why it is not. */
	devhub(): Promise<string>;
	/**
	 * This host's socket of DevHub's here, made answerable at `remote` there:
	 * its `unreachable` is why it is not, now. The shim and skills
	 * (`prepare`) are written either way — run from over there they say the
	 * same fact in the place a person is actually looking — so this is never a
	 * throw; only while another DevHub holds the socket are they left as its.
	 */
	publish(of: Forwarding): Promise<Pick<TerminalLauncher, "unreachable">>;
}

export class HostLauncher {
	readonly #host: LauncherHost;

	constructor(host: LauncherHost) {
		this.#host = host;
	}

	/**
	 * DevHub's own programs on that machine — the `devhub` command and the
	 * `/devhub` skill naming it — installed, with the socket the command
	 * talks to made answerable over there by `publish`. So there
	 * is one protocol and one answering side.
	 *
	 * The command is this app's own static Go binary for that platform
	 * (`ToolDelivery` `devhub`, from `out/cli`, under
	 * `~/.devhub-server/devhub/<version>`), so nothing over there
	 * needs a Node, glibc or anything else to run it (`docs/devhub-cli.md`).
	 * What goes on a pane's PATH is a shim beside it that names the socket
	 * and the machine and `exec`s it: two facts the binary cannot discover,
	 * written into a file rather than exported, because `DEVHUB_*` is a
	 * family a terminal is not supposed to inherit.
	 *
	 * Each call installs: that it is once a machine, and again after a
	 * failure, is `DevhubCommands`'.
	 */
	async install(spec: TerminalLauncherSpec): Promise<TerminalLauncher> {
		// The same install as the pane tools' clipboard scripts run
		// (`devhubProgram`): one, whichever asks first.
		const program = await this.#host.devhub();
		const paths = remoteTerminalPaths({
			home: await this.#host.home(),
			controlSocketPath: spec.controlSocketPath,
		});
		// Housekeeping: nothing waits for it, and its failure is only logged.
		void this.#removeLeftOver(paths, program).catch((failure: unknown) => {
			console.error(
				`[devhub] ${this.#host.id}: could not look for older builds' devhub commands: ${failureText(failure)}`,
			);
		});
		let skill: TerminalLauncher["skill"];
		let unwritten: { readonly why: unknown } | undefined;
		const socket = await this.#host.publish({
			remote: paths.socket,
			local: await spec.roadSocket(),
			cli: paths.skill.cli,
			holder: spec.holder,
			prepare: async () => {
				try {
					({ skill } = await this.#write(paths, spec, program));
					unwritten = undefined;
				} catch (failure: unknown) {
					unwritten = { why: failure };
					throw failure;
				}
			},
			onStatusChange: spec.onStatusChange,
		});
		if (unwritten !== undefined) throw unwritten.why;
		return {
			get unreachable() {
				return socket.unreachable;
			},
			binDirectory: paths.cliBinDirectory,
			get skill() {
				return skill;
			},
		};
	}

	/** Take away the commands of older builds that nothing there uses. */
	async #removeLeftOver(
		paths: RemoteTerminalPaths,
		program: string,
	): Promise<void> {
		// `<commands>/<version>/bin/devhub`.
		const commands = posix.dirname(posix.dirname(posix.dirname(program)));
		const result = await this.#host.sh(REMOVE_LEFT_OVER, {
			args: [commands, paths.directory],
		});
		if (result.code !== 0) throw saidFileError(commands, result);
		const removed = result.stdout.toString("utf8").split("\n").filter(Boolean);
		if (removed.length > 0)
			console.log(
				`[devhub] ${this.#host.id}: removed the devhub commands of older builds, unused for ${String(LEFT_OVER_DAYS)} days, from ${commands}: ${removed.join(", ")}`,
			);
	}

	/** Write the shim and skills on the host. */
	async #write(
		paths: RemoteTerminalPaths,
		spec: TerminalLauncherSpec,
		program: string,
	): Promise<Pick<TerminalLauncher, "skill">> {
		const shim = remoteCliScript(program, {
			controlSocket: paths.socket,
			machine: this.#host.id,
		});
		const skills = spec.skillTexts?.(paths.skill.cli);
		const skillText = skills?.["devhub"];
		const others = Object.entries(skills ?? {}).filter(
			([name]) => name !== "devhub",
		);
		const skillDirectory = posix.dirname(paths.skill.skillFile);
		const result = await this.#host.sh(WRITE_SCRIPT, {
			args: [
				paths.directory,
				paths.cliBinDirectory,
				paths.skill.cli,
				shim,
				...(skillText === undefined
					? []
					: [
							paths.skill.root,
							skillDirectory,
							paths.skill.skillFile,
							...others.flatMap(([name, text]) => {
								const file = skillFileIn(paths.skill.root, name);
								return [posix.dirname(file), file, text];
							}),
						]),
			],
			...(skillText === undefined
				? {}
				: { stdin: Buffer.from(skillText, "utf8") }),
		});
		const said = programWhy(result.stderr);
		switch (result.code) {
			case 0:
				break;
			case 11:
				throw saidFileError(paths.directory, result);
			case 12:
				throw saidFileError(paths.skill.cli, result);
			case 13:
				console.error(
					`[devhub] ${this.#host.id}: could not make the /devhub skill directory: ${said}`,
				);
				return {};
			case 14:
				console.error(
					`[devhub] ${this.#host.id}: could not write the /devhub skill: ${String(saidFileError(paths.skill.skillFile, result))}`,
				);
				return {};
			default:
				throw saidFileError(paths.directory, result);
		}
		return skillText === undefined
			? {}
			: {
					skill: paths.skill,
				};
	}
}
