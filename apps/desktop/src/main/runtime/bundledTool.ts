/**
 * A program DevHub builds with the app and puts on a host as one file, rather
 * than as a tarball (`toolDelivery.ts`): the `devhub` command (`cli/`,
 * `docs/devhub-cli.md`).
 *
 * The same `ToolDelivery` tmux and bash are carried by, so a host
 * installs it the same way — `~/.devhub-server/<tool>/<version>/bin/
 * <tool>`, asked before and after — and only where the bytes come from
 * differs. The app build leaves one static binary per platform in
 * `out/cli/<os>-<arch>/<tool>` and their digests in `out/cli/SHA256SUMS`
 * (`scripts/build-devhub-cli.mjs`); the packaged app carries `out/` whole.
 * Nothing is downloaded and nothing is published: unlike tmux and bash, the
 * command is one build with the app, and a host holds the command of the
 * DevHub that connects to it.
 *
 * **The version is the build's.** The first 12 hex digits of the digest of
 * `SHA256SUMS`: every binary's digest, so any change to any of them is a new
 * version directory beside the old one, and a rebuild of the same source —
 * the build is reproducible (`-trimpath`, no cgo) — installs nothing. The
 * command and the app it talks to are one build, and this is how a host
 * holds the command of the DevHub that connects to it.
 */

import { sha256Sums } from "../../model/sha256Sums.js";
import { sha256Hex } from "../../model/sha256.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HostTool, ToolDelivery, ToolTarball } from "./toolDelivery.js";
import { type Reason, Refusal } from "../../model/refusal.js";
import { appLacks, appLacksFor, appCopy } from "./appPrograms.js";

export class BundledToolDelivery implements ToolDelivery {
	readonly tool: HostTool;
	readonly version: string;
	readonly directory: string;
	readonly #root: string;
	readonly #sums: ReadonlyMap<string, string>;
	readonly #missing: Reason | undefined;

	/**
	 * `root` is the build's `out/cli`. A build without it (`SHA256SUMS` not
	 * there) still makes a delivery, whose every `tarball` names the build
	 * step: a runtime is made for every host whether or not it ever asks.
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
							"command. It is produced by `pnpm --filter @devhub/desktop build` " +
							"(the build:devhub-cli step).",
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

/** For `setRuntimeProfile`: the delivery of one bundled tool. */
export function bundledToolDelivery(
	tool: HostTool,
	directory: string,
	root: string,
): ToolDelivery {
	return new BundledToolDelivery(tool, directory, root);
}
