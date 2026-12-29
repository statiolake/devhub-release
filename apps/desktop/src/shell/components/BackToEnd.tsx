/**
 * The way back to the end of what goes on by itself (a transcript, a
 * terminal's output), while the view stays where it was read: a small float
 * at the foot, centred, over what it leads out of
 * (`docs/design-language.md`, "Back to the end").
 */

import { ArrowDownIcon } from "../conversation/icons";

export function BackToEnd({
  unseen = false,
  title,
  onPress,
}: {
  /** Something has come since that was not on screen. */
  readonly unseen?: boolean;
  readonly title?: string;
  readonly onPress: () => void;
}) {
  return (
    <div className="mac-float mac-back-to-end" data-shape="code">
      <button
        type="button"
        className="mac-button"
        data-size="small"
        title={title}
        onClick={onPress}
      >
        <ArrowDownIcon />
        {unseen ? "新しい出力" : "最新"}
      </button>
    </div>
  );
}
