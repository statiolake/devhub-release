/**
 * The bash the tests that need a real one run: DevHub's own (`out/bash`,
 * fetched by `build:binaries`, which `pnpm test` runs first), never the PATH's —
 * it is the one DevHub runs, and the PATH's may be a bash DevHub does not
 * (macOS's `/bin/bash` is 3.2, whose readline has no bracketed paste). Where it
 * is missing the tests skip, except on CI (`CI` set, as `scripts/test-local.sh`
 * sets it too), where that fails.
 */

import { bundledBash, bundledBashMissing } from "./bundledBash.js";

function testBash(): string | undefined {
	const bash = bundledBash();
	if (bash === undefined && (process.env.CI ?? "") !== "") {
		throw new Error(bundledBashMissing());
	}
	return bash;
}

export const TEST_BASH = testBash();
