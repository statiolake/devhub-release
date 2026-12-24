/**
 * What starts a program itself, in main's code. `spawn` holds the thread that
 * calls it, and main's is the one every key passes through
 * (docs/process-model.md), so a program run to its end is `runToEnd`
 * (`programRun.ts`) or a `Runtime`'s command, and a stream is
 * `openByteStream`: the process host starts them. A file that imports
 * `child_process`, or calls what starts a program in the process it is in
 * (`spawnWithOwner`, `spawnPiped`), has its reason here, and an entry no
 * longer needed fails too.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { sourceFiles } from "../../model/sourceImports.testKit.js";
import { isTestSupport } from "../../model/testSupport.testKit.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../..");

const ALLOWED: Readonly<Record<string, string>> = {
	"main/terminal/childRun.ts":
		"what the process host runs a bounded command with",
	"main/terminal/streamRun.ts": "what the process host runs a stream with",
	"main/terminal/hubChild.ts": "a host's hub, in the process host",
	"main/terminal/endsWithOwner.ts":
		"what ends the programs of a process that is gone, once in each",
	"main/terminal/pipedChild.ts":
		"what `streamRun.ts` and `hubChild.ts` start theirs with",
	"main/ptyHost/entry.ts": "the pty host: a process of its own",
	"main/shell/loginEnvironment.ts":
		"the login shell's environment, which the process host is itself started with",
	"main/voice/whisperServer.ts": "a server kept between dictations",
	"main/process/lineProcess.ts":
		"a program kept and spoken to in turn over its pipes, not one run to its end",
	"main/orchestrator/oneShot.ts":
		"a CLI told to stop has a while to end by itself, which a bounded command has not",
	"main/secrets/ssh/sshPeer.ts":
		"its child is given a descriptor of main's, which cannot be sent to another process",
	"main/secrets/sources/op.ts":
		"1Password's approval is for the session `op` runs in, and the process host gives each program a new one",
};

describe("a program main's code starts itself", () => {
	it("has a reason", () => {
		const starting = sourceFiles().filter(
			(path) =>
				path.startsWith("main/") &&
				!isTestSupport(path) &&
				/["'](?:node:)?child_process["']|\bspawn(?:WithOwner|Piped)\(/u.test(
					readFileSync(join(SRC, path), "utf8"),
				),
		);
		expect(starting.toSorted()).toEqual(Object.keys(ALLOWED).toSorted());
	});
});
