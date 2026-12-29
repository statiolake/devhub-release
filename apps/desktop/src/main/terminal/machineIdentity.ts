/**
 * This machine's own id, given by its system and kept over restarts and
 * renames: what tells a user-data directory that was brought here from one
 * made here (`owner.ts`). It is read here and goes nowhere: what is kept of it
 * is a digest.
 */

import { readFile } from "node:fs/promises";
import { failureText } from "../../model/failure.js";
import { programOutput } from "./programRun.js";

const IOREG = "/usr/sbin/ioreg";
const MACHINE_ID = "/etc/machine-id";

/** Undefined where the system does not say, with why on the log. */
export async function machineIdentity(
	platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
	try {
		const said =
			platform === "darwin"
				? /"IOPlatformUUID" = "([^"]+)"/u.exec(
						await programOutput({
							file: IOREG,
							args: ["-rd1", "-c", "IOPlatformExpertDevice"],
							env: {},
							timeoutMs: 5_000,
						}),
					)?.[1]
				: (await readFile(MACHINE_ID, "utf8")).trim();
		// What systemd has there until a first start has given it one.
		if (said === undefined || said === "" || said === "uninitialized")
			throw new Error("it answered without one");
		return said;
	} catch (failure: unknown) {
		console.warn(
			`[devhub] this machine's own id was not read: ${failureText(failure)}`,
		);
		return undefined;
	}
}
