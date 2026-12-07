/**
 * Installing an extension: an immutable release, `gh release download`, its
 * attestation, the sha256 lock, unpack (`docs/editor-extensions.md`,
 * "Packaging, versions, updates").
 *
 * The person's `gh` fetches, with their GitHub sign-in, so private
 * repositories work with no token of DevHub's. A release that GitHub does not
 * report as immutable is refused before anything is downloaded. The asset is
 * checked against the release's attestation (`gh release verify-asset`, its
 * JSON read: this tag, this repository, this file name, these bytes), hashed,
 * checked against the lock (a tag whose bytes moved is refused), validated as an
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
import {
	holdsLinks,
	linksConflict,
	taskKeyConflict,
	type LinkCandidate,
} from "./checks.js";
import type { ExtensionLock, LockEntry } from "./lock.js";
import { readTgz, writeFiles, type TarFile } from "./tgz.js";

export const EXTENSION_ASSET = "devhub-extension.tgz";

/** The predicate type of GitHub's release attestation. */
const RELEASE_PREDICATE = "https://in-toto.io/attestation/release/";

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
		readonly kind:
			| "gh"
			| "mutable"
			| "unverified"
			| "moved"
			| "invalid"
			| "conflict",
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
	/** Every other enabled extension, for the `links` check. */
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
	await requireImmutable(environment.gh, repository, tag);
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
			const why = lastLine(download.stderr);
			throw new InstallRefused(
				`\`gh release download ${tag} -R ${repository}\` failed: ${why || "no asset came"}`,
				"gh",
			);
		}
		const bytes = new Uint8Array(readFileSync(assetPath));
		await verifyAttestation(
			environment.gh,
			repository,
			tag,
			assetPath,
			sha256Of(bytes),
		);
		return await install(environment, repository, tag, bytes);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

function lastLine(text: string): string {
	return (text.trim().split("\n").pop() ?? "").trim();
}

/**
 * The release must be immutable (GitHub's `immutable` on the REST release):
 * once published, its tag cannot move and its assets cannot change, and
 * GitHub attests them. Anything else, an absent field included, is refused.
 */
async function requireImmutable(
	gh: RunGh,
	repository: string,
	tag: string,
): Promise<void> {
	const path = `repos/${repository}/releases/tags/${tag}`;
	const result = await gh(["api", path]);
	if (result.code !== 0) {
		throw new InstallRefused(
			`${repository} ${tag}: \`gh api ${path}\` failed: ${lastLine(result.stderr) || "no answer"}`,
			"gh",
		);
	}
	let release: unknown;
	try {
		release = JSON.parse(result.stdout) as unknown;
	} catch (error) {
		throw new InstallRefused(
			`${repository} ${tag}: GitHub's answer for the release is not JSON (${(error as Error).message})`,
			"gh",
		);
	}
	if (
		typeof release !== "object" ||
		release === null ||
		(release as { immutable?: unknown }).immutable !== true
	) {
		throw new InstallRefused(
			`${repository} ${tag} is not an immutable release, so its assets could still be replaced: DevHub installs only immutable releases. Its author must turn on release immutability for ${repository} and publish a new release.`,
			"mutable",
		);
	}
}

interface AttestedStatement {
	readonly subject?: readonly {
		readonly name?: unknown;
		readonly digest?: { readonly sha256?: unknown };
	}[];
	readonly predicateType?: unknown;
	readonly predicate?: {
		readonly tag?: unknown;
		readonly repository?: unknown;
	};
}

/**
 * `gh release verify-asset <tag> <file> --format json`: gh checks the
 * release attestation's signature and that it names the file's digest; the
 * JSON is then read for what gh does not check: the attestation is this
 * repository's release of this tag, and names this file by name and sha256.
 */
async function verifyAttestation(
	gh: RunGh,
	repository: string,
	tag: string,
	assetPath: string,
	sha256: string,
): Promise<void> {
	const result = await gh([
		"release",
		"verify-asset",
		tag,
		assetPath,
		"-R",
		repository,
		"--format",
		"json",
	]);
	const refuse = (why: string): InstallRefused =>
		new InstallRefused(
			`${repository} ${tag}: ${EXTENSION_ASSET} is not verified by the release's attestation: ${why}`,
			"unverified",
		);
	if (result.code !== 0) {
		if (/unknown command "verify-asset"/u.test(result.stderr)) {
			throw new InstallRefused(
				`${repository} ${tag}: this \`gh\` has no \`release verify-asset\` to check the release's attestation; update the GitHub CLI`,
				"gh",
			);
		}
		throw refuse(
			`\`gh release verify-asset\` failed: ${lastLine(result.stderr) || "it said nothing"}`,
		);
	}
	let answer: unknown;
	try {
		answer = JSON.parse(result.stdout) as unknown;
	} catch (error) {
		throw refuse(
			`\`gh release verify-asset\` did not answer JSON (${(error as Error).message})`,
		);
	}
	const statement = (
		answer as { verificationResult?: { statement?: AttestedStatement } } | null
	)?.verificationResult?.statement;
	if (statement === undefined) {
		throw refuse("`gh release verify-asset` answered no attested statement");
	}
	if (
		typeof statement.predicateType !== "string" ||
		!statement.predicateType.startsWith(RELEASE_PREDICATE)
	) {
		throw refuse(
			`the attestation is not a release attestation (${String(statement.predicateType)})`,
		);
	}
	const attestedRepository = statement.predicate?.repository;
	if (
		typeof attestedRepository !== "string" ||
		attestedRepository.toLowerCase() !== repository.toLowerCase()
	) {
		throw refuse(
			`the attestation is for ${String(attestedRepository)}, not ${repository}`,
		);
	}
	if (statement.predicate?.tag !== tag) {
		throw refuse(
			`the attestation is for the tag ${String(statement.predicate?.tag)}, not ${tag}`,
		);
	}
	const named = statement.subject?.find(
		(subject) => subject.name === EXTENSION_ASSET,
	);
	if (named === undefined) {
		throw refuse(`the attestation names no ${EXTENSION_ASSET}`);
	}
	if (named.digest?.sha256 !== sha256) {
		throw refuse(
			`the attestation's ${EXTENSION_ASSET} is sha256:${String(named.digest?.sha256)}, the downloaded one sha256:${sha256}`,
		);
	}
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
			{ repository, manifest },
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
	const keyConflict = taskKeyConflict(
		{ repository, manifest },
		environment.others(),
	);
	if (keyConflict !== undefined) {
		return Promise.reject(
			new InstallRefused(
				`${repository} ${tag}: ${keyConflict.message}`,
				"conflict",
			),
		);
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
