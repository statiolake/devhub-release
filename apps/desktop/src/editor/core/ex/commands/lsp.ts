/**
 * `:lsp` (`docs/editor-extensions.md`, "What the client does"), after
 * Neovim 0.12's `:lsp`, over the Workspace's hosts (`ExContext.lsp`):
 *
 * - `:lsp info` (and `:lsp` alone): every server the hosts are given, as
 *   it stands for the current buffer — its state, and why when it is not
 *   serving it — and what keeps other servers away (`lspInfoText`), in
 *   the command output buffer, kept up to date while it is open;
 * - `:lsp restart [name]`: stop it and start it again, its documents
 *   opened again (every server without a name);
 * - `:lsp stop [name]`: stop it (every server without a name); a document
 *   of its language opened later starts it again;
 * - `:lsp trace [name]`: the LSP trace, every server's or `name`'s, in a
 *   window below (`docs/editor-extensions.md` "The LSP trace");
 * - `:lsp format`: format the whole buffer with its servers' formatter, the
 *   edits one undo step (`formatting.ts`; the buffer's `editor.indent_width` and
 *   `editor.insert_spaces` are the options sent).
 *
 * Each waits for the hosts as a command waits for a server (`awaitResult`);
 * a host's refusal is an error in its words.
 */

import { LSP_INFO, lspInfoText } from "../../lspInfo";
import { applyFormatting, formatOptions } from "../../formatting";
import { noLanguageServer } from "../../languageFeatures";
import { DEADLINE_MS, type Pending } from "../../pending";
import { defineEx } from "../../registry";

function asking<T>(ask: () => Promise<T>, what: string): Pending<T> {
  let asked: Promise<T> | undefined;
  return {
    server: "DevHub",
    what,
    get settled() {
      asked ??= ask();
      return asked;
    },
    cancel: () => undefined,
  };
}

const SUBCOMMANDS = ["info", "restart", "stop", "trace", "format"] as const;

/** The subcommands that take a server's name. */
const NAMED: ReadonlySet<string> = new Set(["restart", "stop", "trace"]);

/**
 * What `:lsp` completes its word as, after `before`: a subcommand, then the
 * name of a server the hosts run (`servers`) for those that take one. Its
 * words are asked as an extension's command's are (`complete: "extension"`).
 */
export function lspWords(
  before: readonly string[],
  servers: readonly string[],
): readonly string[] {
  if (before.length === 0) return SUBCOMMANDS;
  if (before.length === 1 && NAMED.has(before[0]!)) return servers;
  return [];
}

/**
 * What `:lsp restart|stop` says when it did nothing: no server to act on.
 * One restarted or stopped says nothing, as the status bar shows it.
 */
function nothingActed(verb: string): string {
  return `${verb === "restart" ? "再起動" : "停止"}する言語サーバーが動いていません`;
}

export const lsp = defineEx({
  name: "lsp",
  title: "言語サーバーの状態、再起動、停止、トレース、整形",
  english: "Language servers: status, restart, stop, trace, format",
  bar: true,
  args: "raw",
  complete: "extension",
  run(ctx) {
    const words = ctx.command.args
      .trim()
      .split(/\s+/u)
      .filter((w) => w !== "");
    const [sub = "info", name, ...rest] = words;
    if (!(SUBCOMMANDS as readonly string[]).includes(sub)) {
      ctx.error(
        `E: :lsp ${sub}: info、restart、stop、trace、format のいずれでもありません`,
      );
      return;
    }
    if (
      rest.length > 0 ||
      ((sub === "info" || sub === "format") && name !== undefined)
    ) {
      ctx.error("E488: 余分な文字があります");
      return;
    }
    if (sub === "format") {
      if (!ctx.features.provides("formatting")) {
        ctx.error(noLanguageServer(ctx.language.id, "formatting"));
        return;
      }
      ctx.awaitResult(
        ctx.features.request("formatting", formatOptions(ctx)),
        (after, edits) => {
          applyFormatting(after, edits);
        },
        { deadlineMs: DEADLINE_MS.long },
      );
      return;
    }
    const host = ctx.lsp;
    const wait = { deadlineMs: DEADLINE_MS.long };
    switch (sub) {
      case "info":
        ctx.output(lspInfoText(host.info()), LSP_INFO);
        return;
      case "restart":
      case "stop":
        ctx.awaitResult(
          asking(
            () => (sub === "restart" ? host.restart(name) : host.stop(name)),
            `lsp ${sub}`,
          ),
          (after, names) => {
            if (names.length === 0) after.message(nothingActed(sub));
          },
          wait,
        );
        return;
      case "trace":
        ctx.awaitResult(
          asking(() => host.trace(name), "lsp trace"),
          () => undefined,
          wait,
        );
        return;
    }
  },
});
