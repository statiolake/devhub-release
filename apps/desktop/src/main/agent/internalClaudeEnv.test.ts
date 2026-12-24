/**
 * DevHub never sets Claude Code's internal identity — the entrypoint, the
 * Agent SDK's version, the `x-app` header or the like — on any spawn
 * (`docs/claude-billing.md`): these names appear nowhere in DevHub's runtime
 * sources.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isTestSupport } from "../../model/testSupport.testKit.js";

const SRC = fileURLToPath(new URL("../..", import.meta.url));
const CLI = fileURLToPath(new URL("../../../../../cli", import.meta.url));

const INTERNAL =
	/CLAUDE_CODE_ENTRYPOINT|CLAUDE_AGENT_SDK_VERSION|CLAUDE_AGENT_SDK_CLIENT_APP|CLAUDECODE\b|CLAUDE_CODE_SDK|["'`]x-app["'`]|x-app:/u;

function sources(root: string): string[] {
	const found: string[] = [];
	const walk = (directory: string) => {
		for (const name of readdirSync(directory)) {
			if (name === "node_modules" || name === "fonts") continue;
			const path = join(directory, name);
			if (statSync(path).isDirectory()) walk(path);
			else if (/\.(ts|tsx|go|sh|mjs)$/u.test(name) && !isTestSupport(name))
				found.push(path);
		}
	};
	walk(root);
	return found;
}

describe("Claude Code's internal variables", () => {
	it("are set nowhere in DevHub's runtime sources", () => {
		const offending = [...sources(SRC), ...sources(CLI)]
			.filter((path) => INTERNAL.test(readFileSync(path, "utf8")))
			.map((path) => relative(SRC, path));
		expect(offending).toEqual([]);
	});
});
