/**
 * A ```diff / ```patch block, or a .diff / .patch file, drawn as the change it
 * is (`patch.ts`): each file under a header naming it (and what happened to
 * it: added, deleted, renamed from), over its lines (`DiffFile.tsx`).
 *
 * The header holds the toggle to the source, a toggle between the lines
 * inline and side by side (old on the left, new on the right), and a copy of
 * the patch. A right-click offers the patch too.
 */

import { memo, useMemo, useState } from "react";
import { useConversationActions } from "./ConversationContext";
import { CopyButton } from "./CopyButton";
import { PathLabel } from "../components/shell/PathLabel";
import { DiffFile } from "./DiffFile";
import { parsePatch, type PatchFile } from "./patch";
import type { PreviewProps } from "./Preview";
import { headerLanguage, PreviewFigure } from "./PreviewFigure";
import { ColumnIcon, RowsIcon } from "./icons";

export const DIFF_MENU = [
  { id: "copy-source", label: "パッチをコピー" },
] as const;

const STATUS: Record<PatchFile["status"], string | undefined> = {
  modified: undefined,
  added: "追加",
  deleted: "削除",
  renamed: "名前を変更",
};

function PatchedFile({
  file,
  split,
}: {
  readonly file: PatchFile;
  readonly split: boolean;
}) {
  const status = STATUS[file.status];
  return (
    <DiffFile
      path={file.path}
      hunks={file.hunks}
      split={split}
      instead={
        file.binary ? (
          <div className="conversation-diff-binary">
            バイナリファイルが変更されました。
          </div>
        ) : null
      }
    >
      {file.from === undefined ? null : (
        <span className="conversation-diff-from">{file.from} → </span>
      )}
      {file.path ? <PathLabel path={file.path} /> : "（ファイル名なし）"}
      {status === undefined ? null : (
        <span className="conversation-diff-status" data-status={file.status}>
          {status}
        </span>
      )}
    </DiffFile>
  );
}

export const DiffPreview = memo(function DiffPreview({
  code,
  info,
  toggle,
}: PreviewProps) {
  const { writeClipboard } = useConversationActions();
  const files = useMemo(() => parsePatch(code), [code]);
  const [split, setSplit] = useState(false);
  const layout = split ? "インラインで表示" : "左右に並べて表示";
  return (
    <PreviewFigure
      kind="diff"
      language={headerLanguage(info, "diff")}
      actions={
        <>
          {toggle}
          <button
            type="button"
            className="mac-icon-button conversation-copy conversation-preview-toggle"
            data-size="small"
            aria-label={layout}
            title={layout}
            aria-pressed={split}
            onClick={() => setSplit((shown) => !shown)}
          >
            {split ? <RowsIcon /> : <ColumnIcon />}
          </button>
        </>
      }
      copy={<CopyButton text={code} label="パッチをコピー" />}
      menu={[{ ...DIFF_MENU[0], run: () => writeClipboard(code) }]}
      className="conversation-diff-preview"
    >
      <div className="conversation-diff">
        {files.map((file, at) => (
          <PatchedFile key={`${at}:${file.path}`} file={file} split={split} />
        ))}
      </div>
    </PreviewFigure>
  );
});
