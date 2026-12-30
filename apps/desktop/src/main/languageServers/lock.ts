/**
 * `<root>/lock.json`: what each language-server package was installed from
 * (`docs/language-servers.md`, "Integrity: the lock").
 */

import { byCodeUnit } from "../../model/nameOrder.js";
import { isRecord } from "../../model/record.js";
import { JsonShapeRefused } from "../storage/jsonFile.js";
import { PinnedFile } from "../storage/pinnedFile.js";
import { Refusal } from "../../model/refusal.js";
import { jsonFileText } from "../../model/jsonFileText.js";

export interface LockedArtifact {
	readonly url: string;
	/** sha256, hex; or an npm `integrity` (`sha512-…`). */
	readonly digest: string;
}

export const byUrl = (a: LockedArtifact, b: LockedArtifact): number =>
	byCodeUnit(a.url, b.url);

export interface PackageLockEntry {
	readonly package: string;
	readonly version: string;
	/** The purl it was installed from, without the version. */
	readonly source: string;
	/** By target (`linux_x64_gnu`), by URL. */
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
				jsonFileText({
					packages: entries.toSorted((a, b) =>
						byCodeUnit(a.package, b.package),
					),
				}),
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
	 * Throws for an artifact that differs from the locked one. Another version
	 * replaces the package's entry.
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

/** Each entry is checked in what is decided by it. */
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
