/**
 * A git refused because somebody outside DevHub was writing the same
 * repository: the person's `git fetch` in a terminal, an Agent's own, an
 * editor's, a `git gc`.
 *
 * DevHub's own gits never meet each other (`repositoryTurns.ts`), and nobody
 * outside takes a turn, so this is read off git's refusal, which is one of
 * two:
 *
 * - **held**: a lock file is there ("Unable to create '….lock': File
 *   exists"). DevHub waits for that file to go, a bounded time, and runs the
 *   step again. It never deletes one: only the person can tell a git that is
 *   still writing from one that died.
 * - **moved**: somebody updated the ref between git's reading it and writing
 *   it. There is nothing to wait for, so the step runs again at once.
 *
 * A step runs again only for one of these, and never twice for the same
 * words: a refusal that comes back exactly as it was is not somebody passing
 * by (two branches of a remote that differ only in case, on a disk that
 * cannot hold both, are refused as "moved" for ever). What is still refused
 * then is said whole: which file, whose, and what to do.
 */

import { PROBE_LIMITS } from "../runtime/remoteScript.js";
import { later } from "../../model/later.js";
import { failureSaying } from "../../model/failure.js";
import {
	machineScript,
	statOf,
	whyFailed,
	EVERY_PROCESS_FUNCTION,
} from "../runtime/machineScript.js";
import { programSaid } from "../../model/programSaid.js";
import { shellQuote } from "../../model/shellQuote.js";
import { joined } from "../../model/japaneseSpacing.js";
import { posix } from "node:path";
import { timeLength, limitLength } from "../../model/amounts.js";
import { errorWireAt, NamedFailure, withSummary } from "../../model/failure.js";
import type { Runtime } from "../runtime/runtime.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import { failureReason } from "../failureReason.js";
import { isWithin } from "../../model/pathWithin.js";
import { machineCalled } from "../../model/machineName.js";

/** What git said when it refused, and where it ran. */
export interface GitSaid {
	/** The sentence shown: git's line that says why, or what stands in for one. */
	readonly sentence: string;
	/** All of its stderr, as far as DevHub reads it. */
	readonly stderr: string;
	/** Which git, where: ` (local: git fetch origin in /repo)`. */
	readonly ran: string;
	readonly cwd: string | undefined;
}

/** A git that ran and refused (`runGit`), with all it said. */
export class GitRefusal extends NamedFailure {
	constructor(readonly said: GitSaid) {
		super(
			withSummary(
				errorWireAt("workspace_unavailable"),
				said.sentence + said.ran,
			),
		);
	}
}

/** How long a lock held from outside is waited for. */
export const OUTSIDE_WAIT_MS = 15_000;
/** How often the lock is looked at meanwhile. */
const LOOK_EVERY_MS = 250;
/** How long looking for a lock's holder gets. */
const HOLDER_TIMEOUT_MS = 5_000;

export type Contention =
	/** `lock` is the file, absolute on the repository's machine. */
	| { readonly kind: "held"; readonly lock: string }
	/** `line` is the line of git's that says so. */
	| { readonly kind: "moved"; readonly line: string };

const MOVED =
	/^.*(?:is at [0-9a-f]{40,64} but expected [0-9a-f]{40,64}|reference is missing but expected|incorrect old value provided|reference already exists|bad object worktrees\/[^/\s]+\/HEAD).*$/mu;

/** Which of the two git's refusal is, or neither. */
export function contentionIn(
	said: Pick<GitSaid, "stderr" | "cwd">,
): Contention | undefined {
	const file = /Unable to create '([^'\n]+\.lock)': File exists/u.exec(
		said.stderr,
	)?.[1];
	// git names the config file, relative to where it ran, and not its lock.
	const config = /could not lock config file ([^\n]+): File exists/u.exec(
		said.stderr,
	)?.[1];
	const lock = file ?? (config === undefined ? undefined : `${config}.lock`);
	if (lock !== undefined)
		return { kind: "held", lock: posix.resolve(said.cwd ?? "/", lock) };
	const line = MOVED.exec(said.stderr)?.[0].trim();
	return line === undefined
		? undefined
		: { kind: "moved", line: programSaid(line) };
}

export interface OutsideWait {
	readonly runtime: Runtime;
	/** The roots of the repository's checkouts: a git running in one is a candidate. */
	readonly checkouts: () => Promise<readonly string[]>;
	readonly cancel?: CancellationToken;
	/** Told when a lock from outside begins to be waited for, and when it went. */
	readonly waits?: (waiting: boolean) => void;
	readonly waitMs?: number;
}

/**
 * Run `step`, again for as long as what refuses it is somebody outside
 * passing by (see the top of this file). `step` looks before it acts: a
 * refused git may have done part of its work.
 */
export async function pastOutsiders<T>(
	step: () => Promise<T>,
	wait: OutsideWait,
): Promise<T> {
	const waitMs = wait.waitMs ?? OUTSIDE_WAIT_MS;
	const heard = new Set<string>();
	let until: number | undefined;
	for (;;) {
		let refusal: GitRefusal;
		let contention: Contention;
		try {
			return await step();
		} catch (failure: unknown) {
			if (!(failure instanceof GitRefusal)) throw failure;
			const read = contentionIn(failure.said);
			if (read === undefined) throw failure;
			refusal = failure;
			contention = read;
		}
		// From the first refusal, not from the start: a fetch may take a minute
		// to reach the ref it cannot lock.
		until ??= Date.now() + waitMs;
		if (contention.kind === "held") {
			wait.waits?.(true);
			const gone = await released(contention.lock, until, wait);
			wait.waits?.(false);
			if (gone) continue;
			throw refused(
				await heldWords(contention.lock, waitMs, wait),
				refusal.said.ran,
			);
		}
		if (heard.has(refusal.said.stderr) || Date.now() >= until)
			throw refused(movedWords(contention.line), refusal.said.ran);
		heard.add(refusal.said.stderr);
	}
}

function refused(words: string, ran: string): NamedFailure {
	return failureSaying("workspace_unavailable", words + ran);
}

/** Wait for the lock to go; `false` when it is still there at `until`. */
async function released(
	lock: string,
	until: number,
	wait: OutsideWait,
): Promise<boolean> {
	while (Date.now() < until) {
		wait.cancel?.check();
		if ((await wait.runtime.stat(lock)) === "absent") return true;
		await later(LOOK_EVERY_MS);
	}
	return false;
}

function movedWords(line: string): string {
	const said = `ほかの git（ターミナルやエージェントの git fetch など）が同時にこのリポジトリを書き換えていて拒否され、やり直しても同じでした: ${line}。その git が終わってから、もう一度実行してください。`;
	// A `worktree add` that died before its HEAD named a commit stops every
	// fetch until its record goes.
	const worktree = /worktrees\/([^/\s]+)\/HEAD/u.exec(line)?.[1];
	return worktree === undefined
		? `${said}ほかに git が動いていないのに続くときは、大文字と小文字だけが違う名前のブランチがリモートにあり、このディスクでは両方を持てません。どちらかの名前を変えてください。`
		: `${said}ほかに git が動いていないのに続くときは、途中で止まった git worktree add の記録が残っています。git worktree list でそのワークツリーを確かめ、git worktree remove --force --force ${worktree} で消してから、もう一度実行してください。`;
}

async function heldWords(
	lock: string,
	waitMs: number,
	wait: OutsideWait,
): Promise<string> {
	const waited = `${limitLength(waitMs)}待ちましたが、DevHub の外の git が使うロック ${lock} が外れませんでした。`;
	const remove = `ほかに git が動いていないことを確かめ、このファイルを消してから（rm ${shellQuote(lock)}）、もう一度実行してください。`;
	const there = machineCalled(wait.runtime.names, "で");
	let found: LockHolders;
	try {
		found = await lockHolders(lock, wait);
	} catch (failure: unknown) {
		return `${waited}何が使っているかは調べられませんでした（${failureReason(failure, `what holds ${lock} was not told`)}）。${there} git が動いていれば、終わるのを待ってもう一度実行してください。動いていなければ、途中で止まった git が残したものです。${remove}`;
	}
	if (found.holders.length > 0)
		return `${waited}ロックより前からこのリポジトリで動いている git: ${found.holders
			.map(
				(one) =>
					`${one.command}（pid ${String(one.pid)}、${one.folder}、${timeLength(one.seconds * 1000)}前から）`,
			)
			.join("、")}。終わるのを待つか、止めてから、もう一度実行してください。`;
	return `${waited}${timeLength(found.ageSeconds * 1000)}前に作られたもので、${joined("作った git は", machineCalled(wait.runtime.names, "ではもう動いていません。"))}途中で止まった git が残したものか、コンテナなどほかの場所の git のものです。${remove}`;
}

/** A git that was running before the lock was made, so may be who made it. */
interface LockHolder {
	readonly pid: number;
	/** How long it has been running. */
	readonly seconds: number;
	/** Where it runs. */
	readonly folder: string;
	/** `git fetch`: never its arguments, which may hold a URL with a token. */
	readonly command: string;
}

interface LockHolders {
	/** How long the lock has been there. */
	readonly ageSeconds: number;
	readonly holders: readonly LockHolder[];
}

/**
 * How old the lock is on the first line, then every running git as
 * `pid elapsed folder arguments`, by tabs. A process's folder is `/proc`'s to
 * say on Linux and `lsof`'s on a Mac.
 */
const HOLDERS_SCRIPT = `${EVERY_PROCESS_FUNCTION}
made=$(${statOf(["mtime"], '"$1"')}) || exit 1
echo $(($(date +%s) - made))
every_process -o pid= -o etime= -o args= |
  while read -r pid elapsed args; do
    program=\${args%% *}
    [ "\${program##*/}" = git ] || continue
    folder=$(readlink "/proc/$pid/cwd" 2>/dev/null ||
      lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')
    printf '%s\\t%s\\t%s\\t%s\\n' "$pid" "$elapsed" "$folder" "$args"
  done`;

async function lockHolders(
	lock: string,
	wait: OutsideWait,
): Promise<LockHolders> {
	const answer = await wait.runtime.exec({
		argv: machineScript(HOLDERS_SCRIPT, [lock]),
		deadline: OperationDeadline.in(HOLDER_TIMEOUT_MS),
		cancel: wait.cancel ?? new CancellationToken(),
		limits: PROBE_LIMITS,
	});
	if (answer.code !== 0) throw new Error(whyFailed(answer));
	return readHolders(answer.stdout.toString("utf8"), await wait.checkouts());
}

/** `HOLDERS_SCRIPT`'s answer, less what cannot have made the lock. */
export function readHolders(
	output: string,
	checkouts: readonly string[],
): LockHolders {
	const [first = "", ...lines] = output.split("\n");
	const age = Number.parseInt(first, 10);
	const holders = lines.flatMap((line): LockHolder[] => {
		const [pid = "", elapsed = "", folder = "", args = ""] = line.split("\t");
		const seconds = elapsedSeconds(elapsed);
		if (
			seconds === undefined ||
			// Started since: whoever made the lock is older than it (both are
			// read to the second).
			seconds + 1 < age ||
			!checkouts.some((root) => isWithin(folder, root))
		)
			return [];
		return [
			{ pid: Number(pid), seconds, folder, command: gitCommandName(args) },
		];
	});
	return { ageSeconds: age, holders };
}

/** `ps`'s `etime`: `[[dd-]hh:]mm:ss`. */
function elapsedSeconds(etime: string): number | undefined {
	const found = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/u.exec(etime);
	if (!found) return undefined;
	const [days, hours, minutes, seconds] = found
		.slice(1)
		.map((part) => Number(part ?? 0));
	return days! * 86_400 + hours! * 3_600 + minutes! * 60 + seconds!;
}

/** `git fetch`, of a git's whole command line. */
function gitCommandName(args: string): string {
	const words = args.split(/\s+/u).slice(1);
	while (words[0]?.startsWith("-") === true)
		words.splice(0, words[0] === "-C" || words[0] === "-c" ? 2 : 1);
	return words[0] === undefined ? "git" : `git ${words[0]}`;
}
