import { IconButton } from "../components/IconButton";
import { COPIED_LABEL } from "../../model/noticeWords";
import { memo } from "react";
import { useCopy } from "../components/shell/copying";
import { useConversationActions } from "./ConversationContext";
import { CheckIcon, CopyIcon } from "./icons";

/** What copies an Agent's answer, in the conversation and beside it. */
export const COPY_ANSWER = "回答をコピー";

/**
 * Put one piece of the transcript on the clipboard: an answer's Markdown
 * source, one code block's contents, or a diagram as a picture.
 *
 * Through the page's `writeClipboard`, not `navigator.clipboard`: the browser
 * API is gated on the document having focus, and the Agents view does not
 * always have it at the moment of a click from another view's keyboard.
 *
 * An icon and nothing else: what it does is its tooltip and its accessible
 * name. Once the write has resolved the icon becomes a check for a moment,
 * and "Copied" is said to assistive technology (and in the tooltip).
 */
export const CopyButton = memo(function CopyButton({
  text,
  copy,
  label,
}: {
  /** Text, through `writeClipboard`… */
  readonly text?: string;
  /** …or a write of its own: a diagram's picture (`writeClipboardImage`). */
  readonly copy?: () => Promise<void>;
  /** What is being copied, for the accessible name: "Copy answer". */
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
