/**
 * An extension's `language:<id>` activation (`docs/editor-extensions.md`,
 * "Activation and processes"): the Editor page tells the broker each
 * language it has a file buffer of, once per port to the UI host
 * (`ext/activate`), and the broker starts the parts that event activates.
 * A new port (the UI host started again) is told the languages of the
 * buffers open then. A part that does not start is said.
 */

import type { RpcPeer } from "../../ipc/extensionHost";

/** What a manifest's `language:<id>` may name (`parseManifest`). */
const LANGUAGE_ID = /^[A-Za-z0-9._+-]+$/u;

export class LanguageActivation {
  readonly #failed: (text: string) => void;
  #rpc: RpcPeer | undefined;
  /** The languages of the buffers open now. */
  #open: readonly string[] = [];
  /** The languages told on `#rpc`. */
  readonly #told = new Set<string>();

  /** `failed`: a part the event activates did not start, in a sentence. */
  constructor(failed: (text: string) => void) {
    this.#failed = failed;
  }

  /** A new port to the UI host (its broker). */
  connect(rpc: RpcPeer): void {
    this.#rpc = rpc;
    this.#told.clear();
    this.#tell();
  }

  /** The languages of the file buffers the Editor has now. */
  languages(ids: Iterable<string>): void {
    this.#open = [...new Set(ids)].filter((id) => LANGUAGE_ID.test(id));
    this.#tell();
  }

  #tell(): void {
    const rpc = this.#rpc;
    if (rpc === undefined || rpc.closed) return;
    for (const id of this.#open) {
      if (this.#told.has(id)) continue;
      this.#told.add(id);
      rpc
        .request("ext/activate", { event: `language:${id}` })
        .catch((failure: unknown) => {
          if (rpc.closed) return;
          this.#failed(
            `${id} 用の拡張機能が起動しませんでした: ${failure instanceof Error ? failure.message : String(failure)}`,
          );
        });
    }
  }
}
