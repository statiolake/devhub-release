/**
 * The way back to the end of what goes on by itself (`docs/design-language.md`,
 * "Back to the end").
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
