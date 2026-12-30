/**
 * The programs DevHub puts on a machine it reaches over SSH, from inside the
 * app (`docs/remote-ssh.md`, "Everything a host is given comes from inside the
 * app").
 *
 * The app build (`scripts/fetch-binaries.mjs`) leaves each tool's tarball,
 * still compressed, in `out/host-tools/<os>-<arch>/`; a Node is keyed there by
 * Node's own name (`linux-x64-musl`), one per C library (`nodeBuild.ts`).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Reason, Refusal } from "../../model/refusal.js";
import { type HostBuiltTool, programInTool } from "../shell/appRoot.js";
import { appLacks, appLacksFor, appCopy, buildStep } from "./appPrograms.js";

export type HostTool = HostBuiltTool | "devhub";

export interface ToolDelivery {
	readonly tool: HostTool;
	/** Names the directory it installs into. */
	readonly version: string;
	/** Relative to the host's `$HOME`. */
	readonly directory: string;
	/** `platform`: `<os>-<arch>`. */
	tarball(platform: string): Promise<ToolTarball>;
}

export type ToolDeliveries = Readonly<Record<HostTool, ToolDelivery>>;

export interface ToolTarball {
	readonly bytes: Uint8Array;
	/**
	 * Absent: a `.tar.gz` holding `topLevelDirectory`. `"binary"`: the
	 * program itself, one static file, which the install writes to
	 * `bin/<tool>` (the app's own `devhub`, `bundledTool.ts`).
	 */
	readonly format?: "binary";
	/** The single directory inside the archive. */
	readonly topLevelDirectory: string;
	/** What the bytes were checked against. */
	readonly verifiedSha256: string;
}

/**
 * In its unpacked archive, on a host as on this machine. The app build checks
 * every bundled tarball has it there.
 */
export function toolBinaryPath(tool: HostTool): string {
	return tool === "devhub" ? "bin/devhub" : programInTool(tool);
}

/** To prove it runs on that machine. */
export function toolVersionArgument(tool: HostTool): string {
	switch (tool) {
		case "tmux":
			return "-V";
		// `devhub --version` asks the running DevHub over its socket, which a
		// host may not have yet; `--help` answers from the binary alone.
		case "devhub":
			return "--help";
		default:
			return "--version";
	}
}

const HOST_TOOLS_MANIFEST = "manifest.json";

export interface HostToolsManifest {
	/** The bundled OpenSSH's (`bundledSshBuild`). */
	readonly opensshKey?: string;
	readonly tools: Readonly<
		Partial<
			Record<
				HostTool,
				{
					readonly version: string;
					readonly binary: string;
					readonly platforms: Readonly<
						Record<
							string,
							{
								readonly file: string;
								readonly sha256: string;
								readonly topLevelDirectory: string;
							}
						>
					>;
				}
			>
		>
	>;
}

/** `root`: the host tools' directory. Undefined when this build made none. */
export function hostToolsManifest(root: string): HostToolsManifest | undefined {
	try {
		return JSON.parse(
			readFileSync(join(root, HOST_TOOLS_MANIFEST), "utf8"),
		) as HostToolsManifest;
	} catch {
		return undefined;
	}
}

/**
 * `root`: the app's `out/host-tools`. A build without it still makes a
 * delivery, whose every `tarball` names the build step: a runtime is made for
 * every host whether or not it ever asks.
 */
export class BundledArchiveDelivery implements ToolDelivery {
	readonly tool: HostTool;
	readonly version: string;
	readonly directory: string;
	readonly #root: string;
	readonly #entry: HostToolsManifest["tools"][HostTool];
	readonly #missing: Reason | undefined;

	constructor(tool: HostTool, directory: string, root: string) {
		this.tool = tool;
		this.directory = directory;
		this.#root = root;
		const path = join(root, HOST_TOOLS_MANIFEST);
		const manifest = hostToolsManifest(root);
		this.#entry = manifest?.tools[tool];
		this.version = this.#entry?.version ?? "";
		this.#missing =
			manifest === undefined
				? appLacks(
						tool,
						`${path} is not there, so no machine can be given DevHub's ${tool}. ` +
							`It is produced by ${buildStep("build:binaries")}.`,
					)
				: this.#entry === undefined
					? appLacks(
							tool,
							`this build of DevHub bundles no ${tool} for SSH hosts (${path})`,
						)
					: undefined;
	}

	async tarball(platform: string): Promise<ToolTarball> {
		if (this.#missing !== undefined)
			throw new Refusal(this.#missing.message, this.#missing.shown);
		const bundled = this.#entry?.platforms[platform];
		if (bundled === undefined) {
			throw appLacksFor(
				this.tool,
				platform,
				`this build of DevHub bundles ${this.tool} for ` +
					`${Object.keys(this.#entry?.platforms ?? {}).join(", ")}, not ${platform}`,
			);
		}
		const path = join(this.#root, bundled.file);
		const bytes = await appCopy(this.tool, path, bundled.sha256);
		return {
			bytes,
			topLevelDirectory: bundled.topLevelDirectory,
			verifiedSha256: bundled.sha256,
		};
	}
}

export function bundledHostTool(
	tool: HostTool,
	directory: string,
	root: string,
): ToolDelivery {
	return new BundledArchiveDelivery(tool, directory, root);
}
