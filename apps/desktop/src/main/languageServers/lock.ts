/**
 * `<root>/lock.json`: what each language-server package was installed from
 * (`docs/editor-extensions.md`, "Language servers from mason-registry").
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

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** One downloaded artifact. */
export interface LockedArtifact {
	readonly url: string;
	/** sha256, hex; or an npm `integrity` (`sha512-…`). */
	readonly digest: string;
}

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
	readonly #path: string;
	#entries: PackageLockEntry[] | undefined;

	constructor(path: string) {
		this.#path = path;
	}

	get path(): string {
		return this.#path;
	}

	#read(): PackageLockEntry[] {
		if (this.#entries !== undefined) return this.#entries;
		let text: string;
		try {
			text = readFileSync(this.#path, "utf8");
		} catch (failure: unknown) {
			if ((failure as NodeJS.ErrnoException).code === "ENOENT") {
				this.#entries = [];
				return this.#entries;
			}
			throw failure;
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch (failure: unknown) {
			throw new Error(
				`${this.#path} is not JSON (${failure instanceof Error ? failure.message : String(failure)}); DevHub will not install language servers over it`,
			);
		}
		const entries = (parsed as { packages?: unknown }).packages;
		if (!Array.isArray(entries))
			throw new Error(
				`${this.#path} has no "packages" list; DevHub will not install language servers over it`,
			);
		this.#entries = entries as PackageLockEntry[];
		return this.#entries;
	}

	get(name: string): PackageLockEntry | undefined {
		return this.#read().find((entry) => entry.package === name);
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
		const entries = this.#read();
		const known = entries.find(
			(entry) => entry.package === name && entry.version === version,
		);
		const locked = known?.targets[target] ?? [];
		for (const artifact of artifacts) {
			const before = locked.find((one) => one.url === artifact.url);
			if (before !== undefined && before.digest !== artifact.digest) {
				throw new Error(
					`${artifact.url} was locked at ${before.digest} and now is ${artifact.digest}, so it is refused. ` +
						`If you trust the new file, delete ${name}'s entry from ${this.#path} and DevHub installs it again`,
				);
			}
		}
		const merged = [
			...locked,
			...artifacts.filter((one) => !locked.some((old) => old.url === one.url)),
		];
		const entry: PackageLockEntry = {
			package: name,
			version,
			source,
			targets: { ...(known?.targets ?? {}), [target]: merged },
			registry,
			installedAt: known?.installedAt ?? now.toISOString(),
		};
		this.#entries = [
			...entries.filter((one) => one.package !== name),
			entry,
		].sort((a, b) => a.package.localeCompare(b.package));
		mkdirSync(dirname(this.#path), { recursive: true });
		const staging = `${this.#path}.writing`;
		writeFileSync(
			staging,
			`${JSON.stringify({ packages: this.#entries }, null, 2)}\n`,
		);
		renameSync(staging, this.#path);
	}
}
