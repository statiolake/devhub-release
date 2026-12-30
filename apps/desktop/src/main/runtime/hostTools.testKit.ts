import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Lack } from "../../model/needs.testKit.js";
import { HOST_TOOLS } from "../shell/appRoot.js";

export const lacksHostTools = (): Lack =>
	existsSync(join(HOST_TOOLS, "manifest.json"))
		? undefined
		: `This build has no tools for hosts (${HOST_TOOLS}): \`pnpm --filter @devhub/desktop build:binaries\` fetches them.`;

export const lacksPlatform = (...platforms: readonly string[]): Lack =>
	platforms.includes(`${process.platform}-${process.arch}`)
		? undefined
		: `This machine is not ${platforms.join(" or ")}: run the tests on one that is.`;
