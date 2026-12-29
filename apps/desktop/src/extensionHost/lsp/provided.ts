/**
 * What one server provides: what its `initialize` said, and what it
 * registered since (`client/registerCapability`), without what its settings
 * switch off (`disable`).
 */

import type { LspClientFeature } from "../../model/languageServerTable.js";
import { isRecord } from "../../model/record.js";
import { type LspTriggers } from "../../ipc/extensionHost.js";
import type {
  Feature,
  TriggeredFeature,
} from "../../model/languageRequests.js";
import { SemanticTokensRegistrationType } from "vscode-languageserver-protocol/node";
import {
  disabledFeatures,
  featuresOf,
  featuresOfRegistration,
  triggersOf,
  triggersOfRegistration,
} from "./features.js";
import { semanticProviderOf, type SemanticProvider } from "./semanticTokens.js";

export class Provided {
  /** What its `disable` switches off: never provided, so never asked. */
  readonly disabled: ReadonlySet<Feature>;
  #static = new Set<Feature>();
  readonly #registered = new Map<string, readonly Feature[]>();
  /** Trigger characters, from `initialize` and per registration id. */
  #staticTriggers: LspTriggers = {};
  readonly #registeredTriggers = new Map<string, LspTriggers>();
  /** The semantic tokens provider, from `initialize` and per registration id (the last one wins). */
  #staticSemantic: SemanticProvider | undefined;
  readonly #registeredSemantic = new Map<string, SemanticProvider>();

  constructor(disable: readonly LspClientFeature[]) {
    this.disabled = disabledFeatures(disable);
  }

  features(): readonly Feature[] {
    const all = new Set(this.#static);
    for (const features of this.#registered.values())
      for (const feature of features) all.add(feature);
    return [...all].filter((feature) => !this.disabled.has(feature));
  }

  /** Its trigger characters, by feature. */
  triggers(): LspTriggers {
    const all: Partial<Record<TriggeredFeature, string[]>> = {};
    for (const one of [
      this.#staticTriggers,
      ...this.#registeredTriggers.values(),
    ]) {
      for (const [feature, list] of Object.entries(one) as [
        TriggeredFeature,
        readonly string[],
      ][]) {
        if (this.disabled.has(feature)) continue;
        all[feature] = [...new Set([...(all[feature] ?? []), ...list])];
      }
    }
    return all;
  }

  /** Its semantic tokens provider: the last registration's, else `initialize`'s. */
  semantic(): SemanticProvider | undefined {
    return (
      [...this.#registeredSemantic.values()].at(-1) ?? this.#staticSemantic
    );
  }

  /** `initialize`'s answer. */
  initialized(capabilities: unknown): void {
    this.#static = featuresOf(capabilities);
    this.#staticTriggers = triggersOf(capabilities);
    this.#staticSemantic = isRecord(capabilities)
      ? semanticProviderOf(capabilities["semanticTokensProvider"])
      : undefined;
  }

  register(id: string, method: string, options: unknown): void {
    const features = featuresOfRegistration(method, options);
    if (features.length > 0) this.#registered.set(id, features);
    const triggers = triggersOfRegistration(method, options);
    if (Object.keys(triggers).length > 0)
      this.#registeredTriggers.set(id, triggers);
    if (method === SemanticTokensRegistrationType.method) {
      const provider = semanticProviderOf(options);
      if (provider) this.#registeredSemantic.set(id, provider);
    }
  }

  unregister(id: string): void {
    this.#registered.delete(id);
    this.#registeredTriggers.delete(id);
    this.#registeredSemantic.delete(id);
  }

  /** Its process ended: what it registered goes with it. */
  ended(): void {
    this.#registered.clear();
    this.#registeredTriggers.clear();
    this.#registeredSemantic.clear();
  }
}
