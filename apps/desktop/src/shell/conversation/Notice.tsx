/** What DevHub says in a conversation, and in a group's: its mark, its words, and what stands under them. */

import { SeverityMark } from "../components/SeverityMark";
import type { ReactNode } from "react";
import type { NoticeEntry } from "../../model/conversation";

export function Notice({
  level,
  text,
  children,
}: Pick<NoticeEntry, "level" | "text"> & { readonly children?: ReactNode }) {
  return (
    <div
      className="conversation-notice"
      data-level={level}
      role={level === "error" ? "alert" : undefined}
    >
      {level === "info" ? null : (
        <SeverityMark className="conversation-notice-mark" level={level} />
      )}
      <div className="conversation-notice-body">
        <div className="conversation-notice-text">{text}</div>
        {children}
      </div>
    </div>
  );
}
