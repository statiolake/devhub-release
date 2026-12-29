/**
 * `<root>/lock.json`: what each language-server package was installed from
 * (`docs/language-servers.md`, "Language servers from mason-registry").
 * mason-registry states few checksums, so DevHub records its own at the
 * first install: per package, the version installed, and per target each
 * artifact's URL with its sha256 (an npm package's tarballs with npm's own
 * `integrity`). An artifact that hashes otherwise for the same version is
 * refused; so is a lock that cannot be read (never replaced by an empty
 * one). The version kept is the one a server uses when its settings name
 * none, so mason-registry's latest release moving (`registryFeed.ts`) never
 * updates a server: an update is the person writing `version`. Each entry
 * also says which registry release's recipe installed it (`registry`).
 */

import { byCodeUnit } from "../../model/nameOrder.js";
import { isRecord } from "../../model/record.js";
import { JsonShapeRefused } from "../storage/jsonFile.js";
import { PinnedFile } from "../storage/pinnedFile.js";
import { Refusal } from "../../model/refusal.js";

/** One downloaded artifact. */
export interface LockedArtifact {
	readonly url: string;
	/** sha256, hex; or an npm `integrity` (`sha512-…`). */
	readonly digest: string;
}

/** By URL, as the lock lists them. */
export const byUrl = (a: LockedArtifact, b: LockedArtifact): number =>
	byCodeUnit(a.url, b.url);

export interface PackageLockEntry {
	readonly package: string;
	readonly version: string;
	/** The purl it was installed from, without the version. */
	readonly source: string;
	/** By target (`linux_x64_gnu`): the artifacts, by URL. */
	readonly targets: Readonly<Record<string, readonly LockedArtifact[]>>;
	/** The mason-registry release (its tag) of the last install. */
	readonly registry: string;
	readonly installedAt: string;
}

export class PackageLock {
	readonly #file: PinnedFile<PackageLockEntry>;

	constructor(path: string) {
		this.#file = new PinnedFile(path, {
			nameOf: (entry) => entry.package,
			decode: decodeEntries,
			text: (entries) =>
				`${JSON.stringify({ packages: entries.toSorted((a, b) => byCodeUnit(a.package, b.package)) }, null, 2)}\n`,
			refuse: ({ why, shown, todo, shownTodo }) =>
				new Refusal(
					`${path} cannot be read (${why}): ${todo}; until then DevHub installs no language server over it`,
					`言語サーバーの記録 ${path} を読めません（${shown}）。${shownTodo}それまで、DevHub は言語サーバーをインストールしません。`,
				),
		});
	}

	get(name: string): PackageLockEntry | undefined {
		return this.#file.get(name);
	}

	/**
	 * Check `artifacts` against what `name` at `version` for `target` was
	 * locked to, throwing for an artifact whose digest differs, then record
	 * them (new URLs added). Another version replaces the package's entry.
	 */
	verifyAndRecord(
		name: string,
		version: string,
		source: string,
		target: string,
		artifacts: readonly LockedArtifact[],
		registry: string,
		now: Date,
	): void {
		const pinned = this.get(name);
		const known = pinned?.version === version ? pinned : undefined;
		const locked = known?.targets[target] ?? [];
		for (const artifact of artifacts) {
			const before = locked.find((one) => one.url === artifact.url);
			if (before !== undefined && before.digest !== artifact.digest) {
				throw new Refusal(
					`${artifact.url} was locked at ${before.digest} and now is ${artifact.digest}, so it is refused. ` +
						`If you trust the new file, delete ${name}'s entry from ${this.#file.path} and DevHub installs it again`,
					`${artifact.url} の中身が、前にインストールしたときから変わっているため、インストールしませんでした。新しい中身を信頼するなら、${this.#file.path} から ${name} の項目を消してください。DevHub がもう一度インストールします。`,
				);
			}
		}
		const merged = [
			...locked,
			...artifacts.filter((one) => !locked.some((old) => old.url === one.url)),
		];
		this.#file.put({
			package: name,
			version,
			source,
			targets: { ...(known?.targets ?? {}), [target]: merged },
			registry,
			installedAt: known?.installedAt ?? now.toISOString(),
		});
	}
}

/** Each entry checked in what is decided by it: whose it is, its version, and every artifact's digest. */
function decodeEntries(value: unknown): readonly PackageLockEntry[] {
	const entries = (value as { packages?: unknown } | null)?.packages;
	if (!Array.isArray(entries))
		throw new JsonShapeRefused('it has no "packages" list');
	return entries.map((raw: unknown, index) => {
		const entry = raw as Partial<PackageLockEntry> | null;
		if (
			typeof entry?.package !== "string" ||
			typeof entry.version !== "string" ||
			!isRecord(entry.targets) ||
			!Object.values(entry.targets).every(isArtifacts)
		)
			throw new JsonShapeRefused(`packages[${String(index)}] is malformed`);
		return entry as PackageLockEntry;
	});
}

function isArtifacts(value: unknown): boolean {
	return (
		Array.isArray(value) &&
		value.every((raw: unknown) => {
			const one = raw as Partial<LockedArtifact> | null;
			return typeof one?.url === "string" && typeof one.digest === "string";
		})
	);
}
