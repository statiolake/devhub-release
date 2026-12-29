/** A whole one of what `main/runtime/runtime.ts` declares, for the tests that make them. */

import { CancellationToken } from "../terminal/ports.js";
import { OperationDeadline } from "../terminal/command.js";
import { fakeOf } from "../../model/fake.testKit.js";
import type {
	ExecLimits,
	ExecRequest,
	ExecResult,
	Runtime,
} from "./runtime.js";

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

/** Room for a short answer; what is past it is cut. */
export const SHORT_ANSWER: ExecLimits = {
	stdoutBytes: 4096,
	stderrBytes: 4096,
	overflow: { kind: "truncate" },
};

/** `argv` run for a short answer, within ten seconds: a test names what its case is about. */
export const anExec = (
	argv: readonly string[],
	over: Partial<ExecRequest> = {},
): ExecRequest => ({
	argv,
	deadline: OperationDeadline.in(10_000),
	cancel: new CancellationToken(),
	limits: SHORT_ANSWER,
	...over,
});

/**
 * A machine that answers what the test says and refuses the rest. It has
 * neither of the members a `Runtime` may lack, and no path on it is a link.
 */
export const aMachine = (
	answers: Parameters<typeof fakeOf<Runtime>>[1],
): Runtime =>
	fakeOf<Runtime>("Runtime", {
		ptyPlan: undefined,
		deepestExisting: undefined,
		linkAt: () => Promise.resolve(undefined),
		...answers,
	});
