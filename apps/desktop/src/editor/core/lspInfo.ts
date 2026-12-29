/**
 * `:lsp info`'s text (`ex/commands/lsp.ts`): the page writes it again into
 * its output buffer while that is open (`page/controller.ts`).
 */

import { columns } from "./columns";
import type { LspInfoView } from "./context";
import { ADD_SERVER, SERVER_INFO } from "./languageFeatures";

/** `:lsp info` with no server anywhere and nothing keeping one away. */
export const NO_LANGUAGE_SERVERS = `このワークスペースには言語サーバーが設定されていません。:${ADD_SERVER} で、このファイルの言語のものを設定に追加できます`;

/**
 * `:lsp info`'s text: the buffer, then every server as it stands for it
 * (its language's first) with the reason when it is not serving it and the
 * notifications its part does not hear (`Ignored`, when one does), then what keeps other
 * servers away and what more are to come from. One line when there is nothing at all.
 */
export function lspInfoText(view: LspInfoView): string {
  if ([view.rows, view.problems, view.waits].every((one) => one.length === 0))
    return NO_LANGUAGE_SERVERS;
  const rows = [
    ...view.rows.filter((row) => row.forLanguage),
    ...view.rows.filter((row) => !row.forLanguage),
  ];
  // A column for the notifications a part does not hear, when one says some.
  const ignoring = rows.some((row) => (row.ignored ?? []).length > 0);
  const number = (value: number | undefined): string =>
    value === undefined ? "-" : String(value);
  return [
    `言語サーバー: ${view.buffer} (${view.language})`,
    ...columns([
      [
        "Name",
        "Host",
        "From",
        "State",
        "Root",
        "Pid",
        "Documents",
        "Restarts",
        "Reason",
        ...(ignoring ? ["Ignored"] : []),
      ],
      ...rows.map((row) => [
        row.name,
        row.host,
        row.from ?? "-",
        row.state,
        row.root ?? "-",
        number(row.pid),
        number(row.documents),
        number(row.restarts),
        row.reason ?? "",
        ...(ignoring
          ? [
              (row.ignored ?? [])
                .map((one) => `${one.method} (${one.reason})`)
                .join("; "),
            ]
          : []),
      ]),
    ]),
    ...(view.problems.length === 0
      ? []
      : ["", "問題:", ...view.problems.map((one) => `  ${one}`)]),
    ...(view.waits.length === 0
      ? []
      : ["", "待っているもの:", ...view.waits.map((one) => `  ${one}`)]),
  ].join("\n");
}

/**
 * The output buffer `:lsp info` writes: the page keeps it up to date while
 * it is open (`controller.ts`, `refreshOutput`).
 */
export const LSP_INFO = `:${SERVER_INFO}`;
