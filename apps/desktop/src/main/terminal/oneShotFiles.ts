/**
 * The files DevHub writes for one tmux invocation to read: the startup config
 * (`-f`) and a PTY's command (`launchScripts.ts`). They are created 0600 under
 * a name nobody else chose, on the machine tmux runs on, and removed once read.
 */

import { PRIVATE_FILE } from "../../model/atomicFile.js";
import { writeNewText } from "../runtime/wholeText.js";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { Runtime } from "../runtime/runtime.js";
import { portFailure, type ReportAnomaly } from "./ports.js";
import { joined } from "../../model/japaneseSpacing.js";
import { machinePrefix } from "../../model/machineName.js";

export interface OneShotFile {
	readonly path: string;
}

export class OneShotFiles {
	constructor(
		readonly o: {
			readonly host: Runtime;
			readonly directory: string;
			readonly reportAnomaly: ReportAnomaly;
		},
	) {}

	async create(prefix: string, text: string): Promise<OneShotFile> {
		for (let attempt = 0; attempt < 8; attempt += 1) {
			const path = join(
				this.o.directory,
				`${prefix}-${process.pid}-${randomBytes(6).toString("hex")}`,
			);
			let created: boolean;
			try {
				// Exclusive create: never write through an existing path.
				created = await writeNewText(this.o.host, path, text, PRIVATE_FILE);
			} catch (failure: unknown) {
				throw portFailure("failed", { cause: failure });
			}
			if (created) return { path };
		}
		throw portFailure("failed");
	}

	async discard(file: OneShotFile): Promise<void> {
		try {
			await this.o.host.removeTree(file.path);
		} catch (failure: unknown) {
			this.o.reportAnomaly(
				failure,
				joined(
					machinePrefix(this.o.host.names),
					`一時ファイル ${file.path} の削除`,
				),
			);
		}
	}
}
