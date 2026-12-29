/**
 * The core's `LanguageFeatures` port over the extension hosts: one per
 * engine, for the buffer its window shows, answered by `PageHosts`, which
 * merges the servers of every host (`hosts.ts`). An extension's decorations'
 * hovers join the servers' in `K`.
 */

import type { BufferId } from "../../model/editorIds";
import type {
  FeatureAnswer,
  Diagnostic,
  RequestAt,
  RequestFeature,
} from "../../model/languageRequests";
import { hoverSections } from "../../model/languageRequests";
import type { LanguageFeatures } from "../core/languageFeatures";
import type { PendingAnswer } from "../core/pending";
import type { Pos } from "../core/types";
import type { PageHosts } from "./hosts";

/** The hovers of an extension's decorations in the buffer (`ExtensionEditor`). */
export interface DecorationHovers {
  /** Whether any decoration of the buffer has a hover. */
  any(): boolean;
  at(pos: Pos): readonly string[];
}

export function hostLanguageFeatures(
  hosts: PageHosts,
  buffer: BufferId,
  /** The buffer's diagnostics: the servers' joined with the extensions' (`ExtensionDiagnostics`). */
  diagnostics: () => readonly Diagnostic[],
  hovers?: DecorationHovers,
): LanguageFeatures {
  const request = <F extends RequestFeature>(
    feature: F,
    at: RequestAt<F>,
  ): PendingAnswer<FeatureAnswer<F>> => {
    if (feature !== "hover" || hovers === undefined)
      return hosts.request(buffer, feature, at);
    const pos = (at as RequestAt<"hover">).pos;
    const own = hovers.at(pos);
    const join = (served: FeatureAnswer<"hover">): FeatureAnswer<"hover"> =>
      own.length === 0
        ? served
        : {
            markdown: hoverSections([
              ...(served === null ? [] : [served.markdown]),
              ...own,
            ]),
            ...(served?.range === undefined ? {} : { range: served.range }),
          };
    if (hosts.provides(buffer, "hover")) {
      const pending = hosts.request(buffer, "hover", at as RequestAt<"hover">);
      return {
        ...pending,
        settled: pending.settled.then(join),
      } as PendingAnswer<FeatureAnswer<F>>;
    }
    return {
      server: "extensions",
      what: "decorations",
      settled: Promise.resolve(join(null)),
      cancel: () => undefined,
    } as PendingAnswer<FeatureAnswer<F>>;
  };
  return {
    provides: (feature) =>
      hosts.provides(buffer, feature) ||
      (feature === "diagnostics" && diagnostics().length > 0) ||
      (feature === "hover" && hovers !== undefined && hovers.any()),
    servers: () => hosts.standing.away(buffer),
    diagnostics,
    request,
    triggerCharacters: (feature) => hosts.triggerCharacters(buffer, feature),
  };
}
