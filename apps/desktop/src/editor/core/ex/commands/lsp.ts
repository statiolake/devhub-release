import type { AwaitOptions } from "../../context";
/**
 * `:lsp` (`docs/language-servers.md`, "What the client does"), after Neovim
 * 0.12's `:lsp`.
 *
 * `:lsp add` opens Settings at the server DevHub can add for the current
 * buffer's language, to be added there with one press: nothing is written or
 * installed by the line itself. A document opened after `:lsp stop` starts its
 * language's server again.
 */

import { isOneOf } from "../../../../model/oneOf";
import { vimError, uncoded } from "../../../../model/vimErrors";
import { LSP_INFO, lspInfoText } from "../../lspInfo";
import { applyFormatting, formatOptions } from "../../formatting";
import { serves, serversUntrusted, ADD_SERVER } from "../../languageFeatures";
import { askLater, DEADLINE_MS } from "../../pending";
import { defineEx } from "../../registry";
import { lineWords } from "../../../../model/commandLine";

const SUBCOMMANDS = [
  "info",
  "add",
  "restart",
  "stop",
  "trace",
  "format",
] as const;

const NAMED: ReadonlySet<string> = new Set(["restart", "stop", "trace"]);

/**
 * What `:lsp` completes its word as, after `before`. Its words are asked as an
 * extension's command's are (`complete: "extension"`).
 */
export function lspWords(
  before: readonly string[],
  servers: readonly string[],
): readonly string[] {
  if (before.length === 0) return SUBCOMMANDS;
  if (before.length === 1 && NAMED.has(before[0]!)) return servers;
  return [];
}

function nothingActed(verb: string): string {
  return `${verb === "restart" ? "再起動" : "停止"}する言語サーバーが動いていません`;
}

export const lsp = defineEx({
  name: "lsp",
  title: "言語サーバーの状態、追加、再起動、停止、トレース、整形",
  english: "Language servers: status, add, restart, stop, trace, format",
  bar: true,
  args: "raw",
  complete: "extension",
  run(ctx) {
    const words = lineWords(ctx.command.args);
    const [sub = "info", name, ...rest] = words;
    if (!isOneOf(SUBCOMMANDS, sub)) {
      ctx.error(
        uncoded(
          `:lsp ${sub}: ${SUBCOMMANDS.join("、")} のいずれでもありません`,
        ),
      );
      return;
    }
    if (rest.length > 0 || (name !== undefined && !NAMED.has(sub))) {
      ctx.error(vimError.trailing());
      return;
    }
    if (sub === "format") {
      if (!serves(ctx, "formatting")) return;
      ctx.awaitResult(
        ctx.features.request("formatting", formatOptions(ctx)),
        (after, edits) => {
          applyFormatting(after, edits);
        },
        { deadline: { kind: "after", ms: DEADLINE_MS.long } },
      );
      return;
    }
    const host = ctx.lsp;
    const wait: AwaitOptions = {
      deadline: { kind: "after", ms: DEADLINE_MS.long },
    };
    switch (sub) {
      case "info":
        ctx.output(lspInfoText(host.info()), LSP_INFO);
        return;
      case "add":
        ctx.awaitResult(
          askLater(ADD_SERVER, () => host.add(ctx.language.id)),
          () => undefined,
          wait,
        );
        return;
      case "restart":
      case "stop":
        ctx.awaitResult(
          askLater(`lsp ${sub}`, () =>
            sub === "restart" ? host.restart(name) : host.stop(name),
          ),
          (after, names) => {
            if (names.length === 0)
              after.message(
                serversUntrusted(after.features) ?? nothingActed(sub),
              );
          },
          wait,
        );
        return;
      case "trace":
        ctx.awaitResult(
          askLater("lsp trace", () => host.trace(name)),
          () => undefined,
          wait,
        );
        return;
    }
  },
});
