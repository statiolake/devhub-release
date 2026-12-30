/**
 * An extension's `language:<id>` activation (`docs/extensions.md`, "Activation
 * and processes"): each language is told once per port to the UI host, and a
 * new port (the UI host started again) is told the languages of the buffers
 * open then.
 */

import { isOpen, type RpcPeer } from "../../ipc/extensionHost";
import { failureText } from "../../model/failure";
import { LANGUAGE_ID } from "../../model/settingLayers";

export class LanguageActivation {
  readonly #failed: (text: string) => void;
  #rpc: RpcPeer | undefined;
  #open: readonly string[] = [];
  readonly #told = new Set<string>();

  /** `failed`: a part the event activates did not start, in a sentence. */
  constructor(failed: (text: string) => void) {
    this.#failed = failed;
  }

  connect(rpc: RpcPeer): void {
    this.#rpc = rpc;
    this.#told.clear();
    this.#tell();
  }

  languages(ids: Iterable<string>): void {
    this.#open = [...new Set(ids)].filter((id) => LANGUAGE_ID.test(id));
    this.#tell();
  }

  #tell(): void {
    const rpc = this.#rpc;
    if (!isOpen(rpc)) return;
    for (const id of this.#open) {
      if (this.#told.has(id)) continue;
      this.#told.add(id);
      rpc
        .request("ext/activate", { event: `language:${id}` })
        .catch((failure: unknown) => {
          if (rpc.closed) return;
          this.#failed(
            `${id} 用の拡張機能が起動しませんでした: ${failureText(failure)}`,
          );
        });
    }
  }
}
