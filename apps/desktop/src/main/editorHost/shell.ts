/**
 * `:!`, filters, `:r !` and `:w !` on the Workspace's machine (`docs/editor.md`
 * "The command line"; the page's half is `editor/core/ex/commands/shell.ts`).
 *
 * Each request is `sh -c <command>` through `Runtime.exec`, in the
 * Workspace's folder, with the request's text as stdin. The user's command
 * is one argv word, never joined into a shell string by DevHub: the one
 * shell is the explicit `sh -c`, whose script only redirects stderr onto
 * stdout (so the output is in the order the command wrote it, as Vim's
 * 'shellredir') and evaluates the word. Nothing secret goes in argv.
 *
 * A request is cancelled by its `CancellationToken` (CTRL-C, or the page
 * going away). Output past `OUTPUT_LIMIT` is an error, not a cut.
 */

import type { ShellOutcomeWire, ShellRequestWire } from "../../ipc/contract.js";
import type { Runtime } from "../runtime/runtime.js";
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

export async function runShellRequests(
	runtime: Runtime,
	cwd: string,
	requests: readonly ShellRequestWire[],
	cancel: CancellationToken,
): Promise<ShellOutcomeWire> {
	try {
		const results = await Promise.all(
			requests.map(async (request) => {
				const done = await runtime.exec({
					argv: shellArgv(request.command),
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
		runtime: Runtime,
		cwd: string,
		requests: readonly ShellRequestWire[],
	): Promise<ShellOutcomeWire> {
		const key = `${page}:${id}`;
		const token = new CancellationToken();
		this.jobs.set(key, token);
		try {
			return await runShellRequests(runtime, cwd, requests, token);
		} finally {
			this.jobs.delete(key);
		}
	}

	cancel(page: number, id: number): void {
		this.jobs.get(`${page}:${id}`)?.cancel();
	}

	/** The page went away: everything it started stops. */
	cancelPage(page: number): void {
		for (const [key, token] of this.jobs) {
			if (key.startsWith(`${page}:`)) token.cancel();
		}
	}
}
