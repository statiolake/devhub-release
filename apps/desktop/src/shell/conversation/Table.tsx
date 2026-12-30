import { useRef, type ReactNode } from "react";
import { useConversationActions } from "./ConversationContext";
import { CopyButton } from "./CopyButton";
import { usePreviewMenu } from "./PreviewFigure";
import { tableTexts, toCsv, toTsv } from "./tableCopy";

export const TABLE_MENU = [
  { id: "copy-csv", label: "CSV としてコピー" },
  { id: "copy-tsv", label: "TSV としてコピー" },
] as const;

export function Table({ children }: { readonly children?: ReactNode }) {
  const { writeClipboard } = useConversationActions();
  const table = useRef<HTMLTableElement>(null);
  const copy = (format: (rows: string[][]) => string) => () =>
    writeClipboard(
      table.current === null ? "" : format(tableTexts(table.current)),
    );
  const onContextMenu = usePreviewMenu([
    { ...TABLE_MENU[0], run: copy(toCsv) },
    { ...TABLE_MENU[1], run: copy(toTsv) },
  ]);
  return (
    <div className="conversation-table-block" onContextMenu={onContextMenu}>
      <div className="conversation-table">
        <table ref={table}>{children}</table>
      </div>
      <span className="conversation-table-actions">
        <CopyButton copy={copy(toCsv)} label={TABLE_MENU[0].label} />
      </span>
    </div>
  );
}
