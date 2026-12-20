/**
 * The jumps a language server answers (`docs/editor-extensions.md`
 * "Features, keys and how each is drawn"): `CTRL-]` to the definition,
 * `CTRL-W ]` the same in a split above, `grt` to the type definition, `gri`
 * to the implementation, and `declarationJump` to the declaration, on no
 * key (Neovim gives `vim.lsp.buf.declaration()` none). `gd` `gD` are
 * `motions/searchWord.ts`'s text search, as in Neovim.
 *
 * Without a server for the feature each says so (`E: rust の言語サーバーはどれも定義を提供していません`). A server's error is the command's error: the
 * text is never searched instead. No answer is `E: <server>: 定義が見つかりません`. `CTRL-]` and `CTRL-W ]` go to the first definition; `grt` and
 * `gri` with several answers open them as a result list below the window
 * (`<CR>` on a line opens it), with one jump.
 */

import type { ChangeContext, ExContext } from "../context";
import {
  noLanguageServer,
  type Feature,
  type Location,
  type RequestFeature,
} from "../languageFeatures";
import { jumpOf, showLocationList } from "../locations";
import { DEADLINE_MS } from "../pending";
import { defineAction } from "../registry";
import { addBuffer, jumpToBuffer } from "../../session/buffers";
import { splitWindow } from "../../session/windows";

type Jumping = Extract<
  RequestFeature,
  "definition" | "declaration" | "typeDefinition" | "implementation"
>;

const WORDS: Readonly<Record<Jumping, string>> = {
  definition: "定義",
  declaration: "宣言",
  typeDefinition: "型定義",
  implementation: "実装",
};

interface Options {
  /** Open the target in a split above (`CTRL-W ]`). */
  readonly split?: boolean;
  /** Several answers are a result list rather than the first one's jump. */
  readonly list?: boolean;
}

/** Ask for `feature` at the primary cursor and go where it answers. */
function go(ctx: ChangeContext, feature: Jumping, options: Options): void {
  if (!ctx.features.provides(feature as Feature)) {
    ctx.error(noLanguageServer(ctx.language.id, feature));
    return;
  }
  const head = ctx.cursors.cursors[ctx.cursors.primary].head;
  const pending = ctx.features.request(feature, { pos: head });
  ctx.awaitResult(
    pending,
    (after, locations) => {
      if (locations.length === 0) {
        after.error(`E: ${pending.server}: ${WORDS[feature]}が見つかりません`);
        return;
      }
      if (locations.length > 1 && options.list === true) {
        showLocationList(
          after,
          `${WORDS[feature]}: ${String(locations.length)} 箇所`,
          locations,
        );
        return;
      }
      if (options.split === true) jumpInSplit(after, locations[0]);
      else after.jumpTo(jumpOf(locations[0]));
    },
    { deadlineMs: DEADLINE_MS.short },
  );
}

/** `CTRL-W ]`: a window above shows the location (a container file as its own marked buffer). */
function jumpInSplit(ctx: ExContext, location: Location): void {
  const session = ctx.session;
  const added = addBuffer(
    session.state,
    location.file.path,
    location.file.on === "toolchain" ? "toolchain" : undefined,
  );
  if (
    !session.apply(
      splitWindow(added.session, { side: "below", buffer: added.buffer }),
    )
  )
    return;
  session.apply(
    jumpToBuffer(session.state, {
      window: session.window,
      cursors: ctx.cursors,
      buffer: added.buffer,
      pos: {
        lineNumber: location.range.startLineNumber,
        column: location.range.startColumn,
      },
    }),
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
  title: "定義を分割したウィンドウで開く",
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
  run: (ctx) => go(ctx, "typeDefinition", { list: true }),
});

export const implementation = defineAction({
  id: "implementation",
  title: "実装へ移動",
  english: "Go to Implementation",
  keys: ["gI"],
  run: (ctx) => go(ctx, "implementation", { list: true }),
});
