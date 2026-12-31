/**
 * The jumps a language server answers (`docs/language-servers.md` "Features,
 * keys and how each is drawn"). Without a server for the feature each says so,
 * and a server's error is the command's error: the text is never searched
 * instead.
 */

import { primaryOf } from "../types";
import type { ChangeContext, JumpOptions } from "../context";
import type { RequestFeature } from "../../../model/languageRequests";
import { FEATURE_WORDS, notFound, serves } from "../languageFeatures";
import { jumpOf, showLocationList } from "../locations";
import { DEADLINE_MS } from "../pending";
import { defineAction } from "../registry";

type Jumping = Extract<
  RequestFeature,
  | "definition"
  | "declaration"
  | "typeDefinition"
  | "implementation"
  | "references"
>;

interface Options extends JumpOptions {
  /** A result list rather than the first answer's jump: of several answers, or even of one. */
  readonly list?: "several" | "always";
}

/** Asked at the primary cursor (by `actions/references.ts` too). */
export function go(
  ctx: ChangeContext,
  feature: Jumping,
  options: Options,
): void {
  if (!serves(ctx, feature)) return;
  const head = primaryOf(ctx.cursors).head;
  const pending =
    feature === "references"
      ? ctx.features.request(feature, { pos: head, includeDeclaration: true })
      : ctx.features.request(feature, { pos: head });
  ctx.awaitResult(
    pending,
    (after, locations) => {
      if (locations.length === 0) {
        after.error(notFound(pending.server, FEATURE_WORDS[feature]));
        return;
      }
      if (
        options.list === "always" ||
        (options.list === "several" && locations.length > 1)
      ) {
        showLocationList(
          after,
          `${FEATURE_WORDS[feature]}: ${String(locations.length)} 箇所`,
          locations,
        );
        return;
      }
      after.jumpTo(jumpOf(locations[0]), { split: options.split === true });
    },
    { deadline: { kind: "after", ms: DEADLINE_MS.short } },
  );
}

export const definitionJump = defineAction({
  id: "definitionJump",
  title: "定義へ移動",
  english: "Go to Definition",
  keys: ["<C-]>", "go"],
  run: (ctx) => go(ctx, "definition", {}),
});

export const definitionSplit = defineAction({
  id: "definitionSplit",
  title: "定義を分割したペーンで開く",
  english: "Open Definition in Split",
  keys: [],
  run: (ctx) => go(ctx, "definition", { split: true }),
});

export const declarationJump = defineAction({
  id: "declarationJump",
  title: "宣言へ移動",
  english: "Go to Declaration",
  keys: [],
  run: (ctx) => go(ctx, "declaration", {}),
});

export const typeDefinition = defineAction({
  id: "typeDefinition",
  title: "型定義へ移動",
  english: "Go to Type Definition",
  keys: ["gy"],
  run: (ctx) => go(ctx, "typeDefinition", { list: "several" }),
});

export const implementation = defineAction({
  id: "implementation",
  title: "実装へ移動",
  english: "Go to Implementation",
  keys: ["gI"],
  run: (ctx) => go(ctx, "implementation", { list: "several" }),
});
