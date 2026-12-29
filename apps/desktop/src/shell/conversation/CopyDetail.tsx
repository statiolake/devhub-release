import { COPIED_LABEL } from "../../model/noticeWords";
import { useCopy } from "../components/shell/copying";
import { useConversationActions } from "./ConversationContext";
import { COPY_DETAIL_LABEL } from "../../model/notice";

/**
 * 「詳細をコピー」: what the program said of a notice or a failed turn, put on the clipboard for
 * a bug report. The detail itself is never drawn (`model/noticeWords.ts`).
 */
export function CopyDetail({ detail }: { readonly detail: string }) {
  const { writeClipboard, reportFailure } = useConversationActions();
  const [copied, say] = useCopy(reportFailure);
  return (
    <button
      type="button"
      className="mac-button conversation-notice-copy"
      data-size="small"
      data-kind="quiet"
      onClick={() => {
        say(writeClipboard(detail));
      }}
    >
      {copied ? COPIED_LABEL : COPY_DETAIL_LABEL}
    </button>
  );
}
