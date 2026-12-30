/**
 * `:!`, filters, `:r !` and `:w !` (`docs/editor.md` "Files on the Workspace's
 * machine", `docs/container-workspaces.md`), each in its target's login
 * environment, which `exec` gives a request that names none.
 */

import { ok, refused } from "../../model/result.js";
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

/** Past it a command is an error, not a cut. */
export const OUTPUT_LIMIT = 16 * 1024 * 1024;
/** How long a command may run: a filter or `make` is not a probe. */
const BUDGET_MS = HOUR_MS;

/**
 * The one shell is this explicit `sh -c`: its script puts stderr on stdout, in
 * the order the command wrote it (Vim's 'shellredir'), sets each of `paths` in
 * the variable the command names it by (`model/shellPaths.ts`), and evaluates
 * `command`, one argv word. Nothing secret goes in argv.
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

export interface ShellTargets {
	readonly machine: Runtime;
	/** Asked only when a request is not `:machine`'s: a container may be down. */
	toolchain(): Promise<ToolchainRuntime>;
}

function inToolchain(target: ToolchainRuntime, path: string): string {
	const mapped = target.paths.toToolchain(path);
	if (mapped === undefined)
		throw new Refusal(
			`${path} is not in the container`,
			`${path} はコンテナの中から見えません`,
		);
	return mapped;
}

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
		return ok(results);
	} catch (error) {
		if (cancel.isCancelled) return refused("Interrupted");
		// The person has this line and nothing else: what DevHub did not expect
		// says what happened in it too.
		return refused(
			`${saysItself(error) ? reasonOf(error).shown : failureAnswer(error)}`,
		);
	}
}

/** By page, then by the command's id there. */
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

	busy(page: number): boolean {
		return this.jobs.has(page);
	}

	cancelPage(page: number): void {
		for (const token of this.jobs.get(page)?.values() ?? []) token.cancel();
	}
}
