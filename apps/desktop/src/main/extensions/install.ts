/**
 * Installing an extension: `gh release download`, the sha256 lock, unpack
 * (`docs/editor-extensions.md`, "Packaging, versions, updates").
 *
 * The person's `gh` fetches, with their GitHub sign-in, so private
 * repositories work with no token of DevHub's. The asset is hashed, checked
 * against the lock (a tag whose bytes moved is refused), validated as an
 * extension (manifest, the bundled file of every part, the one API
 * version, one `links` holder) and only then unpacked into
 * `<root>/<owner>/<repo>/<tag>-<sha256>/`. The asset itself is kept beside
 * it as `<tag>-<sha256>.tgz`: it is what is delivered to hosts.
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { EXTENSION_NAME } from "../../model/config.js";
import {
	describeProblems,
	parseManifest,
	type ExtensionManifest,
	type ManifestResult,
} from "../../ipc/extensionManifest.js";
import { holdsLinks, linksConflict, type LinkCandidate } from "./checks.js";
import type { ExtensionLock, LockEntry } from "./lock.js";
import { readTgz, writeFiles, type TarFile } from "./tgz.js";

export const EXTENSION_ASSET = "devhub-extension.tgz";

/** A tag is an argument to `gh`: never one that could be read as a flag. */
const TAG = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/u;

export interface GhResult {
	readonly code: number | null;
	readonly stdout: string;
	readonly stderr: string;
}

/** Runs the person's `gh` (`gh` resolved as `shell/github.ts` has it). */
export type RunGh = (args: readonly string[]) => Promise<GhResult>;

const GH_TIMEOUT_MS = 120_000;

/** The person's `gh`, run with DevHub's environment. */
export function runGhProgram(
	environment: Readonly<Record<string, string | undefined>>,
	program = "gh",
): RunGh {
	return (args) =>
		new Promise<GhResult>((resolve) => {
			const child = spawn(program, [...args], {
				env: environment as NodeJS.ProcessEnv,
				stdio: ["ignore", "pipe", "pipe"],
			});
			let stdout = "";
			let stderr = "";
			child.stdout.on(
				"data",
				(chunk: Buffer) => (stdout += chunk.toString("utf8")),
			);
			child.stderr.on(
				"data",
				(chunk: Buffer) => (stderr += chunk.toString("utf8")),
			);
			const timer = setTimeout(() => child.kill("SIGKILL"), GH_TIMEOUT_MS);
			child.once("error", (error: NodeJS.ErrnoException) => {
				clearTimeout(timer);
				resolve({
					code: null,
					stdout,
					stderr:
						error.code === "ENOENT"
							? "there is no `gh` on DevHub's PATH"
							: error.message,
				});
			});
			child.once("close", (code) => {
				clearTimeout(timer);
				resolve({ code, stdout, stderr });
			});
		});
}

/** An install refused, with the sentence the settings window shows. */
export class InstallRefused extends Error {
	constructor(
		message: string,
		readonly kind: "gh" | "moved" | "invalid" | "conflict",
	) {
		super(message);
		this.name = "InstallRefused";
	}
}

export interface InstalledExtension {
	readonly entry: LockEntry;
	readonly manifest: ExtensionManifest;
	/** Where its files are on this Mac. */
	readonly directory: string;
	/** The asset, as locked. */
	readonly tgzPath: string;
}

export interface InstallEnvironment {
	/** `<userData>/extensions`. */
	readonly root: string;
	readonly lock: ExtensionLock;
	readonly gh: RunGh;
	/** Every other enabled extension, bundled ones included, for the `links` check. */
	readonly others: () => readonly LinkCandidate[];
	readonly now?: () => Date;
}

/** `<root>/<owner>/<repo>/<tag>-<sha256>`: where a locked version is unpacked. */
export function versionDirectory(
	root: string,
	repository: string,
	tag: string,
	sha256: string,
): string {
	return join(root, ...repository.split("/"), `${tag}-${sha256}`);
}

export function sha256Of(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

/**
 * What an asset must be to be an extension, checked before anything is
 * unpacked or locked. Throws `InstallRefused`.
 */
export function validateAsset(
	repository: string,
	tag: string,
	files: readonly TarFile[],
): ExtensionManifest {
	const manifestFile = files.find((file) => file.path === "manifest.json");
	if (manifestFile === undefined) {
		throw new InstallRefused(
			`${repository} ${tag}: ${EXTENSION_ASSET} has no manifest.json at its top`,
			"invalid",
		);
	}
	const parsed = parseManifest(new TextDecoder().decode(manifestFile.bytes));
	if (!parsed.ok) {
		throw new InstallRefused(
			`${repository} ${tag}: ${describeProblems(parsed.problems)}`,
			"invalid",
		);
	}
	const manifest = parsed.manifest;
	const paths = new Set(files.map((file) => file.path));
	for (const [role, part] of Object.entries(manifest.parts)) {
		if (part !== undefined && !paths.has(part.main.replace(/^\.\//u, ""))) {
			throw new InstallRefused(
				`${repository} ${tag}: the ${role} part's file "${part.main}" is not in the asset`,
				"invalid",
			);
		}
	}
	if (tag.replace(/^v/u, "") !== manifest.version) {
		throw new InstallRefused(
			`${repository}: the release is ${tag}, but its manifest says version ${manifest.version}`,
			"invalid",
		);
	}
	return manifest;
}

export async function installExtension(
	environment: InstallEnvironment,
	repository: string,
	tag: string,
): Promise<InstalledExtension> {
	if (!EXTENSION_NAME.test(repository)) {
		throw new InstallRefused(`"${repository}" is not owner/repo`, "invalid");
	}
	if (!TAG.test(tag)) {
		throw new InstallRefused(`"${tag}" is not a release tag`, "invalid");
	}
	mkdirSync(environment.root, { recursive: true });
	const scratch = mkdtempSync(join(environment.root, ".download-"));
	try {
		const download = await environment.gh([
			"release",
			"download",
			tag,
			"-R",
			repository,
			"-p",
			EXTENSION_ASSET,
			"--dir",
			scratch,
		]);
		const assetPath = join(scratch, EXTENSION_ASSET);
		if (download.code !== 0 || !existsSync(assetPath)) {
			const why = (download.stderr.trim().split("\n").pop() ?? "").trim();
			throw new InstallRefused(
				`\`gh release download ${tag} -R ${repository}\` failed: ${why || "no asset came"}`,
				"gh",
			);
		}
		const bytes = new Uint8Array(readFileSync(assetPath));
		return await install(environment, repository, tag, bytes);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

/**
 * The part of an install that needs the asset's bytes, not the network:
 * lock check, validation, unpack, lock.
 */
export async function installBytes(
	environment: InstallEnvironment,
	repository: string,
	tag: string,
	bytes: Uint8Array,
): Promise<InstalledExtension> {
	return install(environment, repository, tag, bytes);
}

function install(
	environment: InstallEnvironment,
	repository: string,
	tag: string,
	bytes: Uint8Array,
): Promise<InstalledExtension> {
	const sha256 = sha256Of(bytes);
	const checked = environment.lock.check(repository, tag, sha256);
	if (checked.kind === "moved") {
		return Promise.reject(new InstallRefused(checked.message, "moved"));
	}
	let files: readonly TarFile[];
	try {
		files = readTgz(bytes);
	} catch (error) {
		return Promise.reject(
			new InstallRefused(
				`${repository} ${tag}: ${(error as Error).message}`,
				"invalid",
			),
		);
	}
	const manifest = validateAsset(repository, tag, files);
	if (holdsLinks(manifest)) {
		const conflict = linksConflict(
			{ repository, manifest, bundled: false },
			environment.others(),
		);
		if (conflict !== undefined) {
			return Promise.reject(
				new InstallRefused(
					`${repository} ${tag}: ${conflict.message}`,
					"conflict",
				),
			);
		}
	}
	const directory = versionDirectory(environment.root, repository, tag, sha256);
	const tgzPath = `${directory}.tgz`;
	if (!existsSync(join(directory, "manifest.json"))) {
		const staging = `${directory}.unpacking`;
		rmSync(staging, { recursive: true, force: true });
		rmSync(directory, { recursive: true, force: true });
		writeFiles(staging, files);
		renameSync(staging, directory);
	}
	writeFileSync(tgzPath, bytes);
	const entry = environment.lock.record({
		repository,
		tag,
		sha256,
		installedAt: (environment.now?.() ?? new Date()).toISOString(),
	});
	return Promise.resolve({ entry, manifest, directory, tgzPath });
}

/** The manifest of an installed version, read back from its directory. */
export function readInstalledManifest(directory: string): ManifestResult {
	return parseManifest(readFileSync(join(directory, "manifest.json"), "utf8"));
}
