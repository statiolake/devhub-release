import { IconButton } from "../components/IconButton";
import { COPIED_LABEL } from "../../model/noticeWords";
import { memo } from "react";
import { useCopy } from "../components/shell/copying";
import { useConversationActions } from "./ConversationContext";
import { CheckIcon, CopyIcon } from "./icons";

/** What copies an Agent's answer, in the conversation and beside it. */
export const COPY_ANSWER = "回答をコピー";

/**
 * Put one piece of the transcript on the clipboard, through the page's
 * `writeClipboard`, not `navigator.clipboard` (`main/shell/clipboardImage.ts`
 * says why).
 *
 * An icon and nothing else: what it does is its tooltip and its accessible
 * name.
 */
export const CopyButton = memo(function CopyButton({
  text,
  copy,
  label,
}: {
  readonly text?: string;
  /**
   * In place of `text`, a write of its own: a diagram's picture
   * (`writeClipboardImage`).
   */
  readonly copy?: () => Promise<void>;
  readonly label: string;
}) {
  const { writeClipboard, reportFailure } = useConversationActions();
  const [copied, say] = useCopy(reportFailure);
  return (
    <IconButton
      small
      className="conversation-copy"
      label={label}
      tip={copied ? COPIED_LABEL : label}
      data-copied={copied || undefined}
      onPress={() => {
        say(copy === undefined ? writeClipboard(text ?? "") : copy());
      }}
    >
      {/* Keyed, so the check springs in rather than swapping. */}
      {copied ? <CheckIcon key="copied" /> : <CopyIcon key="copy" />}
      <span className="mac-sr-only" aria-live="polite">
        {copied ? COPIED_LABEL : ""}
      </span>
    </IconButton>
  );
});
