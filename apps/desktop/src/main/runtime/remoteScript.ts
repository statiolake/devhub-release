/**
 * A script sent to another machine: how it is composed, how much of its
 * answer is read, and what its end means. Pure text on both ways; what
 * carries it is `RemoteShellRuntime.run`'s to say.
 */

import {
	type ExecLimits,
	type ExecResult,
	RuntimeFileError,
	type StreamEnd,
} from "./runtime.js";
import { shellQuote } from "../../model/shellQuote.js";
import { programWhy } from "../../model/programSaid.js";
import { type MachineNames, machinePrefix } from "../../model/machineName.js";
import { joined } from "../../model/japaneseSpacing.js";
import { portFailure, type PortFailure } from "../terminal/ports.js";
import { isEnvironmentName } from "../../model/agentProfile.js";

/**
 * The prefix every message composed into a remote script carries.
 *
 * A remote command may legitimately exit 127, and a remote command's own stderr
 * may legitimately say "not found". Neither can say this, because DevHub wrote
 * it, which is what makes "the program was not there" distinguishable from "the
 * program ran and was unhappy" over a transport that only returns a number.
 */
export const SCRIPT_MARKER = "devhub-exec:";

/** Bounds for the small answers the filesystem scripts give. */
export const PROBE_LIMITS: ExecLimits = {
	stdoutBytes: 1024 * 1024,
	stderrBytes: 8 * 1024,
	overflow: { kind: "truncate" },
};

/** How long a filesystem probe may go without an answer. */
export const PROBE_TIMEOUT_MS = 20_000;

/**
 * One remote command line, as one shell word.
 *
 * The shape is fixed so that every failure it can have is one DevHub wrote:
 * a working directory that is not there and a program that is not there both
 * end at `SCRIPT_MARKER` and exit 127, which is how `exec` gives the same
 * `unavailable` answer `spawn`'s `ENOENT` gives locally. Everything after that
 * is the caller's command, `exec`'d so that the shell is replaced and the exit
 * status is the command's own.
 *
 * `cd -P` and not `cd`: `chdir` is what `spawn` does locally, and it resolves
 * symlinks, so a `pwd` in the command sees the physical path on both machines.
 * A logical `cd` would leave `$PWD` naming a symlink and make the same command
 * answer two different things depending on which machine it ran on.
 *
 * The environment is *added* to the remote login shell's, not substituted for
 * it — `export K=V` and never `ssh -o SendEnv`, which needs the far end's
 * `AcceptEnv` and produces a variable that silently does not arrive.
 */
export function remoteScript(request: {
	readonly argv: readonly string[];
	readonly cwd?: string | undefined;
	readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}): string {
	const program = request.argv[0];
	if (program === undefined) {
		throw new Error("a runtime exec needs a program to run");
	}
	const lines: string[] = [];
	if (request.cwd !== undefined) {
		lines.push(
			`cd -P -- ${shellQuote(request.cwd)} 2>/dev/null || ` +
				`{ echo ${shellQuote(`${SCRIPT_MARKER} no directory ${request.cwd}`)} >&2; exit 127; }`,
		);
	}
	for (const [key, value] of Object.entries(request.env ?? {})) {
		if (value === undefined) continue;
		if (!isEnvironmentName(key)) {
			throw new Error(`${key} is not a name a shell can export`);
		}
		lines.push(`export ${key}=${shellQuote(value)}`);
	}
	lines.push(
		`command -v -- ${shellQuote(program)} >/dev/null 2>&1 || ` +
			`{ echo ${shellQuote(`${SCRIPT_MARKER} no program ${program}`)} >&2; exit 127; }`,
	);
	lines.push(`exec ${request.argv.map(shellQuote).join(" ")}`);
	return lines.join("\n");
}

/**
 * The errno behind a POSIX tool's complaint.
 *
 * `stat`, `ls` and `head` all print `strerror` at the end of their message, on
 * GNU and on BSD alike — the two differ in what comes *before* it (`ls: cannot
 * access 'p': …` against `ls: p: …`), which is exactly the part this does not
 * read. So there is one table rather than one per platform, and a message it
 * does not recognise keeps its own words instead of being rounded to the
 * nearest errno: `RuntimeFileError` carries "could not look", and a wrong errno
 * is worse than an unfamiliar sentence.
 */
export function errnoFromMessage(message: string): string | undefined {
	const text = message.toLowerCase();
	if (
		text.includes("no such file or directory") ||
		// dash's words for a file made in a folder that is not there.
		text.includes("directory nonexistent")
	)
		return "ENOENT";
	if (text.includes("permission denied")) return "EACCES";
	if (text.includes("operation not permitted")) return "EPERM";
	if (text.includes("not a directory")) return "ENOTDIR";
	if (text.includes("is a directory")) return "EISDIR";
	if (text.includes("directory not empty")) return "ENOTEMPTY";
	if (text.includes("file name too long")) return "ENAMETOOLONG";
	if (text.includes("file exists")) return "EEXIST";
	if (text.includes("no space left on device")) return "ENOSPC";
	if (text.includes("disk quota exceeded")) return "EDQUOT";
	if (text.includes("file too large")) return "EFBIG";
	if (text.includes("text file busy")) return "ETXTBSY";
	if (text.includes("read-only file system")) return "EROFS";
	if (
		text.includes("too many levels of symbolic links") ||
		text.includes("symbolic link loop")
	) {
		return "ELOOP";
	}
	return undefined;
}

/** A command's refusal about `path`, named as Node names this machine's own. */
export function saidFileError(
	path: string,
	result: ExecResult,
): RuntimeFileError {
	const said = programWhy(result.stderr.toString("utf8"));
	return new RuntimeFileError(path, errnoFromMessage(said) ?? said);
}

/**
 * A command whose program or folder was never there on the machine `names`
 * names, an exec's or a stream's.
 *
 * Only the marker counts, for the reason `SCRIPT_MARKER` exists: a program
 * that ran and exited 127 of its own accord is an answer, not a refusal.
 */
export function scriptRefusal(
	end: Pick<StreamEnd, "code" | "stderr">,
	names: MachineNames,
): PortFailure | undefined {
	if (end.code !== 127) return undefined;
	const said = new RegExp(
		`^.*${SCRIPT_MARKER} no (program|directory) (.*)$`,
		"mu",
	).exec(end.stderr.toString("utf8"));
	if (said === null) return undefined;
	const [message, what, name] = said;
	const on = machinePrefix(names);
	return portFailure("unavailable", {
		reason: {
			message,
			shown:
				what === "program"
					? `${joined(on, "PATH に")} ${name ?? ""} が見つかりません。インストールしてから、もう一度試してください。`
					: `${joined(on, "フォルダ")} ${name ?? ""} が見つかりません。`,
		},
	});
}
