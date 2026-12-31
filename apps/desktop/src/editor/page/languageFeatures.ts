/**
 * The core's `LanguageFeatures` port over the extension hosts: one per engine,
 * for the buffer its window shows. An extension's decorations' hovers join the
 * servers' in `K`.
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

export interface DecorationHovers {
  any(): boolean;
  at(pos: Pos): readonly string[];
}

export function hostLanguageFeatures(
  hosts: PageHosts,
  bufferId: BufferId,
  /** The servers' and the extensions' together. */
  diagnostics: () => readonly Diagnostic[],
  hovers?: DecorationHovers,
): LanguageFeatures {
  const request = <F extends RequestFeature>(
    feature: F,
    at: RequestAt<F>,
  ): PendingAnswer<FeatureAnswer<F>> => {
    if (feature !== "hover" || hovers === undefined)
      return hosts.request(bufferId, feature, at);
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
    if (hosts.provides(bufferId, "hover")) {
      const pending = hosts.request(
        bufferId,
        "hover",
        at as RequestAt<"hover">,
      );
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
      hosts.provides(bufferId, feature) ||
      (feature === "diagnostics" && diagnostics().length > 0) ||
      (feature === "hover" && hovers !== undefined && hovers.any()),
    servers: () => hosts.standing.away(bufferId),
    diagnostics,
    request,
    triggerCharacters: (feature) => hosts.triggerCharacters(bufferId, feature),
  };
}
