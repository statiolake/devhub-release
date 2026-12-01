/**
 * The extensions DevHub ships (`extensions/bundled.json`, built into
 * `out/extensions` by `scripts/build-extensions.mjs`): found in the app,
 * their digests checked, unpacked under the profile and delivered to hosts
 * by digest. They are loaded without `gh` and without the person's lock:
 * the pin is DevHub's commit's, so their capabilities are granted without a
 * question. They still go through the manifest, the broker and the call
 * log. Nothing is downloaded while DevHub runs.
 */

import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionManifest } from "../../ipc/extensionManifest.js";
import { sha256Of, validateAsset } from "./install.js";
import { readTgz, writeFiles } from "./tgz.js";

/** `out/extensions/manifest.json`, as `build-extensions.mjs` writes it. */
export interface BundledManifest {
	readonly extensions: readonly {
		readonly repository: string;
		readonly tag: string;
		readonly sha256: string;
		readonly file: string;
	}[];
	/** Set by `--review <dir>`: a local build, which packaging refuses. */
	readonly localReview?: string;
}

export interface BundledExtension {
	readonly repository: string;
	readonly tag: string;
	readonly sha256: string;
	readonly manifest: ExtensionManifest;
	/** Unpacked under the profile (the app bundle is read-only). */
	readonly directory: string;
	/** The asset, for delivery to hosts. */
	tgz(): Uint8Array;
}

/**
 * Every bundled extension of the app at `appExtensionsDirectory`
 * (`<app>/out/extensions`), checked and unpacked to
 * `<root>/bundled/<sha256>/`. A damaged asset, a digest that is not the
 * manifest's or an `apiVersion` that is not this DevHub's throws: that is a
 * broken build, never skipped.
 */
export function loadBundledExtensions(
	appExtensionsDirectory: string,
	root: string,
): readonly BundledExtension[] {
	const manifestPath = join(appExtensionsDirectory, "manifest.json");
	if (!existsSync(manifestPath)) {
		throw new Error(
			`${manifestPath} is not there, so no bundled extension can be loaded. ` +
				"It is produced by `pnpm --filter @devhub/desktop build:extensions`.",
		);
	}
	const manifest = JSON.parse(
		readFileSync(manifestPath, "utf8"),
	) as BundledManifest;
	return manifest.extensions.map((entry) => {
		const path = join(appExtensionsDirectory, entry.file);
		const bytes = new Uint8Array(readFileSync(path));
		const actual = sha256Of(bytes);
		if (actual !== entry.sha256) {
			throw new Error(
				`${path} hashes to ${actual}, and the build pinned ${entry.sha256}: ` +
					"the app's own copy is damaged",
			);
		}
		const files = readTgz(bytes);
		const parsed = validateAsset(entry.repository, entry.tag, files);
		const directory = join(root, "bundled", entry.sha256);
		if (!existsSync(join(directory, "manifest.json"))) {
			const staging = `${directory}.unpacking`;
			rmSync(staging, { recursive: true, force: true });
			rmSync(directory, { recursive: true, force: true });
			writeFiles(staging, files);
			renameSync(staging, directory);
		}
		return {
			repository: entry.repository,
			tag: entry.tag,
			sha256: entry.sha256,
			manifest: parsed,
			directory,
			tgz: () => bytes,
		};
	});
}
