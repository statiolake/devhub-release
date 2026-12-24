/**
 * The `devhub` command the tests that need the real one run: the app build's
 * (`out/cli/<this platform>/devhub`, built by `build:devhub-cli`, which `pnpm
 * test` runs first). Where it is missing, or was built from other sources than
 * `cli/` has now, the tests skip and say so, except on CI (`CI` set, as
 * `scripts/test-local.sh` sets it too), where that fails.
 */

import { existsSync, readFileSync } from "node:fs";
import type { Lack } from "../../model/needs.testKit.js";
import { cliBinaryPath } from "../shell/appRoot.js";

const path = cliBinaryPath();
const BUILD =
	"`pnpm --filter @devhub/desktop build:devhub-cli` builds it (Go, https://go.dev/dl/)";

const { builtFrom, sourcesDigest } = (await import(
	// @ts-expect-error: a script, with no types.
	"../../../scripts/devhub-cli-sources.mjs"
)) as { builtFrom: string; sourcesDigest: () => string };

function lack(): Lack {
	if (!existsSync(path))
		return `This build has no devhub command (${path}): ${BUILD}.`;
	const built = existsSync(builtFrom)
		? readFileSync(builtFrom, "utf8").trim()
		: undefined;
	return built === sourcesDigest()
		? undefined
		: `The devhub command (${path}) was not built from cli/ as it is now: ${BUILD}.`;
}

/** Why a test cannot run it. */
export const lacksDevhub: Lack = lack();
if (lacksDevhub !== undefined && (process.env.CI ?? "") !== "")
	throw new Error(lacksDevhub);

export const TEST_DEVHUB = lacksDevhub === undefined ? path : undefined;
