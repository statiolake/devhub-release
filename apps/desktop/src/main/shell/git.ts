/**
 * The `git` DevHub runs: how one is run, and what one that failed says.
 *
 * One runner, so that every git DevHub starts is the same git — the one the
 * runtimes were resolved to, in the environment the terminals and Agents get —
 * and every refusal reads the way the clone sheet's already did: git's own last
 * line, thrown with words the person can act on. A second spawn site would be a
 * second `git` and a second way of failing.
 *
 * What it is asked is not here: what a repository says is `gitReadings.ts`, and
 * what is done to its checkouts is `gitCheckouts.ts`.
 */

import { limitLength } from "../../model/amounts.js";
import { endedWords } from "../../model/endedWords.js";
import { UPDATE_GIT } from "./folderInGit.js";
import { withoutPrograms } from "../../model/settingsProblems.js";
import type { ExecRequest, ExecResult, Runtime } from "../runtime/runtime.js";
import { OperationDeadline } from "../terminal/command.js";
import {
	CancellationToken,
	isTimedOut,
	PortFailure,
} from "../terminal/ports.js";
import { GitRefusal } from "./gitContention.js";
import {
	guardedArguments,
	type HeldFromGit,
	heldFrom,
	readingOf,
	startsNothing,
	TOO_OLD,
} from "./gitGuard.js";
import { machineCalled } from "../../model/machineName.js";
import { settingsPath } from "../../model/menuPath.js";
import {
	failureText,
	NamedFailure,
	workspaceFailure,
} from "../../model/failure.js";
import {
	programSaid,
	programWhy,
	STDERR_KEPT,
} from "../../model/programSaid.js";
import type { ProgramRun } from "../terminal/programRun.js";

/** What `readingOf` runs, as a failure names it. */
const LIST_CONFIG = ["config", "--list"];

/** The git binary DevHub resolved, and where it runs. */
export interface GitCommand {
	/**
	 * The machine the repository is on.
	 *
	 * Part of the command rather than a parameter of every call, because it is
	 * the same fact as *which* `git`: the binary was resolved on that machine
	 * and means nothing on any other. Sixteen callers pass a `GitCommand`
	 * around and not one of them has to know there is a question here.
	 *
	 * It is also where git's environment comes from: `runtime.environment()`,
	 * this Mac's launch environment here and the host's login environment
	 * there (`Runtime.environment`). A caller never hands git a machine's
	 * environment, so this Mac's HOME and PATH cannot reach a host's git and
	 * hide its ~/.gitconfig — its credential helper with it, which is how a
	 * fetch on a host once failed with "could not read Username".
	 */
	readonly runtime: Runtime;
	readonly git: string;
	/**
	 * What this git needs on top of its machine's own environment, said by
	 * whoever needs it — a test's identity, a log hook. Never a machine's
	 * whole environment; that is the runtime's.
	 */
	readonly addedEnvironment?: Readonly<Record<string, string>>;
	/**
	 * Which folders the person trusts. Absent, none is: a git nobody said
	 * more of runs no program a repository names (`gitGuard.ts`).
	 */
	readonly trust?: GitTrust;
}

/** That git in one folder: what a repository is read and changed through. */
export interface GitIn extends GitCommand {
	readonly folder: string;
}

export function gitIn(command: GitCommand, folder: string): GitIn {
	return { ...command, folder };
}

/** The `git` of a machine, or why it has none (`resolveGit`). */
export type GitCommandOn = (runtime: Runtime) => Promise<GitCommand>;

/** What DevHub's git asks of the person's trust in a folder. */
export interface GitTrust {
	/** Whether `folder` on this git's machine is trusted; what cannot be told is not. */
	readonly trusted: (folder: string) => Promise<boolean>;
	/** Git ran in `folder` without what the repository names there: `names`. */
	readonly held: (folder: string, names: readonly string[]) => void;
}

export type GitRunOptions = Partial<
	Pick<ProgramRun, "cwd" | "timeoutMs" | "stdin" | "cancel">
> & {
	/** Settings for this one git, over the person's and the repository's (`-c`). */
	readonly settings?: Readonly<Record<string, string>>;
};

/** How long a git that talks to a network gets before DevHub stops waiting. */
export const NETWORK_TIMEOUT_MS = 10 * 60 * 1000;
/** How long a git that only reads the local repository gets. */
export const LOCAL_TIMEOUT_MS = 30 * 1000;
const MAX_STDOUT_BYTES = 4 * 1024 * 1024;

/**
 * How much of git's answer DevHub reads, and what a longer one is.
 *
 * Truncation, not a refusal, because that is what it has always been: a
 * `git log` of a repository with four megabytes of history is a large answer
 * and not a broken one, and the callers here read prefixes — a branch name, a
 * URL, the first line of a status. tmux's cap is the other way round for the
 * opposite reason, and the two live apart so that neither can be changed by
 * somebody tidying the other.
 */
export const GIT_LIMITS = {
	stdoutBytes: MAX_STDOUT_BYTES,
	stderrBytes: STDERR_KEPT,
	overflow: { kind: "truncate" },
} as const;

/** Whether git's answer may have been cut at `GIT_LIMITS`, which says nothing of it. */
export function mayBeCut(answer: string | Uint8Array): boolean {
	return Buffer.byteLength(answer) >= GIT_LIMITS.stdoutBytes;
}

/**
 * What says to git where its repository is, not where it runs
 * (`git help environment`): one in DevHub's own environment (DevHub run
 * from a git hook, a shell in a repository with `GIT_DIR` set) would make
 * every git DevHub runs read that repository instead of the folder it runs
 * in — trust (`folderIdentity.ts`) included. A caller that means one says it
 * (`addedEnvironment`).
 */
const REPOSITORY_LOCATING = [
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_COMMON_DIR",
	"GIT_INDEX_FILE",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_NAMESPACE",
	"GIT_CEILING_DIRECTORIES",
	"GIT_DISCOVERY_ACROSS_FILESYSTEM",
	"GIT_PREFIX",
] as const;

/**
 * The environment `command`'s git runs in: its machine's, without
 * `REPOSITORY_LOCATING`, then what it adds. Git says its own words, not their
 * translation: DevHub reads which refusal one is off them (`saysNoRepository`,
 * `contentionIn`). `LANGUAGE` is of messages alone, so a hook's file names stay
 * in the person's encoding.
 */
export async function gitEnvironment(
	command: GitCommand,
): Promise<Record<string, string>> {
	const env: Record<string, string> = {
		...(await command.runtime.environment()),
	};
	for (const name of REPOSITORY_LOCATING) delete env[name];
	return { ...env, LANGUAGE: "C", ...command.addedEnvironment };
}

/**
 * Run git and answer with what it wrote, or throw what it complained about.
 *
 * Arguments are passed as a list and never through a shell, so a branch name
 * with a space, a quote or a semicolon in it is a branch name.
 *
 * In a folder the person has not trusted, git runs without the programs the
 * repository's own configuration names (`gitGuard.ts`): the one place that is
 * done, so no caller has to know there is a question.
 */
export async function runGit(
	command: GitCommand,
	args: readonly string[],
	options: GitRunOptions = {},
): Promise<string> {
	return (await gitBytes(command, args, options)).toString("utf8");
}

/** `runGit`, its answer as git wrote it: a file's bytes, in whatever encoding the file is. */
export async function gitBytes(
	command: GitCommand,
	args: readonly string[],
	options: GitRunOptions = {},
): Promise<Buffer> {
	const timeoutMs = options.timeoutMs ?? LOCAL_TIMEOUT_MS;
	const env = await gitEnvironment(command);
	const run = async (
		argv: readonly string[],
		environment: Readonly<Record<string, string>>,
		of: Partial<ExecRequest>,
	): Promise<ExecResult> => {
		try {
			return await command.runtime.exec({
				// A list, never a shell string, so a branch name with a space, a
				// quote or a semicolon in it is a branch name. On another machine
				// the runtime quotes it back into one; here `spawn` never split it.
				argv: [...argv],
				cwd: options.cwd,
				env: environment,
				deadline: OperationDeadline.in(timeoutMs),
				cancel: options.cancel ?? new CancellationToken(),
				limits: GIT_LIMITS,
				...of,
			});
		} catch (failure: unknown) {
			throw gitDidNotAnswer(failure, command, args, options.cwd, timeoutMs);
		}
	};
	const { cwd } = options;
	let held: HeldFromGit | undefined;
	// With no folder there is no repository to read (`clone`, `--version`).
	if (
		cwd !== undefined &&
		!startsNothing(args) &&
		(await command.trust?.trusted(cwd)) !== true
	) {
		// Cut short, it would leave out a program: that is a failure here.
		const reading = await run(readingOf(command.git, args), env, {
			limits: {
				...GIT_LIMITS,
				overflow: {
					kind: "fail",
					failure: () =>
						workspaceFailure(
							`Git の設定が大きすぎて、リポジトリが指定するプログラムを調べられません。${ranAt(command, LIST_CONFIG, cwd)}`,
						),
				},
			},
		});
		if (reading.code === TOO_OLD)
			throw workspaceFailure(
				`${machineCalled(command.runtime.names, "の Git が古いため、")}信頼していないフォルダでは git ${args[0] ?? ""} を実行しません（リポジトリが指定するプログラムを止められません）。${UPDATE_GIT}${ranAt(command, args, cwd)}`,
			);
		if (reading.code !== 0) throw refusalOf(reading, command, LIST_CONFIG, cwd);
		held = heldFrom(reading.stdout.toString("utf8"), env);
	}
	const answer = await run(
		[
			command.git,
			...Object.entries(options.settings ?? {}).flatMap(([name, value]) => [
				"-c",
				`${name}=${value}`,
			]),
			...(held === undefined ? args : guardedArguments(args)),
		],
		{ ...env, ...held?.environment },
		options.stdin === undefined
			? {}
			: { stdin: new TextEncoder().encode(options.stdin) },
	);
	const without = held?.names ?? [];
	if (without.length > 0) command.trust?.held(cwd!, without);
	if (answer.code === 0) return answer.stdout;
	throw refusalOf(answer, command, args, cwd, without);
}

/** The refusal of a git that ran and failed, `answer`; `without`: what it ran without (`gitGuard.ts`). */
function refusalOf(
	answer: ExecResult,
	command: GitCommand,
	args: readonly string[],
	cwd: string | undefined,
	without: readonly string[] = [],
): GitRefusal {
	// git says why on stderr and DevHub has nothing to add: passing that line
	// through (`programWhy`: what git writes after it is what to try) is the
	// difference between "it failed" and "Repository not found", and only one
	// of those can be acted on.
	const stderr = answer.stderr.toString("utf8");
	const said = programWhy(stderr);
	return new GitRefusal({
		sentence:
			said.length > 0
				? said
				: `git ${args[0] ?? ""} が失敗しました（${endedWords(answer)}）。`,
		stderr,
		ran:
			ranAt(command, args, cwd) +
			(without.length === 0
				? ""
				: ` このフォルダは信頼されていないため、${withoutPrograms(without)}実行しました。必要なら、${settingsPath("Trust")} でフォルダを信頼してからもう一度試してください。`),
		cwd,
	});
}

/**
 * Where a git that failed ran and what it was: the machine (`local`,
 * `ssh:<host>`), the binary and arguments, the folder, and the names (never
 * the values) of anything DevHub added to that machine's environment.
 *
 * Said for every failure, here as much as on a host, because git's own
 * sentence never says which machine it is from — "could not read Username"
 * reads the same from a Mac without `gh` on its PATH and from a host whose
 * ~/.gitconfig was not read — and "which git, where, in what" is the first
 * question such a failure leaves.
 */
function ranAt(
	command: GitCommand,
	args: readonly string[],
	cwd: string | undefined,
): string {
	const added = Object.keys(command.addedEnvironment ?? {});
	return ` (${command.runtime.id}: ${programSaid([command.git, ...args].join(" "))}${cwd === undefined ? "" : ` in ${cwd}`}${added.length === 0 ? "" : `, with ${added.join(", ")} added`})`;
}

/**
 * git did not get as far as an answer, in words that say which way.
 *
 * The runtime's own failures are about the *runtime* — it could not start a
 * program, it waited and heard nothing — and a caller that showed them
 * verbatim would tell somebody looking for a repository that "the terminal
 * runtime is unavailable". So each one is turned back into a sentence about
 * git here, at the one place that knows what was being asked.
 */
function gitDidNotAnswer(
	failure: unknown,
	command: GitCommand,
	args: readonly string[],
	cwd: string | undefined,
	timeoutMs: number,
): unknown {
	if (!(failure instanceof PortFailure)) return failure;
	// Nobody is waiting for this answer, so there is nobody to write a sentence
	// for. It travels as itself so that whoever abandoned the git — a lookup
	// that ran out of time, a sheet the person escaped — is the one that says
	// what happened, once, instead of every git in flight saying it separately.
	if (failure.code === "cancelled") return failure;
	if (isTimedOut(failure)) {
		return workspaceFailure(
			`git ${args[0] ?? ""} が ${limitLength(timeoutMs)}以内に応答しませんでした。` +
				ranAt(command, args, cwd),
		);
	}
	// The runtime says what was not there, the program or the folder, and what
	// to do; the system's own complaint is for whoever reads the rest.
	return failure.reason === undefined
		? workspaceFailure(failureText(failure) + ranAt(command, args, cwd))
		: workspaceFailure(
				failure.reason.shown,
				failure.reason.message + ranAt(command, args, cwd),
			);
}

/**
 * A question about a directory that may not be a repository at all.
 *
 * Not being one is an ordinary answer here — the workspace picker's candidates
 * are folders, and most of DevHub works on folders — so it comes back as
 * `undefined` rather than as a failure. Every *other* way git can fail still
 * throws, because "the repository is broken" and "this is not a repository"
 * are different facts and only one of them is boring.
 */
export async function askGit(
	git: GitIn,
	args: readonly string[],
	cancel?: CancellationToken,
): Promise<string | undefined> {
	return (await askGitWhole(git, args, cancel))?.trim();
}

/** `askGit`, for an answer whose empty lines and spaces say something. */
export async function askGitWhole(
	git: GitIn,
	args: readonly string[],
	cancel?: CancellationToken,
): Promise<string | undefined> {
	try {
		return await runGit(git, args, { cwd: git.folder, cancel });
	} catch (error: unknown) {
		if (saysNoRepository(error) || saysNoFolder(error)) return undefined;
		throw error;
	}
}

/** Whether a git that failed said the folder, or what it was asked about there, is not there. */
function saysNoFolder(error: unknown): boolean {
	return (
		error instanceof NamedFailure &&
		/does not exist|No such file/iu.test(failureText(error))
	);
}

/**
 * Whether git's search for a repository went up to `/` and found none
 * (`fatal: not a git repository (or any of the parent directories): .git`),
 * asked with `C` messages. Stricter than `saysNoRepository`, and kept apart
 * from it: trust reads this as "in no repository", so a search that stopped
 * at a mount point, or a `.git` that does not read, must not pass for it.
 * `askGit` is the loosest of the three, for a folder that may not even be there.
 */
export function searchedToRoot(error: unknown): boolean {
	return (
		error instanceof NamedFailure &&
		/\(or any of the parent directories\)/u.test(failureText(error))
	);
}

/**
 * Whether a git that failed (`runGit`'s failure) said there is no repository
 * where it was run: git's own "not a git repository", which it says too at a
 * mount point, before that it stopped looking there.
 * Every other failure (no git, a timeout, a refusal such as "dubious
 * ownership") says nothing about whether there is one.
 */
export function saysNoRepository(error: unknown): boolean {
	return error instanceof NamedFailure && saidNoRepository(failureText(error));
}

/** `saysNoRepository`, of what a git run with `C` messages said. */
export function saidNoRepository(said: string): boolean {
	return /^fatal: not a git repository/imu.test(said);
}
