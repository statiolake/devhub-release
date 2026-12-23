import { COPY_DETAIL_LABEL } from "../../model/noticeWords";
import { useCopied } from "../components/shell/copying";
import { useConversationActions } from "./ConversationContext";

/**
 * 「詳細をコピー」: what the program said of a notice or a failed turn, put on the clipboard for
 * a bug report. The detail itself is never drawn (`model/noticeWords.ts`).
 */
export function CopyDetail({ detail }: { readonly detail: string }) {
  const { writeClipboard, reportFailure } = useConversationActions();
  const [copiedAt, setCopiedAt] = useCopied<number>();
  return (
    <button
      type="button"
      className="mac-button conversation-notice-copy"
      data-size="small"
      data-kind="quiet"
      onClick={() => {
        void writeClipboard(detail).then(
          () => setCopiedAt(Date.now()),
          reportFailure,
        );
      }}
    >
      {copiedAt === undefined ? COPY_DETAIL_LABEL : "コピーしました"}
    </button>
  );
}
