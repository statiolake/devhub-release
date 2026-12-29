/** The runtime contract (`runtime.contract.suite.ts`), on this machine. */

import { describe, expect, it } from "vitest";
import { LocalRuntime } from "./local.js";
import { describeRuntimeContract } from "./runtime.contract.suite.js";
import { anExec } from "./runtime.testKit.js";

describeRuntimeContract("local", () => new LocalRuntime());

describe("the local runtime's environment", () => {
	it("gives a program exactly the environment its caller names, and nothing of the machine's", async () => {
		// A caller that keeps a program's environment narrow (tmux's, git's)
		// gets only what it gave; the machine's own is for a caller
		// that names none.
		const runtime = new LocalRuntime();
		expect((await runtime.environment())["HOME"]).toBeTruthy();
		const result = await runtime.exec(
			anExec(["/bin/sh", "-c", 'printf "%s|%s" "$DEVHUB_ONLY" "$HOME"'], {
				env: { DEVHUB_ONLY: "yes" },
			}),
		);
		expect(result.stdout.toString("utf8")).toBe("yes|");
	});
});
