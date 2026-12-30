/**
 * A dev container's build log (`docs/container-workspaces.md`, "Attaching and
 * creating"), written on this Mac as it arrives, so that anybody can follow it.
 *
 * A bring-up makes a new file rather than truncating the last one's, so a
 * reader following the old one can tell by its identity that a new one has
 * begun.
 */

import { sha256Hex } from "../../model/sha256.js";
import type { MachineFolder } from "../../model/machineId.js";
import { Buffer } from "node:buffer";
import { closeSync, mkdirSync, openSync, rmSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";

export interface BuiltContainer extends MachineFolder {
	readonly configFile: string;
}

export function builtContainerKey(container: BuiltContainer): string {
	return [container.machine, container.root, container.configFile].join("\0");
}

/**
 * Named by a hash, since the names spelled out are far longer than a file name
 * may be.
 */
export function containerBuildLogPath(
	userDataDirectory: string,
	container: BuiltContainer,
): string {
	const name = sha256Hex(builtContainerKey(container), 32);
	return join(userDataDirectory, "container-logs", `${name}.log`);
}

/**
 * Its writes are synchronous: a chunk is on disk when the CLI's next one
 * arrives, so the order is the CLI's. One that fails throws, since a log that
 * silently stops lies about where the build got to.
 */
export class BuildLogFile {
	readonly #fd: number;

	private constructor(fd: number) {
		this.#fd = fd;
	}

	static begin(path: string, command: string): BuildLogFile {
		mkdirSync(dirname(path), { recursive: true });
		rmSync(path, { force: true });
		const log = new BuildLogFile(openSync(path, "wx"));
		log.write(`$ ${command}\n# ${new Date().toISOString()}\n\n`);
		return log;
	}

	write(chunk: Uint8Array | string): void {
		writeSync(
			this.#fd,
			typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk,
		);
	}

	end(outcome: string): void {
		try {
			this.write(`\n# ${outcome}\n`);
		} finally {
			closeSync(this.#fd);
		}
	}
}
