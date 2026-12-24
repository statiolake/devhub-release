/**
 * Installing an extension: an immutable release, `gh release download`, its
 * attestation, the sha256 lock, unpack (`docs/extensions.md`,
 * "Packaging, versions, updates").
 *
 * The person's `gh` fetches, with their GitHub sign-in, so private
 * repositories work with no token of DevHub's. A release that GitHub does not
 * report as immutable is refused before anything is downloaded. The asset is
 * checked against the release's attestation (`gh release verify-asset`, its
 * JSON read: this tag, this repository, this file name, these bytes), hashed,
 * checked against the lock (a tag whose bytes moved is refused), validated as an
 * extension (manifest, the bundled file of every part, the one API
 * version, nothing one extension alone holds: `extensionConflict`) and only
 * then unpacked into
 * `<root>/<owner>/<repo>/<tag>-<sha256>/`. The asset itself is kept beside
 * it as `<tag>-<sha256>.tgz`: it is what is delivered to hosts.
 */

import { parseRepositoryName } from "../../model/github.js";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { join } from "node:path";
import {
	manifestRefusal,
	parseManifest,
} from "../../model/extensions/manifestCheck.js";
import {
	MANIFEST_FILE,
	type ExtensionManifest,
} from "../../model/extensions/manifest.js";
import { failureText } from "../../model/failure.js";
import { extensionConflict, type InstalledBeside } from "./checks.js";
import {
	keptAsset,
	versionDirectory,
	type InstalledVersion,
} from "./installed.js";
import type { ExtensionLock } from "./lock.js";
import { readTgz, writeFiles, type TarFile } from "./tgz.js";
import { credentialsMissing, runGh } from "../shell/ghCli.js";
import { replaceDirectory, writeFileAtomic } from "../../model/atomicFile.js";
import { Refusal } from "../../model/refusal.js";
import { programWhy } from "../../model/programSaid.js";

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

/** Runs the person's `gh`. */
export type RunGh = (args: readonly string[]) => Promise<GhResult>;

const GH_TIMEOUT_MS = 120_000;

/** How `gh` ends when it is not signed in (`gh help exit-codes`). */
const GH_SIGNED_OUT = 4;

/**
 * The person's `gh`, run with DevHub's environment. DevHub's words stand where
 * `gh`'s own would be for one that did not run to its end, which has no exit,
 * and for one that is not signed in, whose own end with the way of a script
 * (`GH_TOKEN`).
 */
export function runGhProgram(
	environment: () => Promise<Readonly<Record<string, string | undefined>>>,
): RunGh {
	return async (args) => {
		const ran = await runGh(args, await environment(), GH_TIMEOUT_MS);
		if (ran.kind === "unrunnable")
			return { code: null, stdout: "", stderr: ran.reason.shown };
		return ran.code === GH_SIGNED_OUT
			? {
					...ran,
					stderr: credentialsMissing({ kind: "unauthenticated" }).reason.shown,
				}
			: ran;
	};
}

/** An install refused, with the sentence the settings window shows. */
export class InstallRefused extends Refusal {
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

export interface InstallEnvironment {
	/** `<userData>/extensions`. */
	readonly root: string;
	readonly lock: ExtensionLock;
	readonly gh: RunGh;
	/** Every enabled extension whose version reads, for `extensionConflict`. */
	readonly others: () => readonly InstalledBeside[];
	readonly now?: () => Date;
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
	const manifestFile = files.find((file) => file.path === MANIFEST_FILE);
	if (manifestFile === undefined) {
		throw new InstallRefused(
			`${repository} ${tag}: ${EXTENSION_ASSET} の最上位に ${MANIFEST_FILE} がありません`,
			"invalid",
		);
	}
	const parsed = parseManifest(new TextDecoder().decode(manifestFile.bytes));
	if (!parsed.ok) {
		throw new InstallRefused(
			manifestRefusal(parsed.problems, `${repository} ${tag}`),
			"invalid",
		);
	}
	const manifest = parsed.manifest;
	const paths = new Set(files.map((file) => file.path));
	for (const [role, part] of Object.entries(manifest.parts)) {
		if (part !== undefined && !paths.has(part.main.replace(/^\.\//u, ""))) {
			throw new InstallRefused(
				`${repository} ${tag}: ${role} パートのファイル "${part.main}" がアセットにありません`,
				"invalid",
			);
		}
	}
	if (tag.replace(/^v/u, "") !== manifest.version) {
		throw new InstallRefused(
			`${repository}: リリースは ${tag} ですが、マニフェストのバージョンは ${manifest.version} です`,
			"invalid",
		);
	}
	return manifest;
}

export async function installExtension(
	environment: InstallEnvironment,
	repository: string,
	tag: string,
): Promise<InstalledVersion> {
	if (parseRepositoryName(repository) === undefined) {
		throw new InstallRefused(
			`"${repository}" は owner/repo の形式ではありません`,
			"invalid",
		);
	}
	if (!TAG.test(tag)) {
		throw new InstallRefused(
			`"${tag}" はリリースタグではありません`,
			"invalid",
		);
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
			const why = programWhy(download.stderr);
			throw new InstallRefused(
				`\`gh release download ${tag} -R ${repository}\` が失敗しました: ${why || "アセットが届きませんでした"}`,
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
			`${repository} ${tag}: \`gh api ${path}\` が失敗しました: ${programWhy(result.stderr) || "応答なし"}`,
			"gh",
		);
	}
	let release: unknown;
	try {
		release = JSON.parse(result.stdout) as unknown;
	} catch {
		throw new InstallRefused(
			`${repository} ${tag}: リリースについての GitHub の応答を JSON として読めませんでした。`,
			"gh",
		);
	}
	if (
		typeof release !== "object" ||
		release === null ||
		(release as { immutable?: unknown }).immutable !== true
	) {
		throw new InstallRefused(
			`${repository} ${tag} はイミュータブルリリースではないため、アセットが置き換えられる可能性があります: DevHub がインストールするのはイミュータブルリリースだけです。作者が ${repository} のリリースのイミュータビリティをオンにし、新しいリリースを公開する必要があります。`,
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
			`${repository} ${tag}: ${EXTENSION_ASSET} はリリースのアテステーションで検証できません: ${why}`,
			"unverified",
		);
	if (result.code !== 0) {
		if (/unknown command "verify-asset"/u.test(result.stderr)) {
			throw new InstallRefused(
				`${repository} ${tag}: この \`gh\` にはリリースのアテステーションを確認する \`release verify-asset\` がありません。GitHub CLI を更新してください`,
				"gh",
			);
		}
		throw refuse(
			`\`gh release verify-asset\` が失敗しました: ${programWhy(result.stderr) || "出力なし"}`,
		);
	}
	let answer: unknown;
	try {
		answer = JSON.parse(result.stdout) as unknown;
	} catch {
		throw refuse(
			`\`gh release verify-asset\` の応答を JSON として読めませんでした。`,
		);
	}
	const statement = (
		answer as { verificationResult?: { statement?: AttestedStatement } } | null
	)?.verificationResult?.statement;
	if (statement === undefined) {
		throw refuse(
			"`gh release verify-asset` の応答にアテステーションの記述がありません",
		);
	}
	if (
		typeof statement.predicateType !== "string" ||
		!statement.predicateType.startsWith(RELEASE_PREDICATE)
	) {
		throw refuse(
			`アテステーションがリリースのアテステーションではありません（${String(statement.predicateType)}）`,
		);
	}
	const attestedRepository = statement.predicate?.repository;
	if (
		typeof attestedRepository !== "string" ||
		attestedRepository.toLowerCase() !== repository.toLowerCase()
	) {
		throw refuse(
			`アテステーションは ${String(attestedRepository)} 向けで、${repository} 向けではありません`,
		);
	}
	if (statement.predicate?.tag !== tag) {
		throw refuse(
			`アテステーションはタグ ${String(statement.predicate?.tag)} 向けで、${tag} 向けではありません`,
		);
	}
	const named = statement.subject?.find(
		(subject) => subject.name === EXTENSION_ASSET,
	);
	if (named === undefined) {
		throw refuse(`アテステーションに ${EXTENSION_ASSET} の記載がありません`);
	}
	if (named.digest?.sha256 !== sha256) {
		throw refuse(
			`アテステーションの ${EXTENSION_ASSET} は sha256:${String(named.digest?.sha256)} ですが、ダウンロードしたものは sha256:${sha256} です`,
		);
	}
}

async function install(
	environment: InstallEnvironment,
	repository: string,
	tag: string,
	bytes: Uint8Array,
): Promise<InstalledVersion> {
	const sha256 = sha256Of(bytes);
	const checked = environment.lock.check(repository, tag, sha256);
	if (checked.kind === "moved") {
		throw new InstallRefused(checked.message, "moved");
	}
	let files: readonly TarFile[];
	try {
		files = readTgz(bytes);
	} catch (error) {
		throw new InstallRefused(
			`${repository} ${tag}: ${failureText(error)}`,
			"invalid",
		);
	}
	const manifest = validateAsset(repository, tag, files);
	const conflict = extensionConflict(
		repository,
		manifest,
		environment.others(),
	);
	if (conflict !== undefined)
		throw new InstallRefused(`${repository} ${tag}: ${conflict}`, "conflict");
	const directory = versionDirectory(environment.root, repository, tag, sha256);
	if (!existsSync(join(directory, MANIFEST_FILE))) {
		await replaceDirectory(directory, (staging) => {
			writeFiles(staging, files);
		});
	}
	writeFileAtomic(keptAsset(directory), bytes);
	const entry = environment.lock.record({
		repository,
		tag,
		sha256,
		installedAt: (environment.now?.() ?? new Date()).toISOString(),
	});
	return { entry, manifest, directory };
}
