/**
 * Whether the ssh client is the pinned one, and the control directory clear of
 * masters an earlier ssh made (`docs/remote-ssh.md`, "DevHub's own ssh").
 *
 * Both are facts about this machine, not about a host, so every `SshRuntime`
 * waits on the same answer. A failure is never kept: the next ssh asks again (a
 * build:binaries run, an app put back, a directory made writable).
 */

import { type ExecResult } from "./runtime.js";
import { whyFailed } from "./machineScript.js";
import { firstSaid } from "../../model/cutText.js";
import { PRIVATE_FILE } from "../../model/atomicFile.js";
import { isMissing } from "../../model/isMissing.js";
import { endedAs, succeeded } from "../../model/endedWords.js";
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

export interface SshNotice {
	/**
	 * `client`: it does not run. `sweep`: masters an earlier ssh left would not
	 * stop.
	 */
	readonly kind: "client" | "sweep" | "unsupportedOption";
	/** The control directory, or the config's line and option. */
	readonly of?: string;
	/** Undefined: it no longer is so. */
	readonly text: string | undefined;
}

type NoticeListener = (notice: SshNotice) => void;
const noticeListeners = new Listeners<NoticeListener>();

export function onSshNotice(listener: NoticeListener): () => void {
	return noticeListeners.add(listener);
}

export function sshNotice(notice: SshNotice): void {
	noticeListeners.tellAll((error) => {
		console.error("[devhub] ssh: a notice listener threw", failureStack(error));
	}, notice);
}

function sshTrouble(notice: SshNotice & { readonly text: string }): void {
	console.error(`[devhub] ssh: ${notice.text}`);
	sshNotice(notice);
}

/** As ssh says it (`readconf.c`, `oUnsupported`). */
const UNSUPPORTED_OPTION = /^(.+ line \d+): Unsupported option "([^"]+)"$/u;

const unsupportedSaid = new Set<string>();

/**
 * A fault in DevHub's build, not in the config (`docs/remote-ssh.md`, "DevHub's
 * own ssh"), whichever host's `-G` showed it. Returns what it said.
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

/** By the client's path, then by the version it is to be. */
const clients = new Map<string, Map<string, Promise<void>>>();

/**
 * A yes is kept for this run, until a spawn of it fails (`sshClientGone`).
 *
 * Integrity is the build's (sha256 pins) and the signature's; this is the check
 * that the file at the path is the program it was meant to be.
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
		asked.catch(() => {
			if (checked.get(version) === asked) checked.delete(version);
		});
	}
	return ready;
}

/**
 * It is gone, or no longer executable, since it was checked: the next ssh asks
 * again.
 */
export function sshClientGone(path: string): NamedFailure {
	clients.delete(path);
	return clientUnusable(bundledSshMissing(path));
}

function clientUnusable(reason: string): NamedFailure {
	sshTrouble({ kind: "client", text: reason });
	return failureSaying("workspace_unavailable", reason);
}

/**
 * The spawn's own `ENOENT` or `EACCES`. `runBounded` says `unavailable`, which
 * for any other program means "not there on that machine"; here it is DevHub's
 * own ssh, on this one.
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

/** For tests. */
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
		throw clientUnusable(reason);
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
	if (!succeeded(ran)) {
		// A wrong architecture, or a signal: macOS kills a binary whose signature it
		// refuses.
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

export const CONTROL_STAMP = ".openssh";

/** `build`: `bundledSshBuild`'s. */
export function controlStamp(version: string, build: string): string {
	const { says } = versionAnswer("openssh", version);
	return build === "" ? says : `${says} tools-${build}`;
}

const directories = new Map<string, Promise<readonly string[]>>();

/**
 * Once per directory, before any master is opened there (`docs/remote-ssh.md`,
 * "DevHub's own ssh"). Resolves with those that would not stop, each with why.
 *
 * One left running would be adopted by `ControlMaster=auto` and carry every
 * byte through the ssh that made it, or be orphaned under a `%C` that now
 * expands differently and hold its `-L` ports.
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
		const forget = (): void => {
			if (directories.get(directory) === asked) directories.delete(directory);
		};
		asked.then((refused) => {
			if (refused.length > 0) forget();
		}, forget);
	}
	return swept;
}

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

/** Said as such, not as the sweep's. */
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
			refused.push(`${socket}: ${failureText(failure)}`);
			continue;
		}
		if (succeeded(result)) {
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
