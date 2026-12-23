/**
 * The `devhub` command the tests that need the real one run: the app build's
 * (`out/cli/<this platform>/devhub`, built by `build:devhub-cli`, which `pnpm
 * test` runs first). Where it is missing the tests skip, except on CI (`CI`
 * set, as `scripts/test-local.sh` sets it too), where that fails.
 */

import { existsSync } from "node:fs";
import type { Lack } from "../../model/needs.testKit.js";
import { cliBinaryPath } from "../shell/appRoot.js";

const path = cliBinaryPath();
const MISSING = `This build has no devhub command (${path}): \`pnpm --filter @devhub/desktop build:devhub-cli\` builds it.`;

function testDevhub(): string | undefined {
	if (existsSync(path)) return path;
	if ((process.env.CI ?? "") !== "") {
		throw new Error(MISSING);
	}
	return undefined;
}

export const TEST_DEVHUB = testDevhub();

/** Why a test cannot run it. */
export const lacksDevhub: Lack =
	TEST_DEVHUB === undefined ? MISSING : undefined;
