/**
 * `:lsp info`'s text (`ex/commands/lsp.ts`).
 */

import { columns } from "./columns";
import type { LspInfoView } from "./context";
import { ADD_SERVER, SERVER_INFO } from "./languageFeatures";

export const NO_LANGUAGE_SERVERS = `このワークスペースには言語サーバーが設定されていません。:${ADD_SERVER} で、このファイルの言語のものを設定に追加できます`;

export function lspInfoText(view: LspInfoView): string {
  if ([view.rows, view.problems, view.waits].every((one) => one.length === 0))
    return NO_LANGUAGE_SERVERS;
  const rows = [
    ...view.rows.filter((row) => row.forLanguage),
    ...view.rows.filter((row) => !row.forLanguage),
  ];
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
