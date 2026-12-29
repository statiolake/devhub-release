/**
 * How each configured extension stands on this Mac: the one walk from its
 * settings entry over the lock and the unpacked directory to what may run
 * (`docs/extensions.md`, "Packaging, versions, updates"). No network is
 * asked. What Settings ▸ Extensions and the command line show of it
 * (`service.ts`), what the broker may run (`running.ts`) and what an install
 * is held against read it here.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../../model/config.js";
import { EXTENSION_API_VERSION } from "../../model/extensions/apiMembers.js";
import {
	manifestRefusal,
	otherApi,
	parseManifest,
} from "../../model/extensions/manifestCheck.js";
import {
	MANIFEST_FILE,
	type ExtensionManifest,
	type ExtensionRelease,
} from "../../model/extensions/manifest.js";
import type { ManifestProblem } from "../../model/extensions/shape.js";
import { approvedFor } from "./approval.js";
import type { ApprovedCapabilities } from "../../model/extensions/capabilities.js";
import { unreadReason } from "../failureReason.js";
import { extensionConflict } from "./checks.js";
import type { ExtensionLock, LockEntry } from "./lock.js";

/** `<root>/<owner>/<repo>/<tag>-<sha256>`: where a locked version is unpacked. */
export function versionDirectory(
	root: string,
	release: ExtensionRelease,
	sha256: string,
): string {
	return join(
		root,
		...release.repository.split("/"),
		`${release.tag}-${sha256}`,
	);
}

/** The asset kept beside the directory it was unpacked into: what is delivered. */
export function keptAsset(directory: string): string {
	return `${directory}.tgz`;
}

/** A locked version whose directory and manifest read. */
export interface InstalledVersion {
	readonly entry: LockEntry;
	/** Where its files are on this Mac. */
	readonly directory: string;
	readonly manifest: ExtensionManifest;
}

/** It read back, with what is to be said of its manifest. */
export interface ReadVersion extends InstalledVersion {
	/** The keys that nothing reads any more. */
	readonly unread: readonly ManifestProblem[];
}

/** A locked version that cannot be run at all, and why (a sentence that names it). */
export interface UnreadVersion {
	readonly state: "damaged" | "older-api" | "newer-api";
	readonly problem: string;
}

export type Installed =
	/** Never installed, or another tag is (`installedTag`). */
	| { readonly state: "not-installed"; readonly installedTag?: string }
	| UnreadVersion
	| ({ readonly state: "not-allowed" } & ReadVersion)
	/** It takes what one that runs before it, in the settings' order, has. */
	| ({
			readonly state: "conflicting";
			readonly problem: string;
	  } & ReadVersion)
	| ({
			readonly state: "installed";
			readonly approved: ApprovedCapabilities;
	  } & ReadVersion);

/** What the lock's `entry` left on this Mac, read back, or why it cannot be. */
export function readVersion(
	root: string,
	entry: LockEntry,
): ReadVersion | UnreadVersion {
	const { repository, tag, sha256 } = entry;
	const directory = versionDirectory(root, entry, sha256);
	const path = join(directory, MANIFEST_FILE);
	const subject = `${repository} ${tag}`;
	if (!existsSync(path))
		return {
			state: "damaged",
			problem: `${subject}: ${path} がありません。${tag} をインストールし直してください`,
		};
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (failure: unknown) {
		// One version that does not read costs only itself.
		return {
			state: "damaged",
			problem: `${subject}: ${path} を読めません（${unreadReason(failure, path)}）。読めるようにするか、${tag} をインストールし直してください`,
		};
	}
	const read = parseManifest(text);
	if (read.ok)
		return {
			entry,
			directory,
			manifest: read.manifest,
			unread: read.unread,
		};
	const api = otherApi(read.problems)?.api;
	return {
		// Installing the same version again would not mend another API.
		state:
			api === undefined
				? "damaged"
				: api < EXTENSION_API_VERSION
					? "older-api"
					: "newer-api",
		problem: manifestRefusal(read.problems, subject),
	};
}

/**
 * Every extension the settings name, in their order, each with how it
 * stands. One turned off stands as it would alone: it holds nothing against
 * another. Throws when the lock cannot be read.
 */
export function installedExtensions(
	root: string,
	lock: ExtensionLock,
	config: Config["extensions"],
): ReadonlyMap<string, Installed> {
	const found = new Map<string, Installed>();
	const running: ReadVersion[] = [];
	const stands = (
		repository: string,
		{ version, enabled }: Config["extensions"][string],
	): Installed => {
		const entry = lock.get(repository);
		if (entry?.tag !== version)
			return {
				state: "not-installed",
				...(entry === undefined ? {} : { installedTag: entry.tag }),
			};
		const read = readVersion(root, entry);
		if ("problem" in read) return read;
		const approved = approvedFor(entry, read.manifest);
		if (approved === null) return { state: "not-allowed", ...read };
		if (!enabled) return { state: "installed", approved, ...read };
		const conflict = extensionConflict(repository, read.manifest, running);
		if (conflict !== undefined)
			return {
				state: "conflicting",
				problem: `${repository} ${version}: ${conflict}`,
				...read,
			};
		running.push(read);
		return { state: "installed", approved, ...read };
	};
	for (const [repository, configured] of Object.entries(config))
		found.set(repository, stands(repository, configured));
	return found;
}
