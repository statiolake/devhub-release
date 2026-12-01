/**
 * The jumps a language server answers (`docs/editor-extensions.md`
 * "Features, keys and how each is drawn"): `CTRL-]` to the definition,
 * `CTRL-W ]` the same in a split above, `grt` to the type definition, `gri`
 * to the implementation. (`gd` `gD` are `motions/searchWord.ts`: deferred
 * with a server, S2's text search without or after an operator.)
 *
 * Without a server for the feature each says so (`E: no language server for
 * rust provides definitions`). A server's error is the command's error: the
 * text is never searched instead. No answer is `E: <server>: no definition
 * found`. `CTRL-]` and `CTRL-W ]` go to the first definition; `grt` and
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
  "definition" | "typeDefinition" | "implementation"
>;

const WORDS: Readonly<Record<Jumping, string>> = {
  definition: "definition",
  typeDefinition: "type definition",
  implementation: "implementation",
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
        after.error(`E: ${pending.server}: no ${WORDS[feature]} found`);
        return;
      }
      if (locations.length > 1 && options.list === true) {
        showLocationList(
          after,
          `${WORDS[feature]}: ${String(locations.length)} locations`,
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

/** `CTRL-W ]`: a window above shows the location (a container file is refused). */
function jumpInSplit(ctx: ExContext, location: Location): void {
  if (location.file.on === "toolchain") {
    ctx.error(`E: cannot open a container file yet: ${location.file.path}`);
    return;
  }
  const session = ctx.session;
  const added = addBuffer(session.state, location.file.path);
  if (
    !session.apply(
      splitWindow(added.session, { side: "above", buffer: added.buffer }),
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
  keys: ["<C-]>"],
  run: (ctx) => go(ctx, "definition", {}),
});

export const definitionSplit = defineAction({
  id: "definitionSplit",
  keys: ["<C-w>]", "<C-w><C-]>"],
  run: (ctx) => go(ctx, "definition", { split: true }),
});

export const typeDefinition = defineAction({
  id: "typeDefinition",
  keys: ["grt"],
  run: (ctx) => go(ctx, "typeDefinition", { list: true }),
});

export const implementation = defineAction({
  id: "implementation",
  keys: ["gri"],
  run: (ctx) => go(ctx, "implementation", { list: true }),
});
