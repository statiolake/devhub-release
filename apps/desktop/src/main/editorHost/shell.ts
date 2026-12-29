/**
 * `:!`, filters, `:r !` and `:w !` in the Workspace's toolchain, or on its
 * machine after `:machine` (`docs/editor.md` "The command line",
 * `docs/container-workspaces.md`; the page's half is
 * `editor/core/ex/commands/shell.ts`).
 *
 * Each request is `sh -c <command>` through the target's `exec`, in the
 * Workspace's folder as that target names it (`paths.toToolchain`; the
 * identity without a container), with the request's text as stdin. The
 * names `%` stands for (`ShellRequest.paths`) are arguments, each in
 * the variable the command has in its place (`model/shellPaths.ts`), so a
 * file's name is never read as shell text; the machine's absolute ones are
 * renamed the same way, a path the container does not see being an error
 * rather than the machine's spelling. The command runs in the
 * target's own environment (its login environment: `PATH` and the rest),
 * which its `exec` gives a request that names none. The user's command
 * is one argv word, never joined into a shell string by DevHub: the one
 * shell is the explicit `sh -c`, whose script only redirects stderr onto
 * stdout (so the output is in the order the command wrote it, as Vim's
 * 'shellredir'), sets those variables and evaluates the word. Nothing
 * secret goes in argv.
 *
 * A request is cancelled by its `CancellationToken` (CTRL-C, or the page
 * going away). Output past `OUTPUT_LIMIT` is an error, not a cut.
 */

import { megabytes } from "../../model/amounts.js";
import { machineScript } from "../runtime/machineScript.js";
import { failureAnswer, reasonOf, saysItself } from "../../model/failure.js";
import { Refusal } from "../../model/refusal.js";
import type { ShellOutcome, ShellRequest } from "../../model/shellRequest.js";
import { shellPathVariable } from "../../model/shellPaths.js";
import type { Runtime, ToolchainRuntime } from "../runtime/runtime.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import { HOUR_MS } from "../../model/clock.js";
import { isAbsolutePath } from "../../model/pathNames.js";

/** The most output of one command that is read: 16 MiB. */
export const OUTPUT_LIMIT = 16 * 1024 * 1024;
/** How long a command may run: a filter or `make` is not a probe. */
const BUDGET_MS = HOUR_MS;

/**
 * `sh -c` of a script that evaluates its first argument with stderr on
 * stdout, each of `paths` in the variable the command names it by.
 */
export function shellArgv(
	command: string,
	paths: readonly string[] = [],
): readonly string[] {
	const script = [
		"exec 2>&1",
		...paths.map(
			(_, index) => `${shellPathVariable(index)}=\${${String(index + 2)}}`,
		),
		'eval "$1"',
	].join("; ");
	return machineScript(script, [command, ...paths], "devhub-shell");
}

/** Where a Workspace's commands run: its machine, and its toolchain (the machine, or its container). */
export interface ShellTargets {
	readonly machine: Runtime;
	/** Asked only when a request is not `:machine`'s: a container may be down. */
	toolchain(): Promise<ToolchainRuntime>;
}

/** `path` as the toolchain has it; refused where it does not. */
function inToolchain(target: ToolchainRuntime, path: string): string {
	const mapped = target.paths.toToolchain(path);
	if (mapped === undefined)
		throw new Refusal(
			`${path} is not in the container`,
			`${path} はコンテナの中から見えません`,
		);
	return mapped;
}

/** The names `%` stands for in `request`'s command, the machine's absolute ones as `target` names them. */
function pathsIn(
	target: ToolchainRuntime,
	request: ShellRequest,
): readonly string[] {
	return (request.paths ?? []).map((path) => {
		if (!isAbsolutePath(path)) return path;
		return inToolchain(target, path);
	});
}

export async function runShellRequests(
	targets: ShellTargets,
	root: string,
	requests: readonly ShellRequest[],
	cancel: CancellationToken,
): Promise<ShellOutcome> {
	try {
		const toolchain = requests.some((request) => request.machine !== true)
			? await targets.toolchain()
			: undefined;
		const results = await Promise.all(
			requests.map(async (request) => {
				const onMachine = request.machine === true;
				const target = onMachine ? targets.machine : toolchain;
				if (target === undefined) throw new Error("no toolchain was resolved");
				const cwd = onMachine ? root : inToolchain(target, root);
				const done = await target.exec({
					argv: shellArgv(request.command, pathsIn(target, request)),
					cwd,
					...(request.stdin === undefined
						? {}
						: { stdin: Buffer.from(request.stdin, "utf8") }),
					deadline: OperationDeadline.in(BUDGET_MS),
					cancel,
					limits: {
						stdoutBytes: OUTPUT_LIMIT,
						stderrBytes: OUTPUT_LIMIT,
						overflow: {
							kind: "fail",
							failure: () =>
								new Refusal(
									`the command printed more than ${megabytes(OUTPUT_LIMIT)}`,
									`コマンドの出力が ${megabytes(OUTPUT_LIMIT)} を超えたため、止めました`,
								),
						},
					},
				});
				return {
					output: done.stdout.toString("utf8") + done.stderr.toString("utf8"),
					code: done.code,
					signal: done.signal,
				};
			}),
		);
		return { results };
	} catch (error) {
		if (cancel.isCancelled) return { error: "Interrupted" };
		// The person has this line and nothing else: what DevHub did not expect
		// says what happened in it too.
		return {
			error: `${saysItself(error) ? reasonOf(error).shown : failureAnswer(error)}`,
		};
	}
}

/** The commands running for each page, by their ids there, to cancel them (`cancelShell`, page gone). */
export class ShellJobs {
	private readonly jobs = new Map<number, Map<number, CancellationToken>>();

	async run(
		page: number,
		id: number,
		targets: ShellTargets,
		root: string,
		requests: readonly ShellRequest[],
	): Promise<ShellOutcome> {
		const token = new CancellationToken();
		const its = this.jobs.get(page) ?? new Map<number, CancellationToken>();
		this.jobs.set(page, its.set(id, token));
		try {
			return await runShellRequests(targets, root, requests, token);
		} finally {
			its.delete(id);
			if (its.size === 0) this.jobs.delete(page);
		}
	}

	cancel(page: number, id: number): void {
		this.jobs.get(page)?.get(id)?.cancel();
	}

	/** Whether a page has a command running (`:!`, `:make`): not one to discard. */
	busy(page: number): boolean {
		return this.jobs.has(page);
	}

	/** The page went away: everything it started stops. */
	cancelPage(page: number): void {
		for (const token of this.jobs.get(page)?.values() ?? []) token.cancel();
	}
}
