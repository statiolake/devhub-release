/**
 * `:lsp` (`docs/editor-extensions.md`, "What the client does"), after
 * Neovim 0.12's `:lsp`, over the Workspace's hosts (`ExContext.lsp`):
 *
 * - `:lsp info` (and `:lsp` alone): every server, one row per (name, root),
 *   with its host, state, pid, documents and restarts — a table;
 * - `:lsp restart [name]`: stop it and start it again, its documents
 *   opened again (every server without a name);
 * - `:lsp stop [name]`: stop it (every server without a name); a document
 *   of its language opened later starts it again;
 * - `:lsp log {name}`: its stderr and log messages, the last 2 MiB, as a
 *   list buffer;
 * - `:lsp format`: format the whole buffer with its servers' formatter, the
 *   edits one undo step (`formatting.ts`; the buffer's 'shiftwidth' and
 *   'expandtab' are the options sent).
 *
 * Each waits for the hosts as a command waits for a server (`awaitResult`);
 * a host's refusal is an error in its words.
 */

import type { ExContext, LspServerRow } from "../../context";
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

const SUBCOMMANDS = ["info", "restart", "stop", "log", "format"] as const;

function showInfo(ctx: ExContext, rows: readonly LspServerRow[]): void {
  if (rows.length === 0) {
    ctx.message("No language server is configured for this Workspace");
    return;
  }
  const line = (row: LspServerRow): string =>
    [
      row.name,
      row.host,
      row.state,
      row.root ?? "-",
      row.pid === undefined ? "-" : String(row.pid),
      String(row.documents),
      String(row.restarts),
      row.message ?? "",
    ].join("  ");
  ctx.table(
    {
      title: "Language Servers",
      columns: [
        { label: "Name" },
        { label: "Host" },
        { label: "State" },
        { label: "Root" },
        { label: "Pid", align: "end" },
        { label: "Documents", align: "end" },
        { label: "Restarts", align: "end" },
        { label: "Message" },
      ],
      rows: rows.map((row) => ({
        cells: [
          row.name,
          { text: row.host, dim: true },
          row.state,
          { text: row.root ?? "", dim: row.root === undefined },
          row.pid === undefined ? "" : String(row.pid),
          String(row.documents),
          String(row.restarts),
          { text: row.message ?? "", dim: true },
        ],
      })),
    },
    [
      "Name  Host  State  Root  Pid  Documents  Restarts  Message",
      ...rows.map(line),
    ].join("\n"),
  );
}

function acted(verb: string, names: readonly string[]): string {
  return names.length === 0
    ? `No language server is running to ${verb}`
    : `${verb === "restart" ? "Restarted" : "Stopped"} ${names.join(", ")}`;
}

export const lsp = defineEx({
  name: "lsp",
  bar: true,
  args: "raw",
  run(ctx) {
    const words = ctx.command.args
      .trim()
      .split(/\s+/u)
      .filter((w) => w !== "");
    const [sub = "info", name, ...rest] = words;
    if (!(SUBCOMMANDS as readonly string[]).includes(sub)) {
      ctx.error(`E: :lsp ${sub}: not info, restart, stop, log or format`);
      return;
    }
    if (
      rest.length > 0 ||
      ((sub === "info" || sub === "format") && name !== undefined)
    ) {
      ctx.error("E488: Trailing characters");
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
        ctx.awaitResult(
          asking(() => host.info(), "lsp info"),
          showInfo,
          wait,
        );
        return;
      case "restart":
      case "stop":
        ctx.awaitResult(
          asking(
            () => (sub === "restart" ? host.restart(name) : host.stop(name)),
            `lsp ${sub}`,
          ),
          (after, names) => after.message(acted(sub, names)),
          wait,
        );
        return;
      case "log":
        if (name === undefined) {
          ctx.error("E471: Argument required");
          return;
        }
        ctx.awaitResult(
          asking(() => host.log(name), "lsp log"),
          () => undefined,
          wait,
        );
        return;
    }
  },
});
