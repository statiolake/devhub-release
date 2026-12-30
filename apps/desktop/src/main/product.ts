/**
 * What DevHub says about itself: `product.json` beside `out/`, which is
 * `apps/desktop/product.json` in a checkout and
 * `Contents/Resources/app/product.json` in the packaged app, where
 * scripts/package-nightly.py adds `commit`. Which version DevHub is,
 * `package.json` says (`app.getVersion()`).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_ROOT } from "./shell/appRoot.js";

export interface DevhubProduct {
	readonly nameShort: string;
	readonly nameLong: string;
	readonly applicationName: string;
	/**
	 * DevHub's public home: the public mirror of its repository
	 * (`docs/release-mirror.md`). A fixed fact about where DevHub is published,
	 * not which repository this tree was built from: the development repository is
	 * private.
	 */
	readonly homepage: string;
	readonly darwinBundleIdentifier: string;
	/**
	 * The versions of what the app build bundles (`docs/bundled-binaries.md`).
	 * Beside them are the upstreams' URLs and hashes, which only the build reads.
	 */
	readonly tmuxVersion?: string;
	readonly bashVersion?: string;
	readonly rgVersion?: string;
	/** `ssh -V` must say `OpenSSH_<this>`. */
	readonly opensshVersion?: string;
	readonly nodeVersion?: string;
	/** Where `docker` and `devcontainer` are, when they are not on `PATH`. */
	readonly dockerPath?: string;
	readonly devcontainerPath?: string;
	/** `main/voice/voiceModels.ts`. */
	readonly whisperModels?: unknown;
	/** Only in a packaged app: the commit it was built from. */
	readonly commit?: string;
}

let read: DevhubProduct | undefined;

export function devhubProduct(): DevhubProduct {
	read ??= JSON.parse(
		readFileSync(join(APP_ROOT, "product.json"), "utf8"),
	) as DevhubProduct;
	return read;
}
