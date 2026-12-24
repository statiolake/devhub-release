/** The machine and the profiles the tests of the CLIs' sessions read with. */

import { readsTexts } from "../../runtime/textFile.testKit.js";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { SessionProfile } from "./sessionReading.js";
import { agentProfileId, sessionId } from "../../../model/ids.js";
import { errorWire } from "../../../model/failure.js";
import { type Runtime, RuntimeFileError } from "../../runtime/runtime.js";
import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";

export const FIXTURE = join(
	dirname(fileURLToPath(import.meta.url)),
	"fixtures",
	"claude-session-file.handwritten.jsonl",
);
export const SESSION = sessionId("00000000-0000-4000-8000-00000000000a");

export const CLAUDE: SessionProfile = {
	id: agentProfileId("claude"),
	kind: "claude",
	command: "claude",
	args: [],
	env: new Map(),
	displayName: "Claude",
	secretEnv: new Map(),
};
export const CODEX: SessionProfile = {
	id: agentProfileId("codex"),
	kind: "codex",
	command: "codex",
	args: [],
	env: new Map(),
	displayName: "Codex",
	secretEnv: new Map(),
};

export async function touch(path: string, seconds: number): Promise<void> {
	const { utimes } = await import("node:fs/promises");
	await utimes(path, seconds, seconds);
}

/** What a failure is drawn as: its code, and the sentence its raiser wrote. */
export async function drawnAs(settled: Promise<unknown>) {
	return errorWire(
		await settled.then(
			() => {
				throw new Error("it did not fail");
			},
			(failure: unknown) => failure,
		),
	);
}

/** `runtime`, on which a program writes `stdout` and `stderr` and ends. */
export const programSaying = (
	runtime: Runtime,
	stdout: string,
	stderr = "",
): Runtime => ({
	...runtime,
	exec: () =>
		Promise.resolve({
			code: 0,
			signal: null,
			stdout: Buffer.from(stdout),
			stderr: Buffer.from(stderr),
		}),
});

/**
 * The parts of a machine these read: its home, a realpath that maps `/work`
 * under it, a file read, and `exec` run here for real.
 */
export function fakeRuntime(home: string): Runtime {
	const machine = { PATH: process.env["PATH"] ?? "/usr/bin:/bin" };
	const runtime: Partial<Runtime> = {
		names: {},
		home: () => Promise.resolve(home),
		environment: () => Promise.resolve(machine),
		realpath: (path) => Promise.resolve(path),
		readFile: readsTexts(async (path) => {
			try {
				return await readFile(path, "utf8");
			} catch (error: unknown) {
				throw new RuntimeFileError(path, (error as { code?: string }).code);
			}
		}),
		// As the real runner does (`childRun.ts`): a request with no input
		// gives the script none (no pipe to write into, so nothing to break
		// when it ends without reading); a script that ends without reading
		// the input it was given answers with its own status, and only one
		// that says it succeeded with its input unread has failed to take it.
		exec: (request) =>
			new Promise((resolve, reject) => {
				let unread: Error | undefined;
				// `stdio` is spawn's, which execFile passes on.
				const options = {
					// As a runtime does (`ExecRequest.env`): none named is the
					// machine's own.
					env: (request.env ?? machine) as NodeJS.ProcessEnv,
					encoding: "buffer" as const,
					stdio: [
						request.stdin === undefined ? "ignore" : "pipe",
						"pipe",
						"pipe",
					],
				};
				const child = execFile(
					request.argv[0]!,
					request.argv.slice(1),
					options,
					(error, stdout, stderr) => {
						if (!error && unread) {
							reject(unread);
							return;
						}
						resolve({
							code: error ? ((error as { code?: number }).code ?? 1) : 0,
							signal: null,
							stdout,
							stderr,
						});
					},
				);
				if (request.stdin === undefined) return;
				child.stdin!.on("error", (error) => {
					unread ??= error;
				});
				child.stdin!.end(request.stdin);
			}),
	};
	return runtime as Runtime;
}
