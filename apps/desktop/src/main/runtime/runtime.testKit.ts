/** A whole one of what `main/runtime/runtime.ts` declares, for the tests that make them. */

import type { ExecResult } from "./runtime.js";

/** A whole `ExecResult`: a test names what its case is about. */
export const anExecResult = ({
	stdout = "",
	stderr = "",
	...over
}: Partial<Omit<ExecResult, "stdout" | "stderr">> & {
	readonly stdout?: string | Buffer;
	readonly stderr?: string | Buffer;
} = {}): ExecResult => ({
	stdout: Buffer.from(stdout),
	stderr: Buffer.from(stderr),
	code: 0,
	signal: null,
	...over,
});
