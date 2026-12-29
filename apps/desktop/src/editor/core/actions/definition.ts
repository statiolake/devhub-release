/**
 * The jumps a language server answers (`docs/language-servers.md`
 * "Features, keys and how each is drawn"): `definitionJump` to the
 * definition, `definitionSplit` the same in a split below, `typeDefinition`,
 * `implementation`, and `declarationJump` to the declaration.
 *
 * Without a server for the feature each says so (`rust の言語サーバーはどれも定義を提供していません`). A server's error is the command's error: the
 * text is never searched instead. No answer is `<server>: 定義が見つかりません`. The definition's and the declaration's go to the first answer;
 * the type definition's and the implementation's with several answers open them as a result list below the window
 * (`<CR>` on a line opens it), with one jump.
 */

import { uncoded } from "../../../model/vimErrors";
import { primaryOf } from "../types";
import type { ChangeContext, JumpOptions } from "../context";
import type { RequestFeature } from "../../../model/languageRequests";
import { FEATURE_WORDS, serves } from "../languageFeatures";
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

/** Ask for `feature` at the primary cursor and go where it answers, or list it (`actions/references.ts` too). */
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
        after.error(
          uncoded(
            `${pending.server}: ${FEATURE_WORDS[feature]}が見つかりません`,
          ),
        );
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
    { deadlineMs: DEADLINE_MS.short },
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
