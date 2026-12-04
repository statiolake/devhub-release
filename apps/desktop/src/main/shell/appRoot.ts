/**
 * The directory the running DevHub was built into: `apps/desktop` in a
 * checkout, `Contents/Resources/app` in a packaged app.
 *
 * This module is `out/main/shell/appRoot.js` in both — packaging copies
 * `out/` as it is — so three `..` from here is right in both. In the bundles
 * (`scripts/build-main-bundles.mjs`) every module's `import.meta.url` is still
 * its own file's in that tree, so this holds there too. Every path into the
 * build output hangs off this one value.
 */

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const APP_ROOT = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"..",
	"..",
);

/** A helper `apps/desktop/scripts/build-native.mjs` built into `out/native`. */
export function nativeHelperPath(name: string): string {
	return join(APP_ROOT, "out", "native", name);
}
