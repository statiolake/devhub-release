/**
 * The UI part runner's messages (`docs/extensions.md`, "Hosts and
 * the one RPC"): main → the runner page, and the runner page ↔ each `ui` part's Worker.
 *
 * - **main → the page**: `part` with a `UiPartStart` and the part's port
 *   to the broker (one per part instance, its identity there); `endAll` when the UI host went, so every Worker ends with
 *   the ports it held.
 * - **the page ↔ a Worker**: the page holds the part's port and relays its
 *   JSON-RPC both ways (`rpc`), pings the Worker (`ping`/`pong`) to find a
 *   hang, and ends it on `stopped` (it answered `part/stop`), `failed` (an
 *   unhandled rejection), its `error` event, a missed pong, or no `stopped`
 *   `DEACTIVATE_MS` after `part/stop`; then the page tells the broker why
 *   (`part/exited`), unless the broker was stopping it, and closes the port.
 *
 * Pure, with type-only imports.
 */

import type { JsonValue } from "../model/jsonValue.js";
import type { ModuleFormat } from "../extensionHost/parts/format.js";

/**
 * The runner's policy, on every response it is served (the page and the
 * Worker's script, whose own response header is its policy): no network
 * (`connect-src 'none'`, which `fetch` to its own origin included), scripts
 * from its own origin and the `blob:` modules it makes of a part's bundle,
 * and WebAssembly compiled from bytes (`'wasm-unsafe-eval'`); never
 * `'unsafe-eval'`.
 */
export const UI_RUNNER_CSP =
  "default-src 'none'; script-src 'self' blob: 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'none'";

/** A `ui` part to run: what main read of it. */
export interface UiPartStart {
  /** `owner/repo`. */
  readonly repository: string;
  /** Its bundle's path on this Mac (`PartInit.main`), for messages. */
  readonly main: string;
  /** The bundle's text: a `ui` part is one file. */
  readonly source: string;
  /** How Node would read it (`extensionHost/parts/format.ts`). */
  readonly format: ModuleFormat;
  /** A Worker that has not answered a ping for this long is ended. */
  readonly hangMs: number;
}

/** What main says to the page (`main/sandboxedPage.ts`). */
export type UiRunnerWindowMessage =
  | { readonly devhubUiRunner: "part"; readonly start: UiPartStart }
  | { readonly devhubUiRunner: "endAll"; readonly reason: string };

/** The page to a Worker. */
export type ToWorker =
  | { readonly kind: "start"; readonly start: UiPartStart }
  | { readonly kind: "rpc"; readonly data: JsonValue }
  | { readonly kind: "ping" };

/** A Worker to the page. */
export type FromWorker =
  | { readonly kind: "rpc"; readonly data: JsonValue }
  | { readonly kind: "pong" }
  | { readonly kind: "stopped" }
  | { readonly kind: "failed"; readonly reason: string };
