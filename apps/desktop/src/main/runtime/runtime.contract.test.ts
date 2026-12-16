/** The runtime contract (`runtime.contract.suite.ts`), on this machine. */

import { describe, expect, it } from "vitest";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import { LocalRuntime } from "./local.js";
import { describeRuntimeContract } from "./runtime.contract.suite.js";

describeRuntimeContract("local", () => new LocalRuntime());

describe("the local runtime's environment", () => {
	it("gives a program exactly the environment its caller names, and nothing of the machine's", async () => {
		// A caller that keeps a program's environment narrow (tmux's, git's)
		// still gets only what it gave; the machine's own is for a caller
		// that names none.
		const runtime = new LocalRuntime();
		expect((await runtime.environment())["HOME"]).toBeTruthy();
		const result = await runtime.exec({
			argv: ["/bin/sh", "-c", 'printf "%s|%s" "$DEVHUB_ONLY" "$HOME"'],
			env: { DEVHUB_ONLY: "yes" },
			deadline: OperationDeadline.in(10_000),
			cancel: new CancellationToken(),
			limits: {
				stdoutBytes: 4096,
				stderrBytes: 4096,
				overflow: { kind: "truncate" },
			},
		});
		expect(result.stdout.toString("utf8")).toBe("yes|");
	});
});
