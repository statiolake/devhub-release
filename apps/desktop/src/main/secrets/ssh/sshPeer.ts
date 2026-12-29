/**
 * Who connected to a Unix socket of DevHub's: the process the kernel recorded
 * at `connect()`, and which of the processes it is asked about it descends
 * from. For a socket of DevHub's SSH agent (`docs/decisions/secrets.md`,
 * record 11) that is the socket's owner's root (an Agent's PTY program; for
 * DevHub's own ssh, each ssh process it runs to the socket's host, record 26); for the `devhub` command's
 * socket, the program of each PTY on this machine, and each of those ssh
 * processes (`cli/whoConnected.ts`, record 17).
 *
 * Node has no call for a Unix socket's peer. The kernel says it to whoever
 * holds the socket (`SO_PEERCRED` on Linux, `LOCAL_PEERPID` on macOS), so the
 * accepted connection's descriptor is shared, as descriptor 3, with one
 * short `sh` that asks the `devhub` command (`devhub __peer`, `cli/peer.go`)
 * and reads the peer's start at once (`started`, `PEER_SCRIPT`) — before
 * anything else is looked up, so the pid is read while the process that
 * connected is surely there. Then the roots are looked up, and a
 * second `sh` (`DESCENDS_SCRIPT`) walks the peer's parents in one `ps`
 * listing (`descends`) and checks the pid is still the process whose start
 * was read (`same`), so a pid given to another process meanwhile is not
 * taken for it.
 * The descriptor is passed by number (`stdio[3]`): passing the socket as a
 * stream would make Node stop reading it.
 *
 * The answer is one of three, never a guess: `within`, `outside`, or
 * `unknown` with why (the helper or `ps` could not say).
 */

import { limitLength } from "../../../model/amounts.js";
import { withoutStop } from "../../../model/cutText.js";
import { exitCodeWords, type ProgramSaid } from "../../../model/endedWords.js";
import { endedWords } from "../../../model/endedWords.js";
import type { Socket } from "node:net";

import { programSaid } from "../../../model/programSaid.js";
import { failureText } from "../../../model/failure.js";
import { SYSTEM_ENVIRONMENT } from "../../runtime/machineScript.js";
import { endGroup, spawnWithOwner } from "../../terminal/endsWithOwner.js";
import {
	DESCENDS_FUNCTION,
	PROCESS_START,
	TREE_FUNCTION,
} from "../../terminal/processTree.js";
import { ProgramFailure, runToEnd } from "../../terminal/programRun.js";
import { orLate } from "../../orLate.js";

/** The roots a peer is looked for under, as the caller's port says them. */
export type PeerRoots =
	| { readonly kind: "pids"; readonly pids: readonly number[] }
	/** There is no such process now, so the peer is under none: why. */
	| { readonly kind: "none"; readonly reason: string }
	/** It could not be read: why. */
	| { readonly kind: "unknown"; readonly reason: string };

/** What the check found about a connection's peer. */
export type PeerAnswer =
	/** The peer is `root`, one of the roots, or descended from it. */
	| {
			readonly kind: "within";
			readonly root: number;
			readonly pid: number;
			readonly command: string;
	  }
	/**
	 * The peer is not: not descended from a root, or there is no root
	 * (`none`: why), or it ended before it could be read (`pid` 0).
	 */
	| {
			readonly kind: "outside";
			readonly pid: number;
			readonly command: string;
			readonly none?: string;
	  }
	/** It could not be told: why, as a sentence. */
	| { readonly kind: "unknown"; readonly reason: string };

/** How long each step may take before the answer is `unknown`. */
const STEP_TIMEOUT_MS = 5000;

/** `PEER_SCRIPT`'s exit when the process that connected ended before it was read. */
const PEER_GONE = 4;

/** The `devhub` command's word that reads a socket's peer (`cli/testdata/known.json`). */
export const PEER_COMMAND = "__peer";

/**
 * `sh -c PEER_SCRIPT devhub-peer <devhub>`, with the connection as
 * descriptor 3: prints the peer's pid, its start (`started`) and its
 * command, a line each; exits 3 (the helper's reason on stderr) when the
 * peer cannot be read, and 4 when the process that connected ended before
 * its start was read.
 */
export const PEER_SCRIPT = `${PROCESS_START}
p=$("$1" ${PEER_COMMAND}) || exit 3
w=$(started "$p")
[ -n "$w" ] || exit ${String(PEER_GONE)}
c=$(LC_ALL=C ps -o comm= -p "$p" 2>/dev/null)
printf '%s\n%s\n%s\n' "$p" "$w" "$c"
`;

/**
 * `sh -c DESCENDS_SCRIPT devhub-descends <pid> <start> <root>…`: prints
 * `within <root>` when the process at pid is a root or descended from one
 * (`descends`) and is still the one that started at start (`same`),
 * `outside` otherwise.
 */
export const DESCENDS_SCRIPT = `${PROCESS_START}
${TREE_FUNCTION}
${DESCENDS_FUNCTION}
p=$1
w=$2
shift 2
if r=$(descends "$p" "$@") && same "$p" "$w"; then echo "within $r"; else echo outside; fi
`;

/** The descriptor of an accepted Unix socket, or undefined (Node does not say it). */
export function socketDescriptor(socket: Socket): number | undefined {
	const fd = (socket as unknown as { _handle?: { fd?: unknown } })._handle?.fd;
	return typeof fd === "number" && fd >= 0 ? fd : undefined;
}

interface Ran extends ProgramSaid {
	/** Why it did not run to its end: it could not start, or took too long. */
	readonly failed?: string;
}

/**
 * One `sh -c script` with `fd` as descriptor 3, bounded. Started here, in
 * main: a descriptor of main's cannot be handed to the process host.
 */
function runWithDescriptor(
	script: string,
	args: readonly string[],
	fd: number,
): Promise<Ran> {
	return new Promise((resolve) => {
		let settled = false;
		let stdout = "";
		let stderr = "";
		const done = (ran: Ran) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(ran);
		};
		const child = spawnWithOwner(
			{
				file: "/bin/sh",
				args: ["-c", script, ...args],
				env: SYSTEM_ENVIRONMENT,
				what: "group",
				third: fd,
			},
			"ignore",
		);
		const timer = setTimeout(() => {
			endGroup(child);
			done({
				code: null,
				stdout,
				stderr,
				failed: `${limitLength(STEP_TIMEOUT_MS)}のうちに終わらなかった`,
			});
		}, STEP_TIMEOUT_MS);
		child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
			stderr += chunk;
		});
		child.on("error", (failure) => {
			done({
				code: null,
				stdout,
				stderr,
				failed: `sh を始められなかった (${failureText(failure)})`,
			});
		});
		child.on("close", (code) => {
			done({ code, stdout, stderr });
		});
	});
}

/** `promise`, or `unknown` when it takes longer than a step may. */
function bounded(promise: Promise<PeerRoots>): Promise<PeerRoots> {
	return orLate(
		promise.catch(
			(failure: unknown): PeerRoots => ({
				kind: "unknown",
				reason: failureText(failure),
			}),
		),
		STEP_TIMEOUT_MS,
		{
			kind: "unknown",
			reason: `持ち主のプロセスを ${limitLength(STEP_TIMEOUT_MS)}のうちに読めなかった`,
		},
	);
}

/**
 * Which of the roots `roots()` names the process that connected `socket`
 * descends from, asked of `devhub` (the `devhub` command on this machine).
 * The peer is read first; the roots are asked only after.
 */
export async function readPeer(
	devhub: string,
	socket: Socket,
	roots: () => Promise<PeerRoots>,
): Promise<PeerAnswer> {
	const fd = socketDescriptor(socket);
	if (fd === undefined)
		return {
			kind: "unknown",
			reason: "接続のファイル記述子を Node から読めなかった",
		};
	const peer = await runWithDescriptor(
		PEER_SCRIPT,
		["devhub-peer", devhub],
		fd,
	);
	if (peer.code === PEER_GONE) return { kind: "outside", pid: 0, command: "" };
	const [pidLine, start, command] = peer.stdout.split("\n");
	if (peer.code !== 0 || !/^\d+$/u.test(pidLine ?? "") || (start ?? "") === "")
		return {
			kind: "unknown",
			reason: `接続したプロセスを読めなかった (${devhub} ${PEER_COMMAND}: ${peer.failed ?? (programSaid(peer.stderr) || exitCodeWords(peer.code))})`,
		};
	const pid = Number(pidLine);
	const name = (command ?? "").trim();
	const found = await bounded(roots());
	if (found.kind === "unknown")
		return { kind: "unknown", reason: found.reason };
	if (found.kind === "none")
		return { kind: "outside", pid, command: name, none: found.reason };
	const walked = await runToEnd({
		file: "/bin/sh",
		args: [
			"-c",
			DESCENDS_SCRIPT,
			"devhub-descends",
			String(pid),
			start!,
			...found.pids.map(String),
		],
		timeoutMs: STEP_TIMEOUT_MS,
	}).catch((failure: unknown) => {
		if (failure instanceof ProgramFailure) return failure;
		throw failure;
	});
	const notWalked = (why: string): PeerAnswer => ({
		kind: "unknown",
		reason: `接続したプロセス (pid ${String(pid)}) の親をたどれなかった (ps: ${why})`,
	});
	if (walked instanceof ProgramFailure)
		return notWalked(withoutStop(walked.shown));
	const verdict = /^(?:outside|within (\d+))$/u.exec(
		walked.stdout.toString("utf8").trim(),
	);
	if (walked.code !== 0 || verdict === null)
		return notWalked(
			programSaid(walked.stderr.toString("utf8")) || endedWords(walked),
		);
	return verdict[1] === undefined
		? { kind: "outside", pid, command: name }
		: { kind: "within", root: Number(verdict[1]), pid, command: name };
}
