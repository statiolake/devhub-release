/**
 * The UI part runner's messages (`docs/extensions.md`, "The `ui` part runner"):
 * main → the runner page, and the runner page ↔ each `ui` part's Worker.
 *
 * Pure, with type-only imports.
 */

import type { ExtensionKey } from "../model/extensionKey.js";
import type { JsonValue } from "../model/jsonValue.js";
import type { ModuleFormat } from "../extensionHost/parts/format.js";

/**
 * On every response the runner is served. `connect-src 'none'` covers a `fetch`
 * to its own origin too; `'wasm-unsafe-eval'` compiles WebAssembly from bytes.
 * Never `'unsafe-eval'`.
 */
export const UI_RUNNER_CSP =
  "default-src 'none'; script-src 'self' blob: 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'none'";

export interface UiPartStart {
  readonly repository: ExtensionKey;
  /** Its bundle's path on this Mac (`PartInit.main`), for messages. */
  readonly main: string;
  readonly source: string;
  /** How Node would read `source`. */
  readonly format: ModuleFormat;
  /** A Worker that has not answered a ping for this long is ended. */
  readonly hangMs: number;
}

export type UiRunnerWindowMessage =
  | { readonly devhubUiRunner: "part"; readonly start: UiPartStart }
  | { readonly devhubUiRunner: "endAll"; readonly reason: string };

export type ToWorker =
  | { readonly kind: "start"; readonly start: UiPartStart }
  | { readonly kind: "rpc"; readonly data: JsonValue }
  | { readonly kind: "ping" };

export type FromWorker =
  | { readonly kind: "rpc"; readonly data: JsonValue }
  | { readonly kind: "pong" }
  | { readonly kind: "stopped" }
  | { readonly kind: "failed"; readonly reason: string };
