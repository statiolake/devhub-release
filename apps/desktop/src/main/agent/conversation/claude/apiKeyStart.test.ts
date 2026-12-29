import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	makeScratchDir,
	removeScratchDir,
} from "../../../../model/scratch.testKit.js";
import { onApiKey } from "./apiKeyStart.js";

let scratch: string;
beforeEach(() => {
	scratch = makeScratchDir("api-key-start");
});
afterEach(() => {
	removeScratchDir(scratch);
});

describe("a Claude CLI started on the API key", () => {
	it("has the key and no other credential, whatever its environment held", () => {
		const keyFile = join(scratch, "a1.ANTHROPIC_API_KEY");
		writeFileSync(keyFile, "the-key", { mode: 0o600 });
		const { file, args, env } = onApiKey(
			{
				file: "/bin/sh",
				args: [
					"-c",
					'echo "$ANTHROPIC_API_KEY|${ANTHROPIC_AUTH_TOKEN-none}|${CLAUDE_CODE_OAUTH_TOKEN-none}|$KEPT"',
				],
				env: { KEPT: "kept", ANTHROPIC_AUTH_TOKEN: "a-gateway" },
			},
			{ keyFile },
		);
		const run = spawnSync(file, args, {
			encoding: "utf8",
			env: {
				PATH: process.env["PATH"],
				ANTHROPIC_API_KEY: "another",
				CLAUDE_CODE_OAUTH_TOKEN: "the-plan",
				...env,
			},
		});
		expect(run.stdout).toBe("the-key|none|none|kept\n");
		expect(existsSync(keyFile)).toBe(false);
	});
});
