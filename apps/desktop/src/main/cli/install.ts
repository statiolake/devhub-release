/**
 * Putting `devhub` on the PATH.
 *
 * VS Code installs `code` by dropping a small shell script into a directory
 * that is already on the PATH; this does the same thing for the same reason.
 * The script is *generated* rather than symlinked because it is the one place
 * the absolute facts a CLI cannot discover on its own are recorded: which
 * `devhub` binary is this app's (`out/cli/<os>-<arch>/devhub`, built from
 * `cli/` by the app build — `docs/devhub-cli.md`), which socket the app it
 * belongs to is listening on, and how to start that app when nothing is
 * listening there. A symlink would make the CLI guess the last two, and a
 * guess that is usually right is the worst kind.
 *
 * It is run as DevHub's own command-line command, "DevHub: Install 'devhub'
 * command in PATH" (`install_cli`: the menu bar's DevHub menu, or
 * `Cmd+Q :`), which `AppCommands` answers by calling `installLauncher` —
 * DevHub's and not a workbench's, because the launcher belongs to DevHub and
 * DevHub has no workbench to run a command in.
 *
 * Consequence, and it is stated in the script itself: moving or reinstalling
 * DevHub invalidates the launcher, and the command has to be run again.
 *
 * `sudo` is never used, and never offered. If `/usr/local/bin` is not writable
 * the launcher goes to `~/.local/bin` and the person is told, in the same
 * sentence, what to add to their PATH if it is not there already. Silently
 * escalating to root to write a file into a system directory is not something
 * a menu command gets to do.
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
 * it: DevHub's own command-line command (`install_cli` in `model/commands.ts`), on
 * `Cmd+Q :` whichever editor a Workspace has. The Go command says the same
 * words (`cli/launch.go`; the two are held together by
 * `cli/testdata/known.json`).
 */
export const INSTALL_COMMAND_HINT = `DevHub のコマンドライン (${defaultKeysSaid("open_command_line")}) の「${commandTitle("install_cli")}」`;

/**
 * How this DevHub is started when the `devhub` command finds it is not
 * running. Recorded by the app that installs the launcher, because the app is
 * the only thing that knows how it was itself started:
 *
 *   - a DevHub run from a checkout: `apps/desktop/scripts/dev.sh`, which is
 *     how such a DevHub is started and the only way it can be; the profile
 *     rides along in the environment, which is where `dev.sh` reads it from;
 *   - a packaged DevHub: `open -a <the .app that is running> --background`.
 *     The path rather than the bundle identifier, because a DevHub never
 *     launched from the Finder is not known to Launch Services and `open -b`
 *     would call it not installed; `--background` because the request that
 *     follows decides whether DevHub comes forward.
 *
 * Told apart by what is on disk: `dev.sh` is there or it is not.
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

/** Which DevHub a launcher runs, and how. */
export interface LauncherRequest
	extends Required<
		Pick<DevhubReached, "controlSocket" | "profile" | "launchCommand">
	> {
	/** The `devhub` binary the launcher execs: this app's, for this machine. */
	readonly cliBinary: string;
	/**
	 * What the launcher is called, and which DevHub it belongs to.
	 *
	 * A profile installs its own command — `devhub` for the default one,
	 * `devhub-dev` for a development profile — so a second DevHub does not
	 * quietly take the first one's name in the PATH. The profile travels in the
	 * script as well, because everything the CLI spawns — `dev.sh` above all —
	 * has to land on the same DevHub the socket belongs to.
	 */
	readonly commandName: string;
}

export interface InstallRequest extends LauncherRequest {
	readonly home: string;
	/** The PATH the installing process sees, for the "add this" advice. */
	readonly pathValue: string;
	/** Overridden by the tests; production uses the two real candidates. */
	readonly candidates?: readonly string[];
}

export interface InstallResult {
	readonly launcherPath: string;
	readonly message: string;
}

/** In order of preference: the shared one first, then the per-user one. */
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
		// Not a fallback that hides a failure: this is the question being
		// asked. An unwritable /usr/local/bin is the ordinary case on a Mac
		// with no Homebrew, and the answer is the next candidate.
		return false;
	}
}

/**
 * Whether what is at `path` may be replaced with a launcher: nothing, or a
 * launcher DevHub wrote, which names the control socket it goes to
 * (`devhubLine`). One that cannot be read is not known to be.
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
 * Write the launcher into the first candidate directory that will take it.
 *
 * Throws if none will. A command that reported success while having installed
 * nothing is exactly the silent lie this codebase does not permit.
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
