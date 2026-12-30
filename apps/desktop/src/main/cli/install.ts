/**
 * Putting `devhub` on the PATH: a small shell script in a directory that is
 * already on it, as VS Code installs `code`. *Generated* rather than symlinked
 * because it records what a CLI cannot discover on its own: which `devhub`
 * binary is this app's, which socket the app listens on, and how to start that
 * app when nothing is listening there. A symlink would make the CLI guess the
 * last two, and a guess that is usually right is the worst kind.
 *
 * So moving or reinstalling DevHub invalidates the launcher, and the command
 * has to be run again, which the script itself says.
 *
 * `sudo` is never used, and never offered. If the shared directory is not
 * writable the launcher goes to the person's own, and the person is told, in
 * the same sentence, what to add to their PATH if it is not there already.
 * Silently escalating to root to write a file into a system directory is not
 * something a menu command gets to do.
 */

import { isTaken } from "../whereReally.js";
import { commandTitle, defaultKeysSaid } from "../../model/commands.js";
import {
	accessSync,
	constants,
	existsSync,
	mkdirSync,
	readFileSync,
} from "node:fs";
import { join, resolve as resolvePath } from "node:path";
import { pathFolders } from "../../model/pathNames.js";
import {
	DEVHUB_VARIABLES,
	type DevhubReached,
	devhubLine,
} from "./devhubLine.js";
import { GENERATED } from "../../model/shellQuote.js";
import { writeFileAtomic } from "../../model/atomicFile.js";
import { Refusal } from "../../model/refusal.js";
import { isWithin } from "../../model/pathWithin.js";

/**
 * What writes the launcher, as every sentence that sends a person to it says
 * it. The Go command says the same words (`cli/launch.go`;
 * `cli/testdata/known.json` holds the two together).
 */
export const INSTALL_COMMAND_HINT = `DevHub のコマンドライン (${defaultKeysSaid("open_command_line")}) の「${commandTitle("install_cli")}」`;

/**
 * How this DevHub is started when the `devhub` command finds it is not running.
 * Written down by the app, the only thing that knows how it was itself started:
 *
 * - a DevHub run from a checkout: its `dev.sh`, the only way it can be; the
 *   profile rides along in the environment, which is where `dev.sh` reads it
 *   from;
 * - a packaged DevHub: the path of the `.app` that is running rather than the
 *   bundle identifier, because a DevHub never launched from the Finder is not
 *   known to Launch Services and `open -b` would call it not installed;
 *   `--background` because the request that follows decides whether DevHub
 *   comes forward.
 */
export function launchCommandFor(
	appRoot: string,
	exists: (path: string) => boolean = existsSync,
): readonly string[] {
	const devScript = join(appRoot, "scripts", "dev.sh");
	if (exists(devScript)) return [devScript];
	const bundle = resolvePath(appRoot, "..", "..", "..");
	return ["/usr/bin/open", "-a", bundle, "--background"];
}

export interface LauncherRequest
	extends Required<
		Pick<DevhubReached, "controlSocket" | "profile" | "launchCommand">
	> {
	readonly cliBinary: string;
	/**
	 * A profile installs its own command (`devhub` for the default one,
	 * `devhub-dev` for a development profile), so a second DevHub does not quietly
	 * take the first one's name in the PATH. The profile travels in the script as
	 * well, because everything the CLI spawns, `dev.sh` above all, has to land on
	 * the same DevHub the socket belongs to.
	 */
	readonly commandName: string;
}

export interface InstallRequest extends LauncherRequest {
	readonly home: string;
	/** The PATH the installing process sees. */
	readonly pathValue: string;
	readonly candidates?: readonly string[];
}

export interface InstallResult {
	readonly launcherPath: string;
	readonly message: string;
}

/** In order of preference. */
export function defaultCandidates(home: string): readonly string[] {
	return ["/usr/local/bin", join(home, ".local", "bin")];
}

export function launcherScript(request: LauncherRequest): string {
	return [
		"#!/bin/sh",
		GENERATED,
		"#",
		"# DevHub を移したり入れ直したりしたら、もう一度",
		`# ${INSTALL_COMMAND_HINT} を実行してください。`,
		"# 下のパスは絶対パスで、この DevHub の中の 'devhub' バイナリを指します。",
		devhubLine(request, request.cliBinary, '"$@"'),
		"",
	].join("\n");
}

function isWritableDirectory(path: string): boolean {
	try {
		accessSync(path, constants.W_OK | constants.X_OK);
		return true;
	} catch {
		// Not a failure hidden: an unwritable shared directory is the ordinary case
		// on a Mac with no Homebrew, and the answer is the next candidate.
		return false;
	}
}

/**
 * Whether what is at `path` may be replaced with a launcher: nothing, or a
 * launcher DevHub wrote, which names the control socket it goes to. One that
 * cannot be read is not known to be.
 */
function isOurs(path: string): boolean {
	if (!isTaken(path)) return true;
	try {
		return readFileSync(path, "utf8").includes(DEVHUB_VARIABLES.controlSocket);
	} catch {
		return false;
	}
}

function onPath(directory: string, pathValue: string): boolean {
	return pathFolders(pathValue).includes(directory);
}

/**
 * Write the launcher into the first candidate directory that will take it;
 * throws if none will.
 */
export function installLauncher(request: InstallRequest): InstallResult {
	const candidates = request.candidates ?? defaultCandidates(request.home);
	const refused: string[] = [];
	for (const directory of candidates) {
		if (!isWritableDirectory(directory)) {
			// The per-user directory is ours to create; a system one is not.
			// `/` as the home is no person's, and holds the system's as well.
			if (request.home !== "/" && isWithin(directory, request.home)) {
				mkdirSync(directory, { recursive: true, mode: 0o755 });
			} else {
				refused.push(directory);
				continue;
			}
		}
		const launcherPath = join(directory, request.commandName);
		if (!isOurs(launcherPath))
			throw new Refusal(
				`${launcherPath} に、DevHub が書いたものではないファイルがあります。上書きしていません。要らないなら消すか、残すならほかの名前に変えてから、もう一度実行してください。`,
			);
		// A launcher in its place, never written through a link to elsewhere.
		writeFileAtomic(launcherPath, launcherScript(request), 0o755);
		return {
			launcherPath,
			message: installMessage(directory, launcherPath, refused, request),
		};
	}
	throw new Refusal(
		`ランチャーを置けるフォルダがありません: ${candidates.join(", ")}。どれかに書き込めるようにしてから、もう一度実行してください。`,
	);
}

function installMessage(
	directory: string,
	launcherPath: string,
	refused: readonly string[],
	request: InstallRequest,
): string {
	const parts = [
		`'${request.commandName}' コマンドを ${launcherPath} にインストールしました。`,
	];
	if (refused.length > 0) {
		parts.push(
			`${refused.join("、")} には書き込めないので使いませんでした (DevHub は sudo を使いません)。`,
		);
	}
	if (!onPath(directory, request.pathValue)) {
		parts.push(
			`${directory} は PATH に入っていません。たとえば export PATH="${directory}:$PATH" で加えてください。`,
		);
	}
	return parts.join(" ");
}
