/**
 * The ssh client itself, before any host: is it the pinned one, and is the
 * control directory clear of masters an earlier ssh made.
 *
 * Both are facts about this machine, not about a host, so every `SshRuntime`
 * waits on the same answer (`SshRuntime#prepare`): the client is asked once
 * per path and version, the directory once per directory — for as long as
 * the answer is yes. A failure is never kept: the next ssh asks again (a
 * build:binaries run, an app put back, a directory made writable). A runtime
 * whose client fails these fails that operation with the reason; nothing
 * falls back to another ssh.
 */

import { type ExecResult } from "./runtime.js";
import { whyFailed } from "./machineScript.js";
import { firstSaid } from "../../model/cutText.js";
import { PRIVATE_FILE } from "../../model/atomicFile.js";
import { isMissing } from "../../model/isMissing.js";
import { endedAs } from "../../model/endedWords.js";
import { failureSaying } from "../../model/failure.js";
import { isRecord } from "../../model/record.js";
import { controlPathOption } from "./sshOptions.js";
import { Listeners } from "../../model/listeners.js";
import { isRunnable } from "./runnable.js";
import { readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	failureText,
	failureStack,
	NamedFailure,
} from "../../model/failure.js";
import { OperationDeadline, runBounded } from "../terminal/command.js";
import { ProgramFailure, runToEnd } from "../terminal/programRun.js";
import {
	CancellationToken,
	noProgram,
	PortFailure,
} from "../terminal/ports.js";
import { bundledSshMissing, bundledSshSpaced } from "./bundledSsh.js";
import { programSaid, programWhy } from "../../model/programSaid.js";
import { answersVersion, versionAnswer } from "../shell/toolVersion.js";
import { PROBE_LIMITS, PROBE_TIMEOUT_MS } from "./remoteScript.js";

// --- notices ------------------------------------------------------------------

/** One thing the ssh client has to say to the person, of its kind. */
export interface SshNotice {
	/** The client itself does not run; masters an earlier ssh left would not stop; an option it was built without. */
	readonly kind: "client" | "sweep" | "unsupportedOption";
	/** Which of the kind, where there can be more: the control directory, the config's line and option. */
	readonly of?: string;
	/** What is so; undefined: it no longer is. */
	readonly text: string | undefined;
}

type NoticeListener = (notice: SshNotice) => void;
const noticeListeners = new Listeners<NoticeListener>();

/**
 * Hear what the ssh client has to say to the person. Returns the way to
 * stop.
 */
export function onSshNotice(listener: NoticeListener): () => void {
	return noticeListeners.add(listener);
}

/** Say one, to whoever listens (`appController`'s notices). */
export function sshNotice(notice: SshNotice): void {
	noticeListeners.tellAll((error) => {
		console.error("[devhub] ssh: a notice listener threw", failureStack(error));
	}, notice);
}

/** Say what is wrong, on the log too. */
function sshTrouble(notice: SshNotice & { readonly text: string }): void {
	console.error(`[devhub] ssh: ${notice.text}`);
	sshNotice(notice);
}

// --- a build anomaly ------------------------------------------------------------

/**
 * ssh's own line for an option it was built without (`readconf.c`,
 * `oUnsupported`): `<file> line N: Unsupported option "x"`.
 */
const UNSUPPORTED_OPTION = /^(.+ line \d+): Unsupported option "([^"]+)"$/u;

const unsupportedSaid = new Set<string>();

/**
 * An option the person's (or the system's) ssh config sets that DevHub's ssh
 * was built without. DevHub's build carries every option a desktop's own
 * config sets — GSSAPI included, from the OS (`scripts/build_openssh.py`) —
 * so one here is a fault in that build, not in the config: said as an error,
 * once per `file line N: option` in this run, whichever host's `-G` showed it,
 * and never taken out of ssh's stderr (docs/remote-ssh.md, "DevHub's own
 * ssh"). Returns what it said.
 */
export function sayUnsupportedOptions(stderr: string): string[] {
	const said: string[] = [];
	for (const line of stderr.split("\n")) {
		const match = UNSUPPORTED_OPTION.exec(line.trim());
		if (match === null) continue;
		const key = `${match[1] ?? ""}: ${match[2] ?? ""}`;
		if (unsupportedSaid.has(key)) continue;
		unsupportedSaid.add(key);
		const text =
			`DevHub's ssh was built without an option your ssh configuration ` +
			`sets (${key}): it ignores it, and prints so before every command's ` +
			"output. That is a fault in DevHub's build of OpenSSH, not in your " +
			"configuration; please report it.";
		sshTrouble({ kind: "unsupportedOption", of: key, text });
		said.push(text);
	}
	return said;
}

// --- the client ---------------------------------------------------------------

/** Per client's path, per version it is to be: whether it is. */
const clients = new Map<string, Map<string, Promise<void>>>();

/**
 * The client at `path` is there, can be named in a jump's command, starts,
 * and is OpenSSH `version`. A yes is kept per path and version for this run;
 * a refusal is not, so the next ssh asks again, and so is a client whose
 * spawn later fails (`sshClientGone`).
 *
 * Integrity is the build's (sha256 pins) and the signature's (macOS kills a
 * binary whose signature does not match, which arrives here as "did not
 * start"); this is the check that the file at the path is the program it
 * was meant to be, at the first use.
 */
export function sshClientReady(
	path: string,
	version: string,
	env: Readonly<Record<string, string | undefined>>,
): Promise<void> {
	const checked = clients.get(path) ?? new Map<string, Promise<void>>();
	clients.set(path, checked);
	let ready = checked.get(version);
	if (ready === undefined) {
		const asked = checkClient(path, version, env);
		ready = asked;
		checked.set(version, asked);
		// Only a yes is kept: a refusal is asked again by the next ssh.
		asked.catch(() => {
			if (checked.get(version) === asked) checked.delete(version);
		});
	}
	return ready;
}

/**
 * The client at `path` could not be started at all: it is gone (or no longer
 * executable) since it was checked. Forgets the check, so the next ssh asks
 * again, and is told what a build without one is told.
 */
export function sshClientGone(path: string): NamedFailure {
	clients.delete(path);
	const reason = bundledSshMissing(path);
	sshTrouble({ kind: "client", text: reason });
	return failureSaying("workspace_unavailable", reason);
}

/**
 * Whether a failure of running the client is the client not starting: the
 * spawn's own `ENOENT` or `EACCES` (`runBounded` says `unavailable`, which
 * for any other program means "not there on that machine" — here it is
 * DevHub's own ssh, on this one).
 */
export function isClientSpawnFailure(failure: unknown): boolean {
	if (!(failure instanceof PortFailure) || failure.code !== "unavailable") {
		return false;
	}
	const cause = (failure as { cause?: unknown }).cause;
	const code =
		isRecord(cause) && "code" in cause
			? (cause as { code?: unknown }).code
			: undefined;
	return noProgram(code);
}

/** For tests: ask every client again. */
export function forgetSshClients(): void {
	clients.clear();
	directories.clear();
	unsupportedSaid.clear();
}

async function checkClient(
	path: string,
	version: string,
	env: Readonly<Record<string, string | undefined>>,
): Promise<void> {
	const refuse = (reason: string): never => {
		sshTrouble({ kind: "client", text: reason });
		throw failureSaying("workspace_unavailable", reason);
	};
	if (version === "") {
		refuse(
			"This build of DevHub pins no OpenSSH version (product.json has no " +
				"opensshVersion), so it cannot tell its own ssh from another; SSH " +
				"Workspaces do not run without it.",
		);
	}
	if (/\s/u.test(path)) refuse(bundledSshSpaced(path));
	if (!isRunnable(path)) refuse(bundledSshMissing(path));
	const { flag, says } = versionAnswer("openssh", version);
	const notStarted = (how: string): never =>
		refuse(`DevHub's ssh at ${path} did not start (${how}); expected ${says}.`);
	const ran = await runToEnd({
		file: path,
		args: [flag],
		env,
		timeoutMs: PROBE_TIMEOUT_MS,
	}).catch((failure: unknown) => {
		if (!(failure instanceof ProgramFailure)) throw failure;
		// Gone, or not executable, since `isRunnable` looked.
		if (failure.end === "missing") return refuse(bundledSshMissing(path));
		return notStarted(failure.message);
	});
	const said = ran.stderr.toString("utf8");
	if (ran.code !== 0) {
		// A wrong architecture, a signal (a signature macOS refused kills it):
		// the program did not run as one.
		const why = programWhy(said);
		notStarted(`${endedAs(ran)}${why === "" ? "" : `: ${why}`}`);
	}
	if (!answersVersion(said, says)) {
		refuse(
			`DevHub's ssh at ${path} reports ${JSON.stringify(firstSaid(programSaid(said)))}; ` +
				`expected ${says}.`,
		);
	}
	sshNotice({ kind: "client", text: undefined });
}

// --- the control directory -------------------------------------------------------

/** The stamp: which ssh makes the masters in a control directory. */
export const CONTROL_STAMP = ".openssh";

/**
 * What the stamp says for a client: its OpenSSH version and which build of it
 * this is (`bundledSshBuild`, its key in DevHub's tools), since one OpenSSH
 * can be built again with other options.
 */
export function controlStamp(version: string, build: string): string {
	const { says } = versionAnswer("openssh", version);
	return build === "" ? says : `${says} tools-${build}`;
}

const directories = new Map<string, Promise<readonly string[]>>();

/**
 * Masters an earlier ssh made in `directory`, stopped — once per directory,
 * before any master is opened there (`docs/remote-ssh.md`, "DevHub's own
 * ssh").
 *
 * A master outlives the app (`ControlPersist`), and the one an earlier ssh
 * made — the system's, before DevHub carried its own; an earlier build,
 * after an update — would otherwise be adopted by `ControlMaster=auto` and
 * carry every byte through that ssh, or be orphaned under a `%C` that now
 * expands differently and hold its `-L` ports. So the stamp
 * `<directory>/.openssh` says which build made the masters there
 * (`controlStamp`), and when it is missing or another, every socket in the
 * directory is asked to stop:
 *
 * - `-O stop`, not `-O exit`: the master stops listening (and unlinks its
 *   socket), so nothing new is adopted, and every session open on it runs on
 *   until it ends — then the master goes, and its forwards with it. A
 *   person's live session is never cut; a port held by one is held until it
 *   ends, and the forward that wanted it says so.
 * - `-F none`: the person's config is not read, so an option DevHub's ssh
 *   rejects (`UseKeychain` with no `IgnoreUnknown`) cannot stop the stop; the
 *   socket is named, and nothing else is needed.
 * - a socket that does not answer is a dead file, and is removed;
 * - a socket that answers and refuses, or does not answer in time, is said
 *   (the returned reasons, logged and on a notice), the stamp is not
 *   written, and nothing is kept: the next ssh asks again.
 *
 * The sweep itself failing — the directory unreadable, the stamp unwritable,
 * the client gone — rejects with the reason, said the same way, and is not
 * kept: the next ssh sweeps again.
 */
export function controlDirectorySwept(
	directory: string,
	sshPath: string,
	stamp: string,
	env: Readonly<Record<string, string | undefined>>,
): Promise<readonly string[]> {
	let swept = directories.get(directory);
	if (swept === undefined) {
		const asked = sweep(directory, sshPath, stamp, env);
		swept = asked;
		directories.set(directory, asked);
		// Only a clean sweep is kept: a master that refused or did not answer
		// in time is asked again at the next ssh, as is a sweep that failed.
		const forget = (): void => {
			if (directories.get(directory) === asked) directories.delete(directory);
		};
		asked.then((refused) => {
			if (refused.length > 0) forget();
		}, forget);
	}
	return swept;
}

/** The argv that asks the master at `socket` to stop. */
export function stopMasterArgv(socket: string): string[] {
	return ["-F", "none", "-o", controlPathOption(socket), "-O", "stop", "_"];
}

async function sweep(
	directory: string,
	sshPath: string,
	wanted: string,
	env: Readonly<Record<string, string | undefined>>,
): Promise<readonly string[]> {
	try {
		return await sweepOnce(directory, sshPath, wanted, env);
	} catch (failure: unknown) {
		if (failure instanceof ClientGone) throw failure.said;
		const reason =
			`DevHub could not check ${directory} for ssh masters an earlier ssh ` +
			`left (${failureText(failure)}), so it opens none there yet; it ` +
			"tries again at the next ssh.";
		sshTrouble({ kind: "sweep", of: directory, text: reason });
		throw failureSaying("workspace_unavailable", reason);
	}
}

/** The client could not be started during the sweep: said as such, not as the sweep's. */
class ClientGone extends Error {
	constructor(readonly said: NamedFailure) {
		super(said.message);
	}
}

async function sweepOnce(
	directory: string,
	sshPath: string,
	wanted: string,
	env: Readonly<Record<string, string | undefined>>,
): Promise<readonly string[]> {
	const stamp = join(directory, CONTROL_STAMP);
	const made = await readFile(stamp, "utf8").then(
		(text) => text.trim(),
		(failure: NodeJS.ErrnoException) => {
			if (isMissing(failure)) return undefined;
			throw failure;
		},
	);
	if (made === wanted) return [];
	const sockets = (await readdir(directory, { withFileTypes: true }))
		.filter((entry) => entry.isSocket())
		.map((entry) => join(directory, entry.name));
	const refused: string[] = [];
	for (const socket of sockets) {
		let result: ExecResult;
		try {
			result = await runBounded(
				{ file: sshPath, args: stopMasterArgv(socket), cwd: undefined, env },
				OperationDeadline.in(PROBE_TIMEOUT_MS),
				new CancellationToken(),
				PROBE_LIMITS,
			);
		} catch (failure: unknown) {
			if (isClientSpawnFailure(failure)) {
				throw new ClientGone(sshClientGone(sshPath));
			}
			// A master that did not answer in time, or an ssh that failed some
			// other way: said, and asked again next start.
			refused.push(`${socket}: ${failureText(failure)}`);
			continue;
		}
		if (result.code === 0) {
			console.info(
				`[devhub] ssh: stopped the master at ${socket}, made by ` +
					`${made ?? "an ssh before DevHub carried its own"}; its open ` +
					`sessions run on until they end`,
			);
		} else if (
			/control socket connect\(.*\): (connection refused|no such file)/iu.test(
				result.stderr.toString("utf8"),
			)
		) {
			await unlink(socket).catch((failure: NodeJS.ErrnoException) => {
				if (!isMissing(failure)) throw failure;
			});
			console.info(
				`[devhub] ssh: removed ${socket}, a control socket nothing answers on`,
			);
		} else {
			refused.push(`${socket}: ${whyFailed(result)}`);
		}
	}
	if (refused.length === 0) {
		await writeFile(stamp, `${wanted}\n`, { mode: PRIVATE_FILE });
		sshNotice({ kind: "sweep", of: directory, text: undefined });
		return [];
	}
	const reason =
		`DevHub could not stop ${String(refused.length)} ssh ` +
		`master${refused.length === 1 ? "" : "s"} an earlier ssh left in ${directory} ` +
		`(${refused.join("; ")}). DevHub's own ssh may adopt or collide with ` +
		"them; it asks again at the next ssh.";
	sshTrouble({ kind: "sweep", of: directory, text: reason });
	return refused;
}
