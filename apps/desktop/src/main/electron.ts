/**
 * Electron, taken from the CommonJS module object rather than through an ESM
 * import.
 *
 * The one module a test replaces (`vi.mock("../electron.js")`) to run main's
 * code without an app. Its types come from the global `Electron` namespace and
 * need no import.
 */

import { createRequire } from "node:module";

export const electron: typeof import("electron") = createRequire(
	import.meta.url,
)("electron");
