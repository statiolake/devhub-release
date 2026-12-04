/**
 * `:!`, filters, `:r !` and `:w !` in the Workspace's toolchain, or on its
 * machine after `:machine` (`docs/editor.md` "The command line",
 * `docs/container-workspaces.md`; the page's half is
 * `editor/core/ex/commands/shell.ts`).
 *
 * Each request is `sh -c <command>` through the target's `exec`, in the
 * Workspace's folder as that target names it (`paths.toToolchain`; the
 * identity without a container), with the request's text as stdin. The
 * machine absolute paths `%` put in the command (`ShellRequestWire.paths`)
 * are renamed the same way, a path the container does not see being an
 * error rather than the machine's spelling. The command runs in the
 * target's `environment()` (its login environment: `PATH` and the rest), not
 * an empty one. The user's command
 * is one argv word, never joined into a shell string by DevHub: the one
 * shell is the explicit `sh -c`, whose script only redirects stderr onto
 * stdout (so the output is in the order the command wrote it, as Vim's
 * 'shellredir') and evaluates the word. Nothing secret goes in argv.
 *
 * A request is cancelled by its `CancellationToken` (CTRL-C, or the page
 * going away). Output past `OUTPUT_LIMIT` is an error, not a cut.
 */

import type { ShellOutcomeWire, ShellRequestWire } from "../../ipc/contract.js";
import type { Runtime, ToolchainRuntime } from "../runtime/runtime.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";

/** The most output of one command that is read: 16 MiB. */
export const OUTPUT_LIMIT = 16 * 1024 * 1024;
/** How long a command may run: a filter or `make` is not a probe. */
const BUDGET_MS = 60 * 60 * 1000;

/** `sh -c` of a script that evaluates its first argument with stderr on stdout. */
export function shellArgv(command: string): readonly string[] {
	return ["/bin/sh", "-c", 'exec 2>&1; eval "$1"', "devhub-shell", command];
}

/** Where a Workspace's commands run: its machine, and its toolchain (the machine, or its container). */
export interface ShellTargets {
	readonly machine: Runtime;
	/** Asked only when a request is not `:machine`'s: a container may be down. */
	toolchain(): Promise<ToolchainRuntime>;
}

/** `request.command` with the machine's paths `%` put in it named as `target` names them. */
function commandIn(
	target: ToolchainRuntime,
	request: ShellRequestWire,
): string {
	if (target.paths.mounts === undefined || request.paths === undefined)
		return request.command;
	let command = request.command;
	for (const { start, end } of [...request.paths].sort(
		(a, b) => b.start - a.start,
	)) {
		const machinePath = request.command.slice(start, end);
		const mapped = target.paths.toToolchain(machinePath);
		if (mapped === undefined)
			throw new Error(`${machinePath} is not in the container`);
		command = command.slice(0, start) + mapped + command.slice(end);
	}
	return command;
}

export async function runShellRequests(
	targets: ShellTargets,
	root: string,
	requests: readonly ShellRequestWire[],
	cancel: CancellationToken,
): Promise<ShellOutcomeWire> {
	try {
		const toolchain = requests.some((request) => request.machine !== true)
			? await targets.toolchain()
			: undefined;
		const results = await Promise.all(
			requests.map(async (request) => {
				const onMachine = request.machine === true;
				const target = onMachine ? targets.machine : toolchain;
				if (target === undefined) throw new Error("no toolchain was resolved");
				const cwd = onMachine ? root : target.paths.toToolchain(root);
				if (cwd === undefined)
					throw new Error(`the folder ${root} is not in the container`);
				const done = await target.exec({
					argv: shellArgv(
						onMachine ? request.command : commandIn(target, request),
					),
					cwd,
					env: await target.environment(),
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
								new Error(
									`the command printed more than ${OUTPUT_LIMIT / 1024 / 1024} MiB`,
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
		return {
			error: `E: ${error instanceof Error ? error.message : String(error)}`,
		};
	}
}

/** The commands running for each page, to cancel them (`cancelShell`, page gone). */
export class ShellJobs {
	private readonly jobs = new Map<string, CancellationToken>();

	async run(
		page: number,
		id: number,
		targets: ShellTargets,
		root: string,
		requests: readonly ShellRequestWire[],
	): Promise<ShellOutcomeWire> {
		const key = `${page}:${id}`;
		const token = new CancellationToken();
		this.jobs.set(key, token);
		try {
			return await runShellRequests(targets, root, requests, token);
		} finally {
			this.jobs.delete(key);
		}
	}

	cancel(page: number, id: number): void {
		this.jobs.get(`${page}:${id}`)?.cancel();
	}

	/** Whether a page has a command running (`:!`, `:make`): not one to discard. */
	busy(page: number): boolean {
		for (const key of this.jobs.keys())
			if (key.startsWith(`${page}:`)) return true;
		return false;
	}

	/** The page went away: everything it started stops. */
	cancelPage(page: number): void {
		for (const [key, token] of this.jobs) {
			if (key.startsWith(`${page}:`)) token.cancel();
		}
	}
}
