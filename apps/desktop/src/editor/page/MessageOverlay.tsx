/**
 * An error, as VS Code shows one (`docs/editor.md` "The chrome", decision
 * 9): a notification at the bottom right of the windows, the error glyph
 * and the text in the error token's colour. It stays until the next
 * message, as Vim's message row did; a one-line message that is not an
 * error is the status bar's (`Chrome.tsx`).
 */

import type { CSSProperties } from "react";
import type { Message } from "../core/engine";
import type { Rect } from "../session/layout";

/** A notification's width at most, and its margin from the windows' edges. */
export const NOTIFICATION_WIDTH = 450;
export const NOTIFICATION_MARGIN = 10;

/** Where a notification sits: the bottom right of `area`, its bottom edge `NOTIFICATION_MARGIN` above the area's. */
export function notificationStyle(area: Rect): CSSProperties {
  const width = Math.max(
    0,
    Math.min(NOTIFICATION_WIDTH, area.width - 2 * NOTIFICATION_MARGIN),
  );
  return {
    left: area.x + area.width - NOTIFICATION_MARGIN - width,
    top: area.y + area.height - NOTIFICATION_MARGIN,
    width,
  };
}

export function ErrorGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" />
      <path
        d="m5.75 5.75 4.5 4.5m0-4.5-4.5 4.5"
        stroke="currentColor"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Messages({
  area,
  message,
}: {
  readonly area: Rect;
  readonly message: Message;
}) {
  return (
    <div
      className="devhub-editor-notification devhub-editor-message"
      data-error={message.error ? "" : undefined}
      role="alert"
      style={notificationStyle(area)}
    >
      <span className="devhub-editor-notification-icon">
        <ErrorGlyph />
      </span>
      <span className="devhub-editor-notification-text">{message.text}</span>
    </div>
  );
}
