/**
 * A program DevHub builds with the app and puts on a host as one file rather
 * than as a tarball: the `devhub` command (`docs/devhub-cli.md`, "On a host").md`, "Delivery").
 */

import { sha256Sums } from "../../model/sha256Sums.js";
import { sha256Hex } from "../../model/sha256.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HostTool, ToolDelivery, ToolTarball } from "./toolDelivery.js";
import { type Reason, Refusal } from "../../model/refusal.js";
import { appLacks, appLacksFor, appCopy, buildStep } from "./appPrograms.js";

export class BundledToolDelivery implements ToolDelivery {
	readonly tool: HostTool;
	readonly version: string;
	readonly directory: string;
	readonly #root: string;
	readonly #sums: ReadonlyMap<string, string>;
	readonly #missing: Reason | undefined;

	/**
	 * `root` is the build's `out/cli`. Without its `SHA256SUMS`, every `tarball`
	 * refuses, naming the build step.
	 */
	constructor(tool: HostTool, directory: string, root: string) {
		this.tool = tool;
		this.directory = directory;
		this.#root = root;
		const sumsPath = join(root, "SHA256SUMS");
		let text: string | undefined;
		try {
			text = readFileSync(sumsPath, "utf8");
		} catch {
			text = undefined;
		}
		this.#missing =
			text === undefined
				? appLacks(
						tool,
						`${sumsPath} is not there, so no machine can be given a '${tool}' ` +
							`command. It is produced by ${buildStep("build:devhub-cli")}.`,
					)
				: undefined;
		this.version = text === undefined ? "" : sha256Hex(text, 12);
		this.#sums = sha256Sums(text ?? "");
	}

	async tarball(platform: string): Promise<ToolTarball> {
		if (this.#missing !== undefined)
			throw new Refusal(this.#missing.message, this.#missing.shown);
		const name = `${platform}/${this.tool}`;
		const pinned = this.#sums.get(name);
		if (pinned === undefined) {
			throw appLacksFor(
				this.tool,
				platform,
				`this build of DevHub has no ${this.tool} for ${platform} ` +
					`(${join(this.#root, "SHA256SUMS")} lists ${[...this.#sums.keys()].join(", ")})`,
			);
		}
		const path = join(this.#root, name);
		const bytes = await appCopy(this.tool, path, pinned);
		return {
			bytes,
			format: "binary",
			topLevelDirectory: "",
			verifiedSha256: pinned,
		};
	}
}
