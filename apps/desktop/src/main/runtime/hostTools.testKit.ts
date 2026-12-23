/** What the tests of the tools DevHub delivers to a host need of this build and this machine. */

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Lack } from "../../model/needs.testKit.js";
import { HOST_TOOLS } from "../shell/appRoot.js";

/** Why this build's delivered tools cannot be read. */
export const lacksHostTools = (): Lack =>
	existsSync(join(HOST_TOOLS, "manifest.json"))
		? undefined
		: `This build has no tools for hosts (${HOST_TOOLS}): \`pnpm --filter @devhub/desktop build:binaries\` fetches them.`;

/** Why a delivered tool built for one of `platforms` cannot run on this machine. */
export const lacksPlatform = (...platforms: readonly string[]): Lack =>
	platforms.includes(`${process.platform}-${process.arch}`)
		? undefined
		: `This machine is not ${platforms.join(" or ")}: run the tests on one that is.`;
